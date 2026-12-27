/**
 * Siri 2.2 motion pacing E2E.
 * 1) A fresh state with no motionPreset boots into the default "slow" (1.9×):
 *    the Start-menu flight log carries delay 798ms + duration 6460ms.
 * 2) The visible panel select offers all four presets; choosing "极慢" (2.8×)
 *    persists state.json, updates the renderer diagnostics + orb tempo.
 * 3) Relaunching the same state (and real main process) uses the saved preset:
 *    flight delay 1176ms + duration 9520ms and the select shows 极慢.
 * 4) Choosing 标准 restores 1.0× immediately.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-motion')
const stateDir = path.join(ROOT, '.tmp', 'e2e-motion-state')
const userDataDir = path.join(ROOT, '.tmp', 'e2e-motion-userdata')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
// Deliberately omit motionPreset: this is the upgrade path from Siri 2.1.
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false }))

const report = {
  ok: false, startedAt: new Date().toISOString(), steps: [], pageErrors: [], consoleErrors: [],
  checks: {}, launches: [],
}
let app
let page
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const readLog = () => {
  const p = path.join(stateDir, 'logs', 'main.log')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''
}
const readState = () => {
  try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8')) } catch { return {} }
}
const flightLogs = () => readLog().split(/\r?\n/).flatMap(line => {
  const m = line.match(/launch flight begins (\{.*\})/)
  if (!m) return []
  try { return [JSON.parse(m[1])] } catch { return [] }
})
const waitFor = async (predicate, timeout, label) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const v = await predicate(); if (v) return v } catch { /* keep polling */ }
    await sleep(100)
  }
  throw new Error(`timeout waiting for ${label}`)
}
const waitPage = async (predicate, timeout, label, arg) => waitFor(() => page.evaluate(predicate, arg), timeout, label)
const step = (name, extra = {}) => {
  report.steps.push({ name, at: Date.now(), ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
const launch = async (label, expectedFlights) => {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', `--user-data-dir=${userDataDir}`, ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  await waitFor(() => flightLogs().length >= expectedFlights, 20000, `${label}: flight begins`)
  await waitPage(() => window.__siriMotionDiag && window.__siriMotionDiag().scale > 0, 10000, `${label}: motion diagnostics`)
  const flight = flightLogs()[expectedFlights - 1]
  const counted = (readLog().match(/launch flight landed/g) || []).length
  await waitFor(() => (readLog().match(/launch flight landed/g) || []).length >= expectedFlights, 25000, `${label}: flight landed`)
  const diag = await page.evaluate(() => window.__siriMotionDiag())
  const timing = await page.evaluate(() => window.__siriVoiceDiag ? window.__siriVoiceDiag() : null)
  report.launches.push({ label, flight, landedCountBefore: counted, diag, timing })
  step(`${label}-launched`, { flight, diag, state: readState().motionPreset })
  return diag
}
const openPanel = async () => {
  await waitPage(() => document.querySelector('#orb-stage') && !document.querySelector('#app').classList.contains('is-hidden'), 5000, 'orb visible')
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await waitPage(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 6000, 'panel expanded')
  await page.waitForSelector('#motion-select', { timeout: 5000 })
}
const choose = async (key) => {
  await page.selectOption('#motion-select', key)
  await waitFor(() => readState().motionPreset === key, 4000, `state motionPreset=${key}`)
  await waitPage((wanted) => {
    const d = window.__siriMotionDiag && window.__siriMotionDiag()
    return d && d.preset === wanted.preset && d.selectValue === wanted.key && d.dataset === wanted.key
  }, 4000, `renderer motion=${key}`, { preset: key, key })
  return page.evaluate(() => window.__siriMotionDiag())
}
try {
  let diag = await launch('default-slow', 1)
  const slowFlight = report.launches[0].flight
  report.checks.defaultPreset = diag.preset === 'slow' && diag.scale === 1.9 && diag.dataset === 'slow'
  report.checks.defaultFlightSlow = slowFlight.delay === 798 && slowFlight.duration === 6460
  report.checks.defaultPersisted = readState().motionPreset === 'slow'
  await openPanel()
  const selectInfo = await page.evaluate(() => {
    const sel = document.querySelector('#motion-select')
    return {
      value: sel.value,
      options: [...sel.options].map(o => ({ value: o.value, label: o.textContent.trim() })),
      label: sel.getAttribute('aria-label'),
      html: sel.outerHTML.slice(0, 600),
    }
  })
  report.select = selectInfo
  step('select-inspected', selectInfo)
  report.checks.fourOptions = selectInfo.options.length === 4
    && ['normal', 'gentle', 'slow', 'slowest'].every(key => selectInfo.options.some(o => o.value === key))
  report.checks.selectShowsCurrent = selectInfo.value === 'slow'
  diag = await choose('slowest')
  report.checks.slowestApplied = diag.preset === 'slowest' && diag.scale === 2.8 && diag.orbScale === 2.8
  step('chose-slowest', diag)
  await page.waitForTimeout(3200) // let the 2.8× veil transition fully settle for the screenshot
  await page.screenshot({ path: path.join(out, 'motion-panel-slowest.png'), omitBackground: true })
  await app.close()
  app = null
  await sleep(600)

  diag = await launch('persisted-slowest', 2)
  const slowestFlight = report.launches[1].flight
  report.checks.persistedOnRelaunch = diag.preset === 'slowest' && diag.scale === 2.8 && diag.selectValue === 'slowest'
  report.checks.slowestFlightSlow = slowestFlight.delay === 1176 && slowestFlight.duration === 9520
  report.checks.landedTwice = (readLog().match(/launch flight landed/g) || []).length === 2
  await openPanel()
  diag = await choose('normal')
  report.checks.normalApplied = diag.preset === 'normal' && diag.scale === 1.0 && diag.orbScale === 1.0
  step('chose-normal', diag)
  await page.waitForTimeout(1300)
  await page.screenshot({ path: path.join(out, 'motion-panel-normal.png'), omitBackground: true })
  report.ok = Object.values(report.checks).every(Boolean) && report.pageErrors.length === 0 && report.consoleErrors.length === 0
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error?.stack || error)
  console.error('MOTION E2E FAILED', error)
  if (page) { try { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ } }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('CHECKS', JSON.stringify(report.checks))
console.log('LAUNCHES', JSON.stringify(report.launches.map(l => ({ label: l.label, flight: l.flight, diag: l.diag }))))
console.log('PAGE ERRORS', JSON.stringify(report.pageErrors), 'CONSOLE ERRORS', JSON.stringify(report.consoleErrors))
if (report.error) console.error(report.error)
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error || null }))
process.exit(report.ok ? 0 : 1)
