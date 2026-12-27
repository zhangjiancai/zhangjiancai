/**
 * Siri 2.3 dedicated acoustic wake-word tests.
 *
 * These tests exercise the real KwsService -> kws-worker.mjs ->
 * sherpa-onnx KeywordSpotter path (no Electron needed) on committed WAV
 * fixtures. The positives are the Siri wake fixtures (English SAPI/Zira,
 * Mandarin near-pronunciations and the 2.1 active-listen loop). The 16
 * negatives are ordinary Chinese/English speech (including the upstream
 * model's own test WAVs), silence and the old "fake ask capital" clip.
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const KWS_DIR = path.join(ROOT, 'models', 'kws')
const CHUNK_BYTES = 2048 * 2 // 2048 samples = 128 ms at 16 kHz, like the renderer worklet.

const POSITIVES = [
  ['tests/wake/fixtures/siri-hi-sapi.wav', 'siri'],
  ['tests/wake/fixtures/siri-open-zh.wav', 'siri'],
  ['tests/wake/fixtures/siri-question-zh.wav', 'siri'],
  ['tests/wake/fixtures/hi-siri-en.wav', 'hi_siri'],
  ['tests/wake/fixtures/hey-siri-open-zh.wav', 'hey_siri'],
  ['tests/wake/fixtures/xili-open-zh.wav', 'xili'],
  ['tests/wake/fixtures/active-listen-loop.wav', 'siri'],
]

const NEGATIVES = [
  'tests/wake/fixtures/silence-3s.wav',
  'tests/fixtures/fake-ask-capital.wav',
  'tests/fixtures/fake-ask-capital-loop.wav',
  'tests/voice/fixtures/en-hello-sapi.wav',
  'tests/voice/fixtures/zh-short-hi-sapi.wav',
  'tests/voice/fixtures/zh-weather-sapi.wav',
  'tests/voice/fixtures/zh-weather-quiet-sapi.wav',
  'tests/kws/fixtures/upstream/en_0.wav',
  'tests/kws/fixtures/upstream/en_1.wav',
  'tests/kws/fixtures/upstream/zh_0.wav',
  'tests/kws/fixtures/upstream/zh_1.wav',
  'tests/kws/fixtures/upstream/zh_2.wav',
  'tests/kws/fixtures/upstream/zh_3.wav',
  'tests/kws/fixtures/upstream/zh_4.wav',
  'tests/kws/fixtures/upstream/zh_5.wav',
  'tests/kws/fixtures/upstream/zh_6.wav',
]

function cleanEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^SIRI_KWS_(DIR|ENCODER|DECODER|JOINER|TOKENS|KEYWORDS|THRESHOLD|SCORE|MAX_PATHS)$/.test(key)) delete env[key]
  }
  return env
}

function makeService(overrides = {}) {
  const lines = []
  const svc = new KwsService({
    nodeExe: process.execPath,
    script: path.join(ROOT, 'src', 'voice', 'kws-worker.mjs'),
    cwd: ROOT,
    env: cleanEnv(),
    log: (...args) => lines.push(args.map(String).join(' ')),
    readyTimeoutMs: 30000,
    ...overrides,
  })
  svc.logLines = lines
  return svc
}

/** Load a WAV fixture as mono 16 kHz PCM16 (linear resample if needed). */
function pcm16k(relativeFile) {
  const ex = extractPcm16(fs.readFileSync(path.join(ROOT, relativeFile)))
  if (ex.sampleRate === 16000) return ex.pcm
  const input = ex.pcm
  const inN = input.length / 2
  const outN = Math.max(1, Math.round((inN * 16000) / ex.sampleRate))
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

let svc
let readyInfo

before(async () => {
  svc = makeService()
  readyInfo = await svc.wakeStart()
})

after(() => {
  svc?.stop()
})

test('KWS assets: offline model files exist, keywords are valid and contain no # comment lines', () => {
  for (const name of ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', 'keywords.txt', 'README.md']) {
    const file = path.join(KWS_DIR, name)
    assert.ok(fs.existsSync(file), `missing ${name}`)
    assert.ok(fs.statSync(file).size > 0, `empty ${name}`)
  }
  assert.ok(fs.statSync(path.join(KWS_DIR, 'encoder.onnx')).size > 4_000_000)
  const tokens = new Set(fs.readFileSync(path.join(KWS_DIR, 'tokens.txt'), 'utf8').split(/\r?\n/).filter(Boolean).map(line => line.split(/\s+/)[0]))
  const raw = fs.readFileSync(path.join(KWS_DIR, 'keywords.txt'), 'utf8')
  // sherpa-onnx's native KeywordSpotter aborts (0xC0000409) on '#' comment
  // lines, so the shipped file must contain keywords only.
  assert.ok(!raw.split(/\r?\n/).some(line => line.trim().startsWith('#')), 'keywords.txt must not contain comment lines')
  const keywords = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  assert.equal(keywords.length, 18)
  const labels = new Set()
  for (const keyword of keywords) {
    const match = /^(.+?)\s+@([a-z_]+)$/.exec(keyword)
    assert.ok(match, `bad keyword line: ${keyword}`)
    labels.add(match[2])
    for (const token of match[1].split(/\s+/)) assert.ok(tokens.has(token), `token ${token} is not in tokens.txt`)
  }
  assert.deepEqual([...labels].sort(), ['hey_siri', 'hi_siri', 'sili', 'siri', 'sirui', 'xili', 'xirui'])
})

test('KwsService starts the dedicated KWS worker in a separate process', () => {
  assert.equal(svc.ready, true)
  assert.equal(svc.starting, false)
  assert.ok(svc.proc?.pid, 'expected a separate worker process')
  assert.notEqual(svc.proc.pid, process.pid)
  assert.equal(readyInfo.engine, 'sherpa-onnx-kws')
  assert.equal(readyInfo.model, 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20')
  assert.equal(readyInfo.precision, 'int8')
  assert.equal(readyInfo.threshold, 0.15)
  assert.equal(readyInfo.score, 2)
  assert.equal(readyInfo.keywordsCount, 18)
  assert.ok(readyInfo.loadMs > 0)
  const health = svc.health()
  assert.equal(health.ready, true)
  assert.equal(health.engine, 'sherpa-onnx-kws')
  assert.equal(health.keywordsCount, 18)
})

/**
 * Feed a WAV in 128 ms chunks (the same chunk duration as the renderer's
 * AudioWorklet) and return the first detection. Stops feeding immediately
 * after a keyword, matching the renderer's suppress-on-wake behaviour.
 */
async function detect(relativeFile, { reset = true } = {}) {
  if (reset) await svc.wakeStart()
  const pcm = pcm16k(relativeFile)
  const started = Date.now()
  let chunks = 0
  let feedMs = 0
  let detection = null
  for (let offset = 0; offset < pcm.length; offset += CHUNK_BYTES) {
    const chunk = pcm.subarray(offset, Math.min(offset + CHUNK_BYTES, pcm.length))
    const result = await svc.wakeFeed({ pcm: chunk, sampleRate: 16000 })
    chunks++
    feedMs += Number(result.ms) || 0
    assert.equal(result.type, 'result')
    assert.equal(result.audioMs, Math.round((chunk.length / 2 / 16000) * 1000))
    if (result.keyword) {
      detection = {
        ...result,
        audioMsAtWake: Math.round(((offset + chunk.length) / 2 / 16000) * 1000),
        wallMs: Date.now() - started,
      }
      break
    }
  }
  return { detection, audioMs: Math.round((pcm.length / 2 / 16000) * 1000), chunks, feedMs }
}

test('dedicated KWS detects the Siri wake word on 7/7 positive fixtures with the right keyword label', async () => {
  let hits = 0
  for (const [file, expectedKeyword] of POSITIVES) {
    const { detection, audioMs } = await detect(file)
    assert.ok(detection, `missed wake word in ${file} (${audioMs} ms)`)
    hits++
    assert.equal(detection.keyword, expectedKeyword, `label for ${file}`)
    assert.ok(Array.isArray(detection.tokens) && detection.tokens.length > 0, `tokens for ${file}`)
    assert.equal(detection.tokens.length, detection.timestamps.length, `timestamps for ${file}`)
    assert.ok(detection.audioMsAtWake > 0 && detection.audioMsAtWake <= audioMs + 1, `wake time for ${file}`)
    assert.ok(detection.ms >= 0)
    // The whole chunk is decoded by a 3M-parameter streaming model on CPU.
    assert.ok(detection.ms < 4000, `single chunk took too long for ${file}: ${detection.ms} ms`)
  }
  assert.equal(hits, POSITIVES.length)
  assert.equal(hits, 7)
})

test('dedicated KWS produces 0 false wakes on 16 negative clips (speech, silence, old fake-ask)', async () => {
  const falseWakes = []
  let totalAudioMs = 0
  let totalFeedMs = 0
  for (const file of NEGATIVES) {
    const { detection, audioMs, feedMs } = await detect(file)
    totalAudioMs += audioMs
    totalFeedMs += feedMs
    if (detection) falseWakes.push(`${file} -> ${detection.keyword} at ${detection.audioMsAtWake} ms`)
  }
  assert.deepEqual(falseWakes, [])
  assert.equal(NEGATIVES.length, 16)
  assert.ok(totalAudioMs > 60000, `expected a meaningful negative corpus, got ${totalAudioMs} ms`)
  // Streaming KWS is much faster than real time on this CPU.
  assert.ok(totalFeedMs < totalAudioMs * 0.5, `KWS feed time ${totalFeedMs} ms for ${totalAudioMs} ms audio`)
})

test('wakeStart resets the keyword stream and the same worker can detect again', async () => {
  const first = await detect('tests/wake/fixtures/siri-hi-sapi.wav')
  const second = await detect('tests/wake/fixtures/siri-hi-sapi.wav')
  const third = await detect('tests/wake/fixtures/hi-siri-en.wav')
  assert.equal(first.detection?.keyword, 'siri')
  assert.equal(second.detection?.keyword, 'siri')
  assert.equal(third.detection?.keyword, 'hi_siri')
  // A fresh stream must not keep the previous detection queued.
  assert.equal(svc.pending.size, 0)
})

test('wakeFeed validates audio before and inside the worker', async () => {
  await svc.wakeStart()
  await assert.rejects(() => svc.wakeFeed({ pcm: Buffer.alloc(0) }), /没有收到唤醒音频/)
  await assert.rejects(() => svc.wakeFeed({ pcm: Buffer.alloc(3) }), /没有收到唤醒音频/)
  await assert.rejects(() => svc.wakeFeed({}), /没有收到音频数据/)
  await assert.rejects(() => svc.wakeFeed({ pcm: Buffer.alloc(16000 * 2 * 5) }), /唤醒音频块过大/)
  await assert.rejects(() => svc.wakeFeed({ pcm: Buffer.alloc(320), sampleRate: 8000 }), /16 kHz/)
  // The worker is still alive and serving after protocol errors.
  assert.equal(svc.ready, true)
  const ok = await svc.wakeFeed({ pcm: Buffer.alloc(2048), sampleRate: 16000 })
  assert.equal(ok.keyword, '')
  assert.equal(ok.type, 'result')
})

test('a missing KWS model fails readiness so the app can fall back to legacy ASR wake', async () => {
  const missing = path.join(ROOT, 'models', '__definitely_missing_kws__')
  const bad = makeService({ env: { ...cleanEnv(), SIRI_KWS_DIR: missing }, readyTimeoutMs: 15000 })
  try {
    await assert.rejects(() => bad.wakeStart(), /file not found|KWS encoder|启动失败|不可用/)
    assert.equal(bad.ready, false)
  } finally {
    bad.stop()
  }
})
