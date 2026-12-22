#!/usr/bin/env node
/**
 * DexCast scrcpy 协议客户端源
 * ===========================
 * 不依赖 scrcpy 客户端，直接和 scrcpy-server（手机内 app_process 运行）对话：
 *
 *   PC(本模块)  --adb reverse localabstract:scrcpy_<scid>-->  scrcpy-server（手机）
 *   video socket   : 64B 设备名 + 12B codec meta(u32 codec_id/width/height)
 *                    + 连续包 [pts u64 BE | size u32 BE | payload]
 *                    pts 最高位 bit63=config 包，bit62=关键帧（v3.3.x 协议）
 *   control socket : PC → 手机，消息 [type u8 | payload]，type=2 为 32B 触摸消息
 *
 * 本模块把视频包还原成 H.264 Annex-B 帧流（EventEmitter 'data'），并缓存
 * config(SPS/PPS) + 最近一个 GOP，供中途接入的客户端立即解码；
 * 同时提供 injectTouch()/injectKey()，把 App 的触控 JSON 编码成 scrcpy 控制消息
 * 注入到指定 display（display_id），这是 DeX 副屏触控回传的关键。
 *
 * 协议依据：../docs/research-source.md §5（scrcpy v3.3.1；本机 server 为 3.3.3，
 * 已从 scrcpy-server dex 中核对选项名与版本号，协议一致）。
 *
 * 无外部依赖，只用 node: 内置模块。单独自测见 tests/scrcpy-probe.mjs。
 */

import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 协议常量
// ---------------------------------------------------------------------------

const DEVICE_NAME_FIELD_LENGTH = 64;
const CODEC_META_LENGTH = 12;
const FRAME_HEADER_LENGTH = 12;
const MAX_PACKET_SIZE = 64 * 1024 * 1024;

const CODEC_H264 = 0x68323634; // 'h264'
const CODEC_H265 = 0x68323635; // 'h265'
const CODEC_AV1 = 0x00617631; // 'av1'

const PACKET_FLAG_CONFIG = 1n << 63n;
const PACKET_FLAG_KEY_FRAME = 1n << 62n;

// control message types (v3.3.x)
const CTRL_TYPE_INJECT_KEYCODE = 0;
const CTRL_TYPE_INJECT_TOUCH_EVENT = 2;

// MotionEvent actions
const ACTION_DOWN = 0;
const ACTION_UP = 1;
const ACTION_MOVE = 2;

const POINTER_ID_GENERIC_FINGER = 0xffffffffffffffffn - 1n; // -2
const PRESSURE_MAX = 0xffff;

// Android KeyEvent keycodes（只做常用映射，App v1 只用 back）
const KEYCODES = {
  back: 4,
  home: 3,
  recent: 187,
  app_switch: 187,
  menu: 82,
  enter: 66,
  power: 26,
  volume_up: 24,
  volume_down: 25,
};

const SCRCPY_DEFAULTS = {
  adbPath: 'C:\\Users\\zjc20\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe',
  serial: '192.168.31.158:38313',
  jarPath: path.resolve(__dirname, '..', 'tools', 'scrcpy', 'scrcpy-server'),
  remoteJar: '/data/local/tmp/scrcpy-server.jar',
  version: '3.3.3',
  displayId: 0,
  maxSize: 1920,
  maxFps: 30,
  videoBitRate: 8000000,
  socketPortBase: 27190,
  scid: null, // null = 每次启动随机生成（多实例安全）；填 8 位 hex 可固定
  logLevel: 'info',
  powerOn: false,
  killStaleServers: true,
  gopCacheBytes: 32 * 1024 * 1024,
  startTimeoutMs: 12000,
  adbTimeoutMs: 20000,
  pushTimeoutMs: 60000,
  restartDelayMs: 1000,
  maxRestartDelayMs: 8000,
  serverLogLevel: 'info',
};

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function defaultLog(level, ...args) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const d = new Date();
  const ts = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  const line = `${ts} [scrcpy]${level === 'info' ? '' : ' ' + level.toUpperCase()}:`;
  if (level === 'error') console.error(line, ...args);
  else console.log(line, ...args);
}

