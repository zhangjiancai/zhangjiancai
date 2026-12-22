/* tests/make-wav.js — 生成已知频率的测试音频，供无头浏览器做假麦克风输入 */
const fs = require('fs');
const path = require('path');
const fsRate = 48000, secs = 4, amp = 0.9;
const tones = [[300, 0.25], [1200, 0.15], [3500, 0.08]];
const n = fsRate * secs;
const data = Buffer.alloc(n * 2);
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; };
for (let i = 0; i < n; i++) {
  const t = i / fsRate;
  let s = 0;
  for (const [f, a] of tones) s += a * Math.sin(2 * Math.PI * f * t);
  s += 0.002 * rnd();
  let v = Math.max(-1, Math.min(1, s * amp)) * 32767;
  data.writeInt16LE(Math.round(v), i * 2);
}
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + data.length, 4); header.write('WAVE', 8);
header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(fsRate, 24); header.writeUInt32LE(fsRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
header.write('data', 36); header.writeUInt32LE(data.length, 40);
const out = path.join(__dirname, 'test-audio.wav');
fs.writeFileSync(out, Buffer.concat([header, data]));
console.log('wrote ' + out + ' (' + (44 + data.length) + ' bytes, ' + secs + 's, 300/1200/3500 Hz)');
