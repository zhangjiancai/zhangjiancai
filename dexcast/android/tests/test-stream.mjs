#!/usr/bin/env node
/**
 * DexCast PC-side test server (protocol v1, docs/protocol.md).
 *
 *   port 27183 (video)   : accept a client, send the 16-byte DX2V header, then loop the
 *                          Annex-B H.264 sample file forever (SPS/PPS naturally repeat).
 *   port 27184 (control) : newline-delimited JSON; prints every line received from the app
 *                          (hello + touch), so touch mapping can be checked by eye.
 *
 * Usage:
 *   node tests/test-stream.mjs [--file tests/sample.h264] [--video-port 27183]
 *                              [--control-port 27184] [--chunk-size 16384]
 *                              [--chunk-delay 20] [--loop-delay 0]
 *
 * The default pacing (~16 KiB every 20 ms) approximates real-time (about 800 KiB/s).
 * If the phone decoder falls behind, TCP backpressure slows the sender automatically.
 *
 * Before running, expose the ports to the device:
 *   adb -s HSX0222817001610 reverse tcp:27183 tcp:27183
 *   adb -s HSX0222817001610 reverse tcp:27184 tcp:27184
 */

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ------------------------------------------------------------------ CLI args
function parseArgs(argv) {
  const opts = {
    file: path.join(__dirname, 'sample.h264'),
    videoPort: 27183,
    controlPort: 27184,
    chunkSize: 16384,
    chunkDelay: 20,
    loopDelay: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--file': opts.file = path.resolve(next()); break;
      case '--video-port': opts.videoPort = Number(next()); break;
      case '--control-port': opts.controlPort = Number(next()); break;
      case '--chunk-size': opts.chunkSize = Number(next()); break;
      case '--chunk-delay': opts.chunkDelay = Number(next()); break;
      case '--loop-delay': opts.loopDelay = Number(next()); break;
      case '-h':
      case '--help':
        console.log('see header comment of tests/test-stream.mjs');
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${a}`);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

function log(tag, message) {
  const d = new Date();
  const ts = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:` +
    `${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
  console.log(`${ts} [${tag}] ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ------------------------------------------------------- H.264 sample + SPS

/** Split an Annex-B buffer into { type, data } NAL units (data excludes the start code). */
function splitNals(buf) {
  const nals = [];
  let i = 0;
  while (i + 3 <= buf.length) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      const start = i + 3;
      let j = start;
      while (j + 3 <= buf.length) {
        if (buf[j] === 0 && buf[j + 1] === 0 && buf[j + 2] === 1) break;
        j++;
      }
      let end = j;
      while (end > start && buf[end - 1] === 0) end--;
      nals.push({ type: buf[start] & 0x1f, data: buf.subarray(start, end) });
      i = j;
    } else {
      i++;
    }
  }
  return nals;
}

function removeEmulationPrevention(data) {
  const out = Buffer.alloc(data.length);
  let o = 0;
  let zeros = 0;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out[o++] = b;
    if (b === 0) zeros++;
    else zeros = 0;
  }
  return out.subarray(0, o);
}

class BitReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  bit() {
    if (this.pos >= this.bytes.length * 8) throw new Error('bitstream overrun');
    const b = (this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return b;
  }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.bit();
    return v;
  }
  ue() {
    let zeros = 0;
    while (this.bit() === 0) {
      zeros++;
      if (zeros > 31) throw new Error('invalid ue(v)');
    }
    if (zeros === 0) return 0;
    return (1 << zeros) - 1 + this.u(zeros);
  }
  se() {
    const v = this.ue();
    return v & 1 ? (v + 1) >> 1 : -(v >> 1);
  }
}

