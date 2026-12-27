// Optional read-only probe (NOT part of `node --test`):
//   node tests/skills/live-probe.mjs
//
// It runs the real `Get-StartApps` discovery (hidden PowerShell, read-only) and
// prints how every curated alias resolves on this machine, plus the DRY-RUN
// launch plan. Discovery uses a real launcher's `listApps()` only (dryRun makes
// discovery a pure no-op by design); every launch/open/close plan is produced
// by a separate `dryRun: true` launcher. Nothing is ever launched, opened,
// closed or locked.

import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const { createLauncher } = require('../../src/main/automation/launcher.cjs')
const { LAUNCH_ENTRIES, CLOSE_WHITELIST, matchStartAppHints, matchStartApp, findLaunchEntry, cleanDisplayName } = require('../../src/main/automation/apps.cjs')

const samples = ['打开微信', '打开任务管理器', '打开记事本', '打开QQ', '打开网易云音乐', '打开 Visual Studio Code', '打开 Visual Studio', '打开卸载网易云音乐', '打开 Windows Memory Diagnostic']

async function main() {
  // Discovery launcher: only listApps() is ever called on it (Get-StartApps is
  // read-only). The dryRun launcher below is used for every plan.
  const discovery = createLauncher({ logger: console })
  const planner = createLauncher({ dryRun: true })
  const started = Date.now()
  const apps = await discovery.listApps()
  console.log(`Get-StartApps entries: ${apps.length} (cold discovery ${Date.now() - started} ms)`)
  const again = Date.now()
  await discovery.listApps()
  console.log(`cached discovery: ${Date.now() - again} ms`)

  console.log('\n== curated aliases ==')
  for (const entry of LAUNCH_ENTRIES) {
    const hasHints = (entry.startAppNames || []).length > 0 || (entry.startAppIdHints || []).length > 0
    const discovered = hasHints ? matchStartAppHints(apps, { names: entry.startAppNames, idHints: entry.startAppIdHints }) : null
    const target = entry.kind === 'browser' ? '<openUri: homeUrl>' : (discovered && discovered.appId) || entry.target || '<discovery only>'
    let plan = null
    if (entry.kind === 'uri') plan = (await planner.openApp({ id: entry.id, name: entry.name, kind: 'uri', target: entry.target })).command
    else if (entry.kind === 'browser') plan = (await planner.openUri('https://www.bing.com/')).command
    else if (entry.kind === 'appId') plan = (await planner.openApp({ id: entry.id, name: entry.name, kind: 'appId', target })).command
    else if (discovered) plan = (await planner.openApp({ id: entry.id, name: entry.name, kind: 'appId', target: discovered.appId })).command
    console.log(`${entry.name} [${entry.id}]: source=${discovered ? `discovered: ${discovered.name}` : entry.target ? 'static fallback' : 'none'} target=${target}`)
    if (plan) console.log(`    dry-run: ${plan.file} ${plan.args.map(arg => JSON.stringify(arg)).join(' ')}`)
  }

  console.log('\n== sample generic questions ==')
  for (const text of samples) {
    const target = text.replace(/^打开/, '').trim()
    const entry = findLaunchEntry(target)
    if (entry) {
      console.log(`${text}: curated alias -> ${entry.name}`)
      continue
    }
    const result = matchStartApp(apps, target)
    if (result.status === 'match') console.log(`${text}: -> ${result.app.name} | ${result.app.appId} (display: ${cleanDisplayName(result.app.name)})`)
    else if (result.status === 'ambiguous') console.log(`${text}: ambiguous -> ${result.candidates.join(' / ')}`)
    else console.log(`${text}: no match (would fall back to DSH / friendly not-found)`)
  }

  console.log('\n== close whitelist plans (dry-run) ==')
  for (const [id, entry] of Object.entries(CLOSE_WHITELIST)) {
    const plan = await planner.closeApp(id)
    console.log(`${id} (${entry.displayName}): /IM ${plan.processNames.join(' or /IM ')} — closed=${plan.closed} dryRun=${plan.dryRun}`)
  }

  console.log('\nNothing was launched, opened, closed or locked (all plans came from the dryRun launcher; the only real call was read-only Get-StartApps discovery).')
}

main().catch((error) => {
  console.error('probe failed:', error && (error.code || error.message))
  process.exitCode = 1
})
