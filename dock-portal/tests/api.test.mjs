import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-api-'));

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('portal API end-to-end (isolated instance)', { timeout: 90000 }, async (t) => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let stdout = '';
  let stderr = '';
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, DOCK_DATA_DIR: tmpDir, DOCK_PORT: String(port), DOCK_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  let healthy = false;
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        healthy = true;
        break;
      }
    } catch {
      /* still booting */
    }
    await sleep(150);
  }
  assert.ok(healthy, `server did not become healthy. stdout=${stdout.slice(-600)} stderr=${stderr.slice(-600)}`);

  t.after(async () => {
    child.kill();
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2500)]);
    await sleep(300);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch {
      /* best effort */
    }
  });

  const key = fs.readFileSync(path.join(tmpDir, 'access-key.txt'), 'utf8').trim();
  const json = async (pathname, { method = 'GET', body, cookie = '', csrf = '', redirect = 'follow' } = {}) => {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (csrf) headers['X-Dock-CSRF'] = csrf;
    const res = await fetch(`${base}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect,
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* non-json */ }
    return { res, text, data: parsed };
  };

  // --- public surface ---
  let r = await json('/api/health');
  assert.equal(r.res.status, 200);
  assert.equal(r.data.app, 'dock');
  assert.equal(r.data.version, '2.0.0');
  r = await json('/api/me');
  assert.equal(r.data.authenticated, false);
  assert.equal(r.data.brand.name, '渡口');
  assert.equal(r.data.csrf, undefined, 'unauthenticated /api/me must not leak a CSRF token');
  r = await json('/api/dashboard');
  assert.equal(r.res.status, 401);
  r = await json('/api/energy');
  assert.equal(r.res.status, 401);
  r = await json('/api/actions', { method: 'POST', body: { action: 'clock.restart' } });
  assert.equal(r.res.status, 401);
  r = await json('/api/actions', { method: 'POST', body: { action: 'siri.launch' } });
  assert.equal(r.res.status, 401, 'launching Siri requires a signed-in session');

  // --- login: wrong key then right key ---
  r = await json('/api/auth/login', { method: 'POST', body: { key: 'DOCK-AAAA-BBBB-CCCC-DDDD' } });
  assert.equal(r.res.status, 401);
  assert.match(r.data.error, /口令不正确/);
  r = await json('/api/auth/login', { method: 'POST', body: { key } });
  assert.equal(r.res.status, 200);
  assert.equal(r.data.ok, true);
  const setCookies = r.res.headers.getSetCookie();
  assert.ok(setCookies.length >= 1, 'login must set a cookie');
  assert.match(setCookies[0], /HttpOnly/);
  assert.match(setCookies[0], /SameSite=Lax/);
  const cookie = setCookies[0].split(';')[0];
  const csrf = r.data.csrf;
  assert.ok(csrf && csrf.length >= 20);

  // --- dashboard has real state and never shipped the DSH token ---
  r = await json('/api/dashboard', { cookie });
  assert.equal(r.res.status, 200);
  const dashboard = r.data;
  assert.equal(dashboard.summary.toolsTotal, 10);
  assert.equal(dashboard.summary.servicesTotal, 10);
  assert.equal(dashboard.tools.length, 10);
  assert.equal(dashboard.services.length, 10);
  assert.equal(dashboard.tasks.length, 28, 'all self-authored scheduled tasks are exposed');
  const scheduledByName = new Map(dashboard.tasks.map((task) => [task.name, task]));
  assert.equal(scheduledByName.get('DSH-Personal-Portal').control, 'self');
  assert.equal(scheduledByName.get('DSH-Web-GUI').control, 'tool');
  assert.equal(scheduledByName.get('DSH-Web-LAN-TLS').control, 'service');
  assert.equal(scheduledByName.get('DSH-Prune-WslCrashes').control, 'schedule');
  assert.equal(scheduledByName.get('DSH-Auto-Update-Once').control, 'readonly');
  assert.equal(scheduledByName.get('DSH-Auto-Update').control, 'tool');
  assert.equal(scheduledByName.get('DSH-Auto-Update').toolId, 'updates');
  assert.equal(scheduledByName.get('DSH-Auto-Update').triggerKind, 'weekly');
  assert.equal(scheduledByName.get('DSH-UPS-Watcher').control, 'tool');
  assert.equal(scheduledByName.get('DSH-UPS-Watcher').toolId, 'ups');
  assert.equal(scheduledByName.get('DSH-Siri').control, 'tool');
  assert.equal(scheduledByName.get('DSH-Siri').toolId, 'siri');
  assert.equal(scheduledByName.get('DSH-Siri').triggerKind, 'logon');
  assert.equal(scheduledByName.get('DSH-MianSheng-MorningReport').control, 'schedule');
  assert.equal(scheduledByName.get('DSH-MianSheng-MorningReport').triggerKind, 'daily');
  assert.equal(scheduledByName.get('DSH-MianSheng-BackgroundWatch').control, 'schedule');
  assert.equal(scheduledByName.get('DSH-MianSheng-BackgroundWatch').triggerKind, 'logon');
  for (const task of dashboard.tasks) {
    for (const key of ['name', 'displayName', 'description', 'group', 'scheduleText', 'control', 'statusKind', 'statusLabel', 'canRunNow', 'canToggle']) {
      assert.ok(Object.hasOwn(task, key), `scheduled task ${task.name} exposes ${key}`);
    }
  }
  assert.equal(typeof dashboard.host.metrics, 'object');
  assert.equal(typeof dashboard.host.hostname, 'string');
  assert.equal(dashboard.autostart.length, 0, 'legacy autostart grouping is replaced by per-tool power');
  assert.equal(typeof dashboard.summary.servicesEnabled, 'number');
  for (const tool of dashboard.tools) {
    assert.ok(tool.power && tool.power.targetId === tool.id, `${tool.id} exposes its power target`);
    assert.equal(typeof tool.power.on, 'boolean');
    assert.ok(tool.power.offConfirm.length > 8);
    assert.ok(tool.settings && typeof tool.settings === 'object', `${tool.id} exposes its settings`);
  }
  assert.equal(dashboard.tools.find((tool) => tool.id === 'clock').settings.overrideMinutes, 120);
  assert.equal(dashboard.tools.find((tool) => tool.id === 'spectrum').primary.url, '/apps/spectrum/?src=mic');
  assert.equal(dashboard.services.find((service) => service.id === 'lan-tls').power.targetId, 'lan-tls');
  assert.equal(dashboard.services.find((service) => service.id === 'ups').power.targetId, 'ups');
  const upsTool = dashboard.tools.find((tool) => tool.id === 'ups');
  assert.ok(upsTool);
  assert.equal(upsTool.power.targetId, 'ups');
  assert.equal(upsTool.settings.lowBatteryPercent, 30);
  const siriTool = dashboard.tools.find((tool) => tool.id === 'siri');
  assert.ok(siriTool, 'Siri is exposed on the dashboard');
  assert.equal(siriTool.en, 'SIRI');
  assert.equal(siriTool.category, 'desktop');
  assert.equal(siriTool.power.targetId, 'siri');
  assert.equal(typeof siriTool.power.on, 'boolean');
  assert.equal(typeof siriTool.settings.autostartRegistered, 'boolean');
  assert.equal(typeof siriTool.settings.autostartEnabled, 'boolean');
  assert.equal(siriTool.icon, 'siri');
  assert.match(siriTool.description, /语音唤醒说 Siri/);
  assert.match(siriTool.description, /自动隐藏/);
  assert.match(siriTool.description, /可扩展技能/);
  assert.match(siriTool.description, /DSH 语音桌面入口/);
  assert.match(siriTool.description, /外放提示音隔离/);
  assert.match(siriTool.description, /本地快速通道/);
  assert.match(siriTool.description, /PowerShell/);
  assert.match(siriTool.description, /四档动画速率/);
  assert.match(siriTool.description, /默认很慢 1\.9×/);
  assert.match(siriTool.description, /Siri 面板底部/);
  assert.match(siriTool.description, /托盘/);
  assert.match(siriTool.longDescription, /桌面智能体预设/);
  assert.match(siriTool.longDescription, /舒缓 1\.4×/);
  assert.match(siriTool.longDescription, /极慢 2\.8×/);
  assert.match(siriTool.longDescription, /motionPreset/);
  assert.ok(siriTool.capabilities.some((item) => /真正操作电脑/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /标准 1\.0×/.test(item) && /极慢 2\.8×/.test(item)));
  assert.ok(siriTool.capabilities.some((item) => /motionPreset/.test(item)));
  assert.equal(dashboard.tools.find((tool) => tool.id === 'lingxi'), undefined, 'the legacy tool id is no longer exposed');
  assert.deepEqual(siriTool.primary, { kind: 'action', id: 'siri.launch', payload: {}, label: siriTool.power.on ? '唤出 Siri' : '启动 Siri' });
  assert.equal(dashboard.services.find((service) => service.id === 'siri').power.targetId, 'siri');
  assert.equal(dashboard.services.find((service) => service.id === 'siri').name, 'Siri');
  assert.equal(dashboard.services.find((service) => service.id === 'lingxi'), undefined);
  const dsh = dashboard.tools.find((tool) => tool.id === 'dsh');
  assert.ok(dsh.primary.url.startsWith('/go/dsh?via='));
  for (const entry of dsh.entries) {
    assert.ok(entry.url.startsWith('/go/dsh?via='), 'DSH entries must use the authenticated redirect, not raw token URLs');
    assert.equal(entry.url.includes('token='), false);
  }
  assert.equal(r.text.includes('token='), false, 'dashboard response must not contain a raw DSH token');
  const ports = dashboard.clock.port;
  assert.ok(ports === null || (Number.isInteger(ports) && ports > 0));

  // --- preference changes require CSRF ---
  r = await json('/api/preferences', { method: 'PATCH', cookie, body: { theme: 'light' } });
  assert.equal(r.res.status, 403);
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf: 'wrong', body: { theme: 'light' } });
  assert.equal(r.res.status, 403);
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { theme: 'light', accent: 'jade' } });
  assert.equal(r.res.status, 200);
  assert.equal(r.data.preferences.theme, 'light');
  assert.equal(r.data.preferences.accent, 'jade');
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { theme: 'neon' } });
  assert.equal(r.res.status, 400);
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { pinned: ['dsh', 'clock'] } });
  assert.equal(r.res.status, 200);
  assert.deepEqual(r.data.preferences.pinned, ['dsh', 'clock']);
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { refreshSeconds: 0 } });
  assert.equal(r.res.status, 200);
  assert.equal(r.data.preferences.refreshSeconds, 0, '0 means manual refresh only');
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { refreshSeconds: 301 } });
  assert.equal(r.res.status, 400);
  r = await json('/api/preferences', { method: 'PATCH', cookie, csrf, body: { refreshSeconds: 30 } });
  assert.equal(r.res.status, 200);
  r = await json('/api/dashboard', { cookie });
  assert.equal(r.data.tools.find((tool) => tool.id === 'clock').pinned, true);
  assert.equal(r.data.tools.find((tool) => tool.id === 'sleep').pinned, false);

  // --- action endpoint validation (no live system mutation here) ---
  r = await json('/api/actions', { method: 'POST', cookie, body: { action: 'does.not.exist' } });
  assert.equal(r.res.status, 403, 'mutations without CSRF are rejected first');
  r = await json('/api/actions', { method: 'POST', cookie, body: { action: 'siri.launch' } });
  assert.equal(r.res.status, 403, 'launching Siri requires CSRF even with a valid session');
  r = await json('/api/actions', { method: 'POST', cookie, body: { action: 'power.set', payload: { target: 'siri', on: true } } });
  assert.equal(r.res.status, 403, 'the Siri power switch requires CSRF even with a valid session');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'does.not.exist' } });
  assert.equal(r.res.status, 404);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'clock.override', payload: { level: 0.123 } } });
  assert.equal(r.res.status, 400);
  assert.match(r.data.error, /亮度档位/);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'lockbright.save', payload: { night_start: '25:00' } } });
  assert.equal(r.res.status, 400);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'power.set', payload: { target: 'does-not-exist', on: true } } });
  assert.equal(r.res.status, 400);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'power.set', payload: { target: 'dsh', on: 'yes' } } });
  assert.equal(r.res.status, 400, 'switch state must be a boolean and must not touch DSH');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'power.set', payload: { target: 'siri', on: 'yes' } } });
  assert.equal(r.res.status, 400, 'the Siri switch must reject non-boolean values before touching any process');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'tool.saveSettings', payload: { tool: 'clock', settings: { overrideMinutes: 5 } } } });
  assert.equal(r.res.status, 400);
  assert.match(r.data.error, /15–480/);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'tool.saveSettings', payload: { tool: 'wechat', settings: { maxChars: 20 } } } });
  assert.equal(r.res.status, 400);
  assert.match(r.data.error, /100–2000/);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'tool.saveSettings', payload: { tool: 'ups', settings: { lowBatteryPercent: 5 } } } });
  assert.equal(r.res.status, 400);
  assert.match(r.data.error, /10–90/);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'Nope.Nope', action: 'enable' } } });
  assert.equal(r.res.status, 404, 'unknown scheduled tasks are rejected');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'DSH-Prune-WslCrashes', action: 'explode' } } });
  assert.equal(r.res.status, 400);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'DSH-Auto-Update-Once', action: 'run' } } });
  assert.equal(r.res.status, 403, 'DSH auto-update tasks are deliberately read-only');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'DSH-Auto-Update', action: 'disable' } } });
  assert.equal(r.res.status, 409, 'weekly DSH updates are managed by the shared auto-update tool');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'DSH-Web-GUI', action: 'disable' } } });
  assert.equal(r.res.status, 409, 'tool-managed tasks cannot be disabled from the scheduled page');
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'schedule.set', payload: { name: 'DSH-Personal-Portal', action: 'disable' } } });
  assert.equal(r.res.status, 409, 'the portal protects its own watchdog');

  // --- Windows services: authenticated on-demand list, validation and protected guard ---
  r = await json('/api/windows/services');
  assert.equal(r.res.status, 401);
  r = await json('/api/windows/services', { cookie });
  assert.equal(r.res.status, 200, `Windows services list unavailable: ${r.text.slice(0, 200)}`);
  assert.ok(Array.isArray(r.data.services) && r.data.services.length >= 100);
  assert.ok(r.data.services.some((svc) => svc.name === 'Schedule' && svc.critical === true));
  assert.ok(r.data.services.some((svc) => svc.name === 'PrintNotify' && typeof svc.state === 'string'));
  for (const svc of r.data.services.slice(0, 10)) {
    for (const key of ['name', 'displayName', 'description', 'state', 'startMode', 'delayedAutoStart', 'acceptStop', 'critical']) {
      assert.ok(Object.hasOwn(svc, key), `service record has ${key}`);
    }
  }
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'winservice.control', payload: { name: 'PrintNotify', action: 'explode' } } });
  assert.equal(r.res.status, 400);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'winservice.control', payload: { name: 'PrintNotify', action: 'setstartmode', startMode: 'sometimes' } } });
  assert.equal(r.res.status, 400);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'winservice.control', payload: { name: 'Schedule', action: 'stop' } } });
  assert.equal(r.res.status, 428, 'critical services must not stop without typed confirmation');
  assert.match(r.data.error, /Schedule/);
  r = await json('/api/actions', { method: 'POST', cookie, csrf, body: { action: 'winservice.control', payload: { name: 'Schedule', action: 'stop', confirmName: 'Scheduler' } } });
  assert.equal(r.res.status, 428, 'typed confirmation must match the service name exactly');

  // --- DSH redirect: auth stays on the portal; the rotating token is only used server-side ---
  r = await fetch(`${base}/go/dsh?via=http`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location') || '', /^\/\?next=/);
  r = await fetch(`${base}/go/dsh?via=http`, { headers: { Cookie: cookie }, redirect: 'manual' });
  assert.equal(r.status, 302);
  const target = r.headers.get('location') || '';
  assert.ok(target.startsWith('http'), 'authenticated DSH redirect should go to the real DSH URL');
  // Do not print target: it contains the rotating token.

  // --- static files, CSP, path traversal and embed route ---
  r = await json('/');
  assert.equal(r.res.status, 200);
  assert.match(r.text, /渡口 DOCK/);
  assert.match(r.res.headers.get('content-security-policy') || '', /script-src 'self'/);
  r = await json('/assets/app.js');
  assert.equal(r.res.status, 200);
  assert.match(r.res.headers.get('content-type') || '', /javascript/);
  r = await json('/assets/..%2f..%2fserver.mjs');
  assert.ok([400, 404].includes(r.res.status), 'encoded traversal must not expose server source');
  r = await json('/server.mjs');
  assert.equal(r.res.status, 404);
  r = await fetch(`${base}/apps/spectrum/`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location') || '', /^\/\?next=%2Fapps%2Fspectrum%2F/);
  r = await fetch(`${base}/apps/spectrum/`, { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy') || '', /unsafe-inline/);
  const fftHtml = await r.text();
  assert.match(fftHtml, /DOCTYPE|<!doctype html>/i);
  r = await fetch(`${base}/apps/spectrum/dsp.js`, { headers: { Cookie: cookie } });
  assert.equal(r.status, 200);
  r = await fetch(`${base}/apps/spectrum/README.md`, { headers: { Cookie: cookie } });
  assert.equal(r.status, 404, 'only the whitelisted FFT files are served');

  // --- logout clears the cookie ---
  r = await json('/api/auth/logout', { method: 'POST', cookie, body: {} });
  assert.equal(r.res.status, 403);
  r = await json('/api/auth/logout', { method: 'POST', cookie, csrf, body: {} });
  assert.equal(r.res.status, 200);
  assert.match(r.res.headers.getSetCookie().join(';'), /Max-Age=0/);
});
