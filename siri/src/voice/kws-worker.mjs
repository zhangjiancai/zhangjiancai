#!/usr/bin/env node
/**
 * Siri 2.5 — dedicated local acoustic wake-word worker + personalized learning.
 *
 * Runs sherpa-onnx KeywordSpotter in its own Node process because the native
 * sherpa-onnx-node binding cannot host KeywordSpotter and OfflineRecognizer in
 * the same process on this machine (it aborts with 0xC0000409). Keeping KWS
 * separate also means idle wake listening never runs the 240 MB SenseVoice model.
 *
 * Protocol (JSON lines on stdin/stdout):
 *   <- {"type":"ready","engine":"sherpa-onnx-kws","model":"...","kws":true,...}
 *   -> {"id":"...","type":"wakeStart","profile"?:{threshold,variantSet,updatedAt}}
 *   -> {"id":"...","type":"wakeFeed","pcm16base64":"...","sampleRate":16000}
 *   <- {"id":"...","type":"result","keyword":"siri"|"","tokens":[...],"ms":...,"personal"?:{...}}
 *   -> {"id":"...","type":"calibrate","positivesBase64":"...","negativesBase64":"..."}
 *   <- {"id":"...","type":"result","ok":true,"applied":true,"profile":{...},"evaluation":{...}}
 *   -> {"id":"...","type":"extractSample","pcm16base64":"...","sampleRate":16000,"kind":"positive"|"negative"}
 *   <- {"id":"...","type":"result","ok":true,"sample":{encoding,frames,dims,ms,data}}
 *   <- {"id":"...","type":"error","code":"...","message":"..."}
 *
 * Calibration is an on-device reward-based search (NOT neural RL): the user's
 * recorded "Siri" phase and ordinary-sentence phase are split by energy VAD,
 * every candidate keyword set / threshold is scored (covered positives * 2 -
 * false alarms * 4 - extra hits), and only configurations with zero false
 * alarms can be selected. Raw calibration audio is never written to disk.
 *
 * Siri 2.5 personalization: when the saved profile carries an active personal
 * model, the generic KWS first lowers its candidate threshold (0.10) for higher
 * recall, then a local MFCC + DTW verifier (wake-personal.cjs) must recognise the
 * utterance as one of the user's own enrolled ways of calling "Siri". Enrolment
 * audio is reduced to compact acoustic features in `extractSample`; raw PCM is
 * never persisted. `wakeFeed` additionally returns a candidate feature template
 * (when auto-collect is on) for main to append after a genuine follow-up command.
 *
 * Models live in <app>/models/kws/ (bundled offline, ~5.5 MB); all can be
 * overridden with SIRI_KWS_DIR / SIRI_KWS_ENCODER / SIRI_KWS_DECODER /
 * SIRI_KWS_JOINER / SIRI_KWS_TOKENS / SIRI_KWS_KEYWORDS.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const personalLib = createRequire(import.meta.url)('./wake-personal.cjs');
const SAMPLE_RATE = 16000;
const DEFAULT_THRESHOLD = 0.15;
const DEFAULT_DSH_CHECKOUT = 'C:\\Users\\zjc20\\deepseek-harness';
const kwsDir = process.env.SIRI_KWS_DIR || path.join(APP_ROOT, 'models', 'kws');
const MAX_CALIBRATION_PCM_BYTES = SAMPLE_RATE * 2 * 25; // 25 s per phase
const CALIBRATION_THRESHOLDS = [0.10, 0.12, 0.15, 0.18, 0.20];
const VARIANT_SETS = [
  { id: 'base', label: '标准 18 个发音', extra: [] },
  { id: 'prefix_sir', label: '18 个发音 + sir 前缀', extra: ['S IH1 R @siri'] },
];
const PERSONAL_RING_SAMPLES = SAMPLE_RATE * 3.0;
const personalRing = new Float32Array(PERSONAL_RING_SAMPLES);
let personalRingWrite = 0;
let personalRingCount = 0;
let runtimePersonal = null;
let lastPersonalDecision = null;
let historyCapture = false;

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
function decodeBase64Pcm(value, field = 'pcm16base64') {
  if (typeof value !== 'string' || value.length === 0) throw protocolError('INVALID_AUDIO', `${field} must be a non-empty string`);
  const compact = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) throw protocolError('INVALID_AUDIO', `${field} contains non-base64 characters`);
  const unpadded = compact.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) throw protocolError('INVALID_AUDIO', `${field} has an invalid base64 length`);
  const normalized = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (unpadded.length % 4)) % 4);
  return Buffer.from(normalized, 'base64');
}

let sherpa = null;
let baseKeywordsFile = null;
let score = 2.0;
let maxActivePaths = 4;
let defaultThreshold = DEFAULT_THRESHOLD;
let tempRoot = null;
const keywordFiles = new Map();
let spotter = null;
let stream = null;
let config = null;
let activeSignature = '';
let startedAt = performance.now();

function variantDef(id) {
  return VARIANT_SETS.find(v => v.id === id) || null;
}
function profileFrom(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const variant = variantDef(src.variantSet) || VARIANT_SETS[0];
  return {
    threshold: numberInRange(src.threshold, defaultThreshold, 0.05, 0.5),
    variantSet: variant.id,
    variantLabel: variant.label,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt : null,
    personal: personalLib.normalizePersonal(src.personal),
  };
}
function personalInfo(personal) {
  return {
    personalActive: !!personal,
    personalSamples: personal ? personal.positives : 0,
    personalGateThreshold: personal ? personal.gateThreshold : null,
    personalCandidateThreshold: personal ? personalLib.CANDIDATE_THRESHOLD : null,
    personalAutoCollect: personal ? personal.autoCollect : false,
  };
}
function effectiveThreshold(profile, personal) {
  return personal ? Math.min(profile.threshold, personalLib.CANDIDATE_THRESHOLD) : profile.threshold;
}
function profileSignature(profile, personal) {
  return `${profile.variantSet}|${Number(effectiveThreshold(profile, personal)).toFixed(4)}|${personal ? 'p1' : 'p0'}`;
}
function ensureTempRoot() {
  if (!tempRoot) tempRoot = mkdtempSync(path.join(os.tmpdir(), 'siri-kws-'));
  return tempRoot;
}
function cleanupTemp() {
  if (!tempRoot) return;
  try { rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  tempRoot = null;
  keywordFiles.clear();
}
function keywordsFileFor(variantId) {
  const id = (variantDef(variantId) || VARIANT_SETS[0]).id;
  if (keywordFiles.has(id)) return keywordFiles.get(id);
  const variant = variantDef(id);
  // Always write a clean temp file: no '#' comment lines (the native readout
  // aborts with 0xC0000409 on comments), and never mutate bundled assets.
  const baseLines = readFileSync(baseKeywordsFile, 'utf8').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !line.startsWith('#'));
  const file = path.join(ensureTempRoot(), `keywords-${id}.txt`);
  writeFileSync(file, [...baseLines, ...variant.extra].join('\n') + '\n', 'utf8');
  keywordFiles.set(id, file);
  return file;
}
function countKeywords(file) {
  return readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).length;
}
function createSpotter(profile, personal = null) {
  const started = performance.now();
  const keywordsFile = keywordsFileFor(profile.variantSet);
  const threshold = effectiveThreshold(profile, personal);
  const sp = new sherpa.KeywordSpotter({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: modelPaths(),
      tokens: modelTokens,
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
  return {
    spotter: sp,
    config: {
      engine: 'sherpa-onnx-kws',
      model: 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
      precision: 'int8',
      chunkMs: 80,
      threads: 1,
      threshold,
      profileThreshold: profile.threshold,
      defaultThreshold,
      score,
      maxActivePaths,
      keywordsFile,
      keywordsCount: countKeywords(keywordsFile),
      variantSet: profile.variantSet,
      variantLabel: profile.variantLabel,
      profileUpdatedAt: profile.updatedAt,
      ...personalInfo(personal),
      loadMs: Math.round(performance.now() - started),
      kws: true,
    },
  };
}

let modelPathsCache = null;
let modelTokens = null;
function modelPaths() {
  return modelPathsCache;
}
function initialize() {
  const encoder = process.env.SIRI_KWS_ENCODER || path.join(kwsDir, 'encoder.onnx');
  const decoder = process.env.SIRI_KWS_DECODER || path.join(kwsDir, 'decoder.onnx');
  const joiner = process.env.SIRI_KWS_JOINER || path.join(kwsDir, 'joiner.onnx');
  const tokens = process.env.SIRI_KWS_TOKENS || path.join(kwsDir, 'tokens.txt');
  baseKeywordsFile = process.env.SIRI_KWS_KEYWORDS || path.join(kwsDir, 'keywords.txt');
  requireFile('KWS encoder', encoder);
  requireFile('KWS decoder', decoder);
  requireFile('KWS joiner', joiner);
  requireFile('KWS tokens', tokens);
  requireFile('KWS keywords', baseKeywordsFile);
  modelPathsCache = { encoder, decoder, joiner };
  modelTokens = tokens;
  sherpa = loadSherpa();
  // 0.15 (was 0.20): calibrated against the user's real "Siri" voice samples on
  // 2026-12-28 — 4/5 natural repeats detected in the continuous stream vs 3/5 at
  // 0.20, while 16 fixed negatives + 6 non-wake clips from the same recording
  // still had 0 false wakes. A saved calibration profile overrides this default.
  defaultThreshold = numberInRange(process.env.SIRI_KWS_THRESHOLD, DEFAULT_THRESHOLD, 0.01, 0.99);
  score = numberInRange(process.env.SIRI_KWS_SCORE, 2.0, 0.1, 10);
  maxActivePaths = positiveInt(process.env.SIRI_KWS_MAX_PATHS, 4, 1, 16);
  const initialProfile = profileFrom(null);
  const built = createSpotter(initialProfile, null);
  spotter = built.spotter;
  config = { ...built.config, startupMs: Math.round(performance.now() - startedAt), kws: true };
  activeSignature = profileSignature(initialProfile, null);
  stream = null;
}

function wakeStart(request = {}) {
  if (!sherpa) throw protocolError('KWS_UNAVAILABLE', '声学唤醒模型还未就绪。');
  historyCapture = request?.history === true;
  const profile = profileFrom(request?.profile);
  const personal = personalLib.prepareRuntimePersonal(profile.personal);
  const signature = profileSignature(profile, personal);
  runtimePersonal = personal;
  lastPersonalDecision = null;
  if (!spotter || activeSignature !== signature) {
    const started = performance.now();
    const built = createSpotter(profile, personal);
    spotter = built.spotter;
    config = { ...built.config, rebuildMs: Math.round(performance.now() - started), kws: true };
    activeSignature = signature;
    stream = null;
  } else if (config) {
    config = {
      ...config,
      threshold: effectiveThreshold(profile, personal),
      profileThreshold: profile.threshold,
      ...personalInfo(personal),
      profileUpdatedAt: profile.updatedAt,
    };
  }
  stream = spotter.createStream();
  personalRingWrite = 0;
  personalRingCount = 0;
  return { ...config };
}

function appendPersonalRing(samples) {
  for (let i = 0; i < samples.length; i++) {
    personalRing[personalRingWrite] = samples[i];
    personalRingWrite = (personalRingWrite + 1) % PERSONAL_RING_SAMPLES;
    if (personalRingCount < PERSONAL_RING_SAMPLES) personalRingCount += 1;
  }
}
function orderedPersonalRing() {
  if (personalRingCount <= 0) return new Float32Array(0);
  if (personalRingCount < PERSONAL_RING_SAMPLES) return personalRing.slice(0, personalRingCount);
  const out = new Float32Array(PERSONAL_RING_SAMPLES);
  const tail = PERSONAL_RING_SAMPLES - personalRingWrite;
  out.set(personalRing.subarray(personalRingWrite), 0);
  out.set(personalRing.subarray(0, personalRingWrite), tail);
  return out;
}

/** Siri 2.6: last N seconds of the in-memory ring, including the wake word, as PCM16 for local history. */
function wakeAudioFromRing(maxSeconds = 2.4) {
  const ordered = orderedPersonalRing();
  if (!ordered.length) return null;
  const maxSamples = Math.round(SAMPLE_RATE * maxSeconds);
  const samples = ordered.length > maxSamples ? ordered.subarray(ordered.length - maxSamples) : ordered;
  const pcm = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    pcm.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return {
    pcm16base64: pcm.toString('base64'),
    sampleRate: SAMPLE_RATE,
    ms: Math.round((samples.length / SAMPLE_RATE) * 1000),
    bytes: pcm.length,
  };
}

