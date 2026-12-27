'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { normalizeLogger, isPlainObject } = require('./util.cjs')

const SKILL_FILE_RE = /\.skill\.cjs$/i
const SKILL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
const MAX_SKILL_TIMEOUT_MS = 60000

function describeError(error) {
  const message = error && typeof error.message === 'string' ? error.message : String(error)
  return message.split(/\r?\n/u).slice(0, 3).join(' ').slice(0, 300)
}

/**
 * Validate a loaded skill module. Returns a human-readable problem string or
 * null when the skill is acceptable.
 */
function validateSkill(skill) {
  if (!isPlainObject(skill)) return 'module.exports must be a plain object'
  if (typeof skill.id !== 'string' || !SKILL_ID_RE.test(skill.id)) {
    return 'id must be a lowercase string matching [a-z0-9][a-z0-9._-]{0,63}'
  }
  if (typeof skill.name !== 'string' || !skill.name.trim()) return 'name must be a non-empty string'
  if (skill.name.length > 80) return 'name must be 80 characters or fewer'
  if (typeof skill.priority !== 'number' || !Number.isFinite(skill.priority)) return 'priority must be a finite number'
  if (typeof skill.match !== 'function') return 'match must be a function'
  if (typeof skill.execute !== 'function') return 'execute must be a function'
  if (skill.description !== undefined && typeof skill.description !== 'string') return 'description must be a string when provided'
  if (skill.timeoutMs !== undefined) {
    if (typeof skill.timeoutMs !== 'number' || !Number.isFinite(skill.timeoutMs) || skill.timeoutMs <= 0 || skill.timeoutMs > MAX_SKILL_TIMEOUT_MS) {
      return `timeoutMs must be a number between 1 and ${MAX_SKILL_TIMEOUT_MS}`
    }
  }
  return null
}

/**
 * Loads `*.skill.cjs` from the built-in directory and the user directory.
 *
 * - Files are loaded in name order: built-ins first, then user skills.
 * - Invalid/throwing skills are skipped and recorded in `stats().errors`.
 * - Duplicate ids are skipped; built-in skills always win. A user skill cannot
 *   shadow a core skill by reusing its id.
 * - Order: priority descending, then id ascending (deterministic).
 * - `reload()` re-reads both directories and clears the require cache for the
 *   skill files themselves. Helper modules required *by* a skill stay cached.
 */
class SkillRegistry {
  constructor({ builtinDir, userSkillsDir, logger } = {}) {
    if (typeof builtinDir !== 'string' || !builtinDir.trim()) {
      throw new TypeError('SkillRegistry requires a builtinDir string')
    }
    this.builtinDir = path.resolve(builtinDir)
    this.userSkillsDir = userSkillsDir && String(userSkillsDir).trim() ? path.resolve(userSkillsDir) : null
    this.logger = normalizeLogger(logger)
    this._records = []
    this._skills = []
    this._errors = []
    this._counts = { builtin: 0, user: 0 }
    this.reload()
  }

  get size() { return this._skills.length }
  get errors() { return this._errors.map(error => ({ ...error })) }

  /** Loaded skill objects in routing order (priority desc, id asc). */
  list() { return this._skills.slice() }

  /** Alias for list(); kept for readability at call sites that want skills. */
  all() { return this.list() }

  get(id) { return this._skills.find(skill => skill.id === id) || null }

  stats() {
    return {
      loaded: this._skills.length,
      builtin: this._counts.builtin,
      user: this._counts.user,
      errors: this._errors.map(error => ({ ...error })),
      skills: this._records.map(record => ({
        id: record.skill.id,
        name: record.skill.name,
        priority: record.skill.priority,
        source: record.source,
      })),
    }
  }

  reload() {
    const records = []
    const errors = []
    const ids = new Map()
    const counts = { builtin: 0, user: 0 }

    const dirs = [{ dir: this.builtinDir, source: 'builtin' }]
    if (this.userSkillsDir && this.userSkillsDir !== this.builtinDir) {
      dirs.push({ dir: this.userSkillsDir, source: 'user' })
    }

    for (const { dir, source } of dirs) {
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch (error) {
        const code = error && error.code
        if (source === 'user' && (code === 'ENOENT' || code === 'ENOTDIR')) continue
        const message = `cannot read skills directory: ${describeError(error)}`
        errors.push({ source, file: dir, message })
        this.logger.warn(`[registry] ${message} (${dir})`)
        continue
      }

      const files = entries
        .filter(entry => entry && typeof entry.isFile === 'function' && entry.isFile() && SKILL_FILE_RE.test(entry.name))
        .map(entry => entry.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))

      for (const name of files) {
        const file = path.join(dir, name)
        let skill
        try {
          // Skills can be edited between reloads: always re-read the file.
          let resolved = file
          try { resolved = require.resolve(file) } catch { /* require will throw a useful error */ }
          try { delete require.cache[resolved] } catch { /* ignore */ }
          skill = require(file)
        } catch (error) {
          const message = `failed to load: ${describeError(error)}`
          errors.push({ source, file, message })
          this.logger.warn(`[registry] skipped ${source} skill ${name}: ${message}`)
          continue
        }

        const problem = validateSkill(skill)
        if (problem) {
          errors.push({ source, file, message: problem })
          this.logger.warn(`[registry] skipped ${source} skill ${name}: ${problem}`)
          continue
        }

        if (ids.has(skill.id)) {
          const first = ids.get(skill.id)
          const message = `duplicate skill id "${skill.id}" (already provided by ${first.source} skill)`
          errors.push({ source, file, message })
          this.logger.warn(`[registry] skipped ${source} skill ${name}: ${message}`)
          continue
        }

        const record = { skill, file, source }
        ids.set(skill.id, record)
        records.push(record)
        counts[source] += 1
      }
    }

    records.sort((a, b) => {
      if (a.skill.priority !== b.skill.priority) return b.skill.priority - a.skill.priority
      return a.skill.id < b.skill.id ? -1 : a.skill.id > b.skill.id ? 1 : 0
    })

    this._records = records
    this._skills = records.map(record => record.skill)
    this._errors = errors
    this._counts = counts

    const stats = this.stats()
    this.logger.info(`[registry] loaded ${stats.loaded} skill(s): ${stats.builtin} built-in, ${stats.user} user, ${stats.errors.length} skipped`)
    return stats
  }
}

module.exports = { SkillRegistry, validateSkill, SKILL_FILE_RE, SKILL_ID_RE }
