import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const vh = require('../../src/main/core/voice-history.cjs')
const { DEFAULT_HISTORY_SETTINGS, normalizeVoiceHistorySettings, pcmToWav, VoiceHistoryStore } = vh

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `siri-${name}-`))
}
function pcm(samples, amplitude = 0.2) {
  const buf = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin(i / 8) * amplitude * 32767), i * 2)
  return buf
}
function wavInfo(file) {
  const b = fs.readFileSync(file)
  return {
    riff: b.toString('ascii', 0, 4), wave: b.toString('ascii', 8, 12), fmt: b.toString('ascii', 12, 16),
    channels: b.readUInt16LE(22), sampleRate: b.readUInt32LE(24), bits: b.readUInt16LE(34),
    dataTag: b.toString('ascii', 36, 40), dataSize: b.readUInt32LE(40), total: b.length,
  }
}

test('voice-history: settings normalize defaults and validate', () => {
  assert.deepEqual({ ...DEFAULT_HISTORY_SETTINGS }, { enabled: true, maxInteractions: 200, maxLearning: 100 })
  assert.deepEqual(normalizeVoiceHistorySettings(undefined), { ...DEFAULT_HISTORY_SETTINGS })
  assert.deepEqual(normalizeVoiceHistorySettings({ enabled: false }), { enabled: false, maxInteractions: 200, maxLearning: 100 })
  assert.deepEqual(normalizeVoiceHistorySettings({ enabled: 'no', maxInteractions: 0 }, { strict: false }), { ...DEFAULT_HISTORY_SETTINGS })
  assert.throws(() => normalizeVoiceHistorySettings({ enabled: 'no' }, { strict: true }), /只能是开或关/)
  assert.throws(() => normalizeVoiceHistorySettings({ maxInteractions: 0 }, { strict: true }), /需要在 1 到 2000/)
  assert.equal(normalizeVoiceHistorySettings({ maxLearning: 300 }, { strict: true }).maxLearning, 300)
})

test('voice-history: pcmToWav writes a valid 16 kHz mono PCM16 RIFF header', () => {
  const clip = pcm(8000) // 0.5 s
  const wav = pcmToWav(clip)
  assert.equal(wav.length, 44 + clip.length)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.readUInt32LE(4), 36 + clip.length)
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt16LE(20), 1)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt32LE(28), 32000)
  assert.equal(wav.readUInt16LE(32), 2)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.toString('ascii', 36, 40), 'data')
  assert.equal(wav.readUInt32LE(40), clip.length)
  assert.deepEqual(wav.subarray(44), clip)
  // odd byte lengths are trimmed to whole PCM samples rather than crashing
  assert.equal(pcmToWav(Buffer.alloc(3)).length, 44 + 2)
})

