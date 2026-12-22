#!/usr/bin/env node
/**
 * scrcpy 控制协议触控真机自测（不依赖截图，用窗口焦点变化证明注入生效）
 * =====================================================================
 * 场景（Note20 DeX，display 2）：
 *   1. 记录 display 2 当前焦点；若不是 DeX 桌面则先用 adb input BACK 归位（测试前置，非被测路径）；
 *   2. 启动 scrcpy 会话（ScrcpyVideoSource，display_id=2），等 video/control 就绪；
 *   3. 用我们的 scrcpy control 消息 tap DeX 桌面上的 Browser 图标；
 *   4. 读 display 2 焦点：变成 com.sec.android.app.sbrowser → 触控注入 PASS；
 *   5. 用我们的 scrcpy control 发 KEYCODE_BACK：焦点回到 desktoplauncher → 按键注入 PASS。
 *
 * 用法:
 *   node tests/scrcpy-touch-test.mjs --display-id=2 --tap=85,45
 *   node tests/scrcpy-touch-test.mjs --display-id=2 --tap=85,45 --expect-app=com.sec.android.app.sbrowser
 */

import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ScrcpyVideoSource } from '../scrcpy-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RELAY_ROOT = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const note = (m) => console.log(`      ${m}`);

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { opts.help = true; continue; }
    if (!a.startsWith('--')) continue;
    let [k, ...rest] = a.slice(2).split('=');
    opts[k] = rest.length ? rest.join('=') : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
  }
  return opts;
}

function loadCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(RELAY_ROOT, 'config.json'), 'utf8')); } catch { return {}; }
}

function adb(adbPath, serial, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(adbPath, ['-s', serial, ...args], { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => resolve({
      ok: !err, error: err ? err.message : null, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''),
    }));
  });
}

/** 解析 dumpsys window displays 中指定 display 的 mCurrentFocus / mFocusedApp */
async function readFocus(adbPath, serial, displayId) {
  const r = await adb(adbPath, serial, ['shell', `dumpsys window displays | grep -A14 'Display: mDisplayId=${displayId}' | grep -E 'mCurrentFocus|mFocusedApp'`]);
  const out = (r.stdout || '').trim();
  const focus = out.match(/mCurrentFocus=([^\n]+)/)?.[1]?.trim() ?? null;
  const app = out.match(/mFocusedApp=([^\n]+)/)?.[1]?.trim() ?? null;
  const pkg = (focus || app || '').match(/u0 ([A-Za-z0-9_.]+)\//)?.[1] ?? null;
  return { raw: out, focus, app, pkg };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法: node tests/scrcpy-touch-test.mjs [--display-id=2] [--tap=85,45] [--expect-app=com.sec.android.app.sbrowser]');
    return;
  }
  const cfg = loadCfg();
  const sc = cfg.scrcpy ?? {};
  const adbPath = opts.adb || sc.adbPath || 'adb';
  const serial = opts.serial || sc.serial;
  const displayId = Number(opts['display-id'] ?? sc.displayId ?? 0);
  const tap = String(opts.tap ?? '85,45').split(',').map(Number);
  const expectApp = opts['expect-app'] ?? 'com.sec.android.app.sbrowser';
  const launcherPkg = 'com.sec.android.app.desktoplauncher';

  note(`目标: serial=${serial} display_id=${displayId} tap=(${tap.join(',')}) 期望打开=${expectApp}`);

  // --- 前置：确保 DeX 桌面在前台（用 adb input 归位，这个不是被测路径）---
  let f = await readFocus(adbPath, serial, displayId);
  note(`初始焦点: ${f.pkg ?? '(未知)'}`);
  for (let i = 0; i < 3 && f.pkg !== launcherPkg; i++) {
    await adb(adbPath, serial, ['shell', `input -d ${displayId} keyevent BACK`]);
    await sleep(800);
    f = await readFocus(adbPath, serial, displayId);
  }
  check('前置：DeX 桌面在前台', f.pkg === launcherPkg, f.pkg ?? 'unknown');

  const source = new ScrcpyVideoSource({
    adbPath,
    serial,
    jarPath: sc.jarPath,
    remoteJar: sc.remoteJar,
    version: sc.serverVersion,
    displayId,
    maxSize: Number(sc.maxSize ?? 1920),
    maxFps: Number(sc.maxFps ?? 30),
    videoBitRate: Number(sc.videoBitRate ?? 8000000),
    socketPortBase: Number(sc.socketPortBase ?? 27190),
    scid: sc.scid,
    serverLogLevel: opts['server-log'] || 'info',
    gopCacheBytes: Number(sc.gopCacheBytes ?? 32 * 1024 * 1024),
  }, (level, ...args) => {
    if (level === 'debug' && !opts.verbose && !opts['server-log']) return;
    console.log(`${level === 'info' ? '' : `[${level.toUpperCase()}] `}${args.join(' ')}`);
  });

  try {
    source.start();
    const meta = await Promise.race([source.ready(), sleep(15000).then(() => null)]);
    if (!meta) throw new Error('scrcpy codec meta 超时');
    note(`会话就绪: ${meta.width}x${meta.height} "${meta.deviceName}"`);
    await sleep(1200); // 等首帧/控制器就绪

    // --- 测试 1：touch tap 打开 Browser ---
    const r1 = source.injectTouch({ a: 'down', x: tap[0], y: tap[1] });
    await sleep(50);
    const r2 = source.injectTouch({ a: 'up', x: tap[0], y: tap[1] });
    note(`注入 tap: down=${JSON.stringify(r1)} up=${JSON.stringify(r2)}`);
    await sleep(2000);
    f = await readFocus(adbPath, serial, displayId);
    note(`tap 后焦点: ${f.pkg ?? '(未知)'}  [${f.focus ?? ''}]`);
    check('scrcpy control 触控注入生效（DeX 打开 Browser）', f.pkg === expectApp, `焦点=${f.pkg}`);

    // --- 测试 2：key BACK 回到桌面 ---
    const rk = source.injectKey({ k: 'back' });
    note(`注入 BACK: ${JSON.stringify(rk)}`);
    await sleep(1800);
    f = await readFocus(adbPath, serial, displayId);
    note(`BACK 后焦点: ${f.pkg ?? '(未知)'}`);
    check('scrcpy control 按键注入生效（BACK 回 DeX 桌面）', f.pkg === launcherPkg, `焦点=${f.pkg}`);
  } catch (err) {
    check('scrcpy 触控测试异常', false, err.message);
  } finally {
    try { await source.stop(); } catch { /* ignore */ }
    const failed = results.filter((r) => !r.ok);
    console.log('\n---------------- scrcpy 触控测试汇总 ----------------');
    console.log(`检查项: ${results.length}，通过: ${results.length - failed.length}，失败: ${failed.length}`);
    for (const x of failed) console.log(`  FAIL: ${x.name}${x.detail ? ` (${x.detail})` : ''}`);
    console.log(failed.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
    process.exit(failed.length === 0 ? 0 : 1);
  }
}

main().catch((err) => { console.error('异常:', err?.stack ?? err); process.exit(1); });