/** Second-stage personal gate on the audio ring around a KWS candidate. */
function verifyWithPersonal(personal, samples) {
  const started = performance.now();
  let extracted = null;
  try { extracted = personalLib.featuresFromSamples(samples, { pick: 'last' }); } catch { extracted = null; }
  if (!extracted) {
    // Never lose a real wake because feature extraction failed; the generic KWS
    // already fired, so degrade to accepting the candidate and flag it.
    return {
      active: true, evaluated: true, accepted: true, fallback: true, reason: 'feature-unavailable',
      threshold: personal.gateThreshold, latencyMs: Math.round((performance.now() - started) * 10) / 10,
    };
  }
  const cand = { features: extracted.features, frames: extracted.frames, dims: extracted.dims };
  let best = { score: 0, scenario: null, label: null };
  for (const tpl of personal.templates) {
    const s = personalLib.similarity(tpl, cand);
    if (s > best.score) best = { score: s, scenario: tpl.scenario, label: tpl.scenarioLabel };
  }
  const score = Math.round(best.score * 1000) / 1000;
  const accepted = best.score >= personal.gateThreshold;
  const decision = {
    active: true, evaluated: true, accepted, score,
    bestScenario: best.scenario, bestScenarioLabel: best.label,
    threshold: personal.gateThreshold, candidateMs: extracted.ms,
    latencyMs: Math.round((performance.now() - started) * 10) / 10,
  };
  if (accepted && personal.autoCollect) {
    decision.template = {
      encoding: personalLib.MODEL, frames: extracted.frames, dims: personalLib.DIMS,
      ms: extracted.ms, data: personalLib.encodeFeatures(extracted.features),
    };
  }
  return decision;
}

