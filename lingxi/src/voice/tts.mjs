/**
 * 灵犀 / Lingxi — natural Chinese TTS with an automatic offline fallback.
 *
 *   import { synthesizeTTS } from './voice/tts.mjs'
 *   const { audio, format, engine, voice } = await synthesizeTTS('你好，我是灵犀。')
 *   // default online: engine 'edge-tts', format 'mp3', voice 'zh-CN-XiaoxiaoNeural'
 *   // on failure/offline: engine 'system-speech', format 'wav', voice 'Microsoft Huihui Desktop'
 *
 * The primary engine is Microsoft Edge Read Aloud via msedge-tts (24 kHz, 48 kbps, mono
 * MP3). Text is XML-escaped before it reaches the library's SSML template; voice/prosody
 * strings are strictly validated. Online synthesis has one overall timeout budget
 * (default 9 s, including retries) and falls back to Windows System.Speech when needed.
 * The fallback passes text through a UTF-8 temp file and removes its temp directory.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { runWithRetries } from './retry.mjs';
import { parseWav } from './wav.mjs';

const require = createRequire(import.meta.url);
export const FALLBACK_SCRIPT_PATH = fileURLToPath(new URL('./speak-fallback.ps1', import.meta.url));

export const DEFAULT_TTS_VOICE = 'zh-CN-XiaoxiaoNeural';
export const DEFAULT_FALLBACK_VOICE = 'Microsoft Huihui Desktop';
export const DEFAULT_EDGE_TIMEOUT_MS = 9000;
// Windows PowerShell + System.Speech cold start measured at 2–6 s idle and >10 s under
// heavy CPU contention; keep enough headroom that a busy machine never loses the fallback.
export const DEFAULT_FALLBACK_TIMEOUT_MS = 30000;
const MAX_TEXT_LENGTH = 5000;
const MAX_EDGE_AUDIO_BYTES = 8 * 1024 * 1024;
const EDGE_OUTPUT = 'AUDIO_24KHZ_48KBITRATE_MONO_MP3';

/** Stable error type for TTS failures and input validation. */
export class TTSError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'TTSError';
    this.code = code;
  }
}

function abortError() {
  const error = new TTSError('TTS_ABORTED', 'Speech synthesis was aborted');
  error.name = 'AbortError';
  return error;
}

function isAborted(signal) {
  return Boolean(signal?.aborted);
}

function normalizeText(text) {
  if (typeof text !== 'string') throw new TTSError('TTS_INVALID_INPUT', 'text must be a string');
  let value = typeof text.toWellFormed === 'function' ? text.toWellFormed() : text;
  value = value
    .replace(/\r\n?/g, '\n')
    // XML 1.0 forbids most C0 controls; strip them before both engines see the text.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) throw new TTSError('TTS_INVALID_INPUT', 'text must not be empty');
  if (value.length > MAX_TEXT_LENGTH) {
    throw new TTSError('TTS_TEXT_TOO_LONG', `text is too long for speech synthesis (${value.length} characters; maximum ${MAX_TEXT_LENGTH})`);
  }
  return value;
}

function escapeXml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  })[character]);
}

function positiveNumberOption(value, fallback, name, { min = 1, max = 120000 } = {}) {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new TTSError('TTS_INVALID_OPTIONS', `${name} must be a number between ${min} and ${max}`);
  }
  return Math.floor(value);
}

function normalizeVoice(value) {
  const voice = value === undefined ? DEFAULT_TTS_VOICE : value;
  // The voice is interpolated into an XML attribute by msedge-tts; never accept arbitrary text.
  if (typeof voice !== 'string' || !/^[A-Za-z]{2,3}-[A-Za-z]{2,4}(?:-[A-Za-z0-9]+)+$/.test(voice)) {
    throw new TTSError('TTS_INVALID_VOICE', 'voice must be an Edge neural voice short name such as zh-CN-XiaoxiaoNeural');
  }
  return voice;
}

function normalizeFallbackVoice(value) {
  const voice = value === undefined ? DEFAULT_FALLBACK_VOICE : value;
  if (typeof voice !== 'string' || voice.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9 ._()-]*$/.test(voice)) {
    throw new TTSError('TTS_INVALID_OPTIONS', 'fallbackVoice must be an installed Windows SAPI voice name');
  }
  return voice;
}

const RATE_WORDS = new Set(['x-slow', 'slow', 'medium', 'fast', 'x-fast', 'default']);
const PITCH_WORDS = new Set(['x-low', 'low', 'medium', 'high', 'x-high', 'default']);
const VOLUME_WORDS = new Set(['silent', 'x-soft', 'soft', 'medium', 'loud', 'x-loud', 'default']);

