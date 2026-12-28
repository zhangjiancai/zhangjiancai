import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const wp = require(path.join(ROOT, 'src/voice/wake-personal.cjs'))
const { KwsService } = require(path.join(ROOT, 'src/main/services/kws.service.cjs'))
const { normalizeKwsProfile, defaultKwsProfile, WAKE_SCENARIOS } = require(path.join(ROOT, 'src/main/core/settings.cjs'))

const PERSONAL_DIR = path.join(ROOT, 'tests/wake/fixtures/personal')
const raw = name => fs.readFileSync(path.join(PERSONAL_DIR, name + '.pcm'))
const T0 = 1766928000000
const iso = offset => new Date(T0 + offset).toISOString()

function buildHuihuiPersonal() {
  let personal = null
  for (const [i, name] of ['huihui-normal', 'huihui-fast', 'huihui-slow'].entries()) {
    const tpl = wp.extractTemplate(raw(name))
    assert.ok(tpl, `template for ${name}`)
    personal = wp.addSample(personal, tpl, { kind: 'positive', scenario: ['normal', 'fast', 'slow'][i], createdAt: iso(i * 1000) })
  }
  return personal
}

test('wake-personal: MFCC template extraction is compact, deterministic and rejects silence', () => {
  const tpl = wp.extractTemplate(raw('huihui-normal'))
  assert.ok(tpl)
  assert.equal(tpl.encoding, 'wake-personal-mfcc13-v1')
  assert.equal(tpl.dims, 13)
  assert.ok(tpl.frames > 20 && tpl.frames < 120)
  assert.ok(tpl.ms >= 300 && tpl.ms < 1500)
  assert.ok(tpl.data.length > 1000 && tpl.data.length < 8000)
  assert.equal(Object.keys(tpl).some(k => /pcm|audio|samples/i.test(k)), false, 'template must not carry raw audio')
  const again = wp.extractTemplate(raw('huihui-normal'))
  assert.equal(again.data, tpl.data)
  assert.equal(wp.extractTemplate(Buffer.alloc(16000 * 2 * 1.5)), null, 'silence has no speech segment')
  assert.equal(wp.extractTemplate(Buffer.alloc(320)), null, 'too-short clip is rejected')
  const decoded = wp.decodeFeatures(tpl)
  assert.equal(decoded.frames, tpl.frames)
  assert.equal(decoded.features.length, tpl.frames * 13)
})

test('wake-personal: accumulates diverse situations and only activates after >=3 samples and >=2 scenarios', () => {
  let personal = null
  personal = wp.addSample(personal, wp.extractTemplate(raw('huihui-normal')), { kind: 'positive', scenario: 'normal', createdAt: iso(0) })
  assert.equal(personal.active, false)
  personal = wp.addSample(personal, wp.extractTemplate(raw('huihui-fast')), { kind: 'positive', scenario: 'normal', createdAt: iso(1000) })
  assert.equal(personal.active, false, '2 samples / 1 scenario is not enough')
  assert.equal(personal.gateThreshold, null)
  personal = wp.addSample(personal, wp.extractTemplate(raw('huihui-slow')), { kind: 'positive', scenario: 'slow', createdAt: iso(2000) })
  assert.equal(personal.active, true)
  assert.ok(personal.gateThreshold >= wp.GATE_MIN && personal.gateThreshold <= wp.GATE_MAX)
  assert.ok(personal.stats.intraMin >= personal.gateThreshold, 'positive leave-one-out floor must sit above the gate')
  assert.equal(personal.stats.intraMin, 0.722)
  assert.equal(personal.gateThreshold, 0.632)
  const pub = wp.publicPersonal(personal)
  assert.equal(pub.active, true)
  assert.equal(pub.positives, 3)
  assert.equal(pub.coveredCount, 2)
  assert.deepEqual(pub.scenariosCovered.sort(), ['normal', 'slow'])
  assert.equal(pub.samples.length, 3)
  assert.equal(pub.samples.some(s => Object.prototype.hasOwnProperty.call(s, 'data')), false, 'public samples hide feature data')
  assert.equal(pub.candidateThreshold, 0.10)
  assert.equal(pub.minPositives, 3)
  assert.equal(pub.minScenarios, 2)
})