function wakeFeed(request) {
  if (!spotter) throw protocolError('KWS_UNAVAILABLE', '声学唤醒模型还未就绪。');
  const started = performance.now();
  lastPersonalDecision = null;
  const sampleRate = request.sampleRate === undefined ? SAMPLE_RATE : Number(request.sampleRate);
  if (sampleRate !== SAMPLE_RATE) throw protocolError('UNSUPPORTED_SAMPLE_RATE', 'Acoustic wake accepts 16 kHz PCM16 only.');
  const bytes = decodeBase64Pcm(request.pcm16base64);
  if (bytes.length === 0 || bytes.length % 2 !== 0) throw protocolError('INVALID_AUDIO', 'wakeFeed expects non-empty aligned PCM16.');
  if (bytes.length > SAMPLE_RATE * 2 * 4) throw protocolError('AUDIO_TOO_LARGE', 'wakeFeed chunk exceeds 4 seconds.');
  if (!stream) stream = spotter.createStream();
  const count = bytes.length / 2;
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = bytes.readInt16LE(i * 2) / 32768;
  appendPersonalRing(samples);
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
  let detected = null;
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result && result.keyword) {
      const candidate = {
        keyword: String(result.keyword),
        tokens: Array.isArray(result.tokens) ? result.tokens : [],
        timestamps: Array.isArray(result.timestamps) ? result.timestamps : [],
        startTime: Number.isFinite(result.start_time) ? result.start_time : null,
      };
      // Reset immediately so a queued frame or a later wakeStart cannot repeat
      // the same detection; the renderer suppresses the mic after onWake.
      spotter.reset(stream);
      if (runtimePersonal) {
        const decision = verifyWithPersonal(runtimePersonal, orderedPersonalRing());
        lastPersonalDecision = decision;
        if (!decision.accepted) continue;
        candidate.personal = decision;
      }
      detected = candidate;
      break;
    }
  }
  const response = {
    keyword: detected?.keyword || '',
    tokens: detected?.tokens || [],
    timestamps: detected?.timestamps || [],
    startTime: detected?.startTime ?? null,
    audioMs: Math.round((count / SAMPLE_RATE) * 1000),
    ms: Math.round((performance.now() - started) * 100) / 100,
    personal: detected?.personal || lastPersonalDecision || null,
  };
  if (detected && historyCapture) {
    const wakeAudio = wakeAudioFromRing(2.4);
    if (wakeAudio) response.wakeAudio = wakeAudio;
  }
  return response;
}

