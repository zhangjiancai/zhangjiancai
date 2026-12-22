/* 生成用于 Chrome 假麦克风的 WAV：安静 -> 鼾声 -> 翻身 -> 安静 -> 鼾声 -> 低频。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWavBytes } from '../src/wav.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sr = 48000;
const plan = [
  ['quiet', 15],
  ['snore', 30],
  ['movement', 5],
  ['quiet', 12],
  ['snore', 18],
  ['hum', 15]
];
const total = plan.reduce((a, [, s]) => a + s, 0);
const samples = new Int16Array(sr * total);
let seed = 12345;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

let offset = 0;
for (const [kind, sec] of plan) {
  const n = Math.floor(sr * sec);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let x = 0;
    if (kind === 'quiet') {
      x = (rand() * 2 - 1) * 0.0014;
    } else if (kind === 'snore') {
      const env = 0.22 + 0.78 * Math.pow(Math.max(0, Math.sin(2 * Math.PI * 0.25 * t - Math.PI / 2)), 2);
      x = 0.2 * env * (Math.sin(2 * Math.PI * 118 * t) * 0.8 + Math.sin(2 * Math.PI * 236 * t) * 0.25);
      x += (rand() * 2 - 1) * 0.001;
    } else if (kind === 'movement') {
      const env = t > 0.7 && t < sec - 0.7 ? 0.9 : 0;
      x = (rand() * 2 - 1) * 0.16 * env;
    } else if (kind === 'hum') {
      x = 0.03 * (Math.sin(2 * Math.PI * 100 * t) + 0.4 * Math.sin(2 * Math.PI * 200 * t));
    }
    samples[offset + i] = Math.max(-32768, Math.min(32767, Math.round(x * 32767)));
  }
  offset += n;
}

const outDir = path.join(root, 'tests', 'fixtures');
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, 'night-demo.wav');
const bytes = encodeWavBytes(samples, sr);
fs.writeFileSync(file, bytes);
console.log(`${path.relative(root, file)}  ${(bytes.length / 1024 / 1024).toFixed(2)} MB  ${total}s @ ${sr}Hz`);
