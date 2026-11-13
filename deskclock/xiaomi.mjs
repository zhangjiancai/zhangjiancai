// 米家云 + 中枢网关的登录编排。
//
// 全部通过 @eyaeya/xgg-cli 完成（它同时管云端设备读写和网关极客版会话）：
//   xgg cloud login                     -> 出二维码
//   xgg cloud login --complete          -> 等扫码
//   xgg cloud device list               -> 列设备
//   xgg cloud gateway login --did <id>  -> 自动取 6 位码并绑定网关
//
// 这些命令各自会跑几秒到几十秒，所以统一排队执行，避免并发拉起多个进程。

import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CLI_REL = path.join('node_modules', '@eyaeya', 'xgg-cli', 'dist', 'cli.js');

export function createXiaomiBridge(rootDir, log = () => {}) {
  const gw = path.join(rootDir, 'gateway');
  const cli = path.join(gw, CLI_REL);

  const state = {
    phase: 'idle', // idle | pending | authenticated | error
    qrPath: null,
    qrTarget: null,
    loginUrl: null,
    expiresAt: null,
    message: '',
    devices: null,
    gateway: null,
    updatedAt: Date.now(),
  };

  let queue = Promise.resolve();
  let installed = null;

  function enqueue(fn) {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  }

  async function checkInstalled() {
    if (installed !== null) return installed;
    try {
      await fsp.access(cli);
      installed = true;
    } catch {
      installed = false;
    }
    return installed;
  }

  // 启动时先探一次，让 /api/xiaomi/status 的 ready 立刻准确
  checkInstalled().catch(() => {});

  function run(args, timeoutMs = 70_000) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawn(process.execPath, [cli, ...args], {
          cwd: gw,
          windowsHide: true,
          env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
        });
      } catch (err) {
        resolve({ code: -1, out: '', err: String(err) });
        return;
      }
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }, timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        out += d;
      });
      child.stderr.on('data', (d) => {
        err += d;
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ code: -1, out, err: String(e) });
      });
    });
  }

  /** xgg 正常只输出一个 JSON；容错处理前面混了日志行的情况 */
  function parseJson(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    try {
      return JSON.parse(t);
    } catch {
      /* fallthrough */
    }
    const first = t.indexOf('{');
    const last = t.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(t.slice(first, last + 1));
      } catch {
        /* fallthrough */
      }
    }
    const lines = t.split(/\r?\n/).reverse();
    for (const line of lines) {
      const s = line.trim();
      if (!s.startsWith('{')) continue;
      try {
        return JSON.parse(s);
      } catch {
        /* keep looking */
      }
    }
    return null;
  }

  function snapshot() {
    return {
      phase: state.phase,
      qrUrl: state.qrPath ? '/api/xiaomi/qr?v=' + state.updatedAt : null,
      loginUrl: state.loginUrl,
      expiresAt: state.expiresAt,
      message: state.message,
      devices: state.devices,
      gateway: state.gateway,
      updatedAt: state.updatedAt,
      ready: installed === true,
    };
  }

  function fail(message) {
    state.phase = 'error';
    state.message = String(message || 'unknown error').slice(0, 500);
    state.updatedAt = Date.now();
    log('[xiaomi] error: ' + state.message);
    return snapshot();
  }

  async function start(restart) {
    if (!(await checkInstalled())) return fail('xgg 未安装：先在 gateway 目录跑 npm install @eyaeya/xgg-cli');
    state.message = '正在获取二维码…';
    state.updatedAt = Date.now();

    const args = ['cloud', 'login'];
    if (restart) args.push('--restart');
    const r = await run(args, 40_000);
    const j = parseJson(r.out);

    if (!j) return fail(r.err || r.out || 'xgg 没有返回可解析的结果');

    if (j.authenticated) {
      state.phase = 'authenticated';
      state.qrPath = null;
      state.message = '已授权';
      state.updatedAt = Date.now();
      return snapshot();
    }

    state.phase = 'pending';
    state.qrPath = j.qrImagePath || null;
    state.qrTarget = j.qrUrl || null;
    state.loginUrl = j.loginUrl || null;
    state.expiresAt = j.expiresAt || null;
    state.message = '请用米家 App 扫码';
    state.updatedAt = Date.now();
    log('[xiaomi] qr ready, expires ' + state.expiresAt);
    return snapshot();
  }

  async function wait() {
    if (!(await checkInstalled())) return fail('xgg 未安装');
    if (state.phase !== 'pending') return snapshot();

    if (state.expiresAt && Date.parse(state.expiresAt) < Date.now() - 2000) {
      state.message = '二维码已过期';
      state.updatedAt = Date.now();
      return { ...snapshot(), expired: true };
    }

    const r = await run(['cloud', 'login', '--complete', '--wait-ms', '20000'], 45_000);
    const j = parseJson(r.out);
    if (!j) {
      const txt = r.err || r.out || '';
      if (/expired/i.test(txt)) {
        state.message = '二维码过期，已换新';
        state.updatedAt = Date.now();
        return await start(true);
      }
      return fail(txt || '等待扫码失败');
    }

    if (j.ok === false) {
      const reason = String(j.error?.details?.reason || j.error?.message || j.message || '');
      if (/expired/i.test(reason)) {
        state.message = '二维码过期，已换新';
        state.updatedAt = Date.now();
        log('[xiaomi] qr expired, restarting');
        return await start(true);
      }
      return fail(reason || '未授权的返回');
    }

    if (j.authenticated) {
      state.phase = 'authenticated';
      state.qrPath = null;
      state.loginUrl = null;
      state.message = '授权成功';
      state.updatedAt = Date.now();
      log('[xiaomi] authenticated');
      return snapshot();
    }
    if (j.status === 'pending') {
      state.message = '等待扫码 / 手机确认…';
      state.updatedAt = Date.now();
      return snapshot();
    }
    return fail(j.message || j.status || '未授权的返回');
  }

  async function listDevices() {
    if (state.phase !== 'authenticated' && state.phase !== 'bound') {
      return fail('还没有完成扫码授权');
    }
    state.message = '正在读取设备列表…';
    state.updatedAt = Date.now();
    const r = await run(['cloud', 'device', 'list'], 60_000);
    const j = parseJson(r.out);
    if (!j) return fail(r.err || r.out || '读取设备列表失败');

    let list = [];
    if (Array.isArray(j)) list = j;
    else if (Array.isArray(j.devices)) list = j.devices;
    else if (Array.isArray(j.data)) list = j.data;
    else if (Array.isArray(j.list)) list = j.list;

    state.devices = list.map((d) => ({
      did: String(d.did ?? d.deviceId ?? d.id ?? ''),
      name: String(d.name ?? d.deviceName ?? d.nickname ?? ''),
      model: String(d.model ?? d.specType ?? d.type ?? ''),
      room: String(d.roomName ?? d.room ?? ''),
      online: d.isOnline ?? d.online ?? null,
    }));
    state.message = `共 ${state.devices.length} 台设备`;
    state.updatedAt = Date.now();
    log('[xiaomi] devices: ' + state.devices.length);
    return snapshot();
  }

  async function bindGateway(did) {
    if (!did) return fail('缺少 did');
    if (state.phase !== 'authenticated' && state.phase !== 'bound') return fail('请先扫码授权');

    state.message = '正在通过云端获取网关地址和登录码…';
    state.updatedAt = Date.now();
    const r = await run(['cloud', 'gateway', 'login', '--did', String(did)], 90_000);
    const j = parseJson(r.out);
    if (!j) return fail(r.err || r.out || '绑定网关失败');

    if (j.ok === false) return fail(j.error?.message || '绑定失败');

    state.phase = 'bound';
    state.gateway = {
      did: String(did),
      baseUrl: j.baseUrl || j.url || null,
      ok: true,
    };
    state.message = '网关已绑定';
    state.updatedAt = Date.now();
    await writeBound({ did: String(did), baseUrl: state.gateway.baseUrl });
    log('[xiaomi] gateway bound: ' + (state.gateway.baseUrl || did));
    return snapshot();
  }

  async function qrFile() {
    if (!state.qrPath) return null;
    try {
      return await fsp.readFile(state.qrPath);
    } catch {
      return null;
    }
  }

  // ---- 网关地址 / 绑定记录的持久化 ----

  const BOUND_FILE = path.join(gw, 'bound.json');

  async function readBound() {
    try {
      return JSON.parse(await fsp.readFile(BOUND_FILE, 'utf8'));
    } catch {
      return null;
    }
  }

  async function writeBound(obj) {
    try {
      await fsp.writeFile(BOUND_FILE, JSON.stringify(obj, null, 2), 'utf8');
    } catch (err) {
      log('[xiaomi] 写绑定记录失败: ' + err.message);
    }
  }

  /** 先从绑定记录找，再从 xgg 的会话文件里找 */
  async function findGatewayUrl() {
    const bound = await readBound();
    if (bound?.baseUrl) return bound.baseUrl;
    try {
      const p = path.join(os.homedir(), '.xgg', 'session.json');
      const j = JSON.parse(await fsp.readFile(p, 'utf8'));
      const keys = Object.keys(j.sessions || {});
      return keys[0] || null;
    } catch {
      return null;
    }
  }

  /**
   * 服务重启后内存里的授权状态会丢，但本地凭据文件还在。
   * 启动时后台探一次：能直接复用就恢复成 authenticated / bound，并把设备列表拉回来。
   */
  async function restore() {
    if (!(await checkInstalled())) return;
    try {
      const r = await run(['cloud', 'login'], 40_000);
      const j = parseJson(r.out);
      if (!j?.authenticated) {
        log('[xiaomi] 本地没有可用授权，等待扫码');
        return;
      }
      state.phase = 'authenticated';
      state.message = '已从本地凭据恢复授权';
      state.updatedAt = Date.now();
      log('[xiaomi] 已复用本地授权');

      // 网关会话还在吗？（xgg 需要显式 --base-url）
      const baseUrl = await findGatewayUrl();
      if (baseUrl) {
        const st = await run(['status', '--base-url', baseUrl], 30_000);
        const live = /"live"\s*:\s*true/.test(st.out);
        if (live) {
          const bound = await readBound();
          state.phase = 'bound';
          state.gateway = { did: bound?.did || '', baseUrl, ok: true, restored: true };
          state.message = '网关会话已恢复';
          log('[xiaomi] 网关会话已恢复: ' + baseUrl);
        } else {
          log('[xiaomi] 网关会话需要重新绑定，通过云端重新取码');
          const bound = await readBound();
          if (bound?.did) {
            const b = await bindGateway(bound.did);
            if (b.phase === 'bound') return b;
          }
        }
      }

      await listDevices();
    } catch (err) {
      log('[xiaomi] 恢复失败: ' + (err.message || err));
    }
  }

  restore().catch(() => {});

  return {
    state,
    snapshot,
    start: (restart) => enqueue(() => start(restart)),
    wait: () => enqueue(() => wait()),
    listDevices: () => enqueue(() => listDevices()),
    bindGateway: (did) => enqueue(() => bindGateway(did)),
    qrFile,
  };
}
