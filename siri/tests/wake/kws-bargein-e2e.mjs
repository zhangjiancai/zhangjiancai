/**
 * Siri 2.3.1 wake-while-thinking (barge-in) E2E.
 *
 * Real Electron + fake silent microphone:
 *   1. A seeded DSH question puts Siri into `visual=thinking`; the acoustic
 *      detector must stay unsuppressed and keep calling wakeFeed (it used to
 *      pause for the whole wait, so shouting "Siri" while Siri was pondering
 *      got no reaction).
 *   2. A bare wake while still pondering must cancel the pending DSH ask and
 *      open active capture (chime → 200 ms guard → VoiceIO listening), and the
 *      cancelled question must never produce an answer.
 *   3. While real TTS is actually `speaking` (and while revealing), wake is
 *      still suppressed and wakeFeedCount is frozen, so Siri cannot hear its
 *      own voice. After speech/reveal finishes, a fresh wakeStart resumes.
 *
 * Tag via SIRI_E2E_TAG; state/userdata live in isolated .tmp folders.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `kws-bargein${tag}`)
const stateDir = path.join(ROOT, '.tmp', `kws-bargein-state${tag}`)
const userDataDir = path.join(ROOT, '.tmp', `kws-bargein-userdata${tag}`)
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
for (const dir of [out, stateDir, userDataDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const report = { ok: false, steps: [], pageErrors: [], assertions: {}, timings: {} }
let app
let page
const started = Date.now()
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const read = () => page.evaluate(() => ({
  voice: window.__siriVoiceDiag?.() || null,
  visual: document.querySelector('#app')?.dataset.visual || '',
  expanded: document.querySelector('#app')?.classList.contains('is-expanded'),
  answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
}))
async function poll(fn, timeout, label, interval = 60) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value } catch { /* loading */ }
    await sleep(interval)
  }
  throw new Error('timeout waiting for ' + label)
}
const step = (name, extra = {}) => {
  report.steps.push({ name, atMs: Date.now() - started, ...extra })
  console.log('STEP', name, JSON.stringify(extra))
}
const wakeSummary = (s) => ({
  suppressed: s.wake.suppressed, feeding: s.wake.feeding, holding: s.wake.holding,
  wakeFeedCount: s.wake.wakeFeedCount, wakeStartCount: s.wake.wakeStartCount,
})

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fixture}`, `--user-data-dir=${userDataDir}`, '--hidden', ROOT,
    ],
    cwd: ROOT,
    env: {
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_WAKE_ENABLED: '1',
      SIRI_AUTO_HIDE_ENABLED: '0', SIRI_MOTION_PRESET: 'normal',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage')
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.pageErrors.push('console: ' + msg.text()) })

  const brain = await poll(async () => {
    try {
      const st = await page.evaluate(() => window.siri.call('getStatus'))
      return st && (st.brain === true || st.brainState === 'ready') ? st : null
    } catch { return null }
  }, 120000, 'DSH brain ready', 150)
  report.brainReady = { brain: brain.brain, brainState: brain.brainState }
  const baseline = await poll(async () => {
    const s = await read()
    return s.voice?.wakeEngineMode === 'kws' && s.voice.wakeState === 'listening' &&
      s.voice.wake?.engine === 'sherpa-onnx-kws' && s.voice.wake.threshold === 0.15 &&
      s.voice.wake.feeding === true && s.voice.wake.suppressed === false && s.voice.wake.framesSeen > 0 ? s : null
  }, 30000, 'KWS listening baseline')
  step('baseline-listening', { wake: wakeSummary(baseline.voice) })

  // 1) Seed a DSH question and wait until the app shows the pondering/thinking state.
  const seedCall = await page.evaluate(() => window.siri.call('wakeDetected', { command: '请用一句话介绍杭州。', transcript: 'kws-bargein-seed' }))
  const thinkingStart = await poll(async () => {
    const s = await read()
    return s.visual === 'thinking' ? s : null
  }, 20000, 'visual thinking after seeded DSH question')
  await sleep(1100)
  const thinkingLater = await read()
  const thinkingFeedDelta = thinkingLater.voice.wake.wakeFeedCount - thinkingStart.voice.wake.wakeFeedCount
  step('thinking', {
    seedResult: seedCall, visual: thinkingLater.visual, wakeStart: wakeSummary(thinkingStart.voice),
    wakeLater: wakeSummary(thinkingLater.voice), thinkingFeedDelta,
  })

  // 2) A bare wake arrives while Siri is still thinking. It must barge in and
  // open active listening; startListening() cancels the pending ask.
  const beforeBarge = await read()
  await page.evaluate(() => window.siri.call('wakeDetected', { command: '', transcript: 'siri' }))
  const barge = await poll(async () => {
    const s = await read()
    return s.voice?.recording === true && s.voice?.capturing === true && s.expanded &&
      s.voice.captureStarts > (beforeBarge.voice?.captureStarts || 0) ? s : null
  }, 8000, 'bare wake during thinking opens active capture', 40)
  await sleep(1800)
  const afterBarge = await read()
  step('bargein-listening', { visual: barge.visual, wake: wakeSummary(barge.voice), captureStarts: barge.voice.captureStarts })

  // Let the empty active listen finish; KWS must come back with a fresh stream.
  const resumed = await poll(async () => {
    const s = await read()
    return s.voice?.recording === false && s.voice?.wake?.feeding === true &&
      s.voice?.wake?.suppressed === false && s.visual !== 'thinking' ? s : null
  }, 22000, 'KWS resumed after barge-in listening')
  step('resumed-after-bargein', { visual: resumed.visual, answers: resumed.answers.length, wake: wakeSummary(resumed.voice) })

  // 3) A local question plays real TTS. While speaking, KWS must be suppressed
  // and wakeFeedCount frozen; afterwards it resumes with a new wakeStart.
  await page.evaluate(() => window.siri.call('wakeDetected', { command: '现在几点了？', transcript: 'kws-bargein-tts' }))
  const speaking = await poll(async () => {
    const s = await read()
    return s.visual === 'speaking' ? s : null
  }, 20000, 'TTS speaking')
  const frozenFeed = speaking.voice.wake.wakeFeedCount
  await sleep(500)
  const speakingLater = await read()
  step('tts-speaking', { wake: wakeSummary(speaking.voice), laterFeed: speakingLater.voice.wake.wakeFeedCount })
  const resumed2 = await poll(async () => {
    const s = await read()
    return s.visual !== 'speaking' && s.visual !== 'thinking' &&
      s.voice?.wake?.feeding === true && s.voice?.wake?.suppressed === false ? s : null
  }, 25000, 'KWS resumed after TTS/reveal')
  step('resumed-after-tts', { wake: wakeSummary(resumed2.voice) })

  report.timings = { thinkingFeedDelta, feedCountAtSpeaking: frozenFeed, feedCountSpeakingLater: speakingLater.voice.wake.wakeFeedCount }
  report.assertions = {
    wasThinkingWhenBargeIn: thinkingStart.visual === 'thinking' && thinkingLater.visual === 'thinking',
    kwsKeptListeningWhileThinking: thinkingStart.voice.wake.suppressed === false && thinkingLater.voice.wake.suppressed === false &&
      thinkingLater.voice.wake.feeding === true && thinkingLater.voice.wake.holding === false && thinkingFeedDelta > 0,
    bareWakeBargedInDuringThinking: barge.voice.recording === true && barge.voice.capturing === true &&
      barge.voice.pendingWake === null && barge.visual === 'listening',
    bargeInCancelledPendingAnswer: afterBarge.visual === 'listening' && !afterBarge.answers.some(text => /杭州/.test(text)) && resumed.answers.length === 0,
    ttsStillSuppressesKws: speaking.visual === 'speaking' && speaking.voice.wake.suppressed === true &&
      speaking.voice.wake.feeding === false && speaking.voice.wake.holding === true && speakingLater.voice.wake.wakeFeedCount === frozenFeed,
    resumesAfterTtsAndReveal: resumed2.voice.wake.feeding === true && resumed2.voice.wake.suppressed === false &&
      resumed2.voice.wake.wakeStartCount > speaking.voice.wake.wakeStartCount,
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error?.stack || error)
  console.error('KWS BARGE-IN E2E FAILED', error)
  try { if (page) { await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }); console.error('SNAP', JSON.stringify(await read()).slice(0, 1400)) } } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error || null, assertions: report.assertions, timings: report.timings, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
