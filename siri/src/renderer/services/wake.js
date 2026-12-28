// Siri voice wake-word engine — classic script, no build step.
// Captures microphone audio locally, segments speech with an adaptive energy
// VAD, asks the existing local SenseVoice worker to transcribe each segment,
// and calls onWake({command}) when the utterance begins with "Siri" (including
// common Chinese/English recognition variants).
(() => {
  'use strict'

  const TARGET_RATE = 16000
  const FRAME_SIZE = 2048 // 128 ms at 16 kHz
  const DEFAULT_WORDS = [
    // Latin-letter variants of the name as SenseVoice/ASR commonly spells them.
    'siri', 'siry', 'sri', 'seri', 'seary', 'syri', 'siree', 'seree', 'sery', 'serry',
    'sirri', 'sieri', 'ciri', 'sirey', 'sarey',
    // xī-lǐ / xī-lì family.
    '西里', '西礼', '西理', '西丽', '西莉', '西利', '西力', '西立', '西历', '西璃',
    '希里', '希礼', '希理', '希丽', '希莉', '希利', '希力', '希立', '希历', '希璃',
    '熙里', '熙礼', '熙丽', '熙莉',
    // sī-lǐ / sī-lì family.
    '思丽', '思莉', '思利', '思力', '思立', '思里', '思礼', '思理', '思璃',
    '斯丽', '斯莉', '斯利', '斯力', '斯立', '斯里', '斯礼', '斯理', '斯璃',
    '丝丽', '丝莉', '丝利', '丝力', '丝立', '丝里', '丝礼', '丝理', '丝璃',
    // sī-ruì / sī-ruǐ family.
    '思睿', '思瑞', '思蕊', '思芮', '思锐',
    '斯瑞', '斯睿', '斯蕊', '斯芮', '斯锐',
    '丝瑞', '丝睿', '丝蕊', '丝芮', '丝锐',
    '西瑞', '西睿', '西芮', '希瑞', '希睿', '希芮', '熙瑞', '熙睿',
  ]
  const DEFAULT_GREETINGS = ['hey', 'hello', 'hi', 'ok', 'okay', 'he', 'hay', '嗨', '嘿', '喂', '嗯', '啊', '呃', '额', '唔', '诶', '哎', '欸', '你好', '哈喽']
  const SIRI_FAMILY_WORDS = new Set([
    'siri', 'siry', 'sri', 'seri', 'seary', 'syri', 'siree', 'seree', 'sery', 'serry', 'sirri', 'sieri', 'ciri', 'sirey', 'sarey',
    '西里', '西礼', '希里', '希礼', '思睿', '思瑞', '思丽', '丝瑞', '斯瑞',
  ])
  // Real words that merely start with a Han wake variant must not wake the app.
  const WORD_FOLLOW_GUARD = {
    '西里': '(?!尔|西亚)', // 西里尔（Cyrillic）/ 西里西亚
    '希里': '(?!尔)',
    '斯里': '(?!兰卡)',
  }
  const EDGE_PUNCT = /^[\s,，.。!！?？、~～"'“”‘’…·\-:：;；]+|[\s,，.。!！?？、~～"'“”‘’…·\-:：;；]+$/g

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const stripEdges = s => String(s || '').replace(EDGE_PUNCT, '').trim()
  const stripLead = s => String(s || '').replace(/^[\s,，.。!！?？、~～"'“”‘’…·\-:：;；]+/, '').replace(/["”’']+$/, '').trim()

  function normalizeTranscript(text) {
    return String(text || '').replace(/[\u3000\s]+/g, ' ').trim()
  }

  /**
   * Pure wake-word matcher. The wake word (with optional greeting) must start
   * the utterance; everything after it becomes the optional command. Han text
   * may directly follow the Latin wake word because SenseVoice often omits the
   * comma ("siri中国的首都是哪里？").
   */
  function matchWakeWord(text, options = {}) {
    const raw = normalizeTranscript(text)
    if (!raw) return null
    let words = (options.words && options.words.length ? options.words : DEFAULT_WORDS).filter(Boolean).map(String)
    let greetings = (options.greetings && options.greetings.length ? options.greetings : DEFAULT_GREETINGS).filter(Boolean).map(String)
    const siriFamily = words.some(word => SIRI_FAMILY_WORDS.has(word.toLowerCase()))
    if (siriFamily) {
      // Main-process config may still carry an older, shorter word/greeting list.
      // Extend the Siri family with the renderer's newer variants; unrelated custom
      // wake words (e.g. 小星) keep their own greeting list untouched.
      words = [...new Set([...words, ...DEFAULT_WORDS])]
      greetings = [...new Set([...greetings, ...DEFAULT_GREETINGS])]
    } else {
      words = [...new Set(words)]
      greetings = [...new Set(greetings)]
    }
    words.sort((a, b) => b.length - a.length)
    greetings.sort((a, b) => b.length - a.length)
    const lead = '[\\s,，.。!！?？、~～"“”\'‘’…·\\-]*'
    const sep = '[\\s,，.。!！?？、~～·\\-]*'
    const wordAlts = words.map(word => escapeRe(word) + (WORD_FOLLOW_GUARD[word] || ''))
    // Also accept spelled-out letters: "S I R I", "S.I.R.I." etc.
    if (siriFamily) wordAlts.push('s[\\s.·_\\-]*i[\\s.·_\\-]*r[\\s.·_\\-]*i')
    const greetingPart = greetings.length ? '(?:(?:' + greetings.map(escapeRe).join('|') + ')' + sep + '){0,3}' : ''
    const regex = new RegExp(
      '^' + lead + greetingPart + '(?:' + wordAlts.join('|') + ')' +
      // Han text may follow directly (SenseVoice drops the comma in
      // "siri中国的首都是哪里？"), but Latin words must end at a real boundary
      // so "serious" never wakes on the "seri" variant.
      '(?=$|[\\s,，.。!！?？、~～:：;；"“”\'‘’…·\\-]|[\\p{Script=Han}])',
      'iu',
    )
    const match = regex.exec(raw)
    if (!match) return null
    const rest = stripLead(raw.slice(match[0].length))
    return { transcript: raw, command: rest, matched: stripEdges(match[0]) }
  }

  function floatToPcm16(frames) {
    let total = 0
    for (const f of frames) total += f.length
    const out = new Int16Array(total)
    let offset = 0
    for (const f of frames) {
      for (let i = 0; i < f.length; i++) {
        const s = clamp(f[i], -1, 1)
        out[offset++] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767)
      }
    }
    return out.buffer
  }

  // Legacy wake clips use the same 16 kHz mono PCM16 wire format as VoiceIO and
  // main's voice-history store. Accept ArrayBuffer or any typed-array view.
  function pcm16ToBase64(pcm) {
    let bytes = null
    if (pcm instanceof ArrayBuffer) bytes = new Uint8Array(pcm)
    else if (ArrayBuffer.isView(pcm)) bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
    if (!bytes || !bytes.length) return ''
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      const end = Math.min(bytes.length, offset + 0x8000)
      let part = ''
      for (let i = offset; i < end; i++) part += String.fromCharCode(bytes[i])
      binary += part
    }
    return btoa(binary)
  }

  class WakeWordDetector {
    constructor({ transcribe, onWake, onError = () => {}, onState = () => {}, config = {} } = {}) {
      if (typeof transcribe !== 'function') throw new Error('WakeWordDetector needs a transcribe(pcm) function')
      this.transcribe = transcribe
      this.onWake = onWake || (() => {})
      this.onError = onError
      this.onState = onState
      this.config = {
        words: DEFAULT_WORDS, greetings: DEFAULT_GREETINGS,
        endSilenceMs: 470, maxSpeechMs: 3800, minSpeechMs: 260, cooldownMs: 800,
        onsetFrames: 1, preRollFrames: 2,
        ...config,
      }
      this.enabled = false
      this.suppressed = true
      this.ctx = null
      this.stream = null
      this.source = null
      this.processor = null
      this.zero = null
      this.inRate = TARGET_RATE
      this.noiseFloor = 0.007
      this.preRoll = []
      this.frames = []
      this.inSpeech = false
      this.loudFrames = 0
      this.speechMs = 0
      this.silenceMs = 0
      this.cooldownUntil = 0
      this.busy = false
      this.micLevel = 0
      this.wakeCount = 0
      this.segments = 0
      this.lastTranscript = ''
      this.lastError = ''
      this.state = 'off'
      this.framesSeen = 0
      this.lastRms = 0
      this.tap = null
      this.useWorklet = false
      this._startSeq = 0
    }

    setConfig(patch = {}) {
      this.config = { ...this.config, ...patch }
    }

    _setState(next) {
      if (this.state === next) return
      this.state = next
      try { this.onState(next) } catch { /* ignore */ }
    }

    getDiagnostics() {
      return {
        enabled: this.enabled, suppressed: this.suppressed, state: this.state,
        active: !!this.ctx, wakeCount: this.wakeCount, segments: this.segments,
        lastTranscript: this.lastTranscript, lastError: this.lastError,
        ctxState: this.ctx ? this.ctx.state : 'none', inRate: this.inRate, useWorklet: this.useWorklet,
        framesSeen: this.framesSeen, lastRms: this.lastRms, inSpeech: this.inSpeech,
        speechMs: Math.round(this.speechMs), silenceMs: Math.round(this.silenceMs), busy: this.busy,
        noiseFloor: this.noiseFloor,
        threshold: Math.max(0.008, this.noiseFloor * 2.0 + 0.0015),
        preRollFrames: this.preRoll.length,
        onsetFrames: Number(this.config.onsetFrames) || 1,
      }
    }

    async setEnabled(enabled) {
      const next = !!enabled
      if (next === this.enabled && (next ? this.ctx : !this.ctx)) return
      if (!next) {
        this.enabled = false
        this._release()
        this._setState('off')
        return
      }
      this.enabled = true
      if (this.suppressed) return
      await this.start()
    }

    setSuppressed(suppressed) {
      const next = !!suppressed
      if (this.suppressed === next) return
      this.suppressed = next
      this._resetVad()
      if (next) {
        // Siri 2.6: releasing only the VAD state left this capture graph (and its
        // MediaStream) alive while VoiceIO opened the mic for the command. Stop
        // every track and close our AudioContext before VoiceIO captures.
        this._release()
        this._setState(this.enabled ? 'paused' : 'off')
      } else {
        this.cooldownUntil = performance.now() + 150
        if (this.enabled && !this.busy) void this.start()
        else if (!this.enabled) this._setState('off')
      }
    }

    async start() {
      if (this.ctx || !this.enabled || this.suppressed || this.busy) return
      const seq = ++this._startSeq
      this._setState('starting')
      let stream = null
      let ctx = null
      let source = null
      let analyser = null
      let zero = null
      let processor = null
      let tap = null
      // Cleanup for resources created by this start() before they become this.*.
      // A pause can arrive while getUserMedia/addModule is still awaiting.
      const detachLocal = () => {
        try { if (processor) { processor.onaudioprocess = null; processor.disconnect() } } catch { /* ignore */ }
        try { if (tap) { tap.port.onmessage = null; tap.disconnect() } } catch { /* ignore */ }
        try { if (source) source.disconnect() } catch { /* ignore */ }
        try { if (analyser) analyser.disconnect() } catch { /* ignore */ }
        try { if (zero) zero.disconnect() } catch { /* ignore */ }
        try { if (stream) stream.getTracks().forEach(track => { track.onended = null; track.stop() }) } catch { /* ignore */ }
        try {
          if (ctx && ctx.state !== 'closed') {
            const closing = ctx.close()
            if (closing && typeof closing.catch === 'function') closing.catch(() => {})
          }
        } catch { /* ignore */ }
      }
      const stale = () => seq !== this._startSeq || !this.enabled || this.suppressed
      try {
        const md = navigator.mediaDevices
        if (!md || typeof md.getUserMedia !== 'function') throw new Error('这台电脑暂时无法使用麦克风。')
        stream = await md.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        })
        if (stale()) { detachLocal(); return }
        try { ctx = new AudioContext({ sampleRate: TARGET_RATE, latencyHint: 'playback' }) } catch { ctx = new AudioContext() }
        if (!ctx) throw new Error('无法创建音频上下文。')
        if (ctx.state === 'suspended') { try { await ctx.resume() } catch { /* ignore */ } }
        if (stale()) { detachLocal(); return }
        source = ctx.createMediaStreamSource(stream)
        analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        analyser.smoothingTimeConstant = 0.5
        source.connect(analyser)
        zero = ctx.createGain()
        zero.gain.value = 0.00001
        let zeroConnected = false
        this.useWorklet = false
        // The proven VoiceIO graph routes source → analyser → tap → zero →
        // destination. Some Chromium builds deliver no channels when a worklet
        // is connected directly to a MediaStreamAudioSourceNode.
        const attachScriptProcessor = () => {
          try { if (tap) { tap.port.onmessage = null; tap.disconnect() } } catch { /* ignore */ }
          try { analyser.disconnect() } catch { /* ignore */ }
          try { if (processor) { processor.onaudioprocess = null; processor.disconnect() } } catch { /* ignore */ }
          tap = null
          this.tap = null
          this.useWorklet = false
          const nextProcessor = ctx.createScriptProcessor(FRAME_SIZE, 1, 1)
          processor = nextProcessor
          nextProcessor.onaudioprocess = (event) => {
            if (!this.enabled || this.suppressed || this.processor !== nextProcessor) return
            this._onFrame(new Float32Array(event.inputBuffer.getChannelData(0)))
          }
          analyser.connect(nextProcessor)
          nextProcessor.connect(zero)
          if (!zeroConnected) { zero.connect(ctx.destination); zeroConnected = true }
          this.processor = nextProcessor
        }
        try {
          if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
            const url = new URL('pcm-worklet.js', document.baseURI).href
            await ctx.audioWorklet.addModule(url)
            if (stale()) { detachLocal(); return }
            tap = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
            tap.port.onmessage = (event) => {
              if (!this.enabled || this.suppressed || this.tap !== tap) return
              const data = event.data
              if (data && data.samples && data.samples.length) this._onFrame(new Float32Array(data.samples))
            }
            analyser.connect(tap)
            tap.connect(zero)
            zero.connect(ctx.destination)
            zeroConnected = true
            this.useWorklet = true
          }
        } catch (error) {
          tap = null
          this.useWorklet = false
        }
        if (stale()) { detachLocal(); return }
        if (!tap) attachScriptProcessor()
        this.ctx = ctx
        this.stream = stream
        this.source = source
        this.analyser = analyser
        this.processor = processor
        this.tap = tap
        this.zero = zero
        this.inRate = ctx.sampleRate || TARGET_RATE
        this._resetVad()
        this.framesSeen = 0
        this.lastRms = 0
        this.lastError = ''
        this._setState('listening')
        // Some environments start a capture context suspended while the window
        // is still at opacity 0 (logon autostart). Nudge it awake once more.
        if (ctx.state === 'suspended') {
          setTimeout(() => {
            if (this.ctx === ctx && this.enabled && !this.suppressed) ctx.resume().catch(() => {})
          }, 250)
        }
        if (this.useWorklet) {
          setTimeout(() => {
            if (this.ctx === ctx && this.enabled && !this.suppressed && this.framesSeen === 0) {
              try { attachScriptProcessor() } catch { /* ignore */ }
            }
          }, 1600)
        }
        // A hidden window can resume suspended contexts when it is revealed.
        try { this.stream.getAudioTracks().forEach(track => { track.onended = () => { if (this.enabled && this.ctx === ctx) this._fail(new Error('麦克风连接中断了。')) } }) } catch { /* ignore */ }
      } catch (error) {
        detachLocal()
        if (seq !== this._startSeq || !this.enabled || this.suppressed) return
        this.lastError = String(error?.message || error)
        this.enabled = false
        this._release()
        this._setState('error')
        try { this.onError(error) } catch { /* ignore */ }
      }
    }

    _fail(error) {
      this.lastError = String(error?.message || error)
      this._release()
      this._setState('error')
      try { this.onError(error) } catch { /* ignore */ }
    }

    _release() {
      this._startSeq += 1
      try { if (this.processor) { this.processor.onaudioprocess = null; this.processor.disconnect() } } catch { /* ignore */ }
      try { if (this.tap) { this.tap.port.onmessage = null; this.tap.disconnect() } } catch { /* ignore */ }
      try { if (this.source) this.source.disconnect() } catch { /* ignore */ }
      try { if (this.analyser) this.analyser.disconnect() } catch { /* ignore */ }
      try { if (this.zero) this.zero.disconnect() } catch { /* ignore */ }
      try { if (this.stream) this.stream.getTracks().forEach(track => { track.onended = null; track.stop() }) } catch { /* ignore */ }
      try {
        if (this.ctx && this.ctx.state !== 'closed') {
          const closing = this.ctx.close()
          if (closing && typeof closing.catch === 'function') closing.catch(() => {})
        }
      } catch { /* ignore */ }
      this.processor = null
      this.tap = null
      this.source = null
      this.analyser = null
      this.zero = null
      this.stream = null
      this.ctx = null
      this.useWorklet = false
      this._resetVad()
    }

    stop() { this.enabled = false; this._release(); this._setState('off') }

    _resetVad() {
      this.preRoll = []
      this.frames = []
      this.inSpeech = false
      this.loudFrames = 0
      this.speechMs = 0
      this.silenceMs = 0
      this.micLevel = 0
    }

    reset() {
      this._resetVad()
      this.cooldownUntil = performance.now() + 250
    }

    _frameMs() { return (FRAME_SIZE / Math.max(1, this.inRate)) * 1000 }

    _onFrame(frame) {
      const now = performance.now()
      let sum = 0
      for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
      const rms = Math.sqrt(sum / Math.max(1, frame.length))
      this.framesSeen += 1
      this.lastRms = rms
      this.micLevel = this.micLevel * 0.72 + clamp(Math.pow(rms * 7, 0.7), 0, 1) * 0.28
      if (this.suppressed || this.busy || now < this.cooldownUntil) {
        if (this.inSpeech || this.frames.length) this._resetVad()
        this.preRoll = []
        this.loudFrames = 0
        return
      }
      if (rms < this.noiseFloor * 1.9) this.noiseFloor = this.noiseFloor * 0.975 + rms * 0.025
      this.noiseFloor = clamp(this.noiseFloor, 0.0012, 0.035)
      const threshold = Math.max(0.008, this.noiseFloor * 2.0 + 0.0015)
      const frameMs = this._frameMs()
      const onsetFrames = clamp(Math.round(Number(this.config.onsetFrames) || 1), 1, 3)
      const preRollFrames = clamp(Math.round(Number(this.config.preRollFrames ?? 2)), 0, 4)

      if (!this.inSpeech) {
        if (rms > threshold) {
          this.loudFrames += 1
          if (this.loudFrames >= onsetFrames) {
            this.inSpeech = true
            // History (up to preRollFrames) + the onset frame. The onset frame is
            // not pushed twice, and all pre-roll audio is kept for recognition.
            this.frames = this.preRoll.slice()
            this.frames.push(frame)
            this.preRoll = []
            this.speechMs = this.frames.length * frameMs
            this.silenceMs = 0
            this.loudFrames = 0
            return
          }
        } else {
          this.loudFrames = 0
        }
        this.preRoll.push(frame)
        while (this.preRoll.length > preRollFrames) this.preRoll.shift()
        return
      }

      this.frames.push(frame)
      this.speechMs += frameMs
      if (rms > threshold * 0.72) this.silenceMs = 0
      else this.silenceMs += frameMs

      if ((this.speechMs >= this.config.minSpeechMs && this.silenceMs >= this.config.endSilenceMs) || this.speechMs >= this.config.maxSpeechMs) {
        this._finishSegment()
      }
    }

    async _finishSegment() {
      const frames = this.frames
      this._resetVad()
      const speechMs = frames.length * this._frameMs()
      if (speechMs < this.config.minSpeechMs) return
      this.segments += 1
      this.busy = true
      let pcm = null
      try { pcm = floatToPcm16(frames) } catch { pcm = null }
      try {
        if (!pcm || !pcm.byteLength) return
        const res = await this.transcribe(pcm)
        if (!this.enabled || this.suppressed || this.busy !== true) return
        const text = normalizeTranscript(res && res.text != null ? res.text : res)
        this.lastTranscript = text
        const match = matchWakeWord(text, this.config)
        if (!match) { this.cooldownUntil = performance.now() + 220; return }
        this.wakeCount += 1
        this.cooldownUntil = performance.now() + Math.max(1600, this.config.cooldownMs)
        // Stop capturing this utterance's tail: the app will open the veil and
        // either submit the included command or start active listening.
        this._resetVad()
        const evt = { command: match.command, transcript: text, matched: match.matched }
        try {
          const wakeAudioBase64 = pcm16ToBase64(pcm)
          if (wakeAudioBase64) evt.wakeAudioBase64 = wakeAudioBase64
        } catch { /* history wake clip is optional; never block a wake */ }
        try { this.onWake(evt) } catch (error) { this.lastError = String(error?.message || error) }
      } catch (error) {
        // A transient recognizer error should not tear down wake listening.
        this.lastError = String(error?.message || error)
        this.cooldownUntil = performance.now() + 450
      } finally {
        this.busy = false
        // Suppression may have been lifted while the segment was transcribing.
        if (this.enabled && !this.suppressed && !this.ctx) void this.start()
      }
    }
  }

  const api = { WakeWordDetector, matchWakeWord, normalizeTranscript, DEFAULT_WORDS, DEFAULT_GREETINGS, floatToPcm16, pcm16ToBase64 }
  if (typeof window !== 'undefined') window.SiriWake = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
