'use strict'

const { normalizeLogger, isPlainObject } = require('./util.cjs')

const DEFAULT_TIMEOUT_MS = 8000
const HARD_MAX_TIMEOUT_MS = 60000
/** Spoken apology when a matching skill failed at the router level. */
const FALLBACK_ANSWER = '抱歉，这件事我刚才没办成。你可以再说一遍，或者稍后手动试一下。'

function sanitizeTimeout(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(Math.max(1, Math.round(n)), HARD_MAX_TIMEOUT_MS)
}

function errorMessage(error, limit = 300) {
  let message
  if (error && typeof error.message === 'string') message = error.message
  else message = String(error === undefined ? 'unknown error' : error)
  message = message.replace(/\s+/gu, ' ').trim()
  return message.length > limit ? `${message.slice(0, limit)}…` : message
}

function errorCode(error) {
  if (error && (typeof error.code === 'string' || typeof error.code === 'number')) return String(error.code)
  return ''
}

function invalidResult(code, message) {
  const error = new Error(message)
  error.code = code
  error.phase = 'result'
  return error
}

/**
 * Siri intent router.
 *
 * For each `handle(text, ctx)` call:
 *   1. ask every skill (in registry order) `match(text, ctx)` synchronously;
 *   2. for each matching skill, call `execute(execCtx)` with the skill's own
 *      timeout (default `timeoutMs`, 8000 ms);
 *   3. return the first valid `{ answer }` result;
 *   4. if a matched skill throws, times out or returns an invalid result, log
 *      it and try the next matching skill;
 *   5. if every matching skill failed, return a spoken apology with
 *      `handled: true` (the request was recognized; falling back to DSH would
 *      answer a command as if it were a question);
 *   6. if nothing matched (or every skill abstained with `{handled:false}`),
 *      return `{ handled:false, ms }` so the main process falls back to DSH.
 *
 * Skills can opt out of handling by returning `{ handled: false }` from execute.
 * `onResult` is called for every outcome (including no-match); `onError` gets
 * `{ phase, skillId, code, message, ms }` for every isolated failure.
 */
class IntentRouter {
  constructor({ registry, timeoutMs = DEFAULT_TIMEOUT_MS, logger, onResult, onError } = {}) {
    if (!registry || typeof registry.list !== 'function') {
      throw new TypeError('IntentRouter requires a SkillRegistry')
    }
    this.registry = registry
    this.timeoutMs = sanitizeTimeout(timeoutMs, DEFAULT_TIMEOUT_MS)
    this.logger = normalizeLogger(logger)
    this.onResult = typeof onResult === 'function' ? onResult : null
    this.onError = typeof onError === 'function' ? onError : null
  }

  _timeoutFor(skill) {
    if (skill && typeof skill.timeoutMs === 'number' && Number.isFinite(skill.timeoutMs) && skill.timeoutMs > 0) {
      return Math.min(Math.max(1, Math.round(skill.timeoutMs)), HARD_MAX_TIMEOUT_MS)
    }
    return this.timeoutMs
  }

  _reportError(info) {
    try {
      this.logger.warn(`[router] ${info.phase} failed for ${info.skillId}: ${info.code || 'ERROR'} ${info.message}`)
    } catch { /* ignore */ }
    if (this.onError) {
      try { this.onError(info) } catch (error) {
        try { this.logger.warn('[router] onError callback failed:', errorMessage(error)) } catch { /* ignore */ }
      }
    }
  }

  _finish(result) {
    if (this.onResult) {
      try { this.onResult(result) } catch (error) {
        try { this.logger.warn('[router] onResult callback failed:', errorMessage(error)) } catch { /* ignore */ }
      }
    }
    return result
  }

