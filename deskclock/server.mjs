#!/usr/bin/env node
// 桌面时钟服务：静态页面 + 配置持久化 + SSE 推送 + 远程控制 API
// 零依赖，Node >= 20

import http from 'node:http';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULTS,
  deepMerge,
  sanitizeConfig,
  effectiveLevel,
  effectiveColor,
  parseHM,
  inTimeWindow,
  inferSleepDecision,
  presenceActive,
} from './public/level.mjs';
import { createXiaomiBridge } from './xiaomi.mjs';
import { createRoomLink } from './roomlink.mjs';
import { createWatchBridge } from './watch.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const STATE_FILE = path.join(ROOT, 'runtime-state.json');
const LOG_DIR = path.join(ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'server.log');

const PORT = Number(process.env.CLOCK_PORT || 7717);
// 默认只听本机；项目目录下存在 lan.enabled 文件时改为监听所有网卡，
// 这样手机/平板可以打开 /remote 遥控。
const LAN_FILE = path.join(ROOT, 'lan.enabled');
const HOST = process.env.CLOCK_HOST || (fs.existsSync(LAN_FILE) ? '0.0.0.0' : '127.0.0.1');
const STARTED_AT = Date.now();

// ---------------------------------------------------------------- 日志

await fsp.mkdir(LOG_DIR, { recursive: true });
const logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}`;
  console.log(line);
  try {
    logStream.write(line + '\n');
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- 状态

let config = sanitizeConfig(DEFAULTS);
let override = null; // { level, until }
let presence = null; // { idleSeconds, at } —— 宿主每 15 秒上报一次
let room = null; // { value, at } —— 米家人在传感器的状态
let roomSim = null; // { value, until } —— 界面上「测试联动」时临时伪造的状态
let sleep = null; // { sleepIn, sleepOut, at, source } —— 睡眠窗口（手表读回或本地推断）
let activity = { lastSeen: Date.now() }; // 最近一次「有人在活动」的时间：键鼠 或 房间有人
const sseClients = new Set();
const xiaomi = createXiaomiBridge(ROOT, log);
const roomLink = createRoomLink(ROOT, log, (s, changed) => {
  room = s;
  // 分区图变了 = 屋子里有人走动 = 有活动；坐着/躺着不动则不会触发
  if (changed) touchActivity();
  broadcast('room', s);
});
const watch = createWatchBridge(ROOT, log);

async function loadConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_FILE, 'utf8');
    config = sanitizeConfig(JSON.parse(raw));
    log('config loaded', CONFIG_FILE);
  } catch (err) {
    if (err.code !== 'ENOENT') log('config read failed, using defaults:', String(err.message));
    config = sanitizeConfig(DEFAULTS);
    await saveConfig();
  }
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8');
    const st = JSON.parse(raw);
    if (st?.override?.until > Date.now()) override = st.override;
  } catch {
    /* no state */
  }
}

async function saveConfig() {
  const tmp = CONFIG_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(config, null, 2), 'utf8');
  await fsp.rename(tmp, CONFIG_FILE);
}

async function saveState() {
  const tmp = STATE_FILE + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify({ override }, null, 2), 'utf8');
  await fsp.rename(tmp, STATE_FILE).catch(() => {});
}

function snapshot() {
  const now = new Date();
  const nowMs = Date.now();
  const effRoom = effectiveRoom(nowMs);
  const level = effectiveLevel(config, now, override, nowMs, 0, presence, effRoom, sleep);
  return {
    config,
    override,
    presence,
    room: effRoom,
    roomSim: roomSim && roomSim.until > nowMs ? roomSim : null,
    sleep,
    serverTime: now.toISOString(),
    level,
    color: effectiveColor(config, level),
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
  };
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

/** 测试模式下的临时房间状态优先于真实设备状态 */
function effectiveRoom(nowMs) {
  if (roomSim && Number.isFinite(roomSim.value) && roomSim.until > nowMs) {
    return { ...(room || {}), value: roomSim.value, ok: true, simulated: true, at: Date.now() };
  }
  return room;
}

/** 秒/毫秒都兼容：超过 1e12 的当作已经是毫秒 */
function toMs(v) {  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? n : n * 1000;
}

async function refreshSleep() {
  const j = await watch.readSleep();
  if (!j?.ok) {
    log('[sleep] 读取失败: ' + (j?.error || 'unknown'));
    return { ok: false, error: j?.error || '读取失败' };
  }
  const s = j.summary;
  const inMs = toMs(s?.sleepIn);
  const outMs = toMs(s?.sleepOut);
  if (!inMs || !outMs || outMs <= inMs) {
    log('[sleep] 数据不完整: ' + JSON.stringify(j.summary));
    return { ok: false, error: '睡眠记录里没有起止时间', summary: j.summary, raw: j };
  }
  sleep = { sleepIn: inMs, sleepOut: outMs, at: Date.now(), source: 'watch', day: s.day, totalMinutes: s.totalMinutes };
  log(`[sleep] ${new Date(inMs).toLocaleString()} -> ${new Date(outMs).toLocaleString()}`);
  pushState();
  return { ok: true, sleep };
}

/** 记录「有人在活动」：键鼠有输入 或 房间有人 */
function touchActivity() {
  activity.lastSeen = Date.now();
}

/**
 * 没有手表数据时，用「房间无人 + 键鼠空闲」推断睡眠。
 *   夜间窗口内连续 onsetMinutes 没有任何活动 → 判定入睡
 *   重新出现活动 → 判定起床（进入 wakeRampMinutes 渐亮）
 * 推断结果写进同一个 sleep 对象，下游逻辑完全复用。
 */
function updateInferredSleep() {
  const cfgSleep = config.sleep;
  const inf = cfgSleep?.infer;
  if (!cfgSleep?.enabled || !inf?.enabled) return;
  if (sleep && sleep.source !== 'inferred') return; // 真实手表数据优先

  const now = Date.now();
  const idleMin = (now - activity.lastSeen) / 60000;
  const d = new Date();
  const nowMin = d.getHours() * 60 + d.getMinutes();
  const wakeSec = Math.min(600, Math.max(5, Number(inf.wakeSeconds) || 60));

  if (!sleep || sleep.sleepOut) {
    if (sleep?.sleepOut && now - sleep.sleepOut > 3 * 3600_000) {
      sleep = null;
      pushState();
    }

    // 标定过「床」的话，必须床那边有人才可能判睡着（避免坐在书桌前被当成睡觉）
    const bed = Array.isArray(config.zones?.bed) ? config.zones.bed : [];
    const inBed = bed.length === 0 || bed.some((z) => (room?.occupied || []).includes(z));

    // 夜间窗口内空闲够久 → 入睡（涵盖「起夜后又睡回去」）
    if (inBed && inferSleepDecision(inf, idleMin, nowMin)) {
      sleep = { sleepIn: activity.lastSeen, sleepOut: null, at: now, source: 'inferred' };
      log(`[sleep] 推断入睡：已 ${Math.round(idleMin)} 分钟无活动，位置 ${(room?.occupied || []).join(',') || '空'}`);
      pushState();
    }
    return;
  }

  // 正在睡：只有「真的在动」才算醒 ——
  //   键鼠有输入，或者分区图连续两次轮询都在变（翻个身只是 1 次，不该算醒）
  const kbActive = presenceActive(config, presence, Date.now());
  const zoneMoving = Number(room?.streak || 0) >= 2;
  if (kbActive || zoneMoving) {
    sleep = { ...sleep, sleepOut: now };
    log(`[sleep] 推断起床（${kbActive ? '键鼠' : '在房间里走动'}）`);
    pushState();
  }
}

function pushState() {  broadcast('state', snapshot());
}

/** 局域网里能访问到的地址，给手机遥控/扫码用 */
async function lanUrls() {
  const os = await import('node:os');
  const out = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${actualPort}/`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- HTTP 工具

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function serveStatic(res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  let abs = path.normalize(path.join(PUBLIC, rel));
  if (!abs.startsWith(PUBLIC)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  // 无扩展名的路径按 .html 处理：/config -> /config.html
  if (!path.extname(abs)) abs += '.html';
  try {
    const st = await fsp.stat(abs);
    if (st.isDirectory()) return serveStatic(res, path.join(rel, 'index.html'));
    const ext = path.extname(abs).toLowerCase();
    const body = await fsp.readFile(abs);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
  }
}

// ---------------------------------------------------------------- 路由

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  try {
    if (p === '/api/health') {
      return json(res, 200, { ok: true, uptimeSec: snapshot().uptimeSec, port: actualPort, lan: await lanUrls() });
    }

    if (p === '/api/config') {
      if (req.method === 'GET') return json(res, 200, config);
      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = JSON.parse(await readBody(req));
        const next = req.method === 'PUT' ? sanitizeConfig(body) : sanitizeConfig(deepMerge(config, body));
        config = next;
        await saveConfig();
        roomLink.ensure(config.linkage);
        log('config updated via', req.method);
        pushState();
        return json(res, 200, config);
      }
      res.writeHead(405).end();
      return;
    }

    if (p === '/api/state' && req.method === 'GET') {
      return json(res, 200, snapshot());
    }

    // 临时亮度覆盖：{"level":0.2,"minutes":30}
    if (p === '/api/override' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body?.clear) {
        override = null;
      } else {
        const level = Math.min(1, Math.max(0, Number(body?.level)));
        const minutes = Math.min(1440, Math.max(0.2, Number(body?.minutes ?? 60)));
        if (!Number.isFinite(level)) return json(res, 400, { error: 'level required' });
        override = { level, until: Date.now() + minutes * 60_000 };
      }
      await saveState();
      log('override', JSON.stringify(override));
      pushState();
      return json(res, 200, { ok: true, override });
    }

    if (p === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write('retry: 2000\n\n');
      sseClients.add(res);
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
      const ka = setInterval(() => {
        try {
          res.write(': keepalive\n\n');
        } catch {
          /* ignore */
        }
      }, 20_000);
      req.on('close', () => {
        clearInterval(ka);
        sseClients.delete(res);
      });
      return;
    }

    // 演示/验证推断睡眠：把「最后活动时间」往回拨，并临时放宽夜间窗口
    if (p === '/api/sleep/infer-demo' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const idle = Math.min(600, Math.max(1, Number(body.idleMinutes) || 60));
      const prevSleep = sleep;
      activity.lastSeen = Date.now() - idle * 60000;

      const inf = config.sleep.infer;
      const saved = { from: inf.from, to: inf.to };
      try {
        inf.from = '00:00';
        inf.to = '23:59';
        sleep = null; // 从「没在睡」开始推
        updateInferredSleep();
        // 演示时把入睡时间往前挪一点，让压暗立刻可见
        if (sleep && !sleep.sleepOut) {
          sleep.sleepIn = Date.now() - (Number(config.sleep.graceMinutes) + 1) * 60_000;
        }
      } finally {
        inf.from = saved.from;
        inf.to = saved.to;
      }
      pushState();
      const out = { ok: !!sleep, sleep, level: snapshot().level, previous: prevSleep };
      return json(res, 200, out);
    }

    // 手表睡眠：读回 / 测试注入
    if (p === '/api/sleep/refresh' && req.method === 'POST') {
      return json(res, 200, await refreshSleep());
    }

    if (p === '/api/sleep/test' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body?.clear) {
        sleep = null;
      } else {
        const inMs = toMs(body.sleepIn);
        const outMs = toMs(body.sleepOut);
        if (!inMs || !outMs || outMs <= inMs) return json(res, 400, { error: 'sleepIn/sleepOut 无效' });
        sleep = { sleepIn: inMs, sleepOut: outMs, at: Date.now(), source: 'test' };
      }
      log('sleep test', JSON.stringify(sleep));
      pushState();
      return json(res, 200, { ok: true, sleep, level: snapshot().level });
    }

    // 分区标定：把「此刻有人」的格子记成床 / 走道
    if (p === '/api/zones/label' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const name = body?.name === 'hall' ? 'hall' : body?.name === 'bed' ? 'bed' : null;
      if (!name) return json(res, 400, { error: 'name must be bed or hall' });

      const occupied = Array.isArray(room?.occupied) ? room.occupied.slice() : [];
      const explicit = Array.isArray(body?.zones) ? body.zones.map((z) => String(z).toUpperCase()) : null;
      const chosen = explicit || occupied;

      if (body?.clear) {
        config.zones[name] = [];
      } else {
        if (!chosen.length) return json(res, 409, { error: '现在没有任何分区有人，站到目标位置再点一次' });
        config.zones[name] = chosen;
      }
      await saveConfig();
      log(`[zones] ${name} = ${JSON.stringify(config.zones[name])}`);
      pushState();
      return json(res, 200, { ok: true, zones: config.zones, occupied });
    }

    // 房间联动的观测与测试
    if (p === '/api/linkage/events' && req.method === 'GET') {
      return json(res, 200, {
        events: roomLink.events(),
        enabled: !!config.linkage.enabled,
        did: config.linkage.did,
        zones: room?.zones || null,
        occupied: room?.occupied || [],
        changedAt: room?.changedAt || 0,
      });
    }

    if (p === '/api/linkage/simulate' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      if (body?.clear || body?.value === null || body?.value === undefined) {
        roomSim = null;
      } else {
        const value = Number(body.value);
        const seconds = Math.min(300, Math.max(5, Number(body.seconds) || 30));
        if (!Number.isFinite(value)) return json(res, 400, { error: 'value required' });
        roomSim = { value, until: Date.now() + seconds * 1000 };
        roomLink.markTest(value);
      }
      log('linkage simulate', JSON.stringify(roomSim));

      const now = new Date();
      const nowMs = Date.now();
      const withRoom = effectiveLevel(config, now, override, nowMs, 0, presence, effectiveRoom(nowMs));
      // 假设「没人」时的亮度：value 用一个不可能等于 occupiedValue 的值
      const withoutRoom = effectiveLevel(config, now, override, nowMs, 0, presence, { ...(room || {}), value: -1, ok: true, at: nowMs });

      pushState();
      return json(res, 200, {
        ok: true,
        room: effectiveRoom(nowMs),
        level: withRoom,
        levelWithoutLinkage: withoutRoom,
      });
    }

    // 宿主上报系统空闲时间，用来判断人还在不在电脑前
    if (p === '/api/presence' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const idleSeconds = Number(body?.idleSeconds);
      if (!Number.isFinite(idleSeconds) || idleSeconds < 0) return json(res, 400, { error: 'idleSeconds required' });
      presence = { idleSeconds: Math.round(idleSeconds), at: Date.now() };
      if (presence.idleSeconds <= 120) touchActivity();
      broadcast('presence', presence);
      return json(res, 200, { ok: true, level: snapshot().level });
    }

    // 显示桌面（Win+D 的效果）：RDP 重连后把所有窗口最小化，露出壁纸上的时钟。
    // 必须在本会话里执行 —— COM 的 Shell.Application 只作用于当前会话。
    if (p === '/api/desktop/show' && req.method === 'POST') {
      const script = path.join(ROOT, 'tools', 'show-desktop.ps1');
      const out = await new Promise((resolve) => {
        let done = false;
        const finish = (v) => {
          if (!done) {
            done = true;
            resolve(v);
          }
        };
        let child;
        try {
          child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
            windowsHide: true,
            timeout: 15000,
          });
        } catch (err) {
          return finish({ ok: false, error: String(err) });
        }
        let text = '';
        child.stdout.on('data', (d) => (text += d));
        child.stderr.on('data', (d) => (text += d));
        child.on('error', (err) => finish({ ok: false, error: String(err) }));
        child.on('close', (code) => finish({ ok: code === 0, code, out: text.trim().slice(0, 300) }));
      });
      log(`[desktop] 显示桌面: ${out.ok ? 'ok' : 'failed'}`);
      return json(res, 200, out);
    }

    // 页面内提示（供米家联动 / 远程用）
    if (p === '/api/message' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const text = String(body?.text || '').slice(0, 200);
      const seconds = Math.min(60, Math.max(1, Number(body?.seconds ?? 6)));
      if (!text) return json(res, 400, { error: 'text required' });
      broadcast('notice', { text, seconds });
      return json(res, 200, { ok: true });
    }

    if (p === '/api/schedule/preview' && req.method === 'GET') {
      const out = [];
      for (let m = 0; m < 1440; m += 15) {
        const d = new Date();
        d.setHours(0, m, 0, 0);
        out.push({ time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, level: effectiveLevel(config, d, null) });
      }
      return json(res, 200, out);
    }

    if (p.startsWith('/api/watch/')) {
      if (p === '/api/watch/status' && req.method === 'GET') return json(res, 200, await watch.status());

      if (p === '/api/watch/qr') {
        const buf = await watch.qr();
        if (!buf) return json(res, 404, { error: 'no qr' });
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': buf.length, 'cache-control': 'no-store' });
        return res.end(buf);
      }

      if (req.method === 'POST') {
        if (p === '/api/watch/start') return json(res, 200, await watch.start());
        if (p === '/api/watch/sleep') return json(res, 200, await watch.readSleep());
      }
      return json(res, 404, { error: 'unknown watch api' });
    }

    if (p.startsWith('/api/xiaomi/')) {
      if (p === '/api/xiaomi/status' && req.method === 'GET') return json(res, 200, xiaomi.snapshot());

      if (p === '/api/xiaomi/qr') {
        const buf = await xiaomi.qrFile();
        if (!buf) return json(res, 404, { error: 'no qr' });
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': buf.length,
          'cache-control': 'no-store',
        });
        return res.end(buf);
      }

      if (req.method === 'POST') {
        const raw = await readBody(req);
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          body = {};
        }

        if (p === '/api/xiaomi/start') return json(res, 200, await xiaomi.start(!!body.restart));
        if (p === '/api/xiaomi/wait') return json(res, 200, await xiaomi.wait());
        if (p === '/api/xiaomi/devices') return json(res, 200, await xiaomi.listDevices());
        if (p === '/api/xiaomi/bind') return json(res, 200, await xiaomi.bindGateway(body.did));
      }
      return json(res, 404, { error: 'unknown xiaomi api' });
    }

    if (p.startsWith('/api/')) return json(res, 404, { error: 'unknown api' });

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(res, p);

    res.writeHead(405).end();
  } catch (err) {
    log('request error', String(err?.stack || err));
    try {
      json(res, 500, { error: String(err?.message || err) });
    } catch {
      /* ignore */
    }
  }
});

