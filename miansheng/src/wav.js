/* wav.js — 16-bit 单声道 WAV 编码（事件片段，8 kHz 足够听清鼾声/环境声）。 */

export function encodeWavBytes(int16, sampleRate = 8000) {
  const dataSize = int16.length * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, dataSize, true);
  for (let i = 0; i < int16.length; i++) v.setInt16(44 + i * 2, int16[i], true);
  return new Uint8Array(buf);
}

export function encodeWavBlob(int16, sampleRate = 8000) {
  const bytes = encodeWavBytes(int16, sampleRate);
  return new Blob([bytes], { type: 'audio/wav' });
}

export function concatInt16(chunks) {
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Int16Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/** 从 PCM 块集合里裁出 [start,end) 秒（8 kHz）。 */
export function slicePcm(chunks, start, end, sampleRate = 8000) {
  const from = Math.max(0, Math.floor(start * sampleRate));
  const to = Math.max(from, Math.floor(end * sampleRate));
  const out = new Int16Array(Math.max(0, to - from));
  for (const c of chunks) {
    const cStart = Math.round(c.start * sampleRate);
    for (let i = 0; i < c.data.length; i++) {
      const idx = cStart + i;
      if (idx >= from && idx < to) out[idx - from] = c.data[i];
    }
  }
  return out;
}
