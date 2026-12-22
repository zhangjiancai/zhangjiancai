#!/usr/bin/env node
/**
 * 慢客户端测试（自测用）
 *
 * 场景：一个视频客户端连上后完全不读数据（模拟卡死的 App），
 * 验证 relay 不会因此阻塞视频源：
 *   1. 服务端在 slow-client 背压超时后主动断开这个慢客户端（不拖死源）；
 *   2. 之后新接入的正常客户端仍能立刻收到 DX2V 头 + 持续码流。
 *
 * 用法（服务端用较短的超时启动便于测试，例如 --slow-client-ms=2500）：
 *   node server.mjs --no-adb --slow-client-ms=2500 --exit-after-ms=16000
 *   node tests/slow-client-test.mjs --wait-ms=7000
 */

import net from 'node:net';
import process from 'node:process';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { opts.help = true; continue; }
    if (!a.startsWith('--')) continue;
    let [k, ...rest] = a.slice(2).split('=');
    opts[k] = rest.length ? rest.join('=') : argv[++i];
  }
  return opts;
}

function connect(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    s.once('connect', () => { s.setNoDelay(true); resolve(s); });
    s.once('error', reject);
  });
}

const HEADER_LEN = 16;

function collect(sock, durationMs) {
  return new Promise((resolve) => {
    let header = null;
    let pending = Buffer.alloc(0);
    let bytes = 0;
    let chunks = 0;
    let lastAt = null;
    let firstAt = null;
    const timer = setTimeout(() => {
      sock.off('data', onData);
      resolve({ header, bytes, chunks, firstAt, lastAt });
    }, durationMs);
    function onData(b) {
      chunks += 1;
      const now = Date.now();
      if (!header) {
        pending = Buffer.concat([pending, b]);
        if (pending.length >= HEADER_LEN) {
          header = {
            magic: pending.subarray(0, 4).toString('ascii'),
            version: pending[4],
            codec: pending[5],
            width: pending.readUInt32BE(8),
            height: pending.readUInt32BE(12),
          };
          const rest = pending.subarray(HEADER_LEN);
          pending = Buffer.alloc(0);
          bytes += rest.length;
          if (rest.length) { if (firstAt === null) firstAt = now; lastAt = now; }
        }
        return;
      }
      bytes += b.length;
      if (firstAt === null) firstAt = now;
      lastAt = now;
    }
    sock.on('data', onData);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('用法: node tests/slow-client-test.mjs [--video-port=27183] [--wait-ms=7000] [--host=127.0.0.1]');
    return;
  }
  const host = opts.host ?? '127.0.0.1';
  const port = Number(opts['video-port'] ?? 27183);
  const waitMs = Number(opts['wait-ms'] ?? 7000);

  // 1) 慢客户端：连上就 pause()，完全不读
  console.log(`[slow-test] 连接 ${host}:${port} 后立刻暂停读取，模拟卡死的 App，等待 ${waitMs}ms ...`);
  let slow = null;
  let slowClosed = false;
  let slowError = null;
  try {
    slow = await connect(host, port);
    slow.pause();
    await new Promise((r) => setTimeout(r, 200));
    slow.on('close', () => { slowClosed = true; });
    slow.on('error', (err) => { slowError = err.code ?? err.message; });
    await sleep(waitMs);
    slow.resume(); // 恢复读取，让 FIN/RST/积压数据被处理，观察连接状态
    await sleep(1000);
  } catch (err) {
    check('慢客户端连接异常', false, err.message);
  }
  console.log(`[slow-test] 慢客户端状态: closed=${slowClosed} error=${slowError ?? '(none)'}`);
  check('服务端断开了慢客户端（背压超时）', slowClosed || slowError !== null, `closed=${slowClosed} error=${slowError}`);
  if (slow) slow.destroy();

  // 2) 正常客户端：应立刻收到头 + 持续码流（证明视频源没被慢客户端拖死）
  console.log('[slow-test] 慢客户端被清理后，接入一个正常客户端 ...');
  let fast = null;
  try {
    fast = await connect(host, port);
    const res = await collect(fast, 2000);
    console.log(`[slow-test] 正常客户端: 头=${res.header ? `${res.header.magic} ${res.header.width}x${res.header.height}` : '无'} bytes=${res.bytes} chunks=${res.chunks}`);
    check('慢客户端之后，新客户端收到 DX2V 头', !!res.header && res.header.magic === 'DX2V');
    check('慢客户端之后，码流仍持续到达（源未被阻塞）', res.bytes > 10000 && res.chunks >= 5, `bytes=${res.bytes} chunks=${res.chunks}`);
  } catch (err) {
    check('正常客户端连接/收流失败', false, err.message);
  } finally {
    if (fast) fast.destroy();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('\n---------------- 慢客户端测试汇总 ----------------');
  console.log(`检查项: ${results.length}，通过: ${results.length - failed.length}，失败: ${failed.length}`);
  console.log(failed.length === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((err) => { console.error('异常:', err?.stack ?? err); process.exitCode = 1; });
