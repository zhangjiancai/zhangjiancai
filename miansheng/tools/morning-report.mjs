#!/usr/bin/env node
/* morning-report.mjs — 每天固定时间把昨晚的完整睡眠报告发到微信。
 *
 * 触发：Windows 计划任务 DSH-MianShengMorningReport（由 tools/install-morning-report-task.ps1 注册）。
 * 流程（合并版）：
 *   1. 后台守夜在起床时间结束录音，把“仅声音”报告归档到 logs/background/archive/；
 *   2. 本任务读取 Mi Fitness 手表睡眠记录（只选起床时间在今天、≥60 分钟的主睡眠，忽略午睡）；
 *   3. 等当天手表记录同步后，把声音报告与手表分期重新融合（fuseWatch）、重算评分/建议/可信度，
 *      生成一份完整的“声音 + 手表 + 环境”报告图与摘要，经微信桥只发一次；
 *   4. 只有当天完全没有声音报告时，才退回“手表睡眠简报（无声音记录）”；有声音报告但手表
 *      到截止时间仍未同步时，退回发送已有的声音报告；
 *   5. 手表记录还没同步时，在 waitMinutes（默认 180 分钟）内每 pollSeconds（默认 120 秒）重试；
 *   6. 每天只发送一次；iLink context_token 不新鲜时把摘要写入桥接 outbox 等下次微信消息补发。
 *
 * 手动用法：
 *   node tools/morning-report.mjs --dry-run       # 只生成预览图与摘要，不发送
 *   node tools/morning-report.mjs --force         # 忽略“今天已发送”去重，立即重发
 *   node tools/morning-report.mjs --no-wait       # 只看当前手表/报告状态，不等待同步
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
import { BackgroundStore } from './background-store.mjs';
import { renderFullReportPng } from './render-report.mjs';
import { buildWechatSummary } from '../src/report-summary.js';
import {
  buildMorningReport, buildMorningSummary, localDayKey, renderMorningHtml, selectMainSleepRecord
} from '../src/morning-report.js';
import {
  mergeNightReport, pickNightReportCandidate, watchAlreadySentToday
} from '../src/morning-merge.js';

const execFileP = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const logsDir = path.join(root, 'logs');
const logFile = path.join(logsDir, 'morning-report.log');
const stateFile = path.join(logsDir, 'morning-report-state.json');
const backgroundDir = process.env.MIANSHENG_BACKGROUND_DIR || path.join(logsDir, 'background');
const backgroundStore = new BackgroundStore({ dir: backgroundDir });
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

async function renderWatchOnlyPng(model, pngPath) {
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

function todayCandidate(today) {
  const reports = backgroundStore.listArchivedReports().map((item) => item.report);
  return pickNightReportCandidate(reports, Date.now()) || null;
}

/** 发送一份已经渲染好的报告；统一处理去重状态、归档与 context_token 过期补发队列。 */
async function deliverReport({ cfg, opts, day, pngPath, summary, sessionId, mode, report = null, dailyReport = null }) {
  const wechat = new WechatBridge({ root, bridgeDir: cfg.wechat.bridgeDir });
  try {
    if (!wechat.configured()) {
      throw Object.assign(new Error('本地微信桥未就绪：缺少登录状态或发送脚本'), { code: 'wechat_unavailable' });
    }
    const size = fs.statSync(pngPath).size;
    const result = await wechat.sendReport({
      pngBase64: fs.readFileSync(pngPath).toString('base64'),
      summary,
      sessionId,
      demo: false
    });
    const sentAt = result.at || Date.now();
    if (report) report.wechatSentAt = sentAt;
    if (report) {
      try { backgroundStore.archiveReport(report, mode); } catch (err) { log(`合并报告归档更新失败（不影响已发送）：${String(err?.message || err).slice(0, 160)}`); }
      if (mode === 'merged') {
        try {
          // 放回待导入队列：前台页面若已导入旧版，可用合并版覆盖显示。
          // 保留后台已导出的录音片段，不能因为更新报告 JSON 把 clips 覆盖成空。
          const queued = backgroundStore.listReports().find((x) => x?.report?.id === report.id);
          backgroundStore.addReport(report, queued?.clips || []);
        } catch (err) {
          log(`合并报告放回前台导入队列失败（不影响已发送）：${String(err?.message || err).slice(0, 160)}`);
        }
      }
    }
    writeState({
      lastSentDay: day,
      lastSentAt: new Date(sentAt).toISOString(),
      lastMode: mode,
      lastResult: {
        ok: true, file: result.file, width: result.width, height: result.height, pngBytes: size,
        reportId: report?.id || dailyReport?.id || null
      },
      lastQueuedDay: '',
      lastError: null
    });
    log(`已发送 ${day} ${mode === 'merged' ? '合并完整报告（声音+手表）' : mode === 'sound-only' ? '声音报告（手表未同步）' : '手表睡眠简报（无声音记录）'}（${result.file}，${result.width}×${result.height}，${size} 字节）。`);
    log('摘要：\n' + summary);
    return true;
  } catch (err) {
    const msg = String(err?.message || err);
    const stale = /上下文已过期|context_token|prepare failed|iLink 会话/i.test(msg);
    if (stale && queueOutbox(cfg.wechat.bridgeDir, summary, day)) {
      writeState({
        lastQueuedDay: day,
        lastQueuedAt: new Date().toISOString(),
        lastMode: mode,
        lastError: msg.slice(0, 400)
      });
      log(`微信推送上下文不新鲜，已把文字摘要放入桥接 outbox 等下次微信消息补发（${mode}）：${msg.slice(0, 200)}`);
      return true;
    }
    writeState({ lastError: msg.slice(0, 400), lastErrorAt: new Date().toISOString() });
    log(`发送早间报告失败（${mode}）：${msg.slice(0, 400)}`);
    process.exitCode = 1;
    return false;
  }
}

