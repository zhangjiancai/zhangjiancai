import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { WindowService } = require('../../src/main/services/window.service.cjs')
const geo = require('../../src/main/core/geometry.cjs')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const DISPLAY = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
}

/** Minimal window harness: records geometry, opacity, focus, sent renderer events. */
class FakeWindow {
  constructor(bounds) {
    this.bounds = { ...bounds }
    this.opacity = 1
    this.visible = true
    this.focusable = false
    this.focused = false
    this.destroyed = false
    this.calls = []
    this.sent = []
    this.webContents = {
      send: (channel, payload) => {
        if (channel === 'siri:event') this.sent.push(payload)
      },
    }
  }
  getBounds() { return { ...this.bounds } }
  setBounds(next) { this.bounds = { ...this.bounds, ...next }; this.calls.push({ m: 'setBounds', next: { ...next } }) }
  setOpacity(value) { this.opacity = value; this.calls.push({ m: 'setOpacity', value }) }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true }
  show() { this.visible = true; this.calls.push({ m: 'show' }) }
  showInactive() { this.visible = true; this.calls.push({ m: 'showInactive' }) }
  focus() { this.focused = true; this.calls.push({ m: 'focus' }) }
  blur() { this.focused = false; this.calls.push({ m: 'blur' }) }
  setFocusable(value) { this.focusable = !!value; this.calls.push({ m: 'setFocusable', value: !!value }) }
  moveTop() { this.calls.push({ m: 'moveTop' }) }
  isVisible() { return this.visible }
  isFocused() { return this.focused }
  setIgnoreMouseEvents(value) { this.ignoreMouse = value; this.calls.push({ m: 'setIgnoreMouseEvents', value }) }
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  loadFile() { return Promise.resolve() }
}

function makeHarness(t, { orbFadeMs = 20, windowShrinkDelayMs = 10 } = {}) {
  const screen = {
    getPrimaryDisplay: () => DISPLAY,
    getDisplayNearestPoint: () => DISPLAY,
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  }
  const config = {
    timing: {
      orbFadeMs,
      windowShrinkDelayMs,
      flightMs: 400,
      flightDelayMs: 0,
      relaunchBirthDelayMs: 0,
      relaunchFlightMs: 400,
    },
  }
  const state = { anchor: null }
  const logs = []
  const svc = new WindowService({
    BrowserWindow: null,
    screen,
    root: process.cwd(),
    config,
    state,
    log: (...args) => logs.push(args.join(' ')),
    initialLaunch: false,
    initialHidden: false,
  })
  const win = new FakeWindow(geo.boundsFor(svc.getAnchor(), false))
  svc.win = win
  svc.rendererReady = true
  const states = []
  const collapsed = []
  svc.on('state', value => states.push(value))
  svc.on('collapsed', value => collapsed.push(value))
  t.after(() => {
    try { svc.destroy() } catch { /* ignore */ }
  })
  return { svc, win, states, collapsed, logs, anchor: svc.getAnchor() }
}

test('force:false keeps the existing expanded refusal exactly as before', async (t) => {
  const h = makeHarness(t)
  assert.deepEqual(h.svc.expandPanel('user'), { expanded: true })
  assert.equal(h.svc.isExpanded(), true)
  const sentBefore = h.win.sent.length
  const statesBefore = h.states.length
  const callsBefore = h.win.calls.length

  assert.deepEqual(h.svc.hideOrb('auto'), { ok: false, reason: 'expanded' })
  assert.equal(h.svc.isExpanded(), true)
  assert.equal(h.svc.isHidden(), false)
  assert.equal(h.svc.hidden, false)
  assert.equal(h.win.sent.length, sentBefore, 'refused hide must not notify the renderer')
  assert.equal(h.states.length, statesBefore, 'refused hide must not emit state')
  assert.equal(h.win.calls.length, callsBefore, 'refused hide must not touch the window')
})

