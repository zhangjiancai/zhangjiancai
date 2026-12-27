'use strict'

/**
 * Small shared helpers for the automation layer. No external dependencies so
 * this directory can be exercised with plain Node (`node --test`) and loaded
 * from the Electron main process without any bootstrap.
 */

const NOOP = () => {}

/** Accept either a bare logging function or an object with info/warn/error. */
function normalizeLogger(logger) {
  const call = (fn) => (...args) => {
    try { fn(...args) } catch { /* logging must never break the assistant */ }
  }
  if (typeof logger === 'function') {
    const log = call(logger)
    return { info: log, warn: log, error: log, debug: NOOP }
  }
  const pick = (name) => {
    if (logger && typeof logger[name] === 'function') return call(logger[name].bind(logger))
    return NOOP
  }
  return { info: pick('info'), warn: pick('warn'), error: pick('error'), debug: pick('debug') }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Error codes can be strings (Node errno, our codes) or numbers (exit codes). */
function errorCode(error) {
  if (!error) return ''
  if (typeof error.code === 'string' || typeof error.code === 'number') return error.code
  return ''
}

function messageOf(error, limit = 300) {
  let message
  if (error && typeof error.message === 'string') message = error.message
  else message = String(error === undefined ? 'unknown error' : error)
  message = message.replace(/\s+/g, ' ').trim()
  return message.length > limit ? `${message.slice(0, limit)}…` : message
}

module.exports = { normalizeLogger, isNonEmptyString, isPlainObject, errorCode, messageOf }
