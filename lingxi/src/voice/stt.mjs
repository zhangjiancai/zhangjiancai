/**
 * 灵犀 / Lingxi — persistent local STT client.
 *
 * Electron main process usage:
 *   import { getSTT } from './voice/stt.mjs'
 *   const stt = getSTT()                       // lazy; warm it early with await stt.start()
 *   const result = await stt.transcribe(pcm16Buffer, { sampleRate: 16000, language: 'auto' })
 *   result.text                                 // e.g. "今天天气怎么样"
 *   await stt.close()                           // or closeSTT() for the shared instance
 *
 * `pcm16` is raw little-endian signed 16-bit mono PCM, base64-encoded only at the worker
 * boundary. Convenience helpers transcribeWav() and transcribeBase64() accept WAV bytes
 * and an already-encoded PCM16 string respectively. The child is plain Node, so it can be
 * spawned from Electron without loading native addons into Electron's renderer/main ABI.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPcm16 } from './wav.mjs';

const WORKER_PATH = fileURLToPath(new URL('./stt-worker.mjs', import.meta.url));
const PROJECT_ROOT = path.resolve(path.dirname(WORKER_PATH), '..', '..');

/** Error raised by the STT client/worker. `code` is stable for programmatic handling. */
export class STTError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'STTError';
    this.code = code;
  }
}

/** Locate a plain `node.exe` even when the caller itself runs inside Electron. */
export function resolveNodeExecutable(explicit) {
  if (explicit) return explicit;
  if (process.env.LINGXI_NODE_PATH) return process.env.LINGXI_NODE_PATH;
  if (!process.versions.electron) return process.execPath;
  const candidates = [
    process.env.NODE_EXE,
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'nodejs', 'node.exe') : null,
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'nodejs', 'node.exe') : null,
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'node';
}

function toBufferPcm(input) {
  let buffer;
  if (Buffer.isBuffer(input)) buffer = input;
  else if (input instanceof ArrayBuffer) buffer = Buffer.from(input);
  else if (ArrayBuffer.isView(input)) buffer = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  else throw new STTError('INVALID_AUDIO', 'pcm16 must be a Buffer, typed array or ArrayBuffer');
  if (buffer.length === 0) throw new STTError('INVALID_AUDIO', 'PCM16 audio is empty');
  if (buffer.length % 2 !== 0) throw new STTError('INVALID_AUDIO', 'PCM16 byte length must be even');
  return buffer;
}

function abortError() {
  const error = new STTError('STT_ABORTED', 'Speech recognition request was aborted');
  error.name = 'AbortError';
  return error;
}

export class STTClient {
  /**
   * @param {object} [options]
   * @param {string} [options.nodePath] plain Node executable (defaults to system node when in Electron)
   * @param {string} [options.workerPath]
   * @param {object} [options.env] extra environment passed to the worker
   * @param {number} [options.startupTimeoutMs=45000]
   * @param {number} [options.requestTimeoutMs=60000]
   * @param {number} [options.idleTimeoutMs=300000] unload after this much idle time; 0 keeps warm
   */
  constructor(options = {}) {
    this.nodePath = resolveNodeExecutable(options.nodePath);
    this.workerPath = options.workerPath ?? WORKER_PATH;
    this.cwd = options.cwd ?? PROJECT_ROOT;
    this.env = options.env ?? {};
    this.startupTimeoutMs = options.startupTimeoutMs ?? 45000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60000;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 300000;
    this._child = null;
    this._stdoutRl = null;
    this._readyInfo = null;
    this._startPromise = null;
    this._startResolve = null;
    this._startReject = null;
    this._startTimer = null;
    this._pending = new Map();
    this._nextId = 1;
    this._stderrTail = '';
    this._idleTimer = null;
    this._closingPromise = null;
    this._state = 'stopped';
    this.lastError = null;
  }

  get state() { return this._state; }
  get pid() { return this._child?.pid ?? null; }
  get readyInfo() { return this._readyInfo; }

