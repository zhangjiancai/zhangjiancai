/**
 * Voice wake-word E2E:
 * Launch hidden (like the logon autostart) with Chromium's fake microphone
 * playing "Siri，中国的首都是哪里？" + silence. The local wake detector must
 * notice "Siri" via SenseVoice, reveal Siri slowly, pass the included command
 * to DSH, and show/speak the answer — no typing, no clicks.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
// SIRI_E2E_TAG lets concurrent runs (lead + voice engineer) use disjoint .tmp
// folders. A dedicated Chromium user-data-dir keeps the test's single-instance
// lock separate from the production Siri app.
const tag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `e2e-wake${tag}`)
const stateDir = path.join(ROOT, '.tmp', `e2e-wake-state${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `e2e-wake-userdata${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'siri-question-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, steps: [], pageErrors: [], consoleErrors: [] }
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
    await page.waitForTimeout(120)
  }
  throw new Error('timeout waiting for ' + label)
}
const snap = () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight],
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  visual: document.querySelector('#app').dataset.visual,
  link: document.querySelector('#link-label')?.textContent,
  input: document.querySelector('#input')?.value,
  answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
  users: [...document.querySelectorAll('.turn--user')].map(el => el.textContent.trim()),
  wake: window.__siriWake ? window.__siriWake.getDiagnostics() : null,
  voice: typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null,
}))
try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      `--user-data-dir=${userDataDir}`,
      '--hidden',
      ROOT,
    ],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  step('launched-hidden', await snap())
  await poll(() => window.__siriWake && window.__siriWake.getDiagnostics().state === 'listening', 15000, 'wake detector listening')
  step('wake-listening', await page.evaluate(() => window.__siriWake.getDiagnostics()))
  await page.waitForTimeout(400)
  await poll(() => window.__siriWake.getDiagnostics().wakeCount >= 1, 50000, 'wake phrase recognised')
  const wakeDiag = await page.evaluate(() => window.__siriWake.getDiagnostics())
  step('wake-detected', wakeDiag)
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && !document.querySelector('#app').classList.contains('is-hidden') && innerWidth === 520, 8000, 'veil revealed')
  await page.waitForTimeout(1150)
  await page.screenshot({ path: path.join(out, '01-wake-expanded.png'), omitBackground: true })
  const revealed = await snap()
  step('wake-revealed', revealed)
  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 1, 120000, 'wake command answer')
  // Let the ink reveal finish for a useful screenshot.
  await page.waitForTimeout(3000)
  await page.screenshot({ path: path.join(out, '02-wake-answer.png'), omitBackground: true })
  const final = await snap()
  step('wake-answer', final)
  report.transcript = final.users[0] || null
  report.answer = final.answers[0] || null
  const voice = revealed.voice || {}
  report.voice = voice
  // The synthetic loop is spoken twice by Chromium's fake microphone. Depending
  // on where the VAD splits the comma, the first wake can be the full command
  // ("siri中国的首都是哪里？", no VoiceIO capture) or a bare "Siri." followed by
  // the command captured through active listening. Both are valid product flows;
  // assert the behaviour that belongs to the actual wake transcript instead of
  // demanding one VAD split timing.
  const wakeText = String(wakeDiag?.lastTranscript || '')
  const wakeHadCommand = /首都是哪里/.test(wakeText)
  report.wakeTranscript = wakeText
  report.wakeHadCommand = wakeHadCommand
  report.assertions = {
    wakeDetected: !!wakeDiag && wakeDiag.wakeCount >= 1,
    oldConfigNormalized: voice.wakeTiming?.endSilenceMs === 470 && voice.wakeTiming?.maxSpeechMs === 3800 && voice.wakeTiming?.minSpeechMs === 260 && voice.wakeTiming?.onsetFrames === 1 && voice.wakeTiming?.preRollFrames === 2 && voice.wakeTiming?.words > 70 && voice.wakeTiming?.greetings >= 20,
    chimeAudibleAndShort: voice.chimeAudible === true && voice.chimeMs >= 450 && voice.chimeMs <= 600,
    captureMatchesWakeMode: wakeHadCommand
      ? voice.captureStarts === 0 && voice.recording === false && voice.capturing === false && final.voice?.captureStarts === 0
      : voice.captureStarts >= 1 && voice.captureStarts === final.voice?.captureStarts && /首都是哪里/.test(report.transcript || ''),
    noChimeLeakInTranscript: !/日本|にほん|nihon/i.test(wakeText) && !/日本|にほん|nihon/i.test(report.transcript || ''),
    commandOnlyTranscript: /^中国的首都是哪里[？?]?$/.test(report.transcript || ''),
    dshAnswerDisplayed: /北京/.test(report.answer || ''),
    composerCleared: final.input === '',
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('WAKE E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error(await snap()) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  const logDir = path.join(stateDir, 'logs')
  if (fs.existsSync(logDir)) {
    for (const file of ['main.log', 'brain.log', 'stt.log']) {
      const p = path.join(logDir, file)
      if (!fs.existsSync(p)) continue
      console.log(`--- ${file} (tail) ---\n` + fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).slice(-10).join('\n'))
    }
  }
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, transcript: report.transcript, answer: report.answer, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