function normalizeRate(value) {
  if (value === undefined) return 0.93; // slightly slower than Xiaoxiao's default cadence
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value >= 0.5 && value <= 2) return value;
  } else if (typeof value === 'string') {
    if (RATE_WORDS.has(value)) return value;
    const match = /^([+-]?\d{1,3})(?:\.(\d+))?%$/.exec(value);
    if (match && Math.abs(Number(value.slice(0, -1))) <= 200) return value;
  }
  throw new TTSError('TTS_INVALID_OPTIONS', 'rate must be a relative number 0.5–2, a percentage such as "+10%", or a standard rate word');
}

function normalizePitch(value) {
  if (value === undefined) return '+0Hz';
  if (typeof value === 'string') {
    if (PITCH_WORDS.has(value)) return value;
    if (/^[+-]\d{1,3}(?:\.\d+)?(?:Hz|st|%)$/.test(value)) return value;
  }
  throw new TTSError('TTS_INVALID_OPTIONS', 'pitch must look like "+2Hz", "-1st", "+5%" or a standard pitch word');
}

function normalizeVolume(value) {
  if (value === undefined) return 100;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && value >= 0 && value <= 100) return value;
  } else if (typeof value === 'string') {
    if (VOLUME_WORDS.has(value)) return value;
    if (/^[+-]\d{1,3}%$/.test(value)) return value;
  }
  throw new TTSError('TTS_INVALID_OPTIONS', 'volume must be a number 0–100, a percentage such as "+10%", or a standard volume word');
}

function normalizeSapiRate(explicitFallback, requestedRate) {
  if (explicitFallback !== undefined) {
    if (!Number.isInteger(explicitFallback) || explicitFallback < -10 || explicitFallback > 10) {
      throw new TTSError('TTS_INVALID_OPTIONS', 'fallbackRate must be an integer between -10 and 10');
    }
    return explicitFallback;
  }
  let numeric = null;
  if (typeof requestedRate === 'number') numeric = requestedRate;
  else if (requestedRate === undefined) numeric = 0.93;
  else if (typeof requestedRate === 'string' && requestedRate.endsWith('%') && !Number.isNaN(Number(requestedRate.slice(0, -1)))) {
    return Math.max(-10, Math.min(10, Math.round(Number(requestedRate.slice(0, -1)) / 10)));
  }
  if (numeric !== null) return Math.max(-10, Math.min(10, Math.round((numeric - 1) * 10)));
  if (requestedRate === 'x-slow') return -5;
  if (requestedRate === 'slow') return -3;
  if (requestedRate === 'fast') return 2;
  if (requestedRate === 'x-fast') return 4;
  return -1;
}

function normalizeSapiVolume(explicitFallback, requestedVolume) {
  if (explicitFallback !== undefined) {
    if (!Number.isInteger(explicitFallback) || explicitFallback < 0 || explicitFallback > 100) {
      throw new TTSError('TTS_INVALID_OPTIONS', 'fallbackVolume must be an integer between 0 and 100');
    }
    return explicitFallback;
  }
  if (typeof requestedVolume === 'number') return Math.max(0, Math.min(100, Math.round(requestedVolume)));
  return 100;
}

function looksLikeMp3(audio) {
  if (audio.length < 512) return false;
  if (audio.subarray(0, 3).toString('ascii') === 'ID3') return true;
  return audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0; // MPEG frame sync
}

function loadEdgeModule() {
  let edge;
  try {
    edge = require('msedge-tts');
  } catch (error) {
    throw new TTSError('EDGE_UNAVAILABLE', `msedge-tts is not installed: ${error.message}`, { cause: error });
  }
  const format = edge?.OUTPUT_FORMAT?.[EDGE_OUTPUT];
  if (typeof edge?.MsEdgeTTS !== 'function' || !format) {
    throw new TTSError('EDGE_UNAVAILABLE', 'Installed msedge-tts does not expose the expected MsEdgeTTS API');
  }
  return { MsEdgeTTS: edge.MsEdgeTTS, format };
}

/**
 * One bounded Edge TTS request. Resolves with a validated MP3 Buffer; closes its WebSocket
 * on success, error, timeout or abort. Never rejects after it has settled.
 */
