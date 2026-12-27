'use strict'

/**
 * Windows-first OS launcher for Siri's automation layer.
 *
 * Design notes
 * ------------
 * - Every user-visible app launch goes through explorer.exe:
 *     appId  -> explorer.exe "shell:AppsFolder\<AppID>"
 *     uri    -> explorer.exe "<uri>"            (ms-settings: / http(s):)
 *     url    -> explorer.exe "<http(s) URL>"    (default browser)
 *   Node's `windowsHide: true` becomes libuv's UV_PROCESS_WINDOWS_HIDE, which
 *   also applies SW_HIDE to a GUI child's first window. Directly spawning
 *   notepad.exe / mspaint.exe would therefore open invisible windows, and even
 *   explorer.exe started with windowsHide:true can create invisible windows.
 *   Explorer is therefore spawned detached + stdio:'ignore' + unref'ed with
 *   windowsHide:false (it is a GUI-subsystem binary and never opens a console),
 *   so the running shell creates the real, visible app window itself. No
 *   console window is ever created. Hidden helpers (PowerShell Get-StartApps,
 *   taskkill, rundll32 lock) still use windowsHide:true.
 * - All inputs are passed as argv to explorer.exe (never through cmd / shell),
 *   so shell metacharacters in URLs cannot be interpreted.
 * - openUri accepts http/https only. openApp's `uri` descriptor additionally
 *   accepts `ms-settings:`. `file:`, `javascript:`, `cmd:` etc. are rejected.
 * - closeApp can only kill the four apps in CLOSE_WHITELIST, using the
 *   whitelist's own canonical image names (taskkill /IM, no /F). An awaited
 *   helper process is acceptable here: taskkill is a short-lived console tool
 *   started with windowsHide + piped stdio so it can never flash a console.
 * - Start-menu discovery runs `Get-StartApps` in Windows PowerShell 5.1 with
 *   UTF-8 output and JSON encoding. It is single-flight, cached (TTL 5 min),
 *   tolerates a missing list, and keeps serving stale data when a refresh fails.
 * - Everything OS-facing is injectable (`spawn`, `execFile`, `platform`, `env`,
 *   `now`) so unit tests can assert the exact execution plan without launching
 *   anything. `dryRun` returns the plan and performs no OS call at all.
 */

const { spawn: defaultSpawn, execFile: defaultExecFile } = require('node:child_process')
const { promisify } = require('node:util')
const { normalizeLogger, isNonEmptyString, isPlainObject } = require('./util.cjs')
const { findCloseEntry } = require('./apps.cjs')
const { spawnDetachedHidden } = require('./proc.cjs')

class LauncherError extends Error {
  constructor(message, code, cause) {
    super(message)
    this.name = 'LauncherError'
    this.code = code
    if (cause) this.cause = cause
  }
}

const SAFE_APP_URI_PROTOCOLS = new Set(['http:', 'https:', 'ms-settings:'])
const MAX_TARGET_LENGTH = 2048
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/

/** Windows PowerShell 5.1 script. ASCII only so no BOM/encoding pitfalls. */
const PS_GET_START_APPS = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; $items=@(Get-StartApps | Select-Object Name,AppID); ConvertTo-Json -InputObject $items -Compress -Depth 2"
const PS_ARGS = Object.freeze(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_GET_START_APPS])

function windowsSystemExe(env, relative) {
  const root = String((env && (env.SystemRoot || env.windir || env.WINDIR)) || 'C:\\Windows').replace(/[\\/]+$/u, '')
  return `${root}\\${relative}`
}

function sanitizeTarget(target, label) {
  if (!isNonEmptyString(target)) throw new LauncherError(`${label}无效`, 'ERR_INVALID_DESCRIPTOR')
  const trimmed = target.trim()
  if (trimmed.length > MAX_TARGET_LENGTH) throw new LauncherError(`${label}过长`, 'ERR_INVALID_DESCRIPTOR')
  if (CONTROL_CHARS_RE.test(trimmed)) throw new LauncherError(`${label}包含非法字符`, 'ERR_INVALID_DESCRIPTOR')
  return trimmed
}

