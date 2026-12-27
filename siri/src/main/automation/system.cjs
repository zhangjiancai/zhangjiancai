'use strict'

const { spawn: defaultSpawn } = require('node:child_process')
const { normalizeLogger } = require('./util.cjs')
const { spawnDetachedHidden } = require('./proc.cjs')

class SystemError extends Error {
  constructor(message, code, cause) {
    super(message)
    this.name = 'SystemError'
    this.code = code
    if (cause) this.cause = cause
  }
}

function windowsSystemExe(env, relative) {
  const root = String((env && (env.SystemRoot || env.windir || env.WINDIR)) || 'C:\\Windows').replace(/[\\/]+$/u, '')
  return `${root}\\${relative}`
}

/**
 * OS-level actions exposed to skills as `ctx.system`.
 *
 * Only `lock()` exists on purpose: shutdown, restart, sleep and sign-out are
 * intentionally NOT implemented anywhere in the automation layer.
 */
function createSystem(options = {}) {
  const platform = options.platform || process.platform
  const env = options.env || process.env
  const dryRun = options.dryRun === true
  const spawnImpl = options.spawn || defaultSpawn
  const logger = normalizeLogger(options.logger)
  const rundllPath = options.rundllPath || windowsSystemExe(env, 'System32\\rundll32.exe')
  const args = ['user32.dll,LockWorkStation']

  async function lock() {
    if (platform !== 'win32') {
      throw new SystemError('锁屏目前只支持 Windows', 'ERR_UNSUPPORTED_PLATFORM')
    }
    const command = { file: rundllPath, args: [...args] }
    if (dryRun) return { ok: true, dryRun: true, action: 'lock', command }
    try {
      await spawnDetachedHidden(spawnImpl, rundllPath, [...args], { env })
    } catch (error) {
      logger.warn('[system] lock failed:', error && error.message ? error.message : String(error))
      throw new SystemError('锁屏失败', 'ERR_LOCK_FAILED', error)
    }
    return { ok: true, dryRun: false, action: 'lock', command }
  }

  return { lock, dryRun, platform }
}

module.exports = { createSystem, SystemError }
