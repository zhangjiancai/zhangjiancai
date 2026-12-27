import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-unit-'));
process.env.DOCK_DATA_DIR = tmpDir;

const store = await import('../src/store.mjs');
const auth = await import('../src/auth.mjs');
const prefs = await import('../src/preferences.mjs');
const catalog = await import('../src/catalog.mjs');
const power = await import('../src/power.mjs');
const toolOptions = await import('../src/tool-options.mjs');
const scheduled = await import('../src/scheduled.mjs');
const ups = await import('../src/ups.mjs');
const secureContext = await import('../src/secure-context.mjs');
const tools = await import('../src/tools.mjs');
const services = await import('../src/services.mjs');
const siri = await import('../src/siri.mjs');
const config = await import('../src/config.mjs');

test.after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* leave temp files behind if a file is briefly locked */
  }
});

test('catalog is internally consistent', () => {
  assert.equal(catalog.TOOLS.length, 10);
  const ids = catalog.TOOLS.map((tool) => tool.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const tool of catalog.TOOLS) {
    assert.ok(catalog.CATEGORIES.some((category) => category.id === tool.category), `${tool.id} has a known category`);
    assert.ok(tool.name && tool.description && tool.longDescription && tool.note);
    assert.ok(Array.isArray(tool.capabilities) && tool.capabilities.length >= 3);
    assert.ok(Array.isArray(tool.tags) && tool.tags.length >= 3);
  }
  assert.deepEqual(catalog.TOOL_IDS, ids);
  const siriTool = catalog.getTool('siri');
  assert.ok(siriTool, 'Siri is registered as the tenth tool');
  assert.equal(siriTool.name, 'Siri');
  assert.equal(siriTool.en, 'SIRI');
  assert.equal(siriTool.category, 'desktop');
  assert.equal(siriTool.icon, 'siri');
  assert.equal(siriTool.tone, 'indigo');
  assert.match(siriTool.description, /语音唤醒说 Siri/);
  assert.match(siriTool.description, /自动隐藏/);
  assert.match(siriTool.description, /可扩展技能/);
  assert.match(siriTool.description, /DSH 语音桌面入口/);
  assert.match(siriTool.description, /本地唤醒/);
  assert.match(siriTool.description, /外放提示音隔离/);
  assert.match(siriTool.description, /本地快速通道/);
  assert.match(siriTool.description, /未命中交给 DSH/);
  assert.match(siriTool.description, /PowerShell/);
  assert.match(siriTool.description, /真正操作电脑/);
  assert.match(siriTool.description, /四档动画速率/);
  assert.match(siriTool.description, /默认很慢 1\.9×/);
  assert.match(siriTool.description, /Siri 面板底部/);
  assert.match(siriTool.description, /托盘/);
  assert.match(siriTool.longDescription, /DSH/);
  assert.match(siriTool.longDescription, /桌面智能体预设/);
  assert.match(siriTool.longDescription, /未命中的请求交给 DeepSeek Harness/);
  assert.match(siriTool.longDescription, /标准 1\.0×、舒缓 1\.4×、很慢 1\.9×（默认）、极慢 2\.8×/);
  assert.match(siriTool.longDescription, /7\.26s/);
  assert.match(siriTool.longDescription, /10\.7s/);
  assert.match(siriTool.longDescription, /motionPreset/);
  assert.match(siriTool.longDescription, /非动画时长不缩放/);
  assert.match(siriTool.note, /不是“只能聊天”的问答框/);
  assert.match(siriTool.note, /不声称“完全本地”/);
  assert.match(siriTool.note, /动画速率/);
  assert.match(siriTool.note, /motionPreset/);
  assert.ok(siriTool.capabilities.some((item) => /语音唤醒词「Siri」/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /可扩展技能/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /外放提示音/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /PowerShell/.test(item) && /真正操作电脑/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /心语幕收拢/.test(item) && /聆听/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /四档动画速率/.test(item) && /标准 1\.0×/.test(item) && /舒缓 1\.4×/.test(item) && /很慢 1\.9×（默认）/.test(item) && /极慢 2\.8×/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /面板底部/.test(item) && /托盘右键菜单/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /motionPreset/.test(item) && /重启保持/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /非动画时长不缩放/.test(item)));
  assert.ok(siriTool.tags.includes('DSH 桌面智能体'));
  assert.ok(siriTool.tags.includes('本地快速通道'));
  assert.deepEqual(siriTool.tags, ['语音唤醒', 'DSH 桌面智能体', '本地快速通道', '自动隐藏'], 'Siri 2.2 keeps the existing tag list');
  assert.equal(catalog.TOOLS[catalog.TOOLS.length - 1].id, 'siri', 'new tools are appended to preserve existing order');
});

