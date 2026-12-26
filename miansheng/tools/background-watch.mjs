#!/usr/bin/env node
/* background-watch.mjs — 眠声后台守夜守护进程（Windows 登录自启 + 5 分钟看门狗）。
 *
 * 职责：
 *   1. 读取 logs/background/settings.json（由眠声页面自动同步）；
 *   2. 到「通常上床」自动启动独立无头 Chrome，加载眠声 ?worker=1 页面并录音；
 *   3. 到「通常起床」自动结束、分析、导出报告到本机待导入队列；
 *   4. 不依赖眠声页面保持打开/前台，电脑锁屏也能继续；页面下次打开时自动接收报告。
 *
 * 手动排查：
 *   node tools/background-watch.mjs --once --dry-run
 *   node tools/background-watch.mjs --fake-mic --poll-ms 500
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BackgroundStore } from './background-store.mjs';
import {
  backgroundWatchDecision, nextBedtimeOccurrence, parseClock, windowMinutes
} from '../src/schedule.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(name);
function argValue(name, fallback = '') {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const dataDir = path.resolve(argValue('--data-dir', process.env.MIANSHENG_BACKGROUND_DIR || path.join(root, 'logs', 'background')));
const baseUrl = argValue('--base-url', process.env.MIANSHENG_SLEEP_URL || 'http://127.0.0.1:8778').replace(/\/+$/, '');
const profileDir = path.join(dataDir, 'chrome-profile');
const fakeMic = hasFlag('--fake-mic') || process.env.MIANSHENG_BG_FAKE_MIC === '1';
const pollMs = Math.max(200, Number(argValue('--poll-ms', process.env.MIANSHENG_BG_POLL_MS || '1000')) || 1000);
const prelaunchMs = Math.max(0, Number(argValue('--prelaunch-seconds', process.env.MIANSHENG_BG_PRELAUNCH_SECONDS || '90')) * 1000 || 0);
const oneShot = hasFlag('--once');
const dryRun = hasFlag('--dry-run');
const logFile = path.join(dataDir, 'watch.log');
const lockFile = path.join(dataDir, 'watch.lock');
const store = new BackgroundStore({ dir: dataDir });
store.ensure();

function rotateLog() {
  try {
    if (fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.1');
  } catch { /* missing */ }
}
rotateLog();
function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try { fs.appendFileSync(logFile, line + '\n', 'utf8'); } catch { /* noop */ }
}

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
let lockHeld = false;
function acquireLock() {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { encoding: 'utf8', flag: 'wx' });
      lockHeld = true;
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let old = 0;
      try { old = Number(fs.readFileSync(lockFile, 'utf8').trim()); } catch { /* noop */ }
      if (old === process.pid || pidAlive(old)) return false;
      try { fs.unlinkSync(lockFile); } catch { /* race */ }
    }
  }
  return false;
}
function releaseLock() {
  if (!lockHeld) return;
  try {
    if (Number(fs.readFileSync(lockFile, 'utf8').trim()) === process.pid) fs.unlinkSync(lockFile);
  } catch { /* noop */ }
  lockHeld = false;
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function fetchJson(url, options = {}, timeoutMs = 2000) {
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
  const res = await fetch(url, { ...options, signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function readDevToolsPort() {
  try {
    const port = Number(fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]);
    return Number.isFinite(port) && port > 0 ? port : 0;
  } catch { return 0; }
}

class PageCdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    await new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* noop */ }
        reject(new Error('CDP 连接超时'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 连接失败'));
      });
      ws.addEventListener('message', (event) => {
        let msg;
        try { msg = JSON.parse(String(event.data)); } catch { return; }
        if (!msg.id || !this.pending.has(msg.id)) return;
        const job = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(job.timer);
        if (msg.error) job.reject(new Error(msg.error.message || 'CDP 命令失败'));
        else job.resolve(msg.result);
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const job of this.pending.values()) {
          clearTimeout(job.timer);
          job.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 10000) {
    if (!this.ws || this.closed || this.ws.readyState !== 1) {
      return Promise.reject(new Error('CDP 连接不可用'));
    }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  async eval(expression, timeoutMs = 8000) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true
    }, timeoutMs);
    if (r?.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description || d.text || '后台页面脚本异常');
    }
    return r?.result?.value;
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* noop */ }
  }
}

class ChromeWorker {
  constructor() {
    this.page = null;
    this.port = 0;
    this.localAddress = '';
  }

  workerUrl() {
    return `${baseUrl}/?worker=1&v=${Date.now().toString(36)}`;
  }

