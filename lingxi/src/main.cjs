'use strict'

/**
 * 灵犀 LINGXI — desktop shell.
 *
 * The window is a transparent, always-on-top canvas. A lightweight cursor poll
 * implements a precise hit map so everything outside the orb / veil stays
 * click-through to the desktop underneath. The window itself flies out from
 * the Start-menu corner on launch, while the renderer gives birth to the orb.
 */

const {
  app, BrowserWindow, Menu, Tray, globalShortcut, ipcMain, nativeImage,
  screen, session, shell,
} = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const { pathToFileURL } = require('node:url')

const APP_NAME = '灵犀'
const APP_ID = 'com.lingxi.desktop'
const ROOT = path.resolve(__dirname, '..')
const COLLAPSED = Object.freeze({ width: 240, height: 240 })
const EXPANDED = Object.freeze({ width: 520, height: 700 })
const ORB = Object.freeze({ x: 120, y: 120 })
const DEFAULT_HOTKEYS = Object.freeze(['Control+Alt+L', 'Control+Alt+Space'])
const DEFAULT_REGIONS = Object.freeze([])

app.setName('Lingxi')
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
  process.exit(0)
}

// ---------------------------------------------------------------------------
// Paths, state, logging
// ---------------------------------------------------------------------------

let stateDir = path.join(app.getPath('appData'), 'Lingxi')
let logsDir = path.join(stateDir, 'logs')
let stateFile = path.join(stateDir, 'state.json')
let workspaceDir = path.join(stateDir, 'workspace')
let state = {}

function resolveStatePaths() {
  stateDir = process.env.LINGXI_STATE_DIR
    ? path.resolve(process.env.LINGXI_STATE_DIR)
    : path.join(app.getPath('appData'), 'Lingxi')
  logsDir = path.join(stateDir, 'logs')
  stateFile = path.join(stateDir, 'state.json')
  workspaceDir = process.env.LINGXI_WORKSPACE
    ? path.resolve(process.env.LINGXI_WORKSPACE)
    : path.join(stateDir, 'workspace')
  for (const dir of [stateDir, logsDir, workspaceDir]) fs.mkdirSync(dir, { recursive: true })
}

function writeLog(file, message) {
  try {
    const line = `[${new Date().toISOString()}] ${message}\n`
    fs.appendFileSync(path.join(logsDir, file), line, 'utf8')
  } catch { /* logging must never break the assistant */ }
}

function log(...parts) {
  const message = parts.map(part => (
    typeof part === 'string' ? part : (() => { try { return JSON.stringify(part) } catch { return String(part) } })()
  )).join(' ')
  writeLog('main.log', message)
  if (process.env.LINGXI_DEBUG) console.log('[lingxi]', message)
}

function defaultState() {
  return {
    v: 1,
    sessionId: null,
    autoSpeak: true,
    voiceName: 'zh-CN-XiaoxiaoNeural',
    anchor: null,
    launchCount: 0,
    lastLaunchAt: null,
  }
}

function loadState() {
  try {
    state = { ...defaultState(), ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }
  } catch {
    state = defaultState()
  }
  if (typeof state.autoSpeak !== 'boolean') state.autoSpeak = true
  if (typeof state.voiceName !== 'string') state.voiceName = 'zh-CN-XiaoxiaoNeural'
  if (state.sessionId !== null && typeof state.sessionId !== 'string') state.sessionId = null
}

function saveState() {
  try {
    const tmp = stateFile + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    fs.renameSync(tmp, stateFile)
  } catch (error) {
    log('saveState failed:', String(error?.message || error))
  }
}

function findNodeExecutable() {
  const candidates = [
    process.env.LINGXI_NODE,
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Program Files (x86)\\nodejs\\node.exe',
    ...(process.env.PATH || '').split(path.delimiter).map(dir => path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node')),
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch { /* keep searching */ }
  }
  return process.platform === 'win32' ? 'node.exe' : 'node'
}

function findDshRepo() {
  const candidates = [
    process.env.LINGXI_DSH_REPO,
    process.env.DSH_REPO_ROOT,
    process.env.DSH_INSTALL_DIR ? path.resolve(process.env.DSH_INSTALL_DIR, '..', '..') : null,
    path.join(os.homedir(), 'deepseek-harness'),
    'C:\\Users\\zjc20\\deepseek-harness',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, 'packages', 'sdk', 'client', 'lib', 'index.js'))) return candidate
    } catch { /* keep searching */ }
  }
  return candidates[0] || path.join(os.homedir(), 'deepseek-harness')
}

const NODE_EXE = findNodeExecutable()
const DSH_REPO = findDshRepo()

function cleanChildEnv(extra = {}) {
  const env = {
    ...process.env,
    LINGXI_APP_ROOT: ROOT,
    LINGXI_STATE_DIR: stateDir,
    LINGXI_LOG_DIR: logsDir,
    LINGXI_WORKSPACE: workspaceDir,
    DSH_REPO_ROOT: DSH_REPO,
    DSH_REPO,
    LINGXI_DSH_CHECKOUT: DSH_REPO,
    DSH_CHECKOUT: DSH_REPO,
    ...extra,
  }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_NO_ATTACH_CONSOLE
  delete env.NODE_OPTIONS
  return env
}

// ---------------------------------------------------------------------------
// Runtime state
// ---------------------------------------------------------------------------

let win = null
let tray = null
let quitting = false
let rendererReady = false
let expanded = false
let launching = false
let launchTimer = null
let flightTimer = null
let flightStarted = false
let flightFallbackTimer = null
let collapseTimer = null
let pointerTimer = null
let hitRegions = null
let interactive = false
let ignoreMouse = true
let dragging = false
let dragOffset = null
let dragAnchor = null
let speechSeq = 0
let activeAskIds = new Set()
let doneTimers = new Set()
let suppressBlurUntil = 0
let registeredHotkeys = []
let readyEmitTimer = null
let quittingCleanup = false

let brainProc = null
let brainReady = false
let brainStarting = false
let brainIntentionalStop = false
let brainRestartAttempts = 0
let brainRestartTimer = null
let brainPending = []
let brainActiveId = null
let brainAskWatchdog = null

let sttProc = null
let sttReady = false
let sttStarting = false
let sttPending = new Map()
let sttRestartTimer = null

let ttsModulePromise = null
let anchor = { x: 0, y: 0 }
let displayForAnchor = null

// ---------------------------------------------------------------------------
// Display geometry
// ---------------------------------------------------------------------------

function primaryDisplay() {
  return screen.getPrimaryDisplay()
}

function displayForPoint(point) {
  return screen.getDisplayNearestPoint(point)
}