test('wake-personal: learned templates separate this speaker from other voices and negatives raise the floor', () => {
  const personal = buildHuihuiPersonal()
  const runtime = wp.prepareRuntimePersonal(personal)
  assert.ok(runtime)
  assert.equal(runtime.templates.length, 3)
  const best = (name, templates = runtime.templates) => {
    const cand = wp.decodeFeatures(wp.extractTemplate(raw(name)))
    return Math.max(...templates.map(tp => wp.similarity(tp, cand)))
  }
  assert.ok(best('huihui-normal') > personal.gateThreshold)
  assert.ok(best('huihui-fast') > personal.gateThreshold)
  assert.ok(best('huihui-slow') > personal.gateThreshold)
  assert.ok(best('zira-siri') < personal.gateThreshold, 'other female English voice should fall below the gate')
  assert.ok(best('david-siri') < personal.gateThreshold, 'other male English voice should fall below the gate')
  const zira = wp.extractTemplate(raw('zira-siri'))
  const david = wp.extractTemplate(raw('david-siri'))
  let withNeg = wp.addSample(personal, zira, { kind: 'negative', createdAt: iso(5000) })
  withNeg = wp.addSample(withNeg, david, { kind: 'negative', createdAt: iso(6000) })
  assert.equal(withNeg.negatives.length, 2)
  assert.ok(withNeg.stats.negativeMax < personal.gateThreshold, 'negatives are less similar than the gate')
  assert.ok(withNeg.gateThreshold >= personal.gateThreshold, 'negative evidence never lowers the gate')
  assert.equal(wp.publicPersonal(withNeg).negatives, 2)
  const autoFalse = wp.prepareRuntimePersonal({ ...personal, autoCollect: false })
  assert.equal(autoFalse.autoCollect, false)
})

test('wake-personal: inconsistent real-world-like samples do not activate a gate that rejects the user', () => {
  // Three templates from different voices are deliberately "inconsistent" (low intra-similarity).
  let inc = null
  for (const [i, name] of ['huihui-normal', 'zira-siri', 'david-siri'].entries()) {
    inc = wp.addSample(inc, wp.extractTemplate(raw(name)), { kind: 'positive', scenario: ['normal', 'bright', 'far'][i], createdAt: iso(i * 1000) })
  }
  assert.equal(inc.positives.length, 3)
  assert.equal(inc.active, false, 'inconsistent positive templates must not gate real wake attempts')
  assert.equal(inc.gateThreshold, null)
  assert.ok(inc.stats.intraMin < wp.MIN_INTRA_FOR_ACTIVE)
  const pub = wp.publicPersonal(inc)
  assert.equal(pub.quality, 'inconsistent')
  assert.equal(pub.active, false)
  assert.equal(pub.gateThreshold, null)
  assert.equal(pub.positives, 3)
  assert.equal(pub.minIntra, 0.60)
  // A 2.5-era stored active profile whose gate floor exceeded its own intraMin is repaired on load.
  const badStored = { ...inc, active: true, gateThreshold: 0.56, stats: { intraMin: 0.512, intraMedian: 0.534, negativeMax: null } }
  const normalized = wp.normalizePersonal(badStored)
  assert.equal(normalized.active, false)
  assert.equal(normalized.gateThreshold, null)
  assert.equal(wp.publicPersonal(badStored).quality, 'inconsistent')
  assert.equal(wp.prepareRuntimePersonal(badStored), null)
  // Too few samples is reported as insufficient rather than inconsistent.
  const few = wp.addSample(null, wp.extractTemplate(raw('huihui-normal')), { kind: 'positive', scenario: 'normal', createdAt: iso(0) })
  assert.equal(wp.publicPersonal(few).quality, 'insufficient')
})