test('force:true hides an expanded window: collapse event, fade, hidden event, collapsed bounds, then showOrb/expandPanel recover', async (t) => {
  const h = makeHarness(t, { orbFadeMs: 20 })
  h.svc.expandPanel('user')
  assert.equal(h.win.getBounds().width, geo.EXPANDED.width)
  h.win.sent.length = 0
  h.states.length = 0

  const result = h.svc.hideOrb('退下', { force: true })
  assert.deepEqual(result, { ok: true })
  assert.equal(h.svc.isExpanded(), false, 'veil is marked collapsed immediately')
  assert.equal(h.svc.isHidden(), true, 'hidden state is reported during the fade')
  assert.equal(h.svc.hiding, true)
  assert.equal(h.svc.collapseTimer, null, 'pending shrink timer is cleared')
  assert.ok(h.win.sent.some(evt => evt.kind === 'collapse'), 'renderer is told to collapse its veil')
  assert.equal(h.win.sent.some(evt => evt.kind === 'hidden'), false, 'hidden comes only after the fade')
  assert.equal(h.collapsed.length, 0, 'force hide must not emit the internal collapsed event (main stops speech on it)')

  await sleep(90)
  assert.equal(h.svc.hidden, true)
  assert.equal(h.svc.hiding, false, 'fade finished')
  assert.equal(h.win.opacity, 0)
  const hiddenEvents = h.win.sent.filter(evt => evt.kind === 'hidden')
  assert.equal(hiddenEvents.length, 1)
  assert.deepEqual(hiddenEvents[0], { kind: 'hidden', reason: '退下' })
  assert.deepEqual(h.win.getBounds(), geo.boundsFor(h.anchor, false), 'window returned to collapsed geometry while transparent')
  assert.equal(h.win.focusable, false)
  const lastState = h.states[h.states.length - 1]
  assert.equal(lastState.expanded, false)
  assert.equal(lastState.hidden, true)

  // Normal wake path recovers the visible orb and the expanded panel.
  const shown = h.svc.showOrb()
  assert.equal(shown.wasHidden, true)
  assert.equal(h.svc.isHidden(), false)
  assert.equal(h.svc.hidden, false)
  assert.equal(h.win.opacity, 1)
  assert.equal(h.svc.expandPanel('wake').expanded, true)
  assert.equal(h.svc.isExpanded(), true)
  assert.equal(h.win.getBounds().width, geo.EXPANDED.width)
  assert.equal(h.win.getBounds().height, geo.EXPANDED.height)
})

test('force:true with instant:true finishes synchronously from expanded', async (t) => {
  const h = makeHarness(t, { orbFadeMs: 1800 })
  h.svc.expandPanel('user')
  h.win.sent.length = 0
  const result = h.svc.hideOrb('退下', { force: true, instant: true })
  assert.deepEqual(result, { ok: true })
  assert.equal(h.svc.hiding, false)
  assert.equal(h.svc.hidden, true)
  assert.equal(h.svc.isExpanded(), false)
  assert.equal(h.win.opacity, 0)
  assert.deepEqual(h.win.sent.filter(evt => evt.kind === 'hidden'), [{ kind: 'hidden', reason: '退下' }])
  assert.deepEqual(h.win.getBounds(), geo.boundsFor(h.anchor, false))

  // showOrb restores; repeated showOrb is harmlessly idempotent.
  assert.equal(h.svc.showOrb().wasHidden, true)
  assert.equal(h.svc.isHidden(), false)
  assert.equal(h.win.opacity, 1)
  assert.equal(h.svc.showOrb().wasHidden, false)
})

