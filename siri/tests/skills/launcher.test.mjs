import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  launcherModule,
  systemModule,
  captureLogger,
} from './_helpers.mjs'

const { createLauncher, LauncherError, parseStartAppsOutput } = launcherModule
const { createSystem } = systemModule

const WINDOWS_ENV = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' }
const EXPLORER = 'C:\\Windows\\explorer.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const TASKKILL = 'C:\\Windows\\System32\\taskkill.exe'
const RUNDLL = 'C:\\Windows\\System32\\rundll32.exe'

/** Fake child_process.spawn: records the plan, emits 'spawn' or 'error'. */
function createFakeSpawn(options = {}) {
  const calls = []
  const children = []
  function fakeSpawn(file, args, spawnOptions) {
    calls.push({ file, args: [...args], options: { ...spawnOptions } })
    if (options.throwSync) throw options.throwSync
    const child = new EventEmitter()
    child.unrefCalls = 0
    child.unref = () => { child.unrefCalls += 1 }
    children.push(child)
    queueMicrotask(() => {
      if (options.emitError) child.emit('error', options.emitError)
      else child.emit('spawn')
    })
    return child
  }
  fakeSpawn.calls = calls
  fakeSpawn.children = children
  return fakeSpawn
}

/** Fake child_process.execFile for util.promisify(execFile). */
function createFakeExecFile(handler) {
  const calls = []
  function fakeExecFile(file, args, execOptions, callback) {
    calls.push({ file, args: [...args], options: { ...execOptions } })
    queueMicrotask(() => handler({ file, args, options: execOptions }, callback))
  }
  fakeExecFile.calls = calls
  return fakeExecFile
}

const execError = (code, extra = {}) => Object.assign(new Error(`exit ${code}`), { code, killed: false, stdout: '', stderr: '', ...extra })

test('openApp launches through explorer.exe detached + unref with visible-window-safe flags', async () => {
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ spawn, platform: 'win32', env: WINDOWS_ENV, logger: captureLogger() })
  const result = await launcher.openApp({
    id: 'calculator',
    name: '计算器',
    kind: 'appId',
    target: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
  })

  assert.equal(result.ok, true)
  assert.equal(result.dryRun, false)
  assert.equal(result.action, 'openApp')
  assert.equal(result.kind, 'appId')
  assert.equal(result.id, 'calculator')
  assert.equal(result.name, '计算器')
  assert.equal(result.target, 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')
  assert.deepEqual(result.command, {
    file: EXPLORER,
    args: ['shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],
  })

  assert.equal(spawn.calls.length, 1)
  assert.equal(spawn.calls[0].file, EXPLORER)
  assert.deepEqual(spawn.calls[0].args, ['shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'])
  assert.equal(spawn.calls[0].options.detached, true)
  // explorer.exe is a GUI binary: SW_HIDE (windowsHide:true) would hide the
  // opened window, and it never creates a console anyway.
  assert.equal(spawn.calls[0].options.windowsHide, false)
  assert.equal(spawn.calls[0].options.stdio, 'ignore')
  assert.equal(spawn.calls[0].options.shell, false)
  assert.equal(spawn.children[0].unrefCalls, 1)
})

test('openUri opens http(s) links via explorer.exe and rejects unsafe schemes', async () => {
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ spawn, platform: 'win32', env: WINDOWS_ENV })

  const result = await launcher.openUri('https://example.com/a?b=1')
  assert.equal(result.ok, true)
  assert.equal(result.action, 'openUri')
  assert.equal(result.target, 'https://example.com/a?b=1')
  assert.deepEqual(result.command.args, ['https://example.com/a?b=1'])
  assert.equal(spawn.calls.length, 1)
  assert.equal(spawn.calls[0].options.windowsHide, false)
  assert.equal(spawn.calls[0].options.detached, true)
  assert.equal(spawn.children[0].unrefCalls, 1)

  // URLs are passed as argv, never through a shell string.
  await launcher.openUri('https://example.com/search?q=a%26b&x=$(calc)')
  assert.deepEqual(spawn.calls[1].args, ['https://example.com/search?q=a%26b&x=$(calc)'])
  assert.equal(spawn.calls[1].options.shell, false)

  const before = spawn.calls.length
  const unsafe = [
    'javascript:alert(1)',
    'file:///C:/Windows/win.ini',
    'ftp://example.com/file',
    'ms-settings:',
    'data:text/html,<h1>x</h1>',
    'cmd:calc',
    'https://user:pass@example.com/',
    'not a url',
    '',
    null,
    42,
  ]
  for (const value of unsafe) {
    await assert.rejects(
      launcher.openUri(value),
      (error) => error instanceof LauncherError && error.code === 'ERR_UNSAFE_URI',
      `should reject ${String(value)}`,
    )
  }
  assert.equal(spawn.calls.length, before, 'unsafe URIs must never spawn anything')
})