test('runtime generates a persistent access key, session secret, and default preferences', () => {
  store.ensureRuntime();
  const key = store.getAccessKey();
  assert.match(key, /^DOCK-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(store.getAccessKey(), key, 'key persists across reads');
  assert.equal(store.getSessionSecret().length, 32);
  const settings = store.loadSettings();
  assert.equal(settings.theme, 'dark');
  assert.equal(settings.accent, 'amber');
  assert.ok(settings.pinned.includes('dsh'));
  assert.equal(store.normalizeKey(` ${key.toLowerCase()} `), store.normalizeKey(key));
});

test('access key verification accepts formatting differences and rejects wrong keys', () => {
  const key = store.getAccessKey();
  assert.equal(auth.verifyAccessKey(key), true);
  assert.equal(auth.verifyAccessKey(key.toLowerCase().replaceAll('-', ' ')), true);
  assert.equal(auth.verifyAccessKey('DOCK-AAAA-BBBB-CCCC-DDDD'), false);
  assert.equal(auth.verifyAccessKey(''), false);
  assert.equal(auth.verifyAccessKey('too-short'), false);
});

test('session cookies are signed, expire properly, and are invalidated when the key rotates', () => {
  const session = auth.createSession(1_700_000_000);
  const verified = auth.verifySessionCookie(session.cookieValue, 1_700_000_100);
  assert.ok(verified);
  assert.equal(verified.csrf, session.csrf);

  assert.equal(auth.verifySessionCookie(`${session.cookieValue}x`, 1_700_000_100), null, 'tampered signature rejected');
  assert.equal(auth.verifySessionCookie(session.cookieValue, 1_700_000_000 + auth.SESSION_SECONDS + 1), null, 'expired session rejected');
  assert.equal(auth.verifySessionCookie('not-a-cookie', 1_700_000_100), null);

  const oldCookie = auth.createSession().cookieValue;
  const oldKey = store.getAccessKey();
  assert.ok(auth.verifySessionCookie(oldCookie));
  const newKey = store.rotateAccessKey();
  assert.notEqual(newKey, oldKey);
  assert.equal(store.getAccessKey(), newKey);
  assert.equal(auth.verifyAccessKey(newKey), true);
  assert.equal(auth.verifySessionCookie(oldCookie), null, 'rotating the access key invalidates old sessions');
  assert.ok(auth.verifySessionCookie(auth.createSession().cookieValue));
});

test('cookie parsing and CSRF verification behave as expected', () => {
  const session = auth.createSession();
  const req = { headers: { cookie: `other=1; ${auth.COOKIE_NAME}=${encodeURIComponent(session.cookieValue)}`, 'x-dock-csrf': session.csrf } };
  const parsed = auth.getSessionFromRequest(req);
  assert.ok(parsed);
  assert.equal(auth.verifyCsrf(req, parsed), true);
  assert.equal(auth.verifyCsrf({ headers: { cookie: req.headers.cookie, 'x-dock-csrf': 'wrong' } }, parsed), false);
  assert.equal(auth.verifyCsrf({ headers: { cookie: req.headers.cookie } }, parsed), false);
});

test('LAN TLS portal uses an isolated Secure cookie so LAN HTTP and HTTPS sessions coexist', () => {
  const session = auth.createSession();
  const cookie = `${auth.COOKIE_NAME}=${session.cookieValue}`;
  const httpReq = { headers: { host: '192.168.31.22:3090', cookie } };
  const tlsReq = { headers: { host: '192.168.31.22:3444', cookie } };
  const tailReq = { headers: { host: 'zjc20250914.tail92dd7d.ts.net:8443', cookie } };
  assert.equal(auth.sessionCookieName(httpReq), auth.COOKIE_NAME);
  assert.equal(auth.sessionCookieName(tailReq), auth.COOKIE_NAME);
  assert.equal(auth.sessionCookieName(tlsReq), auth.LAN_TLS_COOKIE_NAME);
  assert.ok(auth.getSessionFromRequest(httpReq));
  assert.ok(auth.getSessionFromRequest(tailReq));
  assert.equal(auth.getSessionFromRequest(tlsReq), null, 'the base HTTP cookie is not reused by the LAN TLS entry');
  const tlsHeader = auth.sessionCookieHeader(session.cookieValue, { secure: true, name: auth.LAN_TLS_COOKIE_NAME });
  assert.match(tlsHeader, /^dock_session_tls=/);
  assert.match(tlsHeader, /HttpOnly/);
  assert.match(tlsHeader, /Secure/);
  const both = { headers: { host: '192.168.31.22:3444', cookie: `${auth.COOKIE_NAME}=junk; ${auth.LAN_TLS_COOKIE_NAME}=${session.cookieValue}` } };
  assert.ok(auth.getSessionFromRequest(both), 'the isolated TLS cookie authenticates the HTTPS portal');
});

test('login limiter blocks repeated failures and allows recovery after the block expires', async () => {
  const limiter = new auth.LoginLimiter({ maxFailures: 2, blockMs: 40, windowMs: 1000 });
  assert.equal(limiter.check('ip').allowed, true);
  limiter.fail('ip');
  assert.equal(limiter.check('ip').allowed, true);
  limiter.fail('ip');
  const blocked = limiter.check('ip');
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter >= 1);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(limiter.check('ip').allowed, true);
  limiter.success('ip');
  assert.equal(limiter.check('ip').allowed, true);
});

