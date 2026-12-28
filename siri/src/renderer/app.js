// Siri · app.js
// 应用控制器：adapter（window.siri / mock）、状态机、心语幕、墨入显现、语音采集联动、可访问性。
// 纯静态经典脚本；不引任何外部资源。

// 经典脚本按序加载：services/wake.js → services/wake-kws.js → voice.js → mock.js → orb.js → app.js
(() => {
'use strict';
const { OrbEngine } = window.SiriOrb;
const { VoiceIO } = window.SiriVoice;
const { createMockBridge } = window.SiriMock;
const SiriWake = window.SiriWake || null;
const SiriWakeKws = window.SiriWakeKws || null;
const SiriSettingsUI = window.SiriSettingsUI || null;

/* ==========================================================================
 * 0. 基础工具
 * ========================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Siri 2.6 · 「The.」噪声幻觉防护（纯函数，预览可直接调用） */
const NOISE_TRANSCRIPT_NOTE = '刚才只录到一点杂音，没听清。等轻音结束后再说一遍，好吗？';
const NOISE_SINGLE_WORDS = new Set(['the', 'a', 'an', 'uh', 'um', 'hmm', 'mm', 'you']);
// `fallbackUsed` means the STT VAD found no speech and SenseVoice decoded the
// whole clip anyway. Short Latin fragments are then usually hallucinations, but
// keep common short English commands (and every Chinese command) usable.
const SHORT_COMMAND_WORDS = new Set([
  'stop', 'hide', 'open', 'close', 'quit', 'exit', 'play', 'pause', 'mute', 'help',
  'time', 'date', 'next', 'back', 'home', 'new', 'yes', 'no', 'ok', 'okay', 'bye',
]);

function compactNoiseTranscript(text) {
  return String(text == null ? '' : text).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function isLikelyNoiseTranscript(text, meta = {}) {
  const raw = String(text == null ? '' : text).normalize('NFKC').trim();
  if (!raw) return true;
  const compact = compactNoiseTranscript(raw);
  if (!compact) return true;
  if (NOISE_SINGLE_WORDS.has(compact)) return true;
  const info = meta && typeof meta === 'object' ? meta : {};
  if (info.silence === true) return true;
  if (info.fallbackUsed && compact.length <= 4) {
    if (/\p{Script=Han}/u.test(raw)) return false;
    if (SHORT_COMMAND_WORDS.has(compact)) return false;
    return true;
  }
  return false;
}
if (typeof window !== 'undefined') {
  window.__siriNoiseGuard = {
    isLikelyNoiseTranscript,
    compactNoiseTranscript,
    NOISE_TRANSCRIPT_NOTE,
  };
}

const MOCK_MODE = !window.siri;
const bridge = window.siri || createMockBridge();

const els = {
  app: $('#app'),
  veil: $('#veil'),
  head: $('.veil__head'),
  thread: $('#thread'),
  dock: $('.dock'),
  orbStage: $('#orb-stage'),
  orbCanvas: $('#orb-canvas'),
  input: $('#input'),
  composer: $('#composer'),
  micBtn: $('#btn-mic'),
  micIcon: $('#mic-icon'),
  sendBtn: $('#btn-send'),
  speakBtn: $('#btn-speak'),
  speakIcon: $('#speak-icon'),
  speakLabel: $('#speak-label'),
  newBtn: $('#btn-new'),
  settingsBtn: $('#btn-settings'),
  collapseBtn: $('#btn-collapse'),
  motionSelect: $('#motion-select'),
  motionControl: $('#motion-control'),
  statusLabel: $('#status-label'),
  linkLabel: $('#link-label'),
  sonarCanvas: $('#sonar-canvas'),
  sonarLabel: $('#sonar-label'),
  live: $('#live'),
  toast: $('#toast'),
};

const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

const STATUS_TEXT = {
  idle: '静候',
  hover: '静候',
  listening: '聆听中',
  recognizing: '辨认中',
  thinking: '凝神',
  answering: '落笔',
  speaking: '低语',
  error: '气息微沉',
};

const SONAR_TEXT = {
  idle: '声纹静默',
  hover: '声纹静默',
  listening: '正在聆听…',
  recognizing: '辨认中…',
  thinking: '思绪流转',
  answering: '字句成形',
  speaking: 'Siri 低语',
  error: '气息微沉',
};

const PONDER_TEXT = {
  warming: '正在唤醒远方的思绪',
  thinking: '让我想一想',
  answering: '光正在聚拢成句子',
  recognizing: '正在辨认你的声音',
};

/* ==========================================================================
 * Siri 2.2 · 动效速率（动画时长相对 2.1 的倍率）
 * 四档：normal 标准 1.0× / gentle 舒缓 1.4× / slow 很慢 1.9×（默认）/ slowest 极慢 2.8×。
 * main 通过 bootstrap(config.motion + config.timing) 与 config 事件下发权威值；
 * 这里的同值默认值用于 main 尚未更新时的兜底，以及首帧前的 :root CSS 默认。
 * ========================================================================== */
const FALLBACK_MOTION_PRESETS = Object.freeze([
  Object.freeze({ key: 'normal', label: '标准', scale: 1.0 }),
  Object.freeze({ key: 'gentle', label: '舒缓', scale: 1.4 }),
  Object.freeze({ key: 'slow', label: '很慢', scale: 1.9 }),
  Object.freeze({ key: 'slowest', label: '极慢', scale: 2.8 }),
]);
const FALLBACK_MOTION = Object.freeze({ preset: 'slow', scale: 1.9 });
// 与 src/main/core/config.cjs 的 2.1 基线一致，再按默认倍率 1.9 预缩放（main 未更新时的兜底）。
const MOTION_TIMING_KEYS = Object.freeze(['flightMs', 'flightDelayMs', 'relaunchBirthDelayMs', 'relaunchFlightMs', 'windowShrinkDelayMs', 'orbFadeMs']);
const FALLBACK_MOTION_TIMING = Object.freeze({
  flightMs: 6460, flightDelayMs: 798, relaunchBirthDelayMs: 1710, relaunchFlightMs: 6080,
  windowShrinkDelayMs: 1292, orbFadeMs: 3420,
});
// CSS 动效时长的 2.1 基线（ms）。applyMotion 按倍率四舍五入后写入 :root 的 --m-<name>。
// 其它位置（style.css :root 静态默认值）保存的是这些基线 × 1.9，保证 JS 设置前的首帧也不跳变。
const MOTION_CSS_BASE = Object.freeze({
  'orb-focus': 250,
  'tether-opacity': 720, 'tether-opacity-delay': 140,
  'tether-line': 1350, 'tether-line-delay': 180, 'tether-line-delay2': 320, 'tether-line-delay3': 400,
  'tether-dot': 4800, 'tether-dot-delay2': 1200, 'tether-dot-delay3': 2100,
  'tether-dot-opacity': 1150, 'tether-dot-opacity-delay': 900,
  'veil-open-clip': 1020, 'veil-open-transform': 960, 'veil-open-opacity': 480,
  'veil-close-clip': 580, 'veil-close-transform': 580, 'veil-close-opacity': 400,
  'veil-close-opacity-delay': 60, 'veil-close-visibility-delay': 640,
  'veil-content-opacity': 720, 'veil-content-transform': 900, 'veil-content-delay': 320,
  'veil-content-transform-delay': 280, 'veil-thread-delay': 380, 'veil-dock-delay': 500,
  'veil-content-close-opacity': 340, 'veil-content-close-transform': 400,
  'aurora': 22000, 'sigil-orbit': 12000,
  'status-transition': 400,
  'dot-breath-answering': 2400, 'dot-breath-speaking': 1700, 'dot-breath-listening': 1500,
  'blank-in': 1050,
  'prompt-transition': 360, 'prompt-color': 300, 'prompt-icon-transform': 500,
  'turn-in': 820,
  'turn-mark-transition': 600, 'turn-mark-opacity': 500,
  'turn-meta-opacity': 600, 'turn-meta-delay': 100,
  'ink-ad-fallback': 720,
  'star-pulse': 3200, 'pond-star': 2250, 'pond-star-delay2': 180, 'pond-star-delay3': 360,
  'shimmer': 3900, 'pond-dot': 1800, 'pond-dot-delay2': 160, 'pond-dot-delay3': 320,
  'retry-transition': 300, 'retry-transform': 250,
  'ghost-transition': 280, 'ghost-transform': 250,
  'composer-transition': 360, 'round-transform': 300, 'round-transition': 340,
  'mic-icon-transform': 360, 'mic-pulse': 2500,
  'placeholder-transition': 300, 'toast-opacity': 350, 'toast-transform': 400,
});
const MOTION_INK_SAMPLE = '今晚可以给自己留二十分钟，做一件「没有用」的事。\n\n泡一杯热茶，把手机放到另一个房间，读几页一直想读却没翻开的书。';

const state = {
  expanded: false,
  expanding: false,
  closing: false,
  brain: 'idle',            // idle | warming | thinking | answering | done | error
  brainReady: false,
  sttReady: false,
  info: null,
  recording: false,
  transcribing: false,
  autoSpeak: true,
  speaking: false,
  speakPending: false,
  speakSeq: 0,
  revealing: false,
  revealSeq: 0,
  revealTimer: 0,
  revealTurnEl: null,
  turns: [],
  lastQuestion: null,
  lastError: null,
  autoScroll: true,
  hoverOrb: false,
  dragActive: false,
  forcedVisual: null,       // mock 截图/自测用
  visual: 'idle',
  ponderingEl: null,
  ponderingText: null,
  recStartedAt: 0,
  sessionSeq: 0,
  expandFallback: 0,
  seq: 0,
  lastRevealScroll: 0,
  // --- Siri 2.0: wake word / idle hiding / slow motion ---
  wakeEnabled: true,
  autoHideEnabled: true,
  hidden: false,
  hidingOrb: false,
  launching: MOCK_MODE ? false : true,
  pendingWake: null,
  pendingDismiss: null,
  wakeState: 'off',
  wakeFallbackReason: '',
  settingsOpen: false,
  calibrationActive: false,
  settingsWanted: false,
  wakeSettings: null,
  ttsRevision: 0,
  tts: { mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 0.93, pitchHz: 0, volume: 1.0 },
  wakeWords: null,
  wakeGreetings: null,
  motion: {
    preset: FALLBACK_MOTION.preset,
    scale: FALLBACK_MOTION.scale,
    defaultPreset: 'slow',
    presets: FALLBACK_MOTION_PRESETS.map((p) => ({ ...p })),
  },
  motionRequestSeq: 0,
  lastInk: null,
  timing: {
    flightMs: FALLBACK_MOTION_TIMING.flightMs,
    flightDelayMs: FALLBACK_MOTION_TIMING.flightDelayMs,
    relaunchBirthDelayMs: FALLBACK_MOTION_TIMING.relaunchBirthDelayMs,
    relaunchFlightMs: FALLBACK_MOTION_TIMING.relaunchFlightMs,
    windowShrinkDelayMs: FALLBACK_MOTION_TIMING.windowShrinkDelayMs,
    orbFadeMs: FALLBACK_MOTION_TIMING.orbFadeMs,
    panelAutoHideMs: 12000,
    orbAutoHideMs: 45000,
  },
  idleTimer: 0,
  wakeActionTimer: 0,
  wakeTimer: 0,
  chimeUntil: 0,
  chimeStartedAt: 0,
  chimeRequestedAt: 0,
  chimeMs: 0,
  chimeAudible: false,
  chimeCount: 0,
  wakeListenDueAt: 0,
  wakeListenDispatchedAt: 0,
  listenRequestedAt: 0,
  captureActiveAt: 0,
  captureStarts: 0,
};

/* ==========================================================================
 * 1. 引擎、语音与回调
 * ========================================================================== */
const engine = new OrbEngine(els.orbCanvas, { reducedMotion: reducedQuery.matches });
engine.setHover = undefined;
engine.setMotionScale(FALLBACK_MOTION.scale); // 首帧起就是“很慢 1.9×”；boot 后若 main 配置不同再切换
engine.start();
engine.birth();

let voice = null;
let wakeDetector = null;
let settingsUI = null;
// Active wake engine + small amount of non-sensitive diagnostics for fallback/tests.
// KWS is the production path; legacy ASR wake.js remains only as an automatic fallback
// (or when tests opt in with window.__siriForceLegacyWake = true).
const wakeRuntime = {
  mode: 'none', // none | kws | legacy
  lastReason: '',
  fallbackCount: 0,
  forceLegacy: false,
  lastSignalDetector: null,
  lastSignalAt: 0,
  lastWakeAckAt: 0,
  lastWakeAck: null,
  lastPersonalTemplateAt: 0,
  lastLegacyWakeAudioAt: 0,
  // Siri 2.6: transient microphone failures retry KWS with bounded backoff.
  recoveryAttempts: 0,
  recoveryTimer: 0,
  recoveryStableTimer: 0,
  recoveryInFlight: false,
  recoveryResult: '',
  nextRecoveryAt: 0,
  lastRecoveryAt: 0,
  kwsRecoverable: false,
};

function onSpeechStart() {
  state.speaking = true;
  state.speakPending = false;
  syncVisual();
}
const speechEndWaiters = new Set();
function waitForSpeechEnd(maxWaitMs = 0) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = 0;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      speechEndWaiters.delete(done);
      resolve();
    };
    speechEndWaiters.add(done);
    if (!voice || !voice.speaking) done();
    else if (maxWaitMs > 0) timer = setTimeout(done, maxWaitMs);
  });
}
function onSpeechEnd() {
  state.speaking = false;
  syncVisual();
  try { settingsUI?.notifySpeechEnd?.(); } catch { /* ignore */ }
  for (const done of [...speechEndWaiters]) { try { done() } catch { /* ignore */ } }
}
function onAutoStop(reason) {
  if (state.recording) finishListening(reason);
}

voice = new VoiceIO({ onSpeechStart, onSpeechEnd, onAutoStop });

// Siri 2.4 · settings overlay. All backend access stays in the bridge contract;
// the app only owns modal/focus/KWS lifecycle and mirrors the saved TTS scalars.
if (SiriSettingsUI && typeof SiriSettingsUI.createSettingsUI === 'function') {
  settingsUI = SiriSettingsUI.createSettingsUI({
    bridge,
    voice,
    mock: MOCK_MODE,
    hooks: {
      onRequestClose: () => closeSettings(),
      onSavedTts: (tts) => applySavedTts(tts),
      onSettingsLoaded: (s) => {
        if (s && s.tts) applySavedTts(s.tts)
        if (s && s.wake) state.wakeSettings = { ...s.wake }
      },
      onProfileApplied: (profile, meta = {}) => applyWakeProfileToApp(profile, meta),
      onWakePersonalChange: (wake, meta = {}) => applyWakePersonalToApp(wake, meta),
      onCalibrationActiveChange: (active) => {
        const next = !!active
        if (state.calibrationActive === next) return
        state.calibrationActive = next
        syncVisual()
      },
      stopNarration: () => stopSpeaking({ notifyMain: true }),
      toast: (msg, ms) => showToast(msg, ms),
      announce: (msg) => announce(msg),
    },
  })
  window.__siriSettingsDiag = () => settingsUI.diag()
}

/* ==========================================================================
 * 1.5 Siri 2.0：语音唤醒、空闲自动隐藏、慢节奏辅助
 * ========================================================================== */

// The main process can still hand the renderer the older 700/4200/350 ms wake
// timings (and a shorter word list) until its defaults are updated. Normalize only
// the wake timings here so the sensitivity fix takes effect with old and new main.
const WAKE_TIMING_TARGET = Object.freeze({
  endSilenceMs: { fallback: 470, min: 450, max: 500, legacy: 700 },
  maxSpeechMs: { fallback: 3800, min: 3400, max: 3800, legacy: 4200 },
  minSpeechMs: { fallback: 260, min: 250, max: 300, legacy: 350 },
})
const WAKE_PENDING_GUARD_MS = 2600
const WAKE_CHIME_EAR_GUARD_MS = 200
const WAKE_CHIME_LEAD_S = 0.02
const WAKE_CHIME_MASTER_GAIN = 0.03 // previous 0.05: a lighter, softer cue
const WAKE_CHIME_NOTES = Object.freeze([
  { freq: 1318.51, offset: 0.0, dur: 0.18, peak: 0.9 },   // E6
  { freq: 1760.0, offset: 0.105, dur: 0.2, peak: 0.85 },  // A6
  { freq: 2093.0, offset: 0.225, dur: 0.255, peak: 0.78 }, // C7
])
const WAKE_CHIME_SPAN_S = 0.48 // last note ends at 0.225 + 0.255

function normalizeWakeTimingMs(key, raw) {
  const target = WAKE_TIMING_TARGET[key]
  if (!target) return raw
  const n = Number(raw)
  if (!Number.isFinite(n) || n === target.legacy) return target.fallback
  return Math.round(clamp(n, target.min, target.max))
}

