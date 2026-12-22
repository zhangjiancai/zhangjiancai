#!/usr/bin/env node
/**
 * DexCast PC relay
 * =================
 * 链路: Note20 Ultra DeX 画面 (PC 端 ffmpeg 抓取/编码 H.264 Annex-B)
 *        -> 本中继 (TCP 127.0.0.1:27183 视频 / 127.0.0.1:27184 控制 JSON)
 *        -> adb reverse -> Mate X2 上的 DexCast App 解码显示
 *        <- App 触控 JSON 回到本进程 -> TouchSink（v1: 只打日志）
 *
 * 协议见 ../docs/protocol.md，环境见 ../docs/env.md。
 *
 * 运行: node server.mjs [--source=ffmpeg|screen|pipe|<config 里的自定义源>] [...]
 * 零运行时依赖（只用 node: 内置模块；ffmpeg 二进制来自 npm @ffmpeg-installer/win32-x64）。
 */

import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ScrcpyVideoSource, SCRCPY_DEFAULTS } from './scrcpy-client.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = __dirname;

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let gLevel = LOG_LEVELS.info;

function log(level, scope, ...args) {
  if (LOG_LEVELS[level] < gLevel) return;
  const tag = level === 'info' ? '' : level.toUpperCase() + ' ';
  console.log(`${stamp()} ${tag}[${scope}]`, ...args);
}
const logInfo = (scope, ...a) => log('info', scope, ...a);
const logWarn = (scope, ...a) => log('warn', scope, ...a);
const logErr = (scope, ...a) => log('error', scope, ...a);
const logDebug = (scope, ...a) => log('debug', scope, ...a);

// ---------------------------------------------------------------------------
// 配置 / CLI
// ---------------------------------------------------------------------------

function loadJsonFile(file) {
  const txt = fs.readFileSync(file, 'utf8');
  return JSON.parse(txt);
}

function loadConfig(file) {
  const cfgPath = path.resolve(file);
  let cfg;
  try {
    cfg = loadJsonFile(cfgPath);
  } catch (err) {
    console.error(`无法读取配置文件 ${cfgPath}: ${err.message}`);
    console.error('请在 relay/ 目录下放 config.json（仓库自带一份可用配置）。');
    process.exit(2);
  }
  cfg.__path = cfgPath;
  return cfg;
}

const HELP = `
DexCast PC relay 用法:
  node server.mjs [选项]

选项:
  --source=<name>       视频源: ffmpeg(默认, lavfi 测试图案) | screen(桌面抓取) | pipe(stdin H.264) |
                        scrcpy(scrcpy-server 协议，抓手机 display) |
                        或 config.json 中 video.sources 里的任意自定义键（如 dex-window）
  --touch=<sink>        触控注入 sink: log(默认) | scrcpy(通过 scrcpy control 回注手机) |
                        win-input(stub) | adb(stub) | none
                        （--source=scrcpy 且未指定时默认 scrcpy）
  --touch-log           等价于 --touch=log
  --no-adb              不执行 Mate X2 的 adb reverse（不影响 --source=scrcpy 的手机隧道）
  --serial=<serial>     adb 设备 serial：--source=scrcpy 时为手机(Note20) serial，否则为 Mate X2
  --mate-serial=<s>     Mate X2 的 adb serial（USB 或 无线 adb IP:端口；默认取 config.adb.serial）
                        scrcpy 模式下用它可以单独指定 Mate X2（--serial 留给 Note20）
  --scrcpy-serial=<s>   显式指定 scrcpy 手机 serial（默认取 config.scrcpy.serial）
  --display-id=<id>     scrcpy 要抓的手机 display id（DeX 显示通常非 0，如 2）
  --scrcpy-adb=<path>   scrcpy 用的 adb.exe（默认 config.scrcpy.adbPath）
  --scrcpy-jar=<path>   scrcpy-server 路径（默认 config.scrcpy.jarPath）
  --scrcpy-max-size=<n> scrcpy 视频长边上限（0=不限制，默认 1920）
  --scrcpy-max-fps=<n>  scrcpy 帧率上限（默认 30）
  --scrcpy-bitrate=<n>  scrcpy 视频码率 bps（默认 8000000）
  --scrcpy-port=<n>     scrcpy 本地隧道起始端口（默认 27190）
  --scrcpy-log-level=<l> scrcpy-server 日志级别 verbose|debug|info|warn|error
  --adb-path=<path>     adb.exe 绝对路径（Mate X2 reverse / touch 用）
  --ffmpeg=<path>       ffmpeg 可执行文件绝对路径（默认取 config.json）
  --width=<px>          源画面宽（覆盖 config.video.width，用于 DX2V 头）
  --height=<px>         源画面高
  --host=<ip>           监听地址（默认 127.0.0.1）
  --video-port=<port>   视频端口（默认 27183）
  --control-port=<port> 控制端口（默认 27184）
  --config=<path>       配置文件路径（默认 ./config.json）
  --log-level=<level>   debug | info | warn | error（默认 info）
  --slow-client-ms=<n>  视频客户端背压持续多少毫秒后断开（默认 3000）
  --stats               每 5s 打印一次码流统计
  --exit-after-ms=<n>   启动后 n 毫秒优雅退出（自测用）
  -h, --help            显示本帮助

示例:
  node server.mjs                                          # ffmpeg 测试图案
  node server.mjs --source=screen --touch=win-input
  node server.mjs --source=scrcpy --serial=192.168.31.158:38313 --display-id=2   # 抓 DeX 显示 + scrcpy 触控回注
  node server.mjs --no-adb --source=ffmpeg --exit-after-ms=5000
  adb -s HSX0222817001610 exec-out screenrecord ... | node server.mjs --source=pipe
`;

