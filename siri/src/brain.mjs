#!/usr/bin/env node
/**
 * Siri · DSH 会话大脑桥（行分隔 JSON stdio 协议）
 *
 * 由 Electron 主进程用系统 node（不是 Electron ABI）启动：
 *   node siri/src/brain.mjs
 *
 * 只通过 stdout 输出协议 JSON；日志只写 stderr（主进程收集到 brain.log），
 * 设置 SIRI_BRAIN_LOG 时也会追加到该文件。
 *
 * 协议（每行一个 JSON 对象，见 tests/brain/RESULTS.md）：
 *   入：{"id","type":"ask","text","sessionId"?} / {"id","type":"newSession"} /
 *       {"id","type":"cancel","targetId"?} / {"id","type":"ping"}
 *   出：{"type":"ready",...}
 *       {"type":"status","id","state":"warming|thinking|answering|done|error","detail"}
 *       {"type":"final","id","text","sessionId","ms",...}
 *       {"type":"error","id","message",...}
 *       {"type":"cancelled","id",...} / {"type":"newSession",...} / {"type":"pong",...}
 *
 * 设计要点：
 *  - profile: sdk-preset + patches/siri-agent.patch.yml（Siri 桌面智能体预设，
 *    带 pwsh/文件/联网工具；DSH 可以直接操作电脑）；
 *    使用本机 DSH 源码的 SDK 客户端与 DSH 账号登录态（~/.dsh）。
 *  - SDK 没有 token 级 delta：run() 结束后一次性 final；在此之前只发状态。
 *  - 同一时刻只跑一个提问，其余排队；取消/新会话/出错时关闭旧 harness，
 *    串行回收旧子进程后再重启；下一条提问按 sessionId 用 resumeSession() 接上。
 *  - 所有异步边界都检查取消标记/运行时 epoch，旧运行的迟到结果一律丢弃。
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

const BOOT_AT = performance.now();
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SRC_DIR, '..');
const ENV = process.env;

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const PROFILE = ENV.SIRI_BRAIN_PROFILE || 'sdk-preset';
const PROVIDER = ENV.SIRI_BRAIN_PROVIDER || 'deepseek-account';
const MODEL = ENV.SIRI_BRAIN_MODEL || 'deepseek-flash';
const TIME_ZONE = 'Asia/Shanghai';
/** sdk 默认 10 秒握手太短；本机冷启动实测 10–30 秒，给足 180 秒。 */
const INIT_TIMEOUT_MS = positiveInt(ENV.SIRI_BRAIN_INIT_TIMEOUT_MS, 180_000);
/** 比主进程 240 秒看门狗略短，保证由大脑自己先清理并返回可读的超时错误。 */
const ASK_TIMEOUT_MS = positiveInt(ENV.SIRI_BRAIN_ASK_TIMEOUT_MS, 230_000);
const RESUME_TIMEOUT_MS = positiveInt(ENV.SIRI_BRAIN_RESUME_TIMEOUT_MS, 30_000);
/** resume 遇到「旧会话仍被写句柄占用」时的短暂重试预算（通常是上一进程正在退出）。 */
const RESUME_BUSY_RETRY_MS = positiveInt(ENV.SIRI_BRAIN_RESUME_BUSY_RETRY_MS, 8_000);
const MAX_TOKENS = positiveInt(ENV.SIRI_BRAIN_MAX_TOKENS, 2048);
const RAW_EFFORT = (ENV.SIRI_BRAIN_REASONING ?? 'low').trim().toLowerCase();
const REASONING_EFFORT = ['off', 'low', 'high', 'max'].includes(RAW_EFFORT) ? RAW_EFFORT : undefined;
const SDK_CLIENT = resolveSdkClient();
const PATCH_FILE = path.resolve(ENV.SIRI_BRAIN_PATCH || path.join(ROOT, 'patches', 'siri-agent.patch.yml'));
const PRESET = PROFILE === 'sdk-preset' ? 'siri' : null;
// 语音桌面助手无人值守，不能停下来等终端审批；DSH 工具在用户明确要求时
// 需要真正执行。人设与工具目录仍由启动补丁限定，不扩大到子代理等无关能力。
const PERMISSION_MODE = ENV.SIRI_BRAIN_PERMISSION_MODE || 'danger-full-access';
const DSH_BIN = ENV.SIRI_DSH_BIN || ENV.DSH_BIN || undefined;
const DSH_HOME = path.resolve(
  ENV.SIRI_BRAIN_DSH_HOME || ENV.DSH_HOME || path.join(os.homedir(), '.dsh'),
);
const BRAIN_CWD = resolveBrainCwd();
const LOG_FILE = ENV.SIRI_BRAIN_LOG ? path.resolve(ENV.SIRI_BRAIN_LOG) : null;