/** Minimal SPS parser: enough to recover the coded picture width/height. */
function parseSpsDimensions(nalData) {
  const rbsp = removeEmulationPrevention(nalData.subarray(1));
  const br = new BitReader(rbsp);
  const profileIdc = br.u(8);
  br.u(8); // constraint_set flags + reserved
  br.u(8); // level_idc
  br.ue(); // seq_parameter_set_id

  let chromaFormatIdc = 1;
  const highProfiles = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
  if (highProfiles.includes(profileIdc)) {
    chromaFormatIdc = br.ue();
    if (chromaFormatIdc === 3) br.u(1); // separate_colour_plane_flag
    br.ue(); // bit_depth_luma_minus8
    br.ue(); // bit_depth_chroma_minus8
    br.u(1); // qpprime_y_zero_transform_bypass_flag
    if (br.u(1)) { // seq_scaling_matrix_present_flag
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        if (br.u(1)) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8;
          let nextScale = 8;
          for (let j = 0; j < size; j++) {
            if (nextScale !== 0) {
              const delta = br.se();
              nextScale = (lastScale + delta + 256) % 256;
            }
            if (nextScale !== 0) lastScale = nextScale;
          }
        }
      }
    }
  }

  br.ue(); // log2_max_frame_num_minus4
  const picOrderCntType = br.ue();
  if (picOrderCntType === 0) {
    br.ue(); // log2_max_pic_order_cnt_lsb_minus4
  } else if (picOrderCntType === 1) {
    br.u(1); // delta_pic_order_always_zero_flag
    br.se(); // offset_for_non_ref_pic
    br.se(); // offset_for_top_to_bottom_field
    const num = br.ue();
    for (let i = 0; i < num; i++) br.se();
  }
  br.ue(); // max_num_ref_frames
  br.u(1); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbsMinus1 = br.ue();
  const picHeightInMapUnitsMinus1 = br.ue();
  const frameMbsOnlyFlag = br.u(1);
  if (!frameMbsOnlyFlag) br.u(1); // mb_adaptive_frame_field_flag
  br.u(1); // direct_8x8_inference_flag
  const frameCroppingFlag = br.u(1);
  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  if (frameCroppingFlag) {
    cropLeft = br.ue();
    cropRight = br.ue();
    cropTop = br.ue();
    cropBottom = br.ue();
  }

  const widthMbs = picWidthInMbsMinus1 + 1;
  const heightMapUnits = picHeightInMapUnitsMinus1 + 1;
  const chromaArrayType = chromaFormatIdc;
  const cropUnitX = chromaArrayType === 0 ? 1 : chromaArrayType === 3 ? 1 : 2;
  const cropUnitY = (chromaArrayType === 0 ? 1 : chromaArrayType === 3 ? 1 : 2) * (2 - frameMbsOnlyFlag);
  const width = widthMbs * 16 - cropUnitX * (cropLeft + cropRight);
  const height = heightMapUnits * 16 * (2 - frameMbsOnlyFlag) - cropUnitY * (cropTop + cropBottom);
  return { width, height, profileIdc };
}

function inspectSample(file) {
  const buf = fs.readFileSync(file);
  const nals = splitNals(buf);
  if (nals.length === 0) throw new Error(`no Annex-B NAL units found in ${file}`);
  const sps = nals.find((n) => n.type === 7);
  if (!sps) throw new Error(`no SPS (NAL type 7) found in ${file}`);
  const dims = parseSpsDimensions(sps.data);
  const idrCount = nals.filter((n) => n.type === 5).length;
  return { buf, nals, dims, idrCount };
}

// ------------------------------------------------------------ video channel

function buildDx2vHeader(width, height) {
  const header = Buffer.alloc(16);
  header.write('DX2V', 0, 'ascii');
  header[4] = 1; // version
  header[5] = 1; // codec: H.264 Annex-B
  header[6] = 0; // reserved
  header[7] = 0; // reserved
  header.writeUInt32BE(width, 8);
  header.writeUInt32BE(height, 12);
  return header;
}

function waitForDrain(socket, isClosed) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      socket.off('drain', finish);
      socket.off('close', finish);
      resolve();
    };
    socket.once('drain', finish);
    socket.once('close', finish);
    if (isClosed()) finish();
  });
}

