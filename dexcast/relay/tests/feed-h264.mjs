#!/usr/bin/env node
/**
 * H.264 文件节奏回放器 —— 用于自测 relay 的 --source=pipe 模式。
 *
 * 把裸 H.264 Annex-B 文件按接近实时的节奏写到 stdout（日志走 stderr，不污染码流），
 * 可直接管道给 `node server.mjs --source=pipe`：
 *
 *   node tests/feed-h264.mjs sample.h264 | node server.mjs --source=pipe --no-adb
 *
 * 参数:
 *   <file>            裸 H.264 Annex-B 文件路径（必需）
 *   --seconds=<n>     整个文件铺开播多少秒（默认 3；每 tick 写若干字节）
 *   --fps=<n>         写 stdout 的节拍帧率（默认 30）
 *   --loop            文件播完从头循环（默认循环，Ctrl+C 结束）
 *   --once            文件播完退出（默认 false）
 *   --help            帮助
 *
 * 生成测试用 H.264 文件（一条命令，任选）：
 *   ffmpeg -f lavfi -i testsrc2=size=1920x1080:rate=30 -t 3 -c:v libx264 -preset ultrafast \
 *          -tune zerolatency -profile:v baseline -pix_fmt yuv420p -g 30 -b:v 6M -f h264 sample.h264
 */

import fs from 'node:fs';
import process from 'node:process';

function parseArgs(argv) {
  const opts = { loop: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { opts.help = true; continue; }
    if (a === '--loop') { opts.loop = true; continue; }
    if (a === '--once') { opts.loop = false; continue; }
    if (a.startsWith('--')) {
      const [k, ...rest] = a.slice(2).split('=');
      opts[k] = rest.join('=') || argv[++i];
      continue;
    }
    if (!opts.file) opts.file = a;
  }
  return opts;
}

const HELP = `
用法: node tests/feed-h264.mjs <裸h264文件> [--seconds=3] [--fps=30] [--loop|--once]
`;

const opts = parseArgs(process.argv.slice(2));
if (opts.help || !opts.file) { console.log(HELP); process.exit(opts.help ? 0 : 2); }

const file = opts.file;
const seconds = Number(opts.seconds ?? 3);
const fps = Number(opts.fps ?? 30);
const loop = opts.loop !== false;

let data;
try {
  data = fs.readFileSync(file);
} catch (err) {
  console.error(`[feed] 读取文件失败: ${err.message}`);
  process.exit(2);
}
if (!data.length) { console.error('[feed] 文件为空'); process.exit(2); }

const tickMs = Math.max(1, Math.round(1000 / fps));
const bytesPerTick = Math.max(1, Math.ceil(data.length / Math.max(0.1, seconds * fps)));
console.error(`[feed] 文件 ${data.length} 字节，按 ${seconds}s / ${fps}fps 回放，每 tick ${bytesPerTick} 字节，loop=${loop}`);

let offset = 0;
let loops = 0;
let stopped = false;

process.stdout.on('error', () => { stopped = true; process.exit(0); });
process.on('SIGPIPE', () => process.exit(0));
process.on('SIGINT', () => { console.error('[feed] SIGINT，结束'); process.exit(0); });
process.on('SIGTERM', () => process.exit(0));

function tick() {
  if (stopped) return;
  if (offset >= data.length) {
    if (!loop) { console.error('[feed] 文件播放完毕（--once），退出'); process.exit(0); }
    offset = 0;
    loops += 1;
    console.error(`[feed] 循环播放，第 ${loops + 1} 遍`);
  }
  const end = Math.min(data.length, offset + bytesPerTick);
  const chunk = data.subarray(offset, end);
  offset = end;
  const ok = process.stdout.write(chunk);
  if (ok) setTimeout(tick, tickMs);
  else process.stdout.once('drain', () => setTimeout(tick, tickMs));
}

process.stdout.on('close', () => process.exit(0));
tick();