function parseArgv(argv) {
  const opts = { _: [] };
  const boolFlags = new Set(['help', 'no-adb', 'touch-log', 'stats']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { opts.help = true; continue; }
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    let key = a.slice(2);
    let val = null;
    const eq = key.indexOf('=');
    if (eq >= 0) { val = key.slice(eq + 1); key = key.slice(0, eq); }
    key = key.replace(/_/g, '-');
    if (!boolFlags.has(key)) {
      if (val === null) { val = argv[++i]; }
      if (val === undefined) { console.error(`参数 --${key} 缺少值`); process.exit(2); }
      if (val === 'true') val = true; else if (val === 'false') val = false;
    } else {
      val = val === null ? true : val;
    }
    opts[key] = val;
  }
  return opts;
}

function applyCli(cfg, opts) {
  const num = (name, v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) { console.error(`参数 --${name} 必须是正数: ${v}`); process.exit(2); }
    return n;
  };

  cfg.listen = cfg.listen ?? {};
  cfg.video = cfg.video ?? {};
  cfg.adb = cfg.adb ?? {};
  cfg.touch = cfg.touch ?? {};
  cfg.scrcpy = cfg.scrcpy ?? {};

  if (opts['video-port'] !== undefined) cfg.listen.videoPort = num('video-port', opts['video-port']);
  if (opts['control-port'] !== undefined) cfg.listen.controlPort = num('control-port', opts['control-port']);
  if (opts.host) cfg.listen.host = String(opts.host);
  if (opts.width !== undefined) cfg.video.width = num('width', opts.width);
  if (opts.height !== undefined) cfg.video.height = num('height', opts.height);
  if (opts.source) cfg.video.source = String(opts.source);
  if (opts.ffmpeg) cfg.video.ffmpegPath = String(opts.ffmpeg);
  if (opts['log-level']) {
    const lv = String(opts['log-level']).toLowerCase();
    if (!(lv in LOG_LEVELS)) { console.error(`未知日志级别: ${lv}`); process.exit(2); }
    gLevel = LOG_LEVELS[lv];
  }
  if (opts.stats) cfg.video.statsIntervalMs = 5000;
  if (opts['slow-client-ms'] !== undefined) cfg.video.slowClientTimeoutMs = num('slow-client-ms', opts['slow-client-ms']);
  if (opts['no-adb']) cfg.adb.enabled = false;

  // --serial 的含义随 --source 变化：scrcpy 模式指手机（Note20），其它模式指 Mate X2
  const sourceIsScrcpy = String(cfg.video.source) === 'scrcpy';
  if (opts.serial) {
    if (sourceIsScrcpy) cfg.scrcpy.serial = String(opts.serial);
    else { cfg.adb.serial = String(opts.serial); cfg.touch.serial = String(opts.serial); }
  }
  if (opts['scrcpy-serial']) cfg.scrcpy.serial = String(opts['scrcpy-serial']);
  // Mate X2 的 serial 可单独指定（支持无线 adb，如 192.168.31.226:5555）
  if (opts['mate-serial']) { cfg.adb.serial = String(opts['mate-serial']); cfg.touch.serial = String(opts['mate-serial']); }
  if (opts['adb-path']) { cfg.adb.adbPath = String(opts['adb-path']); cfg.touch.adbPath = String(opts['adb-path']); }
  if (opts['scrcpy-adb']) cfg.scrcpy.adbPath = String(opts['scrcpy-adb']);
  if (opts['scrcpy-jar']) cfg.scrcpy.jarPath = String(opts['scrcpy-jar']);
  if (opts['display-id'] !== undefined) {
    const n = Number(opts['display-id']);
    if (!Number.isFinite(n) || n < 0) { console.error(`--display-id 必须是非负整数: ${opts['display-id']}`); process.exit(2); }
    cfg.scrcpy.displayId = Math.trunc(n);
  }
  const nonNeg = (name, v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) { console.error(`参数 --${name} 必须是非负数: ${v}`); process.exit(2); }
    return n;
  };
  if (opts['scrcpy-max-size'] !== undefined) cfg.scrcpy.maxSize = nonNeg('scrcpy-max-size', opts['scrcpy-max-size']);
  if (opts['scrcpy-max-fps'] !== undefined) cfg.scrcpy.maxFps = nonNeg('scrcpy-max-fps', opts['scrcpy-max-fps']);
  if (opts['scrcpy-bitrate'] !== undefined) cfg.scrcpy.videoBitRate = nonNeg('scrcpy-bitrate', opts['scrcpy-bitrate']);
  if (opts['scrcpy-port'] !== undefined) cfg.scrcpy.socketPortBase = num('scrcpy-port', opts['scrcpy-port']);
  if (opts['scrcpy-log-level']) cfg.scrcpy.serverLogLevel = String(opts['scrcpy-log-level']);

  if (opts.touch !== undefined) cfg.touch.sink = String(opts.touch);
  else if (opts['touch-log']) cfg.touch.sink = 'log';

  cfg.video.width = Math.trunc(cfg.video.width ?? 1920);
  cfg.video.height = Math.trunc(cfg.video.height ?? 1080);
  cfg.listen.host = cfg.listen.host ?? '127.0.0.1';
  cfg.listen.videoPort = cfg.listen.videoPort ?? 27183;
  cfg.listen.controlPort = cfg.listen.controlPort ?? 27184;
  cfg.video.source = cfg.video.source ?? 'ffmpeg';
  // 注意：cfg.touch.sink 可能保持 undefined —— 由 main() 按视频源选择默认值
  cfg.video.slowClientTimeoutMs = cfg.video.slowClientTimeoutMs ?? 3000;
  cfg.video.restartDelayMs = cfg.video.restartDelayMs ?? 1000;
  cfg.video.maxRestartDelayMs = cfg.video.maxRestartDelayMs ?? 8000;
  cfg.video.statsIntervalMs = cfg.video.statsIntervalMs ?? 0;
  return cfg;
}

