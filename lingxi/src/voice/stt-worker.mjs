#!/usr/bin/env node
/**
 * 灵犀 / Lingxi — local SenseVoiceSmall speech recognizer worker.
 *
 * Plain Node.js JSON-lines worker. stdout is reserved for protocol lines:
 *   <- {"type":"ready","engine":"sensevoice","vad":true,"loadMs":...}
 *   -> {"id":"1","type":"transcribe","pcm16base64":"...","sampleRate":16000,"language":"auto"}
 *   <- {"id":"1","type":"result","text":"今天天气怎么样","ms":123,...}
 *   <- {"id":"1","type":"error","code":"...","message":"..."}
 * Optional request fields: "vad": false disables Silero segmentation for that request.
 * Optional control messages: {"type":"ping"} and {"type":"shutdown"}.
 *
 * Uses DSH's cached SenseVoiceSmall int8 ONNX model, Silero VAD and sherpa-onnx-node.
 * Paths can be overridden with LINGXI_SENSEVOICE_MODEL, LINGXI_SENSEVOICE_TOKENS,
 * LINGXI_SILERO_VAD, LINGXI_SHERPA_NODE (also LINGXI_SHERPA_NODE_PATH),
 * LINGXI_DSH_CHECKOUT, LINGXI_THREADS and LINGXI_STT_MAX_BYTES.
 */
import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';

const t0 = performance.now();
const SAMPLE_RATE = 16000;
const LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'];
const MAX_PCM_BYTES = positiveInt(process.env.LINGXI_STT_MAX_BYTES, 4 * 1024 * 1024, 2, 32 * 1024 * 1024);
const THREADS = positiveInt(process.env.LINGXI_THREADS, 2, 1, 16);
const SEGMENT_SECONDS = 30;
const MIN_SILENCE_SECONDS = 0.5;
const MIN_SPEECH_SECONDS = 0.25;
const VAD_THRESHOLD = numberInRange(process.env.LINGXI_VAD_THRESHOLD, 0.5, 0, 1);
const ONSET_PADDING_SECONDS = numberInRange(process.env.LINGXI_VAD_ONSET_PADDING, 0.3, 0, 1);
const WINDOW_SIZE = 512;
// SenseVoice can hallucinate a stray Korean/Japanese token on digital silence; never send
// near-silent audio to the recognizer (VAD already suppresses most other non-speech).
const SILENCE_PEAK_THRESHOLD = 0.002;
const SILENCE_RMS_THRESHOLD = 0.0005;
const DEFAULT_DSH_CHECKOUT = 'C:\\Users\\zjc20\\deepseek-harness';

function positiveInt(raw, fallback, min, max) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function numberInRange(raw, fallback, min, max) {
  const value = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function emit(message) {
  // Writes are synchronous on pipes on Windows; each protocol message is exactly one line.
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function resolvePaths() {
  const home = process.env.DSH_HOME ? path.resolve(process.env.DSH_HOME) : path.join(homedir(), '.dsh');
  const modelRoot = path.join(home, 'speech-to-text', 'sensevoice', 'models');
  const model = process.env.LINGXI_SENSEVOICE_MODEL || path.join(modelRoot, 'sensevoice-onnx', 'model.int8.onnx');
  const tokens = process.env.LINGXI_SENSEVOICE_TOKENS || path.join(modelRoot, 'sensevoice-onnx', 'tokens.txt');
  const vad = process.env.LINGXI_SILERO_VAD || path.join(modelRoot, 'silero', 'silero_vad.onnx');
  const checkout = process.env.LINGXI_DSH_CHECKOUT || process.env.DSH_CHECKOUT || DEFAULT_DSH_CHECKOUT;
  const localRequire = createRequire(import.meta.url);
  const sherpaCandidates = [
    process.env.LINGXI_SHERPA_NODE || process.env.LINGXI_SHERPA_NODE_PATH,
    'sherpa-onnx-node',
    path.join(checkout, 'packages', 'experimental', 'speech-to-text-sensevoice', 'node_modules', 'sherpa-onnx-node'),
    path.join(checkout, 'node_modules', 'sherpa-onnx-node'),
  ].filter(Boolean);
  return { model, tokens, vad, sherpaCandidates, localRequire };
}

function requireSensibleFile(label, file) {
  let stat;
  try { stat = statSync(file); } catch { throw new Error(`[${label}] file not found: ${file}`); }
  if (!stat.isFile() || stat.size === 0) throw new Error(`[${label}] file is empty or not a regular file: ${file}`);
  return file;
}

function loadSherpa({ sherpaCandidates, localRequire }) {
  const failures = [];
  for (const candidate of sherpaCandidates) {
    const isPath = path.isAbsolute(candidate) || candidate.includes('/') || candidate.includes('\\');
    if (isPath && !existsSync(candidate)) continue;
    try {
      const loaded = localRequire(candidate);
      if (typeof loaded?.OfflineRecognizer !== 'function' || typeof loaded?.Vad !== 'function') {
        throw new Error('module does not export OfflineRecognizer and Vad');
      }
      return { sherpa: loaded, resolvedFrom: candidate };
    } catch (error) {
      failures.push(`${candidate}: ${error?.message || error}`);
    }
  }
  throw new Error(`Unable to load DSH's sherpa-onnx-node native module. Tried:\n - ${sherpaCandidates.join('\n - ')}\n${failures.join('\n')}`);
}

function joinTranscripts(parts) {
  let out = '';
  for (const raw of parts) {
    const text = raw.trim();
    if (!text) continue;
    if (!out) { out = text; continue; }
    const previous = out[out.length - 1];
    const next = text[0];
    // CJK text does not need a space at segment boundaries; Latin words do.
    const needsSpace = /[A-Za-z0-9.,!?;:]/.test(previous) && /[A-Za-z0-9]/.test(next);
    out += `${needsSpace ? ' ' : ''}${text}`;
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

function isNearSilence(samples) {
  let peak = 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    const absolute = Math.abs(value);
    if (absolute > peak) peak = absolute;
    sumSquares += value * value;
  }
  const rms = samples.length === 0 ? 0 : Math.sqrt(sumSquares / samples.length);
  return peak < SILENCE_PEAK_THRESHOLD || rms < SILENCE_RMS_THRESHOLD;
}

function decodeBase64Pcm(value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw protocolError('INVALID_AUDIO', 'pcm16base64 must be a non-empty base64 string');
  }
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    throw protocolError('INVALID_AUDIO', 'pcm16base64 contains non-base64 characters');
  }
  const unpadded = compact.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) throw protocolError('INVALID_AUDIO', 'pcm16base64 has an invalid base64 length');
  const normalized = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (unpadded.length % 4)) % 4);
  const bytes = Buffer.from(normalized, 'base64');
  if (bytes.toString('base64') !== normalized) {
    throw protocolError('INVALID_AUDIO', 'pcm16base64 is not canonical base64');
  }
  return bytes;
}

