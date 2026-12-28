'use strict'

const pkg = require('../../../package.json')
const { DEFAULT_TTS_SETTINGS } = require('./settings.cjs')

/**
 * Central defaults for Siri 2.0. Timings are intentionally calm: the Start-menu
 * flight takes ~3.4s and orb/panel state transitions are slower than v1.
 * Environment overrides keep E2E tests fast and deterministic.
 */
const DEFAULT_TIMING = Object.freeze({
  startDelayMs: 420,
  flightMs: 3400,
  flightDelayMs: 420,
  relaunchBirthDelayMs: 900,
  relaunchFlightMs: 3200,
  windowShrinkDelayMs: 680,
  orbFadeMs: 1800,
  panelAutoHideMs: 12000,
  orbAutoHideMs: 45000,
  wakeCooldownMs: 800,
    wakeEndSilenceMs: 470,
    wakeMaxSpeechMs: 3800,
    wakeMinSpeechMs: 260,
})

// User-selectable motion speed. `scale` multiplies animation durations relative
// to Siri 2.1 (1.0 = original pace). Only motion is scaled: auto-hide waits,
// wake/STT timings and the short wake chime keep their own independent clocks.
const MOTION_PRESETS = Object.freeze([
  Object.freeze({ key: 'normal', label: '标准', scale: 1.0 }),
  Object.freeze({ key: 'gentle', label: '舒缓', scale: 1.4 }),
  Object.freeze({ key: 'slow', label: '很慢', scale: 1.9 }),
  Object.freeze({ key: 'slowest', label: '极慢', scale: 2.8 }),
])
const DEFAULT_MOTION_PRESET = 'slow'
const MOTION_TIMING_KEYS = Object.freeze([
  'flightMs', 'flightDelayMs', 'relaunchBirthDelayMs', 'relaunchFlightMs',
  'windowShrinkDelayMs', 'orbFadeMs',
])

function getMotionPreset(key) {
  return MOTION_PRESETS.find(preset => preset.key === key) || null
}

function motionView(config) {
  const motion = config && config.motion ? config.motion : {}
  const active = getMotionPreset(motion.preset) || getMotionPreset(DEFAULT_MOTION_PRESET)
  return {
    preset: active.key,
    scale: active.scale,
    defaultPreset: DEFAULT_MOTION_PRESET,
    presets: MOTION_PRESETS.map(({ key, label, scale }) => ({ key, label, scale })),
  }
}

/**
 * Scale the animation timings from their (possibly env-overridden) base values.
 * Mutates config.timing so WindowService/Renderer immediately see new durations.
 */
function applyMotionPreset(config, key) {
  if (!config || typeof config !== 'object') return motionView(config)
  const chosen = getMotionPreset(key) || getMotionPreset(config.motion?.preset) || getMotionPreset(DEFAULT_MOTION_PRESET)
  if (!config.baseTiming) config.baseTiming = { ...config.timing }
  for (const timingKey of MOTION_TIMING_KEYS) {
    const base = Number(config.baseTiming[timingKey])
    if (Number.isFinite(base)) config.timing[timingKey] = Math.max(1, Math.round(base * chosen.scale))
  }
  config.motion = { ...(config.motion || {}), preset: chosen.key, scale: chosen.scale }
  return motionView(config)
}

const DEFAULT_WAKE_WORDS = Object.freeze([
  'siri', 'siry', 'sri', 'seri', 'seary', 'syri',
  '西里', '西礼', '希里', '希礼', '思睿', '思瑞', '希瑞', '西瑞', '思丽', '丝瑞', '斯瑞', '思莉',
])

function envNumber(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) return fallback
  return Math.round(value)
}

function envBool(env, name, fallback) {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  return !['0', 'false', 'off', 'no'].includes(String(raw).trim().toLowerCase())
}

