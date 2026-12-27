'use strict'

/**
 * system.skill.cjs — lock the workstation through the injected
 * `ctx.system.lock()`. Shutdown, restart, sleep, sign-out and any destructive
 * system action are intentionally not implemented anywhere in this layer.
 */

const { commandCandidates } = require('./lib/text.cjs')

const LOCK_RE = /^(?:锁屏|锁一下屏|锁一下电脑|锁电脑|锁定电脑|锁定屏幕|锁定计算机|锁上电脑|锁上屏幕|把电脑锁上|把屏幕锁上|把电脑锁了|把屏幕锁了)(?:一下|吧|了)?$/u

function match(rawText) {
  for (const text of commandCandidates(rawText)) {
    if (text && LOCK_RE.test(text)) return { action: 'lock' }
  }
  return null
}

async function execute(ctx) {
  const system = ctx.system
  if (!system || typeof system.lock !== 'function') {
    return {
      answer: '我没能锁上屏幕，你可以按 Windows 加 L 手动锁屏。',
      data: { action: 'lock', ok: false, reason: 'unavailable' },
    }
  }
  try {
    await system.lock()
  } catch (error) {
    try {
      if (ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn(`[system.skill] lock failed: ${error && (error.code || error.message) ? `${error.code ? `[${error.code}] ` : ''}${error.message || ''}` : String(error)}`)
      }
    } catch { /* ignore */ }
    return {
      answer: '我没能锁上屏幕，你可以按 Windows 加 L 手动锁屏。',
      data: { action: 'lock', ok: false, reason: 'lock-failed' },
    }
  }
  return { answer: '好的，正在锁屏。', data: { action: 'lock', ok: true } }
}

module.exports = {
  id: 'system',
  name: '锁屏',
  priority: 100,
  description: '锁屏或锁定电脑；不包含关机、重启等危险操作。',
  match,
  execute,
}