  async _livePort() {
    const port = readDevToolsPort();
    if (!port) return 0;
    try {
      const v = await fetchJson(`http://127.0.0.1:${port}/json/version`, {}, 1500);
      return v?.webSocketDebuggerUrl ? port : 0;
    } catch { return 0; }
  }

  async _launch() {
    const exe = findChrome();
    if (!exe) throw new Error('没有找到 Chrome 或 Edge，无法启动后台守夜');
    fs.mkdirSync(profileDir, { recursive: true });
    try { fs.unlinkSync(path.join(profileDir, 'DevToolsActivePort')); } catch { /* noop */ }
    const flags = [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--mute-audio', '--remote-debugging-port=0',
      '--user-data-dir=' + profileDir,
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
      '--window-size=1280,900'
    ];
    if (fakeMic) flags.push('--use-fake-device-for-media-stream');
    const child = spawn(exe, [...flags, 'about:blank'], {
      cwd: root, stdio: 'ignore', windowsHide: true
    });
    let spawnError = null;
    child.once('error', (e) => { spawnError = e; });
    child.once('exit', (code, signal) => log(`后台 Chrome 进程退出 code=${code} signal=${signal || ''}`));
    for (let i = 0; i < 150; i++) {
      if (spawnError) throw spawnError;
      const port = await this._livePort();
      if (port) {
        this.port = port;
        log(`后台 Chrome 已启动（端口 ${port}${fakeMic ? '，虚拟麦克风' : '，真实麦克风'}）`);
        return;
      }
      await sleep(200);
    }
    throw new Error('后台 Chrome 30 秒内未就绪');
  }

  async _waitReady(timeoutMs) {
    const start = Date.now();
    let last = '';
    while (Date.now() - start < timeoutMs) {
      try {
        const s = await this.page.eval(
          'window.__miansheng && window.__miansheng.backgroundStatus ? window.__miansheng.backgroundStatus() : null', 3000);
        if (s?.ready) return s;
        if (s?.error) last = s.error;
      } catch (e) { last = e.message; }
      await sleep(300);
    }
    throw new Error('后台守夜页面未就绪' + (last ? `：${last}` : ''));
  }

  async start() {
    let port = await this._livePort();
    if (!port) await this._launch();
    else {
      this.port = port;
      log(`复用已运行的后台 Chrome（端口 ${port}）`);
    }
    this.localAddress = `http://127.0.0.1:${this.port}`;
    const list = await fetchJson(this.localAddress + '/json/list');
    let target = (Array.isArray(list) ? list : []).find((t) => t.type === 'page' && String(t.url).includes('worker=1'));
    if (!target) {
      target = await fetchJson(this.localAddress + '/json/new?' + encodeURIComponent(this.workerUrl()), { method: 'PUT' }, 5000);
    }
    if (!target?.webSocketDebuggerUrl) throw new Error('没有可连接的后台守夜页面');
    this.page = new PageCdp(target.webSocketDebuggerUrl);
    await this.page.connect();
    await this.page.send('Runtime.enable').catch(() => {});
    try {
      return await this._waitReady(40000);
    } catch (e) {
      log(e.message + '，刷新后台页面后重试');
      await this.page.send('Page.reload', { ignoreCache: true }, 3000).catch(() => {});
      return this._waitReady(40000);
    }
  }

  async status() {
    if (!this.page || this.page.closed) throw new Error('后台页面连接已关闭');
    const s = await this.page.eval('window.__miansheng.backgroundStatus()', 3000);
    if (!s?.ready) throw new Error(s?.error || '后台守夜页面尚未就绪');
    return s;
  }

  async startRecording(key, endAt) {
    const payload = JSON.stringify({ key, endAt });
    return this.page.eval(`window.__miansheng.backgroundStart(${payload})`, 90000);
  }

  async finish() {
    return this.page.eval('window.__miansheng.backgroundFinish()', 120000);
  }

  async exportLast() {
    return this.page.eval('window.__miansheng.backgroundExportLast()', 90000);
  }

