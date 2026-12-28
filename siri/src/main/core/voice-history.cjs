'use strict'

/**
 * Siri 2.6 · 本机语音历史（为了下一轮迭代保留真实声音）
 *
 * 用户明确要求“从我开始喊 Siri 开始，我的话需要有历史记录，以供下次迭代使用”。
 * 这里只把原始 PCM 写成本机 WAV（16 kHz mono PCM16）与可读 meta.json：
 *   <stateDir>/voice-history/interactions/<id>/{wake.wav?, command.wav, meta.json}
 *   <stateDir>/voice-history/learning/<id>/{clip.wav, meta.json}
 *
 *  - interactions：一次成功唤醒后的指令交互。wake.wav 来自 KWS worker 的内存环形
 *    缓冲（含唤醒词，约最后 2.4s）或 legacy 唤醒段；command.wav 是 VoiceIO 采集的
 *    指令。meta 存时间、模式、转写、STT 诊断，回答稍后由 publishAnswer 附上。
 *  - learning：情景学习/反例的原始录音（同一个 PCM 已在内存里提过特征；原始音频
 *    仅在本机保留供调试，不进仓库、不上传、DOCK 不读）。
 *  - 默认开启（用户需求），可在设置里关闭/清空/打开文件夹；最多保留 maxInteractions
 *    条交互与 maxLearning 条学习录音，超出删最旧。绝不记录空闲时的持续音频。
 */

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const DEFAULT_HISTORY_SETTINGS = Object.freeze({
  enabled: true,
  maxInteractions: 200,
  maxLearning: 100,
})

function historyError(message) {
  const error = new Error(message)
  error.code = 'VOICE_HISTORY_INVALID'
  return error
}

function normalizeVoiceHistorySettings(raw, { strict = false } = {}) {
  const base = { ...DEFAULT_HISTORY_SETTINGS }
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  let enabled = base.enabled
  if (src.enabled !== undefined) {
    if (typeof src.enabled !== 'boolean') {
      if (strict) throw historyError('语音历史开关只能是开或关。')
    } else enabled = src.enabled
  }
  const boundedInt = (key, min, max, label) => {
    if (src[key] === undefined) return base[key]
    const value = Number(src[key])
    if (Number.isInteger(value) && value >= min && value <= max) return value
    if (strict) throw historyError(`${label}需要在 ${min} 到 ${max} 之间。`)
    return base[key]
  }
  return {
    enabled,
    maxInteractions: boundedInt('maxInteractions', 1, 2000, '交互记录上限'),
    maxLearning: boundedInt('maxLearning', 1, 1000, '学习录音上限'),
  }
}

function asPcmBuffer(value) {
  if (!value) return null
  if (Buffer.isBuffer(value)) return value
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (typeof value === 'string' && /^[A-Za-z0-9+/=_-]+$/.test(value)) return Buffer.from(value, 'base64')
  return null
}

function pcmDurationMs(pcm, sampleRate = 16000) {
  return Math.round(((pcm?.length || 0) / 2 / sampleRate) * 1000)
}

/** 给单声道 16-bit PCM 加标准 44 字节 RIFF/WAV 头（不依赖任何外部库）。 */
function pcmToWav(pcmInput, sampleRate = 16000) {
  let pcm = asPcmBuffer(pcmInput) || Buffer.alloc(0)
  if (pcm.length % 2 !== 0) pcm = pcm.subarray(0, pcm.length - 1)
  const dataSize = pcm.length
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(dataSize, 40)
  return Buffer.concat([header, pcm])
}

function formatStamp(date) {
  // 2026-12-29T00:25:12.123Z -> 20261229T002512123 (UTC, lexicographically sortable)
  return date.toISOString().slice(0, 23).replace(/[-:]/g, '').replace('.', '')
}

function safeMeta(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const key of ['vadUsed', 'fallbackUsed', 'silence', 'segments']) {
    if (typeof raw[key] === 'boolean' || typeof raw[key] === 'number') out[key] = raw[key]
  }
  for (const key of ['ms', 'audioMs', 'language']) {
    if (typeof raw[key] === 'number' || typeof raw[key] === 'string') out[key] = raw[key]
  }
  return out
}

class VoiceHistoryStore {
  constructor({ dir, settings = () => DEFAULT_HISTORY_SETTINGS, now = () => Date.now() }) {
    if (!dir) throw new Error('VoiceHistoryStore requires dir')
    this.dir = path.resolve(dir)
    this._settings = typeof settings === 'function' ? settings : () => settings
    this._now = now
  }

  get interactionsDir() { return path.join(this.dir, 'interactions') }
  get learningDir() { return path.join(this.dir, 'learning') }

  settings() { return normalizeVoiceHistorySettings(this._settings(), { strict: false }) }

  ensureDirs() {
    fs.mkdirSync(this.interactionsDir, { recursive: true })
    fs.mkdirSync(this.learningDir, { recursive: true })
  }

  _dirs(kind) {
    const root = kind === 'learning' ? this.learningDir : this.interactionsDir
    try {
      return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()
    } catch { return [] }
  }