test('wake-personal: survives persistence round-trip, caps samples, keeps autoCollect and clears cleanly', () => {
  let personal = buildHuihuiPersonal()
  const round = wp.normalizePersonal(JSON.parse(JSON.stringify(personal)))
  assert.ok(round)
  assert.equal(round.positives.length, 3)
  assert.deepEqual(round.stats, personal.stats)
  assert.equal(round.active, true)
  assert.equal(round.gateThreshold, personal.gateThreshold)
  assert.equal(wp.normalizePersonal({ ...personal, data: 'x' }).positives.length, 3, 'unknown fields are ignored')
  assert.equal(wp.normalizePersonal({ ...personal, model: 'another-model' }), null, 'unknown model version is rejected')
  const blank = wp.normalizePersonal({ ...personal, positives: [] })
  assert.ok(blank)
  assert.equal(blank.active, false)
  assert.equal(blank.positives.length, 0)
  const badTemplate = { ...wp.extractTemplate(raw('huihui-normal')), data: 'not-base64!!' }
  assert.equal(wp.normalizePersonal({ ...personal, positives: [...personal.positives, badTemplate] }).positives.length, 3)
  // auto-collect begins on, can be turned off without losing samples; a fresh option creates an empty personal.
  const off = wp.setAutoCollect(personal, false)
  assert.equal(off.autoCollect, false)
  assert.equal(off.positives.length, 3)
  const blankOff = wp.setAutoCollect(null, false)
  assert.equal(blankOff.autoCollect, false)
  assert.equal(wp.publicPersonal(blankOff).autoCollect, false)
  assert.equal(wp.publicPersonal(blankOff).positives, 0)
  // Daily templates are appended with source=daily and count as a situation; the cap keeps at most 24.
  const dailyTpl = wp.extractTemplate(raw('huihui-normal'))
  let big = personal
  for (let i = 0; i < 30; i++) {
    big = wp.addSample(big, dailyTpl, { kind: 'positive', scenario: 'daily', source: 'daily', createdAt: iso(7000 + i) })
  }
  assert.equal(big.positives.length, 24)
  assert.equal(big.positives[big.positives.length - 1].source, 'daily')
  assert.ok(big.autoCollect !== false)
  // public default when no personal exists
  const empty = wp.publicPersonal(null)
  assert.equal(empty.active, false)
  assert.equal(empty.positives, 0)
  assert.equal(empty.candidateThreshold, 0.1)
  assert.equal(empty.autoCollect, true)
  // KWS profile schema keeps defaults/old shape; personal is an optional extra field.
  assert.deepEqual(defaultKwsProfile(), { threshold: 0.15, variantSet: 'base', variantLabel: '标准 18 个发音', keywordsCount: 18, updatedAt: null, rounds: 0, stats: null })
  const scoped = normalizeKwsProfile({ threshold: 0.15, variantSet: 'base', updatedAt: iso(0), personal })
  assert.equal(scoped.personal.active, true)
  assert.equal(normalizeKwsProfile({ threshold: 0.15, variantSet: 'base' }).personal, undefined)
  assert.equal(WAKE_SCENARIOS.length, 9)
  assert.deepEqual(WAKE_SCENARIOS.map(s => s.id), wp.MANUAL_SCENARIOS)
  assert.equal(new Set(WAKE_SCENARIOS.map(s => s.label)).size, 9)
})