test('openApp validates descriptors and only allows appId / uri with safe schemes', async () => {
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ spawn, platform: 'win32', env: WINDOWS_ENV })

  const settings = await launcher.openApp({ id: 'settings', name: '设置', kind: 'uri', target: 'ms-settings:' })
  assert.equal(settings.ok, true)
  assert.deepEqual(settings.command.args, ['ms-settings:'])
  const display = await launcher.openApp({ kind: 'uri', target: 'ms-settings:display' })
  assert.deepEqual(display.command.args, ['ms-settings:display'])
  assert.equal(spawn.calls.length, 2)

  const before = spawn.calls.length
  const invalid = [
    [null, 'ERR_INVALID_DESCRIPTOR'],
    [[], 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'executable', target: 'C:\\Windows\\System32\\notepad.exe' }, 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'appId' }, 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'appId', target: '   ' }, 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'appId', target: 'bad\nnewline' }, 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'appId', target: 42 }, 'ERR_INVALID_DESCRIPTOR'],
    [{ kind: 'uri', target: 'file:///C:/Windows/win.ini' }, 'ERR_UNSAFE_URI'],
    [{ kind: 'uri', target: 'javascript:alert(1)' }, 'ERR_UNSAFE_URI'],
    [{ kind: 'uri', target: 'shell:startup' }, 'ERR_UNSAFE_URI'],
    [{ kind: 'uri', target: 'ms-settings:display with spaces' }, 'ERR_INVALID_DESCRIPTOR'],
  ]
  for (const [descriptor, code] of invalid) {
    await assert.rejects(
      launcher.openApp(descriptor),
      (error) => error instanceof LauncherError && error.code === code,
      `descriptor ${JSON.stringify(descriptor)} should reject with ${code}`,
    )
  }
  assert.equal(spawn.calls.length, before)
})

test('dryRun returns the execution plan and never spawns; per-call dryRun cannot be disabled', async () => {
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ spawn, platform: 'win32', env: WINDOWS_ENV, dryRun: true })

  const app = await launcher.openApp({ kind: 'appId', target: 'MSEdge', id: 'edge', name: 'Edge' }, { dryRun: false })
  assert.equal(app.dryRun, true)
  assert.equal(app.ok, true)
  assert.deepEqual(app.command, { file: EXPLORER, args: ['shell:AppsFolder\\MSEdge'] })

  const url = await launcher.openUri('https://example.com/', { dryRun: false })
  assert.equal(url.dryRun, true)
  assert.deepEqual(url.command, { file: EXPLORER, args: ['https://example.com/'] })

  const closed = await launcher.closeApp('notepad')
  assert.equal(closed.dryRun, true)
  assert.equal(closed.closed, false)
  assert.deepEqual(closed.attempted, [])
  assert.deepEqual(closed.processNames, ['notepad.exe'])
  assert.equal(spawn.calls.length, 0)

  // Spawn errors are wrapped; the child is not unref'ed on error.
  const failingSpawn = createFakeSpawn({ emitError: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
  const failing = createLauncher({ spawn: failingSpawn, platform: 'win32', env: WINDOWS_ENV })
  await assert.rejects(
    failing.openUri('https://example.com/'),
    (error) => error instanceof LauncherError && error.code === 'ERR_SPAWN_FAILED' && error.cause?.code === 'ENOENT',
  )
  assert.equal(failingSpawn.children[0].unrefCalls, 0)

  const broken = createLauncher({ spawn: createFakeSpawn({ throwSync: new Error('spawn blew up') }), platform: 'win32', env: WINDOWS_ENV })
  await assert.rejects(broken.openApp({ kind: 'appId', target: 'MSEdge' }), (error) => error.code === 'ERR_SPAWN_FAILED')
})