function wakeTimingPatch() {
  const patch = {}
  const map = { wakeEndSilenceMs: 'endSilenceMs', wakeMaxSpeechMs: 'maxSpeechMs', wakeMinSpeechMs: 'minSpeechMs', wakeCooldownMs: 'cooldownMs' }
  for (const [from, to] of Object.entries(map)) {
    const raw = state.timing[from]
    if (to === 'cooldownMs') { if (Number.isFinite(raw)) patch[to] = raw; continue }
    patch[to] = normalizeWakeTimingMs(to, raw)
  }
  if (state.wakeWords) {
    const defaults = (SiriWake && SiriWake.DEFAULT_WORDS) || []
    const defaultSet = new Set(defaults.map(word => String(word).toLowerCase()))
    const siriFamily = state.wakeWords.some(word => defaultSet.has(String(word).toLowerCase()))
    patch.words = siriFamily ? [...new Set([...state.wakeWords, ...defaults])] : state.wakeWords.slice()
    if (state.wakeGreetings) {
      const greetings = (SiriWake && SiriWake.DEFAULT_GREETINGS) || []
      patch.greetings = siriFamily ? [...new Set([...state.wakeGreetings, ...greetings])] : state.wakeGreetings.slice()
    }
  } else if (state.wakeGreetings) {
    patch.greetings = state.wakeGreetings.slice()
  }
  return patch
}

function isBusyForWake() {
  // Siri 2.3.1: keep listening while the brain is warming or pondering (the
  // thinking bubble is visible but nothing is playing yet). A bare "Siri" then
  // wakes immediately and startListening() cancels the pending ask before it
  // captures the new command. We still pause during capture/transcription,
  // while the answer is revealed or spoken (speaking/speakPending), and while
  // a wake action is pending, so our own TTS/ink cannot re-trigger KWS.
  return !!(
    state.recording || state.transcribing || state.speaking || state.speakPending ||
    state.revealing || state.pendingWake || state.wakeActionTimer ||
    state.settingsOpen || state.calibrationActive || state.pendingDismiss
  )
}

function updateWakeSuppression() {
  if (!wakeDetector) return
  try { wakeDetector.setSuppressed(isBusyForWake()) } catch (error) { console.warn('[siri] wake suppression failed', error) }
}

// Forward a detector's wake event to main. KWS events never carry a command; the
// prompt is always captured afterwards by VoiceIO + SenseVoice. The tiny time guard
// plus the detector's own holding flag make simultaneous duplicate detections a no-op.
function dispatchWakeSignal(det, evt, mode) {
  if (wakeDetector !== det) return false
  const signalAt = performance.now()
  if (wakeRuntime.lastSignalDetector === det && signalAt - wakeRuntime.lastSignalAt < 250) return false
  wakeRuntime.lastSignalDetector = det
  wakeRuntime.lastSignalAt = signalAt
  const isKws = mode === 'kws'
  const payload = isKws
    ? { command: '', transcript: String((evt && (evt.keyword || evt.transcript)) || ''), matchedKeyword: String((evt && evt.keyword) || '') }
    : { command: (evt && evt.command) || '', transcript: (evt && evt.transcript) || '' }
  if (!isKws && evt && typeof evt.wakeAudioBase64 === 'string' && evt.wakeAudioBase64) {
    payload.wakeAudioBase64 = evt.wakeAudioBase64
    wakeRuntime.lastLegacyWakeAudioAt = performance.now()
  }
  if (isKws && evt && evt.personalTemplate != null) {
    payload.personalTemplate = evt.personalTemplate
    wakeRuntime.lastPersonalTemplateAt = performance.now()
  }
  try {
    const pending = bridge.call('wakeDetected', payload)
    if (pending && typeof pending.then === 'function') {
      pending.then((result) => {
        wakeRuntime.lastWakeAckAt = performance.now()
        wakeRuntime.lastWakeAck = result && typeof result === 'object'
          ? { expanded: !!result.expanded, launching: !!result.launching, queued: !!result.queued, ignored: !!result.ignored }
          : null
        if (result && result.ignored && wakeDetector === det) {
          // Main refused the wake (e.g. its wake toggle already changed); release our hold.
          try { det.cancelHold?.() } catch { /* ignore */ }
        }
      }).catch((error) => {
        console.warn('[siri] wakeDetected failed', error)
        if (wakeDetector === det) { try { det.cancelHold?.() } catch { /* ignore */ } }
      })
    }
  } catch (error) {
    console.warn('[siri] wakeDetected failed', error)
    try { det.cancelHold?.() } catch { /* ignore */ }
  }
  return true
}

/* --------------------------------------------------------------------------
 * Siri 2.6 · 临时麦克风故障后的 KWS 自动恢复
 *
 * KWS is primary. A transient microphone failure (track ended / device removed /
 * not readable) falls back to legacy ASR immediately, then retries KWS after
 * 2s → 5s → 15s. Permanent failures (missing model/encoder, initialization)
 * stay on legacy without retrying, so the fallback E2E remains deterministic.
 * ------------------------------------------------------------------------ */
const WAKE_RECOVERY_DELAYS = [2000, 5000, 15000]
const WAKE_KWS_STABLE_MS = 8000

function isTransientWakeError(error) {
  const message = String((error && error.message) || error || '').trim()
  if (!message) return false
  const mic = /(麦克风|microphone|TrackEnded|track[ _-]?ended|NotReadable|NotAllowed|连接中断|disconnected|device|音频设备|音频上下文|audio[ _-]?context|Could not start|stream ended|permission|权限)/i
  if (!mic.test(message)) return false
  // A model/component failure that merely mentions a device must not enter the
  // retry loop; real encoder/model errors never contain these microphone words.
  if (/(模型|model|encoder|decoder|joiner|组件|模块|初始化|not found|missing|找不到|不存在)/i.test(message)
      && !/(麦克风|microphone|TrackEnded|NotReadable|连接中断)/i.test(message)) return false
  return true
}
if (typeof window !== 'undefined') {
  window.__siriWakeRecoveryDebug = { isTransientWakeError, delaysMs: WAKE_RECOVERY_DELAYS.slice() }
}

function clearWakeRecoveryTimer() {
  if (wakeRuntime.recoveryTimer) { clearTimeout(wakeRuntime.recoveryTimer); wakeRuntime.recoveryTimer = 0 }
  wakeRuntime.nextRecoveryAt = 0
}

function clearWakeStableTimer() {
  if (wakeRuntime.recoveryStableTimer) { clearTimeout(wakeRuntime.recoveryStableTimer); wakeRuntime.recoveryStableTimer = 0 }
}

function scheduleKwsRecovery() {
  if (wakeRuntime.recoveryTimer) return
  if (MOCK_MODE || wakeRuntime.forceLegacy || window.__siriForceLegacyWake === true) return
  if (wakeRuntime.mode !== 'legacy' || !wakeRuntime.kwsRecoverable || !state.wakeEnabled) return
  if (wakeRuntime.recoveryAttempts >= WAKE_RECOVERY_DELAYS.length) {
    wakeRuntime.recoveryResult = 'exhausted'
    return
  }
  const wait = WAKE_RECOVERY_DELAYS[wakeRuntime.recoveryAttempts] || WAKE_RECOVERY_DELAYS[WAKE_RECOVERY_DELAYS.length - 1]
  wakeRuntime.nextRecoveryAt = performance.now() + wait
  wakeRuntime.recoveryTimer = setTimeout(() => {
    wakeRuntime.recoveryTimer = 0
    wakeRuntime.nextRecoveryAt = 0
    attemptKwsRecovery()
  }, wait)
}

function buildKwsWakeDetector() {
  const KwsClass = SiriWakeKws && SiriWakeKws.AcousticWakeDetector
  if (typeof KwsClass !== 'function') throw new Error('KWS 模块不可用')
  let det = null
  det = new KwsClass({
    bridge,
    config: { maxQueueFrames: 4, maxConsecutiveFeedFailures: 2 },
    onWake: (evt) => {
      if (wakeDetector !== det) return
      dispatchWakeSignal(det, evt, 'kws')
    },
    onError: (error) => fallbackFromAcousticWake(det, error),
    onState: (s) => {
      if (wakeDetector !== det) return
      state.wakeState = s
    },
  })
  return det
}

function armKwsStableTimer(det) {
  clearWakeStableTimer()
  wakeRuntime.recoveryStableTimer = setTimeout(() => {
    wakeRuntime.recoveryStableTimer = 0
    if (wakeDetector !== det || wakeRuntime.mode !== 'kws') return
    // Once the recovered stream has stayed healthy for a while, the next
    // interruption is a fresh episode and gets its own 2s→5s→15s budget.
    wakeRuntime.recoveryAttempts = 0
    wakeRuntime.kwsRecoverable = false
    wakeRuntime.recoveryResult = 'stable'
  }, WAKE_KWS_STABLE_MS)
}

function attemptKwsRecovery() {
  wakeRuntime.recoveryTimer = 0
  wakeRuntime.nextRecoveryAt = 0
  if (MOCK_MODE || wakeRuntime.forceLegacy || window.__siriForceLegacyWake === true) return false
  if (wakeRuntime.mode !== 'legacy' || !wakeDetector || !wakeRuntime.kwsRecoverable || wakeRuntime.recoveryInFlight) return false
  if (!state.wakeEnabled) return false
  if (wakeRuntime.recoveryAttempts >= WAKE_RECOVERY_DELAYS.length) {
    wakeRuntime.recoveryResult = 'exhausted'
    return false
  }
  const legacy = wakeDetector
  wakeRuntime.recoveryAttempts += 1
  wakeRuntime.lastRecoveryAt = performance.now()
  wakeRuntime.recoveryInFlight = true
  wakeRuntime.recoveryResult = 'retrying'
  clearWakeStableTimer()
  // Stop legacy capture BEFORE a new KWS stream can open the microphone.
  wakeDetector = null
  try { Promise.resolve(legacy.setEnabled(false)).catch(() => {}) } catch { /* ignore */ }
  let next = null
  let buildError = ''
  try { next = buildKwsWakeDetector() } catch (error) { buildError = cleanErrorMessage(error) }
  if (!next) {
    wakeRuntime.lastRecoveryError = buildError
    wakeRuntime.recoveryInFlight = false
    wakeRuntime.recoveryResult = 'failed'
    wakeDetector = legacy
    wakeRuntime.mode = 'legacy'
    window.__siriWake = legacy
    window.__siriWakeMode = 'legacy-fallback'
    state.wakeState = legacy.state || 'off'
    updateWakeSuppression()
    try { Promise.resolve(legacy.setEnabled(!!state.wakeEnabled)).catch(() => {}) } catch { /* ignore */ }
    scheduleKwsRecovery()
    return false
  }
  wakeRuntime.lastRecoveryError = ''
  wakeRuntime.recoveryInFlight = false
  wakeRuntime.recoveryResult = 'recovered'
  wakeRuntime.forceLegacy = false
  wakeRuntime.mode = 'kws'
  wakeRuntime.lastReason = ''
  wakeDetector = next
  state.wakeFallbackReason = ''
  state.wakeState = next.state || 'off'
  window.__siriWake = next
  window.__siriWakeMode = 'kws'
  try { next.setConfig(wakeTimingPatch()) } catch { /* ignore */ }
  updateWakeSuppression()
  try {
    Promise.resolve(next.setEnabled(!!state.wakeEnabled)).catch((error) => {
      if (wakeDetector === next) fallbackFromAcousticWake(next, error)
    })
  } catch (error) {
    fallbackFromAcousticWake(next, error)
    return false
  }
  armKwsStableTimer(next)
  return true
}

function maybeRecoverKwsWake({ manual = false } = {}) {
  if (MOCK_MODE) return false
  if (wakeRuntime.forceLegacy || window.__siriForceLegacyWake === true) return false
  if (wakeRuntime.mode !== 'legacy' || !wakeDetector || !wakeRuntime.kwsRecoverable) return false
  if (wakeRuntime.recoveryInFlight || !state.wakeEnabled) return false
  if (manual) {
    clearWakeRecoveryTimer()
    if (wakeRuntime.recoveryAttempts >= WAKE_RECOVERY_DELAYS.length) wakeRuntime.recoveryAttempts = 0
    return attemptKwsRecovery()
  }
  scheduleKwsRecovery()
  return true
}

function installLegacyWake({ reason = '', fallback = false, force = false } = {}) {
  if (!SiriWake || typeof SiriWake.WakeWordDetector !== 'function') return null
  let det = null
  try {
    det = new SiriWake.WakeWordDetector({
      transcribe: (pcm) => bridge.call('transcribe', { pcm, sampleRate: 16000, language: 'auto' }),
      config: wakeTimingPatch(),
      onWake: (evt) => {
        if (wakeDetector !== det) return
        try { det.reset() } catch { /* ignore */ }
        dispatchWakeSignal(det, evt, 'legacy')
      },
      onError: (error) => {
        if (wakeDetector !== det) return
        const message = cleanErrorMessage(error)
        state.wakeState = 'error'
        if (state.expanded) showToast('语音唤醒暂时不可用：' + message, 3800)
        try { bridge.call('wakeError', { message }).catch(() => {}) } catch { /* ignore */ }
      },
      onState: (s) => {
        if (wakeDetector !== det) return
        state.wakeState = s
      },
    })
  } catch (error) {
    console.warn('[siri] legacy wake init failed', error)
    return null
  }
  wakeDetector = det
  wakeRuntime.mode = 'legacy'
  wakeRuntime.forceLegacy = force
  wakeRuntime.lastReason = reason || (force ? 'forced by __siriForceLegacyWake' : '')
  if (fallback) {
    wakeRuntime.fallbackCount += 1
    state.wakeFallbackReason = reason || 'KWS 不可用'
    console.warn('[siri] acoustic wake unavailable, falling back to legacy ASR:', state.wakeFallbackReason)
  } else if (force) {
    state.wakeFallbackReason = ''
    console.info('[siri] wake engine forced to legacy ASR (__siriForceLegacyWake)')
  }
  state.wakeState = det.state || 'off'
  window.__siriWake = det
  window.__siriWakeMode = fallback ? 'legacy-fallback' : (force ? 'legacy-forced' : 'legacy')
  return det
}

function fallbackFromAcousticWake(det, error) {
  if (wakeDetector !== det) return
  const reason = cleanErrorMessage(error)
  clearWakeStableTimer()
  const transient = isTransientWakeError(reason)
  try { Promise.resolve(det.setEnabled(false)).catch(() => {}) } catch { /* ignore */ }
  wakeDetector = null
  const legacy = installLegacyWake({ reason, fallback: true })
  wakeRuntime.recoveryInFlight = false
  if (!legacy) {
    wakeRuntime.kwsRecoverable = false
    wakeRuntime.recoveryResult = 'unavailable'
    clearWakeRecoveryTimer()
    state.wakeState = 'error'
    state.wakeFallbackReason = reason
    if (state.expanded) showToast('语音唤醒暂时不可用：' + reason, 3800)
    try { bridge.call('wakeError', { message: reason }).catch(() => {}) } catch { /* ignore */ }
    return
  }
  wakeRuntime.kwsRecoverable = transient
  wakeRuntime.recoveryResult = transient ? 'scheduled' : 'unavailable'
  if (transient) scheduleKwsRecovery()
  else clearWakeRecoveryTimer()
  // Re-apply the exact config/suppression/enabled state the app already owns.
  try { legacy.setConfig(wakeTimingPatch()) } catch { /* ignore */ }
  updateWakeSuppression()
  Promise.resolve().then(() => legacy.setEnabled(!!state.wakeEnabled)).catch((toggleError) => {
    console.warn('[siri] legacy wake toggle failed', toggleError)
  })
}

function initWake() {
  if (MOCK_MODE || wakeDetector) return
  const forceLegacy = window.__siriForceLegacyWake === true
  wakeRuntime.forceLegacy = forceLegacy
  if (forceLegacy) {
    if (installLegacyWake({ force: true })) return
    state.wakeState = 'error'
    state.wakeFallbackReason = 'legacy wake module unavailable'
    return
  }
  const KwsClass = SiriWakeKws && SiriWakeKws.AcousticWakeDetector
  if (typeof KwsClass === 'function') {
    try {
      const det = buildKwsWakeDetector()
      wakeDetector = det
      wakeRuntime.mode = 'kws'
      wakeRuntime.forceLegacy = false
      wakeRuntime.lastReason = ''
      wakeRuntime.kwsRecoverable = false
      wakeRuntime.recoveryAttempts = 0
      wakeRuntime.recoveryInFlight = false
      wakeRuntime.recoveryResult = ''
      wakeRuntime.lastRecoveryError = ''
      state.wakeFallbackReason = ''
      state.wakeState = det.state || 'off'
      window.__siriWake = det
      window.__siriWakeMode = 'kws'
      return
    } catch (error) {
      const reason = 'KWS 初始化失败：' + cleanErrorMessage(error)
      if (installLegacyWake({ reason, fallback: true })) return
      state.wakeState = 'error'
      state.wakeFallbackReason = reason
      return
    }
  }
  const reason = 'KWS 模块不可用'
  if (installLegacyWake({ reason, fallback: true })) {
    wakeRuntime.kwsRecoverable = false
    wakeRuntime.recoveryResult = 'unavailable'
    return
  }
  console.warn('[siri] wake init failed: no wake engine available')
  state.wakeState = 'error'
  state.wakeFallbackReason = reason
}