test('preference validation accepts partial valid patches and rejects unsafe input', () => {
  assert.deepEqual(prefs.validatePreferencePatch({ theme: 'light' }), { theme: 'light' });
  assert.deepEqual(prefs.validatePreferencePatch({ accent: 'jade', reduceMotion: true }), { accent: 'jade', reduceMotion: true });
  assert.deepEqual(prefs.validatePreferencePatch({ pinned: ['clock', 'dsh', 'clock'] }), { pinned: ['dsh', 'clock'] });
  assert.throws(() => prefs.validatePreferencePatch({}), /没有提供/);
  assert.throws(() => prefs.validatePreferencePatch({ unknown: 1 }), /不支持/);
  assert.throws(() => prefs.validatePreferencePatch({ displayName: '' }), /不能为空/);
  assert.throws(() => prefs.validatePreferencePatch({ displayName: 'x'.repeat(21) }), /最多 20/);
  assert.throws(() => prefs.validatePreferencePatch({ theme: 'neon' }), /主题/);
  assert.throws(() => prefs.validatePreferencePatch({ pinned: ['dsh', 'unknown'] }), /未知工具/);
  assert.deepEqual(prefs.validatePreferencePatch({ refreshSeconds: 0 }), { refreshSeconds: 0 });
  assert.deepEqual(prefs.validatePreferencePatch({ refreshSeconds: 300 }), { refreshSeconds: 300 });
  assert.throws(() => prefs.validatePreferencePatch({ refreshSeconds: -1 }), /0–300/);
  assert.throws(() => prefs.validatePreferencePatch({ refreshSeconds: 301 }), /0–300/);
  assert.throws(() => prefs.validatePreferencePatch({ refreshSeconds: 1.5 }), /0–300/);
  assert.throws(() => prefs.validatePreferencePatch({ reduceMotion: 'yes' }), /布尔/);

  const before = store.loadSettings();
  const saved = store.saveSettings({ displayName: '阿舟', theme: 'light', accent: 'jade', pinned: ['clock', 'dsh'] });
  assert.equal(saved.displayName, '阿舟');
  assert.equal(saved.theme, 'light');
  assert.deepEqual(saved.pinned, ['dsh', 'clock']);
  assert.equal(saved.refreshSeconds, before.refreshSeconds);
});

test('pinned tools keep catalog order and unknown ids are rejected', () => {
  const updated = store.updatePinned('sleep', true);
  assert.ok(updated.pinned.indexOf('dsh') < updated.pinned.indexOf('sleep'));
  assert.throws(() => store.updatePinned('not-a-tool', true), /unknown tool/);
});

test('power metadata covers every tool plus the LAN HTTPS entry', () => {
  const expected = ['dsh', 'lan-tls', 'wechat', 'clock', 'lockbright', 'dexcast', 'sleep', 'spectrum', 'updates', 'ups', 'siri'];
  assert.deepEqual([...power.POWER_TARGETS].sort(), [...expected].sort());
  for (const target of expected) {
    const meta = power.POWER_META[target];
    assert.ok(meta && meta.label, `${target} has a label`);
    assert.ok(meta.offConfirm && meta.offConfirm.length > 8, `${target} explains the impact of switching off`);
  }
  const runtime = {
    dsh: { running: true },
    lanTls: { running: false },
    wechat: { running: true },
    clock: { online: true, hostAlive: true },
    lock: { running: true },
    dexcast: { running: true },
    sleep: { running: false },
    ups: { running: true },
    siri: { running: true },
    taskByName: new Map([
      ['DSH-Winget-AutoUpdate', { registered: true, enabled: true }],
      ['DSH-Auto-Update', { registered: true, enabled: true }],
    ]),
  };
  const options = toolOptions.normalizeToolOptions({ spectrum: { enabled: true } });
  const states = power.getPowerStates(runtime, options);
  assert.equal(states.dsh, true);
  assert.equal(states['lan-tls'], false);
  assert.equal(states.sleep, false);
  assert.equal(states.spectrum, true);
  assert.equal(states.updates, true);
  assert.equal(states.ups, true);
  assert.equal(states.siri, true, 'the Siri power state follows its live process');
  runtime.siri.running = false;
  assert.equal(power.getPowerStates(runtime, options).siri, false);
  runtime.taskByName.get('DSH-Auto-Update').enabled = false;
  assert.equal(power.getPowerStates(runtime, options).updates, false, 'either update task being off closes the shared tool');
  runtime.taskByName.get('DSH-Auto-Update').enabled = true;
  const descriptor = power.buildPowerDescriptor('spectrum', runtime, toolOptions.normalizeToolOptions({ spectrum: { enabled: false } }));
  assert.equal(descriptor.on, false);
  assert.equal(descriptor.label, '已关闭');
  assert.ok(descriptor.offConfirm);
});