function resolveSdkClient() {
  const candidates = [
    ENV.SIRI_DSH_SDK,
    ENV.SIRI_DSH_REPO && path.join(ENV.SIRI_DSH_REPO, 'packages', 'sdk', 'client', 'lib', 'index.js'),
    ENV.DSH_REPO_ROOT && path.join(ENV.DSH_REPO_ROOT, 'packages', 'sdk', 'client', 'lib', 'index.js'),
    ENV.DSH_REPO && path.join(ENV.DSH_REPO, 'packages', 'sdk', 'client', 'lib', 'index.js'),
    ENV.DSH_INSTALL_DIR && path.join(ENV.DSH_INSTALL_DIR, '..', '..', 'packages', 'sdk', 'client', 'lib', 'index.js'),
    path.join(os.homedir(), 'deepseek-harness', 'packages', 'sdk', 'client', 'lib', 'index.js'),
    'C:\\Users\\zjc20\\deepseek-harness\\packages\\sdk\\client\\lib\\index.js',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return path.resolve(candidate);
    } catch { /* 继续找 */ }
  }
  return path.resolve(candidates[0]);
}

function resolveBrainCwd() {
  for (const candidate of [ENV.SIRI_BRAIN_CWD, ENV.SIRI_WORKSPACE]) {
    if (!candidate) continue;
    try {
      if (existsSync(candidate)) return path.resolve(candidate);
    } catch { /* 忽略 */ }
  }
  return ROOT;
}

// ---------------------------------------------------------------------------
// 日志与 stdout
// ---------------------------------------------------------------------------

let fileLogBroken = false;

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function clip(text, max) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function safeJson(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function log(...parts) {
  const line = `[${new Date().toISOString()}] [brain] ${parts
    .map(part => (typeof part === 'string' ? part : safeJson(part)))
    .join(' ')}`.replace(/\r?\n/g, ' ⏎ ');
  try { process.stderr.write(`${line}\n`); } catch { /* 日志失败不影响主流程 */ }
  if (LOG_FILE && !fileLogBroken) {
    try { appendFileSync(LOG_FILE, `${line}\n`, 'utf8'); }
    catch { fileLogBroken = true; }
  }
}

let stdoutUsable = true;

function send(message) {
  if (!stdoutUsable) return;
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch (err) {
    stdoutUsable = false;
    log(`stdout 写入失败：${oneLine(errorText(err))}`);
    void shutdown(0);
  }
}

// ---------------------------------------------------------------------------
// 错误文本
// ---------------------------------------------------------------------------

class SupersededError extends Error {
  constructor() {
    super('runtime superseded');
    this.name = 'SupersededError';
  }
}

class AskTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AskTimeoutError';
  }
}

function errorText(err) {
  if (err === null || err === undefined) return '未知错误';
  if (typeof err === 'string') return clip(oneLine(err), 600);
  if (err instanceof AggregateError) {
    const inner = (err.errors || []).map(errorText).filter(Boolean).join(' | ');
    return clip(oneLine(`${err.message || 'AggregateError'}${inner ? `：${inner}` : ''}`), 600);
  }
  if (typeof err === 'object') {
    let text = typeof err.message === 'string' && err.message ? err.message : String(err);
    if ((typeof err.code === 'string' || typeof err.code === 'number') && !text.includes(String(err.code))) {
      text += ` (${err.code})`;
    }
    if (err.data && typeof err.data === 'object' && !text.includes('"data"')) {
      try { text += ` data=${clip(JSON.stringify(err.data), 200)}`; } catch { /* 忽略 */ }
    }
    return clip(oneLine(text), 600);
  }
  return clip(oneLine(String(err)), 600);
}

function stackText(err) {
  if (!err) return '';
  return clip(oneLine(typeof err.stack === 'string' ? err.stack : String(err)), 1200);
}

function resultErrorDetail(result) {
  try {
    const events = Array.isArray(result?.events) ? result.events : [];
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.type !== 'turn/end') continue;
      const reason = event.data?.reason;
      const detail = reason?.error?.message || reason?.error?.code || reason?.reason?.reason;
      if (typeof detail === 'string' && detail) return clip(oneLine(detail), 300);
    }
  } catch { /* 忽略 */ }
  return '';
}

function isSessionNotFound(err) {
  return /not found|no such session|does not exist|unknown session|missing session|session_not_found|找不到.*会话|会话.*不存在/i.test(errorText(err));
}