function synthesizeEdgeOnce(text, { voice, rate, pitch, volume }, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (isAborted(signal)) { reject(abortError()); return; }
    const attemptTimeout = Math.max(1, Math.floor(timeoutMs));
    let settled = false;
    let client = null;
    let stream = null;
    let timer = null;
    let hardTimer = null;

    const finish = (error, audio) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardTimer);
      signal?.removeEventListener('abort', onAbort);
      // Deliberately keep the audioStream error handler installed: client.close() can
      // destroy a still-open stream with an Error, which must not become uncaught.
      try { client?.close(); } catch { /* already disconnected */ }
      if (error) reject(error); else resolve(audio);
    };
    const onAbort = () => {
      finish(abortError());
      try { stream?.destroy(); } catch { /* ignore */ }
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      finish(new TTSError('EDGE_TIMEOUT', `Edge TTS timed out after ${attemptTimeout} ms`));
      try { stream?.destroy(); } catch { /* ignore */ }
    }, attemptTimeout);
    timer.unref?.();

    void (async () => {
      try {
        if (settled) return;
        const edge = loadEdgeModule();
        client = new edge.MsEdgeTTS({
          connectionTimeoutMs: Math.max(100, Math.min(8000, attemptTimeout)),
          synthesisTimeoutMs: Math.max(100, attemptTimeout),
          enableLogger: false,
        });
        await client.setMetadata(voice, edge.format);
        if (settled) return;
        // msedge-tts interpolates this string into SSML verbatim, so escape user text first.
        const { audioStream } = client.toStream(escapeXml(text), { rate, pitch, volume });
        stream = audioStream;
        const chunks = [];
        let totalBytes = 0;
        let ended = false;

        stream.on('data', (chunk) => {
          if (settled) return;
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += bytes.length;
          if (totalBytes > MAX_EDGE_AUDIO_BYTES) {
            finish(new TTSError('EDGE_RESPONSE_TOO_LARGE', `Edge TTS response exceeded ${MAX_EDGE_AUDIO_BYTES} bytes`));
            try { stream.destroy(); } catch { /* ignore */ }
            return;
          }
          chunks.push(bytes);
        });
        stream.once('end', () => {
          ended = true;
          if (settled) return;
          const audio = Buffer.concat(chunks);
          if (!looksLikeMp3(audio)) {
            finish(new TTSError('EDGE_BAD_AUDIO', `Edge TTS returned ${audio.length} bytes that are not a recognisable MP3 stream`));
            return;
          }
          finish(null, audio);
        });
        stream.once('error', (error) => {
          if (settled) return;
          finish(error instanceof TTSError ? error : new TTSError('EDGE_STREAM_ERROR', `Edge TTS stream failed: ${error?.message || error}`, { cause: error }));
        });
        stream.once('close', () => {
          if (!ended && !settled) finish(new TTSError('EDGE_STREAM_CLOSED', 'Edge TTS stream closed before synthesis completed'));
        });
      } catch (error) {
        if (settled) return;
        finish(error instanceof TTSError ? error : new TTSError('EDGE_TTS_FAILED', `Edge TTS failed: ${error?.message || error}`, { cause: error }));
      }
    })();
  });
}

function defaultPowerShellPath() {
  if (process.env.LINGXI_POWERSHELL) return process.env.LINGXI_POWERSHELL;
  if (process.env.SystemRoot) {
    return path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }
  return 'powershell.exe';
}

/** Run speak-fallback.ps1, enforcing timeout/abort by terminating the PowerShell process. */
function runPowerShellFallback(args, { timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    if (isAborted(signal)) { reject(abortError()); return; }
    let child;
    try {
      child = spawn(defaultPowerShellPath(), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', FALLBACK_SCRIPT_PATH, ...args,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      reject(new TTSError('SAPI_SPAWN_FAILED', `Unable to start System.Speech fallback: ${error.message}`, { cause: error }));
      return;
    }
    let settled = false;
    let stoppingError = null;
    let stdout = '';
    let stderr = '';
    let timer = null;
    let hardTimer = null;

    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(hardTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error); else resolve(value);
    };
    const requestStop = (error) => {
      if (settled || stoppingError) return;
      stoppingError = error;
      try { child.kill(); } catch { /* already gone */ }
      // Guarantee a bounded rejection even if TerminateProcess is unusually slow.
      hardTimer = setTimeout(() => settle(stoppingError), 1500);
      hardTimer.unref?.();
    };
    const onAbort = () => requestStop(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => requestStop(new TTSError('SAPI_TIMEOUT', `System.Speech timed out after ${timeoutMs} ms`)), timeoutMs);
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    child.stdout.on('data', (chunk) => { stdout = `${stdout}${chunk}`.slice(-65536); });
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-65536); });
    child.once('error', (error) => {
      settle(new TTSError('SAPI_SPAWN_FAILED', `Unable to start System.Speech fallback: ${error.message}`, { cause: error }));
    });
    child.once('close', (code, sig) => {
      if (stoppingError) { settle(stoppingError); return; }
      if (code !== 0) {
        settle(new TTSError('SAPI_FAILED', `System.Speech failed (code ${String(code)}, signal ${String(sig)}): ${stderr.trim().slice(-1200) || 'no stderr output'}`));
        return;
      }
      settle(null, { stdout, stderr });
    });
  });
}

