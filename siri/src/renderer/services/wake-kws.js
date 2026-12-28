// Siri 2.3 · Acoustic wake-word detector (sherpa-onnx KeywordSpotter via main IPC).
// Classic script, no build step. Captures the microphone locally at 16 kHz, converts
// AudioWorklet frames to PCM16 and feeds the dedicated local KWS worker serially via
// bridge.call('wakeStart' / 'wakeFeed'). Detection is purely acoustic; the SenseVoice
// transcript never decides whether the wake word was spoken.
(() => {
  'use strict'

  const TARGET_RATE = 16000
  const CAPTURE_FRAME = 2048 // pcm-worklet.js batches ~128 ms of 16 kHz audio
  const DEFAULT_MODEL = 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20'
  const DEFAULT_ENGINE = 'sherpa-onnx-kws'

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  const errorMessage = (error) => String((error && error.message) || error || '声学唤醒暂时不可用。')

  /** Float32 samples in [-1, 1] → little-endian signed PCM16 ArrayBuffer. */
  function floatToPcm16(samples) {
    const out = new Int16Array(samples.length)
    for (let i = 0; i < samples.length; i++) {
      const s = clamp(samples[i], -1, 1)
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    }
    return out.buffer
  }

  /** Linear resampler only used if an AudioContext ignored the requested 16 kHz rate. */
  function resampleTo16k(samples, inRate) {
    if (Math.abs(inRate - TARGET_RATE) < 1) return samples
    const outLen = Math.max(1, Math.round((samples.length * TARGET_RATE) / inRate))
    const out = new Float32Array(outLen)
    const step = inRate / TARGET_RATE
    for (let i = 0; i < outLen; i++) {
      const pos = i * step
      const i0 = Math.min(samples.length - 1, Math.floor(pos))
      const i1 = Math.min(samples.length - 1, i0 + 1)
      const f = pos - Math.floor(pos)
      out[i] = samples[i0] + (samples[i1] - samples[i0]) * f
    }
    return out
  }

  class AcousticWakeDetector {
    /**
     * @param {object} [options]
     * @param {object} [options.bridge] window.siri-like object with call(type,payload)
     * @param {(payload?: any) => Promise<any>} [options.wakeStart] explicit IPC wrapper (tests)
     * @param {(payload: {pcm: ArrayBuffer, sampleRate: number}) => Promise<any>} [options.wakeFeed]
     * @param {(evt: object) => void} [options.onWake]
     * @param {(error: Error) => void} [options.onError] fatal error → app falls back to legacy ASR
     * @param {(state: string) => void} [options.onState]
     * @param {object} [options.config] only maxQueueFrames / maxConsecutiveFeedFailures are used
     * @param {Function} [options.captureFactory] test injection returning a fake capture
     */
    constructor({ bridge = null, wakeStart = null, wakeFeed = null, onWake = () => {}, onError = () => {}, onState = () => {}, config = {}, captureFactory = null } = {}) {
      const api = bridge || (typeof window !== 'undefined' ? window.siri : null)
      if (typeof wakeStart !== 'function' || typeof wakeFeed !== 'function') {
        if (!api || typeof api.call !== 'function') {
          throw new Error('声学唤醒需要主进程桥接（wakeStart / wakeFeed）。')
        }
        if (typeof wakeStart !== 'function') wakeStart = () => api.call('wakeStart', null)
        if (typeof wakeFeed !== 'function') wakeFeed = (payload) => api.call('wakeFeed', payload)
      }
      this._wakeStart = wakeStart
      this._wakeFeed = wakeFeed
      this.onWake = typeof onWake === 'function' ? onWake : () => {}
      this.onError = typeof onError === 'function' ? onError : () => {}
      this.onState = typeof onState === 'function' ? onState : () => {}
      this.captureFactory = typeof captureFactory === 'function' ? captureFactory : null

      this.config = { maxQueueFrames: 4, maxConsecutiveFeedFailures: 2 }
      this.setConfig(config || {})

      this.enabled = false
      this.suppressed = true
      this.state = 'off'
      this.engine = DEFAULT_ENGINE
      this.model = DEFAULT_MODEL
      this.threshold = 0.2
      this.keywordsCount = 18
      this.chunkMs = 80
      this.useWorklet = false
      this.variantSet = ''
      this.profileUpdatedAt = ''
      this.profileThreshold = null
      this.personalActive = false
      this.personalSamples = 0
      this.personalGateThreshold = null
      this.personalCandidateThreshold = null

      this.capture = null
      this.captureOpenedAt = 0
      this.inRate = TARGET_RATE
      this.framesSeen = 0
      this.lastRms = 0
      this.lastFrameAt = 0
      // Siri 2.6 diagnostics: suppression now releases the mic and every resume
      // acquires a brand-new capture instead of reusing a possibly dead stream.
      this.captureOpenedCount = 0
      this.captureReleasedCount = 0

      this.wakeCount = 0
      this.lastKeyword = ''
      this.lastTranscript = ''
      this.lastError = ''
      this.lastKeywordAt = 0
      this.lastDetection = null
      this.lastFeedMs = 0
      this.lastFeedAt = 0
      this.lastStartAt = 0
      this._wakeStartCount = 0
      this._wakeFeedCount = 0

      // Bounded local queue: one wakeFeed in flight + up to maxQueueFrames waiting.
      this.queue = []
      this._draining = false
      this._inFlight = 0
      this._peakQueue = 0
      this.droppedFrames = 0
      this._feedFailures = 0

      this._epoch = 0
      this._streamReady = false
      this._holding = false // true after detection; stays paused until app suppresses then releases
      this._startPromise = null
    }

    get queued() { return this.queue.length }
    get active() { return !!this.capture }
    get feeding() { return this._accepting() }
    getState() { return this.state }

    _setState(next) {
      if (this.state === next) return
      this.state = next
      try { this.onState(next) } catch { /* diagnostics callback must not break capture */ }
    }

    _setStateForced(next) { this.state = next }

    setConfig(patch = {}) {
      if (!patch || typeof patch !== 'object') return
      const next = { ...this.config }
      if (patch.maxQueueFrames !== undefined) {
        const n = Number(patch.maxQueueFrames)
        if (Number.isFinite(n)) next.maxQueueFrames = clamp(Math.round(n), 1, 16)
      }
      if (patch.maxConsecutiveFeedFailures !== undefined) {
        const n = Number(patch.maxConsecutiveFeedFailures)
        if (Number.isFinite(n)) next.maxConsecutiveFeedFailures = clamp(Math.round(n), 1, 10)
      }
      // Legacy text/timing fields (words, greetings, endSilenceMs, …) are intentionally ignored.
      this.config = next
    }

    getDiagnostics() {
      return {
        engine: this.engine || DEFAULT_ENGINE,
        model: this.model || DEFAULT_MODEL,
        enabled: this.enabled,
        suppressed: this.suppressed,
        state: this.state,
        active: !!this.capture,
        feeding: this._accepting(),
        holding: this._holding,
        streamReady: this._streamReady,
        ctxState: this.capture && this.capture.ctx ? this.capture.ctx.state : 'none',
        captureOpenedCount: this.captureOpenedCount,
        captureReleasedCount: this.captureReleasedCount,
        captureReleased: !this.capture,
        inRate: this.inRate,
        framesSeen: this.framesSeen,
        lastRms: this.lastRms,
        lastFrameAt: this.lastFrameAt,
        captureOpenedAt: this.captureOpenedAt,
        queued: this.queue.length,
        inFlight: this._inFlight,
        peakQueue: this._peakQueue,
        droppedFrames: this.droppedFrames,
        wakeCount: this.wakeCount,
        lastKeyword: this.lastKeyword,
        lastTranscript: this.lastTranscript,
        lastError: this.lastError,
        lastKeywordAt: this.lastKeywordAt,
        lastFeedMs: this.lastFeedMs,
        lastFeedAt: this.lastFeedAt,
        lastStartAt: this.lastStartAt,
        wakeStartCount: this._wakeStartCount,
        wakeFeedCount: this._wakeFeedCount,
        feedFailures: this._feedFailures,
        threshold: this.threshold,
        profileThreshold: this.profileThreshold == null ? this.threshold : this.profileThreshold,
        personalActive: !!this.personalActive,
        personalSamples: Number(this.personalSamples) || 0,
        personalGateThreshold: this.personalGateThreshold == null ? null : Number(this.personalGateThreshold),
        personalCandidateThreshold: this.personalCandidateThreshold == null ? null : Number(this.personalCandidateThreshold),
        keywordsCount: this.keywordsCount,
        variantSet: this.variantSet || '',
        profileUpdatedAt: this.profileUpdatedAt || '',
        chunkMs: this.chunkMs,
        useWorklet: this.useWorklet,
        queuedLimit: this.config.maxQueueFrames,
        maxFeedFailures: this.config.maxConsecutiveFeedFailures,
      }
    }

    _accepting() {
      return !!(this.enabled && !this.suppressed && !this._holding && this._streamReady && this.capture && this.state === 'listening')
    }

    _purgeQueue() { this.queue.length = 0 }

    _releaseCapture() {
      const capture = this.capture
      this.capture = null
      this.useWorklet = false
      if (capture) this.captureReleasedCount += 1
      if (capture && typeof capture.close === 'function') {
        try { capture.close() } catch { /* already closed */ }
      }
    }

    /** Acquire the microphone + AudioWorklet graph. Lifted from the proven wake.js/VoiceIO graph. */
    async _createBrowserCapture() {
      const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null
      if (!md || typeof md.getUserMedia !== 'function') throw new Error('这台电脑暂时无法使用麦克风。')
      const stream = await md.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      })
      const openedAt = nowMs()
      let ctx = null
      let source = null
      let analyser = null
      let zero = null
      let tap = null
      let processor = null
      let zeroConnected = false
      let closed = false
      let capture = null
      try {
        try { ctx = new AudioContext({ sampleRate: TARGET_RATE, latencyHint: 'playback' }) } catch { ctx = new AudioContext() }
        if (!ctx) throw new Error('无法创建音频上下文。')
        if (ctx.state === 'suspended') { try { await ctx.resume() } catch { /* ignore */ } }
        source = ctx.createMediaStreamSource(stream)
        analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        analyser.smoothingTimeConstant = 0.5
        zero = ctx.createGain()
        zero.gain.value = 0.00001
        source.connect(analyser)
        let useWorklet = false

        const attachScriptProcessor = () => {
          try { if (tap) { tap.port.onmessage = null; tap.disconnect() } } catch { /* ignore */ }
          try { analyser.disconnect() } catch { /* ignore */ }
          try { if (processor) processor.disconnect() } catch { /* ignore */ }
          tap = null
          useWorklet = false
          processor = ctx.createScriptProcessor(CAPTURE_FRAME, 1, 1)
          processor.onaudioprocess = (event) => {
            if (closed || this.capture !== capture) return
            this._onFrame(new Float32Array(event.inputBuffer.getChannelData(0)))
          }
          analyser.connect(processor)
          processor.connect(zero)
          if (!zeroConnected) { zero.connect(ctx.destination); zeroConnected = true }
        }

        try {
          if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
            const url = new URL('pcm-worklet.js', document.baseURI).href
            await ctx.audioWorklet.addModule(url)
            tap = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
            tap.port.onmessage = (event) => {
              if (closed || this.capture !== capture) return
              const data = event.data
              if (data && data.samples && data.samples.length) this._onFrame(new Float32Array(data.samples))
            }
            analyser.connect(tap)
            tap.connect(zero)
            zero.connect(ctx.destination)
            zeroConnected = true
            useWorklet = true
          }
        } catch { tap = null; useWorklet = false }
        if (!tap) attachScriptProcessor()

        capture = {
          ctx, stream, source, analyser, zero, openedAt,
          get tap() { return tap },
          get processor() { return processor },
          get useWorklet() { return useWorklet },
          attachScriptProcessor,
          close() {
            if (closed) return
            closed = true
            try { if (tap) { tap.port.onmessage = null; tap.disconnect() } } catch { /* ignore */ }
            try { if (processor) { processor.onaudioprocess = null; processor.disconnect() } } catch { /* ignore */ }
            try { source.disconnect() } catch { /* ignore */ }
            try { analyser.disconnect() } catch { /* ignore */ }
            try { zero.disconnect() } catch { /* ignore */ }
            try { stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ }
            try { if (ctx.state !== 'closed') ctx.close().catch(() => {}) } catch { /* ignore */ }
          },
          inRate: ctx.sampleRate || TARGET_RATE,
        }
        try {
          stream.getAudioTracks().forEach(track => {
            track.onended = () => {
              // Intentional release/suppression closes the capture first (closed=true
              // and this.capture=null). A track ending during that path is never a
              // fatal error; only an unexpected end while actively listening is.
              if (!closed && this.capture === capture && this.enabled && !this.suppressed) {
                this._fail(new Error('麦克风连接中断了。'))
              }
            }
          })
        } catch { /* ignore */ }
        // Some contexts begin suspended while hidden; nudge once, and try to resume after sleep.
        setTimeout(() => {
          if (closed || this.capture !== capture) return
          if (this.enabled && !this.suppressed && ctx.state === 'suspended') ctx.resume().catch(() => {})
        }, 250)
        if (useWorklet) {
          setTimeout(() => {
            if (closed || this.capture !== capture) return
            if (this.enabled && this.framesSeen === 0) { try { capture.attachScriptProcessor() } catch { /* ignore */ } }
          }, 1600)
        }
        try {
          ctx.addEventListener('statechange', () => {
            if (!closed && this.capture === capture && this.enabled && !this.suppressed && ctx.state === 'suspended') ctx.resume().catch(() => {})
          })
        } catch { /* ignore */ }
        return capture
      } catch (error) {
        try { stream.getTracks().forEach(track => track.stop()) } catch { /* ignore */ }
        try { if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {}) } catch { /* ignore */ }
        throw error
      }
    }

    async _createCapture() {
      if (this.captureFactory) {
        const capture = await this.captureFactory((samples) => this._onFrame(samples))
        if (!capture) throw new Error('麦克风采集未能启动。')
        return capture
      }
      return await this._createBrowserCapture()
    }

    async _startActivation(epoch) {
      try {
        if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) return
        this._setState('starting')
        // Wait for the KWS worker / fresh stream first, then open the microphone.
        // This means fake/manual capture starts only once the acoustic engine is
        // actually ready (no doomed queuing during the multi-second cold load), and
        // a failed wakeStart never grabs the mic at all.
        this._wakeStartCount += 1
        let info
        try {
          info = await this._wakeStart()
        } catch (error) {
          if (epoch === this._epoch && this.enabled && !this.suppressed) this._fail(error)
          return
        }
        if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) return
        if (info && typeof info === 'object') {
          if (typeof info.engine === 'string' && info.engine) this.engine = info.engine
          if (typeof info.model === 'string' && info.model) this.model = info.model
          if (Number.isFinite(Number(info.threshold))) this.threshold = Number(info.threshold)
          if (Number.isFinite(Number(info.keywordsCount))) this.keywordsCount = Number(info.keywordsCount)
          if (Number.isFinite(Number(info.chunkMs))) this.chunkMs = Number(info.chunkMs)
          if (typeof info.variantSet === 'string') this.variantSet = info.variantSet
          if (typeof info.profileUpdatedAt === 'string') this.profileUpdatedAt = info.profileUpdatedAt
          if (Number.isFinite(Number(info.profileThreshold))) this.profileThreshold = Number(info.profileThreshold)
          if (typeof info.personalActive === 'boolean') this.personalActive = info.personalActive
          else if (info.personal && typeof info.personal === 'object' && typeof info.personal.active === 'boolean') this.personalActive = info.personal.active
          if (Number.isFinite(Number(info.personalSamples))) this.personalSamples = Number(info.personalSamples)
          else if (info.personal && typeof info.personal === 'object' && Number.isFinite(Number(info.personal.samples))) this.personalSamples = Number(info.personal.samples)
          if (info.personalGateThreshold === null || info.personalGateThreshold === undefined) this.personalGateThreshold = info.personal && Number.isFinite(Number(info.personal.gateThreshold)) ? Number(info.personal.gateThreshold) : null
          else if (Number.isFinite(Number(info.personalGateThreshold))) this.personalGateThreshold = Number(info.personalGateThreshold)
          if (info.personalCandidateThreshold === null || info.personalCandidateThreshold === undefined) this.personalCandidateThreshold = info.personal && Number.isFinite(Number(info.personal.candidateThreshold)) ? Number(info.personal.candidateThreshold) : null
          else if (Number.isFinite(Number(info.personalCandidateThreshold))) this.personalCandidateThreshold = Number(info.personalCandidateThreshold)
        }

        let capture = this.capture
        if (!capture) {
          capture = await this._createCapture()
          if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) {
            try { capture.close && capture.close() } catch { /* ignore */ }
            return
          }
          this.capture = capture
          this.captureOpenedCount += 1
          this.captureOpenedAt = Number(capture.openedAt) || nowMs()
          this.inRate = Number(capture.inRate) || Number(capture.ctx && capture.ctx.sampleRate) || TARGET_RATE
          this.useWorklet = !!capture.useWorklet
        }
        if (capture.ctx && capture.ctx.state === 'suspended' && typeof capture.ctx.resume === 'function') {
          try { await capture.ctx.resume() } catch { /* ignore */ }
        }
        if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) return

        this.lastStartAt = nowMs()
        this._streamReady = true
        this._feedFailures = 0
        this.lastError = ''
        this._setState('listening')
        if (this.queue.length) void this._drain()
      } catch (error) {
        if (epoch === this._epoch && this.enabled) this._fail(error)
      }
    }

    /**
     * Start/resume a KWS stream. Suppression releases the microphone, so every
     * resume calls wakeStart for a fresh native stream and opens a new capture.
     * A released/live-old capture is never reused (Siri 2.6).
     */
    _begin() {
      if (!this.enabled || this.suppressed || this._holding) return Promise.resolve()
      if (this._startPromise) {
        return this._startPromise.then(() => {
          if (this.enabled && !this.suppressed && !this._holding && !this._streamReady && !this._startPromise) return this._begin()
          return undefined
        }, () => undefined)
      }
      const epoch = ++this._epoch
      this._streamReady = false
      this._purgeQueue()
      const p = (async () => {
        try { await this._startActivation(epoch) } finally {
          if (this._startPromise === p) this._startPromise = null
          if (this.enabled && !this.suppressed && !this._holding && !this._streamReady && epoch !== this._epoch && !this._startPromise) void this._begin()
        }
      })()
      this._startPromise = p
      return p
    }

    async start() {
      if (!this.enabled || this.suppressed || this._holding) return
      await this._begin()
    }

    async setEnabled(enabled) {
      const next = !!enabled
      if (next === this.enabled) {
        if (this._startPromise) return await this._startPromise.catch(() => {})
        return
      }
      if (!next) {
        this.enabled = false
        this._holding = false
        this._epoch += 1
        this._streamReady = false
        this._purgeQueue()
        this._releaseCapture()
        this._setState('off')
        return
      }
      this.enabled = true
      if (this.state === 'error') this._setStateForced('off')
      if (this.suppressed) return
      this._holding = false
      await this._begin()
    }

    setSuppressed(suppressed) {
      const next = !!suppressed
      if (next === this.suppressed) return
      this.suppressed = next
      this._epoch += 1
      this._streamReady = false
      this._purgeQueue()
      if (next) {
        // Siri 2.6: stop feeding AND release our own microphone/AudioContext.
        // Settings learning, VoiceIO command capture and TTS otherwise need a
        // second getUserMedia; keeping this stream alive let the system end its
        // track, which used to be misreported as a fatal KWS failure.
        this._holding = true
        this._releaseCapture()
        this._setState(this.enabled ? 'paused' : 'off')
        return
      }
      this._holding = false
      if (this.enabled) void this._begin()
    }

    reset() {
      this._epoch += 1
      this._streamReady = false
      this._purgeQueue()
      this._feedFailures = 0
      this.lastError = ''
      if (!this.enabled || this.suppressed || this._holding) return
      if (this._startPromise) return
      void this._begin()
    }

    /** Release a detection hold when main rejected/ignored the wakeDetected call. */
    cancelHold() {
      if (!this._holding) return
      this._holding = false
      this._epoch += 1
      this._streamReady = false
      this._purgeQueue()
      if (this.enabled && !this.suppressed) void this._begin()
    }

    _onFrame(samples) {
      if (!samples || !samples.length) return
      let sum = 0
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
      this.lastRms = Math.sqrt(sum / samples.length)
      this.framesSeen += 1
      this.lastFrameAt = nowMs()
      if (!this.enabled || this.suppressed || this._holding || !this.capture) return
      if (this.state === 'off' || this.state === 'error') return
      const rate = Number(this.capture.inRate) || Number(this.capture.ctx && this.capture.ctx.sampleRate) || TARGET_RATE
      const pcm16 = floatToPcm16(Math.abs(rate - TARGET_RATE) < 1 ? samples : resampleTo16k(samples, rate))
      const limit = Math.max(1, Math.round(this.config.maxQueueFrames || 4))
      if (this.queue.length >= limit) {
        this.queue.shift()
        this.droppedFrames += 1
      }
      this.queue.push(pcm16)
      if (this.queue.length > this._peakQueue) this._peakQueue = this.queue.length
      if (this._streamReady) void this._drain()
    }

    async _drain() {
      if (this._draining) return
      this._draining = true
      try {
        while (this._accepting() && this.queue.length) {
          const epoch = this._epoch
          const pcm = this.queue.shift()
          this._inFlight += 1
          this._wakeFeedCount += 1
          const started = nowMs()
          let result
          try {
            result = await this._wakeFeed({ pcm, sampleRate: TARGET_RATE })
          } catch (error) {
            if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) break
            this._feedFailures += 1
            this.lastError = errorMessage(error)
            this.lastFeedAt = nowMs()
            if (this._feedFailures >= this.config.maxConsecutiveFeedFailures) {
              this._fail(error instanceof Error ? error : new Error(this.lastError))
              break
            }
            continue
          } finally {
            this._inFlight = Math.max(0, this._inFlight - 1)
            this.lastFeedMs = Math.round((nowMs() - started) * 10) / 10
            this.lastFeedAt = nowMs()
          }
          if (epoch !== this._epoch || !this.enabled || this.suppressed || this._holding) break
          this._feedFailures = 0
          this.lastError = ''
          const keyword = result && result.keyword ? String(result.keyword).trim().replace(/^@+/, '') : ''
          if (keyword) {
            this._handleDetection(keyword, result)
            break
          }
        }
      } finally {
        this._draining = false
        if (this._accepting() && this.queue.length) void this._drain()
      }
    }

    _handleDetection(keyword, result) {
      if (this._holding) return
      const clean = String(keyword || '').trim().replace(/^@+/, '')
      if (!clean) return
      // Immediately stop feeding, invalidate any already-returned result, drop queued
      // audio and wait for the app to call setSuppressed(true) then release it later.
      this._holding = true
      this._epoch += 1
      this._streamReady = false
      this._purgeQueue()
      const at = nowMs()
      this.wakeCount += 1
      this.lastKeyword = clean
      this.lastTranscript = clean
      this.lastKeywordAt = at
      // Siri 2.5: the worker may attach a compact personal-wake template when the
      // utterance was accepted by the personal gate and autoCollect is on. Pass it
      // through untouched for main to keep as pending daily feedback; never persist
      // raw audio or feature data here.
      const personalTemplate = result && result.personal && typeof result.personal === 'object' && result.personal.template != null
        ? result.personal.template
        : (result && result.personalTemplate != null ? result.personalTemplate : null)
      this.lastDetection = {
        keyword: clean,
        keywordAt: at,
        audioMs: Number.isFinite(Number(result && result.audioMs)) ? Number(result.audioMs) : null,
        startTime: result && Number.isFinite(Number(result.startTime)) ? Number(result.startTime) : null,
        feedMs: result && Number.isFinite(Number(result.ms)) ? Number(result.ms) : null,
        personalTemplatePresent: personalTemplate != null,
      }
      try {
        const evt = { command: '', transcript: clean, matched: clean, keyword: clean, source: 'kws', engine: this.engine }
        if (personalTemplate != null) evt.personalTemplate = personalTemplate
        this.onWake(evt)
      } catch (error) {
        this.lastError = errorMessage(error)
      }
    }

    _fail(error) {
      if (!this.enabled && this.state === 'error') return
      // A suppressed/held detector has deliberately no live capture. Any late
      // callback from an already-released stream must not trigger app fallback.
      if (this.suppressed) return
      const message = errorMessage(error)
      this.lastError = message
      this.enabled = false
      this._holding = false
      this._epoch += 1
      this._streamReady = false
      this._purgeQueue()
      this._releaseCapture()
      this._setState('error')
      try { this.onError(error instanceof Error ? error : new Error(message)) } catch { /* ignore */ }
    }
  }

  const api = { AcousticWakeDetector, TARGET_RATE, floatToPcm16, resampleTo16k }
  if (typeof window !== 'undefined') window.SiriWakeKws = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