function defaultAnchor(display = primaryDisplay()) {
  const wa = display.workArea
  return {
    x: Math.round(wa.x + wa.width - ORB.x),
    y: Math.round(wa.y + ORB.y),
  }
}

function anchorLimits(display) {
  const wa = display.workArea
  const extraWidth = Math.max(0, EXPANDED.width - ORB.x)
  const extraHeight = Math.max(0, EXPANDED.height - ORB.y)
  const minX = wa.x + extraWidth
  const maxX = Math.max(minX, wa.x + wa.width - ORB.x)
  const minY = wa.y + ORB.y
  const maxY = Math.max(minY, wa.y + wa.height - extraHeight)
  return { minX, maxX, minY, maxY }
}

function clampAnchor(point, display = displayForPoint(point)) {
  const lim = anchorLimits(display)
  return {
    x: Math.round(Math.min(lim.maxX, Math.max(lim.minX, point.x))),
    y: Math.round(Math.min(lim.maxY, Math.max(lim.minY, point.y))),
  }
}

function normalizeAnchor(point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return defaultAnchor()
  const display = displayForPoint(point)
  // If a saved position is no longer on any display, return to the primary edge.
  const bounds = display.bounds
  if (point.x < bounds.x - 40 || point.x > bounds.x + bounds.width + 40
    || point.y < bounds.y - 40 || point.y > bounds.y + bounds.height + 40) {
    return defaultAnchor()
  }
  return clampAnchor(point, display)
}

function boundsFor(targetAnchor, size) {
  const dims = size === 'expanded' ? EXPANDED : COLLAPSED
  return {
    x: Math.round(targetAnchor.x - (dims.width - ORB.x)),
    y: Math.round(targetAnchor.y - ORB.y),
    width: dims.width,
    height: dims.height,
  }
}

function startMenuBounds() {
  const display = primaryDisplay()
  const b = display.bounds
  const wa = display.workArea
  // Orb centre just above the Start button; the transparent part of the
  // window may hang slightly past the screen edge, the orb itself stays whole.
  const cx = wa.x + 52
  const cy = b.y + b.height - 64
  return {
    x: Math.round(cx - ORB.x),
    y: Math.round(cy - ORB.y),
    ...COLLAPSED,
  }
}

// ---------------------------------------------------------------------------
// Events, info, tray
// ---------------------------------------------------------------------------

function emit(payload) {
  if (!win || win.isDestroyed() || !rendererReady) return
  try { win.webContents.send('lingxi:event', payload) } catch (error) { log('emit failed:', error?.message) }
}

function currentInfo() {
  return {
    app: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    brain: !!brainReady,
    stt: !!sttReady,
    brainState: brainReady ? 'ready' : brainStarting ? 'warming' : 'offline',
    sttState: sttReady ? 'ready' : sttStarting ? 'warming' : 'offline',
    expanded,
    launching,
    hotkeys: registeredHotkeys,
    config: { autoSpeak: state.autoSpeak, voiceName: state.voiceName },
    anchor: { ...anchor },
    dshRepo: DSH_REPO,
  }
}

function emitReadySoon() {
  if (readyEmitTimer) return
  readyEmitTimer = setTimeout(() => {
    readyEmitTimer = null
    emit({ kind: 'ready', info: currentInfo() })
  }, 160)
}

function clearDoneTimers() {
  for (const timer of doneTimers) clearTimeout(timer)
  doneTimers.clear()
}

function scheduleDone(delay = 1900) {
  const timer = setTimeout(() => {
    doneTimers.delete(timer)
    if (activeAskIds.size === 0) emit({ kind: 'status', state: 'done' })
  }, delay)
  doneTimers.add(timer)
}

function publishAnswer(answer) {
  clearDoneTimers()
  emit({ kind: 'status', id: answer.id, state: 'answering', detail: null })
  emit({ kind: 'answer', ...answer })
  scheduleDone(2200)
}

function trayIcon() {
  const candidates = [
    path.join(ROOT, 'assets', 'tray.png'),
    path.join(ROOT, 'assets', 'icon.png'),
    path.join(ROOT, 'src', 'renderer', 'assets', 'tray.png'),
    path.join(ROOT, 'src', 'renderer', 'assets', 'icon.png'),
  ]
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue
      const image = nativeImage.createFromPath(candidate)
      if (!image.isEmpty()) return image.resize({ width: 32, height: 32, quality: 'best' })
    } catch { /* try next */ }
  }
  // Invisible fallback only used if assets are missing in a development tree.
  return nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAP0lEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKAAABuQAAf1k3nAAAAAASUVORK5CYII=',
  )
}

function rebuildTrayMenu() {
  if (!tray) return
  const menu = Menu.buildFromTemplate([
    { label: expanded ? '收拢心语幕' : '唤醒灵犀', click: () => toggleFromSystem() },
    { label: '从开始菜单重新浮现', click: () => relaunchFromStart() },
    { type: 'separator' },
    { label: '新的对话', click: () => { newSession(); if (!expanded) expandPanel('tray-new') } },
    {
      label: '自动朗读回答',
      type: 'checkbox',
      checked: !!state.autoSpeak,
      click: item => setAutoSpeak(item.checked),
    },
    { type: 'separator' },
    { label: '打开渡口 DOCK', click: () => openDock() },
    { label: '退出灵犀', click: () => quitApp() },
  ])
  tray.setContextMenu(menu)
}

function createTray() {
  try {
    tray = new Tray(trayIcon())
    tray.setToolTip('灵犀 · 住在屏幕边上的光')
    tray.on('click', () => toggleFromSystem())
    tray.on('double-click', () => { if (!expanded) expandPanel('tray') })
    rebuildTrayMenu()
  } catch (error) {
    log('tray creation failed:', error?.message || error)
  }
}

function registerHotkeys() {
  registeredHotkeys = []
  for (const accelerator of DEFAULT_HOTKEYS) {
    try {
      if (globalShortcut.register(accelerator, () => toggleFromSystem())) registeredHotkeys.push(accelerator)
    } catch (error) {
      log('hotkey failed:', accelerator, error?.message || error)
    }
  }
  log('registered hotkeys:', registeredHotkeys)
}