/** Synthesize with Windows System.Speech, returning the WAV bytes and the actually selected voice. */
async function synthesizeLocal(text, { voice, rate, volume, timeoutMs, signal }) {
  if (isAborted(signal)) throw abortError();
  const started = performance.now();
  let tempDir = null;
  try {
    tempDir = await mkdtemp(path.join(tmpdir(), 'lingxi-tts-'));
    const inputPath = path.join(tempDir, 'input.txt');
    const outputPath = path.join(tempDir, 'speech.wav');
    const metaPath = path.join(tempDir, 'meta.json');
    await writeFile(inputPath, text, 'utf8');
    await runPowerShellFallback([
      '-TextFile', inputPath, '-OutPath', outputPath, '-MetaPath', metaPath,
      '-Voice', voice, '-Rate', String(rate), '-Volume', String(volume),
    ], { timeoutMs, signal });

    let audio;
    let metaRaw;
    try {
      [audio, metaRaw] = await Promise.all([readFile(outputPath), readFile(metaPath, 'utf8')]);
    } catch (error) {
      throw new TTSError('SAPI_OUTPUT_MISSING', `System.Speech did not produce the expected WAV/metadata: ${error.message}`, { cause: error });
    }
    let meta;
    try { meta = JSON.parse(metaRaw.replace(/^\uFEFF/, '')); } catch (error) {
      throw new TTSError('SAPI_BAD_METADATA', 'System.Speech returned unreadable metadata', { cause: error });
    }
    let wav;
    try { wav = parseWav(audio); } catch (error) {
      throw new TTSError('SAPI_BAD_AUDIO', `System.Speech returned an invalid WAV: ${error.message}`, { cause: error });
    }
    if (!meta || meta.ok !== true || wav.dataSize < 320 || wav.durationMs <= 0) {
      throw new TTSError('SAPI_BAD_AUDIO', 'System.Speech returned an empty or malformed WAV');
    }
    return {
      audio,
      voice: typeof meta.voice === 'string' && meta.voice ? meta.voice : voice,
      format: 'wav',
      engine: 'system-speech',
      sampleRate: wav.sampleRate,
      ms: Math.round(performance.now() - started),
    };
  } finally {
    if (tempDir) {
      // The process has already exited (or been terminated) before cleanup runs.
      try { await rm(tempDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }); } catch { /* best effort cleanup */ }
    }
  }
}

/**
 * Synthesize Chinese (or other supported language) speech.
 *
 * @param {string} text plain text; SSML/XML is escaped, whitespace is normalized.
 * @param {object} [options]
 * @param {string} [options.voice='zh-CN-XiaoxiaoNeural'] Edge neural voice.
 * @param {number|string} [options.rate=0.93] Edge relative rate (0.5–2, "+10%", "slow", ...).
 * @param {string} [options.pitch='+0Hz'] Edge pitch ("+2Hz", "-1st", "high", ...).
 * @param {number|string} [options.volume=100] Edge volume (0–100 or "+10%").
 * @param {boolean} [options.offline=false] skip Edge and use System.Speech directly.
 * @param {boolean} [options.fallback=true] allow local fallback if Edge fails.
 * @param {number} [options.timeoutMs=9000] TOTAL Edge budget across all attempts.
 * @param {number} [options.retries=1] extra Edge attempts after the first failure (0..5).
 * @param {number} [options.retryDelayMs=250] base backoff; doubles per retry.
 * @param {string} [options.fallbackVoice='Microsoft Huihui Desktop'] preferred installed SAPI voice.
 * @param {number} [options.fallbackRate] SAPI rate -10..10; derived from `rate` by default.
 * @param {number} [options.fallbackVolume] SAPI volume 0..100; derived from `volume` by default.
 * @param {number} [options.fallbackTimeoutMs=30000] System.Speech process deadline.
 * @param {AbortSignal} [options.signal] cancels in-flight synthesis/fallback and skips fallback on abort.
 * @returns {Promise<{audio:Buffer, format:'mp3'|'wav', engine:'edge-tts'|'system-speech', voice:string,
 *   ms:number, attempts:number, fallbackUsed?:boolean, fallbackReason?:string}>}
 */
