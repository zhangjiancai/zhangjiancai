'use strict'

/**
 * Static app catalog and pure matching helpers for Siri's automation layer.
 *
 * Trust model
 * -----------
 * - Launch targets below are verified AUMIDs / protocols, or come from the live
 *   `Get-StartApps` output via `matchStartAppHints` / `matchStartApp`.
 * - `matchStartApp` only looks at *discoverable* entries. Uninstallers, reset
 *   helpers, memory diagnostics, recovery tools and web documentation shortcuts
 *   are filtered out here so a spoken "打开…" can never trigger them.
 * - The close whitelist is the only source of process names ever passed to
 *   taskkill. It deliberately contains four low-risk apps only.
 */

const DEFAULT_HOME_URL = 'https://www.bing.com/'
const DEFAULT_SEARCH_URL_TEMPLATE = 'https://www.bing.com/search?q={query}'

/** Whitelist order used for replies and close attempts. */
const CLOSE_ORDER = Object.freeze(['notepad', 'calculator', 'paint', 'taskmgr'])

const CLOSE_WHITELIST = Object.freeze({
  notepad: Object.freeze({
    id: 'notepad',
    displayName: '记事本',
    processNames: Object.freeze(['notepad.exe']),
    aliases: Object.freeze(['记事本', '记事簿', '笔记本', 'notepad']),
  }),
  calculator: Object.freeze({
    id: 'calculator',
    displayName: '计算器',
    processNames: Object.freeze(['CalculatorApp.exe', 'Calculator.exe']),
    aliases: Object.freeze(['计算器', 'calculator', 'calc']),
  }),
  paint: Object.freeze({
    id: 'paint',
    displayName: '画图',
    processNames: Object.freeze(['mspaint.exe']),
    aliases: Object.freeze(['画图', '画图工具', '画图板', '画板', 'paint', 'mspaint']),
  }),
  taskmgr: Object.freeze({
    id: 'taskmgr',
    displayName: '任务管理器',
    processNames: Object.freeze(['Taskmgr.exe']),
    aliases: Object.freeze(['任务管理器', '任务管理', 'task manager', 'taskmgr']),
  }),
})

/**
 * Launch entries.
 *
 * `kind`/`target` describe a static fallback descriptor understood by the
 * launcher (`appId` -> explorer.exe shell:AppsFolder\<target>; `uri` -> explorer.exe <target>;
 * `browser` -> openUri(config.homeUrl)).
 *
 * Entries with `startAppNames` / `startAppIdHints` are looked up in the live
 * Start-menu list first; the static fallback is used when discovery is
 * unavailable or the entry is not listed. `taskmgr` and `wechat` intentionally
 * have no fallback: their AppID is machine/locale specific.
 */
const LAUNCH_ENTRIES = Object.freeze([
  Object.freeze({
    id: 'settings',
    name: '设置',
    kind: 'uri',
    target: 'ms-settings:',
    aliases: Object.freeze(['设置', '系统设置', 'windows设置', '电脑设置', '设置应用', '设置窗口', 'settings']),
  }),
  Object.freeze({
    id: 'browser',
    name: '浏览器',
    kind: 'browser',
    target: null,
    aliases: Object.freeze(['浏览器', '默认浏览器', '浏览器首页', '默认的浏览器']),
  }),
  Object.freeze({
    id: 'explorer',
    name: '资源管理器',
    kind: 'appId',
    target: 'Microsoft.Windows.Explorer',
    aliases: Object.freeze(['资源管理器', '文件资源管理器', '文件管理器', '此电脑', '我的电脑', 'explorer', 'file explorer', '资源管理器窗口']),
    startAppNames: Object.freeze(['file explorer', '资源管理器', '文件资源管理器']),
    startAppIdHints: Object.freeze(['microsoft.windows.explorer']),
  }),
  Object.freeze({
    id: 'notepad',
    name: '记事本',
    kind: 'appId',
    target: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App',
    aliases: Object.freeze(['记事本', '记事簿', '笔记本', '记事本应用', '记事本程序', 'notepad']),
    startAppNames: Object.freeze(['notepad', '记事本']),
    startAppIdHints: Object.freeze(['microsoft.windowsnotepad']),
  }),
  Object.freeze({
    id: 'calculator',
    name: '计算器',
    kind: 'appId',
    target: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
    aliases: Object.freeze(['计算器', '计算器应用', 'calculator', 'calc']),
    startAppNames: Object.freeze(['calculator', '计算器']),
    startAppIdHints: Object.freeze(['microsoft.windowscalculator']),
  }),
  Object.freeze({
    id: 'paint',
    name: '画图',
    kind: 'appId',
    target: 'Microsoft.Paint_8wekyb3d8bbwe!App',
    aliases: Object.freeze(['画图', '画图工具', '画图板', '画板', '画图应用', 'paint', 'mspaint']),
    startAppNames: Object.freeze(['paint', '画图']),
    startAppIdHints: Object.freeze(['microsoft.paint']),
  }),
  Object.freeze({
    id: 'taskmgr',
    name: '任务管理器',
    kind: null,
    target: null,
    aliases: Object.freeze(['任务管理器', '任务管理', 'task manager', 'taskmgr']),
    startAppNames: Object.freeze(['task manager', '任务管理器']),
    startAppIdHints: Object.freeze([]),
  }),
  Object.freeze({
    id: 'terminal',
    name: '终端',
    kind: 'appId',
    target: 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App',
    aliases: Object.freeze(['终端', '终端窗口', '命令行窗口', '命令行', 'windows terminal', 'terminal', 'wt']),
    startAppNames: Object.freeze(['terminal', 'windows terminal', '终端']),
    startAppIdHints: Object.freeze(['microsoft.windowsterminal']),
  }),
  Object.freeze({
    id: 'edge',
    name: 'Edge',
    kind: 'appId',
    target: 'MSEdge',
    aliases: Object.freeze(['edge', 'microsoft edge', '微软edge', '微软浏览器', 'msedge']),
    startAppNames: Object.freeze(['microsoft edge', 'edge', '微软 edge', '微软edge']),
    startAppIdHints: Object.freeze(['msedge']),
  }),
  Object.freeze({
    id: 'wechat',
    name: '微信',
    kind: null,
    target: null,
    aliases: Object.freeze(['微信', '微信客户端', '微信电脑版', 'wechat', 'weixin']),
    startAppNames: Object.freeze(['微信', 'wechat', 'weixin', 'weixin.exe', 'wechat.exe']),
    startAppIdHints: Object.freeze(['weixin.exe', 'wechat.exe']),
  }),
])

