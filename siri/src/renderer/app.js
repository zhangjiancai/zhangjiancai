// Siri · app.js
// 应用控制器：adapter（window.siri / mock）、状态机、心语幕、墨入显现、语音采集联动、可访问性。
// 纯静态经典脚本；不引任何外部资源。

// 经典脚本按序加载：services/wake.js → voice.js → mock.js → orb.js → app.js
(() => {
'use strict';
const { OrbEngine } = window.SiriOrb;
const { VoiceIO } = window.SiriVoice;
const { createMockBridge } = window.SiriMock;
const SiriWake = window.SiriWake || null;

/* ==========================================================================
 * 0. 基础工具
 * ========================================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const MOCK_MODE = !window.siri;
const bridge = window.siri || createMockBridge();

const els = {
  app: $('#app'),
  veil: $('#veil'),
  thread: $('#thread'),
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
  collapseBtn: $('#btn-collapse'),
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
  wakeState: 'off',
  wakeWords: null,
  wakeGreetings: null,
  timing: {
    panelAutoHideMs: 12000,
    orbAutoHideMs: 45000,
    relaunchBirthDelayMs: 900,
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
engine.start();
engine.birth();

let voice = null;
let wakeDetector = null;

function onSpeechStart() {
  state.speaking = true;
  state.speakPending = false;
  syncVisual();
}
function onSpeechEnd() {
  state.speaking = false;
  syncVisual();
}
function onAutoStop(reason) {
  if (state.recording) finishListening(reason);
}

voice = new VoiceIO({ onSpeechStart, onSpeechEnd, onAutoStop });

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
  return !!(
    state.recording || state.transcribing || state.speaking || state.speakPending ||
    state.revealing || state.ponderingEl || state.pendingWake || state.wakeActionTimer ||
    state.brain === 'warming' || state.brain === 'thinking' || state.brain === 'answering'
  )
}

function updateWakeSuppression() {
  if (wakeDetector) wakeDetector.setSuppressed(isBusyForWake())
}

function initWake() {
  if (MOCK_MODE || wakeDetector || !SiriWake || typeof SiriWake.WakeWordDetector !== 'function') return
  try {
    wakeDetector = new SiriWake.WakeWordDetector({
      transcribe: (pcm) => bridge.call('transcribe', { pcm, sampleRate: 16000, language: 'auto' }),
      config: wakeTimingPatch(),
      onWake: (evt) => {
        try { wakeDetector?.reset() } catch { /* ignore */ }
        try {
          bridge.call('wakeDetected', { command: evt.command || '', transcript: evt.transcript || '' }).catch((error) => {
            console.warn('[siri] wakeDetected failed', error)
          })
        } catch { /* ignore */ }
      },
      onError: (error) => {
        const message = cleanErrorMessage(error)
        state.wakeState = 'error'
        if (state.expanded) showToast('语音唤醒暂时不可用：' + message, 3800)
        try { bridge.call('wakeError', { message }).catch(() => {}) } catch { /* ignore */ }
      },
      onState: (s) => { state.wakeState = s },
    })
    window.__siriWake = wakeDetector
  } catch (error) {
    console.warn('[siri] wake init failed', error)
    state.wakeState = 'error'
    try { bridge.call('wakeError', { message: cleanErrorMessage(error) }).catch(() => {}) } catch { /* ignore */ }
  }
}

function applyWakeEnabled() {
  if (MOCK_MODE || !SiriWake) return
  if (!wakeDetector) initWake()
  if (!wakeDetector) return
  try { wakeDetector.setConfig(wakeTimingPatch()) } catch { /* ignore */ }
  updateWakeSuppression()
  wakeDetector.setEnabled(!!state.wakeEnabled).catch((error) => console.warn('[siri] wake toggle failed', error))
}

function clearIdleTimers() {
  if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = 0 }
}

function isBusyForAutoHide() {
  return !!(
    state.hidden || state.hidingOrb || state.launching || state.closing || state.expanding || state.pendingWake ||
    state.recording || state.transcribing || state.speaking || state.speakPending || state.revealing || state.ponderingEl ||
    state.brain === 'warming' || state.brain === 'thinking' || state.brain === 'answering'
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
  if (state.hidden || state.hidingOrb || !state.autoHideEnabled) return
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
  if (state.pendingWake !== pending || !state.expanded || state.launching) return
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
  if (!pending || !state.expanded || state.launching) return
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
    if (state.launching || state.expanding) {
      armWakePendingGuard(pending, 1000)
      return
    }
    state.pendingWake = null
    syncVisual()
  }, Math.max(50, ms))
}