export async function synthesizeTTS(text, options = {}) {
  const started = performance.now();
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TTSError('TTS_INVALID_OPTIONS', 'options must be an object');
  }
  const signal = options.signal;
  if (isAborted(signal)) throw abortError();
  const cleanText = normalizeText(text);
  const offline = options.offline === true;
  const allowFallback = options.fallback !== false;
  let edgeError = null;
  let edgeAttempts = 0;

  if (!offline) {
    try {
      const voice = normalizeVoice(options.voice);
      const rate = normalizeRate(options.rate);
      const pitch = normalizePitch(options.pitch);
      const volume = normalizeVolume(options.volume);
      const timeoutMs = positiveNumberOption(options.timeoutMs, DEFAULT_EDGE_TIMEOUT_MS, 'timeoutMs');
      if (options.retries !== undefined && (!Number.isInteger(options.retries) || options.retries < 0 || options.retries > 5)) {
        throw new TTSError('TTS_INVALID_OPTIONS', 'retries must be an integer between 0 and 5');
      }
      const retries = options.retries ?? 1;
      const retryDelayMs = positiveNumberOption(options.retryDelayMs, 250, 'retryDelayMs', { min: 0, max: 5000 });
      const deadline = Date.now() + timeoutMs;
      const { value: audio, attempts } = await runWithRetries(
        ({ remainingMs, signal: operationSignal }) => synthesizeEdgeOnce(
          cleanText, { voice, rate, pitch, volume }, { timeoutMs: remainingMs, signal: operationSignal },
        ),
        { retries, retryDelayMs, deadline, signal, createAbortError: abortError },
      );
      edgeAttempts = attempts;
      return {
        audio,
        format: 'mp3',
        engine: 'edge-tts',
        voice,
        ms: Math.round(performance.now() - started),
        attempts,
      };
    } catch (error) {
      if (isAborted(signal) || error?.code === 'TTS_ABORTED') throw abortError();
      edgeError = error instanceof Error ? error : new Error(String(error));
      edgeAttempts = Number.isInteger(error?.attempts) ? error.attempts : 0;
      if (!allowFallback) {
        if (error instanceof TTSError) throw error;
        throw new TTSError('EDGE_TTS_FAILED', edgeError.message, { cause: edgeError });
      }
      // Otherwise continue below: a broken network must never leave the assistant mute.
    }
  }

  try {
    const fallbackVoice = normalizeFallbackVoice(options.fallbackVoice);
    const fallbackRate = normalizeSapiRate(options.fallbackRate, options.rate);
    const fallbackVolume = normalizeSapiVolume(options.fallbackVolume, options.volume);
    const fallbackTimeoutMs = positiveNumberOption(options.fallbackTimeoutMs, DEFAULT_FALLBACK_TIMEOUT_MS, 'fallbackTimeoutMs');
    const local = await synthesizeLocal(cleanText, {
      voice: fallbackVoice, rate: fallbackRate, volume: fallbackVolume,
      timeoutMs: fallbackTimeoutMs, signal,
    });
    const result = {
      audio: local.audio,
      format: 'wav',
      engine: 'system-speech',
      voice: local.voice,
      ms: Math.round(performance.now() - started),
      attempts: edgeAttempts,
      fallbackUsed: Boolean(edgeError),
    };
    if (edgeError) result.fallbackReason = edgeError.message;
    return result;
  } catch (error) {
    if (isAborted(signal) || error?.code === 'TTS_ABORTED') throw abortError();
    if (error instanceof TTSError && error.code.startsWith('TTS_')) throw error;
    const edgeMessage = edgeError ? edgeError.message : 'skipped (offline mode)';
    const localMessage = error instanceof Error ? error.message : String(error);
    const combined = new TTSError(
      'TTS_FAILED',
      `Speech synthesis failed. Edge TTS: ${edgeMessage}. Local System.Speech: ${localMessage}`,
      { cause: error },
    );
    combined.edgeError = edgeError;
    combined.localError = error;
    throw combined;
  }
}

/** Short alias intended for the Electron main process. */
export { synthesizeTTS as synthesize };
export default synthesizeTTS;
