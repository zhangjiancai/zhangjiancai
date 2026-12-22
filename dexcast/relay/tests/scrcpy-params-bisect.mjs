#!/usr/bin/env node
/** 临时诊断脚本：二分定位 scrcpy-server 参数组合导致崩溃的原因（诊断完可删） */
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { ScrcpyVideoSource, SCRCPY_DEFAULTS } from '../scrcpy-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const base = {
  ...SCRCPY_DEFAULTS,
  jarPath: path.resolve(__dirname, '..', '..', 'tools', 'scrcpy', 'scrcpy-server'),
  remoteJar: '/data/local/tmp/scrcpy-server.jar',
  version: '3.3.3',
};

const variants = [
  { name: 'A display0 最小参数(无size/fps/bitrate)', displayId: 0, maxSize: 0, maxFps: 0, videoBitRate: 0 },
  { name: 'B display0 仅 max_size=1920', displayId: 0, maxSize: 1920, maxFps: 0, videoBitRate: 0 },
  { name: 'C display0 仅 max_fps=30', displayId: 0, maxSize: 0, maxFps: 30, videoBitRate: 0 },
  { name: 'D display0 仅 bitrate=8M', displayId: 0, maxSize: 0, maxFps: 0, videoBitRate: 8000000 },
  { name: 'E display0 全参数(当前默认)', displayId: 0, maxSize: 1920, maxFps: 30, videoBitRate: 8000000 },
  { name: 'F display6 全参数', displayId: 6, maxSize: 1920, maxFps: 30, videoBitRate: 8000000 },
  { name: 'G display6 最小参数', displayId: 6, maxSize: 0, maxFps: 0, videoBitRate: 0 },
];

async function tryVariant(v) {
  const src = new ScrcpyVideoSource(
    { ...base, ...v, displayId: v.displayId, socketPortBase: base.socketPortBase + 20 },
    (level, ...args) => { if (process.env.VERBOSE) console.log('   ', level, args.join(' ')); },
  );
  let bytes = 0;
  let configs = 0;
  let keys = 0;
  let meta = null;
  const onData = (b) => { bytes += b.length; };
  const t0 = Date.now();
  try {
    src.start();
    meta = await Promise.race([src.ready(), sleep(10000).then(() => null)]);
    if (!meta) throw new Error('meta 超时');
    src.on('data', onData);
    await sleep(1800);
    configs = src.stats.configPackets;
    keys = src.stats.keyFrames;
  } catch (err) {
    console.log(`  variant ${v.name} ERROR: ${err.message}`);
  } finally {
    try { await src.stop(); } catch { /* ignore */ }
  }
  const ok = !!(meta && bytes > 0);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${v.name}: meta=${meta ? `${meta.width}x${meta.height}` : 'null'} bytes=${bytes} configs=${configs} keys=${keys} (${Date.now() - t0}ms)`);
  await sleep(500);
  return ok;
}

for (const v of variants) await tryVariant(v);