/** 保证 buffer 以 Annex-B 起始码开头（scrcpy config 包可能不带起始码） */
export function ensureAnnexB(buf) {
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 0 && buf[3] === 1) return buf;
  if (buf.length >= 3 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1) return buf;
  return Buffer.concat([Buffer.from([0, 0, 0, 1]), buf]);
}

function codecName(id) {
  if (id === CODEC_H264) return 'h264';
  if (id === CODEC_H265) return 'h265';
  if (id === CODEC_AV1) return 'av1';
  return `0x${id.toString(16)}`;
}

/** 顺序读 socket 的字节队列（处理 TCP 分片） */
class DataReader {
  constructor(sock) {
    this.sock = sock;
    this.chunks = [];
    this.length = 0;
    this.pending = null;
    this.failed = null;
    this.onData = (b) => {
      this.chunks.push(b);
      this.length += b.length;
      this._flush();
    };
    this.onFail = (err) => {
      if (!this.failed) this.failed = err instanceof Error ? err : new Error(String(err));
      this._flush();
    };
    this.onEnd = () => this.onFail(new Error('socket ended'));
    this.onClose = () => this.onFail(new Error('socket closed'));
    sock.on('data', this.onData);
    sock.once('end', this.onEnd);
    sock.once('close', this.onClose);
    sock.once('error', (err) => this.onFail(err));
  }

  _take(n) {
    if (this.chunks[0].length >= n) {
      const out = this.chunks[0].subarray(0, n);
      const rest = this.chunks[0].subarray(n);
      if (rest.length) this.chunks[0] = rest; else this.chunks.shift();
      this.length -= n;
      return out;
    }
    const all = Buffer.concat(this.chunks);
    this.chunks = [];
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    if (rest.length) this.chunks.push(rest);
    this.length = rest.length;
    return out;
  }

  _flush() {
    if (!this.pending) return;
    if (this.length >= this.pending.n) {
      const p = this.pending;
      this.pending = null;
      try { p.resolve(this._take(p.n)); } catch (err) { p.reject(err); }
    } else if (this.failed) {
      const p = this.pending;
      this.pending = null;
      p.reject(this.failed);
    }
  }

  read(n) {
    if (this.length >= n) {
      try { return Promise.resolve(this._take(n)); } catch (err) { return Promise.reject(err); }
    }
    if (this.failed) return Promise.reject(this.failed);
    if (this.pending) return Promise.reject(new Error('DataReader: 并发 read 未支持'));
    return new Promise((resolve, reject) => {
      this.pending = { n, resolve, reject };
      this._flush();
    });
  }

  destroy() {
    this.sock.off('data', this.onData);
    this.sock.off('end', this.onEnd);
    this.sock.off('close', this.onClose);
    this.chunks = [];
    this.length = 0;
    if (this.pending) { this.pending.reject(new Error('reader destroyed')); this.pending = null; }
  }
}

// ---------------------------------------------------------------------------
// ScrcpyVideoSource
// ---------------------------------------------------------------------------

export class ScrcpyVideoSource extends EventEmitter {
  /**
   * @param {object} opts 见 SCRCPY_DEFAULTS，可覆盖
   * @param {(level:string,...args:any[])=>void} [log]
   */
  constructor(opts = {}, log = defaultLog) {
    super();
    this.opts = { ...SCRCPY_DEFAULTS, ...opts };
    this.log = log;
    this.kind = 'scrcpy';

    this.stopping = false;
    this.starting = false;
    this.connected = false;
    this.port = 0;
    // scid 是 adb 隧道名（localabstract:scrcpy_<scid>，server 侧 String.format("scrcpy_%08x", scid)）。
    // 未配置时随机生成：多个 relay/scrcpy 实例并行时不会互相抢隧道名、也不会互相 pkill。
    const rawScid = this.opts.scid;
    let scidHex;
    if (rawScid === null || rawScid === undefined || rawScid === '' || rawScid === 'random') {
      scidHex = Math.floor(Math.random() * 0x7fffffff).toString(16).padStart(8, '0');
    } else {
      scidHex = String(rawScid).replace(/^0x/i, '').padStart(8, '0');
    }
    this.scidHex = scidHex.slice(-8);
    this.abstractName = `scrcpy_${this.scidHex}`;

    this.acceptServer = null;
    this.serverChild = null;
    this.videoSock = null;
    this.controlSock = null;
    this.reader = null;

    this.codecId = null;
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.deviceName = '';

    this.configBuffer = null; // 最近的 codec config（SPS/PPS，Annex-B）
    this.gop = [];            // 最近一个关键帧起的包
    this.gopBytes = 0;
    this.gopOverflowed = false;

    this.meta = null;
    this._metaWaiters = [];
    this.restartTimer = null;
    this.failures = 0;
    this.sessionStartedAt = 0;

    // 统计
    this.stats = { packets: 0, bytes: 0, configPackets: 0, keyFrames: 0, lastPts: 0 };

    this._onMeta = this._onMeta.bind(this);
  }