test('force hide is idempotent while hidden/fading and never throws; showOrb during fade cancels the hidden event', async (t) => {
  const h = makeHarness(t, { orbFadeMs: 120 })
  h.svc.expandPanel('user')
  h.win.sent.length = 0

  assert.equal(h.svc.hideOrb('bye', { force: true }).ok, true)
  // Called again while the fade is in progress.
  assert.deepEqual(h.svc.hideOrb('bye', { force: true }), { ok: true, already: true })
  assert.equal(h.svc.hideOrb('auto').ok, false)
  assert.equal(h.win.sent.filter(evt => evt.kind === 'hidden').length, 0)
  await sleep(190)
  assert.equal(h.svc.isHidden(), true)
  assert.equal(h.win.sent.filter(evt => evt.kind === 'hidden').length, 1)

  // Called again when fully hidden.
  assert.deepEqual(h.svc.hideOrb('bye', { force: true }), { ok: true, already: true })
  assert.equal(h.svc.hideOrb('auto').ok, false)
  assert.equal(h.win.sent.filter(evt => evt.kind === 'hidden').length, 1)

  // Force fade then showOrb mid-fade: opacity returns to 1, no late hidden event.
  h.svc.showOrb()
  h.svc.expandPanel('user')
  h.win.sent.length = 0
  assert.equal(h.svc.hideOrb('bye', { force: true }).ok, true)
  await sleep(40)
  const restored = h.svc.showOrb()
  assert.equal(restored.wasHidden, true)
  assert.equal(h.svc.isHidden(), false)
  assert.equal(h.svc.hidden, false)
  assert.equal(h.svc.hiding, false)
  assert.equal(h.win.opacity, 1)
  await sleep(170)
  assert.equal(h.svc.isHidden(), false)
  assert.equal(h.win.sent.filter(evt => evt.kind === 'hidden').length, 0, 'cancelled fade must not emit hidden later')
})

test('force hide clears a pending collapse-shrink timer and sets collapsed bounds at fade end', async (t) => {
  const h = makeHarness(t, { orbFadeMs: 20, windowShrinkDelayMs: 60 })
  h.svc.expandPanel('user')
  h.svc.collapsePanel('user')
  assert.equal(h.svc.isExpanded(), false)
  assert.ok(h.svc.collapseTimer, 'normal collapse schedules a shrink timer')

  const result = h.svc.hideOrb('退下', { force: true })
  assert.deepEqual(result, { ok: true })
  assert.equal(h.svc.collapseTimer, null, 'force hide clears the pending shrink timer')
  await sleep(100)
  assert.equal(h.svc.isHidden(), true)
  assert.equal(h.svc.hiding, false)
  assert.deepEqual(h.win.getBounds(), geo.boundsFor(h.anchor, false))
  h.svc.showOrb()
  assert.equal(h.svc.expandPanel('wake').expanded, true)
})

test('force:false auto-hide on the collapsed orb is unchanged; force from collapsed sends no collapse event', async (t) => {
  const h = makeHarness(t, { orbFadeMs: 20 })
  // Normal auto hide (collapsed, no force) still works.
  assert.deepEqual(h.svc.hideOrb('auto'), { ok: true })
  await sleep(90)
  assert.equal(h.svc.isHidden(), true)
  assert.deepEqual(h.win.sent.filter(evt => evt.kind === 'hidden'), [{ kind: 'hidden', reason: 'auto' }])
  assert.equal(h.svc.showOrb().wasHidden, true)
  assert.equal(h.svc.isHidden(), false)

  // Force hide when already collapsed: no synthetic collapse event, just hidden.
  h.win.sent.length = 0
  assert.deepEqual(h.svc.hideOrb('退下', { force: true, instant: true }), { ok: true })
  assert.equal(h.svc.isHidden(), true)
  assert.equal(h.win.sent.filter(evt => evt.kind === 'collapse').length, 0)
  assert.deepEqual(h.win.sent.filter(evt => evt.kind === 'hidden'), [{ kind: 'hidden', reason: '退下' }])
})

test('hideOrb returns { ok:false } without throwing for a missing/destroyed window', (t) => {
  const h = makeHarness(t)
  h.win.destroy()
  assert.deepEqual(h.svc.hideOrb('auto'), { ok: false })
  assert.deepEqual(h.svc.hideOrb('退下', { force: true }), { ok: false })
  h.svc.win = null
  assert.deepEqual(h.svc.hideOrb('退下', { force: true }), { ok: false })
})
