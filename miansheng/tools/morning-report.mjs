#!/usr/bin/env node
/* morning-report.mjs — 每天固定时间把昨晚的手表睡眠报告发到微信。
 *
 * 触发：Windows 计划任务 DSH-MianSheng-MorningReport（由 tools/install-morning-report-task.ps1 注册）。
 * 流程：
 *   1. 读取 Mi Fitness 手表睡眠记录（WatchBridge），只选起床时间在今天的主睡眠（≥60 分钟，忽略午睡）；
 *   2. 当天记录还没同步时，在 waitMinutes（默认 180 分钟）内每 pollSeconds（默认 120 秒）重试；
 *   3. 读取米家卧室环境（失败不阻塞），生成 1080×1400 报告 PNG（headless Chrome）与文字摘要；
 *   4. 经本机微信桥发送；若 context_token 不新鲜，把文字摘要写入桥接 outbox，等用户下一条微信补发；
 *   5. 每天只发送一次（logs/morning-report-state.json 去重）。
 *
 * 手动用法：
 *   node tools/morning-report.mjs --dry-run       # 只生成预览图与摘要，不发送
 *   node tools/morning-report.mjs --force         # 忽略“今天已发送”去重，立即重发
 *   node tools/morning-report.mjs --no-wait       # 只看当前手表数据，不等待同步
 *   node tools/morning-report.mjs --wait-minutes 30
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WatchBridge } from './watch.mjs';
import { MijiaBridge } from './mijia.mjs';
import { WechatBridge } from './wechat.mjs';
import {
  buildMorningReport, buildMorningSummary, localDayKey, renderMorningHtml, selectMainSleepRecord
} from '../src/morning-report.js';

const execFileP = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logsDir = path.join(root, 'logs');
const logFile = path.join(logsDir, 'morning-report.log');
const stateFile = path.join(logsDir, 'morning-report-state.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readConfig() {
  const defaults = {
    mijia: {
      enabled: true,
      gatewayDir: path.resolve(root, '..', 'deskclock', 'gateway'),
      sensorDid: '',
      lightDid: ''
    },
    watch: {
      enabled: true,
      python: path.resolve(root, '..', 'deskclock', 'venv', 'Scripts', 'python.exe'),
      token: path.resolve(root, '..', 'deskclock', 'runtime', 'watch-token.json'),
      script: path.join(root, 'tools', 'watch_bridge.py')
    },
    wechat: {
      enabled: true,
      bridgeDir: process.env.WECHAT_BRIDGE_DIR || path.join(os.homedir(), 'deepseek-harness', 'wechat-bridge')
    },
    morningReport: {
      enabled: true,
      time: '09:00',
      waitMinutes: 180,
      pollSeconds: 120,
      minDurationMin: 60
    }
  };
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(fs.readFileSync(path.join(root, 'integration.json'), 'utf8'));
  } catch { /* optional */ }
  const cfg = {
    mijia: { ...defaults.mijia, ...(fileCfg.mijia || {}) },
    watch: { ...defaults.watch, ...(fileCfg.watch || {}) },
    wechat: { ...defaults.wechat, ...(fileCfg.wechat || {}) },
    morningReport: { ...defaults.morningReport, ...(fileCfg.morningReport || {}) }
  };
  if (process.env.MIJIA_GATEWAY_DIR) cfg.mijia.gatewayDir = process.env.MIJIA_GATEWAY_DIR;
  if (process.env.MIJIA_SENSOR_DID) cfg.mijia.sensorDid = process.env.MIJIA_SENSOR_DID;
  if (process.env.MIJIA_LIGHT_DID) cfg.mijia.lightDid = process.env.MIJIA_LIGHT_DID;
  if (process.env.WATCH_PYTHON) cfg.watch.python = process.env.WATCH_PYTHON;
  if (process.env.WATCH_TOKEN) cfg.watch.token = process.env.WATCH_TOKEN;
  if (process.env.WATCH_SCRIPT) cfg.watch.script = process.env.WATCH_SCRIPT;
  if (process.env.WECHAT_BRIDGE_DIR) cfg.wechat.bridgeDir = process.env.WECHAT_BRIDGE_DIR;
  if (process.env.MIANSHENG_MORNING_WAIT_MINUTES) cfg.morningReport.waitMinutes = Number(process.env.MIANSHENG_MORNING_WAIT_MINUTES);
  if (process.env.MIANSHENG_MORNING_POLL_SECONDS) cfg.morningReport.pollSeconds = Number(process.env.MIANSHENG_MORNING_POLL_SECONDS);
  return cfg;
}