async function sendMergedReport(cfg, opts, candidate, watchRecord, day) {
  const merged = mergeNightReport(candidate, watchRecord);
  if (!merged.ok) {
    log(`声音报告与手表记录无法合并（${merged.reason}），改用其他报告。`);
    return { ok: false, reason: merged.reason };
  }
  const report = merged.report;
  const summary = buildWechatSummary(report);
  const pngPath = path.join(logsDir, `morning-report-${day}.png`);
  fs.mkdirSync(logsDir, { recursive: true });
  if (opts.dryRun) {
    const preview = path.join(logsDir, 'morning-report-preview.png');
    const info = await renderFullReportPng(report, preview);
    fs.writeFileSync(path.join(logsDir, 'morning-report-preview.txt'), summary + '\n', 'utf8');
    log(`合并预览已生成：${preview}（${info.width}×${info.height}，${info.bytes} 字节）\n${summary}`);
    return { ok: true };
  }
  const info = await renderFullReportPng(report, pngPath);
  log(`声音报告 ${candidate.id} 已与手表 ${report.watch?.sid || ''} 合并（融合模式 ${report.fusion?.mode || 'watch'}，重合 ${report.fusion?.overlapMin ?? '--'} 分钟）。`);
  const ok = await deliverReport({
    cfg, opts, day, pngPath, summary, sessionId: report.id, mode: 'merged', report
  });
  return { ok, info };
}

async function sendSoundOnlyReport(cfg, opts, candidate, day) {
  const report = JSON.parse(JSON.stringify(candidate));
  const summary = buildWechatSummary(report);
  const pngPath = path.join(logsDir, `morning-report-${day}.png`);
  fs.mkdirSync(logsDir, { recursive: true });
  if (opts.dryRun) {
    const preview = path.join(logsDir, 'morning-report-preview.png');
    const info = await renderFullReportPng(report, preview);
    fs.writeFileSync(path.join(logsDir, 'morning-report-preview.txt'), summary + '\n', 'utf8');
    log(`声音报告预览已生成（未含手表）：${preview}（${info.width}×${info.height}，${info.bytes} 字节）\n${summary}`);
    return { ok: true };
  }
  const info = await renderFullReportPng(report, pngPath);
  log('截止前手表仍未同步，发送已有的声音报告（报告内会如实显示未融合手表）。');
  const ok = await deliverReport({
    cfg, opts, day, pngPath, summary, sessionId: report.id, mode: 'sound-only', report
  });
  return { ok, info };
}

