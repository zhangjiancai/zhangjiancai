let csrfToken = '';

export class ApiError extends Error {
  constructor(message, status = 0, code = '', data = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export class AuthError extends ApiError {
  constructor(message = '登录已失效，请重新登录。', status = 401, code = 'unauthorized', data = null) {
    super(message, status, code, data);
    this.name = 'AuthError';
  }
}

export function setCsrf(token) {
  csrfToken = typeof token === 'string' ? token : '';
}

export function getCsrf() {
  return csrfToken;
}

async function request(path, { method = 'GET', body, csrf = true } = {}) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf && csrfToken) headers['X-Dock-CSRF'] = csrfToken;
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('无法连接导航站，请确认本机服务正在运行。', 0, 'network');
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 401) {
    throw new AuthError(data?.error || '登录状态已失效，请重新输入访问口令。', 401, data?.code || 'unauthorized', data);
  }
  if (!response.ok) {
    throw new ApiError(data?.error || `请求失败（${response.status}）`, response.status, data?.code || '', data);
  }
  return data;
}

export const api = {
  me() {
    return request('/api/me', { csrf: false });
  },
  async login(key) {
    const response = await request('/api/auth/login', { method: 'POST', body: { key }, csrf: false });
    if (response?.csrf) setCsrf(response.csrf);
    return response;
  },
  logout() {
    return request('/api/auth/logout', { method: 'POST', body: {} });
  },
  async dashboard() {
    const response = await request('/api/dashboard');
    if (response?.csrf) setCsrf(response.csrf);
    return response;
  },
  energy(refresh = false) {
    return request(`/api/energy${refresh ? '?refresh=1' : ''}`);
  },
  savePreferences(patch) {
    return request('/api/preferences', { method: 'PATCH', body: patch });
  },
  action(action, payload = {}) {
    return request('/api/actions', { method: 'POST', body: { action, payload } });
  },
  windowsServices(refresh = false) {
    return request(`/api/windows/services${refresh ? '?refresh=1' : ''}`);
  },
};
