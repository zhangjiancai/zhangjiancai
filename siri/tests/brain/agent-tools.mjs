#!/usr/bin/env node
/**
 * Real DSH desktop-agent check: the Siri preset must expose PowerShell/file/web
 * tools, run unattended with full access, and actually open Notepad on Windows.
 *
 * Run: node tests/brain/agent-tools.mjs
 * Only closes Notepad processes that appeared during this run. If Notepad was
 * already open, the test refuses to disturb it and asks to close it first.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DeepSeekHarness } from 'file:///C:/Users/zjc20/deepseek-harness/packages/sdk/client/lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const out = path.join(root, '.tmp', 'brain-agent-test')
const cwd = path.join(out, 'cwd')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(cwd, { recursive: true })

const ps = (cmd) => {
  try {
    return execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
      encoding: 'utf8', windowsHide: true, timeout: 15000,
    }).trim()
  } catch (error) {
    return String(error?.stdout || error?.message || error)
  }
}
const notepadInfo = () => {
  const raw = ps("Get-Process -Name notepad -ErrorAction SilentlyContinue | Select-Object Id,MainWindowHandle,MainWindowTitle | ConvertTo-Json -Compress")
  if (!raw || (!raw.startsWith('[') && !raw.startsWith('{'))) return []
  try {
    const parsed = JSON.parse(raw)
    return (Array.isArray(parsed) ? parsed : [parsed]).map(p => ({
      id: p.Id, handle: p.MainWindowHandle?.value ?? p.MainWindowHandle ?? 0, title: p.MainWindowTitle || '',
    }))
  } catch { return [] }
}
const before = notepadInfo()
const report = {
  ok: false, runAt: new Date().toISOString(), prompt: '请打开电脑上的记事本',
  before, after: [], checks: [], error: null,
}
if (before.length > 0) {
  report.error = 'Notepad was already open; close it before running this non-destructive test.'
  fs.mkdirSync(path.join(root, 'tests', 'brain', 'evidence'), { recursive: true })
  fs.writeFileSync(path.join(root, 'tests', 'brain', 'evidence', 'agent-tools.json'), JSON.stringify(report, null, 2))
  console.error(report.error)
  process.exit(2)
}

const env = { ...process.env }
for (const key of ['DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_SHELL', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS']) delete env[key]
env.DSH_HOME = path.join(process.env.USERPROFILE, '.dsh')
env.DSH_PERMISSION_MODE = 'danger-full-access'

const harness = new DeepSeekHarness({
  profile: 'sdk-preset',
  patches: [path.join(root, 'patches', 'siri-agent.patch.yml')],
  cwd,
  processCwd: cwd,
  provider: 'deepseek-account',
  model: 'deepseek-flash',
  reasoningEffort: 'low',
  maxTokens: 2048,
  initializeTimeoutMs: 180000,
  env,
})
let sessionId = null
try {
  const started = Date.now()
  const result = await harness.run(report.prompt, { timeZone: 'Asia/Shanghai' })
  report.ms = Date.now() - started
  report.sessionId = result.sessionId
  sessionId = result.sessionId
  report.finishReason = result.finishReason
  report.finalResponse = result.finalResponse
  const header = result.events.find(e => e.type === 'request/header')
  report.tools = header?.data?.header?.tools?.map(t => t.name || t.function?.name).filter(Boolean) || []
  report.calls = result.events.filter(e => e.type === 'tool/call').map(e => ({
    name: e.data?.name, arguments: String(e.data?.arguments || '').slice(0, 600),
  }))
  report.toolErrors = result.events.filter(e => e.type === 'tool/result').map(e => ({
    isError: e.data?.message?.isError === true,
  }))
  report.checks.push(['finish completed', report.finishReason === 'completed'])
  report.checks.push(['pwsh tool exposed', report.tools.includes('pwsh')])
  report.checks.push(['files and web tools exposed', ['read', 'write', 'glob', 'grep', 'web_search', 'web_fetch'].every(t => report.tools.includes(t))])
  report.checks.push(['pwsh tool actually called', report.calls.some(c => c.name === 'pwsh')])
  report.checks.push(['no tool error', report.toolErrors.every(e => !e.isError)])
  let after = []
  for (let i = 0; i < 12 && after.length === 0; i++) {
    await new Promise(r => setTimeout(r, 500))
    after = notepadInfo()
  }
  report.after = after
  report.checks.push(['visible Notepad window', after.some(p => Number(p.handle) > 0)])
  report.checks.push(['spoken-style short answer', typeof report.finalResponse === 'string' && report.finalResponse.length > 0 && report.finalResponse.length < 120])
  report.ok = report.checks.every(([, pass]) => pass)
} catch (error) {
  report.error = String(error?.stack || error)
} finally {
  // Do not touch pre-existing Notepad windows; only clean processes with IDs
  // that were absent before this test.
  const beforeIds = new Set(before.map(p => Number(p.id)))
  const ours = notepadInfo().filter(p => !beforeIds.has(Number(p.id)))
  if (ours.length > 0 && sessionId) {
    try {
      execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { @(${ours.map(p => Number(p.id)).join(',')}) -contains $_.Id } | Stop-Process -Force`],
      { windowsHide: true, timeout: 15000 })
    } catch { /* best effort cleanup only for test-opened processes */ }
  }
  fs.mkdirSync(path.join(root, 'tests', 'brain', 'evidence'), { recursive: true })
  fs.writeFileSync(path.join(root, 'tests', 'brain', 'evidence', 'agent-tools.json'), JSON.stringify(report, null, 2))
  await harness.close().catch(() => {})
}
for (const [name, pass] of report.checks) console.log(`${pass ? 'PASS' : 'FAIL'} ${name}`)
console.log('RESPONSE:', report.finalResponse || '(none)')
console.log('TOOLS:', (report.tools || []).join(', '))
console.log('CALLS:', JSON.stringify(report.calls || []))
console.log('NOTEPAD:', JSON.stringify({ before: report.before, after: report.after }))
if (report.error) console.error(report.error)
console.log('RESULT', JSON.stringify({ ok: report.ok, ms: report.ms, finishReason: report.finishReason }))
process.exit(report.ok ? 0 : 1)