// ---------------------------------------------------------------------------
// ffmpeg 路径解析
// ---------------------------------------------------------------------------

function resolveFfmpegPath(cfg) {
  const candidates = [];
  if (cfg.video.ffmpegPath) candidates.push(cfg.video.ffmpegPath);
  candidates.push(path.join(PKG_ROOT, 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe'));
  candidates.push(path.join(PKG_ROOT, 'node_modules', '@ffmpeg-installer', 'ffmpeg', 'ffmpeg.exe'));
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return path.resolve(c);
  }
  return null; // 最后尝试 PATH 里的 ffmpeg
}

function expandArgs(args, { width, height }) {
  const size = `${width}x${height}`;
  const replace = (s) => s.replace(/\{width\}/g, String(width)).replace(/\{height\}/g, String(height)).replace(/\{size\}/g, size);
  return args.map((a) => (typeof a === 'string' ? replace(a) : String(a)));
}

// ---------------------------------------------------------------------------
// 视频源（可插拔）
// ---------------------------------------------------------------------------

/** 抽象: EventEmitter，事件 'data'(Buffer) / 'fatal'(Error) / 'info'(string)。 */
class VideoSource extends EventEmitter {
  constructor(kind) { super(); this.kind = kind; }
  start() { throw new Error('not implemented'); }
  stop() {}
}

class FfmpegVideoSource extends VideoSource {
  constructor({ kind, ffmpegPath, args, restartDelayMs, maxRestartDelayMs, scope = 'src' }) {
    super(kind);
    this.ffmpegPath = ffmpegPath;
    this.args = args;
    this.restartDelayMs = restartDelayMs;
    this.maxRestartDelayMs = maxRestartDelayMs;
    this.scope = scope;
    this.child = null;
    this.stopping = false;
    this.restartTimer = null;
    this.failures = 0;
    this.startedAt = 0;
  }

  start() {
    if (this.child || this.stopping) return;
    const exe = this.ffmpegPath ?? 'ffmpeg';
    logInfo(this.scope, `启动 ffmpeg: ${exe}`);
    logInfo(this.scope, `参数: ${this.args.join(' ')}`);

    let child;
    try {
      child = spawn(exe, this.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      this.emit('fatal', new Error(`spawn ffmpeg 失败: ${err.message}`));
      return;
    }
    this.child = child;
    this.startedAt = Date.now();

    child.once('spawn', () => {
      this.failures = 0;
      logInfo(this.scope, `ffmpeg 已启动 pid=${child.pid}`);
    });

    child.stdout.on('data', (buf) => {
      if (buf.length) this.emit('data', buf);
    });
    child.stdout.on('error', (err) => logWarn(this.scope, 'stdout 错误:', err.message));

    // stderr 单独逐行打日志，避免污染 stdout 的 H.264 字节流
    const rl = readline.createInterface({ input: child.stderr, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const s = line.trim();
      if (!s) return;
      logDebug(this.scope, `ffmpeg: ${s}`);
      if (/error|Error|Invalid|failed|Failed|No such file|cannot/i.test(s)) logWarn(this.scope, `ffmpeg: ${s}`);
    });

    child.on('error', (err) => {
      this.child = null;
      if (err.code === 'ENOENT') {
        this.emit('fatal', new Error(`找不到 ffmpeg 可执行文件: ${exe}（用 --ffmpeg=绝对路径 指定，或 npm i @ffmpeg-installer/win32-x64）`));
        return;
      }
      logErr(this.scope, `ffmpeg 进程错误: ${err.message}`);
      this.scheduleRestart();
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      if (this.stopping) { logInfo(this.scope, `ffmpeg 已退出 code=${code} signal=${signal ?? ''}（停止中）`); return; }
      const up = Date.now() - this.startedAt;
      logWarn(this.scope, `ffmpeg 退出 code=${code} signal=${signal ?? ''}（运行 ${up}ms）`);
      this.scheduleRestart();
    });
  }

  scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    this.failures += 1;
    const delay = Math.min(this.restartDelayMs * Math.pow(2, Math.min(this.failures - 1, 4)), this.maxRestartDelayMs);
    logWarn(this.scope, `将在 ${delay}ms 后重启视频源（第 ${this.failures} 次失败）`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, delay);
    this.restartTimer.unref?.();
  }

  stop() {
    this.stopping = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      logInfo(this.scope, `停止 ffmpeg pid=${child.pid}`);
      child.kill('SIGTERM');
    } catch (err) {
      logWarn(this.scope, 'kill ffmpeg 失败:', err.message);
    }
    // 兜底：2s 后仍未退出则强杀
    const t = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill('SIGKILL'); logWarn(this.scope, 'ffmpeg 未在 2s 内退出，已强制结束'); } catch { /* ignore */ }
      }
    }, 2000);
    t.unref?.();
  }
}