/** Normalise an http(s) URL. Returns the canonical href or throws. */
function normalizeHttpUri(raw) {
  if (!isNonEmptyString(raw)) throw new LauncherError('链接无效', 'ERR_UNSAFE_URI')
  const trimmed = raw.trim()
  if (trimmed.length > MAX_TARGET_LENGTH || CONTROL_CHARS_RE.test(trimmed)) {
    throw new LauncherError('链接无效', 'ERR_UNSAFE_URI')
  }
  let url
  try { url = new URL(trimmed) } catch { throw new LauncherError('链接格式不正确', 'ERR_UNSAFE_URI') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new LauncherError('只支持打开 http 或 https 链接', 'ERR_UNSAFE_URI')
  }
  if (url.username || url.password) throw new LauncherError('链接不能包含登录信息', 'ERR_UNSAFE_URI')
  return url.href
}

/** Validate a URI-kind app descriptor target (http(s) or ms-settings: only). */
function normalizeAppUri(raw) {
  if (!isNonEmptyString(raw)) throw new LauncherError('应用 URI 无效', 'ERR_INVALID_DESCRIPTOR')
  const trimmed = raw.trim()
  if (trimmed.length > MAX_TARGET_LENGTH || CONTROL_CHARS_RE.test(trimmed)) {
    throw new LauncherError('应用 URI 无效', 'ERR_INVALID_DESCRIPTOR')
  }
  if (/^https?:/i.test(trimmed)) return normalizeHttpUri(trimmed)
  if (/^ms-settings:/i.test(trimmed)) {
    if (!/^ms-settings:[A-Za-z0-9\-._~!$&'()*+,;=:@/?%]*$/i.test(trimmed)) {
      throw new LauncherError('应用 URI 无效', 'ERR_INVALID_DESCRIPTOR')
    }
    return trimmed
  }
  throw new LauncherError('这个 URI 协议不在允许范围内', 'ERR_UNSAFE_URI')
}

/**
 * Parse `Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress`
 * output (array, single object, or empty) into a sorted, de-duplicated list of
 * `{ name, appId }`. Pure and exported for tests.
 */
function parseStartAppsOutput(raw) {
  const text = String(raw == null ? '' : raw).replace(/^\uFEFF/u, '').trim()
  if (!text) return []
  let data
  try { data = JSON.parse(text) } catch (error) { throw new LauncherError('无法解析开始菜单应用列表', 'ERR_DISCOVERY_PARSE', error) }
  if (data == null) return []
  const list = Array.isArray(data) ? data : [data]
  const map = new Map()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const name = String(item.Name ?? item.name ?? '').trim()
    const appId = String(item.AppID ?? item.appId ?? '').trim()
    if (!name || !appId) continue
    map.set(`${name}\u0000${appId}`, { name, appId })
  }
  return [...map.values()].sort((a, b) => {
    if (a.name !== b.name) return a.name < b.name ? -1 : 1
    if (a.appId !== b.appId) return a.appId < b.appId ? -1 : 1
    return 0
  })
}

function positiveNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

