'use strict'

/**
 * Siri 2.0 — Electron kernel.
 *
 * This file only boots services and wires them together. Window geometry,
 * reasoning, speech recognition, TTS and computer-operation skills each live in
 * their own module under src/main/. See ARCHITECTURE.md.
 */

const {
  app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, nativeImage,
  screen, session, shell,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const crypto = require('node:crypto')

const {
  buildConfig, defaultState, getMotionPreset, motionView, applyMotionPreset,
} = require('./main/core/config.cjs')
const { createLogger } = require('./main/core/logger.cjs')
const { JsonStore } = require('./main/core/store.cjs')
const { ServiceContainer } = require('./main/core/service-container.cjs')
const {
  DEFAULT_KWS_THRESHOLD, KWS_VARIANT_SETS, WAKE_SCENARIOS, normalizeKwsProfile, defaultKwsProfile,
  DEFAULT_TTS_SETTINGS, normalizeTtsSettings, publicTtsSettings, publicTtsDefaults,
} = require('./main/core/settings.cjs')
const wakePersonal = require('./voice/wake-personal.cjs')
const phrases = require('./main/automation/phrases.cjs')
const { normalizeVoiceHistorySettings, VoiceHistoryStore } = require('./main/core/voice-history.cjs')
const { WindowService } = require('./main/services/window.service.cjs')
const { BrainService } = require('./main/services/brain.service.cjs')
const { SttService } = require('./main/services/stt.service.cjs')
const { pcmToBuffer } = require('./main/services/stt.service.cjs')
const { KwsService } = require('./main/services/kws.service.cjs')
const { SpeechService } = require('./main/services/speech.service.cjs')

const APP_NAME = 'Siri'
const APP_ID = 'com.siri.desktop'
const BRAIN_GENERATION = 'siri-desktop-agent-v1'
const ROOT = path.resolve(__dirname, '..')

app.setName('Siri')
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Paths / environment
// ---------------------------------------------------------------------------

let stateDir
let logsDir
let workspaceDir
let config
let logger
let store
let state

function resolvePaths() {
  stateDir = process.env.SIRI_STATE_DIR ? path.resolve(process.env.SIRI_STATE_DIR) : path.join(app.getPath('appData'), 'Siri')
  logsDir = path.join(stateDir, 'logs')
  workspaceDir = process.env.SIRI_WORKSPACE ? path.resolve(process.env.SIRI_WORKSPACE) : path.join(stateDir, 'workspace')
  for (const dir of [stateDir, logsDir, workspaceDir, path.join(stateDir, 'skills')]) fs.mkdirSync(dir, { recursive: true })
}

function findNodeExecutable() {
  const candidates = [
    process.env.SIRI_NODE,
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
    ...(process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node')),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isFile()) return candidate } catch { /* next */ }
  }
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

function findDshRepo() {
  const candidates = [
    process.env.SIRI_DSH_REPO,
    process.env.DSH_REPO_ROOT,
    process.env.DSH_INSTALL_DIR ? path.resolve(process.env.DSH_INSTALL_DIR, '..', '..') : null,
    path.join(os.homedir(), 'deepseek-harness'),
    'C:\\Users\\zjc20\\deepseek-harness',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, 'packages', 'sdk', 'client', 'lib', 'index.js'))) return candidate
    } catch { /* next */ }
  }
  return candidates[0] || path.join(os.homedir(), 'deepseek-harness')
}

const NODE_EXE = findNodeExecutable()
const DSH_REPO = findDshRepo()

