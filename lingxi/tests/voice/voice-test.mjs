#!/usr/bin/env node
/**
 * 灵犀 / Lingxi voice acceptance test.
 *
 * Run: node tests/voice/voice-test.mjs   (or: npm run test:voice from lingxi/)
 * Requires Windows, DSH's cached SenseVoice/Silero models + sherpa-onnx-node, system Node,
 * the msedge-tts dependency and network access for the primary online TTS checks.
 * Writes audio fixtures to tests/voice/output/ and a machine-readable test-report.json.
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { STTClient, STTError } from '../../src/voice/stt.mjs';
import { runWithRetries } from '../../src/voice/retry.mjs';
import {
  synthesizeTTS, TTSError, DEFAULT_TTS_VOICE, DEFAULT_FALLBACK_VOICE,
} from '../../src/voice/tts.mjs';
import { encodeWav, extractPcm16, parseWav } from '../../src/voice/wav.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures');
const OUTPUT = path.join(HERE, 'output');
const WORKER_PATH = path.join(ROOT, 'src', 'voice', 'stt-worker.mjs');
const AUDIO_INFO_SCRIPT = path.join(HERE, 'windows-audio-info.ps1');
mkdirSync(OUTPUT, { recursive: true });
// Never let a stale artifact from an earlier run satisfy a later Windows format check.
for (const name of ['edge-zh.mp3', 'edge-escaped.mp3', 'fallback-zh.wav']) {
  rmSync(path.join(OUTPUT, name), { force: true });
}

const checks = [];
const measurements = {};
let failed = 0;

async function check(name, fn) {
  const started = performance.now();
  try {
    const note = await fn();
    const ms = Math.round(performance.now() - started);
    checks.push({ name, ok: true, ms, ...(note ? { note: String(note) } : {}) });
    console.log(`[PASS] ${name} (${ms} ms)${note ? ` — ${note}` : ''}`);
  } catch (error) {
    failed += 1;
    const ms = Math.round(performance.now() - started);
    checks.push({ name, ok: false, ms, error: error?.stack || String(error) });
    console.error(`[FAIL] ${name} (${ms} ms)\n${error?.stack || error}`);
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function readFixture(name) {
  return readFileSync(path.join(FIXTURES, name));
}

/** Strip punctuation/whitespace for tolerant Chinese comparison while preserving the raw text. */
function bareChinese(text) {
  return String(text).replace(/[\s，。？！、,.?!]/gu, '');
}

function assertMp3(audio) {
  assert.ok(Buffer.isBuffer(audio), 'audio must be a Buffer');
  assert.ok(audio.length > 4096, `MP3 is unexpectedly small (${audio.length} bytes)`);
  const id3 = audio.subarray(0, 3).toString('ascii') === 'ID3';
  const frameSync = audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0;
  assert.ok(id3 || frameSync, `bad MP3 magic: ${audio.subarray(0, 8).toString('hex')}`);
}

function assertWav(audio, { sampleRate = 24000 } = {}) {
  const wav = parseWav(audio);
  assert.equal(wav.sampleRate, sampleRate);
  assert.equal(wav.channels, 1);
  assert.equal(wav.bitsPerSample, 16);
  assert.ok(wav.durationMs > 300, `WAV is unexpectedly short (${wav.durationMs} ms)`);
  assert.ok(wav.dataSize > 1000, `WAV PCM is unexpectedly small (${wav.dataSize} bytes)`);
  return wav;
}

function listTtsTempDirs() {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('lingxi-tts-'));
}

/** Minimal strict JSON-lines driver to verify the raw worker protocol without the client layer. */
class RawWorker {
  constructor(env = {}) {
    this.env = env;
    this.child = null;
    this.pending = new Map();
    this.nullWaiters = [];
    this.lines = [];
    this.stderr = '';
    this.nextId = 0;
    this.exit = null;
  }

