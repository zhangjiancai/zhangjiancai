/**
 * Tiny PCM16 WAV helpers shared by the voice tests and the STT client.
 * No dependencies: RIFF chunks are parsed by size rather than assuming a 44-byte header
 * (Windows System.Speech emits extra fmt/size fields).
 */

/** Return a short, readable description of an audio format error. */
function invalid(message) {
  const error = new Error(message);
  error.code = 'INVALID_WAV';
  return error;
}

/**
 * Parse a PCM WAV buffer.
 * @param {Buffer|Uint8Array} input
 * @returns {{format:'pcm', sampleRate:number, channels:number, bitsPerSample:number,
 *   blockAlign:number, dataSize:number, durationMs:number, pcm:Buffer}}
 */
export function parseWav(input) {
  const data = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (data.length < 12 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') {
    throw invalid('Not a RIFF/WAVE file');
  }
  let offset = 12;
  let fmt = null;
  let pcm = null;
  let dataSize = 0;
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > data.length) throw invalid(`Truncated WAV chunk: ${id}`);
    if (id === 'fmt ') {
      if (size < 16) throw invalid('Invalid WAV fmt chunk');
      fmt = {
        formatTag: data.readUInt16LE(start),
        channels: data.readUInt16LE(start + 2),
        sampleRate: data.readUInt32LE(start + 4),
        byteRate: data.readUInt32LE(start + 8),
        blockAlign: data.readUInt16LE(start + 12),
        bitsPerSample: data.readUInt16LE(start + 14),
      };
    } else if (id === 'data' && pcm === null) {
      pcm = data.subarray(start, start + size);
      dataSize = size;
    }
    offset = start + size + (size & 1);
  }
  if (!fmt) throw invalid('WAV is missing a fmt chunk');
  if (fmt.formatTag !== 1) throw invalid(`Unsupported WAV encoding (format tag ${fmt.formatTag}); PCM only`);
  if (fmt.bitsPerSample !== 16) throw invalid(`Unsupported WAV bit depth ${fmt.bitsPerSample}; 16-bit PCM only`);
  if (![1, 2, 4, 8].includes(fmt.channels)) throw invalid(`Unsupported WAV channel count ${fmt.channels}`);
  if (!fmt.sampleRate) throw invalid('Invalid WAV sample rate');
  if (pcm === null) throw invalid('WAV is missing a data chunk');
  if (fmt.blockAlign !== fmt.channels * 2) throw invalid('Unexpected WAV block alignment');
  if (pcm.length % fmt.blockAlign !== 0) throw invalid('WAV PCM data is not aligned to complete frames');
  return {
    format: 'pcm',
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    blockAlign: fmt.blockAlign,
    dataSize,
    durationMs: Math.round((pcm.length / (fmt.sampleRate * fmt.channels * 2)) * 1000),
    pcm,
  };
}

/**
 * Extract little-endian mono 16-bit PCM from a WAV buffer.
 * Stereo PCM is down-mixed to mono by averaging; the sample rate is returned unchanged.
 * @param {Buffer|Uint8Array} input
 * @param {{requireSampleRate?: number, requireMono?: boolean}} [options]
 * @returns {{pcm: Buffer, sampleRate:number, durationMs:number, channels:number}}
 */
export function extractPcm16(input, options = {}) {
  const wav = parseWav(input);
  if (options.requireSampleRate && wav.sampleRate !== options.requireSampleRate) {
    throw invalid(`Expected ${options.requireSampleRate} Hz WAV, got ${wav.sampleRate} Hz`);
  }
  if (options.requireMono && wav.channels !== 1) {
    throw invalid(`Expected mono WAV, got ${wav.channels} channels`);
  }
  if (wav.channels === 1) return { pcm: Buffer.from(wav.pcm), sampleRate: wav.sampleRate, durationMs: wav.durationMs, channels: 1 };
  const frames = wav.pcm.length / (wav.channels * 2);
  const mono = Buffer.allocUnsafe(frames * 2);
  for (let frame = 0; frame < frames; frame++) {
    let sum = 0;
    for (let channel = 0; channel < wav.channels; channel++) {
      sum += wav.pcm.readInt16LE((frame * wav.channels + channel) * 2);
    }
    mono.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / wav.channels))), frame * 2);
  }
  return { pcm: mono, sampleRate: wav.sampleRate, durationMs: wav.durationMs, channels: 1 };
}

/**
 * Encode raw mono PCM16 little-endian samples into a canonical 44-byte-header WAV.
 * @param {Buffer|Uint8Array} pcm
 * @param {{sampleRate?: number}} [options]
 * @returns {Buffer}
 */
export function encodeWav(pcm, options = {}) {
  const sampleRate = options.sampleRate ?? 16000;
  const body = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) throw invalid('Invalid WAV sample rate');
  if (body.length % 2 !== 0) throw invalid('PCM16 byte length must be even');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + body.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(body.length, 40);
  return Buffer.concat([header, body]);
}