test('voice-history: saves interaction wavs + readable meta, attaches answer, counts size, clears', () => {
  const dir = tmpDir('voice-history-store')
  try {
    let enabled = true
    let clock = Date.parse('2026-12-29T00:30:00.000Z')
    const store = new VoiceHistoryStore({ dir, settings: () => ({ enabled, maxInteractions: 3, maxLearning: 2 }), now: () => { const value = clock; clock += 1000; return value } })
    const wake = pcm(16000) // 1 s containing the wake word
    const command = pcm(32000) // 2 s
    const res = store.saveInteraction({ wakePcm: wake, commandPcm: command, transcript: 'The.', mode: 'legacy', stt: { vadUsed: false, fallbackUsed: true, silence: false, ms: 12, audioMs: 1300, language: 'auto', secret: 'not copied' } })
    assert.equal(res.ok, true)
    assert.match(res.id, /^20261229T003000000-[0-9a-f]{6}$/)
    const meta = JSON.parse(fs.readFileSync(path.join(res.dir, 'meta.json'), 'utf8'))
    assert.equal(meta.transcript, 'The.')
    assert.equal(meta.mode, 'legacy')
    assert.equal(meta.source, 'wake')
    assert.equal(meta.wake.file, 'wake.wav')
    assert.equal(meta.wake.ms, 1000)
    assert.equal(meta.command.file, 'command.wav')
    assert.equal(meta.command.ms, 2000)
    assert.equal(meta.stt.fallbackUsed, true)
    assert.equal(meta.stt.secret, undefined)
    assert.equal(meta.answer, null)
    const wi = wavInfo(path.join(res.dir, 'wake.wav'))
    assert.deepEqual([wi.riff, wi.wave, wi.channels, wi.sampleRate, wi.bits, wi.dataSize], ['RIFF', 'WAVE', 1, 16000, 16, wake.length])
    const ci = wavInfo(path.join(res.dir, 'command.wav'))
    assert.equal(ci.total, 44 + command.length)
    assert.equal(store.updateInteractionAnswer(res.id, '没听清，再说一次。'), true)
    assert.equal(JSON.parse(fs.readFileSync(path.join(res.dir, 'meta.json'), 'utf8')).answer, '没听清，再说一次。')
    assert.equal(store.updateInteractionAnswer('../../bad', 'x'), false)
    // Manual (no wake audio) interaction has only command.wav and source manual.
    const manual = store.saveInteraction({ commandPcm: command, transcript: '现在几点了？', mode: 'kws' })
    assert.equal(manual.meta.source, 'manual')
    assert.equal(manual.meta.wake, null)
    assert.equal(fs.existsSync(path.join(manual.dir, 'wake.wav')), false)
    let info = store.info()
    assert.equal(info.enabled, true)
    assert.equal(info.interactions, 2)
    assert.equal(info.learning, 0)
    assert.equal(info.entries, 2)
    assert.ok(info.bytes > wake.length + command.length)
    assert.equal(info.dir, dir)
    // Disabled store writes nothing at all.
    enabled = false
    const disabled = store.saveInteraction({ commandPcm: command, transcript: 'x' })
    assert.deepEqual(disabled, { ok: false, disabled: true })
    assert.equal(store.info().interactions, 2)
    assert.equal(store.info().enabled, false)
    enabled = true
    // maxInteractions=3 prunes the oldest interaction dirs; total count never exceeds the cap.
    store.saveInteraction({ commandPcm: command, transcript: 'second' })
    store.saveInteraction({ commandPcm: command, transcript: 'third' })
    store.saveInteraction({ commandPcm: command, transcript: 'fourth-after-prune' })
    info = store.info()
    assert.equal(info.interactions, 3, 'pruned to configured maxInteractions')
    assert.equal(fs.existsSync(path.join(res.dir, 'meta.json')), false, 'oldest interaction dir removed')
    // Learning clips: real raw audio + metadata; maxLearning enforced; disabled respected.
    let learn = null
    for (let i = 0; i < 3; i++) {
      learn = store.saveLearning({ sampleKind: i === 2 ? 'negative' : 'positive', scenario: ['normal', 'soft', 'negative'][i], scenarioLabel: ['平常叫一声', '小声叫', '反例'][i], pcm: pcm(16000), sample: { encoding: 'wake-personal-mfcc13-v1', frames: 60, dims: 13, ms: 1000 } })
      assert.equal(learn.ok, true)
    }
    const lmeta = JSON.parse(fs.readFileSync(path.join(learn.dir, 'meta.json'), 'utf8'))
    assert.equal(lmeta.sampleKind, 'negative')
    assert.equal(lmeta.scenario, 'negative')
    assert.equal(lmeta.features.frames, 60)
    assert.equal(wavInfo(path.join(learn.dir, 'clip.wav')).dataSize, 32000)
    info = store.info()
    assert.equal(info.learning, 2, 'pruned to maxLearning')
    assert.equal(info.interactions + info.learning, info.entries)
    // clear removes both trees but keeps empty dirs and settings-reported counts at zero.
    const cleared = store.clear()
    assert.equal(cleared.interactions, 0)
    assert.equal(cleared.learning, 0)
    assert.equal(cleared.entries, 0)
    assert.equal(fs.existsSync(store.interactionsDir), true)
    assert.equal(fs.existsSync(store.learningDir), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
