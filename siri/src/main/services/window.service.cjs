'use strict'

const { EventEmitter } = require('node:events')
const path = require('node:path')
const geo = require('../core/geometry.cjs')

/**
 * Owns the transparent Siri window: Start-menu flight, veil geometry, precise
 * click-through hit map, drag physics and idle opacity fade. All timing comes
 * from config.timing so the motion can be tuned without touching logic.
 */
class WindowService extends EventEmitter {
  constructor({ BrowserWindow, screen, root, config, state, log, initialLaunch = true, initialHidden = false, onAnchorChange }) {
    super()
    this.BrowserWindow = BrowserWindow
    this.screen = screen
    this.root = root
    this.config = config
    this.state = state
    this.log = log || (() => {})
    this.onAnchorChange = onAnchorChange || (() => {})
    this.win = null
    this.rendererReady = false
    this.expanded = false
    this.hidden = !!initialHidden
    this.hiding = false
    this.fadeTimer = null
    this.launching = !!initialLaunch && !initialHidden
    this.flightStarted = !this.launching
    this.launchTimer = null
    this.flightTimer = null
    this.fallbackTimer = null
    this.collapseTimer = null
    this.pointerTimer = null
    this.hitRegions = null
    this.ignoreMouse = true
    this.dragging = false
    this.dragOffset = null
    this.dragAnchor = null
    this.suppressBlurUntil = 0
    this.anchor = this._normalizeAnchor(state?.anchor)
  }

  /* ------------------------------- geometry ------------------------------- */

  _primary() {
    return this.screen.getPrimaryDisplay()
  }

  _displayFor(point) {
    return this.screen.getDisplayNearestPoint(point)
  }

  _normalizeAnchor(point) {
    const primary = this._primary()
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return geo.defaultAnchor(primary.workArea)
    const display = this._displayFor(point)
    const b = display.bounds
    if (point.x < b.x - 40 || point.x > b.x + b.width + 40 || point.y < b.y - 40 || point.y > b.y + b.height + 40) {
      return geo.defaultAnchor(primary.workArea)
    }
    return geo.clampAnchor(point, display.workArea)
  }

  describe() {
    return {
      expanded: this.expanded,
      hidden: this.hidden || this.hiding,
      launching: this.launching,
      flightStarted: this.flightStarted,
      anchor: { ...this.anchor },
      bounds: this.win && !this.win.isDestroyed() ? this.win.getBounds() : null,
    }
  }

  _notifyState() {
    this.emit('state', this.describe())
  }

  isExpanded() { return this.expanded }
  isHidden() { return this.hidden || this.hiding }
  isLaunching() { return this.launching }
  getAnchor() { return { ...this.anchor } }
  health() { return { expanded: this.expanded, hidden: this.isHidden(), launching: this.launching } }

  /** ServiceContainer entrypoint. */
  start() {
    if (!this.win) this.create()
    this.startPointerTracking()
  }

  stop() {
    this.destroy()
  }

  /* ------------------------------- lifecycle ------------------------------ */

