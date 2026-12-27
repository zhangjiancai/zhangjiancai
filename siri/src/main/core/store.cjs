'use strict'

const fs = require('node:fs')
const path = require('node:path')

/** Small atomic JSON store for user preferences and the persisted DSH session. */
class JsonStore {
  constructor(file, defaults, logger) {
    this.file = file
    this.defaults = defaults
    this.logger = logger
    fs.mkdirSync(path.dirname(file), { recursive: true })
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...this.defaults }
      return { ...this.defaults, ...parsed, v: this.defaults.v }
    } catch {
      return { ...this.defaults }
    }
  }

  save(value) {
    try {
      const tmp = this.file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
      fs.renameSync(tmp, this.file)
    } catch (error) {
      this.logger?.warn('save failed:', error?.message || error)
    }
  }
}

module.exports = { JsonStore }