/** Start-menu entries that must never be offered as "open app" matches. */
const UNSAFE_APP_RE = /卸载|恢复出厂|恢复默认|重置|还原点|系统还原|内存诊断|关机|重启|注销|清空|清理磁盘|磁盘清理|删除|uninstall|reset\s+preferences|reset\s+this\s+pc|factory\s+reset|memory\s+diagnostic|recovery\s+drive|system\s+restore|restore\s+point|disk\s+cleanup|cleanmgr|\bshutdown\b|\brestart\b|\breboot\b|\bhibernate\b|\bsleep\b|\blog\s*off\b|\bsign\s*out\b|\bdelete\b|\bformat\b/iu

function normalizeKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/gu, '')
    .replace(/[“”"'‘’「」『』《》]/gu, '')
}

function stripShortcutSuffix(name) {
  return String(name ?? '').replace(/\s*[-–—]\s*(?:shortcut|快捷方式)\s*$/iu, '').trim()
}

function cleanDisplayName(name) {
  const raw = String(name ?? '').trim()
  const cleaned = stripShortcutSuffix(raw).replace(/\.exe$/iu, '').trim()
  return cleaned || raw
}

function basenameOfAppId(appId) {
  const raw = String(appId ?? '').trim().replace(/[\\/]+$/u, '')
  if (!raw) return ''
  const last = raw.split(/[\\/]/u).pop() || ''
  return last.replace(/\.exe$/iu, '')
}

/**
 * Whether a raw Get-StartApps entry is safe to offer as an application.
 * Pure and deterministic; also used to sanitise fake lists in tests.
 */
function isDiscoverableApp(app) {
  if (!app || typeof app !== 'object') return false
  const name = typeof app.name === 'string' ? app.name.trim() : ''
  const appId = typeof app.appId === 'string' ? app.appId.trim() : ''
  if (!name || !appId) return false
  // Web / protocol shortcuts are not apps (drive-letter paths are fine).
  if (/^(?:https?|mailto|ftp|shell|file|ms-[a-z-]+):/i.test(appId)) return false
  // Documentation shortcuts.
  if (/\.(?:url|chm|hlp|pdf|txt|md|html?|docx?|xlsx?|pptx?)(?:$|[?#])/iu.test(appId) && !/\.exe(?:$|\s)/iu.test(appId)) return false
  if (UNSAFE_APP_RE.test(name) || UNSAFE_APP_RE.test(appId)) return false
  return true
}

/**
 * Look up an app by curated alias / display name. Returns the raw frozen entry
 * (with `kind`, `target`, `startAppNames`, `startAppIdHints`) or null.
 */
function findLaunchEntry(target) {
  if (typeof target !== 'string') return null
  const key = normalizeKey(target)
  if (!key) return null
  for (const entry of LAUNCH_ENTRIES) {
    const keys = [entry.id, entry.name, ...(entry.aliases || [])]
    if (keys.some(value => normalizeKey(value) === key)) return entry
  }
  return null
}

/**
 * Resolve the safe-close whitelist entry. Accepts an alias/display name/id or
 * an object with an `id`. Any process names supplied in an object are ignored:
 * only the canonical whitelist names can ever be used.
 */
function findCloseEntry(target) {
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    const id = normalizeKey(target.id ?? '')
    for (const key of CLOSE_ORDER) {
      const entry = CLOSE_WHITELIST[key]
      if (normalizeKey(entry.id) === id) return entry
    }
    return null
  }
  if (typeof target !== 'string') return null
  const key = normalizeKey(target)
  if (!key) return null
  for (const id of CLOSE_ORDER) {
    const entry = CLOSE_WHITELIST[id]
    if ([entry.id, entry.displayName, ...entry.aliases].some(value => normalizeKey(value) === key)) return entry
  }
  return null
}

function normalizeApp(app) {
  return { name: String(app.name).trim(), appId: String(app.appId).trim() }
}

/**
 * Live Start-menu lookup for a curated alias entry. Exact name / shortcut name
 * / AppID / executable basename matches win over AppID substring matches.
 * Entries are filtered through `isDiscoverableApp` first.
 */
function matchStartAppHints(apps, hints) {
  if (!Array.isArray(apps) || !hints) return null
  const names = new Set((hints.names || hints.startAppNames || []).map(normalizeKey).filter(Boolean))
  const idHints = (hints.idHints || hints.startAppIdHints || []).map(normalizeKey).filter(Boolean)
  let best = null
  for (const app of apps) {
    if (!isDiscoverableApp(app)) continue
    const name = normalizeKey(app.name)
    const alt = normalizeKey(stripShortcutSuffix(app.name))
    const appId = normalizeKey(app.appId)
    const base = normalizeKey(basenameOfAppId(app.appId))
    let rank = Infinity
    if (names.has(name) || names.has(alt) || names.has(appId) || names.has(base)) rank = 0
    else if (idHints.includes(appId) || idHints.includes(base)) rank = 0
    else if (idHints.some(hint => hint.length >= 5 && appId.includes(hint))) rank = 1
    if (rank < (best ? best.rank : Infinity)) best = { rank, app }
  }
  return best ? normalizeApp(best.app) : null
}

/**
 * Generic fuzzy lookup for "打开<任意应用名>".
 * Returns `{ status: 'match', app }`, `{ status: 'ambiguous', candidates }`
 * or `{ status: 'none' }`. Ties between duplicate menu entries of the same
 * product (e.g. "QQ" and "QQ - Shortcut") resolve to the shorter name.
 */
function matchStartApp(apps, query) {
  const none = { status: 'none' }
  if (!Array.isArray(apps)) return none
  const normalized = normalizeKey(query)
  if (!normalized) return none
  const bases = [normalized]
  const stripped = normalized.replace(/(?:应用程序|应用软件|客户端|应用|软件|程序|app)$/u, '')
  if (stripped && stripped !== normalized) bases.push(stripped)

  let bestScore = 0
  const best = []
  const seen = new Set()
  for (const app of apps) {
    if (!isDiscoverableApp(app)) continue
    const name = normalizeKey(app.name)
    const alt = normalizeKey(stripShortcutSuffix(app.name))
    const appId = normalizeKey(app.appId)
    const base = normalizeKey(basenameOfAppId(app.appId))
    let score = 0
    for (const needle of bases) {
      let current = 0
      if (name === needle || alt === needle) current = 100
      else if (appId === needle || base === needle || appId === `${needle}.exe`) current = 95
      else if (name.startsWith(needle) || alt.startsWith(needle)) current = 80
      else if (base.startsWith(needle) || appId.startsWith(needle)) current = 75
      else if (needle.length >= 2 && (name.includes(needle) || alt.includes(needle) || base.includes(needle))) current = 70
      if (current > score) score = current
    }
    if (score > bestScore) {
      bestScore = score
      best.length = 0
      seen.clear()
    }
    if (score === bestScore && score > 0) {
      const identity = `${app.name}\u0000${app.appId}`
      if (!seen.has(identity)) {
        seen.add(identity)
        best.push(app)
      }
    }
  }
  if (!best.length) return none
  if (best.length === 1) return { status: 'match', app: normalizeApp(best[0]) }

  const baseNames = new Set(best.map(app => normalizeKey(stripShortcutSuffix(app.name))))
  if (baseNames.size === 1) {
    const chosen = [...best].sort((a, b) => String(a.name).length - String(b.name).length || String(a.name).localeCompare(String(b.name)))[0]
    return { status: 'match', app: normalizeApp(chosen) }
  }
  const candidates = []
  for (const app of best) {
    const display = cleanDisplayName(app.name)
    if (display && !candidates.includes(display)) candidates.push(display)
    if (candidates.length >= 4) break
  }
  if (candidates.length <= 1) return { status: 'match', app: normalizeApp(best[0]) }
  return { status: 'ambiguous', candidates }
}

module.exports = {
  DEFAULT_HOME_URL,
  DEFAULT_SEARCH_URL_TEMPLATE,
  CLOSE_ORDER,
  CLOSE_WHITELIST,
  LAUNCH_ENTRIES,
  normalizeKey,
  stripShortcutSuffix,
  cleanDisplayName,
  basenameOfAppId,
  isDiscoverableApp,
  findLaunchEntry,
  findCloseEntry,
  matchStartAppHints,
  matchStartApp,
}