function applyWakeEnabled({ userToggle = false } = {}) {
  if (MOCK_MODE) return
  if (!wakeDetector) initWake()
  if (!wakeDetector) return
  if (!state.wakeEnabled) clearWakeRecoveryTimer()
  if (userToggle && state.wakeEnabled && wakeRuntime.mode === 'legacy' && wakeRuntime.kwsRecoverable) {
    // An explicit off→on is a user-requested recovery attempt, even if the
    // automatic budget was exhausted. A force-legacy test never gets here.
    if (maybeRecoverKwsWake({ manual: true })) return
  }
  try { wakeDetector.setConfig(wakeTimingPatch()) } catch { /* ignore */ }
  updateWakeSuppression()
  Promise.resolve(wakeDetector.setEnabled(!!state.wakeEnabled)).catch((error) => console.warn('[siri] wake toggle failed', error))
}

function clearIdleTimers() {
  if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = 0 }
}

function isBusyForAutoHide() {
  return !!(
    state.hidden || state.hidingOrb || state.launching || state.closing || state.expanding || state.pendingWake ||
    state.recording || state.transcribing || state.speaking || state.speakPending || state.revealing || state.ponderingEl ||
    state.brain === 'warming' || state.brain === 'thinking' || state.brain === 'answering' ||
    state.settingsOpen || state.calibrationActive || state.pendingDismiss
  )
}

function scheduleIdleTimers() {
  clearIdleTimers()
  if (MOCK_MODE || !state.autoHideEnabled || isBusyForAutoHide()) return
  const wait = state.expanded
    ? (Number(state.timing.panelAutoHideMs) || 12000)
    : (Number(state.timing.orbAutoHideMs) || 45000)
  state.idleTimer = setTimeout(onIdleTimeout, Math.max(300, wait))
}

function onIdleTimeout() {
  state.idleTimer = 0
  if (isBusyForAutoHide()) return
  if (state.expanded) {
    requestCollapse('auto')
    return
  }
  hideOrbNow('auto')
}

async function hideOrbNow(reason = 'auto') {
  if (state.hidden || state.hidingOrb || !state.autoHideEnabled || state.pendingDismiss) return
  clearIdleTimers()
  state.hidingOrb = true
  if (MOCK_MODE) {
    try { bridge.call('hideOrb', { reason }).catch(() => {}) } catch { /* ignore */ }
    setTimeout(() => {
      state.hidingOrb = false
      state.hidden = true
      els.app.classList.add('is-hidden')
      engine.stop()
    }, 900)
    return
  }
  try {
    const res = await bridge.call('hideOrb', { reason })
    if (res && res.ok === false) {
      state.hidingOrb = false
      if (res.reason === 'expanded') scheduleIdleTimers()
    }
  } catch (error) {
    state.hidingOrb = false
    console.warn('[siri] hideOrb failed', error)
  }
}

/* ------------------------- Siri 2.5 · 固定短语动作：先应声再退下 ------------------------- */
const DISMISS_AFTER_SPEECH_MS = 140;
const DISMISS_WITHOUT_SPEECH_MS = 650;
let dismissTokenSeq = 0;

function cancelPendingDismiss() {
  const pending = state.pendingDismiss;
  if (!pending) return false;
  if (pending.timer) { clearTimeout(pending.timer); pending.timer = 0; }
  state.pendingDismiss = null;
  return true;
}

function scheduleDismissCheck(token, delayMs) {
  const pending = state.pendingDismiss;
  if (!pending || pending.token !== token) return;
  if (pending.timer) { clearTimeout(pending.timer); pending.timer = 0; }
  pending.phase = 'dwell';
  pending.timer = setTimeout(() => {
    const current = state.pendingDismiss;
    if (!current || current.token !== token) return;
    current.timer = 0;
    if (state.settingsOpen || state.settingsWanted) {
      state.pendingDismiss = null;
      syncVisual();
      return;
    }
    void dismissAssistant('command', token);
  }, Math.max(0, Number(delayMs) || 0));
}

/**
 * Queue the "hide" phrase action until the reply has actually been spoken.
 * maybeSpeak resolves only after VoiceIO's speech-end / simulation-end (or after
 * a skip/failure/autoSpeak-off); only then do we arm the final short dwell.
 */
function armPendingDismiss(evt, speechPromise) {
  cancelPendingDismiss();
  const pending = {
    token: ++dismissTokenSeq,
    actionId: String((evt && (evt.actionId || evt.action)) || 'hide'),
    answerId: evt && evt.id ? String(evt.id) : '',
    createdAt: Date.now(),
    phase: 'waiting',
    timer: 0,
  };
  state.pendingDismiss = pending;
  const token = pending.token;
  Promise.resolve(speechPromise).then((outcome) => {
    const current = state.pendingDismiss;
    if (!current || current.token !== token) return;
    const status = (outcome && outcome.status) || 'unknown';
    const hadVoice = status === 'played' || status === 'simulated';
    scheduleDismissCheck(token, hadVoice ? DISMISS_AFTER_SPEECH_MS : DISMISS_WITHOUT_SPEECH_MS);
  }, () => {
    const current = state.pendingDismiss;
    if (!current || current.token !== token) return;
    scheduleDismissCheck(token, DISMISS_WITHOUT_SPEECH_MS);
  });
  syncVisual();
}

async function dismissAssistant(reason = 'command', token = null) {
  if (token != null) {
    const pending = state.pendingDismiss;
    if (!pending || pending.token !== token) return;
    if (pending.timer) { clearTimeout(pending.timer); pending.timer = 0; }
    state.pendingDismiss = null;
  } else {
    cancelPendingDismiss();
  }
  if (state.settingsOpen || state.settingsWanted || state.hidden) { syncVisual(); return; }
  const wasExpanded = !!state.expanded;
  clearIdleTimers();
  clearTimeout(state.wakeActionTimer); state.wakeActionTimer = 0;
  clearTimeout(state.wakeTimer); state.wakeTimer = 0;
  clearTimeout(state.expandFallback);
  state.pendingWake = null;
  state.closing = false;
  state.expanding = false;
  state.hoverOrb = false;
  // Settle any still-running ink reveal so it cannot keep KWS suppressed while hidden.
  state.revealSeq += 1;
  clearTimeout(state.revealTimer); state.revealTimer = 0;
  const currentTurn = els.thread.querySelector('.turn--siri.is-current');
  if (currentTurn && !currentTurn.classList.contains('turn--pondering')) {
    currentTurn.classList.add('turn--complete');
    currentTurn.querySelectorAll('.ink').forEach((sp) => sp.classList.add('ink--plain'));
  }
  state.revealing = false;
  state.revealTurnEl = null;
  state.brain = 'idle';
  state.speakSeq += 1;
  state.speakPending = false;
  try { if (voice.speaking) voice.stopSpeech(); } catch { /* ignore */ }
  state.speaking = false;
  if (state.recording) { state.recording = false; try { voice.cancelCapture?.(); } catch { /* ignore */ } }
  state.transcribing = false;
  if (state.forcedVisual) applyForcedVisual(null);
  // Local state mirrors main's force-hide so the overlay disappears immediately;
  // the window-level fade/hide is owned by main. A later hidden event is idempotent.
  state.expanded = false;
  state.hidden = true;
  state.hidingOrb = false;
  els.app.classList.remove('is-expanded', 'is-listening');
  els.app.classList.add('is-hidden');
  els.veil.inert = true;
  els.veil.setAttribute('aria-hidden', 'true');
  els.orbStage.setAttribute('aria-expanded', 'false');
  els.orbStage.setAttribute('aria-label', 'Siri：点按展开对话');
  updateHitRegions();
  syncVisual();
  engine.stop();
  try {
    const res = await bridge.call('hideOrb', { reason: reason || 'command', force: true });
    if (res && res.ok === false) throw new Error(res.reason || 'hideOrb rejected');
  } catch (error) {
    console.warn('[siri] command hide failed', error);
    // Roll back only if no newer interaction/recall happened while awaiting main.
    if (state.hidden && !state.pendingDismiss && !state.settingsOpen && !state.settingsWanted) {
      state.hidden = false;
      state.hidingOrb = false;
      els.app.classList.remove('is-hidden');
      if (wasExpanded) {
        state.expanded = true;
        els.app.classList.add('is-expanded');
        els.veil.inert = false;
        els.veil.setAttribute('aria-hidden', 'false');
        els.orbStage.setAttribute('aria-expanded', 'true');
        els.orbStage.setAttribute('aria-label', 'Siri：收拢心语幕');
      }
      engine.setReducedMotion(reducedQuery.matches);
      engine.start();
      engine.setState(computeVisual());
      updateHitRegions();
      syncVisual();
      if (wasExpanded) scheduleIdleTimers();
      showToast('这次没能顺利退下，我还在。', 2600);
    }
  }
}

function touchActivity() {
  if (state.hidden || state.hidingOrb) return
  if (!state.autoHideEnabled || isBusyForAutoHide()) return
  scheduleIdleTimers()
}

/**
 * Play a brief, soft three-note bell cue and record when it really ends.
 * Returns the wall-clock end timestamp in performance.now() milliseconds.
 * The waveform spans ~0.50 s (short exponentially-damped bell notes with a faint
 * octave shimmer, not sustained pure tones); the recorded end also includes setup
 * time, output latency, and is used by performPendingWake() before opening the mic.
 */
function playWakeChime() {
  const requestedAt = performance.now()
  let registeredStart = requestedAt
  let endsAt = requestedAt
  let audible = false
  try {
    if (!reducedQuery.matches) {
      const AC = window.AudioContext || window.webkitAudioContext
      if (AC) {
        const ctx = new AC({ latencyHint: 'interactive' })
        if (ctx.state === 'running') {
          const t0 = ctx.currentTime + WAKE_CHIME_LEAD_S
          const master = ctx.createGain()
          master.gain.value = WAKE_CHIME_MASTER_GAIN
          master.connect(ctx.destination)
          for (const note of WAKE_CHIME_NOTES) {
            const start = t0 + note.offset
            const osc = ctx.createOscillator()
            const g = ctx.createGain()
            osc.type = 'sine'
            osc.frequency.value = note.freq
            g.gain.setValueAtTime(0.0001, start)
            g.gain.linearRampToValueAtTime(note.peak, start + 0.012)
            g.gain.exponentialRampToValueAtTime(0.0001, start + note.dur)
            osc.connect(g)
            g.connect(master)
            osc.start(start)
            osc.stop(start + note.dur + 0.025)
            // Faint quickly-decaying octave overtone lends a light bell shimmer.
            const shimmer = ctx.createOscillator()
            const shimmerGain = ctx.createGain()
            shimmer.type = 'sine'
            shimmer.frequency.value = note.freq * 2.003
            shimmerGain.gain.setValueAtTime(0.0001, start)
            shimmerGain.gain.linearRampToValueAtTime(note.peak * 0.15, start + 0.008)
            shimmerGain.gain.exponentialRampToValueAtTime(0.0001, start + note.dur * 0.6)
            shimmer.connect(shimmerGain)
            shimmerGain.connect(master)
            shimmer.start(start)
            shimmer.stop(start + note.dur * 0.6 + 0.025)
          }
          // Map AudioContext clock to wall clock; include output latency as part of
          // the audible tail. Cap the latency cushion so the cue stays < 0.6 s here.
          const latencySeconds = clamp(Number(ctx.outputLatency) || Number(ctx.baseLatency) || 0.015, 0, 0.08)
          const audioStartAt = performance.now() + Math.max(0, t0 - ctx.currentTime) * 1000
          registeredStart = audioStartAt
          endsAt = audioStartAt + (WAKE_CHIME_SPAN_S + latencySeconds) * 1000
          audible = true
          const closeIn = Math.max(80, Math.ceil((endsAt - performance.now()) + 220))
          setTimeout(() => { try { ctx.close() } catch { /* ignore */ } }, closeIn)
        } else {
          // Never schedule on a suspended clock: it could start sounding later,
          // after active listening has already opened the microphone.
          try { ctx.resume().catch(() => {}) } catch { /* ignore */ }
          try { ctx.close().catch(() => {}) } catch { /* ignore */ }
        }
      }
    }
  } catch { /* sound is a nicety, never required */ }
  state.chimeRequestedAt = requestedAt
  state.chimeStartedAt = registeredStart
  state.chimeUntil = endsAt
  state.chimeMs = Math.max(0, Math.round(endsAt - registeredStart))
  state.chimeAudible = audible
  state.chimeCount = (state.chimeCount || 0) + 1
  return endsAt
}

function finishPendingWake(pending) {
  if (state.pendingWake !== pending || !state.expanded || state.launching || state.settingsOpen || state.settingsWanted) return
  state.wakeActionTimer = 0
  state.pendingWake = null
  state.wakeListenDispatchedAt = performance.now()
  if (pending.command) {
    // A full command already arrived with the wake word: never open VoiceIO.
    submitText(pending.command, { fromPrompt: true })
  } else {
    startListening()
  }
}

function performPendingWake() {
  const pending = state.pendingWake
  if (!pending || !state.expanded || state.launching || state.settingsOpen || state.settingsWanted) return
  clearTimeout(state.wakeActionTimer)
  state.wakeActionTimer = 0
  // Commands are already transcribed and must not start capture. A bare wake waits
  // for the audible chime to finish plus a 200 ms ear guard, then opens the mic ASAP.
  const delayMs = pending.command
    ? 0
    : Math.max(0, Math.ceil((pending.chimeUntil || 0) + WAKE_CHIME_EAR_GUARD_MS - performance.now()))
  state.wakeListenDueAt = performance.now() + delayMs
  state.wakeActionTimer = setTimeout(() => finishPendingWake(pending), delayMs)
}

// Keep a pending wake through launch/flight/expansion (which can exceed the old
// 2.6 s timer). If the panel still has not opened after landing, expire as before.
function armWakePendingGuard(pending, ms = WAKE_PENDING_GUARD_MS) {
  clearTimeout(state.wakeTimer)
  state.wakeTimer = setTimeout(() => {
    state.wakeTimer = 0
    if (state.pendingWake !== pending) return
    if (state.launching || state.expanding || state.settingsOpen || state.settingsWanted) {
      armWakePendingGuard(pending, 1000)
      return
    }
    state.pendingWake = null
    syncVisual()
  }, Math.max(50, ms))
}

function handleWake(evt) {
  cancelPendingDismiss();
  clearIdleTimers()
  const fromHidden = !!(evt && evt.fromHidden) || state.hidden || state.hidingOrb
  if (fromHidden) {
    state.hidden = false
    state.hidingOrb = false
    els.app.classList.remove('is-hidden')
    engine.setReducedMotion(reducedQuery.matches)
    engine.start()
    engine.setState(computeVisual())
    engine.birth()
  }
  const command = evt && evt.command ? String(evt.command).trim() : null
  clearTimeout(state.wakeActionTimer)
  state.wakeActionTimer = 0
  const chimeUntil = playWakeChime()
  const pending = { command, fromHidden, queuedAt: performance.now(), chimeUntil }
  state.pendingWake = pending
  state.wakeState = wakeDetector ? wakeDetector.state : state.wakeState
  if (state.expanded && !state.launching) {
    performPendingWake()
  } else {
    armWakePendingGuard(pending)
  }
  syncVisual()
}

function handleHidden() {
  cancelPendingDismiss();
  if (state.settingsOpen || settingsUI?.isOpen) closeSettings({ restoreFocus: false, resumePending: false })
  clearIdleTimers()
  state.hidden = true
  state.hidingOrb = false
  state.hoverOrb = false
  els.app.classList.add('is-hidden')
  engine.stop()
  updateWakeSuppression()
}

/* ==========================================================================
 * 2. 小工具 / 可访问性
 * ========================================================================== */
let toastTimer = 0;
function showToast(message, ms = 2600) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('is-on'), ms);
}

/* ------------------------------ Siri 2.2 · 动效节奏 ------------------------------ */
function formatMotionScale(scale) {
  const n = Number(scale);
  return Number.isFinite(n) ? n.toFixed(1) : '1.0';
}