  async start(timeoutMs = 30000) {
    const started = performance.now();
    this.child = spawn(process.execPath, ['--no-warnings', WORKER_PATH], {
      env: { ...process.env, ...this.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.child.stdin.on('error', () => {});
    this.child.stdout.on('error', () => {});
    this.child.stderr.on('error', () => {});
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => { this.stderr = `${this.stderr}${chunk}`.slice(-8000); });
    this.exitPromise = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => {
        this.exit = { code, signal };
        const error = new Error(`worker exited before answering (code=${code}, signal=${signal}): ${this.stderr}`);
        for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
        this.pending.clear();
        if (this.readyReject) { const reject = this.readyReject; this.readyResolve = null; this.readyReject = null; reject(error); }
        resolve({ code, signal });
      });
      this.child.once('error', (error) => {
        if (this.readyReject) { const reject = this.readyReject; this.readyResolve = null; this.readyReject = null; reject(error); }
        for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
        this.pending.clear();
      });
    });
    const readyPromise = new Promise((resolve, reject) => { this.readyResolve = resolve; this.readyReject = reject; });
    this.rl = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch {
        if (this.readyReject) { const reject = this.readyReject; this.readyResolve = null; this.readyReject = null; reject(new Error(`non-JSON stdout from worker: ${line}`)); }
        return;
      }
      this.lines.push(message);
      if (message.type === 'ready') {
        if (this.readyResolve) { const resolve = this.readyResolve; this.readyResolve = null; this.readyReject = null; resolve(message); }
        return;
      }
      if (message.type === 'error' && message.id === null) {
        const waiter = this.nullWaiters.shift();
        if (waiter) { waiter(message); return; }
      }
      if (message.id !== null && message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (pending) { this.pending.delete(message.id); clearTimeout(pending.timer); pending.resolve(message); }
      }
    });
    const ready = await withTimeout(readyPromise, timeoutMs, `worker did not become ready within ${timeoutMs} ms; stderr=${this.stderr}`);
    return { ready, readyAt: Math.round(performance.now() - started) };
  }

  request(message, timeoutMs = 30000) {
    const id = String(++this.nextId);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`raw worker request timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, ...message })}\n`);
      } catch (error) {
        clearTimeout(timer); this.pending.delete(id); reject(error);
      }
    });
  }

  malformedLine(line, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker did not answer malformed JSON with an error line')), timeoutMs);
      this.nullWaiters.push((message) => { clearTimeout(timer); resolve(message); });
      this.child.stdin.write(`${line}\n`);
    });
  }

  async close() {
    if (!this.child) return null;
    try { this.child.stdin.end(); } catch { /* already closed */ }
    if (!this.exit) {
      const result = await Promise.race([this.exitPromise, sleep(3000).then(() => ({ timeout: true }))]);
      if (result?.timeout) {
        try { this.child.kill(); } catch { /* gone */ }
        await this.exitPromise;
      }
    }
    this.rl?.close();
    return this.exit;
  }
}

function windowsAudioInfo(filePath) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', AUDIO_INFO_SCRIPT, '-Path', filePath,
    ], { encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) { reject(new Error(`Windows audio probe failed: ${error.message}\n${stderr || ''}`)); return; }
      try { resolve(JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).pop())); } catch (parseError) {
        reject(new Error(`Could not parse Windows audio probe output: ${stdout}\n${parseError.message}`));
      }
    });
  });
}

const fixtures = {
  weather: readFixture('zh-weather-sapi.wav'),
  shortHi: readFixture('zh-short-hi-sapi.wav'),
  quietWeather: readFixture('zh-weather-quiet-sapi.wav'),
  english: readFixture('en-hello-sapi.wav'),
};
const weatherPcm = extractPcm16(fixtures.weather, { requireSampleRate: 16000, requireMono: true });
const weatherBase64 = weatherPcm.pcm.toString('base64');

// ---------------------------------------------------------------------------------------------
// 1. WAV helpers
// ---------------------------------------------------------------------------------------------
await check('WAV helper: parses SAPI WAV (non-44-byte fmt chunk) and extracts 16 kHz PCM16', () => {
  const parsed = parseWav(fixtures.weather);
  assert.equal(parsed.sampleRate, 16000);
  assert.equal(parsed.channels, 1);
  assert.equal(parsed.bitsPerSample, 16);
  assert.equal(parsed.durationMs, 2737);
  assert.equal(weatherPcm.pcm.length % 2, 0);
  const rebuilt = encodeWav(weatherPcm.pcm, { sampleRate: 16000 });
  const roundtrip = extractPcm16(rebuilt, { requireSampleRate: 16000, requireMono: true });
  assert.deepEqual(roundtrip.pcm, weatherPcm.pcm);
  return `${fixtures.weather.length} WAV bytes → ${weatherPcm.pcm.length} PCM bytes, ${parsed.durationMs} ms`;
});
await check('WAV helper: rejects malformed/non-PCM input', () => {
  assert.throws(() => parseWav(Buffer.from('not a wave file')), (error) => error.code === 'INVALID_WAV');
  assert.throws(() => parseWav(fixtures.weather.subarray(0, 30)), (error) => error.code === 'INVALID_WAV');
});