function openDock() {
  try {
    const links = 'D:\\zjc20\\Documents\\deepseek\\portal\\data\\access-links.txt'
    let target = 'http://127.0.0.1:3090/'
    if (fs.existsSync(links)) {
      const line = fs.readFileSync(links, 'utf8').split(/\r?\n/).find(value => /^https?:\/\//i.test(value.trim()))
      if (line) target = line.trim()
    }
    shell.openExternal(target)
  } catch (error) {
    log('openDock failed:', error?.message || error)
  }
}

// ---------------------------------------------------------------------------
// Window geometry / expansion / launch flight
// ---------------------------------------------------------------------------

function clearFlightTimers() {
  if (flightTimer) { clearInterval(flightTimer); flightTimer = null }
  if (launchTimer) { clearTimeout(launchTimer); launchTimer = null }
  if (flightFallbackTimer) { clearTimeout(flightFallbackTimer); flightFallbackTimer = null }
}

function cubicBezier(p1x, p1y, p2x, p2y) {
  // Solve x(s)=t with Newton/bisection, then evaluate y(s).
  const sampleX = s => 3 * (1 - s) ** 2 * s * p1x + 3 * (1 - s) * s ** 2 * p2x + s ** 3
  const sampleY = s => 3 * (1 - s) ** 2 * s * p1y + 3 * (1 - s) * s ** 2 * p2y + s ** 3
  return (t) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    let lo = 0, hi = 1, s = t
    for (let i = 0; i < 14; i++) {
      s = (lo + hi) / 2
      if (sampleX(s) < t) lo = s
      else hi = s
    }
    return sampleY((lo + hi) / 2)
  }
}

const flightEase = cubicBezier(0.18, 0.78, 0.22, 1)

function startFlight({ delay = 240, duration = 1750 } = {}) {
  if (flightStarted || !win || win.isDestroyed()) return
  flightStarted = true
  launching = true
  if (launchTimer) { clearTimeout(launchTimer); launchTimer = null }
  if (flightFallbackTimer) { clearTimeout(flightFallbackTimer); flightFallbackTimer = null }

  const from = win.getBounds()
  const to = boundsFor(anchor, 'collapsed')
  const began = Date.now()
  let lastPosition = null
  log('launch flight begins', { from, to, delay, duration })

  launchTimer = setTimeout(() => {
    launchTimer = null
    flightTimer = setInterval(() => {
      if (!win || win.isDestroyed()) { clearFlightTimers(); return }
      const t = Math.min(1, (Date.now() - (began + delay)) / duration)
      const e = flightEase(Math.max(0, t))
      // A gentle upward bow gives the trip the feeling of a lifted feather.
      const bow = Math.sin(Math.PI * e) * 26
      const x = Math.round(from.x + (to.x - from.x) * e)
      const y = Math.round(from.y + (to.y - from.y) * e - bow)
      if (!lastPosition || lastPosition.x !== x || lastPosition.y !== y) {
        lastPosition = { x, y }
        // Always pass explicit dimensions. On some Windows DPI setups moving a
        // small transparent frameless window with setPosition() can let the OS
        // drift its width by a few pixels, which makes the orb wobble in flight.
        try { win.setBounds({ x, y, width: from.width, height: from.height }, false) } catch { /* ignore transient bounds errors */ }
      }
      if (t >= 1) {
        clearInterval(flightTimer); flightTimer = null
        launching = false
        try { win.setBounds(to, false) } catch { /* ignore */ }
        log('launch flight landed')
        emit({ kind: 'landed' })
        emit({ kind: 'ready', info: currentInfo() })
      }
    }, 16)
  }, delay)
}

function scheduleInitialFlight(delay = 240) {
  if (flightStarted || flightTimer || launchTimer) return
  if (launchTimer) clearTimeout(launchTimer)
  launchTimer = setTimeout(() => {
    launchTimer = null
    startFlight({ delay: 60, duration: 1750 })
  }, delay)
}

function expandPanel(reason = 'user') {
  if (!win || win.isDestroyed()) return { expanded: false }
  if (launching) return { expanded: false, launching: true }
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null }
  if (!expanded) {
    expanded = true
    suppressBlurUntil = Date.now() + 450
    const b = boundsFor(anchor, 'expanded')
    try { win.setBounds(b, false) } catch (error) { log('expand bounds failed:', error?.message) }
    hitRegions = null
  }
  try {
    win.show()
    win.setFocusable(true)
    win.focus()
    win.moveTop()
  } catch (error) { log('focus failed:', error?.message) }
  // Ignore the blur that Windows synthesises while the focusable flag changes.
  setTimeout(() => { if (expanded) try { win.focus() } catch { /* ignore */ } }, 60)
  emit({ kind: 'expand', reason })
  emit({ kind: 'pointer', x: -999, y: -999, inside: false, overOrb: false })
  rebuildTrayMenu()
  return { expanded: true }
}

function collapsePanel(reason = 'user', notifyRenderer = true) {
  if (!win || win.isDestroyed() || !expanded) return { expanded: false }
  expanded = false
  hitRegions = null
  stopSpeech(reason)
  try { win.blur() } catch { /* ignore */ }
  try { win.setFocusable(false) } catch { /* ignore */ }
  try { win.showInactive() } catch { /* ignore */ }
  if (notifyRenderer) emit({ kind: 'collapse', reason })
  if (collapseTimer) clearTimeout(collapseTimer)
  collapseTimer = setTimeout(() => {
    collapseTimer = null
    if (!expanded && !launching && win && !win.isDestroyed()) {
      try { win.setBounds(boundsFor(anchor, 'collapsed'), false) } catch (error) { log('collapse bounds failed:', error?.message) }
      emit({ kind: 'ready', info: currentInfo() })
    }
  }, 380)
  rebuildTrayMenu()
  return { expanded: false }
}

function toggleFromSystem() {
  if (launching) return
  if (expanded) collapsePanel('toggle')
  else expandPanel('hotkey')
}

function relaunchFromStart() {
  if (!win || win.isDestroyed() || !rendererReady) return
  clearFlightTimers()
  flightStarted = false
  if (expanded) {
    expanded = false
    hitRegions = null
    stopSpeech('relaunch')
    try { win.blur() } catch { /* ignore */ }
    try { win.setFocusable(false) } catch { /* ignore */ }
  }
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null }
  launching = true
  try {
    win.setBounds(startMenuBounds(), false)
    win.showInactive()
  } catch (error) { log('relaunch bounds failed:', error?.message) }
  emit({ kind: 'collapse', reason: 'relaunch' })
  emit({ kind: 'relaunch' })
  rebuildTrayMenu()
  launchTimer = setTimeout(() => {
    launchTimer = null
    startFlight({ delay: 60, duration: 1750 })
  }, 580)
}

// ---------------------------------------------------------------------------
// Hit map and pointer tracking (the desktop stays fully usable around the orb)
// ---------------------------------------------------------------------------

function defaultHitRegions() {
  const b = win ? win.getBounds() : COLLAPSED
  const w = b.width || COLLAPSED.width
  const list = [{ type: 'circle', cx: w - ORB.x, cy: ORB.y, r: 98 }]
  if (expanded && w >= EXPANDED.width) {
    list.push({ type: 'rect', x: 24, y: 176, w: 472, h: 512 })
  }
  return list
}

