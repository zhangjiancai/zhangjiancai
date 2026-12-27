'use strict'

const { EventEmitter } = require('node:events')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const crypto = require('node:crypto')

/**
 * Owns the DSH SDK bridge child process. It is deliberately independent from
 * Electron so it can be unit-tested and swapped for another reasoning backend.
 *
 * Events: ready, status, final, error, cancelled, session, state, exit.
 */
class BrainService extends EventEmitter {
  constructor({ nodeExe, script, cwd, env, logFile, log, watchdogMs = 240000 }) {
    super()
    this.nodeExe = nodeExe
    this.script = script
    this.cwd = cwd
    this.env = env
    this.logFile = logFile
    this.log = log || (() => {})
    this.watchdogMs = watchdogMs
    this.proc = null
    this.ready = false
    this.starting = false
    this.stopping = false
    this.pending = []
    this.activeIds = new Set()
    this.activeId = null
    this.watchdog = null
    this.restartTimer = null
    this.restartAttempts = 0
  }

  health() {
    return { ready: this.ready, starting: this.starting, active: this.activeIds.size, pid: this.proc?.pid || null }
  }

  start() {
    if (this.stopping || this.proc) return
    this.starting = true
    this.emit('state', { ready: false, starting: true })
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
      this.log('spawn failed:', error?.message || error)
      this._scheduleRestart()
      return
    }
    const child = this.proc
    this.log('brain process started pid=' + (child.pid || '?'))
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
      this.log('process error:', error?.message || error)
      this.logFile?.raw('process error: ' + String(error?.message || error))
    })
    child.on('exit', (code, signal) => this._onExit(child, code, signal))
  }

  _onExit(child, code, signal) {
    if (this.proc !== child) return
    this.proc = null
    const wasReady = this.ready
    this.ready = false
    this.starting = false
    this._clearWatchdog()
    this.log('brain exited', { code, signal, wasReady, stopping: this.stopping })
    this.emit('state', { ready: false, starting: false })
    const active = [...this.activeIds]
    this.activeIds.clear()
    this.activeId = null
    this.pending = []
    for (const id of active) {
      this.emit('error', { id, message: '和 DSH 的连接刚刚断开了。我重新连一下，再问我一次好吗？', code: 'dsh-exit' })
    }
    this.emit('exit', { code, signal, wasReady, unexpected: !this.stopping })
    if (!this.stopping) this._scheduleRestart()
  }

  _scheduleRestart(delayMs) {
    if (this.stopping || this.restartTimer) return
    this.restartAttempts += 1
    const wait = delayMs ?? Math.min(8000, 600 * 2 ** Math.min(4, this.restartAttempts - 1))
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.start()
    }, wait)
  }

  _send(payload) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return false
    try {
      this.proc.stdin.write(JSON.stringify(payload) + '\n')
      return true
    } catch (error) {
      this.log('send failed:', error?.message || error)
      return false
    }
  }

  _clearWatchdog() {
    if (this.watchdog) { clearTimeout(this.watchdog); this.watchdog = null }
  }

  _armWatchdog() {
    this._clearWatchdog()
    this.watchdog = setTimeout(() => {
      this.watchdog = null
      if (!this.activeIds.size) return
      const ids = [...this.activeIds]
      this.activeIds.clear()
      this.activeId = null
      this.pending = []
      if (ids.length) this._send({ type: 'cancel', id: ids[ids.length - 1] })
      for (const id of ids) {
        this.emit('error', { id, message: 'DSH 想得有点久，我先停在这里。你可以稍后再问我。', code: 'dsh-timeout' })
      }
    }, this.watchdogMs)
  }

  ask({ id, text, sessionId }) {
    this.activeIds.add(id)
    const request = { type: 'ask', id, text, ...(sessionId ? { sessionId } : {}) }
    if (!this.proc && !this.stopping) this.start()
    if (this.proc && this.ready) {
      if (!this._send(request)) {
        this.activeIds.delete(id)
        this.emit('error', { id, message: 'DSH 的连接还没有准备好。稍等一下再问我一次好吗？', code: 'dsh-send' })
        return
      }
      if (!this.activeId) this.activeId = id
    } else {
      this.pending.push(request)
      this.emit('status', { id, state: 'warming', detail: this.proc ? '正在唤醒 DSH…' : '正在启动 DSH…' })
    }
    this._armWatchdog()
  }

  _flushPending() {
    const queued = this.pending.splice(0)
    for (const payload of queued) {
      if (!this._send(payload)) {
        this.activeIds.delete(payload.id)
        this.emit('error', { id: payload.id, message: 'DSH 刚刚离开了一下，我还在重新连接。', code: 'dsh-send' })
        continue
      }
      if (!this.activeId) this.activeId = payload.id
    }
  }

  _handle(message) {
    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'ready':
        this.ready = true
        this.starting = false
        this.restartAttempts = 0
        this.log('brain ready:', message.detail || '')
        this.emit('ready', message)
        this.emit('state', { ready: true, starting: false })
        this._flushPending()
        break
      case 'status':
        this.emit('status', { id: message.id || null, state: message.state, detail: message.detail || null })
        break
      case 'final':
        if (!this.activeIds.has(message.id)) {
          this.log('ignoring stale final', message.id || '')
          break
        }
        this.activeIds.delete(message.id)
        if (this.activeId === message.id) this.activeId = null
        if (!this.activeIds.size) this._clearWatchdog()
        this.emit('final', message)
        break
      case 'error': {
        if (message.id && !this.activeIds.has(message.id)) {
          this.log('ignoring stale error', message.id)
          break
        }
        if (message.id) this.activeIds.delete(message.id)
        if (!message.id || this.activeId === message.id) this.activeId = null
        if (!this.activeIds.size) this._clearWatchdog()
        this.emit('error', { id: message.id || null, message: message.message || 'DSH error', code: message.code || 'dsh' })
        break
      }
      case 'cancelled':
        if (message.id && this.activeIds.has(message.id)) {
          this.activeIds.delete(message.id)
          if (this.activeId === message.id) this.activeId = null
          this.emit('cancelled', { id: message.id })
        }
        break
      case 'newSession':
      case 'session':
        this.emit('session', message)
        break
      default:
        break
    }
  }

  /** Cancel one active or queued question. Emits `cancelled` exactly once. */
  cancel(id) {
    if (!id || !this.activeIds.has(id)) return false
    this.activeIds.delete(id)
    const pendingIndex = this.pending.findIndex(item => item.id === id)
    if (pendingIndex >= 0) {
      this.pending.splice(pendingIndex, 1)
    } else if (this.activeId === id) {
      this.activeId = null
      this._send({ type: 'cancel', id })
    }
    if (!this.activeIds.size) this._clearWatchdog()
    this.emit('cancelled', { id })
    return true
  }

  cancelAll() {
    const ids = [...this.activeIds]
    if (!ids.length) return []
    this.activeIds.clear()
    const hadInFlight = this.pending.length === 0 || Boolean(this.activeId)
    const inFlightId = this.activeId || ids[ids.length - 1]
    this.pending = []
    this.activeId = null
    this._clearWatchdog()
    if (hadInFlight && this.ready) this._send({ type: 'cancel', id: inFlightId })
    for (const id of ids) this.emit('cancelled', { id })
    return ids
  }

  newSession() {
    this.cancelAll()
    if (this.ready) this._send({ type: 'newSession', id: 'new-' + crypto.randomUUID() })
  }

  retry() {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    this.restartAttempts = 0
    const old = this.proc
    this.proc = null
    this.ready = false
    this.starting = false
    this.stopping = false
    this._clearWatchdog()
    if (old) { try { old.kill() } catch { /* ignore */ } }
    this.emit('state', { ready: false, starting: false })
    this.start()
  }

  stop() {
    this.stopping = true
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    this._clearWatchdog()
    this.activeIds.clear()
    this.pending = []
    this.activeId = null
    const proc = this.proc
    this.proc = null
    this.ready = false
    this.starting = false
    if (proc) { try { proc.kill() } catch { /* ignore */ } }
  }
}

module.exports = { BrainService }
