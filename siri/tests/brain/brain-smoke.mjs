#!/usr/bin/env node
/**
 * Siri大脑桥真实冒烟测试（需要本机 DSH 登录态与网络，约 1–2 分钟）。
 * 运行：node siri/tests/brain/brain-smoke.mjs   （或在 siri 下 npm run test:brain）
 *
 * 覆盖：冷启动 ready / ping / 坏输入不崩 / 3 个真实提问 /
 *       同进程上下文续问 / newSession 清理上下文 / 进程重启后按 sessionId resume 续问。
 * 证据写入 tests/brain/evidence/smoke.json（含全部收发与 stderr 日志）。
 */
import assert from 'node:assert/strict';
import { BrainClient, saveEvidence, sleep, withoutInternalFields } from './lib.mjs';

const runStart = Date.now();
const runStamp = new Date(runStart).toISOString();
const records = {
  ok: false,
  runAt: runStamp,
  env: {
    node: process.version,
    platform: process.platform,
    cwd: process.cwd(),
    reasoningEffort: 'low',
  },
  settings: null,
  startup: null,
  startupAfterProcessRestart: null,
  control: {},
  answers: [],
  checks: [],
  processes: [],
};

let client = null;
let resumedClient = null;
let failure = null;

function check(name, fn) {
  fn();
  records.checks.push(name);
  console.log(`  ✓ ${name}`);
}

