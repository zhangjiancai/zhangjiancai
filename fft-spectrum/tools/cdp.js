/* tools/cdp.js — 用 CDP 驱动无头浏览器验证页面（不依赖 --virtual-time-budget）
 * 用法：node tools/cdp.js <url> [evalExpression] [screenshotPath]
 */
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
];
const exe = BROWSERS.find(p => fs.existsSync(p));
const url = process.argv[2];
// 第三个参数：内联表达式，或 "@路径" 表示从文件读取（避免 shell 转义/展开问题）
let expr = process.argv[3] || '';
if (expr.startsWith('@')) expr = fs.readFileSync(expr.slice(1), 'utf8');
expr = expr.trim();
const shot = process.argv[4] || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async function () {
  if (!exe) { console.error('no browser'); process.exit(2); }
  const profile = path.join(os.tmpdir(), 'fftcdp_' + Date.now().toString(36));
  fs.mkdirSync(profile, { recursive: true });
  const port = 9400 + (process.pid % 300);
  const extra = (process.env.CDP_FLAGS || '').split('|').filter(Boolean);
  const child = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--mute-audio', '--force-device-scale-factor=1',
    '--window-size=1680,1000', '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile
  ].concat(extra).concat(['about:blank']), { stdio: 'ignore', windowsHide: true });

  const base = 'http://127.0.0.1:' + port;
  let version = null;
  for (let i = 0; i < 60 && !version; i++) {
    try { const r = await fetch(base + '/json/version'); if (r.ok) version = await r.json(); } catch (e) {}
    if (!version) await sleep(250);
  }
  if (!version) { console.error('browser did not expose CDP'); child.kill(); process.exit(3); }
  console.log('browser: ' + version.Browser + '  (' + path.basename(exe) + ')');

  const t = await (await fetch(base + '/json/new?' + encodeURIComponent(url), { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = e => rej(new Error('ws error')); });
  let id = 0; const pending = new Map();
  ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params: params || {} })); return new Promise(res => pending.set(i, res)); };

  await send('Page.enable');
  await send('Runtime.enable');
  await sleep(1200);

  if (expr) {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: process.env.CDP_USER_GESTURE === '1' });
    const res = r.result || {};
    if (res.exceptionDetails) console.log('PAGE EXCEPTION: ' + JSON.stringify(res.exceptionDetails).slice(0, 1200));
    else console.log('EVAL: ' + (typeof res.result.value === 'string' ? res.result.value : JSON.stringify(res.result.value)));
  }
  if (shot) {
    const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (s.result && s.result.data) { fs.writeFileSync(shot, Buffer.from(s.result.data, 'base64')); console.log('screenshot: ' + shot + ' ' + fs.statSync(shot).size + ' bytes'); }
    else console.log('screenshot failed: ' + JSON.stringify(s).slice(0, 300));
  }
  // 先让浏览器自己正常退出，再补一刀进程树：只 child.kill() 会留下无头
  // Chrome 的渲染/音频子进程，持续占 CPU，还会让性能测试偶发失败。
  try { ws.send(JSON.stringify({ id: ++id, method: 'Browser.close' })); } catch (e) {}
  try { ws.close(); } catch (e) {}
  await sleep(500);
  child.kill();
  if (process.platform === 'win32' && child.exitCode === null) {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (e) {}
  }
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) {}
  process.exit(0);
})().catch(e => { console.error('FATAL ' + e.message); process.exit(1); });
