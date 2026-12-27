'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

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

  async synthesize(payload, { autoSpeak = true, voiceName = 'zh-CN-XiaoxiaoNeural' } = {}) {
    const raw = String(payload?.text || '').trim()
    if (!raw) throw new Error('没有可以朗读的内容。')
    if (!autoSpeak && !payload?.force) return { skipped: true, reason: 'autoSpeak-off' }
    const text = clipSpeechText(speechFriendlyText(raw), this.maxChars)
    if (!text) throw new Error('没有可以朗读的内容。')
    const seq = this.seq
    const mod = await this._module()
    const fn = mod.synthesizeTTS || mod.synthesize || mod.default?.synthesizeTTS || mod.default
    if (typeof fn !== 'function') throw new Error('语音合成组件接口不完整。')
    const result = await fn(text, {
      voice: voiceName,
      ...(payload?.rate !== undefined ? { rate: payload.rate } : {}),
      ...(payload?.pitch !== undefined ? { pitch: payload.pitch } : {}),
    })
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