test('UPS config and status files are normalized defensively', () => {
  assert.deepEqual(ups.DEFAULT_UPS_CONFIG, { lowBatteryPercent: 30 });
  assert.deepEqual(ups.normalizeUpsConfig({ lowBatteryPercent: 25 }), { lowBatteryPercent: 25 });
  assert.deepEqual(ups.normalizeUpsConfig({ lowBatteryPercent: 1 }), { lowBatteryPercent: 10 });
  assert.deepEqual(ups.normalizeUpsConfig({ lowBatteryPercent: 999 }), { lowBatteryPercent: 90 });
  assert.deepEqual(ups.normalizeUpsConfig({ lowBatteryPercent: 'abc' }), { lowBatteryPercent: 30 });

  const missing = ups.readUpsStatus(path.join(tmpDir, 'missing-status.json'));
  assert.equal(missing.available, false);
  assert.equal(missing.stale, true);
  assert.equal(missing.powerState, 'unknown');

  const statusFile = path.join(tmpDir, 'status.json');
  fs.writeFileSync(statusFile, JSON.stringify({
    updatedAt: '2026-12-22T21:00:00+08:00',
    upsPresent: true,
    upsInstance: 'HID\\UPS',
    powerState: 'on_battery',
    powerOnline: false,
    discharging: true,
    percent: 42.345,
    lowBatterySent: false,
    pendingEvents: ['ups_on_battery', 123],
  }));
  const parsed = ups.readUpsStatus(statusFile, Date.parse('2026-12-22T21:00:20+08:00'));
  assert.equal(parsed.available, true);
  assert.equal(parsed.stale, false);
  assert.equal(parsed.ageSeconds, 20);
  assert.equal(parsed.powerState, 'on_battery');
  assert.equal(parsed.percent, 42.3);
  assert.deepEqual(parsed.pendingEvents, ['ups_on_battery']);
  assert.ok(ups.readUpsStatus(statusFile, Date.parse('2026-12-22T21:05:00+08:00')).stale);

  const cfgFile = path.join(tmpDir, 'ups-config.json');
  assert.deepEqual(ups.writeUpsConfig({ lowBatteryPercent: 45 }, cfgFile), { lowBatteryPercent: 45 });
  assert.deepEqual(ups.readUpsConfig(cfgFile), { lowBatteryPercent: 45 });
});

test('tool option defaults are normalized and bounded', () => {
  const defaults = toolOptions.loadToolOptions();
  assert.equal(defaults.dsh.entryPreference, 'http');
  assert.equal(defaults.clock.overrideMinutes, 120);
  assert.equal(defaults.sleep.autoStartWithPortal, false);
  assert.deepEqual(defaults.spectrum, { defaultSource: 'mic', enabled: true });
  assert.deepEqual(defaults.dexcast, { idleTeardownSec: 90, warmTimeoutSec: 150 });
  const clamped = toolOptions.normalizeToolOptions({
    dsh: { entryPreference: 'ftp' },
    clock: { overrideMinutes: 999 },
    spectrum: { defaultSource: 'bluetooth', enabled: 'yes' },
    dexcast: { idleTeardownSec: 1, warmTimeoutSec: 9999 },
  });
  assert.equal(clamped.dsh.entryPreference, 'http');
  assert.equal(clamped.clock.overrideMinutes, 480);
  assert.equal(clamped.spectrum.defaultSource, 'mic');
  assert.equal(clamped.spectrum.enabled, true);
  assert.equal(clamped.dexcast.idleTeardownSec, 30);
  assert.equal(clamped.dexcast.warmTimeoutSec, 600);
});

test('scheduled catalogue covers all 28 custom tasks with safe control classes', () => {
  assert.equal(scheduled.SCHEDULED_ORDER.length, 28);
  assert.equal(new Set(scheduled.SCHEDULED_ORDER).size, 28);
  const controls = {};
  const groups = {};
  for (const name of scheduled.SCHEDULED_ORDER) {
    const meta = scheduled.SCHEDULED_META[name];
    assert.ok(meta.displayName && meta.description && meta.longDescription && meta.scheduleText, `${name} has copy`);
    assert.ok(scheduled.SCHEDULED_GROUPS[meta.group], `${name} has a known group`);
    assert.ok(['tool', 'service', 'self', 'schedule', 'readonly'].includes(meta.control), `${name} has a control class`);
    if (meta.control === 'tool') assert.ok(meta.toolId, `${name} names its tool owner`);
    if (meta.control === 'service') assert.ok(meta.serviceId, `${name} names its service owner`);
    if (meta.control === 'schedule') assert.ok(meta.offConfirm.length > 8, `${name} explains switching off`);
    if (meta.canRun) assert.ok(meta.runLabel && meta.runConfirm, `${name} has Run copy`);
    assert.ok(['logon', 'interval', 'daily', 'weekly', 'oneshot', 'manual'].includes(meta.triggerKind), `${name} has a trigger kind`);
    controls[meta.control] = (controls[meta.control] || 0) + 1;
    groups[meta.group] = (groups[meta.group] || 0) + 1;
  }
  assert.deepEqual(controls, { self: 1, tool: 11, service: 1, schedule: 11, readonly: 4 });
  assert.deepEqual(groups, { core: 13, desktop: 3, maintenance: 6, startup: 6 });
  const runnable = scheduled.SCHEDULED_ORDER.filter((name) => scheduled.SCHEDULED_META[name].canRun);
  assert.equal(runnable.length, 11);
  assert.ok(runnable.includes('Dell-Thermal-Quiet'));
  assert.ok(runnable.includes('DSH-Prune-WslCrashes'));
  assert.ok(runnable.includes('DSH-MianSheng-MorningReport'));
  assert.ok(runnable.includes('DSH-MianSheng-BackgroundWatch'));
  assert.equal(scheduled.SCHEDULED_META['DSH-Auto-Update-Once'].canRun, undefined);
  assert.equal(scheduled.SCHEDULED_META['DSH-RDP-Keeper'].control, 'readonly');
  assert.equal(scheduled.SCHEDULED_META['DSH-Siri'].control, 'tool');
  assert.equal(scheduled.SCHEDULED_META['DSH-Siri'].toolId, 'siri');
  assert.equal(scheduled.SCHEDULED_META['DSH-Siri'].triggerKind, 'logon');
});