/** Siri 2.5: extract a compact local acoustic template from one enrolment clip. */
function extractSample(request) {
  const kind = request?.kind === 'negative' ? 'negative' : 'positive';
  const sampleRate = request.sampleRate === undefined ? SAMPLE_RATE : Number(request.sampleRate);
  if (sampleRate !== SAMPLE_RATE) throw protocolError('UNSUPPORTED_SAMPLE_RATE', '学习录音必须是 16 kHz 单声道 PCM。');
  const bytes = decodeBase64Pcm(request.pcm16base64);
  if (bytes.length % 2 !== 0) throw protocolError('INVALID_AUDIO', '学习录音不是完整的 16 位 PCM。');
  if (bytes.length < SAMPLE_RATE * 2 * 0.45) {
    throw protocolError('WAKE_SAMPLE_TOO_SHORT', kind === 'negative' ? '这条反例太短了，再录一次吧。' : '这句太短了。自然叫一声「Siri」，再试一次。');
  }
  if (bytes.length > SAMPLE_RATE * 2 * 8) throw protocolError('WAKE_SAMPLE_TOO_LARGE', '这句录音太长了，每一句请控制在 8 秒以内。');
  let template = null;
  try { template = personalLib.extractTemplate(bytes, { pick: 'longest' }); } catch { template = null; }
  if (!template) {
    throw protocolError('WAKE_SAMPLE_NO_SPEECH', kind === 'negative'
      ? '没有听到说话声。随意说一句，或让别人／别的设备说一声，再录一次吧。'
      : '没有听到你叫「Siri」的声音。靠近麦克风，用平时的方式叫一声，再录一次。');
  }
  if (template.frames > 260) {
    throw protocolError('WAKE_SAMPLE_TOO_LONG', kind === 'negative'
      ? '这一句太长了。反例也只需一句短话，再录一次吧。'
      : '这一句太长了。只用平时的方式叫一声「Siri」，不用念一整段话。');
  }
  return { ok: true, sample: template };
}

