/* 微信报告通道 — 复用已经登录的本地微信桥，不让 bot token 进入浏览器。
 * 浏览器生成 PNG 与摘要 → 本机校验 → 固定脚本发送给默认配对用户。
 * 只接受固定脚本与受限内容，不接受任何用户传入的路径、收件人或命令。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export const MAX_REPORT_BYTES = 5 * 1024 * 1024;
export const MAX_CAPTION_CHARS = 500;

function cleanText(v, max = MAX_CAPTION_CHARS) {
  return String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function parsePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) return { ok: false, error: '图片为空或过小' };
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (sig.some((b, i) => buf[i] !== b)) return { ok: false, error: '只支持 PNG 图片' };
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return { ok: false, error: 'PNG 文件头无效' };
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < 320 || width > 1600 || height < 300 || height > 2600) {
    return { ok: false, error: '图片尺寸不在允许范围内（宽 320–1600，高 300–2600）' };
  }
  return { ok: true, width, height };
}

export class WechatBridge {
  constructor({ root, bridgeDir = process.env.WECHAT_BRIDGE_DIR || path.join(os.homedir(), 'deepseek-harness', 'wechat-bridge'), maxPerHour = 12 } = {}) {
    this.root = root;
    this.bridgeDir = bridgeDir;
    this.script = path.join(bridgeDir, 'send-media.mjs');
    this.stateFile = path.join(bridgeDir, '.state', 'wechat-bridge.json');
    this.outboxDir = path.join(root, 'logs', 'wechat-outbox');
    this.maxPerHour = maxPerHour;
    this.sent = [];
    this.lastError = null;
  }

  configured() {
    return fs.existsSync(this.script) && fs.existsSync(this.stateFile);
  }

  status() {
    return {
      ok: true, enabled: true, configured: this.configured(),
      error: this.configured() ? this.lastError : '没有找到本地微信桥的登录状态或 send-media.mjs',
      recent: this.sent.slice(-3).map((x) => ({ at: x.at, ok: x.ok, sessionId: x.sessionId }))
    };
  }

  /** 可预期的校验失败用 code 区分，路由据此返回 400/429/502。 */
  fail(status, code, error) {
    const e = new Error(error);
    e.status = status;
    e.code = code;
    return e;
  }

  async sendReport({ pngBase64, summary, sessionId = '', demo = false } = {}) {
    if (!this.configured()) throw this.fail(503, 'wechat_unavailable', '本地微信桥未就绪：缺少登录状态或发送脚本');
    const now = Date.now();
    this.sent = this.sent.filter((x) => now - x.at < 3600 * 1000);
    if (this.sent.length >= this.maxPerHour) throw this.fail(429, 'rate_limited', '一小时内发送次数过多，请稍后再试');

    const raw = String(pngBase64 || '').replace(/^data:image\/png;base64,/, '').replace(/\s+/g, '');
    if (!raw || raw.length > Math.ceil(MAX_REPORT_BYTES * 1.4)) throw this.fail(400, 'image_too_large', '图片超过 5 MB 限制');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw this.fail(400, 'bad_image', '图片编码无效');
    const buf = Buffer.from(raw, 'base64');
    if (buf.length > MAX_REPORT_BYTES) throw this.fail(400, 'image_too_large', '图片超过 5 MB 限制');
    const info = parsePng(buf);
    if (!info.ok) throw this.fail(400, 'bad_image', info.error);
    const caption = cleanText(summary);
    if (!caption) throw this.fail(400, 'empty_summary', '缺少报告摘要');
    const safeId = cleanText(sessionId, 80).replace(/[^a-zA-Z0-9_-]/g, '') || 'night';

    fs.mkdirSync(this.outboxDir, { recursive: true });
    const file = path.join(this.outboxDir, `sleep-${safeId}-${now}.png`);
    fs.writeFileSync(file, buf);

    try {
      const { stdout, stderr } = await execFileP(process.execPath, [this.script, file, '--caption', caption], {
        cwd: this.bridgeDir,
        windowsHide: true,
        timeout: 90000,
        maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, WECHAT_STATE_DIR: path.join(this.bridgeDir, '.state') }
      });
      const lines = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const sentLine = lines.find((l) => l.includes('已发送：')) || '';
      if (!sentLine) {
        throw new Error((String(stderr || '').trim() || lines.slice(-2).join(' ') || '微信桥没有确认发送').slice(0, 300));
      }
      this.lastError = null;
      this.sent.push({ at: now, ok: true, sessionId: safeId, demo: !!demo });
      return {
        ok: true, file: path.basename(file), width: info.width, height: info.height,
        summaryChars: caption.length, demo: !!demo, at: now
      };
    } catch (err) {
      const output = [err?.stderr, err?.stdout, err?.message].map((v) => String(v || '')).join('\n');
      let msg;
      if (/context_token|新鲜|prepare failed|iLink 会话/i.test(output)) {
        msg = '微信主动推送上下文已过期；请先在微信里给桥接发一条消息（例如 /status），再回来重试';
      } else if (/timed out|ETIMEDOUT/i.test(output)) {
        msg = '微信发送超时，请稍后重试';
      } else {
        const useful = output.split(/\r?\n/).map((s) => s.trim()).filter((s) => /Error|失败|invalid|ret=|errcode|HTTP/i.test(s));
        msg = (useful[useful.length - 1] || output.trim() || '发送脚本没有返回原因').slice(0, 300);
      }
      this.lastError = msg;
      this.sent.push({ at: now, ok: false, sessionId: safeId, demo: !!demo });
      throw this.fail(502, 'send_failed', this.lastError);
    }
  }
}

export { parsePng, cleanText };
