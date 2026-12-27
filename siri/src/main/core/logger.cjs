'use strict'

const fs = require('node:fs')
const path = require('node:path')

function serialize(part) {
  if (typeof part === 'string') return part
  try { return JSON.stringify(part) } catch { return String(part) }
}

/** Tiny file logger. Logging must never break the assistant. */
function createLogger({ logDir, debug = false }) {
  fs.mkdirSync(logDir, { recursive: true })
  const write = (file, message) => {
    try {
      fs.appendFileSync(path.join(logDir, file), `[${new Date().toISOString()}] ${message}\n`, 'utf8')
    } catch { /* ignore */ }
    if (debug) console.log(`[siri:${file}] ${message}`)
  }
  const make = (file) => ({
    info(...parts) { write(file, parts.map(serialize).join(' ')) },
    warn(...parts) { write(file, 'WARN ' + parts.map(serialize).join(' ')) },
    error(...parts) { write(file, 'ERROR ' + parts.map(serialize).join(' ')) },
    raw(line) { write(file, String(line)) },
  })
  const main = make('main.log')
  return {
    child: make,
    info: main.info,
    warn: main.warn,
    error: main.error,
    files: { main: 'main.log', brain: 'brain.log', stt: 'stt.log', kws: 'kws.log', renderer: 'renderer.log', skills: 'skills.log' },
  }
}

module.exports = { createLogger }
