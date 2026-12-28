/**
 * AcousticWakeDetector unit tests (no DOM/Electron): fake capture delivers Float32
 * frames into the real detector; fake wakeStart/wakeFeed provide deterministic IPC.
 * Covers PCM16 conversion, serial bounded queue/backpressure, single wake event,
 * holding/suppression, disable→enable recovery, wakeStart rejection and consecutive
 * wakeFeed failure fallback signals.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { AcousticWakeDetector, floatToPcm16 } = require('../../src/renderer/services/wake-kws.js')

const flush = async (rounds = 6) => { for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve)) }
const firstInt16 = (pcm) => new Int16Array(pcm)[0]

async function startDetector(det) {
  det.setSuppressed(false)
  await det.setEnabled(true)
  await flush()
}

test('floatToPcm16 clamps and converts negative/positive samples', () => {
  const pcm = floatToPcm16(new Float32Array([-1, 0, 0.5, 1, 2, -2]))
  assert.deepEqual([...new Int16Array(pcm)], [-32768, 0, 16384, 32767, 32767, -32768])
})

test('starts via wakeStart, exposes required diagnostics, converts frames to PCM16 and feeds serially', async () => {
  const feedPayloads = []
  const det = new AcousticWakeDetector({
    wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model', threshold: 0.2, keywordsCount: 18, chunkMs: 80 }),
    wakeFeed: async (payload) => { feedPayloads.push(payload); return { keyword: '' } },
    onState: () => {}, onError: () => {}, onWake: () => {},
    config: { words: ['should be ignored'], maxQueueFrames: 4 },
    captureFactory: async (onFrame) => {
      det._testFrames = onFrame
      return { ctx: { state: 'running', resume: async () => {} }, inRate: 16000, useWorklet: false, close: () => {} }
    },
  })
  assert.equal(det.getState(), 'off')
  assert.equal(det.suppressed, true)
  det.setSuppressed(false)
  await det.setEnabled(true)
  await flush()
  const d = det.getDiagnostics()
  assert.equal(d.engine, 'sherpa-onnx-kws')
  assert.equal(d.model, 'test-kws-model')
  assert.equal(d.enabled, true)
  assert.equal(d.suppressed, false)
  assert.equal(d.state, 'listening')
  assert.equal(d.active, true)
  assert.equal(d.feeding, true)
  assert.equal(d.ctxState, 'running')
  assert.equal(d.inRate, 16000)
  assert.equal(d.wakeStartCount, 1)
  assert.equal(d.wakeCount, 0)
  assert.equal(d.lastKeyword, '')
  assert.equal(d.lastTranscript, '')
  assert.equal(d.lastError, '')
  assert.equal(d.queued, 0)
  assert.equal(det.config.words, undefined, 'legacy text word list must not be retained by KWS config')
  assert.equal(det.config.maxQueueFrames, 4)
  for (const key of ['engine', 'model', 'enabled', 'suppressed', 'state', 'active', 'wakeCount', 'lastKeyword', 'lastTranscript', 'lastError', 'ctxState', 'inRate', 'framesSeen', 'lastRms', 'queued']) {
    assert.ok(key in d, `diagnostics.${key}`)
  }
  det._testFrames(new Float32Array(64).fill(0.25))
  await flush()
  assert.equal(feedPayloads.length, 1)
  assert.equal(feedPayloads[0].sampleRate, 16000)
  assert.ok(feedPayloads[0].pcm instanceof ArrayBuffer)
  assert.equal(feedPayloads[0].pcm.byteLength, 64 * 2)
  assert.equal(firstInt16(feedPayloads[0].pcm), Math.round(0.25 * 32767))
  assert.equal(det.getDiagnostics().framesSeen, 1)
  assert.equal(det.getDiagnostics().queued, 0)
  det.setConfig({ maxQueueFrames: 2, endSilenceMs: 700, words: ['ignored'] })
  assert.equal(det.config.maxQueueFrames, 2)
  assert.equal(det.config.endSilenceMs, undefined)
})

test('bounded local queue drops oldest overflow frames and never overlaps wakeFeed calls', async () => {
  const pending = []
  let maxConcurrent = 0
  let concurrent = 0
  const calls = []
  const det = new AcousticWakeDetector({
    wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model' }),
    wakeFeed: (payload) => {
      calls.push(payload)
      concurrent += 1
      maxConcurrent = Math.max(maxConcurrent, concurrent)
      return new Promise((resolve) => pending.push(() => { concurrent -= 1; resolve({ keyword: '' }) }))
    },
    config: { maxQueueFrames: 3 },
    captureFactory: async (onFrame) => { det._testFrames = onFrame; return { ctx: { state: 'running' }, inRate: 16000, close: () => {} } },
  })
  await startDetector(det)
  // Frame i has a distinct constant sample (i+1)/100; the first is immediately in flight.
  for (let i = 0; i < 8; i++) det._testFrames(new Float32Array(64).fill((i + 1) / 100))
  await flush(2)
  let d = det.getDiagnostics()
  assert.equal(calls.length, 1, 'only one wakeFeed in flight')
  assert.equal(d.inFlight, 1)
  assert.equal(d.queued, 3, 'queue is bounded to maxQueueFrames')
  assert.equal(d.droppedFrames, 4, 'oldest overflow frames were dropped')
  assert.equal(maxConcurrent, 1)
  const expected = [0.01, 0.06, 0.07, 0.08].map(v => Math.round(v * 32767))
  // Drain by resolving each in-flight call in order. FIFO should be frames 0,5,6,7.
  for (let i = 0; i < 4; i++) {
    assert.equal(calls.length, i + 1, `expected call ${i + 1} to be the only in-flight feed`)
    assert.equal(firstInt16(calls[i].pcm), expected[i], `feed order at step ${i}`)
    const resolve = pending.shift()
    assert.ok(resolve, 'pending resolver available')
    resolve()
    await flush(3)
  }
  assert.equal(calls.length, 4, 'only in-flight + 3 queued frames are fed')
  const firsts = calls.map(call => firstInt16(call.pcm))
  assert.deepEqual(firsts, expected)
  assert.equal(maxConcurrent, 1)
  d = det.getDiagnostics()
  assert.equal(d.queued, 0)
  assert.equal(d.inFlight, 0)
  assert.equal(d.droppedFrames, 4)
  assert.equal(d.peakQueue, 3)
})

test('keyword detection emits exactly one bare-wake event, stops feeding, holds through suppress, and resets on resume', async () => {
  let mode = 'deferred'
  let resolveFirst = null
  const pending = []
  const feedCalls = []
  const wakes = []
  const errors = []
  const capture = { creates: 0, closes: 0 }
  const det = new AcousticWakeDetector({
    wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model', threshold: 0.2, keywordsCount: 18 }),
    wakeFeed: (payload) => {
      feedCalls.push(payload)
      if (mode === 'auto') return Promise.resolve({ keyword: '' })
      return new Promise((resolve) => { pending.push(resolve); if (!resolveFirst) resolveFirst = resolve })
    },
    onWake: (evt) => wakes.push(evt),
    onError: (error) => errors.push(error),
    captureFactory: async (onFrame) => {
      capture.creates += 1
      det._testFrames = onFrame
      return { ctx: { state: 'running' }, inRate: 16000, close: () => { capture.closes += 1 } }
    },
  })
  await startDetector(det)
  det._testFrames(new Float32Array(64).fill(0.1)) // in-flight call 1
  det._testFrames(new Float32Array(64).fill(0.2)) // queued
  det._testFrames(new Float32Array(64).fill(0.3)) // queued
  await flush(2)
  assert.equal(feedCalls.length, 1)
  assert.equal(det.getDiagnostics().queued, 2)
  resolveFirst({ keyword: '@siri', audioMs: 128, startTime: 0.1, ms: 3.2 })
  await flush(8)
  assert.equal(wakes.length, 1, 'must wake once for one acoustic detection')
  assert.deepEqual(wakes[0], { command: '', transcript: 'siri', matched: 'siri', keyword: 'siri', source: 'kws', engine: 'sherpa-onnx-kws' })
  let d = det.getDiagnostics()
  assert.equal(d.wakeCount, 1)
  assert.equal(d.lastKeyword, 'siri')
  assert.equal(d.lastTranscript, 'siri')
  assert.equal(d.state, 'listening')
  assert.equal(d.holding, true)
  assert.equal(d.feeding, false)
  assert.equal(d.queued, 0, 'frames queued behind a detected keyword are discarded')
  assert.equal(feedCalls.length, 1, 'queued frames must not be fed after the hit')
  // Further frames from the still-open AudioWorklet are ignored while holding.
  det._testFrames(new Float32Array(64).fill(0.4))
  await flush()
  assert.equal(feedCalls.length, 1)
  // App handles wakeDetected → suppresses; still no feeding.
  det.setSuppressed(true)
  d = det.getDiagnostics()
  assert.equal(d.suppressed, true)
  assert.equal(d.feeding, false)
  assert.equal(d.active, false, 'suppression releases the KWS microphone immediately')
  assert.equal(d.ctxState, 'none')
  assert.equal(capture.closes, 1, 'the capture close handler ran on suppression')
  assert.equal(d.captureOpenedCount, 1)
  assert.equal(d.captureReleasedCount, 1)
  assert.equal(errors.length, 0, 'an intentional suppression release must never be a fatal error')
  det._testFrames(new Float32Array(64).fill(0.5))
  await flush()
  assert.equal(feedCalls.length, 1)
  assert.equal(errors.length, 0, 'a stale frame after release is ignored, not fatal')
  // Listening/TTS finished → app releases suppression; a fresh wakeStart stream
  // and a brand-new capture are required (never reuse a released microphone).
  mode = 'auto'
  det.setSuppressed(false)
  await flush(10)
  d = det.getDiagnostics()
  assert.equal(d.state, 'listening')
  assert.equal(d.wakeStartCount, 2, 'each resume calls wakeStart for a fresh KWS stream')
  assert.equal(capture.creates, 2, 'each resume acquires a new capture')
  assert.equal(d.captureOpenedCount, 2)
  assert.equal(d.captureReleasedCount, 1)
  assert.equal(d.suppressed, false)
  assert.equal(d.holding, false)
  assert.equal(d.feeding, true)
  assert.equal(d.active, true)
  assert.equal(errors.length, 0)
  det._testFrames(new Float32Array(64).fill(0.6))
  await flush()
  assert.equal(feedCalls.length, 2, 'new frames are fed again after resume')
  assert.equal(wakes.length, 1)
})

test('disable releases capture and stops feeding; enable reacquires and restarts KWS (tray sleep recover)', async () => {
  const feedCalls = []
  const capture = { creates: 0, closes: 0 }
  const det = new AcousticWakeDetector({
    wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model' }),
    wakeFeed: async (payload) => { feedCalls.push(payload); return { keyword: '' } },
    captureFactory: async (onFrame) => {
      capture.creates += 1
      det._testFrames = onFrame
      return { ctx: { state: 'running' }, inRate: 16000, close: () => { capture.closes += 1 } }
    },
  })
  await startDetector(det)
  det._testFrames(new Float32Array(64).fill(0.1))
  await flush()
  assert.equal(feedCalls.length, 1)
  await det.setEnabled(false)
  let d = det.getDiagnostics()
  assert.equal(d.enabled, false)
  assert.equal(d.state, 'off')
  assert.equal(d.active, false)
  assert.equal(d.feeding, false)
  assert.equal(capture.closes, 1)
  det._testFrames(new Float32Array(64).fill(0.2)) // stale worklet callback after disable
  await flush()
  assert.equal(feedCalls.length, 1, 'no feeding while disabled')
  await det.setEnabled(true)
  await flush()
  d = det.getDiagnostics()
  assert.equal(d.enabled, true)
  assert.equal(d.state, 'listening')
  assert.equal(d.active, true)
  assert.equal(d.feeding, true)
  assert.equal(d.wakeStartCount, 2)
  assert.equal(capture.creates, 2)
  det._testFrames(new Float32Array(64).fill(0.3))
  await flush()
  assert.equal(feedCalls.length, 2)
  // Repeated setEnabled(true) / config events must not restart or double-open the mic.
  await det.setEnabled(true)
  await det.setEnabled(true)
  assert.equal(det.getDiagnostics().wakeStartCount, 2)
  assert.equal(capture.creates, 2)
})

test('wakeStart rejection triggers onError once, releases capture and marks error for app fallback', async () => {
  const errors = []
  const states = []
  const capture = { closes: 0, creates: 0 }
  const det = new AcousticWakeDetector({
    wakeStart: async () => { throw new Error('KWS model missing') },
    wakeFeed: async () => ({ keyword: '' }),
    onError: (error) => errors.push(error),
    onState: (s) => states.push(s),
    captureFactory: async () => { capture.creates += 1; return { ctx: { state: 'running' }, inRate: 16000, close: () => { capture.closes += 1 } } },
  })
  det.setSuppressed(false)
  await det.setEnabled(true)
  await flush()
  assert.equal(errors.length, 1, 'single onError for the app to switch to legacy ASR')
  assert.match(errors[0].message, /model missing/)
  const d = det.getDiagnostics()
  assert.equal(d.state, 'error')
  assert.equal(d.enabled, false)
  assert.equal(d.active, false)
  assert.equal(d.lastError, 'KWS model missing')
  assert.equal(capture.creates, 0, 'failed wakeStart never opens the microphone')
  assert.equal(capture.closes, 0)
  assert.equal(d.wakeStartCount, 1)
  assert.equal(d.wakeFeedCount, 0)
  assert.ok(states.includes('starting') && states.includes('error'))
})

test('one failed wakeFeed is tolerated; consecutive failure limit triggers fallback error once', async () => {
  let fail = true
  let calls = 0
  const errors = []
  const capture = { closes: 0 }
  const det = new AcousticWakeDetector({
    wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model' }),
    wakeFeed: async () => { calls += 1; if (fail) throw new Error('temporary KWS failure'); return { keyword: '' } },
    onError: (error) => errors.push(error),
    config: { maxConsecutiveFeedFailures: 2 },
    captureFactory: async (onFrame) => { det._testFrames = onFrame; return { ctx: { state: 'running' }, inRate: 16000, close: () => { capture.closes += 1 } } },
  })
  await startDetector(det)
  det._testFrames(new Float32Array(64).fill(0.1))
  await flush()
  assert.equal(calls, 1)
  assert.equal(errors.length, 0, 'one transient failure must not fall back yet')
  assert.equal(det.getDiagnostics().feedFailures, 1)
  assert.match(det.getDiagnostics().lastError, /temporary KWS failure/)
  fail = false
  det._testFrames(new Float32Array(64).fill(0.2))
  await flush()
  assert.equal(calls, 2)
  assert.equal(det.getDiagnostics().feedFailures, 0, 'a success resets the failure streak')
  assert.equal(det.getDiagnostics().lastError, '')
  fail = true
  det._testFrames(new Float32Array(64).fill(0.3))
  await flush()
  assert.equal(errors.length, 0, 'first failure of a new streak is still tolerated')
  det._testFrames(new Float32Array(64).fill(0.4))
  await flush()
  assert.equal(calls, 4)
  assert.equal(errors.length, 1, 'second consecutive failure triggers fallback exactly once')
  const d = det.getDiagnostics()
  assert.equal(d.state, 'error')
  assert.equal(d.enabled, false)
  assert.equal(d.active, false)
  assert.equal(d.feeding, false)
  assert.equal(capture.closes, 1)
  det._testFrames(new Float32Array(64).fill(0.5))
  await flush()
  assert.equal(calls, 4, 'no feeding after fatal fallback error')
  assert.equal(errors.length, 1)
})

test('suppression releases the browser capture; ended during suppression is ignored; a fresh capture is acquired and a later unexpected ended still fails', async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const ctxDesc = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  const awnDesc = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode')
  const env = { streams: [], contexts: [] }
  class Track { constructor() { this.onended = null; this.stopped = false } stop() { this.stopped = true } }
  class Ctx {
    constructor() { this.state = 'running'; this.sampleRate = 16000; this.destination = {}; this.audioWorklet = null; env.contexts.push(this) }
    resume() { return Promise.resolve() }
    close() { this.state = 'closed'; return Promise.resolve() }
    addEventListener() {}
    createMediaStreamSource() { return { connect() {}, disconnect() {} } }
    createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, connect() {}, disconnect() {} } }
    createGain() { return { gain: { value: 0 }, connect() {}, disconnect() {} } }
    createScriptProcessor() { return { onaudioprocess: null, connect() {}, disconnect() {} } }
  }
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { async getUserMedia() { const track = new Track(); const stream = { getTracks: () => [track], getAudioTracks: () => [track] }; env.streams.push({ track, stream }); return stream } } } })
    globalThis.AudioContext = Ctx
    globalThis.AudioWorkletNode = undefined
    const errors = []
    const det = new AcousticWakeDetector({
      wakeStart: async () => ({ engine: 'sherpa-onnx-kws', model: 'test-kws-model' }),
      wakeFeed: async () => ({ keyword: '' }),
      onError: (error) => errors.push(error),
    })
    det.setSuppressed(false)
    await det.setEnabled(true)
    await flush(12)
    const first = env.streams[0]
    const oldHandler = first.track.onended
    assert.equal(det.getDiagnostics().active, true)
    assert.equal(typeof oldHandler, 'function')
    det.setSuppressed(true)
    let d = det.getDiagnostics()
    assert.equal(d.active, false)
    assert.equal(d.ctxState, 'none')
    assert.equal(first.track.stopped, true, 'suppression stops the real media track')
    assert.equal(env.contexts[0].state, 'closed', 'suppression closes our AudioContext')
    assert.equal(errors.length, 0, 'releasing ourselves is never a fatal error')
    oldHandler()
    await flush(4)
    assert.equal(errors.length, 0, 'a late ended callback from the released track is ignored')
    assert.equal(det.getDiagnostics().state !== 'error', true)
    assert.equal(det.getDiagnostics().enabled, true)

    det.setSuppressed(false)
    await flush(14)
    const second = env.streams[1]
    d = det.getDiagnostics()
    assert.equal(d.active, true)
    assert.equal(d.state, 'listening')
    assert.equal(second.track === first.track, false, 'resume acquires a brand-new track')
    assert.equal(env.contexts.length, 2)
    assert.equal(d.captureOpenedCount, 2)
    assert.equal(d.captureReleasedCount, 1)
    second.track.onended()
    await flush(6)
    assert.equal(errors.length, 1, 'an unexpected ended while listening still reaches app fallback')
    assert.equal(errors[0].message, '麦克风连接中断了。')
    d = det.getDiagnostics()
    assert.equal(d.state, 'error')
    assert.equal(d.active, false)
    assert.equal(second.track.stopped, true)
    assert.equal(env.contexts[1].state, 'closed')
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc); else delete globalThis.navigator
    if (ctxDesc) Object.defineProperty(globalThis, 'AudioContext', ctxDesc); else delete globalThis.AudioContext
    if (awnDesc) Object.defineProperty(globalThis, 'AudioWorkletNode', awnDesc); else delete globalThis.AudioWorkletNode
  }
})
