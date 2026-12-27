/**
 * 测试用最小 stdio 客户端：启动真实 brain.mjs 子进程，按行收发 JSON，
 * 并记录带相对时间的完整 transcript，供 RESULTS.md 引用。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LINGXI_ROOT = path.resolve(HERE, '..', '..');
export const BRAIN_SCRIPT = path.join(LINGXI_ROOT, 'src', 'brain.mjs');
export const EVIDENCE_DIR = path.join(HERE, 'evidence');

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function saveEvidence(name, payload) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const file = path.join(EVIDENCE_DIR, name);
  writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return file;
}

export function withoutInternalFields(message) {
  const copy = { ...message };
  delete copy.__t;
  return copy;
}

export class BrainClient {
  constructor({ env = {}, label = 'brain' } = {}) {
    this.label = label;
    this.env = env;
    this.messages = [];
    this.transcript = [];
    this.stderr = '';
    this.exitInfo = null;
    this.spawnError = null;
    this.protocolErrors = [];
    this.startedAt = null;
    this.child = null;
    this.exit = null;
    this._waiters = [];
  }

  start() {
    this.startedAt = Date.now();
    this.transcript.push({
      dir: 'meta', t: 0, event: 'spawn', node: process.version,
      platform: process.platform, script: BRAIN_SCRIPT, envOverrides: this.env,
    });
    const child = spawn(process.execPath, [BRAIN_SCRIPT], {
      cwd: LINGXI_ROOT,
      env: { ...process.env, ...this.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.transcript.push({ dir: 'meta', t: 0, event: 'pid', pid: child.pid });
    let outBuffer = '';
    let errBuffer = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      outBuffer += chunk;
      let index;
      while ((index = outBuffer.indexOf('\n')) >= 0) {
        const line = outBuffer.slice(0, index).replace(/\r$/, '');
        outBuffer = outBuffer.slice(index + 1);
        this._onStdoutLine(line);
      }
    });
    child.stderr.on('data', (chunk) => {
      this.stderr += chunk;
      errBuffer += chunk;
      let index;
      while ((index = errBuffer.indexOf('\n')) >= 0) {
        const line = errBuffer.slice(0, index).replace(/\r$/, '');
        errBuffer = errBuffer.slice(index + 1);
        this.transcript.push({ dir: 'err', t: this._now(), line });
      }
    });
    child.on('error', (err) => {
      this.spawnError = err;
      this._notify();
    });
    this.exit = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        this.exitInfo = { code, signal };
        this.transcript.push({ dir: 'meta', t: this._now(), event: 'exit', code, signal });
        this._notify();
        resolve(this.exitInfo);
      });
    });
    return this;
  }

  _now() {
    return this.startedAt === null ? 0 : Date.now() - this.startedAt;
  }

  _onStdoutLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      message = { type: '__nonjson__', line: trimmed };
      this.protocolErrors.push(trimmed);
    }
    const entry = { ...message, __t: this._now() };
    this.messages.push(entry);
    this.transcript.push({ dir: 'out', t: entry.__t, message });
    this._notify();
  }

  _notify() {
    for (const waiter of [...this._waiters]) waiter.check();
  }

  send(message) {
    this.transcript.push({ dir: 'in', t: this._now(), message });
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  sendRaw(text) {
    this.transcript.push({ dir: 'in', t: this._now(), raw: text });
    this.child.stdin.write(text);
  }

  waitFor(predicate, { timeoutMs = 60_000, from = 0, label = 'message' } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const entry = { check: () => {} };
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        const index = this._waiters.indexOf(entry);
        if (index >= 0) this._waiters.splice(index, 1);
        fn(value);
      };
      entry.check = () => {
        for (let i = Math.max(0, from); i < this.messages.length; i++) {
          let matched = false;
          try { matched = predicate(this.messages[i]); } catch { matched = false; }
          if (matched) {
            finish(resolve, this.messages[i]);
            return;
          }
        }
        if (this.spawnError) {
          finish(reject, new Error(`[${this.label}] 启动失败：${this.spawnError.message}`));
          return;
        }
        if (this.exitInfo) {
          finish(reject, new Error(`[${this.label}] 进程在等待 ${label} 时退出 ${JSON.stringify(this.exitInfo)}\n最近消息：\n${this.describeRecent()}\nstderr 尾部：\n${this.stderrTail()}`));
        }
      };
      this._waiters.push(entry);
      timer = setTimeout(() => {
        finish(reject, new Error(`[${this.label}] 等待 ${label} 超时（${timeoutMs}ms）\n最近消息：\n${this.describeRecent()}\nstderr 尾部：\n${this.stderrTail()}`));
      }, timeoutMs);
      entry.check();
    });
  }

  describeRecent(count = 8) {
    return this.messages.slice(-count).map(message => JSON.stringify(withoutInternalFields(message))).join('\n');
  }

  stderrTail(length = 2500) {
    return this.stderr.length > length ? this.stderr.slice(-length) : this.stderr;
  }

  async waitExit(timeoutMs = 30_000) {
    if (this.exitInfo) return this.exitInfo;
    return Promise.race([
      this.exit,
      sleep(timeoutMs).then(() => {
        throw new Error(`[${this.label}] 等待退出超时（${timeoutMs}ms）；stderr 尾部：\n${this.stderrTail()}`);
      }),
    ]);
  }

  async closeStdin(timeoutMs = 30_000) {
    try { this.child.stdin.end(); } catch { /* 已关闭 */ }
    return this.waitExit(timeoutMs);
  }

  async dispose() {
    if (!this.child || this.exitInfo) return;
    try { this.child.stdin.end(); } catch { /* 忽略 */ }
    try {
      await this.waitExit(15_000);
    } catch {
      try { this.child.kill(); } catch { /* 忽略 */ }
      try { await this.waitExit(5000); } catch { /* 忽略 */ }
    }
  }
}
