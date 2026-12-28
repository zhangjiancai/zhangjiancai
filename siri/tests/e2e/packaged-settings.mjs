/**
 * Siri 2.4 packaged settings smoke test (real Siri.exe, isolated state):
 *   - opens the settings panel in the packaged renderer (gear button after veil expands);
 *   - getSettings reports 2.6.0, 14 online zh voices and the real local SAPI voices
 *     enumerated by the bundled src/voice/list-sapi-voices.ps1;
 *   - saving a draft TTS driver (edge / 云希 / 1.05x / +2 Hz / 110%) persists to
 *     state.json and reads back through getSettings (real main, no mocks);
 *   - Esc closes settings only, veil stays expanded, KWS resumes; zero page errors.
 * Doesn't require DSH/network synthesis; real voice synthesis is covered by the
 * dev Electron settings E2E and backend probes.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const exe = path.join(ROOT, 'dist', 'Siri-win32-x64', 'Siri.exe')
const out = path.join(ROOT, '.tmp', 'e2e-packaged-settings')
const stateDir = path.join(ROOT, '.tmp', 'e2e-packaged-settings-state')
const userDataDir = path.join(ROOT, '.tmp', 'e2e-packaged-settings-userdata')
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')
for (const dir of [out, stateDir, userDataDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ v: 2, wakeEnabled: true, autoHideEnabled: false, motionPreset: 'normal' }))

const report = { ok: false, startedAt: new Date().toISOString(), steps: [], pageErrors: [], assertions: {} }
const started = Date.now()
let app
let page
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function poll(fn, timeout, label, arg) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const value = await page.evaluate(fn, arg); if (value) return value } catch { /* loading */ }
    await sleep(100)
  }
  throw new Error('timeout waiting for ' + label)
}
const step = (name, extra = {}) => { report.steps.push({ name, atMs: Date.now() - started, ...extra }); console.log('STEP', name, JSON.stringify(extra)) }

