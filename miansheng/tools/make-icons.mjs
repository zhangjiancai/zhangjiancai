/* 生成 PWA 图标（纯 Node，无第三方依赖）。 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'assets');
fs.mkdirSync(outDir, { recursive: true });

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const moonX = 0.565, moonY = 0.465, moonR = 0.258;
  const cutX = 0.677, cutY = 0.395, cutR = 0.246;
  const craters = [
    [0.50, 0.37, 0.028, 0.10],
    [0.61, 0.52, 0.040, 0.11],
    [0.47, 0.55, 0.020, 0.08],
    [0.55, 0.62, 0.016, 0.07]
  ];
  const stars = [
    [0.25, 0.26, 0.006, 0.9], [0.205, 0.59, 0.004, 0.55],
    [0.75, 0.70, 0.005, 0.7], [0.80, 0.24, 0.0035, 0.5],
    [0.33, 0.77, 0.003, 0.45], [0.15, 0.43, 0.0025, 0.4]
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      // midnight gradient
      const bgT = smooth(0.05, 0.95, v);
      let r = mix(27, 5, bgT), g = mix(37, 7, bgT), b = mix(66, 15, bgT);
      const topGlow = Math.exp(-(((u - 0.28) ** 2) / 0.18 + ((v - 0.15) ** 2) / 0.10));
      r += 16 * topGlow; g += 18 * topGlow; b += 32 * topGlow;

      const md = Math.hypot(u - moonX, v - moonY);
      if (md < 0.44) {
        const halo = Math.exp(-((md / 0.30) ** 2)) * 0.48;
        r += 232 * halo; g += 174 * halo; b += 82 * halo;
      }

      const inMoon = md <= moonR;
      const inCut = Math.hypot(u - cutX, v - cutY) <= cutR;
      if (inMoon && !inCut) {
        // light from upper-left
        const nx = (u - moonX) / moonR, ny = (v - moonY) / moonR;
        const lit = clamp(0.86 - 0.45 * (nx * 0.62 + ny * 0.72), 0.25, 1);
        const t = clamp((1 - lit) + md * 0.38, 0, 1);
        let mr = mix(255, 168, t);
        let mg = mix(249, 128, t);
        let mb = mix(233, 74, t);
        for (const [cx, cy, cr, dark] of craters) {
          if (Math.hypot(u - cx, v - cy) < cr) {
            mr *= 1 - dark; mg *= 1 - dark; mb *= 1 - dark;
          }
        }
        const edge = smooth(moonR, moonR - 0.012, md);
        r = mix(r, mr, edge); g = mix(g, mg, edge); b = mix(b, mb, edge);
      }

      // teal sound wave, lower left
      const waveY = 0.585 + 0.016 * Math.sin((u - 0.10) * 52) + 0.008 * Math.sin((u - 0.10) * 113);
      if (u > 0.11 && u < 0.40 && Math.abs(v - waveY) < 0.006) {
        const a = 0.55 * smooth(0.40, 0.25, u) * (1 - Math.abs(v - waveY) / 0.006);
        r = mix(r, 111, a); g = mix(g, 214, a); b = mix(b, 195, a);
      }

      for (const [sx, sy, sr, alpha] of stars) {
        const d = Math.hypot(u - sx, v - sy);
        if (d < sr * 2.2) {
          const a = alpha * smooth(sr * 2.2, sr * 0.2, d);
          r = mix(r, 232, a); g = mix(g, 223, a); b = mix(b, 200, a);
        }
      }

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(clamp(r, 0, 255));
      buf[idx + 1] = Math.round(clamp(g, 0, 255));
      buf[idx + 2] = Math.round(clamp(b, 0, 255));
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

for (const size of [512, 192, 180]) {
  const file = path.join(outDir, `icon-${size}.png`);
  fs.writeFileSync(file, png(size, draw(size)));
  console.log(`${path.relative(root, file)}  ${fs.statSync(file).size} bytes`);
}
