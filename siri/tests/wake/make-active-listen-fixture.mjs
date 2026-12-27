// Rebuild tests/wake/fixtures/active-listen-loop.wav (+ soft / legacy-gap variants):
//   lead silence -> "Siri." -> 3.6 s gap -> "现在几点了？" -> 6 s tail -> loop
// The wake segment comes from the already-committed siri-hi-sapi.wav ("Siri."); the
// command-only segment is synthesized via Windows System.Speech by the sibling .ps1.
// Keeping the command separate makes the wake detector finish on "Siri." alone, then
// VoiceIO active listening picks up the later local-skill question after the chime.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { encodeWav, extractPcm16 } from '../../src/voice/wav.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(HERE, 'fixtures')
const SAMPLE_RATE = 22050
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'siri-active-fixture-'))
try {
  const commandPath = path.join(tempDir, 'clock.wav')
  execFileSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(HERE, 'make-active-listen-fixture.ps1'), '-OutPath', commandPath,
  ], { stdio: 'inherit', windowsHide: true, timeout: 30000 })
  const wake = extractPcm16(fs.readFileSync(path.join(FIXTURES, 'siri-hi-sapi.wav')))
  const command = extractPcm16(fs.readFileSync(commandPath))
  if (wake.sampleRate !== SAMPLE_RATE || command.sampleRate !== SAMPLE_RATE || wake.channels !== 1 || command.channels !== 1) {
    throw new Error(`unexpected fixture format: wake=${wake.sampleRate}/${wake.channels}, command=${command.sampleRate}/${command.channels}`)
  }
  const silence = (ms) => Buffer.alloc(Math.round((SAMPLE_RATE * ms) / 1000) * 2)
  const parts = [
    { name: 'lead', ms: 1100, pcm: silence(1100) },
    { name: 'wake', ms: wake.durationMs, pcm: wake.pcm },
    { name: 'gap', ms: 3600, pcm: silence(3600) },
    { name: 'command', ms: command.durationMs, pcm: command.pcm },
    { name: 'tail', ms: 6000, pcm: silence(6000) },
  ]
  let at = 0
  for (const part of parts) {
    part.startMs = at
    at += Math.round(part.pcm.length / 2 / SAMPLE_RATE * 1000)
    console.log(`${part.name.padEnd(7)} start=${part.startMs}ms duration=${part.ms}ms`)
  }
  const wav = encodeWav(Buffer.concat(parts.map(part => part.pcm)), { sampleRate: SAMPLE_RATE })
  const out = path.join(FIXTURES, 'active-listen-loop.wav')
  fs.writeFileSync(out, wav)
  console.log(`wrote ${out} (${wav.length} bytes, ${at} ms; expected speech gap about 4.6 s)`)

  // Soft-speech variant: wake word stays at normal level, but the command is
  // attenuated to ~16% (RMS ~0.012, peak ~0.087). That is audible above the new
  // 0.008 VoiceIO threshold but below the old 0.016 one, simulating a quiet user.
  const SOFT = 0.16
  const scaled = Buffer.alloc(command.pcm.length)
  for (let i = 0; i < command.pcm.length; i += 2) {
    const v = Math.round(command.pcm.readInt16LE(i) * SOFT)
    scaled.writeInt16LE(Math.max(-32768, Math.min(32767, v)), i)
  }
  const softParts = parts.map(part => part.name === 'command' ? { ...part, pcm: scaled } : part)
  const softWav = encodeWav(Buffer.concat(softParts.map(part => part.pcm)), { sampleRate: SAMPLE_RATE })
  const softOut = path.join(FIXTURES, 'active-listen-soft-loop.wav')
  fs.writeFileSync(softOut, softWav)
  console.log(`wrote ${softOut} (${softWav.length} bytes; command scaled to ${SOFT * 100}% => RMS ~${(0.0756 * SOFT).toFixed(4)})`)

  // Longer gap for the legacy ASR fallback test: ASR loading/transcription can delay
  // the first wake by a second or two, so leave 7 s before the command instead of 3.6 s.
  const legacyParts = parts.map(part => part.name === 'gap' ? { ...part, ms: 7000, pcm: silence(7000) } : part)
  const legacyWav = encodeWav(Buffer.concat(legacyParts.map(part => part.pcm)), { sampleRate: SAMPLE_RATE })
  const legacyOut = path.join(FIXTURES, 'active-listen-legacy-loop.wav')
  fs.writeFileSync(legacyOut, legacyWav)
  console.log(`wrote ${legacyOut} (${legacyWav.length} bytes; 7 s gap before command for legacy ASR fallback)`)
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true })
}
