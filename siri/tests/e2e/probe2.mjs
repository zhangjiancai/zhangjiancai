import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const out = path.join(ROOT, '.tmp', 'probe2')
const stateDir = path.join(ROOT, '.tmp', 'probe2-state')
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(stateDir, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
const app = await electron.launch({
  executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: ['--mute-audio', '--no-launch-animation', ROOT],
  cwd: ROOT,
  env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1', SIRI_WAKE_ENABLED: '0', SIRI_AUTO_HIDE_ENABLED: '0' },
  timeout: 30000,
})
const page = await app.firstWindow({ timeout: 15000 })
await page.waitForURL(/index\.html/, { timeout: 15000 })
await page.waitForSelector('#orb-stage')
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
await page.waitForTimeout(2500)
const snap = async () => page.evaluate(() => ({
  inner: [innerWidth, innerHeight], visual: document.querySelector('#app').dataset.visual,
  expanded: document.querySelector('#app').classList.contains('is-expanded'),
  hidden: document.querySelector('#app').classList.contains('is-hidden'),
  link: document.querySelector('#link-label').textContent, thread: document.querySelector('#thread').innerText.slice(0, 400),
  wake: window.__siriWake ? window.__siriWake.getDiagnostics() : null,
}))
console.log('initial', JSON.stringify(await snap()))
await page.screenshot({ path: path.join(out, 'orb.png'), omitBackground: true })
try {
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    if (await page.evaluate(() => document.querySelector('#link-label')?.textContent.includes('DSH 在线'))) break
    await page.waitForTimeout(150)
  }
  console.log('ready', JSON.stringify(await snap()))
  await page.evaluate(() => {
    const orb = document.querySelector('#orb-stage'); orb.focus()
    orb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(1600)
  console.log('opened', JSON.stringify(await snap()))
  await page.screenshot({ path: path.join(out, 'veil.png'), omitBackground: true })
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await page.waitForTimeout(1600)
  console.log('collapsed', JSON.stringify(await snap()))
} catch (e) { console.log('PROBE2 ERROR', e.message) }
console.log('errors', JSON.stringify(errors.slice(0, 8)))
const logDir = path.join(stateDir, 'logs')
for (const file of fs.existsSync(logDir) ? fs.readdirSync(logDir) : []) {
  const lines = fs.readFileSync(path.join(logDir, file), 'utf8').split(/\r?\n/).filter(Boolean)
  console.log('---', file, '---\n' + lines.slice(-14).join('\n'))
}
await app.close()
