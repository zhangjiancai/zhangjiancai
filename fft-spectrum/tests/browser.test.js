/*!
 * browser.test.js — 无头 Chrome 的真实页面回归测试（不靠 mock）
 * 运行：node tests/browser.test.js
 *
 * 覆盖：播放测试音从暂停的演示信号自动切到直连分析、440 Hz / 15.7 kHz 读数、
 *      暂停时频谱+瀑布+读数真正冻结、继续后恢复、停止后回演示信号、页面自检。
 */
'use strict';

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const BROWSERS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];
const exe = BROWSERS.find(p => fs.existsSync(p));
if (!exe) { console.error('找不到 Chrome/Edge，无法运行页面回归测试。'); process.exit(2); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0, failed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) { passed++; console.log('  \u2713 ' + name + (detail ? '   ' + detail : '')); }
  else { failed++; failures.push(name + (detail ? '  -> ' + detail : '')); console.log('  \u2717 ' + name + (detail ? '   ' + detail : '')); }
}

const pageUrl = pathToFileURL(path.join(__dirname, '..', 'index.html')).href + '?src=demo';
const profile = path.join(os.tmpdir(), 'fftcut_' + Date.now().toString(36));
fs.mkdirSync(profile, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500);
const child = spawn(exe, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--mute-audio', '--force-device-scale-factor=1',
  '--window-size=1440,900', '--remote-debugging-port=' + port,
  '--user-data-dir=' + profile, 'about:blank'
], { stdio: 'ignore', windowsHide: true });

let ws = null;
let nextId = 0;
const pending = new Map();
function send(method, params) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params: params || {} }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function evaluate(expression, userGesture) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: !!userGesture });
  const res = r.result || {};
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error((d.exception && d.exception.description) || d.text || '页面脚本异常');
  }
  return res.result ? res.result.value : undefined;
}

async function cleanup() {
  try {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' }));
  } catch (e) {}
  await sleep(500);
  try { if (ws) ws.close(); } catch (e) {}
  try { child.kill(); } catch (e) {}
  if (process.platform === 'win32' && child.exitCode === null) {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch (e) {}
  }
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) {}
}

