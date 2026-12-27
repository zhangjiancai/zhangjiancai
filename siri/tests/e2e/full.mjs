/**
 * Siri full Electron journey:
 * launch flight → real DSH warm-up → quick reply → real DSH Q&A → follow-up
 * → fake-microphone voice input through SenseVoice → collapse → relaunch.
 *
 * The renderer keeps a strict CSP (no unsafe-eval), so this harness drives the
 * DOM through page.evaluate polling rather than Playwright's eval-based waits.
 *
 * Run with: node tests/e2e/full.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'e2e-full')
const stateDir = path.join(ROOT, '.tmp', 'e2e-state')
const fixture = path.join(ROOT, 'tests', 'fixtures', 'fake-ask-capital-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
// Keep this feature regression deterministic; wake + auto-hide have dedicated E2E tests.
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: false, autoHideEnabled: false, motionPreset: 'normal' }))

const results = { startedAt: new Date().toISOString(), steps: [], pageErrors: [], consoleErrors: [], shots: [] }
const t0 = Date.now()
const mark = (name, extra = {}) => {
  const step = { name, atMs: Date.now() - t0, ...extra }
  results.steps.push(step)
  console.log('STEP', JSON.stringify(step))
}

let app
let page
async function shot(name) {
  const file = path.join(out, name + '.png')
  await page.screenshot({ path: file, omitBackground: true })
  results.shots.push(file)
  return file
}
async function poll(predicate, timeout, label, arg) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await page.evaluate(predicate, arg)
      if (value) return value
    } catch (error) { lastError = error }
    await page.waitForTimeout(90)
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}${lastError ? ': ' + lastError.message : ''}`)
}
async function summary() {
  return page.evaluate(() => {
    const appEl = document.querySelector('#app')
    const r = (el) => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
    }
    return {
      inner: [innerWidth, innerHeight],
      expanded: appEl.classList.contains('is-expanded'),
      visual: appEl.dataset.visual,
      state: appEl.dataset.state,
      status: document.querySelector('#status-label')?.textContent,
      link: document.querySelector('#link-label')?.textContent,
      veil: r(document.querySelector('#veil')),
      orb: r(document.querySelector('#orb-stage')),
      answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
      turns: [...document.querySelectorAll('.turn')].map(el => ({ cls: el.className, text: el.textContent.trim().slice(0, 300) })),
      toast: document.querySelector('#toast')?.textContent,
      inputValue: document.querySelector('#input')?.value,
      inputDisabled: document.querySelector('#input')?.disabled,
    }
  })
}
async function typeAndSubmit(text) {
  await page.evaluate((value) => {
    const input = document.querySelector('#input')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  }, text)
}
async function clickSel(selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) throw new Error('Missing element ' + sel)
    el.click()
  }, selector)
}
async function waitAnswers(count, timeout = 120000) {
  await poll((n) => document.querySelectorAll('[data-role="answer"]').length >= n, timeout, `${count} answer(s)`, count)
  return page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()))
}
async function waitVisualNot(excluded, timeout = 16000) {
  try {
    await poll((ex) => !ex.includes(document.querySelector('#app').dataset.visual), timeout, 'visual to settle', excluded)
  } catch { /* optional */ }
}

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      ROOT,
    ],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => results.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') results.consoleErrors.push(msg.text()) })
  mark('window-created', { inner: await page.evaluate(() => [innerWidth, innerHeight]) })

  await page.waitForTimeout(220)
  await shot('01-birth')
  await page.waitForTimeout(800)
  await shot('02-flight')
  await page.waitForTimeout(2000)
  await shot('03-landed')
  mark('launch-landed', await summary())

  // Wait for the real DSH runtime and the local recognizer.
  await poll(() => document.querySelector('#link-label')?.textContent.includes('DSH 在线'), 120000, 'DSH + STT ready')
  mark('dsh-and-stt-ready', { link: (await summary()).link })
  await page.waitForTimeout(350)
  await shot('04-idle-ready')

  // Open the veil via keyboard activation of the orb.
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520 && innerHeight === 700, 5000, 'veil expanded 520x700')
  await page.waitForTimeout(1000)
  await shot('05-veil-open')
  mark('veil-open', await summary())

  // 1) Instant local reply.
  await typeAndSubmit('现在几点')
  let answers = await waitAnswers(1, 8000)
  await page.waitForTimeout(2300)
  await shot('06-local-answer')
  mark('local-answer', { answer: answers[0] })

  // 2) Real DSH answer.
  const tDsh = Date.now()
  await typeAndSubmit('用一句话介绍杭州，不超过三十个字。')
  await page.waitForTimeout(650)
  await shot('07-thinking')
  answers = await waitAnswers(2, 180000)
  mark('dsh-answer', { answer: answers[1], elapsedMs: Date.now() - tDsh })
  await page.waitForTimeout(900)
  await shot('08-answer-revealing')
  try {
    await poll(() => document.querySelector('#app').dataset.visual === 'speaking', 14000, 'speaking state (TTS playback)')
    await page.waitForTimeout(650)
    await shot('09-speaking')
    mark('speaking', { visual: (await summary()).visual })
  } catch { mark('speaking-not-observed') }
  await waitVisualNot(['speaking', 'answering'])

  // 3) Follow-up uses the same DSH session.
  const tFollow = Date.now()
  await typeAndSubmit('那里最适合什么时候去？')
  answers = await waitAnswers(3, 120000)
  mark('follow-up-answer', { answer: answers[2], elapsedMs: Date.now() - tFollow })
  await page.waitForTimeout(600)
  await shot('09b-follow-up')
  await waitVisualNot(['speaking', 'answering'])

  // 4) Voice path with Chromium's fake microphone playing a Chinese fixture.
  await clickSel('#btn-mic')
  await poll(() => document.querySelector('#app').dataset.visual === 'listening', 6000, 'listening state')
  await page.waitForTimeout(650)
  await shot('10-listening')
  mark('listening', { link: (await summary()).link, toast: (await summary()).toast })
  try {
    await poll(() => document.querySelector('#app').dataset.visual === 'recognizing', 2200, 'recognizing state')
    await shot('11-recognizing')
    mark('recognizing')
  } catch { mark('recognizing-too-fast-or-not-seen') }
  try {
    answers = await waitAnswers(4, 50000)
    const s = await summary()
    const userTurns = s.turns.filter(turn => turn.cls.includes('turn--user'))
    mark('voice-answer', { transcript: userTurns.at(-1)?.text || null, answer: answers[3], inputCleared: s.inputValue === '' })
    if (s.inputValue !== '') throw new Error('Voice question was left in the composer after submission')
    await page.waitForTimeout(900)
    await shot('12-voice-answer')
  } catch (error) {
    mark('voice-answer-failed', { error: String(error.message).slice(0, 500), summary: await summary() })
    await shot('12-voice-failed')
    try { if ((await summary()).visual === 'listening') await clickSel('#btn-mic') } catch { /* ignore */ }
  }
  await waitVisualNot(['speaking', 'answering', 'listening'])

  // 5) Collapse via Escape; window should shrink to 240×240.
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await poll(() => innerWidth === 240 && innerHeight === 240, 5000, 'collapsed 240x240')
  await page.waitForTimeout(300)
  await shot('13-collapsed')
  mark('collapsed', await summary())

  // 6) Replay the Start-menu emergence on the existing instance.
  await page.evaluate(() => window.siri.call('relaunch'))
  await page.waitForTimeout(650)
  await shot('14-relaunch-birth')
  await page.waitForTimeout(900)
  await shot('15-relaunch-flight')
  await page.waitForTimeout(1900)
  await shot('16-relaunch-landed')
  mark('relaunched', await summary())

  results.finishedAt = new Date().toISOString()
  results.totalMs = Date.now() - t0
  results.ok = results.steps.some(s => s.name === 'dsh-answer') && results.steps.some(s => s.name === 'voice-answer') && results.pageErrors.length === 0
  console.log('\nRESULT', JSON.stringify({ ok: results.ok, totalMs: results.totalMs, pageErrors: results.pageErrors, consoleErrors: results.consoleErrors.slice(0, 5) }, null, 2))
} catch (error) {
  results.error = String(error.stack || error)
  results.ok = false
  console.error('E2E FAILED:', error)
  try { if (page) { await shot('99-failure'); console.error(await summary()) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
  const logDir = path.join(stateDir, 'logs')
  if (fs.existsSync(logDir)) {
    for (const file of fs.readdirSync(logDir)) {
      const content = fs.readFileSync(path.join(logDir, file), 'utf8')
      const lines = content.split(/\r?\n/).filter(Boolean)
      console.log(`--- ${file} (last ${Math.min(16, lines.length)} lines) ---`)
      console.log(lines.slice(-16).join('\n'))
    }
  }
  if (app) await app.close().catch(() => {})
}
process.exit(results.ok ? 0 : 1)
