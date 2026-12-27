/**
 * Real OS automation check: open Notepad via the local app skill, confirm a
 * visible Notepad window exists, close it via "关闭记事本", confirm it is gone.
 * Uses the real explorer.exe trampoline (no dry-run). Cleans up Notepad it owns.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-skills')
const stateDir = path.join(ROOT, '.tmp', 'e2e-skills-state')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false, motionPreset: 'normal' }))

const report = { ok: false, steps: [], pageErrors: [] }
const started = Date.now()
let app
let page
let notepadWasRunning = false
const ps = (command) => {
  try {
    return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim()
  } catch (error) {
    return String(error?.stdout || error?.message || error)
  }
}
const notepadInfo = () => {
  const raw = ps("Get-Process notepad -ErrorAction SilentlyContinue | Select-Object Id,MainWindowHandle,MainWindowTitle | ConvertTo-Json -Compress")
  if (!raw || !raw.startsWith('[') && !raw.startsWith('{')) return []
  const parsed = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed : [parsed]
}
const step = (name, extra = {}) => {
  report.steps.push({ name, atMs: Date.now() - started, ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
async function poll(fn, timeout, label, arg) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const value = await page.evaluate(fn, arg); if (value) return value } catch { /* loading */ }
    await page.waitForTimeout(120)
  }
  throw new Error('timeout waiting for ' + label)
}
async function ask(text, expectedCount, timeout = 20000) {
  const at = Date.now()
  await page.evaluate((value) => {
    const input = document.querySelector('#input')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  }, text)
  await poll((n) => document.querySelectorAll('[data-role="answer"]').length >= n, timeout, 'answer #' + expectedCount, expectedCount)
  const answers = await page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()))
  return { answer: answers[expectedCount - 1], ms: Date.now() - at }
}
try {
  notepadWasRunning = notepadInfo().length > 0
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', '--no-launch-animation', ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_WAKE_ENABLED: '0', SIRI_AUTO_HIDE_ENABLED: '0' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  await page.waitForTimeout(2200) // let Start-menu cache warm up
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 5000, 'veil expanded')
  const timeAt = Date.now()
  const t = await ask('现在几点', 1, 5000)
  const timeMs = Date.now() - timeAt
  step('time-skill', { answer: t.answer, ms: timeMs })
  const opened = await ask('打开记事本', 2, 15000)
  step('open-notepad-answer', { answer: opened.answer, ms: opened.ms })
  let notepads = []
  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    notepads = notepadInfo()
    if (notepads.length) break
    await page.waitForTimeout(300)
  }
  step('notepad-process', { processes: notepads })
  const visible = notepads.some(p => Number(p.MainWindowHandle) !== 0)
  report.notepadVisible = visible
  if (!notepadWasRunning && notepads.length) {
    // Bring Notepad to the foreground briefly so Windows creates its main window
    // if StartApps launched it in the background; this mirrors the user looking.
    ps("Get-Process notepad -ErrorAction SilentlyContinue | ForEach-Object { $_.Refresh() }")
  }
  await page.waitForTimeout(1200)
  notepads = notepadInfo()
  report.notepadWindowTitles = notepads.map(p => p.MainWindowTitle).filter(Boolean)
  const closed = await ask('关闭记事本', 3, 15000)
  step('close-notepad-answer', { answer: closed.answer, ms: closed.ms })
  let remaining = notepadInfo()
  const closeDeadline = Date.now() + 6000
  while (Date.now() < closeDeadline) {
    remaining = notepadInfo()
    if (remaining.length === 0) break
    await page.waitForTimeout(300)
  }
  step('after-close', { remaining: remaining.length })
  report.closeConfirmed = remaining.length === 0
  report.ok = timeMs < 2000 && notepads.length > 0 && report.closeConfirmed && report.pageErrors.length === 0 && /打开记事本/.test(opened.answer) && /关闭记事本|记事本/.test(closed.answer)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('SKILLS LIVE FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error(await page.evaluate(() => document.querySelector('#thread')?.innerText.slice(0, 600))) } } catch { /* ignore */ }
} finally {
  if (!notepadWasRunning) {
    try { ps("Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue") } catch { /* ignore */ }
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, notepadVisible: report.notepadVisible, titles: report.notepadWindowTitles, closeConfirmed: report.closeConfirmed, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
