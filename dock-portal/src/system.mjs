import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { PATHS, PWSH, ROOT } from './config.mjs';
import { readText, sleep } from './util.mjs';

const state = {
  child: null,
  starting: null,
  snapshot: null,
  snapshotAt: 0,
  snapshotWaiters: [],
  inFlight: null,
  pending: new Map(),
  nextId: 1,
  stderr: '',
  lastError: null,
  closing: false,
  consecutiveTimeouts: 0,
  exitHookInstalled: false,
};

function installExitHook() {
  if (state.exitHookInstalled) return;
  state.exitHookInstalled = true;
  process.once('exit', () => {
    state.closing = true;
    try {
      state.child?.stdin?.end();
      state.child?.kill();
    } catch {
      /* ignore */
    }
  });
}

function failWaiters() {
  const waiters = state.snapshotWaiters.splice(0);
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(null);
  }
  for (const [, pending] of state.pending) {
    clearTimeout(pending.timer);
    pending.resolve({ ok: false, error: 'host helper exited' });
  }
  state.pending.clear();
}

function handleLine(line) {
  const text = String(line || '').trim();
  if (!text || !text.startsWith('{')) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.type === 'snapshot') {
    if (!msg.ok || !Array.isArray(msg.processes) || !Array.isArray(msg.tasks)) return;
    state.snapshot = msg;
    state.snapshotAt = Date.now();
    state.lastError = null;
    state.consecutiveTimeouts = 0;
    const waiters = state.snapshotWaiters.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
    }
    if (state.inFlight) state.inFlight = null;
    return;
  }
  const pending = state.pending.get(String(msg.id ?? ''));
  if (!pending) return;
  state.pending.delete(String(msg.id));
  clearTimeout(pending.timer);
  pending.resolve(msg);
}

function spawnHelper() {
  if (state.child && !state.child.killed) return state.child;
  installExitHook();
  state.stderr = '';
  let child;
  try {
    child = spawn(
      PWSH,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PATHS.agentScript],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
  } catch (error) {
    state.lastError = `无法启动主机状态助手：${error.message}`;
    return null;
  }
  state.child = child;
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', handleLine);
  child.stderr.on('data', (chunk) => {
    state.stderr = `${state.stderr}${chunk.toString('utf8')}`.slice(-4000);
  });
  child.on('error', (error) => {
    state.lastError = `主机状态助手错误：${error.message}`;
  });
  child.on('exit', (code) => {
    if (state.child === child) state.child = null;
    if (!state.closing) {
      state.lastError = `主机状态助手退出（code=${code ?? '?'}）`;
      failWaiters();
    }
    if (state.inFlight) state.inFlight = null;
  });
  return child;
}

function ensureHelper() {
  return state.child && !state.child.killed ? state.child : spawnHelper();
}

export function refreshSnapshot({ timeoutMs = 9000 } = {}) {
  if (state.inFlight) return state.inFlight;
  const child = ensureHelper();
  if (!child) return Promise.resolve(null);
  state.inFlight = new Promise((resolve) => {
    const waiter = {
      resolve,
      timer: setTimeout(() => {
        const index = state.snapshotWaiters.indexOf(waiter);
        if (index >= 0) state.snapshotWaiters.splice(index, 1);
        state.inFlight = null;
        state.lastError = '主机状态采集超时';
        state.consecutiveTimeouts += 1;
        // A busy PowerShell helper can legitimately take a while to build a snapshot
        // (first run after logon can exceed 10 seconds). Do not kill it on one late
        // response: a pending task operation may share the same stdin queue.
        // Only replace a helper that has missed two long timeouts in a row.
        if (state.consecutiveTimeouts >= 2) {
          state.closing = true;
          try {
            state.child?.kill();
          } catch {
            /* ignore */
          }
          state.closing = false;
          state.consecutiveTimeouts = 0;
        }
        resolve(null);
      }, Math.max(timeoutMs, 12000)),
    };
    state.snapshotWaiters.push(waiter);
    try {
      child.stdin.write('{"cmd":"snapshot"}\n');
    } catch (error) {
      state.lastError = `写入状态助手失败：${error.message}`;
    }
  });
  return state.inFlight;
}

export async function initHost() {
  // One warm-up snapshot at service start. Continuous background polling was
  // intentionally removed: it kept a PowerShell/CIM query running every few
  // seconds even when nobody was looking at the portal. Snapshots are now
  // refreshed on demand (see getSnapshot) and after mutating actions.
  const snapshot = await refreshSnapshot({ timeoutMs: 45000 });
  return snapshot;
}

