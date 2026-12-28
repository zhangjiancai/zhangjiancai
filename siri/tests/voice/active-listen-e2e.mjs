/**
 * Voice wake → active-listen E2E (real Electron, Chromium fake microphone).
 *
 * Siri 2.6 command-first fixture timeline (tests/wake/fixtures/
 * active-listen-cmd-first-loop.wav, built by make-command-first-fixtures.mjs):
 *   1.10 s lead | "现在几点了？" | 3 s gap | "Siri." | 6 s tail, looping.
 * KWS releases its mic on suppression, so VoiceIO opens a fresh fake-audio
 * stream that starts at byte 0 (the question) instead of replaying the old
 * wake-first fixture. The bare wake must reveal Siri, play the short chime,
 * wait for it to end + a ~200 ms ear guard, then open VoiceIO; the leading
 * local-skill question must be transcribed and answered with no wake-word leak.
 * All Chromium/Siri state lives in run-specific .tmp folders; production Siri and
 * other runs' state are never touched.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tag = process.env.SIRI_VOICE_E2E_TAG ? `-${String(process.env.SIRI_VOICE_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const variant = process.env.SIRI_ACTIVE_VARIANT === 'soft' ? 'soft' : 'normal'
const variantSuffix = variant === 'soft' ? '-soft' : ''
const out = path.join(ROOT, '.tmp', `voice-active-listen${variantSuffix}${tag}`)
const stateDir = path.join(ROOT, '.tmp', `voice-active-listen-state${variantSuffix}${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `voice-active-listen-userdata${variantSuffix}${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', variant === 'soft' ? 'active-listen-cmd-first-soft-loop.wav' : 'active-listen-cmd-first-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, variant, steps: [], pageErrors: [], consoleErrors: [], assertions: {} }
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
    await page.waitForTimeout(80)
  }
  throw new Error('timeout waiting for ' + label)
}
const diag = () => page.evaluate(() => window.__siriVoiceDiag ? window.__siriVoiceDiag() : null)
const snap = () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight],
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  visual: document.querySelector('#app').dataset.visual,
  input: document.querySelector('#input')?.value,
  answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
  users: [...document.querySelectorAll('.turn--user')].map(el => el.textContent.trim()),
  notes: [...document.querySelectorAll('.turn--note')].map(el => el.textContent.trim()),
  wake: window.__siriWake ? window.__siriWake.getDiagnostics() : null,
  voice: window.__siriVoiceDiag ? window.__siriVoiceDiag() : null,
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
    env: {
    ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  // Keep the test fast and offline for the answer: no need to synthesize speech.
  await page.evaluate(() => window.siri?.call('setAutoSpeak', { enabled: false })).catch(() => {})
  await poll(() => {
    const w = window.__siriWake?.getDiagnostics?.()
    const v = window.__siriVoiceDiag?.()
    return w && w.engine === 'sherpa-onnx-kws' && w.state === 'listening' && w.enabled && w.active && w.feeding && w.framesSeen > 0 && v?.wakeEngineMode === 'kws'
  }, 20000, 'KWS acoustic detector listening with active capture')
  await page.waitForTimeout(150)
  const baseline = await diag()
  step('wake-listening', { voice: baseline, wake: baseline.wake || await page.evaluate(() => window.__siriWake.getDiagnostics()) })

  // Poll through wake → chime → guard → active capture, keeping the first snapshot
  // with a real capture open.
  let arming = null
  let chimeSeen = null
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    const current = await diag()
    if (current) {
      if (!chimeSeen && current.chimeCount > baseline.chimeCount) chimeSeen = current
      if (current.recording && current.captureActiveAt > (baseline.captureActiveAt || 0) && current.captureStarts > baseline.captureStarts) {
        arming = current
        break
      }
    }
    await page.waitForTimeout(20)
  }
  if (!arming) throw new Error('timeout waiting for active capture after bare wake')
  const wakeAtCapture = await page.evaluate(() => window.__siriWake.getDiagnostics())
  step('active-capture-open', { voice: arming, wake: wakeAtCapture })
  await page.screenshot({ path: path.join(out, '01-wake-listening.png'), omitBackground: true })

  const chimeMs = Math.round(arming.chimeUntil - arming.chimeStartedAt)
  const guardMs = Math.round(arming.recStartedAt - arming.chimeUntil)
  const activeGuardMs = Math.round(arming.captureActiveAt - arming.chimeUntil)
  const chimeToStartMs = Math.round(arming.recStartedAt - arming.chimeRequestedAt)
  const captureOpenedAt = baseline.wake?.captureOpenedAt || 0
  const keywordAt = arming.wake?.lastKeywordAt || 0
  const captureOpenToKeywordMs = Math.round(keywordAt - captureOpenedAt)
  // 1100 lead + 2009 command + 3000 gap + 629 spoken Siri = 6738 ms.
  const afterFixtureSiriEndMs = Math.round(captureOpenToKeywordMs - 6738)
  report.timings = {
    chimeMs, guardMs, activeGuardMs, chimeToStartMs, chimeAudible: arming.chimeAudible,
    captureOpenToKeywordMs, afterFixtureSiriEndMs, keywordToMainAckMs: Math.round(arming.wakeAckAt - keywordAt), lastFeedMs: arming.wake?.lastFeedMs,
  }

  await poll(() => document.querySelectorAll('[data-role="answer"]').length >= 1, 20000, 'local time-skill answer after active listening')
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(out, '02-active-answer.png'), omitBackground: true })
  const final = await snap()
  step('active-answer', final)
  report.final = final

  const user = final.users[0] || ''
  const answer = final.answers[0] || ''
  const kw = String(arming.wake?.lastKeyword || baseline.wake?.lastKeyword || '')
  report.assertions = {
    acousticKwsActive: baseline.wakeEngineMode === 'kws' && baseline.wake?.engine === 'sherpa-onnx-kws' && /sherpa-onnx-kws/.test(baseline.wake?.model || '') && baseline.wake?.threshold === 0.15 && baseline.wake?.keywordsCount === 18 && baseline.wake?.framesSeen > 0 && baseline.wake?.feeding === true && baseline.wake?.ctxState === 'running' && baseline.wake?.useWorklet === true,
    acousticWakeOnceAndStoppedFeeding: arming.wake?.wakeCount === 1 && /^(siri|hey_siri|hi_siri|xili|sirui|sili|xirui)$/.test(kw) && arming.wake?.holding === true && arming.wake?.feeding === false && arming.wake?.suppressed === true && arming.wake?.queued === 0,
    noFallbackOnNormalRun: baseline.wakeForceLegacy === false && baseline.wakeFallbackCount === 0 && baseline.wakeFallbackReason === '',
    kwsWakeLatencySane: captureOpenToKeywordMs > 0 && captureOpenToKeywordMs < 12000 && afterFixtureSiriEndMs < 1200,
    chimeAudibleAndShort: arming.chimeAudible === true && chimeMs >= 450 && chimeMs <= 600,
    // activeGuardMs = ear guard + AudioContext/AudioWorklet start latency; allow CPU jitter.
    waitsForChimeEndPlusGuard: guardMs >= 180 && guardMs <= 300 && activeGuardMs >= 180 && activeGuardMs <= 700,
    captureOpened: arming.capturing === true && arming.recording === true && arming.captureStarts === (baseline.captureStarts || 0) + 1,
    pendingWakeClearedWhenListening: arming.pendingWake === null && arming.expanded === true,
    userTurnIsCommandOnly: /现在几点/.test(user) && !/日本|Siri|思瑞|西里|丝瑞|斯瑞/i.test(user),
    localTimeSkillAnswered: /点/.test(answer),
    revealedAndListening: final.expanded === true && final.hiddenClass === false,
    noPageErrors: report.pageErrors.length === 0,
  }
  report.transcript = user || null
  report.answer = answer || null
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('ACTIVE LISTEN E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('DIAG', await diag()); console.error('SNAP', await snap()) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  const logDir = path.join(stateDir, 'logs')
  if (fs.existsSync(logDir)) {
    for (const file of ['main.log', 'stt.log']) {
      const p = path.join(logDir, file)
      if (!fs.existsSync(p)) continue
      console.log(`--- ${file} (tail) ---\n` + fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).slice(-12).join('\n'))
    }
  }
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, variant, timings: report.timings, assertions: report.assertions, transcript: report.transcript, answer: report.answer, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