function normalizeRegions(payload) {
  const list = []
  const push = (region) => {
    if (!region || typeof region !== 'object') return
    if (region.type === 'circle' || ('r' in region && 'cx' in region)) {
      const cx = Number(region.cx), cy = Number(region.cy), r = Number(region.r)
      if ([cx, cy, r].every(Number.isFinite) && r > 0) list.push({ type: 'circle', cx, cy, r })
    } else {
      const x = Number(region.x), y = Number(region.y)
      const w = Number(region.w ?? region.width), h = Number(region.h ?? region.height)
      if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) list.push({ type: 'rect', x, y, w, h })
    }
  }
  if (Array.isArray(payload?.regions)) for (const region of payload.regions) push(region)
  if (payload?.orb) {
    const o = payload.orb
    push({ type: 'circle', cx: o.cx ?? o.x, cy: o.cy ?? o.y, r: o.r ?? o.radius ?? 64 })
  }
  if (payload?.panel) {
    const p = payload.panel
    push({ type: 'rect', x: p.x, y: p.y, w: p.w ?? p.width, h: p.h ?? p.height })
  }
  return list
}

function pointInRegions(x, y) {
  const regions = hitRegions || defaultHitRegions()
  for (const region of regions) {
    if (region.type === 'circle') {
      if (region.type === 'circle' && !expanded && region !== regions[0]) continue
      if ((x - region.cx) ** 2 + (y - region.cy) ** 2 <= region.r ** 2) return true
    } else if (expanded) {
      if (x >= region.x && y >= region.y && x <= region.x + region.w && y <= region.y + region.h) return true
    }
  }
  return false
}

function insideOrb(x, y) {
  const b = win ? win.getBounds() : COLLAPSED
  const cx = (b.width || COLLAPSED.width) - ORB.x
  const cy = ORB.y
  return (x - cx) ** 2 + (y - cy) ** 2 <= 96 ** 2
}

function applyIgnoreMouse(shouldIgnore) {
  if (!win || win.isDestroyed()) return
  const next = !!shouldIgnore
  if (next === ignoreMouse) return
  ignoreMouse = next
  try {
    if (next) win.setIgnoreMouseEvents(true, { forward: true })
    else win.setIgnoreMouseEvents(false)
  } catch (error) { log('setIgnoreMouseEvents failed:', error?.message) }
}

function getCursorLocal() {
  const b = win.getBounds()
  const c = screen.getCursorScreenPoint()
  return { cursor: c, bounds: b, x: c.x - b.x, y: c.y - b.y }
}

function pointerTick() {
  if (!win || win.isDestroyed() || quitting) return
  let { cursor, bounds, x, y } = getCursorLocal()

  if (dragging && dragOffset) {
    const raw = { x: cursor.x - dragOffset.x, y: cursor.y - dragOffset.y }
    const currentW = expanded ? EXPANDED.width : COLLAPSED.width
    const proposedAnchor = { x: raw.x + currentW - ORB.x, y: raw.y + ORB.y }
    const display = displayForPoint(proposedAnchor)
    const clamped = clampAnchor(proposedAnchor, display)
    const applyX = Math.round(raw.x + (clamped.x - proposedAnchor.x))
    const applyY = Math.round(raw.y + (clamped.y - proposedAnchor.y))
    dragAnchor = { ...clamped, displayId: display.id }
    const dims = expanded ? EXPANDED : COLLAPSED
    try { win.setBounds({ x: applyX, y: applyY, width: dims.width, height: dims.height }, false) } catch { /* ignore */ }
    bounds = win.getBounds()
    x = cursor.x - bounds.x
    y = cursor.y - bounds.y
    applyIgnoreMouse(false)
  } else if (!launching) {
    const over = pointInRegions(x, y)
    applyIgnoreMouse(!over)
  } else {
    applyIgnoreMouse(!insideOrb(x, y))
  }

  const near = insideOrb(x, y)
  emit({ kind: 'pointer', x, y, inside: !ignoreMouse || dragging, overOrb: near })
}

function startPointerTracking() {
  if (pointerTimer) clearInterval(pointerTimer)
  pointerTimer = setInterval(pointerTick, 28)
}

function startDrag() {
  if (!win || win.isDestroyed() || launching) return { ok: false }
  clearTimeout(collapseTimer); collapseTimer = null
  const { cursor, bounds } = getCursorLocal()
  dragging = true
  dragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y }
  dragAnchor = null
  applyIgnoreMouse(false)
  emit({ kind: 'drag', active: true })
  return { ok: true }
}

function endDrag() {
  if (!dragging) return { ok: true }
  dragging = false
  dragOffset = null
  if (dragAnchor) {
    anchor = { x: dragAnchor.x, y: dragAnchor.y }
    displayForAnchor = dragAnchor.displayId
    state.anchor = { ...anchor }
    saveState()
  }
  dragAnchor = null
  emit({ kind: 'drag', active: false, anchor: { ...anchor } })
  return { ok: true, anchor: { ...anchor } }
}

// ---------------------------------------------------------------------------
// Local quick replies — instant, warm, and always available even while DSH boots
// ---------------------------------------------------------------------------

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

function shanghaiParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short',
  }).formatToParts(date)
  const get = type => parts.find(part => part.type === type)?.value || ''
  const hour = Number(get('hour')) % 24
  const weekdayIndex = new Date(date.getTime() + 8 * 3600 * 1000).getUTCDay()
  return { hour, minute: Number(get('minute')), month: Number(get('month')), day: Number(get('day')), weekday: WEEKDAYS[weekdayIndex] }
}

function quickReply(rawText) {
  const text = String(rawText || '').trim().replace(/[\s。.!！?？~～]+$/g, '')
  if (!text) return null
  const p = shanghaiParts()
  const period = p.hour < 5 ? '夜深了' : p.hour < 11 ? '早上好' : p.hour < 14 ? '中午好' : p.hour < 18 ? '下午好' : '晚上好'

  if (/^(现在)?(几点|什么时间|啥时间)(了|啦)?$/.test(text)) {
    return `${period}，现在是 ${p.hour} 点${p.minute ? ` ${p.minute} 分` : '整'}。`
  }
  if (/^(今天|现在)?(几号|几月几号|什么日期|日期)(了|啦)?$/.test(text)) {
    return `今天是 ${p.month} 月 ${p.day} 日，${p.weekday}。`
  }
  if (/^(今天)?(星期几|周几)(了|啦)?$/.test(text)) return `今天是${p.weekday}。`
  if (/^(你好|嗨|哈喽|hi|hello|在吗|灵犀|你好灵犀|小灵|嗨灵犀)$/i.test(text)) {
    const replies = [
      '我在。今天想聊点什么？',
      `${period}。我一直在这片屏幕边上。`,
      '嗯，我在听。',
    ]
    return replies[Math.floor(Math.random() * replies.length)]
  }
  if (/^(你是谁|你叫什么(名字)?|介绍一下你自己)$/.test(text)) {
    return '我是灵犀，住在你屏幕边上的小光灵。你说话时，我会认真听；需要思考的事，会交给 DSH。'
  }
  if (/^(你能做什么|你会什么|怎么用|帮助|help)$/i.test(text)) {
    return '可以问我日常的小问题，也可以直接用语音和我聊。点一下光珠或按 Ctrl+Alt+L 就能唤起我，Enter 发送，Esc 让我收起。'
  }
  if (/^(谢谢|谢啦|感谢|thanks|thank you)$/i.test(text)) return '不客气。能帮上忙就好。'
  if (/^(晚安|去睡吧|你先休息吧)$/.test(text)) return '晚安。我会把光调暗一点，安静地守在这里。'
  return null
}

