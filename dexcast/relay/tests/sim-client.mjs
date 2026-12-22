#!/usr/bin/env node
/**
 * DexCast 模拟客户端（模拟 Mate X2 上的 DexCast App），用于 PC 中继自测。
 *
 * 默认模式（冒烟测试）:
 *   1. 连控制口 27184，发 hello + down/move/up 若干触控事件；
 *   2. 连视频口 27183，校验 16 字节 DX2V 头（magic/version/codec/width/height）；
 *   3. 收 N 秒 H.264 Annex-B 字节流，解析 NAL：必须有 SPS(7)/PPS(8)/IDR(5)，
 *      解析 SPS 里的真实宽高并与头对比，检查数据持续流入（无 0 字节/卡死）；
 *   4. 打印结论，失败时非 0 退出。
 *
 * 接管模式（--takeover）:
 *   验证"只服务最新客户端"：连视频客户端 v1，再连 v2 -> v1 必须被服务端断开、v2 收到头；
 *   控制通道同理。
 *
 * 用法:
 *   node tests/sim-client.mjs
 *   node tests/sim-client.mjs --seconds=3
 *   node tests/sim-client.mjs --takeover
 *   node tests/sim-client.mjs --width=1920 --height=1080 --video-port=27183 --control-port=27184
 *
 * 零依赖，只用 node: 内置模块。
 */

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELAY_ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return !!ok;
}
function note(msg) { console.log(`      ${msg}`); }

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}
function log(...args) { console.log(`${stamp()} [sim]`, ...args); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const BOOL_FLAGS = new Set(['help', 'takeover', 'skip-control']);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') { opts.help = true; continue; }
    if (!a.startsWith('--')) continue;
    let key = a.slice(2);
    let val = null;
    const eq = key.indexOf('=');
    if (eq >= 0) { val = key.slice(eq + 1); key = key.slice(0, eq); }
    if (BOOL_FLAGS.has(key)) { opts[key] = val === null ? true : val !== 'false'; continue; }
    if (val === null) val = argv[++i];
    opts[key] = val;
  }
  return opts;
}

function loadExpectedSize(opts) {
  let cfg = null;
  try { cfg = JSON.parse(fs.readFileSync(path.join(RELAY_ROOT, 'config.json'), 'utf8')); } catch { /* ignore */ }
  const w = Number(opts.width ?? cfg?.video?.width ?? 1920);
  const h = Number(opts.height ?? cfg?.video?.height ?? 1080);
  return { w, h, cfg };
}

function connect(host, port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    const onErr = (err) => { sock.off('connect', onConn); reject(err); };
    const onConn = () => { sock.off('error', onErr); sock.setNoDelay(true); resolve(sock); };
    sock.once('error', onErr);
    sock.once('connect', onConn);
  });
}

function waitClose(sock, timeoutMs) {
  return new Promise((resolve) => {
    if (sock.destroyed || sock.closed) return resolve(true);
    const timer = setTimeout(() => { cleanup(); resolve(false); }, timeoutMs);
    const onClose = () => { cleanup(); resolve(true); };
    const cleanup = () => { clearTimeout(timer); sock.off('close', onClose); };
    sock.once('close', onClose);
  });
}

// ---------------------------------------------------------------------------
// DX2V 头
// ---------------------------------------------------------------------------

const HEADER_LEN = 16;

function parseHeader(buf) {
  if (buf.length < HEADER_LEN) throw new Error(`头部字节不足: ${buf.length}`);
  return {
    magic: buf.subarray(0, 4).toString('ascii'),
    version: buf[4],
    codec: buf[5],
    reserved: buf.readUInt16BE(6),
    width: buf.readUInt32BE(8),
    height: buf.readUInt32BE(12),
  };
}

// ---------------------------------------------------------------------------
// Annex-B NAL 解析
// ---------------------------------------------------------------------------

