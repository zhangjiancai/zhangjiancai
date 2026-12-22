#!/usr/bin/env node
/**
 * 带超时的 adb 执行器（给 dexcast-service / 脚本用，避免 adb 卡死拖住整个服务）。
 *
 * 用法：
 *   node adb-run.mjs <adb路径> <超时ms> <adb 参数...>
 *
 * 输出：把 adb 的 stdout+stderr 原样打到自己的 stdout；超时则杀掉 adb 并以 124 退出。
 */
import { spawn } from 'node:child_process';

const [, , adbPath, timeoutArg, ...adbArgs] = process.argv;
const timeoutMs = Number(timeoutArg) || 10000;

if (!adbPath || !Number.isFinite(timeoutMs) || adbArgs.length === 0) {
  console.error('usage: node adb-run.mjs <adbPath> <timeoutMs> <adb args...>');
  process.exit(2);
}

let done = false;
const finish = (code) => {
  if (done) return;
  done = true;
  process.exitCode = code;
};

let child;
try {
  child = spawn(adbPath, adbArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  console.error('adb-run spawn error: ' + e.message);
  process.exit(127);
}

child.stdout.on('data', (d) => process.stdout.write(d));
child.stderr.on('data', (d) => process.stdout.write(d));

const timer = setTimeout(() => {
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
  finish(124);
}, timeoutMs);

child.on('exit', (code) => {
  clearTimeout(timer);
  finish(code === null ? 1 : code);
});
child.on('error', (e) => {
  clearTimeout(timer);
  console.error('adb-run error: ' + e.message);
  finish(127);
});