function createLauncher(options = {}) {
  const platform = options.platform || process.platform
  const env = options.env || process.env
  const dryRunDefault = options.dryRun === true
  const spawnImpl = options.spawn || defaultSpawn
  const execFileImpl = options.execFile || defaultExecFile
  const execFileAsync = promisify(execFileImpl)
  const logger = normalizeLogger(options.logger)
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const cacheTtlMs = positiveNumber(options.cacheTtlMs, 5 * 60 * 1000)
  // Bound on the background PowerShell process itself. Cold Get-StartApps takes
  // ~4s on the dev machine, but was measured at ~12s under heavy load, so the
  // default is deliberately generous. Skills never wait this long: app.skill
  // races discovery against its own wait budget (min(4500ms, router timeout -
  // 1500ms)) and answers "still reading" on timeout while discovery finishes in
  // the background and fills the cache for the next attempt.
  const discoverTimeoutMs = positiveNumber(options.discoverTimeoutMs, 20000)
  const closeTimeoutMs = positiveNumber(options.closeTimeoutMs, 2500)
  const failureCooldownMs = positiveNumber(options.failureCooldownMs, 4000)
  const maxBuffer = positiveNumber(options.maxBuffer, 4 * 1024 * 1024)
  const explorerPath = options.explorerPath || windowsSystemExe(env, 'explorer.exe')
  const powershellPath = options.powershellPath || windowsSystemExe(env, 'System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  const taskkillPath = options.taskkillPath || windowsSystemExe(env, 'System32\\taskkill.exe')

  let cache = null // { at, apps }
  let inflight = null
  let lastFailure = null // { at, error: LauncherError }

  const cloneApps = (apps) => apps.map(app => ({ name: app.name, appId: app.appId }))
  const isDry = (callOptions) => dryRunDefault || !!(callOptions && callOptions.dryRun === true)

  function requireWindows(what) {
    if (platform !== 'win32') throw new LauncherError(`${what}目前只支持 Windows`, 'ERR_UNSUPPORTED_PLATFORM')
  }

  async function launchExplorer(args) {
    try {
      // windowsHide must stay false for explorer.exe (GUI subsystem): Node's
      // windowsHide maps to SW_HIDE and would make the launched window invisible.
      // explorer never opens a console, so nothing flashes.
      await spawnDetachedHidden(spawnImpl, explorerPath, args, { env, windowsHide: false })
    } catch (error) {
      logger.warn('[launcher] explorer spawn failed:', error && error.message ? error.message : String(error))
      throw new LauncherError('系统启动器没有响应', 'ERR_SPAWN_FAILED', error)
    }
  }

  /**
   * Open a descriptor: `{ kind: 'appId', target: '<Get-StartApps AppID>' }`
   * or `{ kind: 'uri', target: 'ms-settings:' | 'https://…' }`.
   * Optional `id` / `name` are only echoed in the result.
   */
  async function openApp(descriptor, callOptions = {}) {
    requireWindows('打开应用')
    if (!isPlainObject(descriptor)) throw new LauncherError('应用描述无效', 'ERR_INVALID_DESCRIPTOR')
    const kind = descriptor.kind
    if (kind !== 'appId' && kind !== 'uri') {
      throw new LauncherError('不支持的应用描述类型', 'ERR_INVALID_DESCRIPTOR')
    }
    let target
    let arg
    if (kind === 'appId') {
      target = sanitizeTarget(descriptor.target, '应用 AppID ')
      arg = `shell:AppsFolder\\${target}`
    } else {
      target = normalizeAppUri(descriptor.target)
      arg = target
    }
    const file = explorerPath
    const args = [arg]
    const result = {
      ok: true,
      dryRun: isDry(callOptions),
      action: 'openApp',
      kind,
      id: typeof descriptor.id === 'string' ? descriptor.id : null,
      name: typeof descriptor.name === 'string' ? descriptor.name : null,
      target,
      command: { file, args },
    }
    if (result.dryRun) return result
    await launchExplorer(args)
    return result
  }

  /** Open an http(s) URL in the user's default browser. */
  async function openUri(url, callOptions = {}) {
    requireWindows('打开链接')
    const href = normalizeHttpUri(url)
    const file = explorerPath
    const args = [href]
    const result = {
      ok: true,
      dryRun: isDry(callOptions),
      action: 'openUri',
      kind: 'uri',
      target: href,
      command: { file, args },
    }
    if (result.dryRun) return result
    await launchExplorer(args)
    return result
  }

  /**
   * Ask Windows to close a whitelisted app gracefully. Returns
   * `{ ok, closed, processNames, … }`; never throws for "not running".
   * Rejects with ERR_CLOSE_NOT_ALLOWED for anything outside the whitelist.
   */
  async function closeApp(target, callOptions = {}) {
    requireWindows('关闭应用')
    const entry = findCloseEntry(target)
    if (!entry) {
      throw new LauncherError('为了安全，只允许关闭记事本、计算器、画图和任务管理器', 'ERR_CLOSE_NOT_ALLOWED')
    }
    // Canonical names from the whitelist only – never caller-supplied names.
    const processNames = [...entry.processNames]
    const base = {
      ok: true,
      dryRun: isDry(callOptions),
      action: 'closeApp',
      id: entry.id,
      name: entry.displayName,
      processNames,
    }
    if (base.dryRun) return { ...base, closed: false, attempted: [] }

    const attempted = []
    let timedOut = false
    for (const processName of processNames) {
      attempted.push(processName)
      try {
        await execFileAsync(taskkillPath, ['/IM', processName], {
          windowsHide: true,
          timeout: closeTimeoutMs,
          maxBuffer: 64 * 1024,
          encoding: 'utf8',
          env,
          shell: false,
        })
        logger.debug(`[launcher] closed ${entry.id} via ${processName}`)
        return { ...base, closed: true, processName, attempted }
      } catch (error) {
        const exitCode = error && error.code
        if (typeof exitCode === 'number') {
          // Non-zero exit: this image name was not running / could not be signalled.
          continue
        }
        if (error && error.killed === true) {
          // The graceful close is likely waiting on a save prompt. Stop trying
          // further image names so the router's 8s budget is respected.
          timedOut = true
          break
        }
        logger.warn('[launcher] taskkill failed to start:', exitCode || (error && error.message) || String(error))
        throw new LauncherError('关闭应用失败', 'ERR_CLOSE_FAILED', error)
      }
    }
    return { ...base, closed: false, attempted, reason: timedOut ? 'timeout' : 'not-running-or-denied' }
  }

  /**
   * Synchronous cache snapshot for skills: fresh `[{ name, appId }]`, or null
   * when a live discovery would be needed. Never performs I/O. In dry-run mode
   * it returns `[]` so callers fall back to static descriptors instead of
   * starting PowerShell.
   */
  function peekApps() {
    if (dryRunDefault) return []
    if (!cache) return null
    if (now() - cache.at >= cacheTtlMs) return null
    return cloneApps(cache.apps)
  }

  /**
   * Read the real Start-menu entries through `Get-StartApps`, cached and
   * single-flight. Returns `[{ name, appId }]`; throws ERR_DISCOVERY_FAILED when
   * PowerShell fails and no previous cache exists.
   *
   * In dry-run mode this is a pure no-op: no PowerShell, no cache mutation,
   * immediate `[]`. That keeps `createAutomation({ config: { dryRun: true } })`
   * truly free of OS discovery and makes curated static fallbacks instant.
   */
  async function discoverStartApps({ refresh = false } = {}) {
    if (dryRunDefault) return []
    requireWindows('读取开始菜单')
    const at = now()
    if (!refresh && cache && at - cache.at < cacheTtlMs) return cloneApps(cache.apps)
    if (!refresh && lastFailure && at - lastFailure.at < failureCooldownMs) {
      if (cache) return cloneApps(cache.apps)
      throw lastFailure.error
    }
    if (inflight) {
      const apps = await inflight
      return cloneApps(apps)
    }
    const task = (async () => {
      try {
        const output = await execFileAsync(powershellPath, [...PS_ARGS], {
          windowsHide: true,
          timeout: discoverTimeoutMs,
          maxBuffer,
          encoding: 'utf8',
          env,
          shell: false,
        })
        // Real execFile resolves { stdout, stderr }; injected fakes without
        // util.promisify.custom resolve the raw stdout string.
        const stdout = typeof output === 'string'
          ? output
          : (output && typeof output.stdout === 'string' ? output.stdout : '')
        const apps = parseStartAppsOutput(stdout)
        cache = { at: now(), apps }
        lastFailure = null
        logger.debug(`[launcher] Get-StartApps: ${apps.length} entries`)
        return apps
      } catch (error) {
        const wrapped = error instanceof LauncherError
          ? error
          : new LauncherError('读取开始菜单应用列表失败', 'ERR_DISCOVERY_FAILED', error)
        lastFailure = { at: now(), error: wrapped }
        if (cache) {
          logger.warn('[launcher] Get-StartApps failed, serving stale cache:', error && error.message ? error.message : String(error))
          return cache.apps
        }
        logger.warn('[launcher] Get-StartApps failed:', error && error.message ? error.message : String(error))
        throw wrapped
      } finally {
        if (inflight === task) inflight = null
      }
    })()
    inflight = task
    const apps = await task
    return cloneApps(apps)
  }

  /** Same data as discoverStartApps; named for `ctx.launcher.listApps()`. */
  async function listApps(options = {}) {
    return discoverStartApps(options)
  }

  function clearCache() {
    cache = null
    lastFailure = null
  }

  /** Optional warm-up so the first "打开微信" does not pay the cold cost. */
  async function warmup() {
    if (dryRunDefault) return { ok: true, count: 0, dryRun: true }
    try {
      const apps = await discoverStartApps()
      return { ok: true, count: apps.length }
    } catch (error) {
      return { ok: false, count: 0, code: (error && error.code) || 'ERR_DISCOVERY_FAILED' }
    }
  }

  return {
    dryRun: dryRunDefault,
    platform,
    openApp,
    openUri,
    closeApp,
    listApps,
    discoverStartApps,
    peekApps,
    clearCache,
    warmup,
  }
}

module.exports = {
  createLauncher,
  LauncherError,
  parseStartAppsOutput,
  normalizeHttpUri,
  normalizeAppUri,
  PS_GET_START_APPS,
}