function handleWake(evt) {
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
 */
function buildInk(container, text, { instant = false } = {}) {
  container.textContent = '';
  const tokens = tokenizeInk(text);
  const totalWeight = tokens.reduce((sum, tk) => sum + (tk.weight || 0), 0) || 1;
  const target = clamp(900 + totalWeight * 39, 1020, 6200); // Siri 2.0：让字句更从容地落入水面
  const step = target / totalWeight;
  let cursor = 0;
  for (const tk of tokens) {
    if (tk.type === 'nl') {
      container.appendChild(document.createElement('br'));
      cursor += step * tk.weight;
      continue;
    }
    if (tk.type === 'space') {
      container.appendChild(document.createTextNode(' '));
      cursor += step * tk.weight;
      continue;
    }
    const span = document.createElement('span');
    span.className = instant ? 'ink ink--plain' : 'ink';
    span.textContent = tk.text;
    if (!instant) {
      span.style.setProperty('--d', `${Math.round(cursor)}ms`);
      span.style.setProperty('--ad', `${Math.round(clamp(step * 5.6 + 320, 560, 1120))}ms`);
    }
    container.appendChild(span);
    cursor += step * (tk.weight || 1);
  }
  return { revealMs: instant ? 0 : Math.round(cursor + 1080) };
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
function openVeil() {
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
  setTimeout(() => {
    if (!state.expanded) return;
    scrollBottom(true);
    if (!state.transcribing) {
      try { els.input.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }, 480);
  if (state.pendingWake) performPendingWake();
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
    }, 760);
  } catch (error) {
    state.expanding = false;
    showToast('心语幕暂时没能展开，再点一次灵珠试试。');
  }
}

function finalizeCollapse() {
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
  if (!spoken || !state.autoSpeak) return;
  const seq = ++state.speakSeq;
  state.speakPending = true;
  try {
    const res = await bridge.call('speak', { text: spoken, id });
    if (seq !== state.speakSeq) return; // 被新的提问 / 静音 / 收起取消
    state.speakPending = false;
    if (!res || res.skipped || !res.audio) {
      if (MOCK_MODE && (!res || res.reason === 'mock-simulated')) voice.simulateSpeech(spoken);
      syncVisual();
      return;
    }
    await voice.playAudio(res.audio);
    // 播放开始/结束由 onSpeechStart / onSpeechEnd 回调驱动
  } catch (error) {
    if (seq !== state.speakSeq) return;
    state.speakPending = false;
    console.warn('[siri] speech failed', error);
    showToast('朗读暂时没能响起，文字都在这里。');
    syncVisual();
  }
}

function hardResetConversation() {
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

function handleAnswer(evt) {
  const text = String(evt && evt.text != null ? evt.text : '').trim();
  if (!text) return;
  removePondering();
  state.brain = 'answering';
  state.lastError = null;
  appendAnswerTurn({ ...evt, text });
  syncVisual();
  engine.pulse(0.4, 0.35);
  void maybeSpeak(text, evt.id);
}

function handleErrorEvent(evt) {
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
    const res = await bridge.call('transcribe', { pcm: cap.pcm, sampleRate: 16000, language: 'auto' });
    if (session !== state.sessionSeq) { return; } // 期间开始了新对话 / 新提问
    state.transcribing = false;
    const text = String((res && res.text) || '').trim();
    if (!text) {
      appendNote(cap.simulated ? '（预览）刚才是一段模拟聆听，没有真的打开麦克风。' : '没听清，再说一次好吗？');
      syncVisual();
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
    state.wakeEnabled = cfg.wakeEnabled;
    applyWakeEnabled();
  }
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
  const w = 96, h = 22;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (els.sonarCanvas.width !== pw || els.sonarCanvas.height !== ph) {
    els.sonarCanvas.width = pw;
    els.sonarCanvas.height = ph;
  }
  sonarCtx = els.sonarCanvas.getContext('2d');
}

function waveBars(vis, t) {
  const bars = 30;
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
  ctx.clearRect(0, 0, 96, 22);
  const vis = computeVisual();
  const t = now / 1000;
  const vals = waveBars(vis, t);
  const colors = SONAR_COLORS[vis] || SONAR_COLORS.idle;
  const bars = vals.length;
  const bw = 1.7;
  const gap = (96 - bars * bw) / (bars - 1);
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
  window.__siriDemo = {
    bridge,
    engine,
    voice,
    state,
    async expand() {
      await requestExpand();
      const start = performance.now();
      while (!state.expanded && performance.now() - start < 1500) await delay(20);
      await delay(980);
    },
    async collapse() {
      await requestCollapse('demo');
      await delay(520);
    },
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
  touchActivity();
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    if (!els.sendBtn.disabled) submitText();
  }
}

function onGlobalKeydown(e) {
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
      handleOrbActivate();
    }
  });

  els.input.addEventListener('input', () => { touchActivity(); autosize(); updateSendState(); });
  els.input.addEventListener('keydown', onInputKeydown);
  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!els.sendBtn.disabled) submitText();
  });
  els.micBtn.addEventListener('click', toggleMic);
  els.newBtn.addEventListener('click', newConversation);
  els.collapseBtn.addEventListener('click', () => requestCollapse('button'));
  els.speakBtn.addEventListener('click', () => setAutoSpeak(!state.autoSpeak));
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
      const txt = `聆听中 · ${Math.floor(el / 60)}:${String(Math.floor(el % 60)).padStart(2, '0')}`;
      if (els.sonarLabel.textContent !== txt) els.sonarLabel.textContent = txt;
    }
    if (state.revealing && state.autoScroll && now - state.lastRevealScroll > 230) {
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
}

// Read-only diagnostics for wake/chime e2e tests and support logs. No microphone
// data or conversation text is exposed here beyond the pending command flag.
window.__siriVoiceDiag = () => ({
  hidden: !!state.hidden,
  expanded: !!state.expanded,
  expanding: !!state.expanding,
  launching: !!state.launching,
  recording: !!state.recording,
  transcribing: !!state.transcribing,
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
  wakeTiming: wakeDetector ? {
    endSilenceMs: wakeDetector.config.endSilenceMs,
    maxSpeechMs: wakeDetector.config.maxSpeechMs,
    minSpeechMs: wakeDetector.config.minSpeechMs,
    cooldownMs: wakeDetector.config.cooldownMs,
    onsetFrames: wakeDetector.config.onsetFrames,
    preRollFrames: wakeDetector.config.preRollFrames,
    words: wakeDetector.config.words ? wakeDetector.config.words.length : 0,
    greetings: wakeDetector.config.greetings ? wakeDetector.config.greetings.length : 0,
  } : null,
})

/* ---- 开始 ---- */
bridge.onEvent(onBridgeEvent);
wireDom();
resizeSonar();
installDemoHooks();
boot();
requestAnimationFrame(appFrame);
})();