test('scheduled task normalization separates task state from live helper processes', () => {
  const future = new Date(Date.now() + 3600_000).toISOString();
  const past = '2026-11-23T13:00:00+08:00';
  const normalized = (name, row, procs = []) => scheduled.normalizeScheduledTask({ name, registered: true, ...row }, procs);

  const prune = normalized('DSH-Prune-WslCrashes', { enabled: true, state: 'Ready', nextRun: future, lastRun: past, lastResult: 0 });
  assert.equal(prune.statusKind, 'scheduled');
  assert.equal(prune.canRunNow, true);
  const pruneOff = normalized('DSH-Prune-WslCrashes', { enabled: false, state: 'Disabled', nextRun: future, lastRun: past, lastResult: 0 });
  assert.equal(pruneOff.statusKind, 'off');
  assert.equal(pruneOff.nextRun, null, 'a disabled task must not advertise a next run');
  assert.equal(pruneOff.canRunNow, false);

  const watcherProcs = [{ name: 'powershell.exe', cmd: 'powershell.exe -NoProfile -File D:\\...\\rdp-console.ps1 -Watch' }];
  const watcher = normalized('DSH-DeskClock-RDPConsole', { enabled: true, state: 'Ready', lastRun: past, lastResult: 0 }, watcherProcs);
  assert.equal(watcher.processActive, true);
  assert.equal(watcher.statusKind, 'running');
  assert.equal(watcher.canRunNow, false, 'do not offer a duplicate watcher while one is alive');
  const watcherOff = normalized('DSH-DeskClock-RDPConsole', { enabled: false, state: 'Disabled', lastRun: past, lastResult: 0 }, watcherProcs);
  assert.equal(watcherOff.statusKind, 'off-running');
  assert.equal(watcherOff.statusTone, 'warn');

  const dshWeekly = normalized('DSH-Auto-Update', { enabled: true, state: 'Ready', nextRun: future, lastRun: null, lastResult: 267011 });
  assert.equal(dshWeekly.statusKind, 'scheduled');
  assert.equal(dshWeekly.toolId, 'updates');
  assert.equal(dshWeekly.lastResultText, '尚未运行');
  const oneShot = normalized('DSH-Auto-Update-Once', { enabled: true, state: 'Ready', lastRun: past, lastResult: 0 });
  assert.equal(oneShot.statusKind, 'expired');
  const unknown = normalized('DSH-Auto-Update-Once', { enabled: true, state: 'Ready' });
  assert.equal(unknown.statusKind, 'expired');
  const missing = scheduled.normalizeScheduledTask({ name: 'DSH-Prune-WslCrashes', registered: false });
  assert.equal(missing.statusKind, 'missing');
  assert.equal(missing.canRunNow, false);
  assert.equal(scheduled.scheduledResultText('DSH-Winget-AutoUpdate', 1, future), '有应用未更新');
  assert.equal(scheduled.scheduledResultText('DSH-Prune-WslCrashes', 1, future), '失败（退出码 1）');
  assert.equal(scheduled.normalizeScheduledTask({ name: 'DSH-DeskClock', registered: true, enabled: true, state: 'Ready', lastResult: 0 }, [{ name: 'DeskClockHost.exe', cmd: '' }]).active, true);
  assert.equal(scheduled.SCHEDULED_META['DSH-UPS-Watcher'].toolId, 'ups');
  assert.equal(scheduled.taskHasLiveProcess('DSH-UPS-Watcher', [{ name: 'pwsh.exe', cmd: 'pwsh -File D:\\mijia\\ups\\ups-watcher.ps1' }]), true);
  assert.equal(scheduled.taskHasLiveProcess('DSH-Siri', [{ name: 'Siri.exe', cmd: '"D:\\zjc20\\Documents\\computer\\siri\\dist\\Siri-win32-x64\\Siri.exe" --autostart' }]), true);
  assert.equal(scheduled.taskHasLiveProcess('DSH-Siri', [{ name: 'electron.exe', cmd: '"D:\\zjc20\\Documents\\computer\\siri\\node_modules\\electron\\dist\\electron.exe" "D:\\zjc20\\Documents\\computer\\siri"' }]), true);
  assert.equal(scheduled.taskHasLiveProcess('DSH-Siri', [{ name: 'electron.exe', cmd: '"C:\\OtherApp\\electron.exe" .' }]), false, 'other Electron applications are not Siri');
  assert.equal(scheduled.taskHasLiveProcess('DSH-MianSheng-BackgroundWatch', [{ name: 'node.exe', cmd: 'node D:\\zjc20\\Documents\\deepseek\\sleep-app\\tools\\background-watch.mjs' }]), true);
});

