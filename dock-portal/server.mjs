import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BRAND,
  DATA_DIR,
  FFT_DIR,
  HOST,
  LAN_TLS_DOCK_PORT,
  PORT,
  PUBLIC_DIR,
  VERSION,
  ensureDataDirs,
} from './src/config.mjs';
import {
  COOKIE_NAME,
  LAN_TLS_COOKIE_NAME,
  LoginLimiter,
  clearSessionCookieHeader,
  clientIp,
  createHandoffTicket,
  createSession,
  getSessionFromRequest,
  isSecureRequest,
  sessionCookieHeader,
  sessionCookieName,
  verifyAccessKey,
  verifyCsrf,
  verifyHandoffTicket,
} from './src/auth.mjs';
import { getAccessKey, getSessionSecret, loadSettings, saveSettings, ensureRuntime } from './src/store.mjs';
import { validatePreferencePatch, PreferenceError } from './src/preferences.mjs';
import { buildDashboard } from './src/dashboard.mjs';
import { getEnergySnapshot } from './src/energy.mjs';
import { ActionError, maybeAutoStartTools, performAction } from './src/actions.mjs';
import { getHostError, getNetworkInfo, getWindowsServices, initHost, parseDshLinks, shutdownHost } from './src/system.mjs';
import { loadToolOptions } from './src/tool-options.mjs';
import { decorateWindowsServices } from './src/win-services.mjs';
import { requestContext } from './src/secure-context.mjs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.resolve(PUBLIC_DIR);
const FFT_ROOT = path.resolve(FFT_DIR);
const FFT_FILES = new Set(['index.html', 'dsp.js', 'shot-demo.png']);
const limiter = new LoginLimiter();
const MAX_BODY = 48 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
};

const PORTAL_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const FFT_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self' blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Only the embedded spectrum page may be the destination of the secure-entry
// handoff. Refuse absolute URLs, backslashes, control characters and lookalikes.
function safeSpectrumPath(raw) {
  if (typeof raw !== 'string' || raw.length > 200) return '';
  if (!raw.startsWith('/apps/spectrum/')) return '';
  if (raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return '';
  return raw;
}

function logInfo(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function logError(message, error) {
  const detail = error instanceof Error ? error.stack || error.message : String(error || '');
  console.error(`[${new Date().toISOString()}] ${message}${detail ? `\n${detail}` : ''}`);
}

function applyCommonHeaders(res, { fft = false, html = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', fft ? 'camera=(), microphone=(self), geolocation=()' : 'camera=(), microphone=(), geolocation=()');
  if (html) res.setHeader('Content-Security-Policy', fft ? FFT_CSP : PORTAL_CSP);
}

function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  applyCommonHeaders(res);
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  if (res.writableEnded) return;
  applyCommonHeaders(res);
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
  });
  res.end(body);
}

function redirect(res, location, status = 302) {
  if (res.writableEnded) return;
  applyCommonHeaders(res);
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store', 'Content-Length': 0 });
  res.end();
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY) throw new HttpError(413, '请求内容过大。');
    chunks.push(chunk);
  }
  if (total === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求内容不是有效的 JSON。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, '请求内容格式不正确。');
  return parsed;
}

function requireSession(req, res) {
  const session = getSessionFromRequest(req);
  if (!session) {
    sendJson(res, 401, { error: '请先登录。', code: 'unauthorized' });
    return null;
  }
  return session;
}

function requireCsrf(req, res, session) {
  if (!verifyCsrf(req, session)) {
    sendJson(res, 403, { error: '请求来源校验失败，请刷新页面后重试。', code: 'csrf' });
    return false;
  }
  return true;
}

function allowedMethods(req, res, methods) {
  if (methods.includes(req.method)) return true;
  res.setHeader('Allow', methods.join(', '));
  sendJson(res, 405, { error: '不支持的请求方法。' });
  return false;
}

function safeChild(base, relative) {
  const target = path.resolve(base, `.${path.sep}${relative}`);
  const prefix = `${path.resolve(base)}${path.sep}`;
  return target.startsWith(prefix) ? target : null;
}

