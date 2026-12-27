#!/usr/bin/env node
/**
 * 灵犀大脑桥控制路径真机测试（需要本机 DSH 登录态与网络，约 1–2 分钟）。
 * 运行：node lingxi/tests/brain/brain-controls.mjs
 *
 * 覆盖：
 *  - 同一时刻只跑一个提问：连续发两条，FIFO 依次 final；
 *  - cancel：回答进行中取消 → 立即 cancelled → 旧 harness 关闭重启 → 紧接着的新提问（主进程仍带旧
 *    sessionId）自动作废旧会话、开新对话，绝不把被取消的问题补答出来；
 *  - newSession（模拟主进程行为：先 cancel 当前提问，再发 newSession）→ cancelled + 新会话 ack → 重启后换新 sessionId；
 *  - 不存在的 sessionId → resume 失败(not found) 自动降级新会话，final 带回新 id 与 fallback 标记；
 *  - 优雅退出。
 * 证据写入 tests/brain/evidence/controls.json。
 */
import assert from 'node:assert/strict';
import { BrainClient, saveEvidence, sleep, withoutInternalFields } from './lib.mjs';

const runStart = Date.now();
const records = {
  ok: false,
  runAt: new Date(runStart).toISOString(),
  startup: null,
  queue: null,
  cancel: null,
  newSessionDuringAsk: null,
  missingSession: null,
  checks: [],
  answers: [],
  transcript: [],
};

let client = null;
let failure = null;

function check(name, fn) {
  fn();
  records.checks.push(name);
  console.log(`  ✓ ${name}`);
}

