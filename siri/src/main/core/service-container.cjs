'use strict'

/**
 * Minimal dependency-aware service lifecycle. Services are plain objects with
 * optional start()/stop()/health() methods. A failing service is recorded but
 * never prevents the kernel or the remaining services from starting.
 */
class ServiceContainer {
  constructor({ logger } = {}) {
    this.logger = logger
    this.records = new Map()
  }

  register(name, service, { dependencies = [] } = {}) {
    if (this.records.has(name)) throw new Error(`Service already registered: ${name}`)
    if (!service || typeof service !== 'object') throw new Error(`Invalid service: ${name}`)
    this.records.set(name, { name, service, dependencies, state: 'registered', error: null })
    return this
  }

  get(name) {
    return this.records.get(name)?.service
  }

  order() {
    const out = []
    const visiting = new Set()
    const visited = new Set()
    const visit = (name) => {
      if (visited.has(name)) return
      if (visiting.has(name)) throw new Error(`Service dependency cycle at ${name}`)
      visiting.add(name)
      const record = this.records.get(name)
      if (!record) throw new Error(`Missing service dependency: ${name}`)
      for (const dep of record.dependencies) visit(dep)
      visiting.delete(name)
      visited.add(name)
      out.push(record)
    }
    for (const name of this.records.keys()) visit(name)
    return out
  }

  async startAll() {
    for (const record of this.order()) {
      await this.startRecord(record)
    }
    return this.status()
  }

  async startRecord(record) {
    if (record.state === 'running' || record.state === 'starting') return
    record.state = 'starting'
    try {
      if (typeof record.service.start === 'function') await record.service.start()
      record.state = 'running'
      record.error = null
      this.logger?.info(`[service:${record.name}] started`)
    } catch (error) {
      record.state = 'failed'
      record.error = String(error?.message || error)
      this.logger?.error(`[service:${record.name}] start failed:`, record.error)
    }
  }

  async stopAll() {
    for (const record of [...this.order()].reverse()) {
      if (record.state !== 'running') continue
      try {
        if (typeof record.service.stop === 'function') await record.service.stop()
        record.state = 'stopped'
      } catch (error) {
        record.error = String(error?.message || error)
        record.state = 'failed'
      }
    }
  }

  status() {
    const out = {}
    for (const [name, record] of this.records) {
      out[name] = {
        state: record.state,
        error: record.error,
        ...(typeof record.service.health === 'function' ? record.service.health() : {}),
      }
    }
    return out
  }
}

module.exports = { ServiceContainer }