test('updates summary covers software and DSH together', () => {
  const task = (overrides = {}) => ({
    registered: true, enabled: true, nextRun: '2026-12-28T10:30:00+08:00', lastResultText: '成功', ...overrides,
  });
  const both = new Map([
    ['DSH-Winget-AutoUpdate', task({ nextRun: '2026-12-28T09:30:00+08:00' })],
    ['DSH-Auto-Update', task()],
  ]);
  const ready = services.buildUpdatesSummary(both);
  assert.equal(ready.tone, 'ok');
  assert.match(ready.detail, /应用更新/);
  assert.match(ready.detail, /DSH 更新/);
  both.get('DSH-Auto-Update').enabled = false;
  assert.equal(services.buildUpdatesSummary(both).label, '计划不完整');
  both.get('DSH-Auto-Update').enabled = true;
  both.get('DSH-Auto-Update').registered = false;
  assert.match(services.buildUpdatesSummary(both).detail, /DSH 更新未注册/);
  assert.equal(services.buildUpdatesSummary(new Map()).tone, 'idle');
});

test('request context recognises only HTTPS, localhost and loopback as secure', () => {
  const req = (host, headers = {}, encrypted = false) => ({ headers: { host, ...headers }, socket: { encrypted } });
  assert.equal(secureContext.requestContext(req('127.0.0.1:3090')).secureContext, true);
  assert.equal(secureContext.requestContext(req('127.0.0.2:3090')).secureContext, true);
  assert.equal(secureContext.requestContext(req('localhost:3090')).secureContext, true);
  assert.equal(secureContext.requestContext(req('dock.localhost:3090')).secureContext, true);
  assert.equal(secureContext.requestContext(req('[::1]:3090')).secureContext, true);
  assert.equal(secureContext.requestContext(req('192.168.31.22:3090')).secureContext, false);
  assert.equal(secureContext.requestContext(req('localhost.example.com:3090')).secureContext, false);
  const proxied = req('192.168.31.22:3444', { 'x-forwarded-proto': 'https' });
  assert.deepEqual(secureContext.requestContext(proxied), { secureContext: true, https: true, loopback: false, hostname: '192.168.31.22' });
  assert.equal(secureContext.requestContext(req('192.168.31.22:3443', {}, true)).https, true);
});

test('secure-entry handoff tickets are signed, short-lived and bound to session and destination', () => {
  const session = auth.verifySessionCookie(auth.createSession(1_700_000_000).cookieValue, 1_700_000_000);
  assert.ok(session?.sid);
  const next = '/apps/spectrum/?src=mic';
  const ticket = auth.createHandoffTicket(session, next, 1_700_000_000, auth.HANDOFF_TTL_SECONDS);
  assert.equal(auth.HANDOFF_TTL_SECONDS, 300);
  const verified = auth.verifyHandoffTicket(ticket, 1_700_000_120);
  assert.equal(verified.sid, session.sid);
  assert.equal(verified.next, next);
  assert.equal(verified.exp, 1_700_000_300);
  assert.equal(auth.verifyHandoffTicket(ticket, 1_700_000_300), null, 'expired ticket rejected');
  assert.equal(auth.verifyHandoffTicket(`${ticket}x`, 1_700_000_120), null, 'tampered signature rejected');
  const [payload, signature] = ticket.split('.');
  const forged = Buffer.from(JSON.stringify({ sid: 'other', next: '/apps/spectrum/?src=system', exp: 1_700_000_300 }), 'utf8').toString('base64url');
  assert.equal(auth.verifyHandoffTicket(`${forged}.${signature}`, 1_700_000_120), null, 'tampered payload rejected');
  assert.ok(payload && signature);
});

