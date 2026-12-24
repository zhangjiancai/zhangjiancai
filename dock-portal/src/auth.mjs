import crypto from 'node:crypto';
import { getAccessKey, normalizeKey, getSessionSecret } from './store.mjs';
import { LAN_TLS_DOCK_PORT } from './config.mjs';

export const COOKIE_NAME = 'dock_session';
// Cookies are scoped by host, not by port or scheme. LAN HTTP (3090) and the
// LAN HTTPS portal entry (3444) share the same host, so the TLS entry uses its
// own Secure cookie instead of overwriting the HTTP session with a cookie the
// HTTP tab can never send back. Tailscale uses another hostname and keeps the
// original cookie name.
export const LAN_TLS_COOKIE_NAME = 'dock_session_tls';
export const SESSION_SECONDS = 180 * 24 * 60 * 60;
export const HANDOFF_TTL_SECONDS = 300;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function sign(value) {
  return crypto.createHmac('sha256', getSessionSecret()).update(value).digest('base64url');
}

function keyTag() {
  return sha256(normalizeKey(getAccessKey())).toString('hex').slice(0, 16);
}

function safeEqualStrings(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function verifyAccessKey(input) {
  const candidate = normalizeKey(input);
  if (candidate.length < 8) return false;
  return crypto.timingSafeEqual(sha256(candidate), sha256(normalizeKey(getAccessKey())));
}

export function createSession(nowSeconds = Math.floor(Date.now() / 1000)) {
  const sid = crypto.randomBytes(18).toString('base64url');
  const exp = nowSeconds + SESSION_SECONDS;
  const tag = keyTag();
  const sig = sign(`sess:${sid}:${exp}:${tag}`);
  const cookieValue = `${sid}.${exp}.${tag}.${sig}`;
  const csrf = sign(`csrf:${sid}:${exp}`).slice(0, 40);
  return { cookieValue, csrf, exp, maxAge: SESSION_SECONDS };
}

export function verifySessionCookie(cookieValue, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof cookieValue !== 'string') return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 4) return null;
  const [sid, expRaw, tag, sig] = parts;
  const exp = Number(expRaw);
  if (!sid || !Number.isFinite(exp) || exp <= nowSeconds) return null;
  if (!safeEqualStrings(tag, keyTag())) return null;
  if (!safeEqualStrings(sig, sign(`sess:${sid}:${exp}:${tag}`))) return null;
  return {
    sid,
    exp,
    csrf: sign(`csrf:${sid}:${exp}`).slice(0, 40),
  };
}

export function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch {
      result[key] = value;
    }
  }
  return result;
}

export function sessionCookieName(req) {
  let port = '';
  try {
    port = new URL(`http://${String(req.headers?.host || '')}`).port;
  } catch {
    /* malformed Host header: use the ordinary cookie name */
  }
  return port === String(LAN_TLS_DOCK_PORT) ? LAN_TLS_COOKIE_NAME : COOKIE_NAME;
}

export function getSessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionCookie(cookies[sessionCookieName(req)]);
}

export function verifyCsrf(req, session) {
  const header = String(req.headers['x-dock-csrf'] || '');
  return Boolean(session?.csrf) && safeEqualStrings(header, session.csrf);
}

export function sessionCookieHeader(value, { secure = false, maxAge = SESSION_SECONDS, name = COOKIE_NAME } = {}) {
  const parts = [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    `Expires=${new Date(Date.now() + maxAge * 1000).toUTCString()}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookieHeader({ secure = false, name = COOKIE_NAME } = {}) {
  return sessionCookieHeader('', { secure, maxAge: 0, name });
}

// A short-lived, signed ticket lets an already authenticated LAN HTTP session
// move to the HTTPS portal entry (same server, different authority) without
// asking for the access key again. Only the server can mint one, and it is
// bound to the authenticated session, the destination and a short expiry.
function handoffSignature(payload) {
  return sign(`handoff:${payload}`);
}

export function createHandoffTicket(session, next, nowSeconds = Math.floor(Date.now() / 1000), ttlSeconds = HANDOFF_TTL_SECONDS) {
  if (!session?.sid || typeof next !== 'string' || !next) throw new Error('handoff ticket requires a session and destination');
  const payload = Buffer.from(JSON.stringify({ sid: session.sid, next, exp: nowSeconds + ttlSeconds }), 'utf8').toString('base64url');
  return `${payload}.${handoffSignature(payload)}`;
}

export function verifyHandoffTicket(ticket, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof ticket !== 'string') return null;
  const dot = ticket.indexOf('.');
  if (dot <= 0 || dot === ticket.length - 1) return null;
  const payload = ticket.slice(0, dot);
  const signature = ticket.slice(dot + 1);
  if (!safeEqualStrings(signature, handoffSignature(payload))) return null;
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!data || typeof data.exp !== 'number' || data.exp <= nowSeconds) return null;
  if (typeof data.sid !== 'string' || !data.sid || typeof data.next !== 'string' || !data.next) return null;
  return { sid: data.sid, next: data.next, exp: data.exp };
}

export function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

export function clientIp(req) {
  // Only trust proxy headers for display; rate limiting is keyed on the socket address.
  return req.socket?.remoteAddress || 'unknown';
}

export class LoginLimiter {
  constructor({ windowMs = 5 * 60 * 1000, maxFailures = 8, blockMs = 60 * 1000 } = {}) {
    this.windowMs = windowMs;
    this.maxFailures = maxFailures;
    this.blockMs = blockMs;
    this.records = new Map();
  }

  check(ip) {
    const now = Date.now();
    const rec = this.records.get(ip);
    if (!rec) return { allowed: true };
    if (rec.blockedUntil > now) {
      return { allowed: false, retryAfter: Math.ceil((rec.blockedUntil - now) / 1000) };
    }
    rec.failures = rec.failures.filter((t) => now - t < this.windowMs);
    if (rec.failures.length === 0) this.records.delete(ip);
    return { allowed: true };
  }

  fail(ip) {
    const now = Date.now();
    const rec = this.records.get(ip) || { failures: [], blockedUntil: 0 };
    rec.failures = rec.failures.filter((t) => now - t < this.windowMs);
    rec.failures.push(now);
    if (rec.failures.length >= this.maxFailures) {
      rec.blockedUntil = now + this.blockMs;
      rec.failures = [];
    }
    this.records.set(ip, rec);
    // Bound memory use if many clients hit the portal.
    if (this.records.size > 5000) {
      const cutoff = now - this.windowMs;
      for (const [key, value] of this.records) {
        if (value.blockedUntil < now && value.failures.every((t) => t < cutoff)) this.records.delete(key);
      }
    }
  }

  success(ip) {
    this.records.delete(ip);
  }
}