// ---------------------------------------------------------------------------------------------
// 2. Raw STT worker protocol (strict JSON lines, no client wrapper)
// ---------------------------------------------------------------------------------------------
const raw = new RawWorker();
let rawReady = null;
try {
  await check('worker: loads SenseVoice + Silero and emits line-delimited ready', async () => {
    const { ready, readyAt } = await raw.start();
    rawReady = ready;
    assert.equal(ready.type, 'ready');
    assert.equal(ready.engine, 'sensevoice');
    assert.equal(ready.model, 'SenseVoiceSmall-int8');
    assert.equal(ready.vadAvailable, true);
    assert.ok(Number.isFinite(ready.loadMs) && ready.loadMs > 0);
    measurements.worker = { readyMs: readyAt, loadMs: ready.loadMs, initMs: ready.initMs, threads: ready.threads };
    return `ready observed at ${readyAt} ms (loadMs=${ready.loadMs}, threads=${ready.threads})`;
  });

  await check('worker: transcribes synthesized 16k PCM16 "今天天气怎么样" via Silero VAD', async () => {
    const started = performance.now();
    const result = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 16000, language: 'auto' });
    const roundtrip = Math.round(performance.now() - started);
    assert.equal(result.type, 'result');
    assert.equal(typeof result.id, 'string');
    assert.match(result.text, /^今天天气怎么样[？?。]?$/);
    assert.ok(Number.isFinite(result.ms) && result.ms > 0);
    assert.equal(result.audioMs, weatherPcm.durationMs);
    assert.equal(result.vadUsed, true);
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.segments, 1);
    measurements.worker.weatherVad = { text: result.text, ms: result.ms, roundtripMs: roundtrip, audioMs: result.audioMs, vadUsed: result.vadUsed, segments: result.segments };
    return `text=${JSON.stringify(result.text)} inference=${result.ms} ms roundtrip=${roundtrip} ms`;
  });

  await check('worker: warm second transcription is consistent and fast', async () => {
    const started = performance.now();
    const result = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 16000, language: 'auto' });
    const roundtrip = Math.round(performance.now() - started);
    assert.equal(result.type, 'result');
    assert.equal(result.text, raw.lines.find((m) => m.type === 'result')?.text);
    assert.equal(result.vadUsed, true);
    measurements.worker.weatherWarm = { text: result.text, ms: result.ms, roundtripMs: roundtrip };
    return `text=${JSON.stringify(result.text)} inference=${result.ms} ms roundtrip=${roundtrip} ms`;
  });

  await check('worker: raw whole-utterance decoding (vad:false) matches', async () => {
    const result = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 16000, language: 'auto', vad: false });
    assert.equal(result.type, 'result');
    assert.equal(bareChinese(result.text), '今天天气怎么样');
    assert.equal(result.vadUsed, false);
    assert.equal(result.fallbackUsed, false);
    measurements.worker.weatherRaw = { text: result.text, ms: result.ms };
    return `text=${JSON.stringify(result.text)} inference=${result.ms} ms`;
  });

  await check('worker: short sentence "你好" is not dropped by VAD', async () => {
    const short = extractPcm16(fixtures.shortHi, { requireSampleRate: 16000, requireMono: true });
    const result = await raw.request({ type: 'transcribe', pcm16base64: short.pcm.toString('base64'), sampleRate: 16000, language: 'auto' });
    assert.equal(result.type, 'result');
    assert.equal(bareChinese(result.text), '你好');
    assert.equal(result.vadUsed, true);
    measurements.worker.shortHi = { text: result.text, ms: result.ms, audioMs: result.audioMs, segments: result.segments };
    return `text=${JSON.stringify(result.text)} inference=${result.ms} ms audio=${result.audioMs} ms segments=${result.segments}`;
  });

  await check('worker: quiet speech and English are recognized', async () => {
    const quiet = extractPcm16(fixtures.quietWeather, { requireSampleRate: 16000, requireMono: true });
    const q = await raw.request({ type: 'transcribe', pcm16base64: quiet.pcm.toString('base64'), sampleRate: 16000, language: 'auto' });
    const en = extractPcm16(fixtures.english, { requireSampleRate: 16000, requireMono: true });
    const e = await raw.request({ type: 'transcribe', pcm16base64: en.pcm.toString('base64'), sampleRate: 16000, language: 'en' });
    assert.equal(bareChinese(q.text), '今天天气怎么样');
    assert.equal(e.text.replace(/[.?!]$/, ''), 'Hello, how are you');
    measurements.worker.quiet = { text: q.text, ms: q.ms, vadUsed: q.vadUsed };
    measurements.worker.english = { text: e.text, ms: e.ms, vadUsed: e.vadUsed };
    return `quiet=${JSON.stringify(q.text)} (${q.ms} ms) english=${JSON.stringify(e.text)} (${e.ms} ms)`;
  });

  await check('worker: silence returns empty text instead of a hallucinated token', async () => {
    const silence = Buffer.alloc(16000 * 2); // 1 second of digital silence
    const r1 = await raw.request({ type: 'transcribe', pcm16base64: silence.toString('base64'), sampleRate: 16000, language: 'auto' });
    const r2 = await raw.request({ type: 'transcribe', pcm16base64: silence.toString('base64'), sampleRate: 16000, language: 'auto', vad: false });
    assert.equal(r1.text, ''); assert.equal(r1.silence, true); assert.equal(r1.fallbackUsed, false);
    assert.equal(r2.text, ''); assert.equal(r2.silence, true);
    measurements.worker.silence = { text: r1.text, vadMs: r1.ms, rawMs: r2.ms };
    return `text=${JSON.stringify(r1.text)} vad=${r1.ms} ms raw=${r2.ms} ms`;
  });

  await check('worker: invalid inputs/JSON return structured errors and worker stays reusable', async () => {
    const badRate = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 8000, language: 'auto' });
    assert.equal(badRate.type, 'error'); assert.equal(badRate.code, 'UNSUPPORTED_SAMPLE_RATE');
    const badLang = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 16000, language: 'fr' });
    assert.equal(badLang.type, 'error'); assert.equal(badLang.code, 'UNSUPPORTED_LANGUAGE');
    const badBase64 = await raw.request({ type: 'transcribe', pcm16base64: '***not-base64***', sampleRate: 16000, language: 'auto' });
    assert.equal(badBase64.type, 'error'); assert.equal(badBase64.code, 'INVALID_AUDIO');
    const oddBytes = await raw.request({ type: 'transcribe', pcm16base64: Buffer.from([1, 2, 3]).toString('base64'), sampleRate: 16000, language: 'auto' });
    assert.equal(oddBytes.type, 'error'); assert.equal(oddBytes.code, 'INVALID_AUDIO');
    const malformed = await raw.malformedLine('{this is not json');
    assert.equal(malformed.type, 'error'); assert.equal(malformed.id, null); assert.equal(malformed.code, 'INVALID_JSON');
    const unknown = await raw.request({ type: 'not-a-real-type' });
    assert.equal(unknown.type, 'error'); assert.equal(unknown.code, 'UNKNOWN_TYPE');
    const pong = await raw.request({ type: 'ping' });
    assert.equal(pong.type, 'pong');
    const recovered = await raw.request({ type: 'transcribe', pcm16base64: weatherBase64, sampleRate: 16000, language: 'auto' });
    assert.equal(recovered.type, 'result'); assert.equal(bareChinese(recovered.text), '今天天气怎么样');
    measurements.worker.errorCodes = [badRate.code, badLang.code, badBase64.code, oddBytes.code, malformed.code, unknown.code];
    return measurements.worker.errorCodes.join(', ');
  });

  await check('worker: stdin EOF exits cleanly with code 0', async () => {
    const started = performance.now();
    const exit = await raw.close();
    assert.equal(exit?.code, 0);
    measurements.worker.closeMs = Math.round(performance.now() - started);
    return `exit code 0 in ${measurements.worker.closeMs} ms`;
  });
} finally {
  await raw.close().catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// 3. Persistent STT client (what Electron main should use)
// ---------------------------------------------------------------------------------------------
const client = new STTClient({ idleTimeoutMs: 0 });
try {
  await check('client: start() loads worker and transcribeWav() returns SenseVoice result', async () => {
    const started = performance.now();
    const ready = await client.start();
    const readyMs = Math.round(performance.now() - started);
    assert.equal(ready.type, 'ready');
    assert.equal(client.state, 'ready');
    assert.ok(Number.isInteger(client.pid));
    const result = await client.transcribeWav(fixtures.weather);
    assert.equal(bareChinese(result.text), '今天天气怎么样');
    assert.equal(result.vadUsed, true);
    measurements.client = { readyMs, pid: client.pid, weatherText: result.text, weatherMs: result.ms, weatherVadUsed: result.vadUsed };
    return `ready in ${readyMs} ms (pid ${client.pid}); text=${JSON.stringify(result.text)} in ${result.ms} ms`;
  });

  await check('client: raw PCM + base64 helpers and ping work', async () => {
    const fromPcm = await client.transcribe(weatherPcm.pcm, { sampleRate: 16000, language: 'auto' });
    const fromBase64 = await client.transcribeBase64(weatherBase64, { sampleRate: 16000, language: 'auto' });
    const pong = await client.ping();
    assert.equal(bareChinese(fromPcm.text), '今天天气怎么样');
    assert.equal(fromBase64.text, fromPcm.text);
    assert.equal(pong.type, 'pong');
    measurements.client.base64Ms = fromBase64.ms;
    return `text=${JSON.stringify(fromPcm.text)} ping ok`;
  });

  await check('client: concurrent requests remain correlated', async () => {
    const [a, b] = await Promise.all([
      client.transcribeWav(fixtures.weather),
      client.transcribeWav(fixtures.shortHi),
    ]);
    assert.equal(a.text, '今天天气怎么样？');
    assert.equal(bareChinese(b.text), '你好');
    return `A=${JSON.stringify(a.text)}, B=${JSON.stringify(b.text)}`;
  });

  await check('client: worker-side errors reject as STTError with stable code', async () => {
    await assert.rejects(
      client.transcribe(weatherPcm.pcm, { sampleRate: 8000 }),
      (error) => error instanceof STTError && error.code === 'UNSUPPORTED_SAMPLE_RATE',
    );
    await assert.rejects(client.transcribeWav(Buffer.from('nope')), (error) => error instanceof STTError && error.code === 'INVALID_WAV');
    assert.equal(client.state, 'ready');
    return 'UNSUPPORTED_SAMPLE_RATE, INVALID_WAV; worker still ready';
  });

  await check('client: AbortSignal cancels an in-flight request; next request still works', async () => {
    const controller = new AbortController();
    const pending = client.transcribe(weatherPcm.pcm, { signal: controller.signal });
    const timer = setTimeout(() => controller.abort(), 10);
    const started = performance.now();
    await assert.rejects(pending, (error) => error instanceof STTError && error.code === 'STT_ABORTED' && error.name === 'AbortError');
    clearTimeout(timer);
    const abortMs = Math.round(performance.now() - started);
    assert.ok(abortMs < 1000, `STT abort was not prompt (${abortMs} ms)`);
    const next = await client.transcribeWav(fixtures.shortHi);
    assert.equal(bareChinese(next.text), '你好');
    measurements.client.abortMs = abortMs;
    return `aborted in ${abortMs} ms; next request: ${JSON.stringify(next.text)}`;
  });

  await check('client: timeout rejects, retires worker, and next call auto-recovers', async () => {
    await assert.rejects(
      client.transcribe(weatherPcm.pcm, { timeoutMs: 1 }),
      (error) => error instanceof STTError && error.code === 'STT_TIMEOUT',
    );
    const started = performance.now();
    const recovered = await client.transcribeWav(fixtures.shortHi);
    const recoveryMs = Math.round(performance.now() - started);
    assert.equal(bareChinese(recovered.text), '你好');
    assert.equal(client.state, 'ready');
    measurements.client.recovery = { text: recovered.text, ms: recoveryMs };
    return `next call after timeout reloaded + transcribed in ${recoveryMs} ms: ${JSON.stringify(recovered.text)}`;
  });
} finally {
  await client.close();
}
await check('client: close() stops the worker', () => {
  assert.equal(client.state, 'stopped');
  assert.equal(client.pid, null);
  return 'state=stopped, pid=null';
});

// Strict Silero threshold forces "no speech segments", exercising the raw whole-utterance fallback.
const strictVad = new STTClient({ idleTimeoutMs: 400, env: { LINGXI_VAD_THRESHOLD: '1' } });
try {
  await check('worker (VAD threshold 1.0): falls back to raw decoding instead of losing the sentence', async () => {
    const ready = await strictVad.start();
    assert.equal(ready.vadAvailable, true);
    const result = await strictVad.transcribeWav(fixtures.weather);
    assert.equal(bareChinese(result.text), '今天天气怎么样');
    assert.equal(result.vadUsed, false);
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.segments, 0);
    measurements.vadFallback = { text: result.text, ms: result.ms, vadUsed: result.vadUsed, fallbackUsed: result.fallbackUsed, segments: result.segments };
    return `text=${JSON.stringify(result.text)} vadUsed=${result.vadUsed} fallbackUsed=${result.fallbackUsed} ms=${result.ms}`;
  });
  await check('client: idle worker unloads automatically (idleTimeoutMs)', async () => {
    const deadline = performance.now() + 6000;
    while (strictVad.state !== 'stopped' && performance.now() < deadline) await sleep(40);
    assert.equal(strictVad.state, 'stopped');
    assert.equal(strictVad.pid, null);
    return 'state=stopped after idle window';
  });
} finally {
  await strictVad.close();
}

