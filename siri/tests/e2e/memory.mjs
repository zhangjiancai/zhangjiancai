/**
 * Verifies memory continuity across:
 *   A. a Start-menu re-emergence (relaunch) on the same instance;
 *   B. a full app exit + cold restart using the persisted DSH sessionId.
 * Uses the real DSH runtime; no mock answers.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-memory')
const stateDir = path.join(ROOT, '.tmp', 'e2e-memory-state')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false, motionPreset: 'normal' }))
const report = { ok: false, steps: [], pageErrors: [] }
const t0 = Date.now()
const mark = (name, extra = {}) => {
  report.steps.push({ name, atMs: Date.now() - t0, ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}

async function launch() {
  const app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', '--no-launch-animation', ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
    timeout: 30000,
  })
  const page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  return { app, page }
}
async function poll(page, fn, timeout, label, arg) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const value = await page.evaluate(fn, arg); if (value) return value } catch { /* loading */ }
    await page.waitForTimeout(100)
  }
  throw new Error('timeout: ' + label)
}
async function ready(page) {
  await poll(page, () => document.querySelector('#link-label')?.textContent.includes('DSH 在线'), 120000, 'DSH ready')
}
async function openVeil(page) {
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(page, () => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 6000, 'veil open')
}
async function ask(page, text, expectedCount, timeout = 120000) {
  await page.evaluate((value) => {
    const input = document.querySelector('#input')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  }, text)
  await poll(page, (n) => document.querySelectorAll('[data-role="answer"]').length >= n, timeout, 'answer #' + expectedCount, expectedCount)
  const answers = await page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()))
  return answers[expectedCount - 1]
}
async function waitQuiet(page, timeout = 16000) {
  try { await poll(page, () => !['speaking', 'answering'].includes(document.querySelector('#app').dataset.visual), timeout, 'quiet') } catch { /* optional */ }
}

let first
let second
try {
  // ---------- Launch 1 ----------
  first = await launch()
  await ready(first.page)
  await openVeil(first.page)
  await first.page.waitForTimeout(800)
  let answer = await ask(first.page, '我最喜欢的城市是杭州，请记住它。', 1)
  mark('remember-answer', { answer })
  await waitQuiet(first.page)

  // ---------- A: relaunch from Start menu on the same instance ----------
  await first.page.evaluate(() => window.siri.call('relaunch'))
  await first.page.waitForTimeout(5200)
  const afterRelaunch = await first.page.evaluate(() => ({
    expanded: document.querySelector('#app').classList.contains('is-expanded'),
    inner: [innerWidth, innerHeight],
    turns: document.querySelectorAll('.turn').length,
    thread: document.querySelector('#thread').textContent.trim().slice(0, 200),
  }))
  mark('relaunch-state', afterRelaunch)
  report.relaunchKeptConversation = afterRelaunch.turns >= 2 && !afterRelaunch.expanded && afterRelaunch.inner[0] === 240
  if (report.relaunchKeptConversation) {
    await openVeil(first.page)
    answer = await ask(first.page, '我最喜欢的城市是哪里？', 2)
    mark('after-relaunch-answer', { answer })
    report.contextAfterRelaunch = /杭州/.test(answer)
  }
  await waitQuiet(first.page)
  await first.page.screenshot({ path: path.join(out, 'after-relaunch-memory.png'), omitBackground: true })
  const stateAfterFirst = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
  report.sessionAfterFirst = stateAfterFirst.sessionId
  mark('first-session-id', { sessionId: stateAfterFirst.sessionId })
  await first.app.close()
  first = null
  await new Promise(resolve => setTimeout(resolve, 1600))

  // ---------- B: cold restart, resume the persisted session ----------
  second = await launch()
  await ready(second.page)
  await openVeil(second.page)
  await second.page.waitForTimeout(800)
  answer = await ask(second.page, '我最喜欢的城市是哪里？', 1)
  mark('cold-resume-answer', { answer })
  report.contextAfterColdRestart = /杭州/.test(answer)
  await waitQuiet(second.page)
  await second.page.screenshot({ path: path.join(out, 'cold-resume-memory.png'), omitBackground: true })
  const stateAfterSecond = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
  report.sessionAfterSecond = stateAfterSecond.sessionId
  report.sessionStable = !!report.sessionAfterFirst && report.sessionAfterFirst === report.sessionAfterSecond
  report.ok = !!report.relaunchKeptConversation && !!report.contextAfterRelaunch && !!report.contextAfterColdRestart && report.sessionStable && report.pageErrors.length === 0
} catch (error) {
  report.error = String(error.stack || error)
  console.error('MEMORY E2E FAILED:', error)
  try { if (first?.page) await first.page.screenshot({ path: path.join(out, 'failure-1.png'), omitBackground: true }) } catch { /* ignore */ }
  try { if (second?.page) await second.page.screenshot({ path: path.join(out, 'failure-2.png'), omitBackground: true }) } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (first) await first.app.close().catch(() => {})
  if (second) await second.app.close().catch(() => {})
  const log = path.join(stateDir, 'logs', 'brain.log')
  if (fs.existsSync(log)) console.log('--- brain.log tail ---\n' + fs.readFileSync(log, 'utf8').split(/\r?\n/).slice(-14).join('\n'))
}
console.log('RESULT', JSON.stringify({ ok: report.ok, relaunchKeptConversation: report.relaunchKeptConversation, contextAfterRelaunch: report.contextAfterRelaunch, contextAfterColdRestart: report.contextAfterColdRestart, sessionStable: report.sessionStable, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
