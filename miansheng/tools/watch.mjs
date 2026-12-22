/* Mi Fitness 睡眠桥 — 调用现有 venv 里的 mi_fitness SDK，只读。
 * token 不经过浏览器；Node 进程只把归一化后的睡眠记录交给前端。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

function lastJson(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* fall through */ }
  for (const line of t.split(/\r?\n/).reverse()) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try { return JSON.parse(s); } catch { /* keep looking */ }
  }
  return null;
}

export class WatchBridge {
  constructor({ python, token, script, timeout = 90000, cacheMs = 120000 } = {}) {
    this.python = python;
    this.token = token;
    this.script = script;
    this.timeout = timeout;
    this.cacheMs = cacheMs;
    this.cache = new Map();
    this.lastError = null;
  }

  configured() {
    return !!(this.python && this.token && this.script
      && fs.existsSync(this.python) && fs.existsSync(this.token) && fs.existsSync(this.script));
  }

  tokenExists() {
    return !!(this.token && fs.existsSync(this.token));
  }

  async read({ days = 7, start = '', end = '', force = false } = {}) {
    if (!this.configured()) {
      return {
        ok: false,
        code: this.tokenExists() ? 'not_configured' : 'needs_auth',
        error: this.tokenExists()
          ? '手表桥未配置：找不到 Python、脚本或 token 路径'
          : '还没有 Mi Fitness 授权 token；请先扫码登录一次'
      };
    }
    const key = `${start}|${end}|${days}`;
    const hit = this.cache.get(key);
    if (!force && hit && Date.now() - hit.at < this.cacheMs) {
      return { ...hit.data, cached: true };
    }
    try {
      const args = [this.script, '--token', this.token, '--days', String(days)];
      if (start) args.push('--start', String(start));
      if (end) args.push('--end', String(end));
      const { stdout, stderr } = await execFileP(this.python, args, {
        cwd: path.dirname(path.dirname(this.script)),
        windowsHide: true,
        timeout: this.timeout,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', LOGURU_LEVEL: 'ERROR' }
      });
      const j = lastJson(stdout);
      if (!j) {
        throw new Error(String(stderr || stdout || '手表桥没有返回 JSON').slice(0, 400));
      }
      if (!j.ok) {
        this.lastError = j.error || '手表数据读取失败';
        return { ...j, fetchedAt: Date.now() };
      }
      this.lastError = null;
      this.cache.set(key, { at: Date.now(), data: j });
      return j;
    } catch (err) {
      this.lastError = String(err.message || err).slice(0, 500);
      return {
        ok: false,
        code: /needs_auth|token/i.test(this.lastError) ? 'needs_auth' : 'watch_error',
        error: this.lastError,
        fetchedAt: Date.now()
      };
    }
  }

  status() {
    const hit = [...this.cache.values()].sort((a, b) => b.at - a.at)[0];
    const latest = hit?.data?.records?.[0];
    return {
      configured: this.configured(),
      tokenExists: this.tokenExists(),
      lastError: this.lastError,
      cached: hit ? {
        at: hit.at,
        count: hit.data?.count || 0,
        latest: latest ? {
          day: latest.day,
          bedtime: latest.bedtime,
          wakeUp: latest.wakeUp,
          durationMin: latest.durationMin,
          stages: latest.stages
        } : null
      } : null
    };
  }
}