// ---------------------------------------------------------------------------------------------
// 4. TTS retry utility + online/offline synthesis
// ---------------------------------------------------------------------------------------------
await check('retry helper: two transient failures then success (3 attempts, exponential backoff)', async () => {
  let calls = 0;
  const started = performance.now();
  const { value, attempts } = await runWithRetries(async ({ attempt }) => {
    calls += 1;
    if (calls <= 2) throw Object.assign(new Error(`transient ${calls}`), { code: 'TRANSIENT_TEST' });
    return { attempt };
  }, { retries: 2, retryDelayMs: 15 });
  const elapsed = Math.round(performance.now() - started);
  assert.equal(calls, 3);
  assert.equal(attempts, 3);
  assert.equal(value.attempt, 3);
  assert.ok(elapsed >= 35, `backoff was not applied (${elapsed} ms for 15+30 ms)`);
  measurements.retry = { successAfterFailures: 2, attempts, elapsedMs: elapsed };
  return `attempts=${attempts}, elapsed=${elapsed} ms (backoff 15+30 ms)`;
});
await check('retry helper: exhausted retries surface the last error with attempts count', async () => {
  let calls = 0;
  await assert.rejects(
    runWithRetries(async () => { calls += 1; throw Object.assign(new Error('permanent test error'), { code: 'PERMANENT_TEST' }); }, { retries: 2, retryDelayMs: 5 }),
    (error) => error.code === 'PERMANENT_TEST' && error.attempts === 3,
  );
  assert.equal(calls, 3);
  measurements.retry.exhaustedAttempts = calls;
  return `attempts=${calls}, last error preserved`;
});
await check('retry helper: AbortSignal interrupts backoff promptly', async () => {
  const controller = new AbortController();
  let calls = 0;
  const timer = setTimeout(() => controller.abort(), 35);
  const started = performance.now();
  await assert.rejects(
    runWithRetries(async () => { calls += 1; throw Object.assign(new Error('retryable'), { code: 'TRANSIENT_TEST' }); }, { retries: 5, retryDelayMs: 1000, signal: controller.signal }),
    (error) => error.name === 'AbortError' || error.code === 'TTS_ABORTED',
  );
  clearTimeout(timer);
  const elapsed = Math.round(performance.now() - started);
  assert.equal(calls, 1);
  assert.ok(elapsed < 500, `abort did not interrupt backoff promptly (${elapsed} ms)`);
  measurements.retry.abortMs = elapsed;
  return `attempts=${calls}, aborted after ${elapsed} ms (not 1000 ms)`;
});