class PipeVideoSource extends VideoSource {
  constructor({ scope = 'src' } = {}) { super('pipe'); this.scope = scope; this.bound = null; }
  start() {
    if (this.bound) return;
    if (process.stdin.isTTY) {
      logWarn(this.scope, '--source=pipe: stdin 是终端(TTY)，没有 H.264 数据可读；请用管道接入，例如:');
      logWarn(this.scope, '  adb -s <serial> exec-out screenrecord --output-format=h264 - | node server.mjs --source=pipe');
    }
    logInfo(this.scope, '从 stdin 读取 H.264 Annex-B 字节流');
    this.bound = (buf) => { if (buf.length) this.emit('data', buf); };
    process.stdin.on('data', this.bound);
    process.stdin.on('end', () => logInfo(this.scope, 'stdin 已关闭（EOF）'));
    process.stdin.on('error', (err) => logWarn(this.scope, 'stdin 错误:', err.message));
    process.stdin.resume();
  }
  stop() {
    if (this.bound) { process.stdin.off('data', this.bound); this.bound = null; }
    try { process.stdin.pause(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// TouchSink 抽象
// ---------------------------------------------------------------------------

class TouchSink {
  get name() { return 'base'; }
  async init() {}
  handleHello(_msg) {}
  handleTouch(_evt) {}
  handleKey(_evt) {}
  async close() {}
}

/** 只打日志（v1 默认）：[touch] down x=.. y=.. */
class LogTouchSink extends TouchSink {
  get name() { return 'log'; }
  async init() { logInfo('touch', 'TouchSink=log：触控事件只打日志，不注入（v1）'); }
  handleTouch(e) {
    const extra = e.down === undefined ? '' : ` down=${e.down}`;
    logInfo('touch', `${e.a} x=${e.x} y=${e.y}${extra}`);
  }
  handleKey(e) { logInfo('touch', `key ${e.k}`); }
}

class NoopTouchSink extends TouchSink {
  get name() { return 'none'; }
  async init() { logInfo('touch', 'TouchSink=none：触控事件不处理'); }
}

/**
 * 预留实现：真正的注入还没做（任务允许先 stub）。
 * win-input: 计划用 PowerShell + C# SendInput 助手（touch/win-input.ps1），
 *            按源坐标把 down/move/up 映射成鼠标按下/移动/抬起注入到 DeX 窗口。
 * adb:       计划 adb shell input tap/swipe（或 motionevent）注入到 Note20。
 */
class StubTouchSink extends TouchSink {
  constructor(kind, hint) { super(); this.kind = kind; this.hint = hint; this.count = 0; }
  get name() { return `stub:${this.kind}`; }
  async init() {
    logWarn('touch', `TouchSink=${this.kind}：STUB 未实现，触控事件只记录、不注入。${this.hint}`);
  }
  handleTouch(e) {
    this.count += 1;
    if (this.count <= 5 || this.count % 50 === 0) {
      logInfo('touch', `(stub ${this.kind}) 将注入 ${e.a} (${e.x},${e.y}) —— 实际未执行`);
    }
  }
  handleKey(e) { logInfo('touch', `(stub ${this.kind}) 将注入 key ${e.k} —— 实际未执行`); }
}

/** 通过 scrcpy control socket 把触控/按键回注到手机（DeX 显示）——--source=scrcpy 的正式触控路径 */
class ScrcpyTouchSink extends TouchSink {
  constructor(source, cfg) { super(); this.source = source; this.cfg = cfg; }
  get name() { return 'scrcpy'; }
  async init() {
    if (!this.source || this.source.kind !== 'scrcpy') {
      logWarn('touch', 'TouchSink=scrcpy 但视频源不是 --source=scrcpy，触控事件不会注入');
      return;
    }
    const displayId = this.cfg.scrcpy?.displayId ?? '?';
    logInfo('touch', `TouchSink=scrcpy：触控/按键通过 scrcpy control 协议注入到手机 display_id=${displayId}`);
  }
  handleTouch(e) {
    const r = this.source.injectTouch(e);
    if (r.ok) {
      logInfo('touch', `scrcpy 注入 ${e.a} (${r.x},${r.y}) display_id=${this.cfg.scrcpy?.displayId}`);
    } else {
      logWarn('touch', `scrcpy 注入失败 ${e.a} (${e.x},${e.y}): ${r.reason}`);
    }
  }
  handleKey(e) {
    const r = this.source.injectKey({ k: e.k });
    if (r.ok) logInfo('touch', `scrcpy 注入 key=${JSON.stringify(e.k)} keycode=${r.keycode}`);
    else logWarn('touch', `scrcpy 注入按键失败 key=${JSON.stringify(e.k)}: ${r.reason}`);
  }
}

function createTouchSink(kind, cfg, ctx = {}) {
  switch (String(kind).toLowerCase()) {
    case 'log': return new LogTouchSink();
    case 'none': return new NoopTouchSink();
    case 'scrcpy': return new ScrcpyTouchSink(ctx.source, cfg);
    case 'win-input': return new StubTouchSink('win-input', '待实现: touch/win-input.ps1（PowerShell + C# SendInput）');
    case 'adb': return new StubTouchSink('adb', `待实现: adb shell input tap/swipe（serial=${cfg.touch?.serial ?? cfg.adb?.serial ?? '?'}）`);
    default:
      console.error(`未知 --touch sink: ${kind}（可选: log | scrcpy | win-input | adb | none）`);
      process.exit(2);
  }
}

// ---------------------------------------------------------------------------
// adb reverse
// ---------------------------------------------------------------------------

function runCmd(exe, args, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    let child;
    try {
      child = execFile(exe, args, { timeout: timeoutMs, windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
        finish({
          ok: !err,
          code: err?.code ?? 0,
          error: err ? String(err.message) : null,
          stdout: Buffer.isBuffer(stdout) ? stdout.toString('utf8').trim() : String(stdout ?? '').trim(),
          stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf8').trim() : String(stderr ?? '').trim(),
        });
      });
      child.on('error', (err) => finish({ ok: false, code: err.code ?? -1, error: err.message, stdout: '', stderr: '' }));
    } catch (err) {
      finish({ ok: false, code: -1, error: err.message, stdout: '', stderr: '' });
    }
  });
}

async function setupAdbReverse(cfg) {
  const adb = cfg.adb ?? {};
  if (!adb.enabled) { logInfo('adb', 'adb reverse 已跳过（--no-adb）'); return; }
  const exe = adb.adbPath;
  if (!exe || !fs.existsSync(exe)) {
    logWarn('adb', `adb 不可用（${exe ?? '未配置'}），跳过 adb reverse。App 将无法通过设备 127.0.0.1 连到 PC。`);
    return;
  }
  const serial = adb.serial;
  if (!serial) { logWarn('adb', '未配置 adb serial，跳过 adb reverse'); return; }
  const ports = adb.reversePorts?.length ? adb.reversePorts : [cfg.listen.videoPort, cfg.listen.controlPort];

  for (const p of ports) {
    const args = ['-s', serial, 'reverse', `tcp:${p}`, `tcp:${p}`];
    const r = await runCmd(exe, args, adb.timeoutMs ?? 15000);
    if (r.ok) {
      logInfo('adb', `reverse tcp:${p} -> tcp:${p} OK${r.stdout ? ` (${r.stdout})` : ''}`);
    } else {
      const detail = r.stderr || r.stdout || r.error || `exit ${r.code}`;
      logWarn('adb', `reverse tcp:${p} 失败: ${detail}（设备未连接？服务仍正常监听，App 暂时连不到 PC）`);
    }
  }
}

// ---------------------------------------------------------------------------
// 视频通道
// ---------------------------------------------------------------------------

const DX2V_HEADER_LEN = 16;

function buildDx2vHeader(width, height) {
  const buf = Buffer.alloc(DX2V_HEADER_LEN);
  buf.write('DX2V', 0, 'ascii');       // 0..3 magic
  buf[4] = 1;                          // 4: version
  buf[5] = 1;                          // 5: codec = H.264 Annex-B
  buf.writeUInt16BE(0, 6);             // 6..7: reserved
  buf.writeUInt32BE(width >>> 0, 8);   // 8..11: width
  buf.writeUInt32BE(height >>> 0, 12); // 12..15: height
  return buf;
}

class VideoHub {
  constructor({ cfg, logScope = 'video' }) {
    this.cfg = cfg;
    this.scope = logScope;
    this.server = null;
    this.clients = new Set();      // 协议上最多 1 个（新客户端踢掉旧的）
    this.active = null;
    this.headerDims = { width: cfg.video.width, height: cfg.video.height };
    this.header = buildDx2vHeader(this.headerDims.width, this.headerDims.height);
    this.slowTimeoutMs = cfg.video.slowClientTimeoutMs ?? 3000;
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.source = null;
  }

  /** scrcpy 源的实际视频尺寸由 codec meta 决定（可能随 max_size 缩放），拿到后更新 DX2V 头 */
  updateDimensions(width, height) {
    const w = Math.trunc(width);
    const h = Math.trunc(height);
    if (!(w > 0 && h > 0)) return;
    if (this.headerDims.width === w && this.headerDims.height === h) return;
    const prev = this.headerDims;
    this.headerDims = { width: w, height: h };
    this.header = buildDx2vHeader(w, h);
    logInfo(this.scope, `DX2V 头尺寸更新: ${prev.width}x${prev.height} -> ${w}x${h}（新连接使用新头；已连接客户端需重连）`);
  }

  attachSource(source) {
    this.source = source;
    source.on('data', (buf) => this.broadcast(buf));
    source.on('fatal', (err) => { logErr(this.scope, '视频源致命错误:', err.message); });
  }

  listen() {
    return new Promise((resolve, reject) => {
      const { host, videoPort } = this.cfg.listen;
      this.server = net.createServer((sock) => this.handleClient(sock));
      this.server.once('error', reject);
      this.server.listen(videoPort, host, () => {
        this.server.off('error', reject);
        this.server.on('error', (err) => logErr(this.scope, 'server 错误:', err.message));
        logInfo(this.scope, `监听 tcp://${host}:${videoPort}（DX2V 头 ${this.cfg.video.width}x${this.cfg.video.height}）`);
        resolve();
      });
    });
  }

  handleClient(sock) {
    const addr = `${sock.remoteAddress}:${sock.remotePort}`;
    // 只给最新客户端发：踢掉旧的
    for (const old of [...this.clients]) {
      logInfo(this.scope, `新客户端 ${addr} 接入，踢掉旧客户端 ${old.__addr}（协议：只发最新客户端）`);
      old.__kicked = true;
      old.destroy();
    }
    this.clients.clear();

    sock.setNoDelay(true);
    sock.setKeepAlive(true, 5000);
    sock.__addr = addr;
    sock.__blockedAt = 0;
    sock.__dropped = 0;
    sock.__bytes = 0;
    this.clients.add(sock);
    this.active = sock;

    logInfo(this.scope, `客户端已连接 ${addr}，发送 DX2V 头 (${this.headerDims.width}x${this.headerDims.height})`);
    sock.write(this.header);

    // 源若提供 bootstrap（scrcpy：SPS/PPS + 最近 GOP），新客户端可立即解码，不必等下一个关键帧
    const bootstrap = this.source?.getBootstrap?.();
    if (bootstrap && bootstrap.length) {
      sock.write(bootstrap);
      sock.__bytes += bootstrap.length;
      this.bytesOut += bootstrap.length;
      logInfo(this.scope, `为新客户端补发 ${bootstrap.length} 字节（SPS/PPS + 最近 GOP），可立即解码`);
    } else {
      logDebug(this.scope, '无 GOP 缓存可补发（客户端等下一个关键帧）');
    }

    sock.on('drain', () => { sock.__blockedAt = 0; });
    sock.on('close', () => {
      this.clients.delete(sock);
      if (this.active === sock) this.active = null;
      const reason = sock.__kicked ? '被新客户端踢掉' : '断开';
      logInfo(this.scope, `客户端 ${addr} ${reason}，本次发送 ${sock.__bytes} 字节，丢帧 ${sock.__dropped} 次`);
    });
    sock.on('error', (err) => logWarn(this.scope, `客户端 ${addr} socket 错误: ${err.code ?? err.message}`));
  }

  broadcast(buf) {
    this.bytesIn += buf.length;
    for (const sock of this.clients) {
      if (sock.destroyed || sock.writableEnded) { this.clients.delete(sock); continue; }
      // 慢客户端：绝不阻塞源。backpressure 期间丢弃数据；持续太久直接断开。
      if (sock.__blockedAt) {
        sock.__dropped += 1;
        if (Date.now() - sock.__blockedAt > this.slowTimeoutMs) {
          logWarn(this.scope, `客户端 ${sock.__addr} 连续 ${this.slowTimeoutMs}ms 无法接收（慢客户端），断开`);
          sock.destroy();
          this.clients.delete(sock);
        }
        continue;
      }
      const ok = sock.write(buf);
      sock.__bytes += buf.length;
      this.bytesOut += buf.length;
      if (!ok) {
        sock.__blockedAt = Date.now();
        logWarn(this.scope, `客户端 ${sock.__addr} 出现背压，暂停发送并丢帧直到 drain`);
      }
    }
  }

  getStats() {
    return {
      clients: this.clients.size,
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
    };
  }

  close() {
    return new Promise((resolve) => {
      for (const s of this.clients) { try { s.destroy(); } catch { /* ignore */ } }
      this.clients.clear();
      this.active = null;
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
  }
}

// ---------------------------------------------------------------------------
// 控制通道
// ---------------------------------------------------------------------------

class ControlHub {
  constructor({ cfg, sink, logScope = 'ctrl' }) {
    this.cfg = cfg;
    this.scope = logScope;
    this.sink = sink;
    this.server = null;
    this.clients = new Set();
    this.active = null;
    this.width = cfg.video.width;
    this.height = cfg.video.height;
    this.maxLine = 64 * 1024;
  }

  /** 与 VideoHub 同步源画面尺寸（触控坐标 clamp 用） */
  updateDimensions(width, height) {
    const w = Math.trunc(width);
    const h = Math.trunc(height);
    if (!(w > 0 && h > 0)) return;
    if (this.width === w && this.height === h) return;
    this.width = w;
    this.height = h;
    logInfo(this.scope, `触控坐标范围更新为 ${w}x${h}`);
  }

  listen() {
    return new Promise((resolve, reject) => {
      const { host, controlPort } = this.cfg.listen;
      this.server = net.createServer((sock) => this.handleClient(sock));
      this.server.once('error', reject);
      this.server.listen(controlPort, host, () => {
        this.server.off('error', reject);
        this.server.on('error', (err) => logErr(this.scope, 'server 错误:', err.message));
        logInfo(this.scope, `监听 tcp://${host}:${controlPort}（换行分隔 JSON）`);
        resolve();
      });
    });
  }

  handleClient(sock) {
    const addr = `${sock.remoteAddress}:${sock.remotePort}`;
    for (const old of [...this.clients]) {
      logInfo(this.scope, `新控制客户端 ${addr} 接入，断开旧客户端 ${old.__addr}`);
      old.__kicked = true;
      old.destroy();
    }
    this.clients.clear();

    sock.setNoDelay(true);
    sock.setKeepAlive(true, 5000);
    sock.__addr = addr;
    this.clients.add(sock);
    this.active = sock;
    logInfo(this.scope, `控制客户端已连接 ${addr}`);

    let pending = '';
    sock.on('data', (chunk) => {
      pending += chunk.toString('utf8');
      if (pending.length > this.maxLine) {
        logWarn(this.scope, `控制客户端 ${addr} 单行超长(${pending.length})，断开`);
        sock.destroy();
        return;
      }
      let idx;
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx).trim();
        pending = pending.slice(idx + 1);
        if (line) this.handleLine(line, sock);
      }
    });
    sock.on('close', () => {
      this.clients.delete(sock);
      if (this.active === sock) this.active = null;
      logInfo(this.scope, `控制客户端 ${addr} ${sock.__kicked ? '被新客户端踢掉' : '断开'}`);
    });
    sock.on('error', (err) => logWarn(this.scope, `控制客户端 ${addr} socket 错误: ${err.code ?? err.message}`));
  }

  handleLine(line, sock) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      logWarn(this.scope, `忽略非法 JSON 行 (${sock.__addr}): ${line.slice(0, 200)} — ${err.message}`);
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      logWarn(this.scope, `忽略非对象 JSON: ${line.slice(0, 200)}`);
      return;
    }
    switch (msg.t) {
      case 'hello':
        this.handleHello(msg);
        break;
      case 'touch':
        this.handleTouch(msg);
        break;
      case 'key':
        logInfo(this.scope, `key k=${msg.k ?? '?'}`);
        this.sink.handleKey({ k: msg.k, raw: msg, at: Date.now() });
        break;
      default:
        logWarn(this.scope, `未知消息类型 t=${msg.t ?? '(missing)'}: ${line.slice(0, 200)}`);
    }
  }

