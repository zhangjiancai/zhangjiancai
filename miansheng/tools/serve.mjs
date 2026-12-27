/* 眠声本地服务：静态 PWA + 米家温湿度计 / Mi Fitness 只读桥。
 * 绑定 127.0.0.1，手机通过 Tailscale Serve / Cloudflare Tunnel 等 HTTPS 反代访问。
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MijiaBridge } from './mijia.mjs';
import { WatchBridge } from './watch.mjs';
import { WechatBridge, MAX_REPORT_BYTES } from './wechat.mjs';
import { BackgroundStore } from './background-store.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const portArg = args.find((a) => /^\d+$/.test(a));
const port = Number(portArg || process.env.PORT || 8778);
const host = process.env.HOST || '127.0.0.1';

function readConfig() {
  const defaults = {
    mijia: {
      enabled: true,
      gatewayDir: path.resolve(root, '..', 'deskclock', 'gateway'),
      sensorDid: '',
      lightDid: ''
    },
    watch: {
      enabled: true,
      python: path.resolve(root, '..', 'deskclock', 'venv', 'Scripts', 'python.exe'),
      token: path.resolve(root, '..', 'deskclock', 'runtime', 'watch-token.json'),
      script: path.join(root, 'tools', 'watch_bridge.py')
    },
    wechat: {
      enabled: true,
      bridgeDir: process.env.WECHAT_BRIDGE_DIR || path.join(os.homedir(), 'deepseek-harness', 'wechat-bridge')
    }
  };
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(path.join(root, 'integration.json'), 'utf8'));
  } catch { /* optional */ }
  const cfg = {
    mijia: { ...defaults.mijia, ...(fileCfg.mijia || {}) },
    watch: { ...defaults.watch, ...(fileCfg.watch || {}) },
    wechat: { ...defaults.wechat, ...(fileCfg.wechat || {}) }
  };
  if (process.env.MIJIA_GATEWAY_DIR) cfg.mijia.gatewayDir = process.env.MIJIA_GATEWAY_DIR;
  if (process.env.MIJIA_SENSOR_DID) cfg.mijia.sensorDid = process.env.MIJIA_SENSOR_DID;
  // 人在传感器（光照）的 DID；留空则按模型/名称自动发现。
  if (process.env.MIJIA_LIGHT_DID) cfg.mijia.lightDid = process.env.MIJIA_LIGHT_DID;
  if (process.env.WATCH_PYTHON) cfg.watch.python = process.env.WATCH_PYTHON;
  if (process.env.WATCH_TOKEN) cfg.watch.token = process.env.WATCH_TOKEN;
  if (process.env.WATCH_SCRIPT) cfg.watch.script = process.env.WATCH_SCRIPT;
  if (process.env.WECHAT_BRIDGE_DIR) cfg.wechat.bridgeDir = process.env.WECHAT_BRIDGE_DIR;
  return cfg;
}

const cfg = readConfig();
const mijia = cfg.mijia.enabled
  ? new MijiaBridge({ gatewayDir: cfg.mijia.gatewayDir, sensorDid: cfg.mijia.sensorDid, lightDid: cfg.mijia.lightDid })
  : null;
const watch = cfg.watch.enabled
  ? new WatchBridge({ python: cfg.watch.python, token: cfg.watch.token, script: cfg.watch.script })
  : null;