/** Send one full copy of the sample, respecting TCP backpressure. */
async function sendSample(socket, buf, isClosed) {
  let offset = 0;
  while (offset < buf.length && !isClosed()) {
    const end = Math.min(offset + opts.chunkSize, buf.length);
    const ok = socket.write(buf.subarray(offset, end));
    offset = end;
    if (!ok) {
      await waitForDrain(socket, isClosed);
    } else {
      await sleep(opts.chunkDelay);
    }
  }
}

function startVideoServer(sample) {
  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    let closed = false;
    const isClosed = () => closed || socket.destroyed;
    log('video', `client connected from ${socket.remoteAddress}:${socket.remotePort}`);
    socket.on('close', () => {
      closed = true;
      log('video', 'client disconnected');
    });
    socket.on('error', (err) => {
      log('video', `socket error: ${err.message}`);
    });

    (async () => {
      try {
        socket.write(buildDx2vHeader(sample.dims.width, sample.dims.height));
        log('video', `sent DX2V header: ${sample.dims.width}x${sample.dims.height}, file ${sample.buf.length} bytes`);
        let loops = 0;
        while (!isClosed()) {
          await sendSample(socket, sample.buf, isClosed);
          loops++;
          if (!isClosed()) {
            if (loops % 10 === 0 || loops === 1) {
              log('video', `looped sample ${loops}x (${sample.buf.length * loops} bytes total)`);
            }
            if (opts.loopDelay > 0) await sleep(opts.loopDelay);
          }
        }
      } catch (err) {
        if (!isClosed()) log('video', `stream error: ${err.message}`);
      }
    })();
  });
  server.listen(opts.videoPort, '127.0.0.1', () => {
    log('video', `listening on 127.0.0.1:${opts.videoPort}`);
  });
  server.on('error', (err) => {
    log('video', `server error: ${err.message}`);
    process.exit(1);
  });
  return server;
}

// ---------------------------------------------------------- control channel

function startControlServer() {
  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    let pending = '';
    log('ctl', `client connected from ${socket.remoteAddress}:${socket.remotePort}`);
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      pending += chunk;
      let idx;
      while ((idx = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, idx).trim();
        pending = pending.slice(idx + 1);
        if (!line) continue;
        log('ctl', line);
        try {
          const msg = JSON.parse(line);
          if (msg.t === 'hello') {
            log('ctl', `  -> hello: source ${msg.w}x${msg.h}`);
          } else if (msg.t === 'touch') {
            log('ctl', `  -> touch ${msg.a} at source (${msg.x}, ${msg.y})`);
          }
        } catch {
          log('ctl', '  -> (not valid JSON)');
        }
      }
    });
    socket.on('close', () => log('ctl', 'client disconnected'));
    socket.on('error', (err) => log('ctl', `socket error: ${err.message}`));
  });
  server.listen(opts.controlPort, '127.0.0.1', () => {
    log('ctl', `listening on 127.0.0.1:${opts.controlPort}`);
  });
  server.on('error', (err) => {
    log('ctl', `server error: ${err.message}`);
    process.exit(1);
  });
  return server;
}

// -------------------------------------------------------------------- main

const sample = inspectSample(opts.file);
log('main', `sample: ${opts.file}`);
log('main', `sample: ${sample.nals.length} NAL units, ${sample.idrCount} IDR, ` +
  `${sample.buf.length} bytes, SPS says ${sample.dims.width}x${sample.dims.height} (profile ${sample.dims.profileIdc})`);
log('main', `pacing: ${opts.chunkSize} bytes every ${opts.chunkDelay} ms ` +
  `(~${Math.round((opts.chunkSize / Math.max(opts.chunkDelay, 0.001)) * 1000 / 1024)} KiB/s)`);

const videoServer = startVideoServer(sample);
const controlServer = startControlServer();

function shutdown() {
  log('main', 'shutting down');
  videoServer.close();
  controlServer.close();
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
