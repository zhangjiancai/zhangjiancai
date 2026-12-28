import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_KWS_THRESHOLD, KWS_VARIANT_SETS, normalizeKwsProfile, defaultKwsProfile,
  TTS_MODES, EDGE_VOICES, DEFAULT_TTS_SETTINGS, TTS_LIMITS,
  normalizeTtsSettings, formatEdgePitch, publicTtsSettings, publicTtsDefaults,
} = require('../../src/main/core/settings.cjs')
const { buildConfig, defaultState } = require('../../src/main/core/config.cjs')

const LOCAL = [
  { id: 'Microsoft David Desktop', label: 'Microsoft David Desktop', locale: 'en-US', gender: '男' },
  { id: 'Microsoft Zira Desktop', label: 'Microsoft Zira Desktop', locale: 'en-US', gender: '女' },
  { id: 'Microsoft Huihui Desktop', label: 'Microsoft Huihui Desktop', locale: 'zh-CN', gender: '女' },
]

test('TTS defaults match the contract and old state upgrades cleanly', () => {
  assert.deepEqual(DEFAULT_TTS_SETTINGS, { mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 0.93, pitchHz: 0, volume: 1.0 })
  assert.deepEqual(normalizeTtsSettings(undefined), { ...DEFAULT_TTS_SETTINGS })
  assert.deepEqual(normalizeTtsSettings({}), { ...DEFAULT_TTS_SETTINGS })
  // Old Siri 2.3 state had only voiceName; boot passes it as the edgeVoice fallback.
  assert.deepEqual(normalizeTtsSettings({ mode: 'bogus', edgeVoice: 'not-a-voice', rate: 99 }, {
    fallback: { ...DEFAULT_TTS_SETTINGS, edgeVoice: 'zh-CN-XiaoyiNeural' }, strict: false,
  }), { ...DEFAULT_TTS_SETTINGS, edgeVoice: 'zh-CN-XiaoyiNeural' })
  assert.equal(publicTtsDefaults().edgeVoice, 'zh-CN-XiaoxiaoNeural')
})

test('TTS strict validation rejects bad driver/voice/range with Chinese messages', () => {
  assert.throws(() => normalizeTtsSettings({ mode: 'cloud' }, { strict: true }), /朗读驱动/)
  assert.throws(() => normalizeTtsSettings({ edgeVoice: 'zh-CN-FakeNeural' }, { strict: true }), /在线音色/)
  assert.throws(() => normalizeTtsSettings({ rate: 1.6 }, { strict: true }), /语速/)
  assert.throws(() => normalizeTtsSettings({ pitchHz: 25 }, { strict: true }), /音调/)
  assert.throws(() => normalizeTtsSettings({ volume: 2 }, { strict: true }), /朗读音量/)
  assert.throws(() => normalizeTtsSettings({ localVoice: 'Microsoft Not Installed' }, { strict: true, localVoices: LOCAL }), /本机语音/)
  assert.throws(() => normalizeTtsSettings({ localVoice: '' }, { strict: true, localVoices: LOCAL }), /本机语音/)
})

test('TTS settings merge partial updates, keep local/edge voices and respect bounds', () => {
  const saved = { mode: 'edge', edgeVoice: 'zh-CN-YunxiNeural', localVoice: 'Microsoft Zira Desktop', rate: 1.05, pitchHz: -3, volume: 1.2 }
  assert.deepEqual(normalizeTtsSettings({ pitchHz: 4 }, { fallback: saved, strict: true, localVoices: LOCAL }), { ...saved, pitchHz: 4 })
  assert.deepEqual(normalizeTtsSettings({ mode: 'local' }, { fallback: saved, strict: true, localVoices: LOCAL }), { ...saved, mode: 'local' })
  assert.deepEqual(TTS_LIMITS, { rate: [0.7, 1.3], pitchHz: [-20, 20], volume: [0.5, 1.5] })
  // Clamp-ish not in strict mode: rounding to display precision.
  assert.equal(normalizeTtsSettings({ rate: 1.239, pitchHz: 3.6, volume: 1.0004 }, { strict: true }).rate, 1.24)
  assert.equal(normalizeTtsSettings({ pitchHz: 3.6 }, { strict: true }).pitchHz, 4)
})

