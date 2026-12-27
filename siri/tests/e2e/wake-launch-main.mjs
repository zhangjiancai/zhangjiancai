/**
 * Full main-process launch-queue check for the Siri 2.3 wake flow.
 *
 * A normal launch uses a deliberately long flight. Once the renderer's KWS
 * detector is listening, a bare wake is injected through the same IPC entry the
 * detector uses (`wakeDetected { command: '', transcript: 'Siri' }`) while the
 * orb is still flying. The fake microphone only plays the command question
 * ("中国的首都是哪里？", no wake word), so after landing the delivered bare wake
 * opens the veil, rings the chime and active listening picks up the question
 * for DSH to answer. Real microphone -> KWS -> wake is covered separately by
 * tests/e2e/wake.mjs and tests/voice/active-listen-e2e.mjs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-wake-launch')
const stateDir = path.join(ROOT, '.tmp', 'e2e-wake-launch-state')
const userDataDir = path.join(stateDir, 'userdata')
// Command-only loop: the wake is injected below, so nothing in this fixture
// can trigger the KWS detector and interfere with the active listen.
const fixture = path.join(ROOT, 'tests', 'fixtures', 'fake-ask-capital-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: true, autoHideEnabled: false, motionPreset: 'normal' }))

const report = { ok: false, startedAt: new Date().toISOString(), pageErrors: [], checks: {} }
let app
let page
const poll = async (predicate, timeout, label, arg) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { if (await page.evaluate(predicate, arg)) return } catch { /* loading */ }
    await page.waitForTimeout(120)
  }
  throw new Error(`timeout waiting for ${label}`)
}
const logAt = (name) => {
  const file = path.join(stateDir, 'logs', name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}
try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      `--user-data-dir=${userDataDir}`,
      ROOT,
    ],
    cwd: ROOT,
    env: {
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1',
      SIRI_FLIGHT_DELAY_MS: '3000', SIRI_FLIGHT_MS: '10000',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  await poll(() => window.__siriWake && window.__siriWake.getDiagnostics().state === 'listening', 15000, 'KWS wake detector listening')
  const beforeInject = await page.evaluate(async () => ({
    status: await window.siri.call('getStatus'),
    wake: window.__siriWake.getDiagnostics(),
  }))
  report.beforeInject = beforeInject
  if (!beforeInject.status?.launching) throw new Error('wake injection must happen while the launch flight is still in progress')
  const injected = await page.evaluate(() => window.siri.call('wakeDetected', { command: '', transcript: 'Siri' }))
  report.injected = injected
  if (!injected?.queued) throw new Error(`expected the wake to be queued during launch, got ${JSON.stringify(injected)}`)
  // DSH brain warm-up can outlast the flight; the wake is already queued, so
  // only now wait for the brain before expecting the delivered question's answer.
  await poll(() => document.querySelector('#link-label')?.textContent.includes('DSH 在线'), 120000, 'DSH ready')
  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 1, 125000, 'queued wake DSH answer')
  await page.waitForTimeout(800)
  const answer = await page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].pop()?.textContent.trim() || '')
  const expanded = await page.evaluate(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520)
  await page.screenshot({ path: path.join(out, 'queued-wake-answer.png'), omitBackground: true })
  const main = logAt('main.log')
  const lines = main.split(/\r?\n/)
  report.checks = {
    normalLaunchWithFlight: lines.some(l => l.includes('launch flight begins')) && lines.some(l => l.includes('launch flight landed')),
    wakeQueuedDuringLaunch: lines.some(l => l.includes('wake queued during launch')),
    queuedWakeDeliveredAfterLanding: lines.some(l => l.includes('launch landed; delivering queued wake')),
    panelExpandedAfterLanding: expanded,
    wakeDetectorWasKws: beforeInject.wake?.engine === 'sherpa-onnx-kws',
    wakeInjectedWhileLaunching: injected?.queued === true,
    dshAnswerAfterQueuedWake: answer.length > 0 && /北京/.test(answer),
    noPageErrors: report.pageErrors.length === 0,
  }
  report.answer = answer
  report.mainRelevant = lines.filter(l => /launch flight|wake queued|delivering queued wake|wake detected|routed to DSH|brain ready/.test(l)).slice(-16)
  report.ok = Object.values(report.checks).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error?.stack || error)
  if (page) { try { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ } }
} finally {
  report.relevant = logAt('main.log').split(/\r?\n/).filter(l => /launch flight|wake queued|delivering queued wake|wake detected|routed to DSH|brain ready/.test(l)).slice(-20)
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('CHECKS', JSON.stringify(report.checks))
console.log('ANSWER', report.answer || '(none)')
console.log('LOG', JSON.stringify(report.relevant || report.mainRelevant || [], null, 2))
if (report.error) console.error(report.error)
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error || null }))
process.exit(report.ok ? 0 : 1)
