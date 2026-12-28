// Siri 2.4 · calibration microphone recorder (classic script, no build step).
// Captures mono 16 kHz PCM16 for the wake-word calibration wizard. Real recording uses
// getUserMedia + AudioContext({sampleRate:16000}) + a 4096-sample ScriptProcessor;
// MockMicRecorder is used only in .preview / MOCK_MODE and never touches a real device.
(() => {
  'use strict'

  const TARGET_RATE = 16000
  const SCRIPT_BUFFER = 4096

  class RecordingError extends Error {
    constructor(code, message) {
      super(message)
      this.name = 'RecordingError'
      this.code = code
    }
  }

  class RecordingCancelledError extends Error {
    constructor(message = '录音已取消。') {
      super(message || '录音已取消。')
      this.name = 'AbortError'
      this.code = 'RECORDING_CANCELLED'
    }
  }

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)

  /** Float32 samples → little-endian signed PCM16 ArrayBuffer. */
  function floatToPcm16(samples) {
    const out = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      const s = clamp(samples[i], -1, 1)
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    }
    return out.buffer
  }

  function resampleLinear(input, fromRate, toRate = TARGET_RATE) {
    if (Math.abs(fromRate - toRate) < 1 || !input.length) return input
    const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate))
    const out = new Float32Array(outLen)
    const step = fromRate / toRate
    for (let i = 0; i < outLen; i++) {
      const pos = i * step
      const i0 = Math.min(input.length - 1, Math.floor(pos))
      const i1 = Math.min(input.length - 1, i0 + 1)
      const f = pos - Math.floor(pos)
      out[i] = input[i0] + (input[i1] - input[i0]) * f
    }
    return out
  }

  function friendlyMicError(error) {
    const name = String((error && error.name) || '')
    if (/NotAllowed|Permission|Security/i.test(name)) return '还没有拿到麦克风的许可。请在系统隐私设置里允许 Siri 使用麦克风，然后再试一次。'
    if (/NotFound|DevicesNotFound|Overconstrained/i.test(name)) return '没有找到可用的麦克风，检查一下设备连接后再试一次好吗？'
    if (/NotReadable|TrackStart|Abort/i.test(name)) return '麦克风好像正被别的程序占用着，稍等一下再试一次好吗？'
    return `刚才没能打开麦克风${error && error.message ? '（' + String(error.message).slice(0, 80) + '）' : ''}，再试一次好吗？`
  }

  function mergeChunks(chunks) {
    let total = 0
    for (const chunk of chunks) total += chunk.length
    const merged = new Float32Array(total)
    let offset = 0
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.length }
    return merged
  }

  /**
   * Real microphone recorder.
   * Usage:
   *   const rec = new MicRecorder()
   *   const promise = rec.start({ maxMs: 14000, onProgress })
   *   rec.stop()     // finish early with captured audio
   *   rec.cancel()   // abort & reject with RecordingCancelledError
   *   const { pcm, sampleRate, durationMs } = await promise
   * Only one recording can be active; start() cancels a prior one.
   */
  class MicRecorder {
    constructor() {
      this._active = null
      this._generation = 0
    }

    get recording() { return !!this._active }

    start({ maxMs = 14000, onProgress = () => {} } = {}) {
      if (this._active) this.cancel('已开始新的录音。')
      const limit = Math.max(500, Math.min(20000, Math.round(Number(maxMs) || 14000)))
      const session = {
        id: ++this._generation,
        maxMs: limit,
        onProgress: typeof onProgress === 'function' ? onProgress : () => {},
        chunks: [],
        startedAt: 0,
        timer: 0,
        settled: false,
        stopRequested: false,
        captureReady: false,
        stream: null, ctx: null, source: null, proc: null, zero: null,
        listeners: [],
        level: 0, maxLevel: 0,
        inRate: TARGET_RATE,
        resolve: null, reject: null,
      }
      this._active = session
      return new Promise((resolve, reject) => {
        session.resolve = resolve
        session.reject = reject
        this._setup(session).catch((error) => {
          if (this._active !== session || session.settled) return
          this._abort(session, error)
        })
      })
    }

    async _setup(session) {
      const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
      if (!md || typeof md.getUserMedia !== 'function') {
        throw new RecordingError('MIC_UNAVAILABLE', '这台电脑暂时无法使用麦克风。')
      }
      let stream
      try {
        stream = await md.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        })
      } catch (error) {
        throw new RecordingError('MIC_UNAVAILABLE', friendlyMicError(error))
      }
      session.stream = stream
      if (this._active !== session || session.settled) {
        try { stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ }
        return
      }
      let ctx
      try {
        const AC = window.AudioContext || window.webkitAudioContext
        if (!AC) throw new Error('AudioContext unavailable')
        try { ctx = new AC({ sampleRate: TARGET_RATE, latencyHint: 'interactive' }) } catch { ctx = new AC() }
      } catch {
        throw new RecordingError('MIC_CONTEXT', '没能启动录音所需的音频环境，请稍后再试。')
      }
      session.ctx = ctx
      if (ctx.state === 'suspended') { try { await ctx.resume() } catch { /* ignore */ } }
      if (this._active !== session || session.settled) return
      const source = ctx.createMediaStreamSource(stream)
      const proc = ctx.createScriptProcessor(SCRIPT_BUFFER, 1, 1)
      const zero = ctx.createGain()
      zero.gain.value = 0
      session.source = source
      session.proc = proc
      session.zero = zero
      session.inRate = Number(ctx.sampleRate) || TARGET_RATE
      proc.onaudioprocess = (event) => {
        if (this._active !== session || session.settled) return
        const input = event.inputBuffer.getChannelData(0)
        const copy = new Float32Array(input.length)
        copy.set(input)
        session.chunks.push(copy)
        let sum = 0
        for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i]
        const rms = Math.sqrt(sum / Math.max(1, copy.length))
        const level = clamp(Math.pow(Math.max(0, rms) * 8, 0.65), 0, 1)
        session.level = session.level * 0.5 + level * 0.5
        if (session.level > session.maxLevel) session.maxLevel = session.level
      }
      source.connect(proc)
      proc.connect(zero)
      zero.connect(ctx.destination)

      const cancelOnHidden = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          this.cancel('窗口切到了后台，这次录音已取消，请回到 Siri 再读一次。')
        }
      }
      const cancelOnPageHide = () => this.cancel('页面已离开，这次录音已取消。')
      const cancelOnUnload = () => this.cancel('页面正在关闭，这次录音已取消。')
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', cancelOnHidden)
        session.listeners.push(['doc', 'visibilitychange', cancelOnHidden])
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('pagehide', cancelOnPageHide)
        window.addEventListener('beforeunload', cancelOnUnload)
        session.listeners.push(['win', 'pagehide', cancelOnPageHide], ['win', 'beforeunload', cancelOnUnload])
      }
      session.startedAt = performance.now()
      session.captureReady = true
      session.timer = setInterval(() => this._tick(session), 80)
      this._tick(session)
      if (session.stopRequested) this._finish(session)
    }

    _tick(session) {
      if (session.settled || session !== this._active) return
      const elapsed = performance.now() - session.startedAt
      const fraction = clamp(elapsed / session.maxMs, 0, 1)
      try {
        session.onProgress({
          elapsedMs: Math.min(session.maxMs, Math.round(elapsed)),
          remainingMs: Math.max(0, Math.round(session.maxMs - elapsed)),
          durationMs: session.maxMs,
          fraction,
          level: clamp(session.level, 0, 1),
          maxLevel: clamp(session.maxLevel, 0, 1),
        })
      } catch { /* UI callback must not break recording */ }
      if (elapsed >= session.maxMs || session.stopRequested) this._finish(session)
    }

    _removeListeners(session) {
      if (typeof document !== 'undefined') {
        for (const [where, name, fn] of session.listeners) if (where === 'doc') document.removeEventListener(name, fn)
      }
      if (typeof window !== 'undefined') {
        for (const [where, name, fn] of session.listeners) if (where === 'win') window.removeEventListener(name, fn)
      }
      session.listeners = []
    }

    _cleanup(session) {
      if (session.timer) { clearInterval(session.timer); session.timer = 0 }
      this._removeListeners(session)
      try { if (session.proc) { session.proc.onaudioprocess = null; session.proc.disconnect() } } catch { /* ignore */ }
      try { session.source && session.source.disconnect() } catch { /* ignore */ }
      try { session.zero && session.zero.disconnect() } catch { /* ignore */ }
      try { session.stream && session.stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ }
      try { if (session.ctx && session.ctx.state !== 'closed') session.ctx.close().catch(() => {}) } catch { /* ignore */ }
      session.proc = null
      session.source = null
      session.zero = null
      session.stream = null
      session.ctx = null
    }

    _finish(session) {
      if (session.settled || !session.captureReady) { if (!session.captureReady) session.stopRequested = true; return }
      session.settled = true
      const wallMs = Math.round(performance.now() - session.startedAt)
      this._cleanup(session)
      if (this._active === session) this._active = null
      try {
        const merged = mergeChunks(session.chunks)
        const samples16 = resampleLinear(merged, Number(session.inRate) || TARGET_RATE, TARGET_RATE)
        const pcm = floatToPcm16(samples16)
        session.resolve({
          pcm,
          sampleRate: TARGET_RATE,
          durationMs: Math.round((samples16.length / TARGET_RATE) * 1000),
          wallMs,
          samples: samples16.length,
          level: clamp(session.maxLevel, 0, 1),
        })
      } catch (error) {
        session.reject(new RecordingError('RECORDING_FAILED', `录音整理失败：${String(error && error.message || error)}`))
      }
    }

    _abort(session, error) {
      if (session.settled) return
      session.settled = true
      this._cleanup(session)
      if (this._active === session) this._active = null
      const wrapped = error instanceof RecordingCancelledError || error instanceof RecordingError
        ? error
        : new RecordingError('RECORDING_FAILED', `录音没能开始：${String(error && error.message || error)}`)
      session.reject(wrapped)
    }

    /** Finish early and resolve with everything captured so far. */
    stop() {
      const session = this._active
      if (!session) return
      session.stopRequested = true
      if (session.captureReady) this._finish(session)
    }

    /** Abort, clean up all resources and reject the start() promise. */
    cancel(reason = '录音已取消。') {
      const session = this._active
      if (!session) return
      this._abort(session, new RecordingCancelledError(reason))
    }
  }

  /**
   * Preview-only fake recorder: never calls getUserMedia. It runs a compressed
   * real-time timeline so the full wizard (progress, early stop, analyzing, result)
   * can be exercised quickly in mock/preview tests.
   */
  class MockMicRecorder {
    constructor() {
      this._active = null
      this._generation = 0
    }

    get recording() { return !!this._active }

    start({ maxMs = 14000, onProgress = () => {} } = {}) {
      if (this._active) this.cancel('已开始新的录音。')
      const virtualMs = Math.max(500, Math.round(Number(maxMs) || 14000))
      const realMs = Math.max(480, Math.min(950, Math.round(virtualMs / 14)))
      const session = {
        id: ++this._generation, virtualMs, realMs,
        onProgress: typeof onProgress === 'function' ? onProgress : () => {},
        startedAt: performance.now(), timer: 0, settled: false, stopRequested: false,
        resolve: null, reject: null,
      }
      this._active = session
      const tick = () => {
        if (session.settled) return
        const realElapsed = performance.now() - session.startedAt
        const fraction = clamp(realElapsed / session.realMs, 0, 1)
        const virtualElapsed = Math.round(fraction * session.virtualMs)
        const wave = 0.26 + 0.5 * Math.abs(Math.sin(realElapsed / 160 + 0.7)) * (0.78 + 0.22 * Math.sin(realElapsed / 74))
        try {
          session.onProgress({
            elapsedMs: virtualElapsed, remainingMs: Math.max(0, session.virtualMs - virtualElapsed),
            durationMs: session.virtualMs, fraction, level: clamp(wave, 0, 1), maxLevel: 0.8,
          })
        } catch { /* ignore */ }
        if (fraction >= 1) this._finish(session)
      }
      return new Promise((resolve, reject) => {
        session.resolve = resolve
        session.reject = reject
        session.timer = setInterval(tick, 45)
        tick()
      })
    }

    _finish(session) {
      if (session.settled) return
      session.settled = true
      if (session.timer) { clearInterval(session.timer); session.timer = 0 }
      if (this._active === session) this._active = null
      const realElapsed = performance.now() - session.startedAt
      const fraction = clamp(realElapsed / session.realMs, 0, 1)
      const durationMs = Math.max(300, Math.round(fraction * session.virtualMs))
      const samples = Math.round((durationMs / 1000) * TARGET_RATE)
      const floats = new Float32Array(samples)
      for (let i = 0; i < samples; i++) floats[i] = 0.04 * Math.sin((2 * Math.PI * 220 * i) / TARGET_RATE)
      session.resolve({ pcm: floatToPcm16(floats), sampleRate: TARGET_RATE, durationMs, wallMs: Math.round(realElapsed), samples, level: 0.72, simulated: true })
    }

    stop() {
      const session = this._active
      if (!session) return
      session.stopRequested = true
      this._finish(session)
    }

    cancel(reason = '录音已取消。') {
      const session = this._active
      if (!session) return
      if (session.settled) return
      session.settled = true
      if (session.timer) { clearInterval(session.timer); session.timer = 0 }
      if (this._active === session) this._active = null
      session.reject(new RecordingCancelledError(reason))
    }
  }

  const api = { MicRecorder, MockMicRecorder, RecordingError, RecordingCancelledError, floatToPcm16, resampleLinear }
  if (typeof window !== 'undefined') window.SiriMicRecorder = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