// ---------------------------------------------------------------------------
// Brain (DSH SDK child)
// ---------------------------------------------------------------------------

function brainScriptPath() {
  return path.join(ROOT, 'src', 'brain.mjs')
}

function sendBrain(payload) {
  if (!brainProc || !brainProc.stdin || brainProc.stdin.destroyed) return false
  try {
    brainProc.stdin.write(JSON.stringify(payload) + '\n')
    return true
  } catch (error) {
    log('sendBrain failed:', error?.message)
    return false
  }
}

function clearBrainWatchdog() {
  if (brainAskWatchdog) { clearTimeout(brainAskWatchdog); brainAskWatchdog = null }
}

function startBrain() {
  if (quitting) return
  if (brainProc) return
  const script = brainScriptPath()
  if (!fs.existsSync(script)) {
    log('brain script missing:', script)
    emit({ kind: 'status', state: 'error', detail: '大脑脚本还没准备好' })
    return
  }
  brainStarting = true
  brainIntentionalStop = false
  emitReadySoon()
  log('starting brain via', NODE_EXE)
  try {
    brainProc = spawn(NODE_EXE, [script], {
      cwd: ROOT,
      env: cleanChildEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    brainStarting = false
    brainProc = null
    log('brain spawn failed:', error?.message)
    scheduleBrainRestart()
    return
  }
  const child = brainProc
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let message
    try { message = JSON.parse(trimmed) } catch {
      writeLog('brain.stdout.log', trimmed)
      return
    }
    handleBrainMessage(message)
  })
  child.stderr.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) writeLog('brain.log', line)
  })
  child.on('error', error => {
    log('brain process error:', error?.message)
    writeLog('brain.log', 'process error: ' + String(error?.message || error))
  })
  child.on('exit', (code, signal) => {
    if (brainProc === child) brainProc = null
    const wasReady = brainReady
    brainReady = false
    brainStarting = false
    clearBrainWatchdog()
    log('brain exited', { code, signal, wasReady, quitting })
    if (brainActiveId) {
      const id = brainActiveId
      brainActiveId = null
      for (const pendingId of [...activeAskIds]) {
        activeAskIds.delete(pendingId)
        emit({ kind: 'error', id: pendingId === id ? pendingId : pendingId, message: '和 DSH 的连接刚刚断开了。我重新连一下，再问我一次好吗？', code: 'dsh-exit' })
      }
    }
    for (const pending of brainPending) {
      emit({ kind: 'error', id: pending.id, message: '和 DSH 的连接还没有准备好。稍等一下再问我一次好吗？', code: 'dsh-exit' })
    }
    brainPending = []
    if (!quitting && !brainIntentionalStop) {
      if (wasReady) emit({ kind: 'status', state: 'error', detail: '正在重新连上 DSH…' })
      scheduleBrainRestart()
    } else if (!quitting && brainIntentionalStop) {
      // cancel/newSession may intentionally recycle the runtime
      brainIntentionalStop = false
      scheduleBrainRestart(120)
    }
    emitReadySoon()
  })
}

function scheduleBrainRestart(delay) {
  if (quitting) return
  if (brainRestartTimer) clearTimeout(brainRestartTimer)
  brainRestartAttempts += 1
  const wait = delay ?? Math.min(8000, 600 * 2 ** Math.min(4, brainRestartAttempts - 1))
  brainRestartTimer = setTimeout(() => {
    brainRestartTimer = null
    startBrain()
  }, wait)
}

function handleBrainMessage(message) {
  if (!message || typeof message !== 'object') return
  switch (message.type) {
    case 'ready': {
      brainReady = true
      brainStarting = false
      brainRestartAttempts = 0
      log('brain ready:', message.detail || message.model || '')
      emit({ kind: 'brainReady', info: currentInfo(), detail: message.detail || null })
      emit({ kind: 'status', state: 'ready', detail: 'DSH · 在线' })
      emitReadySoon()
      const queued = brainPending.splice(0)
      for (const payload of queued) {
        if (!sendBrain(payload)) {
          emit({ kind: 'error', id: payload.id, message: 'DSH 刚刚离开了一下，我还在重新连接。', code: 'dsh-send' })
          continue
        }
        if (!brainActiveId) brainActiveId = payload.id
      }
      break
    }
    case 'status': {
      const stateName = message.state
      if (stateName === 'error') log('brain status error:', message.detail || '')
      emit({ kind: 'status', id: message.id, state: stateName, detail: message.detail || null })
      break
    }
    case 'final': {
      // A cancelled / timed-out turn may still settle inside the SDK. Its late
      // answer must never surface on top of a newer question.
      if (!activeAskIds.has(message.id)) {
        log('ignoring stale final', message.id)
        break
      }
      const text = typeof message.text === 'string' ? message.text.trim() : ''
      if (!text) {
        activeAskIds.delete(message.id)
        if (brainActiveId === message.id) brainActiveId = null
        emit({ kind: 'error', id: message.id, message: '这次没有收到回答。换个问法再试一次好吗？', code: 'dsh-empty' })
        break
      }
      clearBrainWatchdog()
      activeAskIds.delete(message.id)
      if (brainActiveId === message.id) brainActiveId = null
      if (message.sessionId) {
        state.sessionId = message.sessionId
        saveState()
      }
      publishAnswer({
        id: message.id,
        text,
        sessionId: message.sessionId || state.sessionId || null,
        ms: Number.isFinite(message.ms) ? message.ms : null,
        local: false,
      })
      break
    }
    case 'cancelled': {
      if (!activeAskIds.has(message.id)) break
      clearBrainWatchdog()
      activeAskIds.delete(message.id)
      if (brainActiveId === message.id) brainActiveId = null
      state.sessionId = null
      saveState()
      emit({ kind: 'cancelled', id: message.id })
      break
    }
    case 'error': {
      if (!activeAskIds.has(message.id)) {
        log('ignoring stale error', message.id || '')
        break
      }
      clearBrainWatchdog()
      activeAskIds.delete(message.id)
      if (brainActiveId === message.id) brainActiveId = null
      // After a failed turn the brain retires this DSH session; never resume it
      // from persisted state on a later launch.
      state.sessionId = null
      saveState()
      log('brain error:', message.message)
      emit({
        kind: 'error',
        id: message.id,
        message: friendlyBrainError(message.message),
        code: message.code || 'dsh',
      })
      break
    }
    case 'newSession': {
      if (message.sessionId) { state.sessionId = message.sessionId; saveState() }
      break
    }
    default:
      break
  }
}