  // ------------------------------------------------------------------ 启动

  start() {
    if (this.stopping || this.starting) return;
    this.starting = true;
    this._startSession()
      .catch((err) => {
        this.log('error', `会话启动失败: ${err.message}`);
        this._cleanupSession();
        this._scheduleRestart();
      })
      .finally(() => { this.starting = false; });
  }

  async _startSession() {
    this.failures = 0;
    this.log('info', `启动 scrcpy 会话: serial=${this.opts.serial} display_id=${this.opts.displayId} scid=${this.scidHex} ` +
      `max_size=${this.opts.maxSize} max_fps=${this.opts.maxFps} bitrate=${this.opts.videoBitRate}`);

    await this._killStaleServers();
    await this._ensureJar();

    this.port = await this._listenOnFreePort();

    this.log('debug', `adb reverse localabstract:${this.abstractName} tcp:${this.port}`);
    await this._adb(['reverse', '--remove', `localabstract:${this.abstractName}`]); // 幂等清理
    const rev = await this._adb(['reverse', `localabstract:${this.abstractName}`, `tcp:${this.port}`]);
    if (!rev.ok) throw new Error(`adb reverse 失败: ${rev.stderr || rev.error}`);
    this.log('info', `adb reverse OK: localabstract:${this.abstractName} -> tcp:${this.port}`);

    this._spawnScrcpyServer();

    const conns = await this._waitConnections(this.opts.startTimeoutMs);
    if (this.stopping) return;
    if (!conns.video) throw new Error(`等待视频 socket 超时（${this.opts.startTimeoutMs}ms），scrcpy-server 没连上来？`);
    if (!conns.control) throw new Error('等待控制 socket 超时（control=true 时必须有两个 socket）');
    this.videoSock = conns.video;
    this.controlSock = conns.control;
    this.connected = true;
    this.sessionStartedAt = Date.now();

    // 控制 socket：设备→PC 消息（剪贴板等）只读丢弃，避免缓冲堆积
    this.controlSock.on('data', (b) => this.log('debug', `control 收到设备消息 ${b.length}B: ${b.subarray(0, 1).toString('hex')}`));
    this.controlSock.on('error', (err) => this.log('warn', `control socket 错误: ${err.message}`));

    // 视频握手
    this.reader = new DataReader(this.videoSock);
    const nameBuf = await this.reader.read(DEVICE_NAME_FIELD_LENGTH);
    this.deviceName = nameBuf.toString('utf8').replace(/\0[\s\S]*$/, '');
    const metaBuf = await this.reader.read(CODEC_META_LENGTH);
    this.codecId = metaBuf.readUInt32BE(0);
    this.videoWidth = metaBuf.readUInt32BE(4);
    this.videoHeight = metaBuf.readUInt32BE(8);
    this.log('info', `设备: "${this.deviceName}"  codec=${codecName(this.codecId)}(${this.codecId.toString(16)})  ` +
      `视频尺寸=${this.videoWidth}x${this.videoHeight}`);
    if (this.codecId !== CODEC_H264) {
      this.log('warn', `codec 不是 h264（${codecName(this.codecId)}）：中继协议 DX2V 只支持 H.264，客户端可能解不了`);
    }
    this._onMeta({ codecId: this.codecId, width: this.videoWidth, height: this.videoHeight, deviceName: this.deviceName });

    this.emit('started', this.meta);
    this.log('info', 'scrcpy 会话已建立（video+control），开始转发 H.264');

    this._videoLoop().catch((err) => {
      if (this.stopping) return;
      this.log('warn', `视频循环结束: ${err.message}`);
      this._cleanupSession();
      this._scheduleRestart();
    });
  }

