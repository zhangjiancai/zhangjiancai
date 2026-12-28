'use strict'

/**
 * Siri 2.5 settings schema (TTS driver + persisted wake calibration + personal wake learning).
 * Pure functions, no Electron dependencies, unit-testable from Node.
 */

const wakePersonal = require('../../voice/wake-personal.cjs')

const DEFAULT_KWS_THRESHOLD = 0.15
const KWS_VARIANT_SETS = Object.freeze([
  Object.freeze({ id: 'base', label: '标准 18 个发音', keywordsCount: 18, extraCount: 0 }),
  Object.freeze({ id: 'prefix_sir', label: '18 个发音 + sir 前缀', keywordsCount: 19, extraCount: 1 }),
])

/** Siri 2.5 · 情景卡：请用户在这些真实情况下自然叫「Siri」，不规定读法。 */
const WAKE_SCENARIOS = Object.freeze([
  Object.freeze({ id: 'normal', label: '平常叫一声', hint: '安静时，用平时说话的音量叫一声「Siri」。' }),
  Object.freeze({ id: 'soft', label: '小声叫', hint: '压低声音，像夜里轻轻叫它一声「Siri」。' }),
  Object.freeze({ id: 'far', label: '隔远一点', hint: '离开电脑一两步，或者转头朝远处叫「Siri」。' }),
  Object.freeze({ id: 'fast', label: '着急时叫', hint: '语速快一点、连着叫一声「Siri」。' }),
  Object.freeze({ id: 'slow', label: '慢一点叫', hint: '放松、拖长一点地叫「Siri」。' }),
  Object.freeze({ id: 'tired', label: '刚睡醒叫', hint: '用慵懒、含糊一点的声音叫「Siri」。' }),
  Object.freeze({ id: 'bright', label: '提高音调', hint: '开心一点、提高音调叫一声「Siri」。' }),
  Object.freeze({ id: 'noisy', label: '有背景声时叫', hint: '开着音乐或电视（或旁边有人说话）时，再叫「Siri」。' }),
  Object.freeze({ id: 'walking', label: '走动着叫', hint: '边走边叫，或身体晃动时叫「Siri」。' }),
])

/** Validate/sanitize the calibration profile saved in state.json. Returns null when unset/invalid. */
function normalizeKwsProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const threshold = Number(raw.threshold)
  if (!Number.isFinite(threshold) || threshold < 0.05 || threshold > 0.5) return null
  const variant = KWS_VARIANT_SETS.find(v => v.id === raw.variantSet) || KWS_VARIANT_SETS[0]
  let stats = null
  if (raw.stats && typeof raw.stats === 'object' && !Array.isArray(raw.stats)) {
    const num = (key) => (Number.isFinite(Number(raw.stats[key])) ? Number(raw.stats[key]) : 0)
    const lat = Number(raw.stats.avgLatencyMs)
    stats = {
      positivesDetected: Math.max(0, Math.round(num('positivesDetected'))),
      positivesTotal: Math.max(0, Math.round(num('positivesTotal'))),
      negativesFalse: Math.max(0, Math.round(num('negativesFalse'))),
      negativesTotal: Math.max(0, Math.round(num('negativesTotal'))),
      reward: Math.round(num('reward') * 100) / 100,
      avgLatencyMs: raw.stats.avgLatencyMs !== null && raw.stats.avgLatencyMs !== undefined && Number.isFinite(lat) ? Math.round(lat) : null,
    }
  }
  const rounds = Number.isInteger(Number(raw.rounds)) && Number(raw.rounds) >= 0 ? Math.round(Number(raw.rounds)) : 0
  const result = {
    threshold: Math.round(threshold * 1000) / 1000,
    variantSet: variant.id,
    variantLabel: variant.label,
    keywordsCount: variant.keywordsCount,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : null,
    rounds,
    stats,
  }
  const personal = wakePersonal.normalizePersonal(raw.personal)
  if (personal) result.personal = personal
  return result
}

function defaultKwsProfile() {
  const variant = KWS_VARIANT_SETS[0]
  return {
    threshold: DEFAULT_KWS_THRESHOLD,
    variantSet: variant.id,
    variantLabel: variant.label,
    keywordsCount: variant.keywordsCount,
    updatedAt: null,
    rounds: 0,
    stats: null,
  }
}