// ---------------------------------------------------------------------------
// On-device calibration: energy segmentation + reward-scored candidate search
// ---------------------------------------------------------------------------

/** Split 16 kHz mono PCM16 into speech segments (20 ms RMS frames, adaptive floor). */
function segmentSpeech(pcmBytes) {
  const totalSamples = Math.floor(pcmBytes.length / 2);
  const frameSamples = 320; // 20 ms
  const frames = Math.floor(totalSamples / frameSamples);
  const durationMs = Math.round((totalSamples / SAMPLE_RATE) * 1000);
  if (frames < 10) return { segments: [], floor: 0, threshold: 0, durationMs, frames };
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const base = f * frameSamples;
    for (let i = 0; i < frameSamples; i++) { const v = pcmBytes.readInt16LE((base + i) * 2) / 32768; sum += v * v; }
    rms[f] = Math.sqrt(sum / frameSamples);
  }
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(sorted.length * 0.2)] || 0;
  const threshold = Math.max(0.0045, Math.min(0.035, floor * 2.5));
  const gapFrames = 17; // merge pauses <= 0.34 s inside one utterance
  const minActiveFrames = 6; // at least 120 ms of speech
  const padFrames = 5; // 100 ms padding on each side
  const segments = [];
  let start = -1, lastActive = -1, activeCount = 0;
  const close = (endFrame) => {
    if (start < 0) return;
    if (activeCount >= minActiveFrames) {
      const a = Math.max(0, start - padFrames), b = Math.min(frames, endFrame + padFrames);
      let sum = 0, count = 0, peak = 0;
      for (let f = a; f < b; f++) { const base = f * frameSamples; for (let i = 0; i < frameSamples; i++) { const v = Math.abs(pcmBytes.readInt16LE((base + i) * 2) / 32768); if (v > peak) peak = v; sum += v * v; count++; } }
      segments.push({
        startMs: Math.round((a * frameSamples / SAMPLE_RATE) * 1000),
        endMs: Math.round((b * frameSamples / SAMPLE_RATE) * 1000),
        activeMs: activeCount * 20,
        rms: Math.round(Math.sqrt(sum / Math.max(1, count)) * 10000) / 10000,
        peak: Math.round(peak * 1000) / 1000,
      });
    }
    start = -1; lastActive = -1; activeCount = 0;
  };
  for (let f = 0; f < frames; f++) {
    if (rms[f] > threshold) {
      if (start < 0) { start = f; activeCount = 0; }
      lastActive = f;
      activeCount += 1;
    } else if (start >= 0 && f - lastActive > gapFrames) {
      close(lastActive + 1);
    }
  }
  close(lastActive >= 0 ? lastActive + 1 : frames);
  return { segments, floor: Math.round(floor * 100000) / 100000, threshold: Math.round(threshold * 100000) / 100000, durationMs, frames };
}