test('TTS public catalog exposes 3 modes, 14 verified zh edge voices and installed local voices', () => {
  assert.deepEqual(TTS_MODES.map(m => m.id), ['auto', 'edge', 'local'])
  assert.equal(EDGE_VOICES.length, 14)
  assert.equal(new Set(EDGE_VOICES.map(v => v.id)).size, 14)
  for (const voice of EDGE_VOICES) {
    assert.match(voice.id, /^zh-(CN|TW|HK)-[A-Za-z-]+Neural$/)
    assert.ok(voice.label && voice.gender && voice.locale && voice.hint)
  }
  const pub = publicTtsSettings({ mode: 'local', localVoice: 'Microsoft Huihui Desktop' }, { localVoices: LOCAL })
  assert.equal(pub.mode, 'local')
  assert.equal(pub.modes.length, 3)
  assert.equal(pub.voices.edge.length, 14)
  assert.deepEqual(pub.voices.local.map(v => v.id), LOCAL.map(v => v.id))
  assert.equal(pub.voices.local[2].locale, 'zh-CN')
  assert.equal(pub.rate, 0.93)
})

test('local voice fallback picks the saved voice, else an installed Chinese voice, else the first installed', () => {
  assert.equal(normalizeTtsSettings({ mode: 'local', localVoice: 'Missing' }, { localVoices: LOCAL }).localVoice, 'Microsoft Huihui Desktop')
  assert.equal(normalizeTtsSettings({ mode: 'local', localVoice: 'Missing' }, { localVoices: LOCAL.slice(0, 2) }).localVoice, 'Microsoft David Desktop')
  assert.equal(normalizeTtsSettings({ mode: 'local', localVoice: 'Microsoft Zira Desktop' }, { strict: true, localVoices: LOCAL }).localVoice, 'Microsoft Zira Desktop')
})

test('Edge pitch formatting always carries a sign and Hz', () => {
  assert.equal(formatEdgePitch(0), '+0Hz')
  assert.equal(formatEdgePitch(2), '+2Hz')
  assert.equal(formatEdgePitch(-6), '-6Hz')
  assert.equal(formatEdgePitch(NaN), '+0Hz')
})

test('wake calibration profile schema: defaults, thresholds, keyword sets, stats and rounds', () => {
  assert.equal(DEFAULT_KWS_THRESHOLD, 0.15)
  assert.deepEqual(KWS_VARIANT_SETS.map(v => [v.id, v.keywordsCount]), [['base', 18], ['prefix_sir', 19]])
  assert.deepEqual(defaultKwsProfile(), { threshold: 0.15, variantSet: 'base', variantLabel: '标准 18 个发音', keywordsCount: 18, updatedAt: null, rounds: 0, stats: null })
  assert.equal(normalizeKwsProfile(null), null)
  assert.equal(normalizeKwsProfile({ threshold: 0.99, variantSet: 'base' }), null)
  assert.equal(normalizeKwsProfile({ threshold: 'x' }), null)
  const p = normalizeKwsProfile({
    threshold: 0.1234, variantSet: 'prefix_sir', rounds: 2, updatedAt: '2026-12-28T05:00:00.000Z',
    stats: { positivesDetected: 4, positivesTotal: 5, negativesFalse: 0, negativesTotal: 4, reward: 6.5, avgLatencyMs: 180.4 },
  })
  assert.equal(p.threshold, 0.123)
  assert.equal(p.variantSet, 'prefix_sir')
  assert.equal(p.keywordsCount, 19)
  assert.equal(p.rounds, 2)
  assert.equal(p.stats.positivesDetected, 4)
  assert.equal(p.stats.avgLatencyMs, 180)
  // Unknown variant set falls back to base, stats get sanitized.
  const q = normalizeKwsProfile({ threshold: 0.2, variantSet: 'weird', rounds: -3, stats: { positivesDetected: 'a', positivesTotal: 5 } })
  assert.equal(q.variantSet, 'base')
  assert.equal(q.keywordsCount, 18)
  assert.equal(q.rounds, 0)
  assert.deepEqual(q.stats, { positivesDetected: 0, positivesTotal: 5, negativesFalse: 0, negativesTotal: 0, reward: 0, avgLatencyMs: null })
})

test('default state and buildConfig include the settings fields without breaking old defaults', () => {
  const config = buildConfig({})
  assert.equal(config.voice.defaultVoice, 'zh-CN-XiaoxiaoNeural')
  const state = defaultState(config)
  assert.equal(state.tts.mode, 'auto')
  assert.equal(state.tts.edgeVoice, 'zh-CN-XiaoxiaoNeural')
  assert.equal(state.tts.volume, 1.0)
  assert.equal(state.kwsProfile, null)
  assert.equal(state.voiceName, 'zh-CN-XiaoxiaoNeural')
  assert.equal(state.v, 2)
})