// ---------------------------------------------------------------------------
// TTS driver settings
// ---------------------------------------------------------------------------

const TTS_MODES = Object.freeze([
  Object.freeze({ id: 'auto', label: '自动', hint: '在线神经音色优先；失败时回退本机语音' }),
  Object.freeze({ id: 'edge', label: '仅在线神经', hint: '只用在线神经音色；失败不朗读，不会降级成机器人声' }),
  Object.freeze({ id: 'local', label: '本机语音', hint: '离线可用；音色取决于 Windows 已安装的语音' }),
])

// Verified against msedge-tts getVoices() on 2026-12-28 (14 zh-* voices).
const EDGE_VOICES = Object.freeze([
  Object.freeze({ id: 'zh-CN-XiaoxiaoNeural', label: '晓晓', gender: '女', locale: 'zh-CN', hint: '温暖自然 · 推荐' }),
  Object.freeze({ id: 'zh-CN-XiaoyiNeural', label: '晓伊', gender: '女', locale: 'zh-CN', hint: '活泼明亮' }),
  Object.freeze({ id: 'zh-CN-YunjianNeural', label: '云健', gender: '男', locale: 'zh-CN', hint: '沉稳有力' }),
  Object.freeze({ id: 'zh-CN-YunxiNeural', label: '云希', gender: '男', locale: 'zh-CN', hint: '阳光年轻' }),
  Object.freeze({ id: 'zh-CN-YunyangNeural', label: '云扬', gender: '男', locale: 'zh-CN', hint: '清晰播报' }),
  Object.freeze({ id: 'zh-CN-YunxiaNeural', label: '云夏', gender: '男', locale: 'zh-CN', hint: '少年感' }),
  Object.freeze({ id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北', gender: '女', locale: 'zh-CN', hint: '东北口音 · 爽朗' }),
  Object.freeze({ id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮', gender: '女', locale: 'zh-CN', hint: '陕西口音 · 亲切' }),
  Object.freeze({ id: 'zh-TW-HsiaoChenNeural', label: '曉臻', gender: '女', locale: 'zh-TW', hint: '台湾口音 · 温和' }),
  Object.freeze({ id: 'zh-TW-HsiaoYuNeural', label: '曉雨', gender: '女', locale: 'zh-TW', hint: '台湾口音 · 轻快' }),
  Object.freeze({ id: 'zh-TW-YunJheNeural', label: '雲哲', gender: '男', locale: 'zh-TW', hint: '台湾口音 · 沉稳' }),
  Object.freeze({ id: 'zh-HK-HiuMaanNeural', label: '曉曼', gender: '女', locale: 'zh-HK', hint: '粤语 · 温柔' }),
  Object.freeze({ id: 'zh-HK-HiuGaaiNeural', label: '曉佳', gender: '女', locale: 'zh-HK', hint: '粤语 · 明亮' }),
  Object.freeze({ id: 'zh-HK-WanLungNeural', label: '雲龍', gender: '男', locale: 'zh-HK', hint: '粤语 · 稳重' }),
])

const DEFAULT_TTS_SETTINGS = Object.freeze({
  mode: 'auto',
  edgeVoice: 'zh-CN-XiaoxiaoNeural',
  localVoice: 'Microsoft Huihui Desktop',
  rate: 0.93,
  pitchHz: 0,
  volume: 1.0,
})

const TTS_LIMITS = Object.freeze({
  rate: Object.freeze([0.7, 1.3]),
  pitchHz: Object.freeze([-20, 20]),
  volume: Object.freeze([0.5, 1.5]),
})

function ttsError(message) {
  const error = new Error(message)
  error.code = 'TTS_SETTINGS_INVALID'
  return error
}

function normalizeLocalVoiceList(localVoices) {
  if (!Array.isArray(localVoices)) return null
  return localVoices.filter(v => v && typeof v.id === 'string' && v.id).map(v => ({
    id: v.id,
    label: String(v.label || v.id),
    locale: String(v.locale || ''),
    gender: String(v.gender || ''),
    hint: String(v.hint || 'Windows 本机语音'),
  }))
}

/**
 * Merge/validate TTS settings. `strict` throws Chinese user-facing errors (used
 * by setTtsSettings/ttsPreview); non-strict silently falls back (used at boot).
 */
function normalizeTtsSettings(raw, { fallback = DEFAULT_TTS_SETTINGS, strict = false, localVoices = null } = {}) {
  const base = { ...DEFAULT_TTS_SETTINGS, ...(fallback && typeof fallback === 'object' ? fallback : {}) }
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const pick = key => (src[key] !== undefined ? src[key] : base[key])
  const locals = normalizeLocalVoiceList(localVoices)
  const localIds = locals ? locals.map(v => v.id) : null

  let mode = pick('mode')
  if (!TTS_MODES.some(m => m.id === mode)) {
    if (strict) throw ttsError('朗读驱动只能是自动、仅在线神经或本机语音。')
    mode = base.mode
  }

  let edgeVoice = pick('edgeVoice')
  if (!EDGE_VOICES.some(v => v.id === edgeVoice)) {
    if (strict) throw ttsError('所选在线音色不可用，请重新选择。')
    edgeVoice = base.edgeVoice
    if (!EDGE_VOICES.some(v => v.id === edgeVoice)) edgeVoice = DEFAULT_TTS_SETTINGS.edgeVoice
  }

  let localVoice = typeof pick('localVoice') === 'string' ? pick('localVoice').trim() : ''
  if (!localVoice && !strict) localVoice = base.localVoice || DEFAULT_TTS_SETTINGS.localVoice
  if (localIds && localIds.length > 0) {
    if (!localIds.includes(localVoice)) {
      if (strict) throw ttsError('所选本机语音未安装，请重新选择。')
      if (localIds.includes(base.localVoice)) localVoice = base.localVoice
      else {
        const zh = locals.find(v => /^zh/i.test(v.locale)) || locals[0]
        localVoice = zh.id
      }
    }
  } else {
    if (!localVoice || localVoice.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9 ._()-]*$/.test(localVoice)) {
      if (strict) throw ttsError('本机语音名称无效，请重新选择。')
      localVoice = base.localVoice || DEFAULT_TTS_SETTINGS.localVoice
    }
  }

  const numeric = (key, label, unit = '') => {
    const value = Number(pick(key))
    const [min, max] = TTS_LIMITS[key]
    if (!Number.isFinite(value) || value < min || value > max) {
      if (strict) throw ttsError(`${label}需要在 ${min}${unit} 到 ${max}${unit} 之间。`)
      return Number(base[key]) || DEFAULT_TTS_SETTINGS[key]
    }
    return value
  }
  const rate = Math.round(numeric('rate', '语速', '×') * 100) / 100
  const pitchHz = Math.round(numeric('pitchHz', '音调', 'Hz'))
  const volume = Math.round(numeric('volume', '朗读音量', '×') * 100) / 100
  return { mode, edgeVoice, localVoice, rate, pitchHz, volume }
}

function formatEdgePitch(pitchHz) {
  const value = Number.isFinite(Number(pitchHz)) ? Math.round(Number(pitchHz)) : 0
  return `${value >= 0 ? '+' : ''}${value}Hz`
}

/** Public settings payload: flat saved values + engine descriptions + voice catalog. */
function publicTtsSettings(settings, { localVoices = [] } = {}) {
  const clean = normalizeTtsSettings(settings, { strict: false, localVoices })
  const locals = normalizeLocalVoiceList(localVoices) || []
  return {
    ...clean,
    modes: TTS_MODES.map(m => ({ ...m })),
    voices: {
      edge: EDGE_VOICES.map(v => ({ ...v })),
      local: locals,
    },
  }
}

function publicTtsDefaults() {
  return { ...DEFAULT_TTS_SETTINGS }
}

module.exports = {
  DEFAULT_KWS_THRESHOLD, KWS_VARIANT_SETS, WAKE_SCENARIOS, normalizeKwsProfile, defaultKwsProfile,
  TTS_MODES, EDGE_VOICES, DEFAULT_TTS_SETTINGS, TTS_LIMITS,
  normalizeTtsSettings, formatEdgePitch, publicTtsSettings, publicTtsDefaults,
}