function log(line) {
  const stamp = new Date().toISOString();
  const text = `[${stamp}] ${line}`;
  console.log(text);
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    fs.appendFileSync(logFile, text + '\n', 'utf8');
  } catch { /* 日志失败不影响发送 */ }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; }
}

function writeState(patch) {
  const next = { ...readState(), ...patch };
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(next, null, 2), 'utf8');
  } catch { /* ignore */ }
  return next;
}

function parseArgs() {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const value = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
  };
  return {
    dryRun: flag('--dry-run'),
    force: flag('--force'),
    noWait: flag('--no-wait'),
    waitMinutes: value('--wait-minutes', null)
  };
}

async function renderPng(model, pngPath) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'miansheng-morning-'));
  const html = path.join(tmp, 'report.html');
  try {
    fs.writeFileSync(html, renderMorningHtml(model), 'utf8');
    const cdp = path.join(root, 'tools', 'cdp.mjs');
    await execFileP(process.execPath, [cdp, pathToFileURL(html).href, '', pngPath, '1080', '1400', '500'], {
      cwd: root,
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024
    });
    if (!fs.existsSync(pngPath)) throw new Error('headless Chrome 没有生成报告 PNG');
    const size = fs.statSync(pngPath).size;
    if (size < 5000) throw new Error(`报告 PNG 过小（${size} 字节）`);
    if (size > 5 * 1024 * 1024) throw new Error(`报告 PNG 超过 5 MB（${size} 字节）`);
    return size;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* noop */ }
  }
}

