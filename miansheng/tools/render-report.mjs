/* render-report.mjs — Node 侧用临时页面 + headless Chrome 把完整报告画成 PNG。
 * 复用浏览器端 src/report-image.js 的 Canvas 绘制逻辑，保证和眠声页面/后台推送的图一致。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parsePng } from './wechat.mjs';

const execFileP = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sleepUrl() {
  return String(process.env.MIANSHENG_SLEEP_URL || 'http://127.0.0.1:8778').replace(/\/+$/, '');
}

async function assertServerUp(base) {
  try {
    const res = await fetch(base + '/api/health', { signal: AbortSignal.timeout(4000) });
    const data = await res.json();
    if (!res.ok || !data?.ok || data.app !== 'miansheng') throw new Error('health 返回异常');
  } catch (err) {
    throw new Error(`眠声本机服务未就绪（${base}）：${err?.message || err}`);
  }
}

/**
 * @param {object} report 完整报告对象
 * @param {string} outPath 输出 PNG 路径
 * @returns {Promise<{width:number,height:number,bytes:number}>}
 */
export async function renderFullReportPng(report, outPath, { timeoutMs = 90000 } = {}) {
  if (!report || typeof report !== 'object') throw new Error('缺少报告数据');
  const base = sleepUrl();
  await assertServerUp(base);
  const tmpDir = path.join(root, 'logs', 'tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const name = `render-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.html`;
  const htmlPath = path.join(tmpDir, name);
  const url = `${base}/logs/tmp/${name}`;
  const embedded = JSON.stringify(report).replace(/</g, '\\u003c');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>report render</title>
<style>html,body{margin:0;padding:0;background:#0d0f11}</style></head><body>
<script>window.__REPORT__ = ${embedded};</script>
<script type="module">
import { renderReportPng } from '/src/report-image.js';
window.__render = async () => {
  try {
    const { blob, width, height } = await renderReportPng(window.__REPORT__);
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return JSON.stringify({ ok: true, width, height, base64: btoa(bin) });
  } catch (err) {
    return JSON.stringify({ ok: false, error: String(err?.message || err) });
  }
};
</script></body></html>`;
  try {
    fs.writeFileSync(htmlPath, html, 'utf8');
    const cdp = path.join(root, 'tools', 'cdp.mjs');
    const expr = `(async () => { if (!window.__render) return JSON.stringify({ ok: false, error: 'render module not ready' }); return await window.__render(); })()`;
    const { stdout, stderr } = await execFileP(process.execPath, [cdp, url, expr, '', '0', '0', '900'], {
      cwd: root,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 12 * 1024 * 1024
    });
    const lines = String(stdout || '').split(/\r?\n/);
    const evalLine = lines.filter((l) => l.startsWith('EVAL: ')).pop();
    if (!evalLine) throw new Error(`渲染页面没有返回结果：${String(stderr || stdout || '').slice(-300)}`);
    let parsed;
    try { parsed = JSON.parse(evalLine.slice(6)); } catch { throw new Error('渲染结果不是有效 JSON'); }
    if (!parsed.ok) throw new Error(parsed.error || '报告图片渲染失败');
    const buf = Buffer.from(String(parsed.base64 || ''), 'base64');
    const info = parsePng(buf);
    if (!info.ok) throw new Error('渲染出的图片无效：' + info.error);
    if (buf.length > 5 * 1024 * 1024) throw new Error(`报告图片超过 5 MB（${buf.length} 字节）`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, buf);
    return { width: info.width, height: info.height, bytes: buf.length };
  } finally {
    try { fs.rmSync(htmlPath, { force: true }); } catch { /* noop */ }
  }
}

export { sleepUrl };