  _onMeta(meta) {
    this.meta = meta;
    const waiters = this._metaWaiters;
    this._metaWaiters = [];
    for (const w of waiters) w(meta);
    this.emit('meta', meta);
  }

  /** 等首个 codec meta（尺寸）。已在跑则立即返回。 */
  ready() {
    if (this.meta) return Promise.resolve(this.meta);
    return new Promise((resolve) => this._metaWaiters.push(resolve));
  }

  // ------------------------------------------------------------------ jar / adb / 监听

  /**
   * 启动前清理**本会话 scid** 的残留 scrcpy-server 进程。
   * 注意：绝对不能 pkill 全部 `com.genymobile.scrcpy.Server`，否则会杀掉其它并行运行的
   * relay/scrcpy 会话（实测踩过坑：会互相每 2.4s 杀一次）。scid 是每个 relay 实例唯一的
   * 隧道标识，用 `scid=xxxx` 精确匹配才是安全的清理范围。
   */
  async _killStaleServers() {
    if (this.opts.killStaleServers === false) return;
    const r = await this._adb(['shell', 'pkill', '-f', `scid=${this.scidHex}`], 8000);
    if (r.ok) this.log('debug', `已清理本 scid 残留的 scrcpy-server 进程（scid=${this.scidHex}）`);
    else this.log('debug', `清理旧 scrcpy-server：无残留或失败（${(r.stderr || r.error || '').trim() || `exit ${r.code}`}）`);
  }

  /** 退出时只杀本会话（scid 唯一）的 server 进程 */
  async _killOurServers() {
    const r = await this._adb(['shell', 'pkill', '-f', `scid=${this.scidHex}`], 8000);
    if (r.ok) this.log('debug', `已杀掉本会话的 scrcpy-server 进程（scid=${this.scidHex}）`);
  }

  async _ensureJar() {
    const jar = this.opts.jarPath;
    if (!jar || !fs.existsSync(jar)) throw new Error(`找不到 scrcpy-server: ${jar}（用 --scrcpy-jar=绝对路径 指定）`);
    const localSize = fs.statSync(jar).size;
    const r = await this._adb(['shell', `wc -c < ${this.opts.remoteJar}`]);
    const remoteSize = parseInt((r.stdout || '').trim(), 10);
    if (r.ok && remoteSize === localSize) {
      this.log('debug', `scrcpy-server 已在设备上（${localSize}B），跳过 push`);
      return;
    }
    this.log('info', `push scrcpy-server -> ${this.opts.remoteJar}（${localSize}B）`);
    const p = await this._adb(['push', jar, this.opts.remoteJar], this.opts.pushTimeoutMs);
    if (!p.ok) throw new Error(`adb push scrcpy-server 失败: ${p.stderr || p.error}`);
  }

  _listenOnFreePort() {
    const base = Number(this.opts.socketPortBase ?? 27190);
    return new Promise((resolve, reject) => {
      let attempt = 0;
      const tryPort = (port) => {
        if (attempt > 50) { reject(new Error('找不到空闲本地端口用于 scrcpy 隧道')); return; }
        attempt += 1;
        const srv = net.createServer((sock) => this._onConnection(sock));
        srv.once('error', (err) => {
          if (err.code === 'EADDRINUSE') tryPort(port + 1);
          else reject(err);
        });
        srv.listen(port, '127.0.0.1', () => {
          srv.off('error', (err) => reject(err));
          srv.on('error', (err) => this.log('warn', `accept server 错误: ${err.message}`));
          this.acceptServer = srv;
          this.log('debug', `等待 scrcpy-server 连接 tcp://127.0.0.1:${port}`);
          resolve(port);
        });
      };
      tryPort(base);
    });
  }