  _runWithTimeout(skill, ctx, timeoutMs) {
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      const settle = (fn, value) => {
        if (settled) return
        settled = true
        if (timer) { clearTimeout(timer); timer = null }
        fn(value)
      }
      timer = setTimeout(() => {
        const error = new Error(`skill "${skill.id}" timed out after ${timeoutMs}ms`)
        error.code = 'SKILL_TIMEOUT'
        error.phase = 'timeout'
        settle(reject, error)
      }, timeoutMs)
      let execution
      try {
        // Promise.resolve().then(...) turns a synchronous throw into a rejection
        // and lets us clear the timer in one place.
        execution = Promise.resolve().then(() => skill.execute(ctx))
      } catch (error) {
        settle(reject, error)
        return
      }
      // Both handlers stay attached after a timeout, so a late rejection from
      // the abandoned execution is observed (never an unhandledRejection).
      execution.then(value => settle(resolve, value), error => settle(reject, error))
    })
  }

  async handle(text, ctx = {}) {
    const started = Date.now()
    const elapsed = () => Math.max(0, Date.now() - started)
    const input = (typeof text === 'string' ? text : String(text ?? '')).trim()
    const baseCtx = isPlainObject(ctx) ? ctx : {}
    if (!input) return this._finish({ handled: false, ms: elapsed() })

    const candidates = []
    for (const skill of this.registry.list()) {
      let matched
      try {
        matched = skill.match(input, baseCtx)
      } catch (error) {
        this._reportError({
          phase: 'match',
          skillId: skill.id,
          code: errorCode(error) || 'MATCH_FAILED',
          message: errorMessage(error),
          ms: elapsed(),
        })
        continue
      }
      if (matched) candidates.push({ skill, match: matched })
    }

    let failure = null
    for (const { skill, match } of candidates) {
      const attemptStarted = Date.now()
      const timeoutMs = this._timeoutFor(skill)
      const execCtx = {
        ...baseCtx,
        text: input,
        match,
        skill: { id: skill.id, name: skill.name, priority: skill.priority },
        // Effective per-skill budget (ms). Skills use this to bound optional
        // slow work such as waiting for Start-menu discovery.
        timeoutMs,
      }
      try {
        const outcome = await this._runWithTimeout(skill, execCtx, timeoutMs)
        if (outcome === undefined || outcome === null) {
          throw invalidResult('SKILL_INVALID_RESULT', 'execute resolved to nothing; return { answer } or { handled: false }')
        }
        if (typeof outcome === 'string') {
          throw invalidResult('SKILL_INVALID_RESULT', 'execute must resolve to an object, not a bare string')
        }
        if (!isPlainObject(outcome)) {
          throw invalidResult('SKILL_INVALID_RESULT', 'execute must resolve to a plain object')
        }
        if (outcome.fallbackToDsh !== undefined && typeof outcome.fallbackToDsh !== 'boolean') {
          throw invalidResult('SKILL_INVALID_RESULT', 'fallbackToDsh must be a boolean when provided')
        }
        if (outcome.handled === false) {
          // Explicit deferral for the uncertain cases: unknown/ambiguous app,
          // discovery or launch failure. `{ handled:false, fallbackToDsh:true,
          // reason?, data? }` ends the local chain immediately and is returned
          // as { handled:false, fallbackToDsh:true, skillId, reason?, data?, ms }
          // so main hands the utterance to the DSH desktop agent. Lower-priority
          // skills are NOT consulted (e.g. web open failure must not let
          // app.skill retry "打开百度" as an app). Plain `{ handled:false }`
          // abstains silently and lets the next matching skill try.
          if (outcome.fallbackToDsh === true) {
            const result = {
              handled: false,
              fallbackToDsh: true,
              skillId: skill.id,
              ...(typeof outcome.reason === 'string' && outcome.reason.trim() ? { reason: outcome.reason.trim() } : {}),
              ...(outcome.data !== undefined ? { data: outcome.data } : {}),
              ms: elapsed(),
            }
            try { this.logger.info(`[router] deferred to DSH by ${skill.id}: ${result.reason || 'explicit'} in ${result.ms}ms`) } catch { /* ignore */ }
            return this._finish(result)
          }
          continue
        }
        if (outcome.handled !== undefined && outcome.handled !== true) {
          throw invalidResult('SKILL_INVALID_RESULT', 'handled must be true or false when provided')
        }
        if (typeof outcome.answer !== 'string' || !outcome.answer.trim()) {
          throw invalidResult('SKILL_INVALID_RESULT', 'answer must be a non-empty string')
        }
        if (outcome.speak !== undefined && (typeof outcome.speak !== 'string' || !outcome.speak.trim())) {
          throw invalidResult('SKILL_INVALID_RESULT', 'speak must be a non-empty string when provided')
        }
        const result = { handled: true, answer: outcome.answer.trim() }
        if (outcome.speak !== undefined) result.speak = outcome.speak.trim()
        result.skillId = skill.id
        if (outcome.data !== undefined) result.data = outcome.data
        result.ms = elapsed()
        try { this.logger.info(`[router] handled by ${skill.id} in ${result.ms}ms`) } catch { /* ignore */ }
        return this._finish(result)
      } catch (error) {
        const phase = error && error.phase ? error.phase : 'execute'
        failure = {
          skillId: skill.id,
          code: (error && errorCode(error)) || 'SKILL_FAILED',
          message: errorMessage(error),
        }
        this._reportError({
          phase,
          skillId: skill.id,
          code: failure.code,
          message: failure.message,
          ms: Math.max(0, Date.now() - attemptStarted),
        })
      }
    }

    if (failure) {
      const result = {
        handled: true,
        answer: FALLBACK_ANSWER,
        skillId: failure.skillId,
        data: { error: true, code: 'SKILL_FAILED' },
        ms: elapsed(),
      }
      try { this.logger.info(`[router] apology after ${failure.skillId} failed in ${result.ms}ms`) } catch { /* ignore */ }
      return this._finish(result)
    }

    return this._finish({ handled: false, ms: elapsed() })
  }
}

module.exports = { IntentRouter, DEFAULT_TIMEOUT_MS, HARD_MAX_TIMEOUT_MS, FALLBACK_ANSWER }
