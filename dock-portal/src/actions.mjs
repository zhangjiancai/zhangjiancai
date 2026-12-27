import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  BACKUP_DIR,
  DATA_DIR,
  LAN_TLS_DSH_PORT,
  LAN_TLS_DOCK_PORT,
  PATHS,
  WINDOWS_POWERSHELL,
} from './config.mjs';
import {
  formatLocalStamp,
  httpJson,
  httpStatus,
  parseClockFile,
  readJson,
  readText,
  runProcess,
  sleep,
  tcpReachable,
  tailLines,
  writeJsonAtomic,
} from './util.mjs';
import { normalizeLockConfig } from './services.mjs';
import {
  freshSnapshot,
  getWindowsServices,
  parseDshLinks,
  runTaskAction,
  runWindowsServiceAction,
} from './system.mjs';
import { appendActivity } from './store.mjs';
import {
  loadToolOptions,
  saveToolOptions,
  writeWechatMaxChars,
  readWechatMaxChars,
} from './tool-options.mjs';
import { POWER_META, POWER_TARGETS } from './power.mjs';
import { CRITICAL_WINDOWS_SERVICES, decorateWindowsServices } from './win-services.mjs';
import { SCHEDULED_META, normalizeScheduledTask } from './scheduled.mjs';
import { readUpsConfig, writeUpsConfig } from './ups.mjs';
import { isLingxiProcess, resolveLingxiLaunch, LINGXI_TASK } from './lingxi.mjs';

export class ActionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ActionError';
    this.status = status;
  }
}

const CLOCK_LEVELS = [0.03, 0.1, 0.3, 0.6, 1];
const AUTOSTART_GROUPS = Object.freeze({
  deskclock: ['DSH-DeskClock', 'DSH-DeskClock-Watchdog'],
  lockbright: ['LockBright', 'LockBrightWatchdog'],
});

const ACTION_LABELS = Object.freeze({
  'clock.override': '调整桌面时钟亮度',
  'clock.clearOverride': '恢复桌面时钟自动亮度',
  'clock.restart': '重启桌面时钟',
  'sleep.start': '启动眠声服务',
  'sleep.stop': '停止眠声服务',
  'dexcast.start': '启动 DexCast 守门服务',
  'lockbright.save': '更新 LockBright 设置',
  'autostart.set': '更改开机自启',
  'power.set': '切换工具开关',
  'tool.saveSettings': '保存工具设置',
  'lingxi.launch': '启动 / 唤出灵犀',
  'winservice.control': '管理 Windows 服务',
  'schedule.set': '管理定时服务',
});

function asObject(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return payload;
}

function tailSnippet(file, lines = 3) {
  return tailLines(file, lines, 4096).join(' ').slice(0, 240);
}

async function clockHealth() {
  const port = parseClockFile(PATHS.deskclockPortFile);
  if (!port) return { ok: false, port: null };
  try {
    const health = await httpJson(`http://127.0.0.1:${port}/api/health`, { timeoutMs: 900 });
    return { ok: Boolean(health?.ok), port };
  } catch {
    return { ok: false, port };
  }
}

async function waitForClock(upToMs = 35000) {
  const deadline = Date.now() + upToMs;
  while (Date.now() < deadline) {
    const health = await clockHealth();
    if (health.ok) return health.port;
    await sleep(700);
  }
  return null;
}

async function sleepHealth() {
  try {
    const health = await httpJson('http://127.0.0.1:8778/api/health', { timeoutMs: 800 });
    return Boolean(health?.ok && health?.app === 'miansheng');
  } catch {
    return false;
  }
}

async function waitForSleep(wantRunning, upToMs = 8000) {
  const deadline = Date.now() + upToMs;
  while (Date.now() < deadline) {
    if ((await sleepHealth()) === wantRunning) return true;
    await sleep(300);
  }
  return false;
}

function spawnSleepServer() {
  fs.mkdirSync(path.dirname(PATHS.sleepLog), { recursive: true });
  const fd = fs.openSync(PATHS.sleepLog, 'a');
  let child;
  try {
    child = spawn(process.execPath, [PATHS.sleepServer, '8778'], {
      cwd: PATHS.sleepApp,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
      env: { ...process.env, HOST: '127.0.0.1', PORT: '8778' },
    });
  } finally {
    fs.closeSync(fd);
  }
  child.unref();
  return child;
}

