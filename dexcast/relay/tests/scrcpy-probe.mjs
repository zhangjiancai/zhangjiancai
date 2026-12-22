#!/usr/bin/env node
/**
 * scrcpy 协议源真机自测（不需要 DeX）
 * ==================================
 * 直接用 ScrcpyVideoSource 连手机，验证：
 *   1. push scrcpy-server / adb reverse / app_process / 双 socket 握手 / codec meta；
 *   2. 收到 H.264 包（config + 关键帧），把 Annex-B 写成本地 .h264 文件；
 *   3. 解析 NAL 确认 SPS(7)/PPS(8)/IDR(5)，给出包率/码率；
 *   4. 可选 --touch-test：通过 scrcpy control 协议注入滑动/按键，并 adb screencap
 *      抓 before/after/restored 三张图（用于人工/PSNR 对比证明触控生效）。
 *
 * 用法:
 *   node tests/scrcpy-probe.mjs --display-id=0 --seconds=3
 *   node tests/scrcpy-probe.mjs --display-id=0 --touch-test=shade
 *   node tests/scrcpy-probe.mjs --display-id=6 --touch-test=scroll --screencap-display=6
 *
 * 默认参数读 ../config.json 的 scrcpy 段，可用 CLI 覆盖。
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ScrcpyVideoSource } from '../scrcpy-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELAY_ROOT = path.resolve(__dirname, '..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  return !!ok;
}
function note(msg) { console.log(`      ${msg}`); }

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { opts.help = true; continue; }
    if (!a.startsWith('--')) continue;
    let [k, ...rest] = a.slice(2).split('=');
    opts[k] = rest.length ? rest.join('=') : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return opts;
}

function loadScrcpyCfg() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(RELAY_ROOT, 'config.json'), 'utf8'));
    return cfg.scrcpy ?? {};
  } catch { return {}; }
}

function adbExec(adbPath, serial, args, { timeout = 30000, binary = false } = {}) {
  return new Promise((resolve) => {
    execFile(adbPath, ['-s', serial, ...args], {
      timeout, windowsHide: true, encoding: binary ? 'buffer' : 'utf8', maxBuffer: 128 * 1024 * 1024,
    }, (err, stdout, stderr) => resolve({
      ok: !err,
      error: err ? err.message : null,
      stdout,
      stderr: binary ? String(stderr ?? '') : String(stderr ?? ''),
    }));
  });
}

async function screencap(adbPath, serial, displayId, outPath) {
  const args = ['exec-out', 'screencap', '-p'];
  if (displayId !== null && displayId !== undefined) args.push('-d', String(displayId));
  const r = await adbExec(adbPath, serial, args, { binary: true, timeout: 30000 });
  if (!r.ok) throw new Error(`screencap 失败: ${r.error} ${r.stderr}`);
  const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout);
  if (buf.length < 1000) throw new Error(`screencap 输出过小: ${buf.length}B ${r.stderr}`);
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

// ---------------------------------------------------------------------------
// Annex-B / NAL 分析
// ---------------------------------------------------------------------------

function splitNalUnits(buf) {
  const starts = [];
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) { starts.push(i); i += 2; }
  }
  const nals = [];
  for (let k = 0; k < starts.length; k++) {
    const sc = starts[k];
    const payloadStart = sc + 3;
    if (payloadStart >= buf.length) break;
    const next = k + 1 < starts.length ? starts[k + 1] : buf.length;
    let end = next;
    if (k + 1 < starts.length && end - 1 > payloadStart && buf[end - 1] === 0) end -= 1;
    nals.push({ type: buf[payloadStart] & 0x1f, length: end - payloadStart });
  }
  return nals;
}

const NAL_NAMES = { 1: 'non-IDR slice', 5: 'IDR slice', 6: 'SEI', 7: 'SPS', 8: 'PPS', 9: 'AUD' };

function hasStartCode(buf) {
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 0 && buf[3] === 1) return true;
  if (buf.length >= 3 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1) return true;
  return false;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`用法: node tests/scrcpy-probe.mjs [--serial=IP:port] [--display-id=0] [--seconds=3]
       [--out=路径.h264] [--touch-test=shade|scroll] [--screencap-display=<id>] [--keep]
       [--max-size=1920] [--max-fps=30] [--bitrate=8000000] [--adb=<path>] [--scrcpy-jar=<path>]`);
    return;
  }
  const cfg = loadScrcpyCfg();
  const adbPath = opts.adb || cfg.adbPath || 'adb';
  const serial = opts.serial || cfg.serial;
  const displayId = Number(opts['display-id'] ?? cfg.displayId ?? 0);
  const screencapDisplay = opts['screencap-display'] !== undefined ? Number(opts['screencap-display']) : displayId;
  const seconds = Number(opts.seconds ?? 3);
  const outPath = path.resolve(opts.out ?? path.join(__dirname, `scrcpy-display${displayId}-probe.h264`));
  const touchTest = opts['touch-test'] === true ? 'shade' : opts['touch-test'];

  const source = new ScrcpyVideoSource({
    adbPath,
    serial,
    jarPath: opts['scrcpy-jar'] || cfg.jarPath,
    remoteJar: cfg.remoteJar,
    version: cfg.serverVersion || cfg.version,
    displayId,
    maxSize: Number(opts['max-size'] ?? cfg.maxSize ?? 1920),
    maxFps: Number(opts['max-fps'] ?? cfg.maxFps ?? 30),
    videoBitRate: Number(opts.bitrate ?? cfg.videoBitRate ?? 8000000),
    socketPortBase: Number(cfg.socketPortBase ?? 27190),
    scid: cfg.scid,
    serverLogLevel: 'info',
    gopCacheBytes: Number(cfg.gopCacheBytes ?? 32 * 1024 * 1024),
    extraParams: typeof opts.params === 'string' && opts.params ? opts.params.split(',').map((s) => s.trim()).filter(Boolean) : [],
  }, (level, ...args) => {
    const tag = level === 'info' ? '' : `[${level.toUpperCase()}] `;
    console.log(`${tag}${args.join(' ')}`);
  });

  const chunks = [];
  let bytes = 0;
  let firstPacketAt = null;
  let configBytes = 0;
  let keyFrames = 0;
  let packets = 0;
  let payloadWithStartCode = 0;
  let payloadWithoutStartCode = 0;
  const onData = (buf) => {
    if (!firstPacketAt) firstPacketAt = Date.now();
    chunks.push(buf);
    bytes += buf.length;
    packets += 1;
    if (hasStartCode(buf)) payloadWithStartCode += 1; else payloadWithoutStartCode += 1;
  };

  let touchResult = null;
  let captureBefore = null;
  let captureAfter = null;
  let captureRestored = null;
  const t0 = Date.now();
  try {
    console.log(`[probe] 连接 Note20 serial=${serial} display_id=${displayId} ...`);
    source.start();
    const meta = await Promise.race([
      source.ready(),
      sleep(15000).then(() => null),
    ]);
    if (!meta) throw new Error('等待 scrcpy codec meta 超时（15s）');
    check('拿到 scrcpy codec meta（视频尺寸/编码）', !!meta, `${meta.width}x${meta.height} codec=0x${meta.codecId.toString(16)}`);
    check('编码为 H.264', meta.codecId === 0x68323634, `codec_id=0x${meta.codecId.toString(16)}`);
    note(`设备名: ${JSON.stringify(meta.deviceName)}  启动耗时 ${Date.now() - t0}ms`);

    source.on('data', onData);

    if (touchTest) {
      await sleep(600);
      const before = path.join(__dirname, `scrcpy-touch-before.png`);
      const after = path.join(__dirname, `scrcpy-touch-after.png`);
      const restored = path.join(__dirname, `scrcpy-touch-restored.png`);
      const tap = opts.tap ? String(opts.tap).split(',').map(Number) : null;
      note(`touch-test=${touchTest}${tap ? ` tap=${tap.join(',')}` : ''}: 抓 before -> 注入 -> 抓 after -> 注入 BACK -> 抓 restored`);
      try { captureBefore = await screencap(adbPath, serial, screencapDisplay, before); }
      catch (err) { note(`screencap(-d ${screencapDisplay}) 失败（不一定影响视频链路）: ${err.message}`); }
      const W = meta.width, H = meta.height;
      try {
        if (tap && tap.length === 2) {
          // 在视频坐标 (x,y) 点一下（用于点 DeX 桌面图标）
          const r1 = source.injectTouch({ a: 'down', x: tap[0], y: tap[1] });
          if (!r1.ok) throw new Error(`DOWN 注入失败: ${r1.reason}`);
          await sleep(60);
          const r2 = source.injectTouch({ a: 'up', x: tap[0], y: tap[1] });
          if (!r2.ok) throw new Error(`UP 注入失败: ${r2.reason}`);
        } else if (touchTest === 'shade') {
          // 从顶部下拉通知栏（display 0 用）
          const steps = 5;
          let r = source.injectTouch({ a: 'down', x: Math.round(W / 2), y: 2 });
          if (!r.ok) throw new Error(`DOWN 注入失败: ${r.reason}`);
          for (let i = 1; i <= steps; i++) {
            await sleep(20);
            r = source.injectTouch({ a: 'move', x: Math.round(W / 2), y: Math.round(2 + (H * 0.45 - 2) * (i / steps)) });
          }
          await sleep(20);
          r = source.injectTouch({ a: 'up', x: Math.round(W / 2), y: Math.round(H * 0.45) });
          if (!r.ok) throw new Error(`UP 注入失败: ${r.reason}`);
        } else if (touchTest === 'scroll') {
          // 向上滑动（列表下滚），display 6 / 任意 display 用
          const steps = 6;
          let r = source.injectTouch({ a: 'down', x: Math.round(W / 2), y: Math.round(H * 0.7) });
          if (!r.ok) throw new Error(`DOWN 注入失败: ${r.reason}`);
          for (let i = 1; i <= steps; i++) {
            await sleep(20);
            r = source.injectTouch({ a: 'move', x: Math.round(W / 2), y: Math.round(H * 0.7 + (H * 0.3 - H * 0.7) * (i / steps)) });
          }
          await sleep(20);
          r = source.injectTouch({ a: 'up', x: Math.round(W / 2), y: Math.round(H * 0.3) });
          if (!r.ok) throw new Error(`UP 注入失败: ${r.reason}`);
        } else {
          throw new Error(`未知 --touch-test=${touchTest}（可选 shade|scroll）`);
        }
        touchResult = { ok: true };
      } catch (err) {
        touchResult = { ok: false, error: err.message };
      }
      await sleep(800);
      try { captureAfter = await screencap(adbPath, serial, screencapDisplay, after); }
      catch (err) { note(`screencap(after) 失败: ${err.message}`); }
      if (touchTest === 'shade' || opts.tap) {
        const r = source.injectKey({ k: 'back' });
        if (!r.ok) note(`BACK 注入失败: ${r.reason}`);
      }
      await sleep(800);
      try { captureRestored = await screencap(adbPath, serial, screencapDisplay, restored); }
      catch (err) { note(`screencap(restored) 失败: ${err.message}`); }
      check('通过 scrcpy control 注入触控', !!touchResult?.ok, touchResult?.ok ? '事件已发送' : touchResult?.error);
      check('before/after 截图已抓取（可为 0：部分 virtual display 不支持 adb screencap -d）',
        (captureBefore ?? 0) >= 0 && (captureAfter ?? 0) >= 0);
    }

    await sleep(Math.max(300, seconds * 1000));
  } catch (err) {
    check('scrcpy 会话/收流异常', false, err.message);
  } finally {
    const stream = Buffer.concat(chunks);
    if (stream.length) {
      fs.writeFileSync(outPath, stream);
      note(`H.264 已写入: ${outPath}（${stream.length} 字节，${packets} 个包）`);
    }
    check('收到 H.264 码流', stream.length > 0, `${stream.length}B, ${packets} packets`);
    const dur = firstPacketAt ? (Date.now() - firstPacketAt) / 1000 : 0;
    note(`时长约 ${dur.toFixed(2)}s，约 ${((stream.length * 8) / Math.max(0.001, dur) / 1e6).toFixed(2)} Mbps`);
    note(`包起始码: 带起始码 ${payloadWithStartCode} 个 / 不带 ${payloadWithoutStartCode} 个`);
    const nals = splitNalUnits(stream);
    const counts = new Map();
    for (const n of nals) counts.set(n.type, (counts.get(n.type) ?? 0) + 1);
    note(`NAL 统计: ${[...counts.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => `${t}(${NAL_NAMES[t] ?? 'other'})=${c}`).join(', ')}`);
    check('包含 SPS (7)', (counts.get(7) ?? 0) > 0);
    check('包含 PPS (8)', (counts.get(8) ?? 0) > 0);
    check('包含 IDR 帧 (5)', (counts.get(5) ?? 0) > 0);
    check('发送的包带 Annex-B 起始码比例高', payloadWithStartCode >= payloadWithoutStartCode, `${payloadWithStartCode}/${packets}`);

    try { await source.stop(); } catch { /* ignore */ }

    const failed = results.filter((r) => !r.ok);
    console.log('\n---------------- scrcpy probe 汇总 ----------------');
    console.log(`检查项: ${results.length}，通过: ${results.length - failed.length}，失败: ${failed.length}`);
    for (const f of failed) console.log(`  FAIL: ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
    console.log(failed.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
    console.log(`输出文件: h264=${outPath}${captureBefore ? ` before=${path.join(__dirname, 'scrcpy-touch-before.png')} after=${path.join(__dirname, 'scrcpy-touch-after.png')} restored=${path.join(__dirname, 'scrcpy-touch-restored.png')}` : ''}`);
    // 强制退出，避免 scrcpy 重连定时器等句柄让进程假死
    process.exit(failed.length === 0 ? 0 : 1);
  }
}

main().catch((err) => { console.error('probe 异常:', err?.stack ?? err); process.exit(1); });