/** Feed a whole phase in 128 ms chunks; reset after every hit (same as production). */
function runSpotterOnPcm(candidateSpotter, pcmBytes) {
  const streamForRun = candidateSpotter.createStream();
  const hits = [];
  const chunkBytes = 2048 * 2;
  for (let offset = 0; offset < pcmBytes.length; offset += chunkBytes) {
    const chunk = pcmBytes.subarray(offset, Math.min(offset + chunkBytes, pcmBytes.length));
    if (chunk.length % 2 !== 0) continue;
    const n = chunk.length / 2;
    if (n === 0) continue;
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = chunk.readInt16LE(i * 2) / 32768;
    streamForRun.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
    while (candidateSpotter.isReady(streamForRun)) {
      candidateSpotter.decode(streamForRun);
      const result = candidateSpotter.getResult(streamForRun);
      if (result && result.keyword) {
        hits.push({
          atMs: Math.round((offset + chunk.length) / 32),
          keyword: String(result.keyword),
          tokens: Array.isArray(result.tokens) ? result.tokens : [],
        });
        candidateSpotter.reset(streamForRun);
      }
    }
  }
  return hits;
}

function evaluateCandidate(variantSet, threshold, positivePcm, negativePcm, positiveSegments, negativeSegments) {
  const built = createSpotter({ threshold, variantSet, variantLabel: variantDef(variantSet).label, updatedAt: null });
  const positiveHits = runSpotterOnPcm(built.spotter, positivePcm);
  const negativeHits = runSpotterOnPcm(built.spotter, negativePcm);
  const covered = new Set();
  const usedHits = new Set();
  const latencies = [];
  for (let i = 0; i < positiveSegments.length; i++) {
    const seg = positiveSegments[i];
    for (let j = 0; j < positiveHits.length; j++) {
      if (usedHits.has(j)) continue;
      const at = positiveHits[j].atMs;
      if (at >= seg.startMs - 150 && at <= seg.endMs + 900) {
        covered.add(i);
        usedHits.add(j);
        latencies.push(Math.max(0, at - seg.endMs));
        break;
      }
    }
  }
  const extraHits = Math.max(0, positiveHits.length - usedHits.size);
  const avgLatencyMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;
  const reward = Math.round((covered.size * 2 - negativeHits.length * 4 - extraHits) * 100) / 100;
  return {
    variantSet,
    variantLabel: built.config.variantLabel,
    threshold,
    keywordsCount: built.config.keywordsCount,
    coveredPositives: covered.size,
    positivesTotal: positiveSegments.length,
    falseAlarms: negativeHits.length,
    extraHits,
    reward,
    avgLatencyMs,
    negativeSpeechSegments: negativeSegments.length,
  };
}

function validatePhase(label, bytes) {
  if (!bytes || bytes.length < SAMPLE_RATE * 2 * 0.8) throw protocolError('CALIBRATION_TOO_SHORT', `${label}的录音太短了，请再读一次。`);
  if (bytes.length > MAX_CALIBRATION_PCM_BYTES) throw protocolError('CALIBRATION_TOO_LARGE', `${label}的录音太长或格式不对，请再读一次。`);
  if (bytes.length % 2 !== 0) throw protocolError('INVALID_AUDIO', `${label}的录音不是完整的 16 位 PCM。`);
  return bytes;
}

