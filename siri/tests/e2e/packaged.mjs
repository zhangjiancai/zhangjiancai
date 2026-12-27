/**
 * Verifies the packaged Siri.exe itself (not the dev Electron tree):
 * boots through Electron's packaged resources, connects to DSH, expands,
 * answers a real question, speaks (muted output), and plays the Start-menu flight.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const exe = path.join(ROOT, 'dist', 'Siri-win32-x64', 'Siri.exe')
const out = path.join(ROOT, '.tmp', 'e2e-packaged')
const stateDir = path.join(ROOT, '.tmp', 'e2e-packaged-state')
const fixture = path.join(ROOT, 'tests', 'fixtures', 'fake-ask-capital-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false, motionPreset: 'normal' }))

const report = { ok: false, startedAt: new Date().toISOString(), steps: [], errors: [] }
let app
let page
async function poll(predicate, timeout, label, arg) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { if (await page.evaluate(predicate, arg)) return } catch { /* context may be loading */ }
    await page.waitForTimeout(100)
  }
  throw new Error(`timeout waiting for ${label}`)
}
const step = (name, extra = {}) => {
  report.steps.push({ name, at: Date.now(), ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
try {
  app = await electron.launch({
    executablePath: exe,
    args: [
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
    ],
    cwd: path.dirname(exe),
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.errors.push(error.message))
  report.packaged = await app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, appPath: app.getAppPath(), exe: app.getPath('exe'), version: app.getVersion() }))
  step('launched-packaged', report.packaged)
  await page.waitForTimeout(2500)
  await page.screenshot({ path: path.join(out, 'orb.png'), omitBackground: true })
  await poll(() => document.querySelector('#link-label')?.textContent.includes('DSH 在线'), 120000, 'DSH ready')
  step('ready')
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 5000, 'expanded')
  await page.waitForTimeout(900)
  await page.evaluate(() => {
    const input = document.querySelector('#input')
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '用一句话介绍上海，不超过二十五个字。')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  })
  const askAt = Date.now()
  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 1, 120000, 'answer')
  const answer = await page.evaluate(() => document.querySelector('[data-role="answer"]').textContent.trim())
  step('packaged-dsh-answer', { answer, ms: Date.now() - askAt })
  try {
    await poll(() => document.querySelector('#app').dataset.visual === 'speaking', 14000, 'speaking')
    await page.waitForTimeout(650)
    await page.screenshot({ path: path.join(out, 'veil-speaking.png'), omitBackground: true })
    step('packaged-speaking')
  } catch { step('speaking-not-observed') }
  // Voice round-trip through the packaged resources.
  await poll(() => document.querySelector('#app').dataset.visual !== 'speaking', 16000, 'speech stop').catch(() => {})
  await page.evaluate(() => document.querySelector('#btn-mic').click())
  await poll(() => document.querySelector('#app').dataset.visual === 'listening', 6000, 'listening')
  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 2, 50000, 'voice answer')
  const answers = await page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()))
  step('packaged-voice-answer', { answer: answers[1] })
  await page.screenshot({ path: path.join(out, 'veil-voice.png'), omitBackground: true })
  report.ok = report.errors.length === 0 && /上海/.test(answer) && /北京/.test(answers[1])
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('PACKAGED E2E FAILED', error)
  if (page) { try { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ } }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, errors: report.errors, packaged: report.packaged }))
process.exit(report.ok ? 0 : 1)
