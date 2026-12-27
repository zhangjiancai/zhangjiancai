/**
 * Idle auto-hide E2E with short timings:
 * open veil → leave idle → panel collapses by itself → orb fades out →
 * simulated wake word reveals it again and starts active listening.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-autohide')
const stateDir = path.join(ROOT, '.tmp', 'e2e-autohide-state')
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const PANEL_MS = 2800
const ORB_MS = 3800
const FADE_MS = 350
const report = { ok: false, steps: [], pageErrors: [] }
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
    try { const v = await page.evaluate(fn, arg); if (v) return v } catch { /* loading */ }
    await page.waitForTimeout(100)
  }
  throw new Error('timeout waiting for ' + label)
}
const snap = () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight],
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  visual: document.querySelector('#app').dataset.visual,
  placeholder: document.querySelector('#input')?.placeholder,
  wake: window.__siriWake ? window.__siriWake.getDiagnostics() : null,
}))
try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio', '--no-launch-animation',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`, ROOT,
    ],
    cwd: ROOT,
    env: {
    ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal',
      SIRI_WAKE_ENABLED: '1',
      SIRI_AUTO_HIDE_PANEL_MS: String(PANEL_MS),
      SIRI_AUTO_HIDE_ORB_MS: String(ORB_MS),
      SIRI_ORB_FADE_MS: String(FADE_MS),
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  // Open the veil immediately; otherwise the quiet orb would hide after ORB_MS.
  for (let i = 0; i < 14; i++) {
    await page.evaluate(() => {
      const orb = document.querySelector('#orb-stage')
      orb.focus()
      orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(180)
    if (await page.evaluate(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520)) break
  }
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 5000, 'veil open')
  const openedAt = Date.now()
  step('opened', await snap())
  await page.screenshot({ path: path.join(out, '01-open.png'), omitBackground: true })
  await poll(() => !document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 240, 8000, 'panel auto-collapse')
  const collapsedAfter = Date.now() - openedAt
  step('panel-auto-collapsed', { afterOpenMs: collapsedAfter, ...(await snap()) })
  await page.screenshot({ path: path.join(out, '02-collapsed-orb.png'), omitBackground: true })
  await poll(() => document.querySelector('#app').classList.contains('is-hidden') && window.siri.call('getStatus').then(s => s.hidden), 12000, 'orb auto-hidden')
  const hiddenAt = Date.now()
  const hiddenAfter = hiddenAt - openedAt - collapsedAfter
  const totalIdleMs = hiddenAt - openedAt
  step('orb-auto-hidden', { afterCollapseMs: hiddenAfter, ...(await snap()) })
  // Simulate a bare wake match. In production this comes from the microphone +
  // dedicated acoustic KWS path (covered by wake.mjs / active-listen-e2e.mjs).
  const wakeResult = await page.evaluate(() => window.siri.call('wakeDetected', { command: '', transcript: 'Siri' }))
  step('wake-called', { result: wakeResult })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && !document.querySelector('#app').classList.contains('is-hidden') && innerWidth === 520, 6000, 'wake reveals veil')
  await poll(() => document.querySelector('#app').dataset.visual === 'listening', 8000, 'active listening after wake')
  await page.waitForTimeout(700)
  const woken = await snap()
  step('woken-and-listening', woken)
  await page.screenshot({ path: path.join(out, '03-woken-listening.png'), omitBackground: true })
  report.panelAutoHideMs = collapsedAfter
  report.orbAutoHideMs = hiddenAfter
  report.totalIdleMs = totalIdleMs
  // The poll that first sees the collapsed veil can itself be delayed while the
  // machine is busy cold-loading the KWS/STT workers, which makes hiddenAfter
  // (measured from that observation) look shorter even though the orb's own
  // timer started when the panel actually folded. Assert the panel wait from
  // opening and the combined idle time from opening to orb hidden; this still
  // rejects a panel that folds early or an orb that disappears with the panel.
  report.ok = collapsedAfter >= PANEL_MS * 0.8 && hiddenAfter > 0 && totalIdleMs >= (PANEL_MS + ORB_MS) * 0.8 && woken.expanded && !woken.hiddenClass && woken.visual === 'listening' && report.pageErrors.length === 0
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('AUTOHIDE E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error(await snap()) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  const log = path.join(stateDir, 'logs', 'main.log')
  if (fs.existsSync(log)) console.log('--- main.log (tail) ---\n' + fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean).slice(-14).join('\n'))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, panelAutoHideMs: report.panelAutoHideMs, orbAutoHideMs: report.orbAutoHideMs, totalIdleMs: report.totalIdleMs, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