  /** Load the model (if necessary) and resolve with the worker's ready message. */
  async start() {
    // Let an in-flight graceful shutdown finish so its exit handler cannot clear a fresh worker's state.
    if (this._closingPromise) {
      try { await this._closingPromise; } catch { /* close never rejects */ }
    }
    if (this._state === 'ready' && this._child && this._child.exitCode === null) return Promise.resolve(this._readyInfo);
    if (this._startPromise) return this._startPromise;
    this._clearIdle();
    this._state = 'starting';
    this._readyInfo = null;
    this._stderrTail = '';
    let child;
    try {
      child = spawn(this.nodePath, [this.workerPath], {
        cwd: this.cwd,
        env: { ...process.env, ...this.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this._state = 'stopped';
      return Promise.reject(new STTError('STT_SPAWN_FAILED', `Unable to start STT worker: ${error.message}`, { cause: error }));
    }
    this._child = child;
    const promise = new Promise((resolve, reject) => {
      this._startResolve = resolve;
      this._startReject = reject;
    });
    this._startPromise = promise;
    this._startTimer = setTimeout(() => {
      const error = new STTError('STT_START_TIMEOUT', `STT worker did not become ready within ${this.startupTimeoutMs} ms${this._diagnosticsSuffix()}`);
      this._failStartup(error, true);
    }, this.startupTimeoutMs);
    this._startTimer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    // Killing a worker (timeout, abort, close) can make a pending pipe write fail
    // asynchronously with EPIPE/EOF. Those are expected during teardown; the exit
    // handler owns rejecting pending requests, while these listeners keep Node from
    // treating the stream error as an uncaught exception.
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => {});
    child.stderr.on('error', () => {});
    this._stdoutRl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this._stdoutRl.on('line', (line) => this._onLine(child, line));
    child.stderr.on('data', (chunk) => {
      if (this._child !== child) return;
      this._stderrTail = `${this._stderrTail}${chunk}`.slice(-8192);
    });
    child.on('error', (error) => this._onChildError(child, error));
    child.on('exit', (code, signal) => this._onExit(child, code, signal));
    return promise;
  }

  _diagnosticsSuffix() {
    const tail = this._stderrTail.trim();
    return tail ? `\n--- worker stderr ---\n${tail.slice(-4000)}` : '';
  }

  _retireChild(child) {
    if (this._child === child) {
      this._clearIdle();
      this._child = null;
      this._stdoutRl?.close();
      this._stdoutRl = null;
    }
    if (child && child.exitCode === null) {
      try { child.kill(); } catch { /* already gone */ }
    }
  }

  _failStartup(error, killChild = false) {
    if (this._state !== 'starting' && !this._startPromise) return;
    if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
    this.lastError = error;
    this._state = 'stopped';
    this._readyInfo = null;
    const reject = this._startReject;
    this._startResolve = null;
    this._startReject = null;
    this._startPromise = null;
    if (killChild && this._child) this._retireChild(this._child);
    this._rejectAllPending(error);
    if (reject) reject(error);
  }

  _onChildError(child, error) {
    if (this._child !== child) return;
    const wrapped = new STTError('STT_SPAWN_FAILED', `STT worker process error (${this.nodePath}): ${error.message}${this._diagnosticsSuffix()}`, { cause: error });
    this.lastError = wrapped;
    const wasStarting = this._state === 'starting';
    this._retireChild(child);
    this._state = 'stopped';
    this._readyInfo = null;
    if (wasStarting) this._failStartup(wrapped, false);
    else this._rejectAllPending(wrapped);
  }

  _onExit(child, code, signal) {
    if (this._child !== child) return;
    const wasStarting = this._state === 'starting';
    const wasClosing = this._state === 'closing';
    this._retireChild(child);
    this._state = 'stopped';
    this._readyInfo = null;
    if (wasClosing) return;
    const error = new STTError(
      'STT_WORKER_EXITED',
      `STT worker exited unexpectedly (code ${String(code)}, signal ${String(signal)})${this._diagnosticsSuffix()}`,
    );
    this.lastError = error;
    if (wasStarting) this._failStartup(error, false);
    else this._rejectAllPending(error);
  }

  _rejectAllPending(error) {
    const pending = [...this._pending.values()];
    this._pending.clear();
    for (const entry of pending) {
      clearTimeout(entry.timer);
      entry.detach?.();
      entry.reject(error);
    }
  }

  _remoteError(message) {
    return new STTError(message.code || 'STT_ERROR', message.message || 'Speech recognition failed');
  }

  _onLine(child, line) {
    if (this._child !== child) return;
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch {
      this._stderrTail = `${this._stderrTail}\n[non-JSON stdout] ${line}`.slice(-8192);
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'ready') {
      if (this._state !== 'starting') return;
      if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
      this._readyInfo = message;
      this._state = 'ready';
      const resolve = this._startResolve;
      this._startResolve = null;
      this._startReject = null;
      this._startPromise = null;
      if (resolve) resolve(message);
      this._armIdle();
      return;
    }
    if (message.type === 'result' || message.type === 'pong' || (message.type === 'error' && message.id !== null && message.id !== undefined)) {
      const entry = this._pending.get(message.id);
      if (!entry) return; // late answer after timeout/abort; safely drop
      this._finishPending(message.id, entry);
      if (message.type !== 'error') entry.resolve(message);
      else entry.reject(this._remoteError(message));
      this._armIdle();
      return;
    }
    if (message.type === 'error' && (message.fatal || this._state === 'starting')) {
      const error = this._remoteError(message);
      this.lastError = error;
      if (this._state === 'starting') this._failStartup(error, true);
      return;
    }
    // Unsolicited pong/bye/errors are intentionally ignored by request/response callers.
  }

  _finishPending(id, entry) {
    this._pending.delete(id);
    clearTimeout(entry.timer);
    entry.detach?.();
  }

  _armIdle() {
    if (!(this.idleTimeoutMs > 0)) return;
    this._clearIdle();
    if (this._state !== 'ready' || this._pending.size > 0) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._state === 'ready' && this._pending.size === 0) void this.close().catch(() => {});
    }, this.idleTimeoutMs);
    this._idleTimer.unref?.();
  }

  _clearIdle() {
    if (this._idleTimer) { clearTimeout(this._idleTimer); this._idleTimer = null; }
  }

  async _waitForReady(signal) {
    if (!signal) { await this.start(); return; }
    if (signal.aborted) throw abortError();
    await new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(abortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      // Keep rejection handlers attached even if abort wins, so a later startup failure is never unhandled.
      this.start().then(() => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  }

  async _request(message, options = {}) {
    const signal = options.signal;
    if (signal?.aborted) throw abortError();
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new STTError('INVALID_REQUEST', 'timeoutMs must be a positive number');
    await this._waitForReady(signal);
    if (signal?.aborted) throw abortError();
    const child = this._child;
    if (this._state !== 'ready' || !child) throw new STTError('STT_NOT_READY', 'STT worker is not ready');
    this._clearIdle();
    const id = String(this._nextId++);
    const payload = { ...message, id };
    return await new Promise((resolve, reject) => {
      let finished = false;
      const entry = { resolve, reject, timer: null, detach: null };
      entry.timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        this._finishPending(id, entry);
        const error = new STTError('STT_TIMEOUT', `Speech recognition timed out after ${timeoutMs} ms`);
        this.lastError = error;
        reject(error);
        // A synchronous native decode that hung would otherwise poison every later request.
        if (this._child === child) {
          this._retireChild(child);
          this._state = 'stopped';
          this._readyInfo = null;
          this._rejectAllPending(error);
        }
      }, timeoutMs);
      const onAbort = () => {
        if (finished) return;
        finished = true;
        this._finishPending(id, entry);
        reject(abortError());
        this._armIdle();
      };
      entry.detach = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      this._pending.set(id, entry);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8', (error) => {
          if (!error || finished) return;
          finished = true;
          this._finishPending(id, entry);
          reject(new STTError('STT_WRITE_FAILED', `Could not send request to STT worker: ${error.message}`, { cause: error }));
          this._armIdle();
        });
      } catch (error) {
        finished = true;
        this._finishPending(id, entry);
        reject(new STTError('STT_WRITE_FAILED', `Could not send request to STT worker: ${error.message}`, { cause: error }));
        this._armIdle();
      }
    });
  }

  /**
   * Transcribe raw PCM16 little-endian mono audio.
   * @param {Buffer|Uint8Array|ArrayBuffer} pcm16
   * @param {{sampleRate?: number, language?: string, vad?: boolean, timeoutMs?: number, signal?: AbortSignal}} [options]
   * @returns {Promise<{id:string, type:'result', text:string, ms:number, audioMs:number,
   *   vadUsed:boolean, fallbackUsed:boolean, segments:number, language:string}>}
   */
  async transcribe(pcm16, options = {}) {
    const pcm = toBufferPcm(pcm16);
    const body = { type: 'transcribe', pcm16base64: pcm.toString('base64') };
    if (options.sampleRate !== undefined) body.sampleRate = options.sampleRate;
    if (options.language !== undefined) body.language = options.language;
    if (options.vad !== undefined) body.vad = options.vad;
    return await this._request(body, options);
  }

  /** Send an already-base64-encoded PCM16 string (the worker accepts exactly the same contract). */
  async transcribeBase64(pcm16base64, options = {}) {
    if (typeof pcm16base64 !== 'string') throw new STTError('INVALID_AUDIO', 'pcm16base64 must be a string');
    const body = { type: 'transcribe', pcm16base64 };
    if (options.sampleRate !== undefined) body.sampleRate = options.sampleRate;
    if (options.language !== undefined) body.language = options.language;
    if (options.vad !== undefined) body.vad = options.vad;
    return await this._request(body, options);
  }

  /** Extract PCM from a 16 kHz PCM16 WAV file/buffer and transcribe it. */
  async transcribeWav(wav, options = {}) {
    let extracted;
    try {
      extracted = extractPcm16(wav, { requireSampleRate: 16000, requireMono: true });
    } catch (error) {
      throw new STTError('INVALID_WAV', error.message, { cause: error });
    }
    return await this.transcribe(extracted.pcm, { ...options, sampleRate: 16000 });
  }

  /** Ping the worker (loads the model if needed). */
  async ping(options = {}) {
    return await this._request({ type: 'ping' }, options);
  }

  /** Gracefully stop the worker; the next start()/transcribe() reloads a fresh one. */
  async close() {
    if (this._closingPromise) return await this._closingPromise;
    this._clearIdle();
    const child = this._child;
    if (!child || this._state === 'stopped') {
      this._state = 'stopped';
      this._child = null;
      this._readyInfo = null;
      if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
      const reject = this._startReject;
      this._startResolve = null; this._startReject = null; this._startPromise = null;
      reject?.(new STTError('STT_CLOSED', 'STT client was closed'));
      this._rejectAllPending(new STTError('STT_CLOSED', 'STT client was closed'));
      return;
    }
    this._state = 'closing';
    this._readyInfo = null;
    const closing = new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        clearTimeout(hardTimer);
        if (this._child === child) { this._child = null; }
        if (this._stdoutRl && child.stdout.destroyed) { this._stdoutRl.close(); this._stdoutRl = null; }
        this._state = 'stopped';
        this._readyInfo = null;
        // Closing while the model is still loading must also settle any start() caller.
        if (this._startReject) {
          if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
          const rejectStart = this._startReject;
          this._startResolve = null;
          this._startReject = null;
          this._startPromise = null;
          rejectStart(new STTError('STT_CLOSED', 'STT client was closed'));
        }
        this._rejectAllPending(new STTError('STT_CLOSED', 'STT client was closed'));
        resolve();
      };
      // stdin EOF exits the worker naturally; kill if a synchronous decode or model load delays it.
      const killTimer = setTimeout(() => {
        if (child.exitCode === null) { try { child.kill(); } catch { /* gone */ } }
      }, 1200);
      const hardTimer = setTimeout(finish, 3000);
      killTimer.unref?.();
      hardTimer.unref?.();
      child.once('exit', finish);
      try { child.stdin.end(); } catch { try { child.kill(); } catch { /* gone */ } }
    });
    this._closingPromise = closing;
    try { await closing; } finally { this._closingPromise = null; }
  }
}