const tempBefore = new Set(listTtsTempDirs());
const edgeFile = path.join(OUTPUT, 'edge-zh.mp3');
const escapedFile = path.join(OUTPUT, 'edge-escaped.mp3');
const fallbackFile = path.join(OUTPUT, 'fallback-zh.wav');
let edgeResult = null;
let fallbackResult = null;

await check('TTS online: msedge-tts natural Chinese Xiaoxiao MP3 succeeds and is non-empty', async () => {
  edgeResult = await synthesizeTTS('你好，我是灵犀。今天也想陪在你身边。');
  assert.equal(edgeResult.engine, 'edge-tts');
  assert.equal(edgeResult.format, 'mp3');
  assert.equal(edgeResult.voice, DEFAULT_TTS_VOICE);
  assert.equal(edgeResult.voice, 'zh-CN-XiaoxiaoNeural');
  assert.equal(edgeResult.attempts, 1);
  assert.equal(typeof edgeResult.ms, 'number');
  assert.equal(edgeResult.fallbackUsed, undefined);
  assertMp3(edgeResult.audio);
  writeFileSync(edgeFile, edgeResult.audio);
  measurements.tts = { edge: { engine: edgeResult.engine, format: edgeResult.format, voice: edgeResult.voice, bytes: edgeResult.audio.length, ms: edgeResult.ms, attempts: edgeResult.attempts, headerHex: edgeResult.audio.subarray(0, 4).toString('hex'), file: edgeFile } };
  return `engine=${edgeResult.engine}, voice=${edgeResult.voice}, ${edgeResult.audio.length} bytes, ${edgeResult.ms} ms`;
});