function protocolError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.isProtocolError = true;
  return error;
}

let sherpa = null;
let resolved = null;
let recognizer = null;
let nativeConfig = null;
let detector = null;
let vadInitError = null;

function initialize() {
  resolved = resolvePaths();
  requireSensibleFile('SenseVoice model', resolved.model);
  requireSensibleFile('SenseVoice tokens', resolved.tokens);
  const loaded = loadSherpa(resolved);
  sherpa = loaded.sherpa;
  nativeConfig = {
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: resolved.model, language: 'auto', useInverseTextNormalization: 1 },
      tokens: resolved.tokens,
      numThreads: THREADS,
      provider: 'cpu',
      debug: 0,
    },
  };
  recognizer = new sherpa.OfflineRecognizer(nativeConfig);

  // VAD is an optimisation/segmentation layer; if its model is unavailable we still recognize.
  try {
    requireSensibleFile('Silero VAD model', resolved.vad);
    const vadConfig = {
      sileroVad: {
        model: resolved.vad,
        threshold: VAD_THRESHOLD,
        minSilenceDuration: MIN_SILENCE_SECONDS,
        minSpeechDuration: MIN_SPEECH_SECONDS,
        maxSpeechDuration: SEGMENT_SECONDS,
        windowSize: WINDOW_SIZE,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: THREADS,
      provider: 'cpu',
      debug: 0,
    };
    detector = new sherpa.Vad(vadConfig, SEGMENT_SECONDS + MIN_SILENCE_SECONDS + 1);
  } catch (error) {
    vadInitError = error instanceof Error ? error.message : String(error);
    detector = null;
    process.stderr.write(`[stt-worker] Silero VAD unavailable; using whole-utterance decoding: ${vadInitError}\n`);
  }
}

function decode(samples, language) {
  nativeConfig.modelConfig.senseVoice.language = language;
  // DSH's reference implementation updates the native config before every decode so
  // language hints do not stick to later requests.
  recognizer.setConfig(nativeConfig);
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return typeof result?.text === 'string' ? result.text.trim() : '';
  } finally {
    // Let the native stream wrapper be collected once this function returns.
  }
}

function withSileroVad(samples, language) {
  detector.reset();
  const texts = [];
  let segments = 0;
  let firstSegment = true;
  const onsetPadding = Math.round(ONSET_PADDING_SECONDS * SAMPLE_RATE);
  const drain = () => {
    while (!detector.isEmpty()) {
      // false copies the native buffer into a JS Float32Array (also required under Electron's cage).
      const segment = detector.front(false);
      let speech = segment.samples;
      if (firstSegment) {
        firstSegment = false;
        // A cold Silero detector reports the first speech segment late; restore its onset.
        const from = Math.max(0, segment.start - onsetPadding);
        if (from < segment.start) {
          const restored = new Float32Array(segment.start - from + speech.length);
          restored.set(samples.subarray(from, segment.start));
          restored.set(speech, segment.start - from);
          speech = restored;
        }
      }
      const text = decode(speech, language);
      if (text) texts.push(text);
      segments += 1;
      detector.pop();
    }
  };
  for (let offset = 0; offset < samples.length; offset += WINDOW_SIZE) {
    detector.acceptWaveform(samples.subarray(offset, Math.min(offset + WINDOW_SIZE, samples.length)));
    drain();
  }
  detector.flush();
  drain();
  return { text: joinTranscripts(texts), segments };
}

