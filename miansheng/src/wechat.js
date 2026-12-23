/* wechat.js — 浏览器只负责生成 PNG/摘要并交给本机眠声服务；
 * 微信 bot token、收件人和发送脚本都留在本机服务端，不进入页面。
 */
const BASE = new URL('./', location.href);

async function requestJson(path, options = {}) {
  try {
    const res = await fetch(new URL(path, BASE), { cache: 'no-store', ...options });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return { ok: false, code: data.code || `http_${res.status}`, error: data.error || `请求失败（HTTP ${res.status}）`, ...data };
    }
    return data;
  } catch (err) {
    return { ok: false, code: 'offline', error: err?.message || '无法连接本地眠声服务' };
  }
}

export async function fetchWechatStatus() {
  return requestJson('api/wechat/status');
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取报告图片失败'));
    reader.onload = () => {
      const s = String(reader.result || '');
      const comma = s.indexOf(',');
      resolve(comma >= 0 ? s.slice(comma + 1) : s);
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * @param {{pngBlob:Blob,summary:string,sessionId?:string,demo?:boolean,pushToken:string}} payload
 */
export async function sendWechatReport({ pngBlob, summary, sessionId = '', demo = false, pushToken = '' } = {}) {
  if (!pngBlob) return { ok: false, code: 'no_image', error: '报告图片尚未生成' };
  if (!pushToken) return { ok: false, code: 'no_token', error: '本地推送会话未就绪，请刷新页面或检查服务' };
  const pngBase64 = await blobToBase64(pngBlob);
  const body = JSON.stringify({ pngBase64, summary, sessionId, demo: !!demo });
  if (body.length > 7.2 * 1024 * 1024) return { ok: false, code: 'image_too_large', error: '报告图片太大，请降低图片尺寸' };
  return requestJson('api/wechat/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Miansheng-Push': pushToken },
    body
  });
}