await check('TTS online: XML-special characters are escaped and still synthesize', async () => {
  const result = await synthesizeTTS('灵犀 <测试> & "朋友" 你好。');
  assert.equal(result.engine, 'edge-tts');
  assert.equal(result.format, 'mp3');
  assertMp3(result.audio);
  writeFileSync(escapedFile, result.audio);
  measurements.tts.escaped = { bytes: result.audio.length, ms: result.ms, attempts: result.attempts, file: escapedFile };
  return `${result.audio.length} bytes, ${result.ms} ms`;
});

await check('TTS fallback: offline System.Speech produces a valid 24 kHz mono PCM16 WAV', async () => {
  fallbackResult = await synthesizeTTS('别担心，我在这里。', { offline: true });
  assert.equal(fallbackResult.engine, 'system-speech');
  assert.equal(fallbackResult.format, 'wav');
  assert.match(fallbackResult.voice, /^Microsoft /);
  assert.equal(fallbackResult.attempts, 0);
  assert.equal(fallbackResult.fallbackUsed, false);
  const wav = assertWav(fallbackResult.audio, { sampleRate: 24000 });
  writeFileSync(fallbackFile, fallbackResult.audio);
  measurements.tts.fallback = { engine: fallbackResult.engine, format: fallbackResult.format, voice: fallbackResult.voice, bytes: fallbackResult.audio.length, ms: fallbackResult.ms, wav: { sampleRate: wav.sampleRate, channels: wav.channels, bitsPerSample: wav.bitsPerSample, dataSize: wav.dataSize, durationMs: wav.durationMs }, file: fallbackFile };
  return `engine=${fallbackResult.engine}, voice=${fallbackResult.voice}, ${fallbackResult.audio.length} bytes, duration=${wav.durationMs} ms, synthesis=${fallbackResult.ms} ms`;
});
await check('TTS fallback voice: actual local voice matches the default Microsoft Huihui Desktop', () => {
  assert.equal(DEFAULT_FALLBACK_VOICE, 'Microsoft Huihui Desktop');
  assert.equal(fallbackResult.voice, 'Microsoft Huihui Desktop');
  return `actual fallback voice=${fallbackResult.voice}`;
});

