/**
 * Siri 2.4 wake calibration backend test.
 *
 * Runs the real KwsService -> kws-worker KeywordSpotter calibration on synthetic
 * "user" phases built from committed fixtures: five spoken "Siri." repetitions
 * followed by three ordinary sentences. The worker must split the phases by
 * energy, evaluate every candidate threshold, prefer the calibrated default on
 * ties, return a zero-false-alarm profile and let wakeStart re-apply it. Silence
 * and incomplete PCM must be rejected with friendly Chinese messages.
 */
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { extractPcm16 } from '../../src/voice/wav.mjs'

const require = createRequire(import.meta.url)
const { KwsService } = require('../../src/main/services/kws.service.cjs')
const { DEFAULT_TTS_SETTINGS } = require('../../src/main/core/settings.cjs')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const KWS_DIR = path.join(ROOT, 'models', 'kws')
const CHUNK = 2048

function cleanEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^SIRI_KWS_(DIR|ENCODER|DECODER|JOINER|TOKENS|KEYWORDS|THRESHOLD|SCORE|MAX_PATHS)$/.test(key)) delete env[key]
  }
  return env
}

function pcm16k(relative) {
  const ex = extractPcm16(fs.readFileSync(path.join(ROOT, relative)))
  if (ex.sampleRate === 16000) return ex.pcm
  const input = ex.pcm
  const inN = input.length / 2
  const outN = Math.round((inN * 16000) / ex.sampleRate)
  const out = Buffer.alloc(outN * 2)
  const ratio = ex.sampleRate / 16000
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio
    const i0 = Math.min(inN - 1, Math.floor(pos))
    const i1 = Math.min(inN - 1, i0 + 1)
    const f = pos - i0
    const a = input.readInt16LE(i0 * 2)
    const b = input.readInt16LE(i1 * 2)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a + (b - a) * f))), i * 2)
  }
  return out
}
const silence = (ms) => Buffer.alloc(Math.round((16000 * ms) / 1000) * 2)

const siri = pcm16k('tests/wake/fixtures/siri-hi-sapi.wav')
const POSITIVE = Buffer.concat([silence(500), siri, silence(1000), siri, silence(1000), siri, silence(1000), siri, silence(1000), siri, silence(500)])
const NEGATIVE = Buffer.concat([
  silence(400), pcm16k('tests/fixtures/fake-ask-capital.wav'), silence(800),
  pcm16k('tests/voice/fixtures/zh-weather-sapi.wav'), silence(800),
  pcm16k('tests/voice/fixtures/en-hello-sapi.wav'), silence(400),
])

let svc
let readyInfo

before(async () => {
  svc = new KwsService({
    nodeExe: process.execPath, script: path.join(ROOT, 'src', 'voice', 'kws-worker.mjs'), cwd: ROOT,
    env: cleanEnv(), log: () => {}, readyTimeoutMs: 30000,
  })
  readyInfo = await svc.wakeStart(null)
})

after(() => { svc?.stop() })

test('default KWS wakeStart is still the bundled 18-variant base profile at threshold 0.15', () => {
  assert.equal(readyInfo.engine, 'sherpa-onnx-kws')
  assert.equal(readyInfo.threshold, 0.15)
  assert.equal(readyInfo.variantSet, 'base')
  assert.equal(readyInfo.keywordsCount, 18)
  assert.equal(readyInfo.defaultThreshold, 0.15)
  assert.equal(readyInfo.precision, 'int8')
  // The generated keyword file used by the native spotter must never contain
  // '#' comment lines; the original asset stays untouched.
  assert.ok(fs.existsSync(readyInfo.keywordsFile))
  assert.ok(!fs.readFileSync(readyInfo.keywordsFile, 'utf8').split(/\r?\n/).some(line => line.trim().startsWith('#')))
  assert.notEqual(readyInfo.keywordsFile, path.join(ROOT, 'models', 'kws', 'keywords.txt'))
  assert.match(path.basename(readyInfo.keywordsFile), /^keywords-base\.txt$/)
})