  create() {
    const initialBounds = this.launching ? geo.startMenuBounds(this._primary()) : geo.boundsFor(this.anchor, false)
    const preload = path.resolve(__dirname, '..', '..', 'preload.cjs')
    const indexFile = path.resolve(__dirname, '..', '..', 'renderer', 'index.html')
    this.log('creating window', initialBounds, { hidden: this.hidden, launching: this.launching })
    const win = new this.BrowserWindow({
      ...initialBounds,
      title: 'Siri',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      movable: true,
      show: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      acceptFirstMouse: true,
      webPreferences: {
        preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        devTools: !!process.env.SIRI_DEVTOOLS,
      },
    })
    this.win = win
    win.setAlwaysOnTop(true, 'screen-saver')
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch { /* ignore */ }
    try { win.setIgnoreMouseEvents(true, { forward: true }) } catch { /* ignore */ }
    this.ignoreMouse = true
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file://')) event.preventDefault()
    })
    win.webContents.on('render-process-gone', (_event, details) => this.log('renderer gone:', details))
    win.webContents.on('console-message', (_event, ...args) => {
      const details = args.length === 1 && args[0] && typeof args[0] === 'object' ? args[0] : { level: args[0], message: args[1] }
      const level = typeof details.level === 'string'
        ? ({ verbose: 0, info: 1, warning: 2, error: 3 }[details.level] ?? 1)
        : Number(details.level ?? 1)
      if (process.env.SIRI_DEBUG || level >= 2) this.emit('renderer-log', `${details.message ?? ''}`)
    })
    win.on('blur', () => {
      if (!this.expanded || this.dragging || this.launching || this.collapseTimer || Date.now() <= this.suppressBlurUntil) return
      setTimeout(() => {
        if (this.expanded && !this.dragging && !this.launching && win && !win.isDestroyed() && !win.isFocused() && Date.now() > this.suppressBlurUntil) {
          this.collapsePanel('blur')
        }
      }, 110)
    })
    win.on('closed', () => { if (this.win === win) this.win = null })
    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return
      win.showInactive()
      if (this.hidden) { try { win.setOpacity(0) } catch { /* ignore */ } }
    })
    win.webContents.once('did-finish-load', () => {
      if (this.launching && !this.flightStarted) {
        this.fallbackTimer = setTimeout(() => {
          this.fallbackTimer = null
          if (!this.flightStarted) this.startFlight({ delay: 180, duration: this.config.timing.flightMs })
        }, 1700)
      }
    })
    win.loadFile(indexFile).catch(error => this.log('loadFile failed:', error?.message || error))
    return win
  }

  send(payload) {
    if (!this.win || this.win.isDestroyed() || !this.rendererReady) return
    try { this.win.webContents.send('siri:event', payload) } catch (error) { this.log('send failed:', error?.message) }
  }

  /** Called when the renderer has finished its bootstrap and is ready to paint. */
  markRendererReady(info) {
    this.rendererReady = true
    this.send({ kind: 'ready', info })
    if (this.launching && !this.flightStarted) {
      this.startFlight({ delay: this.config.timing.flightDelayMs, duration: this.config.timing.flightMs })
    }
  }

  destroy() {
    this._clearFlightTimers()
    if (this.collapseTimer) { clearTimeout(this.collapseTimer); this.collapseTimer = null }
    if (this.pointerTimer) { clearInterval(this.pointerTimer); this.pointerTimer = null }
    if (this.fadeTimer) { clearInterval(this.fadeTimer); this.fadeTimer = null }
    if (this.win && !this.win.isDestroyed()) { try { this.win.destroy() } catch { /* ignore */ } }
    this.win = null
  }

  /* ------------------------- launch / re-emergence ------------------------ */

  _clearFlightTimers() {
    if (this.flightTimer) { clearInterval(this.flightTimer); this.flightTimer = null }
    if (this.launchTimer) { clearTimeout(this.launchTimer); this.launchTimer = null }
    if (this.fallbackTimer) { clearTimeout(this.fallbackTimer); this.fallbackTimer = null }
  }

  startFlight({ delay = 240, duration } = {}) {
    if (this.flightStarted || !this.win || this.win.isDestroyed()) return
    this.flightStarted = true
    this.launching = true
    const runFor = Math.max(400, duration || this.config.timing.flightMs)
    this._clearFlightTimers()
    const from = this.win.getBounds()
    const to = geo.boundsFor(this.anchor, false)
    const began = Date.now()
    const logStart = { from, to, delay, duration: runFor }
    this.log('launch flight begins', logStart)
    this.launchTimer = setTimeout(() => {
      this.launchTimer = null
      this.flightTimer = setInterval(() => {
        if (!this.win || this.win.isDestroyed()) { this._clearFlightTimers(); return }
        const t = Math.min(1, (Date.now() - (began + delay)) / runFor)
        const position = geo.projectFlight(from, to, t, runFor >= 2500 ? 42 : 28)
        try { this.win.setBounds(position, false) } catch { /* transient bounds errors are harmless */ }
        if (t >= 1) {
          clearInterval(this.flightTimer)
          this.flightTimer = null
          this.launching = false
          try { this.win.setBounds(to, false) } catch { /* ignore */ }
          this.log('launch flight landed')
          this.send({ kind: 'landed' })
          this._notifyState()
        }
      }, 16)
    }, Math.max(0, delay))
  }

  relaunchFromStart() {
    if (!this.win || this.win.isDestroyed() || !this.rendererReady) return false
    this._clearFlightTimers()
    if (this.collapseTimer) { clearTimeout(this.collapseTimer); this.collapseTimer = null }
    if (this.fadeTimer) { clearInterval(this.fadeTimer); this.fadeTimer = null }
    this.hidden = false
    this.hiding = false
    try { this.win.setOpacity(1) } catch { /* ignore */ }
    this.flightStarted = false
    const wasExpanded = this.expanded
    this.expanded = false
    this.hitRegions = null
    if (wasExpanded) {
      try { this.win.blur() } catch { /* ignore */ }
      try { this.win.setFocusable(false) } catch { /* ignore */ }
    }
    this.launching = true
    try {
      this.win.setBounds(geo.startMenuBounds(this._primary()), false)
      this.win.showInactive()
    } catch (error) { this.log('relaunch bounds failed:', error?.message) }
    this.send({ kind: 'collapse', reason: 'relaunch' })
    this.send({ kind: 'relaunch' })
    this._notifyState()
    const birthDelay = this.config.timing.relaunchBirthDelayMs
    this.launchTimer = setTimeout(() => {
      this.launchTimer = null
      this.startFlight({ delay: 70, duration: this.config.timing.relaunchFlightMs })
    }, birthDelay)
    return true
  }

  /* ----------------------------- veil window ------------------------------ */

  expandPanel(reason = 'user') {
    if (!this.win || this.win.isDestroyed()) return { expanded: false }
    if (this.launching) return { expanded: false, launching: true }
    if (this.expanded) {
      try { this.win.focus() } catch { /* ignore */ }
      return { expanded: true, already: true }
    }
    if (this.collapseTimer) { clearTimeout(this.collapseTimer); this.collapseTimer = null }
    this.expanded = true
    this.hitRegions = null
    this.suppressBlurUntil = Date.now() + 700
    try {
      this.win.setBounds(geo.boundsFor(this.anchor, true), false)
      this.win.show()
      this.win.setFocusable(true)
      this.win.focus()
      this.win.moveTop()
    } catch (error) { this.log('expand failed:', error?.message) }
    setTimeout(() => { if (this.expanded && this.win && !this.win.isDestroyed()) try { this.win.focus() } catch { /* ignore */ } }, 100)
    this.send({ kind: 'expand', reason })
    this.send({ kind: 'pointer', x: -999, y: -999, inside: false, overOrb: false })
    this._notifyState()
    return { expanded: true }
  }

  /** notifyRenderer=false: renderer already played its retreat and asked us to shrink. */
  collapsePanel(reason = 'user', { notifyRenderer = true } = {}) {
    if (!this.win || this.win.isDestroyed() || !this.expanded) return { expanded: false }
    this.expanded = false
    this.hitRegions = null
    this.emit('collapsed', { reason })
    try { this.win.blur() } catch { /* ignore */ }
    try { this.win.setFocusable(false) } catch { /* ignore */ }
    if (!this.isHidden()) try { this.win.showInactive() } catch { /* ignore */ }
    if (notifyRenderer) this.send({ kind: 'collapse', reason })
    if (this.collapseTimer) clearTimeout(this.collapseTimer)
    this.collapseTimer = setTimeout(() => {
      this.collapseTimer = null
      if (!this.expanded && !this.launching && this.win && !this.win.isDestroyed()) {
        try { this.win.setBounds(geo.boundsFor(this.anchor, false), false) } catch (error) { this.log('collapse bounds failed:', error?.message) }
        this._notifyState()
      }
    }, this.config.timing.windowShrinkDelayMs)
    this._notifyState()
    return { expanded: false }
  }

  /* --------------------------- hide / wake visuals ------------------------ */

  /**
   * Fade the whole transparent window to zero opacity. Pointer is released immediately.
   *
   * force:false (default) preserves the original auto-hide semantics: a request
   * while the veil is expanded is refused with { ok:false, reason:'expanded' }.
   *
   * force:true is the explicit "hide the entire assistant" path (fixed-phrase
   * hide / 退下): it may hide while expanded, clears the pending shrink timer,
   * marks the veil collapsed, tells the renderer to collapse (so its panel state
   * matches the window again), and returns the window to collapsed bounds while
   * opacity is zero when the fade completes. showOrb()/expandPanel() then
   * recover normally. Repeated calls while hidden or fading are harmless
   * ({ ok:true, already:true }) and never throw.
   */
  hideOrb(reason = 'auto', { instant = false, force = false } = {}) {
    const forced = !!force
    if (!this.win || this.win.isDestroyed()) return { ok: false }
    if (this.hidden || this.hiding) return forced ? { ok: true, already: true } : { ok: false }
    if (this.expanded && !forced) return { ok: false, reason: 'expanded' }

    let resetBoundsOnFinish = false
    if (forced) {
      if (this.collapseTimer) { clearTimeout(this.collapseTimer); this.collapseTimer = null; resetBoundsOnFinish = true }
      if (this.expanded) {
        resetBoundsOnFinish = true
        this.expanded = false
        this.hitRegions = null
        try { this.win.blur() } catch { /* ignore */ }
        try { this.win.setFocusable(false) } catch { /* ignore */ }
        // The renderer collapses its veil UI to match the collapsed window. We
        // deliberately do NOT emit the internal 'collapsed' event here: main's
        // listener stops speech for ordinary collapses, and the whole point of
        // "先应一声再消失" is that the reply is not cut off by the hide.
        this.send({ kind: 'collapse', reason })
      }
      if (this.dragging) {
        this.dragging = false
        this.dragOffset = null
        this.dragAnchor = null
        this.send({ kind: 'drag', active: false, anchor: this.getAnchor() })
      }
    }

    if (this.fadeTimer) { clearInterval(this.fadeTimer); this.fadeTimer = null }
    this.hidden = true
    this.hiding = true
    this.applyIgnoreMouse(true)
    const duration = instant ? 0 : this.config.timing.orbFadeMs
    const finish = () => {
      this.hiding = false
      if (resetBoundsOnFinish && this.win && !this.win.isDestroyed()) {
        try { this.win.setBounds(geo.boundsFor(this.anchor, false), false) } catch { /* ignore */ }
      }
      try { this.win?.setOpacity(0) } catch { /* ignore */ }
      this.send({ kind: 'hidden', reason })
      this._notifyState()
      this.log('orb hidden', { reason })
    }
    if (duration <= 0) { finish(); return { ok: true } }
    const started = Date.now()
    this.fadeTimer = setInterval(() => {
      if (!this.win || this.win.isDestroyed()) { clearInterval(this.fadeTimer); this.fadeTimer = null; this.hiding = false; return }
      const p = Math.min(1, (Date.now() - started) / duration)
      const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
      try { this.win.setOpacity(Math.max(0, 1 - eased)) } catch { /* ignore */ }
      if (p >= 1) {
        clearInterval(this.fadeTimer)
        this.fadeTimer = null
        finish()
      }
    }, 32)
    this._notifyState()
    return { ok: true }
  }

  /** Instantly reveal the window (opacity 1). Returns whether it was hidden. */
  showOrb() {
    if (!this.win || this.win.isDestroyed()) return { wasHidden: false }
    const wasHidden = this.isHidden()
    if (this.fadeTimer) { clearInterval(this.fadeTimer); this.fadeTimer = null }
    this.hidden = false
    this.hiding = false
    try {
      this.win.setOpacity(1)
      if (!this.win.isVisible()) this.win.showInactive()
    } catch { /* ignore */ }
    if (wasHidden) this._notifyState()
    return { wasHidden }
  }

  /* ------------------------- hit map / pointer poll ----------------------- */

  applyIgnoreMouse(shouldIgnore) {
    if (!this.win || this.win.isDestroyed()) return
    const next = !!shouldIgnore
    if (next === this.ignoreMouse) return
    this.ignoreMouse = next
    try {
      if (next) this.win.setIgnoreMouseEvents(true, { forward: true })
      else this.win.setIgnoreMouseEvents(false)
    } catch (error) { this.log('setIgnoreMouseEvents failed:', error?.message) }
  }

  setHitRegions(payload) {
    if (this.expanded) this.hitRegions = geo.normalizeRegions(payload)
    return { ok: true }
  }

  _cursorLocal() {
    const b = this.win.getBounds()
    const c = this.screen.getCursorScreenPoint()
    return { cursor: c, bounds: b, x: c.x - b.x, y: c.y - b.y }
  }

  _overOrb(x, y) {
    const b = this.win ? this.win.getBounds() : geo.COLLAPSED
    const cx = (b.width || geo.COLLAPSED.width) - geo.ORB.x
    return (x - cx) ** 2 + (y - geo.ORB.y) ** 2 <= 96 ** 2
  }

  pointerTick() {
    if (!this.win || this.win.isDestroyed()) return
    if (this.isHidden()) {
      this.applyIgnoreMouse(true)
      return
    }
    let { cursor, bounds, x, y } = this._cursorLocal()
    if (this.dragging && this.dragOffset) {
      const raw = { x: cursor.x - this.dragOffset.x, y: cursor.y - this.dragOffset.y }
      const dims = this.expanded ? geo.EXPANDED : geo.COLLAPSED
      const proposed = { x: raw.x + dims.width - geo.ORB.x, y: raw.y + geo.ORB.y }
      const display = this._displayFor(proposed)
      const clamped = geo.clampAnchor(proposed, display.workArea)
      const applyX = Math.round(raw.x + (clamped.x - proposed.x))
      const applyY = Math.round(raw.y + (clamped.y - proposed.y))
      this.dragAnchor = { ...clamped }
      try { this.win.setBounds({ x: applyX, y: applyY, width: dims.width, height: dims.height }, false) } catch { /* ignore */ }
      bounds = this.win.getBounds()
      x = cursor.x - bounds.x
      y = cursor.y - bounds.y
      this.applyIgnoreMouse(false)
    } else if (!this.launching) {
      const over = geo.hitTest(this.hitRegions, x, y, { width: bounds.width, expanded: this.expanded })
      this.applyIgnoreMouse(!over)
    } else {
      this.applyIgnoreMouse(!this._overOrb(x, y))
    }
    this.send({ kind: 'pointer', x, y, inside: !this.ignoreMouse || this.dragging, overOrb: this._overOrb(x, y) })
  }

  startPointerTracking() {
    if (this.pointerTimer) clearInterval(this.pointerTimer)
    this.pointerTimer = setInterval(() => this.pointerTick(), 28)
  }

  dragStart() {
    if (!this.win || this.win.isDestroyed() || this.launching || this.isHidden()) return { ok: false }
    if (this.collapseTimer) { clearTimeout(this.collapseTimer); this.collapseTimer = null }
    const { cursor, bounds } = this._cursorLocal()
    this.dragging = true
    this.dragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
    this.dragAnchor = null
    this.applyIgnoreMouse(false)
    this.send({ kind: 'drag', active: true })
    return { ok: true }
  }

  dragEnd() {
    if (!this.dragging) return { ok: true, anchor: this.getAnchor() }
    this.dragging = false
    this.dragOffset = null
    if (this.dragAnchor) {
      this.anchor = { x: this.dragAnchor.x, y: this.dragAnchor.y }
      this.state.anchor = { ...this.anchor }
      this.onAnchorChange(this.getAnchor())
    }
    this.dragAnchor = null
    this.send({ kind: 'drag', active: false, anchor: this.getAnchor() })
    return { ok: true, anchor: this.getAnchor() }
  }
}

module.exports = { WindowService }