// ---------------------------------------------------------------- 启动

// Windows 上 Hyper-V/WSL 会动态保留端口段，被圈进去的端口 listen 会报 EACCES。
// 所以按候选表逐个试，成功的写进 runtime-port.txt，启动器读它。
const PORT_FILE = path.join(ROOT, 'runtime-port.txt');
const CANDIDATES = [7781, 7782, 7783, 18181, 8686, 9717, 12345, 23456, 34567];
let actualPort = 0;

function probe(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 700 }, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function tryListen(port) {
  return new Promise((resolve) => {
    const onError = () => {
      server.off('listening', onListening);
      resolve(false);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function readPortFile() {
  try {
    const n = Number((await fsp.readFile(PORT_FILE, 'utf8')).trim());
    return Number.isInteger(n) && n > 1024 && n < 65536 ? n : null;
  } catch {
    return null;
  }
}

async function start() {
  const preferred = await readPortFile();
  const order = [];
  for (const p of [Number(process.env.CLOCK_PORT) || 0, preferred, PORT, ...CANDIDATES]) {
    if (p && !order.includes(p)) order.push(p);
  }

  for (const p of order) {
    if (await probe(p)) {
      log(`already running on ${HOST}:${p}, exiting`);
      process.exit(0);
    }
  }

  for (const p of order) {
    if (await tryListen(p)) {
      actualPort = p;
      break;
    }
    log(`port ${p} unavailable`);
  }

  if (!actualPort) {
    log('no usable port found, giving up');
    process.exit(1);
  }

  await fsp.writeFile(PORT_FILE, String(actualPort), 'utf8');
  log(`deskclock listening on http://${HOST}:${actualPort}`);

  if (HOST === '0.0.0.0' || HOST === '::') {
    const os = await import('node:os');
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs || []) {
        if (a.family === 'IPv4' && !a.internal) log(`LAN: http://${a.address}:${actualPort}/  (${name})`);
      }
    }
  }
}

await loadConfig();
roomLink.ensure(config.linkage);
await start();

// 临时亮度到期自动清除
setInterval(() => {
  if (override && override.until <= Date.now()) {
    override = null;
    saveState().catch(() => {});
    pushState();
  }
}, 30_000).unref?.();

// 手表睡眠记录：有授权就每 20 分钟刷一次
async function refreshSleepIfPossible() {
  if (!config.sleep?.enabled) return;
  try {
    const st = await watch.status();
    if (!st.hasToken) return;
    await refreshSleep();
  } catch (err) {
    log('[sleep] 定时刷新失败: ' + (err.message || err));
  }
}
// 手表睡眠记录：SDK 只能读「亲友共享」的数据，读不到自己 → 不做定时拉取。
// 手动「读取睡眠」按钮仍然保留（/api/sleep/refresh），万一以后有可用数据源。

// 没有手表数据时，每 30 秒更新一次「推断睡眠」
setInterval(updateInferredSleep, 30_000).unref?.();

server.on('error', (err) => {
  log('server error', String(err?.message || err));
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    log('shutting down', sig);
    try {
      roomLink.stop();
      watch.stop();
    } catch {
      /* ignore */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