export function getSnapshotSync() {
  return state.snapshot;
}

export function getHostError() {
  return state.lastError;
}

export async function getSnapshot({ waitMs = 25000, maxAgeMs = 4000 } = {}) {
  const age = state.snapshot ? Date.now() - state.snapshotAt : Infinity;
  if (age < maxAgeMs) return state.snapshot;
  // Await one shared refresh. Multiple tabs or simultaneous requests coalesce
  // into the same in-flight snapshot instead of stacking PowerShell work.
  const snapshot = await refreshSnapshot({ timeoutMs: Math.max(waitMs, 12000) });
  return snapshot || state.snapshot;
}

export async function freshSnapshot({ timeoutMs = 5000, minCapturedAt = 0 } = {}) {
  const deadline = Date.now() + timeoutMs + 5000;
  while (Date.now() < deadline) {
    if (state.inFlight) await state.inFlight.catch(() => {});
    const current = state.snapshot;
    const captured = current?.capturedAt ? Date.parse(current.capturedAt) : 0;
    if (current && captured >= minCapturedAt) return current;
    const remaining = Math.max(1200, Math.min(timeoutMs, deadline - Date.now()));
    const snap = await refreshSnapshot({ timeoutMs: remaining });
    if (snap) {
      const snapTime = snap.capturedAt ? Date.parse(snap.capturedAt) : 0;
      if (snapTime >= minCapturedAt) return snap;
    }
    await sleep(200);
  }
  return state.snapshot;
}

export function callHelper(payload, { timeoutMs = 18000 } = {}) {
  return new Promise((resolve) => {
    const child = ensureHelper();
    if (!child) {
      resolve({ ok: false, error: state.lastError || 'host helper unavailable' });
      return;
    }
    const id = String(state.nextId++);
    const timer = setTimeout(() => {
      state.pending.delete(id);
      resolve({ ok: false, error: 'host helper request timed out' });
    }, timeoutMs);
    state.pending.set(id, {
      resolve: (msg) => resolve(msg && typeof msg === 'object' ? msg : { ok: false, error: 'bad helper response' }),
      timer,
    });
    try {
      child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
    } catch (error) {
      clearTimeout(timer);
      state.pending.delete(id);
      resolve({ ok: false, error: `helper write failed: ${error.message}` });
    }
  });
}

export async function runTaskAction(name, action, { timeoutMs = 18000 } = {}) {
  const result = await callHelper({ cmd: 'task', name, action }, { timeoutMs });
  return { ok: Boolean(result.ok), error: result.error ? String(result.error) : '', name, action };
}

// --- on-demand Windows services (Win32_Service) ---------------------------
let winServicesCache = { at: 0, data: null };
let winServicesInFlight = null;

export async function getWindowsServices({ refresh = false, maxAgeMs = 15000, timeoutMs = 25000 } = {}) {
  if (!refresh && winServicesCache.data && Date.now() - winServicesCache.at < maxAgeMs) return winServicesCache.data;
  if (winServicesInFlight) return winServicesInFlight;
  winServicesInFlight = (async () => {
    const result = await callHelper({ cmd: 'winservices' }, { timeoutMs });
    if (result.ok && Array.isArray(result.services)) {
      winServicesCache = { at: Date.now(), data: result.services };
      return result.services;
    }
    if (winServicesCache.data) return winServicesCache.data;
    throw new Error(result.error || 'Windows 服务列表暂时不可用');
  })();
  try {
    return await winServicesInFlight;
  } finally {
    winServicesInFlight = null;
  }
}

export async function runWindowsServiceAction({ name, action, startMode = '' }, { timeoutMs = 35000 } = {}) {
  const result = await callHelper({ cmd: 'winservice', name, action, startMode }, { timeoutMs });
  return {
    ok: Boolean(result.ok),
    error: result.error ? String(result.error) : '',
    service: result.service || null,
  };
}