/** 返回 [{ startCodeOffset, type, payloadStart, payloadEnd }] */
function splitNalUnits(buf) {
  const starts = [];
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      starts.push(i);
      i += 2; // 跳过 start code，避免把 00 00 00 01 的尾部重复计入
    }
  }
  const nals = [];
  for (let k = 0; k < starts.length; k++) {
    const sc = starts[k];
    const nalStart = sc + 3;
    if (nalStart >= buf.length) break;
    const nalEnd = k + 1 < starts.length ? starts[k + 1] : buf.length;
    // 4 字节起始码时下一个 NAL 的 start 前面还有一个 0，不属于本 NAL 数据
    let end = nalEnd;
    if (k + 1 < starts.length && nalEnd - 1 > nalStart && buf[nalEnd - 1] === 0) end = nalEnd - 1;
    nals.push({ startCodeOffset: sc, type: buf[nalStart] & 0x1f, payloadStart: nalStart, payloadEnd: end, length: end - nalStart });
  }
  return nals;
}

function removeEmulationPrevention(buf) {
  const out = Buffer.alloc(buf.length);
  let o = 0;
  let zeros = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (zeros === 2 && b === 0x03) { zeros = 0; continue; }
    out[o++] = b;
    if (b === 0) zeros += 1; else zeros = 0;
  }
  return out.subarray(0, o);
}

class BitReader {
  constructor(buf) { this.buf = buf; this.bit = 0; }
  readBit() {
    if (this.bit >= this.buf.length * 8) throw new Error('SPS 位读取越界');
    const byte = this.buf[this.bit >> 3];
    const b = (byte >> (7 - (this.bit & 7))) & 1;
    this.bit += 1;
    return b;
  }
  readBits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v >>> 0;
  }
  readUE() {
    let zeros = 0;
    while (this.readBit() === 0) {
      zeros += 1;
      if (zeros > 32) throw new Error('SPS ue(v) 非法');
    }
    if (zeros === 0) return 0;
    return (1 << zeros) - 1 + this.readBits(zeros);
  }
  readSE() {
    const ue = this.readUE();
    return ue & 1 ? (ue + 1) / 2 : -(ue / 2);
  }
}

/** 解析 SPS（入参为不含 NAL header 字节的 SPS 负载），返回 { profileIdc, levelIdc, width, height, chromaFormatIdc } */
function parseSps(spsPayload) {
  const rbsp = removeEmulationPrevention(spsPayload);
  const r = new BitReader(rbsp);
  const profileIdc = r.readBits(8);
  r.readBits(8); // constraint flags
  const levelIdc = r.readBits(8);
  r.readUE(); // seq_parameter_set_id
  let chromaFormatIdc = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
    chromaFormatIdc = r.readUE();
    if (chromaFormatIdc === 3) r.readBit();
    r.readUE(); // bit_depth_luma_minus8
    r.readUE(); // bit_depth_chroma_minus8
    r.readBit(); // qpprime_y_zero_transform_bypass_flag
    if (r.readBit()) { // seq_scaling_matrix_present_flag
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        if (r.readBit()) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8;
          let nextScale = 8;
          for (let j = 0; j < size; j++) {
            if (nextScale !== 0) {
              const delta = r.readSE();
              nextScale = (lastScale + delta + 256) % 256;
            }
            lastScale = nextScale === 0 ? lastScale : nextScale;
          }
        }
      }
    }
  }
  r.readUE(); // log2_max_frame_num_minus4
  const picOrderCntType = r.readUE();
  if (picOrderCntType === 0) {
    r.readUE(); // log2_max_pic_order_cnt_lsb_minus4
  } else if (picOrderCntType === 1) {
    r.readBit(); // delta_pic_order_always_zero_flag
    r.readSE(); // offset_for_non_ref_pic
    r.readSE(); // offset_for_top_to_bottom_field
    const numRefFrames = r.readUE();
    for (let i = 0; i < numRefFrames; i++) r.readSE();
  }
  r.readUE(); // max_num_ref_frames
  r.readBit(); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbsMinus1 = r.readUE();
  const picHeightInMapUnitsMinus1 = r.readUE();
  const frameMbsOnlyFlag = r.readBit();
  if (!frameMbsOnlyFlag) r.readBit(); // mb_adaptive_frame_field_flag
  r.readBit(); // direct_8x8_inference_flag
  let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
  if (r.readBit()) { // frame_cropping_flag
    cropLeft = r.readUE();
    cropRight = r.readUE();
    cropTop = r.readUE();
    cropBottom = r.readUE();
  }
  r.readBit(); // vui_parameters_present_flag

  // CropUnit 按 4:2:0 / 4:2:2 / 4:4:4 / 单色 推导（常见情况够用）
  const subWidthC = chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1;
  const subHeightC = chromaFormatIdc === 1 ? 2 : 1;
  const cropUnitX = chromaFormatIdc === 0 ? 1 : subWidthC;
  const cropUnitY = chromaFormatIdc === 0 ? 2 - frameMbsOnlyFlag : subHeightC * (2 - frameMbsOnlyFlag);

  const width = (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 - (cropTop + cropBottom) * cropUnitY;
  return { profileIdc, levelIdc, width, height, chromaFormatIdc };
}