function friendlyBrainError(raw) {
  const message = String(raw || '')
  if (/timed? out|timeout/i.test(message)) return 'DSH 想得有点久。可以简化一点再问我，或者稍后再试。'
  if (/credential|login|sign.?in|unauthor|401|account/i.test(message)) return 'DSH 的登录状态好像失效了，去 Web GUI 重新登录一下，我就能继续回答。'
  if (/network|fetch failed|ECONN|ENOTFOUND|socket/i.test(message)) return '网络好像断了一下。等它回来，我们再继续。'
  return '刚才没接上 DSH。我会再试一次，你也可以再问我一遍。'
}

function askQuestion(payload) {
  const text = String(payload?.text || '').trim()
  if (!text) throw new Error('说点什么吧，我在听。')
  if (text.length > 4000) throw new Error('这段话有点长，精简到 4000 字以内再发给我好吗？')
  const id = crypto.randomUUID()

  const local = quickReply(text)
  if (local) {
    setTimeout(() => {
      publishAnswer({ id, text: local, sessionId: state.sessionId || null, ms: 0, local: true })
    }, 240)
    return { id, local: true }
  }

  clearDoneTimers()
  emit({ kind: 'status', id, state: 'thinking', detail: null })
  const request = {
    type: 'ask',
    id,
    text,
    sessionId: state.sessionId || undefined,
  }
  activeAskIds.add(id)
  if (!brainProc) startBrain()
  if (brainReady && brainProc) {
    if (!sendBrain(request)) {
      activeAskIds.delete(id)
      emit({ kind: 'error', id, message: '和 DSH 的连接还没有准备好。稍等一下再问我一次好吗？', code: 'dsh-send' })
      return { id, queued: false }
    }
    if (!brainActiveId) brainActiveId = id
  } else {
    brainPending.push(request)
    emit({ kind: 'status', id, state: 'warming', detail: '正在唤醒 DSH…' })
  }

  clearBrainWatchdog()
  brainAskWatchdog = setTimeout(() => {
    brainAskWatchdog = null
    if (!activeAskIds.has(id)) return
    log('brain watchdog fired', id)
    activeAskIds.delete(id)
    if (brainActiveId === id) brainActiveId = null
    sendBrain({ type: 'cancel', id })
    state.sessionId = null
    saveState()
    emit({ kind: 'error', id, message: 'DSH 想得有点久，我先停在这里。你可以稍后再问我。', code: 'dsh-timeout' })
  }, 240000)
  return { id, queued: true }
}

function cancelActiveAsk() {
  stopSpeech('cancel')
  clearDoneTimers()
  if (brainActiveId) {
    sendBrain({ type: 'cancel', id: brainActiveId })
  }
  // The brain retires the cancelled DSH session (so a later resume can never
  // replay the cancelled prompt). Forget it here as well, even if Lingxi exits
  // before the next answer returns a fresh session id.
  state.sessionId = null
  saveState()
  brainPending = []
  for (const id of [...activeAskIds]) {
    activeAskIds.delete(id)
    emit({ kind: 'cancelled', id })
  }
  clearBrainWatchdog()
  brainActiveId = null
  return { ok: true }
}

function newSession() {
  stopSpeech('new-session')
  clearDoneTimers()
  state.sessionId = null
  saveState()
  for (const id of [...activeAskIds]) emit({ kind: 'cancelled', id })
  activeAskIds.clear()
  brainPending = []
  clearBrainWatchdog()
  if (brainActiveId) {
    sendBrain({ type: 'cancel', id: brainActiveId })
    brainActiveId = null
  }
  const id = 'new-' + crypto.randomUUID()
  if (brainReady) {
    if (!sendBrain({ type: 'newSession', id })) brainIntentionalStop = true
  }
  return { ok: true }
}

function retryBrain() {
  if (brainRestartTimer) { clearTimeout(brainRestartTimer); brainRestartTimer = null }
  if (brainProc) {
    brainIntentionalStop = true
    try { brainProc.kill() } catch { /* ignore */ }
    brainProc = null
  }
  brainReady = false
  brainStarting = false
  brainRestartAttempts = 0
  brainIntentionalStop = false
  startBrain()
  return { ok: true }
}

// ---------------------------------------------------------------------------
// STT worker (SenseVoice)
// ---------------------------------------------------------------------------

function sttScriptPath() {
  const candidates = [
    path.join(ROOT, 'src', 'voice', 'stt-worker.mjs'),
    path.join(ROOT, 'src', 'voice', 'stt.mjs'),
  ]
  return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
}

function startStt() {
  if (quitting || sttProc) return
  const script = sttScriptPath()
  if (!fs.existsSync(script)) {
    log('stt worker missing:', script)
    return
  }
  sttStarting = true
  emitReadySoon()
  log('starting STT worker via', NODE_EXE)
  try {
    sttProc = spawn(NODE_EXE, [script], {
      cwd: ROOT,
      env: cleanChildEnv({ LINGXI_VOICE_WORKER: '1' }),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    sttStarting = false
    sttProc = null
    log('STT spawn failed:', error?.message)
    return
  }
  const child = sttProc
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  const rl = readline.createInterface({ input: child.stdout })
  rl.on('line', line => {
    const trimmed = line.trim()
    if (!trimmed) return
    let message
    try { message = JSON.parse(trimmed) } catch { writeLog('stt.log', trimmed); return }
    handleSttMessage(message)
  })
  child.stderr.on('data', chunk => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) writeLog('stt.log', line)
  })
  child.on('error', error => {
    log('STT process error:', error?.message)
    writeLog('stt.log', 'process error: ' + String(error?.message || error))
  })
  child.on('exit', (code, signal) => {
    if (sttProc === child) sttProc = null
    sttReady = false
    sttStarting = false
    log('STT exited', { code, signal })
    for (const [id, pending] of sttPending) {
      clearTimeout(pending.timer)
      pending.reject(new Error('语音识别组件刚刚退出了，再说一次好吗？'))
    }
    sttPending.clear()
    emitReadySoon()
  })
}

