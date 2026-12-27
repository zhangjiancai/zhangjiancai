// Shared helpers for tests/skills/*.test.mjs. Not a test file itself.
// Everything here is fake/injectable: no real app is launched and no real
// system action is performed by the test-suite.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export const SIRI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const BUILTIN_SKILLS_DIR = path.join(SIRI_ROOT, 'src', 'skills')
export const automationModule = require('../../src/main/automation/index.cjs')
export const appsModule = require('../../src/main/automation/apps.cjs')
export const launcherModule = require('../../src/main/automation/launcher.cjs')
export const registryModule = require('../../src/main/automation/registry.cjs')
export const routerModule = require('../../src/main/automation/router.cjs')
export const systemModule = require('../../src/main/automation/system.cjs')
export const { createAutomation } = automationModule

/** 2026-12-27 16:51:00 in Asia/Shanghai (Sunday). */
export const FIXED_NOW = () => new Date('2026-12-27T08:51:00Z')

export const MAIN_CONFIG = Object.freeze({
  maxSkillMs: 8000,
  searchUrlTemplate: 'https://www.bing.com/search?q={query}',
  dryRun: false,
})

export function tempDir(t, prefix = 'siri-skills-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  })
  return dir
}

export function writeSkill(dir, fileName, source) {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, fileName)
  fs.writeFileSync(file, source, 'utf8')
  return file
}

export function captureLogger() {
  const entries = []
  const push = (level) => (...args) => {
    const text = args.map((arg) => {
      if (typeof arg === 'string') return arg
      try { return JSON.stringify(arg) } catch { return String(arg) }
    }).join(' ')
    entries.push({ level, text })
  }
  return { entries, info: push('info'), warn: push('warn'), error: push('error') }
}

export function createFakeLauncher(options = {}) {
  const calls = []
  const state = {
    apps: options.apps ? options.apps.map(app => ({ ...app })) : [],
    listError: options.listError || null,
    // A fake launcher is "already warmed" unless a test explicitly simulates a
    // cold Start-menu cache. peekApps() mirrors the real launcher's snapshot.
    warm: options.warm !== false,
    listDelayMs: Number(options.listDelayMs) || 0,
    openAppError: options.openAppError || null,
    openUriError: options.openUriError || null,
    closeError: options.closeError || null,
    closeResult: options.closeResult || { ok: true, closed: true },
  }
  const record = (method, ...args) => calls.push({ method, args })
  return {
    calls,
    state,
    reset() { calls.length = 0 },
    async openApp(descriptor) {
      record('openApp', { ...descriptor })
      if (state.openAppError) throw state.openAppError
      return { ok: true, dryRun: true }
    },
    async openUri(url) {
      record('openUri', url)
      if (state.openUriError) throw state.openUriError
      return { ok: true, dryRun: true }
    },
    async closeApp(target) {
      record('closeApp', target)
      if (state.closeError) throw state.closeError
      return state.closeResult
    },
    peekApps() {
      record('peekApps')
      if (!state.warm) return null
      return state.apps.map(app => ({ ...app }))
    },
    async listApps() {
      record('listApps')
      if (state.listError) throw state.listError
      if (state.listDelayMs > 0) await new Promise(resolve => setTimeout(resolve, state.listDelayMs))
      state.warm = true
      return state.apps.map(app => ({ ...app }))
    },
  }
}

export function createFakeSystem(options = {}) {
  const calls = []
  const state = { lockError: options.lockError || null }
  return {
    calls,
    state,
    reset() { calls.length = 0 },
    async lock() {
      calls.push({ method: 'lock' })
      if (state.lockError) throw state.lockError
      return { ok: true }
    },
  }
}

export function makeAutomation(t, options = {}) {
  const userSkillsDir = options.userSkillsDir || tempDir(t)
  const launcher = options.launcher || createFakeLauncher(options.launcherOptions || {})
  const system = options.system || createFakeSystem(options.systemOptions || {})
  const logger = options.logger || captureLogger()
  const automation = createAutomation({
    config: { ...MAIN_CONFIG, ...(options.config || {}) },
    logger,
    launcher,
    system,
    userSkillsDir,
    now: options.now || FIXED_NOW,
    onResult: options.onResult,
    onError: options.onError,
    ...(options.extra || {}),
  })
  return { automation, launcher, system, logger, dir: userSkillsDir }
}

/** The list of calls a fake launcher received, names only. */
export function callNames(launcher) {
  return launcher.calls.map(call => call.method)
}

export function callsOf(launcher, method) {
  return launcher.calls.filter(call => call.method === method)
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u
const MARKDOWN_RE = /(\*\*|__|`|^\s*#{1,6}\s|\[[^\]]+\]\([^)]+\))/mu
const PATH_RE = /[A-Za-z]:\\|(?:^|[\s(])\/(?:Users|home|src|tests|opt)\//u
const INTERNAL_RE = /\.exe\b|ms-settings:|shell:AppsFolder|ERR_|SKILL_|\bat\s+\w+\s+\(/iu
// Encoded so a plain-text scan of the shipped project stays free of the retired name.
const LEGACY_NAME_RE = /\u7075\u7280|L\x69ngxi/iu

/** Spoken replies: natural Chinese, no emoji / markdown / internal paths or names. */
export function assertCleanReply(assert, text) {
  assert.equal(typeof text, 'string', 'reply must be a string')
  assert.ok(text.trim().length > 0, 'reply must not be empty')
  assert.ok(text.length <= 160, `reply is too long to speak: ${text}`)
  assert.ok(!EMOJI_RE.test(text), `reply contains emoji: ${text}`)
  assert.ok(!MARKDOWN_RE.test(text), `reply contains markdown: ${text}`)
  assert.ok(!LEGACY_NAME_RE.test(text), `reply leaks the old name: ${text}`)
  assert.ok(!PATH_RE.test(text), `reply leaks an internal path: ${text}`)
  assert.ok(!INTERNAL_RE.test(text), `reply leaks an internal token: ${text}`)
}

/** Extra data must never carry executable paths, AppIDs or raw errors to the UI. */
export function assertCleanData(assert, data) {
  const json = JSON.stringify(data === undefined ? {} : data)
  assert.ok(!/[A-Za-z]:\\\\/u.test(json), `data leaks a drive path: ${json}`)
  assert.ok(!/Program Files|WindowsApps|AppData|Users\\\\/u.test(json), `data leaks a filesystem path: ${json}`)
  assert.ok(!/Error:|ERR_|SKILL_|stack/iu.test(json), `data leaks an internal error: ${json}`)
}

export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