function childEnv(extra = {}) {
  const env = {
    ...process.env,
    SIRI_APP_ROOT: ROOT,
    SIRI_STATE_DIR: stateDir,
    SIRI_LOG_DIR: logsDir,
    SIRI_WORKSPACE: workspaceDir,
    SIRI_DSH_REPO: DSH_REPO,
    SIRI_DSH_CHECKOUT: DSH_REPO,
    DSH_REPO_ROOT: DSH_REPO,
    DSH_REPO,
    DSH_CHECKOUT: DSH_REPO,
    ...extra,
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_NO_ATTACH_CONSOLE
  delete env.NODE_OPTIONS
  return env
}

// ---------------------------------------------------------------------------
// Runtime wiring
// ---------------------------------------------------------------------------

let winSrv
let brainSvc
let sttSvc
let kwsSvc
let speechSvc
let automation = null
let container
let tray = null
let quitting = false
let cleanedUp = false
let readyEmitTimer = null
let registeredHotkeys = []
let activeAskIds = new Set()
let doneTimers = new Set()
let automationService = null
let lastWakeError = null
let pendingWakeDuringLaunch = null
let pendingOpenSettings = false
let pendingDailyTemplate = null
let voiceHistory = null
let pendingWakeCapture = null
let lastHistoryEntry = null

function voiceHistoryStore() {
  if (!voiceHistory) {
    voiceHistory = new VoiceHistoryStore({
      dir: path.join(stateDir, 'voice-history'),
      settings: () => state?.voiceHistory || { enabled: true },
    })
  }
  return voiceHistory
}

function voiceHistoryEnabled() {
  return !!state?.voiceHistory?.enabled
}

function info() {
  const w = winSrv?.describe() || { expanded: false, hidden: false, launching: false }
  return {
    app: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    brain: !!brainSvc?.ready,
    stt: !!sttSvc?.ready,
    kws: !!kwsSvc?.ready,
    kwsModel: kwsSvc?.info?.model || null,
    kwsThreshold: (normalizeKwsProfile(state?.kwsProfile) || defaultKwsProfile()).threshold,
    kwsVariantSet: (normalizeKwsProfile(state?.kwsProfile) || defaultKwsProfile()).variantSet,
    kwsCalibratedAt: normalizeKwsProfile(state?.kwsProfile)?.updatedAt || null,
    kwsPersonalActive: !!normalizeKwsProfile(state?.kwsProfile)?.personal?.active,
    kwsPersonalSamples: normalizeKwsProfile(state?.kwsProfile)?.personal?.positives?.length || 0,
    kwsEffectiveThreshold: normalizeKwsProfile(state?.kwsProfile)?.personal?.active
      ? Math.min(normalizeKwsProfile(state?.kwsProfile).threshold, wakePersonal.CANDIDATE_THRESHOLD)
      : (normalizeKwsProfile(state?.kwsProfile) || defaultKwsProfile()).threshold,
    brainState: brainSvc?.ready ? 'ready' : brainSvc?.starting ? 'warming' : 'offline',
    sttState: sttSvc?.ready ? 'ready' : sttSvc?.starting ? 'warming' : 'offline',
    kwsState: kwsSvc?.ready ? 'ready' : kwsSvc?.starting ? 'warming' : 'offline',
    expanded: w.expanded,
    hidden: w.hidden,
    launching: w.launching,
    hotkeys: registeredHotkeys,
    config: publicConfig(),
    anchor: winSrv?.getAnchor() || { x: 0, y: 0 },
    lastWakeError,
  }
}

function publicConfig() {
  return {
    autoSpeak: !!state.autoSpeak,
    wakeEnabled: !!state.wakeEnabled,
    autoHideEnabled: !!state.autoHideEnabled,
    voiceName: state.voiceName || config.voice.defaultVoice,
    tts: savedTtsSettings(),
    timing: { ...config.timing },
    motion: motionView(config),
    wake: { words: [...config.wake.words], greetings: [...config.wake.greetings] },
  }
}

/** Saved TTS driver settings, normalized against the current defaults. */
function savedTtsSettings() {
  return normalizeTtsSettings(state?.tts, {
    fallback: { ...DEFAULT_TTS_SETTINGS, edgeVoice: state?.voiceName || config?.voice?.defaultVoice || DEFAULT_TTS_SETTINGS.edgeVoice },
    strict: false,
  })
}

/** Saved wake calibration profile (or the built-in default when never calibrated). */
function savedKwsProfile() {
  return normalizeKwsProfile(state?.kwsProfile) || defaultKwsProfile()
}

function wakeSettingsPublic() {
  const profile = savedKwsProfile()
  const personal = wakePersonal.publicPersonal(profile.personal || null)
  const info = kwsSvc?.info || {}
  return {
    engine: info.engine || 'sherpa-onnx-kws',
    model: info.model || 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
    threshold: profile.threshold,
    effectiveThreshold: personal.active ? Math.min(profile.threshold, personal.candidateThreshold) : profile.threshold,
    profileThreshold: profile.threshold,
    variantSet: profile.variantSet,
    variantLabel: profile.variantLabel,
    keywordsCount: profile.keywordsCount,
    updatedAt: profile.updatedAt,
    rounds: profile.rounds,
    stats: profile.stats,
    defaultThreshold: DEFAULT_KWS_THRESHOLD,
    ready: !!kwsSvc?.ready,
    state: kwsSvc?.ready ? 'ready' : kwsSvc?.starting ? 'warming' : 'offline',
    variantSets: KWS_VARIANT_SETS.map(({ id, label, keywordsCount }) => ({ id, label, keywordsCount })),
    history: Array.isArray(state.kwsProfileHistory) ? state.kwsProfileHistory.slice(-5) : [],
    personal,
    scenarios: WAKE_SCENARIOS.map(s => ({ ...s })),
  }
}

async function getSettingsPayload() {
  const localVoices = speechSvc ? await speechSvc.listLocalVoices() : []
  return {
    version: app.getVersion(),
    wake: wakeSettingsPublic(),
    tts: publicTtsSettings(savedTtsSettings(), { localVoices }),
    phrases: phrases.publicPhraseSettings(state.phraseSettings),
    voiceHistory: voiceHistoryStore().info(),
    defaults: { tts: publicTtsDefaults() },
  }
}

async function setPhraseActions(payload) {
  const next = phrases.normalizePhraseSettings(payload, { strict: true })
  state.phraseSettings = next
  store.save(state)
  logInfo('phrase actions saved', next)
  return { ok: true, phrases: phrases.publicPhraseSettings(next) }
}

async function setVoiceHistoryEnabled(payload) {
  if (typeof payload?.enabled !== 'boolean') throw new Error('语音历史开关只能是开或关。')
  state.voiceHistory = normalizeVoiceHistorySettings({ ...(state.voiceHistory || {}), enabled: payload.enabled }, { strict: true })
  store.save(state)
  if (state.voiceHistory.enabled) voiceHistoryStore().ensureDirs()
  logInfo('voice history setting saved', { enabled: state.voiceHistory.enabled })
  return { ok: true, voiceHistory: voiceHistoryStore().info() }
}

async function clearVoiceHistory() {
  const info = voiceHistoryStore().clear()
  lastHistoryEntry = null
  pendingWakeCapture = null
  logInfo('voice history cleared')
  return { ok: true, voiceHistory: info }
}

async function openVoiceHistoryFolder() {
  const store = voiceHistoryStore()
  store.ensureDirs()
  const failure = await shell.openPath(store.dir)
  if (failure) throw new Error(`没能打开语音历史文件夹：${failure}`)
  return { ok: true, dir: store.dir }
}

/** Siri 2.6: persist one VoiceIO command clip (+ the preceding wake-word ring) for local iteration. */
function recordVoiceInteraction(payload, result) {
  if (!voiceHistoryEnabled()) { pendingWakeCapture = null; return }
  let commandPcm = null
  try { commandPcm = pcmToBuffer(payload?.pcm) } catch { commandPcm = null }
  if (!commandPcm || !commandPcm.length) return
  const now = Date.now()
  const wake = pendingWakeCapture && now - pendingWakeCapture.at <= 120000 ? pendingWakeCapture : null
  pendingWakeCapture = null
  try {
    const saved = voiceHistoryStore().saveInteraction({
      wakePcm: wake?.pcm || null,
      commandPcm,
      transcript: result?.text || '',
      mode: wake?.mode || 'manual',
      source: wake ? 'wake' : 'manual',
      stt: result,
      at: now,
    })
    if (saved?.ok) {
      lastHistoryEntry = { id: saved.id, at: now }
      logInfo('voice history saved', {
        id: saved.id, mode: wake?.mode || 'manual', hasWake: !!wake,
        transcriptLength: String(result?.text || '').length, commandMs: saved.meta.command.ms,
      })
    }
  } catch (error) {
    logInfo('voice history save failed:', error?.message || String(error))
  }
}

function attachAnswerToVoiceHistory(answer) {
  if (!lastHistoryEntry || !answer || typeof answer.text !== 'string') return
  if (Date.now() - lastHistoryEntry.at > 10 * 60 * 1000) { lastHistoryEntry = null; return }
  try {
    if (voiceHistoryStore().updateInteractionAnswer(lastHistoryEntry.id, answer.text)) lastHistoryEntry = null
  } catch { /* history must never affect answering */ }
}

async function setTtsSettings(payload) {
  const localVoices = speechSvc ? await speechSvc.listLocalVoices() : []
  const next = normalizeTtsSettings(payload, { fallback: savedTtsSettings(), strict: true, localVoices })
  state.tts = next
  state.voiceName = next.edgeVoice // keep the pre-2.4 field meaningful for older tools
  store.save(state)
  logInfo('tts settings saved', next)
  emitConfig()
  return { ok: true, tts: publicTtsSettings(next, { localVoices }) }
}

async function previewTtsSettings(payload) {
  const localVoices = speechSvc ? await speechSvc.listLocalVoices() : []
  const draft = normalizeTtsSettings(payload?.settings, { fallback: savedTtsSettings(), strict: true, localVoices })
  const text = String(payload?.text || '你好，我是 Siri。这是现在的朗读声音。').trim().slice(0, 200)
  if (!text) throw new Error('没有可以试听的内容。')
  return await speechSvc.synthesize({ text, force: true, preview: true }, { autoSpeak: true, ttsSettings: draft })
}

async function calibrateWakeProfile(payload) {
  const result = await kwsSvc.calibrate(payload)
  if (!result || result.ok !== true || !result.profile) throw new Error(result?.message || '校准没有成功，旧设置保持不变。')
  const previous = normalizeKwsProfile(state.kwsProfile)
  const rounds = (previous?.rounds || 0) + 1
  const now = new Date().toISOString()
  const profile = normalizeKwsProfile({
    threshold: result.profile.threshold,
    variantSet: result.profile.variantSet,
    updatedAt: now,
    rounds,
    stats: result.profile.stats,
    personal: previous?.personal || null,
  })
  if (!profile || !Number.isFinite(profile.threshold) || !KWS_VARIANT_SETS.some(v => v.id === profile.variantSet)) {
    throw new Error('校准结果格式无效，旧设置保持不变。')
  }
  state.kwsProfile = profile
  const historyEntry = {
    round: rounds, updatedAt: now, threshold: profile.threshold, variantSet: profile.variantSet,
    ...(profile.stats || {}),
  }
  state.kwsProfileHistory = [...(Array.isArray(state.kwsProfileHistory) ? state.kwsProfileHistory : []), historyEntry].slice(-10)
  store.save(state)
  logInfo('KWS calibrated', {
    rounds, threshold: profile.threshold, variantSet: profile.variantSet, stats: profile.stats,
    analyzedMs: result.evaluation?.analyzedMs,
  })
  const stats = profile.stats
  const message = result.message || `校准完成：命中 ${stats?.positivesDetected ?? 0}/${stats?.positivesTotal ?? 0}，误唤醒 0；已应用阈值 ${profile.threshold}（第 ${rounds} 轮）`
  return { ok: true, applied: true, profile: { ...profile, personal: wakePersonal.publicPersonal(profile.personal || null) }, message, evaluation: result.evaluation || null }
}

// ---------------------------------------------------------------------------
// Siri 2.5 · 个性化唤醒学习（学用户在不同情况下的叫法）
// ---------------------------------------------------------------------------

function scenarioLabelFor(scenario) {
  const found = WAKE_SCENARIOS.find(s => s.id === scenario)
  return found?.label || wakePersonal.SCENARIO_LABELS[scenario] || '你的叫法'
}

function publicLearnedSample(sample, kind) {
  return {
    id: sample.id, kind, scenario: sample.scenario, scenarioLabel: sample.scenarioLabel,
    createdAt: sample.createdAt, ms: sample.ms, frames: sample.frames, source: sample.source,
  }
}

function personalLearnMessage(personal, kind, scenarioLabel, justActivated) {
  if (kind === 'negative') {
    return personal.negatives
      ? `已记住这条反例。现在有 ${personal.negatives} 条反例，能更稳地挡住不像你的声音。`
      : '已记住这条反例。'
  }
  if (justActivated) {
    return `已记住这句「${scenarioLabel}」。现在学过 ${personal.positives} 句、${personal.coveredCount} 种情况，已开启个性化判别：之后会按你的叫法来认「Siri」。`
  }
  if (personal.active) {
    return `已记住这句「${scenarioLabel}」。现在学过 ${personal.positives} 句、${personal.coveredCount} 种情况，我会继续按你的叫法听。`
  }
  const needSamples = Math.max(0, personal.minPositives - personal.positives)
  const needScenes = Math.max(0, personal.minScenarios - personal.coveredCount)
  const missing = []
  if (needSamples > 0) missing.push(`再听 ${needSamples} 句`)
  if (needScenes > 0) missing.push(`再覆盖 ${needScenes} 种情况`)
  return `已记住这句「${scenarioLabel}」。现在有 ${personal.positives} 句、${personal.coveredCount} 种情况；${missing.length ? missing.join('、') + '，' : ''}就可以按你的方式认你了。`
}

async function learnWakeSample(payload) {
  const kind = payload?.kind === 'negative' ? 'negative' : 'positive'
  let scenario = 'negative'
  let scenarioLabel = wakePersonal.SCENARIO_LABELS.negative
  if (kind === 'positive') {
    scenario = String(payload?.scenario || '')
    const meta = WAKE_SCENARIOS.find(s => s.id === scenario)
    if (!meta) throw new Error('没有这种学习情况，请重新选择。')
    scenarioLabel = meta.label
  }
  const pcm = pcmToBuffer(payload?.pcm)
  if (!pcm.length || pcm.length % 2 !== 0) throw new Error('没有收到学习录音，请再录一次。')
  const result = await kwsSvc.extractSample({ pcm, kind, sampleRate: 16000 })
  if (!result?.ok || !result.sample) throw new Error(result?.message || '没有听到可学习的声音，请再录一次。')
  const previous = savedKwsProfile()
  const now = new Date().toISOString()
  const wasActive = !!previous.personal?.active
  const nextPersonal = wakePersonal.addSample(previous.personal || null, result.sample, {
    kind, scenario, scenarioLabel, createdAt: now,
  })
  const profile = normalizeKwsProfile({ ...previous, updatedAt: now, personal: nextPersonal })
  if (!profile?.personal) throw new Error('学习结果无效，旧样本保持不变。')
  state.kwsProfile = profile
  store.save(state)
  try {
    if (voiceHistoryEnabled()) {
      const savedClip = voiceHistoryStore().saveLearning({ sampleKind: kind, scenario, scenarioLabel, pcm, sample: result.sample, at: now })
      if (savedClip?.ok) logInfo('voice history learning saved', { id: savedClip.id, sampleKind: kind, scenario })
    }
  } catch (error) {
    logInfo('voice history learning failed:', error?.message || String(error))
  }
  const publicPersonal = wakePersonal.publicPersonal(profile.personal)
  const justActivated = !wasActive && publicPersonal.active
  const kindLabel = kind === 'negative' ? 'negative' : 'positive'
  const sample = [...profile.personal.positives, ...profile.personal.negatives].reverse().find(s => s.createdAt === now) || null
  const message = personalLearnMessage(publicPersonal, kind, scenarioLabel, justActivated)
  logInfo('KWS personal sample learned', {
    kind, scenario, positives: publicPersonal.positives, negatives: publicPersonal.negatives,
    coveredCount: publicPersonal.coveredCount, active: publicPersonal.active, gateThreshold: publicPersonal.gateThreshold,
    frames: result.sample.frames, ms: result.sample.ms,
  })
  return {
    ok: true, applied: true,
    sample: sample ? publicLearnedSample(sample, kindLabel) : null,
    personal: publicPersonal,
    message,
  }
}

async function resetWakePersonal() {
  const previous = savedKwsProfile()
  const now = new Date().toISOString()
  const next = normalizeKwsProfile({ ...previous, updatedAt: now, personal: null })
  state.kwsProfile = next || defaultKwsProfile()
  store.save(state)
  pendingDailyTemplate = null
  logInfo('KWS personal samples cleared')
  return { ok: true, applied: true, wake: wakeSettingsPublic() }
}

async function setWakePersonalOptions(payload) {
  if (typeof payload?.autoCollect !== 'boolean') throw new Error('日常继续学开关只能是开或关。')
  const previous = savedKwsProfile()
  const personal = wakePersonal.setAutoCollect(previous.personal || null, payload.autoCollect)
  const profile = normalizeKwsProfile({ ...previous, personal })
  if (!profile?.personal) throw new Error('保存学习偏好失败，请再试一次。')
  state.kwsProfile = profile
  store.save(state)
  logInfo('KWS personal options saved', { autoCollect: profile.personal.autoCollect })
  return { ok: true, personal: wakePersonal.publicPersonal(profile.personal) }
}

/** Daily learning: only commit the acoustic template after the user actually follows the wake with a request. */
function maybeCommitDailySample() {
  const pending = pendingDailyTemplate
  pendingDailyTemplate = null
  if (!pending || Date.now() - pending.at > 30000) return
  const profile = savedKwsProfile()
  const personal = profile.personal
  if (!personal?.active || personal.autoCollect === false) return
  try {
    const now = new Date().toISOString()
    const nextPersonal = wakePersonal.addSample(personal, pending.template, {
      kind: 'positive', scenario: 'daily', scenarioLabel: wakePersonal.SCENARIO_LABELS.daily, source: 'daily', createdAt: now,
    })
    const nextProfile = normalizeKwsProfile({ ...profile, updatedAt: now, personal: nextPersonal })
    if (!nextProfile?.personal) return
    state.kwsProfile = nextProfile
    store.save(state)
    logInfo('KWS daily sample learned', {
      positives: nextPersonal.positives.length, coveredCount: wakePersonal.publicPersonal(nextPersonal).coveredCount,
      gateThreshold: nextPersonal.gateThreshold, source: 'daily-wake',
    })
  } catch (error) {
    logInfo('KWS daily sample skipped:', error?.message || String(error))
  }
}

function emit(payload) { winSrv?.send(payload) }

function emitReadySoon() {
  if (readyEmitTimer) return
  readyEmitTimer = setTimeout(() => {
    readyEmitTimer = null
    emit({ kind: 'ready', info: info() })
  }, 160)
}

function emitConfig() {
  emit({ kind: 'config', config: publicConfig() })
  emit({ kind: 'ready', info: info() })
  rebuildTrayMenu()
}

function clearDoneTimers() {
  for (const timer of doneTimers) clearTimeout(timer)
  doneTimers.clear()
}

function scheduleDone(delay = 2600) {
  const timer = setTimeout(() => {
    doneTimers.delete(timer)
    if (activeAskIds.size === 0) emit({ kind: 'status', state: 'done' })
  }, delay)
  doneTimers.add(timer)
}

function publishAnswer(answer) {
  clearDoneTimers()
  attachAnswerToVoiceHistory(answer)
  emit({ kind: 'status', id: answer.id, state: 'answering', detail: null })
  emit({ kind: 'answer', ...answer })
  scheduleDone(2800)
}

// ---------------------------------------------------------------------------
// Brain / speech coordination
// ---------------------------------------------------------------------------

function friendlyBrainError(raw) {
  const message = String(raw || '')
  if (/timed? out|timeout/i.test(message)) return 'DSH 想得有点久。可以简化一点再问我，或者稍后再试。'
  if (/credential|login|sign.?in|unauthor|401|account/i.test(message)) return 'DSH 的登录状态好像失效了，去 Web GUI 重新登录一下，我就能继续回答。'
  if (/network|fetch failed|ECONN|ENOTFOUND|socket/i.test(message)) return '网络好像断了一下。等它回来，我们再继续。'
  return '刚才没接上 DSH。我会再试一次，你也可以再问我一遍。'
}

function stopSpeech(reason = 'stop') {
  speechSvc?.stop()
  emit({ kind: 'stopSpeech', reason })
}

function wireBrain() {
  brainSvc.on('ready', message => {
    logInfo('brain ready:', message.detail || '')
    emit({ kind: 'brainReady', info: info(), detail: message.detail || null })
    emit({ kind: 'status', state: 'ready', detail: 'DSH · 在线' })
    emitReadySoon()
  })
  brainSvc.on('state', () => emitReadySoon())
  brainSvc.on('status', message => {
    if (message.state === 'error') logInfo('brain status error:', message.detail || '')
    emit({ kind: 'status', id: message.id, state: message.state, detail: message.detail || null })
  })
  brainSvc.on('final', message => {
    activeAskIds.delete(message.id)
    if (message.sessionId) {
      state.sessionId = message.sessionId
      store.save(state)
    }
    const text = typeof message.text === 'string' ? message.text.trim() : ''
    if (!text) {
      emit({ kind: 'error', id: message.id, message: '这次没有收到回答。换个问法再试一次好吗？', code: 'dsh-empty' })
      return
    }
    publishAnswer({
      id: message.id,
      text,
      sessionId: message.sessionId || state.sessionId || null,
      ms: Number.isFinite(message.ms) ? message.ms : null,
      local: false,
    })
  })
  brainSvc.on('error', message => {
    if (message.id) activeAskIds.delete(message.id)
    state.sessionId = null
    store.save(state)
    logInfo('brain error:', message.code || '', message.message || '')
    emit({ kind: 'error', id: message.id || null, message: friendlyBrainError(message.message), code: message.code || 'dsh' })
  })
  brainSvc.on('cancelled', message => {
    if (message.id) activeAskIds.delete(message.id)
    state.sessionId = null
    store.save(state)
    emit({ kind: 'cancelled', id: message.id })
  })
  brainSvc.on('exit', ({ unexpected, wasReady }) => {
    logInfo('brain exit event', { unexpected, wasReady })
    emitReadySoon()
  })
}

/** Siri 2.5 · 固定短语动作：main 先按用户自定义短语匹配，命中即走安全本地动作。 */
async function runPhraseAction(id, hit) {
  const action = phrases.getPhraseAction(hit?.actionId)
  if (!action) return null
  activeAskIds.delete(id)
  if (action.id === 'newConversation') {
    // 重置 DSH 会话与在途请求；当前的短语答复随后由 publishAnswer 发出。
    clearDoneTimers()
    stopSpeech('new-session')
    brainSvc.cancelAll()
    state.sessionId = null
    store.save(state)
    for (const pendingId of [...activeAskIds]) {
      activeAskIds.delete(pendingId)
      emit({ kind: 'cancelled', id: pendingId })
    }
    brainSvc.newSession()
  }
  logInfo('routed to phrase action', { action: action.id, phrase: hit.phrase })
  publishAnswer({
    id,
    text: action.reply,
    sessionId: state.sessionId || null,
    ms: 0,
    local: true,
    skillId: 'phrases',
    action: action.id,
    actionId: action.id,
  })
  return { id, local: true, action: action.id, skillId: 'phrases' }
}

async function handleAsk(payload) {
  const text = String(payload?.text || '').trim()
  if (!text) throw new Error('说点什么吧，我在听。')
  if (text.length > 4000) throw new Error('这段话有点长，精简到 4000 字以内再发给我好吗？')
  // Siri 2.5：刚才若是一次带特征模板的日常唤醒，用户又确实接着发了指令，
  // 这才把那次的声音特征留作新的“日常叫醒”样本（原音频仍不落盘）。
  try { maybeCommitDailySample() } catch (error) { logInfo('KWS daily sample skipped:', error?.message || String(error)) }
  const id = crypto.randomUUID()
  activeAskIds.add(id)
  clearDoneTimers()

  // 固定短语动作优先于通用技能/DSH；用户自定义短语可以覆盖普通指令。
  try {
    const phraseHit = phrases.matchPhraseAction(text, state.phraseSettings)
    if (phraseHit) {
      const result = await runPhraseAction(id, phraseHit)
      if (result) return result
    }
  } catch (error) {
    logInfo('phrase action failed:', error?.message || String(error))
  }

  if (automation) {
    let local = null
    try {
      local = await automation.handle(text, { source: 'desktop' })
    } catch (error) {
      logInfo('automation failed:', error?.message || error)
      logSkills.error('automation failed:', error?.stack || String(error))
    }
    if (!activeAskIds.has(id)) return { id, cancelled: true }
    if (local && local.handled && local.answer) {
      logInfo('routed to local fast path', { skillId: local.skillId || null, ms: local.ms ?? null })
      publishAnswer({
        id,
        text: String(local.answer),
        sessionId: state.sessionId || null,
        ms: Number.isFinite(local.ms) ? local.ms : null,
        local: true,
        skillId: local.skillId || null,
      })
      return { id, local: true, skillId: local.skillId || null }
    }
    if (local && local.fallbackToDsh) {
      logInfo('local fast path deferred to DSH', { skillId: local.skillId || null, reason: local.reason || null, ms: local.ms ?? null })
    }
  }

  if (!activeAskIds.has(id)) return { id, cancelled: true }
  logInfo('routed to DSH desktop agent', { chars: text.length })
  emit({ kind: 'status', id, state: 'thinking', detail: null })
  brainSvc.ask({ id, text, sessionId: state.sessionId || undefined })
  return { id, queued: true }
}

function cancelActiveAsk() {
  stopSpeech('cancel')
  clearDoneTimers()
  brainSvc.cancelAll()
  for (const id of [...activeAskIds]) {
    activeAskIds.delete(id)
    emit({ kind: 'cancelled', id })
  }
  state.sessionId = null
  store.save(state)
  return { ok: true }
}

function newSession() {
  stopSpeech('new-session')
  clearDoneTimers()
  state.sessionId = null
  store.save(state)
  brainSvc.cancelAll()
  for (const id of [...activeAskIds]) {
    activeAskIds.delete(id)
    emit({ kind: 'cancelled', id })
  }
  brainSvc.newSession()
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Wake / auto-hide / preferences
// ---------------------------------------------------------------------------

function expandFromSystem(reason, { command = null, source = 'system' } = {}) {
  if (!winSrv || winSrv.isLaunching()) return { expanded: false, launching: true }
  const wasHidden = winSrv.showOrb().wasHidden
  // 语音唤醒即使灵珠还看得见（只是心语幕收拢了）也必须通知渲染层：
  // 只展开面板而不播放轻铃/开始聆听，是“说 Siri 没反应”的一个隐蔽来源。
  if (wasHidden || command !== null || source === 'voice') {
    winSrv.send({ kind: 'wake', reason, source, command: command || null, fromHidden: wasHidden })
  }
  const res = winSrv.expandPanel(reason)
  return { ...res, wasHidden }
}

function toggleFromSystem() {
  if (!winSrv || winSrv.isLaunching()) return
  if (winSrv.isExpanded()) winSrv.collapsePanel('toggle')
  else expandFromSystem('hotkey', { source: 'hotkey' })
}

/** Tray "Siri 设置…": show the veil (after any launch flight) and ask the renderer to open settings. */
function openSettingsFromTray() {
  if (!winSrv) return
  if (winSrv.isLaunching()) { pendingOpenSettings = true; return }
  winSrv.showOrb()
  winSrv.expandPanel('settings')
  winSrv.send({ kind: 'openSettings' })
}

function handleWakeDetected(payload) {
  if (!state.wakeEnabled) return { ignored: true, reason: 'wake-disabled' }
  const wakeProfileNow = savedKwsProfile()
  const incomingTemplate = payload?.personalTemplate
  pendingDailyTemplate = incomingTemplate && wakeProfileNow.personal?.active && wakeProfileNow.personal.autoCollect !== false
    ? { template: incomingTemplate, at: Date.now() }
    : null
  if (typeof payload?.wakeAudioBase64 === 'string' && payload.wakeAudioBase64.length > 0 && payload.wakeAudioBase64.length <= 500000) {
    try {
      const wakePcm = Buffer.from(payload.wakeAudioBase64, 'base64')
      if (wakePcm.length >= 2) pendingWakeCapture = { pcm: wakePcm, at: Date.now(), mode: 'legacy' }
    } catch { /* ignore malformed legacy wake audio */ }
  }
  let command = String(payload?.command || '').trim().slice(0, 1500)
  command = command.replace(/^[,，、。.!！?？\s]+/, '').trim()
  if (winSrv.isLaunching()) {
    // 起飞慢动画约 4 秒；用户很可能在刚点开/刚启动时就开口。不要丢掉这次唤醒，
    // 先记下（多次只保留最新），落地后立刻展开并交给正常语音流程。
    pendingWakeDuringLaunch = {
      command,
      transcript: String(payload?.transcript || '').slice(0, 300),
      at: Date.now(),
    }
    logInfo('wake queued during launch', { command: command || '(listen)', transcript: String(payload?.transcript || '').slice(0, 120) })
    return { queued: true, reason: 'launching' }
  }
  logInfo('wake detected', { command: command || '(listen)', transcript: String(payload?.transcript || '').slice(0, 120) })
  return expandFromSystem('voice', { command: command || null, source: 'voice' })
}

function setAutoSpeak(enabled) {
  state.autoSpeak = !!enabled
  store.save(state)
  if (!state.autoSpeak) stopSpeech('muted')
  emitConfig()
  return publicConfig()
}

function setWakeEnabled(enabled) {
  state.wakeEnabled = !!enabled
  store.save(state)
  logInfo('wake listening', state.wakeEnabled ? 'enabled' : 'disabled')
  emitConfig()
  return { wakeEnabled: state.wakeEnabled }
}

function setAutoHideEnabled(enabled) {
  state.autoHideEnabled = !!enabled
  store.save(state)
  logInfo('auto-hide', state.autoHideEnabled ? 'enabled' : 'disabled')
  emitConfig()
  return { autoHideEnabled: state.autoHideEnabled }
}

function setMotionPreset(presetKey) {
  const wanted = String(presetKey || '')
  if (!getMotionPreset(wanted)) throw new Error('未知的动画速率选项。')
  const motion = applyMotionPreset(config, wanted)
  state.motionPreset = motion.preset
  store.save(state)
  logInfo('motion preset', { preset: motion.preset, scale: motion.scale, timings: { ...config.timing } })
  emitConfig()
  return { ok: true, motion }
}

// ---------------------------------------------------------------------------
// Tray / hotkeys / misc system glue
// ---------------------------------------------------------------------------

function trayIcon() {
  const candidates = [
    path.join(ROOT, 'assets', 'tray.png'),
    path.join(ROOT, 'assets', 'icon.png'),
    path.join(ROOT, 'src', 'renderer', 'assets', 'tray.png'),
  ]
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue
      const image = nativeImage.createFromPath(candidate)
      if (!image.isEmpty()) return image.resize({ width: 32, height: 32, quality: 'best' })
    } catch { /* next */ }
  }
  return nativeImage.createEmpty()
}

