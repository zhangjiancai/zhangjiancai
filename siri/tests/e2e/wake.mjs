/**
 * Siri 2.3 wake E2E — real Electron + Chromium fake microphone.
 *
 * Default mode (kws): dedicated acoustic Sherpa-onnx KeywordSpotter wakes on the
 * final "Siri." of the command-first loop fixture; the panel expands, the short
 * chime plays, VoiceIO waits for the chime + 200 ms ear guard, opens a fresh
 * microphone stream and hears the leading "现在几点了？" at the start of that new
 * stream; the local time skill answers. No ASR text matching decides the wake.
 *
 * Siri 2.6 releases KWS/legacy capture on suppression before VoiceIO opens its
 * mic. Chromium's fake audio file restarts from byte 0 for every new stream, so
 * the E2E fixtures are command-first (question at the start, wake word at the
 * end). The original wake-first fixtures remain for VAD/KWS unit tests.
 *
 * Optional modes (SIRI_WAKE_E2E_MODE):
 *   kws      default, acoustic main path
 *   legacy   window.__siriForceLegacyWake=true (Playwright init script) + the old
 *            SenseVoice ASR + matchWakeWord detector, long-gap fixture
 *   fallback KWS worker deliberately pointed at a missing encoder (outside the
 *            production models); renderer must fall back to legacy ASR silently
 *            and still wake + capture the time question.
 *
 * SIRI_E2E_TAG isolates concurrent runs' .tmp folders; every run uses its own
 * --user-data-dir so it never fights the production Siri single-instance lock.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODE = ['kws', 'legacy', 'fallback'].includes(process.env.SIRI_WAKE_E2E_MODE) ? process.env.SIRI_WAKE_E2E_MODE : 'kws'
const tag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const suffix = MODE === 'kws' ? '' : `-${MODE}`
const out = path.join(ROOT, '.tmp', `e2e-wake${suffix}${tag}`)
const stateDir = path.join(ROOT, '.tmp', `e2e-wake-state${suffix}${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `e2e-wake-userdata${suffix}${tag}`)
const fixtureName = MODE === 'kws' ? 'active-listen-cmd-first-loop.wav' : 'active-listen-cmd-first-legacy-loop.wav'
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', fixtureName)
const missingEncoder = path.join(ROOT, '.tmp', `missing-kws-encoder-${MODE}${tag}.onnx`)
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, mode: MODE, fixture: fixtureName, steps: [], pageErrors: [], consoleErrors: [], assertions: {} }
const started = Date.now()
let app
let page
const step = (name, extra = {}) => {
  report.steps.push({ name, atMs: Date.now() - started, ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function pollUntil(fn, timeout, label, interval = 25) {
  const end = Date.now() + timeout
  let lastError
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value } catch (error) { lastError = error }
    await sleep(interval)
  }
  throw new Error(`timeout waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`)
}
const readDiag = () => page.evaluate(() => ({
  voice: typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null,
  wake: window.__siriWake && typeof window.__siriWake.getDiagnostics === 'function' ? window.__siriWake.getDiagnostics() : null,
  wakeMode: window.__siriWakeMode || null,
}))
const snap = () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight],
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  visual: document.querySelector('#app').dataset.visual,
  input: document.querySelector('#input')?.value,
  answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
  users: [...document.querySelectorAll('.turn--user')].map(el => el.textContent.trim()),
  notes: [...document.querySelectorAll('.turn--note')].map(el => el.textContent.trim()),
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
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0', SIRI_MOTION_PRESET: 'normal',
      ...(MODE === 'fallback' ? { SIRI_KWS_ENCODER: missingEncoder } : {}),
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })

  if (MODE === 'legacy') {
    await page.addInitScript(() => { window.__siriForceLegacyWake = true })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#orb-stage', { timeout: 15000 })
  }
  await page.evaluate(() => window.siri?.call('setAutoSpeak', { enabled: false })).catch(() => {})

  // 1) Wait for the expected active engine to be truly capturing and ready.
  const initial = await pollUntil(async () => {
    const d = await readDiag()
    if (!d.voice || !d.wake) return null
    const v = d.voice
    if (MODE === 'kws') {
      if (v.wakeEngineMode !== 'kws' || v.wakeState !== 'listening') return null
      if (!d.wake.enabled || d.wake.suppressed || d.wake.state !== 'listening' || !d.wake.active || !d.wake.feeding || !(d.wake.framesSeen > 0)) return null
      return d
    }
    if (v.wakeEngineMode !== 'legacy' || v.wakeState !== 'listening') return null
    if (!d.wake.enabled || !d.wake.active || d.wake.state !== 'listening' || !(d.wake.framesSeen > 0)) return null
    if (MODE === 'fallback' && !(v.wakeFallbackCount >= 1 && v.wakeFallbackReason)) return null
    if (MODE === 'legacy' && !(v.wakeForceLegacy === true && v.wakeFallbackCount === 0)) return null
    return d
  }, 30000, `${MODE} wake detector listening with active capture`)
  step('wake-listening', initial)
  const baseline = initial

  // 2) Wait for the acoustic/ASR wake signal, then for the panel + active capture.
  const detected = await pollUntil(async () => {
    const d = await readDiag()
    return d.voice && d.voice.wake && d.voice.wake.wakeCount >= 1 ? d : null
  }, 60000, 'wake detected')
  const detectedWall = Date.now()
  step('wake-detected', { ...detected, wallMs: detectedWall - started })

  const arming = await pollUntil(async () => {
    const d = await readDiag()
    const v = d.voice
    if (!v) return null
    return v.expanded && !v.hidden && v.recording && v.capturing && v.captureActiveAt > (baseline.voice.captureActiveAt || 0) && v.captureStarts > (baseline.voice.captureStarts || 0)
      ? d : null
  }, 12000, 'veil expanded and VoiceIO active capture after wake')
  const armingWall = Date.now()
  step('active-capture-open', { ...arming, wallMs: armingWall - started })
  await page.screenshot({ path: path.join(out, '01-wake-listening.png'), omitBackground: true })

  // 3) The later command is transcribed by SenseVoice and answered locally.
  const answerDom = await pollUntil(async () => {
    const s = await snap()
    return s.answers.length >= 1 ? s : null
  }, 30000, 'local time-skill answer after active listening')
  await page.waitForTimeout(350)
  await page.screenshot({ path: path.join(out, '02-wake-answer.png'), omitBackground: true })
  const finalSnap = await snap()
  const finalDiag = await readDiag()
  step('wake-answer', { dom: finalSnap, mode: finalDiag.wakeMode })

  const cap = arming.voice
  const kwsBefore = baseline.wake
  const kwsAtDetect = detected.wake
  const kwsAtCapture = arming.wake
  const chimeMs = Math.round(cap.chimeUntil - cap.chimeStartedAt)
  const guardMs = Math.round(cap.recStartedAt - cap.chimeUntil)
  const activeGuardMs = Math.round(cap.captureActiveAt - cap.chimeUntil)
  const chimeToStartMs = Math.round(cap.recStartedAt - cap.chimeRequestedAt)
  const timings = {
    mode: MODE,
    wakeToCaptureWallMs: armingWall - detectedWall,
    chimeMs,
    guardMs,
    activeGuardMs,
    chimeToStartMs,
    chimeAudible: cap.chimeAudible,
  }
  if (MODE === 'kws') {
    // Command-first fixture timeline relative to initial capture opening:
    // lead 1100 ms + command 2009 ms + gap 3000 ms + wake clip (spoken part ends
    // ~629 ms into its 1495 ms clip) => "Siri." ends ~6738 ms after capture opened.
    // Legacy/fallback uses the same ordering with a 7000 ms gap (~10738 ms).
    const captureOpenedAt = kwsBefore.captureOpenedAt || kwsAtDetect.captureOpenedAt
    timings.captureOpenedAt = Math.round(captureOpenedAt)
    timings.kwsKeywordAt = Math.round(kwsAtDetect.lastKeywordAt || kwsAtCapture.lastKeywordAt)
    timings.captureOpenToKeywordMs = Math.round((kwsAtDetect.lastKeywordAt || kwsAtCapture.lastKeywordAt) - captureOpenedAt)
    timings.afterFixtureSiriEndMs = Math.round(timings.captureOpenToKeywordMs - 6738)
    timings.keywordToMainAckMs = Math.round(cap.wakeAckAt - (kwsAtDetect.lastKeywordAt || kwsAtCapture.lastKeywordAt))
    timings.keywordToChimeRequestedMs = Math.round(cap.chimeRequestedAt - (kwsAtDetect.lastKeywordAt || kwsAtCapture.lastKeywordAt))
    timings.workerFeedMsLast = kwsAtDetect.lastFeedMs
  }
  report.timings = timings

  const user = finalSnap.users[0] || ''
  const answer = finalSnap.answers[0] || ''
  report.transcript = user || null
  report.answer = answer || null
  const common = {
    revealedAndExpanded: finalSnap.expanded === true && finalSnap.hiddenClass === false && cap.expanded === true && cap.recording === true,
    chimeAudibleAndShort: cap.chimeAudible === true && chimeMs >= 450 && chimeMs <= 600,
    // guardMs is when VoiceIO asks to open the mic (200 ms ear guard). activeGuardMs
    // additionally includes AudioWorklet/AudioContext startup, which varies with CPU
    // load on the machine; opening later is safe, opening before the chime ends is not.
    waitsForChimeEndPlusGuard: guardMs >= 180 && guardMs <= 300 && activeGuardMs >= 180 && activeGuardMs <= 700,
    captureOpenedOnce: cap.captureStarts === (baseline.voice.captureStarts || 0) + 1,
    commandCapturedCleanly: /现在几点了/.test(user) && !/日本|The\.?|^\.$|Siri|西里|思瑞|丝瑞|斯瑞/i.test(user),
    localTimeSkillAnswered: /点/.test(answer),
    pendingWakeClearedWhenListening: cap.pendingWake === null,
    noPageErrors: report.pageErrors.length === 0,
  }
  const kwsAssertions = {
    acousticEngineActive: baseline.voice.wakeEngineMode === 'kws' && baseline.wakeMode === 'kws' && kwsBefore.engine === 'sherpa-onnx-kws' && /sherpa-onnx-kws/.test(kwsBefore.model || ''),
    acousticEngineLoadedConfig: kwsBefore.threshold === 0.15 && kwsBefore.keywordsCount === 18 && kwsBefore.chunkMs === 80 && kwsBefore.inRate === 16000 && kwsBefore.ctxState === 'running' && kwsBefore.useWorklet === true,
    noFallbackOnNormalRun: baseline.voice.wakeForceLegacy === false && baseline.voice.wakeFallbackCount === 0 && baseline.voice.wakeFallbackReason === '',
    singleAcousticWake: (kwsAtCapture.wakeCount ?? kwsAtDetect.wakeCount ?? 0) >= 1 && /^(siri|hey_siri|hi_siri|xili|sirui|sili|xirui)$/.test(String(kwsAtDetect.lastKeyword || kwsAtCapture.lastKeyword || '')) && kwsAtCapture.lastTranscript === kwsAtCapture.lastKeyword,
    heldAndStoppedFeedingAfterWake: kwsAtCapture.holding === true && kwsAtCapture.feeding === false && kwsAtCapture.suppressed === true && kwsAtCapture.queued === 0,
    wakeLatencyRecorded: Number.isFinite(timings.captureOpenToKeywordMs) && timings.captureOpenToKeywordMs > 0 && timings.captureOpenToKeywordMs < 12000 && timings.afterFixtureSiriEndMs < 1200,
    noOldAsrGarbageInTranscript: !/日本|The\.?|^\.$/.test(user),
  }
  const legacyAssertions = {
    legacyForcedOrFallback: MODE === 'legacy'
      ? baseline.voice.wakeEngineMode === 'legacy' && baseline.voice.wakeForceLegacy === true && baseline.voice.wakeFallbackCount === 0 && baseline.wakeMode === 'legacy-forced'
      : baseline.voice.wakeEngineMode === 'legacy' && baseline.voice.wakeForceLegacy === false && baseline.voice.wakeFallbackCount >= 1 && !!baseline.voice.wakeFallbackReason && baseline.wakeMode === 'legacy-fallback',
    legacyDetectorCapturedAndWoke: baseline.wake.enabled === true && baseline.wake.active === true && baseline.wake.framesSeen > 0 && (kwsAtDetect.wakeCount >= 1),
    fallbackReasonRecorded: MODE === 'legacy' || /KWS|kws|encoder|model|failed|missing|not found|声学|唤醒/i.test(baseline.voice.wakeFallbackReason || ''),
    permanentFailureStaysOnLegacyWithoutAutoRetry: MODE === 'legacy'
      ? baseline.voice.wakeForceLegacy === true && baseline.voice.wakeRecoveryAttempts === 0 && baseline.voice.wakeRecoverable === false
      : baseline.voice.wakeRecoveryAttempts === 0 && baseline.voice.wakeRecoverable === false && baseline.voice.wakeRecoveryResult === 'unavailable',
    legacyTimingNormalized: (() => {
      const legacy = baseline.voice.wakeTiming || {}
      return legacy.endSilenceMs === 470 && legacy.maxSpeechMs === 3800 && legacy.minSpeechMs === 260 && legacy.onsetFrames === 1 && legacy.preRollFrames === 2 && legacy.words > 70
    })(),
  }
  report.assertions = MODE === 'kws' ? { ...common, ...kwsAssertions } : { ...common, ...legacyAssertions }
  report.finishedAt = new Date().toISOString()
  report.ok = Object.values(report.assertions).every(Boolean)
} catch (error) {
  report.error = String(error.stack || error)
  console.error('WAKE E2E FAILED:', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('DIAG', JSON.stringify(await readDiag())); console.error('SNAP', JSON.stringify(await snap())) } } catch { /* ignore */ }
} finally {
  report.startedAt = new Date(started).toISOString()
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  const logDir = path.join(stateDir, 'logs')
  if (fs.existsSync(logDir)) {
    for (const file of ['main.log', 'kws.log', 'stt.log']) {
      const p = path.join(logDir, file)
      if (!fs.existsSync(p)) continue
      console.log(`--- ${file} (tail) ---\n` + fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).slice(-10).join('\n'))
    }
  }
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, mode: MODE, timings: report.timings, assertions: report.assertions, transcript: report.transcript, answer: report.answer, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
