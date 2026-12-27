import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'probe')
const stateDir = path.join(ROOT, '.tmp', 'probe-state')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const app = await electron.launch({
  executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: [ROOT, '--mute-audio'],
  cwd: ROOT,
  env: { ...process.env, LINGXI_STATE_DIR: stateDir, LINGXI_DEBUG: '1' },
  timeout: 30000,
})
const page = await app.firstWindow({ timeout: 15000 })
const logs = []
page.on('console', msg => logs.push(`[console:${msg.type()}] ${msg.text()}`))
page.on('pageerror', err => logs.push(`[pageerror] ${err.stack || err.message}`))
for (const [ms, name] of [[350, '01-birth'], [900, '02-flight'], [1300, '03-landed'], [2600, '04-rest']]) {
  await page.waitForTimeout(ms)
  await page.screenshot({ path: path.join(out, `${name}.png`), omitBackground: true })
}
const info = await page.evaluate(() => {
  const rect = sel => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  }
  return {
    readyState: document.readyState,
    inner: [innerWidth, innerHeight],
    dpr: devicePixelRatio,
    state: document.querySelector('#app')?.dataset.state,
    visual: document.querySelector('#app')?.dataset.visual,
    expanded: document.querySelector('#app')?.classList.contains('is-expanded'),
    veilClass: document.querySelector('#veil')?.className,
    orb: rect('#orb-stage'),
    veil: rect('#veil'),
    status: document.querySelector('#status-label')?.textContent,
    link: document.querySelector('#link-label')?.textContent,
    thread: document.querySelector('#thread')?.innerText,
    bodyText: document.body.innerText.slice(0, 800),
    hasApi: !!window.lingxi,
  }
})
const counts = new Map()
for (const line of logs) counts.set(line, (counts.get(line) || 0) + 1)
const compactLogs = [...counts.entries()].slice(0, 12).map(([line, count]) => `${count}× ${line}`)
console.log(JSON.stringify({ info, logs: compactLogs }, null, 2))
console.log('STATE FILES', fs.existsSync(stateDir) ? fs.readdirSync(stateDir) : [])
const logDir = path.join(stateDir, 'logs')
if (fs.existsSync(logDir)) {
  for (const file of fs.readdirSync(logDir)) {
    console.log(`--- ${file} tail ---`)
    console.log(fs.readFileSync(path.join(logDir, file), 'utf8').split(/\r?\n/).slice(-18).join('\n'))
  }
}
await app.close()