  _dirBytes(dir) {
    let total = 0
    let stack = [dir]
    while (stack.length) {
      const current = stack.pop()
      let entries = []
      try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) stack.push(full)
        else { try { total += fs.statSync(full).size } catch { /* ignore */ } }
      }
    }
    return total
  }

  info() {
    const settings = this.settings()
    const interactions = this._dirs('interactions')
    const learning = this._dirs('learning')
    let bytes = 0
    try { bytes = this._dirBytes(this.dir) } catch { bytes = 0 }
    return {
      enabled: settings.enabled,
      dir: this.dir,
      interactions: interactions.length,
      learning: learning.length,
      entries: interactions.length + learning.length,
      bytes,
      maxInteractions: settings.maxInteractions,
      maxLearning: settings.maxLearning,
    }
  }

  _newId(date) {
    return `${formatStamp(date)}-${crypto.randomBytes(3).toString('hex')}`
  }

  _prune(kind, max) {
    const dirs = this._dirs(kind)
    while (dirs.length > max) {
      const oldest = dirs.shift()
      try { fs.rmSync(path.join(kind === 'learning' ? this.learningDir : this.interactionsDir, oldest), { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  /**
   * Save one command interaction. `wakePcm`/`commandPcm` are raw 16 kHz mono PCM16.
   * Returns `{ok:false, disabled:true}` when history is off (no files written).
   */
  saveInteraction({ wakePcm = null, commandPcm, transcript = '', mode = 'kws', source = 'wake', stt = null, at = null } = {}) {
    const settings = this.settings()
    if (!settings.enabled) return { ok: false, disabled: true }
    const command = asPcmBuffer(commandPcm)
    if (!command || command.length < 2) throw historyError('没有收到可保存的指令录音。')
    const wake = asPcmBuffer(wakePcm)
    const date = at ? new Date(at) : new Date(this._now())
    const id = this._newId(date)
    const entryDir = path.join(this.interactionsDir, id)
    fs.mkdirSync(entryDir, { recursive: true })
    let wakeInfo = null
    if (wake && wake.length >= 2) {
      const trimmed = wake.length % 2 === 0 ? wake : wake.subarray(0, wake.length - 1)
      fs.writeFileSync(path.join(entryDir, 'wake.wav'), pcmToWav(trimmed, 16000))
      wakeInfo = { file: 'wake.wav', ms: pcmDurationMs(trimmed), bytes: trimmed.length }
    }
    const cmd = command.length % 2 === 0 ? command : command.subarray(0, command.length - 1)
    fs.writeFileSync(path.join(entryDir, 'command.wav'), pcmToWav(cmd, 16000))
    const meta = {
      id,
      kind: 'interaction',
      createdAt: date.toISOString(),
      mode: String(mode || 'kws').slice(0, 20),
      source: wakeInfo ? 'wake' : 'manual',
      transcript: String(transcript || '').slice(0, 4000),
      answer: null,
      answerAt: null,
      wake: wakeInfo,
      command: { file: 'command.wav', ms: pcmDurationMs(cmd), bytes: cmd.length },
      stt: safeMeta(stt),
    }
    fs.writeFileSync(path.join(entryDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
    this._prune('interactions', settings.maxInteractions)
    return { ok: true, id, dir: entryDir, meta }
  }

  _findInteractionDir(id) {
    if (typeof id !== 'string' || !/^[0-9A-Za-z-]{8,80}$/.test(id)) return null
    const dir = path.join(this.interactionsDir, id)
    return fs.existsSync(path.join(dir, 'meta.json')) ? dir : null
  }

  updateInteractionAnswer(id, answer, at = null) {
    const dir = this._findInteractionDir(id)
    if (!dir) return false
    try {
      const metaPath = path.join(dir, 'meta.json')
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
      meta.answer = String(answer ?? '').slice(0, 12000)
      meta.answerAt = new Date(at || this._now()).toISOString()
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')
      return true
    } catch { return false }
  }

  saveLearning({ sampleKind = 'positive', scenario = 'normal', scenarioLabel = '', pcm, sample = null, at = null } = {}) {
    const settings = this.settings()
    if (!settings.enabled) return { ok: false, disabled: true }
    const clip = asPcmBuffer(pcm)
    if (!clip || clip.length < 2) throw historyError('没有收到可保存的学习录音。')
    const date = at ? new Date(at) : new Date(this._now())
    const id = this._newId(date)
    const entryDir = path.join(this.learningDir, id)
    fs.mkdirSync(entryDir, { recursive: true })
    const buf = clip.length % 2 === 0 ? clip : clip.subarray(0, clip.length - 1)
    fs.writeFileSync(path.join(entryDir, 'clip.wav'), pcmToWav(buf, 16000))
    const meta = {
      id,
      kind: 'learning',
      createdAt: date.toISOString(),
      sampleKind: sampleKind === 'negative' ? 'negative' : 'positive',
      scenario: String(scenario || 'normal').slice(0, 30),
      scenarioLabel: String(scenarioLabel || '').slice(0, 60),
      clip: { file: 'clip.wav', ms: pcmDurationMs(buf), bytes: buf.length },
      features: sample ? { encoding: sample.encoding || null, frames: sample.frames ?? null, dims: sample.dims ?? null, ms: sample.ms ?? null } : null,
    }
    fs.writeFileSync(path.join(entryDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
    this._prune('learning', settings.maxLearning)
    return { ok: true, id, dir: entryDir, meta }
  }

  clear() {
    for (const dir of [this.interactionsDir, this.learningDir]) {
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    this.ensureDirs()
    return this.info()
  }
}

module.exports = {
  DEFAULT_HISTORY_SETTINGS,
  normalizeVoiceHistorySettings,
  pcmToWav,
  pcmDurationMs,
  VoiceHistoryStore,
}
