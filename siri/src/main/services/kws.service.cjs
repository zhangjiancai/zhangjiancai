'use strict'

const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const crypto = require('node:crypto')
const { pcmToBuffer } = require('./stt.service.cjs')

/**
 * Dedicated acoustic wake-word worker client (sherpa-onnx KeywordSpotter).
 *
 * Runs in its own Node process, independent of the SenseVoice worker: the
 * native binding aborts if both recognizers are created in one process, and
 * this keeps idle wake listening cheap (KWS only, no 240 MB ASR in the loop).
 * Failures reject IPC calls so the renderer can fall back to the legacy
 * ASR + text-matcher wake path.
 */
class KwsService extends EventEmitter {
  constructor({ nodeExe, script, cwd, env, logFile, log, readyTimeoutMs = 30000 }) {
    super()
    this.nodeExe = nodeExe
    this.script = script
    this.cwd = cwd
    this.env = env
    this.logFile = logFile
    this.log = log || (() => {})
    this.readyTimeoutMs = readyTimeoutMs
    this.proc = null
    this.ready = false
    this.starting = false
    this.stopping = false
    this.info = null
    this.pending = new Map()
    this.readyWaiters = new Set()
  }

  health() {
    return {
      ready: this.ready, starting: this.starting, pending: this.pending.size,
      pid: this.proc?.pid || null, model: this.info?.model || null,
      engine: this.info?.engine || null, keywordsCount: this.info?.keywordsCount ?? null,
      threshold: this.info?.threshold ?? null, variantSet: this.info?.variantSet || null,
    }
  }

  _fileLog(message) {
    try {
      if (this.logFile && typeof this.logFile.raw === 'function') this.logFile.raw(message)
      else if (this.logFile && typeof this.logFile.info === 'function') this.logFile.info(message)
    } catch { /* logging must never affect wake detection */ }
  }