test('non-Windows platforms report a clear unsupported error without spawning', async () => {
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ spawn, platform: 'linux', env: {} })
  for (const operation of [
    () => launcher.openApp({ kind: 'appId', target: 'MSEdge' }),
    () => launcher.openUri('https://example.com/'),
    () => launcher.closeApp('notepad'),
    () => launcher.discoverStartApps(),
  ]) {
    await assert.rejects(operation(), (error) => error instanceof LauncherError && error.code === 'ERR_UNSUPPORTED_PLATFORM')
  }
  assert.equal(spawn.calls.length, 0)
})

test('parseStartAppsOutput handles arrays, single objects, BOM, duplicates and garbage', () => {
  const apps = parseStartAppsOutput('\uFEFF' + JSON.stringify([
    { Name: '微信开发者工具', AppID: 'D:\\Program Files (x86)\\Tencent\\微信web开发者工具\\微信开发者工具.exe' },
    { Name: 'Weixin.exe - Shortcut', AppID: 'D:\\Program Files\\Tencent\\Weixin\\Weixin.exe' },
    { Name: 'Weixin.exe - Shortcut', AppID: 'D:\\Program Files\\Tencent\\Weixin\\Weixin.exe' },
    { Name: 'Notepad', AppID: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
    { Name: '', AppID: 'missing-name' },
    { Name: 'missing-id', AppID: '' },
    null,
  ]) + '\r\n')
  assert.deepEqual(apps, [
    { name: 'Notepad', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
    { name: 'Weixin.exe - Shortcut', appId: 'D:\\Program Files\\Tencent\\Weixin\\Weixin.exe' },
    { name: '微信开发者工具', appId: 'D:\\Program Files (x86)\\Tencent\\微信web开发者工具\\微信开发者工具.exe' },
  ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)))

  assert.deepEqual(parseStartAppsOutput(JSON.stringify({ Name: 'Solo', AppID: 'Solo.App' })), [{ name: 'Solo', appId: 'Solo.App' }])
  assert.deepEqual(parseStartAppsOutput('[]'), [])
  assert.deepEqual(parseStartAppsOutput(''), [])
  assert.deepEqual(parseStartAppsOutput(null), [])
  assert.throws(() => parseStartAppsOutput('not json at all'), (error) => error.code === 'ERR_DISCOVERY_PARSE')
  assert.throws(() => parseStartAppsOutput('{"Name":'), (error) => error.code === 'ERR_DISCOVERY_PARSE')
})

test('discoverStartApps runs PowerShell hidden, parses UTF-8 JSON, caches and is single-flight', async () => {
  const rawApps = [
    { Name: 'Notepad', AppID: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
    { Name: '微信', AppID: 'WeChat' },
  ]
  let gate = null
  const execFile = createFakeExecFile((call, callback) => {
    if (gate) { gate.push(() => callback(null, JSON.stringify(rawApps), '')) }
    else callback(null, JSON.stringify(rawApps), '')
  })
  let nowMs = 1000
  const launcher = createLauncher({
    execFile,
    platform: 'win32',
    env: WINDOWS_ENV,
    now: () => nowMs,
    cacheTtlMs: 1000,
    discoverTimeoutMs: 6000,
    logger: captureLogger(),
  })

  const first = await launcher.listApps()
  assert.deepEqual(first, [{ name: 'Notepad', appId: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' }, { name: '微信', appId: 'WeChat' }])
  assert.equal(execFile.calls.length, 1)
  const call = execFile.calls[0]
  assert.equal(call.file, POWERSHELL)
  assert.ok(call.args.includes('-NoProfile'))
  assert.ok(call.args.includes('-NonInteractive'))
  assert.ok(call.args.some(arg => arg.includes('Get-StartApps')))
  assert.ok(call.args.some(arg => arg.includes('[Console]::OutputEncoding=[System.Text.Encoding]::UTF8')))
  assert.ok(call.args.some(arg => arg.includes("$ErrorActionPreference='Stop'")))
  assert.equal(call.options.windowsHide, true)
  assert.equal(call.options.timeout, 6000)
  assert.equal(call.options.encoding, 'utf8')
  assert.equal(call.options.shell, false)
  assert.ok(call.options.maxBuffer >= 1024 * 1024)

  // Cache hit: no new process, and returned objects are copies.
  first[0].name = 'MUTATED'
  const second = await launcher.listApps()
  assert.equal(execFile.calls.length, 1)
  assert.equal(second[0].name, 'Notepad')

  // TTL expiry triggers a refresh.
  nowMs += 1001
  await launcher.listApps()
  assert.equal(execFile.calls.length, 2)

  // refresh: true bypasses the cache.
  await launcher.discoverStartApps({ refresh: true })
  assert.equal(execFile.calls.length, 3)

  // Single-flight: two concurrent callers share one PowerShell process.
  launcher.clearCache()
  gate = []
  const pendingA = launcher.listApps()
  const pendingB = launcher.listApps()
  assert.equal(execFile.calls.length, 4)
  // The fake invokes its handler in a microtask; let it register the deferred callback.
  await Promise.resolve()
  assert.equal(gate.length, 1, 'only one PowerShell process should be started')
  gate.splice(0).forEach(release => release())
  const [a, b] = await Promise.all([pendingA, pendingB])
  assert.deepEqual(a, b)
  assert.equal(a.length, 2)
  gate = null
})

test('dryRunDiscovery is a pure no-op: listApps / discoverStartApps / warmup never touch PowerShell', async () => {
  const execFile = createFakeExecFile((call, callback) => {
    callback(Object.assign(new Error('PowerShell must not be started in dryRun'), { code: 1 }))
  })
  const spawn = createFakeSpawn()
  const launcher = createLauncher({ execFile, spawn, platform: 'win32', env: WINDOWS_ENV, dryRun: true })

  const started = Date.now()
  assert.deepEqual(await launcher.listApps(), [])
  assert.deepEqual(await launcher.discoverStartApps(), [])
  assert.deepEqual(await launcher.discoverStartApps({ refresh: true }), [])
  assert.deepEqual(launcher.peekApps(), [])
  assert.deepEqual(await launcher.warmup(), { ok: true, count: 0, dryRun: true })
  assert.ok(Date.now() - started < 200, 'dryRun discovery must resolve immediately')
  assert.equal(execFile.calls.length, 0)
  assert.equal(spawn.calls.length, 0)
})

test('peekApps returns a fresh cache snapshot synchronously and never performs I/O', async () => {
  const execFile = createFakeExecFile((call, callback) => {
    callback(null, JSON.stringify([{ Name: 'Notepad', AppID: 'Notepad.AppId' }]), '')
  })
  let nowMs = 1000
  const launcher = createLauncher({
    execFile,
    platform: 'win32',
    env: WINDOWS_ENV,
    now: () => nowMs,
    cacheTtlMs: 1000,
  })
  assert.equal(launcher.peekApps(), null)
  assert.equal(execFile.calls.length, 0)

  await launcher.listApps()
  const snapshot = launcher.peekApps()
  assert.deepEqual(snapshot, [{ name: 'Notepad', appId: 'Notepad.AppId' }])
  snapshot[0].name = 'MUTATED'
  assert.equal(launcher.peekApps()[0].name, 'Notepad', 'peekApps must return copies')
  assert.equal(execFile.calls.length, 1)

  // Stale cache -> null (caller decides whether to wait for a refresh).
  nowMs += 1001
  assert.equal(launcher.peekApps(), null)
  assert.equal(execFile.calls.length, 1, 'peekApps must never trigger discovery itself')
})

test('discovery failure is cached briefly, keeps serving stale data, and warmup never throws', async () => {
  const logger = captureLogger()
  let mode = 'ok'
  let attempts = 0
  const execFile = createFakeExecFile((call, callback) => {
    attempts += 1
    if (mode === 'ok') callback(null, JSON.stringify([{ Name: 'Notepad', AppID: 'Notepad.AppId' }]), '')
    else callback(execError(1, { stderr: 'Get-StartApps failed' }))
  })
  let nowMs = 1000
  const launcher = createLauncher({
    execFile,
    platform: 'win32',
    env: WINDOWS_ENV,
    now: () => nowMs,
    cacheTtlMs: 1000,
    failureCooldownMs: 5000,
    logger,
  })

  // No cache + failure -> rejects, then a fast retry inside the cooldown does not spawn.
  mode = 'fail'
  await assert.rejects(launcher.listApps(), (error) => error instanceof LauncherError && error.code === 'ERR_DISCOVERY_FAILED')
  assert.equal(attempts, 1)
  await assert.rejects(launcher.listApps(), (error) => error.code === 'ERR_DISCOVERY_FAILED')
  assert.equal(attempts, 1, 'failure cooldown should prevent hammering PowerShell')
  const warmFail = await launcher.warmup()
  assert.equal(warmFail.ok, false)
  assert.equal(warmFail.code, 'ERR_DISCOVERY_FAILED')
  assert.equal(attempts, 1)

  // After the cooldown a retry succeeds and caches.
  nowMs += 5001
  mode = 'ok'
  assert.equal((await launcher.listApps()).length, 1)
  assert.equal(attempts, 2)

  // Stale cache: expire TTL, make the refresh fail -> old data is still returned.
  nowMs += 2000
  mode = 'fail'
  const stale = await launcher.listApps()
  assert.deepEqual(stale, [{ name: 'Notepad', appId: 'Notepad.AppId' }])
  assert.equal(attempts, 3)
  assert.ok(logger.entries.some(entry => entry.level === 'warn' && entry.text.includes('serving stale cache')))
  const warm = await launcher.warmup()
  assert.equal(warm.ok, true)
  assert.equal(warm.count, 1)
})

test('closeApp uses taskkill hidden with whitelist-only image names and graceful close', async () => {
  const attempts = []
  let behavior = () => ({ code: 0 })
  const execFile = createFakeExecFile((call, callback) => {
    attempts.push({ file: call.file, args: call.args, options: call.options })
    const outcome = behavior(call.args[1])
    if (outcome.code === 0) callback(null, 'SUCCESS: Sent termination signal.', '')
    else callback(execError(outcome.code, { killed: !!outcome.killed }))
  })
  const launcher = createLauncher({ execFile, platform: 'win32', env: WINDOWS_ENV, logger: captureLogger() })

  const closed = await launcher.closeApp('notepad')
  assert.equal(closed.ok, true)
  assert.equal(closed.action, 'closeApp')
  assert.equal(closed.id, 'notepad')
  assert.equal(closed.closed, true)
  assert.equal(closed.processName, 'notepad.exe')
  assert.deepEqual(closed.processNames, ['notepad.exe'])
  assert.deepEqual(closed.attempted, ['notepad.exe'])
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].file, TASKKILL)
  assert.deepEqual(attempts[0].args, ['/IM', 'notepad.exe'])
  assert.equal(attempts[0].options.windowsHide, true)
  assert.equal(attempts[0].options.shell, false)
  assert.equal(attempts[0].options.timeout, 2500)
  assert.ok(!attempts[0].args.includes('/F'), 'close must be graceful (no /F)')

  // Not running (exit 128) -> closed: false.
  attempts.length = 0
  behavior = () => ({ code: 128 })
  const notRunning = await launcher.closeApp('notepad')
  assert.equal(notRunning.closed, false)
  assert.equal(notRunning.reason, 'not-running-or-denied')
  assert.deepEqual(notRunning.attempted, ['notepad.exe'])

  // Calculator tries both image names in order until one succeeds.
  attempts.length = 0
  behavior = (image) => (image === 'CalculatorApp.exe' ? { code: 128 } : { code: 0 })
  const calc = await launcher.closeApp('calculator')
  assert.equal(calc.closed, true)
  assert.equal(calc.processName, 'Calculator.exe')
  assert.deepEqual(calc.attempted, ['CalculatorApp.exe', 'Calculator.exe'])
  assert.deepEqual(attempts.map(attempt => attempt.args[1]), ['CalculatorApp.exe', 'Calculator.exe'])

  // A graceful close that times out stops early (save prompt cannot hold the router).
  attempts.length = 0
  behavior = () => ({ code: null, killed: true })
  const blocked = await launcher.closeApp('paint')
  assert.equal(blocked.closed, false)
  assert.equal(blocked.reason, 'timeout')
  assert.deepEqual(blocked.attempted, ['mspaint.exe'])

  // Spawn-level failure (ENOENT) -> ERR_CLOSE_FAILED.
  const broken = createLauncher({
    execFile: createFakeExecFile((call, callback) => callback(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))),
    platform: 'win32',
    env: WINDOWS_ENV,
  })
  await assert.rejects(broken.closeApp('notepad'), (error) => error instanceof LauncherError && error.code === 'ERR_CLOSE_FAILED')
})

test('closeApp refuses non-whitelisted targets and ignores spoofed process names', async () => {
  const execFile = createFakeExecFile((call, callback) => callback(null, '', ''))
  const launcher = createLauncher({ execFile, platform: 'win32', env: WINDOWS_ENV })

  for (const target of ['wechat', '微信', 'explorer', 'cmd.exe', 'chrome', 'taskkill', 'notepad && calc', '', null, 42, { id: 'wechat' }, { id: 'notepad; calc' }]) {
    await assert.rejects(
      launcher.closeApp(target),
      (error) => error instanceof LauncherError && error.code === 'ERR_CLOSE_NOT_ALLOWED',
      `should refuse ${JSON.stringify(target)}`,
    )
  }
  assert.equal(execFile.calls.length, 0)

  // Object form may only select a whitelisted id; supplied process names are ignored.
  let result
  try { result = await launcher.closeApp({ id: 'notepad', processNames: ['cmd.exe'], displayName: '随便' }) } catch (error) { assert.fail(error) }
  assert.equal(result.closed, true)
  assert.deepEqual(execFile.calls.map(call => call.args), [['/IM', 'notepad.exe']])
  assert.equal(JSON.stringify(result).includes('cmd.exe'), false)

  // Aliases and display names resolve to the whitelist too.
  execFile.calls.length = 0
  for (const alias of ['记事本', '计算器', '画图', '任务管理器', 'task manager', 'calc', 'paint']) {
    const outcome = await launcher.closeApp(alias)
    assert.equal(outcome.closed, true, alias)
  }
  assert.ok(execFile.calls.every(call => ['notepad.exe', 'CalculatorApp.exe', 'mspaint.exe', 'Taskmgr.exe'].includes(call.args[1])))
})

test('system lock uses rundll32 hidden + detached + unref, and dryRun never spawns', async () => {
  const spawn = createFakeSpawn()
  const system = createSystem({ spawn, platform: 'win32', env: WINDOWS_ENV })
  const result = await system.lock()
  assert.equal(result.ok, true)
  assert.equal(result.dryRun, false)
  assert.equal(result.action, 'lock')
  assert.deepEqual(result.command, { file: RUNDLL, args: ['user32.dll,LockWorkStation'] })
  assert.equal(spawn.calls.length, 1)
  assert.equal(spawn.calls[0].file, RUNDLL)
  assert.deepEqual(spawn.calls[0].args, ['user32.dll,LockWorkStation'])
  assert.equal(spawn.calls[0].options.detached, true)
  assert.equal(spawn.calls[0].options.windowsHide, true)
  assert.equal(spawn.calls[0].options.stdio, 'ignore')
  assert.equal(spawn.calls[0].options.shell, false)
  assert.equal(spawn.children[0].unrefCalls, 1)

  const drySpawn = createFakeSpawn()
  const drySystem = createSystem({ spawn: drySpawn, platform: 'win32', env: WINDOWS_ENV, dryRun: true })
  const dry = await drySystem.lock()
  assert.equal(dry.ok, true)
  assert.equal(dry.dryRun, true)
  assert.deepEqual(dry.command, { file: RUNDLL, args: ['user32.dll,LockWorkStation'] })
  assert.equal(drySpawn.calls.length, 0)

  const failingSpawn = createFakeSpawn({ emitError: new Error('nope') })
  const failing = createSystem({ spawn: failingSpawn, platform: 'win32', env: WINDOWS_ENV })
  await assert.rejects(failing.lock(), (error) => error.code === 'ERR_LOCK_FAILED')

  const linux = createSystem({ spawn: createFakeSpawn(), platform: 'linux', env: {} })
  await assert.rejects(linux.lock(), (error) => error.code === 'ERR_UNSUPPORTED_PLATFORM')
})