function queueOutbox(bridgeDir, summary, day) {
  try {
    const statePath = path.join(bridgeDir, '.state', 'wechat-bridge.json');
    const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const to = st.paired?.[0] || st.account?.userId || '';
    if (!to) return false;
    const dir = path.join(bridgeDir, '.state', 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${Date.now()}-miansheng-morning.json`);
    fs.writeFileSync(file, JSON.stringify({
      to,
      text: summary,
      createdAt: new Date().toISOString(),
      source: 'miansheng-morning',
      runId: day
    }, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const cfg = readConfig();
  const opts = parseArgs();
  const today = localDayKey(Date.now());
  const state = readState();

  if (!opts.dryRun && !opts.force && cfg.morningReport.enabled === false) {
    log('早间报告已在 integration.json 的 morningReport.enabled=false 关闭，本次退出。');
    return;
  }
  if (!opts.force && !opts.dryRun && (state.lastSentDay === today || state.lastQueuedDay === today)) {
    log(`今天（${today}）已经处理过早间报告（lastSentDay=${state.lastSentDay || '-'}，lastQueuedDay=${state.lastQueuedDay || '-'}），退出。`);
    return;
  }

  const waitMinutes = opts.waitMinutes != null ? Number(opts.waitMinutes) : Number(cfg.morningReport.waitMinutes);
  const pollMs = Math.max(5, Number(cfg.morningReport.pollSeconds) || 120) * 1000;
  const minDurationMin = Number(cfg.morningReport.minDurationMin) || 60;
  const start = Date.now();
  const deadline = start + (opts.noWait ? 0 : Math.max(0, waitMinutes) * 60000);

  const watch = cfg.watch.enabled
    ? new WatchBridge({ python: cfg.watch.python, token: cfg.watch.token, script: cfg.watch.script })
    : null;
  if (!watch || !watch.configured()) {
    log('手表桥未配置（缺少 Python/token/脚本），无法生成早间报告。');
    process.exitCode = 1;
    return;
  }

  log(`开始检查今天（${today}）的手表睡眠记录；等待截止 ${opts.noWait ? '立即' : new Date(deadline).toLocaleTimeString('zh-CN', { hour12: false })}`);

  let record = null;
  while (true) {
    const now = Date.now();
    let res;
    try {
      res = await watch.read({ days: 3, force: true });
    } catch (err) {
      res = { ok: false, error: String(err?.message || err).slice(0, 300) };
    }
    if (res?.ok) {
      record = selectMainSleepRecord(res.records, now, { minDurationMin });
      if (record) break;
      const waited = Math.round((now - start) / 60000);
      log(`今天主睡眠记录还没同步（已等待 ${waited} 分钟）；${now < deadline ? '稍后重试' : '已达截止时间'}`);
    } else {
      log(`手表桥读取失败（${res?.code || 'error'}）：${res?.error || '未知错误'}`);
    }
    if (now >= deadline) break;
    await sleep(Math.min(pollMs, Math.max(1000, deadline - now)));
  }

  if (!record) {
    writeState({ lastNoDataDay: today, lastNoDataAt: new Date().toISOString() });
    log('截止前没有拿到今天的手表睡眠记录，本次不发送。');
    return;
  }

  let env = null;
  if (cfg.mijia.enabled) {
    try {
      const mijia = new MijiaBridge({
        gatewayDir: cfg.mijia.gatewayDir,
        sensorDid: cfg.mijia.sensorDid,
        lightDid: cfg.mijia.lightDid
      });
      const r = await mijia.read({ force: true });
      if (r?.ok) env = r;
      else log(`米家环境读取失败（继续发送）：${r?.error || r?.code || '未知错误'}`);
    } catch (err) {
      log(`米家环境读取失败（继续发送）：${String(err?.message || err).slice(0, 200)}`);
    }
  }

  const nowMs = Date.now();
  const model = buildMorningReport(record, { env, nowMs });
  const summary = buildMorningSummary(model);

  if (!opts.dryRun) {
    fs.mkdirSync(logsDir, { recursive: true });
    const finalPng = path.join(logsDir, `morning-report-${model.day}.png`);
    try {
      const size = await renderPng(model, finalPng);
      const wechat = new WechatBridge({ root, bridgeDir: cfg.wechat.bridgeDir });
      if (!wechat.configured()) {
        throw Object.assign(new Error('本地微信桥未就绪：缺少登录状态或发送脚本'), { code: 'wechat_unavailable' });
      }
      const result = await wechat.sendReport({
        pngBase64: fs.readFileSync(finalPng).toString('base64'),
        summary,
        sessionId: `morning-${model.day}`,
        demo: false
      });
      writeState({
        lastSentDay: model.day,
        lastSentAt: new Date().toISOString(),
        lastResult: { ok: true, file: result.file, width: result.width, height: result.height, pngBytes: size }
      });
      log(`已发送 ${model.day} 早间报告（${result.file}，${result.width}×${result.height}，${size} 字节）。`);
      log('摘要：\n' + summary);
      return;
    } catch (err) {
      const msg = String(err?.message || err);
      const stale = /上下文已过期|context_token|prepare failed|iLink 会话/i.test(msg);
      if (stale && queueOutbox(cfg.wechat.bridgeDir, summary, model.day)) {
        writeState({
          lastQueuedDay: model.day,
          lastQueuedAt: new Date().toISOString(),
          lastError: msg.slice(0, 400)
        });
        log(`微信推送上下文不新鲜，已把文字摘要放入桥接 outbox 等下次微信消息补发：${msg.slice(0, 200)}`);
        return;
      }
      writeState({ lastError: msg.slice(0, 400), lastErrorAt: new Date().toISOString() });
      log(`发送早间报告失败：${msg.slice(0, 400)}`);
      process.exitCode = 1;
      return;
    }
  }

  // --dry-run：只写预览文件并打印，不调用微信
  fs.mkdirSync(logsDir, { recursive: true });
  const preview = path.join(logsDir, 'morning-report-preview.png');
  const size = await renderPng(model, preview);
  fs.writeFileSync(path.join(logsDir, 'morning-report-preview.txt'), summary + '\n', 'utf8');
  log(`预览已生成：${preview}（${size} 字节）\n${summary}`);
}

main().catch((err) => {
  log(`未捕获错误：${String(err?.stack || err).slice(0, 600)}`);
  process.exitCode = 1;
});