function isSessionAlreadyOwned(err) {
  return /already owned|active write handle|already open or opening|already exists/i.test(errorText(err));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function retireSession(sessionId, reason) {
  if (typeof sessionId !== 'string' || !sessionId) return;
  retiredSessions.add(sessionId);
  if (currentSessionId === sessionId) currentSessionId = null;
  log(`作废会话 ${sessionId}（${reason}），后续不再 resume，改开新对话`);
}

// ---------------------------------------------------------------------------
// 运行时状态
// ---------------------------------------------------------------------------

let sdkPromise = null;
/** 当前就绪的运行时：{ harness, epoch, liveSessions:Set<string>, createdAt, warmMs } */
let runtime = null;
/** 正在启动的单个运行时：{ epoch, harness, promise } */
let starting = null;
/** 每次取消/出错/新会话都会递增；晚到的异步结果拿旧 epoch 直接丢弃。 */
let epoch = 0;
/** 串行回收旧运行时的链条：新进程一定等旧 harness.close() 完成后才启动。 */
let retiring = Promise.resolve();
/** 当前正在处理的提问。 */
let active = null;
/** 等待中的提问（FIFO）。 */
let queue = [];
let pumping = false;
let currentSessionId = null;
/**
 * 已取消/失败过的会话。它们的历史里可能留着没有回答完的用户提问，DSH 恢复后会把
 * 新提问和那条旧提问一起回答；所以这些 id 不再 resume，后续提问自动换新会话。
 */
const retiredSessions = new Set();
let shuttingDown = false;
let exitStarted = false;
let retryTimer = null;
let retryAttempt = 0;
let lastReadyInfo = null;
let rl = null;

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = (async () => {
      if (!existsSync(SDK_CLIENT)) {
        throw new Error(`找不到 DSH SDK 客户端：${SDK_CLIENT}。请确认本机 DSH 源码已构建（packages/sdk/client/lib/index.js）。`);
      }
      const mod = await import(pathToFileURL(SDK_CLIENT).href);
      if (typeof mod.DeepSeekHarness !== 'function') {
        throw new Error(`DSH SDK 客户端未导出 DeepSeekHarness：${SDK_CLIENT}`);
      }
      return mod;
    })().catch((err) => {
      sdkPromise = null;
      throw err;
    });
  }
  return sdkPromise;
}

function buildDshEnv() {
  const env = { ...process.env };
  // 去掉父 DSH 进程的会话级环境，避免 sdk 子进程误以为自己属于 Web 会话。
  for (const key of [
    'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_WEB_URL', 'DSH_SHELL',
    'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS',
  ]) delete env[key];
  env.DSH_HOME = DSH_HOME;
  env.DSH_PERMISSION_MODE = PERMISSION_MODE;
  return env;
}

function makeHarness(mod) {
  if (!existsSync(PATCH_FILE)) {
    throw new Error(`启动补丁不存在：${PATCH_FILE}`);
  }
  const options = {
    profile: PROFILE,
    patches: [PATCH_FILE],
    cwd: BRAIN_CWD,
    processCwd: BRAIN_CWD,
    provider: PROVIDER,
    model: MODEL,
    maxTokens: MAX_TOKENS,
    initializeTimeoutMs: INIT_TIMEOUT_MS,
    env: buildDshEnv(),
  };
  if (REASONING_EFFORT !== undefined) options.reasoningEffort = REASONING_EFFORT;
  if (DSH_BIN) options.dshBin = DSH_BIN;
  return new mod.DeepSeekHarness(options);
}

function emitReady(rt) {
  const info = {
    type: 'ready',
    detail: `Siri大脑已就绪（${PROFILE}${PRESET ? ' · Siri 桌面智能体（可操作电脑）' : ''} · ${PROVIDER} / ${MODEL}）`,
    profile: PROFILE,
    preset: PRESET,
    provider: PROVIDER,
    model: MODEL,
    reasoningEffort: REASONING_EFFORT ?? 'default',
    maxTokens: MAX_TOKENS,
    sessionId: currentSessionId,
    warmMs: rt.warmMs,
    startupMs: Math.round(performance.now() - BOOT_AT),
    pid: process.pid,
    ts: Date.now(),
  };
  lastReadyInfo = info;
  send(info);
  log(`就绪：${info.detail}，本次启动握手 ${rt.warmMs}ms，进程启动到就绪 ${info.startupMs}ms，pid=${process.pid}`);
}

/**
 * 取得（必要时启动）运行时。single-flight：并发调用共享同一次启动；
 * 启动前等待旧运行时彻底关闭；epoch 变化（取消/重启）时丢弃结果并关闭新进程。
 */