  async _killProfileChrome() {
    const script = "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='msedge.exe'\" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:MIANSHENG_BG_PROFILE_MARK) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, MIANSHENG_BG_PROFILE_MARK: profileDir },
        stdio: 'ignore', windowsHide: true, timeout: 15000
      });
    } catch { /* noop */ }
  }

  async stop() {
    const port = this.port || await this._livePort();
    this.page?.close();
    this.page = null;
    if (!port) return;
    try {
      const version = await fetchJson(`http://127.0.0.1:${port}/json/version`, {}, 1500);
      if (version?.webSocketDebuggerUrl) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => { if (done) return; done = true; clearTimeout(timer); try { ws.close(); } catch { /* noop */ } resolve(); };
          let ws;
          try { ws = new WebSocket(version.webSocketDebuggerUrl); } catch { resolve(); return; }
          const timer = setTimeout(finish, 2000);
          ws.addEventListener('open', () => { try { ws.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch { finish(); } });
          ws.addEventListener('close', finish);
          ws.addEventListener('error', finish);
        });
      }
    } catch { /* browser may already be gone */ }
    for (let i = 0; i < 20; i++) {
      if (!(await this._livePort())) { this.port = 0; return; }
      await sleep(150);
    }
    await this._killProfileChrome();
    this.port = 0;
  }
}

const chromeWorker = new ChromeWorker();
let daemonState = store.getDaemonState();
let stopping = false;
let lastError = null;
let workerStatus = null;
let lastLaunchFailureAt = 0;
let lastStartFailureAt = 0;
let lastCycleErrorLogAt = 0;

const currentStatus = {
  running: true, phase: 'starting', recording: false, targetBedtime: '', targetWake: '',
  occurrenceKey: '', startedAt: null, endsAt: null, lastError: null
};
let statusDirty = true;
let lastStatusWriteAt = 0;

function updateStatus(patch = {}) {
  const next = { ...currentStatus, ...patch };
  if (JSON.stringify(next) !== JSON.stringify(currentStatus)) {
    Object.assign(currentStatus, next);
    statusDirty = true;
  }
}
function flushStatus(force = false) {
  const now = Date.now();
  if (!force && !statusDirty && now - lastStatusWriteAt < 5000) return;
  store.saveStatus({ ...currentStatus, running: true });
  statusDirty = false;
  lastStatusWriteAt = now;
}
function persistDaemon() {
  try { store.saveDaemonState(daemonState); } catch (e) { log('保存守护状态失败：' + e.message); }
}
function setError(message) {
  const text = message ? String(message).replace(/\s+/g, ' ').slice(0, 350) : null;
  if (text === lastError) return;
  lastError = text;
  updateStatus({ lastError: text });
  if (text) { log('ERROR ' + text); statusDirty = true; }
  else log('后台守夜已恢复正常');
}
function recordFromStatus(s) {
  const w = s?.backgroundWatch;
  if (!w?.key) return null;
  const endAt = Number(w.endAt) || Number(daemonState.recording?.endAt) || 0;
  return endAt > 0 ? { key: String(w.key), endAt } : null;
}

async function dropWorker(reason = '') {
  if (!chromeWorker.page && !chromeWorker.port) return;
  try { await chromeWorker.stop(); } catch (e) { log('关闭后台 Chrome 失败：' + e.message); }
  workerStatus = null;
  if (reason) log(reason);
}

async function ensureWorker(now, { allowResume = true } = {}) {
  if (now < lastLaunchFailureAt) throw new Error('等待后台守夜下次重试');
  try {
    let s = await chromeWorker.start();
    workerStatus = s;
    log('后台守夜页面已就绪');
    const recovered = Array.isArray(s.recoveredReportIds) ? s.recoveredReportIds : [];
    if (recovered.length) log('已从中断的浏览器恢复并导出一份部分报告：' + recovered.join(', '));
    if (allowResume && daemonState.recording && !s.sleeping && now < daemonState.recording.endAt) {
      log('后台页面重开后继续录制剩余夜晚');
      s = await chromeWorker.startRecording(daemonState.recording.key, daemonState.recording.endAt);
      workerStatus = s;
      if (s?.sleeping) {
        daemonState.recording = recordFromStatus(s) || daemonState.recording;
        persistDaemon();
      } else if (s?.error) {
        setError('恢复后台守夜失败：' + s.error);
      }
    } else if (s?.sleeping) {
      const rec = recordFromStatus(s);
      if (rec) { daemonState.recording = rec; persistDaemon(); }
    }
    lastLaunchFailureAt = 0;
    return s;
  } catch (e) {
    lastLaunchFailureAt = Date.now() + 15000;
    await dropWorker();
    throw e;
  }
}

function prelaunchDue(now, s) {
  if (!s.enabled) return false;
  const next = nextBedtimeOccurrence(now, s.targetBedtime);
  return next.timestamp - now <= prelaunchMs;
}

async function retireIdleWorker(reason) {
  workerStatus = await chromeWorker.status().catch(() => workerStatus);
  if (workerStatus?.exportPending) return false;
  await dropWorker(reason || '关闭空闲的后台守夜页面');
  updateStatus({ phase: 'idle', recording: false, startedAt: null, endsAt: null });
  return true;
}