function assertSpeakable(text) {
  assert.equal(typeof text, 'string');
  assert.ok(text.trim().length > 0);
  assert.ok(!text.includes('```'));
  assert.ok(!/^\s*\|.*\|\s*$/m.test(text));
  assert.ok(!/^\s{0,3}#{1,6}\s+/m.test(text));
}

function statusesFor(id) {
  return client.messages
    .filter(message => message.id === id && message.type === 'status')
    .map(message => ({ t: message.__t, state: message.state, detail: message.detail }));
}

function recordAnswer(id, prompt, sentSessionId, response) {
  const entry = {
    id,
    prompt,
    sentSessionId: sentSessionId || null,
    response: withoutInternalFields(response),
    responseAtMs: response.__t,
    statuses: statusesFor(id),
  };
  records.answers.push(entry);
  return entry;
}

async function waitResult(id, from, timeoutMs = 260_000) {
  return client.waitFor(
    message => (message.type === 'final' || message.type === 'error') && message.id === id,
    { from, timeoutMs, label: `final/error ${id}` },
  );
}

try {
  console.log('[controls] 启动真实大脑桥…');
  client = new BrainClient({ label: 'controls', env: { LINGXI_BRAIN_REASONING: 'low' } }).start();
  const ready = await client.waitFor(message => message.type === 'ready', {
    timeoutMs: 250_000, label: '首次 ready',
  });
  records.startup = {
    warmMs: ready.warmMs,
    startupMs: ready.startupMs,
    detail: ready.detail,
    capturedAt: new Date().toISOString(),
  };
  console.log(`[controls] ready：握手 ${ready.warmMs}ms，进程起到就绪 ${ready.startupMs}ms`);

  // -------------------------------------------------------------------------
  // 1) 排队：两条连续发，只允许一个进行中
  // -------------------------------------------------------------------------
  console.log('\n[controls] 1) 连续发两条提问，验证 FIFO 与串行');
  let from = client.messages.length;
  const prompts = {
    'queue-a': '请用一句话介绍上海。',
    'queue-b': '请用一句话介绍成都。',
  };
  client.send({ type: 'ask', id: 'queue-a', text: prompts['queue-a'] });
  client.send({ type: 'ask', id: 'queue-b', text: prompts['queue-b'] });
  const queueA = await waitResult('queue-a', from);
  const queueB = await waitResult('queue-b', from, 300_000);
  const indexA = client.messages.indexOf(queueA);
  const indexB = client.messages.indexOf(queueB);
  const queueRecordA = recordAnswer('queue-a', prompts['queue-a'], null, queueA);
  const queueRecordB = recordAnswer('queue-b', prompts['queue-b'], null, queueB);
  records.queue = { a: queueRecordA, b: queueRecordB };
  check('两条都 final，且 A 先于 B 完成（串行 FIFO）', () => {
    assert.equal(queueA.type, 'final');
    assert.equal(queueB.type, 'final');
    assert.ok(indexA < indexB);
    assertSpeakable(queueA.text);
    assertSpeakable(queueB.text);
    assert.match(queueA.text, /上海|魔都|浦江|外滩|浦东/);
    assert.match(queueB.text, /成都|蓉城|天府|熊猫/);
  });
  check('排队的 B 也沿用了 A 建立的同一会话（B 的耗时包含排队）', () => {
    assert.equal(queueA.sessionId, queueB.sessionId);
    assert.ok(queueB.queueMs > 0, `B.queueMs=${queueB.queueMs}`);
    assert.ok(queueB.ms >= queueB.answerMs);
  });
  console.log(`  A → ${queueA.text}\n    ms=${queueA.ms} answerMs=${queueA.answerMs} queueMs=${queueA.queueMs}`);
  console.log(`  B → ${queueB.text}\n    ms=${queueB.ms} answerMs=${queueB.answerMs} queueMs=${queueB.queueMs}（串行等待）`);

  // -------------------------------------------------------------------------
  // 2) cancel 进行中的回答 → cancelled → 内部重启 → 紧接的提问继续
  // -------------------------------------------------------------------------
  console.log('\n[controls] 2) 回答进行中 cancel，然后不等待 ready 直接追问');
  const previousSession = queueA.sessionId;
  const longPrompt = '请用大约五百字，详细讲讲杭州从古至今的历史，分阶段说清楚。';
  from = client.messages.length;
  client.send({ type: 'ask', id: 'cancel-me', text: longPrompt });
  const thinking = await client.waitFor(
    message => message.type === 'status' && message.id === 'cancel-me' && message.state === 'thinking',
    { from, timeoutMs: 120_000, label: 'cancel-me 的 thinking 状态' },
  );
  await sleep(350); // 让模型请求真正在途
  const cancelFrom = client.messages.length;
  const cancelSentAt = Date.now();
  client.send({ type: 'cancel', id: 'cancel-me' });
  const cancelled = await client.waitFor(
    message => message.type === 'cancelled' && message.id === 'cancel-me',
    { from: cancelFrom, timeoutMs: 30_000, label: 'cancel-me 的 cancelled' },
  );
  const cancelAckMs = Date.now() - cancelSentAt;
  console.log(`  已取消：cancelled 在 ${cancelAckMs}ms 内到达；紧接着发送 after-cancel…`);

  // 主进程收到 cancelled 后会立刻允许用户再问，而且请求里仍带着 state 里的旧 sessionId；
  // 这里故意不等内部重启的 ready，并原样带旧 id，模拟真实主进程。
  const afterFrom = client.messages.length;
  client.send({ type: 'ask', id: 'after-cancel', text: '用一句话说声你好。', sessionId: previousSession });
  const afterCancel = await waitResult('after-cancel', afterFrom, 280_000);
  const readyAfterCancel = await client.waitFor(message => message.type === 'ready', {
    from: afterFrom, timeoutMs: 240_000, label: 'cancel 后内部重启的 ready',
  });
  records.cancel = {
    longPrompt,
    thinkingAt: thinking.__t,
    cancelled: withoutInternalFields(cancelled),
    cancelAckMs,
    readyAfterCancel: { warmMs: readyAfterCancel.warmMs, startupMs: readyAfterCancel.startupMs, atMs: readyAfterCancel.__t },
    afterCancel: recordAnswer('after-cancel', '用一句话说声你好。', previousSession, afterCancel),
  };
  check('cancel 立即回 cancelled，被取消的提问不再产生 final/error', () => {
    assert.equal(cancelled.reason, 'cancel');
    assert.equal(client.messages.filter(message => message.id === 'cancel-me' && (message.type === 'final' || message.type === 'error')).length, 0);
  });
  check('cancel 后旧 harness 被关闭并重启（收到新的 ready）', () => {
    assert.ok(Number.isFinite(readyAfterCancel.warmMs) && readyAfterCancel.warmMs > 0);
  });
  check('cancel 后紧接着的追问在重启后得到 final：旧会话作废并换新 sessionId，不补答被取消的长问题', () => {
    assert.equal(afterCancel.type, 'final', `实际：${JSON.stringify(withoutInternalFields(afterCancel))}`);
    assertSpeakable(afterCancel.text);
    assert.notEqual(afterCancel.sessionId, previousSession);
    assert.equal(afterCancel.fallback, 'session-retired');
    assert.ok(!/杭州|良渚|钱镠|大运河|西湖|吴越|南宋/.test(afterCancel.text), `不应夹带被取消问题的内容：${afterCancel.text}`);
    assert.ok(afterCancel.text.length <= 100, `问候应简短，不应被旧答案撑长：${afterCancel.text.length} 字`);
  });
  console.log(`  after-cancel → ${afterCancel.text}\n    sessionId=${afterCancel.sessionId} ms=${afterCancel.ms}（含内部重启等待）answerMs=${afterCancel.answerMs}`);

  // -------------------------------------------------------------------------
  // 3) 回答进行中 newSession（模拟主进程：先 cancel 再 newSession）
  // -------------------------------------------------------------------------
  console.log('\n[controls] 3) 回答进行中 newSession（先 cancel 再 newSession）');
  const oldSessionId = afterCancel.sessionId;
  from = client.messages.length;
  client.send({ type: 'ask', id: 'ns-interrupt', text: '请分别详细介绍中国的四大名著，每本至少两百字。' });
  await client.waitFor(
    message => message.type === 'status' && message.id === 'ns-interrupt' && message.state === 'thinking',
    { from, timeoutMs: 120_000, label: 'ns-interrupt 的 thinking 状态' },
  );
  await sleep(350);
  const nsFrom = client.messages.length;
  client.send({ type: 'cancel', id: 'ns-interrupt' });
  client.send({ type: 'newSession', id: 'new-session-1' });
  const nsCancelled = await client.waitFor(
    message => message.type === 'cancelled' && message.id === 'ns-interrupt',
    { from: nsFrom, timeoutMs: 30_000, label: 'ns-interrupt 的 cancelled' },
  );
  const nsAck = await client.waitFor(
    message => message.type === 'newSession' && message.id === 'new-session-1',
    { from: nsFrom, timeoutMs: 30_000, label: 'newSession ack' },
  );
  const nsAlias = await client.waitFor(
    message => message.type === 'session' && message.id === 'new-session-1',
    { from: nsFrom, timeoutMs: 30_000, label: 'session 别名 ack' },
  );
  const readyAfterNew = await client.waitFor(message => message.type === 'ready', {
    from: nsFrom, timeoutMs: 240_000, label: 'newSession 后内部重启的 ready',
  });
  const newAskFrom = client.messages.length;
  client.send({ type: 'ask', id: 'after-new-session', text: '请用一句话介绍南京。' });
  const afterNew = await waitResult('after-new-session', newAskFrom, 240_000);
  records.newSessionDuringAsk = {
    oldSessionId,
    interrupted: withoutInternalFields(nsCancelled),
    ack: withoutInternalFields(nsAck),
    alias: withoutInternalFields(nsAlias),
    readyAfterNewSession: { warmMs: readyAfterNew.warmMs, startupMs: readyAfterNew.startupMs, atMs: readyAfterNew.__t },
    afterNewSession: recordAnswer('after-new-session', '请用一句话介绍南京。', null, afterNew),
  };
  check('newSession 中断进行中的提问：cancelled + newSession/session ack(sessionId=null)', () => {
    assert.equal(nsCancelled.reason, 'cancel');
    assert.equal(nsAck.sessionId, null);
    assert.equal(nsAlias.sessionId, null);
    assert.equal(client.messages.filter(message => message.id === 'ns-interrupt' && (message.type === 'final' || message.type === 'error')).length, 0);
  });
  check('newSession 后重启并换用全新 sessionId，回答正常', () => {
    assert.equal(afterNew.type, 'final');
    assertSpeakable(afterNew.text);
    assert.match(afterNew.text, /南京|金陵|六朝|古都/);
    assert.notEqual(afterNew.sessionId, oldSessionId);
  });
  console.log(`  after-new-session → ${afterNew.text}\n    sessionId=${afterNew.sessionId}（旧 ${oldSessionId}）ms=${afterNew.ms}`);

  // -------------------------------------------------------------------------
  // 4) 不存在的 sessionId：resume not found → 自动新会话，不报错
  // -------------------------------------------------------------------------
  console.log('\n[controls] 4) 传入不存在的 sessionId，验证 resume 失败后自动降级新会话');
  const bogus = 'session-does-not-exist-000000000000000000000000';
  from = client.messages.length;
  client.send({ type: 'ask', id: 'missing-session', text: '请用一句话说声早安。', sessionId: bogus });
  const missing = await waitResult('missing-session', from, 240_000);
  records.missingSession = {
    bogusSessionId: bogus,
    response: withoutInternalFields(missing),
    responseAtMs: missing.__t,
    statuses: statusesOf('missing-session'),
  };
  check('不存在的 sessionId 不报错：final 带回新 sessionId 且标记 fallback=session-not-found', () => {
    assert.equal(missing.type, 'final');
    assertSpeakable(missing.text);
    assert.notEqual(missing.sessionId, bogus);
    assert.ok(typeof missing.sessionId === 'string' && missing.sessionId.length > 0);
    assert.equal(missing.fallback, 'session-not-found');
  });
  console.log(`  missing-session → ${missing.text}\n    sessionId=${missing.sessionId} fallback=${missing.fallback} ms=${missing.ms}`);

  // 收尾：ping + 优雅退出
  from = client.messages.length;
  client.send({ type: 'ping', id: 'ping-end' });
  const pong = await client.waitFor(message => message.type === 'pong' && message.id === 'ping-end', {
    from, timeoutMs: 10_000, label: 'ping-end',
  });
  records.finalPing = withoutInternalFields(pong);
  check('全部控制路径结束后大脑仍 ready、空闲、stdout 无脏数据', () => {
    assert.equal(pong.ready, true);
    assert.equal(pong.busy, false);
    assert.deepEqual(client.protocolErrors, []);
  });

  const exit = await client.closeStdin(30_000);
  records.exit = exit;
  check('关闭 stdin 后以 code=0 退出', () => assert.equal(exit.code, 0));
  records.transcript = client.transcript;
} catch (err) {
  failure = err;
  console.error('\n[controls] 失败：', err?.stack || err);
  if (client) console.error('[controls] stderr 尾部：\n' + client.stderrTail(5000));
} finally {
  if (client) {
    if (!client.exitInfo) {
      records.transcript = client.transcript;
      await client.dispose();
    } else if (records.transcript.length === 0) {
      records.transcript = client.transcript;
    }
  }
  records.ok = failure === null;
  records.durationMs = Date.now() - runStart;
  if (failure) records.failure = String(failure?.stack || failure);
  const file = saveEvidence('controls.json', records);
  console.log(`\n[controls] ${records.ok ? 'PASS' : 'FAIL'}，总耗时 ${(records.durationMs / 1000).toFixed(1)}s，证据：${file}`);
  process.exitCode = failure ? 1 : 0;
}

function statusesOf(id) {
  return client.messages
    .filter(message => message.id === id && message.type === 'status')
    .map(message => ({ t: message.__t, state: message.state, detail: message.detail }));
}