function ensureRuntime() {
  if (runtime && runtime.epoch === epoch) return Promise.resolve(runtime);
  if (starting && starting.epoch === epoch) return starting.promise;

  const myEpoch = epoch;
  const entry = { epoch: myEpoch, harness: null, promise: null };
  entry.promise = (async () => {
    const warmStart = performance.now();
    const mod = await loadSdk();
    if (myEpoch !== epoch) throw new SupersededError();
    // 旧运行时（包括被取消后正在退出的子进程）全部回收后再启动新进程。
    await retiring;
    if (myEpoch !== epoch) throw new SupersededError();

    const harness = makeHarness(mod);
    entry.harness = harness;
    try {
      await harness.start();
    } catch (err) {
      await safeClose(harness);
      if (myEpoch !== epoch) throw new SupersededError();
      throw err;
    }
    if (myEpoch !== epoch) {
      await safeClose(harness);
      throw new SupersededError();
    }

    const rt = {
      harness,
      epoch: myEpoch,
      liveSessions: new Set(),
      createdAt: Date.now(),
      warmMs: Math.round(performance.now() - warmStart),
    };
    runtime = rt;
    retryAttempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    emitReady(rt);
    return rt;
  })();

  starting = entry;
  return entry.promise.finally(() => {
    if (starting === entry) starting = null;
  });
}

async function warmUp(trigger) {
  if (shuttingDown || runtime) return;
  const myEpoch = epoch;
  try {
    log(`唤醒大脑（${trigger}）…`);
    await ensureRuntime();
  } catch (err) {
    if (shuttingDown || myEpoch !== epoch || err instanceof SupersededError) return;
    retryAttempt += 1;
    const message = errorText(err);
    log(`唤醒失败（${trigger}，第 ${retryAttempt} 次）：${message}；${stackText(err)}`);
    if (!runtime) {
      // 只发非终态状态用于诊断；不伪造 ready，主进程会在成功时收到 ready。
      send({
        type: 'status',
        id: 'startup',
        state: 'warming',
        detail: `大脑首次连接遇到问题，正在重试：${clip(message, 160)}`,
      });
      scheduleWarmRetry(myEpoch);
    }
  }
}

function scheduleWarmRetry(myEpoch) {
  if (shuttingDown || runtime || retryTimer) return;
  const delay = Math.min(30_000, 2000 * 2 ** Math.min(Math.max(retryAttempt - 1, 0), 4));
  log(`将在 ${delay}ms 后重试唤醒大脑`);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!shuttingDown && myEpoch === epoch && !runtime) void warmUp('retry');
  }, delay);
}

async function safeClose(harness) {
  if (!harness || typeof harness.close !== 'function') return;
  const t0 = performance.now();
  try {
    await harness.close();
    log(`harness.close() 完成，用时 ${Math.round(performance.now() - t0)}ms`);
  } catch (err) {
    log(`harness.close() 出错（忽略）：${oneLine(errorText(err))}`);
  }
}

/**
 * 使当前运行时作废，等旧子进程退出后视情况拉起新运行时。
 * 同步完成 epoch++ / 摘除 runtime / 清掉重试定时器；关闭与重启在返回的 Promise 中串行执行。
 */
function resetRuntime(reason, { warm = true } = {}) {
  epoch += 1;
  const myEpoch = epoch;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  const targets = new Set();
  if (runtime) {
    targets.add(runtime.harness);
    runtime = null;
  }
  if (starting) {
    if (starting.harness) targets.add(starting.harness);
    starting = null;
  }
  const targetList = [...targets];
  log(`重置大脑运行时（${reason}）；待关闭旧实例=${targetList.length}`);

  const previous = retiring;
  retiring = (async () => {
    try { await previous; } catch { /* 前一轮关闭错误已记录 */ }
    for (const harness of targetList) await safeClose(harness);
  })();

  const done = retiring.then(async () => {
    if (targetList.length > 0) log(`旧运行时已关闭（${reason}）`);
    if (warm && !shuttingDown && myEpoch === epoch) {
      await warmUp(`restart:${reason}`);
    }
  });
  done.catch(err => log(`重置后续处理异常（${reason}）：${oneLine(errorText(err))}`));
  return done;
}

// ---------------------------------------------------------------------------
// 文本处理
// ---------------------------------------------------------------------------

/** 把模型输出整理成可朗读的纯文本：模型本应遵守人设，这里只做兜底清理。 */
function makeSpeakable(input) {
  let text = String(input ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';
  // 围栏代码标记（保留其中文字）
  text = text.replace(/```[a-zA-Z0-9_+.-]*[ \t]*\n?/g, '').replace(/```/g, '');
  // 标题与加粗标记
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '$1').replace(/__([^_\n]+)__/g, '$1');
  const lines = [];
  for (let line of text.split('\n')) {
    // Markdown 表格分隔行
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line)) continue;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      line = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim()).filter(Boolean).join('，');
    }
    // 行首列表标记（保留行内容）
    line = line.replace(/^\s{0,3}[-*+]\s+/, '').replace(/^\s{0,3}\d+[.)、]\s+/, '');
    lines.push(line);
  }
  return lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------------------
