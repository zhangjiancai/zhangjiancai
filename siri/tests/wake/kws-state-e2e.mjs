/**
 * KWS state/lifecycle E2E (real Electron + fake silent microphone):
 *   - wake off via the same main handler/tray path releases the microphone and
 *     stops feeding; wake on reacquires, calls wakeStart and resumes;
 *   - a synthetic command wake puts the app into answering/speaking; while the
 *     wake command is pending and the answer is revealing/speaking, the
 *     acoustic detector stays suppressed/holding, RELEASES its microphone
 *     (active=false, ctxState=none, captureReleasedCount grows) and neither
 *     framesSeen nor wakeFeedCount increases. Since Siri 2.3.1 the detector
 *     keeps listening while the brain is merely warming or pondering; barge-in
 *     during thinking is covered by kws-bargein-e2e.mjs;
 *   - after TTS/reveal the detector resumes with a fresh wakeStart stream AND
 *     a newly acquired capture (never reuses the released mic);
 *   - silence fixture never produces a false acoustic wake.
 * Uses run-specific .tmp + Chromium user-data-dir; production Siri is untouched.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `kws-state${tag}`)
const stateDir = path.join(ROOT, '.tmp', `kws-state-state${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `kws-state-userdata${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, steps: [], pageErrors: [], assertions: {}, timings: {} }
const started = Date.now()
let app
let page
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const step = (name, extra = {}) => { report.steps.push({ name, atMs: Date.now() - started, ...extra }); console.log('STEP', name, JSON.stringify(extra)) }
async function pollUntil(fn, timeout, label, interval = 30) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v } catch { /* loading */ }
    await sleep(interval)
  }
  throw new Error('timeout waiting for ' + label)
}
const read = () => page.evaluate(() => ({
  voice: typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null,
  wake: window.__siriWake && typeof window.__siriWake.getDiagnostics === 'function' ? window.__siriWake.getDiagnostics() : null,
  wakeMode: window.__siriWakeMode || null,
  visual: document.querySelector('#app')?.dataset.visual || '',
  answer: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
}))

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      `--user-data-dir=${userDataDir}`, '--hidden', ROOT,
    ],
    cwd: ROOT,
    env: {
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0', SIRI_MOTION_PRESET: 'normal',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))

  const baseline = await pollUntil(async () => {
    const s = await read()
    return s.voice?.wakeEngineMode === 'kws' && s.voice.wakeState === 'listening' && s.wake?.engine === 'sherpa-onnx-kws' && s.wake.state === 'listening' && s.wake.enabled && s.wake.active && s.wake.feeding && s.wake.framesSeen > 0 ? s : null
  }, 20000, 'KWS listening')
  step('kws-listening', { wake: baseline.wake })

  // ---- 1. Tray wake toggle OFF (same main handler the tray menu calls) ----
  const offResult = await page.evaluate(() => window.siri.call('setWakeEnabled', { enabled: false }))
  const off = await pollUntil(async () => {
    const s = await read()
    return s.voice?.wakeState === 'off' && s.wake && s.wake.enabled === false && s.wake.state === 'off' && s.wake.active === false && s.wake.ctxState === 'none' && s.voice.wakeEngineMode === 'kws' ? s : null
  }, 5000, 'KWS released after wake off')
  await sleep(350)
  const offLater = await read()
  step('wake-disabled', { result: offResult, wake: off.wake, later: { framesSeen: offLater.wake.framesSeen, wakeFeedCount: offLater.wake.wakeFeedCount, wakeStartCount: offLater.wake.wakeStartCount } })

  // ---- 2. Tray wake toggle ON: reacquire mic, fresh wakeStart, feeding resumes ----
  const toggleOnAt = Date.now()
  const onResult = await page.evaluate(() => window.siri.call('setWakeEnabled', { enabled: true }))
  const reenabled = await pollUntil(async () => {
    const s = await read()
    return s.voice?.wakeState === 'listening' && s.wake?.enabled && s.wake.active && s.wake.feeding && s.wake.state === 'listening' && s.wake.framesSeen > offLater.wake.framesSeen && s.wake.wakeStartCount > baseline.wake.wakeStartCount ? s : null
  }, 10000, 'KWS re-enabled')
  await sleep(350)
  const enabledLater = await read()
  step('wake-reenabled', { result: onResult, wake: reenabled.wake, later: { framesSeen: enabledLater.wake.framesSeen, wakeFeedCount: enabledLater.wake.wakeFeedCount, wakeStartCount: enabledLater.wake.wakeStartCount } })
  report.timings.reEnableMs = Date.now() - toggleOnAt

  // ---- 3. Busy suppression (thinking / answering / TTS speaking) ----
  // Synthetic command wake is intentional: the acoustic detector is not involved in
  // this phase, and the silent fixture guarantees it cannot re-trigger itself. autoSpeak
  // remains at its default ON so the real TTS pipeline drives visual=speaking.
  const wakeCall = await page.evaluate(() => window.siri.call('wakeDetected', { command: '现在几点了？', transcript: 'siri-test' }))
  const suppressed = await pollUntil(async () => {
    const s = await read()
    return s.voice?.wakeState && s.wake?.suppressed === true && s.wake.feeding === false && s.wake.holding === true && s.wake.active === false && s.wake.ctxState === 'none' && s.wake.captureReleasedCount > enabledLater.wake.captureReleasedCount && s.wake.captureOpenedCount === enabledLater.wake.captureOpenedCount ? s : null
  }, 5000, 'KWS suppressed for busy app')
  const frozenFeed = suppressed.wake.wakeFeedCount
  const suppressedFrames = suppressed.wake.framesSeen
  step('pending-wake-suppressed', { wake: suppressed.wake, wakeCall })

  const speaking = await pollUntil(async () => {
    const s = await read()
    return s.visual === 'speaking' ? s : null
  }, 12000, 'TTS playback visual=speaking')
  await sleep(300)
  const speakingLater = await read()
  step('tts-speaking', { wake: speaking.wake, later: { visual: speakingLater.visual, framesSeen: speakingLater.wake.framesSeen, wakeFeedCount: speakingLater.wake.wakeFeedCount } })

  const resumed = await pollUntil(async () => {
    const s = await read()
    return s.voice?.wakeState === 'listening' && s.wake?.suppressed === false && s.wake.holding === false && s.wake.feeding === true && s.wake.active === true && s.wake.ctxState !== 'none' && s.wake.wakeStartCount > reenabled.wake.wakeStartCount && s.wake.captureOpenedCount > suppressed.wake.captureOpenedCount && s.wake.captureReleasedCount === suppressed.wake.captureReleasedCount ? s : null
  }, 20000, 'KWS resumed after TTS/reveal')
  await sleep(400)
  const resumedLater = await read()
  step('resumed-after-busy', { wake: resumed.wake, later: { framesSeen: resumedLater.wake.framesSeen, wakeFeedCount: resumedLater.wake.wakeFeedCount } })
  await page.screenshot({ path: path.join(out, '01-resumed-after-busy.png'), omitBackground: true })

  report.assertions = {
    startedOnAcousticKws: baseline.voice.wakeEngineMode === 'kws' && baseline.wake.engine === 'sherpa-onnx-kws' && baseline.wake.feeding === true && baseline.wake.enabled === true && baseline.wake.wakeStartCount === 1,
    wakeOffReleasesAndStops: off.wake.active === false && off.wake.ctxState === 'none' && off.wake.enabled === false && off.wake.state === 'off' && off.wake.feeding === false && offLater.wake.wakeFeedCount === off.wake.wakeFeedCount && offLater.wake.framesSeen === off.wake.framesSeen && offLater.wake.wakeStartCount === baseline.wake.wakeStartCount,
    wakeOnRecoversFreshStream: reenabled.wake.wakeStartCount > baseline.wake.wakeStartCount && reenabled.wake.active === true && reenabled.wake.enabled === true && reenabled.wake.feeding === true && enabledLater.wake.framesSeen > offLater.wake.framesSeen && enabledLater.wake.wakeFeedCount > off.wake.wakeFeedCount,
    pendingWakeAndAnswerSuppressFeed: suppressed.wake.suppressed === true && suppressed.wake.feeding === false && suppressed.wake.holding === true && suppressed.wake.active === false && suppressed.wake.ctxState === 'none' && suppressed.wake.queued === 0 && suppressed.wake.captureReleasedCount > enabledLater.wake.captureReleasedCount && frozenFeed >= enabledLater.wake.wakeFeedCount,
    ttsSpeakingSuppressedAndNotFed: speaking.visual === 'speaking' && speaking.wake.suppressed === true && speaking.wake.feeding === false && speaking.wake.active === false && speaking.wake.ctxState === 'none' && speaking.wake.holding === true && speakingLater.wake.wakeFeedCount === frozenFeed && speakingLater.wake.framesSeen === suppressed.wake.framesSeen,
    resumesAfterTtsAndReveal: resumed.wake.wakeStartCount > reenabled.wake.wakeStartCount && resumed.wake.feeding === true && resumed.wake.suppressed === false && resumed.wake.active === true && resumed.wake.captureOpenedCount > suppressed.wake.captureOpenedCount && resumedLater.wake.framesSeen > resumed.wake.framesSeen && resumedLater.wake.wakeFeedCount > speakingLater.wake.wakeFeedCount,
    noFalseWakeDuringSilence: baseline.wake.wakeCount === 0 && off.wake.wakeCount === 0 && reenabled.wake.wakeCount === 0 && resumed.wake.wakeCount === 0 && enabledLater.wake.wakeCount === 0,
    noFallbackDuringRecovery: baseline.voice.wakeFallbackCount === 0 && off.voice.wakeFallbackCount === 0 && reenabled.voice.wakeFallbackCount === 0 && resumed.voice.wakeFallbackCount === 0 && resumed.wakeMode === 'kws',
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('KWS STATE E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('STATE', JSON.stringify(await read())) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, assertions: report.assertions, timings: report.timings, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