let sharedClient = null;

/** Get (creating on first use) the process-wide warm STT client. */
export function getSTT(options = {}) {
  if (!sharedClient) sharedClient = new STTClient(options);
  return sharedClient;
}

/** Preload the model for the shared client; resolves with ready metadata. */
export async function warmupSTT(options = {}) {
  return await getSTT(options).start();
}

/** Convenience: transcribe raw PCM16 using the shared client. */
export async function transcribe(pcm16, options = {}) {
  return await getSTT().transcribe(pcm16, options);
}

/** Convenience: transcribe a base64 PCM16 payload using the shared client. */
export async function transcribeBase64(pcm16base64, options = {}) {
  return await getSTT().transcribeBase64(pcm16base64, options);
}

/** Convenience: transcribe 16 kHz mono PCM16 WAV using the shared client. */
export async function transcribeWav(wav, options = {}) {
  return await getSTT().transcribeWav(wav, options);
}

/** Release the shared client (idempotent). */
export async function closeSTT() {
  const client = sharedClient;
  sharedClient = null;
  if (client) await client.close();
}

export function getSTTStatus() {
  if (!sharedClient) return { state: 'stopped', pid: null, readyInfo: null };
  return { state: sharedClient.state, pid: sharedClient.pid, readyInfo: sharedClient.readyInfo };
}

export { WORKER_PATH as STT_WORKER_PATH, PROJECT_ROOT as LINGXI_ROOT };
