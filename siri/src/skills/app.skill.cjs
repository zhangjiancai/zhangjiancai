'use strict'

/**
 * app.skill.cjs — open apps ("打开微信", "开一下设置") and safely close the
 * four whitelisted apps. Curated Chinese aliases come from
 * `src/main/automation/apps.cjs`; Start-menu entries are discovered live via
 * `ctx.launcher.listApps()` (Get-StartApps) and fuzzy-matched after dangerous
 * entries (uninstallers, reset tools, diagnostics…) are filtered out.
 */

const { commandCandidates, stripTrailingParticles, stripAppSuffix, normalizeKey } = require('./lib/text.cjs')
const {
  DEFAULT_HOME_URL,
  findLaunchEntry,
  findCloseEntry,
  matchStartApp,
  matchStartAppHints,
  cleanDisplayName,
} = require('../main/automation/apps.cjs')

const OPEN_RE = /^(?:打开|启动|运行|开启|开一下)(?:一下|下)?\s*(.*)$/u
const BARE_OPEN_RE = /^开(?:一下|下)?\s*(.+)$/u
const CLOSE_RE = /^(?:关闭|关掉|关一下|关了|退出|结束)\s*(.*)$/u
const BARE_CLOSE_RE = /^关(?:一下|下)?\s*(.+)$/u
const BA_CLOSE_RE = /^把\s*(.+?)\s*(?:给)?\s*(?:关掉|关了|关闭|退出|关一下|关掉吧|关了吧|关)\s*$/u

const QUESTION_RE = /[?？]|为什么|为啥|怎么|如何|怎样|咋|是不是|能不能|可不可以|有没有|是什么|什么意思|什么东西|有什么用|有啥用|干嘛|干什么|怎么回事|怎么办|哪(?:个|些|里|儿|种|边)|多少|几点|吗$|呢$|么$/u
// Targets that read like a knowledge question or explanation, not a command:
// "打开记事本有什么用", "打开任务管理器的方法", "打开记事本就是这样".
const NON_COMMAND_TARGET_RE = /(?:的)?(?:方法|步骤|教程|用法|技巧|区别|原因|原理)|就是这样|那样|就可以|就行|即可/u
const GENERIC_APP_TARGETS = new Set(['应用', '软件', '程序', 'app', '应用程序', '客户端', '一个应用', '一个软件', '某个应用'])
const DEVICE_PREFIX_RE = /^(?:我(?:的)?)?(?:这台)?电脑(?:上|里|中)(?:的)?\s*/u
const DEMONSTRATIVE_RE = /^(?:那个|这个)\s*/u