test('spectrum availability follows the current secure context and offers a signed-in HTTPS handoff', () => {
  const options = { spectrum: { enabled: true, defaultSource: 'mic' } };
  const runtime = { lanTls: { portalRunning: true, portalUrl: 'https://192.168.31.22:3444/' } };

  const secure = tools.buildSpectrumView(runtime, options, { secureContext: true });
  assert.equal(secure.runtime.tone, 'ok');
  assert.equal(secure.runtime.label, '内嵌可用');
  assert.equal(secure.primary.url, '/apps/spectrum/?src=mic');
  assert.match(secure.runtime.detail, /安全连接/);
  assert.equal(tools.buildSpectrumView(runtime, options, null).primary.url, '/apps/spectrum/?src=mic', 'no request context keeps the legacy safe default');

  const insecure = tools.buildSpectrumView(runtime, options, { secureContext: false });
  assert.equal(insecure.runtime.tone, 'warn');
  assert.equal(insecure.runtime.label, '需 HTTPS');
  assert.match(insecure.primary.url, /^\/go\/secure\?to=/);
  assert.equal(decodeURIComponent(insecure.primary.url.split('?to=')[1]), '/apps/spectrum/?src=mic');
  assert.equal(insecure.entries[0].url, insecure.primary.url);
  assert.equal(insecure.entries[0].recommended, true);
  assert.ok(insecure.entries.some((entry) => entry.url === '/apps/spectrum/?src=demo'), 'demo stays reachable over HTTP');

  const tlsOff = tools.buildSpectrumView({ lanTls: { portalRunning: false } }, options, { secureContext: false });
  assert.equal(tlsOff.primary.url, '/apps/spectrum/?src=demo');
  assert.match(tlsOff.runtime.detail, /局域网 HTTPS/);
  assert.equal(tlsOff.entries.some((entry) => entry.url.startsWith('/go/secure')), false, 'never offer a dead handoff link');
  assert.equal(tlsOff.primary.url.startsWith('/go/secure'), false);

  const disabled = tools.buildSpectrumView(runtime, { spectrum: { enabled: false, defaultSource: 'mic' } }, { secureContext: true });
  assert.equal(disabled.runtime.label, '已关闭');
  assert.equal(disabled.primary, null);
  assert.deepEqual(disabled.entries, []);
});

test('Siri 2.0 launch helpers prefer the packaged exe, fall back to Electron, and match only Siri processes', () => {
  const dir = 'D:\\zjc20\\Documents\\computer\\siri';
  const packaged = `${dir}\\dist\\Siri-win32-x64\\Siri.exe`;
  const dev = `${dir}\\node_modules\\electron\\dist\\electron.exe`;
  const present = (...files) => (file) => files.includes(file);

  assert.deepEqual(
    siri.resolveSiriLaunch({ dir, packagedExe: packaged, devExe: dev, exists: present(packaged, dev) }),
    { mode: 'packaged', exe: packaged, args: [], cwd: dir },
    'packaged build always wins, with no --autostart argument so the launch animation plays',
  );
  assert.deepEqual(
    siri.resolveSiriLaunch({ dir, packagedExe: packaged, devExe: dev, exists: present(dev) }),
    { mode: 'dev', exe: dev, args: [dir], cwd: dir },
    'development fallback points Electron at the Siri project directory',
  );
  assert.equal(siri.resolveSiriLaunch({ dir, packagedExe: packaged, devExe: dev, exists: () => false }), null);

  assert.equal(siri.SIRI_TASK, 'DSH-Siri');
  assert.equal(siri.isSiriProcess({ name: 'Siri.exe', cmd: `"${packaged}" --autostart` }, dir), true);
  assert.equal(siri.isSiriProcess({ name: 'Siri.exe', cmd: '' }, dir), true, 'packaged exe without a command line is still Siri');
  assert.equal(siri.isSiriProcess({ name: 'electron.exe', cmd: `"${dev}" "${dir}"` }, dir), true);
  assert.equal(siri.isSiriProcess({ name: 'electron.exe', cmd: '"C:\\OtherApp\\electron.exe" .' }, dir), false, 'unrelated Electron processes are never matched');
  assert.equal(siri.isSiriProcess({ name: 'electron.exe', cmd: '' }, dir), false);
  assert.equal(siri.isSiriProcess({ name: 'node.exe', cmd: `"${dir}\\src\\brain.mjs"` }, dir), false);
  assert.equal(siri.isSiriProcess({ name: 'Siri.exe', cmd: '"D:\\other\\Siri.exe"' }, dir), false);
  assert.equal(siri.isSiriProcess({ name: 'notepad.exe', cmd: dir }, dir), false);
  assert.equal(siri.isSiriProcess({ name: 'electron.exe', cmd: `"${dir}2\\node_modules\\electron\\dist\\electron.exe" .` }, dir), false, 'sibling folders with the same prefix do not match');
  assert.equal(siri.isSiriProcess({ name: 'siri.EXE', cmd: `"${packaged.toUpperCase()}"` }, dir), true, 'Windows paths match case-insensitively');
  assert.equal(siri.isSiriProcess({ name: 'electron.exe', cmd: `"${dev.replaceAll('\\', '/')}" "${dir.replaceAll('\\', '/')}"` }, dir), true, 'forward-slash command lines match too');
});