try {
  if (!fs.existsSync(exe)) throw new Error('packaged exe not found: ' + exe)
  app = await electron.launch({
    executablePath: exe,
    args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture}`, `--user-data-dir=${userDataDir}`],
    cwd: path.dirname(exe),
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal', SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 10000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.pageErrors.push('console: ' + msg.text()) })
  report.packaged = await app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, appPath: app.getAppPath(), version: app.getVersion() }))
  // Expand the veil via the same Enter-on-orb path used by the other E2E tests.
  // Wait for the Start-menu launch flight to land first (Enter during launch is ignored).
  await poll(() => window.__siriVoiceDiag?.()?.launching === false, 12000, 'launch flight landed')
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage')
    orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 8000, 'veil expanded')
  await page.waitForSelector('#btn-settings', { state: 'visible', timeout: 8000 })
  await page.click('#btn-settings')
  await poll(() => document.querySelector('#settings-layer')?.getAttribute('aria-hidden') === 'false' && /让 Siri 学我的叫法/.test(document.querySelector('#settings-panel')?.innerText || ''), 8000, 'settings overlay open')
  await poll(() => /朗读驱动/.test(document.querySelector('#settings-panel')?.innerText || '') && /短语动作/.test(document.querySelector('#settings-panel')?.innerText || '') && /语音历史/.test(document.querySelector('#settings-panel')?.innerText || ''), 8000, 'settings sections rendered')
  await page.screenshot({ path: path.join(out, '01-settings-open.png'), omitBackground: true })

  const before = await page.evaluate(() => window.siri.call('getSettings'))
  const panelText = await page.evaluate(() => document.querySelector('#settings-panel').innerText.replace(/\n+/g, ' | '))
  step('settings-loaded', { version: before.version, edgeVoices: before.tts.voices.edge.length, localVoices: before.tts.voices.local.map(v => v.id), threshold: before.wake.threshold, keywords: before.wake.keywordsCount })

  // Siri 2.5 packaged personal-learning path: one real synthetic "Siri" clip → worker feature extraction → main persists only compact features.
  const learnPcm = fs.readFileSync(path.join(ROOT, 'tests', 'wake', 'fixtures', 'personal', 'huihui-normal.pcm')).toString('base64')
  const learned = await page.evaluate(async (b64) => {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return await window.siri.call('kwsLearnSample', { kind: 'positive', scenario: 'normal', pcm: bytes.buffer, sampleRate: 16000 })
  }, learnPcm)
  const afterLearn = await page.evaluate(() => window.siri.call('getSettings'))
  const learnState = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
  const reset = await page.evaluate(() => window.siri.call('kwsResetPersonal'))
  const afterReset = await page.evaluate(() => window.siri.call('getSettings'))
  // Siri 2.6: the same real packaged learning call keeps the raw clip in local voice-history (no audio in kwsProfile).
  const historyRoot = path.join(stateDir, 'voice-history')
  const learningDirs = fs.existsSync(path.join(historyRoot, 'learning')) ? fs.readdirSync(path.join(historyRoot, 'learning'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name) : []
  const learningDir = learningDirs[0] ? path.join(historyRoot, 'learning', learningDirs[0]) : ''
  const learningMeta = learningDir && fs.existsSync(path.join(learningDir, 'meta.json')) ? JSON.parse(fs.readFileSync(path.join(learningDir, 'meta.json'), 'utf8')) : null
  const clipWav = learningDir && fs.existsSync(path.join(learningDir, 'clip.wav')) ? fs.readFileSync(path.join(learningDir, 'clip.wav')) : null
  const historyBefore = before.voiceHistory
  const historyAfterLearn = afterLearn.voiceHistory
  const clearedHistory = await page.evaluate(() => window.siri.call('clearVoiceHistory'))
  step('personal-learning', {
    learnedOk: learned.ok === true, sampleFrames: learned.sample?.frames ?? null, positives: learned.personal?.positives,
    covered: learned.personal?.coveredCount, active: learned.personal?.active, autoCollect: learned.personal?.autoCollect,
    persistedSamples: learnState.kwsProfile?.personal?.positives?.length ?? null,
    persistedHasRawAudioField: Object.keys(learnState.kwsProfile?.personal?.positives?.[0] || {}).some(k => /pcm|audio/i.test(k)),
    resetOk: reset.ok === true, afterResetPositives: afterReset.wake?.personal?.positives,
    historyEnabled: historyBefore?.enabled, historyLearningAfterLearn: historyAfterLearn?.learning, clipMetaKind: learningMeta?.sampleKind, clipMetaScenario: learningMeta?.scenario, clipWavBytes: clipWav?.length ?? 0, clipWavHeader: clipWav ? clipWav.toString('ascii', 0, 4) + '/' + clipWav.toString('ascii', 8, 12) : null, historyClearedLearning: clearedHistory.voiceHistory?.learning,
  })

  const draft = { mode: 'edge', edgeVoice: 'zh-CN-YunxiNeural', localVoice: before.tts.localVoice, rate: 1.05, pitchHz: 2, volume: 1.1 }
  const saved = await page.evaluate((payload) => window.siri.call('setTtsSettings', payload), draft)
  await sleep(350)
  const after = await page.evaluate(() => window.siri.call('getSettings'))
  const stateFile = JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8'))
  step('tts-saved', { mode: after.tts.mode, edgeVoice: after.tts.edgeVoice, rate: after.tts.rate, pitchHz: after.tts.pitchHz, volume: after.tts.volume, stateMode: stateFile.tts?.mode })

  // Esc closes settings only; the veil stays expanded and KWS comes back.
  await page.keyboard.press('Escape')
  await poll(() => document.querySelector('#settings-layer')?.getAttribute('aria-hidden') === 'true' && document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520, 5000, 'Esc closes settings, veil stays')
  const resumed = await poll(() => {
    const v = window.__siriVoiceDiag?.()
    return v && v.wakeEngineMode === 'kws' && v.wake && v.wake.enabled && v.wake.feeding === true && v.wake.suppressed === false && v.wake.state === 'listening' ? v : null
  }, 12000, 'KWS resumed after closing settings')
  step('wake-resumed', { threshold: resumed.wake.threshold, keywords: resumed.wake.keywordsCount, feeding: resumed.wake.feeding })

  report.assertions = {
    packagedIsSiri260: report.packaged.isPackaged === true && report.packaged.version === '2.6.0',
    settingsOverlayOpensFromGear: /Siri 设置/.test(panelText) && /让 Siri 学我的叫法/.test(panelText) && /朗读驱动/.test(panelText) && /短语动作/.test(panelText) && /语音历史/.test(panelText) && !/开始校准|重新读 Siri|读 5 遍/.test(panelText),
    realGetSettingsFromPackagedMain: before.version === '2.6.0' && before.tts.voices.edge.length === 14 && before.tts.voices.local.length >= 3 && before.tts.voices.local.some(v => /Huihui/.test(v.id)),
    new25SettingsData: before.wake.personal?.active === false && before.wake.personal?.positives === 0 && before.wake.personal?.negatives === 0 && before.wake.personal?.autoCollect === true && before.wake.personal?.candidateThreshold === 0.1 && before.wake.personal?.minPositives === 3 && before.wake.personal?.minScenarios === 2 && before.wake.scenarios?.length === 9 && before.phrases?.actions?.length === 3 && before.phrases?.values?.hide?.length === 24 && before.phrases?.values?.openSettings?.length === 4 && before.phrases?.values?.newConversation?.length === 5,
    packagedPersonalLearningWorks: learned.ok === true && learned.sample?.frames > 20 && learned.personal?.positives === 1 && learned.personal?.coveredCount === 1 && learned.personal?.active === false && learned.personal?.autoCollect === true && afterLearn.wake?.personal?.positives === 1 && afterLearn.wake?.personal?.active === false && Array.isArray(learnState.kwsProfile?.personal?.positives) && learnState.kwsProfile.personal.positives.length === 1 && typeof learnState.kwsProfile.personal.positives[0]?.data === 'string' && learnState.kwsProfile.personal.positives[0].data.length > 1000 && !Object.keys(learnState.kwsProfile.personal.positives[0]).some(k => /pcm|audio/i.test(k)) && reset.ok === true && reset.wake?.personal?.positives === 0 && afterReset.wake?.personal?.positives === 0 && afterReset.wake?.threshold === 0.15,
    packagedVoiceHistoryWorks: historyBefore?.enabled === true && historyBefore?.entries === 0 && historyAfterLearn?.enabled === true && historyAfterLearn?.learning === 1 && historyAfterLearn?.bytes > 40000 && learningMeta?.kind === 'learning' && learningMeta?.sampleKind === 'positive' && learningMeta?.scenario === 'normal' && learningMeta?.features?.frames === learned.sample?.frames && clipWav?.length > 40000 && clipWav.toString('ascii', 0, 4) === 'RIFF' && clipWav.toString('ascii', 8, 12) === 'WAVE' && clearedHistory.ok === true && clearedHistory.voiceHistory?.learning === 0 && clearedHistory.voiceHistory?.interactions === 0 && clearedHistory.voiceHistory?.bytes === 0,
    wakeCardDefaults: before.wake.threshold === 0.15 && before.wake.keywordsCount === 18 && before.wake.variantSet === 'base' && before.wake.engine === 'sherpa-onnx-kws',
    ttsDraftSavedAndPersisted: saved.ok === true && after.tts.mode === 'edge' && after.tts.edgeVoice === 'zh-CN-YunxiNeural' && after.tts.rate === 1.05 && after.tts.pitchHz === 2 && after.tts.volume === 1.1 && stateFile.tts.mode === 'edge' && stateFile.tts.edgeVoice === 'zh-CN-YunxiNeural' && stateFile.tts.rate === 1.05 && stateFile.tts.volume === 1.1,
    escClosesOnlySettings: true,
    kwsResumedAfterSettings: resumed.wake.threshold === 0.15 && resumed.wake.keywordsCount === 18 && resumed.wake.feeding === true,
    noPageErrors: report.pageErrors.length === 0,
  }
  report.ok = Object.values(report.assertions).every(Boolean)
  report.finishedAt = new Date().toISOString()
} catch (error) {
  report.error = String(error?.stack || error)
  console.error('PACKAGED SETTINGS E2E FAILED', error)
  try { if (page) await page.screenshot({ path: path.join(out, 'failure.png'), omitBackground: true }) } catch { /* ignore */ }
} finally {
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2))
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, error: report.error || null, packaged: report.packaged, assertions: report.assertions, pageErrors: report.pageErrors }))
process.exit(report.ok ? 0 : 1)
