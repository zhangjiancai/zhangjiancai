// 小米运动健康（手表/手环）授权桥。
//
// 真正干活的是 tools/watch_login.py（mi-fitness SDK）。这里只负责：
//   - 拉起/复用一个登录进程
//   - 读它落盘的状态和二维码
//   - 给前端一个稳定的接口
//
// 只做授权，不读健康数据；读数据由 watch_sleep.py 另行发起。

import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function createWatchBridge(rootDir, log = () => {}) {
  const runtime = path.join(rootDir, 'runtime');
  const stateFile = path.join(runtime, 'watch-login.json');
  const qrFile = path.join(runtime, 'watch-qr.png');
  const tokenFile = path.join(runtime, 'watch-token.json');
  const script = path.join(rootDir, 'tools', 'watch_login.py');
  const python =
    process.env.WATCH_PYTHON || path.join(rootDir, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', 'python.exe');

  let child = null;
  let readyCache = null;

  async function checkReady() {
    if (readyCache !== null) return readyCache;
    try {
      await fsp.access(python);
      await fsp.access(script);
      readyCache = true;
    } catch {
      readyCache = false;
    }
    return readyCache;
  }

  async function readState() {
    try {
      return JSON.parse(await fsp.readFile(stateFile, 'utf8'));
    } catch {
      return null;
    }
  }

  async function hasToken() {
    try {
      await fsp.access(tokenFile);
      return true;
    } catch {
      return false;
    }
  }

  async function status() {
    const state = await readState();
    const token = await hasToken();
    return {
      ready: await checkReady(),
      running: !!child,
      hasToken: token,
      phase: token ? 'authenticated' : state?.phase || 'idle',
      state,
      updatedAt: Date.now(),
    };
  }

  function start() {
    if (child) return status();
    if (!readyCache) {
      log('[watch] 缺少 python 或脚本，跳过');
      return status();
    }
    child = spawn(python, [script], {
      cwd: rootDir,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', WATCH_LOGIN_WAIT: process.env.WATCH_LOGIN_WAIT || '300' },
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      const t = String(d).trim();
      if (t) log('[watch] ' + t.slice(0, 250));
    });
    child.stderr.on('data', (d) => {
      const t = String(d).trim();
      // SDK 的日志带时间戳且很吵，只留报错相关的
      if (t && /error|Error|失败|Traceback/.test(t)) log('[watch] ' + t.slice(0, 250));
    });
    child.on('exit', (code) => {
      child = null;
      log('[watch] 登录进程退出 code=' + code);
    });
    log('[watch] 已启动扫码登录');
    return status();
  }

  async function qr() {
    try {
      return await fsp.readFile(qrFile);
    } catch {
      return null;
    }
  }

  /** 读最近一晚睡眠（只读）。返回 {ok, sleepIn, sleepOut, durationMin, ...} */
  async function readSleep() {
    if (!(await hasToken())) {
      return { ok: false, error: '还没有授权，请先扫码' };
    }
    const script2 = path.join(rootDir, 'tools', 'watch_sleep.py');
    try {
      await fsp.access(script2);
    } catch {
      return { ok: false, error: '缺少 tools/watch_sleep.py' };
    }
    return new Promise((resolve) => {
      let out = '';
      let err = '';
      const p = spawn(python, [script2], { cwd: rootDir, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
      const timer = setTimeout(() => {
        try {
          p.kill();
        } catch {
          /* ignore */
        }
      }, 60_000);
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('exit', (code) => {
        clearTimeout(timer);
        try {
          const j = JSON.parse(String(out).trim().split(/\r?\n/).filter(Boolean).pop() || '{}');
          resolve(j);
        } catch {
          resolve({ ok: false, error: `解析失败 code=${code}`, raw: String(out).slice(0, 300), stderr: String(err).slice(0, 300) });
        }
      });
      p.on('error', (e) => {
        clearTimeout(timer);
        resolve({ ok: false, error: String(e.message || e) });
      });
    });
  }

  return { status, start, qr, readSleep, stop: () => { try { child?.kill(); } catch { /* ignore */ } child = null; } };
}