// 协议工具
// ---------------------------------------------------------------------------

function normalizeId(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function normalizeSessionId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function emitStatus(jobOrId, state, detail, extra = undefined) {
  const id = typeof jobOrId === 'string' ? jobOrId : jobOrId.id;
  const message = { type: 'status', id, state, detail };
  if (extra && typeof extra === 'object') Object.assign(message, extra);
  send(message);
}

function emitError(id, message, extra = {}) {
  send({ type: 'error', id, message, ...extra });
}

function withTimeout(promise, ms, makeError) {
  let timer = null;
  const guarded = Promise.resolve(promise);
  // 计时先到而原 Promise 稍后拒绝时，避免未处理拒绝。
  guarded.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(makeError()), Math.max(1, Math.floor(ms)));
  });
  return Promise.race([guarded, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

// ---------------------------------------------------------------------------
// 提问处理
// ---------------------------------------------------------------------------

async function processAsk(job) {
  const startedAt = performance.now();
  const queueMs = Math.round(startedAt - job.enqueuedAt);
  let fallback = null;
  try {
    if (job.cancelled) return;
    if (startedAt >= job.deadline) {
      emitStatus(job, 'error', 'timed out：排队等待超时');
      emitError(job.id, 'timed out：排队等待超时', { code: 'dsh-timeout', ms: Math.round(performance.now() - job.enqueuedAt) });
      return;
    }
    if (!runtime || runtime.epoch !== epoch) {
      emitStatus(job, 'warming', starting ? '正在等待Siri的大脑就绪…' : '正在唤醒Siri的大脑…');
    }
    const rt = await ensureRuntime();
    if (job.cancelled) return;

    // 目标会话：显式 sessionId 优先；否则沿用当前会话（主进程持久化的 id 也走这里）。
    let target = job.requestedSessionId || currentSessionId || null;
    if (target && retiredSessions.has(target)) {
      const stale = target;
      // 收到的是刚被取消/失败的旧 id：若当前已有更新且可用的会话就接着它，否则开新会话。
      target = (currentSessionId && !retiredSessions.has(currentSessionId)) ? currentSessionId : null;
      if (!target) {
        currentSessionId = null;
        fallback = 'session-retired';
        emitStatus(job, 'warming', '上一轮已经取消，正在开启新对话…');
      } else {
        fallback = 'session-replaced';
        emitStatus(job, 'warming', '上一轮已经取消，接着新的对话回答…');
      }
      log(`忽略已作废的会话 ${stale}，改用 ${target || '(新会话)'}`);
    }
    if (target && !rt.liveSessions.has(target)) {
      const remainingBeforeResume = job.deadline - performance.now();
      if (remainingBeforeResume <= 0) throw new AskTimeoutError('timed out：等待恢复会话超时');
      emitStatus(job, 'warming', '正在接上之前的对话…');
      const retryDeadline = performance.now() + Math.min(RESUME_BUSY_RETRY_MS, Math.max(0, remainingBeforeResume));
      let retryDelay = 400;
      let retryAttempts = 0;
      try {
        while (true) {
          retryAttempts += 1;
          try {
            const remainingNow = Math.max(1, job.deadline - performance.now());
            await withTimeout(
              rt.harness.resumeSession(target),
              Math.min(RESUME_TIMEOUT_MS, remainingNow),
              () => new AskTimeoutError('timed out：恢复会话超时'),
            );
            if (job.cancelled) return;
            rt.liveSessions.add(target);
            currentSessionId = target;
            log(`已恢复会话 ${target}（第 ${retryAttempts} 次尝试）`);
            break;
          } catch (resumeErr) {
            if (job.cancelled) return;
            if (resumeErr instanceof AskTimeoutError || resumeErr instanceof SupersededError) throw resumeErr;
            const canRetry = isSessionAlreadyOwned(resumeErr)
              && performance.now() + retryDelay < retryDeadline
              && performance.now() + retryDelay < job.deadline
              && runtime === rt && rt.epoch === epoch;
            if (!canRetry) throw resumeErr;
            log(`恢复会话 ${target} 暂时被占用（第 ${retryAttempts} 次），${retryDelay}ms 后重试：${oneLine(errorText(resumeErr))}`);
            emitStatus(job, 'warming', '之前的对话还在收尾，稍等一下…');
            await sleep(retryDelay);
            if (job.cancelled) return;
            retryDelay = Math.min(2000, Math.round(retryDelay * 1.6));
          }
        }
      } catch (err) {
        if (job.cancelled) return;
        if (err instanceof AskTimeoutError || err instanceof SupersededError) throw err;
        if (isSessionNotFound(err)) {
          // 主进程保存的旧 sessionId 已不存在：不失败，开一段新对话，用 final 的新 id 覆盖。
          log(`会话 ${target} 不存在（${oneLine(errorText(err))}），自动改为新对话`);
          currentSessionId = null;
          target = null;
          fallback = 'session-not-found';
          emitStatus(job, 'warming', '找不到之前的对话，已开始新对话…');
        } else if (isSessionAlreadyOwned(err)) {
          // 旧会话的写句柄在重试窗口内仍未释放（例如另一进程/残留锁占用）：同样不中断提问，
          // 干净地开始新对话，final 带回新的 sessionId 让主进程覆盖保存。
          log(`会话 ${target} 仍被其他写句柄占用（${oneLine(errorText(err))}），重试 ${retryAttempts} 次后改为新对话`);
          currentSessionId = null;
          target = null;
          fallback = 'session-busy';
          emitStatus(job, 'warming', '之前的对话暂时被占用，已开始新对话…');
        } else {
          throw err;
        }
      }
    }
    if (job.cancelled) return;
    if (runtime !== rt || rt.epoch !== epoch) throw new SupersededError();

    emitStatus(job, 'thinking', 'Siri正在思考…');
    const remainingForRun = job.deadline - performance.now();
    if (remainingForRun <= 0) throw new AskTimeoutError('timed out：等待回答超时');
    const runStart = performance.now();
    const runOptions = { timeZone: TIME_ZONE };
    // 从这里开始用户原文会进入 DSH 会话日志；取消/失败时要把这个会话作废，避免下一条回答补答旧问题。
    job.sessionId = target;
    const runPromise = target
      ? rt.harness.run(job.text, { ...runOptions, sessionId: target })
      : rt.harness.run(job.text, runOptions);
    const result = await withTimeout(
      runPromise,
      remainingForRun,
      () => new AskTimeoutError('timed out：等待回答超时'),
    );
    if (job.cancelled) return;

    const finishReason = String(result?.finishReason ?? '');
    if (['error', 'blocked', 'interrupted', 'aborted', 'forked'].includes(finishReason)) {
      const detail = resultErrorDetail(result);
      throw new Error(`模型没有完成回答（${finishReason}）${detail ? `：${detail}` : ''}`);
    }
    const text = makeSpeakable(result?.finalResponse);
    if (!text) {
      throw new Error(`模型返回了空回答（finishReason=${finishReason || 'null'}）`);
    }

    rt.liveSessions.add(result.sessionId);
    currentSessionId = result.sessionId;
    const totalMs = Math.round(performance.now() - job.enqueuedAt);
    const answerMs = Math.round(performance.now() - runStart);

    emitStatus(job, 'answering', 'Siri正在回答…');
    send({
      type: 'final',
      id: job.id,
      text,
      sessionId: result.sessionId,
      ms: totalMs,
      answerMs,
      queueMs,
      finishReason: result.finishReason ?? null,
      ...(fallback ? { fallback } : {}),
      ts: Date.now(),
    });
    emitStatus(job, 'done', '回答完成', { ms: totalMs, sessionId: result.sessionId });
    log(`回答完成 id=${job.id} session=${result.sessionId} 总耗时=${totalMs}ms 模型耗时=${answerMs}ms 排队=${queueMs}ms finish=${finishReason} 字数=${text.length}${fallback ? ` fallback=${fallback}` : ''}`);
  } catch (err) {
    if (job.cancelled || err instanceof SupersededError) return;
    const message = errorText(err);
    const isTimeout = err instanceof AskTimeoutError;
    const totalMs = Math.round(performance.now() - job.enqueuedAt);
    log(`提问失败 id=${job.id} 耗时=${totalMs}ms：${message}；${stackText(err)}`);
    if (job.sessionId) retireSession(job.sessionId, isTimeout ? 'timeout' : 'ask-error');
    emitStatus(job, 'error', isTimeout ? 'timed out：想得有点久，先停在这里。' : '没有成功得到回答');
    emitError(job.id, message, {
      code: isTimeout ? 'dsh-timeout' : 'dsh',
      ms: totalMs,
      retryable: true,
    });
    // 出错后统一重置运行时；旧进程回收完成后后台预热，下一条提问会等它就绪。
    void resetRuntime(isTimeout ? 'ask-timeout' : 'ask-error');
  }
}

async function pump() {
  if (pumping || shuttingDown) return;
  pumping = true;
  try {
    while (!shuttingDown && queue.length > 0) {
      const job = queue.shift();
      if (job.cancelled) continue;
      active = job;
      job.startedAt = performance.now();
      try {
        await processAsk(job);
      } catch (err) {
        // processAsk 内部已兜底；这里只防真正意外的漏网异常，保证队列继续。
        if (!job.cancelled) {
          log(`processAsk 异常漏网 id=${job.id}：${oneLine(errorText(err))}；${stackText(err)}`);
          emitError(job.id, errorText(err), { code: 'brain-internal', retryable: true });
        }
      }
      if (active === job) active = null;
    }
  } finally {
    pumping = false;
    if (!shuttingDown && queue.length > 0) queueMicrotask(() => void pump());
  }
}

function handleAsk(msg, id) {
  if (!id) {
    emitError(null, 'ask 请求缺少非空 id');
    return;
  }
  if (typeof msg.text !== 'string' || msg.text.trim().length === 0) {
    emitStatus(id, 'error', '问题内容为空');
    emitError(id, 'ask.text 必须是非空字符串', { code: 'bad-request' });
    return;
  }
  if (msg.text.length > 24_000) {
    emitStatus(id, 'error', '问题太长');
    emitError(id, 'ask.text 太长（最多 24000 字符）', { code: 'bad-request' });
    return;
  }
  const job = {
    id,
    text: msg.text.trim(),
    requestedSessionId: normalizeSessionId(msg.sessionId),
    enqueuedAt: performance.now(),
    deadline: performance.now() + ASK_TIMEOUT_MS,
    cancelled: false,
    startedAt: null,
  };
  job.deadline = job.enqueuedAt + ASK_TIMEOUT_MS;
  queue.push(job);
  if (active || !runtime) {
    emitStatus(job, 'warming', active ? '前面还有一问，Siri正在排队…' : '正在唤醒Siri的大脑…');
  }
  log(`收到提问 id=${job.id} 字数=${job.text.length} sessionId=${job.requestedSessionId || '(沿用当前)'} 队列长度=${queue.length}`);
  void pump();
}

function handleCancel(msg, id) {
  const cancelId = id;
  const targetHint = normalizeId(msg.targetId) ?? normalizeId(msg.target);
  // 若 targetId（或 cancel 自身的 id）命中排队中的提问：只撤销那一条。
  let queuedIndex = -1;
  if (targetHint) queuedIndex = queue.findIndex(job => job.id === targetHint);
  if (queuedIndex < 0 && cancelId) queuedIndex = queue.findIndex(job => job.id === cancelId);
  if (queuedIndex >= 0) {
    const [job] = queue.splice(queuedIndex, 1);
    job.cancelled = true;
    send({ type: 'cancelled', id: job.id, reason: 'cancel' });
    if (cancelId && cancelId !== job.id) send({ type: 'cancelled', id: cancelId, reason: 'cancel', targetId: job.id });
    log(`取消排队中的提问 id=${job.id}`);
    return;
  }

  const targetsActive = targetHint ? (active !== null && active.id === targetHint) : true;
  if (active && !active.cancelled && targetsActive) {
    const activeId = active.id;
    active.cancelled = true;
    active.cancelRequestedAt = performance.now();
    // 已发给模型的提问会留在会话历史里；作废旧会话，下一条提问换新 sessionId，
    // 这样用户取消后不会再被补答（DSH resume 会修复中断轮次，但不会删掉那条提问）。
    if (active.sessionId) retireSession(active.sessionId, 'cancel');
    send({ type: 'cancelled', id: activeId, reason: 'cancel' });
    if (cancelId && cancelId !== activeId) send({ type: 'cancelled', id: cancelId, reason: 'cancel', targetId: activeId });
    log(`取消进行中的提问 id=${activeId}，关闭并重启大脑运行时`);
    // SDK 没有原生取消：关闭 harness（子进程随之结束）→ 回收完成后自动重启。
    void resetRuntime('cancel');
    return;
  }

  if (cancelId) send({ type: 'cancelled', id: cancelId, reason: 'idle', detail: '当前没有进行中的提问' });
  else send({ type: 'cancelled', id: null, reason: 'idle' });
}

function handleNewSession(msg, id) {
  const ackId = id || `new-${randomUUID()}`;
  if (active?.sessionId) retiredSessions.add(active.sessionId);
  if (currentSessionId) retiredSessions.add(currentSessionId);
  currentSessionId = null;
  const dropped = [];
  let hadActive = false;
  if (active) {
    hadActive = true;
    if (!active.cancelled) {
      active.cancelled = true;
      dropped.push(active.id);
    }
  }
  while (queue.length > 0) {
    const job = queue.shift();
    if (!job.cancelled) {
      job.cancelled = true;
      dropped.push(job.id);
    }
  }
  for (const droppedId of dropped) send({ type: 'cancelled', id: droppedId, reason: 'newSession' });
  // 主进程 main.cjs 处理 type=newSession 来取 sessionId；lead 约定的 type=session 同时回一份别名。
  send({ type: 'newSession', id: ackId, sessionId: null, detail: '已开启新对话' });
  send({ type: 'session', id: ackId, sessionId: null, detail: '已开启新对话' });
  log(`newSession id=${ackId}：已清空当前会话` + (hadActive ? '；打断进行中的提问并重启运行时' : '') + (dropped.length ? `；取消 ${dropped.length} 条提问` : ''));
  if (hadActive) {
    // 若主进程先发了 cancel，本调用会与那一次 reset 串行合并，最终只拉起一个新运行时。
    void resetRuntime('newSession');
  }
}

function handlePing(id) {
  send({
    type: 'pong',
    id: id ?? null,
    ok: true,
    ready: Boolean(runtime),
    warming: !runtime && !shuttingDown,
    busy: Boolean(active),
    queued: queue.length,
    sessionId: currentSessionId,
    profile: PROFILE,
    preset: PRESET,
    provider: PROVIDER,
    model: MODEL,
    reasoningEffort: REASONING_EFFORT ?? 'default',
    maxTokens: MAX_TOKENS,
    startupMs: lastReadyInfo?.startupMs ?? null,
    uptimeMs: Math.round(performance.now() - BOOT_AT),
    ts: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// 行协议入口
// ---------------------------------------------------------------------------

function handleLine(rawLine) {
  const line = String(rawLine ?? '').trim();
  if (!line) return;
  if (shuttingDown) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    log(`无法解析 stdin JSON：${clip(line, 200)}`);
    emitError(null, `无法解析请求 JSON：${oneLine(errorText(err))}`, { code: 'bad-json' });
    return;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    emitError(null, '请求必须是 JSON 对象', { code: 'bad-request' });
    return;
  }
  const id = normalizeId(msg.id);
  switch (msg.type) {
    case 'ask':
      handleAsk(msg, id);
      break;
    case 'cancel':
      handleCancel(msg, id);
      break;
    case 'newSession':
      handleNewSession(msg, id);
      break;
    case 'ping':
      handlePing(id);
      break;
    case 'shutdown':
      void shutdown(0);
      break;
    default:
      emitError(id, `不支持的请求类型：${String(msg.type)}`, { code: 'bad-request' });
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

async function shutdown(code = 0) {
  shuttingDown = true;
  if (exitStarted) return;
  exitStarted = true;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (active && !active.cancelled) {
    active.cancelled = true;
    send({ type: 'cancelled', id: active.id, reason: 'shutdown' });
  }
  for (const job of queue.splice(0)) {
    job.cancelled = true;
    send({ type: 'cancelled', id: job.id, reason: 'shutdown' });
  }
  log(`正在退出（code=${code}）…`);
  try { await resetRuntime('shutdown', { warm: false }); } catch { /* 退出清理尽力而为 */ }
  try { if (rl) rl.close(); } catch { /* 忽略 */ }
  try { process.stdin.pause(); } catch { /* 忽略 */ }
  log('退出清理完成');
  // 留一小段时间让管道刷新，再保证进程退出。
  setTimeout(() => process.exit(code), 30);
}

function main() {
  log(`大脑桥启动 pid=${process.pid} node=${process.version} profile=${PROFILE} provider=${PROVIDER} model=${MODEL} reasoning=${REASONING_EFFORT ?? 'default'} maxTokens=${MAX_TOKENS} initTimeoutMs=${INIT_TIMEOUT_MS} askTimeoutMs=${ASK_TIMEOUT_MS}`);
  log(`路径：sdk=${SDK_CLIENT} patch=${PATCH_FILE} cwd=${BRAIN_CWD} dshHome=${DSH_HOME}${DSH_BIN ? ` dshBin=${DSH_BIN}` : ''}`);

  process.stdout.on('error', (err) => {
    stdoutUsable = false;
    log(`stdout 错误：${oneLine(errorText(err))}`);
    void shutdown(0);
  });
  process.stdin.on('error', (err) => {
    log(`stdin 错误：${oneLine(errorText(err))}`);
    void shutdown(0);
  });

  rl = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  rl.on('line', handleLine);
  rl.on('close', () => {
    if (!exitStarted) {
      log('stdin 已关闭，开始退出');
      void shutdown(0);
    }
  });

  process.on('SIGINT', () => { void shutdown(0); });
  process.on('SIGTERM', () => { void shutdown(0); });
  process.on('SIGHUP', () => { void shutdown(0); });
  process.on('uncaughtException', (err) => {
    log(`uncaughtException：${oneLine(errorText(err))}；${stackText(err)}`);
    void shutdown(1);
  });
  process.on('unhandledRejection', (reason) => {
    log(`unhandledRejection：${oneLine(errorText(reason))}；${stackText(reason)}`);
  });

  void warmUp('startup');
}

main();