test('calibrate splits phases by energy, scores candidates and picks threshold 0.15 on a 5/5 tie', async () => {
  const started = Date.now()
  const result = await svc.calibrate({ positivePcm: POSITIVE, negativePcm: NEGATIVE, sampleRate: 16000 })
  const wallMs = Date.now() - started
  assert.equal(result.ok, true)
  assert.equal(result.applied, true)
  assert.equal(result.type, 'result')
  assert.equal(result.profile.threshold, 0.15)
  assert.equal(result.profile.variantSet, 'base')
  assert.equal(result.profile.variantLabel, '标准 18 个发音')
  assert.equal(result.profile.keywordsCount, 18)
  assert.deepEqual(result.profile.stats && {
    positivesDetected: result.profile.stats.positivesDetected,
    positivesTotal: result.profile.stats.positivesTotal,
    negativesFalse: result.profile.stats.negativesFalse,
  }, { positivesDetected: 5, positivesTotal: 5, negativesFalse: 0 })
  assert.ok(result.profile.stats.negativesTotal >= 3, 'expected the three ordinary sentences to be segmented')
  assert.ok(result.profile.stats.reward >= 9, 'five covered positives should yield positive reward')
  assert.equal(result.profile.stats.avgLatencyMs !== null, true)

  const ev = result.evaluation
  assert.equal(ev.positives.segments.length, 5)
  assert.equal(ev.negatives.segments.length, result.profile.stats.negativesTotal)
  assert.ok(ev.negatives.segments.length >= 3)
  assert.deepEqual(ev.testedVariantSets, ['base'], 'fast path should not spend time on prefix_sir when base covers 5/5')
  assert.equal(ev.candidates.length, 5)
  assert.deepEqual(ev.candidates.map(c => c.threshold), [0.1, 0.12, 0.15, 0.18, 0.2])
  assert.equal(ev.candidates.filter(c => c.selected).length, 1)
  const selected = ev.candidates.find(c => c.selected)
  assert.equal(selected.threshold, 0.15)
  assert.equal(selected.falseAlarms, 0)
  assert.equal(selected.coveredPositives, 5)
  assert.ok(ev.analyzedMs > 0)
  assert.ok(wallMs < 60000, `calibration took unexpectedly long: ${wallMs} ms`)
})

test('calibrated profile is applied on wakeStart; switching profile rebuilds and wake detection still works', async () => {
  const saved = { threshold: 0.15, variantSet: 'base', updatedAt: '2026-12-28T05:30:00.000Z' }
  const ws = await svc.wakeStart(saved)
  assert.equal(ws.threshold, 0.15)
  assert.equal(ws.variantSet, 'base')
  assert.equal(ws.keywordsCount, 18)
  assert.equal(ws.profileUpdatedAt, saved.updatedAt)
  // Feed a positive fixture in 128 ms chunks; default profile must still detect.
  let hit = ''
  for (let offset = 0; offset < siri.length && !hit; offset += CHUNK * 2) {
    const r = await svc.wakeFeed({ pcm: siri.subarray(offset, Math.min(offset + CHUNK * 2, siri.length)), sampleRate: 16000 })
    if (r.keyword) hit = r.keyword
  }
  assert.equal(hit, 'siri')

  // A different profile (prefix_sir + threshold 0.20) must rebuild the native
  // spotter and report the new keyword count.
  const p2 = await svc.wakeStart({ threshold: 0.20, variantSet: 'prefix_sir', updatedAt: '2026-12-28T05:31:00.000Z' })
  assert.equal(p2.threshold, 0.20)
  assert.equal(p2.variantSet, 'prefix_sir')
  assert.equal(p2.keywordsCount, 19)
  assert.ok(p2.rebuildMs >= 0)
  assert.ok(p2.keywordsFile !== readyInfo.keywordsFile)
  const kwText = fs.readFileSync(p2.keywordsFile, 'utf8')
  assert.match(kwText, /S IH1 R @siri/)
  assert.ok(!kwText.split(/\r?\n/).some(line => line.trim().startsWith('#')))
  // Restore default profile for later tests and make sure it rebuilds back.
  const restored = await svc.wakeStart({ threshold: 0.15, variantSet: 'base' })
  assert.equal(restored.keywordsCount, 18)
  assert.equal(restored.threshold, 0.15)
})

test('calibration rejects silence, missing phases and oversized PCM without touching the active profile', async () => {
  await assert.rejects(() => svc.calibrate({ positivePcm: silence(6000), negativePcm: NEGATIVE, sampleRate: 16000 }), /没有听到足够/)
  await assert.rejects(() => svc.calibrate({ positivePcm: POSITIVE, negativePcm: silence(6000), sampleRate: 16000 }), /没有听到普通句子/)
  await assert.rejects(() => svc.calibrate({ positivePcm: Buffer.alloc(0), negativePcm: NEGATIVE }), /没有收到「Siri」/)
  await assert.rejects(() => svc.calibrate({ positivePcm: POSITIVE, negativePcm: Buffer.alloc(0) }), /没有收到普通句子/)
  await assert.rejects(() => svc.calibrate({ positivePcm: Buffer.alloc(16000 * 2 * 26), negativePcm: NEGATIVE }), /太长了/)
  await assert.rejects(() => svc.calibrate({ positivePcm: POSITIVE, negativePcm: NEGATIVE, sampleRate: 8000 }), /16 kHz/)
  // Worker still healthy & serving default wake config after all rejected requests.
  assert.equal(svc.ready, true)
  const ws = await svc.wakeStart(null)
  assert.equal(ws.threshold, 0.15)
  const ok = await svc.wakeFeed({ pcm: silence(1600), sampleRate: 16000 })
  assert.equal(ok.keyword, '')
})

test('TTS defaults require no edge/local voice names outside the catalog', () => {
  // Sanity check shared settings defaults imported by main/speech service.
  assert.equal(DEFAULT_TTS_SETTINGS.localVoice, 'Microsoft Huihui Desktop')
  assert.equal(DEFAULT_TTS_SETTINGS.mode, 'auto')
})