function cleanupTarget(raw) {
  let text = String(raw ?? '').trim()
  text = text.replace(/^[“”"'‘’「」『』《》]+|[“”"'‘’「」『』《》]+$/gu, '').trim()
  text = text.replace(/^(?:一下|下)\s*/u, '').trim()
  return text.replace(/\s+/gu, ' ').trim()
}

function stripDevicePrefix(value) {
  return String(value ?? '').trim().replace(DEVICE_PREFIX_RE, '').trim()
}

function stripDemonstrative(value) {
  return String(value ?? '').trim().replace(DEMONSTRATIVE_RE, '').trim()
}

/**
 * Lookup variants for aliases/suffixes/device phrases:
 * "微信吧" -> "微信"; "微信应用" -> "微信";
 * "电脑上的记事本吧" -> "记事本"; "电脑上的那个计算器" -> "计算器".
 */
function candidateTargets(raw) {
  const base = cleanupTarget(raw)
  const list = []
  const add = (value) => {
    const key = String(value ?? '').trim()
    if (key && !list.includes(key)) list.push(key)
  }
  const expand = (value) => {
    const original = String(value ?? '').trim()
    if (!original) return
    const noLeadingAppWord = original.replace(/^(?:应用程序|应用软件|应用|软件|程序)\s*/u, '').trim() || original
    add(original)
    add(noLeadingAppWord)
    add(stripAppSuffix(original))
    add(stripTrailingParticles(original))
    add(stripTrailingParticles(stripAppSuffix(original)))
    add(stripAppSuffix(stripTrailingParticles(original)))
    add(stripTrailingParticles(noLeadingAppWord))
    add(stripAppSuffix(noLeadingAppWord))
  }
  expand(base)
  // "打开电脑上的记事本吧" / "把电脑上的那个记事本关掉".
  const withoutDevice = stripDemonstrative(stripDevicePrefix(base))
  if (withoutDevice && withoutDevice !== base) expand(withoutDevice)
  const withoutDemonstrative = stripDemonstrative(base)
  if (withoutDemonstrative && withoutDemonstrative !== base) expand(withoutDemonstrative)
  return list
}

function looksLikeQuestion(target) {
  const value = String(target ?? '').trim()
  if (!value) return false
  if (value.length > 48) return true
  return QUESTION_RE.test(value) || NON_COMMAND_TARGET_RE.test(value)
}

function isGenericAppTarget(target) {
  return GENERIC_APP_TARGETS.has(normalizeKey(stripTrailingParticles(target)))
}

function warn(ctx, message, error) {
  try {
    const detail = error && (error.code || error.message) ? `${error.code ? `[${error.code}] ` : ''}${error.message || ''}` : ''
    if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(`[app.skill] ${message}${detail ? `: ${detail}` : ''}`)
  } catch { /* logging is best effort */ }
}

function matchCommand(text) {
  let m = text.match(BA_CLOSE_RE)
  if (m) {
    const target = cleanupTarget(m[1])
    if (!target || looksLikeQuestion(target)) return null
    return { action: 'close', target }
  }

  m = text.match(OPEN_RE)
  if (m) {
    const target = cleanupTarget(m[1])
    if (!target) return { action: 'open', target: '' }
    if (looksLikeQuestion(target)) return null
    return { action: 'open', target }
  }

  m = text.match(CLOSE_RE)
  if (m) {
    const target = cleanupTarget(m[1])
    if (!target) {
      if (/^(?:退出|结束)$/u.test(text)) return null
      return { action: 'close', target: '' }
    }
    if (looksLikeQuestion(target)) return null
    return { action: 'close', target }
  }

  m = text.match(BARE_OPEN_RE)
  if (m) {
    const target = cleanupTarget(m[1])
    if (!target || looksLikeQuestion(target)) return null
    if (candidateTargets(target).some(key => findLaunchEntry(key))) return { action: 'open', target }
    return null
  }

  m = text.match(BARE_CLOSE_RE)
  if (m) {
    const target = cleanupTarget(m[1])
    if (!target || looksLikeQuestion(target)) return null
    const known = candidateTargets(target).some(key => findCloseEntry(key) || findLaunchEntry(key))
    if (known) return { action: 'close', target }
    return null
  }

  return null
}

function match(rawText) {
  // Noisy transcripts: try the cleaned whole sentence first, then later
  // sentences / comma-separated clauses ("日本。打开记事本。").
  for (const text of commandCandidates(rawText)) {
    const matched = matchCommand(text)
    if (matched) return matched
  }
  return null
}

function pickHomeUrl(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text) {
    try {
      const url = new URL(text)
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
    } catch { /* fall through */ }
  }
  return DEFAULT_HOME_URL
}

// Explicit DSH deferral: the local fast path recognized an OPEN request but
// cannot finish it reliably. The router turns this into
// { handled:false, fallbackToDsh:true, skillId, reason, ms }, so main's
// existing `handled && answer` check falls through to the DSH desktop agent.
function deferToDsh(reason) {
  return { handled: false, fallbackToDsh: true, reason }
}

function openFailure() {
  return deferToDsh('launch-failed')
}

async function openViaDescriptor(ctx, entry, target, displayName) {
  let result
  try {
    result = await ctx.launcher.openApp({ id: entry.id, name: entry.name, kind: entry.kind, target })
  } catch (error) {
    warn(ctx, `openApp(${entry.id}) failed`, error)
    return openFailure()
  }
  if (result && result.ok === false) {
    warn(ctx, `openApp(${entry.id}) returned not-ok`)
    return openFailure()
  }
  return { answer: `好的，正在打开${displayName}。`, data: { action: 'open', target: displayName, ok: true } }
}

// Start-menu discovery is OPTIONAL work for a command: never let it eat the
// router's whole budget. Cap at 4.5s and keep 1.5s in reserve, so the default
// 8s budget waits at most 4.5s and a 3s budget at most 1.5s. Curated apps with
// a verified static descriptor never wait at all.
const MAX_DISCOVERY_WAIT_MS = 4500
const DISCOVERY_BUDGET_RESERVE_MS = 1500

function discoveryBudget(ctx) {
  const timeoutMs = Number(ctx && ctx.timeoutMs)
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return MAX_DISCOVERY_WAIT_MS
  return Math.max(0, Math.min(MAX_DISCOVERY_WAIT_MS, Math.round(timeoutMs - DISCOVERY_BUDGET_RESERVE_MS)))
}

/** Start discovery in the background, always observing a late rejection. */
function kickDiscovery(ctx, launcher) {
  let pending
  try {
    pending = Promise.resolve().then(() => launcher.listApps())
  } catch (error) {
    warn(ctx, 'listApps failed', error)
    return Promise.resolve([])
  }
  pending.catch((error) => warn(ctx, 'listApps failed', error))
  return pending
}

/**
 * Await Start-menu discovery only within the skill budget. A late result still
 * fills the launcher cache for the next attempt; a timeout is answered with a
 * gentle "still reading" reply instead of letting the router time out.
 */
async function readAppsWithinBudget(ctx, launcher) {
  const pending = kickDiscovery(ctx, launcher)
  const budget = discoveryBudget(ctx)
  if (budget <= 0) return { status: 'timeout' }
  let timer = null
  try {
    return await Promise.race([
      pending.then(
        (apps) => ({ status: 'ok', apps: Array.isArray(apps) ? apps : [] }),
        (error) => ({ status: 'error', error }),
      ),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'timeout' }), budget) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function executeOpen(ctx, rawTarget) {
  const launcher = ctx.launcher
  const raw = cleanupTarget(rawTarget)
  const keys = candidateTargets(raw)
  if (!raw || keys.some(key => isGenericAppTarget(key))) {
    return { answer: '你想打开哪个应用？', data: { action: 'open', ok: false, reason: 'missing-target' } }
  }

  let entry = null
  for (const key of keys) {
    entry = findLaunchEntry(key)
    if (entry) break
  }

  if (entry) {
    if (entry.kind === 'browser') {
      const home = pickHomeUrl(ctx.config && ctx.config.homeUrl)
      let opened
      try {
        opened = await launcher.openUri(home)
      } catch (error) {
        warn(ctx, 'openUri(home) failed', error)
        return deferToDsh('launch-failed')
      }
      if (opened && opened.ok === false) return deferToDsh('launch-failed')
      return { answer: '好的，正在打开浏览器。', data: { action: 'open', target: '浏览器', ok: true } }
    }

    const hasHints = (Array.isArray(entry.startAppNames) && entry.startAppNames.length > 0)
      || (Array.isArray(entry.startAppIdHints) && entry.startAppIdHints.length > 0)
    const staticFallback = !!(entry.kind && entry.target)
    let discovered = null
    let discoveryOutcome = null

    if (hasHints) {
      const hints = { names: entry.startAppNames, idHints: entry.startAppIdHints }
      let cacheChecked = false
      let cached = null
      if (typeof launcher.peekApps === 'function') {
        cacheChecked = true
        try { cached = launcher.peekApps() } catch (error) {
          warn(ctx, 'peekApps failed', error)
          cached = null
        }
        if (Array.isArray(cached)) discovered = matchStartAppHints(cached, hints)
      }

      if (cacheChecked) {
        // null means "no fresh cache": the real launcher would have to start
        // PowerShell. With a verified static descriptor we launch immediately
        // and only warm the cache in the background.
        if (cached === null) {
          if (staticFallback) {
            kickDiscovery(ctx, launcher)
          } else {
            discoveryOutcome = await readAppsWithinBudget(ctx, launcher)
            if (discoveryOutcome.status === 'ok') discovered = matchStartAppHints(discoveryOutcome.apps, hints)
          }
        }
        // [] (dry-run or an empty menu) or a snapshot without a match: do not
        // wait. Static fallback below still works.
      } else {
        // Injected launchers that only implement the minimum listApps contract.
        discoveryOutcome = await readAppsWithinBudget(ctx, launcher)
        if (discoveryOutcome.status === 'ok') discovered = matchStartAppHints(discoveryOutcome.apps, hints)
      }
    }

    // Static/verified descriptor (with discovered AppID when the cache was warm).
    if (staticFallback) {
      const target = discovered && discovered.appId ? discovered.appId : entry.target
      return openViaDescriptor(ctx, entry, target, entry.name)
    }

    // Discovery-only entries (taskmgr, wechat): no portable static AppID.
    if (discovered) {
      let opened
      try {
        opened = await launcher.openApp({ id: entry.id, name: entry.name, kind: 'appId', target: discovered.appId })
      } catch (error) {
        warn(ctx, `openApp(${entry.id}) failed`, error)
        return openFailure()
      }
      if (opened && opened.ok === false) return openFailure()
      return { answer: `好的，正在打开${entry.name}。`, data: { action: 'open', target: entry.name, ok: true } }
    }
    // Uncertain cases defer to DSH instead of ending with a local "not found".
    if (discoveryOutcome && discoveryOutcome.status === 'timeout') return deferToDsh('discovery-pending')
    if (discoveryOutcome && discoveryOutcome.status === 'error') return deferToDsh('discovery-failed')
    return deferToDsh('app-not-found')
  }

  // Generic app name: consult the live Start-menu list within the budget.
  const outcome = await readAppsWithinBudget(ctx, launcher)
  if (outcome.status === 'error') {
    warn(ctx, 'listApps failed', outcome.error)
    return deferToDsh('discovery-failed')
  }
  if (outcome.status === 'timeout') return deferToDsh('discovery-pending')
  const apps = outcome.apps

  let found = matchStartApp(apps, raw)
  if (found.status === 'none') {
    for (const alt of keys.slice(1)) {
      const attempt = matchStartApp(apps, alt)
      if (attempt.status !== 'none') { found = attempt; break }
    }
  }

  if (found.status === 'match') {
    const display = cleanDisplayName(found.app.name) || raw
    let opened
    try {
      opened = await launcher.openApp({ id: 'startapp', name: display, kind: 'appId', target: found.app.appId })
    } catch (error) {
      warn(ctx, 'openApp(startapp) failed', error)
      return openFailure()
    }
    if (opened && opened.ok === false) return openFailure()
    return { answer: `好的，正在打开${display}。`, data: { action: 'open', target: display, ok: true } }
  }

  // Ambiguity / no match: leave it to the DSH desktop agent, which can clarify
  // or find the program with real tools; the local fast path must not end the
  // conversation with "没找到 / 办不成".
  if (found.status === 'ambiguous') return deferToDsh('app-ambiguous')
  return deferToDsh('app-not-found')
}

async function executeClose(ctx, rawTarget) {
  const raw = cleanupTarget(rawTarget)
  let entry = null
  if (raw) {
    for (const key of candidateTargets(raw)) {
      entry = findCloseEntry(key)
      if (entry) break
    }
  }
  if (!entry) {
    const answer = raw
      ? '为了安全，我只会关闭记事本、计算器、画图和任务管理器。其他应用请你手动关一下。'
      : '你想关闭哪个应用？为了安全，我只会关闭记事本、计算器、画图和任务管理器。'
    return {
      answer,
      data: { action: 'close', target: raw || null, ok: false, reason: raw ? 'not-allowed' : 'missing-target' },
    }
  }

  let result
  try {
    result = await ctx.launcher.closeApp(entry.id)
  } catch (error) {
    warn(ctx, `closeApp(${entry.id}) failed`, error)
    return {
      answer: `我没能关掉${entry.displayName}，你可以手动关一下。`,
      data: { action: 'close', target: entry.id, ok: false, reason: 'close-failed' },
    }
  }

  if (result && result.closed === true) {
    return {
      answer: `好的，已经帮你关掉${entry.displayName}了。`,
      data: { action: 'close', target: entry.id, ok: true },
    }
  }
  return {
    answer: `${entry.displayName}现在好像没有打开，或者我没能关掉它。`,
    data: { action: 'close', target: entry.id, ok: false, reason: 'not-closed' },
  }
}

async function execute(ctx) {
  const matchResult = ctx.match || {}
  if (matchResult.action === 'open') return executeOpen(ctx, matchResult.target)
  if (matchResult.action === 'close') return executeClose(ctx, matchResult.target)
  return { handled: false }
}

module.exports = {
  id: 'app',
  name: '应用启动与关闭',
  priority: 60,
  description: '按中文别名或开始菜单名称打开应用，并安全关闭白名单内的四个应用。',
  match,
  execute,
}
