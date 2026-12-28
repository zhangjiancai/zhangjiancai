/**
 * Siri 2.6 voice-history E2E — real Electron main + real KWS worker + real STT, isolated state.
 *
 * Uses direct window.siri.call() so it isolates the main/worker history contract:
 *   wakeStart(history on) → wakeFeed real SAPI "Siri" clip → main captures the in-memory
 *   wake-word ring → transcribe(source:'command') → interaction dir with wake.wav + command.wav
 *   + meta.json → ask local time attaches answer → kwsLearnSample saves raw learning clip WAV →
 *   toggle off skips saving → toggle on → clearVoiceHistory empties both trees.
 * No real microphone and no DUT-style full Siri voice flow (covered by tests/e2e/wake.mjs and settings.mjs).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import { extractPcm16 } from '../../src/voice/wav.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tag = String(process.env.SIRI_E2E_TAG || 'history').replace(/[^a-zA-Z0-9_-]/g, '_')
const out = path.join(ROOT, '.tmp', `e2e-voice-history-${tag}`)
const stateDir = path.join(ROOT, '.tmp', `e2e-voice-history-state-${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `e2e-voice-history-userdata-${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
for (const dir of [out, stateDir, userDataDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, steps: [], assertions: {}, pageErrors: [], consoleErrors: [], error: null }
const started = Date.now()
let app = null
let page = null
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const step = (name, extra = {}) => { report.steps.push({ name, atMs: Date.now() - started, ...extra }); console.log('STEP', name, JSON.stringify(extra)) }
async function poll(fn, timeout, label) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const v = await page.evaluate(fn); if (v) return v } catch { /* loading */ }
    await sleep(100)
  }
  throw new Error('timeout waiting for ' + label)
}
function resample16(pcm, sampleRate) {
  if (sampleRate === 16000) return pcm
  const inN = pcm.length / 2
  const outN = Math.round(inN * 16000 / sampleRate)
  const out = Buffer.alloc(outN * 2)
  const ratio = sampleRate / 16000
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio
    const i0 = Math.min(inN - 1, Math.floor(pos))
    const i1 = Math.min(inN - 1, i0 + 1)
    const f = pos - i0
    const a = pcm.readInt16LE(i0 * 2)
    const b = pcm.readInt16LE(i1 * 2)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a + (b - a) * f))), i * 2)
  }
  return out
}
const wakePcm = fs.readFileSync(path.join(ROOT, 'tests', 'wake', 'fixtures', 'personal', 'huihui-normal.pcm'))
const q = extractPcm16(fs.readFileSync(path.join(ROOT, 'tests', 'wake', 'fixtures', 'siri-question-zh.wav')))
const commandPcm = resample16(q.pcm, q.sampleRate)
const callWithBytes = (method, b64, extra = {}) => page.evaluate(async ({ method, b64, extra }) => {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return await window.siri.call(method, { ...extra, pcm: bytes.buffer })
}, { method, b64, extra })
const listJson = dir => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort() } catch { return [] }
}
const readMeta = (kind, id) => JSON.parse(fs.readFileSync(path.join(stateDir, 'voice-history', kind, id, 'meta.json'), 'utf8'))

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', '--no-launch-animation', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture}`, '--user-data-dir=' + userDataDir, ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal', SIRI_WAKE_ENABLED: '0', SIRI_AUTO_HIDE_ENABLED: '0' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', e => report.pageErrors.push(String(e.message || e)))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  await poll(() => !!(window.siri && window.__siriVoiceDiag && window.__siriSettingsDiag && window.SiriVoice), 15000, 'renderer diagnostics ready')
  await poll(async () => { try { const st = await window.siri.call('getStatus'); return st && st.launching === false } catch { return false } }, 12000, 'app ready')

  const before = await page.evaluate(() => window.siri.call('getSettings'))
  step('settings-before', { version: before.version, history: before.voiceHistory })

  // 1) KWS wake audio (history flag is injected by main) → main intercepts wakeAudio, renderer never sees it.
  const ws = await page.evaluate(() => window.siri.call('wakeStart', null))
  step('wake-start', { threshold: ws.threshold, historyFlagNotInOutput: ws.history === undefined })
  let keywordResult = null
  for (let off = 0; off < wakePcm.length; off += 4096) {
    const b64 = wakePcm.subarray(off, Math.min(off + 4096, wakePcm.length)).toString('base64')
    const r = await callWithBytes('wakeFeed', b64, { sampleRate: 16000 })
    if (r.keyword) { keywordResult = { atChunkEnd: off + Math.min(4096, wakePcm.length - off), keyword: r.keyword, hasWakeAudio: Object.prototype.hasOwnProperty.call(r, 'wakeAudio') }; break }
  }
  step('wake-feed', keywordResult || { keyword: null })
  await sleep(150)

  // 2) Command transcription with source:'command' saves the interaction (wake.wav from the ring + command.wav).
  const tr = await callWithBytes('transcribe', commandPcm.toString('base64'), { sampleRate: 16000, language: 'auto', source: 'command' })
  step('command-transcribed', { text: tr.text, fallbackUsed: tr.fallbackUsed, silence: tr.silence, vadUsed: tr.vadUsed })
  const ixDirs = listJson(path.join(stateDir, 'voice-history', 'interactions'))
  const firstId = ixDirs[ixDirs.length - 1]
  const meta0 = firstId ? readMeta('interactions', firstId) : null
  step('interaction-saved', { id: firstId, transcript: meta0?.transcript, hasWake: !!meta0?.wake, hasCommand: !!meta0?.command })

  // 3) A local answer gets attached to the just-saved interaction meta.
  await page.evaluate(() => window.siri.call('ask', { text: '现在几点了？' }))
  await sleep(500)
  const meta1 = firstId ? readMeta('interactions', firstId) : null
  step('answer-attached', { answer: meta1?.answer?.slice(0, 60) })

  // 4) Learning clips keep raw audio too (positive + negative) alongside the feature model.
  const learned = await callWithBytes('kwsLearnSample', wakePcm.toString('base64'), { kind: 'positive', scenario: 'normal', sampleRate: 16000 })
  await sleep(150)
  const learnDirs = listJson(path.join(stateDir, 'voice-history', 'learning'))
  const learnId = learnDirs[learnDirs.length - 1]
  const lmeta = learnId ? readMeta('learning', learnId) : null
  step('learning-saved', { ok: learned.ok, positives: learned.personal?.positives, id: learnId, sampleKind: lmeta?.sampleKind, scenario: lmeta?.scenario, frames: lmeta?.features?.frames })
  const wavsValid = [...ixDirs.map(id => path.join(stateDir, 'voice-history', 'interactions', id, 'command.wav')), firstId ? path.join(stateDir, 'voice-history', 'interactions', firstId, 'wake.wav') : null, learnId ? path.join(stateDir, 'voice-history', 'learning', learnId, 'clip.wav') : null]
    .filter(Boolean).every(file => fs.existsSync(file) && fs.readFileSync(file).toString('ascii', 0, 4) === 'RIFF' && fs.readFileSync(file).toString('ascii', 8, 12) === 'WAVE')
  const wakeWavSize = firstId ? fs.statSync(path.join(stateDir, 'voice-history', 'interactions', firstId, 'wake.wav')).size : 0
  const learningClipExists = !!(learnId && fs.existsSync(path.join(stateDir, 'voice-history', 'learning', learnId, 'clip.wav')))
  const learningClipBytes = lmeta?.clip?.bytes ?? null

  // 5) Off switch skips new saves; empty PCM guard / state guard; re-enable and clear.
  const off = await page.evaluate(() => window.siri.call('setVoiceHistoryEnabled', { enabled: false }))
  const beforeOffCount = listJson(path.join(stateDir, 'voice-history', 'interactions')).length
  const tr2 = await callWithBytes('transcribe', commandPcm.toString('base64'), { sampleRate: 16000, language: 'auto', source: 'command' })
  const afterOffCount = listJson(path.join(stateDir, 'voice-history', 'interactions')).length
  const stateAfterOff = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
  const on = await page.evaluate(() => window.siri.call('setVoiceHistoryEnabled', { enabled: true }))
  const tr3 = await callWithBytes('transcribe', commandPcm.toString('base64'), { sampleRate: 16000, language: 'auto', source: 'command' })
  const afterOnCount = listJson(path.join(stateDir, 'voice-history', 'interactions')).length
  const info = await page.evaluate(() => window.siri.call('getSettings'))
  step('toggle', { offEnabled: off.voiceHistory?.enabled, beforeOffCount, afterOffCount, stateOff: stateAfterOff.voiceHistory?.enabled, onEnabled: on.voiceHistory?.enabled, afterOnCount, settingsCount: info.voiceHistory?.interactions, bytes: info.voiceHistory?.bytes, dir: info.voiceHistory?.dir })
  const cleared = await page.evaluate(() => window.siri.call('clearVoiceHistory'))
  step('cleared', cleared.voiceHistory)

  report.assertions = {
    initialHistoryDefaults: before.version === '2.6.0' && before.voiceHistory?.enabled === true && before.voiceHistory?.interactions === 0 && before.voiceHistory?.learning === 0 && before.voiceHistory?.entries === 0 && before.voiceHistory?.bytes >= 0 && /voice-history$/.test(before.voiceHistory?.dir || '') && before.voiceHistory?.maxInteractions === 200 && before.voiceHistory?.maxLearning === 100,
    realWorkerWakeDetected: keywordResult?.keyword === 'siri',
    rendererNeverSeesRawWakeAudio: keywordResult && keywordResult.hasWakeAudio === false,
    realCommandTranscript: typeof tr.text === 'string' && tr.text.length > 0 && tr.text !== 'The.',
    interactionSavedWithWakeAndCommand: !!meta0 && meta0.kind === 'interaction' && meta0.mode === 'kws' && meta0.source === 'wake' && !!meta0.wake && meta0.wake.file === 'wake.wav' && meta0.wake.bytes > 8000 && meta0.wake.ms >= 500 && meta0.wake.ms <= 2400 && meta0.command?.file === 'command.wav' && meta0.command?.bytes === commandPcm.length && meta0.transcript === tr.text && meta0.answer === null,
    answerAttachedToHistory: typeof meta1?.answer === 'string' && /(现在|点|分)/.test(meta1.answer) && typeof meta1?.answerAt === 'string',
    learningRawClipSaved: learned.ok === true && lmeta?.kind === 'learning' && lmeta?.sampleKind === 'positive' && lmeta?.scenario === 'normal' && lmeta?.features?.frames > 20 && learningClipBytes === wakePcm.length && learningClipExists,
    wavHeadersValid: wavsValid && wakeWavSize > 8400,
    disclosureOffSkipsNewSaves: off.ok === true && off.voiceHistory?.enabled === false && stateAfterOff.voiceHistory?.enabled === false && afterOffCount === beforeOffCount && typeof tr2.text === 'string',
    onSavesAgain: on.ok === true && on.voiceHistory?.enabled === true && afterOnCount === beforeOffCount + 1 && info.voiceHistory?.enabled === true && info.voiceHistory?.interactions === afterOnCount && info.voiceHistory?.learning === 1 && info.voiceHistory?.bytes > 0,
    clearEmptiesBothTrees: cleared.ok === true && cleared.voiceHistory?.interactions === 0 && cleared.voiceHistory?.learning === 0 && cleared.voiceHistory?.entries === 0 && listJson(path.join(stateDir, 'voice-history', 'interactions')).length === 0 && listJson(path.join(stateDir, 'voice-history', 'learning')).length === 0,
    noPageErrors: report.pageErrors.length === 0 && report.consoleErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
} catch (error) {
  report.error = String(error?.stack || error)
  console.error('VOICE HISTORY E2E FAILED', error)
  try { if (page) await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ }
} finally {
  report.finishedAt = new Date().toISOString()
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error, assertions: report.assertions, pageErrors: report.pageErrors, consoleErrors: report.consoleErrors }))
process.exit(report.ok ? 0 : 1)