const NAL_NAMES = { 1: 'non-IDR slice', 5: 'IDR slice', 6: 'SEI', 7: 'SPS', 8: 'PPS', 9: 'AUD' };
function nalName(t) { return `${t}(${NAL_NAMES[t] ?? 'other'})`; }

// ---------------------------------------------------------------------------
// 采集视频：头 + N 秒码流
// ---------------------------------------------------------------------------

function collectVideo(sock, { headerTimeoutMs, durationMs }) {
  return new Promise((resolve, reject) => {
    const state = {
      connectedAt: Date.now(),
      headerAt: null,
      header: null,
      restBuf: [],
      chunks: 0,
      arrivals: [],
      firstDataAt: null,
      lastDataAt: null,
      streamBytes: 0,
    };
    let pending = Buffer.alloc(0);
    let headerTimer = null;
    let doneTimer = null;
    let settled = false;

    const cleanup = () => {
      if (headerTimer) clearTimeout(headerTimer);
      if (doneTimer) clearTimeout(doneTimer);
      sock.off('data', onData);
      sock.off('error', onError);
      sock.off('close', onClose);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ...state, stream: Buffer.concat(state.restBuf) });
    };
    const onError = (err) => fail(new Error(`视频 socket 错误: ${err.message}`));
    const onClose = () => fail(new Error('视频连接在采集结束前被关闭（服务端重启/踢人？）'));

    const onData = (chunk) => {
      state.chunks += 1;
      const now = Date.now();
      state.arrivals.push(now);
      if (!state.header) {
        pending = Buffer.concat([pending, chunk]);
        if (pending.length < HEADER_LEN) return;
        try {
          state.header = parseHeader(pending.subarray(0, HEADER_LEN));
        } catch (err) { fail(err); return; }
        state.headerAt = now;
        if (headerTimer) { clearTimeout(headerTimer); headerTimer = null; }
        const rest = pending.subarray(HEADER_LEN);
        pending = Buffer.alloc(0);
        if (rest.length) {
          state.restBuf.push(rest);
          state.streamBytes += rest.length;
          state.firstDataAt = now;
          state.lastDataAt = now;
        }
        doneTimer = setTimeout(finish, durationMs);
        return;
      }
      state.restBuf.push(chunk);
      state.streamBytes += chunk.length;
      if (state.firstDataAt === null) state.firstDataAt = now;
      state.lastDataAt = now;
    };

    headerTimer = setTimeout(() => fail(new Error(`等待 DX2V 头超时（${headerTimeoutMs}ms 内未收到 16 字节）`)), headerTimeoutMs);
    sock.on('data', onData);
    sock.once('error', onError);
    sock.once('close', onClose);
  });
}

/** 只等到头（接管测试用），返回头；不消费后续流。 */
function waitHeader(sock, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => { done(new Error(`等待 DX2V 头超时（${timeoutMs}ms）`)); }, timeoutMs);
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.off('data', onData);
      if (err) reject(err); else resolve(val);
    };
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= HEADER_LEN) {
        try { done(null, parseHeader(buf.subarray(0, HEADER_LEN))); } catch (err) { done(err); }
      }
    };
    sock.on('data', onData);
  });
}

