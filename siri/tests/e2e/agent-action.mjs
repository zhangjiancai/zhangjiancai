/**
 * End-to-end proof that Siri's general brain is DSH with real desktop tools:
 * launch the dev app, ask it to open Windows Character Map (not one of the
 * local app aliases), and verify DSH's answer is a non-local turn while a
 * visible charmap.exe window actually appears. Only closes the process this
 * test started.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-agent')
const stateDir = path.join(ROOT, '.tmp', 'e2e-agent-state')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false, motionPreset: 'normal' }))

const report = { ok: false, startedAt: new Date().toISOString(), steps: [], pageErrors: [] }
let app
let page
const ps = (command) => {
  try {
    return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
    }).trim()
  } catch (error) { return String(error?.stdout || error?.message || error) }
}
const charmapInfo = () => {
  const raw = ps("Get-Process charmap -ErrorAction SilentlyContinue | Select-Object Id,MainWindowHandle,MainWindowTitle | ConvertTo-Json -Compress")
  if (!raw || (!raw.startsWith('{') && !raw.startsWith('['))) return []
  try {
    const data = JSON.parse(raw)
    return (Array.isArray(data) ? data : [data]).map(p => ({
      id: p.Id, handle: p.MainWindowHandle?.value ?? p.MainWindowHandle ?? 0, title: p.MainWindowTitle || '',
    }))
  } catch { return [] }
}
const before = charmapInfo()
if (before.length > 0) {
  console.error('Character Map was already open; refusing to disturb it. Close charmap.exe before running this test.')
  process.exit(2)
}
const poll = async (predicate, timeout, label, arg) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { if (await page.evaluate(predicate, arg)) return } catch { /* loading */ }
    await page.waitForTimeout(150)
  }
  throw new Error(`timeout waiting for ${label}`)
}
const step = (name, extra = {}) => {
  report.steps.push({ name, at: Date.now(), ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', '--no-launch-animation', ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  await poll(() => document.querySelector('#link-label')?.textContent.includes('DSH 在线'), 120000, 'DSH ready')
  step('dsh-ready')
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 5000, 'expanded')
  await page.waitForTimeout(500)
  const prompt = '帮我打开电脑上的字符映射表'
  await page.evaluate((text) => {
    const input = document.querySelector('#input')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  }, prompt)
  const askAt = Date.now()
  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 1, 150000, 'DSH tool answer')
  const answerInfo = await page.evaluate(() => {
    const answer = [...document.querySelectorAll('[data-role="answer"]')].pop()
    const turn = answer?.closest('.turn')
    return { answer: answer?.textContent.trim() || '', meta: turn?.querySelector('.turn__meta')?.textContent.trim() || '' }
  })
  step('dsh-answer', { ...answerInfo, ms: Date.now() - askAt, prompt })
  let procs = []
  for (let i = 0; i < 20 && !procs.some(p => Number(p.handle) > 0); i++) {
    await page.waitForTimeout(400)
    procs = charmapInfo()
  }
  report.charmap = procs
  step('charmap-visible', { processes: procs })
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(out, 'veil-agent-answer.png'), omitBackground: true })
  const logTail = fs.existsSync(path.join(stateDir, 'logs', 'main.log'))
    ? fs.readFileSync(path.join(stateDir, 'logs', 'main.log'), 'utf8').split(/\r?\n/).slice(-40).join('\n') : ''
  report.brainLog = logTail.split(/\r?\n/).filter(line => /brain ready|wake detected|automation|DSH preset/.test(line)).slice(-6)
  report.ok = report.pageErrors.length === 0
    && answerInfo.answer.length > 0
    && !answerInfo.meta.includes('即答')
    && procs.some(p => Number(p.handle) > 0)
    && report.brainLog.some(line => /Siri 桌面智能体|siri-agent|DSH/.test(line))
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error?.stack || error)
  console.error('AGENT ACTION E2E FAILED', error)
  if (page) { try { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ } }
} finally {
  // Close only charmap windows created by this test.
  const existed = new Set(before.map(p => Number(p.id)))
  const ours = charmapInfo().filter(p => !existed.has(Number(p.id))).map(p => Number(p.id))
  if (ours.length) {
    try {
      execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-Process charmap -ErrorAction SilentlyContinue | Where-Object { @(${ours.join(',')}) -contains $_.Id } | Stop-Process -Force`],
      { windowsHide: true, timeout: 15000 })
    } catch { /* best effort cleanup of the test's own window */ }
  }
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, answer: report.steps.find(s => s.name === 'dsh-answer'), charmap: report.charmap, pageErrors: report.pageErrors, error: report.error || null }))
process.exit(report.ok ? 0 : 1)