async function finishCurrent(reason, { handled = false } = {}) {
  let s = workerStatus;
  if (!chromeWorker.page) {
    try { s = await ensureWorker(Date.now(), { allowResume: false }); }
    catch (e) { setError('结束后台守夜时无法打开页面：' + e.message); return false; }
  }
  log(`结束后台守夜：${reason}`);
  try {
    s = await chromeWorker.finish();
    workerStatus = s;
  } catch (e) {
    setError('结束后台守夜失败：' + e.message);
    return false;
  }
  daemonState.recording = null;
  if (handled) daemonState.handledKey = handled === true ? (daemonState.handledKey || '') : String(handled);
  persistDaemon();
  updateStatus({ recording: false, startedAt: null, endsAt: null, phase: s?.exportPending ? 'finishing' : 'idle' });
  if (s?.exportPending) setError(s.error || '后台报告尚未送达本机服务，稍后重试');
  else if (s?.error) setError(s.error);
  else setError(null);
  return true;
}

async function cycle() {
  const now = Date.now();
  const record = store.getSettings();
  const s = record.settings;
  const manual = store.getLease();
  let status = workerStatus;

  if (chromeWorker.page) {
    try { status = await chromeWorker.status(); workerStatus = status; }
    catch (e) {
      setError('后台守夜页面失联，准备重开：' + e.message);
      await dropWorker();
      status = null;
      workerStatus = null;
    }
  }
  if (status?.sleeping) {
    const rec = recordFromStatus(status);
    if (rec && JSON.stringify(rec) !== JSON.stringify(daemonState.recording)) {
      daemonState.recording = rec;
      persistDaemon();
    }
  }

  updateStatus({
    targetBedtime: s.targetBedtime, targetWake: s.targetWake,
    recording: !!daemonState.recording && !!status?.sleeping,
    occurrenceKey: daemonState.recording?.key || '',
    startedAt: status?.sleeping ? status.startedAt : null,
    endsAt: daemonState.recording?.endAt || null
  });

  // 前台正在手动守夜：后台避让。若两边恰好重叠，让后台先结束、保留前台手动这段。
  if (manual.active && daemonState.recording) {
    await finishCurrent('前台已手动守夜，后台避让', { handled: daemonState.recording.key });
    if (chromeWorker.page && !workerStatus?.exportPending) await retireIdleWorker();
    return;
  }
  if (!s.enabled) {
    if (daemonState.recording) {
      await finishCurrent('自动守夜已关闭', { handled: false });
    }
    if (chromeWorker.page && !workerStatus?.exportPending) await retireIdleWorker();
    updateStatus({ phase: s.enabled ? 'idle' : 'disabled' });
    if (chromeWorker.page && workerStatus?.exportPending) {
      // 关掉开关后仍要把已结束的报告送达再关闭页面。
      try {
        const r = await chromeWorker.exportLast();
        workerStatus = r;
        if (r && !r.exportPending) { setError(null); await retireIdleWorker(); }
        else if (r?.error) setError(r.error);
      } catch (e) { setError('报告回传重试失败：' + e.message); }
    }
    return;
  }

  const decision = backgroundWatchDecision({
    nowMs: now, bedtime: s.targetBedtime, wake: s.targetWake, enabled: s.enabled,
    handledKey: daemonState.handledKey, recording: daemonState.recording
  });

  if (decision.action === 'stop') {
    // 正常只会在 reason=wake 时到这里（disabled 已在上面处理）。
    const rec = daemonState.recording;
    if (rec && (chromeWorker.page || rec)) await finishCurrent('到起床时间，自动结束', { handled: decision.handledKey || rec.key });
    else daemonState.recording = null;
    if (decision.handledKey) daemonState.handledKey = decision.handledKey;
    persistDaemon();
    if (!workerStatus?.exportPending) {
      if (chromeWorker.page) await retireIdleWorker();
      updateStatus({ phase: 'idle', recording: false, startedAt: null, endsAt: null });
    }
    return;
  }

  if (decision.action === 'start' || decision.action === 'record') {
    if (manual.active) {
      if (chromeWorker.page && !status?.sleeping) await retireIdleWorker();
      updateStatus({ phase: 'idle', recording: false, startedAt: null, endsAt: null });
      return;
    }
    if (!chromeWorker.page) {
      try { status = await ensureWorker(now); }
      catch (e) { setError('启动后台页面失败：' + e.message); updateStatus({ phase: 'error' }); return; }
    }
    if (status?.sleeping) {
      updateStatus({ phase: 'recording', recording: true, startedAt: status.startedAt });
      return;
    }
    if (now - lastStartFailureAt < 15000) return;
    log(`到睡眠窗口，自动开始后台守夜（${decision.key}）`);
    try {
      const r = await chromeWorker.startRecording(decision.key, decision.endAt);
      workerStatus = r;
      if (r?.sleeping) {
        const rec = recordFromStatus(r) || { key: decision.key, endAt: decision.endAt };
        daemonState.recording = rec;
        persistDaemon();
        lastStartFailureAt = 0;
        setError(null);
        updateStatus({ phase: 'recording', recording: true, startedAt: r.startedAt, endsAt: rec.endAt, occurrenceKey: rec.key });
        log(`后台守夜已开始录音（结束时间 ${new Date(rec.endAt).toLocaleString('zh-CN')}）`);
      } else {
        lastStartFailureAt = Date.now();
        setError('启动后台守夜失败：' + (r?.error || '麦克风未启动'));
        updateStatus({ phase: 'error', recording: false });
      }
    } catch (e) {
      lastStartFailureAt = Date.now();
      setError('启动后台守夜失败：' + e.message);
      updateStatus({ phase: 'error', recording: false });
    }
    return;
  }

  // 自动开始关闭、已处理或窗口未到：保留待重试的导出和临近上床的预备页面，其余时间关闭无头浏览器。
  const holdPrelaunch = !manual.active && prelaunchDue(now, s);
  if (chromeWorker.page) {
    if (workerStatus?.exportPending) {
      try {
        const r = await chromeWorker.exportLast();
        workerStatus = r;
        if (r && !r.exportPending) { setError(null); await retireIdleWorker(); }
        else if (r?.error) setError(r.error);
      } catch (e) { setError('报告回传重试失败：' + e.message); }
      return;
    }
    if (holdPrelaunch) {
      updateStatus({ phase: 'waiting', recording: false, startedAt: null, endsAt: null });
      return;
    }
    await retireIdleWorker();
  }
  updateStatus({ phase: 'idle', recording: false, startedAt: null, endsAt: null });

  if (holdPrelaunch) {
    if (now < lastLaunchFailureAt) return;
    try {
      await ensureWorker(now);
      updateStatus({ phase: 'waiting' });
      log(`已提前准备后台守夜，等待 ${s.targetBedtime}`);
    } catch (e) {
      setError('准备后台页面失败：' + e.message);
      updateStatus({ phase: 'error' });
    }
  }
}