(async function () {
  try {
    let version = null;
    for (let i = 0; i < 60 && !version; i++) {
      try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) version = await r.json(); } catch (e) {}
      if (!version) await sleep(250);
    }
    if (!version) throw new Error('浏览器没有暴露 CDP');
    console.log('browser: ' + version.Browser + '  (' + path.basename(exe) + ')');
    const tab = await (await fetch('http://127.0.0.1:' + port + '/json/new?' + encodeURIComponent(pageUrl), { method: 'PUT' })).json();
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP WebSocket 连接失败')); });
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id).resolve(m); pending.delete(m.id); }
    };
    await send('Page.enable');
    await send('Runtime.enable');

    let ready = false;
    for (let i = 0; i < 60 && !ready; i++) {
      try { ready = await evaluate('!!(window.__app && window.__app.state && window.__app.state.src === "demo" && window.__app.state.running)'); } catch (e) {}
      if (!ready) await sleep(200);
    }
    check('页面加载并进入演示信号', ready);
    if (!ready) throw new Error('页面没有就绪');

    const expr = `(async function () {
      var $ = function (id) { return document.getElementById(id); };
      var a = window.__app, sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
      async function wait(fn, ms) {
        var until = Date.now() + (ms || 5000);
        while (Date.now() < until) { if (fn()) return true; await sleep(80); }
        return false;
      }
      function snap() {
        return { src: a.state.src, paused: a.state.paused, toneOn: a.state.toneOn,
          peaks: a.peaks().map(function (p) { return { freq: +p.freq.toFixed(2), db: +p.db.toFixed(2) }; }),
          pauseLabel: $('btnPause').textContent, toneLabel: $('btnTone').textContent,
          badge: $('specBadge').textContent, err: $('errBox').textContent };
      }
      function frozen(before) {
        return { spec: $('spec').toDataURL() === before.spec, fall: $('fall').toDataURL() === before.fall,
          status: $('statusBox').innerText === before.status, peaks: JSON.stringify(a.peaks()) === before.peaks };
      }
      var out = {};
      await wait(function () { return a.peaks().length >= 7; }, 6000);
      out.initial = snap();

      // 1) 演示模式下按暂停：不只停 FFT，画布和读数也不能再变
      $('btnPause').click();
      await sleep(350);
      var demoBefore = { spec: $('spec').toDataURL(), fall: $('fall').toDataURL(), status: $('statusBox').innerText, peaks: JSON.stringify(a.peaks()) };
      await sleep(800);
      out.demoPause = { ui: snap(), frozen: frozen(demoBefore) };

      // 2) 暂停中直接点播放测试音：应自动解除暂停、切到内置测试音并出现 440 Hz
      $('btnTone').click();
      var toneAppeared = await wait(function () {
        var q = a.peaks();
        return a.state.src === 'tone' && q.length === 1 && Math.abs(q[0].freq - 440) < 6;
      }, 6000);
      await sleep(400);
      out.tone440 = { ui: snap(), appeared: toneAppeared };

      // 3) 滑块移到 15.7 kHz：高频也必须能测到
      $('rngToneF').value = String(Math.round(1000 * Math.log(15700 / 20) / Math.log(1000)));
      $('rngToneF').oninput();
      var highAppeared = await wait(function () {
        var q = a.peaks();
        return q.length === 1 && Math.abs(q[0].freq - 15700) < 40;
      }, 6000);
      await sleep(400);
      out.toneHigh = { ui: snap(), appeared: highAppeared };

      // 4) 测试音播放中暂停：三个读数全冻结，内置测试音增益也降到 0
      $('btnPause').click();
      await sleep(450);
      var toneBefore = { spec: $('spec').toDataURL(), fall: $('fall').toDataURL(), status: $('statusBox').innerText, peaks: JSON.stringify(a.peaks()) };
      var gainPaused = a.audio.gain ? a.audio.gain.gain.value : null;
      await sleep(800);
      out.tonePause = { ui: snap(), frozen: frozen(toneBefore), gainPaused: gainPaused };

      // 5) 继续：应恢复更新并重新读出 15.7 kHz
      $('btnPause').click();
      var toneBack = await wait(function () {
        var q = a.peaks();
        return q.length === 1 && Math.abs(q[0].freq - 15700) < 40;
      }, 6000);
      await sleep(500);
      out.resumed = { ui: snap(), toneBack: toneBack, specChanged: $('spec').toDataURL() !== toneBefore.spec, fallChanged: $('fall').toDataURL() !== toneBefore.fall,
        gainResumed: a.audio.gain ? a.audio.gain.gain.value : null };

      // 6) 停止测试音：回到演示信号；再跑页面自检
      $('btnTone').click();
      var demoBack = await wait(function () { return a.state.src === 'demo' && a.state.toneOn === false && a.peaks().length >= 7; }, 6000);
      await sleep(250);
      out.stopped = { ui: snap(), demoBack: demoBack };
      var st = a.selfTest();
      out.selftest = { passed: st.passed, failed: st.failed };
      out.hint = $('toneHint').textContent.slice(0, 24);
      out.sampleRate = a.analyzer.sampleRate;
      out.audioState = a.audio.ctx ? a.audio.ctx.state : null;
      return JSON.stringify(out);
    })()`;
    const raw = await evaluate(expr, true);
    const r = typeof raw === 'string' ? JSON.parse(raw) : raw;

    const freqs = list => (list || []).map(p => p.freq);
    check('演示信号稳定读出 7 个内置音', r.initial.peaks.length >= 7 && freqs(r.initial.peaks).some(f => Math.abs(f - 110) < 5) && freqs(r.initial.peaks).some(f => Math.abs(f - 15700) < 40), (freqs(r.initial.peaks).join('/')));
    check('暂停：频谱冻结', r.demoPause.frozen.spec && r.demoPause.ui.paused);
    check('暂停：瀑布图冻结', r.demoPause.frozen.fall);
    check('暂停：状态栏/峰值表冻结，按钮变为“继续”', r.demoPause.frozen.status && r.demoPause.frozen.peaks && r.demoPause.ui.pauseLabel === '继续' && r.demoPause.ui.badge.indexOf('已暂停') >= 0);
    check('暂停中点播放测试音：自动切到内置测试音并解除暂停', r.tone440.appeared && r.tone440.ui.src === 'tone' && r.tone440.ui.toneOn && !r.tone440.ui.paused, JSON.stringify(r.tone440.ui.peaks));
    check('440 Hz 读数与 −24 dBFS 设定相符', r.tone440.ui.peaks.length === 1 && Math.abs(r.tone440.ui.peaks[0].freq - 440) < 6 && Math.abs(r.tone440.ui.peaks[0].db + 24) < 1, JSON.stringify(r.tone440.ui.peaks[0]));
    check('15.7 kHz 高频读数正确（不再受演示/暂停影响）', r.toneHigh.appeared && r.toneHigh.ui.peaks.length === 1 && Math.abs(r.toneHigh.ui.peaks[0].freq - 15700) < 40 && Math.abs(r.toneHigh.ui.peaks[0].db + 24) < 1.2, JSON.stringify(r.toneHigh.ui.peaks[0]));
    check('测试音暂停：频谱/瀑布/状态/峰值表全部冻结', r.tonePause.frozen.spec && r.tonePause.frozen.fall && r.tonePause.frozen.status && r.tonePause.frozen.peaks);
    check('测试音暂停：内置测试音增益降到 0（不继续响）', typeof r.tonePause.gainPaused === 'number' && r.tonePause.gainPaused < 0.001, String(r.tonePause.gainPaused));
    check('继续后恢复更新并读回 15.7 kHz', r.resumed.toneBack && r.resumed.specChanged && r.resumed.fallChanged && typeof r.resumed.gainResumed === 'number' && r.resumed.gainResumed > 0.02, 'gain=' + r.resumed.gainResumed);
    check('停止测试音后回到演示信号', r.stopped.demoBack && r.stopped.ui.src === 'demo' && !r.stopped.ui.toneOn && r.stopped.ui.toneLabel.indexOf('播放') >= 0);
    check('页面内自检 13/13 通过', r.selftest.passed === 13 && r.selftest.failed === 0, r.selftest.passed + '/' + (r.selftest.passed + r.selftest.failed));
    check('无页面错误提示 / AudioContext 在运行', !r.tone440.ui.err && r.audioState === 'running', 'ctx=' + r.audioState);
    check('实测采样率 48000 Hz', r.sampleRate === 48000, String(r.sampleRate));
  } catch (e) {
    check('页面回归测试执行完成', false, e && e.message ? e.message : String(e));
  } finally {
    await cleanup();
  }
  console.log('\n================================================================');
  console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  if (failures.length) { console.log('失败项：'); failures.forEach(f => console.log('  - ' + f)); }
  console.log('================================================================');
  process.exit(failed ? 1 : 0);
})();
