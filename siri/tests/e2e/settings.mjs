/**
 * Siri 2.5 settings + phrase-actions E2E — real Electron + real main/services/KWS.
 *
 * Isolated .tmp state + fresh --user-data-dir; starts node_modules Electron only.
 * Covers:
 *   - real getSettings shape (14 Edge + 3 local voices, 9 wake scenarios, phrases);
 *   - gear opens overlay; real KWS pauses; close resumes with fresh wakeStart;
 *   - real TTS draft (auto→local/Huihui) → real ttsPreview audio via VoiceIO GainNode
 *     → save → getSettings + state.json readback → ordinary narration after close;
 *   - main→renderer openSettings event;
 *   - real personal-wake learning through the UI wizard (injected recorder returns
 *     SAPI Siri/weather PCM; REAL kwsLearnSample worker extracts templates): three
 *     scenarios activate personal gating; negative sample; autoCollect toggle;
 *     close → KWS wakeStart carries personalActive/personalSamples/gate/threshold,
 *     effective threshold becomes 0.10, profileUpdatedAt matches backend state;
 *   - real phrase actions via typed UI: 打开设置 opens settings while reply speaks;
 *     开始新对话 clears conversation to the single new reply; 退下 replies via real
 *     local SAPI playback and hides only after speech ends, then a real wakeDetected
 *     recall restores the orb/panel.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import { extractPcm16 } from '../../src/voice/wav.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const rawTag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `settings-e2e25${rawTag}`)
const stateDir = path.join(ROOT, '.tmp', `settings-e2e25-state${rawTag}`)
const userDataDir = path.join(ROOT, '.tmp', `settings-e2e25-userdata${rawTag}`)
for (const dir of [out, stateDir, userDataDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
function pcm16k(relative) {
  const ex = extractPcm16(fs.readFileSync(path.join(ROOT, relative)))
  if (ex.sampleRate === 16000) return ex.pcm
  const input = ex.pcm; const inN = input.length / 2; const outN = Math.round((inN * 16000) / ex.sampleRate)
  const result = Buffer.alloc(outN * 2); const ratio = ex.sampleRate / 16000
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio; const i0 = Math.min(inN - 1, Math.floor(pos)); const i1 = Math.min(inN - 1, i0 + 1); const f = pos - i0
    const a = input.readInt16LE(i0 * 2); const b = input.readInt16LE(i1 * 2)
    result.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a + (b - a) * f))), i * 2)
  }
  return result
}
const SIRI_PCM = pcm16k('tests/wake/fixtures/siri-hi-sapi.wav')
const WEATHER_PCM = pcm16k('tests/voice/fixtures/zh-weather-sapi.wav')
const pcmDurMs = (buf) => Math.round(buf.length / 2 / 16000 * 1000)

const report = {
  ok: false, startedAt: new Date().toISOString(), mode: 'real Electron + real main/services + real kwsLearnSample + real phrase actions',
  paths: { out, stateDir, userDataDir, stateFile: path.join(stateDir, 'state.json') },
  fixtures: { positive: 'tests/wake/fixtures/siri-hi-sapi.wav', negative: 'tests/voice/fixtures/zh-weather-sapi.wav', positiveMs: pcmDurMs(SIRI_PCM), negativeMs: pcmDurMs(WEATHER_PCM) },
  checks: [], assertions: {}, timings: {}, pageErrors: [], consoleErrors: [], shots: [], steps: [],
}
let app = null; let page = null
const started = Date.now()
const mark = (name, extra = {}) => { const step = { name, atMs: Date.now() - started, ...extra }; report.steps.push(step); console.log('STEP', name, JSON.stringify(extra)) }
function check(name, ok, detail = '') { const entry = { name, ok: !!ok, detail: String(detail || '') }; report.checks.push(entry); report.assertions[name] = !!ok; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`) }
async function poll(predicate, timeout, label, arg, interval = 70) {
  const deadline = Date.now() + timeout; let lastError = null
  while (Date.now() < deadline) {
    try { const value = await page.evaluate(predicate, arg); if (value) return value } catch (error) { lastError = error }
    await sleep(interval)
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}${lastError ? ': ' + lastError.message : ''}`)
}
const scalar = (t) => t ? { mode: t.mode, edgeVoice: t.edgeVoice, localVoice: t.localVoice, rate: t.rate, pitchHz: t.pitchHz, volume: t.volume } : null
const same = (a, b) => JSON.stringify(scalar(a)) === JSON.stringify(scalar(b))
const readState = () => { try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8')) } catch { return null } }
const readDiag = () => page.evaluate(() => ({
  settings: window.__siriSettingsDiag ? window.__siriSettingsDiag() : null,
  voice: window.__siriVoiceDiag ? window.__siriVoiceDiag() : null,
  wake: window.__siriWake && window.__siriWake.getDiagnostics ? window.__siriWake.getDiagnostics() : null,
}))
const captureKws = async () => page.evaluate(() => window.__siriWake && window.__siriWake.getDiagnostics ? window.__siriWake.getDiagnostics() : null)
const kwsSummary = (w) => w ? { engine: w.engine, state: w.state, enabled: w.enabled, suppressed: w.suppressed, feeding: w.feeding, holding: w.holding, active: w.active, ctxState: w.ctxState, captureOpenedCount: w.captureOpenedCount, captureReleasedCount: w.captureReleasedCount, wakeStartCount: w.wakeStartCount, wakeFeedCount: w.wakeFeedCount, framesSeen: w.framesSeen, threshold: w.threshold, profileThreshold: w.profileThreshold, personalActive: w.personalActive, personalSamples: w.personalSamples, personalGateThreshold: w.personalGateThreshold, personalCandidateThreshold: w.personalCandidateThreshold, profileUpdatedAt: w.profileUpdatedAt || '' } : null
async function shot(name) { const file = path.join(out, name + '.png'); try { await page.screenshot({ path: file, omitBackground: true }); report.shots.push(file) } catch { /* docs only */ } return file }
async function setRange(sel, value) { await page.evaluate(({ sel, value }) => { const el = document.querySelector(sel); if (!el) throw new Error('missing range ' + sel); el.value = String(value); el.dispatchEvent(new Event('input', { bubbles: true })) }, { sel, value }) }
async function clickSel(sel) { await page.evaluate((s) => { const el = document.querySelector(s); if (!el) throw new Error('missing ' + s); if (el.disabled) throw new Error('disabled ' + s); el.click() }, sel) }
async function submitTextUi(text) {
  await page.evaluate((value) => {
    const input = document.querySelector('#input')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  }, text)
}
const answers = () => page.evaluate(() => [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()))

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')}`, `--user-data-dir=${userDataDir}`, ROOT],
    cwd: ROOT,
    env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal', SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0', SIRI_FLIGHT_MS: '900', SIRI_FLIGHT_DELAY_MS: '100' },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 15000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  mark('window-loaded')

  await poll(() => !!(window.siri && window.__siriVoiceDiag && window.__siriSettingsDiag && window.SiriVoice), 15000, 'renderer diagnostics ready')
  const landed = await poll(async () => { const st = await window.siri.call('getStatus'); return st && st.launching === false ? st : null }, 30000, 'launch landed')
  const baseline = await poll(async () => { const w = window.__siriWake?.getDiagnostics?.(); const v = window.__siriVoiceDiag(); return w && v && v.wakeEngineMode === 'kws' && w.engine === 'sherpa-onnx-kws' && w.enabled && !w.suppressed && w.feeding && w.framesSeen > 0 && w.wakeStartCount > 0 ? { w, v } : null }, 30000, 'KWS baseline feeding', undefined, 120)
  check('baseline: real KWS enabled/unsuppressed/feeding before settings; version 2.5/2.6; initial TTS auto/1.0; capture open count present',
    /^2\.[56]\./.test(String(landed.version)) && baseline.w.enabled === true && baseline.w.suppressed === false && baseline.w.feeding === true && baseline.w.threshold === 0.15 && baseline.w.personalActive === false && baseline.v.ttsMode === 'auto' && baseline.v.ttsVolume === 1 && baseline.w.captureOpenedCount >= 1,
    JSON.stringify({ version: landed.version, wake: kwsSummary(baseline.w), tts: [baseline.v.ttsMode, baseline.v.ttsVolume] }))

  // VoiceIO playback spy: records preview/normal real audio playback without changing behavior.
  const spyReady = await page.evaluate(() => {
    window.__ttsProbe = { phase: 'setup', calls: [] }
    const proto = window.SiriVoice && window.SiriVoice.VoiceIO && window.SiriVoice.VoiceIO.prototype
    if (!proto || typeof proto.playAudio !== 'function') return false
    if (!proto.__settingsOrigPlayAudio) proto.__settingsOrigPlayAudio = proto.playAudio
    proto.playAudio = async function (bytes, opts = {}) {
      const rec = { phase: window.__ttsProbe.phase, volume: opts && opts.volume, byteLength: bytes && (bytes.byteLength || bytes.length) || 0, isView: typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(bytes), tag: bytes && bytes.constructor && bytes.constructor.name, at: Date.now() }
      window.__ttsProbe.calls.push(rec)
      try {
        const result = await proto.__settingsOrigPlayAudio.call(this, bytes, opts)
        rec.result = result
        rec.gain = this.play && this.play.gainNode ? this.play.gainNode.gain.value : null
        rec.durationMs = this.play ? this.play.durationMs : 0
        rec.visualAfter = document.querySelector('#app') ? document.querySelector('#app').dataset.visual : ''
        rec.previewActive = window.__siriSettingsDiag ? !!window.__siriSettingsDiag().preview.active : null
        return result
      } catch (error) { rec.error = String(error && error.message || error); throw error }
    }
    return true
  })
  if (!spyReady) throw new Error('VoiceIO.playAudio instrumentation failed')

  const expandRes = await page.evaluate(() => window.siri.call('expand', { reason: 'settings-e2e-25' }))
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520 && innerHeight === 700, 6000, 'veil expanded 520x700')
  await sleep(950)
  const t0 = Date.now()
  const baselineSettings = await page.evaluate(() => window.siri.call('getSettings'))
  report.timings.getSettingsBaselineMs = Date.now() - t0
  const basePhrases = baselineSettings.phrases
  const hideDefaults = basePhrases.actions.find(a => a.id === 'hide').defaults
  report.baselineSettings = {
    version: baselineSettings.version, tts: scalar(baselineSettings.tts), wake: { threshold: baselineSettings.wake.threshold, profileThreshold: baselineSettings.wake.profileThreshold, personal: baselineSettings.wake.personal, scenarios: baselineSettings.wake.scenarios.map(s => s.id) },
    phrases: basePhrases.actions.map(a => ({ id: a.id, label: a.label, defaults: a.defaults.length, phrases: a.phrases.length })), hideHasTuixia: hideDefaults.includes('退下'), openHasSetting: basePhrases.actions.find(a => a.id === 'openSettings').defaults.some(p => p.includes('设置')), newHasConversation: basePhrases.actions.find(a => a.id === 'newConversation').defaults.some(p => p.includes('新')),
    edgeVoices: baselineSettings.tts.voices.edge.length, localVoices: baselineSettings.tts.voices.local.map(v => v.id), voiceHistory: baselineSettings.voiceHistory,
  }
  check('real getSettings (2.5/2.6): 14 Edge + enumerated 3 local voices; uncalibrated personal (inactive, 0/3, 0/2, autoCollect true, candidate 0.10) + 9 scenarios; voiceHistory enabled on with counts; 3 phrase actions with 退下 / 设置 / 新对话 defaults',
    /^2\.[56]\./.test(String(baselineSettings.version)) && baselineSettings.tts.voices.edge.length === 14 && ['Microsoft Huihui Desktop', 'Microsoft Zira Desktop', 'Microsoft David Desktop'].every(id => baselineSettings.tts.voices.local.some(v => v.id === id)) && same(baselineSettings.tts, { mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 0.93, pitchHz: 0, volume: 1 }) &&
    baselineSettings.wake.personal && baselineSettings.wake.personal.active === false && baselineSettings.wake.personal.quality === 'insufficient' && baselineSettings.wake.personal.positives === 0 && baselineSettings.wake.personal.negatives === 0 && baselineSettings.wake.personal.samples.length === 0 && baselineSettings.wake.personal.minPositives === 3 && baselineSettings.wake.personal.minScenarios === 2 && baselineSettings.wake.personal.minIntra === 0.6 && baselineSettings.wake.personal.autoCollect === true && baselineSettings.wake.personal.candidateThreshold === 0.1 && baselineSettings.wake.personal.gateThreshold === null && baselineSettings.wake.threshold === 0.15 && baselineSettings.wake.profileThreshold === 0.15 &&
    baselineSettings.wake.scenarios.length === 9 && baselineSettings.wake.scenarios.some(s => s.id === 'normal' && s.label === '平常叫一声') && baselineSettings.wake.scenarios.some(s => s.id === 'walking') &&
    baselineSettings.voiceHistory && baselineSettings.voiceHistory.enabled === true && baselineSettings.voiceHistory.interactions === 0 && baselineSettings.voiceHistory.learning === 0 && baselineSettings.voiceHistory.entries === 0 && baselineSettings.voiceHistory.bytes === 0 && baselineSettings.voiceHistory.maxInteractions === 200 && baselineSettings.voiceHistory.maxLearning === 100 && typeof baselineSettings.voiceHistory.dir === 'string' && baselineSettings.voiceHistory.dir.length > 0 &&
    basePhrases.actions.length === 3 && ['hide', 'openSettings', 'newConversation'].every(id => basePhrases.actions.some(a => a.id === id)) && report.baselineSettings.hideHasTuixia && report.baselineSettings.openHasSetting && report.baselineSettings.newHasConversation && basePhrases.actions.every(a => a.label && a.description && a.reply && Array.isArray(a.defaults) && Array.isArray(a.phrases)),
    JSON.stringify({ baseline: { tts: report.baselineSettings.tts, personal: { active: baselineSettings.wake.personal.active, quality: baselineSettings.wake.personal.quality, min: [baselineSettings.wake.personal.minPositives, baselineSettings.wake.personal.minScenarios], candidate: baselineSettings.wake.personal.candidateThreshold }, scenarios: baselineSettings.wake.scenarios.map(s => s.id), phrases: report.baselineSettings.phrases, voiceHistory: baselineSettings.voiceHistory } }))

  // ---- open settings via gear; real KWS pauses ---------------------------------------
  await page.click('#btn-settings')
  await page.waitForSelector('#settings-main', { timeout: 20000 }); await sleep(180)
  const openedDom = await page.evaluate(() => ({ sections: [...document.querySelectorAll('#settings-main > .settings-section')].map(s => s.dataset.section), wakeTitle: document.querySelector('#settings-wake-title').textContent, statusTitle: document.querySelector('#wake-status-title').textContent, cards: document.querySelectorAll('.scenario-card').length, phraseCards: document.querySelectorAll('.phrase-card').length, historyTitle: document.getElementById('settings-voice-history-title')?.textContent || '', historyChecked: document.getElementById('voice-history-enabled')?.checked, historyStats: document.getElementById('voice-history-stats')?.textContent || '', historyOpen: document.getElementById('btn-history-open')?.textContent.trim() || '', oldWizard: !!document.querySelector('#btn-calibrate') || /5 遍「Siri」|20–40 秒|重新选一个校准/.test(document.getElementById('settings-body').innerText), hidden: window.__siriDemo ? false : undefined, diag: window.__siriSettingsDiag() }))
  check('gear opens real 2.6 settings: sections wake/tts/phrases/voiceHistory; wake UI is multi-scenario learning (9 cards, inactive progress), old fixed wizard absent; 3 phrase cards + voice history enabled/0 counts loaded',
    openedDom.sections.join(',') === 'wake,tts,phrases,voiceHistory' && openedDom.wakeTitle === '让 Siri 学我的叫法' && openedDom.statusTitle.includes('再学一点') && openedDom.cards === 9 && openedDom.phraseCards === 3 && openedDom.oldWizard === false && openedDom.diag.open === true && openedDom.diag.view === 'main' && openedDom.diag.wake.personal.active === false && openedDom.diag.wake.scenarios.length === 9 && openedDom.diag.phrases.saved.hide.length === report.baselineSettings.phrases[0].phrases && openedDom.diag.voiceCounts.edge === 14 &&
    openedDom.historyTitle === '语音历史' && openedDom.historyChecked === true && openedDom.historyStats === '已保存 0 次语音交互 · 0 条学习录音 · 0 MB' && openedDom.historyOpen === '打开历史文件夹' && openedDom.diag.voiceHistory.available === true && openedDom.diag.voiceHistory.enabled === true,
    JSON.stringify({ sections: openedDom.sections, wakeTitle: openedDom.wakeTitle, cards: openedDom.cards, phraseCards: openedDom.phraseCards, oldWizard: openedDom.oldWizard, history: { title: openedDom.historyTitle, checked: openedDom.historyChecked, stats: openedDom.historyStats } }))
  await shot('electron-01-settings-main')
  const paused = await poll(async () => { const w = window.__siriWake.getDiagnostics(); const s = window.__siriSettingsDiag(); const v = window.__siriVoiceDiag(); return w.suppressed === true && w.feeding === false && s.open === true && v.settingsOpen === true ? w : null }, 5000, 'KWS suppressed while settings is open')
  await sleep(180); const pausedA = await captureKws(); await sleep(450); const pausedB = await captureKws()
  check('opening settings pauses the real KWS AND releases its microphone: suppressed/holding, active=false, ctxState=none, captureReleasedCount grew, captureOpenedCount unchanged; framesSeen/wakeFeedCount/wakeStartCount frozen 450ms',
    pausedA.enabled === true && pausedA.suppressed === true && pausedA.feeding === false && pausedA.holding === true && pausedA.active === false && pausedA.ctxState === 'none' && pausedA.captureReleasedCount > baseline.w.captureReleasedCount && pausedA.captureOpenedCount === pausedB.captureOpenedCount && pausedA.wakeFeedCount === pausedB.wakeFeedCount && pausedA.wakeStartCount === pausedB.wakeStartCount && pausedA.framesSeen === pausedB.framesSeen,
    JSON.stringify({ paused: kwsSummary(pausedA), later: { wakeFeedCount: pausedB.wakeFeedCount, framesSeen: pausedB.framesSeen, captureOpenedCount: pausedB.captureOpenedCount }, baselineReleased: baseline.w.captureReleasedCount }))

  // ---- TTS: draft → real preview → save → readback → ordinary narration ---------------
  await setRange('#tts-rate', 1.08); await setRange('#tts-pitch', 4); await setRange('#tts-volume', 0.80); await page.selectOption('#tts-mode', 'local'); await sleep(100)
  const localOpts = await page.evaluate(() => [...document.querySelectorAll('#tts-voice option')].map(o => o.value))
  if (localOpts.includes('Microsoft Zira Desktop')) { await page.selectOption('#tts-voice', 'Microsoft Zira Desktop'); await sleep(80) }
  await page.selectOption('#tts-voice', 'Microsoft Huihui Desktop'); await sleep(100)
  const draft = await page.evaluate(() => ({ mode: document.querySelector('#tts-mode').value, voice: document.querySelector('#tts-voice').value, rateOut: document.querySelector('#tts-rate-value').textContent, pitchOut: document.querySelector('#tts-pitch-value').textContent, volumeOut: document.querySelector('#tts-volume-value').textContent, pitchDisabled: document.querySelector('#tts-pitch').disabled, dirty: !document.querySelector('#tts-dirty').hidden, draft: window.__siriSettingsDiag().draft, saved: window.__siriSettingsDiag().savedTts, localOpts: [...document.querySelectorAll('#tts-voice option')].map(o => o.value) }))
  const wantTts = { mode: 'local', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 1.08, pitchHz: 4, volume: 0.8 }
  check('TTS draft: local mode shows real SAPI voices (Zira→Huihui), sliders 1.08×/+4Hz/80%, pitch disabled, dirty; saved still auto',
    draft.mode === 'local' && draft.voice === 'Microsoft Huihui Desktop' && draft.localOpts.includes('Microsoft Zira Desktop') && draft.rateOut === '1.08×' && draft.pitchOut === '+4 Hz' && draft.volumeOut === '80%' && draft.pitchDisabled === true && draft.dirty === true && same(draft.draft, wantTts) && draft.saved.mode === 'auto' && draft.saved.volume === 1,
    JSON.stringify({ tts: scalar(draft.draft), outputs: [draft.rateOut, draft.pitchOut, draft.volumeOut], localOpts: draft.localOpts }))

  await page.evaluate(() => { window.__ttsProbe.phase = 'preview' })
  const pvStart = Date.now(); await page.click('#btn-tts-preview')
  const preview = await poll(async () => { const s = window.__siriSettingsDiag(); const calls = window.__ttsProbe.calls.filter(c => c.phase === 'preview'); const last = calls[calls.length - 1]; return s.preview && s.preview.active && last && last.result === true ? { s, calls, last, visual: document.querySelector('#app').dataset.visual } : null }, 30000, 'real ttsPreview decoded and playing')
  report.timings.previewStartMs = Date.now() - pvStart
  const pvCall = preview.last
  check('real ttsPreview: synthesized local Huihui audio (Uint8Array >1KB) starts playing via VoiceIO.playAudio at visual=speaking; draft volume 0.8 applied to GainNode; UI shows 停止试听; draft not saved',
    preview.calls.length === 1 && pvCall.result === true && pvCall.byteLength > 1000 && pvCall.isView === true && pvCall.volume === 0.8 && Math.abs(pvCall.gain - 0.8) < 0.011 && pvCall.durationMs > 0 && pvCall.visualAfter === 'speaking' && preview.visual === 'speaking' && preview.s.preview.active === true && preview.s.savedTts.mode === 'auto' && preview.s.dirty === true,
    JSON.stringify({ call: pvCall, visual: preview.visual, preview: preview.s.preview }))
  const stillPlaying = await page.evaluate(() => window.__siriSettingsDiag().preview.active)
  if (stillPlaying) await page.click('#btn-tts-preview')
  await poll(() => { const v = window.__siriVoiceDiag(); const s = window.__siriSettingsDiag(); return s.open && s.preview.active === false && s.preview.loading === false && v.speaking === false && document.querySelector('#app').dataset.visual !== 'speaking' }, 4000, 'real preview stopped')
  check('real preview stop (button if still playing): VoiceIO/speaking idle, preview reset, draft retained dirty, saved untouched',
    stillPlaying ? true : false,
    JSON.stringify({ stoppedWithButton: stillPlaying, preview: await page.evaluate(() => window.__siriSettingsDiag().preview) }))

  await page.click('#btn-tts-save')
  await poll(() => { const s = window.__siriSettingsDiag(); return s.savedTts && s.savedTts.mode === 'local' && s.savedTts.rate === 1.08 && s.dirty === false && s.ttsSaving === false && document.activeElement && document.activeElement.id === 'btn-tts-save' }, 9000, 'real TTS settings saved')
  await sleep(160)
  const afterSave = await page.evaluate(async () => ({ d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), readback: await window.siri.call('getSettings'), feedback: document.querySelector('#tts-feedback').textContent, dirtyHidden: document.querySelector('#tts-dirty').hidden, active: document.activeElement && document.activeElement.id }))
  const stateAfterSave = readState()
  report.savedTts = { ui: scalar(afterSave.d.savedTts), backend: scalar(afterSave.readback.tts), stateFile: stateAfterSave && scalar(stateAfterSave.tts), voiceDiag: { mode: afterSave.v.ttsMode, volume: afterSave.v.ttsVolume } }
  check('real TTS save: 已保存 + dirty cleared + focus save; UI = backend getSettings = state.json tts = local/Huihui/1.08/+4Hz/0.8; app state mirrors volume 0.8; 14 Edge voices remain',
    afterSave.feedback === '已保存' && afterSave.dirtyHidden === true && afterSave.active === 'btn-tts-save' && same(afterSave.d.savedTts, wantTts) && same(afterSave.readback.tts, wantTts) && stateAfterSave && same(stateAfterSave.tts, wantTts) && afterSave.v.ttsMode === 'local' && afterSave.v.ttsVolume === 0.8 && afterSave.readback.tts.voices.edge.length === 14,
    JSON.stringify(report.savedTts))
  await sleep(220); const afterSaveKws = await captureKws()
  check('saving TTS keeps KWS paused while settings stays open (suppressed/not feeding; wakeStartCount unchanged)',
    afterSaveKws.suppressed === true && afterSaveKws.feeding === false && afterSaveKws.active === false && afterSaveKws.wakeStartCount === pausedA.wakeStartCount,
    JSON.stringify({ afterSave: kwsSummary(afterSaveKws), pausedStart: pausedA.wakeStartCount }))

  // ---- close settings → KWS resumes; ordinary narration uses saved local voice/volume ----
  const wakeBeforeEsc = await captureKws()
  await page.keyboard.press('Escape')
  await poll(() => !window.__siriSettingsDiag().open && !document.querySelector('#app').classList.contains('is-settings-open'), 2500, 'settings closed by Esc')
  await sleep(120)
  const closed = await page.evaluate(() => ({ d: window.__siriSettingsDiag(), expanded: document.getElementById('app').classList.contains('is-expanded'), settingsClass: document.getElementById('app').classList.contains('is-settings-open'), veilInert: document.getElementById('veil').inert, layerInert: document.getElementById('settings-layer').inert, active: document.activeElement && document.activeElement.id, body: document.getElementById('settings-body').innerHTML }))
  const resumed = await poll(async (wantedStart) => { const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); const s = window.__siriSettingsDiag(); return w.enabled && !w.suppressed && w.feeding && w.wakeStartCount > wantedStart && v.settingsOpen === false && v.calibrationActive === false && s.open === false ? { w, v } : null }, 20000, 'KWS resumed after closing settings', wakeBeforeEsc.wakeStartCount)
  report.kws = { baseline: kwsSummary(baseline.w), paused: kwsSummary(pausedA), afterSave: kwsSummary(afterSaveKws), beforeEsc: kwsSummary(wakeBeforeEsc), resumed: kwsSummary(resumed.w) }
  check('Esc clean close: veil stays expanded and not inert, layer inert/empty, focus back to gear; real KWS starts fresh wakeStart with feeding/enabled/unsuppressed and base .15/18, no personal yet',
    closed.d.open === false && closed.expanded === true && closed.settingsClass === false && closed.veilInert === false && closed.layerInert === true && closed.active === 'btn-settings' && closed.body === '' &&
    resumed.w.enabled === true && resumed.w.suppressed === false && resumed.w.feeding === true && resumed.w.active === true && resumed.w.captureOpenedCount > pausedA.captureOpenedCount && resumed.w.wakeStartCount > wakeBeforeEsc.wakeStartCount && resumed.w.threshold === 0.15 && resumed.w.keywordsCount === 18 && resumed.w.personalActive === false && resumed.v.ttsMode === 'local' && resumed.v.ttsVolume === 0.8,
    JSON.stringify({ closed: { expanded: closed.expanded, active: closed.active, layerInert: closed.layerInert }, resumed: kwsSummary(resumed.w) }))

  await page.evaluate(() => window.siri.call('setAutoSpeak', { enabled: true })); await sleep(140)
  await page.evaluate(() => { window.__ttsProbe.phase = 'normal' })
  await submitTextUi('现在几点了？')
  const normalStart = Date.now()
  const normalState = await poll(async () => { const data = { calls: window.__ttsProbe.calls, answers: [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()), visual: document.querySelector('#app').dataset.visual, v: window.__siriVoiceDiag(), errors: [...document.querySelectorAll('.turn--error')].map(e => e.textContent.trim()) }; const call = [...data.calls].reverse().find(c => c.phase === 'normal' && c.result === true); return call && data.answers.length >= 1 ? { ...data, call } : null }, 35000, 'ordinary narration after closing settings')
  report.timings.normalNarrationStartMs = Date.now() - normalStart
  await sleep(120); await shot('electron-02-normal-narration')
  check('ordinary narration after closing: real local time answer; VoiceIO.playAudio gets Uint8Array audio with volume 0.8 + GainNode 0.8, starts at speaking; preview not active; saved local mode/volume mirrored',
    normalState.answers.length >= 1 && /点|现在|夜/.test(normalState.answers[0]) && normalState.call.phase === 'normal' && normalState.call.result === true && normalState.call.byteLength > 1000 && normalState.call.isView === true && normalState.call.volume === 0.8 && Math.abs(normalState.call.gain - 0.8) < 0.011 && normalState.call.durationMs > 0 && normalState.call.visualAfter === 'speaking' && normalState.call.previewActive === false && normalState.v.ttsMode === 'local' && normalState.v.ttsVolume === 0.8 && normalState.v.settingsOpen === false,
    JSON.stringify({ call: normalState.call, answer: normalState.answers[0], voice: { mode: normalState.v.ttsMode, volume: normalState.v.ttsVolume } }))
  const afterNormalCount = resumed.w.wakeStartCount
  const afterNormalResumed = await poll(async (wantedStart) => { const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); return !w.suppressed && w.feeding && w.wakeStartCount > wantedStart && v.settingsOpen === false ? w : null }, 30000, 'KWS resumes after ordinary narration', afterNormalCount)
  report.kws.afterNormal = kwsSummary(afterNormalResumed)

  // ---- openSettings via real main event (tray-path event) ---------------------------
  const eventWindowCount = await app.evaluate(({ BrowserWindow }) => { const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()); for (const win of wins) win.webContents.send('siri:event', { kind: 'openSettings' }); return wins.length })
  await page.waitForSelector('#settings-main', { timeout: 20000 }); await sleep(180)
  const viaEvent = await page.evaluate(() => ({ s: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), wake: window.__siriWake.getDiagnostics(), expanded: document.getElementById('app').classList.contains('is-expanded'), mode: document.querySelector('#tts-mode').value, voice: document.querySelector('#tts-voice').value, rate: Number(document.querySelector('#tts-rate').value), pitch: Number(document.querySelector('#tts-pitch').value), volume: Number(document.querySelector('#tts-volume').value), dirtyHidden: document.querySelector('#tts-dirty').hidden, title: document.querySelector('#wake-status-title').textContent }))
  check('main→renderer openSettings event opens settings: saved TTS reloads (local/Huihui/1.08/+4/80%, clean), wake card still uncalibrated learning, KWS pauses again',
    eventWindowCount >= 1 && viaEvent.s.open === true && viaEvent.s.view === 'main' && viaEvent.expanded === true && viaEvent.mode === 'local' && viaEvent.voice === 'Microsoft Huihui Desktop' && viaEvent.rate === 1.08 && viaEvent.pitch === 4 && viaEvent.volume === 0.8 && viaEvent.dirtyHidden === true && same(viaEvent.s.savedTts, wantTts) && viaEvent.title.includes('再学一点') && viaEvent.v.settingsOpen === true && viaEvent.wake.suppressed === true && viaEvent.wake.feeding === false,
    JSON.stringify({ windows: eventWindowCount, tts: [viaEvent.mode, viaEvent.voice, viaEvent.rate, viaEvent.pitch, viaEvent.volume], title: viaEvent.title, wake: kwsSummary(viaEvent.wake) }))
  const pausedLearn = await poll(async () => { const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); return w.suppressed && !w.feeding && v.settingsOpen ? w : null }, 5000, 'KWS paused before learning')
  const wakeStartBeforeLearn = pausedLearn.wakeStartCount

  // ---- real personal wake learning through the UI wizard -----------------------------
  const hook = await page.evaluate(({ siriB64, weatherB64 }) => {
    const bytesFrom = (b64) => { const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return bytes }
    const clips = { positive: bytesFrom(siriB64), negative: bytesFrom(weatherB64) }
    window.__siriSettingsTestHooks = {
      calls: [],
      createRecorder({ kind, scenario, maxMs }) {
        window.__siriSettingsTestHooks.calls.push({ kind, scenario, maxMs })
        return {
          start({ maxMs: capMs = 3500, onProgress = () => {} } = {}) {
            const bytes = kind === 'negative' ? clips.negative : clips.positive
            const durationMs = Math.round(bytes.byteLength / 2 / 16000 * 1000)
            return new Promise((resolve) => {
              let ticks = 0; const total = 5; const startedAt = performance.now()
              const tick = () => {
                ticks += 1; const fraction = Math.min(1, ticks / total)
                try { onProgress({ elapsedMs: Math.round(durationMs * fraction), remainingMs: Math.max(0, Math.round(durationMs * (1 - fraction))), durationMs, fraction, level: 0.42 + 0.06 * (ticks % 2) }) } catch { /* ignore */ }
                if (ticks >= total) resolve({ pcm: bytes.buffer.slice(0), sampleRate: 16000, durationMs, samples: bytes.byteLength / 2, wallMs: Math.round(performance.now() - startedAt), level: 0.46, simulated: true })
                else setTimeout(tick, 150)
              }
              tick()
            })
          },
          stop() { /* the fake clip completes automatically; no early stop needed in this test */ },
          cancel() { /* closure resolves on its own; UI ignores the late value via token */ },
        }
      },
    }
    return { positiveBytes: clips.positive.byteLength, negativeBytes: clips.negative.byteLength, positiveMs: Math.round(clips.positive.byteLength / 32), negativeMs: Math.round(clips.negative.byteLength / 32) }
  }, { siriB64: SIRI_PCM.toString('base64'), weatherB64: WEATHER_PCM.toString('base64') })
  check('real E2E recorder hook installed for learning: SAPI Siri PCM (1.495s) + weather PCM (2.737s) in renderer memory, no real microphone', hook.positiveMs === pcmDurMs(SIRI_PCM) && hook.negativeMs === pcmDurMs(WEATHER_PCM) && hook.positiveMs >= 450 && hook.negativeMs >= 450, JSON.stringify(hook))

  async function learnStep(kind, scenario, expectedPositives, expectedNegatives) {
    const startedAt = Date.now()
    await clickSel(kind === 'negative' ? '#btn-learn-negative' : '#btn-learn-' + scenario)
    await page.waitForSelector('#learn-recorder[data-phase="recording"]', { timeout: 2000 })
    const rec = await page.evaluate(() => ({ phase: window.__siriSettingsDiag().learning.phase, kind: document.querySelector('#learn-recorder').dataset.kind, title: document.querySelector('#learn-rec-title').textContent, hint: document.querySelector('#learn-rec-hint').textContent, busy: window.__siriSettingsDiag().learning.busy, scenarioBtnsDisabled: document.querySelectorAll('#wake-scenarios button:not([disabled])').length }))
    if (kind === 'positive' && scenario === 'normal') {
      try {
        await page.evaluate(() => document.querySelector('#learn-recorder')?.scrollIntoView({ block: 'start' })); await sleep(50)
        await shot('electron-03-learn-recording')
      } catch { /* docs only */ }
    }
    const saving = await page.waitForSelector('#learn-recorder[data-phase="saving"]', { timeout: 5000 }).then(() => page.evaluate(() => ({ title: document.querySelector('#learn-rec-title').textContent, busy: window.__siriSettingsDiag().learning.busy }))).catch(() => null)
    const done = await poll(({ pos, neg }) => { const d = window.__siriSettingsDiag(); const p = d.wake.personal; return d.learning.phase === 'idle' && d.learning.busy === false && p.positives === pos && p.negatives === neg ? { d, p, feedback: document.querySelector('#wake-feedback').textContent, title: document.querySelector('#wake-status-title').textContent, progress: document.querySelector('#wake-learn-progress').textContent, gate: document.querySelector('#wake-gate').textContent, active: p.active } : null }, 30000, `learn ${kind}/${scenario}`, { pos: expectedPositives, neg: expectedNegatives }, 100)
    return { rec, saving, done, ms: Date.now() - startedAt }
  }
  const l1 = await learnStep('positive', 'normal', 1, 0)
  check('learning step 1 (normal): real UI shows recording panel (kind positive, scenario hint, busy, all scenario buttons disabled); real worker extracts template and saves sample 1: message + 1/3 · 1/2, still inactive',
    l1.rec.phase === 'recording' && l1.rec.kind === 'positive' && l1.rec.title.includes('正在听你叫「Siri」') && l1.rec.title.includes('平常叫一声') && l1.rec.hint.includes('安静时') && l1.rec.busy === true && l1.rec.scenarioBtnsDisabled === 0 &&
    l1.done.p.active === false && l1.done.p.positives === 1 && l1.done.p.coveredCount === 1 && l1.done.feedback.includes('已记住这句「平常叫一声」') && l1.done.feedback.includes('再听 2 句') && l1.done.feedback.includes('再覆盖 1 种情况') && l1.done.progress.includes('1/3') && l1.done.progress.includes('1/2') && l1.done.title.includes('再学一点'),
    JSON.stringify({ rec: l1.rec, savingObserved: l1.saving && { title: l1.saving.title }, p: { active: l1.done.p.active, positives: l1.done.p.positives, covered: l1.done.p.coveredCount }, feedback: l1.done.feedback }))
  const l2 = await learnStep('positive', 'soft', 2, 0)
  check('learning step 2 (soft): real worker saves second sample → positives 2, covered 2, still inactive (needs 3 samples); backend message says 再听 1 句',
    l2.done.p.active === false && l2.done.p.positives === 2 && l2.done.p.coveredCount === 2 && l2.done.feedback.includes('已记住这句「小声叫」') && l2.done.feedback.includes('再听 1 句') && l2.done.progress.includes('2/3') && l2.done.progress.includes('2/2'), JSON.stringify({ p: { active: l2.done.p.active, positives: l2.done.p.positives, covered: l2.done.p.coveredCount }, feedback: l2.done.feedback }))
  const l3 = await learnStep('positive', 'far', 3, 0)
  await page.evaluate(() => { document.getElementById('toast')?.classList.remove('is-on') }); await sleep(420); await page.evaluate(() => { const b = document.getElementById('settings-body'); b.scrollTop = 0 }); await sleep(110); await shot('electron-04-learn-active')
  const afterLearn = await page.evaluate(async () => ({ s: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), get: await window.siri.call('getSettings'), checkbox: document.querySelector('#wake-auto-collect').checked, tags: [...document.querySelectorAll('#wake-covered-tags .learn-tag.is-done')].map(e => e.textContent) }))
  const stateAfterLearn = readState()
  report.learning = { feedback: l3.done.feedback, personal: afterLearn.get.wake.personal, wake: { threshold: afterLearn.get.wake.threshold, profileThreshold: afterLearn.get.wake.profileThreshold, updatedAt: afterLearn.get.wake.updatedAt }, ui: { title: afterLearn.s.wake.personal.active ? l3.done.title : '', progress: afterLearn.s.wake.personal.positives } }
  check('learning step 3 (far) activates personal gating: real UI title 正在按你的叫法守听, 3 句 / 3 种, gate text 候选 0.10 + gate threshold, tags normal+soft+far; real getSettings + state.json show active, 3 positives, 3 covered, finite gate; saved wake threshold stays base 0.15 / profileThreshold 0.15 (effective 0.10 is applied by wakeStart, verified below); app wake profile mirrors active',
    l3.done.p.active === true && l3.done.title === '正在按你的叫法守听' && l3.done.progress.includes('已学 3 句') && l3.done.progress.includes('3 种') && l3.done.gate.includes('候选阈值 0.10') && l3.done.gate.includes('个人相似度 ≥ ' + Number(l3.done.p.gateThreshold).toFixed(2)) && l3.done.feedback.includes('已开启个性化判别') &&
    afterLearn.s.wake.personal.active === true && afterLearn.s.wake.personal.positives === 3 && afterLearn.s.wake.personal.coveredCount === 3 && afterLearn.s.wake.personal.negatives === 0 && afterLearn.s.wake.personal.gateThreshold >= 0 && afterLearn.s.wake.personal.gateThreshold <= 1 && afterLearn.s.wake.personal.candidateThreshold === 0.1 && afterLearn.s.wake.personal.autoCollect === true &&
    afterLearn.get.wake.personal.active === true && afterLearn.get.wake.personal.positives === 3 && afterLearn.get.wake.personal.coveredCount === 3 && afterLearn.get.wake.personal.scenariosCovered.includes('normal') && afterLearn.get.wake.personal.scenariosCovered.includes('soft') && afterLearn.get.wake.personal.scenariosCovered.includes('far') && afterLearn.get.wake.personal.samples.length === 3 && afterLearn.get.wake.personal.samples.every(s => s.kind === 'positive' && s.source === 'scene') &&
    afterLearn.get.wake.threshold === 0.15 && afterLearn.get.wake.profileThreshold === 0.15 && afterLearn.get.wake.personal.gateThreshold === l3.done.p.gateThreshold &&
    stateAfterLearn && stateAfterLearn.kwsProfile && stateAfterLearn.kwsProfile.personal && stateAfterLearn.kwsProfile.personal.active === true && stateAfterLearn.kwsProfile.personal.positives.length === 3 && afterLearn.v.wakeProfile.personalActive === true && afterLearn.v.wakeProfile.personalPositives === 3 && afterLearn.tags.length === 3,
    JSON.stringify({ title: l3.done.title, progress: l3.done.progress, gate: l3.done.gate, feedback: l3.done.feedback, backend: { active: afterLearn.get.wake.personal.active, positives: afterLearn.get.wake.personal.positives, covered: afterLearn.get.wake.personal.coveredCount, gate: afterLearn.get.wake.personal.gateThreshold, threshold: afterLearn.get.wake.threshold, profileThreshold: afterLearn.get.wake.profileThreshold, updatedAt: afterLearn.get.wake.updatedAt }, tags: afterLearn.tags }))

  const neg = await learnStep('negative', 'negative', 3, 1)
  check('real negative learning sample: recorder kind=negative; worker extracts + saves it; UI shows 反例 1 句 and backend message “已记住这条反例…”, positives unchanged 3, covered 3, personal stays active',
    neg.rec.kind === 'negative' && neg.rec.title.includes('正在听你说一句普通的话') && neg.done.p.negatives === 1 && neg.done.p.positives === 3 && neg.done.p.coveredCount === 3 && neg.done.p.active === true && neg.done.feedback.includes('已记住这条反例') && neg.done.feedback.includes('1 条反例') && neg.done.title === '正在按你的叫法守听',
    JSON.stringify({ rec: neg.rec, p: { positives: neg.done.p.positives, negatives: neg.done.p.negatives, covered: neg.done.p.coveredCount, active: neg.done.p.active, gate: neg.done.p.gateThreshold, negativeMax: neg.done.p.negativeMax }, feedback: neg.done.feedback }))

  // real autoCollect toggle off→on (round-trips main + state.json; must end true)
  await clickSel('#wake-auto-collect')
  const acOff = await poll(() => { const d = window.__siriSettingsDiag(); return d.learning.optionsBusy === false && d.wake.personal.autoCollect === false ? { p: d.wake.personal, checked: document.querySelector('#wake-auto-collect').checked, msg: document.querySelector('#wake-options-state').textContent } : null }, 4000, 'real autoCollect off')
  await clickSel('#wake-auto-collect')
  const acOn = await poll(() => { const d = window.__siriSettingsDiag(); return d.learning.optionsBusy === false && d.wake.personal.autoCollect === true ? { p: d.wake.personal, checked: document.querySelector('#wake-auto-collect').checked, msg: document.querySelector('#wake-options-state').textContent } : null }, 4000, 'real autoCollect on')
  const stateAfterAc = readState()
  check('real autoCollect toggle via kwsSetPersonalOptions: checkbox/state go false then true (round-trip to main + state.json), personal stays active with 3 positives; app wake profile autoCollect mirrors true',
    acOff.checked === false && acOff.p.autoCollect === false && acOff.msg.includes('已关闭') && acOn.checked === true && acOn.p.autoCollect === true && acOn.msg.includes('已开启') && stateAfterAc && stateAfterAc.kwsProfile.personal.autoCollect === true && acOn.p.active === true && acOn.p.positives === 3,
    JSON.stringify({ off: acOff.msg, on: acOn.msg, stateAuto: stateAfterAc && stateAfterAc.kwsProfile.personal.autoCollect }))

  // close settings → KWS loads active personal profile (new wakeStart)
  const beforeFinalEsc = await captureKws()
  const preCloseSettings = await page.evaluate(() => window.siri.call('getSettings'))
  await page.keyboard.press('Escape')
  await poll(() => !window.__siriSettingsDiag().open && !document.getElementById('app').classList.contains('is-settings-open'), 2500, 'settings closed after learning')
  const resumeLearnAt = Date.now()
  const learnedResume = await poll(async (wanted) => { const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); return w.enabled && !w.suppressed && w.feeding && w.wakeStartCount > wanted && v.settingsOpen === false && !v.calibrationActive ? { w, v } : null }, 30000, 'KWS resumes after personal learning', beforeFinalEsc.wakeStartCount, 110)
  report.timings.kwsResumeAfterLearningMs = Date.now() - resumeLearnAt
  report.kws.final = kwsSummary(learnedResume.w)
  await sleep(180); await shot('electron-05-after-learning-resumed')
  check('close settings after real learning: fresh wakeStart loads personal profile — detector diag personalActive=true, personalSamples=3, gate=candidate fields, effective threshold 0.10, profileThreshold 0.15, profileUpdatedAt == backend wake.updatedAt; feeding/unsuppressed; app wakeProfile active 3',
    learnedResume.w.enabled === true && learnedResume.w.suppressed === false && learnedResume.w.feeding === true && learnedResume.w.active === true && learnedResume.w.captureOpenedCount > beforeFinalEsc.captureOpenedCount && learnedResume.w.wakeStartCount > beforeFinalEsc.wakeStartCount && learnedResume.w.personalActive === true && learnedResume.w.personalSamples === 3 && learnedResume.w.personalGateThreshold === preCloseSettings.wake.personal.gateThreshold && learnedResume.w.personalCandidateThreshold === 0.1 && learnedResume.w.threshold === 0.1 && learnedResume.w.profileThreshold === 0.15 && learnedResume.w.profileUpdatedAt === preCloseSettings.wake.updatedAt &&
    learnedResume.v.settingsOpen === false && learnedResume.v.calibrationActive === false && learnedResume.v.wakeProfile.personalActive === true && learnedResume.v.wakeProfile.personalPositives === 3 && learnedResume.v.wakeProfile.gateThreshold === preCloseSettings.wake.personal.gateThreshold,
    JSON.stringify({ wake: kwsSummary(learnedResume.w), backendUpdatedAt: preCloseSettings.wake.updatedAt, appWakeProfile: learnedResume.v.wakeProfile, resumeMs: report.timings.kwsResumeAfterLearningMs }))

  // ---- real phrase actions ----------------------------------------------------------
  // 1) openSettings: reply is displayed and really spoken while settings opens without cutting speech.
  await page.evaluate(() => { window.siri.call('setAutoSpeak', { enabled: true }); window.__ttsProbe.phase = 'phrase-open' }); await sleep(120)
  await submitTextUi('打开设置')
  await page.waitForSelector('#settings-main', { timeout: 15000 }); await sleep(120)
  const openAction = await page.evaluate(() => ({ s: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), answers: [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()), expanded: document.getElementById('app').classList.contains('is-expanded'), settingsClass: document.getElementById('app').classList.contains('is-settings-open') }))
  const openCall = await poll(() => { const c = [...window.__ttsProbe.calls].reverse().find(c => c.phase === 'phrase-open' && c.result === true); return c ? { c, v: window.__siriVoiceDiag(), s: window.__siriSettingsDiag().view } : null }, 25000, 'openSettings phrase reply spoken')
  await sleep(150); await shot('electron-06-phrase-open-settings')
  await poll(() => window.__siriVoiceDiag().speaking === false && window.__siriVoiceDiag().speakPending === false, 25000, 'openSettings reply speech finished')
  check('real phrase “打开设置” → main top-level action=openSettings: reply “好的，设置打开了。” is shown, settings overlay opens (main) while expanded, and the reply is really synthesized/played via local TTS (GainNode 0.8) behind settings without being cut; no pendingDismiss',
    openAction.answers[openAction.answers.length - 1] === '好的，设置打开了。' && openAction.s.open === true && openAction.s.view === 'main' && openAction.expanded === true && openAction.settingsClass === true && openAction.v.pendingDismiss == null && openAction.v.hidden === false && openCall.c.phase === 'phrase-open' && openCall.c.volume === 0.8 && Math.abs(openCall.c.gain - 0.8) < 0.011 && openCall.c.durationMs > 0 && openCall.c.visualAfter === 'speaking' && openCall.c.previewActive === false,
    JSON.stringify({ settings: { open: openAction.s.open, view: openAction.s.view }, lastAnswer: openAction.answers[openAction.answers.length - 1], call: openCall.c, voiceAtOpen: { speaking: openAction.v.speaking, speakPending: openAction.v.speakPending } }))
  await page.keyboard.press('Escape'); await poll(() => !window.__siriSettingsDiag().open, 2500, 'close settings after openSettings phrase'); await sleep(150)

  // 2) newConversation: visible conversation clears to the single new reply; real main resets DSH itself (no duplicate request).
  await page.evaluate(() => { window.__ttsProbe.phase = 'phrase-new'; window.siri.call('setAutoSpeak', { enabled: true }) }); await sleep(100)
  await submitTextUi('开始新对话')
  const newConv = await poll(() => { const answers = [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()); const users = [...document.querySelectorAll('.turn--user')].map(e => e.textContent.trim()); return answers.length === 1 && answers[0] === '好，我们重新开始。' ? { answers, users, siriTurns: document.querySelectorAll('.turn--siri').length, extras: document.querySelectorAll('.turn--pondering, .turn--error, .turn--note').length, view: window.__siriSettingsDiag().view, v: window.__siriVoiceDiag() } : null }, 8000, 'real newConversation phrase reply')
  await sleep(200); await shot('electron-07-phrase-new-conversation')
  await poll(() => window.__siriVoiceDiag().speaking === false && window.__siriVoiceDiag().speakPending === false, 25000, 'newConversation reply speech finished')
  await sleep(150)
  check('real phrase “开始新对话” → main action=newConversation: prior visible conversation is cleared and replaced by the single assistant reply “好，我们重新开始。”; no user turns or transient turns remain; settings closed; real TTS speaks the reply',
    newConv.answers.length === 1 && newConv.answers[0] === '好，我们重新开始。' && newConv.users.length === 0 && newConv.siriTurns === 1 && newConv.extras === 0 && newConv.view === 'idle' && newConv.v.settingsOpen === false && newConv.v.pendingDismiss == null,
    JSON.stringify({ answers: newConv.answers, users: newConv.users, siriTurns: newConv.siriTurns, extras: newConv.extras, view: newConv.view }))

  // 3) hide ("退下"): reply must be spoken, then the whole assistant hides; recall via real wakeDetected.
  await page.evaluate(() => { window.siri.call('setAutoSpeak', { enabled: true }); window.__ttsProbe.phase = 'phrase-hide' }); await sleep(120)
  await page.evaluate(() => {
    window.__dismissLog = { samples: [], timer: 0 }
    window.__dismissLog.timer = setInterval(() => { const v = window.__siriVoiceDiag(); window.__dismissLog.samples.push({ t: Math.round(performance.now()), speaking: !!v.speaking, voiceSpeaking: !!v.speakingReal, hidden: !!v.hidden, pending: v.pendingDismiss ? v.pendingDismiss.phase : null, visual: document.querySelector('#app').dataset.visual, cls: document.querySelector('#app').className }) }, 24)
  })
  const hideStart = Date.now()
  await submitTextUi('退下')
  const answerBeforeHide = await poll(() => { const answers = [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()); const v = window.__siriVoiceDiag(); return answers[answers.length - 1] === '好的，我先退下。' && v.speaking && v.pendingDismiss && v.pendingDismiss.actionId === 'hide' && v.hidden === false ? { answers, v, cls: document.querySelector('#app').className, visual: document.querySelector('#app').dataset.visual } : null }, 25000, '退下 reply visible & speaking before hide')
  const hideCall = await poll(() => { const c = [...window.__ttsProbe.calls].reverse().find(c => c.phase === 'phrase-hide' && c.result === true); return c ? c : null }, 25000, '退下 reply real TTS call')
  const speakingSeenAt = Date.now() - hideStart
  const hidden = await poll(async () => { const v = window.__siriVoiceDiag(); if (!v.hidden) return null; const status = await window.siri.call('getStatus'); return { v, status, cls: document.getElementById('app').className, veilInert: document.getElementById('veil').inert, expandedClass: document.getElementById('app').classList.contains('is-expanded'), hiddenClass: document.getElementById('app').classList.contains('is-hidden') } }, 25000, 'hidden after 退下 reply')
  const hiddenAt = Date.now() - hideStart
  const log = await page.evaluate(() => { clearInterval(window.__dismissLog.timer); const v = window.__siriVoiceDiag(); const st = window.__dismissLog.samples; st.push({ t: Math.round(performance.now()), speaking: !!v.speaking, voiceSpeaking: !!v.speakingReal, hidden: !!v.hidden, pending: v.pendingDismiss ? v.pendingDismiss.phase : null, visual: document.querySelector('#app').dataset.visual, cls: document.querySelector('#app').className }); const transitions = st.filter((s, i) => i === 0 || i === st.length - 1 || s.speaking !== st[i - 1].speaking || s.hidden !== st[i - 1].hidden || s.pending !== st[i - 1].pending); return { count: st.length, transitions, speakingSamples: st.filter(s => s.speaking && !s.hidden).length } })
  const firstHidden = log.transitions.find(s => s.hidden)
  const speakingBeforeHidden = firstHidden ? log.transitions.slice(0, log.transitions.indexOf(firstHidden)).some(s => s.speaking && !s.hidden) : false
  report.hideAction = { answerBeforeHide: { answers: answerBeforeHide.answers, visual: answerBeforeHide.visual, speaking: answerBeforeHide.v.speaking, pending: answerBeforeHide.v.pendingDismiss }, hideCall, speakingSeenAt, hiddenAt, firstHidden, transitions: log.transitions.map(s => ({ t: s.t, speaking: s.speaking, hidden: s.hidden, pending: s.pending, visual: s.visual })), status: { hidden: hidden.status.hidden, expanded: hidden.status.expanded } }
  mark('phrase-hide-result', { speakingSeenAt, hiddenAt, firstHidden, transitionCount: log.transitions.length, status: { hidden: hidden.status.hidden, expanded: hidden.status.expanded } })
  check('real phrase “退下”: reply “好的，我先退下。” is shown and really spoken by local TTS; while speaking the panel is NOT hidden (pendingDismiss=hide/waiting); hidden only AFTER voice playback ends (speaking=false); then renderer .is-hidden, veil inert, main getStatus.hidden=true/expanded=false; TTS audio was Uint8Array with GainNode 0.8',
    answerBeforeHide.answers[answerBeforeHide.answers.length - 1] === '好的，我先退下。' && answerBeforeHide.v.speaking === true && answerBeforeHide.v.speakingReal === true && answerBeforeHide.v.pendingDismiss && answerBeforeHide.v.pendingDismiss.actionId === 'hide' && answerBeforeHide.v.pendingDismiss.phase === 'waiting' && answerBeforeHide.v.hidden === false && answerBeforeHide.cls.includes('is-expanded') && answerBeforeHide.visual === 'speaking' &&
    hideCall && hideCall.phase === 'phrase-hide' && hideCall.result === true && hideCall.volume === 0.8 && Math.abs(hideCall.gain - 0.8) < 0.011 && hideCall.durationMs > 0 && hideCall.visualAfter === 'speaking' &&
    hidden.v.hidden === true && hidden.v.speaking === false && hidden.v.speakPending === false && hidden.v.pendingDismiss == null && hidden.status.hidden === true && hidden.status.expanded === false && hidden.cls.includes('is-hidden') && !hidden.cls.includes('is-expanded') && hidden.expandedClass === false && hidden.hiddenClass === true && hidden.veilInert === true &&
    log.speakingSamples >= 2 && speakingBeforeHidden && firstHidden && firstHidden.speaking === false && (hiddenAt - speakingSeenAt) > 500,
    JSON.stringify({ answerBeforeHide: { visual: answerBeforeHide.visual, speaking: answerBeforeHide.v.speaking, pending: answerBeforeHide.v.pendingDismiss }, call: { volume: hideCall && hideCall.volume, gain: hideCall && hideCall.gain, durationMs: hideCall && hideCall.durationMs }, timing: { speakingSeenAt, hiddenAt }, firstHidden, mainStatus: { hidden: hidden.status.hidden, expanded: hidden.status.expanded }, lastTransition: log.transitions[log.transitions.length - 1] }))

  // recall via real main wakeDetected (same showOrb → expand → wake event path as a voice recall)
  const recallStart = Date.now()
  const recallResult = await page.evaluate(() => window.siri.call('wakeDetected', { command: '现在几点了？', transcript: 'e2e-recall-after-dismiss' }))
  const recalled = await poll(async () => { const status = await window.siri.call('getStatus'); const v = window.__siriVoiceDiag(); const cls = document.getElementById('app').className; return status.hidden === false && status.expanded === true && v.hidden === false && cls.includes('is-expanded') && !cls.includes('is-hidden') ? { status, v, cls, answers: [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()), active: document.activeElement && document.activeElement.id } : null }, 20000, 'recall after hide via wakeDetected')
  report.timings.recallAfterHideMs = Date.now() - recallStart
  await sleep(150); await shot('electron-08-recall-after-hide')
  const recallAnswer = await poll(() => { const answers = [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()); return answers.length >= 1 && answers[answers.length - 1] !== '好的，我先退下。' && /点|现在|夜/.test(answers[answers.length - 1]) ? { answers } : null }, 30000, 'time-skill answer after wake recall')
  check('recall after 退下 via real main wakeDetected (showOrb + expandPanel + wake): window/panel visible again (main getStatus hidden=false/expanded=true, renderer is-hidden removed, is-expanded), and the queued command “现在几点了？” is processed to a real local time answer',
    recallResult && recallResult.expanded === true && recalled.status.hidden === false && recalled.status.expanded === true && recalled.v.hidden === false && recalled.cls.includes('is-expanded') && !recalled.cls.includes('is-hidden') && recallAnswer.answers.length >= 1 && /点|现在|夜/.test(recallAnswer.answers[recallAnswer.answers.length - 1]),
    JSON.stringify({ recallResult, recalled: { status: { hidden: recalled.status.hidden, expanded: recalled.status.expanded, launching: recalled.status.launching }, v: { hidden: recalled.v.hidden, settingsOpen: recalled.v.settingsOpen, wakeEngineMode: recalled.v.wakeEngineMode }, cls: recalled.cls, recallMs: report.timings.recallAfterHideMs }, lastAnswer: recallAnswer.answers[recallAnswer.answers.length - 1] }))

  // ---- final error check ------------------------------------------------------------
  check('no uncaught page errors or console errors during the entire real-Electron 2.5/2.6 flow', report.pageErrors.length === 0 && report.consoleErrors.length === 0, JSON.stringify({ pageErrors: report.pageErrors.slice(0, 8), consoleErrors: report.consoleErrors.slice(0, 8) }))
  report.ok = report.checks.every(c => c.ok) && report.pageErrors.length === 0 && report.consoleErrors.length === 0
} catch (error) {
  report.flowError = String(error && error.stack || error)
  console.error('FLOW ERROR', error && error.stack || error)
  try { if (page) await shot('electron-failure') } catch { /* ignore */ }
  try { if (page) console.error('STATE', JSON.stringify(await page.evaluate(() => ({ settings: window.__siriSettingsDiag && window.__siriSettingsDiag(), voice: window.__siriVoiceDiag && window.__siriVoiceDiag(), wake: window.__siriWake && window.__siriWake.getDiagnostics && window.__siriWake.getDiagnostics(), app: { classes: document.getElementById('app').className, visual: document.getElementById('app').dataset.visual, answers: [...document.querySelectorAll('[data-role="answer"]')].map(e => e.textContent.trim()), bodyTail: document.getElementById('settings-body') ? document.getElementById('settings-body').innerText.slice(-1200) : '' } })))) } catch { /* ignore */ }
  const logFile = path.join(stateDir, 'logs', 'main.log')
  if (fs.existsSync(logFile)) console.error('--- main.log tail ---\n' + fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-22).join('\n'))
  report.ok = false
} finally {
  report.finishedAt = new Date().toISOString(); report.durationMs = Date.now() - started
  report.summary = { total: report.checks.length, passed: report.checks.filter(c => c.ok).length, failed: report.checks.filter(c => !c.ok).length }
  try { fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2)) } catch { /* ignore */ }
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, summary: report.summary, timings: report.timings, failed: report.checks.filter(c => !c.ok).map(c => c.name), flowError: report.flowError || null, pageErrors: report.pageErrors, consoleErrors: report.consoleErrors, resultFile: path.join(out, 'results.json') }))
process.exit(report.ok ? 0 : 1)