async function main() {
  if (!acquireLock()) {
    log('已有后台守夜守护进程在运行，本次退出');
    return 0;
  }
  process.on('exit', releaseLock);
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);

  log(`后台守夜守护进程启动 pid=${process.pid}，数据目录 ${dataDir}，服务 ${baseUrl}`);
  if (dryRun || oneShot) {
    const s = store.getSettings().settings;
    const d = backgroundWatchDecision({
      nowMs: Date.now(), bedtime: s.targetBedtime, wake: s.targetWake, enabled: s.enabled,
      handledKey: daemonState.handledKey, recording: daemonState.recording
    });
    console.log(JSON.stringify({ dryRun, settings: s, daemonState, lease: store.getLease(), decision: d }, null, 2));
    if (dryRun) {
      releaseLock();
      return 0;
    }
  }
  store.saveStatus({ ...currentStatus, running: true });
  let first = true;
  while (!stopping) {
    try {
      await cycle();
      flushStatus();
    } catch (e) {
      const now = Date.now();
      setError('后台守夜循环异常：' + e.message);
      if (now - lastCycleErrorLogAt > 30000) {
        log((e.stack || e.message || String(e)).slice(0, 1200));
        lastCycleErrorLogAt = now;
      }
      updateStatus({ phase: 'error' });
      flushStatus();
      // 后台页面异常不应拖垮整个守护进程；下一次循环重试。
      if (chromeWorker.page?.closed) { workerStatus = null; chromeWorker.page = null; }
    }
    if (oneShot) break;
    first = false;
    const until = Date.now() + pollMs;
    while (!stopping && Date.now() < until) await sleep(Math.min(250, Math.max(10, until - Date.now())));
  }
  try {
    store.saveStatus({ ...currentStatus, running: false, phase: 'offline', recording: false, startedAt: null });
  } catch { /* noop */ }
  releaseLock();
  log('后台守夜守护进程退出');
  return 0;
}

main().then((code) => { process.exitCode = code; }).catch((e) => {
  try { log('后台守夜守护进程致命错误：' + (e.stack || e.message || e)); } catch { /* noop */ }
  releaseLock();
  process.exitCode = 1;
});