export function parseDshLinks() {
  const text = readText(PATHS.webUrls, 64 * 1024);
  if (!text) return null;
  const urls = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^https?:\/\//i.test(line)) continue;
    try {
      urls.push(new URL(line));
    } catch {
      /* ignore malformed line */
    }
  }
  if (urls.length === 0) return null;
  const https = urls.find((u) => u.protocol === 'https:') || null;
  const http = urls.find((u) => u.protocol === 'http:') || null;
  const lanUrl = http || urls.find((u) => u.hostname !== https?.hostname) || urls[0];
  const token = lanUrl.searchParams.get('token') || urls.find((u) => u.searchParams.get('token'))?.searchParams.get('token') || '';
  const lanIp = lanUrl?.hostname || '';
  const tailscaleHost = https?.hostname || '';
  let lanHttpsUrl = '';
  if (lanUrl && /^https?:$/.test(lanUrl.protocol)) {
    const copy = new URL(lanUrl.toString());
    copy.protocol = 'https:';
    copy.port = '3443';
    copy.hostname = lanIp;
    lanHttpsUrl = copy.toString();
  }
  return {
    token,
    httpUrl: http?.toString() || '',
    httpsUrl: https?.toString() || '',
    lanUrl: lanUrl?.toString() || '',
    lanHttpsUrl,
    lanPort: Number(lanUrl?.port || (lanUrl?.protocol === 'https:' ? 443 : 80)),
    tailscaleHost,
    lanIp,
  };
}

export function getNetworkInfo() {
  const dsh = parseDshLinks();
  let lanIp = dsh?.lanIp || '';
  let tailscaleIp = '';
  const interfaces = os.networkInterfaces();
  for (const addresses of Object.values(interfaces)) {
    for (const addr of addresses || []) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      const octets = addr.address.split('.').map(Number);
      if (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127) tailscaleIp = addr.address;
      if (!lanIp && (addr.address.startsWith('192.168.') || addr.address.startsWith('10.') || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31))) {
        lanIp = addr.address;
      }
    }
  }
  return {
    hostname: os.hostname(),
    lanIp,
    tailscaleIp,
    tailscaleHost: dsh?.tailscaleHost || '',
    rdpTarget: tailscaleIp ? `${tailscaleIp}:3389` : lanIp ? `${lanIp}:3389` : '',
    lanHttpsPort: 3443,
  };
}

// --- live resource metrics -------------------------------------------------
let previousCpu = null;
let currentCpuPct = null;

function cpuTotals() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

function sampleCpu() {
  const now = cpuTotals();
  if (previousCpu) {
    const totalDelta = now.total - previousCpu.total;
    const idleDelta = now.idle - previousCpu.idle;
    if (totalDelta > 0) currentCpuPct = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 100)));
  }
  previousCpu = now;
}

sampleCpu();
const cpuTimer = setInterval(sampleCpu, 2000);
cpuTimer.unref?.();

function getDiskMetrics() {
  try {
    const root = path.parse(ROOT).root || path.parse(process.cwd()).root;
    const stat = fs.statfsSync(root);
    const total = Number(stat.blocks) * Number(stat.bsize);
    const free = Number(stat.bavail) * Number(stat.bsize);
    return {
      mount: root.replace(/\\$/, ''),
      totalBytes: total,
      freeBytes: free,
      usedBytes: Math.max(0, total - free),
      usedPct: total > 0 ? Math.round(((total - free) / total) * 100) : null,
    };
  } catch {
    return null;
  }
}

export function getMetrics(snapshot = state.snapshot) {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return {
    cpuPct: currentCpuPct,
    mem: {
      totalBytes: total,
      freeBytes: free,
      usedBytes: used,
      usedPct: total > 0 ? Math.round((used / total) * 100) : null,
    },
    disk: getDiskMetrics(),
    battery: snapshot?.battery || null,
    uptimeSec: Math.round(os.uptime()),
    cores: os.cpus().length,
  };
}

export function getHostProfile(snapshot = state.snapshot) {
  const network = getNetworkInfo();
  const rawCaption = snapshot?.os?.caption || '';
  const build = Number(snapshot?.os?.version || 0);
  let osName = rawCaption || 'Windows';
  if (build >= 22000) osName = osName.replace(/^Windows 10/i, 'Windows 11');
  return {
    ...network,
    osName,
    osVersion: snapshot?.os?.displayVersion || (build ? String(build) : ''),
    build: build || null,
    metrics: getMetrics(snapshot),
    hostHelperOk: Boolean(snapshot),
    hostHelperError: state.lastError || '',
  };
}

export function readTaskList(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.tasks)) return [];
  return snapshot.tasks;
}

export function shutdownHost() {
  state.closing = true;
  if (state.timer) clearInterval(state.timer);
  try {
    state.child?.stdin?.end();
    state.child?.kill();
  } catch {
    /* ignore */
  }
  state.child = null;
  failWaiters();
}
