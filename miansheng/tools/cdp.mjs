/* CDP driver: node tools/cdp.mjs <url> [expr|@file] [shot.png] [width] [height] [waitMs]
 * env: CDP_FLAGS="--use-fake-device-for-media-stream|--use-fake-ui-for-media-stream|..."
 *      CDP_FULL=1  CDP_MOBILE=1  CDP_LOG=1
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];
const exe = BROWSERS.find((p) => fs.existsSync(p));
if (!exe) { console.error('no Chrome/Edge'); process.exit(2); }

const url = process.argv[2];
let expr = process.argv[3] || '';
if (expr.startsWith('@')) expr = fs.readFileSync(expr.slice(1), 'utf8');
expr = expr.trim();
const shot = process.argv[4] || '';
const width = Number(process.argv[5] || 0);
const height = Number(process.argv[6] || 0);
const waitMs = Number(process.argv[7] || 1500);
const mobile = process.env.CDP_MOBILE === '1';
const full = process.env.CDP_FULL === '1';
const logConsole = process.env.CDP_LOG === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const profile = path.join(os.tmpdir(), 'miansheng_cdp_' + Date.now().toString(36));
  fs.mkdirSync(profile, { recursive: true });
  const extra = (process.env.CDP_FLAGS || '').split('|').filter(Boolean);
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--force-device-scale-factor=1',
    '--window-size=1440,1000', '--remote-debugging-port=0',
    '--user-data-dir=' + profile
  ].concat(extra).concat(['about:blank']);
  const child = spawn(exe, args, { stdio: 'ignore', windowsHide: true });

  // 端口冲突曾让新测试连到残留旧浏览器、读到旧缓存；让 Chrome 自选空闲端口，
  // 再从 profile 的 DevToolsActivePort 读出来，避免固定端口碰撞。
  let port = 0, version = null;
  for (let i = 0; i < 100 && !version; i++) {
    try {
      if (!port) {
        const line = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0];
        port = Number(line);
      }
      if (!port) throw new Error('no port yet');
      const r = await fetch('http://127.0.0.1:' + port + '/json/version');
      if (r.ok) version = await r.json();
    } catch { /* retry */ }
    if (!version) await sleep(250);
  }
  if (!version) { console.error('browser did not expose CDP'); child.kill(); process.exit(3); }
  console.log('browser: ' + version.Browser);

  const base = 'http://127.0.0.1:' + port;
  const target = await (await fetch(base + '/json/new?' + encodeURIComponent(url), { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (logConsole && m.method === 'Runtime.consoleAPICalled') {
      console.log('[console.' + m.params.type + ']', m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (logConsole && m.method === 'Runtime.exceptionThrown') {
      console.log('[page exception]', m.params.exceptionDetails?.text, m.params.exceptionDetails?.exception?.description || '');
    }
  };
  const send = (method, params = {}) => {
    const i = ++id;
    ws.send(JSON.stringify({ id: i, method, params }));
    return new Promise((res) => pending.set(i, res));
  };

  await send('Page.enable');
  await send('Runtime.enable');
  if (width && height) {
    await send('Emulation.setDeviceMetricsOverride', {
      width, height, deviceScaleFactor: mobile ? 2 : 1, mobile,
      screenWidth: width, screenHeight: height
    });
  }
  await sleep(waitMs);

  if (process.env.CDP_OFFLINE === '1') {
    await send('Network.enable');
    await send('Network.emulateNetworkConditions', {
      offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0
    });
    await send('Page.reload', { ignoreCache: false });
    await sleep(2600);
  }

  if (expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
    const res = r.result || {};
    if (res.exceptionDetails) {
      console.log('PAGE EXCEPTION: ' + JSON.stringify(res.exceptionDetails).slice(0, 2000));
    } else {
      console.log('EVAL: ' + (typeof res.result?.value === 'string' ? res.result.value : JSON.stringify(res.result?.value)));
    }
  }
  if (shot) {
    const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full, fromSurface: true });
    if (s.result?.data) {
      fs.writeFileSync(shot, Buffer.from(s.result.data, 'base64'));
      console.log('screenshot: ' + shot + ' ' + fs.statSync(shot).size + ' bytes');
    } else console.log('screenshot failed: ' + JSON.stringify(s).slice(0, 400));
  }
  try { ws.close(); } catch { /* noop */ }
  // Chrome 可能把根进程转交给自己的子进程，child.pid 先退出；按唯一 profile 名
  // 清掉所有 Chrome 进程，既不会留下孤儿，也不会碰到用户的正常 Chrome。
  const tag = path.basename(profile);
  const ps = "$tag='" + tag + "'; Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -like ('*' + $tag + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'ignore', windowsHide: true, timeout: 15000
    });
  } catch { /* noop */ }
  try { child.kill(); } catch { /* noop */ }
  await sleep(700);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* noop */ }
  process.exit(0);
})().catch((e) => { console.error('FATAL ' + e.message); process.exit(1); });