function buildConfig(env = process.env) {
  const timing = {
    ...DEFAULT_TIMING,
    flightMs: envNumber(env, 'SIRI_FLIGHT_MS', DEFAULT_TIMING.flightMs, { min: 400, max: 15000 }),
    flightDelayMs: envNumber(env, 'SIRI_FLIGHT_DELAY_MS', DEFAULT_TIMING.flightDelayMs, { max: 5000 }),
    relaunchBirthDelayMs: envNumber(env, 'SIRI_RELAUNCH_BIRTH_MS', DEFAULT_TIMING.relaunchBirthDelayMs, { max: 5000 }),
    relaunchFlightMs: envNumber(env, 'SIRI_RELAUNCH_FLIGHT_MS', DEFAULT_TIMING.relaunchFlightMs, { min: 400, max: 15000 }),
    windowShrinkDelayMs: envNumber(env, 'SIRI_SHRINK_DELAY_MS', DEFAULT_TIMING.windowShrinkDelayMs, { max: 5000 }),
    orbFadeMs: envNumber(env, 'SIRI_ORB_FADE_MS', DEFAULT_TIMING.orbFadeMs, { min: 50, max: 10000 }),
    panelAutoHideMs: envNumber(env, 'SIRI_AUTO_HIDE_PANEL_MS', DEFAULT_TIMING.panelAutoHideMs, { min: 500, max: 600000 }),
    orbAutoHideMs: envNumber(env, 'SIRI_AUTO_HIDE_ORB_MS', DEFAULT_TIMING.orbAutoHideMs, { min: 500, max: 3600000 }),
    wakeCooldownMs: envNumber(env, 'SIRI_WAKE_COOLDOWN_MS', DEFAULT_TIMING.wakeCooldownMs, { min: 100, max: 5000 }),
    wakeEndSilenceMs: envNumber(env, 'SIRI_WAKE_END_SILENCE_MS', DEFAULT_TIMING.wakeEndSilenceMs, { min: 150, max: 3000 }),
    wakeMaxSpeechMs: envNumber(env, 'SIRI_WAKE_MAX_SPEECH_MS', DEFAULT_TIMING.wakeMaxSpeechMs, { min: 800, max: 12000 }),
    wakeMinSpeechMs: envNumber(env, 'SIRI_WAKE_MIN_SPEECH_MS', DEFAULT_TIMING.wakeMinSpeechMs, { min: 100, max: 2000 }),
  }
  return {
    appId: 'com.siri.desktop',
    appName: 'Siri',
    version: pkg.version,
    hotkeys: ['Control+Alt+L', 'Control+Alt+Space'],
    timing,
    motion: {
      preset: getMotionPreset(env.SIRI_MOTION_PRESET)?.key || DEFAULT_MOTION_PRESET,
      scale: (getMotionPreset(env.SIRI_MOTION_PRESET) || getMotionPreset(DEFAULT_MOTION_PRESET)).scale,
      defaultPreset: DEFAULT_MOTION_PRESET,
      presets: MOTION_PRESETS.map(({ key, label, scale }) => ({ key, label, scale })),
    },
    wake: {
      enabledByDefault: envBool(env, 'SIRI_WAKE_ENABLED', true),
      words: [...DEFAULT_WAKE_WORDS],
      greetings: ['hey', 'hi', 'ok', 'okay', 'he', 'hay', '嗨', '嘿', '喂', '嗯', '啊', '你好'],
    },
    voice: {
      defaultVoice: 'zh-CN-XiaoxiaoNeural',
      maxSpeechChars: 1200,
    },
    automation: {
      maxSkillMs: envNumber(env, 'SIRI_SKILL_TIMEOUT_MS', 8000, { min: 1000, max: 30000 }),
      searchUrlTemplate: 'https://www.bing.com/search?q={query}',
      dryRun: envBool(env, 'SIRI_SKILL_DRY_RUN', false),
    },
  }
}

function defaultState(config) {
  return {
    v: 2,
    sessionId: null,
    // 只有当前 DSH 预设（Siri 桌面智能体）创建的会话才能恢复；旧纯聊天
    // 会话没有电脑工具，升级后首次启动失效一次，不能让它继续回答“动不了”。
    brainGeneration: null,
    motionPreset: config?.motion?.defaultPreset || DEFAULT_MOTION_PRESET,
    autoSpeak: true,
    voiceName: config.voice.defaultVoice,
    // Siri 2.4 settings center: persisted TTS driver + wake calibration profile.
    tts: { ...DEFAULT_TTS_SETTINGS, edgeVoice: config.voice.defaultVoice },
    kwsProfile: null,
    wakeEnabled: config.wake.enabledByDefault,
    autoHideEnabled: true,
    anchor: null,
    launchCount: 0,
    lastLaunchAt: null,
  }
}

module.exports = {
  DEFAULT_TIMING, DEFAULT_WAKE_WORDS, DEFAULT_MOTION_PRESET, MOTION_PRESETS,
  buildConfig, defaultState, envBool, envNumber, getMotionPreset, motionView, applyMotionPreset,
}