test('wake-personal worker: real KWS + personal gate accepts the learned voice and rejects impostors', { timeout: 90000 }, async () => {
  const svc = new KwsService({
    nodeExe: process.execPath, script: path.join(ROOT, 'src/voice/kws-worker.mjs'), cwd: ROOT,
    env: { ...process.env }, log: () => {},
  })
  const feed = async pcm => {
    let hits = []
    let lastPersonal = null
    for (let off = 0; off < pcm.length; off += 4096) {
      const part = pcm.subarray(off, Math.min(off + 4096, pcm.length))
      const r = await svc.wakeFeed({ pcm: part, sampleRate: 16000 })
      if (r.personal) lastPersonal = r.personal
      if (r.keyword) hits.push({ atMs: Math.round((off + part.length) / 32), keyword: r.keyword, personal: r.personal, wakeAudio: r.wakeAudio })
    }
    return { hits, lastPersonal }
  }
  try {
    await assert.rejects(() => svc.extractSample({ pcm: Buffer.alloc(400), kind: 'positive' }), /太短/)
    let personal = null
    for (const [i, name] of ['huihui-normal', 'huihui-fast', 'huihui-slow'].entries()) {
      const ex = await svc.extractSample({ pcm: raw(name), kind: 'positive', sampleRate: 16000 })
      assert.equal(ex.ok, true)
      assert.equal(ex.sample.dims, 13)
      personal = wp.addSample(personal, ex.sample, { kind: 'positive', scenario: ['normal', 'fast', 'slow'][i], createdAt: iso(i * 1000) })
    }
    assert.equal(personal.active, true)
    const base = { threshold: 0.15, variantSet: 'base', updatedAt: iso(9000) }
    const profile = normalizeKwsProfile({ ...base, personal })
    let ws = await svc.wakeStart(profile)
    assert.equal(ws.personalActive, true)
    assert.equal(ws.personalSamples, 3)
    assert.equal(ws.threshold, 0.10, 'personal gate lets the generic candidate threshold drop to 0.10')
    assert.equal(ws.profileThreshold, 0.15)
    assert.equal(ws.personalGateThreshold, personal.gateThreshold)
    // Other voices saying "Siri" are candidates for KWS but fail the personal gate.
    let r = await feed(raw('zira-siri'))
    assert.equal(r.hits.length, 0)
    assert.ok(r.lastPersonal && r.lastPersonal.accepted === false)
    assert.ok(r.lastPersonal.score < r.lastPersonal.threshold)
    ws = await svc.wakeStart(profile)
    r = await feed(raw('david-siri'))
    assert.equal(r.hits.length, 0)
    assert.equal(r.lastPersonal.accepted, false)
    // The learned speaker is accepted, with auto-collect returning only a compact feature template.
    ws = await svc.wakeStart(profile)
    r = await feed(raw('huihui-normal'))
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0].keyword, 'siri')
    assert.equal(r.hits[0].personal.accepted, true)
    assert.ok(r.hits[0].personal.score >= r.hits[0].personal.threshold)
    assert.equal(r.hits[0].personal.template.encoding, 'wake-personal-mfcc13-v1')
    assert.equal(r.hits[0].personal.template.dims, 13)
    assert.ok(r.hits[0].personal.latencyMs < 1000)
    // autoCollect=false still gates, but returns no template.
    ws = await svc.wakeStart(normalizeKwsProfile({ ...base, personal: { ...personal, autoCollect: false } }))
    assert.equal(ws.personalAutoCollect, false)
    r = await feed(raw('huihui-slow'))
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0].keyword, 'siri')
    assert.equal(r.hits[0].personal.accepted, true)
    assert.equal(r.hits[0].personal.template, undefined)
    // Siri 2.6: with history capture enabled, an accepted wake includes the wake-word ring PCM16.
    ws = await svc.wakeStart(profile, { history: true })
    assert.equal(ws.personalActive, true)
    r = await feed(raw('huihui-normal'))
    assert.equal(r.hits.length, 1)
    assert.ok(r.hits[0].wakeAudio, 'history-enabled accepted wake must carry wakeAudio')
    assert.equal(r.hits[0].wakeAudio.sampleRate, 16000)
    assert.ok(r.hits[0].wakeAudio.bytes > 8000 && r.hits[0].wakeAudio.bytes <= 16000 * 2 * 2.4)
    assert.equal(Buffer.from(r.hits[0].wakeAudio.pcm16base64, 'base64').length, r.hits[0].wakeAudio.bytes)
    assert.ok(r.hits[0].wakeAudio.ms >= 500 && r.hits[0].wakeAudio.ms <= 2400)
    // Rejected candidates and history-disabled streams never carry wake audio.
    ws = await svc.wakeStart(profile, { history: true })
    r = await feed(raw('zira-siri'))
    assert.equal(r.hits.length, 0)
    assert.equal(r.lastPersonal.wakeAudio, undefined)
    ws = await svc.wakeStart(profile)
    r = await feed(raw('huihui-normal'))
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0].wakeAudio, undefined)
    // Inactive/absent personal model keeps the original threshold and never adds gate latency.
    ws = await svc.wakeStart(base)
    assert.equal(ws.personalActive, false)
    assert.equal(ws.threshold, 0.15)
    r = await feed(raw('zira-siri'))
    assert.equal(r.hits.length, 1)
    assert.equal(r.hits[0].personal?.template, undefined)
  } finally {
    svc.stop()
  }
})