test('Siri 2.0 tool view reports process and autostart state without faking a switch', () => {
  const running = tools.buildSiriView({ snapshotOk: true, siri: { running: true, variant: 'packaged', taskRegistered: true, taskEnabled: true } });
  assert.equal(running.runtime.tone, 'ok');
  assert.equal(running.runtime.label, '运行中');
  assert.match(running.runtime.detail, /登录自启已启用/);
  assert.deepEqual(running.primary, { kind: 'action', id: 'siri.launch', payload: {}, label: '唤出 Siri' });

  const devRunning = tools.buildSiriView({ snapshotOk: true, siri: { running: true, variant: 'dev', taskRegistered: false, taskEnabled: false } });
  assert.equal(devRunning.runtime.label, '运行中');
  assert.match(devRunning.runtime.detail, /开发回退实例/);
  assert.match(devRunning.runtime.detail, /登录自启未安装/);

  const enabledButStopped = tools.buildSiriView({ snapshotOk: true, siri: { running: false, taskRegistered: true, taskEnabled: true } });
  assert.equal(enabledButStopped.runtime.tone, 'warn');
  assert.equal(enabledButStopped.runtime.label, '未运行');
  assert.equal(enabledButStopped.primary.label, '启动 Siri');

  const notInstalled = tools.buildSiriView({ snapshotOk: true, siri: { running: false, taskRegistered: false, taskEnabled: false } });
  assert.equal(notInstalled.runtime.label, '未启动');
  assert.match(notInstalled.runtime.detail, /install\.ps1/);
  assert.equal(notInstalled.primary.id, 'siri.launch');

  const disabled = tools.buildSiriView({ snapshotOk: true, siri: { running: false, taskRegistered: true, taskEnabled: false } });
  assert.equal(disabled.runtime.label, '已关闭');
  assert.doesNotMatch(disabled.runtime.detail, /install\.ps1/);

  const unknown = tools.buildSiriView({ snapshotOk: false, siri: {} });
  assert.equal(unknown.runtime.label, '状态未知');
  assert.equal(unknown.primary.id, 'siri.launch');

  assert.deepEqual(tools.buildSiriView({ snapshotOk: true, siri: { running: false, variant: 'dev' } }).entries, []);
});

test('Siri migration removes the legacy tool from shipped portal code and registries', () => {
  const repo = path.resolve(here, '..');
  const shipped = [
    'server.mjs',
    'src/actions.mjs',
    'src/catalog.mjs',
    'src/config.mjs',
    'src/power.mjs',
    'src/runtime.mjs',
    'src/scheduled.mjs',
    'src/services.mjs',
    'src/siri.mjs',
    'src/tool-options.mjs',
    'src/tools.mjs',
    'public/assets/app.js',
    'public/assets/icons.js',
    'scripts/snapshot-agent.ps1',
  ];
  for (const rel of shipped) {
    const text = fs.readFileSync(path.join(repo, rel), 'utf8');
    assert.doesNotMatch(text, /lingxi|Lingxi|LINGXI|灵犀/i, `${rel} must not expose the legacy tool`);
  }
  assert.equal(fs.existsSync(path.join(repo, 'src', 'lingxi.mjs')), false, 'the legacy helper module is removed');
  assert.ok(fs.existsSync(path.join(repo, 'src', 'siri.mjs')), 'the Siri helper module exists');
  assert.equal(catalog.getTool('lingxi'), null);
  assert.equal(power.POWER_TARGETS.includes('lingxi'), false);
  assert.equal(power.POWER_TARGETS.includes('siri'), true);
  assert.equal(scheduled.SCHEDULED_META['DSH-Lingxi'], undefined);
  assert.equal(scheduled.SCHEDULED_META['DSH-Siri'].toolId, 'siri');
  assert.equal(Object.hasOwn(scheduled.SCHEDULED_META, 'DSH-Lingxi'), false);
  assert.equal(config.PATHS.siriExe, path.join(config.PATHS.siriDir, 'dist', 'Siri-win32-x64', 'Siri.exe'));
  assert.equal(config.PATHS.siriDevExe, path.join(config.PATHS.siriDir, 'node_modules', 'electron', 'dist', 'electron.exe'));
  assert.ok(config.PATHS.siriDir.endsWith(`${path.sep}siri`), 'the default Siri project directory is the siri folder');
  assert.equal(config.VERSION, '2.0.0', 'DOCK stays on 2.0.0 across the Siri 2.1 / 2.2 copy and docs sync');
  const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
  assert.match(readme, /## 18\. Siri 2\.0 接入/, 'keep the 2.0 heading for the migration/history anchor');
  assert.match(readme, /### Siri 2\.1 更新/);
  assert.match(readme, /### Siri 2\.1 验收记录/);
  assert.match(readme, /### Siri 2\.2 更新/);
  assert.match(readme, /### Siri 2\.2 验收记录/);
  assert.match(readme, /DSH 语音桌面入口/);
  assert.match(readme, /危险操作白名单/);
  assert.match(readme, /motionPreset/);
  assert.match(readme, /7\.26s/);
  assert.match(readme, /极慢 2\.8×/);
  assert.match(readme, /非动画时长/);
});
