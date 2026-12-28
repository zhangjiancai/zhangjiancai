/**
 * Siri 2.3 packaged acoustic wake E2E: launches the built Siri.exe itself (not
 * the dev Electron tree) with a Chromium fake microphone playing
 * tests/wake/fixtures/active-listen-cmd-first-loop.wav (Siri 2.6):
 *   1.1 s lead -> "现在几点了？" -> gap -> "Siri." -> 6 s tail, looping.
 * Since 2.6 releases the wake capture while the command is recorded, Chromium
 * restarts the fake fixture for the fresh VoiceIO getUserMedia stream. The
 * command-first loop is therefore required for the new stream to hear the
 * question at its beginning instead of replaying the leading wake word.
 *
 * Verifies that the KWS model bundled under resources/app/models/kws is found
 * and loaded by the packaged app, that the acoustic KeywordSpotter (not ASR
 * text matching) wakes on "Siri.", and that the later command is transcribed by
 * the packaged SenseVoice worker and answered by the local time skill.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const exe = path.join(ROOT, 'dist', 'Siri-win32-x64', 'Siri.exe')
const appRoot = path.join(ROOT, 'dist', 'Siri-win32-x64', 'resources', 'app')
const out = path.join(ROOT, '.tmp', 'e2e-packaged-kws')
const stateDir = path.join(ROOT, '.tmp', 'e2e-packaged-kws-state')
const userDataDir = path.join(ROOT, '.tmp', 'e2e-packaged-kws-userdata')
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'active-listen-cmd-first-loop.wav')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({
  v: 2, wakeEnabled: true, autoHideEnabled: false, motionPreset: 'normal',
}))

const report = { ok: false, startedAt: new Date().toISOString(), mode: 'kws', steps: [], pageErrors: [], consoleErrors: [], assertions: {}, bundled: {} }
const started = Date.now()
let app
let page
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function poll(predicate, timeout, label, arg) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    try { const value = await page.evaluate(predicate, arg); if (value) return value } catch { /* loading */ }
    await sleep(100)
  }
  throw new Error(`timeout waiting for ${label}`)
}
const readDiag = () => page.evaluate(() => ({
  voice: typeof window.__siriVoiceDiag === 'function' ? window.__siriVoiceDiag() : null,
  wake: window.__siriWake && typeof window.__siriWake.getDiagnostics === 'function' ? window.__siriWake.getDiagnostics() : null,
  wakeMode: window.__siriWakeMode || null,
}))
const snap = () => page.evaluate(() => ({
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hiddenClass: document.querySelector('#app').classList.contains('is-hidden'),
  answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
  users: [...document.querySelectorAll('.turn--user')].map(el => el.textContent.trim()),
}))
const readLog = (name) => {
  const file = path.join(stateDir, 'logs', name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

try {
  if (!fs.existsSync(exe)) throw new Error(`packaged exe not found: ${exe}`)
  for (const name of ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', 'keywords.txt', 'LICENSE']) {
    const file = path.join(appRoot, 'models', 'kws', name)
    report.bundled[name] = fs.existsSync(file) ? fs.statSync(file).size : 0
  }
  app = await electron.launch({
    executablePath: exe,
    args: [
      '--mute-audio',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`,
      `--user-data-dir=${userDataDir}`,
      '--hidden',
    ],
    cwd: path.dirname(exe),
    env: {
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  report.packaged = await app.evaluate(({ app }) => ({
    isPackaged: app.isPackaged, appPath: app.getAppPath(), exe: app.getPath('exe'), version: app.getVersion(),
  }))
  report.packagedInfo = await page.evaluate(() => window.siri.call('getStatus'))
  console.log('STEP packaged', JSON.stringify(report.packaged))
  await page.evaluate(() => window.siri?.call('setAutoSpeak', { enabled: false })).catch(() => {})

  // The packaged app starts fast and the looping fake microphone can already
  // contain "Siri." by the time the automation attaches. Capture the first
  // diagnostics available instead of requiring an idle pre-wake moment; the
  // detector's own diagnostics prove which engine loaded and caught the keyword.
  const boot = await poll(() => {
    const v = window.__siriVoiceDiag?.()
    const w = window.__siriWake?.getDiagnostics?.()
    return v && w ? { voice: v, wake: w, wakeMode: window.__siriWakeMode } : null
  }, 20000, 'packaged KWS diagnostics present')
  report.steps.push({ name: 'diagnostics-attached', atMs: Date.now() - started, diag: boot })
  console.log('STEP diagnostics-attached', JSON.stringify({
    atMs: report.steps[0].atMs, engine: boot.wake.engine, state: boot.wake.state,
    wakeCount: boot.wake.wakeCount, captureStarts: boot.voice.captureStarts,
  }))

  // Siri 2.6 releases the wake capture when a wake is accepted, resetting the
  // detector's post-wake useWorklet flag. Record the capture path while it is
  // actually actively feeding (the command-first fixture leaves several
  // seconds before "Siri." is reached), then assert on that snapshot.
  const listening = await poll(() => {
    const v = window.__siriVoiceDiag?.()
    const w = window.__siriWake?.getDiagnostics?.()
    return v && w && w.state === 'listening' && (w.wakeCount ?? 0) === 0 && (w.framesSeen ?? 0) > 0
      ? { voice: v, wake: w, wakeMode: window.__siriWakeMode } : null
  }, 20000, 'packaged acoustic KWS actively listening')
  report.steps.push({ name: 'kws-listening', atMs: Date.now() - started, diag: listening })
  console.log('STEP kws-listening', JSON.stringify({
    atMs: report.steps[1].atMs, state: listening.wake.state, framesSeen: listening.wake.framesSeen,
    useWorklet: listening.wake.useWorklet, captureOpenedCount: listening.wake.captureOpenedCount,
  }))

  const detected = await poll(() => {
    const v = window.__siriVoiceDiag?.()
    return v && v.wake && v.wake.wakeCount >= 1 ? { voice: v, mode: window.__siriWakeMode, wake: window.__siriWake?.getDiagnostics?.() } : null
  }, 30000, 'packaged acoustic wake detected')
  report.steps.push({ name: 'wake-detected', atMs: Date.now() - started, wake: detected.wake })
  console.log('STEP wake-detected', JSON.stringify({ keyword: detected.wake.lastKeyword, wakeCount: detected.wake.wakeCount, mode: detected.mode }))

  const arming = await poll(() => {
    const v = window.__siriVoiceDiag?.()
    if (!v) return null
    return v.expanded && !v.hidden && v.recording && v.capturing && v.captureStarts >= 1
      ? { voice: v, wake: window.__siriWake?.getDiagnostics?.() }
      : null
  }, 12000, 'packaged veil expanded and active capture')
  report.steps.push({ name: 'active-capture-open', atMs: Date.now() - started, voice: arming.voice })
  await page.screenshot({ path: path.join(out, '01-wake-listening.png'), omitBackground: true })

  const answered = await poll(() => {
    const answers = [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim())
    return answers.length >= 1 ? true : null
  }, 30000, 'packaged local time answer')
  await sleep(350)
  await page.screenshot({ path: path.join(out, '02-wake-answer.png'), omitBackground: true })
  const finalSnap = await snap()
  const final = await readDiag()
  const cap = arming.voice
  const user = finalSnap.users[0] || ''
  const answer = finalSnap.answers[0] || ''
  const chimeMs = Math.round(cap.chimeUntil - cap.chimeStartedAt)
  const guardMs = Math.round(cap.recStartedAt - cap.chimeUntil)
  const activeGuardMs = Math.round(cap.captureActiveAt - cap.chimeUntil)
  const captureOpenedAt = detected.wake.captureOpenedAt ?? arming.wake.captureOpenedAt
  const keywordAt = detected.wake.lastKeywordAt
  report.timings = {
    packagedBootToWakeListeningMs: report.steps[0].atMs,
    captureOpenToKeywordMs: Math.round(keywordAt - captureOpenedAt),
    // Command-first fixture: "Siri." ends 6738 ms after the start of a fresh
    // stream. In the packaged run the wake capture may join the looping fake
    // stream part-way, so this is a diagnostic offset, not a fixed latency.
    afterFixtureSiriEndMs: Math.round(keywordAt - captureOpenedAt - 6738),
    keywordToMainAckMs: Math.round(cap.wakeAckAt - keywordAt),
    chimeMs, guardMs, activeGuardMs,
    chimeToStartMs: Math.round(cap.recStartedAt - cap.chimeRequestedAt),
  }
  report.transcript = user || null
  report.answer = answer || null
  const mainLog = readLog('main.log')
  const kwsLog = readLog('kws.log')
  report.packagedInfo = await page.evaluate(() => window.siri.call('getStatus'))
  report.logEvidence = {
    mainHasVersion260: /=== Siri 2\.6\.0 starting/.test(mainLog),
    mainHasKwsReady: /KWS ready/.test(mainLog),
    kwsLogBytes: kwsLog.length,
    kwsLogHasReady: /KWS ready/.test(kwsLog),
    kwsLogHasLoadMs: /"loadMs":\d+/.test(kwsLog),
  }
  const bundledOk = ['encoder.onnx', 'decoder.onnx', 'joiner.onnx', 'tokens.txt', 'keywords.txt', 'LICENSE'].every(name => report.bundled[name] > 0)
  report.assertions = {
    packagedIsSiri260: report.packaged.isPackaged === true && report.packaged.version === '2.6.0' && /Siri-win32-x64[\\/]resources[\\/]app/.test(report.packaged.appPath),
    bundledKwsModelPresent: bundledOk,
    mainInfoKwsReady: report.packagedInfo?.kws === true && /sherpa-onnx-kws/.test(report.packagedInfo?.kwsModel || '') && report.packagedInfo?.kwsState === 'ready',
    kwsLogReady: report.logEvidence.mainHasKwsReady && report.logEvidence.kwsLogHasReady,
    defaultEngineIsAcousticKws: boot.voice.wakeEngineMode === 'kws' && boot.wakeMode === 'kws' && boot.wake.engine === 'sherpa-onnx-kws'
      && listening.voice.wakeEngineMode === 'kws' && listening.wakeMode === 'kws' && listening.wake.state === 'listening'
      && listening.wake.useWorklet === true && listening.wake.captureOpenedCount >= 1
      && detected.wake.engine === 'sherpa-onnx-kws' && detected.wake.threshold === 0.15 && detected.wake.keywordsCount === 18
      && detected.wake.inRate === 16000 && detected.wake.wakeStartCount >= 1 && (detected.wake.framesSeen ?? 0) > 0,
    noLegacyFallback: boot.voice.wakeForceLegacy === false && boot.voice.wakeFallbackCount === 0 && boot.voice.wakeFallbackReason === '',
    acousticWakeDetected: detected.wake.engine === 'sherpa-onnx-kws' && (detected.wake.wakeCount ?? 0) >= 1 && detected.wake.lastKeyword === 'siri' && detected.wake.lastTranscript === 'siri' && (detected.wake.wakeStartCount ?? 0) >= 1 && (detected.wake.wakeFeedCount ?? 0) >= 1,
    detectorHeldAfterWake: arming.wake.holding === true && arming.wake.feeding === false && arming.wake.suppressed === true,
    wakeLatencyReasonable: Number.isFinite(report.timings.captureOpenToKeywordMs) && report.timings.captureOpenToKeywordMs > 0 && report.timings.captureOpenToKeywordMs < 12000 && report.timings.afterFixtureSiriEndMs < 1500,
    chimeAudibleAndGuarded: cap.chimeAudible === true && chimeMs >= 450 && chimeMs <= 600 && guardMs >= 180 && guardMs <= 300 && activeGuardMs >= 180 && activeGuardMs <= 700,
    captureOpened: cap.recording === true && cap.capturing === true && cap.captureStarts >= 1 && cap.captureStarts >= (detected.voice.captureStarts || 0) + 1 && finalSnap.expanded === true,
    commandTranscribedCleanly: /现在几点了/.test(user) && !/日本|The\.?|^\.$|Siri|西里|思瑞|丝瑞|斯瑞/i.test(user),
    localTimeSkillAnswered: /点/.test(answer),
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error.stack || error)
  console.error('PACKAGED KWS E2E FAILED', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('DIAG', JSON.stringify(await readDiag())) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error || null, packaged: report.packaged, timings: report.timings, assertions: report.assertions, transcript: report.transcript, answer: report.answer, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