// 归一化 main / mock 下发的 motion：{ preset, scale, presets:[{key,label,scale}] }。
// 缺字段、未知 key、异常数值都安全回退到当前值或默认“很慢 1.9×”。
function normalizeMotion(raw, current) {
  const currentPresets = current && Array.isArray(current.presets) && current.presets.length
    ? current.presets.map((p) => ({ ...p }))
    : FALLBACK_MOTION_PRESETS.map((p) => ({ ...p }));
  if (!raw || typeof raw !== 'object') {
    return { preset: current ? current.preset : FALLBACK_MOTION.preset, scale: current ? current.scale : FALLBACK_MOTION.scale, defaultPreset: (current && current.defaultPreset) || 'slow', presets: currentPresets };
  }
  let presets = Array.isArray(raw.presets) && raw.presets.length
    ? raw.presets.map((p) => ({ key: String((p && p.key) || ''), label: String((p && p.label) || (p && p.key) || ''), scale: Number(p && p.scale) }))
      .filter((p) => p.key && p.label && Number.isFinite(p.scale) && p.scale > 0)
    : [];
  if (!presets.length) presets = currentPresets;
  const wantedKey = typeof raw.preset === 'string' ? raw.preset : '';
  let chosen = presets.find((p) => p.key === wantedKey);
  if (!chosen) chosen = presets.find((p) => p.key === (current && current.preset)) || presets.find((p) => p.key === FALLBACK_MOTION.preset) || presets[0];
  let scale = Number(raw.scale);
  if (!Number.isFinite(scale) || scale <= 0) scale = chosen.scale;
  scale = Math.min(6, Math.max(0.3, scale));
  return { preset: chosen.key, scale, defaultPreset: typeof raw.defaultPreset === 'string' ? raw.defaultPreset : ((current && current.defaultPreset) || 'slow'), presets };
}

// JS 侧与动效同步的等待（聚焦、展开兜底、滚动跟随、演示等待）：reduced-motion 下不放大。
function motionUiScale() {
  if (reducedQuery.matches) return 1;
  const s = Number(state.motion && state.motion.scale);
  return Number.isFinite(s) && s > 0 ? s : 1;
}

// 墨入计时倍率：reduced-motion 保持 2.1 的短降级（不随倍率放大），其余按用户倍率。
function motionInkScale() {
  if (reducedQuery.matches) return 1;
  const s = Number(state.motion && state.motion.scale);
  return Number.isFinite(s) && s > 0 ? s : 1;
}

/** 把倍率预计算成一组 --m-* 毫秒自定义属性，避免 CSS calc(时间 × var) 的兼容性问题。 */
function applyMotionCss(scale) {
  const root = document.documentElement;
  const s = Number(scale);
  const safe = Number.isFinite(s) && s > 0 ? s : 1;
  // reduced-motion：不放大任何动效 —— CSS 变量落回 2.1 基线倍率 1.0（配合既有 reduced 短降级）。
  const effective = reducedQuery.matches ? 1 : safe;
  root.style.setProperty('--m-scale', String(effective));
  for (const [name, base] of Object.entries(MOTION_CSS_BASE)) {
    root.style.setProperty(`--m-${name}`, `${Math.round(base * effective)}ms`);
  }
  if (els.app) els.app.dataset.motionCssScale = String(effective);
  if (els.app) els.app.dataset.motionScale = String(safe);
}

function syncMotionOptions() {
  const sel = els.motionSelect;
  if (!sel) return;
  const presets = state.motion.presets;
  const signature = presets.map((p) => `${p.key}:${p.label}:${p.scale}`).join('|');
  if (sel.dataset.sig !== signature) {
    sel.textContent = '';
    for (const p of presets) {
      const opt = document.createElement('option');
      opt.value = p.key;
      opt.textContent = `${p.label} ${formatMotionScale(p.scale)}×`;
      sel.appendChild(opt);
    }
    sel.dataset.sig = signature;
  }
  const current = presets.find((p) => p.key === state.motion.preset) || presets[0];
  if (sel.value !== current.key) sel.value = current.key;
  sel.setAttribute('aria-label', '动画速率');
  const title = `动画速率：${current.label}（${formatMotionScale(state.motion.scale)}×）—— 只影响动画节奏，不影响回答速度`;
  sel.title = title;
  if (els.motionControl) els.motionControl.title = title;
}

/** 应用一份权威 rhythm（boot/config）或本地即时选择。只读诊断可验证所有落点。 */
function applyMotion(rawMotion) {
  const next = normalizeMotion(rawMotion, state.motion);
  state.motion = next;
  const scale = next.scale;
  els.app.dataset.motion = next.preset;
  engine.setMotionScale(scale);
  applyMotionCss(scale);
  syncMotionOptions();
  return next;
}

async function onMotionSelectChange() {
  const sel = els.motionSelect;
  if (!sel) return;
  const key = sel.value;
  const chosen = state.motion.presets.find((p) => p.key === key);
  if (!chosen || key === state.motion.preset) { syncMotionOptions(); return; }
  const prev = state.motion;
  // 先本地即时生效（选中态、--m-* 变量、OrbEngine 呼吸/诞生一起变），main 的 config 事件随后以权威值覆盖。
  applyMotion({ preset: chosen.key, scale: chosen.scale, presets: prev.presets });
  showToast(`动画节奏：${chosen.label}（${formatMotionScale(chosen.scale)}×）`);
  const seq = ++state.motionRequestSeq;
  if (MOCK_MODE) {
    try { await bridge.call('setMotionPreset', { preset: chosen.key }); } catch (error) { console.warn('[siri] mock setMotionPreset failed', error); }
    return;
  }
  try {
    // 成功后 main 会 emit config（含 motion + 已缩放 timing）；handleConfig 会再次 applyMotion。
    await bridge.call('setMotionPreset', { preset: chosen.key });
  } catch (error) {
    if (seq !== state.motionRequestSeq) return;
    console.warn('[siri] setMotionPreset failed', error);
    applyMotion(prev);
    if (els.motionSelect) els.motionSelect.value = prev.preset;
    showToast('动画速率暂时没能更改，请稍后再试。');
  }
}

function announce(text) {
  if (!els.live) return;
  // 清空再写入，保证相同文案也能被读屏重新播报
  els.live.textContent = '';
  setTimeout(() => { els.live.textContent = text; }, 30);
}

function cleanErrorMessage(error) {
  let msg = String((error && error.message) || error || '刚才出了点小状况。');
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^(Uncaught\s*)?Error:\s*/i, '');
  return msg.trim() || '刚才出了点小状况。';
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function nowGreeting() {
  const d = new Date();
  const h = d.getHours();
  let period = '晚上';
  if (h >= 5 && h < 8) period = '清晨';
  else if (h >= 8 && h < 11) period = '上午';
  else if (h >= 11 && h < 13) period = '午间';
  else if (h >= 13 && h < 17) period = '午后';
  else if (h >= 17 && h < 19) period = '傍晚';
  else if (h >= 19 && h < 23) period = '晚上';
  else period = '夜深';
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const eyebrow = `此刻 · ${d.getMonth() + 1}月${d.getDate()}日 · ${weekdays[d.getDay()]}`;
  const hi = period === '夜深' ? '夜深了' : `${period}好`;
  return { eyebrow, hi, lede: '我是 Siri。说一声 Siri，或者直接问我，都在。' };
}

/* ==========================================================================
 * 3. 视觉状态
 * ========================================================================== */
function computeVisual() {
  if (state.forcedVisual) return state.forcedVisual;
  if (state.brain === 'error') return 'error';
  if (state.speaking) return 'speaking';
  if (state.recording) return 'listening';
  if (state.transcribing) return 'recognizing';
  if (state.brain === 'warming' || state.brain === 'thinking') return 'thinking';
  if (state.brain === 'answering' || state.revealing) return 'answering';
  if (state.hoverOrb && !state.dragActive) return 'hover';
  return 'idle';
}

function updateLinkLabel() {
  if (!els.linkLabel) return;
  let label;
  if (state.brainReady && state.sttReady) label = 'DSH 在线 · 语音就绪';
  else if (state.brainReady) label = 'DSH 在线';
  else if (state.sttReady) label = '语音就绪 · DSH 唤醒中';
  else label = '正在连接 DSH';
  els.linkLabel.textContent = label;
}

function updateSpeakButton() {
  if (!els.speakBtn) return;
  els.speakBtn.setAttribute('aria-pressed', String(state.autoSpeak));
  els.speakLabel.textContent = state.autoSpeak ? '朗读·开' : '朗读·关';
  els.speakIcon.setAttribute('href', state.autoSpeak ? '#i-sound' : '#i-muted');
  els.speakBtn.title = state.autoSpeak ? '自动朗读：开（点一下静音）' : '自动朗读：关（点一下开启）';
}

function updateSendState() {
  const hasText = els.input.value.trim().length > 0;
  els.sendBtn.disabled = !hasText || state.recording || state.transcribing;
}

function syncVisual() {
  const prevVis = state.visual;
  const vis = computeVisual();
  if (state.visual !== vis) {
    state.visual = vis;
    els.app.dataset.visual = vis;
    engine.setState(vis);
  }
  const forcedListening = MOCK_MODE && state.forcedVisual === 'listening';
  const listening = state.recording || forcedListening;
  els.app.classList.toggle('is-listening', !!listening);

  const status = STATUS_TEXT[vis] || '静候';
  if (els.statusLabel.textContent !== status) els.statusLabel.textContent = status;

  // 麦克风按钮
  const showStop = listening;
  const micHref = showStop ? '#i-stop' : '#i-mic';
  if (els.micIcon.getAttribute('href') !== micHref) els.micIcon.setAttribute('href', micHref);
  els.micBtn.disabled = !!state.transcribing && !showStop;
  els.micBtn.setAttribute('aria-pressed', String(!!listening));
  if (state.transcribing && !showStop) {
    els.micBtn.title = '正在辨认你的声音…';
    els.micBtn.setAttribute('aria-label', '正在辨认你的声音');
  } else if (showStop) {
    els.micBtn.title = state.recording ? '说完了？点一下结束（Esc 也可以）' : '正在聆听';
    els.micBtn.setAttribute('aria-label', '结束聆听');
  } else {
    els.micBtn.title = '与 Siri 说话';
    els.micBtn.setAttribute('aria-label', '开始聆听');
  }

  // 输入提示
  let placeholder = '和 Siri 说点什么…';
  if (listening) placeholder = '正在聆听，说完轻轻停一下…';
  else if (state.transcribing) placeholder = '正在辨认你的声音…';
  else if (vis === 'thinking') placeholder = '让我想一想，也可以继续告诉我…';
  if (els.input.placeholder !== placeholder) els.input.placeholder = placeholder;

  // 声纹文字（录音计时在 appFrame 中实时刷新）
  if (!state.recording) {
    const label = SONAR_TEXT[vis] || SONAR_TEXT.idle;
    if (els.sonarLabel.textContent !== label) els.sonarLabel.textContent = label;
  }
  updateSendState();
  updateWakeSuppression();
  if (state.hidden || state.hidingOrb || isBusyForAutoHide()) {
    clearIdleTimers();
  } else if (!MOCK_MODE && state.autoHideEnabled && !state.launching && vis === 'idle' && !state.expanding) {
    if (prevVis !== 'idle' || !state.idleTimer) scheduleIdleTimers();
  }
}

/* ==========================================================================
 * 4. 对话 DOM：空状态 / 墨入 / 轮次
 * ========================================================================== */
const PROMPTS = [
  '今晚有什么值得做的小事？',
  '用三句话讲清一个有趣的知识',
  '帮我把脑子里的思绪理一理',
];

function renderBlank() {
  removePondering();
  els.thread.innerHTML = '';
  els.thread.classList.add('is-empty');
  ScrollReset();
  const g = nowGreeting();
  const blank = document.createElement('div');
  blank.className = 'blank';
  const eyebrow = document.createElement('p');
  eyebrow.className = 'blank__eyebrow';
  eyebrow.textContent = g.eyebrow;
  const hi = document.createElement('h1');
  hi.className = 'blank__hi';
  hi.append(document.createTextNode(g.hi + '，'));
  const em = document.createElement('em');
  em.textContent = '我在。';
  hi.append(em);
  const lede = document.createElement('p');
  lede.className = 'blank__lede';
  lede.textContent = g.lede;
  const prompts = document.createElement('div');
  prompts.className = 'prompts';
  for (const text of PROMPTS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'prompt';
    b.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"/></svg><span></span>';
    b.querySelector('span').textContent = text;
    b.addEventListener('click', () => { submitText(text, { fromPrompt: true }); });
    prompts.appendChild(b);
  }
  blank.append(eyebrow, hi, lede, prompts);
  els.thread.appendChild(blank);
}

function ScrollReset() {
  state.autoScroll = true;
  requestAnimationFrame(() => { els.thread.scrollTop = 0; });
}

function hideBlank() {
  const blank = els.thread.querySelector('.blank');
  if (blank) blank.remove();
  els.thread.classList.remove('is-empty');
}

function scrollBottom(force = false) {
  if (force) state.autoScroll = true;
  if (!state.expanded) return;
  if (!state.autoScroll) return;
  els.thread.scrollTop = els.thread.scrollHeight;
}

