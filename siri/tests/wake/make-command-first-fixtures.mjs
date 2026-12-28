// Siri 2.6 wake E2E fixtures: command first, wake word second.
//
// Chromium's --use-file-for-fake-audio-capture starts a NEW fake-audio stream
// from the beginning of the file. Since 2.6 both KWS and legacy release their
// microphone while VoiceIO captures the command, a fresh VoiceIO stream would
// otherwise replay the leading "Siri." from the old wake-first fixtures and
// never reach the later "现在几点了？".
//
// Put the question first and the wake word at the end of the loop:
//   1.1 s lead | 现在几点了？ | gap | Siri. | 6 s tail (loop)
// The initial KWS/legacy stream therefore wakes near the END, then VoiceIO's
// fresh stream hears the question at its beginning. No production code or
// original wake-first fixture (still used by VAD/KWS unit tests) is changed.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeWav, extractPcm16 } from '../../src/voice/wav.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(HERE, 'fixtures')
const read = (name) => extractPcm16(fs.readFileSync(path.join(FIXTURES, name)))
const oldLoop = read('active-listen-loop.wav')
const wake = read('siri-hi-sapi.wav')
const SR = oldLoop.sampleRate
if (wake.sampleRate !== SR || oldLoop.channels !== 1 || wake.channels !== 1) throw new Error('expect 22.05 kHz mono fixtures')
const samplesAt = (ms) => Math.round((SR * ms) / 1000)
const oldWakeEnd = samplesAt(1100) + wake.pcm.length / 2
const cmdStart = oldWakeEnd + samplesAt(3600) // old timeline: 1100 lead + 1495 wake + 3600 gap
const cmdEnd = oldLoop.pcm.length / 2 - samplesAt(6000) // old tail = 6 s
const command = oldLoop.pcm.subarray(cmdStart * 2, cmdEnd * 2)
const commandMs = Math.round((command.length / 2 / SR) * 1000)
const silence = (ms) => Buffer.alloc(samplesAt(ms) * 2)
const lead = silence(1100)
const tail = silence(6000)
const soft = Buffer.alloc(command.length)
for (let i = 0; i < command.length; i += 2) {
  soft.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(command.readInt16LE(i) * 0.16))), i)
}
function write(name, gapMs, commandPcm) {
  const out = encodeWav(Buffer.concat([lead, commandPcm, silence(gapMs), wake.pcm, tail]), { sampleRate: SR })
  const file = path.join(FIXTURES, name)
  fs.writeFileSync(file, out)
  console.log(`${name}: lead 1100ms | command ${commandMs}ms | gap ${gapMs}ms | Siri. ${wake.durationMs}ms | tail 6000ms (${out.length} bytes)`)
}
write('active-listen-cmd-first-loop.wav', 3000, command)
write('active-listen-cmd-first-soft-loop.wav', 3000, soft)
write('active-listen-cmd-first-legacy-loop.wav', 7000, command)
console.log(`Siri. spoken end relative to capture open: normal/soft ${1100 + commandMs + 3000 + 629}ms, legacy/fallback ${1100 + commandMs + 7000 + 629}ms`)