await check('TTS timeout: 30 ms Edge budget triggers automatic local fallback', async () => {
  const result = await synthesizeTTS('别担心，我在这里。', { timeoutMs: 30, retries: 1, retryDelayMs: 10 });
  assert.equal(result.engine, 'system-speech');
  assert.equal(result.format, 'wav');
  assert.equal(result.fallbackUsed, true);
  assert.match(result.fallbackReason, /timed out/i);
  assert.ok(result.attempts >= 1 && result.attempts <= 2);
  assertWav(result.audio, { sampleRate: 24000 });
  measurements.tts.timeoutFallback = { engine: result.engine, voice: result.voice, bytes: result.audio.length, ms: result.ms, attempts: result.attempts, fallbackUsed: result.fallbackUsed, reason: result.fallbackReason };
  return `fallback after ${result.attempts} timed-out attempt(s), total ${result.ms} ms: ${result.fallbackReason}`;
});
await check('TTS error path: fallback:false surfaces TTSError(EDGE_TIMEOUT) without local synthesis', async () => {
  await assert.rejects(
    synthesizeTTS('测试', { timeoutMs: 25, retries: 0, fallback: false }),
    (error) => error instanceof TTSError && error.code === 'EDGE_TIMEOUT' && error.attempts === 1,
  );
  return 'TTSError code=EDGE_TIMEOUT';
});
await check('TTS abort: AbortSignal cancels in-flight Edge synthesis (no local fallback)', async () => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60);
  const started = performance.now();
  await assert.rejects(
    synthesizeTTS('这一句应该被取消。', { signal: controller.signal }),
    (error) => error instanceof TTSError && error.code === 'TTS_ABORTED' && error.name === 'AbortError',
  );
  clearTimeout(timer);
  const elapsed = Math.round(performance.now() - started);
  assert.ok(elapsed < 1000, `abort was not prompt (${elapsed} ms)`);
  measurements.tts.abortMs = elapsed;
  return `TTS_ABORTED after ${elapsed} ms`;
});
await check('TTS validation: blank text / bad voice / invalid SAPI options reject clearly', async () => {
  await assert.rejects(synthesizeTTS('   \n\t '), (error) => error instanceof TTSError && error.code === 'TTS_INVALID_INPUT');
  await assert.rejects(synthesizeTTS('测试', { voice: 'bad voice', fallback: false }), (error) => error instanceof TTSError && error.code === 'TTS_INVALID_VOICE');
  await assert.rejects(synthesizeTTS('测试', { offline: true, fallbackVoice: 'bad\nvoice' }), (error) => error instanceof TTSError && error.code === 'TTS_INVALID_OPTIONS');
  return 'TTS_INVALID_INPUT, TTS_INVALID_VOICE, TTS_INVALID_OPTIONS';
});
await check('TTS temp files: no lingxi-tts-* directories remain after success, timeout fallback and abort', () => {
  const leftover = listTtsTempDirs().filter((name) => !tempBefore.has(name));
  assert.deepEqual(leftover, []);
  measurements.tts.tempDirsBefore = tempBefore.size;
  measurements.tts.tempDirsAfter = listTtsTempDirs().length;
  measurements.tts.tempLeftover = leftover;
  return `temp dirs before=${tempBefore.size}, after=${listTtsTempDirs().length}, leftover=0`;
});