function handleSttMessage(message) {
  if (!message || typeof message !== 'object') return
  if (message.type === 'ready') {
    sttReady = true
    sttStarting = false
    log('STT ready')
    emit({ kind: 'sttReady', info: currentInfo() })
    emitReadySoon()
    return
  }
  if (message.id && sttPending.has(message.id)) {
    const pending = sttPending.get(message.id)
    sttPending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.type === 'error' || message.error) pending.reject(new Error(message.message || message.error || '语音识别没有成功'))
    else pending.resolve({ text: String(message.text || '').trim(), ms: Number.isFinite(message.ms) ? message.ms : null })
    return
  }
  if (message.type === 'error') log('STT error:', message.message || message.error || '')
}

function pcmToBuffer(pcm) {
  if (pcm instanceof ArrayBuffer) return Buffer.from(new Uint8Array(pcm))
  if (ArrayBuffer.isView(pcm)) return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  if (pcm && pcm.type === 'Buffer' && Array.isArray(pcm.data)) return Buffer.from(pcm.data)
  if (typeof pcm === 'string') return Buffer.from(pcm, 'base64')
  if (pcm && typeof pcm === 'object' && pcm.buffer) return Buffer.from(new Uint8Array(pcm.buffer))
  throw new Error('没有收到音频数据。')
}

function transcribe(payload) {
  return new Promise((resolve, reject) => {
    let audio
    try { audio = pcmToBuffer(payload?.pcm) } catch (error) { reject(error); return }
    if (!audio.length) { reject(new Error('没有听到声音，再说一次好吗？')); return }
    if (audio.length > 16 * 16000 * 2) { reject(new Error('这段话有点长，我们一次说短一点好吗？')); return }
    if (!sttProc || !sttReady) {
      startStt()
      reject(new Error(sttStarting ? '语音识别正在醒来，再等我一下下。' : '语音识别暂时不可用。'))
      return
    }
    const id = 'stt-' + crypto.randomUUID()
    const timer = setTimeout(() => {
      if (sttPending.has(id)) {
        sttPending.delete(id)
        reject(new Error('语音识别等得有点久，再说一次试试？'))
      }
    }, 45000)
    sttPending.set(id, { resolve, reject, timer })
    try {
      sttProc.stdin.write(JSON.stringify({
        type: 'transcribe',
        id,
        pcm16base64: audio.toString('base64'),
        sampleRate: Number(payload?.sampleRate) || 16000,
        language: payload?.language || 'auto',
      }) + '\n')
    } catch (error) {
      sttPending.delete(id)
      clearTimeout(timer)
      reject(new Error('语音识别暂时没法接收声音。'))
    }
  })
}

// ---------------------------------------------------------------------------
// TTS (natural online voice with the voice module's offline fallback)
// ---------------------------------------------------------------------------

async function loadTtsModule() {
  const candidates = [
    path.join(ROOT, 'src', 'voice', 'tts.mjs'),
    path.join(ROOT, 'src', 'voice', 'index.mjs'),
  ]
  const script = candidates.find(candidate => fs.existsSync(candidate))
  if (!script) throw new Error('语音合成组件还没准备好。')
  ttsModulePromise ||= import(pathToFileURL(script).href)
  return ttsModulePromise
}

function speechFriendlyText(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '（这里有一段代码，我放在屏幕上了。）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~>#|]/g, '')
    .replace(/\[(?:\d+|[\w-]+)\]/g, '')
    .replace(/\n{2,}/g, '。')
    .replace(/\n/g, '，')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function clipSpeechText(text, limit = 1200) {
  if (text.length <= limit) return text
  const slice = text.slice(0, limit)
  const cut = Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('！'), slice.lastIndexOf('？'), slice.lastIndexOf('；'))
  return (cut > limit * 0.5 ? slice.slice(0, cut + 1) : slice).trim()
}

async function synthesizeSpeech(payload) {
  const raw = String(payload?.text || '').trim()
  if (!raw) throw new Error('没有可以朗读的内容。')
  if (!state.autoSpeak && !payload?.force) return { skipped: true, reason: 'autoSpeak-off' }
  const text = clipSpeechText(speechFriendlyText(raw))
  if (!text) throw new Error('没有可以朗读的内容。')
  const seq = speechSeq
  const mod = await loadTtsModule()
  const fn = mod.synthesizeTTS || mod.synthesize || mod.default?.synthesizeTTS || mod.default
  if (typeof fn !== 'function') throw new Error('语音合成组件接口不完整。')
  const result = await fn(text, {
    voice: state.voiceName || 'zh-CN-XiaoxiaoNeural',
    ...(payload?.rate !== undefined ? { rate: payload.rate } : {}),
    ...(payload?.pitch !== undefined ? { pitch: payload.pitch } : {}),
    force: !!payload?.force,
  })
  if (seq !== speechSeq) return { skipped: true, reason: 'interrupted' }
  if (!result || !result.audio) throw new Error('语音合成没有返回声音。')
  const buffer = Buffer.isBuffer(result.audio) ? result.audio : Buffer.from(result.audio)
  if (!buffer.length) throw new Error('语音合成返回了空声音。')
  log('speech synthesized', {
    engine: result.engine || 'unknown',
    voice: result.voice || state.voiceName,
    format: result.format || 'mp3',
    bytes: buffer.length,
    ms: result.ms,
    fallback: !!result.fallbackUsed,
  })
  return {
    id: 'speech-' + crypto.randomUUID(),
    audio: new Uint8Array(buffer),
    format: result.format || 'mp3',
    engine: result.engine || 'unknown',
    voice: result.voice || state.voiceName,
  }
}

function stopSpeech(reason = 'stop') {
  speechSeq += 1
  emit({ kind: 'stopSpeech', reason })
}

function setAutoSpeak(enabled) {
  state.autoSpeak = !!enabled
  saveState()
  emit({ kind: 'config', config: { autoSpeak: state.autoSpeak, voiceName: state.voiceName } })
  rebuildTrayMenu()
  if (!state.autoSpeak) stopSpeech('muted')
  return { autoSpeak: state.autoSpeak, voiceName: state.voiceName }
}

// ---------------------------------------------------------------------------
// IPC dispatch
// ---------------------------------------------------------------------------

