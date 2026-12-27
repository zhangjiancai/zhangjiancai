import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  DEFAULT_TIMING, DEFAULT_MOTION_PRESET, MOTION_PRESETS,
  buildConfig, defaultState, getMotionPreset, motionView, applyMotionPreset,
} = require('../../src/main/core/config.cjs')

test('four motion presets are defined and slow is the default', () => {
  assert.deepEqual(MOTION_PRESETS.map(p => [p.key, p.label, p.scale]), [
    ['normal', '标准', 1.0],
    ['gentle', '舒缓', 1.4],
    ['slow', '很慢', 1.9],
    ['slowest', '极慢', 2.8],
  ])
  assert.equal(DEFAULT_MOTION_PRESET, 'slow')
  const config = buildConfig({})
  assert.equal(config.motion.preset, 'slow')
  assert.equal(config.motion.scale, 1.9)
  assert.equal(config.motion.defaultPreset, 'slow')
  assert.equal(defaultState(config).motionPreset, 'slow')
})

test('default slow preset scales flight, relaunch and fade but not auto-hide or wake timers', () => {
  const config = buildConfig({})
  const view = applyMotionPreset(config, 'slow')
  assert.equal(view.scale, 1.9)
  assert.equal(config.timing.flightMs, 6460)
  assert.equal(config.timing.flightDelayMs, 798)
  assert.equal(config.timing.relaunchBirthDelayMs, 1710)
  assert.equal(config.timing.relaunchFlightMs, 6080)
  assert.equal(config.timing.windowShrinkDelayMs, 1292)
  assert.equal(config.timing.orbFadeMs, 3420)
  for (const key of ['panelAutoHideMs', 'orbAutoHideMs', 'wakeCooldownMs', 'wakeEndSilenceMs', 'wakeMaxSpeechMs', 'wakeMinSpeechMs']) {
    assert.equal(config.timing[key], DEFAULT_TIMING[key], `${key} must not be scaled by motion`)
  }
})

test('switching presets rescales from the base timing instead of compounding', () => {
  const config = buildConfig({})
  applyMotionPreset(config, 'slow')
  applyMotionPreset(config, 'slowest')
  assert.equal(config.timing.flightMs, Math.round(3400 * 2.8))
  assert.equal(config.timing.flightDelayMs, Math.round(420 * 2.8))
  assert.equal(config.timing.orbFadeMs, Math.round(1800 * 2.8))
  const back = applyMotionPreset(config, 'normal')
  assert.equal(back.scale, 1.0)
  assert.equal(config.timing.flightMs, DEFAULT_TIMING.flightMs)
  assert.equal(config.timing.relaunchFlightMs, DEFAULT_TIMING.relaunchFlightMs)
  assert.equal(config.timing.flightDelayMs, DEFAULT_TIMING.flightDelayMs)
  const gentle = applyMotionPreset(config, 'gentle')
  assert.equal(gentle.scale, 1.4)
  assert.equal(config.timing.flightMs, Math.round(3400 * 1.4))
  assert.equal(config.timing.relaunchBirthDelayMs, Math.round(900 * 1.4))
})

test('explicit env timing overrides stay the base and compose with motion scale', () => {
  const config = buildConfig({ SIRI_FLIGHT_MS: '1000', SIRI_FLIGHT_DELAY_MS: '100', SIRI_ORB_FADE_MS: '500', SIRI_AUTO_HIDE_PANEL_MS: '2800' })
  applyMotionPreset(config, 'gentle')
  assert.equal(config.timing.flightMs, 1400)
  assert.equal(config.timing.flightDelayMs, 140)
  assert.equal(config.timing.orbFadeMs, 700)
  assert.equal(config.timing.panelAutoHideMs, 2800)
})

test('invalid presets and keys are rejected without corrupting the current view', () => {
  assert.equal(getMotionPreset('nope'), null)
  assert.equal(getMotionPreset('slow').scale, 1.9)
  const config = buildConfig({ SIRI_MOTION_PRESET: 'gentle' })
  assert.equal(motionView(config).preset, 'gentle')
  assert.equal(motionView(config).scale, 1.4)
  applyMotionPreset(config, 'slowest')
  const fallback = applyMotionPreset(config, 'bogus')
  assert.equal(fallback.preset, 'slowest')
  assert.equal(fallback.scale, 2.8)
  assert.equal(config.timing.flightMs, Math.round(3400 * 2.8))
})

test('motionView only exposes serializable preset metadata', () => {
  const config = buildConfig({})
  const view = motionView(config)
  assert.deepEqual(Object.keys(view).sort(), ['defaultPreset', 'preset', 'presets', 'scale'])
  assert.deepEqual(view.presets.map(p => p.key), ['normal', 'gentle', 'slow', 'slowest'])
})