// Start from the files written above; Windows' Shell must recognize formats and read durations.
await check('Windows Shell recognizes online MP3 (type, duration, 24 kHz, bitrate)', async () => {
  const info = await windowsAudioInfo(edgeFile);
  assert.equal(info.ok, true);
  assert.match(info.itemType, /MP3/i);
  assert.ok(info.durationMs > 1000, `Windows reports MP3 duration ${info.durationMs} ms`);
  assert.equal(info.sampleRate, 24000);
  assert.equal(info.channels, 1);
  assert.ok(info.encodingBitrate > 0);
  measurements.windows = { ...(measurements.windows || {}), mp3: info };
  return `type=${info.itemType}, duration=${info.durationMs} ms, bitrate=${info.encodingBitrate}, sampleRate=${info.sampleRate}, channels=${info.channels}`;
});
await check('Windows Shell recognizes offline WAV (type, duration, 24 kHz, bitrate)', async () => {
  const info = await windowsAudioInfo(fallbackFile);
  assert.equal(info.ok, true);
  assert.match(info.itemType, /WAV|Wave/i);
  assert.ok(info.durationMs > 500, `Windows reports WAV duration ${info.durationMs} ms`);
  assert.equal(info.sampleRate, 24000);
  assert.equal(info.channels, 1);
  assert.ok(info.encodingBitrate > 0);
  measurements.windows = { ...(measurements.windows || {}), wav: info };
  return `type=${info.itemType}, duration=${info.durationMs} ms, bitrate=${info.encodingBitrate}, sampleRate=${info.sampleRate}, channels=${info.channels}`;
});

// ---------------------------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------------------------
const summary = {
  startedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  ok: failed === 0,
  passed: checks.length - failed,
  failed,
  totalChecks: checks.length,
  measurements,
  checks,
};
writeFileSync(path.join(OUTPUT, 'test-report.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
console.log(`\n${failed === 0 ? 'ALL PASSED' : 'FAILED'}: ${checks.length - failed}/${checks.length} checks; report written to ${path.join(OUTPUT, 'test-report.json')}`);
if (failed > 0) {
  console.error('Failed checks:', checks.filter((item) => !item.ok).map((item) => item.name));
}
process.exitCode = failed === 0 ? 0 : 1;