function bootstrapPayload() {
  const display = primaryDisplay()
  return {
    version: app.getVersion(),
    info: currentInfo(),
    launch: launching || !flightStarted,
    expanded,
    anchor: { ...anchor },
    config: { autoSpeak: state.autoSpeak, voiceName: state.voiceName },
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
    case 'rendererReady': {
      rendererReady = true
      emit({ kind: 'ready', info: currentInfo() })
      if (launching && !flightStarted) startFlight({ delay: 40, duration: 1750 })
      return { ok: true }
    }
    case 'expand':
      return expandPanel(payload?.reason || 'user')
    case 'collapse':
      // Renderer has already played its ~300 ms retreat before asking us to
      // shrink; keep the window alive until that motion has finished.
      return collapsePanel(payload?.reason || 'renderer', false)
    case 'toggle':
      toggleFromSystem()
      return { ok: true, expanded }
    case 'ask':
      return askQuestion(payload)
    case 'cancel':
      return cancelActiveAsk()
    case 'newSession':
      return newSession()
    case 'retryBrain':
      return retryBrain()
    case 'transcribe':
      return await transcribe(payload)
    case 'speak':
      return await synthesizeSpeech(payload)
    case 'stopSpeech':
      stopSpeech(payload?.reason || 'user')
      return { ok: true }
    case 'setAutoSpeak':
      return setAutoSpeak(payload?.enabled)
    case 'setHitRegions':
      if (expanded) hitRegions = normalizeRegions(payload)
      return { ok: true }
    case 'dragStart':
      return startDrag()
    case 'dragEnd':
      return endDrag()
    case 'getStatus':
      return currentInfo()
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
  ipcMain.handle('lingxi:call', async (_event, type, payload) => {
    try {
      return await handleCall(String(type || ''), payload)
    } catch (error) {
      const message = String(error?.message || error)
      log('IPC error:', String(type), message)
      throw new Error(message)
    }
  })
  ipcMain.on('lingxi:call-async', (_event, type, payload) => {
    handleCall(String(type || ''), payload).catch(error => log('IPC async error:', String(type), error?.message || error))
  })
}

// ---------------------------------------------------------------------------
// Window lifecycle
// ---------------------------------------------------------------------------

function createWindow() {
  const initialBounds = launching ? startMenuBounds() : boundsFor(anchor, 'collapsed')
  log('creating window', initialBounds)
  win = new BrowserWindow({
    ...initialBounds,
    title: APP_NAME,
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
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      devTools: !!process.env.LINGXI_DEVTOOLS,
    },
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch { /* ignore */ }
  win.setIgnoreMouseEvents(true, { forward: true })
  ignoreMouse = true

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault()
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone:', details)
  })
  win.webContents.on('console-message', (_event, level, message) => {
    if (process.env.LINGXI_DEBUG || level >= 2) writeLog('renderer.log', message)
  })
  win.on('blur', () => {
    // A click anywhere outside the focused veil lets it drift away, like Siri.
    if (expanded && !dragging && !launching && !collapseTimer && Date.now() > suppressBlurUntil) {
      setTimeout(() => {
        if (expanded && !dragging && !launching && win && !win.isFocused() && Date.now() > suppressBlurUntil) collapsePanel('blur')
      }, 80)
    }
  })
  win.on('closed', () => { win = null })
  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return
    if (launching) win.showInactive()
    else win.showInactive()
  })

  const indexFile = path.join(__dirname, 'renderer', 'index.html')
  win.loadFile(indexFile).catch(error => log('loadFile failed:', error?.message))
  win.webContents.once('did-finish-load', () => {
    if (launching && !flightStarted) {
      flightFallbackTimer = setTimeout(() => {
        flightFallbackTimer = null
        if (!flightStarted) startFlight({ delay: 120, duration: 1750 })
      }, 1500)
    }
  })
}

function installPermissionHandlers() {
  try {
    const ses = session.defaultSession
    ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const fromUs = webContents === win?.webContents
      const allowed = fromUs && ['media', 'microphone', 'audioCapture'].includes(permission)
      log('permission request', { permission, allowed })
      callback(allowed)
    })
    ses.setPermissionCheckHandler((webContents, permission) => {
      return webContents === win?.webContents && ['media', 'microphone', 'audioCapture'].includes(permission)
    })
  } catch (error) {
    log('permission handler failed:', error?.message)
  }
}

function cleanupChildren() {
  if (quittingCleanup) return
  quittingCleanup = true
  brainIntentionalStop = true
  try { brainProc?.kill() } catch { /* ignore */ }
  try { sttProc?.kill() } catch { /* ignore */ }
}

function quitApp() {
  if (quitting) return
  quitting = true
  cleanupChildren()
  app.quit()
}

app.on('second-instance', () => {
  if (!app.isReady()) return
  setImmediate(() => {
    if (!win) return
    relaunchFromStart()
  })
})

app.whenReady().then(() => {
  resolveStatePaths()
  loadState()
  log(`=== Lingxi ${app.getVersion()} starting; electron=${process.versions.electron}; node=${NODE_EXE}; dshRepo=${DSH_REPO} ===`)

  const initialAnchor = normalizeAnchor(state.anchor)
  anchor = initialAnchor
  displayForAnchor = displayForPoint(anchor).id
  state.anchor = { ...anchor }
  state.launchCount = (Number(state.launchCount) || 0) + 1
  state.lastLaunchAt = new Date().toISOString()
  saveState()

  // Launching by clicking the Start-menu shortcut is the full ceremony. An
  // autostart launch (--autostart) simply docks quietly at the edge.
  launching = !process.argv.includes('--autostart') && !process.argv.includes('--no-launch-animation')
  flightStarted = !launching

  installPermissionHandlers()
  registerIpc()
  createWindow()
  createTray()
  registerHotkeys()
  startPointerTracking()
  startBrain()
  // Let the shell settle before loading the 240 MB local recognizer.
  setTimeout(() => { startStt() }, 1400)

  app.on('activate', () => { if (!expanded) expandPanel('activate') })
})

app.on('before-quit', () => {
  quitting = true
  clearingTimers()
  cleanupChildren()
})

function clearingTimers() {
  clearFlightTimers()
  if (collapseTimer) { clearTimeout(collapseTimer); collapseTimer = null }
  if (pointerTimer) { clearInterval(pointerTimer); pointerTimer = null }
  if (pointerTimer) clearInterval(pointerTimer)
  if (brainRestartTimer) { clearTimeout(brainRestartTimer); brainRestartTimer = null }
  if (sttRestartTimer) { clearTimeout(sttRestartTimer); sttRestartTimer = null }
  clearBrainWatchdog()
  if (readyEmitTimer) { clearTimeout(readyEmitTimer); readyEmitTimer = null }
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  if (tray) { try { tray.destroy() } catch { /* ignore */ } tray = null }
})

app.on('window-all-closed', event => {
  // The tray keeps the little light alive; explicit "退出灵犀" ends the app.
  if (quitting) app.quit()
})

process.on('uncaughtException', error => {
  log('uncaughtException:', error?.stack || String(error))
})
process.on('unhandledRejection', error => {
  log('unhandledRejection:', error?.stack || String(error))
})
