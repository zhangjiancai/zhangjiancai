/* background.js — 与眠声本机后台守夜服务通信的浏览器端小客户端。
 * 只走同源 /api/background/*；页面关掉时由 Windows 计划任务和守护进程继续守夜。
 */

export const BACKGROUND_SETTING_KEYS = [
  'targetBedtime', 'targetWake', 'autoStartAtBedtime', 'tempC', 'humidity', 'co2', 'lightLux',
  'splOffset', 'keepClips', 'maxClips', 'useMijia', 'useWatchSleep', 'autoPushWechat',
  'soundModelEnabled', 'locationName', 'weather'
];

export function isBackgroundWorker(search = '') {
  try { return new URLSearchParams(search).get('worker') === '1'; } catch { return false; }
}

/** 只把守夜需要的那部分设置交给本机后台；个人模型和质量校准随样本保留在前台。 */
export function pickBackgroundSettings(settings = {}) {
  const out = {};
  for (const key of BACKGROUND_SETTING_KEYS) {
    if (settings[key] !== undefined) out[key] = settings[key];
  }
  return out;
}

function withTimeout(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(ms)
    : undefined;
}

async function jsonFetch(url, options = {}, timeoutMs = 10000) {
  const res = await fetch(url, {
    cache: 'no-store',
    ...options,
    signal: withTimeout(timeoutMs)
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `本机后台服务返回 ${res.status}`);
  }
  return data;
}

export function fetchBackgroundStatus() {
  return jsonFetch('./api/background/status', {}, 5000);
}

export function fetchBackgroundSettings() {
  return jsonFetch('./api/background/settings', {}, 5000);
}

export function saveBackgroundSettings(settings) {
  return jsonFetch('./api/background/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: pickBackgroundSettings(settings) })
  }, 8000);
}

export function fetchBackgroundReports() {
  return jsonFetch('./api/background/reports', {}, 20000);
}

export function acknowledgeBackgroundReport(id) {
  return jsonFetch('./api/background/ack', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  }, 8000);
}

export function postBackgroundReport(report, clips = []) {
  return jsonFetch('./api/background/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ report, clips })
  }, 30000);
}

/** 前台手动结束/恢复的报告也归档给本机服务，供早间任务等待手表后合并发送。 */
export function postMorningReportCandidate(report) {
  return jsonFetch('./api/morning/report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ report })
  }, 30000);
}

export function setForegroundLease(payload) {
  return jsonFetch('./api/background/lease', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, 5000);
}

/** 页面结束录音时用 sendBeacon 尽力清掉 lease；即使失败，lease 也会在几分钟后过期。 */
export function clearForegroundLeaseSoon(payload) {
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon('./api/background/lease',
        new Blob([JSON.stringify(payload)], { type: 'application/json' }));
      return;
    }
  } catch { /* fall back below */ }
  setForegroundLease(payload).catch(() => {});
}
