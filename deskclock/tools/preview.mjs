#!/usr/bin/env node
// 用 Chrome DevTools Protocol 打开页面：收集控制台日志/异常，并截图。
// 用法: node tools/preview.mjs [url] [out.png] [width] [height]
// 例:   node tools/preview.mjs "http://127.0.0.1:7781/?noSSE=1&t=09:41:07" shots/a.png

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { killCdpGroup, reapStaleCdp } from './reap-cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const url = process.argv[2] || 'http://127.0.0.1:7781/?noSSE=1&t=09:41:07';
const out = path.resolve(ROOT, process.argv[3] || 'shots/preview.png');
const W = Number(process.argv[4] || 1920);
const H = Number(process.argv[5] || 1080);

const port = 9400 + Math.floor(Math.random() * 400);
const profile = path.join(os.tmpdir(), 'dsh-cdp-' + Date.now());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 先回收历史残留（上次被 Ctrl-C / 异常退出时留下的整组 chrome），再开新的。
// 每次运行都顺手自愈，避免像以前那样一天堆几十个无头实例。
await reapStaleCdp({ olderThanMinutes: 15 });

const chrome = spawn(
  CHROME,
  [
    '--headless',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--allow-insecure-localhost',
    `--user-data-dir=${profile}`,
    `--window-size=${W},${H}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let exitCode = 0;
try {
  let ready = false;
  for (let i = 0; i < 240; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      /* not yet */
    }
    await wait(150);
  }
  if (!ready) throw new Error('chrome devtools not reachable on port ' + port);

  const target = await (
    await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })
  ).json();
  const wsUrl = target.webSocketDebuggerUrl;

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const logs = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args || [])
        .map((a) => a.value ?? a.description ?? a.type)
        .join(' ');
      logs.push(`[console.${msg.params.type}] ${text}`);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      logs.push(`[exception] ${d.text} ${d.exception?.description || ''}`);
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params.entry;
      if (e.level === 'error' || e.level === 'warning') logs.push(`[log.${e.level}] ${e.text}`);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  const DPR = Number(process.env.PREVIEW_DPR || 1);
  await send('Emulation.setDeviceMetricsOverride', {
    width: W,
    height: H,
    deviceScaleFactor: DPR,
    mobile: false,
  });

  await send('Page.navigate', { url });
  await wait(2200);

  const preExpr = process.argv[6];
  if (preExpr) {
    await send('Runtime.evaluate', { expression: preExpr });
    await wait(900);
  }

  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, Buffer.from(shot.data, 'base64'));

  // 顺带把 canvas 原始内容也存一份，便于区分「画错」还是「合成错」
  const raw = await send('Runtime.evaluate', {
    expression: `document.getElementById('clock').toDataURL('image/png')`,
    returnByValue: true,
  });
  const rawUrl = raw.result?.value || '';
  if (rawUrl.startsWith('data:image/png;base64,')) {
    const canvasOut = out.replace(/\.png$/i, '-canvas.png');
    await fs.writeFile(canvasOut, Buffer.from(rawUrl.slice(22), 'base64'));
    console.log('canvas saved:', canvasOut);
  }

  const prop = await send('Runtime.evaluate', {
    expression: `(() => {
      const c = document.getElementById('clock');
      const cx = c && c.getContext('2d');
      let lit = 0, maxSum = 0, samples = 0;
      let cornerLit = 0;
      if (cx) {
        const d = cx.getImageData(0, 0, c.width, c.height).data;
        for (let i = 0; i < d.length; i += 4 * 53) {
          const s = d[i] + d[i + 1] + d[i + 2];
          samples++;
          if (s > 12) lit++;
          if (s > maxSum) maxSum = s;
        }
        const cd = cx.getImageData(0, 0, 260, 300).data;
        for (let i = 0; i < cd.length; i += 4) {
          if (cd[i] + cd[i + 1] + cd[i + 2] > 12) cornerLit++;
        }
      }
      return JSON.stringify({
        canvasW: c?.width, canvasH: c?.height,
        cssW: c?.clientWidth, cssH: c?.clientHeight,
        opacity: c?.style.opacity,
        dpr: window.devicePixelRatio,
        innerW: window.innerWidth, innerH: window.innerHeight,
        driftW: document.getElementById('drift')?.clientWidth,
        driftH: document.getElementById('drift')?.clientHeight,
        clockLevel: window.__clock?.level,
        hasClock: !!window.__clock,
        litSamples: lit, samples, maxSum, cornerLit,
      });
    })()`,
    returnByValue: true,
  });

  console.log('saved:', out);
  console.log('pageState:', prop.result?.value);
  if (logs.length) console.log('--- logs ---\n' + logs.join('\n'));
  else console.log('--- logs: none ---');

  ws.close();
} catch (err) {
  console.error('preview failed:', err);
  exitCode = 1;
} finally {
  try {
    chrome.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  // Windows 上只 kill 直接子进程杀不干净：chrome 会 re-exec 出一整组进程
  // （浏览器主进程 / renderer / gpu / utility / crashpad），只死掉一个，其余逃掉。
  // 所以按唯一的 profile 目录名（每个子进程命令行里都带着它）把整组收掉。
  await killCdpGroup(path.basename(profile));
  let removed = false;
  for (let i = 0; i < 10 && !removed; i++) {
    try {
      await fs.rm(profile, { recursive: true, force: true });
      removed = true;
    } catch {
      await wait(200);
    }
  }
  if (!removed) console.error('warn: profile 目录没删掉，可能还有 chrome 占着:', profile);
  process.exit(exitCode);
}
