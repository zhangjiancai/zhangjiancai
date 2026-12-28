'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { spawn } = require('node:child_process')
const { DEFAULT_TTS_SETTINGS, normalizeTtsSettings, formatEdgePitch } = require('../core/settings.cjs')

function speechFriendlyText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '（这里有一段代码，我放在屏幕上了。）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~>#|]/g, '')
    .replace(/\[(?:\d+|[\w-]+)\]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function clipSpeechText(text, limit = 1200) {
  if (text.length <= limit) return text
  const slice = text.slice(0, limit)
  const cut = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'), slice.lastIndexOf('；'))
  return (cut > limit * 0.5 ? slice.slice(0, cut + 1) : slice).trim()
}

/** Text-to-speech service: natural online voice with local system-speech fallback. */
class SpeechService {
  constructor({ root, log, maxChars = 1200 }) {
    this.root = root
    this.log = log || (() => {})
    this.maxChars = maxChars
    this.modulePromise = null
    this.seq = 0
    this.localVoicesPromise = null
  }

  health() {
    return { loaded: !!this.modulePromise, seq: this.seq }
  }

  _module() {
    if (!this.modulePromise) {
      const candidates = [
        path.join(this.root, 'src', 'voice', 'tts.mjs'),
        path.join(this.root, 'src', 'voice', 'index.mjs'),
      ]
      const script = candidates.find(candidate => fs.existsSync(candidate))
      if (!script) return Promise.reject(new Error('语音合成组件还没准备好。'))
      this.modulePromise = import(pathToFileURL(script).href)
    }
    return this.modulePromise
  }

  /** Enumerate installed Windows System.Speech voices (cached; ASCII PS script). */
  listLocalVoices() {
    if (!this.localVoicesPromise) this.localVoicesPromise = this._readLocalVoices().catch((error) => {
      this.log('list local TTS voices failed', { error: error?.message || String(error) })
      return this._fallbackLocalVoices()
    })
    return this.localVoicesPromise
  }

  _fallbackLocalVoices() {
    return [{
      id: DEFAULT_TTS_SETTINGS.localVoice,
      label: DEFAULT_TTS_SETTINGS.localVoice,
      locale: 'zh-CN', gender: '女', hint: 'Windows 本机语音（默认）',
    }]
  }

  _readLocalVoices() {
    return new Promise((resolve, reject) => {
      const script = path.join(this.root, 'src', 'voice', 'list-sapi-voices.ps1')
      if (!fs.existsSync(script)) { reject(new Error('本机语音列表脚本不存在。')); return }
      const powershell = process.env.SIRI_POWERSHELL || (process.env.SystemRoot
        ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        : 'powershell.exe')
      let child
      try {
        child = spawn(powershell, [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
        ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) { reject(error); return }
      let stdout = '', stderr = '', settled = false
      const finish = (error, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error); else resolve(value)
      }
      const timer = setTimeout(() => {
        try { child.kill() } catch { /* ignore */ }
        finish(new Error('读取本机语音超时。'))
      }, 15000)
      timer.unref?.()
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-131072) })
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16384) })
      child.once('error', finish)
      child.once('close', (code) => {
        if (code !== 0) { finish(new Error(`本机语音枚举失败：${stderr.trim().slice(-400) || code}`)); return }
        try {
          const parsed = JSON.parse(stdout.trim() || '[]')
          const list = (Array.isArray(parsed) ? parsed : [parsed]).filter(v => v && v.name).map(v => ({
            id: String(v.name),
            label: String(v.name),
            locale: String(v.culture || ''),
            gender: String(v.gender).toLowerCase() === 'female' ? '女' : String(v.gender).toLowerCase() === 'male' ? '男' : '—',
            hint: 'Windows 本机语音',
          }))
          finish(null, list.length ? list : this._fallbackLocalVoices())
        } catch (error) { reject(new Error(`本机语音列表无法解析：${error.message}`)) }
      })
    })
  }

  async synthesize(payload, { autoSpeak = true, ttsSettings = null } = {}) {
    const raw = String(payload?.text || '').trim()
    if (!raw) throw new Error('没有可以朗读的内容。')
    if (!autoSpeak && !payload?.force) return { skipped: true, reason: 'autoSpeak-off' }
    const text = clipSpeechText(speechFriendlyText(raw), this.maxChars)
    if (!text) throw new Error('没有可以朗读的内容。')
    const seq = this.seq
    const mod = await this._module()
    const fn = mod.synthesizeTTS || mod.synthesize || mod.default?.synthesizeTTS || mod.default
    if (typeof fn !== 'function') throw new Error('语音合成组件接口不完整。')
    const tts = normalizeTtsSettings(ttsSettings, { fallback: DEFAULT_TTS_SETTINGS, strict: false })
    const options = {
      rate: tts.rate,
      fallbackVoice: tts.localVoice,
    }
    if (tts.mode === 'local') {
      // Offline System.Speech directly; never touches the network.
      options.offline = true
    } else {
      options.voice = tts.edgeVoice
      options.pitch = formatEdgePitch(tts.pitchHz)
      options.fallback = tts.mode === 'auto'
    }
    const result = await fn(text, options)
    if (seq !== this.seq) return { skipped: true, reason: 'interrupted' }
    if (!result || !result.audio) throw new Error('语音合成没有返回声音。')
    const buffer = Buffer.isBuffer(result.audio) ? result.audio : Buffer.from(result.audio)
    if (!buffer.length) throw new Error('语音合成返回了空声音。')
    this.log('synthesized', {
      engine: result.engine || 'unknown',
      voice: result.voice || voiceName,
      format: result.format || 'mp3',
      bytes: buffer.length,
      ms: result.ms,
      fallback: !!result.fallbackUsed,
      mode: tts.mode,
    })
    return {
      id: 'speech-' + crypto.randomUUID(),
      audio: new Uint8Array(buffer),
      format: result.format || 'mp3',
      engine: result.engine || 'unknown',
      voice: result.voice || voiceName,
    }
  }

  /** Invalidate any in-flight synthesis; renderer also stops its local audio. */
  stop() {
    this.seq += 1
  }
}

module.exports = { SpeechService, speechFriendlyText, clipSpeechText }
