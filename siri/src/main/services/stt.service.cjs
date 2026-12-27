'use strict'

const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const crypto = require('node:crypto')

function pcmToBuffer(pcm) {
  if (pcm instanceof ArrayBuffer) return Buffer.from(new Uint8Array(pcm))
  if (ArrayBuffer.isView(pcm)) return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  if (pcm && pcm.type === 'Buffer' && Array.isArray(pcm.data)) return Buffer.from(pcm.data)
  if (typeof pcm === 'string') return Buffer.from(pcm, 'base64')
  if (pcm && typeof pcm === 'object' && pcm.buffer) return Buffer.from(new Uint8Array(pcm.buffer))
  throw new Error('没有收到音频数据。')
}

/**
 * SenseVoice worker client. Requests made while the 240 MB model is still
 * loading wait for readiness instead of failing, which makes wake-word startup
 * and a fast first voice command reliable.
 */
class SttService extends EventEmitter {
  constructor({ nodeExe, script, cwd, env, logFile, log, readyTimeoutMs = 60000 }) {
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
    this.pending = new Map()
    this.readyWaiters = new Set()
  }

  health() {
    return { ready: this.ready, starting: this.starting, pending: this.pending.size, pid: this.proc?.pid || null }
  }

  start() {
    if (this.proc || this.stopping) return
    this.starting = true
    this.log('starting STT worker')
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
      this.log('STT spawn failed:', error?.message || error)
      this._rejectWaiters(new Error('语音识别组件暂时不可用。'))
      return
    }
    const child = this.proc
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    readline.createInterface({ input: child.stdout }).on('line', line => {
      const trimmed = line.trim()
      if (!trimmed) return
      try { this._handle(JSON.parse(trimmed)) } catch { this.logFile?.raw(trimmed) }
    })
    child.stderr.on('data', chunk => {
      for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) this.logFile?.raw(line)
    })
    child.on('error', error => {
      this.log('STT process error:', error?.message || error)
      this.logFile?.raw('process error: ' + String(error?.message || error))
    })
    child.on('exit', (code, signal) => {
      if (this.proc !== child) return
      this.proc = null
      this.ready = false
      this.starting = false
      this.log('STT exited', { code, signal })
      this._rejectPending(new Error('语音识别组件刚刚退出了，再说一次好吗？'))
      this._rejectWaiters(new Error('语音识别组件刚刚退出了，再说一次好吗？'))
      this.emit('state', { ready: false, starting: false })
    })
    this.emit('state', { ready: false, starting: true })
  }

  _handle(message) {
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') {
      this.ready = true
      this.starting = false
      this.log('STT ready', message.model || '')
      for (const waiter of this.readyWaiters) waiter.resolve()
      this.readyWaiters.clear()
      this.emit('ready', message)
      this.emit('state', { ready: true, starting: false })
      return
    }
    const id = message.id
    if (id && this.pending.has(id)) {
      const pending = this.pending.get(id)
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (message.type === 'error' || message.error) pending.reject(new Error(message.message || message.error || '语音识别没有成功'))
      else {
        const result = {
          text: String(message.text || '').trim(),
          ms: Number.isFinite(message.ms) ? message.ms : null,
          audioMs: message.audioMs ?? null,
          vadUsed: message.vadUsed ?? null,
          silence: !!message.silence,
        }
        pending.resolve(result)
      }
      return
    }
    if (message.type === 'error') this.log('STT error:', message.message || '')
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

  _waitReady(timeoutMs) {
    if (this.ready) return Promise.resolve()
    if (!this.proc) this.start()
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => { clearTimeout(waiter.timer); this.readyWaiters.delete(waiter); resolve() },
        reject: (error) => { clearTimeout(waiter.timer); this.readyWaiters.delete(waiter); reject(error) },
        timer: setTimeout(() => waiter.reject(new Error('语音识别还在加载，请再稍等一下。')), timeoutMs),
      }
      this.readyWaiters.add(waiter)
    })
  }

  async transcribe(payload) {
    const audio = pcmToBuffer(payload?.pcm)
    if (!audio.length) throw new Error('没有听到声音，再说一次好吗？')
    if (audio.length > 16 * 16000 * 2) throw new Error('这段话有点长，我们一次说短一点好吗？')
    if (!this.proc) this.start()
    await this._waitReady(this.readyTimeoutMs)
    const id = 'stt-' + crypto.randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error('语音识别等得有点久，再说一次试试？'))
        }
      }, 45000)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.proc.stdin.write(JSON.stringify({
          type: 'transcribe',
          id,
          pcm16base64: audio.toString('base64'),
          sampleRate: Number(payload?.sampleRate) || 16000,
          language: payload?.language || 'auto',
        }) + '\n')
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(new Error('语音识别暂时没法接收声音。'))
      }
    })
  }

  stop() {
    this.stopping = true
    this._rejectPending(new Error('语音识别已停止。'))
    this._rejectWaiters(new Error('语音识别已停止。'))
    const proc = this.proc
    this.proc = null
    this.ready = false
    this.starting = false
    if (proc) { try { proc.kill() } catch { /* ignore */ } }
  }
}

module.exports = { SttService, pcmToBuffer }