async function findListenerPid(port) {
  // netstat is fast and does not pay the PowerShell startup cost on every stop.
  const result = await runProcess('netstat.exe', ['-ano', '-p', 'TCP'], { timeoutMs: 6000 });
  if (!result.stdout) return null;
  const escaped = String(port).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\s*TCP\\s+\\S+:${escaped}\\s+\\S+\\s+LISTENING\\s+(\\d+)\\s*$`, 'mi');
  const match = result.stdout.match(re);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function waitForProcess(predicate, upToMs = 9000, minCapturedAt = 0) {
  const deadline = Date.now() + upToMs;
  while (Date.now() < deadline) {
    const snapshot = await freshSnapshot({ timeoutMs: 6500, minCapturedAt });
    const proc = (snapshot?.processes || []).find(predicate);
    if (proc) return proc;
    await sleep(650);
  }
  return null;
}

function cleanupBackups(prefix, keep = 10) {
  try {
    const entries = fs
      .readdirSync(BACKUP_DIR)
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name, mtime: fs.statSync(path.join(BACKUP_DIR, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of entries.slice(keep)) fs.rmSync(path.join(BACKUP_DIR, old.name), { force: true });
  } catch {
    /* best effort */
  }
}

// ------------------------------------------------------- shared power helpers

const DSH_ALIVE_STATUS = new Set([200, 301, 302, 303, 307, 308, 401, 403]);

async function waitUntil(check, timeoutMs = 10000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return true;
    } catch {
      /* keep waiting */
    }
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

async function killTree(pid) {
  if (!pid) return;
  await runProcess('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeoutMs: 8000 });
}

async function killImage(imageName) {
  await runProcess('taskkill.exe', ['/IM', imageName, '/F'], { timeoutMs: 8000 });
}

function procsOf(snapshot, predicate) {
  return (snapshot?.processes || []).filter(predicate);
}

async function freshAfter(minCapturedAt, timeoutMs = 7000) {
  return freshSnapshot({ timeoutMs, minCapturedAt });
}

async function waitForProcState(predicate, wantPresent, startedAt, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = null;
  let since = startedAt;
  do {
    // freshSnapshot returns any cached snapshot captured at/after the threshold.
    // Move the threshold past the snapshot we just inspected, otherwise a
    // snapshot taken mid-transition (e.g. while DeskClock was still restarting)
    // would keep being returned and hide the process that appears later.
    snapshot = await freshAfter(since, 6500);
    const captured = snapshot?.capturedAt ? Date.parse(snapshot.capturedAt) : 0;
    if (!snapshot || captured < since) {
      if (Date.now() >= deadline) break;
      await sleep(450);
      continue;
    }
    if (snapshot) {
      const has = procsOf(snapshot, predicate).length > 0;
      if (has === wantPresent) return { ok: true, snapshot };
      since = captured + 1;
    }
    if (Date.now() >= deadline) break;
    await sleep(450);
  } while (Date.now() < deadline);
  return { ok: false, snapshot };
}

async function freshUntil(minCapturedAt) {
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    const snapshot = await freshAfter(minCapturedAt, 6500);
    const captured = snapshot?.capturedAt ? Date.parse(snapshot.capturedAt) : 0;
    if (snapshot && captured >= minCapturedAt) return snapshot;
    await sleep(250);
  }
  return null;
}

async function enableTasks(names, enabled) {
  const failures = [];
  for (const name of names) {
    const result = await runTaskAction(name, enabled ? 'enable' : 'disable', { timeoutMs: 18000 });
    if (!result.ok) failures.push(`${name}：${result.error || '失败'}`);
  }
  if (failures.length) {
    throw new ActionError(`无法${enabled ? '启用' : '停用'}计划任务（${failures.join('；')}）。`, 502);
  }
  const snapshot = await freshUntil(Date.now());
  const wrong = names.filter((name) => {
    const row = snapshot?.tasks?.find((task) => task.name === name);
    return !row || !row.registered || Boolean(row.enabled) !== enabled;
  });
  if (wrong.length) {
    throw new ActionError(`计划任务状态没有按预期更新（${wrong.join('、')}）。请稍后刷新重试。`, 502);
  }
}

const isDshWebProc = (p) => p.name === 'node.exe' && /apps[\\/]cli[\\/]src[\\/]bin\.ts/i.test(p.cmd || '') && /\bweb\b/i.test(p.cmd || '');
const isBridgeProc = (p) => p.name === 'node.exe' && /\bbridge\.mjs\b/i.test(p.cmd || '');
const isClockHostProc = (p) => /DeskClockHost\.exe/i.test(p.name || '');
const isLockDaemonProc = (p) => /LockBright[\\/].*run\.py/i.test(p.cmd || '');
const isLockWatchdogProc = (p) => /LockBright[\\/].*watchdog\.py/i.test(p.cmd || '');
const isDexGateProc = (p) => /powershell|pwsh/i.test(p.name || '') && /dexcast-service\.ps1/i.test(p.cmd || '');
const isLanProxyProc = (p) => /lan-tls[\\/]proxy\.mjs/i.test(p.cmd || '');
const isUpsWatcherProc = (p) => /powershell|pwsh/i.test(p.name || '') && /ups-watcher\.ps1/i.test(p.cmd || '');
const isLingxiProc = (p) => isLingxiProcess(p, PATHS.lingxiDir);

async function probeDsh() {
  let url = 'http://127.0.0.1:3080/';
  try {
    const links = parseDshLinks();
    if (links?.httpUrl) url = new URL('/', links.httpUrl).toString();
  } catch {
    /* fall through */
  }
  return DSH_ALIVE_STATUS.has(await httpStatus(url, { timeoutMs: 1300 }));
}

async function probeLanTls() {
  const ip = parseDshLinks()?.lanIp || '';
  if (!ip) return false;
  const [dsh, dock] = await Promise.all([
    tcpReachable(ip, LAN_TLS_DSH_PORT, 600),
    tcpReachable(ip, LAN_TLS_DOCK_PORT, 600),
  ]);
  return Boolean(dsh && dock);
}

async function probeLanTlsAny() {
  const ip = parseDshLinks()?.lanIp || '';
  if (!ip) return false;
  const [dsh, dock] = await Promise.all([
    tcpReachable(ip, LAN_TLS_DSH_PORT, 600),
    tcpReachable(ip, LAN_TLS_DOCK_PORT, 600),
  ]);
  return Boolean(dsh || dock);
}

// Run reset-clock.ps1 WITHOUT -Detached: that entry path uses Start-Process to
// relaunch itself fully detached and exits almost immediately. Letting
// PowerShell do the detaching is reliable even when the portal runs inside a
// non-interactive host, whereas spawning powershell.exe detached from Node did
// not execute on this machine (no reset.log entry, clock stayed offline).
async function launchClockReset(mode = 'restart') {
  return runProcess(
    WINDOWS_POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PATHS.deskclockReset, '-Mode', mode],
    { cwd: PATHS.deskclock, timeoutMs: 20000 },
  );
}

function spawnDetached(exe, args, cwd) {
  const child = spawn(exe, args, { cwd, detached: true, windowsHide: true, stdio: 'ignore' });
  child.unref();
  return child;
}

function launchDexcastDirect() {
  return spawnDetached(
    PATHS.launchHidden,
    ['--tag=dexcast-portal', `--cwd=${PATHS.dexcast}`, '--no-wait', '--', WINDOWS_POWERSHELL, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PATHS.dexcastService],
    PATHS.dexcast,
  );
}

function launchLanTlsDirect() {
  return spawnDetached(
    PATHS.launchHidden,
    ['--tag=lan-tls-portal', '--no-wait', '--', process.execPath, PATHS.lanTlsProxy],
    PATHS.lanTlsDir,
  );
}

async function spawnLingxi(spec) {
  let child;
  let spawnError = null;
  let exitCode = null;
  let exitSignal = null;
  try {
    child = spawn(spec.exe, spec.args, {
      cwd: spec.cwd,
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch (error) {
    throw new ActionError(`无法启动灵犀：${error.message}`, 502);
  }
  child.on('error', (error) => { spawnError = error; });
  child.on('exit', (code, signal) => {
    exitCode = code;
    exitSignal = signal;
  });
  child.unref();
  // A second Electron instance hands its request to the running app and exits
  // with code 0 almost immediately. Any non-zero exit or spawn error means the
  // launch/summon request was not delivered.
  await sleep(700);
  if (spawnError) throw new ActionError(`无法启动灵犀：${spawnError.message}`, 502);
  if (exitCode !== null && exitCode !== 0) {
    throw new ActionError(`灵犀启动进程异常退出（退出码 ${exitCode}${exitSignal ? `，${exitSignal}` : ''}）。请查看 %APPDATA%\\Lingxi\\logs\\main.log。`, 502);
  }
  return child;
}

// Launch the packaged Lingxi.exe when available; otherwise start the project's
// Electron development fallback with the Lingxi directory as its app argument.
// When Lingxi is already running, spawning it again is intentional: Electron's
// single-instance lock delivers second-instance and the app plays its summon
// animation from the Start menu corner. We never pass --autostart here so the
// first launch shows the full entrance animation.
async function launchLingxiProcess() {
  const spec = resolveLingxiLaunch();
  if (!spec) {
    throw new ActionError('尚未找到灵犀程序：请确认打包版 dist\\Lingxi-win32-x64\\Lingxi.exe 已生成，或已安装 node_modules\\electron（开发回退）。', 409);
  }
  const checkAt = Date.now();
  const before = await freshUntil(checkAt);
  const alreadyRunning = procsOf(before, isLingxiProc).length > 0;
  const startedAt = Date.now();
  await spawnLingxi(spec);
  if (alreadyRunning) return { mode: spec.mode, alreadyRunning: true };
  const up = await waitForProcState(isLingxiProc, true, startedAt, 20000);
  if (!up.ok) {
    throw new ActionError(`灵犀没有在 20 秒内启动（${spec.mode === 'dev' ? '开发回退实例' : '打包版'}）。请查看 %APPDATA%\\Lingxi\\logs\\main.log，或确认程序可以在桌面上直接打开。`, 504);
  }
  return { mode: spec.mode, alreadyRunning: false };
}

async function powerDsh(on) {
  const task = 'DSH-Web-GUI';
  if (on) {
    await enableTasks([task], true);
    if (await probeDsh()) return { message: 'DeepSeek Harness 已经在运行。', auditLabel: '开启 DeepSeek Harness（已在运行）' };
    const result = await runTaskAction(task, 'start', { timeoutMs: 25000 });
    if (!result.ok) throw new ActionError(`DSH 启动指令失败：${result.error || '未知错误'}`, 502);
    if (!(await waitUntil(probeDsh, 90000, 900))) {
      throw new ActionError('DSH 启动超时。它可能仍在加载，请稍后刷新查看；无需重复点击。', 504);
    }
    return { message: 'DeepSeek Harness 已开启。新入口与登录令牌会自动同步。', auditLabel: '开启 DeepSeek Harness' };
  }
  const startedAt = Date.now();
  await enableTasks([task], false);
  await runTaskAction(task, 'stop', { timeoutMs: 25000 });
  let down = await waitUntil(async () => !(await probeDsh()), 15000, 600);
  if (!down) {
    const snapshot = await freshUntil(startedAt);
    for (const proc of procsOf(snapshot, isDshWebProc)) await killTree(proc.id);
    down = await waitUntil(async () => !(await probeDsh()), 12000, 600);
  }
  if (!down) throw new ActionError('DSH 停止指令已发出，但 3080 仍可访问。请稍后重试或查看 DSH 日志。', 502);
  return { message: 'DeepSeek Harness 已关闭。渡口 DOCK 仍保持运行，可以稍后重新开启。', auditLabel: '关闭 DeepSeek Harness' };
}

async function powerLanTls(on) {
  const task = 'DSH-Web-LAN-TLS';
  if (on) {
    await enableTasks([task], true);
    if (await probeLanTls()) return { message: '局域网 HTTPS 入口已经在运行。', auditLabel: '开启局域网 HTTPS（已在运行）' };
    // Recover from an older or half-started proxy that only holds one port.
    const before = await freshUntil(Date.now());
    const stale = procsOf(before, isLanProxyProc);
    for (const proc of stale) await killTree(proc.id);
    if (stale.length) await sleep(600);
    await runTaskAction(task, 'start', { timeoutMs: 20000 });
    let up = await waitUntil(probeLanTls, 12000, 500);
    if (!up) {
      try {
        launchLanTlsDirect();
      } catch {
        /* the next wait reports whether it came up anyway */
      }
      up = await waitUntil(probeLanTls, 12000, 500);
    }
    if (!up) throw new ActionError('局域网 HTTPS 入口没有在预期时间内监听 3443（DSH）和 3444（导航站）。请查看 lan-tls 的 LaunchHidden 日志。', 504);
    return { message: '局域网 HTTPS 入口已开启。', auditLabel: '开启局域网 HTTPS' };
  }
  const startedAt = Date.now();
  await enableTasks([task], false);
  const snapshot = await freshUntil(startedAt);
  for (const proc of procsOf(snapshot, isLanProxyProc)) await killTree(proc.id);
  if (!(await waitUntil(async () => !(await probeLanTlsAny()), 10000, 450))) {
    throw new ActionError('局域网 HTTPS 入口仍在响应，未能确认关闭。请稍后刷新重试。', 502);
  }
  return { message: '局域网 HTTPS 入口已关闭。', auditLabel: '关闭局域网 HTTPS' };
}

async function powerWechat(on) {
  const task = 'DSH-WeChat-Bridge';
  if (on) {
    await enableTasks([task], true);
    const checkAt = Date.now();
    const before = await freshUntil(checkAt);
    if (procsOf(before, isBridgeProc).length > 0) return { message: '微信桥接已经在运行。', auditLabel: '开启微信桥接（已在运行）' };
    const startedAt = Date.now();
    const result = await runTaskAction(task, 'start', { timeoutMs: 20000 });
    if (!result.ok) throw new ActionError(`微信桥接启动指令失败：${result.error || '未知错误'}`, 502);
    const up = await waitForProcState(isBridgeProc, true, startedAt, 35000);
    if (!up.ok) throw new ActionError('微信桥接没有在 35 秒内出现。请查看 bridge.log 或稍后刷新。', 504);
    return { message: '微信桥接已开启，正在连接微信消息服务。', auditLabel: '开启微信桥接' };
  }
  await enableTasks([task], false);
  const startedAt = Date.now();
  await runTaskAction(task, 'stop', { timeoutMs: 20000 });
  let gone = await waitForProcState(isBridgeProc, false, startedAt, 12000);
  if (!gone.ok) {
    const snapshot = await freshUntil(startedAt);
    for (const proc of procsOf(snapshot, isBridgeProc)) await killTree(proc.id);
    gone = await waitForProcState(isBridgeProc, false, Date.now(), 7000);
  }
  if (!gone.ok) throw new ActionError('微信桥接进程没有按预期退出。请在任务管理器检查 bridge.mjs 后重试。', 502);
  return { message: '微信桥接已关闭，后台桥接进程已退出。', auditLabel: '关闭微信桥接' };
}

async function powerClock(on) {
  const tasks = ['DSH-DeskClock', 'DSH-DeskClock-Watchdog'];
  if (on) {
    await enableTasks(tasks, true);
    const health = await clockHealth();
    if (health.ok) {
      const snap = await freshUntil(Date.now());
      if (procsOf(snap, isClockHostProc).length > 0) return { message: '桌面时钟已经在运行。', auditLabel: '开启桌面时钟（已在运行）' };
    }
    const startedAt = Date.now();
    const launch = await launchClockReset('restart');
    if (!launch.ok) {
      throw new ActionError(`无法启动桌面时钟重置脚本：${(launch.stderr || launch.stdout || '启动失败').slice(0, 220)}`, 502);
    }
    // Windows PowerShell startup plus stop/start of the whole stack can be slow
    // under load (observed >50s once). Give the reset a generous window; the
    // script itself reports progress in deskclock/logs/reset.log.
    const port = await waitForClock(90000);
    if (!port) throw new ActionError('桌面时钟没有在 90 秒内恢复。它可能仍在启动，请稍后刷新或查看 deskclock/logs/reset.log。', 504);
    const up = await waitForProcState(isClockHostProc, true, startedAt, 20000);
    if (!up.ok) throw new ActionError('桌面时钟服务已启动，但壁纸宿主没有在 20 秒内出现。请稍后重试。', 504);
    return { message: '桌面时钟已开启，壁纸宿主已重新挂载。', auditLabel: '开启桌面时钟' };
  }
  await enableTasks(tasks, false);
  const health = await clockHealth();
  await runProcess(
    WINDOWS_POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PATHS.deskclockStop, '-All'],
    { cwd: PATHS.deskclock, timeoutMs: 30000 },
  );
  let down = await waitUntil(async () => !(await clockHealth()).ok, 6000, 400);
  if (!down && health.port) {
    const pid = await findListenerPid(health.port);
    if (pid) {
      const snap = await freshUntil(Date.now());
      const proc = (snap?.processes || []).find((p) => p.id === pid);
      if (proc && /server\.mjs/i.test(proc.cmd || '')) await killTree(pid);
    }
    down = await waitUntil(async () => !(await clockHealth()).ok, 5000, 400);
  }
  if (!down) throw new ActionError('桌面时钟服务仍在响应，未能确认关闭。请稍后重试。', 502);
  const remaining = await freshUntil(Date.now());
  if (procsOf(remaining, isClockHostProc).length > 0) await killImage('DeskClockHost.exe');
  return { message: '桌面时钟已关闭，壁纸时钟与看门狗均已停止。', auditLabel: '关闭桌面时钟' };
}

async function powerLockbright(on) {
  const tasks = ['LockBright', 'LockBrightWatchdog'];
  if (on) {
    await enableTasks(tasks, true);
    const checkAt = Date.now();
    const snap = await freshUntil(checkAt);
    if (procsOf(snap, isLockDaemonProc).length > 0) return { message: 'LockBright 已经在运行。', auditLabel: '开启 LockBright（已在运行）' };
    const startedAt = Date.now();
    const result = await runTaskAction('LockBright', 'start', { timeoutMs: 20000 });
    if (!result.ok) throw new ActionError(`LockBright 启动指令失败：${result.error || '未知错误'}`, 502);
    const up = await waitForProcState(isLockDaemonProc, true, startedAt, 20000);
    if (!up.ok) throw new ActionError('LockBright 守护没有在 20 秒内出现。请稍后刷新查看。', 504);
    return { message: 'LockBright 已开启，等待时间表与看门狗开始工作。', auditLabel: '开启 LockBright' };
  }
  let brightnessRestored = false;
  try {
    const lockState = readJson(PATHS.lockbrightState, {}) || {};
    if (lockState.dimmed && fs.existsSync(PATHS.lockbrightPython) && fs.existsSync(PATHS.lockbrightCli)) {
      const cfg = readJson(PATHS.lockbrightConfig, {}) || {};
      const target = Math.min(100, Math.max(0, Math.round(Number(lockState.baseline_brightness ?? cfg.morning_brightness ?? 80))));
      const restored = await runProcess(PATHS.lockbrightPython, [PATHS.lockbrightCli, 'set-brightness', String(target)], { timeoutMs: 10000 });
      brightnessRestored = restored.ok;
    }
  } catch {
    /* best effort: never block stopping the daemon on a brightness restore failure */
  }
  await enableTasks(tasks, false);
  const startedAt = Date.now();
  await runTaskAction('LockBright', 'stop', { timeoutMs: 20000 });
  let gone = await waitForProcState(isLockDaemonProc, false, startedAt, 10000);
  if (!gone.ok) {
    const snap = await freshUntil(startedAt);
    for (const proc of procsOf(snap, isLockDaemonProc)) await killTree(proc.id);
    gone = await waitForProcState(isLockDaemonProc, false, Date.now(), 7000);
  }
  if (!gone.ok) throw new ActionError('LockBright 守护没有按预期停止。请稍后重试。', 502);
  const snap = await freshUntil(Date.now());
  for (const proc of procsOf(snap, isLockWatchdogProc)) await killTree(proc.id);
  return {
    message: `LockBright 已关闭${brightnessRestored ? '，并已先恢复屏幕亮度' : ''}；登录自启与看门狗均已停用。`,
    auditLabel: '关闭 LockBright',
  };
}

async function powerDexcast(on) {
  const task = 'DexCast Service';
  if (on) {
    await enableTasks([task], true);
    const checkAt = Date.now();
    const before = await freshUntil(checkAt);
    if (procsOf(before, isDexGateProc).length > 0) return { message: 'DexCast 守门服务已经在运行。', auditLabel: '开启 DexCast 守门服务（已在运行）' };
    const startedAt = Date.now();
    const result = await runTaskAction(task, 'start', { timeoutMs: 20000 });
    let up = await waitForProcState(isDexGateProc, true, startedAt, 15000);
    if (!up.ok) {
      try {
        launchDexcastDirect();
      } catch {
        /* next wait reports */
      }
      up = await waitForProcState(isDexGateProc, true, Date.now(), 15000);
    }
    if (!up.ok) throw new ActionError(`DexCast 守门服务没有在预期时间内出现${result.ok ? '' : `（任务启动失败：${result.error}）`}。请查看 dexcast-service.log。`, 504);
    return { message: 'DexCast 守门服务已开启，正在等待手机连接。', auditLabel: '开启 DexCast 守门服务' };
  }
  await enableTasks([task], false);
  const startedAt = Date.now();
  const snap = await freshUntil(startedAt);
  for (const proc of procsOf(snap, isDexGateProc)) await killTree(proc.id);
  let gone = await waitForProcState(isDexGateProc, false, startedAt, 10000);
  if (!gone.ok) throw new ActionError('DexCast 守门服务没有按预期停止。请稍后重试。', 502);
  for (const proc of procsOf(gone.snapshot, (p) => /Receiver\.exe/i.test(p.name || ''))) await killTree(proc.id);
  // The gatekeeper is gone, so a short probe of 27183 cannot wake a phone. It only
  // lets us clean up a relay left behind mid-session.
  await sleep(500);
  if (await tcpReachable('127.0.0.1', 27183, 300)) {
    const pid = await findListenerPid(27183);
    if (pid) {
      const now = await freshUntil(Date.now());
      const proc = (now?.processes || []).find((p) => p.id === pid);
      if (proc && /node\.exe/i.test(proc.name || '') && !/portal[\\/]server\.mjs/i.test(proc.cmd || '')) await killTree(pid);
    }
  }
  return { message: 'DexCast 守门服务已关闭，接收端已收起。', auditLabel: '关闭 DexCast 守门服务' };
}

async function powerSleep(on) {
  if (on) {
    const result = await handlers['sleep.start']({});
    const options = loadToolOptions();
    saveToolOptions({ ...options, sleep: { ...options.sleep, autoStartWithPortal: true } });
    return { ...result, auditLabel: '开启眠声本机服务' };
  }
  const result = await handlers['sleep.stop']({});
  const options = loadToolOptions();
  saveToolOptions({ ...options, sleep: { ...options.sleep, autoStartWithPortal: false } });
  return { ...result, auditLabel: '关闭眠声本机服务' };
}

async function powerSpectrum(on) {
  const options = loadToolOptions();
  saveToolOptions({ ...options, spectrum: { ...options.spectrum, enabled: on } });
  return {
    message: on ? '实时频谱仪已开启，可以正常打开。' : '实时频谱仪已关闭，内嵌页面暂停提供。',
    auditLabel: on ? '开启实时频谱仪' : '关闭实时频谱仪',
  };
}

async function powerUpdates(on) {
  await enableTasks(['DSH-Winget-AutoUpdate', 'DSH-Auto-Update'], on);
  return {
    message: on
      ? '自动更新计划已开启：每周一 09:30 更新应用，10:30 更新 DSH。'
      : '自动更新计划已关闭：应用和 DSH 都不会按计划自动升级。',
    auditLabel: on ? '开启应用与 DSH 自动更新计划' : '关闭应用与 DSH 自动更新计划',
  };
}

async function powerUps(on) {
  const task = 'DSH-UPS-Watcher';
  if (on) {
    await enableTasks([task], true);
    const checkAt = Date.now();
    const before = await freshUntil(checkAt);
    if (procsOf(before, isUpsWatcherProc).length > 0) {
      return { message: 'UPS 守护已经在运行。', auditLabel: '开启 UPS 守护（已在运行）' };
    }
    const startedAt = Date.now();
    const result = await runTaskAction(task, 'start', { timeoutMs: 20000 });
    let up = await waitForProcState(isUpsWatcherProc, true, startedAt, 25000);
    if (!up.ok) {
      throw new ActionError(`UPS 守护没有在预期时间内启动${result.ok ? '' : `（任务启动失败：${result.error}）`}。请查看 mijia\\ups\\logs\\watcher.log。`, 504);
    }
    return { message: 'UPS 守护已开启，正在等待或读取 UPS 的 USB HID 状态。', auditLabel: '开启 UPS 守护' };
  }
  await enableTasks([task], false);
  const startedAt = Date.now();
  const snap = await freshUntil(startedAt);
  for (const proc of procsOf(snap, isUpsWatcherProc)) await killTree(proc.id);
  const gone = await waitForProcState(isUpsWatcherProc, false, startedAt, 12000);
  if (!gone.ok) throw new ActionError('UPS 守护进程没有按预期停止。请稍后刷新重试。', 502);
  return {
    message: 'UPS 守护已关闭，登录自启与看门狗已停用；停电时不会再向米家发送 UPS 通知。',
    auditLabel: '关闭 UPS 守护',
  };
}

async function powerLingxi(on) {
  const task = LINGXI_TASK;
  const before = await freshUntil(Date.now());
  if (!before) {
    throw new ActionError('主机状态采集暂时不可用，无法确认 DSH-Lingxi 计划任务状态，请稍后重试。', 502);
  }
  const taskRow = (before.tasks || []).find((item) => item.name === task);
  const taskRegistered = Boolean(taskRow?.registered);
  if (on) {
    if (taskRegistered) {
      // Start through the registered task so Lingxi runs with the same
      // Limited / Interactive identity as its logon autostart. The task uses
      // `Lingxi.exe --autostart` (quiet dock); the tool card's launch button
      // remains the path for the full entrance animation.
      await enableTasks([task], true);
      const now = await freshUntil(Date.now());
      if (procsOf(now, isLingxiProc).length > 0) {
        return { message: '灵犀已经在运行，DSH-Lingxi 登录自启已启用。', auditLabel: '开启灵犀（已在运行）' };
      }
      const startedAt = Date.now();
      const result = await runTaskAction(task, 'start', { timeoutMs: 20000 });
      if (!result.ok) {
        throw new ActionError(`灵犀登录自启任务（DSH-Lingxi）启动失败：${result.error || '未知错误'}。可改用工具卡的“启动灵犀”直接启动。`, 502);
      }
      const up = await waitForProcState(isLingxiProc, true, startedAt, 25000);
      if (!up.ok) {
        throw new ActionError('已向 DSH-Lingxi 发出启动请求，但 25 秒内没有出现灵犀进程。请查看 %APPDATA%\\Lingxi\\logs\\main.log，或改用工具卡的“启动灵犀”。', 504);
      }
      return { message: '灵犀已开启并启动，DSH-Lingxi 登录自启已启用。', auditLabel: '开启灵犀' };
    }
    const now = await freshUntil(Date.now());
    if (procsOf(now, isLingxiProc).length > 0) {
      return { message: '灵犀已经在运行；未找到 DSH-Lingxi 计划任务，登录自启未安装。', auditLabel: '开启灵犀（已在运行）' };
    }
    const launched = await launchLingxiProcess();
    const devNote = launched.mode === 'dev' ? '（开发回退实例：Electron）' : '';
    return {
      message: `灵犀已启动${devNote}；未找到 DSH-Lingxi 计划任务，本次未能启用登录自启。请先运行 lingxi\\scripts\\install.ps1 注册，注册后再用这里的开关开启。`,
      auditLabel: '开启灵犀',
    };
  }
  if (taskRegistered) await enableTasks([task], false);
  const startedAt = Date.now();
  const snap = await freshUntil(startedAt);
  const procs = procsOf(snap, isLingxiProc);
  for (const proc of procs) await killTree(proc.id);
  const gone = await waitForProcState(isLingxiProc, false, startedAt, 15000);
  if (!gone.ok) {
    throw new ActionError('灵犀进程没有按预期退出。请在任务管理器检查 Lingxi.exe / Electron 后重试。', 502);
  }
  return {
    message: taskRegistered
      ? '灵犀已关闭，DSH-Lingxi 登录自启已停用。'
      : '灵犀已关闭；未找到 DSH-Lingxi 计划任务，本次只退出了进程。',
    auditLabel: '关闭灵犀',
  };
}

async function setPowerTarget(target, on) {
  switch (target) {
    case 'dsh':
      return powerDsh(on);
    case 'lan-tls':
      return powerLanTls(on);
    case 'wechat':
      return powerWechat(on);
    case 'clock':
      return powerClock(on);
    case 'lockbright':
      return powerLockbright(on);
    case 'dexcast':
      return powerDexcast(on);
    case 'sleep':
      return powerSleep(on);
    case 'spectrum':
      return powerSpectrum(on);
    case 'updates':
      return powerUpdates(on);
    case 'ups':
      return powerUps(on);
    case 'lingxi':
      return powerLingxi(on);
    default:
      throw new ActionError('不支持的工具开关。');
  }
}

export async function maybeAutoStartTools() {
  try {
    const options = loadToolOptions();
    if (!options.sleep.autoStartWithPortal) return false;
    if (await sleepHealth()) return false;
    await handlers['sleep.start']({});
    return true;
  } catch {
    return false;
  }
}

function friendlyServiceError(raw) {
  const text = String(raw || '');
  let message = text || '未知错误';
  if (/Win32 2\b|access is denied|E_ACCESSDENIED/i.test(text)) message = '访问被拒绝，系统不允许执行该操作';
  else if (/Win32 3\b/i.test(text)) message = '有依赖服务正在运行，需要先停止依赖它的服务';
  else if (/Win32 5\b/i.test(text)) message = '服务已被禁用或处于不可启动状态';
  else if (/Win32 1053\b/i.test(text)) message = '服务没有及时响应启动请求';
  else if (/did not reach Running|did not restart|did not start/i.test(text)) message = '服务没有在超时时间内进入运行状态';
  else if (/did not reach Stopped|did not stop/i.test(text)) message = '服务没有在超时时间内停止，可能仍在收尾或受系统保护';
  else if (/invalid service name|not found/i.test(text)) message = '服务名无效或服务不存在';
  return message === text ? text : `${message}（${text}）`;
}

const handlers = {
  async 'clock.override'(payload) {
    const input = asObject(payload);
    const level = Number(input.level);
    const minutes = Number.isInteger(Number(input.minutes)) ? Number(input.minutes) : 120;
    if (!CLOCK_LEVELS.some((value) => Math.abs(value - level) < 1e-9)) {
      throw new ActionError('不支持的亮度档位。');
    }
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
      throw new ActionError('临时亮度的持续时间必须在 1 到 1440 分钟之间。');
    }
    const health = await clockHealth();
    if (!health.ok) throw new ActionError('桌面时钟服务没有响应，请先点击“恢复时钟”。', 502);
    try {
      await httpJson(`http://127.0.0.1:${health.port}/api/override`, {
        method: 'POST',
        body: { level, minutes },
        timeoutMs: 3000,
      });
    } catch {
      throw new ActionError('亮度调整没有成功，桌面时钟服务可能刚刚中断。', 502);
    }
    const pct = Math.round(level * 100);
    return {
      ok: true,
      message: `桌面时钟已临时调到 ${pct}%，${minutes} 分钟后自动恢复。`,
      auditLabel: `桌面时钟临时亮度调至 ${pct}%（${minutes} 分钟）`,
    };
  },

  async 'clock.clearOverride'() {
    const health = await clockHealth();
    if (!health.ok) throw new ActionError('桌面时钟服务没有响应，请先点击“恢复时钟”。', 502);
    try {
      await httpJson(`http://127.0.0.1:${health.port}/api/override`, {
        method: 'POST',
        body: { clear: true },
        timeoutMs: 3000,
      });
    } catch {
      throw new ActionError('恢复自动亮度没有成功，请稍后再试。', 502);
    }
    return {
      ok: true,
      message: '桌面时钟已恢复按时间表自动调节亮度。',
      auditLabel: '桌面时钟恢复自动亮度',
    };
  },

  async 'clock.restart'() {
    // Launch the project's own reset script fully detached. Waiting for Windows
    // PowerShell to start can take longer than the helpful HTTP timeout under load;
    // the script itself records every step in deskclock/logs/reset.log.
    const launch = await launchClockReset('restart');
    if (!launch.ok) {
      throw new ActionError(`重启指令没有成功发出：${(launch.stderr || launch.stdout || '启动失败').slice(0, 220)}`, 502);
    }
    const port = await waitForClock(90000);
    if (!port) {
      throw new ActionError('重启指令已发出，但桌面时钟在 90 秒内没有恢复。请稍后刷新，或检查 deskclock/logs/reset.log。', 504);
    }
    return {
      ok: true,
      message: '桌面时钟服务已恢复，壁纸宿主正在重新挂载；状态会在下一次刷新时更新。',
      auditLabel: '重启桌面时钟',
    };
  },

  async 'sleep.start'() {
    if (await sleepHealth()) {
      return { ok: true, message: '眠声服务已经在运行了。', auditLabel: '启动眠声服务（已在运行）' };
    }
    let child;
    try {
      child = spawnSleepServer();
    } catch (error) {
      throw new ActionError(`无法启动眠声服务：${error.message}`, 502);
    }
    if (await waitForSleep(true, 9000)) {
      return { ok: true, message: '眠声本机服务已启动，现在可以打开眠声了。', auditLabel: '启动眠声服务' };
    }
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    const snippet = tailSnippet(PATHS.sleepLog, 3);
    throw new ActionError(`眠声服务没有在 9 秒内就绪。${snippet ? `日志：${snippet}` : '请查看 sleep-app/logs/dock-server.log。'}`, 502);
  },

  async 'sleep.stop'() {
    if (!(await sleepHealth())) {
      return { ok: true, message: '眠声服务已经是停止状态。', auditLabel: '停止眠声服务（已停止）' };
    }
    const pid = await findListenerPid(8778);
    if (!pid) throw new ActionError('没有找到监听 8778 端口的眠声进程。', 502);
    const checkedAt = Date.now();
    const snapshot = await freshSnapshot({ timeoutMs: 8000, minCapturedAt: checkedAt });
    const proc = (snapshot?.processes || []).find((p) => p.id === pid);
    if (!snapshot || !proc || !/serve\.mjs/i.test(proc.cmd || '')) {
      throw new ActionError('无法确认 8778 端口上的进程是眠声服务，出于安全考虑没有停止它。', 409);
    }
    try {
      process.kill(pid);
    } catch (error) {
      throw new ActionError(error.code === 'EPERM' ? '眠声服务由更高权限的进程启动，导航站暂时无法停止它。' : `停止眠声服务失败：${error.message}`, 502);
    }
    if (!(await waitForSleep(false, 5000))) {
      throw new ActionError('停止指令已发出，但眠声服务仍在响应。请稍后刷新查看。', 504);
    }
    return { ok: true, message: '眠声本机服务已停止。', auditLabel: '停止眠声服务' };
  },

  async 'dexcast.start'() {
    const checkAt = Date.now();
    const before = await freshSnapshot({ timeoutMs: 8000, minCapturedAt: checkAt });
    const already = (before?.processes || []).some(
      (p) => /powershell|pwsh/i.test(p.name || '') && /dexcast-service\.ps1/i.test(p.cmd || ''),
    );
    if (already) return { ok: true, message: 'DexCast 守门服务已经在运行。', auditLabel: '启动 DexCast 守门服务（已在运行）' };

    const launchedAt = Date.now();
    const launch = fs.existsSync(PATHS.launchHidden)
      ? {
          exe: PATHS.launchHidden,
          args: ['--tag=dexcast-portal', `--cwd=${PATHS.dexcast}`, '--no-wait', '--', WINDOWS_POWERSHELL, '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PATHS.dexcastService],
        }
      : {
          exe: WINDOWS_POWERSHELL,
          args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PATHS.dexcastService],
        };
    try {
      const child = spawn(launch.exe, launch.args, {
        cwd: PATHS.dexcast,
        detached: true,
        windowsHide: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch (error) {
      throw new ActionError(`无法启动 DexCast 守门服务：${error.message}`, 502);
    }
    const proc = await waitForProcess(
      (p) => /powershell|pwsh/i.test(p.name || '') && /dexcast-service\.ps1/i.test(p.cmd || ''),
      10000,
      launchedAt,
    );
    if (!proc) {
      throw new ActionError('DexCast 守门服务没有在 10 秒内出现。请稍后到服务页刷新，或查看 dexcast-service.log。', 504);
    }
    return { ok: true, message: 'DexCast 守门服务已启动，正在等待或连接手机。', auditLabel: '启动 DexCast 守门服务' };
  },

  async 'lockbright.save'(payload) {
    const input = asObject(payload);
    const errors = [];
    const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    const nightStart = String(input.night_start ?? '');
    const morningTime = String(input.morning_time ?? '');
    if (!timeRe.test(nightStart)) errors.push('夜间开始时间格式应为 HH:MM');
    if (!timeRe.test(morningTime)) errors.push('早晨时间格式应为 HH:MM');
    if (timeRe.test(nightStart) && timeRe.test(morningTime) && nightStart === morningTime) errors.push('夜间开始与早晨时间不能相同');
    const numericFields = [
      ['morning_brightness', 0, 100, '早晨亮度'],
      ['dim_brightness', 0, 100, '调暗目标'],
      ['check_interval_seconds', 15, 3600, '检查间隔'],
    ];
    const numbers = {};
    for (const [field, min, max, label] of numericFields) {
      const value = Number(input[field]);
      if (!Number.isInteger(value) || value < min || value > max) errors.push(`${label}必须是 ${min}–${max} 的整数`);
      else numbers[field] = value;
    }
    for (const field of ['restore_on_unlock', 'treat_remote_as_locked']) {
      if (typeof input[field] !== 'boolean') errors.push(`${field} 必须是布尔值`);
    }
    if (errors.length) throw new ActionError(errors.join('；') + '。');

    const patch = {
      night_start: nightStart,
      morning_time: morningTime,
      morning_brightness: numbers.morning_brightness,
      dim_brightness: numbers.dim_brightness,
      check_interval_seconds: numbers.check_interval_seconds,
      restore_on_unlock: input.restore_on_unlock,
      treat_remote_as_locked: input.treat_remote_as_locked,
    };

    const previous = readJson(PATHS.lockbrightConfig, null);
    const base = previous && typeof previous === 'object' ? previous : {};
    const next = normalizeLockConfig({ ...base, ...patch });
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      const backupName = `lockbright-${formatLocalStamp()}.json`;
      if (previous) {
        fs.copyFileSync(PATHS.lockbrightConfig, path.join(BACKUP_DIR, backupName));
        cleanupBackups('lockbright-', 10);
      }
      // Write the full original file with only the supported fields changed.
      writeJsonAtomic(PATHS.lockbrightConfig, { ...base, ...next });
    } catch (error) {
      throw new ActionError(`写入 LockBright 配置失败：${error.message}`, 500);
    }

    const snapshotAt = Date.now();
    const snapshot = await freshSnapshot({ timeoutMs: 8000, minCapturedAt: snapshotAt });
    const taskRow = snapshot?.tasks?.find((t) => t.name === 'LockBright' && t.registered);
    let restartNote = '';
    if (taskRow && taskRow.enabled === false) {
      restartNote = 'LockBright 当前已停用开机自启，新规则会在下次启动时生效。';
    } else {
      const restartedAt = Date.now();
      const restart = await runTaskAction('LockBright', 'restart', { timeoutMs: 20000 });
      if (!restart.ok) {
        throw new ActionError(`设置已保存，但重启 LockBright 守护失败：${restart.error || '未知错误'}。可在“服务状态”中刷新后重试。`, 502);
      }
      const proc = await waitForProcess((p) => /LockBright[\\/].*run\.py/i.test(p.cmd || ''), 12000, restartedAt);
      if (!proc) {
        throw new ActionError('设置已保存，但 LockBright 守护没有在 12 秒内恢复。请到“服务状态”查看或稍后重试。', 504);
      }
      restartNote = 'LockBright 已按新规则重启。';
    }
    return {
      ok: true,
      message: `设置已保存并备份。${restartNote}`,
      auditLabel: `更新 LockBright：夜间 ${next.night_start}–${next.morning_time}，调暗 ${next.dim_brightness}% / 早晨 ${next.morning_brightness}%`,
      config: next,
    };
  },

  async 'autostart.set'(payload) {
    const input = asObject(payload);
    const group = String(input.group || '');
    if (!Object.hasOwn(AUTOSTART_GROUPS, group)) throw new ActionError('不支持的自启分组。');
    if (typeof input.enabled !== 'boolean') throw new ActionError('enabled 必须是布尔值。');
    const taskNames = AUTOSTART_GROUPS[group];
    const action = input.enabled ? 'enable' : 'disable';
    const failures = [];
    for (const taskName of taskNames) {
      const result = await runTaskAction(taskName, action, { timeoutMs: 18000 });
      if (!result.ok) failures.push(`${taskName}：${result.error || '失败'}`);
    }
    if (failures.length) throw new ActionError(`部分任务设置失败（${failures.join('；')}）。请刷新后查看最新状态。`, 502);
    const verifyAt = Date.now();
    const verified = await freshSnapshot({ timeoutMs: 10000, minCapturedAt: verifyAt });
    const wrong = taskNames.filter((name) => {
      const row = verified?.tasks?.find((t) => t.name === name);
      return !row || !row.registered || Boolean(row.enabled) !== input.enabled;
    });
    if (wrong.length) {
      throw new ActionError(`任务设置已提交，但状态校验未通过（${wrong.join('、')}）。请刷新后查看最新状态。`, 502);
    }
    return {
      ok: true,
      message: input.enabled
        ? '已恢复开机自启；下次登录和看门狗将按计划拉起它。'
        : '已关闭开机自启；当前正在运行的服务不会被停止，下次登录起生效。',
      auditLabel: `${input.enabled ? '开启' : '关闭'} ${group === 'deskclock' ? '桌面时钟' : 'LockBright'} 开机自启`,
    };
  },

  async 'lingxi.launch'() {
    const result = await launchLingxiProcess();
    const devNote = result.mode === 'dev' ? '（开发回退实例：Electron）' : '';
    if (result.alreadyRunning) {
      return {
        ok: true,
        message: '灵犀已经在运行，正在重新唤出：它会从开始菜单方向重新浮现。',
        auditLabel: '唤出灵犀',
      };
    }
    return {
      ok: true,
      message: `灵犀已启动${devNote}，正在屏幕边缘与你会合。`,
      auditLabel: result.mode === 'dev' ? '启动灵犀（开发回退实例）' : '启动灵犀',
    };
  },

  async 'power.set'(payload) {
    const input = asObject(payload);
    const target = String(input.target || '');
    if (!POWER_TARGETS.includes(target)) throw new ActionError('不支持的工具开关。', 400);
    if (typeof input.on !== 'boolean') throw new ActionError('开关参数不正确。', 400);
    const result = await setPowerTarget(target, input.on);
    return {
      ok: true,
      message: result.message || `${input.on ? '已开启' : '已关闭'}${POWER_META[target]?.label || target}。`,
      auditLabel: result.auditLabel || `${input.on ? '开启' : '关闭'} ${POWER_META[target]?.label || target}`,
    };
  },

  async 'tool.saveSettings'(payload) {
    const input = asObject(payload);
    const tool = String(input.tool || '');
    const patch = asObject(input.settings);
    const options = loadToolOptions();

    if (tool === 'dsh') {
      if (!['http', 'lanhttps', 'tailscale'].includes(patch.entryPreference)) throw new ActionError('不支持的 DSH 入口选项。');
      const label = { http: '局域网 HTTP', lanhttps: '局域网 HTTPS', tailscale: 'Tailscale HTTPS' }[patch.entryPreference];
      saveToolOptions({ ...options, dsh: { entryPreference: patch.entryPreference } });
      return { ok: true, message: `默认入口已设为${label}，下次点“打开工作台”时直接使用。`, auditLabel: `DSH 默认入口设为 ${label}` };
    }

    if (tool === 'clock') {
      const minutes = Number(patch.overrideMinutes);
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 480) throw new ActionError('临时亮度默认时长必须是 15–480 的整数分钟。');
      saveToolOptions({ ...options, clock: { overrideMinutes: minutes } });
      return { ok: true, message: `临时亮度默认时长已设为 ${minutes} 分钟。`, auditLabel: `桌面时钟默认覆盖时长设为 ${minutes} 分钟` };
    }

    if (tool === 'sleep') {
      if (typeof patch.autoStartWithPortal !== 'boolean') throw new ActionError('请选择是否随导航站自动启动。');
      saveToolOptions({ ...options, sleep: { ...options.sleep, autoStartWithPortal: patch.autoStartWithPortal } });
      return {
        ok: true,
        message: patch.autoStartWithPortal ? '已保存：下次导航站启动时会自动开启眠声。' : '已保存：下次导航站启动时不会自动开启眠声。',
        auditLabel: `${patch.autoStartWithPortal ? '开启' : '关闭'} 眠声随导航站自动启动`,
      };
    }

    if (tool === 'spectrum') {
      if (!['mic', 'demo', 'system'].includes(patch.defaultSource)) throw new ActionError('不支持的频谱仪音源选项。');
      const label = { mic: '麦克风', demo: '演示信号', system: '系统音频' }[patch.defaultSource];
      saveToolOptions({ ...options, spectrum: { ...options.spectrum, defaultSource: patch.defaultSource } });
      return { ok: true, message: `频谱仪默认音源已设为${label}，下次打开时生效。`, auditLabel: `频谱仪默认音源设为${label}` };
    }

    if (tool === 'dexcast') {
      const idle = Number(patch.idleTeardownSec);
      const warm = Number(patch.warmTimeoutSec);
      if (!Number.isInteger(idle) || idle < 30 || idle > 3600) throw new ActionError('空闲收起时间必须是 30–3600 的整数秒。');
      if (!Number.isInteger(warm) || warm < 30 || warm > 600) throw new ActionError('唤醒超时必须是 30–600 的整数秒。');
      saveToolOptions({ ...options, dexcast: { idleTeardownSec: idle, warmTimeoutSec: warm } });
      const checkAt = Date.now();
      const snap = await freshUntil(checkAt);
      let restarted = false;
      if (procsOf(snap, isDexGateProc).length > 0) {
        try {
          await setPowerTarget('dexcast', false);
          await setPowerTarget('dexcast', true);
          restarted = true;
        } catch (error) {
          throw new ActionError(`设置已保存，但重启 DexCast 守门服务失败：${error.message}`, 502);
        }
      }
      return {
        ok: true,
        message: `DexCast 设置已保存${restarted ? '并已重启守门服务' : '，下次启动守门服务时生效'}。`,
        auditLabel: `更新 DexCast：空闲收起 ${idle} 秒 / 唤醒超时 ${warm} 秒`,
      };
    }

    if (tool === 'wechat') {
      const maxChars = Number(patch.maxChars);
      if (!Number.isInteger(maxChars) || maxChars < 100 || maxChars > 2000) throw new ActionError('单条分片上限必须是 100–2000 的整数。');
      if (maxChars === readWechatMaxChars()) {
        return { ok: true, message: '微信桥接设置没有变化。', auditLabel: '保存微信桥接设置（无变化）' };
      }
      writeWechatMaxChars(maxChars);
      const checkAt = Date.now();
      const snap = await freshUntil(checkAt);
      let restarted = false;
      if (procsOf(snap, isBridgeProc).length > 0) {
        try {
          await setPowerTarget('wechat', false);
          await setPowerTarget('wechat', true);
          restarted = true;
        } catch (error) {
          throw new ActionError(`分片上限已保存，但重启微信桥接失败：${error.message}`, 502);
        }
      }
      return {
        ok: true,
        message: `微信消息分片上限已设为 ${maxChars} 字${restarted ? '，桥接已重启' : '，下次启动桥接时生效'}。`,
        auditLabel: `更新微信桥接分片上限为 ${maxChars} 字`,
      };
    }

    if (tool === 'updates') {
      return { ok: true, message: '自动更新没有额外可保存选项，使用总开关同时管理应用更新和 DSH 更新。', auditLabel: '保存自动更新设置（无变化）' };
    }

    if (tool === 'ups') {
      const lowBatteryPercent = Number(patch.lowBatteryPercent);
      if (!Number.isInteger(lowBatteryPercent) || lowBatteryPercent < 10 || lowBatteryPercent > 90) {
        throw new ActionError('低电量通知阈值必须是 10–90 的整数百分比。');
      }
      const previous = readUpsConfig();
      if (previous.lowBatteryPercent === lowBatteryPercent) {
        return { ok: true, message: 'UPS 守护设置没有变化。', auditLabel: '保存 UPS 守护设置（无变化）' };
      }
      writeUpsConfig({ lowBatteryPercent });
      const checkAt = Date.now();
      const snap = await freshUntil(checkAt);
      let restarted = false;
      if (procsOf(snap, isUpsWatcherProc).length > 0) {
        try {
          await powerUps(false);
          await powerUps(true);
          restarted = true;
        } catch (error) {
          throw new ActionError(`低电量阈值已保存，但重启 UPS 守护失败：${error.message}`, 502);
        }
      }
      return {
        ok: true,
        message: `低电量通知阈值已设为 ${lowBatteryPercent}%${restarted ? '，UPS 守护已重启' : '，下次启动守护时生效'}。`,
        auditLabel: `更新 UPS 守护：低电量通知阈值 ${lowBatteryPercent}%`,
      };
    }

    if (tool === 'lockbright') {
      throw new ActionError('LockBright 请使用它的专属规则设置表单。', 400);
    }
    throw new ActionError('不支持的工具。', 404);
  },

  async 'winservice.control'(payload) {
    const input = asObject(payload);
    const name = String(input.name || '');
    const action = String(input.action || '');
    const startMode = String(input.startMode || '');
    if (!name) throw new ActionError('缺少服务名。');
    if (!['start', 'stop', 'restart', 'setstartmode'].includes(action)) throw new ActionError('不支持的 Windows 服务操作。');
    const normalizedAction = action;
    if (normalizedAction === 'setstartmode' && !['auto', 'delayed', 'manual', 'disabled'].includes(startMode)) {
      throw new ActionError('不支持的启动类型。');
    }
    const services = await getWindowsServices({ maxAgeMs: 0 });
    const decorated = decorateWindowsServices(services);
    const svc = decorated.find((item) => item.name === name);
    if (!svc) throw new ActionError('找不到该 Windows 服务。', 404);
    const needsConfirm = svc.critical && normalizedAction !== 'start';
    if (needsConfirm && input.confirmName !== name) {
      throw new ActionError(`“${svc.displayName}”属于受系统保护的服务，请准确输入服务名 ${name} 后再继续。`, 428);
    }
    const result = await runWindowsServiceAction({ name, action: normalizedAction, startMode });
    if (!result.ok) {
      throw new ActionError(`Windows 服务操作失败：${friendlyServiceError(result.error)}`, 502);
    }
    getWindowsServices({ refresh: true }).catch(() => {});
    const label = svc.displayName || svc.name;
    const modeText = { auto: '自动', delayed: '自动（延迟启动）', manual: '手动', disabled: '禁用' };
    const messages = {
      start: `Windows 服务“${label}”已启动。`,
      stop: `Windows 服务“${label}”已停止。`,
      restart: `Windows 服务“${label}”已重启。`,
      setstartmode: `Windows 服务“${label}”的启动类型已设为${modeText[startMode]}。`,
    };
    const audit = {
      start: `启动 Windows 服务 ${name}`,
      stop: `停止 Windows 服务 ${name}`,
      restart: `重启 Windows 服务 ${name}`,
      setstartmode: `设置 Windows 服务 ${name} 启动类型为${modeText[startMode]}`,
    };
    return {
      ok: true,
      message: messages[normalizedAction],
      auditLabel: audit[normalizedAction],
      service: decorateWindowsServices([result.service])[0] || null,
    };
  },

  async 'schedule.set'(payload) {
    const input = asObject(payload);
    const name = String(input.name || '');
    const action = String(input.action || '');
    if (!name) throw new ActionError('缺少计划任务名称。');
    if (!['enable', 'disable', 'run'].includes(action)) throw new ActionError('不支持的定时服务操作。');
    const meta = SCHEDULED_META[name];
    if (!meta) throw new ActionError('这个计划任务不在渡口的自建任务清单中。', 404);
    if (meta.control === 'readonly') {
      throw new ActionError('这个任务只做状态展示，渡口不提供启用、停用或立即运行。', 403);
    }
    if (meta.control === 'self') {
      throw new ActionError('渡口自身的计划任务不能在这里关闭，请使用维护脚本。', 409);
    }
    if (meta.control !== 'schedule') {
      throw new ActionError('这个任务由所属工具的总开关或专用流程管理，不能在定时服务页直接修改。', 409);
    }
    const snapshot = await freshSnapshot({ timeoutMs: 8000, minCapturedAt: 0 });
    const row = (snapshot?.tasks || []).find((item) => item.name === name);
    const view = normalizeScheduledTask(row || { name, registered: false }, snapshot?.processes || []);
    if (!view.registered) throw new ActionError('在 Windows 任务计划程序里找不到这个任务。', 404);
    if (action === 'run') {
      if (!meta.canRun) throw new ActionError('这个任务不提供从渡口立即运行。', 403);
      if (!view.enabled) throw new ActionError('计划开关当前关闭。请先打开计划开关，再立即运行。', 409);
      if (view.active) throw new ActionError('这个任务已经在运行，无需重复启动。', 409);
    }
    const startedAt = Date.now();
    const helperAction = action === 'run' ? 'start' : action;
    const result = await runTaskAction(name, helperAction, { timeoutMs: 25000 });
    if (!result.ok) throw new ActionError(`计划任务操作失败：${result.error || 'Windows 未接受该操作'}`, 502);
    if (action === 'enable' || action === 'disable') {
      const want = action === 'enable';
      const after = await freshSnapshot({ timeoutMs: 8000, minCapturedAt: startedAt });
      const updated = (after?.tasks || []).find((item) => item.name === name);
      if (!updated || Boolean(updated.enabled) !== want) {
        throw new ActionError(`计划任务状态没有按预期更新（${name}）。请稍后刷新查看。`, 502);
      }
    } else {
      await sleep(300);
      await freshSnapshot({ timeoutMs: 6000, minCapturedAt: startedAt });
    }
    const messages = {
      enable: `已启用定时任务「${view.displayName}」；Windows 会按原计划继续调度。`,
      disable: `已停用定时任务「${view.displayName}」的计划；已经在运行的后台进程不会被结束。`,
      run: `已发出「${view.displayName}」的运行请求；结果会在刷新后显示。`,
    };
    const audit = {
      enable: `启用定时任务 ${name}`,
      disable: `停用定时任务 ${name}`,
      run: `立即运行定时任务 ${name}`,
    };
    return { ok: true, message: messages[action], auditLabel: audit[action] };
  },
};

let actionChain = Promise.resolve();

export function listActionLabels() {
  return { ...ACTION_LABELS };
}

export function performAction(action, payload, context = {}) {
  const handler = handlers[action];
  if (!handler) {
    return Promise.reject(new ActionError('不支持的操作。', 404));
  }
  const run = async () => {
    const ip = context.ip || '';
    const ts = new Date().toISOString();
    try {
      const result = await handler(payload);
      const label = result.auditLabel || ACTION_LABELS[action] || action;
      appendActivity({
        ts,
        action,
        label,
        ok: true,
        detail: String(result.message || '').slice(0, 200),
        ip,
      });
      const { auditLabel, ...clean } = result;
      return { ok: true, ...clean };
    } catch (error) {
      const message = error instanceof ActionError ? error.message : '操作失败，请稍后再试或查看服务状态。';
      appendActivity({
        ts,
        action,
        label: ACTION_LABELS[action] || action,
        ok: false,
        detail: message.slice(0, 200),
        ip,
      });
      if (error instanceof ActionError) throw error;
      throw new ActionError(message, 500);
    }
  };
  const next = actionChain.then(run, run);
  actionChain = next.catch(() => {});
  return next;
}