function calibrate(request) {
  if (!sherpa) throw protocolError('KWS_UNAVAILABLE', '声学唤醒模型还未就绪。');
  const positivePcm = validatePhase('「Siri」', decodeBase64Pcm(request?.positivesBase64, 'positivesBase64'));
  const negativePcm = validatePhase('普通句子', decodeBase64Pcm(request?.negativesBase64, 'negativesBase64'));
  const positive = segmentSpeech(positivePcm);
  const negative = segmentSpeech(negativePcm);
  if (positive.segments.length < 2) {
    throw protocolError('CALIBRATION_NO_POSITIVE', '没有听到足够的「Siri」语音。请用平时叫它的方式读 5 遍，每遍之间停约 1 秒，再试一次。');
  }
  if (negative.segments.length < 1) {
    throw protocolError('CALIBRATION_NO_NEGATIVE', '没有听到普通句子。请说两句普通话，例如「今天天气怎么样？」「打开记事本」，再试一次。');
  }
  const started = performance.now();
  const thresholds = [...new Set([...CALIBRATION_THRESHOLDS, profileFrom(request?.profile).threshold])].sort((a, b) => a - b);
  const candidates = [];
  const evaluateSet = (variantSet) => {
    for (const threshold of thresholds) {
      candidates.push(evaluateCandidate(variantSet, threshold, positivePcm, negativePcm, positive.segments, negative.segments));
    }
  };
  const pickBest = () => {
    const safe = candidates.filter(c => c.falseAlarms === 0);
    const setRank = (c) => (c.variantSet === 'base' ? 0 : 1);
    safe.sort((a, b) =>
      b.reward - a.reward ||
      b.coveredPositives - a.coveredPositives ||
      a.falseAlarms - b.falseAlarms ||
      a.extraHits - b.extraHits ||
      Math.abs(a.threshold - defaultThreshold) - Math.abs(b.threshold - defaultThreshold) ||
      b.threshold - a.threshold ||
      setRank(a) - setRank(b)
    );
    return safe[0] || null;
  };
  // Fast path: the bundled 18 variants at all candidate thresholds (~20-25 s).
  // Only if they cover less than 80% of the spoken "Siri" segments do we spend
  // another ~10-15 s trying the prefix-sir variant set for harder voices.
  evaluateSet('base');
  let best = pickBest();
  let testedVariantSets = ['base'];
  if (!best || best.coveredPositives / Math.max(1, best.positivesTotal) < 0.8) {
    evaluateSet('prefix_sir');
    testedVariantSets = ['base', 'prefix_sir'];
    best = pickBest();
  }
  if (!best) {
    throw protocolError('CALIBRATION_FALSE_ALARMS', '读普通句子时也触发了唤醒，旧设置保持不变。请再说两句不含「Siri」的普通句子，再试一次。');
  }
  if (best.coveredPositives < 1) {
    throw protocolError('CALIBRATION_NO_MATCH', '这次没有识别到「Siri」，旧设置保持不变。请用平时的方式再读一遍。');
  }
  if (best.coveredPositives < 2 || best.coveredPositives / Math.max(1, best.positivesTotal) < 0.5) {
    throw protocolError('CALIBRATION_LOW_RECALL', `这次只识别到 ${best.coveredPositives}/${best.positivesTotal} 段「Siri」，旧设置保持不变。请靠近麦克风、用平时叫它的方式再读一遍。`);
  }
  for (const candidate of candidates) candidate.selected = candidate === best;
  const analyzedMs = Math.round(performance.now() - started);
  return {
    ok: true,
    applied: true,
    profile: {
      threshold: best.threshold,
      variantSet: best.variantSet,
      variantLabel: best.variantLabel,
      keywordsCount: best.keywordsCount,
      stats: {
        positivesDetected: best.coveredPositives,
        positivesTotal: best.positivesTotal,
        negativesFalse: 0,
        negativesTotal: negative.segments.length,
        reward: best.reward,
        avgLatencyMs: best.avgLatencyMs,
      },
    },
    evaluation: {
      positives: { segments: positive.segments, energyFloor: positive.floor, energyThreshold: positive.threshold, durationMs: positive.durationMs },
      negatives: { segments: negative.segments, energyFloor: negative.floor, energyThreshold: negative.threshold, durationMs: negative.durationMs },
      candidates,
      best: { ...best },
      analyzedMs,
      model: config?.model || 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
      sampleRate: SAMPLE_RATE,
      thresholds,
      testedVariantSets,
      variantSets: VARIANT_SETS.map(({ id, label }) => ({ id, label })),
    },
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
    if (request.type === 'wakeStart') emit({ id, type: 'result', ...wakeStart(request) });
    else if (request.type === 'wakeFeed') emit({ id, type: 'result', ...wakeFeed(request) });
    else if (request.type === 'calibrate') emit({ id, type: 'result', ...calibrate(request) });
    else if (request.type === 'extractSample') emit({ id, type: 'result', ...extractSample(request) });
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
  cleanupTemp();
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
  cleanupTemp();
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[kws-worker] failed to start: ${error?.stack || message}\n`);
  emit({ type: 'error', fatal: true, code: 'KWS_STARTUP_FAILED', message });
  process.stdout.write('', () => process.exit(1));
}
