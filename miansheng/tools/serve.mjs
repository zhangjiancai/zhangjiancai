/* 眠声本地服务：静态 PWA + 米家温湿度计 / Mi Fitness 只读桥。
 * 绑定 127.0.0.1，手机通过 Tailscale Serve / Cloudflare Tunnel 等 HTTPS 反代访问。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MijiaBridge } from './mijia.mjs';
import { WatchBridge } from './watch.mjs';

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
    }
  };
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(path.join(root, 'integration.json'), 'utf8'));
  } catch { /* optional */ }
  const cfg = {
    mijia: { ...defaults.mijia, ...(fileCfg.mijia || {}) },
    watch: { ...defaults.watch, ...(fileCfg.watch || {}) }
  };
  if (process.env.MIJIA_GATEWAY_DIR) cfg.mijia.gatewayDir = process.env.MIJIA_GATEWAY_DIR;
  if (process.env.MIJIA_SENSOR_DID) cfg.mijia.sensorDid = process.env.MIJIA_SENSOR_DID;
  // 人在传感器（光照）的 DID；留空则按模型/名称自动发现。
  if (process.env.MIJIA_LIGHT_DID) cfg.mijia.lightDid = process.env.MIJIA_LIGHT_DID;
  if (process.env.WATCH_PYTHON) cfg.watch.python = process.env.WATCH_PYTHON;
  if (process.env.WATCH_TOKEN) cfg.watch.token = process.env.WATCH_TOKEN;
  if (process.env.WATCH_SCRIPT) cfg.watch.script = process.env.WATCH_SCRIPT;
  return cfg;
}

const cfg = readConfig();
const mijia = cfg.mijia.enabled
  ? new MijiaBridge({ gatewayDir: cfg.mijia.gatewayDir, sensorDid: cfg.mijia.sensorDid, lightDid: cfg.mijia.lightDid })
  : null;
const watch = cfg.watch.enabled
  ? new WatchBridge({ python: cfg.watch.python, token: cfg.watch.token, script: cfg.watch.script })
  : null;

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

async function handleApi(req, res, url) {
  const p = url.pathname;
  if (p === '/api/health') {
    sendJson(res, 200, { ok: true, app: 'miansheng', version: 2, now: new Date().toISOString() });
    return true;
  }

  if (p === '/api/integrations') {
    sendJson(res, 200, {
      ok: true,
      available: !!(mijia || watch),
      server: { now: Date.now(), version: 2 },
      mijia: mijia ? { ...mijia.status(), enabled: true } : { enabled: false, configured: false },
      watch: watch ? { ...watch.status(), enabled: true } : { enabled: false, configured: false }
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

  if (p.startsWith('/api/')) {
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