function rebuildTrayMenu() {
  if (!tray) return
  const expanded = !!winSrv?.isExpanded()
  const menu = Menu.buildFromTemplate([
    { label: expanded ? '收拢心语幕' : '唤醒 Siri', click: () => toggleFromSystem() },
    { label: '从开始菜单重新浮现', click: () => relaunchFromStart() },
    { type: 'separator' },
    { label: '新的对话', click: () => { const r = expandFromSystem('tray-new', { source: 'tray' }); if (r.expanded) newSession(); else newSession() } },
      { label: 'Siri 设置…', click: () => { try { openSettingsFromTray() } catch (error) { logInfo('open settings failed:', error?.message || error) } } },
      { label: '打开语音历史文件夹', click: () => { openVoiceHistoryFolder().catch(error => logInfo('open history folder failed:', error?.message || error)) } },
    { label: '自动朗读回答', type: 'checkbox', checked: !!state.autoSpeak, click: item => setAutoSpeak(item.checked) },
    { label: '语音唤醒「Siri」', type: 'checkbox', checked: !!state.wakeEnabled, click: item => setWakeEnabled(item.checked) },
    { label: '空闲自动隐藏', type: 'checkbox', checked: !!state.autoHideEnabled, click: item => setAutoHideEnabled(item.checked) },
    {
      label: '动画速率',
      submenu: config.motion.presets.map(preset => ({
        label: `${preset.label} · ${preset.scale.toFixed(1)}×${preset.key === config.motion.defaultPreset ? '（默认）' : ''}`,
        type: 'radio',
        checked: config.motion.preset === preset.key,
        click: () => {
          try { setMotionPreset(preset.key) } catch (error) { logInfo('set motion preset failed:', error?.message || error) }
        },
      })),
    },
    { type: 'separator' },
    { label: '打开渡口 DOCK', click: () => openDock() },
    { label: '退出 Siri', click: () => quitApp() },
  ])
  tray.setContextMenu(menu)
}