// ---------------------------------------------------------------------------
// 场景 1：冒烟测试
// ---------------------------------------------------------------------------

async function runSmoke(opts, expected) {
  const host = opts.host ?? '127.0.0.1';
  const videoPort = Number(opts['video-port'] ?? 27183);
  const controlPort = Number(opts['control-port'] ?? 27184);
  const seconds = Number(opts.seconds ?? opts.duration ?? 2);
  const durationMs = Math.max(500, Math.round(seconds * 1000));

  log(`目标 ${host}:${videoPort}(视频) / ${host}:${controlPort}(控制)，采集 ${seconds}s，期望画面 ${expected.w}x${expected.h}`);

  // ---- 控制通道 ----
  let controlOk = true;
  // 默认发一条小滑动（down + move*3 + up）；给了 --touch-x/--touch-y 则在该点做"原地 tap"
  const tapX = opts['touch-x'] !== undefined ? Number(opts['touch-x']) : null;
  const tapY = opts['touch-y'] !== undefined ? Number(opts['touch-y']) : null;
  const tapMode = tapX !== null || tapY !== null;
  const tx = tapX ?? 100;
  const ty = tapY ?? 200;
  const touches = tapMode
    ? [
        { t: 'touch', a: 'down', x: tx, y: ty },
        { t: 'touch', a: 'move', x: tx, y: ty },
        { t: 'touch', a: 'up', x: tx, y: ty },
      ]
    : [
        { t: 'touch', a: 'down', x: 100, y: 200 },
        { t: 'touch', a: 'move', x: 110, y: 210 },
        { t: 'touch', a: 'move', x: 120, y: 220 },
        { t: 'touch', a: 'move', x: 130, y: 230 },
        { t: 'touch', a: 'up', x: 130, y: 230 },
      ];
  let c1 = null;
  if (!opts['skip-control']) {
    try {
      c1 = await connect(host, controlPort);
      log(`控制通道已连接 ${host}:${controlPort}`);
      const hello = { t: 'hello', w: expected.w, h: expected.h };
      c1.write(JSON.stringify(hello) + '\n');
      log(`已发送 ${JSON.stringify(hello)}`);
      for (const ev of touches) {
        c1.write(JSON.stringify(ev) + '\n');
        log(`已发送 ${JSON.stringify(ev)}`);
        await sleep(40);
      }
      check(`控制通道：hello + ${touches.length} 个 touch 事件已发送${tapMode ? `（tap ${tx},${ty}）` : ''}`, true);
    } catch (err) {
      controlOk = false;
      check('控制通道连接失败', false, err.message);
    }
  } else {
    log('跳过控制通道测试（--skip-control）');
  }

  // ---- 视频通道 ----
  let video = null;
  let sock = null;
  try {
    sock = await connect(host, videoPort);
    log(`视频通道已连接 ${host}:${videoPort}，等待 DX2V 头 + 码流...`);
    video = await collectVideo(sock, { headerTimeoutMs: 8000, durationMs });
  } catch (err) {
    check('视频通道连接/收流失败', false, err.message);
    if (sock) sock.destroy();
    if (c1) c1.destroy();
    return finishSummary({ controlOk: false, videoOk: false });
  }
  sock.destroy();
  if (c1) c1.destroy();

  // ---- 校验头 ----
  const hdr = video.header;
  note(`头: magic=${JSON.stringify(hdr.magic)} version=${hdr.version} codec=${hdr.codec} reserved=${hdr.reserved} ${hdr.width}x${hdr.height}  收到时间=${video.headerAt - video.connectedAt}ms`);
  check('DX2V magic', hdr.magic === 'DX2V', hdr.magic);
  check('DX2V version=1', hdr.version === 1, String(hdr.version));
  check('DX2V codec=1 (H.264 Annex-B)', hdr.codec === 1, String(hdr.codec));
  check('DX2V reserved=0', hdr.reserved === 0, String(hdr.reserved));
  check('DX2V 宽高与配置一致', hdr.width === expected.w && hdr.height === expected.h, `头 ${hdr.width}x${hdr.height} vs 期望 ${expected.w}x${expected.h}`);

  // ---- 校验码流 ----
  const durSec = Math.max(0.001, (video.lastDataAt - video.headerAt) / 1000);
  const maxGap = video.arrivals.length > 1
    ? Math.max(...video.arrivals.slice(1).map((t, i) => t - video.arrivals[i]))
    : (video.arrivals.length === 1 ? video.arrivals[0] - video.connectedAt : Infinity);
  const bitrateMbps = (video.streamBytes * 8) / durSec / 1e6;

  note(`码流: ${video.streamBytes} 字节, ${video.chunks} 个 TCP 数据块, 持续 ${durSec.toFixed(2)}s, 约 ${bitrateMbps.toFixed(2)} Mbps, 最大块间隔 ${maxGap}ms`);

  check('收到 H.264 码流（字节数 > 0）', video.streamBytes > 0, `${video.streamBytes} bytes`);
  check('码流不是卡死的 0 字节流', video.streamBytes > 10000 && video.chunks >= 2, `chunks=${video.chunks}`);

  const nals = splitNalUnits(video.stream);
  const typeCount = new Map();
  for (const n of nals) typeCount.set(n.type, (typeCount.get(n.type) ?? 0) + 1);
  note(`NAL 类型统计: ${[...typeCount.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => `${nalName(t)}=${c}`).join(', ')}`);

  check('包含 SPS (NAL type 7)', (typeCount.get(7) ?? 0) > 0);
  check('包含 PPS (NAL type 8)', (typeCount.get(8) ?? 0) > 0);
  check('包含 IDR 帧 (NAL type 5)', (typeCount.get(5) ?? 0) > 0);
  check('包含非 IDR 帧/后续数据 (NAL type 1 或 5)', (typeCount.get(1) ?? 0) + (typeCount.get(5) ?? 0) > 0);

  // SPS 里解析真实宽高，与 DX2V 头对照
  const sps = nals.find((n) => n.type === 7);
  if (!sps) {
    check('SPS 缺失，无法校验码流真实宽高', false);
  } else {
    try {
      // payloadStart 指向 NAL header 字节（0x67 等），解析 SPS 要跳过它
      const payload = video.stream.subarray(sps.payloadStart + 1, sps.payloadEnd);
      const info = parseSps(payload);
      note(`SPS: profile_idc=${info.profileIdc} level_idc=${info.levelIdc} chroma_format_idc=${info.chromaFormatIdc} 实际画面 ${info.width}x${info.height}`);
      check('SPS 解析出的画面宽高与 DX2V 头一致', info.width === hdr.width && info.height === hdr.height, `SPS ${info.width}x${info.height} vs 头 ${hdr.width}x${hdr.height}`);
      check('编码 profile 为 baseline(66) 兼容性良好', info.profileIdc === 66, `profile_idc=${info.profileIdc}`);
    } catch (err) {
      note(`SPS 解析异常（不影响 NAL 存在性检查）: ${err.message}`);
      check('SPS 可被解析', false, err.message);
    }
  }

  // 数据持续流入：采集窗口内至少一半时间有数据（DeX/桌面等静态源可能只有少量变化帧，
  // 服务端会补发 SPS/PPS+GOP，所以首帧/关键帧检查已由上面完成）
  check('数据在采集窗口内持续流入（无 >2s 卡死）', maxGap <= 2000, `最大块间隔 ${maxGap}ms`);
  check('采集窗口内大部分时间都在收数据', (video.lastDataAt - video.headerAt) >= durationMs * 0.5, `${video.lastDataAt - video.headerAt}ms / ${durationMs}ms`);

  if (controlOk && !opts['skip-control']) {
    check('控制通道连接期间无异常（未崩溃）', true);
  }

  return finishSummary({ controlOk, videoOk: results.every((r) => r.ok) });
}