async function sendWatchOnlyReport(cfg, opts, watchRecord, day) {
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
  const model = buildMorningReport(watchRecord, { env, nowMs: Date.now() });
  const summary = buildMorningSummary(model);
  const pngPath = path.join(logsDir, `morning-report-${day}.png`);
  fs.mkdirSync(logsDir, { recursive: true });
  if (opts.dryRun) {
    const preview = path.join(logsDir, 'morning-report-preview.png');
    const size = await renderWatchOnlyPng(model, preview);
    fs.writeFileSync(path.join(logsDir, 'morning-report-preview.txt'), summary + '\n', 'utf8');
    log(`手表简报预览已生成：${preview}（${size} 字节）\n${summary}`);
    return { ok: true };
  }
  const size = await renderWatchOnlyPng(model, pngPath);
  log('今天没有找到声音报告，发送手表睡眠简报（明确标注无声音记录）。');
  const ok = await deliverReport({
    cfg, opts, day, pngPath, summary, sessionId: `morning-${day}`, mode: 'watch-only', dailyReport: model
  });
  return { ok, info: { bytes: size } };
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
  const useGrace = !opts.noWait && !opts.force && !opts.dryRun && waitMinutes > 0;

  const watch = cfg.watch.enabled
    ? new WatchBridge({ python: cfg.watch.python, token: cfg.watch.token, script: cfg.watch.script })
    : null;
  if (!watch || !watch.configured()) {
    log('手表桥未配置（缺少 Python/token/脚本），无法生成早间报告。');
    process.exitCode = 1;
    return;
  }

  log(`开始检查今天（${today}）的手表睡眠与声音报告；等待截止 ${opts.noWait ? '立即' : new Date(deadline).toLocaleTimeString('zh-CN', { hour12: false })}`);

  let record = null;
  let watchReadyAt = 0;
  let lastLogKey = '';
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
    } else {
      record = null;
      log(`手表桥读取失败（${res?.code || 'error'}）：${res?.error || '未知错误'}`);
    }
    const candidate = todayCandidate(today);

    if (candidate && watchAlreadySentToday(candidate, now)) {
      const sentAt = new Date(Number(candidate.wechatSentAt)).toISOString();
      writeState({ lastSentDay: today, lastSentAt: sentAt, lastMode: 'foreground', lastError: null });
      log('今天的完整报告已经由前台发送过，早间任务不重复发送。');
      return;
    }

    let mergeRejected = false;
    if (record && candidate) {
      try {
        const out = await sendMergedReport(cfg, opts, candidate, record, today);
        if (out.ok || opts.dryRun) return;
        if (out.reason === 'no_overlap') mergeRejected = true;
      } catch (err) {
        const msg = String(err?.message || err);
        writeState({ lastError: msg.slice(0, 400), lastErrorAt: new Date().toISOString() });
        log(`合并/发送完整报告失败：${msg.slice(0, 400)}`);
        process.exitCode = 1;
        return;
      }
    }

    if (record && (!candidate || mergeRejected)) {
      if (!watchReadyAt) watchReadyAt = now;
      if (!useGrace || now - watchReadyAt >= 120000) {
        try {
          const out = await sendWatchOnlyReport(cfg, opts, record, today);
          if (out.ok || opts.dryRun) return;
        } catch (err) {
          const msg = String(err?.message || err);
          writeState({ lastError: msg.slice(0, 400), lastErrorAt: new Date().toISOString() });
          log(`发送手表睡眠简报失败：${msg.slice(0, 400)}`);
          process.exitCode = 1;
          return;
        }
      }
    }

    if (now >= deadline) {
      if (candidate) {
        log('截止前手表睡眠记录仍未同步，先发送已有的声音报告（不含手表分期）。');
        try {
          const out = await sendSoundOnlyReport(cfg, opts, candidate, today);
          if (out.ok || opts.dryRun) return;
        } catch (err) {
          const msg = String(err?.message || err);
          writeState({ lastError: msg.slice(0, 400), lastErrorAt: new Date().toISOString() });
          log(`发送声音报告失败：${msg.slice(0, 400)}`);
          process.exitCode = 1;
          return;
        }
      }
      writeState({ lastNoDataDay: today, lastNoDataAt: new Date().toISOString() });
      log('截止前既没有今天的手表睡眠记录，也没有可用的声音报告，本次不发送。');
      return;
    }

    const waited = Math.round((now - start) / 60000);
    const logKey = `${!!record}|${!!candidate}|${Math.floor(waited / 2)}`;
    if (logKey !== lastLogKey) {
      lastLogKey = logKey;
      const bits = [];
      bits.push(record ? '手表已同步' : '等待今天手表主睡眠同步');
      bits.push(candidate && !mergeRejected ? `声音报告 ${candidate.id} 已归档` : (mergeRejected ? '声音报告与手表无重合' : '暂无声音报告'));
      if (record && (!candidate || mergeRejected)) bits.push('再确认 2 分钟是否有可合并的后台报告');
      log(`${bits.join('；')}（已等待 ${waited} 分钟）；稍后重试`);
    }
    await sleep(Math.min(pollMs, Math.max(1000, deadline - now)));
  }
}

main().catch((err) => {
  log(`未捕获错误：${String(err?.stack || err).slice(0, 600)}`);
  process.exitCode = 1;
});
