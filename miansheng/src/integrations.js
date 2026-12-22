/* integrations.js — 与本地桥通信。静态托管没有 /api，失败时安静降级。 */

const BASE = new URL('./', location.href);

async function getJSON(path, { timeout = 15000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(new URL(path, BASE), { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`本地桥 HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    return {
      ok: false,
      code: err.name === 'AbortError' ? 'timeout' : 'offline',
      error: err.name === 'AbortError' ? '本地桥响应超时' : (err.message || '本地桥不可用')
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchIntegrationStatus() {
  return getJSON('api/integrations', { timeout: 6000 });
}

export async function fetchMijiaEnvironment({ refresh = false } = {}) {
  return getJSON(`api/mijia/environment${refresh ? '?refresh=1' : ''}`, { timeout: 55000 });
}

export async function fetchWatchSleep({ days = 7, start = '', end = '', refresh = false } = {}) {
  const q = new URLSearchParams({ days: String(days) });
  if (start) q.set('start', String(start));
  if (end) q.set('end', String(end));
  if (refresh) q.set('refresh', '1');
  return getJSON(`api/watch/sleep?${q}`, { timeout: 95000 });
}

export function bridgeAvailable(status) {
  return !!status?.ok && status.available !== false;
}