  _onConnection(sock) {
    sock.setNoDelay(true);
    if (!this.videoSock) {
      this.videoSock = sock;
      this.log('debug', '收到 video socket');
    } else if (!this.controlSock) {
      this.controlSock = sock;
      this.log('debug', '收到 control socket');
    } else {
      this.log('warn', '收到多余的 socket，关闭（协议只应有 video+control）');
      sock.destroy();
    }
  }

  async _waitConnections(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!(this.videoSock && this.controlSock) && Date.now() < deadline && !this.stopping) {
      await sleep(20);
    }
    return { video: this.videoSock, control: this.controlSock };
  }

  _spawnScrcpyServer() {
    const o = this.opts;
    // 只传必要参数（scrcpy 官方客户端也是这么做的：默认值全部交给 server 端默认）
    // 实测教训：多余地显式传 send_dummy_byte/send_*_meta/power_on/clipboard_autosync 等
    // 会让 Samsung Android 13 上的 scrcpy-server 在握手后崩溃（stack corruption）。
    const params = [
      `scid=${this.scidHex}`,
      `audio=${o.audio ? 'true' : 'false'}`,
      `log_level=${o.serverLogLevel ?? o.logLevel}`,
    ];
    if (o.displayId !== null && o.displayId !== undefined) params.push(`display_id=${o.displayId}`);
    if (o.maxSize) params.push(`max_size=${o.maxSize}`);
    if (o.maxFps) params.push(`max_fps=${o.maxFps}`);
    if (o.videoBitRate) params.push(`video_bit_rate=${o.videoBitRate}`);
    if (o.videoCodec) params.push(`video_codec=${o.videoCodec}`);
    if (Array.isArray(o.extraParams)) params.push(...o.extraParams);
    if (o.tunnelForward) params.push('tunnel_forward=true'); // 默认 reverse 模式
    if (o.control === false) params.push('control=false');

    const args = [
      '-s', o.serial,
      'shell',
      `CLASSPATH=${o.remoteJar}`,
      'app_process', '/', 'com.genymobile.scrcpy.Server',
      o.version,
      ...params,
    ];
    this.log('info', `启动 scrcpy-server: ${o.version} ${params.join(' ')}`);
    const child = spawn(o.adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.serverChild = child;

    const onLine = (line) => {
      const s = line.trim();
      if (s) this.log('debug', `[server] ${s}`);
    };
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', onLine);
    readline.createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', (l) => {
      const s = l.trim();
      if (!s) return;
      // scrcpy-server 的 INFO 日志走 stderr，只在 info 级别显示关键行
      if (/ERROR|Exception|error|failed|Failed/.test(s)) this.log('warn', `[server] ${s}`);
      else this.log('debug', `[server] ${s}`);
    });
    child.on('error', (err) => this.log('error', `spawn adb shell 失败: ${err.message}`));
    child.on('exit', (code, signal) => {
      this.serverChild = null;
      if (this.stopping) return;
      this.log('warn', `scrcpy-server 进程退出 code=${code} signal=${signal ?? ''}`);
      // 视频循环通常会因 socket 关闭先报错；这里兜底触发重启
      this._cleanupSession();
      this._scheduleRestart();
    });
  }

  _adb(args, timeoutMs = this.opts.adbTimeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (r) => { if (!settled) { settled = true; resolve(r); } };
      let child;
      try {
        child = execFile(this.opts.adbPath, ['-s', this.opts.serial, ...args],
          { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
          (err, stdout, stderr) => done({
            ok: !err,
            code: err?.code ?? 0,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            error: err ? err.message : null,
          }));
        child.on('error', (err) => done({ ok: false, code: -1, stdout: '', stderr: '', error: err.message }));
      } catch (err) {
        done({ ok: false, code: -1, stdout: '', stderr: '', error: err.message });
      }
    });
  }

  // ------------------------------------------------------------------ 视频

  async _videoLoop() {
    const reader = this.reader;
    let firstConfigLogged = false;
    let firstKeyLogged = false;
    while (!this.stopping) {
      const hdr = await reader.read(FRAME_HEADER_LENGTH);
      const ptsAndFlags = hdr.readBigUInt64BE(0);
      const size = hdr.readUInt32BE(8);
      const isConfig = (ptsAndFlags & PACKET_FLAG_CONFIG) !== 0n;
      const isKey = (ptsAndFlags & PACKET_FLAG_KEY_FRAME) !== 0n;
      const pts = ptsAndFlags & (PACKET_FLAG_KEY_FRAME - 1n); // bit0..61

      if (size === 0) {
        this.log('debug', '收到 size=0 的空包，跳过');
        continue;
      }
      if (size > MAX_PACKET_SIZE) throw new Error(`视频包大小异常: ${size}B（协议失步？）`);
      const payload = await reader.read(size);
      this.stats.packets += 1;
      this.stats.bytes += payload.length;
      this.stats.lastPts = Number(pts);
      this._handlePacket(payload, { isConfig, isKey });
      if (isConfig) {
        this.stats.configPackets += 1;
        if (!firstConfigLogged) { firstConfigLogged = true; this.log('info', `首个 codec config 包: ${payload.length}B（SPS/PPS）`); }
      }
      if (isKey) {
        this.stats.keyFrames += 1;
        if (!firstKeyLogged) { firstKeyLogged = true; this.log('info', `首个关键帧: ${payload.length}B`); }
      }
    }
  }

  _handlePacket(payload, { isConfig, isKey }) {
    const annexB = ensureAnnexB(payload);
    if (isConfig) {
      this.configBuffer = annexB;
    }
    if (isKey) {
      this.gop = [annexB];
      this.gopBytes = annexB.length;
      this.gopOverflowed = false;
    } else if (!isConfig) {
      if (this.gop.length) {
        if (this.gopBytes + annexB.length <= this.opts.gopCacheBytes) {
          this.gop.push(annexB);
          this.gopBytes += annexB.length;
        } else {
          // GOP 太大：放弃缓存，等下一个关键帧再重建（新客户端最多等到下一个 IDR）
          if (!this.gopOverflowed) {
            this.log('warn', `GOP 缓存超过 ${this.opts.gopCacheBytes} 字节，停止缓存（新客户端将等待下一个关键帧）`);
            this.gopOverflowed = true;
          }
          this.gop = [];
          this.gopBytes = 0;
        }
      }
    }
    this.emit('data', annexB);
  }

  /** 新客户端接入时补发：config(SPS/PPS) + 最近的 GOP（可为 null） */
  getBootstrap() {
    const parts = [];
    if (this.configBuffer) parts.push(this.configBuffer);
    if (this.gop.length) parts.push(...this.gop);
    if (!parts.length) return null;
    return Buffer.concat(parts);
  }

  get videoSize() {
    return { width: this.videoWidth, height: this.videoHeight };
  }

  // ------------------------------------------------------------------ 控制（注入）

  _controlWrite(buf) {
    if (!this.controlSock || this.controlSock.destroyed || !this.controlSock.writable) {
      return { ok: false, reason: 'control socket 未连接（scrcpy 会话未就绪或正在重启）' };
    }
    try {
      this.controlSock.write(buf);
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  }

  _clampCoord(v, max) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return 0;
    return Math.min(Math.max(0, n), Math.max(0, max - 1));
  }

  /**
   * scrcpy INJECT_TOUCH_EVENT（32B）：
   * [0]=type 2, [1]=action, [2..10]=pointer_id u64, [10..14]=x i32, [14..18]=y i32,
   * [18..20]=screen_w u16, [20..22]=screen_h u16, [22..24]=pressure u16,
   * [24..28]=action_button u32, [28..32]=buttons u32
   */
  injectTouch({ a, x, y, down }) {
    const action = a === 'down' ? ACTION_DOWN : a === 'up' ? ACTION_UP : a === 'move' ? ACTION_MOVE : null;
    if (action === null) return { ok: false, reason: `未知触控动作: ${a}` };
    if (!this.videoWidth || !this.videoHeight) return { ok: false, reason: '视频尺寸未知（meta 未就绪）' };
    const cx = this._clampCoord(x, this.videoWidth);
    const cy = this._clampCoord(y, this.videoHeight);
    const buf = Buffer.alloc(32);
    buf.writeUInt8(CTRL_TYPE_INJECT_TOUCH_EVENT, 0);
    buf.writeUInt8(action, 1);
    buf.writeBigUInt64BE(POINTER_ID_GENERIC_FINGER, 2);
    buf.writeInt32BE(cx, 10);
    buf.writeInt32BE(cy, 14);
    buf.writeUInt16BE(this.videoWidth & 0xffff, 18);
    buf.writeUInt16BE(this.videoHeight & 0xffff, 20);
    buf.writeUInt16BE(action === ACTION_UP ? 0 : PRESSURE_MAX, 22);
    buf.writeUInt32BE(0, 24);
    buf.writeUInt32BE(0, 28);
    const r = this._controlWrite(buf);
    return r.ok ? { ok: true, x: cx, y: cy, action: a } : r;
  }

  /** INJECT_KEYCODE(14B)：[0]=0, [1]=action, [2..6]=keycode u32, [6..10]=repeat u32, [10..14]=metaState u32 */
  injectKey({ k, action = 'tap' }) {
    const keycode = typeof k === 'number' ? k : KEYCODES[String(k).toLowerCase()];
    if (!keycode) return { ok: false, reason: `未知按键: ${k}` };
    const mk = (act) => {
      const b = Buffer.alloc(14);
      b.writeUInt8(CTRL_TYPE_INJECT_KEYCODE, 0);
      b.writeUInt8(act, 1);
      b.writeUInt32BE(keycode, 2);
      b.writeUInt32BE(0, 6);
      b.writeUInt32BE(0, 10);
      return b;
    };
    if (action === 'down') return this._controlWrite(mk(0));
    if (action === 'up') return this._controlWrite(mk(1));
    const r1 = this._controlWrite(mk(0));
    const r2 = this._controlWrite(mk(1));
    return r1.ok && r2.ok ? { ok: true, keycode } : (r1.ok ? r2 : r1);
  }

  // ------------------------------------------------------------------ 清理 / 重启

  _cleanupSession() {
    this.connected = false;
    this.meta = null;
    if (this.reader) { try { this.reader.destroy(); } catch { /* ignore */ } this.reader = null; }
    if (this.videoSock) { try { this.videoSock.destroy(); } catch { /* ignore */ } this.videoSock = null; }
    if (this.controlSock) { try { this.controlSock.destroy(); } catch { /* ignore */ } this.controlSock = null; }
    if (this.serverChild) {
      try { this.serverChild.kill(); } catch { /* ignore */ }
      this.serverChild = null;
    }
    if (this.acceptServer) {
      try { this.acceptServer.close(); } catch { /* ignore */ }
      this.acceptServer = null;
    }
    // 清掉缓存（重连后码流从头开始）
    this.configBuffer = null;
    this.gop = [];
    this.gopBytes = 0;
    this.gopOverflowed = false;
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.codecId = null;
    // 移除 reverse（尽力而为，不等待）
    if (this.port && !this.stopping) {
      this._adb(['reverse', '--remove', `localabstract:${this.abstractName}`]).catch(() => {});
    }
  }

  _scheduleRestart() {
    if (this.stopping || this.restartTimer) return;
    this.failures += 1;
    const o = this.opts;
    const delay = Math.min(o.restartDelayMs * Math.pow(2, Math.min(this.failures - 1, 4)), o.maxRestartDelayMs);
    this.log('warn', `scrcpy 会话将在 ${delay}ms 后重试（第 ${this.failures} 次失败）`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.start();
    }, delay);
    this.restartTimer.unref?.();
  }

  async stop() {
    this.stopping = true;
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null; }
    this.log('info', '停止 scrcpy 会话');
    this._cleanupSession();
    // adb 在 Wi-Fi 下可能很慢：清理动作必须有上限，不能拖住 relay 退出
    const bounded = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), sleep(ms)]);
    await bounded(this._killOurServers(), 2500);
    await bounded(this._adb(['reverse', '--remove', `localabstract:${this.abstractName}`], 6000), 2500);
  }
}

export { SCRCPY_DEFAULTS };
