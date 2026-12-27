#!/usr/bin/env node
/**
 * Siri 2.3 — dedicated local acoustic wake-word worker.
 *
 * Runs sherpa-onnx KeywordSpotter in its own Node process because the native
 * sherpa-onnx-node binding cannot host KeywordSpotter and OfflineRecognizer in
 * the same process on this machine (it aborts with 0xC0000409). Keeping KWS
 * separate also means idle wake listening never runs the 240 MB SenseVoice model.
 *
 * Protocol (JSON lines on stdin/stdout):
 *   <- {"type":"ready","engine":"sherpa-onnx-kws","model":"...","kws":true,...}
 *   -> {"id":"...","type":"wakeStart"}                  new keyword stream
 *   -> {"id":"...","type":"wakeFeed","pcm16base64":"...","sampleRate":16000}
 *   <- {"id":"...","type":"result","keyword":"siri"|"","tokens":[...],"ms":...}
 *   <- {"id":"...","type":"error","code":"...","message":"..."}
 *
 * Models live in <app>/models/kws/ (bundled offline, ~5.5 MB); all can be
 * overridden with SIRI_KWS_DIR / SIRI_KWS_ENCODER / SIRI_KWS_DECODER /
 * SIRI_KWS_JOINER / SIRI_KWS_TOKENS / SIRI_KWS_KEYWORDS.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE_RATE = 16000;
const DEFAULT_DSH_CHECKOUT = 'C:\\Users\\zjc20\\deepseek-harness';
const kwsDir = process.env.SIRI_KWS_DIR || path.join(APP_ROOT, 'models', 'kws');

function positiveInt(raw, fallback, min, max) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}
function numberInRange(raw, fallback, min, max) {
  const value = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}
function emit(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
function protocolError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.isProtocolError = true;
  return error;
}
function requireFile(label, file) {
  let stat;
  try { stat = statSync(file); } catch { throw new Error(`[${label}] file not found: ${file}`); }
  if (!stat.isFile() || stat.size === 0) throw new Error(`[${label}] file is empty or not a regular file: ${file}`);
  return file;
}
function loadSherpa() {
  const checkout = process.env.SIRI_DSH_CHECKOUT || process.env.DSH_CHECKOUT || DEFAULT_DSH_CHECKOUT;
  const localRequire = createRequire(import.meta.url);
  const candidates = [
    process.env.SIRI_SHERPA_NODE || process.env.SIRI_SHERPA_NODE_PATH,
    'sherpa-onnx-node',
    path.join(checkout, 'packages', 'experimental', 'speech-to-text-sensevoice', 'node_modules', 'sherpa-onnx-node'),
    path.join(checkout, 'node_modules', 'sherpa-onnx-node'),
  ].filter(Boolean);
  const failures = [];
  for (const candidate of candidates) {
    const isPath = path.isAbsolute(candidate) || candidate.includes('/') || candidate.includes('\\');
    if (isPath && !existsSync(candidate)) continue;
    try {
      const loaded = localRequire(candidate);
      if (typeof loaded?.KeywordSpotter !== 'function') throw new Error('module does not export KeywordSpotter');
      return loaded;
    } catch (error) {
      failures.push(`${candidate}: ${error?.message || error}`);
    }
  }
  throw new Error(`Unable to load sherpa-onnx-node KeywordSpotter. Tried:\n - ${candidates.join('\n - ')}\n${failures.join('\n')}`);
}
function decodeBase64Pcm(value) {
  if (typeof value !== 'string' || value.length === 0) throw protocolError('INVALID_AUDIO', 'pcm16base64 must be a non-empty string');
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) throw protocolError('INVALID_AUDIO', 'pcm16base64 contains non-base64 characters');
  const unpadded = compact.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) throw protocolError('INVALID_AUDIO', 'pcm16base64 has an invalid base64 length');
  const normalized = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (unpadded.length % 4)) % 4);
  return Buffer.from(normalized, 'base64');
}

let spotter = null;
let stream = null;
let config = null;
let startedAt = performance.now();

function initialize() {
  const encoder = process.env.SIRI_KWS_ENCODER || path.join(kwsDir, 'encoder.onnx');
  const decoder = process.env.SIRI_KWS_DECODER || path.join(kwsDir, 'decoder.onnx');
  const joiner = process.env.SIRI_KWS_JOINER || path.join(kwsDir, 'joiner.onnx');
  const tokens = process.env.SIRI_KWS_TOKENS || path.join(kwsDir, 'tokens.txt');
  const keywordsFile = process.env.SIRI_KWS_KEYWORDS || path.join(kwsDir, 'keywords.txt');
  requireFile('KWS encoder', encoder);
  requireFile('KWS decoder', decoder);
  requireFile('KWS joiner', joiner);
  requireFile('KWS tokens', tokens);
  requireFile('KWS keywords', keywordsFile);
  const keywordsCount = readFileSync(keywordsFile, 'utf8').split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).length;
  const sherpa = loadSherpa();
  // 0.15 (was 0.20): calibrated against the user's real "Siri" voice samples on
  // 2026-12-28 — 4/5 natural repeats detected in the continuous stream vs 3/5 at
  // 0.20, while 16 fixed negatives + 6 non-wake clips from the same recording
  // still had 0 false wakes. Override only for experiments via SIRI_KWS_THRESHOLD.
  const threshold = numberInRange(process.env.SIRI_KWS_THRESHOLD, 0.15, 0.01, 0.99);
  const score = numberInRange(process.env.SIRI_KWS_SCORE, 2.0, 0.1, 10);
  const maxActivePaths = positiveInt(process.env.SIRI_KWS_MAX_PATHS, 4, 1, 16);
  const t = performance.now();
  spotter = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: { encoder, decoder, joiner },
      tokens,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    keywordsFile,
    keywordsScore: score,
    keywordsThreshold: threshold,
    maxActivePaths,
    numTrailingBlanks: 1,
  });
  config = {
    engine: 'sherpa-onnx-kws',
    model: 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
    precision: 'int8',
    chunkMs: 80,
    threads: 1,
    threshold,
    score,
    maxActivePaths,
    keywordsFile,
    keywordsCount,
    loadMs: Math.round(performance.now() - t),
    startupMs: Math.round(performance.now() - startedAt),
    kws: true,
  };
}

function wakeStart() {
  if (!spotter) throw protocolError('KWS_UNAVAILABLE', '声学唤醒模型还未就绪。');
  stream = spotter.createStream();
  return { ...config };
}

function wakeFeed(request) {
  if (!spotter) throw protocolError('KWS_UNAVAILABLE', '声学唤醒模型还未就绪。');
  const started = performance.now();
  const sampleRate = request.sampleRate === undefined ? SAMPLE_RATE : Number(request.sampleRate);
  if (sampleRate !== SAMPLE_RATE) throw protocolError('UNSUPPORTED_SAMPLE_RATE', 'Acoustic wake accepts 16 kHz PCM16 only.');
  const bytes = decodeBase64Pcm(request.pcm16base64);
  if (bytes.length === 0 || bytes.length % 2 !== 0) throw protocolError('INVALID_AUDIO', 'wakeFeed expects non-empty aligned PCM16.');
  if (bytes.length > SAMPLE_RATE * 2 * 4) throw protocolError('AUDIO_TOO_LARGE', 'wakeFeed chunk exceeds 4 seconds.');
  if (!stream) stream = spotter.createStream();
  const count = bytes.length / 2;
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  let detected = null;
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result && result.keyword) {
      detected = {
        keyword: String(result.keyword),
        tokens: Array.isArray(result.tokens) ? result.tokens : [],
        timestamps: Array.isArray(result.timestamps) ? result.timestamps : [],
        startTime: Number.isFinite(result.start_time) ? result.start_time : null,
      };
      // Reset immediately so a queued frame or a later wakeStart cannot repeat
      // the same detection; the renderer suppresses the mic after onWake.
      spotter.reset(stream);
      break;
    }
  }
  return {
    keyword: detected?.keyword || '',
    tokens: detected?.tokens || [],
    timestamps: detected?.timestamps || [],
    startTime: detected?.startTime ?? null,
    audioMs: Math.round((count / SAMPLE_RATE) * 1000),
    ms: Math.round((performance.now() - started) * 100) / 100,
  };
}

function respondToLine(line) {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw protocolError('INVALID_REQUEST', 'Request must be a JSON object');
  } catch (error) {
    emit({ id: null, type: 'error', code: error.code || 'INVALID_JSON', message: `Invalid JSON request: ${error.message}` });
    return;
  }
  const id = request.id ?? null;
  try {
    if (request.type === 'wakeStart') emit({ id, type: 'result', ...wakeStart() });
    else if (request.type === 'wakeFeed') emit({ id, type: 'result', ...wakeFeed(request) });
    else if (request.type === 'ping') emit({ id, type: 'pong', engine: 'sherpa-onnx-kws', kws: true, ms: Math.round(performance.now() - startedAt) });
    else if (request.type === 'shutdown') {
      emit({ id, type: 'bye' });
      shutdown(0);
    } else throw protocolError('UNKNOWN_TYPE', `Unknown request type: ${String(request.type)}`);
  } catch (error) {
    if (!error?.isProtocolError) process.stderr.write(`[kws-worker] failed: ${error?.stack || error}\n`);
    emit({ id, type: 'error', code: error?.isProtocolError ? error.code : 'KWS_INFERENCE_FAILED', message: error instanceof Error ? error.message : String(error) });
  }
}

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (process.stdout.writableLength === 0) process.exit(code);
  else process.stdout.write('', () => process.exit(code));
}
process.stdout.on('error', (error) => {
  if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') process.exit(0);
});
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

try {
  startedAt = performance.now();
  initialize();
  let loaded = false;
  const queue = [];
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!loaded) { queue.push(line); return; }
    respondToLine(line);
  });
  rl.on('close', () => shutdown(0));
  loaded = true;
  emit({ type: 'ready', ...config });
  for (const line of queue.splice(0)) respondToLine(line);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[kws-worker] failed to start: ${error?.stack || message}\n`);
  emit({ type: 'error', fatal: true, code: 'KWS_STARTUP_FAILED', message });
  process.stdout.write('', () => process.exit(1));
}