function transcribe(request) {
  const started = performance.now();
  const sampleRate = request.sampleRate === undefined ? SAMPLE_RATE : request.sampleRate;
  if (sampleRate !== SAMPLE_RATE) {
    throw protocolError('UNSUPPORTED_SAMPLE_RATE', `Only ${SAMPLE_RATE} Hz PCM16 is supported; got ${String(sampleRate)}`);
  }
  const language = request.language === undefined ? 'auto' : request.language;
  if (typeof language !== 'string' || !LANGUAGES.includes(language)) {
    throw protocolError('UNSUPPORTED_LANGUAGE', `Unsupported language "${String(language)}"; expected one of ${LANGUAGES.join(', ')}`);
  }
  if (request.vad !== undefined && typeof request.vad !== 'boolean') {
    throw protocolError('INVALID_REQUEST', 'vad must be a boolean when provided');
  }
  const pcm = decodeBase64Pcm(request.pcm16base64);
  if (pcm.length === 0) throw protocolError('INVALID_AUDIO', 'Audio is empty');
  if (pcm.length % 2 !== 0) throw protocolError('INVALID_AUDIO', 'PCM16 byte length must be even');
  if (pcm.length > MAX_PCM_BYTES) {
    throw protocolError('AUDIO_TOO_LARGE', `Audio is ${pcm.length} bytes; limit is ${MAX_PCM_BYTES} bytes`);
  }
  const sampleCount = pcm.length / 2;
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;

  let text = '';
  let segments = 0;
  let vadUsed = false;
  let fallbackUsed = false;
  let silence = false;
  const useVad = request.vad !== false && detector !== null;
  if (useVad) {
    const segmented = withSileroVad(samples, language);
    segments = segmented.segments;
    if (segmented.text) {
      text = segmented.text;
      vadUsed = true;
    } else if (isNearSilence(samples)) {
      silence = true;
    } else {
      // Never lose a short, quiet or unusual utterance just because Silero found no speech.
      text = joinTranscripts([decode(samples, language)]);
      fallbackUsed = true;
    }
  } else if (isNearSilence(samples)) {
    silence = true;
  } else {
    text = joinTranscripts([decode(samples, language)]);
  }
  return {
    text,
    ms: Math.round(performance.now() - started),
    audioMs: Math.round((sampleCount / SAMPLE_RATE) * 1000),
    vadUsed,
    fallbackUsed,
    silence,
    segments,
    language,
  };
}

function respondToLine(line) {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw protocolError('INVALID_REQUEST', 'Request must be a JSON object');
    }
  } catch (error) {
    emit({ id: null, type: 'error', code: error.code || 'INVALID_JSON', message: `Invalid JSON request: ${error.message}` });
    return;
  }
  const id = request.id ?? null;
  try {
    if (request.type === 'transcribe') {
      const result = transcribe(request);
      emit({ id, type: 'result', ...result });
    } else if (request.type === 'ping') {
      emit({ id, type: 'pong', engine: 'sensevoice', ms: Math.round(performance.now() - t0) });
    } else if (request.type === 'shutdown') {
      emit({ id, type: 'bye' });
      shutdown(0);
    } else {
      throw protocolError('UNKNOWN_TYPE', `Unknown request type: ${String(request.type)}`);
    }
  } catch (error) {
    if (!error?.isProtocolError) process.stderr.write(`[stt-worker] inference failed: ${error?.stack || error}\n`);
    emit({
      id,
      type: 'error',
      code: error?.isProtocolError ? error.code : 'INFERENCE_FAILED',
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

let shuttingDown = false;
function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  // Flush stdout before exiting; a loaded native recognizer otherwise keeps Node alive.
  if (process.stdout.writableLength === 0) process.exit(code);
  else process.stdout.write('', () => process.exit(code));
}

process.stdout.on('error', (error) => {
  // Parent closed the pipe (e.g. the host quit); stop quietly.
  if (error.code === 'EPIPE' || error.code === 'ERR_STREAM_DESTROYED') process.exit(0);
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

try {
  const initStarted = performance.now();
  initialize();
  const loadMs = Math.round(performance.now() - t0);
  const initMs = Math.round(performance.now() - initStarted);
  let queue = [];
  let loaded = false;
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!loaded) { queue.push(line); return; }
    respondToLine(line);
  });
  rl.on('close', () => shutdown(0));
  loaded = true;
  emit({
    type: 'ready',
    engine: 'sensevoice',
    model: 'SenseVoiceSmall-int8',
    precision: 'int8',
    language: 'multilingual',
    threads: THREADS,
    vadAvailable: detector !== null,
    vad: detector !== null,
    loadMs,
    initMs,
  });
  for (const line of queue.splice(0)) respondToLine(line);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[stt-worker] failed to start: ${error?.stack || message}\n`);
  emit({ type: 'error', fatal: true, code: 'STARTUP_FAILED', message });
  process.stdout.write('', () => process.exit(1));
}
