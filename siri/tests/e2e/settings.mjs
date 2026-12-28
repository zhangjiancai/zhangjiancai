/**
 * Siri 2.4 settings E2E — real Electron + real main/services, isolated state.
 *
 * Covers the renderer end-to-end without a real microphone or human:
 *   1. gear opens the settings overlay; getSettings loads 14 Edge + enumerated local voices;
 *   2. while settings is open the real KWS detector stops feeding; it resumes with a
 *      fresh wakeStart when settings closes, using the saved profile;
 *   3. TTS draft (auto→local, Zira→Huihui, rate/pitch/volume) → real ttsPreview audio
 *      through VoiceIO GainNode → save → getSettings + state.json readback;
 *   4. ordinary narration after closing settings uses the saved local voice/volume;
 *   5. a real main→renderer `{kind:'openSettings'}` event opens settings;
 *   6. the full calibration wizard drives the REAL kwsCalibrate backend using an
 *      injected recorder that returns fixture PCM (5×Siri + 3 ordinary sentences),
 *      then verifies the applied profile, refreshed wake card, and that closing
 *      settings leads to a fresh wakeStart carrying the new profile's updatedAt.
 *
 * Run: node tests/e2e/settings.mjs   (optional SIRI_E2E_TAG isolates .tmp folders).
 * The production Siri state/userData are never touched (SIRI_STATE_DIR + fresh
 * --user-data-dir; only node_modules Electron, never the packaged app).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
import { extractPcm16 } from '../../src/voice/wav.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const rawTag = process.env.SIRI_E2E_TAG ? `-${String(process.env.SIRI_E2E_TAG).replace(/[^a-zA-Z0-9_-]/g, '_')}` : ''
const out = path.join(ROOT, '.tmp', `settings-e2e${rawTag}`)
const stateDir = path.join(ROOT, '.tmp', `settings-e2e-state${rawTag}`)
const userDataDir = path.join(ROOT, '.tmp', `settings-e2e-userdata${rawTag}`)
for (const dir of [out, stateDir, userDataDir]) fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
const silence = (ms) => Buffer.alloc(Math.round((16000 * ms) / 1000) * 2)
function pcm16k(relative) {
  const ex = extractPcm16(fs.readFileSync(path.join(ROOT, relative)))
  if (ex.sampleRate === 16000) return ex.pcm
  const input = ex.pcm
  const inN = input.length / 2
  const outN = Math.round((inN * 16000) / ex.sampleRate)
  const result = Buffer.alloc(outN * 2)
  const ratio = ex.sampleRate / 16000
  for (let i = 0; i < outN; i++) {
    const pos = i * ratio
    const i0 = Math.min(inN - 1, Math.floor(pos))
    const i1 = Math.min(inN - 1, i0 + 1)
    const f = pos - i0
    const a = input.readInt16LE(i0 * 2)
    const b = input.readInt16LE(i1 * 2)
    result.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(a + (b - a) * f))), i * 2)
  }
  return result
}
// Same synthetic "user" as tests/settings/kws-calibrate.test.mjs (backend test):
// five spoken "Siri." repetitions, then three ordinary sentences.
const siri = pcm16k('tests/wake/fixtures/siri-hi-sapi.wav')
const POSITIVE = Buffer.concat([silence(500), siri, silence(1000), siri, silence(1000), siri, silence(1000), siri, silence(1000), siri, silence(500)])
const NEGATIVE = Buffer.concat([
  silence(400), pcm16k('tests/fixtures/fake-ask-capital.wav'), silence(800),
  pcm16k('tests/voice/fixtures/zh-weather-sapi.wav'), silence(800),
  pcm16k('tests/voice/fixtures/en-hello-sapi.wav'), silence(400),
])
const pcmDurMs = (buf) => Math.round(buf.length / 2 / 16000 * 1000)

const report = {
  ok: false, startedAt: new Date().toISOString(), mode: 'real-electron + real main/services + real kwsCalibrate',
  paths: { out, stateDir, userDataDir, stateFile: path.join(stateDir, 'state.json') },
  pcm: { positiveMs: pcmDurMs(POSITIVE), negativeMs: pcmDurMs(NEGATIVE), positiveBytes: POSITIVE.length, negativeBytes: NEGATIVE.length },
  checks: [], assertions: {}, timings: {}, pageErrors: [], consoleErrors: [], shots: [], steps: [],
}
let app = null
let page = null
const started = Date.now()
const mark = (name, extra = {}) => { const step = { name, atMs: Date.now() - started, ...extra }; report.steps.push(step); console.log('STEP', name, JSON.stringify(extra)) }
function check(name, ok, detail = '') {
  const entry = { name, ok: !!ok, detail: String(detail || '') }
  report.checks.push(entry)
  report.assertions[name] = !!ok
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}
async function poll(predicate, timeout, label, arg, interval = 70) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try { const value = await page.evaluate(predicate, arg); if (value) return value } catch (error) { lastError = error }
    await sleep(interval)
  }
  throw new Error(`Timed out after ${timeout}ms waiting for ${label}${lastError ? ': ' + lastError.message : ''}`)
}
const scalar = (t) => t ? { mode: t.mode, edgeVoice: t.edgeVoice, localVoice: t.localVoice, rate: t.rate, pitchHz: t.pitchHz, volume: t.volume } : null
const same = (a, b) => JSON.stringify(scalar(a)) === JSON.stringify(scalar(b))
const readDiag = () => page.evaluate(() => ({
  settings: window.__siriSettingsDiag ? window.__siriSettingsDiag() : null,
  voice: window.__siriVoiceDiag ? window.__siriVoiceDiag() : null,
  wake: window.__siriWake && window.__siriWake.getDiagnostics ? window.__siriWake.getDiagnostics() : null,
}))
const readState = () => { try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'state.json'), 'utf8')) } catch { return null } }
async function shot(name) {
  const file = path.join(out, name + '.png')
  try { await page.screenshot({ path: file, omitBackground: true }); report.shots.push(file) } catch { /* screenshot is documentation only */ }
  return file
}
async function setRange(sel, value) {
  await page.evaluate(({ sel, value }) => {
    const el = document.querySelector(sel)
    if (!el) throw new Error('missing range ' + sel)
    el.value = String(value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, { sel, value })
}
const kwsSummary = (w) => w ? {
  engine: w.engine, state: w.state, enabled: w.enabled, suppressed: w.suppressed, feeding: w.feeding, holding: w.holding,
  wakeStartCount: w.wakeStartCount, wakeFeedCount: w.wakeFeedCount, framesSeen: w.framesSeen,
  threshold: w.threshold, keywordsCount: w.keywordsCount, variantSet: w.variantSet || '', profileUpdatedAt: w.profileUpdatedAt || '',
} : null
const captureKws = async () => page.evaluate(() => window.__siriWake && window.__siriWake.getDiagnostics ? window.__siriWake.getDiagnostics() : null)

try {
  app = await electron.launch({
    executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: [
      '--mute-audio', '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.join(ROOT, 'tests', 'wake', 'fixtures', 'silence-3s.wav')}`,
      `--user-data-dir=${userDataDir}`, ROOT,
    ],
    cwd: ROOT,
    env: {
      ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_MOTION_PRESET: 'normal',
      SIRI_WAKE_ENABLED: '1', SIRI_AUTO_HIDE_ENABLED: '0',
      SIRI_FLIGHT_MS: '900', SIRI_FLIGHT_DELAY_MS: '100',
    },
    timeout: 30000,
  })
  page = await app.firstWindow({ timeout: 20000 })
  await page.waitForURL(/index\.html/, { timeout: 15000 })
  await page.waitForSelector('#orb-stage', { timeout: 15000 })
  page.on('pageerror', error => report.pageErrors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') report.consoleErrors.push(msg.text()) })
  mark('window-loaded')

  await poll(() => !!(window.siri && window.__siriVoiceDiag && window.__siriSettingsDiag && window.SiriVoice), 15000, 'renderer diagnostics ready')
  const landed = await poll(async () => {
    const st = await window.siri.call('getStatus')
    return st && st.launching === false ? st : null
  }, 30000, 'launch landed')
  mark('launch-landed', { expanded: landed.expanded, hidden: landed.hidden, version: landed.version })

  // Baseline: real acoustic KWS is active and feeding fake-silence frames.
  const baseline = await poll(async () => {
    const w = window.__siriWake && window.__siriWake.getDiagnostics ? window.__siriWake.getDiagnostics() : null
    const v = window.__siriVoiceDiag ? window.__siriVoiceDiag() : null
    return w && v && v.wakeEngineMode === 'kws' && w.engine === 'sherpa-onnx-kws' && w.enabled && !w.suppressed && w.feeding && w.framesSeen > 0 && w.wakeStartCount > 0 ? { w, v } : null
  }, 30000, 'KWS baseline feeding', undefined, 120)
  mark('kws-baseline', { wake: kwsSummary(baseline.w) })
  check('baseline: real KWS detector is enabled, unsuppressed and feeding; default threshold 0.15 / 18 keywords / base',
    baseline.w.enabled === true && baseline.w.suppressed === false && baseline.w.feeding === true && baseline.w.wakeFeedCount > 0 && baseline.w.threshold === 0.15 && baseline.w.keywordsCount === 18 && baseline.w.variantSet === 'base' && baseline.v.ttsMode === 'auto' && baseline.v.ttsVolume === 1,
    JSON.stringify({ wake: kwsSummary(baseline.w), ttsMode: baseline.v.ttsMode, ttsVolume: baseline.v.ttsVolume }))

  // Test-only instrumentation of the real VoiceIO prototype: records the volume/gain/
  // decoded duration for preview and ordinary narration without changing behavior.
  const probeReady = await page.evaluate(() => {
    window.__ttsProbe = { phase: 'setup', calls: [] }
    const proto = window.SiriVoice && window.SiriVoice.VoiceIO && window.SiriVoice.VoiceIO.prototype
    if (!proto || typeof proto.playAudio !== 'function') return false
    if (!proto.__settingsOrigPlayAudio) proto.__settingsOrigPlayAudio = proto.playAudio
    proto.playAudio = async function (bytes, opts = {}) {
      const rec = {
        phase: window.__ttsProbe.phase, volume: opts && opts.volume,
        byteLength: bytes && (bytes.byteLength || bytes.length) || 0,
        isView: typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(bytes), tag: bytes && bytes.constructor && bytes.constructor.name, at: Date.now(),
      }
      window.__ttsProbe.calls.push(rec)
      try {
        const result = await proto.__settingsOrigPlayAudio.call(this, bytes, opts)
        rec.result = result
        rec.gain = this.play && this.play.gainNode ? this.play.gainNode.gain.value : null
        rec.durationMs = this.play ? this.play.durationMs : 0
        rec.visualAfter = document.querySelector('#app') ? document.querySelector('#app').dataset.visual : ''
        rec.previewActive = window.__siriSettingsDiag ? !!window.__siriSettingsDiag().preview.active : null
        return result
      } catch (error) {
        rec.error = String(error && error.message || error)
        throw error
      }
    }
    return true
  })
  check('instrumentation: VoiceIO.playAudio prototype wrapper installed for preview + normal narration evidence', probeReady === true)
  if (!probeReady) throw new Error('VoiceIO.playAudio instrumentation failed')

  // Expand the veil via the real main IPC (no wake event, so no listening capture).
  const expandRes = await page.evaluate(() => window.siri.call('expand', { reason: 'settings-e2e' }))
  await poll(() => document.querySelector('#app').classList.contains('is-expanded') && innerWidth === 520 && innerHeight === 700, 6000, 'veil expanded 520x700')
  await sleep(1000)
  mark('veil-expanded', { expandRes, inner: await page.evaluate(() => [innerWidth, innerHeight]) })

  const tSettingsStart = Date.now()
  const baselineSettings = await page.evaluate(() => window.siri.call('getSettings'))
  report.timings.getSettingsBaselineMs = Date.now() - tSettingsStart
  report.baselineSettings = {
    version: baselineSettings.version,
    tts: scalar(baselineSettings.tts), wake: { threshold: baselineSettings.wake.threshold, rounds: baselineSettings.wake.rounds, variantSet: baselineSettings.wake.variantSet, updatedAt: baselineSettings.wake.updatedAt },
    edgeVoices: (baselineSettings.tts.voices.edge || []).length, localVoices: (baselineSettings.tts.voices.local || []).map(v => v.id),
    wakeState: baselineSettings.wake.state, wakeReady: baselineSettings.wake.ready,
  }
  check('getSettings baseline: 14 Edge voices, real enumerated local voices incl. Huihui/Zira/David, default auto/Xiaoxiao, uncalibrated wake (rounds 0)',
    (baselineSettings.tts.voices.edge || []).length === 14 && ['Microsoft Huihui Desktop', 'Microsoft Zira Desktop', 'Microsoft David Desktop'].every(id => report.baselineSettings.localVoices.includes(id)) && same(baselineSettings.tts, { mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 0.93, pitchHz: 0, volume: 1 }) &&
    baselineSettings.wake.rounds === 0 && baselineSettings.wake.threshold === 0.15 && baselineSettings.wake.variantSet === 'base' && baselineSettings.wake.ready === true,
    JSON.stringify(report.baselineSettings))

  // ---- 1. Open settings via the gear button -----------------------------------------
  const gearClickAt = Date.now()
  await page.click('#btn-settings')
  await page.waitForSelector('#settings-main', { timeout: 20000 })
  report.timings.openFromGearMs = Date.now() - gearClickAt
  await sleep(180)
  const opened = await readDiag()
  const openedDom = await page.evaluate(() => ({
    viewSections: [...document.querySelectorAll('#settings-main > .settings-section')].map(s => s.dataset.section),
    threshold: document.querySelector('#wake-threshold').textContent, keywords: document.querySelector('#wake-keywords-count').textContent, rounds: document.querySelector('#wake-rounds').textContent,
    calBtn: document.querySelector('#btn-calibrate').textContent.trim(), engine: document.querySelector('#wake-engine').textContent, engineState: document.querySelector('#wake-engine-state').textContent,
    ttsMode: document.querySelector('#tts-mode').value, ttsVoice: document.querySelector('#tts-voice').value, edgeOptions: document.querySelectorAll('#tts-voice option').length,
    rate: Number(document.querySelector('#tts-rate').value), pitch: Number(document.querySelector('#tts-pitch').value), volume: Number(document.querySelector('#tts-volume').value),
    dirtyHidden: document.querySelector('#tts-dirty').hidden, appClass: document.getElementById('app').classList.contains('is-settings-open'),
    active: document.activeElement && document.activeElement.id,
    panel: (() => { const r = document.getElementById('settings-panel').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })(),
    bodySW: document.getElementById('settings-body').scrollWidth, bodyCW: document.getElementById('settings-body').clientWidth,
  }))
  await shot('electron-01-settings-main')
  mark('settings-opened-gear', { ms: report.timings.openFromGearMs, diag: { view: opened.settings.view, focusInside: opened.settings.focusInside }, dom: openedDom })
  check('gear opens real settings overlay: sections wake+tts, 520×700 panel, uncalibrated card 0.15/18/尚未开始, auto/Xiaoxiao, focus inside, no horizontal overflow',
    expandRes && expandRes.expanded === true && opened.settings.open === true && opened.settings.view === 'main' && openedDom.viewSections.join(',') === 'wake,tts' && openedDom.appClass === true &&
    openedDom.panel.left >= 0 && openedDom.panel.right <= 520.5 && openedDom.panel.top >= 0 && openedDom.panel.bottom <= 700.5 && openedDom.bodySW <= openedDom.bodyCW + 1 &&
    openedDom.threshold === '0.15' && openedDom.keywords === '18 个发音' && openedDom.rounds === '尚未开始' && openedDom.calBtn === '开始校准' && openedDom.engine.includes('本地 KWS') && openedDom.engineState.includes('引擎已就绪') &&
    openedDom.ttsMode === 'auto' && openedDom.ttsVoice === 'zh-CN-XiaoxiaoNeural' && openedDom.edgeOptions === 14 && openedDom.rate === 0.93 && openedDom.pitch === 0 && openedDom.volume === 1 && openedDom.dirtyHidden === true &&
    opened.settings.focusInside === true && opened.voice.settingsOpen === true && opened.voice.calibrationActive === false,
    JSON.stringify({ sections: openedDom.viewSections, threshold: openedDom.threshold, calBtn: openedDom.calBtn, tts: [openedDom.ttsMode, openedDom.ttsVoice], active: openedDom.active, panel: openedDom.panel }))

  // ---- 2. Real KWS pauses while the overlay is open --------------------------------
  const paused = await poll(async () => {
    const w = window.__siriWake.getDiagnostics(); const s = window.__siriSettingsDiag(); const v = window.__siriVoiceDiag()
    return w.suppressed === true && w.feeding === false && s.open === true && v.settingsOpen === true ? w : null
  }, 5000, 'KWS suppressed while settings is open')
  await sleep(180)
  const pausedA = await captureKws()
  await sleep(450)
  const pausedB = await captureKws()
  report.timings.kwsPaused = kwsSummary(pausedA)
  check('opening settings pauses the real KWS: suppressed=true, feeding=false, holding, wakeFeedCount frozen over 450ms while frames may still arrive',
    pausedA.enabled === true && pausedA.suppressed === true && pausedA.feeding === false && pausedA.holding === true && pausedB.suppressed === true && pausedB.feeding === false && pausedA.wakeFeedCount === pausedB.wakeFeedCount && pausedA.framesSeen > 0,
    JSON.stringify({ paused: kwsSummary(pausedA), later: { feeding: pausedB.feeding, wakeFeedCount: pausedB.wakeFeedCount, framesSeen: pausedB.framesSeen } }))

  // ---- 3. TTS draft: sliders, switch to local, switch local voice ----------------------
  await setRange('#tts-rate', 1.08)
  await setRange('#tts-pitch', 4)
  await setRange('#tts-volume', 0.80)
  await page.selectOption('#tts-mode', 'local')
  await sleep(100)
  const localOptions = await page.evaluate(() => [...document.querySelectorAll('#tts-voice option')].map(o => ({ v: o.value, t: o.textContent })))
  const hasZira = localOptions.some(o => o.v === 'Microsoft Zira Desktop')
  if (hasZira) { await page.selectOption('#tts-voice', 'Microsoft Zira Desktop'); await sleep(80) }
  await page.selectOption('#tts-voice', 'Microsoft Huihui Desktop')
  await sleep(120)
  const draftState = await page.evaluate(() => ({
    mode: document.querySelector('#tts-mode').value, voice: document.querySelector('#tts-voice').value,
    localOptions: [...document.querySelectorAll('#tts-voice option')].map(o => o.value),
    rateOut: document.querySelector('#tts-rate-value').textContent, pitchOut: document.querySelector('#tts-pitch-value').textContent, volumeOut: document.querySelector('#tts-volume-value').textContent,
    modeHint: document.querySelector('#tts-mode-hint').textContent, pitchDisabled: document.querySelector('#tts-pitch').disabled, pitchHint: document.querySelector('#tts-pitch-hint').textContent, voiceHint: document.querySelector('#tts-voice-hint').textContent,
    dirtyShown: !document.querySelector('#tts-dirty').hidden, d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(),
  }))
  const wantTts = { mode: 'local', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 1.08, pitchHz: 4, volume: 0.8 }
  mark('tts-draft', { tts: scalar(draftState.d.draft), saved: scalar(draftState.d.savedTts), hasZira })
  check('TTS draft in real UI: sliders → 1.08× / +4 Hz / 80%, local mode shows real SAPI voices (Zira switched then Huihui), pitch disabled + hint, mode offline hint, dirty shown, saved still auto',
    draftState.mode === 'local' && draftState.voice === 'Microsoft Huihui Desktop' && draftState.localOptions.includes('Microsoft Huihui Desktop') && (hasZira ? draftState.localOptions.includes('Microsoft Zira Desktop') : true) &&
    draftState.rateOut === '1.08×' && draftState.pitchOut === '+4 Hz' && draftState.volumeOut === '80%' && draftState.modeHint.includes('离线可用') && draftState.pitchDisabled === true && draftState.pitchHint.includes('不支持音调') && (draftState.voiceHint.includes('Microsoft Huihui Desktop') || draftState.voiceHint.includes('慧慧')) &&
    draftState.dirtyShown === true && same(draftState.d.draft, wantTts) && draftState.d.savedTts.mode === 'auto' && draftState.d.savedTts.volume === 1 && draftState.v.ttsMode === 'auto' && draftState.v.ttsVolume === 1,
    JSON.stringify({ tts: scalar(draftState.d.draft), saved: scalar(draftState.d.savedTts), localOptions: draftState.localOptions, voiceHint: draftState.voiceHint, modeHint: draftState.modeHint, outputs: [draftState.rateOut, draftState.pitchOut, draftState.volumeOut], dirty: draftState.dirtyShown }))

  // ---- 4. Real ttsPreview → real audio via VoiceIO playAudio with draft volume ----------
  await page.evaluate(() => { window.__ttsProbe.phase = 'preview' })
  const previewClickAt = Date.now()
  await page.click('#btn-tts-preview')
  const previewState = await poll(async () => {
    const s = window.__siriSettingsDiag(); const calls = window.__ttsProbe.calls.filter(c => c.phase === 'preview')
    const last = calls[calls.length - 1]
    return s.preview && s.preview.active && last && last.result === true ? { s, calls, visual: document.querySelector('#app').dataset.visual } : null
  }, 30000, 'real ttsPreview decoded and playing')
  report.timings.previewStartMs = Date.now() - previewClickAt
  const previewCall = previewState.calls[previewState.calls.length - 1]
  const previewUi = await page.evaluate(() => ({ btn: document.querySelector('#btn-tts-preview').textContent.trim(), pressed: document.querySelector('#btn-tts-preview').getAttribute('aria-pressed'), state: document.querySelector('#tts-preview-state').textContent }))
  await shot('electron-02-tts-preview')
  mark('preview-playing', { call: previewCall, ui: previewUi, diag: previewState.s.preview })
  check('real ttsPreview: one click plays synthesized audio through VoiceIO.playAudio (Uint8Array >1KB, decoded duration>0, starts at visual=speaking), volume 0.8 applied to GainNode; UI says 停止试听; draft not saved (saved auto)',
    previewState.calls.length === 1 && previewCall.result === true && previewCall.byteLength > 1000 && previewCall.isView === true && previewCall.volume === 0.8 && Math.abs(previewCall.gain - 0.8) < 0.011 && previewCall.durationMs > 0 && previewCall.visualAfter === 'speaking' && previewState.visual === 'speaking' &&
    previewUi.btn === '停止试听' && previewUi.pressed === 'true' && previewUi.state.includes('正在试听') && previewState.s.preview.active === true &&
    previewState.s.savedTts.mode === 'auto' && previewState.s.savedTts.volume === 1 && previewState.s.dirty === true && previewState.s.draft.volume === 0.8,
    JSON.stringify({ call: previewCall, ui: previewUi, saved: scalar(previewState.s.savedTts) }))

  const wasStillPlaying = await page.evaluate(() => window.__siriSettingsDiag().preview.active)
  if (wasStillPlaying) await page.click('#btn-tts-preview')
  await poll(() => {
    const s = window.__siriSettingsDiag(); return s.open && s.preview.active === false && s.preview.loading === false && document.querySelector('#app').dataset.visual !== 'speaking'
  }, 4000, 'real preview stopped')
  await sleep(90)
  const previewAfter = await page.evaluate(() => ({ s: window.__siriSettingsDiag(), btn: document.querySelector('#btn-tts-preview').textContent.trim(), pressed: document.querySelector('#btn-tts-preview').getAttribute('aria-pressed'), visual: document.querySelector('#app').dataset.visual }))
  check('preview stop (button if still playing): VoiceIO/visual return idle, UI 试听 again, draft retained dirty, saved remains auto/Xiaoxiao',
    previewAfter.s.open === true && previewAfter.s.preview.active === false && previewAfter.s.preview.loading === false && previewAfter.btn === '试听' && previewAfter.pressed === 'false' && previewAfter.visual !== 'speaking' &&
    previewAfter.s.draft.mode === 'local' && previewAfter.s.draft.volume === 0.8 && previewAfter.s.dirty === true && previewAfter.s.savedTts.mode === 'auto',
    JSON.stringify({ stoppedWithButton: wasStillPlaying, preview: previewAfter.s.preview, btn: previewAfter.btn, visual: previewAfter.visual }))

  // ---- 5. Save → backend readback + state.json --------------------------------------
  await page.click('#btn-tts-save')
  const savedUi = await poll(async () => {
    const s = window.__siriSettingsDiag()
    return s.savedTts && s.savedTts.mode === 'local' && s.dirty === false && s.ttsSaving === false && document.querySelector('#tts-feedback') && document.activeElement && document.activeElement.id === 'btn-tts-save' ? { s, feedback: document.querySelector('#tts-feedback').textContent, fbClass: document.querySelector('#tts-feedback').className, dirtyHidden: document.querySelector('#tts-dirty').hidden, btn: document.querySelector('#btn-tts-save').textContent.trim(), active: document.activeElement && document.activeElement.id } : null
  }, 8000, 'real TTS settings saved')
  await sleep(160)
  const afterSave = await page.evaluate(async () => ({
    d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), readback: await window.siri.call('getSettings'),
  }))
  const savedStateFile = readState()
  await shot('electron-03-tts-saved')
  report.savedTts = { ui: scalar(afterSave.d.savedTts), backend: scalar(afterSave.readback.tts), stateFile: savedStateFile && scalar(savedStateFile.tts), voiceDiag: { mode: afterSave.v.ttsMode, volume: afterSave.v.ttsVolume } }
  mark('tts-saved', { saved: report.savedTts, feedback: savedUi.feedback })
  check('save settings: UI 已保存 + dirty cleared + focus save; settingsUI.savedTts = draft = backend getSettings.tts = state.json tts; app state mirrors local/0.8; 14 Edge voices still populated',
    savedUi.feedback === '已保存' && savedUi.fbClass.includes('is-ok') && savedUi.dirtyHidden === true && savedUi.btn === '保存设置' && savedUi.active === 'btn-tts-save' &&
    same(afterSave.d.savedTts, wantTts) && same(afterSave.d.draft, wantTts) && same(afterSave.readback.tts, wantTts) && !!savedStateFile && same(savedStateFile.tts, wantTts) &&
    savedStateFile.tts.edgeVoice === 'zh-CN-XiaoxiaoNeural' && afterSave.v.ttsMode === 'local' && afterSave.v.ttsVolume === 0.8 && (afterSave.readback.tts.voices.edge || []).length === 14,
    JSON.stringify(report.savedTts))

  // KWS must remain paused through save/config while settings is open.
  await sleep(220)
  const afterSaveKws = await captureKws()
  check('saving TTS does not resume KWS while settings remains open: still suppressed/not feeding, no new wakeStart beyond the pre-save pause',
    afterSaveKws.suppressed === true && afterSaveKws.feeding === false && afterSaveKws.wakeStartCount === pausedA.wakeStartCount && afterSaveKws.enabled === true,
    JSON.stringify({ afterSave: kwsSummary(afterSaveKws), paused: { wakeStartCount: pausedA.wakeStartCount } }))

  // ---- 6. Esc closes only settings, focus returns to gear, KWS starts fresh wakeStart ----
  const wakeBeforeEsc = await captureKws()
  await page.keyboard.press('Escape')
  await poll(() => !window.__siriSettingsDiag().open && !document.querySelector('#app').classList.contains('is-settings-open'), 2500, 'settings closed by Esc')
  await sleep(120)
  const closed = await page.evaluate(() => ({
    d: window.__siriSettingsDiag(),
    expanded: document.getElementById('app').classList.contains('is-expanded'),
    settingsClass: document.getElementById('app').classList.contains('is-settings-open'),
    veilInert: document.getElementById('veil').inert, layerInert: document.getElementById('settings-layer').inert, layerAria: document.getElementById('settings-layer').getAttribute('aria-hidden'),
    active: document.activeElement && document.activeElement.id, body: document.getElementById('settings-body').innerHTML,
    gearVisible: (() => { const el = document.getElementById('btn-settings'); const r = el.getBoundingClientRect(); return r.width > 0 && getComputedStyle(el).visibility !== 'hidden'; })(),
  }))
  const resumeAt = Date.now()
  const resumed = await poll(async (wantedStart) => {
    const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); const s = window.__siriSettingsDiag()
    return w.enabled && !w.suppressed && w.feeding && w.wakeStartCount > wantedStart && v.settingsOpen === false && v.calibrationActive === false && s.open === false ? { w, v } : null
  }, 20000, 'KWS resumed with fresh wakeStart after closing settings', wakeBeforeEsc.wakeStartCount)
  report.timings.kwsResumeAfterSettingsMs = Date.now() - resumeAt
  report.kws = { baseline: kwsSummary(baseline.w), paused: kwsSummary(pausedA), afterSave: kwsSummary(afterSaveKws), beforeEsc: kwsSummary(wakeBeforeEsc), resumed: kwsSummary(resumed.w) }
  mark('kws-resumed-after-settings', { resumed: kwsSummary(resumed.w), voice: { ttsMode: resumed.v.ttsMode, ttsVolume: resumed.v.ttsVolume, wakeEngineMode: resumed.v.wakeEngineMode, settingsOpen: resumed.v.settingsOpen } })
  check('Esc: closes settings only (veil expanded, not inert; layer inert/empty; focus back to gear); real KWS starts a new wakeStart with enabled/feeding and no suppression; threshold .15 / base / 18 keywords',
    closed.d.open === false && closed.d.view === 'idle' && closed.expanded === true && closed.settingsClass === false && closed.veilInert === false && closed.layerInert === true && closed.layerAria === 'true' && closed.active === 'btn-settings' && closed.gearVisible && closed.body === '' &&
    resumed.w.enabled === true && resumed.w.suppressed === false && resumed.w.feeding === true && resumed.w.wakeStartCount > wakeBeforeEsc.wakeStartCount && resumed.w.threshold === 0.15 && resumed.w.variantSet === 'base' && resumed.w.keywordsCount === 18 &&
    resumed.v.ttsMode === 'local' && resumed.v.ttsVolume === 0.8 && resumed.v.settingsOpen === false && resumed.v.calibrationActive === false && resumed.v.wakeEngineMode === 'kws',
    JSON.stringify({ closed: { expanded: closed.expanded, active: closed.active, layerInert: closed.layerInert, gearVisible: closed.gearVisible }, resumed: kwsSummary(resumed.w), tts: [resumed.v.ttsMode, resumed.v.ttsVolume] }))

  // ---- 7. Ordinary narration after closing uses saved local voice + volume 0.8 --------
  await page.evaluate(() => window.siri.call('setAutoSpeak', { enabled: true }))
  await sleep(140)
  await page.evaluate(() => {
    window.__ttsProbe.phase = 'normal'
    const input = document.querySelector('#input')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(input, '现在几点了？')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('#composer').requestSubmit()
  })
  const normalAt = Date.now()
  const normalState = await poll(async () => {
    const data = {
      calls: window.__ttsProbe.calls, answers: [...document.querySelectorAll('[data-role="answer"]')].map(el => el.textContent.trim()),
      visual: document.querySelector('#app').dataset.visual, errors: [...document.querySelectorAll('.turn--error')].map(el => el.textContent.trim()),
      diag: window.__siriVoiceDiag(),
    }
    const call = [...data.calls].reverse().find(c => c.phase === 'normal' && c.result === true)
    return call && data.answers.length >= 1 ? { ...data, call } : null
  }, 35000, 'ordinary narration after closing settings')
  report.timings.normalNarrationStartMs = Date.now() - normalAt
  report.normalNarration = { call: normalState.call, answers: normalState.answers, visual: normalState.visual, voice: { ttsMode: normalState.diag.ttsMode, ttsVolume: normalState.diag.ttsVolume } }
  await sleep(140)
  await shot('electron-04-normal-narration')
  check('ordinary narration after closing settings: real local time answer appears, VoiceIO.playAudio called once more (phase=normal) with Uint8Array audio, volume 0.8 + GainNode 0.8, starts at speaking; preview not active; saved mode local / volume 0.8',
    normalState.answers.length >= 1 && /点|现在|夜/.test(normalState.answers[0]) && normalState.call.phase === 'normal' && normalState.call.result === true && normalState.call.byteLength > 1000 && normalState.call.isView === true && normalState.call.volume === 0.8 && Math.abs(normalState.call.gain - 0.8) < 0.011 && normalState.call.durationMs > 0 && normalState.call.visualAfter === 'speaking' && normalState.call.previewActive === false &&
    normalState.calls.filter(c => c.phase === 'preview').length === 1 && normalState.calls.filter(c => c.phase === 'normal').length >= 1 &&
    normalState.diag.ttsMode === 'local' && normalState.diag.ttsVolume === 0.8 && normalState.diag.settingsOpen === false,
    JSON.stringify({ call: normalState.call, answer: normalState.answers[0], voice: report.normalNarration.voice, allCalls: normalState.calls.map(c => ({ phase: c.phase, volume: c.volume, bytes: c.byteLength, durationMs: c.durationMs })) }))

  const afterNormalCount = resumed.w.wakeStartCount
  const normalResumeAt = Date.now()
  const normalResumed = await poll(async (wantedStart) => {
    const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag()
    return !w.suppressed && w.feeding && w.wakeStartCount > wantedStart && v.settingsOpen === false ? w : null
  }, 30000, 'KWS resumes after ordinary narration/reveal', afterNormalCount)
  report.timings.kwsResumeAfterNormalMs = Date.now() - normalResumeAt
  report.kwsAfterNormal = kwsSummary(normalResumed)
  check('after ordinary narration + answer reveal, KWS resumes with another fresh wakeStart (enabled, feeding, unsuppressed) and still base/.15/18',
    normalResumed.enabled === true && normalResumed.suppressed === false && normalResumed.feeding === true && normalResumed.wakeStartCount > afterNormalCount && normalResumed.threshold === 0.15 && normalResumed.keywordsCount === 18,
    JSON.stringify({ afterNormal: kwsSummary(normalResumed), previousWakeStartCount: afterNormalCount, resumeMs: report.timings.kwsResumeAfterNormalMs }))

  // ---- 8. Real main→renderer openSettings event (tray path event) ---------------------
  const eventWindowCount = await app.evaluate(({ BrowserWindow }) => {
    const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed())
    for (const win of wins) win.webContents.send('siri:event', { kind: 'openSettings' })
    return wins.length
  })
  await page.waitForSelector('#settings-main', { timeout: 20000 })
  await sleep(180)
  const viaEvent = await page.evaluate(() => ({
    s: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), wake: window.__siriWake.getDiagnostics(),
    expanded: document.getElementById('app').classList.contains('is-expanded'),
    mode: document.querySelector('#tts-mode').value, voice: document.querySelector('#tts-voice').value, rate: Number(document.querySelector('#tts-rate').value), pitch: Number(document.querySelector('#tts-pitch').value), volume: Number(document.querySelector('#tts-volume').value),
    dirtyHidden: document.querySelector('#tts-dirty').hidden, threshold: document.querySelector('#wake-threshold').textContent, rounds: document.querySelector('#wake-rounds').textContent, calBtn: document.querySelector('#btn-calibrate').textContent.trim(),
  }))
  await shot('electron-05-settings-via-event')
  mark('settings-opened-main-event', { windows: eventWindowCount, mode: viaEvent.mode, wake: kwsSummary(viaEvent.wake) })
  check('main→renderer {kind:"openSettings"} event opens settings: reloads saved TTS (local/Huihui/1.08/+4/80%, no dirty), shows wake card, and pauses KWS again',
    eventWindowCount >= 1 && viaEvent.s.open === true && viaEvent.s.view === 'main' && viaEvent.expanded === true &&
    viaEvent.mode === 'local' && viaEvent.voice === 'Microsoft Huihui Desktop' && viaEvent.rate === 1.08 && viaEvent.pitch === 4 && viaEvent.volume === 0.8 && viaEvent.dirtyHidden === true && same(viaEvent.s.savedTts, wantTts) &&
    viaEvent.threshold === '0.15' && viaEvent.rounds === '尚未开始' && viaEvent.calBtn === '开始校准' && viaEvent.v.settingsOpen === true && viaEvent.v.calibrationActive === false && viaEvent.wake.suppressed === true && viaEvent.wake.feeding === false,
    JSON.stringify({ windows: eventWindowCount, tts: [viaEvent.mode, viaEvent.voice, viaEvent.rate, viaEvent.pitch, viaEvent.volume], dirtyHidden: viaEvent.dirtyHidden, wake: kwsSummary(viaEvent.wake) }))

  const pausedCal = await poll(async () => {
    const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag(); return w.suppressed && !w.feeding && v.settingsOpen ? w : null
  }, 5000, 'KWS suppressed before calibration')
  const wakeStartBeforeCal = pausedCal.wakeStartCount

  // ---- 9. Calibration wizard with injected recorder + REAL kwsCalibrate ----------------
  const hookInstalled = await page.evaluate(({ posB64, negB64 }) => {
    const bytesFrom = (b64) => { const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return bytes }
    const positive = bytesFrom(posB64), negative = bytesFrom(negB64)
    window.__siriSettingsTestHooks = {
      calls: [],
      createRecorder({ kind, maxMs }) {
        window.__siriSettingsTestHooks.calls.push({ kind, maxMs })
        let timer = 0, active = false, rejectFn = null
        return {
          get recording() { return active },
          start({ maxMs: capMs = 14000, onProgress = () => {} } = {}) {
            const bytes = kind === 'positive' ? positive : negative
            const durationMs = Math.round(bytes.byteLength / 2 / 16000 * 1000)
            return new Promise((resolve, reject) => {
              active = true; rejectFn = reject
              const startedAt = performance.now(); let ticks = 0; const total = 5
              const tick = () => {
                if (!active) return
                ticks++
                const fraction = Math.min(1, ticks / total)
                try { onProgress({ elapsedMs: Math.round(durationMs * fraction), remainingMs: Math.max(0, Math.round(durationMs * (1 - fraction))), durationMs, fraction, level: 0.42 + 0.08 * (ticks % 2) }) } catch { /* ignore */ }
                if (ticks >= total) {
                  active = false; clearInterval(timer); timer = 0
                  resolve({ pcm: bytes.buffer.slice(0), sampleRate: 16000, durationMs, samples: bytes.byteLength / 2, wallMs: Math.round(performance.now() - startedAt), level: 0.46, simulated: true })
                }
              }
              timer = setInterval(tick, 220)
              tick()
            })
          },
          stop() { if (!active) return; active = false; clearInterval(timer); timer = 0; if (typeof rejectFn === 'function') rejectFn(Object.assign(new Error('录音提前结束。'), { name: 'AbortError' })) },
          cancel(reason) { if (!active) return; active = false; clearInterval(timer); timer = 0; if (typeof rejectFn === 'function') rejectFn(Object.assign(new Error(reason || '录音已取消。'), { name: 'AbortError' })) },
        }
      },
    }
    return { positiveBytes: positive.byteLength, negativeBytes: negative.byteLength, positiveMs: Math.round(positive.byteLength / 2 / 16), negativeMs: Math.round(negative.byteLength / 2 / 16) }
  }, { posB64: POSITIVE.toString('base64'), negB64: NEGATIVE.toString('base64') })
  mark('recorder-hook-installed', hookInstalled)
  check('calibration test recorder hook installed (PCM fixtures in page memory; no real microphone request)', hookInstalled.positiveMs === pcmDurMs(POSITIVE) && hookInstalled.negativeMs === pcmDurMs(NEGATIVE) && hookInstalled.positiveBytes === POSITIVE.length)

  await page.click('#btn-calibrate')
  await page.waitForSelector('#calibration-wizard[data-cal-step="positive-ready"]', { timeout: 2500 })
  await sleep(100)
  const calReady = await page.evaluate(() => ({ step: document.querySelector('#calibration-wizard').dataset.calStep, title: document.querySelector('#cal-title').textContent, active: document.activeElement && document.activeElement.id, text: document.querySelector('#calibration-wizard').innerText }))
  check('calibration opens step 1 (positive-ready): 5×Siri + pause guidance, local/no-upload copy, 开始读 Siri focused',
    calReady.step === 'positive-ready' && calReady.title.includes('先让 Siri 听听你的声音') && calReady.text.includes('5 遍「Siri」') && calReady.text.includes('约 1 秒') && calReady.text.includes('只留在本机内存') && calReady.text.includes('不保存原音频') && calReady.active === 'btn-cal-pos-start',
    JSON.stringify({ step: calReady.step, title: calReady.title, active: calReady.active }))

  const calStartAt = Date.now()
  await page.click('#btn-cal-pos-start')
  await page.waitForSelector('#calibration-wizard[data-cal-step="positive-recording"]', { timeout: 2000 })
  await sleep(110)
  const posRec = await page.evaluate(() => ({ step: document.querySelector('#calibration-wizard').dataset.calStep, title: document.querySelector('#cal-title').textContent, pct: Number(document.querySelector('#cal-progress').getAttribute('aria-valuenow')), timer: document.querySelector('#cal-timer').textContent, levelWidth: document.querySelector('#cal-level-fill').style.width, stopBtn: document.querySelector('#btn-cal-pos-stop') && document.querySelector('#btn-cal-pos-stop').textContent.trim(), d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), w: window.__siriWake.getDiagnostics() }))
  check('calibration positive recording: live progress/meter/timer + 读完了, calibrationActive + busy, real KWS stays suppressed',
    posRec.step === 'positive-recording' && posRec.title.includes('5 遍「Siri」') && posRec.pct > 0 && posRec.timer.includes('还可以读约') && posRec.levelWidth.length > 0 && posRec.stopBtn === '读完了' && posRec.d.calibration.phase === 'positive-recording' && posRec.d.calibration.busy === true && posRec.v.calibrationActive === true && posRec.w.suppressed === true && posRec.w.feeding === false && posRec.w.wakeStartCount === wakeStartBeforeCal,
    JSON.stringify({ title: posRec.title, pct: posRec.pct, timer: posRec.timer, busy: posRec.d.calibration.busy, calibrationActive: posRec.v.calibrationActive, wakeStartCount: posRec.w.wakeStartCount }))
  await shot('electron-06-cal-positive-recording')

  await page.waitForSelector('#calibration-wizard[data-cal-step="negative-ready"]', { timeout: 6000 })
  await sleep(100)
  const negReady = await page.evaluate(() => ({ step: document.querySelector('#calibration-wizard').dataset.calStep, title: document.querySelector('#cal-title').textContent, summary: document.querySelector('#cal-positive-summary').textContent, active: document.activeElement && document.activeElement.id, d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), w: window.__siriWake.getDiagnostics(), hookCalls: window.__siriSettingsTestHooks.calls }))
  check('positive finishes → negative-ready: 再读两句普通的话 + examples, positive summary matches fixture duration, busy released, focus on 开始读普通句子, KWS still suppressed',
    negReady.step === 'negative-ready' && negReady.title.includes('再读两句普通的话') && negReady.summary.includes('秒') && negReady.active === 'btn-cal-neg-start' && negReady.d.calibration.phase === 'negative-ready' && negReady.d.calibration.positiveMs === pcmDurMs(POSITIVE) && negReady.d.calibration.busy === false && negReady.v.calibrationActive === false && negReady.v.settingsOpen === true && negReady.w.suppressed === true && negReady.w.feeding === false && negReady.w.wakeStartCount === wakeStartBeforeCal && negReady.hookCalls.some(c => c.kind === 'positive' && c.maxMs === 14000),
    JSON.stringify({ title: negReady.title, summary: negReady.summary, positiveMs: negReady.d.calibration.positiveMs, expectedMs: pcmDurMs(POSITIVE), active: negReady.active, wake: kwsSummary(negReady.w) }))

  await page.click('#btn-cal-neg-start')
  await page.waitForSelector('#calibration-wizard[data-cal-step="analyzing"]', { timeout: 6000 })
  const analyzingAt = Date.now()
  await sleep(1050)
  const analyzing = await page.evaluate(() => ({ step: document.querySelector('#calibration-wizard').dataset.calStep, title: document.querySelector('#cal-title').textContent, hint: document.querySelector('#cal-analyze-hint').textContent, text: document.querySelector('#settings-body').innerText, buttons: [...document.querySelectorAll('#calibration-wizard button')].map(b => b.id), d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), w: window.__siriWake.getDiagnostics(), hookCalls: window.__siriSettingsTestHooks.calls }))
  await shot('electron-07-cal-analyzing')
  check('real calibration analyzing: 正在本机逐组试听… + 20–40 秒 copy, elapsed hint ticks, zero wizard buttons (no duplicate submit), busy + calibrationActive, KWS suppressed, negative fixture handed off',
    analyzing.step === 'analyzing' && analyzing.title.includes('正在本机逐组试听') && analyzing.text.includes('20–40 秒') && analyzing.hint.includes('正在本机逐组试听') && analyzing.hint.includes('已用') && analyzing.hint.includes('20–40 秒') && analyzing.buttons.length === 0 &&
    analyzing.d.calibration.phase === 'analyzing' && analyzing.d.calibration.busy === true && analyzing.v.calibrationActive === true && analyzing.d.calibration.negativeMs === pcmDurMs(NEGATIVE) && analyzing.w.suppressed === true && analyzing.w.feeding === false && analyzing.w.wakeStartCount === wakeStartBeforeCal &&
    analyzing.hookCalls.some(c => c.kind === 'negative' && c.maxMs === 9000),
    JSON.stringify({ hint: analyzing.hint, negativeMs: analyzing.d.calibration.negativeMs, expectedNegativeMs: pcmDurMs(NEGATIVE), busy: analyzing.d.calibration.busy, wake: kwsSummary(analyzing.w) }))

  const outcome = await poll(() => {
    const wiz = document.querySelector('#calibration-wizard')
    if (!wiz) return null
    const step = wiz.dataset.calStep
    if (step === 'result') return { step, message: document.querySelector('#cal-result-message')?.textContent || '' }
    if (step === 'error') return { step, error: document.querySelector('#cal-error-message')?.textContent || '' }
    return null
  }, 180000, 'real kwsCalibrate result/error', undefined, 450)
  const resultAt = Date.now()
  report.timings.calibrationAnalyzingMs = resultAt - analyzingAt
  report.timings.calibrationTotalMs = resultAt - calStartAt
  if (outcome.step === 'error') throw new Error('real kwsCalibrate rejected: ' + outcome.error)
  await sleep(160)
  const result = await page.evaluate(() => ({
    step: document.querySelector('#calibration-wizard').dataset.calStep, title: document.querySelector('#cal-title').textContent, message: document.querySelector('#cal-result-message').textContent,
    threshold: document.querySelector('#cal-result-threshold').textContent, keywords: document.querySelector('#cal-result-keywords').textContent, rounds: document.querySelector('#cal-result-rounds').textContent, hits: document.querySelector('#cal-result-hits').textContent,
    falseAlarms: document.querySelector('#cal-result-false').textContent, reward: document.querySelector('#cal-result-reward').textContent, latency: document.querySelector('#cal-result-latency').textContent, note: document.querySelector('#cal-result-note').textContent,
    buttons: [...document.querySelectorAll('#calibration-wizard button')].map(b => b.id + ':' + b.textContent.trim()), d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), w: window.__siriWake.getDiagnostics(),
  }))
  await shot('electron-08-cal-result')
  mark('calibration-result', { ms: report.timings.calibrationAnalyzingMs, totalMs: report.timings.calibrationTotalMs, message: result.message, threshold: result.threshold, keywords: result.keywords, hits: result.hits, reward: result.reward, latency: result.latency })
  const rewardNum = Number(String(result.reward).replace(/[^\d.+-]/g, ''))
  report.calibration = {
    message: result.message, threshold: result.threshold, keywords: result.keywords, rounds: result.rounds, hits: result.hits, falseAlarms: result.falseAlarms, reward: result.reward, latency: result.latency,
    wake: result.d.wake, calibration: result.d.calibration, voiceWakeProfile: result.v.wakeProfile,
  }
  check('real kwsCalibrate result UI: 5/5 hits, 0 false alarms, reward ≥9, latency in ms, threshold 0.15 / 18 个 · 标准 18 个发音 / 第 1 轮, message + 现在可以正常喊 Siri 了 + 完成/再读一次; state applied immediately while settings still open',
    result.step === 'result' && result.title === '校准完成' && result.hits === '5 / 5' && result.falseAlarms === '0' && Number.isFinite(rewardNum) && rewardNum >= 9 && /^\d+ ms$/.test(result.latency) && result.threshold === '0.15' && /18 个/.test(result.keywords) && result.keywords.includes('标准 18 个发音') && result.rounds === '第 1 轮' && result.message.includes('校准完成：命中 5/5') && result.message.includes('已应用阈值 0.15（第 1 轮）') && result.note.includes('现在可以正常喊 Siri 了') &&
    result.buttons.length === 2 && result.buttons.includes('btn-cal-again:再读一次') && result.buttons.includes('btn-cal-finish:完成') && result.d.view === 'calibrate' && result.d.calibration.phase === 'result' && result.d.calibration.busy === false && result.v.calibrationActive === false &&
    result.d.wake.rounds === 1 && result.d.wake.threshold === 0.15 && result.d.wake.variantSet === 'base' && result.d.wake.keywordsCount === 18 && !!result.d.wake.updatedAt && result.d.wake.stats && result.d.wake.stats.positivesDetected === 5 && result.d.wake.stats.positivesTotal === 5 && result.d.wake.stats.negativesFalse === 0 && result.d.wake.stats.negativesTotal >= 3 && result.v.wakeProfile.rounds === 1 && result.v.wakeProfile.threshold === 0.15 && result.w.suppressed === true && result.w.feeding === false && result.w.wakeStartCount === wakeStartBeforeCal,
    JSON.stringify({ message: result.message, threshold: result.threshold, keywords: result.keywords, rounds: result.rounds, hits: result.hits, false: result.falseAlarms, reward: result.reward, latency: result.latency, wake: { rounds: result.d.wake.rounds, stats: result.d.wake.stats, updatedAt: result.d.wake.updatedAt } }))

  // Backend readback + persisted state immediately after the real calibration.
  await sleep(170)
  const afterCal = await page.evaluate(() => window.siri.call('getSettings'))
  const calStateFile = readState()
  const profile = afterCal.wake
  report.calibration.backendProfile = { threshold: profile.threshold, variantSet: profile.variantSet, variantLabel: profile.variantLabel, keywordsCount: profile.keywordsCount, rounds: profile.rounds, updatedAt: profile.updatedAt, stats: profile.stats }
  report.calibration.stateFileProfile = calStateFile && calStateFile.kwsProfile ? { rounds: calStateFile.kwsProfile.rounds, threshold: calStateFile.kwsProfile.threshold, variantSet: calStateFile.kwsProfile.variantSet, updatedAt: calStateFile.kwsProfile.updatedAt } : null
  check('calibration persisted: main getSettings.wake and state.json kwsProfile both show round 1, threshold 0.15, base variant, updatedAt, 5/5 positives, 0 false; UI profile matches backend',
    profile.rounds === 1 && profile.threshold === 0.15 && profile.variantSet === 'base' && profile.variantLabel === '标准 18 个发音' && profile.keywordsCount === 18 && profile.updatedAt === result.d.wake.updatedAt && profile.stats && profile.stats.positivesDetected === 5 && profile.stats.positivesTotal === 5 && profile.stats.negativesFalse === 0 && profile.stats.negativesTotal >= 3 &&
    !!calStateFile && calStateFile.kwsProfile && calStateFile.kwsProfile.rounds === 1 && calStateFile.kwsProfile.threshold === 0.15 && calStateFile.kwsProfile.variantSet === 'base' && calStateFile.kwsProfile.updatedAt === profile.updatedAt,
    JSON.stringify({ backend: report.calibration.backendProfile, state: report.calibration.stateFileProfile }))

  // ---- 10. Finish → refreshed card; close → fresh wakeStart carries profileUpdatedAt ----
  await page.click('#btn-cal-finish')
  await page.waitForSelector('#settings-main', { timeout: 3000 })
  await sleep(140)
  const afterFinish = await page.evaluate(() => ({
    threshold: document.querySelector('#wake-threshold').textContent, keywords: document.querySelector('#wake-keywords-count').textContent, variant: document.querySelector('#wake-variant-label').textContent,
    rounds: document.querySelector('#wake-rounds').textContent, updated: document.querySelector('#wake-updated').textContent, stats: document.querySelector('#wake-stats').textContent, button: document.querySelector('#btn-calibrate').textContent.trim(),
    active: document.activeElement && document.activeElement.id, d: window.__siriSettingsDiag(), v: window.__siriVoiceDiag(), w: window.__siriWake.getDiagnostics(), toast: document.getElementById('toast').textContent,
  }))
  await shot('electron-09-wake-card-calibrated')
  mark('wake-card-refreshed', { threshold: afterFinish.threshold, rounds: afterFinish.rounds, stats: afterFinish.stats, button: afterFinish.button })
  check('点击完成 → settings main with refreshed wake card: 0.15 / 18 个发音 / 最近校准 / 第 1 轮 / 命中 5/5 · 误唤醒 0 · 评价分 … · 平均 … ms / 重新读 Siri; focus back on calibrate; KWS still paused until close',
    afterFinish.d.view === 'main' && afterFinish.d.calibration.phase === 'idle' && afterFinish.d.calibration.busy === false && afterFinish.threshold === '0.15' && afterFinish.keywords === '18 个发音' && afterFinish.variant.includes('标准 18 个发音') && afterFinish.rounds === '第 1 轮' && afterFinish.updated.includes('最近校准') && afterFinish.stats.includes('命中 5/5') && afterFinish.stats.includes('误唤醒 0') && afterFinish.stats.includes('平均') && afterFinish.button === '重新读 Siri' && afterFinish.active === 'btn-calibrate' &&
    afterFinish.d.wake.rounds === 1 && afterFinish.d.wake.updatedAt === profile.updatedAt && afterFinish.v.wakeProfile.rounds === 1 && afterFinish.w.suppressed === true && afterFinish.w.feeding === false && afterFinish.w.wakeStartCount === wakeStartBeforeCal,
    JSON.stringify({ threshold: afterFinish.threshold, keywords: afterFinish.keywords, variant: afterFinish.variant, rounds: afterFinish.rounds, updated: afterFinish.updated, stats: afterFinish.stats, button: afterFinish.button, active: afterFinish.active, wake: kwsSummary(afterFinish.w) }))

  const wakeBeforeFinalEsc = await captureKws()
  await page.keyboard.press('Escape')
  await poll(() => !window.__siriSettingsDiag().open && !document.getElementById('app').classList.contains('is-settings-open'), 2500, 'settings closed after calibration')
  const profileResumeAt = Date.now()
  const profileResumed = await poll(async (wantedStart) => {
    const w = window.__siriWake.getDiagnostics(); const v = window.__siriVoiceDiag()
    return !w.suppressed && w.feeding && w.wakeStartCount > wantedStart && v.settingsOpen === false && !v.calibrationActive ? { w, v } : null
  }, 25000, 'KWS resumes after calibration and loads new profile', wakeBeforeFinalEsc.wakeStartCount)
  report.timings.kwsResumeAfterCalibrationMs = Date.now() - profileResumeAt
  report.kws.final = kwsSummary(profileResumed.w)
  await sleep(160)
  await shot('electron-10-after-calibration-resumed')
  mark('kws-resumed-calibrated', { wake: kwsSummary(profileResumed.w), backendUpdatedAt: profile.updatedAt, resumeMs: report.timings.kwsResumeAfterCalibrationMs })
  check('close after calibration: new wakeStart on real KWS carries profileUpdatedAt == calibration updatedAt, threshold .15, variantSet=base, 18 keywords; detector enabled/feeding/unsuppressed; app wake profile round 1; veil stays expanded',
    profileResumed.w.enabled === true && profileResumed.w.suppressed === false && profileResumed.w.feeding === true && profileResumed.w.wakeStartCount > wakeBeforeFinalEsc.wakeStartCount && profileResumed.w.threshold === 0.15 && profileResumed.w.keywordsCount === 18 && profileResumed.w.variantSet === 'base' &&
    profileResumed.w.profileUpdatedAt === profile.updatedAt && !!profileUpdatedAtString(profile.updatedAt) &&
    profileResumed.v.settingsOpen === false && profileResumed.v.calibrationActive === false && profileResumed.v.wakeProfile && profileResumed.v.wakeProfile.rounds === 1 && profileResumed.v.wakeProfile.threshold === 0.15 &&
    (await page.evaluate(() => document.getElementById('app').classList.contains('is-expanded') && document.activeElement && document.activeElement.id === 'btn-settings')),
    JSON.stringify({ wake: kwsSummary(profileResumed.w), backendUpdatedAt: profile.updatedAt, appWakeProfile: profileResumed.v.wakeProfile, resumeMs: report.timings.kwsResumeAfterCalibrationMs }))

  // ---- 11. No renderer errors across all of the above -------------------------------
  check('no uncaught page errors or console errors during the entire real-Electron flow', report.pageErrors.length === 0 && report.consoleErrors.length === 0, JSON.stringify({ pageErrors: report.pageErrors.slice(0, 10), consoleErrors: report.consoleErrors.slice(0, 10) }))

  report.ok = report.checks.every(c => c.ok) && report.pageErrors.length === 0 && report.consoleErrors.length === 0
} catch (error) {
  report.flowError = String(error && error.stack || error)
  console.error('FLOW ERROR', error && error.stack || error)
  try { if (page) await shot('electron-failure') } catch { /* ignore */ }
  try { if (page) console.error('STATE', JSON.stringify(await page.evaluate(() => ({ settings: window.__siriSettingsDiag && window.__siriSettingsDiag(), voice: window.__siriVoiceDiag && window.__siriVoiceDiag(), wake: window.__siriWake && window.__siriWake.getDiagnostics && window.__siriWake.getDiagnostics(), app: { classes: document.getElementById('app').className, visual: document.getElementById('app').dataset.visual, bodyText: document.getElementById('settings-body') ? document.getElementById('settings-body').innerText.slice(0, 1600) : '' } })))) } catch { /* ignore */ }
  const logFile = path.join(stateDir, 'logs', 'main.log')
  if (fs.existsSync(logFile)) console.error('--- main.log tail ---\n' + fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).slice(-18).join('\n'))
  report.ok = false
} finally {
  report.finishedAt = new Date().toISOString()
  report.durationMs = Date.now() - started
  report.summary = { total: report.checks.length, passed: report.checks.filter(c => c.ok).length, failed: report.checks.filter(c => !c.ok).length }
  try { fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(report, null, 2)) } catch { /* ignore */ }
  if (app) await app.close().catch(() => {})
}
console.log('RESULT', JSON.stringify({ ok: report.ok, summary: report.summary, timings: report.timings, failed: report.checks.filter(c => !c.ok).map(c => c.name), flowError: report.flowError || null, pageErrors: report.pageErrors, consoleErrors: report.consoleErrors, resultFile: path.join(out, 'results.json') }))
process.exit(report.ok ? 0 : 1)

function profileUpdatedAtString(value) { return typeof value === 'string' && value.length > 0 }