  handleHello(msg) {
    const w = Number(msg.w);
    const h = Number(msg.h);
    logInfo(this.scope, `hello w=${Number.isFinite(w) ? w : '?'} h=${Number.isFinite(h) ? h : '?'}（源画面 ${this.width}x${this.height}）`);
    if (Number.isFinite(w) && Number.isFinite(h) && (w !== this.width || h !== this.height)) {
      logWarn(this.scope, `App 上报的画面尺寸 ${w}x${h} 与服务端源画面 ${this.width}x${this.height} 不一致，触控坐标可能偏`);
    }
    this.sink.handleHello({ w, h, raw: msg, at: Date.now() });
  }

  handleTouch(msg) {
    const a = msg.a;
    if (a !== 'down' && a !== 'move' && a !== 'up') {
      logWarn(this.scope, `忽略未知 touch 动作 a=${String(a)}`);
      return;
    }
    const rawX = Number(msg.x);
    const rawY = Number(msg.y);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      logWarn(this.scope, `忽略坐标非法的 touch: ${JSON.stringify(msg)}`);
      return;
    }
    const maxX = Math.max(0, this.width - 1);
    const maxY = Math.max(0, this.height - 1);
    const x = Math.min(Math.max(0, Math.round(rawX)), maxX);
    const y = Math.min(Math.max(0, Math.round(rawY)), maxY);
    if (x !== rawX || y !== rawY) {
      logDebug(this.scope, `坐标 clamp: (${rawX},${rawY}) -> (${x},${y})`);
    }
    const down = msg.down === 1 || msg.down === true ? 1 : msg.down === 0 || msg.down === false ? 0 : undefined;
    logInfo(this.scope, `touch a=${a} x=${x} y=${y}${down === undefined ? '' : ` down=${down}`}`);
    this.sink.handleTouch({ a, x, y, down, raw: msg, at: Date.now() });
  }

  close() {
    return new Promise((resolve) => {
      for (const s of this.clients) { try { s.destroy(); } catch { /* ignore */ } }
      this.clients.clear();
      this.active = null;
      if (!this.server) return resolve();
      this.server.close(() => resolve());
    });
  }
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  const opts = parseArgv(argv);
  if (opts.help) { console.log(HELP); process.exit(0); }

  const cfg = applyCli(loadConfig(opts.config ?? path.join(__dirname, 'config.json')), opts);

  const ffmpegPath = resolveFfmpegPath(cfg);
  if (!ffmpegPath) logWarn('src', '未找到 ffmpeg 可执行文件，将尝试 PATH 里的 ffmpeg（可能不存在）');

  logInfo('main', '============================================');
  logInfo('main', `DexCast PC relay 启动 (pid=${process.pid})`);
  logInfo('main', `配置文件: ${cfg.__path}`);
  logInfo('main', `视频: ${cfg.listen.host}:${cfg.listen.videoPort}  控制: ${cfg.listen.host}:${cfg.listen.controlPort}`);
  logInfo('main', `源画面: ${cfg.video.width}x${cfg.video.height}  视频源: ${cfg.video.source}`);
  logInfo('main', `ffmpeg: ${ffmpegPath ?? '(PATH)'}`);
  if (String(cfg.video.source) === 'scrcpy') {
    logInfo('main', `scrcpy: serial=${cfg.scrcpy?.serial} display_id=${cfg.scrcpy?.displayId} ` +
      `adb=${cfg.scrcpy?.adbPath} server=${cfg.scrcpy?.jarPath} (v${cfg.scrcpy?.serverVersion})`);
  }
  logInfo('main', '============================================');

  // 构造视频源（可插拔）
  const sourceKind = String(cfg.video.source);
  let source;
  if (sourceKind === 'scrcpy') {
    const scrcpyOpts = { ...SCRCPY_DEFAULTS, ...cfg.scrcpy };
    source = new ScrcpyVideoSource(scrcpyOpts, (level, ...args) => log(level, 'scrcpy', ...args));
  } else if (sourceKind === 'pipe') {
    source = new PipeVideoSource();
  } else {
    const tpl = cfg.video.sources?.[sourceKind];
    if (!tpl) {
      const available = ['scrcpy', 'pipe', ...Object.keys(cfg.video.sources ?? {})];
      console.error(`未知视频源 --source=${sourceKind}；可用: ${available.join(', ')}`);
      process.exit(2);
    }
    source = new FfmpegVideoSource({
      kind: sourceKind,
      ffmpegPath,
      args: expandArgs(tpl, { width: cfg.video.width, height: cfg.video.height }),
      restartDelayMs: cfg.video.restartDelayMs,
      maxRestartDelayMs: cfg.video.maxRestartDelayMs,
    });
  }

  // TouchSink：--source=scrcpy 未显式指定时默认用 scrcpy control 协议回注
  const sinkKind = cfg.touch.sink ?? (sourceKind === 'scrcpy' ? 'scrcpy' : 'log');
  const sink = createTouchSink(sinkKind, cfg, { source });
  logInfo('main', `TouchSink: ${sink.name}`);

  const videoHub = new VideoHub({ cfg });
  const controlHub = new ControlHub({ cfg, sink });
  videoHub.attachSource(source);

  let shuttingDown = false;
  const shutdown = async (reason, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logInfo('main', `开始优雅退出：${reason}`);
    try { await Promise.race([Promise.resolve(source.stop()).catch(() => {}), sleep(6000)]); } catch (err) { logWarn('main', '停止视频源失败:', err.message); }
    try { await sink.close(); } catch { /* ignore */ }
    await Promise.allSettled([videoHub.close(), controlHub.close()]);
    logInfo('main', 'bye');
    const t = setTimeout(() => process.exit(code), 150);
    t.unref?.();
  };

  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('uncaughtException', (err) => {
    logErr('main', '未捕获异常:', err?.stack ?? err);
    shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (err) => {
    logErr('main', '未处理的 Promise rejection:', err?.stack ?? err);
  });

  // 先启动视频源；scrcpy 源等 codec meta 后再监听（DX2V 头尺寸必须是实际视频尺寸）
  source.start();
  if (typeof source.ready === 'function') {
    const startTimeoutMs = Number(cfg.scrcpy?.startTimeoutMs ?? 15000);
    logInfo('main', `等待 scrcpy 会话建立（codec meta，最多 ${startTimeoutMs}ms）…`);
    const meta = await Promise.race([source.ready(), sleep(startTimeoutMs).then(() => null)]);
    if (meta?.width && meta?.height) {
      videoHub.updateDimensions(meta.width, meta.height);
      controlHub.updateDimensions(meta.width, meta.height);
      logInfo('main', `DX2V 头和触控坐标采用 scrcpy 实际视频尺寸 ${meta.width}x${meta.height}`);
    } else {
      logWarn('main', `scrcpy codec meta 在 ${startTimeoutMs}ms 内未就绪，先用 config 尺寸 ` +
        `${cfg.video.width}x${cfg.video.height} 监听；视频源会继续自动重试`);
    }
    // 后续重连若视频尺寸变化，同步更新（新客户端生效）
    source.on('meta', (m) => {
      if (!m?.width || !m?.height) return;
      videoHub.updateDimensions(m.width, m.height);
      controlHub.updateDimensions(m.width, m.height);
    });
  }

  try {
    await Promise.all([videoHub.listen(), controlHub.listen()]);
  } catch (err) {
    logErr('main', `监听失败: ${err.message}（端口被占用？）`);
    try { await source.stop(); } catch { /* ignore */ }
    process.exit(1);
  }

  setupAdbReverse(cfg).catch((err) => logWarn('adb', 'adb reverse 异常:', err.message));
  await sink.init();
  logInfo('main', 'relay 已就绪');

  if (opts['exit-after-ms'] !== undefined) {
    const ms = Number(opts['exit-after-ms']);
    if (Number.isFinite(ms) && ms > 0) {
      logInfo('main', `--exit-after-ms=${ms}: 到点自动优雅退出（自测用）`);
      const t = setTimeout(() => shutdown('--exit-after-ms', 0), ms);
      t.unref?.();
    }
  }

  if (cfg.video.statsIntervalMs > 0) {
    const timer = setInterval(() => {
      const s = videoHub.getStats();
      logInfo('stats', `clients=${s.clients} sourceBytes=${s.bytesIn} sentBytes=${s.bytesOut}`);
    }, cfg.video.statsIntervalMs);
    timer.unref?.();
  }
}

main().catch((err) => {
  logErr('main', '启动失败:', err?.stack ?? err);
  process.exit(1);
});