function serveFile(req, res, file, { fft = false, html = false, cache = 'no-cache' } = {}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendText(res, 404, '页面不存在。');
  }
  if (!stat.isFile()) return sendText(res, 404, '页面不存在。');
  const ext = path.extname(file).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  let body;
  try {
    body = fs.readFileSync(file);
  } catch {
    return sendText(res, 500, '读取页面失败。');
  }
  applyCommonHeaders(res, { fft, html });
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(),
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
}

function servePortalShell(req, res) {
  serveFile(req, res, path.join(PUBLIC_ROOT, 'index.html'), { html: true, cache: 'no-store' });
}

function servePortalAsset(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return sendText(res, 400, 'Bad request');
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
    return sendText(res, 400, 'Bad request');
  }
  const relative = decoded.replace(/^\/+/, '');
  const target = safeChild(PUBLIC_ROOT, relative);
  if (!target) return sendText(res, 400, 'Bad request');
  const ext = path.extname(target).toLowerCase();
  if (!['.css', '.js', '.svg', '.ico', '.png', '.webp', '.woff2'].includes(ext)) return sendText(res, 404, '资源不存在。');
  serveFile(req, res, target);
}

function serveFft(req, res, pathname) {
  const stripped = pathname.replace(/^\/apps\/spectrum\/?/, '');
  let decoded;
  try {
    decoded = decodeURIComponent(stripped || 'index.html');
  } catch {
    return sendText(res, 400, 'Bad request');
  }
  if (!FFT_FILES.has(decoded)) return sendText(res, 404, '资源不存在。');
  const target = safeChild(FFT_ROOT, decoded);
  if (!target) return sendText(res, 400, 'Bad request');
  const html = decoded === 'index.html';
  serveFile(req, res, target, { fft: true, html });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method || 'GET';

  if (pathname === '/api/health') {
    if (!allowedMethods(req, res, ['GET'])) return;
    return sendJson(res, 200, { ok: true, app: 'dock', version: VERSION, now: new Date().toISOString() });
  }

  if (pathname === '/api/me') {
    if (!allowedMethods(req, res, ['GET'])) return;
    const session = getSessionFromRequest(req);
    return sendJson(res, 200, session ? { authenticated: true, csrf: session.csrf, brand: BRAND } : { authenticated: false, brand: BRAND });
  }

  if (pathname === '/api/auth/login') {
    if (!allowedMethods(req, res, ['POST'])) return;
    const ip = clientIp(req);
    const gate = limiter.check(ip);
    if (!gate.allowed) {
      const retryAfter = Math.max(1, gate.retryAfter || 60);
      res.setHeader('Retry-After', String(retryAfter));
      return sendJson(res, 429, { error: `尝试次数过多，请 ${retryAfter} 秒后再试。`, code: 'rate_limited', retryAfter });
    }
    const body = await readJsonBody(req);
    if (!verifyAccessKey(typeof body.key === 'string' ? body.key : '')) {
      limiter.fail(ip);
      return sendJson(res, 401, { error: '访问口令不正确，请检查后重试。', code: 'invalid_key' });
    }
    limiter.success(ip);
    const session = createSession();
    res.setHeader('Set-Cookie', sessionCookieHeader(session.cookieValue, {
      secure: isSecureRequest(req),
      maxAge: session.maxAge,
      name: sessionCookieName(req),
    }));
    return sendJson(res, 200, { ok: true, csrf: session.csrf, brand: BRAND });
  }

  if (pathname === '/api/auth/logout') {
    if (!allowedMethods(req, res, ['POST'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    if (!requireCsrf(req, res, session)) return;
    const name = sessionCookieName(req);
    const cleared = [clearSessionCookieHeader({ secure: isSecureRequest(req), name })];
    if (name === LAN_TLS_COOKIE_NAME) {
      // The HTTPS tab also reached the HTTP portal session on this host; end both.
      cleared.push(clearSessionCookieHeader({ secure: false, name: COOKIE_NAME }));
    }
    res.setHeader('Set-Cookie', cleared);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/dashboard') {
    if (!allowedMethods(req, res, ['GET'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    const dashboard = await buildDashboard({ session, context: requestContext(req) });
    return sendJson(res, 200, dashboard);
  }

  if (pathname === '/api/energy') {
    if (!allowedMethods(req, res, ['GET'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    try {
      const snapshot = await getEnergySnapshot({ force: url.searchParams.get('refresh') === '1' });
      return sendJson(res, 200, snapshot);
    } catch (error) {
      logError('读取实时功率失败', error);
      return sendJson(res, 502, { ok: false, error: '实时功率暂时不可用，请稍后重试。' });
    }
  }

  if (pathname === '/api/preferences') {
    if (!allowedMethods(req, res, ['PATCH'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    if (!requireCsrf(req, res, session)) return;
    const body = await readJsonBody(req);
    try {
      const patch = validatePreferencePatch(body);
      const preferences = saveSettings(patch);
      return sendJson(res, 200, { ok: true, preferences });
    } catch (error) {
      if (error instanceof PreferenceError) return sendJson(res, 400, { error: error.message });
      throw error;
    }
  }

  if (pathname === '/api/actions') {
    if (!allowedMethods(req, res, ['POST'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    if (!requireCsrf(req, res, session)) return;
    const body = await readJsonBody(req);
    if (typeof body.action !== 'string' || !body.action.trim()) {
      return sendJson(res, 400, { error: '缺少要执行的操作。' });
    }
    try {
      const result = await performAction(body.action, body.payload || {}, { ip: clientIp(req) });
      return sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof ActionError) return sendJson(res, error.status, { ok: false, error: error.message });
      throw error;
    }
  }

  if (pathname === '/api/windows/services') {
    if (!allowedMethods(req, res, ['GET'])) return;
    const session = requireSession(req, res);
    if (!session) return;
    try {
      const refresh = url.searchParams.get('refresh') === '1';
      const services = await getWindowsServices({ refresh: refresh || undefined });
      return sendJson(res, 200, { ok: true, services: decorateWindowsServices(services), fetchedAt: new Date().toISOString() });
    } catch (error) {
      logError('读取 Windows 服务列表失败', error);
      return sendJson(res, 502, { error: 'Windows 服务列表暂时不可用，请稍后重试。' });
    }
  }

  return sendJson(res, 404, { error: '接口不存在。' });
}

async function handleRequest(req, res) {
  const method = req.method || 'GET';
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (pathname.startsWith('/api/')) {
    await handleApi(req, res, url);
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') return sendText(res, 405, 'Method not allowed');

  // One-click DSH access: keep the rotating DSH token inside the server and only
  // hand out a short-lived redirect for an authenticated portal session.
  if (pathname === '/go/dsh') {
    const via = ['http', 'lanhttps', 'tailscale'].includes(url.searchParams.get('via')) ? url.searchParams.get('via') : 'http';
    const session = getSessionFromRequest(req);
    if (!session) return redirect(res, `/?next=${encodeURIComponent(`/go/dsh?via=${via}`)}`);
    const links = parseDshLinks();
    const targets = { http: links?.httpUrl, lanhttps: links?.lanHttpsUrl, tailscale: links?.httpsUrl };
    const destination = targets[via] || links?.httpUrl || links?.httpsUrl || '';
    if (!destination) return sendText(res, 503, 'DSH 入口尚未就绪，请稍后再试。');
    return redirect(res, destination);
  }

  // The spectrum tool needs a secure context for microphone access. A browser
  // on LAN HTTP cannot simply be "upgraded" in place, so mint a short-lived
  // ticket and continue on the HTTPS entry. The ticket expires after five
  // minutes, is bound to the authenticated session and carries one destination.
  if (pathname === '/go/secure') {
    const session = getSessionFromRequest(req);
    const destination = safeSpectrumPath(url.searchParams.get('to'));
    if (!destination) return sendText(res, 400, '入口参数无效。');
    if (!session) return redirect(res, `/?next=${encodeURIComponent(destination)}`);
    const lanIp = getNetworkInfo().lanIp || parseDshLinks()?.lanIp || '';
    if (!lanIp) return sendText(res, 503, '局域网安全入口尚未就绪，请稍后再试。');
    const ticket = createHandoffTicket(session, destination);
    return redirect(res, `https://${lanIp}:${LAN_TLS_DOCK_PORT}/__dock_handoff?ticket=${encodeURIComponent(ticket)}`);
  }

  if (pathname === '/__dock_handoff') {
    const handoff = verifyHandoffTicket(url.searchParams.get('ticket') || '');
    const next = safeSpectrumPath(handoff?.next);
    if (!handoff || !next) return redirect(res, `/?next=${encodeURIComponent('/apps/spectrum/')}`);
    const session = createSession();
    res.setHeader('Set-Cookie', sessionCookieHeader(session.cookieValue, {
      secure: isSecureRequest(req),
      maxAge: session.maxAge,
      name: sessionCookieName(req),
    }));
    return redirect(res, next);
  }

  if (pathname === '/apps/spectrum' || pathname === '/apps/spectrum/') {
    if (pathname === '/apps/spectrum') return redirect(res, `/apps/spectrum/${url.search}`);
    const session = getSessionFromRequest(req);
    if (!session) return redirect(res, `/?next=${encodeURIComponent(pathname + url.search)}`);
    if (loadToolOptions().spectrum.enabled === false) {
      return sendText(res, 503, '实时频谱仪当前已关闭。请回到渡口 DOCK 打开“全部工具”，在实时频谱仪的卡片上重新开启。');
    }
    return serveFft(req, res, pathname);
  }

  if (pathname.startsWith('/apps/spectrum/')) {
    const session = getSessionFromRequest(req);
    if (!session) return redirect(res, `/?next=${encodeURIComponent(pathname + url.search)}`);
    if (loadToolOptions().spectrum.enabled === false) {
      return sendText(res, 503, '实时频谱仪当前已关闭。请回到渡口 DOCK 打开“全部工具”，在实时频谱仪的卡片上重新开启。');
    }
    return serveFft(req, res, pathname);
  }

  if (pathname === '/' || pathname === '/index.html') return servePortalShell(req, res);

  if (pathname.startsWith('/assets/')) return servePortalAsset(req, res, pathname);

  if (['/favicon.svg', '/favicon.ico', '/apple-touch-icon.png', '/manifest.webmanifest'].includes(pathname)) {
    const target = safeChild(PUBLIC_ROOT, pathname.slice(1));
    if (!target) return sendText(res, 400, 'Bad request');
    return serveFile(req, res, target);
  }

  return sendText(res, 404, '页面不存在。');
}

ensureRuntime();
ensureDataDirs();
// Fail early with a clear message if the data directory is unusable.
getAccessKey();
getSessionSecret();

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    if (res.writableEnded) return;
    if (error instanceof HttpError) {
      if (!res.headersSent) sendJson(res, error.status, { error: error.message });
      else res.end();
      return;
    }
    logError(`${req.method} ${req.url?.split('?')[0] || ''} failed`, error);
    if (!res.headersSent) sendJson(res, 500, { error: '服务器开小差了，请稍后再试。' });
    else res.end();
  });
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') logError(`端口 ${PORT} 已被占用，导航站无法启动。`, error);
  else logError('HTTP 服务出错', error);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  logInfo(`渡口 DOCK ${VERSION} 已启动：http://${HOST}:${PORT}（数据目录：${DATA_DIR}）`);
  initHost()
    .then((snapshot) => logInfo(snapshot ? '主机状态助手已就绪。' : `主机状态助手首次采集失败：${getHostError() || '超时'}`))
    .catch((error) => logError('初始化主机状态助手失败', error));
  maybeAutoStartTools()
    .then((started) => {
      if (started) logInfo('已按设置自动启动眠声本机服务。');
    })
    .catch((error) => logError('按设置自动启动工具失败', error));
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  logInfo(`收到 ${signal}，正在关闭导航站…`);
  shutdownHost();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => logError('未处理的 Promise 拒绝', reason));
process.on('uncaughtException', (error) => logError('未捕获异常', error));