// ---------------------------------------------------------------------------
// 场景 2：接管测试（只服务最新客户端）
// ---------------------------------------------------------------------------

async function runTakeover(opts, expected) {
  const host = opts.host ?? '127.0.0.1';
  const videoPort = Number(opts['video-port'] ?? 27183);
  const controlPort = Number(opts['control-port'] ?? 27184);
  log(`接管测试: ${host}:${videoPort}(视频) / ${host}:${controlPort}(控制)`);

  // 视频：v1 先连，v2 后连 -> v1 被踢
  let v1 = null, v2 = null;
  try {
    v1 = await connect(host, videoPort);
    const h1 = await waitHeader(v1, 8000);
    log(`v1 收到头 ${h1.width}x${h1.height}`);
    check('接管: 第一个视频客户端收到 DX2V 头', h1.magic === 'DX2V' && h1.width === expected.w);
    await sleep(300);
    const close1Promise = waitClose(v1, 5000);
    v2 = await connect(host, videoPort);
    const h2 = await waitHeader(v2, 8000);
    log(`v2 收到头 ${h2.width}x${h2.height}`);
    check('接管: 第二个视频客户端收到 DX2V 头', h2.magic === 'DX2V' && h2.width === expected.w);
    const kicked = await close1Promise;
    check('接管: 旧视频客户端被服务端断开', kicked);
  } catch (err) {
    check('接管测试（视频）异常', false, err.message);
  } finally {
    if (v1 && !v1.destroyed) v1.destroy();
    if (v2) v2.destroy();
  }

  // 控制：c1 先连，c2 后连 -> c1 被踢
  let c1 = null, c2 = null;
  try {
    c1 = await connect(host, controlPort);
    log('控制 c1 已连接');
    c1.write(JSON.stringify({ t: 'hello', w: expected.w, h: expected.h }) + '\n');
    await sleep(300);
    const closeC1 = waitClose(c1, 5000);
    c2 = await connect(host, controlPort);
    log('控制 c2 已连接');
    c2.write(JSON.stringify({ t: 'hello', w: expected.w, h: expected.h }) + '\n');
    c2.write(JSON.stringify({ t: 'touch', a: 'down', x: 10, y: 10 }) + '\n');
    check('接管: 旧控制客户端被服务端断开', await closeC1);
  } catch (err) {
    check('接管测试（控制）异常', false, err.message);
  } finally {
    if (c1 && !c1.destroyed) c1.destroy();
    if (c2) c2.destroy();
  }

  return finishSummary({ controlOk: results.some((r) => r.name.includes('控制') && r.ok), videoOk: results.every((r) => r.ok) });
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

function finishSummary({ controlOk, videoOk } = {}) {
  const failed = results.filter((r) => !r.ok);
  console.log('\n---------------- 自测汇总 ----------------');
  console.log(`检查项: ${results.length}，通过: ${results.length - failed.length}，失败: ${failed.length}`);
  if (failed.length) {
    for (const f of failed) console.log(`  FAIL: ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
  }
  console.log(failed.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exitCode = failed.length === 0 ? 0 : 1;
  return { ok: failed.length === 0, controlOk, videoOk };
}

const HELP = `
DexCast 模拟客户端（自测用）
  node tests/sim-client.mjs [--seconds=2] [--width=1920] [--height=1080]
                            [--host=127.0.0.1] [--video-port=27183] [--control-port=27184]
                            [--touch-x=100 --touch-y=200]   # 在指定源坐标做 tap（默认发一条小滑动）
                            [--skip-control] [--takeover]
`;

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(HELP); return; }
  const expected = loadExpectedSize(opts);
  log(`期望源画面（来自 config.json / CLI）: ${expected.w}x${expected.h}`);
  if (opts.takeover) await runTakeover(opts, expected);
  else await runSmoke(opts, expected);
}

main().catch((err) => {
  console.error('模拟客户端异常:', err?.stack ?? err);
  process.exitCode = 1;
});
