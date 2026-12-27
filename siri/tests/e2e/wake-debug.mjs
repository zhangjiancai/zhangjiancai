import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const fixture = path.join(ROOT, 'tests', 'wake', 'fixtures', 'siri-question-loop.wav')
const stateDir = path.join(ROOT, '.tmp', 'wake-debug-state')
fs.rmSync(stateDir, { recursive: true, force: true })
const hidden = process.argv.includes('--hidden')
const app = await electron.launch({
  executablePath: path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture}`, ...(hidden ? ['--hidden'] : ['--no-launch-animation']), ROOT],
  cwd: ROOT,
  env: { ...process.env, SIRI_STATE_DIR: stateDir, SIRI_DEBUG: '1' },
  timeout: 30000,
})
const page = await app.firstWindow({ timeout: 20000 })
await page.waitForURL(/index\.html/, { timeout: 15000 })
await page.waitForSelector('#orb-stage')
console.log('mode', hidden ? 'hidden' : 'visible', 'visibility', await page.evaluate(() => document.visibilityState))
for (let i = 0; i < 14; i++) {
  await page.waitForTimeout(700)
  const d = await page.evaluate(() => {
    const w = window.__siriWake
    if (!w) return { none: true }
    const track = w.stream?.getAudioTracks?.()[0]
    return {
      diag: w.getDiagnostics(), visibility: document.visibilityState,
      track: track ? { label: track.label, readyState: track.readyState, muted: track.muted, enabled: track.enabled, settings: track.getSettings?.() } : null,
      zeroGain: w.zero?.gain?.value,
    }
  })
  console.log(i, JSON.stringify(d))
  if (i === 3 && process.argv.includes('--resume')) await page.evaluate(() => window.__siriWake.ctx.resume())
}
await app.close()