function createTray() {
  try {
    tray = new Tray(trayIcon())
    tray.setToolTip('Siri · 说「Siri」就能唤醒')
    tray.on('click', () => toggleFromSystem())
    tray.on('double-click', () => { if (winSrv && !winSrv.isExpanded()) expandFromSystem('tray') })
    rebuildTrayMenu()
  } catch (error) { logInfo('tray creation failed:', error?.message || error) }
}

function registerHotkeys() {
  registeredHotkeys = []
  for (const accelerator of config.hotkeys) {
    try {
      if (globalShortcut.register(accelerator, () => toggleFromSystem())) registeredHotkeys.push(accelerator)
    } catch (error) { logInfo('hotkey failed:', accelerator, error?.message || error) }
  }
  logInfo('registered hotkeys:', registeredHotkeys)
}

function openDock() {
  try {
    const links = 'D:\\zjc20\\Documents\\deepseek\\portal\\data\\access-links.txt'
    let target = 'http://127.0.0.1:3090/'
    if (fs.existsSync(links)) {
      const line = fs.readFileSync(links, 'utf8').split(/\r?\n/).find(value => /^\s*Local\s*:\s*https?:\/\//i.test(value))
      if (line) target = line.replace(/^\s*Local\s*:\s*/i, '').trim()
    }
    shell.openExternal(target)
  } catch (error) { logInfo('openDock failed:', error?.message || error) }
}

// ---------------------------------------------------------------------------
// IPC router
// ---------------------------------------------------------------------------

function bootstrapPayload() {
  const display = screen.getPrimaryDisplay()
  const w = winSrv.describe()
  return {
    version: app.getVersion(),
    info: info(),
    launching: w.launching && !w.flightStarted,
    launch: w.launching || !w.flightStarted,
    hidden: w.hidden,
    expanded: w.expanded,
    anchor: w.anchor,
    config: publicConfig(),
    timing: { ...config.timing },
    screen: {
      width: display.workArea.width,
      height: display.workArea.height,
      scaleFactor: display.scaleFactor,
      bounds: display.bounds,
      workArea: display.workArea,
    },
    sessionId: state.sessionId,
    launchCount: state.launchCount,
    paths: { stateDir, logsDir, workspaceDir },
  }
}

async function handleCall(type, payload) {
  switch (type) {
    case 'bootstrap':
      return bootstrapPayload()
    case 'rendererReady':
      winSrv.markRendererReady(info())
      return { ok: true }
    case 'expand':
      return winSrv.expandPanel(payload?.reason || 'user')
    case 'collapse':
      // Renderer finished its slow retreat animation before asking to shrink.
      return winSrv.collapsePanel(payload?.reason || 'renderer', { notifyRenderer: false })
    case 'toggle':
      toggleFromSystem()
      return { ok: true, expanded: winSrv.isExpanded() }
    case 'ask':
      return await handleAsk(payload)
    case 'cancel':
      return cancelActiveAsk()
    case 'newSession':
      return newSession()
    case 'retryBrain':
      brainSvc.retry()
      return { ok: true }
    case 'transcribe': {
      const result = await sttSvc.transcribe(payload)
      if (payload?.source === 'command') recordVoiceInteraction(payload, result)
      return result
    }
    case 'wakeStart': {
      return await kwsSvc.wakeStart(savedKwsProfile(), { history: voiceHistoryEnabled() })
    }
    case 'wakeFeed': {
      const feedResult = await kwsSvc.wakeFeed(payload)
      if (feedResult && feedResult.wakeAudio) {
        if (feedResult.keyword && voiceHistoryEnabled()) {
          try {
            const pcm = Buffer.from(feedResult.wakeAudio.pcm16base64, 'base64')
            if (pcm.length >= 2) pendingWakeCapture = { pcm, at: Date.now(), mode: 'kws' }
          } catch { /* ignore malformed wake audio */ }
        }
        delete feedResult.wakeAudio
      }
      return feedResult
    }
    case 'speak':
      return await speechSvc.synthesize(payload, { autoSpeak: state.autoSpeak, ttsSettings: savedTtsSettings() })
    case 'getSettings':
      return await getSettingsPayload()
    case 'setTtsSettings':
      return await setTtsSettings(payload)
    case 'ttsPreview':
      return await previewTtsSettings(payload)
    case 'kwsCalibrate':
      return await calibrateWakeProfile(payload)
    case 'kwsLearnSample':
      return await learnWakeSample(payload)
    case 'kwsResetPersonal':
      return await resetWakePersonal()
    case 'kwsSetPersonalOptions':
      return await setWakePersonalOptions(payload)
    case 'setPhraseActions':
      return await setPhraseActions(payload)
    case 'setVoiceHistoryEnabled':
      return await setVoiceHistoryEnabled(payload)
    case 'clearVoiceHistory':
      return await clearVoiceHistory()
    case 'openVoiceHistoryFolder':
      return await openVoiceHistoryFolder()
    case 'stopSpeech':
      stopSpeech(payload?.reason || 'user')
      return { ok: true }
    case 'setAutoSpeak':
      return setAutoSpeak(payload?.enabled)
    case 'setWakeEnabled':
      return setWakeEnabled(payload?.enabled)
    case 'setAutoHideEnabled':
      return setAutoHideEnabled(payload?.enabled)
    case 'setMotionPreset':
      return setMotionPreset(payload?.preset)
    case 'setHitRegions':
      return winSrv.setHitRegions(payload)
    case 'dragStart':
      return winSrv.dragStart()
    case 'dragEnd':
      return winSrv.dragEnd()
    case 'wakeDetected':
      return handleWakeDetected(payload)
    case 'wakeError':
      lastWakeError = String(payload?.message || '').slice(0, 300) || '语音唤醒不可用'
      logInfo('wake error:', lastWakeError)
      emitReadySoon()
      return { ok: true }
    case 'hideOrb':
      return winSrv.hideOrb(payload?.reason || 'auto', { force: !!payload?.force, instant: !!payload?.instant })
    case 'getStatus':
      return { ...info(), services: container?.status() || {} }
    case 'relaunch':
      relaunchFromStart()
      return { ok: true }
    case 'openDock':
      openDock()
      return { ok: true }
    case 'quit':
      quitApp()
      return { ok: true }
    default:
      throw new Error(`未知操作：${String(type)}`)
  }
}

function registerIpc() {
  ipcMain.handle('siri:call', async (_event, type, payload) => {
    try {
      return await handleCall(String(type || ''), payload)
    } catch (error) {
      const message = String(error?.message || error)
      logInfo('IPC error:', String(type), message)
      throw new Error(message)
    }
  })
  ipcMain.on('siri:call-async', (_event, type, payload) => {
    handleCall(String(type || ''), payload).catch(error => logInfo('IPC async error:', String(type), error?.message || error))
  })
}

// ---------------------------------------------------------------------------
// Actions that cross services
// ---------------------------------------------------------------------------

function relaunchFromStart() {
  if (!winSrv || !winSrv.win || winSrv.win.isDestroyed()) return
  stopSpeech('relaunch')
  if (!winSrv.rendererReady) return
  winSrv.relaunchFromStart()
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

let logInfo = () => {}
let logSkills

function installPermissionHandlers() {
  try {
    const ses = session.defaultSession
    const allowed = ['media', 'microphone', 'audioCapture']
    ses.setPermissionRequestHandler((webContents, permission, callback) => {
      const ok = webContents === winSrv?.win?.webContents && allowed.includes(permission)
      logInfo('permission request', { permission, allowed: ok })
      callback(ok)
    })
    ses.setPermissionCheckHandler((webContents, permission) => {
      return webContents === winSrv?.win?.webContents && allowed.includes(permission)
    })
  } catch (error) { logInfo('permission handler failed:', error?.message || error) }
}

function initializeAutomation() {
  try {
    const mod = require('./main/automation/index.cjs')
    const create = mod.createAutomation || mod.create
    if (typeof create !== 'function') throw new Error('automation module has no createAutomation export')
    automation = create({
      config: config.automation,
      logger: logSkills,
      userSkillsDir: path.join(stateDir, 'skills'),
    })
    automationService = {
      start() { logSkills.info('automation ready', { skills: automation.registry?.list?.().map(s => s.id) || [] }) },
      stop() {},
      health() { return { skills: automation.registry?.list?.().map(s => s.id) || [], userSkillsDir: path.join(stateDir, 'skills') } },
    }
    logInfo('automation loaded')
  } catch (error) {
    automation = null
    automationService = { start() {}, stop() {}, health() { return { error: String(error?.message || error) } } }
    logInfo('automation unavailable:', error?.code || '', error?.message || error)
  }
}

async function boot() {
  resolvePaths()
  config = buildConfig(process.env)
  logger = createLogger({ logDir: logsDir, debug: !!process.env.SIRI_DEBUG })
  logInfo = logger.info
  logSkills = logger.child(logger.files.skills)
  store = new JsonStore(path.join(stateDir, 'state.json'), defaultState(config), logger)
  state = store.load()
  // 动效速率：运行时可从心语幕底部 / 托盘切换并持久化。有效的
  // SIRI_MOTION_PRESET（测试/调试）只覆盖本次运行；否则用 state.json 里的选择。
  const envMotion = getMotionPreset(process.env.SIRI_MOTION_PRESET)
  const chosenMotion = envMotion?.key || (getMotionPreset(state.motionPreset) ? state.motionPreset : config.motion.defaultPreset)
  state.motionPreset = chosenMotion
  applyMotionPreset(config, chosenMotion)
  if (state.brainGeneration !== BRAIN_GENERATION) {
    if (state.sessionId) logInfo('DSH preset upgraded; dropping the legacy chat-only session once')
    state.brainGeneration = BRAIN_GENERATION
    state.sessionId = null
  }
  if (!state.voiceName) state.voiceName = config.voice.defaultVoice
  state.tts = normalizeTtsSettings(state.tts, {
    fallback: { ...DEFAULT_TTS_SETTINGS, edgeVoice: state.voiceName || config.voice.defaultVoice },
    strict: false,
  })
  state.voiceName = state.tts.edgeVoice
  state.kwsProfile = normalizeKwsProfile(state.kwsProfile)
  if (!Array.isArray(state.kwsProfileHistory)) state.kwsProfileHistory = []
  state.phraseSettings = phrases.normalizePhraseSettings(state.phraseSettings, { strict: false })
  state.voiceHistory = normalizeVoiceHistorySettings(state.voiceHistory, { strict: false })
  try { if (state.voiceHistory.enabled) voiceHistoryStore().ensureDirs() } catch { /* history is best-effort */ }
  if (typeof state.wakeEnabled !== 'boolean') state.wakeEnabled = config.wake.enabledByDefault
  if (typeof state.autoHideEnabled !== 'boolean') state.autoHideEnabled = true
  if (process.env.SIRI_WAKE_ENABLED === '0' || process.env.SIRI_WAKE_ENABLED === 'false') state.wakeEnabled = false
  if (process.env.SIRI_WAKE_ENABLED === '1' || process.env.SIRI_WAKE_ENABLED === 'true') state.wakeEnabled = true
  if (process.env.SIRI_AUTO_HIDE_ENABLED === '0') state.autoHideEnabled = false
  logInfo(`=== Siri ${app.getVersion()} starting; electron=${process.versions.electron}; node=${NODE_EXE}; dshRepo=${DSH_REPO} ===`)
  logInfo('motion preset', { preset: config.motion.preset, scale: config.motion.scale, timings: { ...config.timing } })

  const argv = process.argv
  const autostart = argv.includes('--autostart')
  const quietLaunch = argv.includes('--no-launch-animation')
  const initialHidden = autostart || argv.includes('--hidden')
  const initialLaunch = !autostart && !quietLaunch
  state.launchCount = (Number(state.launchCount) || 0) + 1
  state.lastLaunchAt = new Date().toISOString()
  store.save(state)

  winSrv = new WindowService({
    BrowserWindow, screen, root: ROOT, config, state, log: logInfo,
    initialLaunch, initialHidden,
    onAnchorChange: () => store.save(state),
  })
  winSrv.on('state', () => {
    rebuildTrayMenu()
    if (pendingOpenSettings && !winSrv.isLaunching()) {
      pendingOpenSettings = false
      setImmediate(() => {
        try { openSettingsFromTray() } catch (error) { logInfo('open queued settings failed:', error?.message || error) }
      })
    }
    if (pendingWakeDuringLaunch && !winSrv.isLaunching()) {
      const queued = pendingWakeDuringLaunch
      pendingWakeDuringLaunch = null
      if (state.wakeEnabled && Date.now() - queued.at < 10000) {
        logInfo('launch landed; delivering queued wake', { waitedMs: Date.now() - queued.at, command: queued.command || '(listen)' })
        setImmediate(() => {
          try { handleWakeDetected(queued) } catch (error) { logInfo('queued wake failed:', error?.message || error) }
        })
      }
    }
  })
  winSrv.on('renderer-log', line => logger.child(logger.files.renderer).raw(line))
  winSrv.on('collapsed', ({ reason }) => {
    if (reason !== 'relaunch') stopSpeech(reason)
  })
  const unused = 0 // keep the collapsed event handler above obvious to readers
  void unused

  brainSvc = new BrainService({
    nodeExe: NODE_EXE,
    script: path.join(ROOT, 'src', 'brain.mjs'),
    cwd: ROOT,
    env: childEnv(),
    logFile: logger.child(logger.files.brain),
    log: logInfo,
    watchdogMs: 240000,
  })
  wireBrain()
  sttSvc = new SttService({
    nodeExe: NODE_EXE,
    script: path.join(ROOT, 'src', 'voice', 'stt-worker.mjs'),
    cwd: ROOT,
    env: childEnv(),
    logFile: logger.child(logger.files.stt),
    log: logInfo,
  })
  sttSvc.on('state', () => emitReadySoon())
  sttSvc.on('ready', message => {
    emit({ kind: 'sttReady', info: info(), detail: message.model || null })
    emitReadySoon()
  })
  kwsSvc = new KwsService({
    nodeExe: NODE_EXE,
    script: path.join(ROOT, 'src', 'voice', 'kws-worker.mjs'),
    cwd: ROOT,
    env: childEnv(),
    logFile: logger.child(logger.files.kws),
    log: logInfo,
  })
  kwsSvc.on('state', () => emitReadySoon())
  kwsSvc.on('ready', message => {
    logInfo('KWS ready', { engine: message.engine, model: message.model, threshold: message.threshold, keywords: message.keywordsCount, loadMs: message.loadMs })
    emitReadySoon()
  })
  kwsSvc.on('exit', ({ code, signal }) => logInfo('KWS exit', { code, signal }))
  speechSvc = new SpeechService({ root: ROOT, log: logInfo, maxChars: config.voice.maxSpeechChars })
  initializeAutomation()

  container = new ServiceContainer({ logger })
  container.register('window', winSrv)
  container.register('brain', brainSvc)
  container.register('speech', speechSvc)
  container.register('automation', automationService, { dependencies: ['window'] })
  container.register('stt', sttSvc)
  container.register('kws', kwsSvc)
  sttSvc.on('state', () => emitReadySoon())

  installPermissionHandlers()
  registerIpc()
  createTray()
  registerHotkeys()
  await container.startAll()
}

function cleanup() {
  if (cleanedUp) return
  cleanedUp = true
  quitting = true
  clearDoneTimers()
  if (readyEmitTimer) { clearTimeout(readyEmitTimer); readyEmitTimer = null }
  try { globalShortcut.unregisterAll() } catch { /* ignore */ }
  try { winSrv?.destroy() } catch { /* ignore */ }
  try { brainSvc?.stop() } catch { /* ignore */ }
  try { sttSvc?.stop() } catch { /* ignore */ }
  try { kwsSvc?.stop() } catch { /* ignore */ }
  try { speechSvc?.stop() } catch { /* ignore */ }
  try { tray?.destroy(); tray = null } catch { /* ignore */ }
}

function quitApp() {
  if (quitting) return
  quitting = true
  cleanup()
  app.quit()
}

app.on('second-instance', () => {
  if (!app.isReady() || !winSrv) return
  setImmediate(() => relaunchFromStart())
})

app.whenReady().then(async () => {
  try { await boot() } catch (error) {
    console.error('[siri] boot failed', error)
    try { logger?.error('boot failed:', error?.stack || String(error)) } catch { /* ignore */ }
    app.quit()
  }
})

app.on('before-quit', () => { quitting = true; cleanup() })
app.on('will-quit', () => { cleanup() })
app.on('window-all-closed', () => { /* tray keeps Siri alive */ })
app.on('activate', () => { if (winSrv && !winSrv.isExpanded()) toggleFromSystem() })

process.on('uncaughtException', error => { try { logInfo('uncaughtException:', error?.stack || String(error)) } catch { /* ignore */ } })
process.on('unhandledRejection', error => { try { logInfo('unhandledRejection:', error?.stack || String(error)) } catch { /* ignore */ } })
