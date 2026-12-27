'use strict'

/**
 * Siri 2.0 automation layer — public entry point.
 *
 *   const { createAutomation } = require('./automation')
 *   const automation = createAutomation({
 *     config: config.automation,       // { maxSkillMs, searchUrlTemplate, dryRun, homeUrl? }
 *     logger: logSkills,               // function or { info, warn, error }
 *     launcher,                        // optional: inject a fake in tests
 *     system,                          // optional: inject a fake in tests
 *     userSkillsDir,                   // e.g. %APPDATA%\Siri\skills
 *   })
 *   const result = await automation.handle(text, { source: 'desktop' })
 *   if (result.handled) show(result.answer) else askDsh(text)
 *
 * `result` is `{ handled: true, answer, speak?, skillId, data?, ms }` for a
 * local reply, or `{ handled: false, ms }` when the main process should fall
 * back to DSH. See docs/SKILLS.md for the full skill authoring contract.
 */

const os = require('node:os')
const path = require('node:path')
const { SkillRegistry } = require('./registry.cjs')
const { IntentRouter, DEFAULT_TIMEOUT_MS } = require('./router.cjs')
const { createLauncher, LauncherError } = require('./launcher.cjs')
const { createSystem, SystemError } = require('./system.cjs')
const { normalizeLogger } = require('./util.cjs')
const apps = require('./apps.cjs')

const BUILTIN_SKILLS_DIR = path.resolve(__dirname, '..', '..', 'skills')

const DEFAULT_CONFIG = Object.freeze({
  maxSkillMs: DEFAULT_TIMEOUT_MS,
  searchUrlTemplate: apps.DEFAULT_SEARCH_URL_TEMPLATE,
  homeUrl: apps.DEFAULT_HOME_URL,
  dryRun: false,
})

function defaultUserSkillsDir(env = process.env) {
  if (env && env.SIRI_STATE_DIR) return path.join(path.resolve(env.SIRI_STATE_DIR), 'skills')
  if (env && env.APPDATA) return path.join(env.APPDATA, 'Siri', 'skills')
  return path.join(os.homedir(), '.siri', 'skills')
}

function makeNow(input) {
  if (typeof input === 'function') {
    return () => {
      const value = input()
      const date = value instanceof Date ? value : new Date(value === undefined ? Date.now() : value)
      return Number.isNaN(date.getTime()) ? new Date() : date
    }
  }
  if (input instanceof Date || typeof input === 'number' || typeof input === 'string') {
    const fixed = new Date(input)
    if (!Number.isNaN(fixed.getTime())) return () => new Date(fixed.getTime())
  }
  return () => new Date()
}

function resolveTimeout(options, config) {
  const raw = options.timeoutMs !== undefined ? options.timeoutMs : (config.maxSkillMs !== undefined ? config.maxSkillMs : config.timeoutMs)
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS
  return Math.min(Math.max(1, Math.round(n)), 60000)
}

function createAutomation(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const config = {
    ...DEFAULT_CONFIG,
    ...(opts.config && typeof opts.config === 'object' && !Array.isArray(opts.config) ? opts.config : {}),
  }
  for (const key of ['searchUrlTemplate', 'homeUrl', 'maxSkillMs', 'dryRun']) {
    if (config[key] === undefined) config[key] = DEFAULT_CONFIG[key]
  }
  const logger = normalizeLogger(opts.logger)
  const env = opts.env || process.env
  const dryRun = opts.dryRun === true || config.dryRun === true

  const launcher = opts.launcher || createLauncher({ dryRun, logger, env })
  const system = opts.system || createSystem({
    dryRun: dryRun || (launcher && launcher.dryRun === true),
    logger,
    env,
  })
  const builtinDir = opts.builtinDir ? path.resolve(opts.builtinDir) : BUILTIN_SKILLS_DIR
  const userSkillsDir = opts.userSkillsDir ? path.resolve(opts.userSkillsDir) : defaultUserSkillsDir(env)
  const registry = new SkillRegistry({ builtinDir, userSkillsDir, logger })
  const timeoutMs = resolveTimeout(opts, config)
  const router = new IntentRouter({
    registry,
    timeoutMs,
    logger,
    onResult: opts.onResult,
    onError: opts.onError,
  })

  const now = makeNow(opts.now)
  const baseCtx = Object.freeze({
    config,
    logger,
    launcher,
    system,
    env,
    now,
  })

  // Warm the Start-menu cache when the real launcher is created for the app, so
  // the first "打开微信" is instant. Tests (injected launcher) and dry runs
  // never spawn anything unless warmup: true is passed explicitly.
  const autoWarm = opts.warmup === true || (opts.warmup !== false && opts.launcher == null && config.warmApps !== false && !dryRun)
  if (autoWarm && typeof launcher.warmup === 'function') {
    const timer = setTimeout(() => {
      try {
        const pending = launcher.warmup()
        if (pending && typeof pending.catch === 'function') pending.catch(() => {})
      } catch { /* warming is best-effort */ }
    }, 600)
    if (typeof timer.unref === 'function') timer.unref()
  }

  async function handle(text, extraCtx = {}) {
    const extra = extraCtx && typeof extraCtx === 'object' && !Array.isArray(extraCtx) ? extraCtx : {}
    const ctx = { ...baseCtx, ...extra }
    if (extra.config && typeof extra.config === 'object' && !Array.isArray(extra.config)) {
      ctx.config = { ...config, ...extra.config }
    }
    if (!ctx.launcher) ctx.launcher = launcher
    if (!ctx.system) ctx.system = system
    if (!ctx.logger) ctx.logger = logger
    if (!ctx.env) ctx.env = env
    if (typeof ctx.now !== 'function') {
      // Allow handle(text, { now: fixedDate }) as a convenient override.
      ctx.now = makeNow(ctx.now)
    }
    return router.handle(text, ctx)
  }

  function reload() {
    return registry.reload()
  }

  async function warmup() {
    if (launcher && typeof launcher.warmup === 'function') return launcher.warmup()
    return { ok: false, count: 0, code: 'ERR_NO_WARMUP' }
  }

  return { registry, router, handle, reload, warmup, config, launcher, system }
}

module.exports = {
  createAutomation,
  create: createAutomation,
  SkillRegistry,
  IntentRouter,
  createLauncher,
  createSystem,
  LauncherError,
  SystemError,
  DEFAULT_CONFIG,
  BUILTIN_SKILLS_DIR,
  DEFAULT_TIMEOUT_MS,
  defaultUserSkillsDir,
  apps,
}
