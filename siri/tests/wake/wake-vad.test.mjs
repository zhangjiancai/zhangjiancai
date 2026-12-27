/**
 * Wake-word VAD behavior tests (no microphone or Electron needed).
 * The detector's real frame segmentation is exercised with synthetic levels and
 * with the committed 22.05 kHz SAPI fixtures resampled to 16 kHz. A stub
 * transcribe() returns the real SenseVoice transcript observed for each fixture
 * (tests/wake/probe-transcripts.mjs), isolating VAD sensitivity/latency assertions
 * from the STT worker; actual end-to-end recognition is covered by e2e/wake.mjs
 * and tests/voice/active-listen-e2e.mjs.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractPcm16 } from '../../src/voice/wav.mjs'

const require = createRequire(import.meta.url)
const { WakeWordDetector } = require('../../src/renderer/services/wake.js')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SR = 16000
const FRAME = 2048 // 128 ms; must match FRAME_SIZE in wake.js
const FRAME_MS = (FRAME / SR) * 1000

function toneFrame(rms) {
  const frame = new Float32Array(FRAME)
  const amp = rms * Math.SQRT2
  for (let i = 0; i < FRAME; i++) frame[i] = amp * Math.sin((2 * Math.PI * 440 * i) / SR)
  return frame
}

function silentFrame() { return new Float32Array(FRAME) }

function makeDetector({ config = {}, result = async () => 'not a wake word', noiseFloor = 0.0012 } = {}) {
  const wakes = []
  const transcriptions = []
  const detector = new WakeWordDetector({
    transcribe: async (pcm) => {
      transcriptions.push(Buffer.from(pcm))
      return await result(transcriptions.length, pcm)
    },
    onWake: (event) => wakes.push(event),
    config,
  })
  detector.enabled = true
  detector.suppressed = false
  detector.inRate = SR
  detector.noiseFloor = noiseFloor
  detector.cooldownUntil = 0
  return { detector, wakes, transcriptions }
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function resample16k(wav) {
  const ex = extractPcm16(wav)
  if (ex.sampleRate === SR) return Float32Array.from(new Int16Array(ex.pcm.buffer, ex.pcm.byteOffset, ex.pcm.byteLength / 2), v => v / 32768)
  const inN = ex.pcm.length / 2
  const outN = Math.round((inN * SR) / ex.sampleRate)
  const ratio = ex.sampleRate / SR
  const out = new Float32Array(outN)
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(inN - 1, i0 + 1)
    const frac = pos - i0
    const a = ex.pcm.readInt16LE(i0 * 2)
    const b = ex.pcm.readInt16LE(i1 * 2)
    out[i] = (a + (b - a) * frac) / 32768
  }
  return out
}

test('new wake VAD defaults: lower threshold, one-frame onset, 2-frame pre-roll, shorter tail/max', () => {
  const { detector } = makeDetector()
  assert.equal(detector.config.endSilenceMs, 470)
  assert.equal(detector.config.maxSpeechMs, 3800)
  assert.equal(detector.config.minSpeechMs, 260)
  assert.equal(detector.config.onsetFrames, 1)
  assert.equal(detector.config.preRollFrames, 2)
  assert.equal(detector.config.cooldownMs, 800)
  assert.ok(detector.config.words.length >= 80, 'expanded homophone/Latin word list should be loaded')
})

test('one quiet loud-frame starts speech at the new threshold; two history frames are kept without duplication', () => {
  const { detector } = makeDetector()
  const before1 = silentFrame()
  const before2 = silentFrame()
  detector._onFrame(before1)
  detector._onFrame(before2)
  assert.equal(detector.inSpeech, false)
  assert.deepEqual(detector.preRoll, [before1, before2], 'two-frame pre-roll history is buffered')

  // RMS 0.011 is above the new threshold max(0.008, floor*2.0+0.0015) = 0.008
  // but below the old max(0.016, floor*3.2), and the old code also needed two loud frames.
  const onset = toneFrame(0.011)
  detector._onFrame(onset)
  assert.equal(detector.inSpeech, true, 'a single above-threshold frame should start speech')
  assert.equal(detector.frames.length, 3, '2 pre-roll frames + onset frame = 384 ms leading context')
  assert.equal(detector.frames[0], before1)
  assert.equal(detector.frames[1], before2)
  assert.equal(detector.frames[2], onset)
  assert.equal(detector.frames.filter(frame => frame === onset).length, 1, 'onset frame must not be duplicated')
  assert.equal(detector.preRoll.length, 0)
  assert.ok(detector.getDiagnostics().threshold >= 0.008 && detector.getDiagnostics().threshold < 0.012)
  assert.equal(detector.getDiagnostics().onsetFrames, 1)
  assert.equal(detector.getDiagnostics().preRollFrames, 0)
})

test('end-of-speech tail is four 128 ms silent frames (~512 ms of audio, configured 470 ms)', async () => {
  const { detector, wakes, transcriptions } = makeDetector({ result: async () => 'Siri.' })
  detector._onFrame(toneFrame(0.02)) // start without pre-roll -> 1-frame onset, speechMs=128
  assert.equal(detector.inSpeech, true)
  for (let i = 1; i <= 3; i++) {
    detector._onFrame(silentFrame())
    assert.equal(transcriptions.length, 0, `segment must still be open after ${i} silent frame(s)`)
  }
  detector._onFrame(silentFrame())
  assert.equal(transcriptions.length, 1, 'segment closes on the fourth silent frame (512 ms >= 470 ms)')
  await flush()
  assert.equal(wakes.length, 1)
  assert.equal(wakes[0].command, '')
  assert.equal(wakes[0].matched, 'Siri')
  assert.equal(wakes[0].transcript, 'Siri.')
  assert.equal(transcriptions[0].byteLength, FRAME * 2 * 5, 'PCM keeps onset + four trailing frames intact')
})

test('maxSpeechMs 3800 stops a continuous utterance at 30 frames (3840 ms), including the onset frame', async () => {
  const { detector, wakes, transcriptions } = makeDetector({ result: async () => '这只是普通的一句话。' })
  detector._onFrame(toneFrame(0.02))
  let fed = 1
  while (!detector.busy && fed < 60) {
    detector._onFrame(toneFrame(0.02))
    fed += 1
  }
  assert.equal(detector.busy, true)
  assert.equal(fed, 30, 'ceil(3800 / 128) = 30 frames')
  assert.equal(transcriptions.length, 1)
  assert.equal(transcriptions[0].byteLength, 30 * FRAME * 2)
  await flush()
  assert.equal(wakes.length, 0, 'ordinary sentence does not trigger a wake')
  assert.equal(detector.lastTranscript, '这只是普通的一句话。')
  assert.equal(detector.busy, false)
})

test('real SAPI fixtures are segmented as one wake utterance with the expected command', async () => {
  // Transcripts below are the observed SenseVoice outputs (probe-transcripts.mjs).
  const cases = [
    ['hey-siri-open-zh.wav', 'he siri,打开记事本。', '打开记事本。', 'he siri'],
    ['hi-siri-en.wav', 'Hi, Siri, what is the capital of China.', 'what is the capital of China.', 'Hi, Siri'],
    ['siri-hi-sapi.wav', 'Siri.', '', 'Siri'],
    ['siri-open-zh.wav', 'siri,打开记事本。', '打开记事本。', 'siri'],
    ['siri-question-zh.wav', 'siri中国的首都是哪里？', '中国的首都是哪里？', 'siri'],
    ['xili-open-zh.wav', '西礼打开记事本。', '打开记事本。', '西礼'],
  ]
  for (const [file, transcript, command, matched] of cases) {
    const samples = resample16k(readFileSync(path.join(HERE, 'fixtures', file)))
    const { detector, wakes, transcriptions } = makeDetector({ result: async () => transcript })
    for (let offset = 0; offset < samples.length; offset += FRAME) {
      const frame = new Float32Array(FRAME)
      frame.set(samples.subarray(offset, Math.min(offset + FRAME, samples.length)))
      detector._onFrame(frame)
    }
    await flush()
    assert.equal(transcriptions.length, 1, `${file}: expected one wake segment`)
    assert.equal(wakes.length, 1, `${file}: expected one wake event`)
    assert.equal(wakes[0].command, command, `${file}: command`)
    assert.equal(wakes[0].matched.toLowerCase(), matched.toLowerCase(), `${file}: matched wake text`)
    assert.ok(transcriptions[0].byteLength >= FRAME * 2 * 5, `${file}: segment should contain real leading speech, not a 1-frame blip`)
    assert.ok(transcriptions[0].byteLength <= Math.round((detector.config.maxSpeechMs / FRAME_MS) + 1) * FRAME * 2, `${file}: segment capped by maxSpeechMs`)
  }
})

test('a command-only fixture ("现在几点了？") never wakes', async () => {
  const commandOnly = resample16k(readFileSync(path.join(HERE, 'fixtures', 'active-listen-loop.wav')))
  // Locate the command-only segment from the documented generator timeline: starts at ~6.20 s.
  const from = Math.round(6.1 * SR)
  const to = Math.round(8.4 * SR)
  const { detector, wakes, transcriptions } = makeDetector({ result: async () => '现在几点了？' })
  const samples = commandOnly.subarray(from, to)
  for (let offset = 0; offset < samples.length; offset += FRAME) {
    const frame = new Float32Array(FRAME)
    frame.set(samples.subarray(offset, Math.min(offset + FRAME, samples.length)))
    detector._onFrame(frame)
  }
  await flush()
  assert.equal(transcriptions.length, 1)
  assert.equal(wakes.length, 0)
  assert.equal(detector.lastTranscript, '现在几点了？')
})
