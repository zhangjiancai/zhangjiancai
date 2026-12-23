import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WechatBridge, cleanText, parsePng } from '../tools/wechat.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pngHeader(width = 1080, height = 1840) {
  const b = Buffer.alloc(48);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

test('PNG validator accepts only bounded PNG headers; caption is text only and capped', () => {
  assert.deepEqual(parsePng(pngHeader()), { ok: true, width: 1080, height: 1840 });
  assert.equal(parsePng(Buffer.from('<svg></svg>')).ok, false);
  assert.equal(parsePng(pngHeader(100, 100)).ok, false);
  assert.equal(parsePng(pngHeader(3000, 1000)).ok, false);
  assert.equal(parsePng(Buffer.alloc(5)).ok, false);
  const s = cleanText('  你好\u0000\u0007 世界\n' + 'x'.repeat(700), 20);
  assert.ok(s.length <= 20);
  assert.ok(!s.includes('\u0000'));
});

test('WechatBridge rejects bad payloads before invoking any script', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'miansheng-wechat-'));
  try {
    fs.writeFileSync(path.join(tmp, 'send-media.mjs'), 'process.exit(9);');
    fs.mkdirSync(path.join(tmp, '.state'));
    fs.writeFileSync(path.join(tmp, '.state', 'wechat-bridge.json'), '{}');
    const bridge = new WechatBridge({ root: path.join(tmp, 'app'), bridgeDir: tmp });
    assert.equal(bridge.configured(), true);
    await assert.rejects(() => bridge.sendReport({ pngBase64: Buffer.from('<svg/>').toString('base64'), summary: 'x' }), (e) => e.code === 'bad_image' && e.status === 400);
    await assert.rejects(() => bridge.sendReport({ pngBase64: pngHeader().toString('base64'), summary: '   ' }), (e) => e.code === 'empty_summary');
    await assert.rejects(() => bridge.sendReport({ pngBase64: pngHeader().toString('base64'), summary: 'x'.repeat(400) }), (e) => e.code === 'send_failed');
    const missing = new WechatBridge({ root: path.join(tmp, 'app'), bridgeDir: path.join(tmp, 'missing') });
    await assert.rejects(() => missing.sendReport({ pngBase64: pngHeader().toString('base64'), summary: 'x' }), (e) => e.code === 'wechat_unavailable' && e.status === 503);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('local API enforces same-origin + session token, validates image, and passes fixed args to the bridge script', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'miansheng-wechat-api-'));
  const bridgeDir = path.join(tmp, 'bridge');
  fs.mkdirSync(path.join(bridgeDir, '.state'), { recursive: true });
  fs.writeFileSync(path.join(bridgeDir, '.state', 'wechat-bridge.json'), '{}');
  fs.writeFileSync(path.join(bridgeDir, 'send-media.mjs'), [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const args = process.argv.slice(2);",
    "fs.writeFileSync(path.join(process.env.WECHAT_STATE_DIR, 'sent.json'), JSON.stringify(args));",
    "console.log('已发送：' + JSON.stringify({ ok: true }));"
  ].join('\n'));
  const port = 19300 + Math.floor(Math.random() * 300);
  const child = spawn(process.execPath, ['tools/serve.mjs', String(port)], {
    cwd: ROOT, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', WECHAT_BRIDGE_DIR: bridgeDir, LOG: '0' }
  });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/api/health`)).ok; } catch { /* retry */ }
      if (!up) await sleep(120);
    }
    assert.equal(up, true, 'sleep server did not start');
    const base = `http://127.0.0.1:${port}`;
    const status = await (await fetch(base + '/api/wechat/wechat-does-not-exist')).json();
    assert.equal(status.ok, false);
    const st = await (await fetch(base + '/api/wechat/status')).json();
    assert.equal(st.ok, true);
    assert.equal(st.configured, true);
    assert.match(st.pushToken, /^[a-f0-9]{48}$/);
    const goodBody = JSON.stringify({ pngBase64: pngHeader().toString('base64'), summary: '示例摘要', sessionId: 'demo', demo: true });
    const headers = { 'Content-Type': 'application/json', 'X-Miansheng-Push': st.pushToken };
    // 无令牌 / 错误 Origin
    assert.equal((await fetch(base + '/api/wechat/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: goodBody })).status, 403);
    assert.equal((await fetch(base + '/api/wechat/report', { method: 'POST', headers: { ...headers, Origin: 'http://evil.example' }, body: goodBody })).status, 403);
    // 错误类型 / 坏图片
    assert.equal((await fetch(base + '/api/wechat/report', { method: 'POST', headers: { 'X-Miansheng-Push': st.pushToken, 'Content-Type': 'text/plain' }, body: goodBody })).status, 415);
    const bad = await fetch(base + '/api/wechat/report', { method: 'POST', headers, body: JSON.stringify({ pngBase64: Buffer.from('not png').toString('base64'), summary: 'x' }) });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'bad_image');
    // 正常路径：固定脚本、固定文件、只有摘要与路径参数
    const res = await fetch(base + '/api/wechat/report', { method: 'POST', headers, body: goodBody });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.ok, true);
    assert.equal(body.width, 1080);
    assert.equal(body.demo, true);
    const sent = JSON.parse(fs.readFileSync(path.join(bridgeDir, '.state', 'sent.json'), 'utf8'));
    assert.equal(sent.length, 3);
    assert.ok(sent[0].endsWith('.png'));
    assert.equal(sent[1], '--caption');
    assert.equal(sent[2], '示例摘要');
  } finally {
    child.kill();
    await sleep(250);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
