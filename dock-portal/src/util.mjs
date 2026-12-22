import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomToken(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function readText(file, maxBytes = 0) {
  try {
    if (maxBytes > 0) {
      const stat = fs.statSync(file);
      if (stat.size > maxBytes) {
        const fd = fs.openSync(file, 'r');
        try {
          const buf = Buffer.alloc(maxBytes);
          const read = fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
          return buf.subarray(0, read).toString('utf8');
        } finally {
          fs.closeSync(fd);
        }
      }
    }
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

export function writeJsonAtomic(file, value) {
  writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function tailLines(file, lines = 20, maxBytes = 96 * 1024) {
  const text = readText(file, maxBytes);
  if (!text) return [];
  return text.split(/\r?\n/).filter(Boolean).slice(-lines);
}

export async function httpJson(url, { method = 'GET', body, timeoutMs = 2500, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!response.ok) {
      const error = new Error(json?.error || `HTTP ${response.status}`);
      error.status = response.status;
      error.body = json;
      throw error;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

export async function httpStatus(url, { timeoutMs = 1200, headers = {} } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', headers, signal: controller.signal });
    // Always drain/cancel the body so sockets are not left open on polling paths.
    try {
      await response.body?.cancel();
    } catch {
      /* ignore */
    }
    return response.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

export function tcpReachable(host, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    if (!host || !port) return resolve(false);
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export function runProcess(exe, args, { cwd, env, timeoutMs = 20000, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    execFile(
      exe,
      args,
      {
        cwd,
        env: { ...process.env, ...(env || {}) },
        timeout: timeoutMs,
        maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        resolve({
          code,
          ok: !error,
          timedOut: Boolean(error && error.killed),
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      },
    );
  });
}

export function parseClockFile(file) {
  const raw = readText(file, 1024);
  if (!raw) return null;
  const port = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

export function formatLocalStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