/* ---- 逐字（逐词）墨入 ---- */
const WORD_CHAR = /[A-Za-z0-9_@#%&'\-]/;
const ATTACH_PUNCT = /[，。！？；：、…—,.!?;:）】》」』”’"']/;

function tokenizeInk(text) {
  let graphemes;
  try {
    const seg = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
    graphemes = Array.from(seg.segment(String(text)), (s) => s.segment);
  } catch {
    graphemes = Array.from(String(text));
  }
  const tokens = [];
  for (let i = 0; i < graphemes.length; i++) {
    const g = graphemes[i];
    if (g === '\n') { tokens.push({ type: 'nl', weight: 1.8 }); continue; }
    if (g === '\r') continue;
    if (/[ \t\u00a0]/.test(g)) { tokens.push({ type: 'space', text: ' ', weight: 0.3 }); continue; }
    if (WORD_CHAR.test(g)) {
      let w = g;
      while (i + 1 < graphemes.length && WORD_CHAR.test(graphemes[i + 1])) w += graphemes[++i];
      tokens.push({ type: 'word', text: w, weight: Math.max(1, w.length * 0.62) });
      continue;
    }
    // 汉字/符号：吞掉紧随其后的标点，避免标点落单到下一行开头
    let t = g;
    while (i + 1 < graphemes.length && ATTACH_PUNCT.test(graphemes[i + 1]) && !WORD_CHAR.test(graphemes[i + 1])) {
      t += graphemes[++i];
    }
    let pause = 0;
    if (/[。！？!?…]/.test(t)) pause = 4.4;
    else if (/[，,、；;：:]/.test(t)) pause = 2.5;
    else if (/[）】》」』”’"']/.test(t) && t.length === 1) pause = 0.2;
    tokens.push({ type: 'char', text: t, weight: 1 + pause });
  }
  return tokens;
}

/**
 * 把完整文本预先注入 DOM，再让每个字/词带着节奏依次「墨入」。
 * 不截断文字：读屏、复制都能拿到完整回答。
 * Siri 2.2：2.1 基线的 target / 每 token 延迟与动画时长 / 尾部 1080ms 全部乘以动效倍率，
 * 返回的 revealMs 也同步放大 → state.revealing、revealTimer、自动隐藏与唤醒抑制自然跟随。
 * prefers-reduced-motion 保持原基线（不放大；CSS 里再由 reduced 规则压成 0.22s 短淡入）。
 */
function computeInkPlan(text) {
  const tokens = tokenizeInk(text);
  const totalWeight = tokens.reduce((sum, tk) => sum + (tk.weight || 0), 0) || 1;
  const inkScale = motionInkScale();
  const baseTarget = clamp(900 + totalWeight * 39, 1020, 6200); // 2.1 基线
  const baseStep = baseTarget / totalWeight;
  const target = baseTarget * inkScale;
  const step = baseStep * inkScale;
  const adMs = clamp(baseStep * 5.6 + 320, 560, 1120) * inkScale;
  const tailMs = 1080 * inkScale;
  return { tokens, totalWeight, inkScale, baseTarget, baseStep, target, step, adMs, tailMs, revealMs: Math.round(target + tailMs) };
}

function buildInk(container, text, { instant = false } = {}) {
  container.textContent = '';
  const plan = computeInkPlan(text);
  let cursor = 0;
  for (const tk of plan.tokens) {
    if (tk.type === 'nl') {
      container.appendChild(document.createElement('br'));
      cursor += plan.step * tk.weight;
      continue;
    }
    if (tk.type === 'space') {
      container.appendChild(document.createTextNode(' '));
      cursor += plan.step * tk.weight;
      continue;
    }
    const span = document.createElement('span');
    span.className = instant ? 'ink ink--plain' : 'ink';
    span.textContent = tk.text;
    if (!instant) {
      span.style.setProperty('--d', `${Math.round(cursor)}ms`);
      span.style.setProperty('--ad', `${Math.round(plan.adMs)}ms`);
    }
    container.appendChild(span);
    cursor += plan.step * (tk.weight || 1);
  }
  const revealMs = instant ? 0 : Math.round(cursor + plan.tailMs);
  if (!instant) {
    state.lastInk = {
      textLength: String(text).length,
      tokens: plan.tokens.length,
      totalWeight: Math.round(plan.totalWeight * 100) / 100,
      preset: state.motion.preset,
      scale: state.motion.scale,
      inkScale: plan.inkScale,
      reducedMotion: reducedQuery.matches,
      baseTargetMs: Math.round(plan.baseTarget),
      targetMs: Math.round(plan.target),
      stepMs: Math.round(plan.step * 1000) / 1000,
      adMs: Math.round(plan.adMs),
      tailBaseMs: 1080,
      tailMs: Math.round(plan.tailMs),
      revealMs,
      at: Date.now(),
    };
  }
  return { revealMs };
}

/* ---- 轮次构建 ---- */
function makeMark() {
  const mark = document.createElement('span');
  mark.className = 'turn__mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = '<svg class="icon" viewBox="0 0 24 24"><use href="#i-star"/></svg>';
  return mark;
}

function markCurrentPast() {
  els.thread.querySelectorAll('.turn--siri.is-current').forEach((el) => {
    el.classList.remove('is-current');
    el.classList.add('is-past');
  });
}

function appendUserTurn(text, at = Date.now(), record = true) {
  hideBlank();
  markCurrentPast();
  const el = document.createElement('div');
  el.className = 'turn turn--user';
  const bubble = document.createElement('div');
  bubble.className = 'turn__user';
  bubble.textContent = text;
  el.appendChild(bubble);
  els.thread.appendChild(el);
  if (record) state.turns.push({ role: 'user', text, at });
  scrollBottom(true);
  return el;
}

function appendAnswerTurn(evt) {
  removePondering();
  hideBlank();
  markCurrentPast();
  const text = String(evt.text || '');
  const id = evt.id || `answer-${Date.now()}-${++state.seq}`;
  const at = Date.now();
  const el = document.createElement('div');
  el.className = 'turn turn--siri is-current';
  el.dataset.turnId = id;
  el.appendChild(makeMark());
  const content = document.createElement('div');
  content.className = 'turn__content';
  const textEl = document.createElement('div');
  textEl.className = 'turn__text';
  textEl.dataset.role = 'answer';
  content.appendChild(textEl);
  const meta = document.createElement('div');
  meta.className = 'turn__meta';
  meta.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"/></svg><span></span>';
  meta.querySelector('span').textContent = `${formatTime(at)}${evt.local ? ' · 即答' : ''}`;
  content.appendChild(meta);
  el.appendChild(content);
  els.thread.appendChild(el);

  const { revealMs } = buildInk(textEl, text, { instant: false });
  state.turns.push({ id, role: 'assistant', text, at, local: !!evt.local });

  const seq = ++state.revealSeq;
  clearTimeout(state.revealTimer);
  state.revealTurnEl = el;
  state.revealing = revealMs > 80;
  if (state.revealing) {
    state.revealTimer = setTimeout(() => {
      if (seq !== state.revealSeq) return;
      state.revealing = false;
      state.revealTurnEl = null;
      el.classList.add('turn--complete');
      if (state.brain === 'answering') state.brain = 'done';
      syncVisual();
    }, revealMs);
  } else {
    el.classList.add('turn--complete');
  }
  state.autoScroll = true;
  scrollBottom(true);
  announce(`Siri 说：${text}`);
  return { el, revealMs };
}

function showPondering(text) {
  hideBlank();
  markCurrentPast();
  if (state.ponderingEl) { setPonderingText(text); return; }
  const el = document.createElement('div');
  el.className = 'turn turn--siri is-current turn--pondering';
  el.appendChild(makeMark());
  const content = document.createElement('div');
  content.className = 'turn__content';
  const p = document.createElement('div');
  p.className = 'pondering';
  p.innerHTML = '<span class="pondering__stars" aria-hidden="true"><i></i><i></i><i></i></span><span class="pondering__text"></span><span class="pondering__dots" aria-hidden="true"><i></i><i></i><i></i></span>';
  p.querySelector('.pondering__text').textContent = text;
  content.appendChild(p);
  el.appendChild(content);
  els.thread.appendChild(el);
  state.ponderingEl = el;
  state.ponderingText = text;
  scrollBottom(true);
  announce(text);
}

function setPonderingText(text) {
  if (!state.ponderingEl) return;
  if (state.ponderingText === text) return;
  state.ponderingText = text;
  const t = state.ponderingEl.querySelector('.pondering__text');
  if (t) t.textContent = text;
}

function removePondering() {
  if (state.ponderingEl) {
    state.ponderingEl.remove();
    state.ponderingEl = null;
    state.ponderingText = null;
  }
}

function appendErrorTurn(message, code = '') {
  removePondering();
  hideBlank();
  markCurrentPast();
  const el = document.createElement('div');
  el.className = 'turn turn--error';
  el.appendChild(makeMark());
  const card = document.createElement('div');
  card.className = 'error-card';
  const title = document.createElement('p');
  title.className = 'error-card__title';
  title.textContent = '有一缕思绪没能接住';
  const msg = document.createElement('p');
  msg.className = 'error-card__msg';
  msg.textContent = message;
  card.append(title, msg);
  if (state.lastQuestion) {
    const actions = document.createElement('div');
    actions.className = 'error-card__actions';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'retry';
    retry.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-retry"/></svg><span>再试一次</span>';
    retry.addEventListener('click', () => retryLast());
    actions.appendChild(retry);
    card.appendChild(actions);
  }
  el.appendChild(card);
  els.thread.appendChild(el);
  state.turns.push({ role: 'error', text: message, code });
  scrollBottom(true);
  void code;
}

function appendNote(message) {
  removePondering();
  hideBlank();
  markCurrentPast();
  const el = document.createElement('div');
  el.className = 'turn turn--note';
  const p = document.createElement('p');
  p.className = 'note-line';
  p.textContent = message;
  el.appendChild(p);
  els.thread.appendChild(el);
  state.autoScroll = true;
  scrollBottom(true);
  announce(message);
}

function removeTransientTurns() {
  els.thread.querySelectorAll('.turn--error, .turn--note, .turn--pondering').forEach((el) => el.remove());
  state.ponderingEl = null;
  state.ponderingText = null;
  state.turns = state.turns.filter((t) => t.role === 'user' || t.role === 'assistant');
}

/* ==========================================================================
 * 5. 交互：展开 / 收起 / 新对话 / 朗读
 * ========================================================================== */
function applySavedTts(tts) {
  if (!tts || typeof tts !== 'object') return
  const cur = state.tts || {}
  const next = { ...cur }
  if (typeof tts.mode === 'string' && ['auto', 'edge', 'local'].includes(tts.mode)) next.mode = tts.mode
  if (typeof tts.edgeVoice === 'string' && tts.edgeVoice) next.edgeVoice = tts.edgeVoice
  if (typeof tts.localVoice === 'string') next.localVoice = tts.localVoice
  const rate = Number(tts.rate)
  if (Number.isFinite(rate)) next.rate = clamp(rate, 0.70, 1.30)
  const pitch = Number(tts.pitchHz)
  if (Number.isFinite(pitch)) next.pitchHz = Math.round(clamp(pitch, -20, 20))
  const volume = Number(tts.volume)
  if (Number.isFinite(volume)) next.volume = clamp(volume, 0.5, 1.5)
  state.tts = next
  state.ttsRevision = (state.ttsRevision || 0) + 1
}

// The calibration backend applies its profile immediately. When the wizard is
// still open, closing the overlay starts a fresh KWS stream with that profile. If
// the user closed while analysis was still running, refresh the already listening
// detector as soon as the late result arrives so the next utterance uses it.
function applyWakeProfileToApp(profile, meta = {}) {
  if (!profile || typeof profile !== 'object') return
  const prev = state.wakeSettings || {}
  const next = { ...prev }
  if (Number.isFinite(Number(profile.threshold))) next.threshold = Number(profile.threshold)
  if (typeof profile.variantSet === 'string') next.variantSet = profile.variantSet
  if (typeof profile.variantLabel === 'string') next.variantLabel = profile.variantLabel
  if (Number.isFinite(Number(profile.keywordsCount))) next.keywordsCount = Number(profile.keywordsCount)
  if (profile.updatedAt) next.updatedAt = profile.updatedAt
  if (Number.isFinite(Number(profile.rounds))) next.rounds = Number(profile.rounds)
  if (profile.stats && typeof profile.stats === 'object') next.stats = { ...profile.stats }
  state.wakeSettings = next
  if (meta && meta.stale && !state.settingsOpen && wakeRuntime.mode === 'kws' && wakeDetector && state.wakeEnabled) {
    try { wakeDetector.reset?.() } catch (error) { console.warn('[siri] wake profile refresh failed', error) }
  }
}

// Siri 2.5: mirror the public personalization summary/scenarios into app state.
// Used after learning/autoCollect/reset. A stale late result (settings was closed
// while kwsLearnSample was still saving) refreshes an already-listening KWS stream.
function applyWakePersonalToApp(wake, meta = {}) {
  if (!wake || typeof wake !== 'object') return
  const prev = state.wakeSettings || {}
  const next = { ...prev, ...wake }
  if (wake.personal && typeof wake.personal === 'object') {
    next.personal = {
      ...wake.personal,
      scenariosCovered: Array.isArray(wake.personal.scenariosCovered) ? wake.personal.scenariosCovered.slice() : [],
      samples: Array.isArray(wake.personal.samples) ? wake.personal.samples.map((s) => (s && typeof s === 'object' ? { ...s } : s)) : [],
    }
  }
  if (Array.isArray(wake.scenarios)) next.scenarios = wake.scenarios.map((s) => (s && typeof s === 'object' ? { ...s } : s))
  if (wake.stats && typeof wake.stats === 'object') next.stats = { ...wake.stats }
  state.wakeSettings = next
  if (meta && meta.stale && !state.settingsOpen && wakeRuntime.mode === 'kws' && wakeDetector && state.wakeEnabled) {
    try { wakeDetector.reset?.() } catch (error) { console.warn('[siri] wake personal refresh failed', error) }
  }
}

function openSettings({ preserveSpeech = false } = {}) {
  if (!settingsUI) return
  cancelPendingDismiss()
  clearIdleTimers()
  if (!state.expanded) {
    state.settingsWanted = true
    if (!state.expanding) void requestExpand()
    return
  }
  if (state.settingsOpen && settingsUI.isOpen) return
  state.settingsWanted = false
  if (state.recording) cancelListening()
  state.settingsOpen = true
  els.app.classList.add('is-settings-open')
  els.veil.classList.add('is-settings-open')
  els.orbStage.inert = true
  for (const el of [els.head, els.thread, els.dock]) { if (el) el.inert = true }
  if (!preserveSpeech && (state.speaking || state.speakPending || voice.speaking)) stopSpeaking({ notifyMain: true })
  if (state.pendingWake) {
    clearTimeout(state.wakeActionTimer)
    state.wakeActionTimer = 0
  }
  syncVisual()
  try { settingsUI.open() } catch (error) { console.warn('[siri] settings open failed', error) }
  announce('已打开 Siri 设置。')
}

function closeSettings({ restoreFocus = true, resumePending = true } = {}) {
  if (!state.settingsOpen && !(settingsUI && settingsUI.isOpen)) { state.settingsWanted = false; return }
  try { settingsUI?.close?.() } catch (error) { console.warn('[siri] settings close failed', error) }
  state.settingsOpen = false
  state.calibrationActive = false
  state.settingsWanted = false
  els.app.classList.remove('is-settings-open')
  els.veil.classList.remove('is-settings-open')
  els.orbStage.inert = false
  for (const el of [els.head, els.thread, els.dock]) { if (el) el.inert = false }
  // KWS reloads its saved calibration profile on this fresh wakeStart.
  syncVisual()
  // A user-initiated close is also a recovery opportunity: if a transient
  // microphone failure left us on legacy ASR, try KWS again now (forced legacy
  // and non-mic model failures are excluded by maybeRecoverKwsWake).
  maybeRecoverKwsWake({ manual: true })
  if (restoreFocus && state.expanded) { try { els.settingsBtn?.focus({ preventScroll: true }) } catch { /* ignore */ } }
  announce('已关闭 Siri 设置。')
  if (resumePending && state.pendingWake && state.expanded) performPendingWake()
}

async function refreshInitialSettings() {
  try {
    const rev = state.ttsRevision || 0
    const data = await bridge.call('getSettings', null)
    if (!data || typeof data !== 'object') return
    if ((state.ttsRevision || 0) === rev && data.tts) applySavedTts(data.tts)
    if (data.wake && typeof data.wake === 'object') state.wakeSettings = { ...data.wake }
  } catch (error) {
    console.warn('[siri] initial settings unavailable', error)
  }
}

function openVeil() {
  if (state.hidden || state.hidingOrb) {
    // A tray/DOCK/openSettings recall can expand while the orb is still locally
    // hidden after a "退下" phrase; reveal it before opening the veil.
    state.hidden = false;
    state.hidingOrb = false;
    els.app.classList.remove('is-hidden');
    engine.setReducedMotion(reducedQuery.matches);
    engine.start();
    engine.setState(computeVisual());
    engine.birth();
  }
  state.expanded = true;
  state.expanding = false;
  state.closing = false;
  clearTimeout(state.expandFallback);
  clearIdleTimers();
  els.app.classList.add('is-expanded');
  els.veil.inert = false;
  els.veil.setAttribute('aria-hidden', 'false');
  els.orbStage.setAttribute('aria-expanded', 'true');
  els.orbStage.setAttribute('aria-label', 'Siri：收拢心语幕');
  resizeSonar();
  updateHitRegions();
  syncVisual();
  const wantsSettings = !!state.settingsWanted;
  if (wantsSettings) {
    state.settingsWanted = false;
    setTimeout(() => { if (state.expanded && !state.settingsOpen) openSettings(); }, 0);
  }
  setTimeout(() => {
    if (!state.expanded) return;
    scrollBottom(true);
    if (!state.transcribing && !state.settingsOpen && !state.settingsWanted) {
      try { els.input.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }, Math.round(480 * motionUiScale()));
  if (!wantsSettings && state.pendingWake) performPendingWake();
}

async function requestExpand() {
  if (state.expanded || state.expanding) return;
  state.expanding = true;
  try {
    const res = await bridge.call('expand', { reason: 'orb' });
    if (res && res.launching) { state.expanding = false; return; }
    clearTimeout(state.expandFallback);
    state.expandFallback = setTimeout(() => {
      if (state.expanding && !state.expanded) { state.expanding = false; openVeil(); }
    }, Math.round(760 * motionUiScale()));
  } catch (error) {
    state.expanding = false;
    state.settingsWanted = false;
    showToast('心语幕暂时没能展开，再点一次灵珠试试。');
  }
}

function finalizeCollapse() {
  cancelPendingDismiss();
  if (state.settingsOpen || settingsUI?.isOpen) closeSettings({ restoreFocus: false, resumePending: false });
  clearIdleTimers();
  state.pendingWake = null;
  clearTimeout(state.wakeActionTimer);
  state.wakeActionTimer = 0;
  clearTimeout(state.wakeTimer);
  state.wakeTimer = 0;
  state.closing = false;
  state.expanded = false;
  state.expanding = false;
  clearTimeout(state.expandFallback);
  els.app.classList.remove('is-expanded');
  els.veil.inert = true;
  els.veil.setAttribute('aria-hidden', 'true');
  els.orbStage.setAttribute('aria-expanded', 'false');
  els.orbStage.setAttribute('aria-label', 'Siri：点按展开对话');
  state.hoverOrb = false;
  updateHitRegions();
  syncVisual();
  scheduleIdleTimers();
}

async function requestCollapse(reason = 'user') {
  if (!state.expanded || state.closing) return;
  cancelPendingDismiss();
  if (state.settingsOpen || settingsUI?.isOpen) closeSettings({ restoreFocus: false, resumePending: false });
  clearIdleTimers();
  state.pendingWake = null;
  clearTimeout(state.wakeActionTimer);
  state.wakeActionTimer = 0;
  clearTimeout(state.wakeTimer);
  state.wakeTimer = 0;
  state.closing = true;
  els.app.classList.remove('is-expanded'); // CSS 播放更慢的收拢过场
  els.veil.inert = true;
  els.veil.setAttribute('aria-hidden', 'true');
  els.orbStage.setAttribute('aria-expanded', 'false');
  els.orbStage.setAttribute('aria-label', 'Siri：点按展开对话');
  if (state.recording) cancelListening();
  if (state.forcedVisual) applyForcedVisual(null);
  try { els.input.blur(); } catch { /* ignore */ }
  try { els.orbStage.focus({ preventScroll: true }); } catch { /* ignore */ }
  // 主进程在收到 collapse 后不会回发 collapse 事件（窗口延迟缩小时长再缩小）：
  // 这里就把逻辑状态置为折叠，hit regions 随之只保留灵珠圆域。
  state.expanded = false;
  state.expanding = false;
  state.hoverOrb = false;
  updateHitRegions();
  syncVisual();
  try { await bridge.call('collapse', { reason }); } catch { /* ignore */ }
  state.closing = false;
  state.expanded = false;
  scheduleIdleTimers();
}

function stopSpeaking({ notifyMain = true } = {}) {
  state.speakSeq += 1;
  const was = voice.speaking || state.speakPending || state.speaking;
  state.speakPending = false;
  voice.stopSpeech(); // 若正在播放会回调 onSpeechEnd
  if (state.speaking) { state.speaking = false; }
  if (notifyMain && was) {
    try { bridge.call('stopSpeech', { reason: 'renderer' }).catch(() => {}); } catch { /* ignore */ }
  }
  syncVisual();
}

async function setAutoSpeak(enabled) {
  cancelPendingDismiss();
  const next = !!enabled;
  if (state.autoSpeak === next) { updateSpeakButton(); return; }
  state.autoSpeak = next;
  updateSpeakButton();
  if (!next) stopSpeaking({ notifyMain: true });
  try { await bridge.call('setAutoSpeak', { enabled: next }); } catch (error) { console.warn('[siri] setAutoSpeak failed', error); }
  syncVisual();
}

async function maybeSpeak(text, id) {
  const spoken = String(text || '').trim();
  if (!spoken) return { status: 'empty' };
  if (!state.autoSpeak) return { status: 'off', reason: 'autoSpeak-off' };
  const seq = ++state.speakSeq;
  state.speakPending = true;
  try {
    const res = await bridge.call('speak', { text: spoken, id });
    if (seq !== state.speakSeq) return { status: 'cancelled' }; // 被新的提问 / 静音 / 收起取消
    state.speakPending = false;
    if (!res || res.skipped || !res.audio) {
      if (MOCK_MODE && (!res || res.reason === 'mock-simulated')) {
        const simMs = Number(voice.simulateSpeech(spoken)) || 0;
        syncVisual();
        // Mock speech is visual-only, but it must still finish (or be stopped)
        // before a pending "退下" is allowed to hide the panel.
        await waitForSpeechEnd(Math.max(3000, simMs + 4000));
        if (seq !== state.speakSeq) return { status: 'stopped' };
        return { status: 'simulated', durationMs: simMs };
      }
      syncVisual();
      return { status: 'skipped', reason: (res && res.reason) || 'no-audio' };
    }
    const volume = Number.isFinite(Number(state.tts && state.tts.volume)) ? clamp(Number(state.tts.volume), 0.5, 1.5) : 1;
    const started = await voice.playAudio(res.audio, { volume });
    if (seq !== state.speakSeq || started === false) return { status: 'cancelled' };
    const durationMs = Number(voice.play && voice.play.durationMs) || 0;
    // Wait for the actual playback end (or stopSpeech) so phrase actions like
    // "退下" can hide only after the reply has been spoken. A generous timeout
    // guards against a lost onended; normal completion is always driven by onSpeechEnd.
    await waitForSpeechEnd(Math.max(4000, durationMs) + 5000);
    if (seq !== state.speakSeq) return { status: 'stopped' };
    return { status: 'played', durationMs };
  } catch (error) {
    if (seq !== state.speakSeq) return { status: 'cancelled' };
    state.speakPending = false;
    console.warn('[siri] speech failed', error);
    showToast('朗读暂时没能响起，文字都在这里。');
    syncVisual();
    return { status: 'failed', error: cleanErrorMessage(error) };
  }
}

function hardResetConversation() {
  cancelPendingDismiss();
  state.revealSeq += 1;
  clearTimeout(state.revealTimer);
  state.revealing = false;
  state.revealTurnEl = null;
  state.turns = [];
  state.lastQuestion = null;
  state.lastError = null;
  state.ponderingEl = null;
  state.ponderingText = null;
  state.sessionSeq += 1;
  state.brain = 'idle';
  els.thread.innerHTML = '';
  renderBlank();
}

async function newConversation() {
  cancelPendingDismiss();
  stopSpeaking({ notifyMain: true });
  if (state.recording) cancelListening();
  state.transcribing = false;
  if (state.forcedVisual) applyForcedVisual(null);
  hardResetConversation();
  syncVisual();
  announce('已开始新的对话');
  scrollBottom(true);
  if (state.expanded) {
    try { els.input.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  try { await bridge.call('newSession'); } catch (error) { console.warn('[siri] newSession failed', error); }
}

/* ==========================================================================
 * 6. 提问 / 回答 / 错误
 * ========================================================================== */
async function submitText(raw, { fromPrompt = false, retry = false } = {}) {
  cancelPendingDismiss();
  const explicit = typeof raw === 'string';
  const text = (explicit ? raw : els.input.value).trim();
  if (!text) return;
  if (state.transcribing) { showToast('还在辨认上一句话，稍等一下。'); return; }
  if (state.recording) { state.recording = false; voice.cancelCapture(); }
  if (state.forcedVisual) applyForcedVisual(null);

  // 若上一轮还在等待，先让主进程取消
  if (state.ponderingEl) {
    try { await bridge.call('cancel'); } catch { /* ignore */ }
    removePondering();
  }
  if (!explicit) {
    els.input.value = '';
    autosize();
  }
  updateSendState();
  if (state.speaking || state.speakPending) stopSpeaking({ notifyMain: true });
  stopRevealQuick(); // 之前的回答若还在墨入，保留动画自然结束；这里只断开计时器

  removeTransientTurns();
  state.lastQuestion = text;
  state.lastError = null;
  state.autoScroll = true;
  state.sessionSeq += 1;
  state.brain = 'thinking';
  if (!retry) appendUserTurn(text);
  showPondering(PONDER_TEXT.thinking);
  syncVisual();
  void fromPrompt;
  try {
    await bridge.call('ask', { text });
  } catch (error) {
    handleErrorEvent({ kind: 'error', message: cleanErrorMessage(error), code: 'ask-failed' });
  }
}

function stopRevealQuick() {
  // 不断开视觉动画：只把「正在墨入」的完成计时交给旧元素自然收尾
  state.revealSeq += 1;
  clearTimeout(state.revealTimer);
  state.revealing = false;
  state.revealTurnEl = null;
}

async function retryLast() {
  const q = state.lastQuestion;
  if (!q) {
    showToast('那一句已经散在风里了，再问我一次好吗？');
    return;
  }
  const code = state.lastError && state.lastError.code ? String(state.lastError.code) : '';
  if (code && /dsh|brain|ask-failed/i.test(code)) {
    try { await bridge.call('retryBrain'); } catch { /* ignore */ }
  }
  await submitText(q, { retry: true });
}

function handleStatus(evt) {
  const s = evt && evt.state;
  if (s === 'warming' || s === 'thinking') {
    state.brain = s;
    showPondering(s === 'warming' ? PONDER_TEXT.warming : PONDER_TEXT.thinking);
    syncVisual();
  } else if (s === 'answering') {
    if (state.brain !== 'error') state.brain = 'answering';
    setPonderingText(PONDER_TEXT.answering);
    syncVisual();
  } else if (s === 'done') {
    if (state.brain !== 'error') state.brain = 'done';
    removePondering();
    syncVisual();
  } else if (s === 'ready') {
    state.brainReady = true;
    updateLinkLabel();
    // 主进程可能因 retryBrain 在提问进行中送来 ready：不要打断正在等待的回答。
    if (!state.ponderingEl && !state.revealing && !state.speaking && (state.brain === 'done' || state.brain === 'idle' || state.brain === 'warming')) {
      state.brain = 'done';
    }
    syncVisual();
  } else if (s === 'error') {
    state.brain = 'error';
    if (evt.detail) setPonderingText(String(evt.detail));
    syncVisual();
  } else if (s === 'idle') {
    state.brain = 'idle';
    syncVisual();
  }
}

// Siri 2.5 phrase actions: main has already reset its DSH session before sending
// action:'newConversation'. The renderer only clears its visible conversation and
// displays this reply as the first turn; it must NOT send another newSession.
function resetConversationViewForAction() {
  cancelPendingDismiss();
  stopSpeaking({ notifyMain: false });
  if (state.recording) cancelListening();
  state.transcribing = false;
  if (state.forcedVisual) applyForcedVisual(null);
  hardResetConversation();
  announce('已开始新的对话');
  scrollBottom(true);
}

function handleAnswer(evt) {
  const text = String(evt && evt.text != null ? evt.text : '').trim();
  if (!text) return;
  // Only the top-level action is authoritative (legacy/nested data.action is ignored).
  const action = evt && typeof evt.action === 'string' ? evt.action : null;
  cancelPendingDismiss();
  if (action === 'newConversation') resetConversationViewForAction();
  removePondering();
  state.brain = 'answering';
  state.lastError = null;
  appendAnswerTurn({ ...evt, text });
  syncVisual();
  engine.pulse(0.4, 0.35);
  const speechPromise = maybeSpeak(text, evt.id);
  if (action === 'hide') {
    armPendingDismiss(evt, speechPromise);
    return;
  }
  void speechPromise;
  if (action === 'openSettings') openSettings({ preserveSpeech: true });
}

function handleErrorEvent(evt) {
  cancelPendingDismiss();
  removePondering();
  const message = String((evt && evt.message) || '刚才有一缕思绪没能接住。').trim();
  state.brain = 'error';
  state.lastError = { message, code: (evt && evt.code) || '', id: (evt && evt.id) || null };
  stopSpeaking({ notifyMain: true });
  appendErrorTurn(message, (evt && evt.code) || '');
  syncVisual();
  announce(`出了点小状况：${message}`);
}

function handleCancelled() {
  removePondering();
  if (state.brain === 'thinking' || state.brain === 'warming' || state.brain === 'answering') state.brain = 'done';
  syncVisual();
}

/* ==========================================================================
 * 7. 语音：聆听 → 辨认 → 提问
 * ========================================================================== */
function cancelListening() {
  if (!state.recording) return;
  state.recording = false;
  voice.cancelCapture();
  syncVisual();
}

async function toggleMic() {
  if (state.transcribing) return;
  if (state.recording) { finishListening('button'); return; }
  if (!state.expanded) { await requestExpand(); }
  await startListening();
}

async function startListening() {
  if (state.recording || state.transcribing) return;
  cancelPendingDismiss();
  if (state.speaking || state.speakPending) stopSpeaking({ notifyMain: true });
  if (state.forcedVisual) applyForcedVisual(null);
  if (state.ponderingEl) {
    // 正在等待上一句回答时开始说话：让主进程取消上一问
    try { await bridge.call('cancel'); } catch { /* ignore */ }
    removePondering();
    if (state.brain === 'thinking' || state.brain === 'warming' || state.brain === 'answering') state.brain = 'done';
  }
  state.recording = true;
  const listenAt = performance.now();
  state.recStartedAt = listenAt;
  state.listenRequestedAt = listenAt;
  state.captureStarts = (state.captureStarts || 0) + 1;
  state.autoScroll = true;
  syncVisual();
  announce('正在聆听');
  try {
    await voice.startCapture({ allowSimulation: MOCK_MODE, simDuration: 2900 });
    if (state.recording) state.captureActiveAt = voice.cap?.startedAt || performance.now();
  } catch (error) {
    if (!state.recording) return;
    state.recording = false;
    syncVisual();
    const msg = cleanErrorMessage(error);
    appendNote(msg);
    showToast(msg, 3600);
    announce(msg);
  }
}

async function finishListening(reason = 'auto') {
  if (!state.recording) return;
  state.recording = false;
  const cap = voice.stopCapture();
  if (!cap) { syncVisual(); return; }
  if (cap.simulated) {
    if (reason === 'silence-empty') { syncVisual(); return; }
  } else {
    if (cap.durationMs < 420) {
      appendNote('刚才那句太轻了，我再听一次好吗？');
      syncVisual();
      return;
    }
    if (!cap.speechDetected && reason !== 'button' && reason !== 'max') {
      appendNote('没听到声音，靠近一点、慢慢说，我在听。');
      syncVisual();
      return;
    }
    if (!cap.pcm || cap.pcm.byteLength < 2) {
      appendNote('刚才那句太轻了，我再听一次好吗？');
      syncVisual();
      return;
    }
  }
  state.transcribing = true;
  const session = state.sessionSeq;
  syncVisual();
  announce('正在辨认你的声音');
  try {
    // Only VoiceIO command captures carry source:'command'. The legacy wake
    // detector has its own transcribe call in installLegacyWake (no source), so
    // wake-word matching is never saved as a spoken command.
    const res = await bridge.call('transcribe', { pcm: cap.pcm, sampleRate: 16000, language: 'auto', source: 'command' });
    if (session !== state.sessionSeq) { return; } // 期间开始了新对话 / 新提问
    state.transcribing = false;
    const text = String((res && res.text) || '').trim();
    if (!text) {
      appendNote(cap.simulated ? '（预览）刚才是一段模拟聆听，没有真的打开麦克风。' : '没听清，再说一次好吗？');
      syncVisual();
      return;
    }
    // Siri 2.6: a very short clip can make SenseVoice's forced fallback decode
    // punctuation-only garbage such as "The." even though VAD found no speech.
    // Keep it out of DSH; main may already have saved it locally for iteration.
    if (isLikelyNoiseTranscript(text, res)) {
      state.noiseGuardCount = (state.noiseGuardCount || 0) + 1;
      els.input.value = '';
      autosize();
      updateSendState();
      appendNote(NOISE_TRANSCRIPT_NOTE);
      showToast('刚才只录到一点杂音，没听清。', 2800);
      syncVisual();
      announce(NOISE_TRANSCRIPT_NOTE);
      return;
    }
    els.input.value = text;
    autosize();
    updateSendState();
    await submitText(text, { fromPrompt: true });
    // The recognised sentence already lives in the thread; don't leave it in
    // the composer as if it were an unsent draft after a voice question.
    els.input.value = '';
    autosize();
    updateSendState();
  } catch (error) {
    if (session !== state.sessionSeq) { state.transcribing = false; return; }
    state.transcribing = false;
    const msg = cleanErrorMessage(error);
    appendNote(msg);
    showToast(msg, 3600);
    syncVisual();
    void reason;
  }
}

/* ==========================================================================
 * 8. 指针 / 悬停 / 拖拽
 * ========================================================================== */
const press = { active: false, id: null, x0: 0, y0: 0, dragging: false, startedAt: 0 };

function localPointer(x, y, overOrb) {
  if (state.dragActive) { engine.setPointerPoint(x, y, true); return; }
  engine.setPointerPoint(x, y, true);
  const over = !!overOrb;
  if (state.hoverOrb !== over) { state.hoverOrb = over; syncVisual(); }
}

function enterDragVisual() {
  state.dragActive = true;
  engine.setDrag(true);
  els.app.classList.add('is-dragging');
  syncVisual();
}

function exitDragVisual() {
  state.dragActive = false;
  engine.setDrag(false);
  engine.setPress(false);
  els.app.classList.remove('is-dragging');
  press.active = false;
  press.dragging = false;
  syncVisual();
}

function startDragFromOrb(e) {
  press.dragging = true;
  enterDragVisual();
  try { bridge.call('dragStart').catch(() => {}); } catch { /* ignore */ }
  void e;
}

function onOrbDown(e) {
  if (e.button !== undefined && e.button !== 0) return;
  if (state.dragActive) return;
  press.active = true;
  press.id = e.pointerId;
  press.x0 = e.clientX;
  press.y0 = e.clientY;
  press.dragging = false;
  press.startedAt = performance.now();
  engine.setPress(true);
  try { els.orbStage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  e.preventDefault();
}

function onOrbMove(e) {
  if (!press.active || e.pointerId !== press.id) return;
  const dx = e.clientX - press.x0;
  const dy = e.clientY - press.y0;
  if (!press.dragging && Math.hypot(dx, dy) > 6) startDragFromOrb(e);
}

function onOrbUp(e) {
  if (!press.active || (e.pointerId !== undefined && e.pointerId !== press.id)) return;
  const wasDragging = press.dragging;
  press.active = false;
  press.dragging = false;
  engine.setPress(false);
  try { els.orbStage.releasePointerCapture(press.id); } catch { /* ignore */ }
  if (wasDragging) {
    exitDragVisual();
    try { bridge.call('dragEnd').catch(() => {}); } catch { /* ignore */ }
  } else if (e.type !== 'pointercancel' && e.type !== 'lostpointercapture') {
    handleOrbActivate();
  }
  void e;
}

function handleOrbActivate() {
  if (state.expanded) requestCollapse('orb');
  else requestExpand();
}

function applyMainDrag(active) {
  if (active) {
    if (!state.dragActive) enterDragVisual();
  } else if (state.dragActive) {
    exitDragVisual();
  }
}

function handleMainPointer(evt) {
  const inside = !!evt.inside && Number.isFinite(evt.x) && evt.x > -400;
  engine.setPointerPoint(evt.x, evt.y, inside);
  const over = inside && !!evt.overOrb && !state.dragActive;
  if (state.hoverOrb !== over) { state.hoverOrb = over; syncVisual(); }
}

/* ==========================================================================
 * 9. Hit regions（点击穿透）
 * ========================================================================== */
function computeHitRegions() {
  const w = window.innerWidth || 520;
  const h = window.innerHeight || 240;
  const list = [{ type: 'circle', cx: w - 120, cy: 120, r: 98 }];
  if (state.expanded) {
    list.push({ type: 'rect', x: 24, y: 176, w: Math.max(0, w - 48), h: Math.max(0, h - 188) });
  }
  return list;
}

function updateHitRegions() {
  try {
    const p = bridge.call('setHitRegions', { regions: computeHitRegions() });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* ignore */ }
}

/* ==========================================================================
 * 10. 主进程事件
 * ========================================================================== */
function handleConfig(evt) {
  const cfg = (evt && evt.config) || {};
  if (cfg.timing && typeof cfg.timing === 'object') {
    state.timing = { ...state.timing, ...cfg.timing };
    if (wakeDetector) wakeDetector.setConfig(wakeTimingPatch());
  }
  // Siri 2.2：权威动效节奏由 main config 事件下发（preset/scale/presets）；收到即应用。
  if (cfg.motion && typeof cfg.motion === 'object') {
    applyMotion(cfg.motion);
  }
  if (cfg.wake && Array.isArray(cfg.wake.words)) {
    state.wakeWords = cfg.wake.words.slice();
    state.wakeGreetings = Array.isArray(cfg.wake.greetings) ? cfg.wake.greetings.slice() : state.wakeGreetings;
    if (wakeDetector) wakeDetector.setConfig(wakeTimingPatch());
  }
  if (typeof cfg.autoSpeak === 'boolean') {
    state.autoSpeak = cfg.autoSpeak;
    updateSpeakButton();
    if (!state.autoSpeak) stopSpeaking({ notifyMain: false });
  }
  if (typeof cfg.autoHideEnabled === 'boolean') {
    state.autoHideEnabled = cfg.autoHideEnabled;
    if (!state.autoHideEnabled) clearIdleTimers();
  }
  if (typeof cfg.wakeEnabled === 'boolean') {
    const wasEnabled = state.wakeEnabled;
    state.wakeEnabled = cfg.wakeEnabled;
    applyWakeEnabled({ userToggle: wasEnabled !== cfg.wakeEnabled && cfg.wakeEnabled === true });
  }
  if (cfg.tts && typeof cfg.tts === 'object') applySavedTts(cfg.tts);
  syncVisual();
  if (state.autoHideEnabled && !state.hidden && !state.hidingOrb) scheduleIdleTimers();
}

function handleMainStopSpeech() {
  state.speakSeq += 1;
  state.speakPending = false;
  voice.stopSpeech();
  if (state.speaking) state.speaking = false;
  syncVisual();
}

function handleRelaunch() {
  cancelPendingDismiss();
  clearIdleTimers();
  state.pendingWake = null;
  clearTimeout(state.wakeActionTimer);
  state.wakeActionTimer = 0;
  clearTimeout(state.wakeTimer);
  state.wakeTimer = 0;
  stopSpeaking({ notifyMain: false });
  state.recording = false;
  voice.cancelCapture();
  state.transcribing = false;
  state.hidden = false;
  state.hidingOrb = false;
  state.launching = true;
  els.app.classList.remove('is-hidden');
  engine.setReducedMotion(reducedQuery.matches);
  engine.start();
  if (state.forcedVisual) applyForcedVisual(null);
  // 再次从开始菜单唤出 ≠ 新对话：保留 thread / turns 与 DSH sessionId，只收掉临时状态。
  if (state.ponderingEl) {
    try { bridge.call('cancel').catch(() => {}); } catch { /* ignore */ }
    removePondering();
  }
  els.thread.querySelectorAll('.turn--note').forEach((el) => el.remove());
  state.turns = state.turns.filter((t) => t.role === 'user' || t.role === 'assistant');
  state.lastError = null;
  if (['warming', 'thinking', 'answering', 'error'].includes(state.brain)) state.brain = 'done';
  state.revealSeq += 1;
  clearTimeout(state.revealTimer);
  state.revealing = false;
  state.revealTurnEl = null;
  // 让仍在墨入的那一句立刻完成显现
  const cur = els.thread.querySelector('.turn--siri.is-current');
  if (cur && !cur.classList.contains('turn--pondering')) {
    cur.classList.add('turn--complete');
    cur.querySelectorAll('.ink').forEach((sp) => sp.classList.add('ink--plain'));
  }
  // 清空尚未发送的临时输入
  els.input.value = '';
  autosize();
  updateSendState();
  finalizeCollapse();
  syncVisual();
  clearTimeout(state.relaunchTimer);
  state.relaunchTimer = setTimeout(() => {
    engine.birth();
  }, Number(state.timing.relaunchBirthDelayMs) || 900);
}

function onBridgeEvent(evt) {
  if (!evt || typeof evt !== 'object') return;
  switch (evt.kind) {
    case 'ready': {
      state.info = evt.info || state.info;
      if (evt.info) {
        state.brainReady = !!evt.info.brain;
        state.sttReady = !!evt.info.stt;
      }
      updateLinkLabel();
      syncVisual();
      break;
    }
    case 'status': handleStatus(evt); break;
    case 'answer': handleAnswer(evt); break;
    case 'error': handleErrorEvent(evt); break;
    case 'expand': openVeil(); break;
    case 'collapse': finalizeCollapse(); break;
    case 'relaunch': handleRelaunch(); break;
    case 'landed':
      state.launching = false;
      engine.landed();
      syncVisual();
      scheduleIdleTimers();
      if (state.pendingWake && state.expanded) performPendingWake();
      break;
    case 'wake': handleWake(evt); break;
    case 'hidden': handleHidden(); break;
    case 'pointer': handleMainPointer(evt); break;
    case 'drag': applyMainDrag(!!evt.active); break;
    case 'config': handleConfig(evt); break;
    case 'openSettings': openSettings(); break;
    case 'stopSpeech': handleMainStopSpeech(); break;
    case 'brainReady': state.brainReady = true; updateLinkLabel(); syncVisual(); break;
    case 'sttReady': state.sttReady = true; updateLinkLabel(); syncVisual(); break;
    case 'cancelled': handleCancelled(); break;
    default: break;
  }
}

/* ==========================================================================
 * 11. 面板小画布：声纹带
 * ========================================================================== */
let sonarCtx = null;
let sonarDpr = 1;
function resizeSonar() {
  if (!els.sonarCanvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  sonarDpr = dpr;
  const w = 64, h = 22;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (els.sonarCanvas.width !== pw || els.sonarCanvas.height !== ph) {
    els.sonarCanvas.width = pw;
    els.sonarCanvas.height = ph;
  }
  sonarCtx = els.sonarCanvas.getContext('2d');
}

function waveBars(vis, t) {
  const bars = 26;
  const out = new Float32Array(bars);
  const liveWave = voice.wave;
  if (vis === 'listening') {
    if (!MOCK_MODE && voice.capturing) {
      for (let i = 0; i < bars; i++) {
        const idx = Math.floor((i / bars) * liveWave.length);
        out[i] = clamp(Math.abs(liveWave[idx]) * 1.35 + 0.06);
      }
    } else {
      const env = 0.3 + 0.28 * Math.pow(0.5 + 0.5 * Math.sin(t * 2.05), 1.4) + 0.07 * Math.sin(t * 0.7);
      for (let i = 0; i < bars; i++) {
        out[i] = clamp(env * (0.45 + 0.55 * Math.abs(Math.sin(i * 0.47 + t * 3.4))) + 0.12 * Math.abs(Math.sin(i * 1.13 - t * 6.2)));
      }
    }
  } else if (vis === 'speaking') {
    if (!MOCK_MODE && voice.speaking) {
      for (let i = 0; i < bars; i++) {
        const idx = Math.floor((i / bars) * liveWave.length);
        out[i] = clamp(Math.abs(liveWave[idx]) * 1.1 + 0.08);
      }
    } else {
      const env = 0.3 + 0.5 * Math.pow(Math.abs(Math.sin(t * 3.25 + Math.sin(t * 0.8) * 0.6)), 1.2);
      for (let i = 0; i < bars; i++) {
        out[i] = clamp(env * (0.42 + 0.58 * Math.abs(Math.sin(i * 0.58 + t * 2.9))) * 0.86 + 0.09);
      }
    }
  } else if (vis === 'thinking' || vis === 'recognizing') {
    for (let i = 0; i < bars; i++) {
      out[i] = 0.13 + 0.17 * Math.pow(0.5 + 0.5 * Math.sin(i * 0.55 - t * 2.2), 2) + 0.05 * Math.abs(Math.sin(i * 0.23 + t * 0.9));
    }
  } else if (vis === 'error') {
    for (let i = 0; i < bars; i++) {
      out[i] = 0.08 + 0.07 * Math.pow(0.5 + 0.5 * Math.sin(i * 0.4 + t * 0.5), 2);
    }
  } else {
    for (let i = 0; i < bars; i++) {
      out[i] = 0.1 + 0.12 * Math.pow(0.5 + 0.5 * Math.sin(i * 0.35 + t * 0.72), 2) + 0.035 * Math.abs(Math.sin(i * 0.17 - t * 0.4));
    }
  }
  return out;
}

const SONAR_COLORS = {
  listening: ['#b4f0ff', '#95d9ff', '#b5aeff'],
  speaking: ['#ffe3c6', '#ffc9a6', '#c1dcff'],
  answering: ['#ffe3c6', '#c3d8ff', '#b8b3ff'],
  thinking: ['#cbb8ff', '#a9a9ff', '#8ecfff'],
  recognizing: ['#cbb8ff', '#a9a9ff', '#8ecfff'],
  error: ['#ffb992', '#e79683'],
  idle: ['#acc8f6', '#9db9ec', '#b9b7ee'],
  hover: ['#c4e8ff', '#a4ccff', '#c5bcff'],
};

function drawSonar(now) {
  if (!state.expanded || !sonarCtx) return;
  const ctx = sonarCtx;
  const dpr = sonarDpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, 64, 22);
  const vis = computeVisual();
  const t = now / 1000;
  const vals = waveBars(vis, t);
  const colors = SONAR_COLORS[vis] || SONAR_COLORS.idle;
  const bars = vals.length;
  const bw = 1.5;
  const gap = (64 - bars * bw) / (bars - 1);
  for (let i = 0; i < bars; i++) {
    const v = clamp(vals[i]);
    const h = 2.4 + v * 15.5;
    const x = i * (bw + gap);
    const y = 11 - h / 2;
    ctx.globalAlpha = 0.42 + 0.55 * v;
    ctx.fillStyle = colors[Math.min(colors.length - 1, Math.floor((i / bars) * colors.length))];
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, bw, h, bw / 2);
    else ctx.rect(x, y, bw, h);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ==========================================================================
 * 12. 自检 / 调试（仅 Mock）
 * ========================================================================== */
function applyForcedVisual(vis) {
  state.forcedVisual = vis || null;
  engine.setForcedState(state.forcedVisual);
  syncVisual();
}

function renderSeeded(turns) {
  removePondering();
  hideBlank();
  const scroll = els.thread;
  scroll.innerHTML = '';
  scroll.classList.remove('is-empty');
  state.turns = [];
  state.revealing = false;
  state.revealSeq += 1;
  clearTimeout(state.revealTimer);
  state.revealTurnEl = null;
  state.ponderingEl = null;
  state.brain = 'done';
  const list = (turns || []).map((t, i) => ({
    role: t.role === 'assistant' ? 'assistant' : 'user',
    text: String(t.text || ''),
    at: t.at || (Date.now() - (turns.length - i) * 65000),
    local: !!t.local,
  }));
  list.forEach((t, i) => {
    const isLast = i === list.length - 1;
    if (t.role === 'user') {
      appendUserTurn(t.text, t.at, true);
    } else {
      hideBlank();
      const el = document.createElement('div');
      el.className = 'turn turn--siri turn--complete ' + (isLast ? 'is-current' : 'is-past');
      el.appendChild(makeMark());
      const content = document.createElement('div');
      content.className = 'turn__content';
      const textEl = document.createElement('div');
      textEl.className = 'turn__text';
      buildInk(textEl, t.text, { instant: true });
      content.appendChild(textEl);
      const meta = document.createElement('div');
      meta.className = 'turn__meta';
      meta.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-star"/></svg><span></span>';
      meta.querySelector('span').textContent = `${formatTime(t.at)}${t.local ? ' · 即答' : ''}`;
      content.appendChild(meta);
      el.appendChild(content);
      els.thread.appendChild(el);
      state.turns.push({ role: 'assistant', text: t.text, at: t.at, local: t.local });
    }
  });
  state.brain = 'done';
  state.autoScroll = true;
  const lastUser = [...list].reverse().find((t) => t.role === 'user');
  state.lastQuestion = lastUser ? lastUser.text : null;
  syncVisual();
  requestAnimationFrame(() => { els.thread.scrollTop = els.thread.scrollHeight; });
}

function installDemoHooks() {
  if (!MOCK_MODE) return;
  const mock = bridge.__mock;
  window.__mock = mock;
  window.__siriDemo = {
    bridge,
    mock,
    engine,
    voice,
    settingsUI,
    state,
    openSettings() { openSettings(); },
    closeSettings(options) { closeSettings(options); },
    async expand() {
      await requestExpand();
      const start = performance.now();
      while (!state.expanded && performance.now() - start < 1500) await delay(20);
      // 等待展开的 clip/内容错峰/底部控件全部入场（随动效倍率放大；normal=1500ms，slow=2850ms）。
      await delay(Math.max(980, Math.round(1500 * motionUiScale())));
    },
    async collapse() {
      await requestCollapse('demo');
      await delay(Math.round(700 * motionUiScale()));
    },
    setMotionPreset(key) {
      const presets = state.motion.presets;
      const chosen = presets.find((p) => p.key === key) || FALLBACK_MOTION_PRESETS.find((p) => p.key === key);
      if (!chosen) return false;
      applyMotion({ preset: chosen.key, scale: chosen.scale, presets });
      // 也走一遍 mock bridge：让模拟的 config/timing 跟随（与真实 main 的 setMotionPreset→config 对齐）。
      try { const p = bridge.call('setMotionPreset', { preset: chosen.key }); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
      return true;
    },
    getMotion() { return { ...state.motion, presets: state.motion.presets.map((p) => ({ ...p })) }; },
    async ask(text) { await submitText(String(text)); },
    async askAndWait(text, timeout = 12000) {
      const before = state.turns.length;
      await submitText(String(text));
      const start = performance.now();
      while (performance.now() - start < timeout) {
        const last = state.turns[state.turns.length - 1];
        if (state.turns.length > before + 1 && last && last.role === 'assistant' && !state.revealing) break;
        await delay(60);
      }
      await delay(80);
    },
    forceVisual(vis) { applyForcedVisual(vis); },
    seed(turns) { renderSeeded(turns); },
    injectError(message, code = 'demo-error') {
      mock.emitError('demo-error', message, code);
    },
    emit(evt) { mock.emit(evt); },
    status(kind, detail = null) { mock.emit({ kind: 'status', id: null, state: kind, detail }); },
    async answerInject(text, id = 'demo-answer') { mock.interruptAsk(); return mock.injectAnswer(text, id); },
    setAutoSpeak(enabled) { return setAutoSpeak(enabled); },
    mute(on) { return setAutoSpeak(!on); },
    setInput(text) { els.input.value = String(text); autosize(); updateSendState(); },
    async clickSend() { if (!els.sendBtn.disabled) await submitText(); },
    snapshot() {
      return {
        visual: computeVisual(), brain: state.brain, expanded: state.expanded, closing: state.closing,
        autoSpeak: state.autoSpeak, speaking: state.speaking, speakingReal: voice.speaking, recording: state.recording,
        transcribing: state.transcribing, revealing: state.revealing, brainReady: state.brainReady, sttReady: state.sttReady,
        turns: state.turns.map((t) => ({ role: t.role, length: (t.text || '').length })),
        hitRegions: computeHitRegions(), mockHitRegions: bridge.__hitRegions || [],
    placeholder: els.input.placeholder, status: els.statusLabel.textContent, sonar: els.sonarLabel.textContent,
    micDisabled: els.micBtn.disabled, sendDisabled: els.sendBtn.disabled, inkCount: els.thread.querySelectorAll('.ink').length,
    motion: state.motion.preset, motionScale: state.motion.scale,
    settingsOpen: state.settingsOpen, calibrationActive: state.calibrationActive,
    settingsView: settingsUI ? settingsUI.view : 'unavailable', settingsWanted: state.settingsWanted,
    tts: { ...state.tts },
    hidden: state.hidden, hidingOrb: state.hidingOrb,
    pendingDismiss: state.pendingDismiss ? { actionId: state.pendingDismiss.actionId, phase: state.pendingDismiss.phase, answerId: state.pendingDismiss.answerId } : null,
    };
    },
    async wait(ms) { await delay(ms); },
  };
}

/* ==========================================================================
 * 13. 启动
 * ========================================================================== */
function autosize() {
  const input = els.input;
  input.style.height = 'auto';
  const next = Math.min(108, Math.max(38, input.scrollHeight || 38));
  input.style.height = `${next}px`;
}

function onInputKeydown(e) {
  cancelPendingDismiss();
  touchActivity();
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!els.sendBtn.disabled) submitText();
  }
}

function onGlobalKeydown(e) {
  cancelPendingDismiss();
  if (e.key === 'Escape' && state.settingsOpen) {
    e.preventDefault();
    if (settingsUI && settingsUI.isOpen && typeof settingsUI.requestClose === 'function') settingsUI.requestClose();
    else closeSettings();
    return;
  }
  if (e.key === 'Escape') {
    if (state.recording) { finishListening('escape'); e.preventDefault(); return; }
    if (state.expanded) { requestCollapse('escape'); e.preventDefault(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'L' || e.key === 'l')) {
    e.preventDefault();
    if (state.expanded) requestCollapse('hotkey');
    else requestExpand();
  }
}

function wireDom() {
  // Any new pointer interaction cancels a queued "退下" dismiss (e.g. the user
  // starts typing, touches the orb, opens settings, or clicks another control).
  els.app.addEventListener('pointerdown', () => cancelPendingDismiss(), { capture: true, passive: true });
  els.orbStage.addEventListener('pointerdown', () => touchActivity());
  els.orbStage.addEventListener('pointerdown', onOrbDown);
  els.orbStage.addEventListener('pointermove', onOrbMove);
  els.orbStage.addEventListener('pointerup', onOrbUp);
  els.orbStage.addEventListener('pointercancel', onOrbUp);
  els.orbStage.addEventListener('lostpointercapture', onOrbUp);
  window.addEventListener('pointerup', (e) => { if (press.active) onOrbUp(e); });
  window.addEventListener('pointermove', (e) => {
    if (state.dragActive) { engine.setPointerPoint(e.clientX, e.clientY, true); return; }
    const over = !!(e.target && e.target.closest && e.target.closest('#orb-stage'));
    localPointer(e.clientX, e.clientY, over);
  }, { passive: true });
  document.addEventListener('mouseleave', () => {
    if (state.dragActive) return;
    engine.resetGaze();
    if (state.hoverOrb) { state.hoverOrb = false; syncVisual(); }
  });

  els.orbStage.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      cancelPendingDismiss();
      handleOrbActivate();
    }
  });

  els.input.addEventListener('input', () => { cancelPendingDismiss(); touchActivity(); autosize(); updateSendState(); });
  els.input.addEventListener('keydown', onInputKeydown);
  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!els.sendBtn.disabled) submitText();
  });
  els.micBtn.addEventListener('click', toggleMic);
  els.newBtn.addEventListener('click', newConversation);
  els.settingsBtn?.addEventListener('click', () => openSettings());
  els.collapseBtn.addEventListener('click', () => requestCollapse('button'));
  els.speakBtn.addEventListener('click', () => setAutoSpeak(!state.autoSpeak));
  if (els.motionSelect) {
    els.motionSelect.addEventListener('change', () => {
      touchActivity();
      onMotionSelectChange();
    });
  }
  els.veil.addEventListener('pointerdown', () => touchActivity(), { passive: true });

  els.thread.addEventListener('scroll', () => {
    const gap = els.thread.scrollHeight - els.thread.scrollTop - els.thread.clientHeight;
    state.autoScroll = gap < 42 || els.thread.scrollHeight <= els.thread.clientHeight + 2;
  }, { passive: true });

  window.addEventListener('keydown', onGlobalKeydown);

  window.addEventListener('resize', () => {
    updateHitRegions();
    resizeSonar();
  });

  const onReducedChange = () => {
    const reduced = reducedQuery.matches;
    engine.setReducedMotion(reduced);
    els.app.classList.toggle('is-reduced-motion', reduced);
    applyMotionCss(state.motion.scale);
  };
  els.app.classList.toggle('is-reduced-motion', reducedQuery.matches);
  if (typeof reducedQuery.addEventListener === 'function') reducedQuery.addEventListener('change', onReducedChange);
  else if (typeof reducedQuery.addListener === 'function') reducedQuery.addListener(onReducedChange);
}

/* ---- 主循环：声纹、语音 tick、滚动跟随 ---- */
function appFrame(now) {
  requestAnimationFrame(appFrame);
  try { voice.tick(now); } catch (error) { /* 语音异常不应拖垮画面 */ }
  // 喂给灵珠引擎的实时信号（非 mock 强制态）
  if (!state.forcedVisual) engine.setSignal(voice.micLevel, voice.speechLevel, voice.wave);
  else engine.setSignal(0, 0, null);

  if (state.expanded) {
    drawSonar(now);
    if (state.recording) {
      const el = (now - state.recStartedAt) / 1000;
      const txt = `聆听中·${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')}`;
      if (els.sonarLabel.textContent !== txt) els.sonarLabel.textContent = txt;
    }
    if (state.revealing && state.autoScroll && now - state.lastRevealScroll > Math.round(230 * motionUiScale())) {
      state.lastRevealScroll = now;
      els.thread.scrollTop = els.thread.scrollHeight;
    }
  }
}

async function boot() {
  let bootData = {};
  try { bootData = (await bridge.getBootstrap()) || {}; } catch (error) { console.warn('[siri] bootstrap failed', error); }
  const cfg = bootData.config || {};
  if (typeof cfg.autoSpeak === 'boolean') state.autoSpeak = cfg.autoSpeak;
  if (typeof cfg.wakeEnabled === 'boolean') state.wakeEnabled = cfg.wakeEnabled;
  if (typeof cfg.autoHideEnabled === 'boolean') state.autoHideEnabled = cfg.autoHideEnabled;
  if (cfg.timing && typeof cfg.timing === 'object') state.timing = { ...state.timing, ...cfg.timing };
  if (bootData.timing && typeof bootData.timing === 'object') state.timing = { ...state.timing, ...bootData.timing };
  // Siri 2.2：优先用 main 的 config.motion；main 尚未更新（无 motion）时兜底为 slow 1.9×，
  // 并把 main 计时相关的 6 个字段对齐到 1.9× 预缩放默认值（其余 wake/auto-hide 计时保持原值）。
  const bootMotion = cfg.motion || bootData.motion || (bootData.info && bootData.info.config && bootData.info.config.motion) || null;
  if (bootMotion && typeof bootMotion === 'object') {
    applyMotion(bootMotion);
  } else {
    state.timing = { ...state.timing, ...FALLBACK_MOTION_TIMING };
    applyMotion({ preset: FALLBACK_MOTION.preset, scale: FALLBACK_MOTION.scale, presets: FALLBACK_MOTION_PRESETS });
  }
  if (cfg.wake) {
    if (Array.isArray(cfg.wake.words)) state.wakeWords = cfg.wake.words.slice();
    if (Array.isArray(cfg.wake.greetings)) state.wakeGreetings = cfg.wake.greetings.slice();
  }
  state.hidden = !!bootData.hidden;
  state.hidingOrb = false;
  state.launching = !!(bootData.launching || bootData.launch);
  state.info = bootData.info || null;
  if (bootData.info) {
    state.brainReady = !!bootData.info.brain;
    state.sttReady = !!bootData.info.stt;
  }
  updateSpeakButton();
  updateLinkLabel();
  renderBlank();
  // 首帧前就同步好节奏（:root 已有同值静态默认；这里确保 dataset/select/engine 一致）
  applyMotion(state.motion);
  if (state.hidden) {
    els.app.classList.add('is-hidden');
    engine.stop();
  }
  if (bootData.expanded) {
    openVeil();
  } else {
    updateHitRegions();
  }
  engine.setState(computeVisual());
  syncVisual();
  applyWakeEnabled();
  try { await bridge.call('rendererReady'); } catch (error) { console.warn('[siri] rendererReady failed', error); }
  // Saved TTS scalars (notably volume for ordinary narration) and wake state are
  // needed even before Settings is opened. This runs after rendererReady so it can
  // never delay the panel becoming interactive; failure is silently non-fatal.
  void refreshInitialSettings();
}

// Siri 2.2 · read-only motion diagnostics（E2E / 支持日志）：不修改任何状态，不暴露对话内容。
window.__siriMotionDiag = () => {
  const cs = getComputedStyle(document.documentElement);
  const vars = {};
  for (const name of Object.keys(MOTION_CSS_BASE)) vars[`--m-${name}`] = cs.getPropertyValue(`--m-${name}`).trim();
  vars['--m-scale'] = cs.getPropertyValue('--m-scale').trim();
  const sample = computeInkPlan(MOTION_INK_SAMPLE);
  const reduced = !!reducedQuery.matches;
  const orbScale = Number(engine.motionScale) || 1;
  return {
    preset: state.motion.preset,
    scale: state.motion.scale,
    defaultPreset: state.motion.defaultPreset || 'slow',
    presets: state.motion.presets.map((p) => ({ key: p.key, label: p.label, scale: p.scale })),
    selectValue: els.motionSelect ? els.motionSelect.value : null,
    selectOptions: els.motionSelect ? [...els.motionSelect.options].map((o) => ({ value: o.value, label: o.textContent.trim() })) : [],
    dataset: els.app.dataset.motion || null,
    datasetScale: els.app.dataset.motionScale || null,
    cssScale: els.app.dataset.motionCssScale || null,
    orbScale,
    engineScale: orbScale,
    reducedMotion: reduced,
    inkScale: motionInkScale(),
    timing: { ...state.timing },
    css: {
      scale: vars['--m-scale'],
      veilOpenClip: vars['--m-veil-open-clip'],
      veilOpenTransform: vars['--m-veil-open-transform'],
      veilOpenOpacity: vars['--m-veil-open-opacity'],
      veilCloseClip: vars['--m-veil-close-clip'],
      veilCloseTransform: vars['--m-veil-close-transform'],
      veilCloseOpacity: vars['--m-veil-close-opacity'],
      veilCloseVisibilityDelay: vars['--m-veil-close-visibility-delay'],
      veilContentOpacity: vars['--m-veil-content-opacity'],
      veilContentTransform: vars['--m-veil-content-transform'],
      veilThreadDelay: vars['--m-veil-thread-delay'],
      veilDockDelay: vars['--m-veil-dock-delay'],
      tetherOpacity: vars['--m-tether-opacity'],
      tetherLine: vars['--m-tether-line'],
      tetherDot: vars['--m-tether-dot'],
      turnIn: vars['--m-turn-in'],
      blankIn: vars['--m-blank-in'],
      inkFallback: vars['--m-ink-ad-fallback'],
      vars,
    },
    ink: state.lastInk ? { ...state.lastInk } : null,
    inkSample: {
      textLength: MOTION_INK_SAMPLE.length,
      tokens: sample.tokens.length,
      baseTargetMs: Math.round(sample.baseTarget),
      targetMs: Math.round(sample.target),
      stepMs: Math.round(sample.step * 1000) / 1000,
      adMs: Math.round(sample.adMs),
      tailBaseMs: 1080,
      tailMs: Math.round(sample.tailMs),
      revealMs: sample.revealMs,
      inkScale: sample.inkScale,
    },
    orb: {
      motionScale: orbScale,
      birthActive: !!engine.birthState.active,
      birthStoryT: Math.round((engine.birthState.t || 0) * 1000) / 1000,
      birthStoryDuration: 2.95,
      birthTimeScale: 1.42,
      birthMs: Math.round(2.95 * 1.42 * (reduced ? 1 : orbScale) * 1000),
      ambientTempo: 1.3,
      effectiveAmbientDivisor: reduced ? null : Math.round(1.3 * orbScale * 1000) / 1000,
    },
  };
};

// Read-only diagnostics for wake/chime e2e tests and support logs. No microphone
// data or conversation text is exposed here beyond the pending command flag.
window.__siriVoiceDiag = () => {
  let wakeInfo = null
  try { wakeInfo = wakeDetector && typeof wakeDetector.getDiagnostics === 'function' ? wakeDetector.getDiagnostics() : null } catch { wakeInfo = null }
  const wakeCfg = wakeDetector && wakeDetector.config ? wakeDetector.config : null
  const legacyInfo = wakeInfo && wakeCfg && Number.isFinite(Number(wakeCfg.endSilenceMs)) ? {
    endSilenceMs: wakeCfg.endSilenceMs,
    maxSpeechMs: wakeCfg.maxSpeechMs,
    minSpeechMs: wakeCfg.minSpeechMs,
    cooldownMs: wakeCfg.cooldownMs,
    onsetFrames: wakeCfg.onsetFrames,
    preRollFrames: wakeCfg.preRollFrames,
    words: wakeCfg && Array.isArray(wakeCfg.words) ? wakeCfg.words.length : 0,
    greetings: wakeCfg && Array.isArray(wakeCfg.greetings) ? wakeCfg.greetings.length : 0,
  } : null
  return {
    hidden: !!state.hidden,
    expanded: !!state.expanded,
    expanding: !!state.expanding,
    launching: !!state.launching,
    recording: !!state.recording,
    transcribing: !!state.transcribing,
    speaking: !!state.speaking,
    speakingReal: !!(voice && voice.speaking),
    speakPending: !!state.speakPending,
    capturing: !!(voice && voice.capturing),
    chimeCount: state.chimeCount || 0,
    chimeAudible: !!state.chimeAudible,
    chimeRequestedAt: state.chimeRequestedAt || 0,
    chimeStartedAt: state.chimeStartedAt || 0,
    chimeUntil: state.chimeUntil || 0,
    chimeMs: state.chimeMs || 0,
    pendingWake: state.pendingWake
      ? { command: state.pendingWake.command || '', fromHidden: !!state.pendingWake.fromHidden, queuedAt: state.pendingWake.queuedAt, chimeUntil: state.pendingWake.chimeUntil }
      : null,
    wakeActionTimer: !!state.wakeActionTimer,
    wakeListenDueAt: state.wakeListenDueAt || 0,
    wakeListenDispatchedAt: state.wakeListenDispatchedAt || 0,
    listenRequestedAt: state.listenRequestedAt || 0,
    recStartedAt: state.recStartedAt || 0,
    captureActiveAt: state.captureActiveAt || 0,
    captureStarts: state.captureStarts || 0,
    wakeState: state.wakeState,
    wakeEngineMode: wakeRuntime.mode,
    wakeFallbackReason: state.wakeFallbackReason || '',
    wakeFallbackCount: wakeRuntime.fallbackCount,
    wakeForceLegacy: !!wakeRuntime.forceLegacy,
    wakeRecoveryAttempts: wakeRuntime.recoveryAttempts || 0,
    wakeLastRecoveryAt: wakeRuntime.lastRecoveryAt || 0,
    wakeNextRecoveryAt: wakeRuntime.nextRecoveryAt || 0,
    wakeRecoveryResult: wakeRuntime.recoveryResult || '',
    wakeRecoveryError: wakeRuntime.lastRecoveryError || '',
    wakeRecoverable: !!wakeRuntime.kwsRecoverable,
    wakeLastLegacyAudioAt: wakeRuntime.lastLegacyWakeAudioAt || 0,
    noiseGuardCount: state.noiseGuardCount || 0,
    wakeAckAt: wakeRuntime.lastWakeAckAt || 0,
    wakeAck: wakeRuntime.lastWakeAck || null,
  wake: wakeInfo,
  wakeTiming: legacyInfo,
  settingsOpen: !!state.settingsOpen,
  calibrationActive: !!state.calibrationActive,
  settingsWanted: !!state.settingsWanted,
  ttsMode: state.tts.mode,
  ttsVolume: state.tts.volume,
  wakeProfile: state.wakeSettings ? {
    threshold: state.wakeSettings.threshold,
    profileThreshold: state.wakeSettings.profileThreshold,
    variantSet: state.wakeSettings.variantSet,
    variantLabel: state.wakeSettings.variantLabel,
    keywordsCount: state.wakeSettings.keywordsCount,
    rounds: state.wakeSettings.rounds,
    updatedAt: state.wakeSettings.updatedAt || null,
    personalActive: !!(state.wakeSettings.personal && state.wakeSettings.personal.active),
    personalPositives: state.wakeSettings.personal ? Number(state.wakeSettings.personal.positives) || 0 : 0,
    personalCovered: state.wakeSettings.personal ? Number(state.wakeSettings.personal.coveredCount) || 0 : 0,
    gateThreshold: state.wakeSettings.personal ? state.wakeSettings.personal.gateThreshold : null,
    candidateThreshold: state.wakeSettings.personal ? state.wakeSettings.personal.candidateThreshold : null,
  } : null,
  pendingDismiss: state.pendingDismiss ? { actionId: state.pendingDismiss.actionId, phase: state.pendingDismiss.phase } : null,
  lastPersonalTemplateAt: wakeRuntime.lastPersonalTemplateAt || 0,
}
}

/* ---- 开始 ---- */
applyMotionCss(state.motion.scale);
bridge.onEvent(onBridgeEvent);
wireDom();
resizeSonar();
installDemoHooks();
boot();
requestAnimationFrame(appFrame);
})();