const wechat = cfg.wechat.enabled ? new WechatBridge({ root, bridgeDir: cfg.wechat.bridgeDir }) : null;
const pushToken = randomBytes(24).toString('hex');
const BODY_LIMIT = Math.ceil(MAX_REPORT_BYTES * 1.4) + 8192;
const background = new BackgroundStore({
  dir: process.env.MIANSHENG_BACKGROUND_DIR || path.join(root, 'logs', 'background')
});
background.ensure();

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wav': 'audio/wav',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function pushAuthorized(req) {
  const given = String(req.headers['x-miansheng-push'] || '');
  const a = Buffer.from(given);
  const b = Buffer.from(pushToken);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, done = false;
    const fail = (status, code, error) => {
      if (done) return;
      done = true;
      const e = new Error(error);
      e.status = status;
      e.code = code;
      reject(e);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) { fail(413, 'payload_too_large', '请求体过大'); req.resume(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      let parsed;
      try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
      catch { fail(400, 'bad_json', '请求体不是有效 JSON'); return; }
      done = true;
      resolve(parsed);
    });
    req.on('error', () => fail(400, 'body_error', '读取请求体失败'));
  });
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') {
    sendJson(res, 200, { ok: true, app: 'miansheng', version: 4, now: new Date().toISOString() });
    return true;
  }

  if (p === '/api/integrations') {
    sendJson(res, 200, {
      ok: true,
      available: !!(mijia || watch),
      server: { now: Date.now(), version: 4 },
      mijia: mijia ? { ...mijia.status(), enabled: true } : { enabled: false, configured: false },
      watch: watch ? { ...watch.status(), enabled: true } : { enabled: false, configured: false },
      wechat: wechat ? { ...wechat.status(), enabled: true } : { enabled: false, configured: false }
    });
    return true;
  }

  if (p === '/api/mijia/environment') {
    if (!mijia) { sendJson(res, 200, { ok: false, code: 'disabled', error: '米家桥已关闭' }); return true; }
    const force = url.searchParams.get('refresh') === '1';
    const data = await mijia.read({ force });
    sendJson(res, 200, data);
    return true;
  }

  if (p === '/api/watch/sleep' || p === '/api/watch/latest') {
    if (!watch) { sendJson(res, 200, { ok: false, code: 'disabled', error: '手表桥已关闭' }); return true; }
    const days = Math.max(1, Math.min(30, Number(url.searchParams.get('days') || 7)));
    const start = url.searchParams.get('start') || '';
    const end = url.searchParams.get('end') || '';
    const force = url.searchParams.get('refresh') === '1';
    const data = await watch.read({ days, start, end, force });
    if (p === '/api/watch/latest' && data.ok) {
      sendJson(res, 200, { ...data, latest: data.records?.[0] || null });
      return true;
    }
    sendJson(res, 200, data);
    return true;
  }

  if (p.startsWith('/api/background/')) {
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, code: 'bad_origin', error: '只允许同源页面访问后台守夜服务' });
      return true;
    }
    if (p === '/api/background/status' && req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        ...background.getStatus(),
        settings: background.getSettings(),
        lease: background.getLease()
      });
      return true;
    }
    if (p === '/api/background/settings' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, ...background.getSettings() });
      return true;
    }
    if (p === '/api/background/settings' && req.method === 'POST') {
      try {
        const body = await readBody(req, 256 * 1024);
        const saved = background.saveSettings(body?.settings ?? body);
        sendJson(res, 200, { ok: true, ...saved });
      } catch (err) {
        sendJson(res, Number(err?.status) || 500, { ok: false, code: err?.code || 'settings_error', error: String(err?.message || '设置保存失败').slice(0, 300) });
      }
      return true;
    }
    if (p === '/api/background/reports' && req.method === 'GET') {
      const reports = background.listReports();
      sendJson(res, 200, { ok: true, reports, now: Date.now() });
      return true;
    }
    if (p === '/api/background/report' && req.method === 'POST') {
      try {
        const body = await readBody(req, 16 * 1024 * 1024);
        const saved = background.addReport(body?.report, body?.clips || []);
        sendJson(res, 200, { ok: true, ...saved });
      } catch (err) {
        sendJson(res, Number(err?.status) || 500, { ok: false, code: err?.code || 'report_error', error: String(err?.message || '后台报告保存失败').slice(0, 300) });
      }
      return true;
    }
    if (p === '/api/background/ack' && req.method === 'POST') {
      try {
        const body = await readBody(req, 32 * 1024);
        const removed = background.ackReport(body?.id);
        sendJson(res, 200, { ok: true, removed, pendingReports: background.pendingCount() });
      } catch (err) {
        sendJson(res, Number(err?.status) || 500, { ok: false, code: err?.code || 'ack_error', error: String(err?.message || '报告确认失败').slice(0, 300) });
      }
      return true;
    }
    if (p === '/api/background/lease' && req.method === 'POST') {
      try {
        const body = await readBody(req, 32 * 1024);
        const lease = background.setLease({ active: body?.active === true, sessionId: body?.sessionId, tabId: body?.tabId });
        sendJson(res, 200, { ok: true, lease });
      } catch (err) {
        sendJson(res, Number(err?.status) || 500, { ok: false, code: err?.code || 'lease_error', error: String(err?.message || '前台录音状态保存失败').slice(0, 300) });
      }
      return true;
    }
    sendJson(res, 404, { ok: false, code: 'not_found', error: 'unknown background api' });
    return true;
  }

  if (p === '/api/morning/report' && req.method === 'POST') {
    if (!sameOrigin(req)) {
      sendJson(res, 403, { ok: false, code: 'bad_origin', error: '只允许同源页面归档报告' });
      return true;
    }
    try {
      const body = await readBody(req, 16 * 1024 * 1024);
      const saved = background.archiveReport(body?.report, 'foreground');
      sendJson(res, 200, { ok: true, ...saved });
    } catch (err) {
      sendJson(res, Number(err?.status) || 500, {
        ok: false, code: err?.code || 'archive_error',
        error: String(err?.message || '报告归档失败').slice(0, 300)
      });
    }
    return true;
  }

  if (p.startsWith('/api/')) {
    if (p === '/api/wechat/status' && req.method === 'GET') {
      if (!wechat) { sendJson(res, 200, { ok: false, enabled: false, configured: false, error: '微信推送已在配置里关闭' }); return true; }
      if (!sameOrigin(req)) { sendJson(res, 403, { ok: false, code: 'bad_origin', error: '只允许同源页面访问' }); return true; }
      sendJson(res, 200, { ...wechat.status(), pushToken });
      return true;
    }
    if (p === '/api/wechat/report' && req.method === 'POST') {
      if (!wechat) { sendJson(res, 503, { ok: false, code: 'disabled', error: '微信推送已关闭' }); return true; }
      if (!sameOrigin(req) || !pushAuthorized(req)) {
        sendJson(res, 403, { ok: false, code: 'forbidden', error: '同源校验或会话推送令牌无效，刷新页面后再试' });
        return true;
      }
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
        sendJson(res, 415, { ok: false, code: 'bad_content_type', error: '只接受 application/json' });
        return true;
      }
      try {
        const body = await readBody(req);
        const result = await wechat.sendReport(body || {});
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, Number(err?.status) || 500, { ok: false, code: err?.code || 'push_error', error: String(err?.message || '微信发送失败').slice(0, 400) });
      }
      return true;
    }
    sendJson(res, 404, { ok: false, code: 'not_found', error: 'unknown api' });
    return true;
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch { res.writeHead(400); res.end('bad request'); return; }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); res.end('bad request'); return; }

  try {
    if (await handleApi(req, res, url)) {
      if (process.env.LOG !== '0') console.log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
      return;
    }
  } catch (err) {
    console.error('[api]', err?.message || err);
    sendJson(res, 500, { ok: false, code: 'server_error', error: String(err?.message || err).slice(0, 300) });
    return;
  }

  // 配置里的路径不对外；其余静态资源照常。
  if (pathname === '/integration.json' || pathname.startsWith('/.')) {
    res.writeHead(404); res.end('not found'); return;
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const file = path.join(root, path.normalize(pathname).replace(/^([/\\])+/, ''));
  if (!file.startsWith(root + path.sep) && file !== root) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 ' + pathname);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
      'Service-Worker-Allowed': '/',
      'Accept-Ranges': 'none'
    });
    res.end(buf);
    if (process.env.LOG !== '0') {
      console.log(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });
});

server.listen(port, host, () => {
  console.log(`眠声已就绪: http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/`);
  console.log(`数据源: 米家 ${mijia?.configured() ? '已配置' : '未配置'} · 手表 ${watch?.configured() ? '已配置' : '未配置'}`);
  console.log('麦克风权限在 localhost 上最稳；手机请通过 HTTPS 访问。按 Ctrl+C 停止。');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${port} 已被占用。可能已经有一个眠声在运行，直接打开 http://127.0.0.1:${port}/`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