function assertSpeakable(text) {
  assert.equal(typeof text, 'string', 'final.text 必须是字符串');
  assert.ok(text.trim().length > 0, 'final.text 不能为空');
  assert.ok(!text.includes('```'), '回答不应包含代码围栏');
  assert.ok(!/^\s*\|.*\|\s*$/m.test(text), '回答不应包含 Markdown 表格行');
  assert.ok(!/^\s{0,3}#{1,6}\s+/m.test(text), '回答不应包含 Markdown 标题');
  assert.ok(!/\*\*[^*\n]+\*\*/.test(text), '回答不应包含 Markdown 加粗');
}

async function ask(target, { id, text, sessionId }) {
  const from = target.messages.length;
  target.send({ type: 'ask', id, text, ...(sessionId ? { sessionId } : {}) });
  const response = await target.waitFor(
    message => (message.type === 'final' || message.type === 'error') && message.id === id,
    { from, timeoutMs: 260_000, label: `final/error ${id}` },
  );
  return response;
}

function recordAnswer(target, { id, kind, prompt, sentSessionId, response }) {
  const statuses = target.messages
    .filter(message => message.id === id && message.type === 'status')
    .map(message => ({ t: message.__t, state: message.state, detail: message.detail }));
  const entry = {
    id,
    kind,
    prompt,
    sentSessionId: sentSessionId || null,
    responseAtMs: response.__t,
    response: withoutInternalFields(response),
    statuses,
  };
  records.answers.push(entry);
  return entry;
}

try {
  console.log('[smoke] 启动真实大脑桥（sdk-preset / siri 桌面智能体 / deepseek-account / deepseek-flash / reasoning=low）…');
  client = new BrainClient({ label: 'smoke-main', env: { SIRI_BRAIN_REASONING: 'low' } }).start();

  const ready = await client.waitFor(message => message.type === 'ready', {
    timeoutMs: 250_000, label: '首次 ready',
  });
  records.startup = {
    warmMs: ready.warmMs,
    startupMs: ready.startupMs,
    capturedAt: new Date().toISOString(),
    detail: ready.detail,
  };
  records.settings = {
    profile: ready.profile,
    preset: ready.preset,
    provider: ready.provider,
    model: ready.model,
    reasoningEffort: ready.reasoningEffort,
    maxTokens: ready.maxTokens,
    node: ready.node ?? records.env.node,
  };
  console.log(`[smoke] ready：${ready.detail}；握手 ${ready.warmMs}ms，进程起到就绪 ${ready.startupMs}ms`);
  check('冷启动输出 ready，profile/preset/provider/model 正确', () => {
    assert.equal(ready.profile, 'sdk-preset');
    assert.equal(ready.preset, 'siri');
    assert.equal(ready.provider, 'deepseek-account');
    assert.equal(ready.model, 'deepseek-flash');
    assert.ok(Number.isFinite(ready.startupMs) && ready.startupMs > 0);
  });

  // —— ping ——
  let from = client.messages.length;
  client.send({ type: 'ping', id: 'ping-1' });
  const pong = await client.waitFor(message => message.type === 'pong' && message.id === 'ping-1', {
    from, timeoutMs: 10_000, label: 'ping-1 的 pong',
  });
  records.control.ping = withoutInternalFields(pong);
  console.log(`[smoke] ping → ready=${pong.ready} busy=${pong.busy} queued=${pong.queued}`);
  check('ping 返回 pong，大脑就绪且空闲', () => {
    assert.equal(pong.ok, true);
    assert.equal(pong.ready, true);
    assert.equal(pong.busy, false);
    assert.equal(pong.queued, 0);
  });

  // —— 坏输入不得杀死大脑 ——
  from = client.messages.length;
  client.sendRaw('{this is not json\n');
  const badJson = await client.waitFor(message => message.type === 'error' && message.id === null, {
    from, timeoutMs: 10_000, label: '坏 JSON 的 error',
  });
  records.control.badJson = withoutInternalFields(badJson);
  check('坏 JSON 返回 id=null 的 error，不崩溃', () => {
    assert.match(badJson.message, /JSON/i);
  });

  from = client.messages.length;
  client.send({ type: 'ask', id: 'bad-empty-ask', text: '   ' });
  const badAsk = await client.waitFor(message => message.type === 'error' && message.id === 'bad-empty-ask', {
    from, timeoutMs: 10_000, label: '空问题的 error',
  });
  records.control.emptyAsk = withoutInternalFields(badAsk);
  check('空 ask.text 返回对应 id 的 error', () => {
    assert.match(badAsk.message, /非空/);
  });

  // —— Q1 真实提问 ——
  console.log('\n[smoke] Q1：用一句话介绍杭州。');
  const r1 = await ask(client, { id: 'q1', text: '用一句话介绍杭州。' });
  recordAnswer(client, { id: 'q1', kind: 'new-session', prompt: '用一句话介绍杭州。', response: r1 });
  check('Q1 返回 final', () => assert.equal(r1.type, 'final'));
  check('Q1 回答是可朗读纯文本', () => assertSpeakable(r1.text));
  check('Q1 带 sessionId 与实际耗时 ms', () => {
    assert.ok(typeof r1.sessionId === 'string' && r1.sessionId.length > 0);
    assert.ok(Number.isFinite(r1.ms) && r1.ms > 0);
    assert.ok(Number.isFinite(r1.answerMs) && r1.answerMs > 0);
  });
  console.log(`  → ${r1.text}\n    sessionId=${r1.sessionId} ms=${r1.ms} answerMs=${r1.answerMs}`);

  // —— Q2 同进程上下文续问 ——
  console.log('\n[smoke] Q2（续问）：那里适合什么时候去？');
  const r2 = await ask(client, { id: 'q2', text: '那里适合什么时候去？', sessionId: r1.sessionId });
  recordAnswer(client, { id: 'q2', kind: 'follow-up-same-process', prompt: '那里适合什么时候去？', sentSessionId: r1.sessionId, response: r2 });
  check('Q2 返回 final，沿用了同一个 sessionId', () => {
    assert.equal(r2.type, 'final');
    assert.equal(r2.sessionId, r1.sessionId);
  });
  check('Q2 回答接住了「那里」的上下文（在说杭州/季节）', () => {
    assertSpeakable(r2.text);
    assert.match(r2.text, /杭州|西湖|桂花|春|秋|季节|三月|四月|九月|十月|十一月/);
  });
  console.log(`  → ${r2.text}\n    sessionId=${r2.sessionId} ms=${r2.ms} answerMs=${r2.answerMs}`);

  // —— Q3 真实提问（同一会话内的新独立问题） ——
  console.log('\n[smoke] Q3：一加一等于几？请只回答数字。');
  const r3 = await ask(client, { id: 'q3', text: '一加一等于几？请只回答数字。' });
  recordAnswer(client, { id: 'q3', kind: 'same-session-new-question', prompt: '一加一等于几？请只回答数字。', response: r3 });
  check('Q3 返回 final 且答案正确（2 / 二）', () => {
    assert.equal(r3.type, 'final');
    assert.match(r3.text, /2|二/);
    assert.equal(r3.sessionId, r1.sessionId);
  });
  console.log(`  → ${r3.text}\n    sessionId=${r3.sessionId} ms=${r3.ms} answerMs=${r3.answerMs}`);

  // —— newSession（空闲时） ——
  const readyCountBefore = client.messages.filter(message => message.type === 'ready').length;
  from = client.messages.length;
  client.send({ type: 'newSession', id: 'new-1' });
  const newAck = await client.waitFor(message => message.type === 'newSession' && message.id === 'new-1', {
    from, timeoutMs: 10_000, label: 'newSession ack',
  });
  const sessionAlias = await client.waitFor(message => message.type === 'session' && message.id === 'new-1', {
    from, timeoutMs: 10_000, label: 'session alias ack',
  });
  await sleep(300);
  records.control.newSessionAck = withoutInternalFields(newAck);
  records.control.sessionAliasAck = withoutInternalFields(sessionAlias);
  check('newSession 返回 newSession + session 两个 ack，sessionId=null，空闲时不重启', () => {
    assert.equal(newAck.sessionId, null);
    assert.equal(sessionAlias.sessionId, null);
    assert.equal(client.messages.filter(message => message.type === 'ready').length, readyCountBefore);
  });

  // —— Q4 newSession 后问刚才的城市：应无上下文 ——
  console.log('\n[smoke] Q4（newSession 后）：我们刚才聊的是哪座城市？');
  const r4 = await ask(client, { id: 'q4', text: '我们刚才聊的是哪座城市？' });
  recordAnswer(client, { id: 'q4', kind: 'after-newSession-no-context', prompt: '我们刚才聊的是哪座城市？', response: r4 });
  check('Q4 返回 final，会话已换新，不应知道之前聊过杭州', () => {
    assert.equal(r4.type, 'final');
    assert.notEqual(r4.sessionId, r1.sessionId);
    assert.ok(!/杭州|西湖/.test(r4.text), `清空上下文后不应说出杭州，实际：${r4.text}`);
    assert.match(r4.text, /不知道|没有|还没|新的对话|不记得|不清楚|无法|没聊|记不得|未提到|哪座城市|哪座/);
  });
  console.log(`  → ${r4.text}\n    sessionId=${r4.sessionId} ms=${r4.ms} answerMs=${r4.answerMs}`);

  // —— Q5 新会话内继续聊，验证新上下文建立 ——
  console.log('\n[smoke] Q5：请用一句话介绍南京。');
  const r5 = await ask(client, { id: 'q5', text: '请用一句话介绍南京。' });
  recordAnswer(client, { id: 'q5', kind: 'new-session-continues', prompt: '请用一句话介绍南京。', response: r5 });
  check('Q5 返回 final，沿用 Q4 的新 sessionId', () => {
    assert.equal(r5.type, 'final');
    assert.equal(r5.sessionId, r4.sessionId);
    assertSpeakable(r5.text);
    assert.match(r5.text, /南京|金陵|六朝|古都/);
  });
  console.log(`  → ${r5.text}\n    sessionId=${r5.sessionId} ms=${r5.ms} answerMs=${r5.answerMs}`);

  // —— 正常关闭第一个大脑进程 ——
  const exit1 = await client.closeStdin(30_000);
  records.processes.push({ label: 'smoke-main', pid: client.child.pid, exit: exit1, transcript: client.transcript });
  check('关闭 stdin 后第一个大脑进程以 code=0 正常退出', () => {
    assert.equal(exit1.code, 0);
  });
  check('stdout 全程只有协议 JSON 行', () => {
    assert.deepEqual(client.protocolErrors, []);
  });

  // —— 新进程 + 主进程保存的 sessionId → resumeSession 续问 ——
  console.log('\n[smoke] 重启大脑进程，用磁盘上的 sessionId 续问…');
  resumedClient = new BrainClient({ label: 'smoke-resumed', env: { SIRI_BRAIN_REASONING: 'low' } }).start();
  const ready2 = await resumedClient.waitFor(message => message.type === 'ready', {
    timeoutMs: 250_000, label: '第二次启动 ready',
  });
  records.startupAfterProcessRestart = {
    warmMs: ready2.warmMs,
    startupMs: ready2.startupMs,
    capturedAt: new Date().toISOString(),
    detail: ready2.detail,
  };
  console.log(`[smoke] 第二次 ready：握手 ${ready2.warmMs}ms，进程起到就绪 ${ready2.startupMs}ms`);

  console.log('[smoke] Q6（新进程 resume 后）：那边秋天有什么值得看的？');
  const r6 = await ask(resumedClient, { id: 'q6', text: '那边秋天有什么值得看的？', sessionId: r2.sessionId });
  recordAnswer(resumedClient, { id: 'q6', kind: 'resume-after-process-restart', prompt: '那边秋天有什么值得看的？', sentSessionId: r2.sessionId, response: r6 });
  check('Q6 在新进程里 resume 成功：返回 final 且 sessionId 不变', () => {
    assert.equal(r6.type, 'final');
    assert.equal(r6.sessionId, r2.sessionId);
  });
  check('Q6 回答接住了新进程里恢复的杭州上下文', () => {
    assertSpeakable(r6.text);
    assert.match(r6.text, /杭州|西湖|桂花|秋|银杏|红叶|满觉陇|龙井|梧桐|残荷|灵隐/);
  });
  console.log(`  → ${r6.text}\n    sessionId=${r6.sessionId} ms=${r6.ms} answerMs=${r6.answerMs}`);

  const exit2 = await resumedClient.closeStdin(30_000);
  records.processes.push({ label: 'smoke-resumed', pid: resumedClient.child.pid, exit: exit2, transcript: resumedClient.transcript });
  check('第二个大脑进程也以 code=0 正常退出，stdout 无脏数据', () => {
    assert.equal(exit2.code, 0);
    assert.deepEqual(resumedClient.protocolErrors, []);
  });
} catch (err) {
  failure = err;
  console.error('\n[smoke] 失败：', err?.stack || err);
  if (client) console.error('[smoke] main stderr 尾部：\n' + client.stderrTail(4000));
  if (resumedClient) console.error('[smoke] resumed stderr 尾部：\n' + resumedClient.stderrTail(4000));
} finally {
  if (client && !client.exitInfo) {
    records.processes.push({ label: 'smoke-main', pid: client.child?.pid, exit: null, transcript: client.transcript });
    await client.dispose();
  }
  if (resumedClient && !resumedClient.exitInfo) {
    records.processes.push({ label: 'smoke-resumed', pid: resumedClient.child?.pid, exit: null, transcript: resumedClient.transcript });
    await resumedClient.dispose();
  }
  records.ok = failure === null;
  records.durationMs = Date.now() - runStart;
  if (failure) records.failure = String(failure?.stack || failure);
  const file = saveEvidence('smoke.json', records);
  console.log(`\n[smoke] ${records.ok ? 'PASS' : 'FAIL'}，总耗时 ${(records.durationMs / 1000).toFixed(1)}s，证据：${file}`);
  process.exitCode = failure ? 1 : 0;
}
