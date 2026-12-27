/**
 * Launch/flight regression E2E (real Electron, isolated profile/state):
 *
 *  1. isBusyForWake() must not suppress the wake detector while state.launching.
 *  2. A wake delivered BEFORE the veil is expanded (synthetic main→renderer event
 *     while still launching) must keep pendingWake beyond the old 2.6 s guard.
 *  3. Once the launch lands and the veil expands, openVeil → performPendingWake
 *     must dispatch the bare wake (no extra fixed animation delay once the chime
 *     has already ended) and open VoiceIO.
 *
 * This directly exercises the renderer half of lead's "flight wake queue" fix;
 * e2e/wake.mjs covers the real mic→main wakeDetected path, and autohide covers
 * hidden→wake→active-listen. Nothing here touches the production Siri process.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tag = process.env.SIRI_VOICE_E2E_TAG ? `-${String(process.env.SIRI_VOICE_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `voice-launch-wake${tag}`)
const stateDir = path.join(ROOT, '.tmp', `voice-launch-wake-state${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `voice-launch-wake-userdata${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, steps: [], pageErrors: [], assertions: {} }
const started = Date.now()
let app
let page
const step = (name, extra = {}) => {
  report.steps.push({ name, atMs: Date.now() - started, ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
async function poll(fn, timeout, label, arg) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const value = await page.evaluate(fn, arg); if (value) return value } catch { /* loading */ }
    await page.waitForTimeout(25)
  }
  throw new Error('timeout waiting for ' + label)
}
const diag = () => page.evaluate(() => typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null)
const wakeDiag = () => page.evaluate(() => window.__siriWake ? window.__siriWake.getDiagnostics() : null)
const snap = () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight],
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  visual: document.querySelector('#app').dataset.visual,
  voice: typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null,
}))
try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      `--user-data-dir=${userDataDir}`,
      ROOT,
    ],
    cwd: ROOT,
    env: {
    ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0',
      // Long slow "flight": guarantees the synthetic early wake happens while launching
      // and that more than the old 2.6 s pending guard passes before landing.
      // 14.5 s total: KWS cold start (~2.5 s) plus Electron boot happen first, so the
      // 3.1 s mid-flight sample below still lands well before the orb does.
      SIRI_FLIGHT_MS: '12000', SIRI_FLIGHT_DELAY_MS: '2500',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  await page.evaluate(() => window.siri?.call('setAutoSpeak', { enabled: false })).catch(() => {})
  await poll(() => {
    const w = window.__siriWake?.getDiagnostics?.()
    const v = window.__siriVoiceDiag?.()
    return w && w.engine === 'sherpa-onnx-kws' && w.state === 'listening' && w.enabled && w.active && w.feeding && w.framesSeen > 0 && v?.wakeEngineMode === 'kws'
  }, 20000, 'KWS acoustic detector listening with active capture during flight')
  const before = await diag()
  const wakeBefore = await wakeDiag()
  step('inflight-listening', { voice: before, wake: wakeBefore })

  // Deliver a bare wake event to the renderer while main is still flying and the
  // panel is still collapsed (the renderer is the part under test here).
  const tInjected = Date.now()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0] || BrowserWindow.getFocusedWindow()
    if (!win) throw new Error('no BrowserWindow for synthetic wake event')
    win.webContents.send('siri:event', { kind: 'wake', reason: 'test-early-wake', source: 'test', command: null, fromHidden: false })
  })
  await poll(() => { const d = window.__siriVoiceDiag?.(); return d && d.chimeCount >= 1 && d.pendingWake }, 3000, 'early pending wake recorded')
  const early = await diag()
  step('early-wake-recorded', early)

  // Wait until the synthetic guard point (3.1 s after wake) while still launching.
  await page.waitForTimeout(3100)
  const midFlight = await diag()
  const tMid = Date.now()
  step('mid-flight-past-old-guard', { voice: midFlight })

  await poll(() => { const d = window.__siriVoiceDiag?.(); return d && d.launching === false }, 15000, 'launch landed')
  const landedAt = Date.now()
  const afterLanded = await diag()
  step('landed-still-pending', { deltaMs: landedAt - tInjected, voice: afterLanded })

  // Mimic main's expand after landing. Chime has long finished by now, so openVeil
  // should dispatch the pending bare wake immediately (no old 520 ms animation wait).
  const tExpand = Date.now()
  const expandResult = await page.evaluate(() => window.siri.call('expand', { reason: 'test-pending-wake' }))
  await poll(() => { const d = window.__siriVoiceDiag?.(); return d && d.expanded && d.recording && d.captureActiveAt > 0 && d.captureStarts === 1 }, 6000, 'openVeil dispatches pending wake into active capture')
  const captureSeenAt = Date.now()
  const afterCapture = await diag()
  step('expanded-capture-open', { bridgeResult: expandResult, afterExpandMs: captureSeenAt - tExpand, voice: afterCapture })
  await page.screenshot({ path: path.join(out, '01-landed-active-capture.png'), omitBackground: true })
  const finalSnap = await snap()

  report.timings = {
    injectedToLandedMs: landedAt - tInjected,
    injectedToMidCheckMs: tMid - tInjected,
    expandToCaptureMs: captureSeenAt - tExpand,
    chimeMs: Math.round(early.chimeUntil - early.chimeStartedAt),
    afterChimeToCaptureMs: Math.round(afterCapture.recStartedAt - afterCapture.chimeUntil),
  }
  report.assertions = {
    wasLaunchingWhenWakeInjected: before.launching === true && before.expanded === false && early.launching === true,
    detectorNotSuppressedDuringLaunch: before.wakeEngineMode === 'kws' && wakeBefore.engine === 'sherpa-onnx-kws' && wakeBefore.state === 'listening' && wakeBefore.enabled === true && wakeBefore.active === true && wakeBefore.feeding === true && wakeBefore.suppressed === false,
    acousticDetectorPausedAfterWake: !!(early.wake && early.wake.engine === 'sherpa-onnx-kws' && early.wake.wakeCount === 0 && early.wake.holding === true && early.wake.feeding === false && early.wake.suppressed === true),
    chimeRecordedEarly: early.chimeCount === 1 && early.chimeAudible === true && early.chimeUntil > early.chimeStartedAt && report.timings.chimeMs >= 450 && report.timings.chimeMs <= 600,
    pendingRecordedWithoutCommand: early.pendingWake?.command === '' && early.launching === true,
    pendingSurvivesPastOld2600Guard: (tMid - tInjected) >= 2600 && midFlight.launching === true && midFlight.pendingWake !== null && midFlight.pendingWake?.command === '',
    pendingSurvivesUntilLanding: (landedAt - tInjected) > 3000 && afterLanded.launching === false && afterLanded.pendingWake !== null && afterLanded.pendingWake?.command === '',
    pendingStillNotExpandedBeforeExpand: afterLanded.expanded === false && afterLanded.recording === false && afterLanded.captureStarts === 0,
    openVeilDispatchedBareWakeToCapture: afterCapture.expanded === true && afterCapture.recording === true && afterCapture.capturing === true && afterCapture.captureStarts === 1 && afterCapture.pendingWake === null,
    noUnnecessaryExtraDelayAfterExpand: (captureSeenAt - tExpand) < 2000,
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('LAUNCH WAKE E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('DIAG', await diag()) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  const log = path.join(stateDir, 'logs', 'main.log')
  if (fs.existsSync(log)) console.log('--- main.log (tail) ---\n' + fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).slice(-14).join('\n'))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, timings: report.timings, assertions: report.assertions, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