  start() {
    if (this.proc || this.stopping) return
    this.starting = true
    this.log('starting KWS worker')
    this._fileLog('starting KWS worker')
    try {
      this.proc = spawn(this.nodeExe, [this.script], {
        cwd: this.cwd,
        env: this.env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      this.starting = false
      this.proc = null
      this.log('KWS spawn failed:', error?.message || error)
      this._fileLog('KWS spawn failed: ' + String(error?.message || error))
      this._rejectWaiters(new Error('声学唤醒组件暂时不可用。'))
      return
    }
    const child = this.proc
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      try { this._handle(JSON.parse(trimmed)) } catch { this.logFile?.raw(trimmed) }
    })
    child.stderr.on('data', (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) this.logFile?.raw(line)
    })
    child.on('error', (error) => {
      this.log('KWS process error:', error?.message || error)
      this.logFile?.raw('process error: ' + String(error?.message || error))
      if (this.proc !== child) return
      this.proc = null
      this.ready = false
      this.starting = false
      this.info = null
      const failure = new Error('声学唤醒组件无法启动。')
      this._rejectPending(failure)
      this._rejectWaiters(failure)
      this.emit('state', { ready: false, starting: false })
      this.emit('exit', { code: null, signal: null, error: true })
    })
    child.on('exit', (code, signal) => {
      if (this.proc !== child) return
      this.proc = null
      this.ready = false
      this.starting = false
      this.info = null
      this.log('KWS exited', { code, signal })
      this._fileLog('KWS exited ' + JSON.stringify({ code, signal }))
      this._rejectPending(new Error('声学唤醒组件刚刚退出了，再说一次好吗？'))
      this._rejectWaiters(new Error('声学唤醒组件刚刚退出了，再说一次好吗？'))
      this.emit('state', { ready: false, starting: false })
      this.emit('exit', { code, signal })
    })
    this.emit('state', { ready: false, starting: true })
  }

  _handle(message) {
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') {
      this.ready = true
      this.starting = false
      this.info = message
      this.log('KWS ready', {
        engine: message.engine, model: message.model, threshold: message.threshold,
        keywordsCount: message.keywordsCount, loadMs: message.loadMs,
      })
      this._fileLog('KWS ready ' + JSON.stringify({
        engine: message.engine, model: message.model, threshold: message.threshold,
        score: message.score, keywordsCount: message.keywordsCount, loadMs: message.loadMs,
      }))
      for (const waiter of this.readyWaiters) waiter.resolve(message)
      this.readyWaiters.clear()
      this.emit('ready', message)
      this.emit('state', { ready: true, starting: false })
      return
    }
    if (message.type === 'error' && message.fatal) {
      this.log('KWS fatal error:', message.message || '')
      this._fileLog('KWS fatal error: ' + String(message.message || ''))
      this._rejectWaiters(new Error(message.message || '声学唤醒模型启动失败。'))
      this._rejectPending(new Error(message.message || '声学唤醒模型不可用。'))
      return
    }
    const id = message.id
    if (id && this.pending.has(id)) {
      const pending = this.pending.get(id)
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (message.type === 'error' || message.error) pending.reject(new Error(message.message || message.error || '声学唤醒失败。'))
      else pending.resolve(message)
    }
  }

  _rejectPending(error) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  _rejectWaiters(error) {
    for (const waiter of this.readyWaiters) waiter.reject(error)
    this.readyWaiters.clear()
  }

  _waitReady(timeoutMs = this.readyTimeoutMs) {
    if (this.ready) return Promise.resolve(this.info)
    if (!this.proc) this.start()
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (info) => { clearTimeout(waiter.timer); this.readyWaiters.delete(waiter); resolve(info) },
        reject: (error) => { clearTimeout(waiter.timer); this.readyWaiters.delete(waiter); reject(error) },
        timer: setTimeout(() => waiter.reject(new Error('声学唤醒模型还在加载，请再稍等一下。')), timeoutMs),
      }
      this.readyWaiters.add(waiter)
    })
  }

  async wakeStart(profile = null, options = {}) {
    if (!this.proc) this.start()
    await this._waitReady(this.readyTimeoutMs)
    const result = await this._request({ type: 'wakeStart', profile: profile || null, history: options?.history === true }, 20000)
    // wakeStart may rebuild the KeywordSpotter when the saved calibration profile
    // changed (threshold / keyword set); keep health/info in sync for diagnostics.
    if (this.info && result && typeof result === 'object') {
      const { type, id, ...info } = result
      this.info = { ...this.info, ...info }
    }
    return result
  }

  async wakeFeed(payload) {
    const audio = pcmToBuffer(payload?.pcm)
    if (!audio.length || audio.length % 2 !== 0) throw new Error('没有收到唤醒音频。')
    if (audio.length > 16000 * 2 * 4) throw new Error('唤醒音频块过大。')
    if (!this.proc) this.start()
    await this._waitReady(this.readyTimeoutMs)
    return this._request({
      type: 'wakeFeed',
      pcm16base64: audio.toString('base64'),
      sampleRate: Number(payload?.sampleRate) || 16000,
    }, 8000)
  }

  /**
   * On-device wake calibration. The renderer sends two raw 16 kHz PCM16 phases
   * (five "Siri" repetitions + ordinary sentences). The KWS worker segments and
   * scores candidate thresholds/keyword sets, returning the best safe profile;
   * main persists it and the next wakeStart applies it. Can take ~20-40 s.
   */
  async calibrate(payload) {
    if (!payload?.positivePcm) throw new Error('没有收到「Siri」校准录音，请再读一次。')
    if (!payload?.negativePcm) throw new Error('没有收到普通句子的校准录音，请再读一次。')
    const positive = pcmToBuffer(payload?.positivePcm)
    const negative = pcmToBuffer(payload?.negativePcm)
    if (!positive.length || positive.length % 2 !== 0) throw new Error('没有收到「Siri」校准录音，请再读一次。')
    if (!negative.length || negative.length % 2 !== 0) throw new Error('没有收到普通句子的校准录音，请再读一次。')
    if (positive.length > 16000 * 2 * 25 || negative.length > 16000 * 2 * 25) throw new Error('校准录音太长了，每段请控制在 20 秒以内。')
    if (!this.proc) this.start()
    await this._waitReady(this.readyTimeoutMs)
    if (Number(payload?.sampleRate || 16000) !== 16000) throw new Error('校准录音必须是 16 kHz 单声道。')
    const result = await this._request({
      type: 'calibrate',
      positivesBase64: positive.toString('base64'),
      negativesBase64: negative.toString('base64'),
      sampleRate: 16000,
    }, 180000)
    if (result && result.ok) {
      this.log('KWS calibrated', {
        threshold: result.profile?.threshold, variantSet: result.profile?.variantSet,
        stats: result.profile?.stats, analyzedMs: result.evaluation?.analyzedMs,
      })
      this._fileLog('KWS calibrated ' + JSON.stringify({
        threshold: result.profile?.threshold, variantSet: result.profile?.variantSet,
        stats: result.profile?.stats, analyzedMs: result.evaluation?.analyzedMs,
      }))
    }
    return result
  }

  /**
   * Siri 2.5 personal wake learning: ask the worker to extract one compact
   * acoustic template (MFCC sequence, no audio) from a short 16 kHz PCM clip.
   * Main appends it to the persisted personal model; this call does not gate
   * wake detection by itself.
   */
  async extractSample(payload) {
    if (!payload?.pcm) throw new Error('没有收到学习录音，请再录一次。')
    const pcm = pcmToBuffer(payload.pcm)
    if (!pcm.length || pcm.length % 2 !== 0) throw new Error('学习录音格式不对，请再录一次。')
    if (pcm.length < 16000 * 2 * 0.45) throw new Error(payload.kind === 'negative' ? '这条反例太短了，再录一次吧。' : '这句太短了。自然叫一声「Siri」，再试一次。')
    if (pcm.length > 16000 * 2 * 8) throw new Error('这句录音太长了，每一句请控制在 8 秒以内。')
    if (Number(payload?.sampleRate || 16000) !== 16000) throw new Error('学习录音必须是 16 kHz 单声道。')
    if (!this.proc) this.start()
    await this._waitReady(this.readyTimeoutMs)
    return await this._request({
      type: 'extractSample',
      pcm16base64: pcm.toString('base64'),
      sampleRate: 16000,
      kind: payload?.kind === 'negative' ? 'negative' : 'positive',
    }, 30000)
  }

  _request(message, timeoutMs) {
    const id = 'kws-' + crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return
        this.pending.delete(id)
        this._fileLog('KWS request timeout ' + JSON.stringify({ type: message.type, timeoutMs }))
        reject(new Error('声学唤醒引擎响应超时。'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.proc.stdin.write(JSON.stringify({ id, ...message }) + '\n')
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new Error('声学唤醒引擎暂时没法接收声音。'))
      }
    })
  }

  stop() {
    this.stopping = true
    this._rejectPending(new Error('声学唤醒已停止。'))
    this._rejectWaiters(new Error('声学唤醒已停止。'))
    const proc = this.proc
    this.proc = null
    this.ready = false
    this.starting = false
    this.info = null
    if (proc) { try { proc.kill() } catch { /* ignore */ } }
  }
}

module.exports = { KwsService }
