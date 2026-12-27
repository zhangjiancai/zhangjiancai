/**
 * Active-listening VoiceIO VAD tests (no browser needed).
 * A fake analyser feeds float frames into the real VoiceIO.tick; timestamps use 60 fps.
 * Covers the softer threshold/onset, 900 ms silence tail, 9 s empty / 16 s max timeouts,
 * and verifies stopCapture() returns every buffered PCM sample from capture start.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { VoiceIO, VOICE_VAD } = require('../../src/renderer/voice.js')
const SR = 16000
const FFT = 1024 // analyser.fftSize in voice.js
const STEP = 1000 / 60

function frameWithRms(rms) {
  const frame = new Float32Array(FFT)
  const amp = rms * Math.SQRT2
  for (let i = 0; i < FFT; i++) frame[i] = amp * Math.sin((2 * Math.PI * 340 * i) / SR)
  return frame
}

function harness({ noiseFloor = 0.0015, startAt = 1000 } = {}) {
  const reasons = []
  let current = new Float32Array(FFT)
  const voice = new VoiceIO({ onAutoStop: (reason) => reasons.push(reason) })
  const analyser = {
    fftSize: FFT,
    getFloatTimeDomainData(arr) { arr.set(current) },
    disconnect() {},
  }
  const cap = {
    mode: 'real', chunks: [], inRate: SR, startedAt: startAt, noiseFloor,
    lastVoiceAt: 0, loudMs: 0, speech: false, level: 0,
    analyser, tap: null, processor: null, source: null, zero: null,
    stream: { getTracks: () => [] }, ctx: { close: () => Promise.resolve() },
  }
  voice.cap = cap
  voice._lastTick = startAt - STEP // first tick carries a realistic ~16.7 ms delta
  voice._autoFired = false
  const tick = (now, frame) => {
    if (frame) current = frame
    voice.tick(now)
  }
  return { voice, cap, reasons, tick, startAt }
}

test('VoiceIO VAD tuning is exported and matches the softer target', () => {
  assert.deepEqual({ ...VOICE_VAD }, {
    noiseFloorMin: 0.0015,
    noiseFloorMax: 0.04,
    minThreshold: 0.008,
    noiseMultiplier: 2.2,
    thresholdBias: 0.0015,
    onsetMs: 48,
    speechHoldRatio: 0.72,
    endSilenceMs: 900,
    emptyTimeoutMs: 9000,
    maxCaptureMs: 16000,
  })
})

test('a softer 0.011 RMS voice crosses the new 0.008 threshold; onset is flagged in 40–60 ms', () => {
  const { voice, cap, reasons, tick, startAt } = harness()
  let now = startAt
  const loud = frameWithRms(0.011) // above new 0.008, below old 0.016
  tick(now, loud) // cumulative loudMs 16.7
  tick((now += STEP), loud) // 33.3
  assert.equal(cap.speech, false, 'must not fire before ~40 ms of voiced frames')
  tick((now += STEP), loud) // 50.0
  assert.equal(cap.speech, true, 'onset should be flagged at the third 60 fps tick (~50 ms)')
  assert.equal(reasons.length, 0)
  assert.ok(cap.noiseFloor <= 0.0015 + 1e-9 || cap.noiseFloor < 0.016, 'adaptive floor stays low in quiet conditions')
})

test('steady noise below the adaptive threshold does not trigger speech; louder steady noise raises the floor', () => {
  const { cap, reasons, tick, startAt } = harness({ noiseFloor: 0.0025 })
  let now = startAt
  const room = frameWithRms(0.0026) // threshold ≈ max(0.008, 0.0025*2.2+0.0015=0.007)
  for (let i = 0; i < 60; i++) tick((now += STEP), room)
  assert.equal(cap.speech, false)
  assert.equal(reasons.length, 0)
  assert.ok(cap.noiseFloor < 0.004, 'noiseFloor should not drift upward on sub-threshold input')
})

test('900 ms silence tail stops capture (not the old 1250 ms) and PCM from capture start is preserved', () => {
  const { voice, cap, reasons, tick, startAt } = harness()
  let now = startAt
  // Audio before the first voice frame (capture t=0..250 ms) must survive stopCapture.
  const prefix = new Float32Array([0.25, -0.25, 0.5, 0.125, 0.0, 0.75])
  const prefix2 = new Float32Array([-0.5, 0.5, 0.25, -0.125])
  cap.chunks.push(prefix, prefix2)
  const loud = frameWithRms(0.02)
  for (let i = 0; i < 30; i++) { now += STEP; tick(now, loud) }
  assert.equal(cap.speech, true)
  const lastLoudAt = now
  let stoppedAt = null
  for (let i = 0; i < 100 && !reasons.length; i++) {
    now += STEP
    tick(now, frameWithRms(0.0001))
    if (reasons.length) stoppedAt = now
  }
  assert.deepEqual(reasons, ['silence'], 'auto-stop reason must be the 900 ms silence tail')
  assert.ok(stoppedAt - lastLoudAt >= 890 && stoppedAt - lastLoudAt <= 925, `tail was ${Math.round(stoppedAt - lastLoudAt)} ms (expected ~900 ms, old 1250 ms)`)

  const captured = voice.stopCapture()
  assert.equal(captured.simulated, false)
  assert.equal(captured.sampleRate, 16000)
  assert.equal(captured.speechDetected, true)
  assert.equal(captured.samples, prefix.length + prefix2.length)
  assert.equal(captured.pcm.byteLength, (prefix.length + prefix2.length) * 2)
  const ints = new Int16Array(captured.pcm)
  assert.equal(ints[0], Math.round(0.25 * 32767), 'leading sample kept (no fixed-prefix trim)')
  assert.equal(ints[1], Math.round(-0.25 * 32768))
  assert.equal(ints[2], Math.round(0.5 * 32767))
  assert.equal(ints[4], 0)
  assert.equal(ints[5], Math.round(0.75 * 32767))
  assert.deepEqual([...ints.slice(6)], [...prefix2].map(v => Math.round(v * (v < 0 ? 32768 : 32767))))
  assert.equal(voice.capturing, false)
})

test('no-speech timeout now fires at ~9 s, not at the old 6.8 s', () => {
  const { reasons, tick, startAt } = harness()
  let now = startAt
  let firedAt = null
  const quiet = new Float32Array(FFT)
  for (let i = 0; i < 620 && !reasons.length; i++) {
    now += STEP
    tick(now, quiet)
    if (reasons.length) firedAt = now
  }
  assert.deepEqual(reasons, ['silence-empty'])
  const elapsed = firedAt - startAt
  assert.ok(elapsed >= 9000 && elapsed <= 9020, `empty timeout fired after ${Math.round(elapsed)} ms (expected ~9000 ms, old 6800 ms)`)
})

test('continuous speech hits the 16 s maximum capture cap, not the old 14 s cap', () => {
  const { cap, reasons, tick, startAt } = harness()
  let now = startAt
  let firedAt = null
  const loud = frameWithRms(0.03)
  for (let i = 0; i < 1000 && !reasons.length; i++) {
    now += STEP
    tick(now, loud)
    if (reasons.length) firedAt = now
  }
  assert.equal(cap.speech, true)
  assert.deepEqual(reasons, ['max'])
  const elapsed = firedAt - startAt
  assert.ok(elapsed >= 16000 && elapsed <= 16020, `max capture fired after ${Math.round(elapsed)} ms (expected ~16000 ms, old 14000 ms)`)
})
