import { icon, brandMark } from './icons.js';
import { api, ApiError, AuthError, setCsrf } from './api.js';

const $app = document.getElementById('app');
const $toasts = document.getElementById('toasts');
const LOOK_KEY = 'dock-look';
const PAGES = ['overview', 'tools', 'services', 'scheduled', 'windows', 'settings'];
const PAGE_TITLES = { overview: '总览', tools: '全部工具', services: '服务状态', scheduled: '定时服务', windows: 'Windows 服务', settings: '偏好设置' };
const CATEGORY_NAMES = { all: '全部', work: '工作台', desktop: '桌面', health: '健康', lab: '实验室', connect: '连接', system: '系统' };
const THEME_OPTIONS = [
  { value: 'auto', label: '跟随系统', hint: '随电脑的深浅色自动切换', icon: 'monitor' },
  { value: 'dark', label: '深色', hint: '安静、沉浸的夜间工作台', icon: 'moon' },
  { value: 'light', label: '浅色', hint: '明亮、纸感的白天模式', icon: 'sun' },
];
const ACCENT_OPTIONS = [
  { value: 'amber', label: '琥珀', color: '#f5b660' },
  { value: 'jade', label: '青瓷', color: '#6fd6b0' },
  { value: 'sky', label: '天青', color: '#86b9ff' },
];

function readLookCache() {
  try {
    const raw = localStorage.getItem(LOOK_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const state = {
  brand: { name: '渡口', nameEn: 'DOCK', tagline: '个人工具台', version: '1.4.0' },
  authenticated: false,
  data: null,
  page: 'overview',
  settingsFocus: null,
  next: '',
  login: { busy: false, error: '', value: '' },
  ui: {
    sidebarOpen: false,
    toolsQuery: '',
    toolsCategory: 'all',
    paletteOpen: false,
    paletteQuery: '',
    paletteIndex: 0,
    paletteSelection: null,
    drawerToolId: null,
    toolSettingsId: null,
    winServiceName: null,
    scheduleName: null,
    winServices: null,
    winServicesLoaded: false,
    winServicesLoading: false,
    winServicesError: '',
    winServicesAt: 0,
    winServicesSeq: 0,
    winQuery: '',
    winFilter: 'all',
    winPage: 1,
    winPageSize: 25,
    winBusy: null,
    confirm: null,
    busyAction: null,
    refreshBusy: false,
    lastFocus: null,
  },
  timers: { clock: null, poll: null, energy: null },
  lastRefresh: 0,
  refreshInFlight: false,
  energy: null,
  energyError: '',
  energyAt: 0,
  energyInFlight: false,
  toasts: [],
  lookCache: readLookCache(),
};

let toastSeq = 0;
const toastTimers = new Map();
const runRefreshTimers = new Map();
let prefSeq = 0;

// ------------------------------------------------------------------ helpers

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function clampPct(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  let size = value;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  const digits = size >= 100 || index === 0 ? 0 : size >= 10 ? 1 : 1;
  return `${size.toFixed(digits)} ${units[index]}`;
}

function formatUptime(seconds) {
  let sec = Math.max(0, Math.round(Number(seconds) || 0));
  const days = Math.floor(sec / 86400);
  sec -= days * 86400;
  const hours = Math.floor(sec / 3600);
  sec -= hours * 3600;
  const minutes = Math.floor(sec / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
}

function minutesLabel(minutes) {
  const value = Math.max(1, Math.round(Number(minutes) || 0));
  if (value >= 60 && value % 60 === 0) return `${value / 60} 小时`;
  return `${value} 分钟`;
}

function formatDateTime(iso, { seconds = false, year = false } = {}) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const includeYear = year || date.getFullYear() !== new Date().getFullYear();
  return `${includeYear ? `${date.getFullYear()}-` : ''}${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}${seconds ? `:${pad2(date.getSeconds())}` : ''}`;
}

function formatFullDateTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function formatRelative(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return '即将';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return formatDateTime(iso);
}

function weekdayCN(date) {
  return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][date.getDay()];
}

function fullDateCN(date = new Date()) {
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 · ${weekdayCN(date)}`;
}

function eyebrowDate(date = new Date()) {
  const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${days[date.getDay()]} · ${pad2(date.getDate())} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

function clockParts(date = new Date()) {
  return {
    h: pad2(date.getHours()),
    m: pad2(date.getMinutes()),
    s: pad2(date.getSeconds()),
    hm: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
    hms: `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
  };
}

function greetingWord(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 11) return '早上好';
  if (hour >= 11 && hour < 13) return '中午好';
  if (hour >= 13 && hour < 18) return '下午好';
  if (hour >= 18 && hour < 23) return '晚上好';
  return '夜深了';
}

function displayName() {
  return state.data?.preferences?.displayName || 'ZJC';
}

function reducedMotion() {
  return document.documentElement.dataset.motion === 'reduce';
}

function endpointDisplay(url) {
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.origin === location.origin) return parsed.pathname;
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return '';
  }
}

function applyLook() {
  const pref = state.data?.preferences || state.lookCache || {};
  const chosen = ['auto', 'dark', 'light'].includes(pref.theme) ? pref.theme : 'dark';
  const resolved = chosen === 'auto' ? (window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : chosen;
  const accent = ['amber', 'jade', 'sky'].includes(pref.accent) ? pref.accent : 'amber';
  const density = pref.density === 'compact' ? 'compact' : 'comfortable';
  const reduce = Boolean(pref.reduceMotion);
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.accent = accent;
  root.dataset.density = density;
  root.dataset.motion = reduce || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'full';
  state.lookCache = { theme: chosen, accent, density, reduceMotion: reduce };
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(state.lookCache));
  } catch {
    /* localStorage can be unavailable in hardened browser profiles. */
  }
  const meta = document.getElementById('meta-theme');
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#f3f0e8' : '#0b0d10');
}

function spinnerHTML(label = '') {
  return `<span class="spinner" aria-hidden="true"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
}

function iconTile(name, tone = 'slate', iconSize = 22, extraClass = '') {
  return `<span class="icon-tile icon-tile--${esc(tone)} ${extraClass}">${icon(name, iconSize)}</span>`;
}

function statusPill(tone, label) {
  return `<span class="status-pill status-pill--${esc(tone)}"><span class="status-dot" aria-hidden="true"></span>${esc(label)}</span>`;
}

function powerSwitchHTML(targetId, on, label, { disabled = false, small = true } = {}) {
  return `<button type="button" class="switch power-switch ${small ? 'switch--sm' : ''} ${on ? 'is-on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}" title="${on ? '点击关闭' : '点击开启'}" data-power-target="${esc(targetId)}" data-power-on="${on ? 'true' : 'false'}" ${disabled ? 'disabled' : ''}><span class="switch-thumb" aria-hidden="true"></span></button>`;
}

function toneOf(tone) {
  return ['ok', 'warn', 'idle', 'info'].includes(tone) ? tone : 'idle';
}

// ------------------------------------------------------------------- toasts

function toast(message, tone = 'ok', timeout = 4400) {
  const id = ++toastSeq;
  state.toasts.push({ id, message: String(message || ''), tone });
  if (state.toasts.length > 4) state.toasts = state.toasts.slice(-4);
  renderToasts();
  const timer = setTimeout(() => dismissToast(id), timeout);
  toastTimers.set(id, timer);
}

function dismissToast(id) {
  const index = state.toasts.findIndex((item) => item.id === id);
  if (index >= 0) state.toasts.splice(index, 1);
  const timer = toastTimers.get(id);
  if (timer) clearTimeout(timer);
  toastTimers.delete(id);
  renderToasts();
}

function renderToasts() {
  if (!$toasts) return;
  $toasts.innerHTML = state.toasts
    .map((item) => {
      const iconName = item.tone === 'error' ? 'alertCircle' : item.tone === 'info' ? 'info' : 'check';
      return `<div class="toast toast--${esc(item.tone)}">
        <span class="toast-icon">${icon(iconName, 17)}</span>
        <span class="toast-text">${esc(item.message)}</span>
        <button class="toast-close" type="button" data-ui="dismiss-toast" data-toast-id="${item.id}" aria-label="关闭提示">${icon('close', 14)}</button>
      </div>`;
    })
    .join('');
}

// -------------------------------------------------------------------- login

function extractKeyFromHash() {
  const match = (location.hash || '').match(/^#key=(.+)$/);
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return '';
  }
}

function safeNext(raw) {
  if (typeof raw !== 'string') return '';
  const allowed = raw.startsWith('/apps/spectrum/') || /^\/go\/dsh\?via=(http|lanhttps|tailscale)$/.test(raw);
  if (!allowed || raw.startsWith('//') || raw.includes('\\') || raw.includes('\r') || raw.includes('\n')) return '';
  return raw;
}

function stripKeyFromUrl() {
  const suffix = state.next ? `?next=${encodeURIComponent(state.next)}` : '';
  history.replaceState(null, '', location.pathname + suffix);
}

function loginArtHTML() {
  return `<div class="login-art" aria-hidden="true">
    <svg viewBox="0 0 520 420" fill="none">
      <circle cx="332" cy="198" r="160" stroke="currentColor" stroke-opacity=".12" stroke-width="1"/>
      <circle cx="332" cy="198" r="118" stroke="currentColor" stroke-opacity=".18" stroke-width="1" stroke-dasharray="3 8"/>
      <circle cx="332" cy="198" r="78" stroke="currentColor" stroke-opacity=".26" stroke-width="1.2"/>
      <path d="M70 322c68-28 112 18 168-4s102 22 158-4 62-18 92-6" stroke="currentColor" stroke-opacity=".32" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M64 350c70-25 116 18 172-2s104 21 160-2 64-16 94-5" stroke="currentColor" stroke-opacity=".13" stroke-width="1.2" stroke-linecap="round"/>
      <circle cx="332" cy="198" r="8" fill="var(--accent)"/>
      <circle cx="418" cy="118" r="4" fill="var(--accent)" fill-opacity=".8"/>
      <circle cx="190" cy="200" r="3" fill="currentColor" fill-opacity=".45"/>
      <circle cx="285" cy="62" r="2.5" fill="currentColor" fill-opacity=".35"/>
      <path d="M332 198 418 118" stroke="currentColor" stroke-opacity=".18" stroke-width="1" stroke-dasharray="2 5"/>
      <g stroke="currentColor" stroke-opacity=".24" stroke-width="1.2" stroke-linecap="round">
        <path d="M300 292v-62M326 292v-76M352 292v-50M378 292v-38"/>
      </g>
    </svg>
  </div>`;
}

function brandLockupHTML() {
  return `<div class="brand"><span class="brand-name">${esc(state.brand.name)}<span class="brand-en">${esc(state.brand.nameEn)}</span></span></div>`;
}

function renderLogin() {
  document.title = '登录 · 渡口 DOCK';
  const busy = state.login.busy;
  const error = state.login.error;
  const hint = state.next ? '登录后会回到刚才的页面。' : '输入访问口令。';
  $app.innerHTML = `<div class="login-page">
    <div class="login-card card">
      ${brandLockupHTML()}
      <h1>登录渡口</h1>
      <p class="login-hint">${esc(hint)}</p>
      <form id="login-form" class="login-form" novalidate autocomplete="off">
        <label class="field-label" for="login-key">访问口令</label>
        <input id="login-key" name="key" class="text-input" type="password" value="${esc(state.login.value)}" placeholder="DOCK-XXXX-XXXX-XXXX-XXXX" autocomplete="current-password" autocapitalize="characters" spellcheck="false" ${busy ? 'disabled' : ''}>
        ${error ? `<div class="login-error" role="alert">${icon('alertCircle', 17)}<span>${esc(error)}</span></div>` : ''}
        <button class="btn btn-primary btn-lg login-submit" type="submit" ${busy ? 'disabled' : ''}>${busy ? spinnerHTML('正在验证…') : '登录'}</button>
      </form>
      <p class="login-tip">口令只保存在这台电脑上，请不要把带口令的链接发给别人。</p>
    </div>
  </div>`;
  requestAnimationFrame(() => {
    const input = document.getElementById('login-key');
    if (input && !busy && !state.login.value) input.focus();
    else if (input && !busy) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });
}

function showLogin(error = '') {
  state.authenticated = false;
  state.data = null;
  state.energy = null;
  state.energyError = '';
  state.energyAt = 0;
  state.energyInFlight = false;
  state.page = 'login';
  state.settingsFocus = null;
  state.login.busy = false;
  state.login.error = error || '';
  state.login.value = '';
  state.ui.paletteOpen = false;
  state.ui.drawerToolId = null;
  state.ui.confirm = null;
  state.ui.sidebarOpen = false;
  state.ui.busyAction = null;
  renderLogin();
}

function handleSessionLost(message = '登录状态已失效，请重新输入访问口令。') {
  showLogin(message);
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  if (state.login.busy) return;
  const input = document.getElementById('login-key');
  const key = String(input?.value || '').trim();
  if (!key) {
    state.login.error = '请输入访问口令。';
    renderLogin();
    return;
  }
  state.login.value = key;
  state.login.busy = true;
  state.login.error = '';
  renderLogin();
  try {
    const result = await api.login(key);
    if (result?.brand) state.brand = result.brand;
    state.login.busy = false;
    state.login.value = '';
    state.authenticated = true;
    if (state.next) {
      location.href = state.next;
      return;
    }
    history.replaceState(null, '', `${location.pathname}#/overview`);
    await enterApp();
  } catch (error) {
    state.login.busy = false;
    state.login.error = error instanceof ApiError ? error.message : '登录失败，请稍后再试。';
    renderLogin();
  }
}

function renderBootScreen(label = '正在加载…') {
  $app.innerHTML = `<div class="boot-screen" aria-live="polite">
    <p class="boot-brand">${esc(state.brand.name)} <span>${esc(state.brand.nameEn)}</span></p>
    <p class="boot-note">${esc(label)}</p>
  </div>`;
}

async function boot() {
  applyLook();
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if ((state.data?.preferences?.theme || state.lookCache?.theme) === 'auto') applyLook();
  });
  const params = new URLSearchParams(location.search);
  state.next = safeNext(params.get('next'));
  const key = extractKeyFromHash();
  if (key) {
    stripKeyFromUrl();
    state.login.busy = true;
    state.login.error = '';
    renderBootScreen('正在验证…');
    try {
      const result = await api.login(key);
      if (result?.brand) state.brand = result.brand;
      state.login.busy = false;
      state.login.value = '';
      state.authenticated = true;
      if (state.next) {
        location.href = state.next;
        return;
      }
      history.replaceState(null, '', `${location.pathname}#/overview`);
      await enterApp();
    } catch (error) {
      state.authenticated = false;
      state.login.busy = false;
      state.login.error = error instanceof ApiError ? error.message : '访问口令不正确，请重试。';
      renderLogin();
    }
    return;
  }
  try {
    const me = await api.me();
    if (me?.brand) state.brand = me.brand;
    if (me?.authenticated) {
      setCsrf(me.csrf);
      state.authenticated = true;
      if (state.next) {
        location.href = state.next;
        return;
      }
      await enterApp();
    } else {
      renderLogin();
    }
  } catch (error) {
    state.login.error = error instanceof ApiError ? error.message : '无法连接导航站，请确认服务正在运行。';
    renderLogin();
  }
}

async function enterApp() {
  state.authenticated = true;
  if (!readRoute()) {
    state.page = 'overview';
    state.settingsFocus = null;
    history.replaceState(null, '', `${location.pathname}#/overview`);
  }
  renderBootScreen('正在读取状态…');
  try {
    const data = await api.dashboard();
    acceptDashboard(data);
    state.lastRefresh = Date.now();
    renderApp({ preserveScroll: false });
    startLoops();
    loadEnergy();
    if (state.page === 'settings' && state.settingsFocus) {
      requestAnimationFrame(() => scrollToSettingsBlock(state.settingsFocus, 'auto'));
    }
  } catch (error) {
    if (error instanceof AuthError) {
      handleSessionLost(error.message);
      return;
    }
    state.authenticated = false;
    state.data = null;
    state.login.error = error instanceof ApiError ? error.message : '加载数据失败，请稍后重试。';
    state.login.busy = false;
    renderLogin();
  }
}

function acceptDashboard(data) {
  state.data = data;
  if (data.csrf) setCsrf(data.csrf);
  if (data.brand) state.brand = data.brand;
  applyLook();
  document.title = `${PAGE_TITLES[state.page] || '总览'} · 渡口 DOCK`;
}

// ----------------------------------------------------------- routing & loops

function readRoute() {
  const match = String(location.hash || '').match(/^#\/(overview|tools|services|scheduled|windows|settings)(?:\/([A-Za-z0-9_-]+))?\/?$/);
  if (!match) return false;
  state.page = match[1];
  state.settingsFocus = match[1] === 'settings' && match[2] ? match[2] : null;
  return true;
}

function closeOverlaysForNavigation() {
  state.ui.drawerToolId = null;
  state.ui.toolSettingsId = null;
  state.ui.winServiceName = null;
  state.ui.scheduleName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  state.ui.sidebarOpen = false;
}

function navigate(page, sub = null) {
  if (!PAGES.includes(page)) return;
  const hash = `#/${page}${sub ? `/${sub}` : ''}`;
  closeOverlaysForNavigation();
  if (location.hash === hash) {
    state.page = page;
    state.settingsFocus = page === 'settings' && sub ? sub : null;
    renderApp({ preserveScroll: false });
    window.scrollTo(0, 0);
    if (state.data) document.title = `${PAGE_TITLES[page]} · 渡口 DOCK`;
    if (page === 'settings' && sub) requestAnimationFrame(() => scrollToSettingsBlock(sub, 'auto'));
    return;
  }
  location.hash = hash;
}

function navigateHash(hash) {
  const match = String(hash || '').match(/^#\/(overview|tools|services|scheduled|windows|settings)(?:\/([A-Za-z0-9_-]+))?\/?$/);
  if (match) navigate(match[1], match[2] || null);
  else if (hash) location.hash = hash;
}

function startLoops() {
  if (!state.timers.clock) {
    state.timers.clock = setInterval(updateClocks, 1000);
  }
  if (!state.timers.poll) {
    state.timers.poll = setInterval(pollTick, 1000);
  }
  if (!state.timers.energy) {
    state.timers.energy = setInterval(energyTick, 1000);
  }
  updateClocks();
}

function updateClocks() {
  if (document.hidden) return;
  const parts = clockParts();
  document.querySelectorAll('[data-live-clock]').forEach((el) => {
    const kind = el.dataset.liveClock;
    if (kind === 'hm' && el.textContent !== parts.hm) el.textContent = parts.hm;
    else if (kind === 'hms' && el.textContent !== parts.hms) el.textContent = parts.hms;
  });
}

function pollTick() {
  if (!state.authenticated || !state.data || document.hidden) return;
  if (state.refreshInFlight || state.ui.busyAction) return;
  if (state.ui.paletteOpen || state.ui.confirm || state.ui.drawerToolId || state.ui.toolSettingsId || state.ui.winServiceName || state.ui.scheduleName) return;
  if (state.page === 'settings' || state.page === 'windows' || state.page === 'scheduled') return;
  const active = document.activeElement;
  if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
  const seconds = Number(state.data.preferences?.refreshSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return;
  if (Date.now() - state.lastRefresh < seconds * 1000) return;
  refreshDashboard({ manual: false });
}

function syncRefreshButton() {
  document.querySelectorAll('[data-ui="refresh"]').forEach((btn) => {
    btn.disabled = state.ui.refreshBusy;
    btn.classList.toggle('is-spinning', state.ui.refreshBusy);
    btn.innerHTML = state.ui.refreshBusy ? spinnerHTML() : icon('refresh', 18);
  });
}

// Auto refresh updates only the data-driven parts of the page. It never tears
// down the sidebar/topbar/overlays and never runs while a form or sheet is open.
// This keeps the DOM (and the user's scroll/focus) calm compared with the old
// full-app innerHTML replacement on every poll.
function patchDashboardView() {
  if (!state.authenticated || !state.data) return;
  if (state.page === 'settings' || state.page === 'windows' || state.page === 'scheduled') return;
  const main = document.getElementById('main');
  if (!main) {
    renderApp({ preserveScroll: true });
    return;
  }
  main.innerHTML = renderPage();
  const sidebar = document.getElementById('sidebar');
  if (sidebar && !sidebar.contains(document.activeElement)) sidebar.innerHTML = sidebarHTML();
  syncRefreshButton();
  updateClocks();
}

async function refreshDashboard({ manual = false } = {}) {
  if (state.refreshInFlight || state.ui.busyAction || !state.authenticated) return;
  state.refreshInFlight = true;
  if (manual) {
    state.ui.refreshBusy = true;
    syncRefreshButton();
  }
  try {
    const data = await api.dashboard();
    acceptDashboard(data);
    state.lastRefresh = Date.now();
    if (manual) {
      toast('状态已更新。', 'ok', 1800);
      renderApp({ preserveScroll: true });
      if (state.page === 'windows' && state.ui.winServicesLoaded) loadWindowsServices(true);
    } else {
      patchDashboardView();
    }
    if (state.page === 'overview') loadEnergy({ force: manual });
  } catch (error) {
    state.lastRefresh = Date.now();
    if (error instanceof AuthError) {
      handleSessionLost(error.message);
      return;
    }
    if (manual) toast(error instanceof ApiError ? error.message : '刷新失败，请稍后再试。', 'error', 5000);
  } finally {
    state.refreshInFlight = false;
    state.ui.refreshBusy = false;
    syncRefreshButton();
  }
}

window.addEventListener('hashchange', () => {
  if (!state.authenticated || !state.data) return;
  if (!readRoute()) return;
  state.ui.drawerToolId = null;
  state.ui.toolSettingsId = null;
  state.ui.winServiceName = null;
  state.ui.scheduleName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  state.ui.sidebarOpen = false;
  renderApp({ preserveScroll: false });
  window.scrollTo(0, 0);
  document.title = `${PAGE_TITLES[state.page]} · 渡口 DOCK`;
  if (state.page === 'settings' && state.settingsFocus) {
    requestAnimationFrame(() => scrollToSettingsBlock(state.settingsFocus, 'auto'));
  }
});

// ------------------------------------------------------------------- shell

function navItem(page, label, iconName, { badge = '', count = '', active = null } = {}) {
  const isActive = active === null ? state.page === page : active;
  return `<button type="button" class="nav-item ${isActive ? 'is-active' : ''}" data-nav="${page}" ${isActive ? 'aria-current="page"' : ''}>
    <span class="nav-icon">${icon(iconName, 19)}</span>
    <span class="nav-label">${esc(label)}</span>
    ${badge ? `<span class="nav-badge">${esc(badge)}</span>` : ''}
    ${count ? `<span class="nav-count">${esc(count)}</span>` : ''}
  </button>`;
}

function categoryCount(categoryId) {
  if (!state.data) return 0;
  if (categoryId === 'all') return state.data.tools.length;
  return state.data.tools.filter((tool) => tool.category === categoryId).length;
}

function sidebarHTML() {
  const data = state.data;
  const attention = data.summary.servicesAttention;
  return `<div class="sidebar-inner">
    <div class="sidebar-head">
      ${brandLockupHTML()}
      <button type="button" class="icon-btn sidebar-close" data-ui="close-sidebar" aria-label="关闭导航">${icon('close', 18)}</button>
    </div>
    <p class="sidebar-user">${esc(displayName())} 的工作台</p>
    <nav class="sidebar-nav" aria-label="主导航">
      <p class="nav-section-label">工具</p>
      ${navItem('overview', '总览', 'overview')}
      ${navItem('tools', '全部工具', 'tools', { count: String(data.summary.toolsTotal), active: state.page === 'tools' })}
      ${navItem('services', '服务状态', 'services', { badge: attention > 0 ? String(attention) : '' })}
      <p class="nav-section-label">系统</p>
      ${navItem('scheduled', '定时服务', 'calendarClock')}
      ${navItem('windows', 'Windows 服务', 'server')}
      ${navItem('settings', '偏好设置', 'settings')}
    </nav>
    <div class="sidebar-foot">
      <div class="sidebar-host">${esc(data.host.hostname || '本机')} · ${esc(data.host.lanIp || '127.0.0.1')}</div>
      <div class="sidebar-signature">
        <span>v${esc(data.brand.version)}</span>
        <span>本地运行</span>
      </div>
    </div>
  </div>`;
}

function topbarHTML() {
  return `<header class="topbar">
    <div class="topbar-left">
      <button type="button" class="icon-btn mobile-menu" data-ui="open-sidebar" aria-label="打开导航菜单">${icon('menu', 21)}</button>
      <span class="topbar-title">${esc(PAGE_TITLES[state.page] || '总览')}</span>
    </div>
    <div class="topbar-right">
      <button type="button" class="search-trigger" data-ui="open-palette" aria-label="搜索工具与操作" title="搜索工具与操作">
        ${icon('search', 16)}
        <span class="search-trigger-text">搜索</span>
      </button>
      <button type="button" class="icon-btn refresh-btn" data-ui="refresh" aria-label="刷新状态" title="刷新状态">${icon('refresh', 17)}</button>
      <button type="button" class="topbar-settings" data-nav="settings">设置</button>
    </div>
  </header>`;
}

function pageHeadHTML({ eyebrow, title, lede, actions = '' }) {
  return `<header class="page-head">
    <div class="page-head-copy">
      <h1>${title}</h1>
      ${lede ? `<p class="lede">${lede}</p>` : ''}
    </div>
    ${actions ? `<div class="page-actions">${actions}</div>` : ''}
  </header>`;
}

function renderApp({ preserveScroll = true } = {}) {
  if (!state.authenticated || !state.data) return;
  const y = window.scrollY;
  applyLook();
  $app.innerHTML = `<div class="app-shell ${state.ui.sidebarOpen ? 'is-nav-open' : ''}">
    <button type="button" class="nav-scrim" data-ui="close-sidebar" aria-label="关闭导航菜单" tabindex="-1"></button>
    <aside class="sidebar" id="sidebar" aria-label="侧边导航">${sidebarHTML()}</aside>
    <div class="app-main">
      ${topbarHTML()}
      <main class="main" id="main">
        ${renderPage()}
      </main>
    </div>
  </div>
  <div id="overlay-root"></div>`;
  renderOverlays();
  updateClocks();
  syncRefreshButton();
  document.title = `${PAGE_TITLES[state.page] || '总览'} · 渡口 DOCK`;
  if (preserveScroll) window.scrollTo(0, y);
  if (state.page === 'windows') queueMicrotask(() => ensureWindowsServices());
}

function renderPage() {
  if (state.page === 'tools') return renderToolsPage();
  if (state.page === 'services') return renderServicesPage();
  if (state.page === 'scheduled') return renderScheduledPage();
  if (state.page === 'windows') return renderWindowsPage();
  if (state.page === 'settings') return renderSettingsPage();
  return renderOverviewPage();
}

// ----------------------------------------------------------------- overview

function primaryButtonHTML(tool, { className = 'btn btn-soft btn-sm', withIcon = true } = {}) {
  const primary = tool.primary;
  if (!primary) return '';
  const actionBusy = primary.kind === 'action' && state.ui.busyAction === primaryBusyKey(primary);
  const disabled = Boolean(state.ui.busyAction) || actionBusy;
  const label = actionBusy ? spinnerHTML('处理中…') : `${esc(primary.label)}${withIcon && primary.kind === 'url' ? icon('arrowUpRight', 15) : ''}`;
  return `<button type="button" class="${className} ${actionBusy ? 'is-busy' : ''}" data-tool-primary="${esc(tool.id)}" ${disabled ? 'disabled' : ''}>${label}</button>`;
}

function primaryBusyKey(primary) {
  if (primary?.kind !== 'action') return '';
  if (primary.id === 'power.set' && primary.payload?.target) return `power:${primary.payload.target}`;
  return primary.id;
}

function quickTools() {
  const tools = state.data.tools.filter((tool) => tool.pinned).slice(0, 6);
  if (tools.length === 0) {
    return `<section class="quick-card card col-8">
      <div class="section-head"><div><h2 class="section-title">常用工具</h2><p class="section-note">固定后显示在这里。</p></div><button class="text-link" data-nav="tools">去固定 ${icon('arrowRight', 14)}</button></div>
      <div class="empty-inline">${icon('starOutline', 22)}<p>还没有固定的工具。到「全部工具」点亮星标即可。</p></div>
    </section>`;
  }
  return `<section class="quick-card card col-8">
    <div class="section-head">
      <div><h2 class="section-title">常用工具</h2><p class="section-note">点击打开或启动。</p></div>
      <button type="button" class="text-link" data-nav="tools">管理工具 ${icon('arrowRight', 14)}</button>
    </div>
    <div class="quick-grid quick-grid--${Math.min(Math.max(tools.length, 2), 4)}">
      ${tools
        .map(
          (tool) => `<button type="button" class="quick-tile tone-${esc(tool.tone)} ${tool.power?.on === false ? 'is-off' : ''}" data-tool-primary="${esc(tool.id)}" aria-label="${esc(tool.primary?.kind === 'action' ? '启动' : '打开')} ${esc(tool.name)}" ${state.ui.busyAction ? 'disabled' : ''}>
            <span class="quick-tile-top">
              ${iconTile(tool.icon, tool.tone, 23)}
              <span class="quick-arrow">${icon('arrowUpRight', 17)}</span>
            </span>
            <span class="quick-tile-body">
              <strong>${esc(tool.name)}</strong>
              <span>${esc(tool.collection)}</span>
            </span>
            <span class="quick-tile-foot"><span class="mini-dot mini-dot--${toneOf(tool.runtime.tone)}"></span>${esc(tool.runtime.label)}</span>
          </button>`,
        )
        .join('')}
    </div>
  </section>`;
}

function clockCardHTML() {
  const clock = state.data.clock;
  const busy = Boolean(state.ui.busyAction);
  const online = clock.online && clock.levelPct !== null && clock.levelPct !== undefined;
  const level = clampPct(clock.levelPct);
  const overrideActive = Boolean(clock.overrideActive);
  const clockTool = state.data.tools.find((tool) => tool.id === 'clock');
  const overrideMinutes = Number(clockTool?.settings?.overrideMinutes) || 120;
  const overrideLabel = minutesLabel(overrideMinutes);
  const presets = [
    { pct: 100, level: 1, label: '100' },
    { pct: 60, level: 0.6, label: '60' },
    { pct: 30, level: 0.3, label: '30' },
    { pct: 10, level: 0.1, label: '10' },
  ];
  let body;
  if (!clock.online) {
    body = `<div class="clock-offline">
      <span class="clock-offline-icon">${icon('clock', 32)}</span>
      <div><strong>桌面时钟暂时离线</strong><p>${clock.hostAlive ? '壁纸宿主还在等待本地服务恢复。' : '壁纸时钟可能已经从桌面上消失。'}</p></div>
      <button type="button" class="btn btn-primary" data-run-action="clock.restart" ${busy ? 'disabled' : ''}>${state.ui.busyAction === 'clock.restart' ? spinnerHTML('恢复中…') : '恢复时钟'}</button>
    </div>`;
  } else {
    body = `<div class="clock-readout">
        <div class="clock-big"><span class="clock-big-num">${level}</span><span class="clock-big-unit">%</span></div>
        <div class="clock-state">
          ${statusPill(overrideActive ? 'warn' : 'ok', overrideActive ? '临时覆盖' : '自动时间表')}
          <span class="clock-state-note">${overrideActive ? `${esc(clock.overrideRemainingMin)} 分钟后恢复自动` : (clock.hostAlive ? '壁纸宿主运行中' : '服务在线 · 宿主离线')}</span>
        </div>
      </div>
      <div class="level-gauge" role="img" aria-label="当前桌面时钟亮度 ${level}%">
        <div class="level-fill" style="width:${level}%"></div>
        <div class="level-tick" style="left:${level}%"></div>
      </div>
      <div class="level-scale" aria-hidden="true"><span>0</span><span>25</span><span>50</span><span>75</span><span>100</span></div>
      <div class="clock-presets" role="group" aria-label="临时亮度档位，持续 ${overrideLabel}">
        ${presets
          .map((preset) => {
            const active = overrideActive && Number(clock.overridePct) === preset.pct;
            const isBusy = state.ui.busyAction === 'clock.override';
            return `<button type="button" class="preset-btn ${active ? 'is-active' : ''}" data-run-action="clock.override" data-level="${preset.level}" data-minutes="${overrideMinutes}" ${busy ? 'disabled' : ''} aria-label="临时调到 ${preset.pct}% 亮度 ${overrideLabel}">${isBusy ? spinnerHTML() : ''}${esc(preset.label)}<span>%</span></button>`;
          })
          .join('')}
        <button type="button" class="preset-reset ${!overrideActive ? 'is-muted' : ''}" data-run-action="clock.clearOverride" ${busy || !overrideActive ? 'disabled' : ''} title="恢复按时间表自动调节亮度">${state.ui.busyAction === 'clock.clearOverride' ? spinnerHTML() : `${icon('rotate', 15)}<span>恢复自动</span>`}</button>
      </div>
      <p class="clock-hint">${overrideActive ? `临时亮度只作用于当前桌面时钟，到时自动回到时间表（默认覆盖 ${overrideLabel}）。` : `点击档位可临时覆盖亮度 ${overrideLabel}；默认时长可在桌面时钟的“设置”里调整。`}</p>
      <div class="clock-links">
        ${clockLink('打开时钟', clock.port, '/')}
        ${clockLink('完整设置', clock.port, '/config')}
        ${clockLink('手机遥控', clock.port, '/remote')}
      </div>`;
  }
  return `<section class="clock-card card col-4" aria-label="桌面时钟控制">
    <div class="section-head">
      <div class="section-head-with-icon">${iconTile('clock', 'coral', 21)}<div><h2 class="section-title">桌面时钟</h2><p class="section-note">${online ? `实时亮度 · 临时覆盖 ${overrideLabel}` : '本地服务控制'}</p></div></div>
      <button type="button" class="text-link subtle" data-tool-open="clock" aria-label="查看桌面时钟详情">${icon('info', 16)}</button>
    </div>
    ${body}
  </section>`;
}

function clockLink(label, port, suffix) {
  if (!port) return '';
  const host = state.data.host.lanIp || '127.0.0.1';
  const url = `http://${host}:${port}${suffix}`;
  return `<button type="button" class="clock-link" data-open-url="${esc(url)}">${esc(label)}${icon('arrowUpRight', 13)}</button>`;
}

function overviewServicesHTML() {
  const wanted = ['dsh', 'wechat', 'clock', 'lockbright', 'dexcast', 'sleep'];
  const services = wanted.map((id) => state.data.services.find((service) => service.id === id)).filter(Boolean);
  return `<section class="services-card card col-7">
    <div class="section-head">
      <div><h2 class="section-title">服务状态</h2><p class="section-note">常用服务运行情况。</p></div>
      <button type="button" class="text-link" data-nav="services">全部服务 ${icon('arrowRight', 14)}</button>
    </div>
    <div class="service-list">
      ${services
        .map(
          (service) => `<div class="service-list-row">
            ${iconTile(service.icon, service.iconTone || toneToIconTone(service.tone), 18)}
            <div class="service-list-copy"><strong>${esc(service.name)}</strong><span>${esc(shorten(service.detail, 38))}</span></div>
            ${statusPill(service.tone, service.label)}
          </div>`,
        )
        .join('')}
    </div>
  </section>`;
}

function toneToIconTone(tone) {
  return tone === 'ok' ? 'mint' : tone === 'warn' ? 'coral' : tone === 'info' ? 'sky' : 'slate';
}

function shorten(text, max = 80) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function overviewSystemHTML() {
  const host = state.data.host;
  const metrics = host.metrics || {};
  const mem = metrics.mem || {};
  const disk = metrics.disk || null;
  const cpu = metrics.cpuPct;
  const bars = [
    { label: 'CPU', value: cpu, display: cpu === null || cpu === undefined ? '—' : `${cpu}%`, iconName: 'cpu' },
    { label: '内存', value: mem.usedPct, display: mem.usedPct === null || mem.usedPct === undefined ? '—' : `${mem.usedPct}%`, sub: mem.totalBytes ? `${formatBytes(mem.usedBytes)} / ${formatBytes(mem.totalBytes)}` : '', iconName: 'memory' },
    { label: disk ? `${disk.mount} 磁盘` : '磁盘', value: disk?.usedPct, display: disk?.usedPct === null || disk?.usedPct === undefined ? '—' : `${disk.usedPct}%`, sub: disk ? `${formatBytes(disk.freeBytes)} 可用` : '', iconName: 'hardDrive' },
  ];
  const battery = metrics.battery;
  return `<section class="system-card card col-5">
    <div class="section-head">
      <div><h2 class="section-title">主机状态</h2><p class="section-note">${esc(host.osName || 'Windows')}${host.osVersion ? ` · ${esc(host.osVersion)}` : ''} · ${esc(host.hostname || '')}</p></div>
    </div>
    <div class="metric-list">
      ${bars
        .map((bar) => {
          const pct = clampPct(bar.value);
          const high = pct >= 85;
          return `<div class="metric-row ${bar.value === null || bar.value === undefined ? 'is-empty' : ''}">
            <div class="metric-top"><span class="metric-label">${icon(bar.iconName, 15)}${esc(bar.label)}</span><span class="metric-value">${esc(bar.display)}${bar.sub ? `<small>${esc(bar.sub)}</small>` : ''}</span></div>
            <div class="metric-bar"><i class="${high ? 'is-high' : ''}" style="width:${pct}%"></i></div>
          </div>`;
        })
        .join('')}
    </div>
    <div class="system-foot">
      <span>${icon('clock', 15)} 已连续运行 ${esc(formatUptime(metrics.uptimeSec))}</span>
      ${battery?.present ? `<span class="battery-chip">${icon('battery', 15)} ${battery.percent ?? '—'}%${battery.charging ? ' · 充电中' : ''}</span>` : ''}
    </div>
    ${!state.data.system.hostHelperOk ? `<p class="inline-warning">${icon('alertCircle', 15)} 主机状态采集暂时不稳定，部分状态可能稍有延迟。</p>` : ''}
  </section>`;
}

function overviewUpcomingHTML() {
  const tasks = state.data.tasks
    .filter((task) => task.registered && task.enabled && task.nextRun)
    .sort((a, b) => new Date(a.nextRun).getTime() - new Date(b.nextRun).getTime())
    .slice(0, 4);
  return `<section class="upcoming-card card col-7">
    <div class="section-head">
      <div><h2 class="section-title">即将运行</h2><p class="section-note">最近的自动任务。</p></div>
      <button type="button" class="text-link" data-nav="scheduled">全部定时服务 ${icon('arrowRight', 14)}</button>
    </div>
    ${tasks.length
      ? `<div class="upcoming-list">${tasks
          .map((task) => {
            const date = new Date(task.nextRun);
            return `<div class="upcoming-row">
              <div class="date-badge"><strong>${pad2(date.getDate())}</strong><span>${date.getMonth() + 1} 月</span></div>
              <div class="upcoming-copy"><strong>${esc(task.displayName)}</strong><span>${esc(task.description || task.scheduleText)}</span></div>
              <time class="upcoming-time" datetime="${esc(task.nextRun)}">${pad2(date.getHours())}:${pad2(date.getMinutes())}</time>
            </div>`;
          })
          .join('')}</div>`
      : `<div class="empty-inline">${icon('clock', 24)}<p>接下来没有临近的自动任务，所有守护都在安静待命。</p></div>`}
  </section>`;
}

function overviewActivityHTML() {
  const items = state.data.activity || [];
  return `<section class="activity-card card col-5">
    <div class="section-head">
      <div><h2 class="section-title">最近操作</h2><p class="section-note">最近的开关和设置记录。</p></div>
      <span class="soft-chip">${icon('shield', 14)} 仅本地</span>
    </div>
    ${items.length
      ? `<div class="activity-list">${items
          .slice(0, 6)
          .map(
            (item) => `<div class="activity-row">
              <span class="activity-state ${item.ok === false ? 'is-fail' : 'is-ok'}" title="${item.ok === false ? '失败' : '成功'}">${icon(item.ok === false ? 'close' : 'check', 13)}</span>
              <div class="activity-copy"><strong>${esc(item.label || item.action)}</strong><span>${esc(shorten(item.detail || '', 44))}</span></div>
              <time class="activity-time" title="${esc(formatFullDateTime(item.ts))}">${esc(formatRelative(item.ts))}</time>
            </div>`,
          )
          .join('')}</div>`
      : `<div class="empty-inline empty-inline--tall">${icon('shield', 26)}<p>还没有操作记录。当你调整时钟亮度或修改设置时，结果会记在这里。</p></div>`}
  </section>`;
}

// ------------------------------------------------ energy (床 + 3主 + 空调插座)

function formatPowerW(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return String(Math.round(n * 10) / 10);
}

function energyCardBodyHTML() {
  const e = state.energy;
  const head = `<div class="section-head">
    <div class="section-head-with-icon">${iconTile('bolt', 'amber', 21)}<div><h2 class="section-title">实时功率</h2><p class="section-note">床 + 3主 + 空调插座 · 米家云读数</p></div></div>
    <span class="now-live"><i class="pulse-dot"></i> 每 5 秒轮询</span>
  </div>`;
  const hasDevices = Boolean(e && Array.isArray(e.devices) && e.devices.length);
  if (!hasDevices) {
    const err = state.energyError || '';
    return `${head}<div class="energy-empty">
      <span class="energy-empty-icon">${state.energyInFlight && !err ? spinnerHTML() : icon('bolt', 26)}</span>
      <div><strong>${err ? '暂时读不到功率' : '正在读取米家云…'}</strong><p>${esc(err || '第一次读取大约需要 3 秒，读到的电功率会相加显示在这里。')}</p></div>
      <span class="energy-empty-unit">W</span>
    </div>`;
  }
  const ok = e.ok !== false;
  const stale = Boolean(e.stale);
  const totalKnown = e.totalPowerW !== null && e.totalPowerW !== undefined && Number.isFinite(Number(e.totalPowerW));
  const devices = e.devices.map((d) => {
    const failed = Boolean(d.error);
    const powerKnown = !failed && Number.isFinite(Number(d.powerW));
    const on = d.on === true;
    const stateLabel = failed ? '未读到' : (d.stateLabel || (on ? '已通电' : '已断电'));
    return `<div class="energy-device ${failed ? 'is-error' : ''}">
      <div class="energy-device-head">
        <span class="energy-dot ${on && !failed ? 'is-on' : ''}"></span>
        <span class="energy-device-name">${esc(d.shortName || d.name || '插座')}</span>
        <span class="energy-device-state">${stateLabel}</span>
      </div>
      <div class="energy-device-value">${powerKnown ? `${esc(formatPowerW(d.powerW))}<span>W</span>` : '—'}</div>
      <div class="energy-device-sub">${failed ? esc(d.error) : `设备读数 · ${d.deviceUpdatedAt ? esc(formatDateTime(d.deviceUpdatedAt, { seconds: true })) : '—'}`}</div>
    </div>`;
  }).join('');
  const error = e.error || state.energyError || '';
  const statusNote = ok ? '三只设备当前电功率相加' : stale ? '米家云暂时不可用，显示上次成功读数' : '读数不完整，暂不显示合计';
  const updated = e.fetchedAt ? formatDateTime(e.fetchedAt, { seconds: true }) : '—';
  return `${head}
    <div class="energy-main">
      <div class="energy-total-wrap">
        <span class="energy-total-label">合计功率</span>
        <div class="energy-total ${totalKnown ? '' : 'is-missing'}"><strong>${totalKnown ? esc(formatPowerW(e.totalPowerW)) : '—'}</strong><span>W</span></div>
        <p class="energy-total-note">${statusNote}</p>
      </div>
      <div class="energy-devices">${devices}</div>
    </div>
    <div class="energy-foot">
      <span>更新于 ${esc(updated)}</span>
      <span class="${error ? 'energy-error' : ''}">${error ? esc(error) : '数据源：米家云 · MIoT 电功率'}</span>
    </div>`;
}

function energyCardHTML() {
  return `<section class="energy-card card col-12" data-energy-card aria-label="床和3主插座实时功率合计">
    ${energyCardBodyHTML()}
  </section>`;
}

function updateEnergyCard() {
  const holder = document.querySelector('[data-energy-card]');
  if (holder) holder.innerHTML = energyCardBodyHTML();
}

function energyTick() {
  if (!state.authenticated || !state.data || state.page !== 'overview' || document.hidden) return;
  if (state.ui.paletteOpen || state.ui.confirm || state.ui.drawerToolId || state.ui.toolSettingsId || state.ui.winServiceName) return;
  if (state.energyInFlight) return;
  if (Date.now() - state.energyAt < 5000) return;
  loadEnergy();
}

async function loadEnergy({ force = false } = {}) {
  if (!state.authenticated || state.energyInFlight) return;
  state.energyInFlight = true;
  try {
    const snapshot = await api.energy(force);
    if (!state.authenticated) return;
    state.energy = snapshot;
    state.energyError = '';
    state.energyAt = Date.now();
  } catch (error) {
    state.energyAt = Date.now();
    if (error instanceof AuthError) {
      handleSessionLost(error.message);
      return;
    }
    state.energyError = error instanceof ApiError ? error.message : '米家云读数暂时不可用';
  } finally {
    state.energyInFlight = false;
    if (state.authenticated && state.page === 'overview') updateEnergyCard();
  }
}

function renderOverviewPage() {
  const data = state.data;
  const summary = data.summary;
  const now = new Date();
  const parts = clockParts(now);
  const attention = summary.servicesAttention > 0 ? ` · ${summary.servicesAttention} 项需关注` : '';
  return `<div class="overview-grid">
    <section class="overview-summary card col-12" aria-label="主机概况">
      <div class="overview-summary-copy">
        <strong>${esc(data.host.hostname || '本机')}</strong>
        <span>${esc(data.host.lanIp || '127.0.0.1')} · ${summary.toolsOnline} 件工具在线 · ${summary.servicesHealthy}/${summary.servicesTotal} 项服务正常${attention}</span>
      </div>
      <div class="overview-summary-time"><strong data-live-clock="hm">${parts.hm}</strong><span>${esc(fullDateCN(now))}</span></div>
    </section>
    ${quickTools()}
    ${clockCardHTML()}
    ${energyCardHTML()}
    ${overviewServicesHTML()}
    ${overviewSystemHTML()}
    ${overviewUpcomingHTML()}
    ${overviewActivityHTML()}
  </div>`;
}

// ------------------------------------------------------------------- tools

function filteredTools() {
  const query = state.ui.toolsQuery.trim().toLowerCase();
  const category = state.ui.toolsCategory;
  return state.data.tools.filter((tool) => {
    if (category !== 'all' && tool.category !== category) return false;
    if (!query) return true;
    const haystack = [
      tool.name,
      tool.en,
      tool.collection,
      CATEGORY_NAMES[tool.category],
      tool.description,
      ...(tool.tags || []),
      ...(tool.capabilities || []),
      tool.runtime?.label,
    ]
      .join(' ')
      .toLowerCase();
    return query.split(/\s+/).every((part) => haystack.includes(part));
  });
}

function toolCardHTML(tool) {
  return `<article class="tool-card card tone-${esc(tool.tone)} ${tool.pinned ? 'is-pinned' : ''}" data-tool-open="${esc(tool.id)}" tabindex="0" role="button" aria-label="查看 ${esc(tool.name)} 详情">
    <div class="tool-card-head">
      ${iconTile(tool.icon, tool.tone, 25)}
      <div class="tool-card-head-actions">
        <button type="button" class="pin-btn gear-btn" data-tool-settings="${esc(tool.id)}" aria-label="设置 ${esc(tool.name)}" title="工具设置">${icon('settings', 17)}</button>
        <button type="button" class="pin-btn ${tool.pinned ? 'is-pinned' : ''}" data-pin-tool="${esc(tool.id)}" aria-label="${tool.pinned ? '取消固定' : '固定到总览'} ${esc(tool.name)}" aria-pressed="${tool.pinned ? 'true' : 'false'}" title="${tool.pinned ? '取消固定' : '固定到总览'}">${icon(tool.pinned ? 'star' : 'starOutline', 18)}</button>
      </div>
    </div>
    <div class="tool-card-title">
      <h3>${esc(tool.name)}</h3>
      <span class="tool-en">${esc(tool.en)}</span>
    </div>
    <p class="tool-collection">${esc(tool.collection)}</p>
    <p class="tool-desc">${esc(tool.description)}</p>
    <div class="tool-tags">${(tool.tags || []).slice(0, 3).map((tag) => `<span>${esc(tag)}</span>`).join('')}</div>
    <div class="tool-card-foot">
      <div class="tool-card-power">
        ${powerSwitchHTML(tool.id, Boolean(tool.power?.on), `${tool.name} 开关`, { disabled: Boolean(state.ui.busyAction) })}
        <span class="tool-status tool-status--${toneOf(tool.runtime?.tone)}"><i aria-hidden="true"></i>${esc(tool.runtime?.label || '')}</span>
      </div>
      ${primaryButtonHTML(tool)}
    </div>
  </article>`;
}

function toolsGridHTML() {
  const tools = filteredTools();
  if (tools.length === 0) {
    return `<div class="empty-state card col-span-all">
      <span class="empty-icon">${icon('search', 28)}</span>
      <h3>没有找到匹配的工具</h3>
      <p>换一个关键词，或者清除筛选看看全部 ${state.data.tools.length} 件工具。</p>
      <button type="button" class="btn btn-primary btn-sm" data-tools-reset>清除搜索与筛选</button>
    </div>`;
  }
  return tools.map(toolCardHTML).join('');
}

function renderToolsPage() {
  const cats = ['all', 'work', 'desktop', 'health', 'lab', 'connect', 'system'];
  const tools = filteredTools();
  return `
    ${pageHeadHTML({
      title: '全部工具',
      lede: `共 ${state.data.tools.length} 件工具，${state.data.summary.toolsPinned} 件已固定到常用工具。`,
    })}
    <section class="tools-toolbar card" aria-label="搜索与筛选工具">
      <div class="tool-search-box">
        ${icon('search', 19)}
        <input id="tools-query" type="search" class="tool-search-input" placeholder="搜索名称、用途或标签…" aria-label="搜索工具" autocomplete="off" spellcheck="false" value="${esc(state.ui.toolsQuery)}">
        <button type="button" class="clear-search" data-ui="clear-tools-query" aria-label="清除搜索" ${state.ui.toolsQuery ? '' : 'hidden'}>${icon('close', 15)}</button>
      </div>
      <div class="filter-row" role="tablist" aria-label="按分类筛选">
        ${cats
          .map((cat) => {
            const active = state.ui.toolsCategory === cat;
            return `<button type="button" role="tab" aria-selected="${active}" class="filter-chip ${active ? 'is-active' : ''}" data-tools-filter="${cat}">${esc(CATEGORY_NAMES[cat])}<span>${cat === 'all' ? state.data.tools.length : categoryCount(cat)}</span></button>`;
          })
          .join('')}
      </div>
    </section>
    <div class="results-meta"><span id="tools-count">${tools.length === 1 ? '1 件工具' : `${tools.length} 件工具`}</span><span class="results-hint">${icon('info', 14)} 左下开关直接启停 · 右上齿轮进入设置 · 星标固定到总览</span></div>
    <section class="tools-grid" id="tools-grid" aria-live="polite">${toolsGridHTML()}</section>
  `;
}

function updateToolsGrid() {
  const grid = document.getElementById('tools-grid');
  if (grid) grid.innerHTML = toolsGridHTML();
  const count = document.getElementById('tools-count');
  if (count) {
    const n = filteredTools().length;
    count.textContent = n === 1 ? '1 件工具' : `${n} 件工具`;
  }
  const clear = document.querySelector('.clear-search');
  if (clear) clear.hidden = !state.ui.toolsQuery;
}

// ---------------------------------------------------------------- services

function serviceActionHTML(action) {
  const busy = Boolean(state.ui.busyAction);
  const isBusy = action.kind === 'action' && state.ui.busyAction === action.id;
  let attrs = '';
  let label = esc(action.label);
  if (action.kind === 'url') attrs = `data-open-url="${esc(action.url)}"`;
  else if (action.kind === 'action') {
    attrs = `data-run-action="${esc(action.id)}"`;
    if (action.confirm) attrs += ` data-confirm="${esc(action.confirm)}"`;
    if (isBusy) label = spinnerHTML('处理中…');
  } else if (action.kind === 'route') attrs = `data-nav-hash="${esc(action.route)}"`;
  else if (action.kind === 'tool') attrs = `data-tool-open="${esc(action.toolId)}"`;
  const cls = action.style === 'primary' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm';
  const arrow = action.kind === 'url' ? icon('arrowUpRight', 15) : '';
  return `<button type="button" class="${cls} ${isBusy ? 'is-busy' : ''}" ${attrs} ${busy ? 'disabled' : ''}>${label}${arrow}</button>`;
}

function serviceCardHTML(service) {
  return `<article class="service-card card ${service.attention ? 'is-attention' : ''}" id="service-${esc(service.id)}">
    <div class="service-card-head">
      ${iconTile(service.icon, toneToIconTone(service.tone), 23)}
      <div class="service-card-title"><h3>${esc(service.name)}</h3><span>${esc(service.kind)}</span></div>
      <div class="service-card-head-right">
        ${statusPill(service.tone, service.label)}
        ${service.power ? powerSwitchHTML(service.id, Boolean(service.power.on), `${service.name} 开关`, { disabled: Boolean(state.ui.busyAction) }) : ''}
      </div>
    </div>
    <p class="service-detail">${esc(service.detail)}</p>
    <div class="service-actions">${(service.actions || []).map(serviceActionHTML).join('')}</div>
  </article>`;
}

function tasksTableHTML() {
  return `<div class="table-wrap">
    <table class="task-table">
      <thead><tr><th>任务</th><th>状态</th><th>上次运行</th><th>上次结果</th><th>下次运行</th></tr></thead>
      <tbody>
        ${state.data.tasks
          .map((task) => {
            const tone = ['Running', 'Ready'].includes(task.state) && task.enabled ? 'ok' : task.state === 'Disabled' || task.state === 'Missing' ? 'idle' : 'info';
            return `<tr>
              <td><div class="task-name"><strong>${esc(task.displayName)}</strong><small>${esc(task.description)}</small></div></td>
              <td>${statusPill(tone, task.stateLabel)}</td>
              <td>${task.lastRun ? `<time title="${esc(formatFullDateTime(task.lastRun))}">${esc(formatDateTime(task.lastRun))}</time>` : '<span class="dim">—</span>'}</td>
              <td><span class="${task.lastResultText === '有应用未更新' ? 'result-warn' : ''}">${esc(task.lastResultText)}</span></td>
              <td>${task.nextRun ? `<time title="${esc(formatFullDateTime(task.nextRun))}">${esc(formatDateTime(task.nextRun))}</time>` : `<span class="schedule-text">${esc(task.scheduleText || '—')}</span>`}</td>
            </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  </div>`;
}

function accessSectionHTML() {
  const access = state.data.access || {};
  const links = access.links || [];
  return `<section class="access-card card" id="access-section">
    <div class="section-head">
      <div class="section-head-with-icon">${iconTile('globe', 'sky', 21)}<div><h2 class="section-title">入口与网络</h2><p class="section-note">这些是导航站自己的入口；点击右上角图标可以复制地址。</p></div></div>
      <span class="soft-chip">${icon('shield', 14)} 仅本机 / 私网</span>
    </div>
    <div class="access-grid">
      ${links
        .map(
          (link) => `<div class="access-item">
            <div class="access-item-copy"><span class="access-label">${esc(link.label)}</span><code>${esc(link.url)}</code><small>${esc(link.hint)}</small></div>
            <div class="access-item-actions">
              <button type="button" class="icon-btn soft" data-copy="${esc(link.url)}" aria-label="复制${esc(link.label)}地址" title="复制地址">${icon('copy', 16)}</button>
              <button type="button" class="icon-btn soft" data-open-url="${esc(link.url)}" aria-label="打开${esc(link.label)}" title="打开">${icon('external', 16)}</button>
            </div>
          </div>`,
        )
        .join('')}
      ${access.rdpTarget
        ? `<div class="access-item access-item--rdp">
            <div class="access-item-copy"><span class="access-label">远程桌面 · RDP</span><code>${esc(access.rdpTarget)}</code><small>在 Windows 远程桌面客户端里连接；账号需要登录权限。</small></div>
            <div class="access-item-actions"><button type="button" class="btn btn-ghost btn-xs" data-copy="${esc(access.rdpTarget)}">${icon('copy', 14)} 复制</button></div>
          </div>`
        : ''}
    </div>
  </section>`;
}

function renderServicesPage() {
  const data = state.data;
  const summary = data.summary;
  return `
    ${pageHeadHTML({
      title: '服务状态',
      lede: '开关会同时启停对应的登录自启与看门狗，危险操作会先确认。',
      actions: `<button type="button" class="btn btn-ghost btn-sm" data-nav="windows">${icon('server', 15)} Windows 服务</button><div class="summary-pills">
        <span class="summary-pill summary-pill--ok"><strong>${summary.servicesHealthy}</strong> 在线</span>
        <span class="summary-pill summary-pill--idle"><strong>${summary.servicesIdle}</strong> 已关闭 / 待命</span>
        <span class="summary-pill summary-pill--warn"><strong>${summary.servicesAttention}</strong> 需关注</span>
      </div>`,
    })}
    <section class="services-grid">${data.services.map(serviceCardHTML).join('')}</section>
    <div class="safety-note">${icon('shield', 17)}<span>关闭开关会停掉服务并停用它的登录自启与看门狗，直到你再次开启。关闭 DSH 会中断其中正在运行的代理会话，关闭微信桥接会中断当前微信会话；这些操作都会二次确认并写入“最近操作”。</span></div>
    ${scheduledHubCardHTML()}
    ${accessSectionHTML()}
  `;
}

// ------------------------------------------------------------- scheduled tasks

const SCHEDULE_GROUP_ORDER = ['core', 'desktop', 'maintenance', 'startup'];
const SCHEDULE_GROUP_DESCRIPTIONS = {
  core: '已在“全部工具 / 服务状态”里管理的核心服务；这里展示它们背后的计划任务，启停由所属工具的总开关负责。',
  desktop: '让桌面时钟在 RDP 断开后继续显示、让远程会话可恢复的辅助任务。',
  maintenance: '清理、体检与更新流程。更新 DSH 会重启 Web GUI，因此相关任务只做状态展示。',
  startup: 'Dell 散热定时切换，以及为第三方程序登记的免 UAC 登录启动 / 守活任务。',
};

function scheduledCounts(tasks) {
  const counts = { total: tasks.length, running: 0, waiting: 0, off: 0, history: 0, missing: 0 };
  for (const task of tasks) {
    if (task.statusKind === 'running') counts.running += 1;
    else if (task.statusKind === 'scheduled' || task.statusKind === 'manual') counts.waiting += 1;
    else if (task.statusKind === 'off' || task.statusKind === 'off-running') counts.off += 1;
    else if (task.statusKind === 'expired') counts.history += 1;
    else if (task.statusKind === 'missing') counts.missing += 1;
    else counts.waiting += 1;
  }
  return counts;
}

function scheduledSummaryPillsHTML(tasks) {
  const c = scheduledCounts(tasks);
  return `<span class="summary-pill"><strong>${c.total}</strong> 自建任务</span>
    <span class="summary-pill summary-pill--ok"><strong>${c.running}</strong> 运行中</span>
    <span class="summary-pill"><strong>${c.waiting}</strong> 等待 / 登记</span>
    <span class="summary-pill summary-pill--idle"><strong>${c.off}</strong> 已停用</span>
    <span class="summary-pill"><strong>${c.history}</strong> 一次性历史</span>
    ${c.missing ? `<span class="summary-pill summary-pill--warn"><strong>${c.missing}</strong> 缺失</span>` : ''}`;
}

function scheduledHubCardHTML() {
  const tasks = state.data.tasks || [];
  return `<section class="sched-hub-card card">
    <div class="section-head">
      <div class="section-head-with-icon">${iconTile('calendarClock', 'slate', 21)}<div><h2 class="section-title">定时服务</h2><p class="section-note">这台电脑上由我们编写或登记的全部 ${tasks.length} 个计划任务都已接入，包括维护、硬件与登录启动工具。</p></div></div>
      <button type="button" class="btn btn-soft btn-sm" data-nav="scheduled">打开定时服务 ${icon('arrowRight', 15)}</button>
    </div>
    <div class="sched-hub-stats">${scheduledSummaryPillsHTML(tasks)}</div>
    <p class="table-footnote">${icon('info', 14)} 已有工具的任务由各自的总开关真正启停；独立计划任务可在定时服务页启用 / 停用并查看每次运行结果。</p>
  </section>`;
}

function scheduledControlBadge(task) {
  if (task.control === 'schedule') return '<span class="sched-badge sched-badge--live">独立可控</span>';
  if (task.control === 'tool' || task.control === 'service') return '<span class="sched-badge">工具管理</span>';
  if (task.control === 'self') return '<span class="sched-badge"><span class="sched-lock">' + icon('shield', 11) + '</span>受保护</span>';
  return '<span class="sched-badge sched-badge--read">只读展示</span>';
}

function scheduledRowHTML(task) {
  const busy = Boolean(state.ui.busyAction);
  const switchHTML = task.control === 'schedule'
    ? `<span class="sched-switch">${powerSwitchHTML(`task:${task.name}`, task.enabled, `${task.displayName} 计划开关`, { disabled: busy })}<span>计划</span></span>`
    : '';
  let ownerBtn = '';
  if (task.control === 'tool') ownerBtn = `<button type="button" class="btn btn-ghost btn-xs sched-owner-btn" data-tool-open="${esc(task.toolId)}">${icon('power', 13)} 工具开关</button>`;
  else if (task.control === 'service') ownerBtn = `<button type="button" class="btn btn-ghost btn-xs sched-owner-btn" data-nav="services">${icon('power', 13)} 服务开关</button>`;
  const next = task.nextRun ? `下次 ${formatDateTime(task.nextRun)}` : '';
  const last = task.lastRun ? `上次 ${formatDateTime(task.lastRun)} · ${task.lastResultText}` : '上次 —';
  return `<article class="sched-row sched-row--${esc(task.statusKind)}" data-schedule-row="${esc(task.name)}">
    ${iconTile(task.icon, task.tone, 23)}
    <div class="sched-main">
      <div class="sched-title-line">
        <button type="button" class="sched-title-btn" data-schedule-open="${esc(task.name)}">${esc(task.displayName)}</button>
        <code>${esc(task.name)}</code>
        ${scheduledControlBadge(task)}
      </div>
      <p class="sched-desc">${esc(task.description)}</p>
      <div class="sched-meta">
        <span>${icon('clock', 13)} ${esc(task.scheduleText)}</span>
        ${next ? `<span>${esc(next)}</span>` : ''}
        <span class="${task.lastResultKind === 'warn' ? 'result-warn' : ''}">${esc(last)}</span>
      </div>
    </div>
    <div class="sched-status">${statusPill(task.statusTone, task.statusLabel)}</div>
    <div class="sched-row-actions">
      ${switchHTML}
      ${ownerBtn}
      <button type="button" class="btn btn-ghost btn-xs sched-detail-btn" data-schedule-open="${esc(task.name)}">${icon('info', 13)} 详情</button>
    </div>
  </article>`;
}

function renderScheduledPage() {
  const tasks = state.data.tasks || [];
  const groups = SCHEDULE_GROUP_ORDER.map((id) => ({
    id,
    items: tasks.filter((task) => task.group === id),
  })).filter((group) => group.items.length);
  return `${pageHeadHTML({
    title: '定时服务',
    lede: `共 ${tasks.length} 个计划任务。工具自身的启停请到“服务状态”，独立任务可在这里开关或立即运行。`,
    actions: `<button type="button" class="btn btn-soft btn-sm" data-ui="refresh">${icon('refresh', 15)} 刷新状态</button><div class="summary-pills">${scheduledSummaryPillsHTML(tasks)}</div>`,
  })}
  <div class="sched-legend card">
    <span><span class="sched-badge sched-badge--live">独立可控</span> 可在行内切换计划开关；详情里可立即运行</span>
    <span><span class="sched-badge">工具管理</span> 去对应工具或服务里真正启停</span>
    <span><span class="sched-badge sched-badge--read">只读展示</span> 高风险或历史流程，不做手动触发</span>
  </div>
  <div class="sched-groups">
    ${groups.map((group) => {
      const meta = group.items[0];
      return `<section class="sched-group" id="sched-group-${esc(group.id)}">
        <div class="sched-group-head">
          <div><h2>${esc(meta.groupLabel)}</h2><p>${esc(SCHEDULE_GROUP_DESCRIPTIONS[group.id] || '')}</p></div>
          <span class="sched-group-count">${group.items.length} 项</span>
        </div>
        <div class="sched-list">${group.items.map(scheduledRowHTML).join('')}</div>
      </section>`;
    }).join('')}
  </div>
  <div class="safety-note">${icon('shield', 17)}<span>“计划开关”只启用或停用 Windows 计划任务，不会结束已经在运行的后台进程（例如已被登录启动的第三方程序）；工具管理项由各工具的总开关负责真正的启停。每次启用、停用或立即运行都会二次确认并写入“最近操作”。</span></div>`;
}

function scheduledSheetHTML(task) {
  const busy = Boolean(state.ui.busyAction);
  const owner = task.control === 'tool'
    ? state.data.tools.find((tool) => tool.id === task.toolId)
    : task.control === 'service' ? state.data.services.find((service) => service.id === task.serviceId) : null;
  let ownerMessage = '';
  if (task.control === 'tool') ownerMessage = `这个任务由「${owner?.name || '对应工具'}」的总开关管理。打开工具详情可以真正启停服务，并调整该工具的设置。`;
  else if (task.control === 'service') ownerMessage = `这个任务由“服务状态”里的“${owner?.name || '对应服务'}”开关管理。`;
  else if (task.control === 'self') ownerMessage = '渡口 DOCK 自身由登录自启与 5 分钟看护维持；为了防止在网页里断掉自己的看门狗，这里不提供关闭开关。';
  else if (task.control === 'readonly') ownerMessage = '这个任务只做状态展示，渡口不提供启用、停用或立即运行，原因见上方说明。';
  else ownerMessage = '这是独立定时任务：计划开关只启用或停用 Windows 任务计划；立即运行会按原任务动作执行一次。';

  let controls = '';
  if (task.control === 'tool') {
    controls = `<button type="button" class="btn btn-primary btn-sm" data-tool-open="${esc(task.toolId)}">${icon('power', 15)} 打开工具详情</button>`;
  } else if (task.control === 'service') {
    controls = `<button type="button" class="btn btn-primary btn-sm" data-nav="services">${icon('power', 15)} 前往服务状态</button>`;
  } else if (task.control === 'schedule') {
    controls = `<div class="sched-sheet-toggle">${powerSwitchHTML(`task:${task.name}`, task.enabled, `${task.displayName} 计划开关`, { disabled: busy, small: false })}<div><strong>${task.enabled ? '计划已启用' : '计划已停用'}</strong><span>只影响 Windows 是否按计划启动</span></div></div>`;
    if (task.canRun) {
      controls += `<button type="button" class="btn btn-primary btn-sm" data-schedule-run="${esc(task.name)}" ${busy || !task.canRunNow ? 'disabled' : ''}>${state.ui.busyAction === `run:${task.name}` ? spinnerHTML('正在发出…') : `${icon('play', 14)} ${esc(task.runLabel)}`}</button>`;
    }
  }
  const runHint = task.control === 'schedule' && task.canRun && !task.canRunNow
    ? (!task.enabled ? '先打开计划开关，再立即运行。' : task.active ? '任务当前正在运行或对应进程已经存在，无需重复启动。' : '当前不可立即运行。')
    : '';
  const nextText = task.nextRun ? formatDateTime(task.nextRun) : (task.triggerKind === 'oneshot' ? '无后续一次性计划' : task.triggerKind === 'manual' ? '无触发器' : task.enabled ? '等待 Windows 计算' : '已停用');
  return `<div class="overlay-layer drawer-layer sched-sheet-layer">
    <button type="button" class="overlay-backdrop" data-ui="close-scheduled" aria-label="关闭定时服务详情遮罩" tabindex="-1"></button>
    <aside class="drawer sched-sheet card tone-${esc(task.tone)}" role="dialog" aria-modal="true" aria-labelledby="sched-sheet-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-group">
          ${iconTile(task.icon, task.tone, 27)}
          <div>
            <p class="eyebrow">SCHEDULED TASK · ${esc(task.groupLabel)}</p>
            <h2 id="sched-sheet-title">${esc(task.displayName)}</h2>
          </div>
        </div>
        <button type="button" class="icon-btn" data-ui="close-scheduled" aria-label="关闭定时服务详情">${icon('close', 20)}</button>
      </header>
      <div class="drawer-body">
        <div class="drawer-status">
          <div class="drawer-status-copy">${statusPill(task.statusTone, task.statusLabel)}<p>${esc(task.description)}</p></div>
          ${scheduledControlBadge(task)}
        </div>
        <p class="drawer-description">${esc(task.longDescription || task.description)}</p>
        <section class="drawer-section">
          <h3>计划与最近运行</h3>
          <div class="win-detail-grid sched-detail-grid">
            <div><span>Windows 任务名</span><code>${esc(task.name)}</code></div>
            <div><span>所属分组</span><strong>${esc(task.groupLabel)}</strong></div>
            <div><span>计划</span><strong>${esc(task.scheduleText)}</strong></div>
            <div><span>当前状态</span><strong>${esc(task.statusLabel)}</strong></div>
            <div><span>下次运行</span><strong>${esc(nextText)}</strong></div>
            <div><span>上次运行</span><strong>${task.lastRun ? esc(formatDateTime(task.lastRun)) : '尚未运行'}</strong></div>
            <div><span>上次结果</span><strong class="${task.lastResultKind === 'warn' ? 'result-warn' : ''}">${esc(task.lastResultText)}</strong></div>
            <div><span>任务状态</span><strong>${esc(task.stateLabel)}</strong></div>
          </div>
        </section>
        ${task.safety ? `<div class="drawer-note drawer-note--caution">${icon('alertTriangle', 18)}<div><strong>注意事项</strong><p>${esc(task.safety)}</p></div></div>` : ''}
        <p class="sched-owner-note">${icon('info', 15)}<span>${esc(ownerMessage)}</span></p>
        ${controls ? `<div class="sched-sheet-actions">${controls}</div>` : ''}
        ${runHint ? `<p class="settings-footnote">${icon('info', 14)} ${esc(runHint)}</p>` : ''}
        ${task.note ? `<p class="settings-footnote">${icon('info', 14)} ${esc(task.note)}</p>` : ''}
        ${task.logPath ? `<div class="sched-log-row"><span>日志位置</span><code>${esc(task.logPath)}</code><button type="button" class="icon-btn soft" data-copy="${esc(task.logPath)}" aria-label="复制日志路径" title="复制日志路径">${icon('copy', 14)}</button></div>` : ''}
      </div>
      <footer class="drawer-foot">
        <span class="drawer-foot-note">Windows 任务：${esc(task.name)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-ui="close-scheduled">关闭</button>
      </footer>
    </aside>
  </div>`;
}

function openScheduledTask(name) {
  if (!state.data?.tasks?.some((task) => task.name === name)) return;
  if (!state.ui.scheduleName && !state.ui.drawerToolId && !state.ui.toolSettingsId && !state.ui.winServiceName && !state.ui.paletteOpen && !state.ui.confirm) {
    state.ui.lastFocus = document.activeElement;
  }
  state.ui.scheduleName = name;
  state.ui.drawerToolId = null;
  state.ui.toolSettingsId = null;
  state.ui.winServiceName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  renderOverlays();
}

function closeScheduledTask() {
  state.ui.scheduleName = null;
  renderOverlays();
  restoreLastFocus();
}

function handleScheduleRunClick(btn) {
  if (state.ui.busyAction) return;
  const name = btn.dataset.scheduleRun;
  const task = state.data?.tasks?.find((item) => item.name === name);
  if (!task || !task.canRun) return;
  if (!task.canRunNow) {
    toast(!task.enabled ? '请先打开计划开关，再立即运行。' : task.active ? '任务已经在运行，无需重复启动。' : '当前不可立即运行。', 'error', 3600);
    return;
  }
  openConfirm({
    kind: 'action',
    action: 'schedule.set',
    payload: { name, action: 'run' },
    busyKey: `run:${name}`,
    title: `${task.runLabel}？`,
    message: task.runConfirm || `立即运行一次「${task.displayName}」？`,
    confirmLabel: task.runLabel,
    tone: 'primary',
  });
}

// ---------------------------------------------------------- windows services

const WIN_FILTERS = [
  { id: 'all', label: '全部' },
  { id: 'running', label: '运行中' },
  { id: 'stopped', label: '已停止' },
  { id: 'auto', label: '自动启动' },
  { id: 'disabled', label: '已禁用' },
  { id: 'critical', label: '受保护' },
];
const WIN_START_LABELS = { Auto: '自动', Manual: '手动', Disabled: '已禁用', Boot: '引导', System: '系统' };
const WIN_MODE_LABELS = { auto: '自动', delayed: '自动（延迟）', manual: '手动', disabled: '禁用' };

function winStartModeValue(svc) {
  if (svc.startMode === 'Auto') return svc.delayedAutoStart ? 'delayed' : 'auto';
  return String(svc.startMode || 'Manual').toLowerCase();
}

function winStartLabel(svc) {
  if (svc.startMode === 'Auto') return svc.delayedAutoStart ? '自动（延迟）' : '自动';
  return WIN_START_LABELS[svc.startMode] || svc.startMode || '未知';
}

function winStateLabel(state) {
  if (state === 'Running') return '运行中';
  if (state === 'Stopped') return '已停止';
  if (state === 'Start Pending') return '正在启动';
  if (state === 'Stop Pending') return '正在停止';
  if (state === 'Paused') return '已暂停';
  return String(state || '未知');
}

function winFilterMatches(svc, filter) {
  if (filter === 'running') return svc.state === 'Running';
  if (filter === 'stopped') return svc.state === 'Stopped';
  if (filter === 'auto') return svc.startMode === 'Auto';
  if (filter === 'disabled') return svc.startMode === 'Disabled';
  if (filter === 'critical') return Boolean(svc.critical);
  return true;
}

function filteredWinServices() {
  const all = state.ui.winServices || [];
  const query = state.ui.winQuery.trim().toLowerCase();
  return all.filter((svc) => {
    if (!winFilterMatches(svc, state.ui.winFilter)) return false;
    if (!query) return true;
    const hay = `${svc.displayName || ''} ${svc.name || ''} ${svc.description || ''} ${svc.startName || ''}`.toLowerCase();
    return query.split(/\s+/).every((part) => hay.includes(part));
  });
}

function winRowHTML(svc) {
  const running = svc.state === 'Running';
  const desc = shorten(String(svc.description || '暂无描述').replace(/\s+/g, ' '), 150);
  return `<article class="win-row ${running ? 'is-running' : 'is-stopped'} ${svc.critical ? 'is-critical' : ''}" data-win-row="${esc(svc.name)}">
    <span class="win-state-dot ${running ? 'is-on' : ''}" title="${esc(winStateLabel(svc.state))}" aria-hidden="true"></span>
    <div class="win-main">
      <div class="win-name">
        <button type="button" class="win-title-btn" data-winservice-open="${esc(svc.name)}">${esc(svc.displayName || svc.name)}</button>
        <code>${esc(svc.name)}</code>
        ${svc.critical ? '<span class="entry-badge entry-badge--danger">受保护</span>' : ''}
      </div>
      <p class="win-desc">${esc(desc)}</p>
    </div>
    <span class="win-startmode ${svc.startMode === 'Disabled' ? 'is-disabled' : ''}">${esc(winStartLabel(svc))}</span>
    <div class="win-row-actions">
      ${powerSwitchHTML(`win:${svc.name}`, running, `${svc.displayName || svc.name} 开关`, { disabled: Boolean(state.ui.winBusy) })}
      <button type="button" class="btn btn-ghost btn-xs win-manage-btn" data-winservice-open="${esc(svc.name)}">${icon('settings', 14)} 管理</button>
    </div>
  </article>`;
}

function windowsListHTML() {
  if (!state.ui.winServicesLoaded) {
    if (state.ui.winServicesLoading) {
      return `<div class="win-loading card">${spinnerHTML('正在读取 Windows 服务列表…')}<p>首次读取需要几秒；之后搜索、筛选和翻页都在本地完成，不再等待。</p></div>`;
    }
    if (state.ui.winServicesError) {
      return `<div class="win-loading card win-error"><span class="empty-icon">${icon('alertCircle', 26)}</span><strong>Windows 服务列表加载失败</strong><p>${esc(state.ui.winServicesError)}</p><button type="button" class="btn btn-primary btn-sm" data-ui="win-refresh">重试</button></div>`;
    }
    return '';
  }
  const all = state.ui.winServices || [];
  const list = filteredWinServices();
  const pageSize = state.ui.winPageSize;
  const totalPages = Math.max(1, Math.ceil(list.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, state.ui.winPage));
  state.ui.winPage = page;
  const pageItems = list.slice((page - 1) * pageSize, page * pageSize);
  const header = `<div class="win-list-head">
    <span>筛选结果 <strong>${list.length}</strong> / ${all.length} 项服务${state.ui.winServicesLoading ? ` · ${spinnerHTML('刷新中…')}` : ''}</span>
    <span class="win-list-legend">${icon('info', 14)} 开关立即启停；点击名称或“管理”修改启动类型</span>
  </div>`;
  const error = state.ui.winServicesError ? `<div class="win-error-banner">${icon('alertCircle', 15)} ${esc(state.ui.winServicesError)}（展示的是上次读取结果）</div>` : '';
  if (!pageItems.length) {
    return `${header}${error}<div class="win-loading card"><span class="empty-icon">${icon('search', 24)}</span><p>没有匹配的 Windows 服务，试试其他关键词或筛选条件。</p></div>`;
  }
  const pager = `<div class="win-pager">
    <button type="button" class="btn btn-ghost btn-sm" data-win-page="prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
    <span>第 ${page} / ${totalPages} 页 · 每页 ${pageSize} 项</span>
    <button type="button" class="btn btn-ghost btn-sm" data-win-page="next" ${page >= totalPages ? 'disabled' : ''}>下一页</button>
  </div>`;
  return `${header}${error}<div class="win-list">${pageItems.map(winRowHTML).join('')}</div>${pager}`;
}

function winStatsHTML() {
  const all = state.ui.winServices || [];
  const running = all.filter((s) => s.state === 'Running').length;
  const auto = all.filter((s) => s.startMode === 'Auto').length;
  const disabled = all.filter((s) => s.startMode === 'Disabled').length;
  const critical = all.filter((s) => s.critical).length;
  return `<div class="win-stats" aria-label="Windows 服务统计">
    <span class="summary-pill"><strong>${all.length}</strong> 服务总数</span>
    <span class="summary-pill summary-pill--ok"><strong>${running}</strong> 运行中</span>
    <span class="summary-pill"><strong>${auto}</strong> 自动启动</span>
    <span class="summary-pill"><strong>${disabled}</strong> 已禁用</span>
    <span class="summary-pill summary-pill--warn"><strong>${critical}</strong> 受保护</span>
    <span class="win-timestamp">${state.ui.winServicesAt ? `读取于 ${formatDateTime(new Date(state.ui.winServicesAt).toISOString(), { seconds: true })}` : ''}</span>
  </div>`;
}

function windowsBodyHTML() {
  const loaded = state.ui.winServicesLoaded;
  return `${pageHeadHTML({
    title: 'Windows 服务',
    lede: loaded
      ? `共 ${state.ui.winServices.length} 项系统服务，可启停或修改启动类型。受保护服务会要求输入服务名确认。`
      : '按需读取 Windows 服务，可启停或修改启动类型。',
    actions: `<button type="button" class="btn btn-soft btn-sm" data-ui="win-refresh" ${state.ui.winServicesLoading ? 'disabled' : ''}>${state.ui.winServicesLoading ? spinnerHTML('读取中…') : `${icon('refresh', 15)} 刷新列表`}</button>`,
  })}
  <section class="win-toolbar card" aria-label="搜索与筛选 Windows 服务">
    <div class="tool-search-box">
      ${icon('search', 19)}
      <input id="win-query" type="search" class="tool-search-input" placeholder="搜索服务显示名、服务名或描述…" aria-label="搜索 Windows 服务" autocomplete="off" spellcheck="false" value="${esc(state.ui.winQuery)}">
    </div>
    <div class="filter-row" role="tablist" aria-label="筛选 Windows 服务">
      ${WIN_FILTERS.map((f) => `<button type="button" role="tab" aria-selected="${state.ui.winFilter === f.id}" class="filter-chip ${state.ui.winFilter === f.id ? 'is-active' : ''}" data-win-filter="${f.id}">${esc(f.label)}</button>`).join('')}
    </div>
  </section>
  ${loaded ? winStatsHTML() : ''}
  <div class="win-warning">${icon('shield', 16)}<span>启停或修改 Windows 服务会影响整个系统。关闭某个服务会同时停止依赖它的功能；错误地操作受保护服务可能导致网络、RDP、安全防护或任务计划程序不可用。这里的所有操作都需要确认，并写入最近操作。</span></div>
  <div id="win-list-region" aria-live="polite">${windowsListHTML()}</div>`;
}

function renderWindowsPage() {
  return `<div id="windows-root">${windowsBodyHTML()}</div>`;
}

function updateWindowsRoot() {
  if (state.page !== 'windows') return;
  const root = document.getElementById('windows-root');
  if (!root) return;
  root.innerHTML = windowsBodyHTML();
}

function updateWinListRegion() {
  const region = document.getElementById('win-list-region');
  if (region) region.innerHTML = windowsListHTML();
  document.querySelectorAll('[data-win-filter]').forEach((btn) => {
    const active = btn.dataset.winFilter === state.ui.winFilter;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

async function ensureWindowsServices() {
  if (state.page !== 'windows' || state.ui.winServicesLoaded || state.ui.winServicesLoading) return;
  await loadWindowsServices(false);
}

async function loadWindowsServices(refresh = false) {
  if (state.ui.winServicesLoading) return;
  state.ui.winServicesLoading = true;
  state.ui.winServicesError = '';
  updateWindowsRoot();
  renderOverlays();
  try {
    const data = await api.windowsServices(refresh);
    state.ui.winServices = Array.isArray(data?.services) ? data.services : [];
    state.ui.winServicesLoaded = true;
    state.ui.winServicesAt = Date.now();
  } catch (error) {
    if (error instanceof AuthError) {
      state.ui.winServicesLoading = false;
      handleSessionLost(error.message);
      return;
    }
    state.ui.winServicesError = error instanceof ApiError ? error.message : '读取 Windows 服务失败';
  } finally {
    state.ui.winServicesLoading = false;
    updateWindowsRoot();
    renderOverlays();
  }
}

function windowServiceSheetHTML(svc) {
  const running = svc.state === 'Running';
  const anyBusy = Boolean(state.ui.winBusy);
  const btn = (action, label, style = 'ghost', disabled = false) => {
    const isBusy = state.ui.winBusy === `${svc.name}:${action}`;
    return `<button type="button" class="btn btn-${style} btn-sm ${isBusy ? 'is-busy' : ''}" data-winservice-action="${action}" data-winservice-name="${esc(svc.name)}" ${anyBusy || disabled ? 'disabled' : ''}>${isBusy ? spinnerHTML('处理中…') : esc(label)}</button>`;
  };
  const startDisabled = running || svc.startMode === 'Disabled' || !['Stopped', 'Paused'].includes(svc.state) && !running;
  const stopDisabled = !running || !svc.acceptStop;
  const modeValue = winStartModeValue(svc);
  const setModeBusy = anyBusy;
  return `<div class="overlay-layer drawer-layer win-sheet-layer">
    <button type="button" class="overlay-backdrop" data-ui="close-win-service" aria-label="关闭 Windows 服务详情遮罩" tabindex="-1"></button>
    <aside class="drawer win-sheet card" role="dialog" aria-modal="true" aria-labelledby="win-sheet-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-group">
          <span class="icon-tile icon-tile--sky">${icon('server', 26)}</span>
          <div>
            <p class="eyebrow">WINDOWS SERVICE · 服务管理</p>
            <h2 id="win-sheet-title">${esc(svc.displayName || svc.name)}</h2>
          </div>
        </div>
        <button type="button" class="icon-btn" data-ui="close-win-service" aria-label="关闭服务详情">${icon('close', 20)}</button>
      </header>
      <div class="drawer-body">
        <div class="drawer-status">
          <div class="drawer-status-copy">${statusPill(running ? 'ok' : 'idle', winStateLabel(svc.state))}<p>${esc(svc.critical ? '受系统保护的服务' : '普通 Windows 服务')} · ${esc(winStartLabel(svc))}启动</p></div>
          ${powerSwitchHTML(`win:${svc.name}`, running, `${svc.displayName || svc.name} 开关`, { disabled: anyBusy, small: false })}
        </div>
        <p class="drawer-description">${esc(svc.description || '这个服务没有提供描述。')}</p>
        ${svc.critical ? `<div class="drawer-note drawer-note--danger">${icon('alertTriangle', 18)}<div><strong>受系统保护</strong><p>${esc(svc.criticalReason || '停止可能影响系统或远程访问。')}。停止、重启或更改启动类型前需要输入服务名确认。</p></div></div>` : ''}
        ${!svc.critical && svc.caution ? `<div class="drawer-note drawer-note--caution">${icon('alertTriangle', 18)}<div><strong>请谨慎操作</strong><p>这项服务关系到安全、音频、网络、虚拟化或输入等系统功能。停止、重启或修改启动类型前请确认影响；操作会再次确认。</p></div></div>` : ''}
        <div class="win-detail-grid">
          <div><span>服务名</span><code>${esc(svc.name)}</code></div>
          <div><span>当前状态</span><strong>${esc(winStateLabel(svc.state))}</strong></div>
          <div><span>启动类型</span><strong>${esc(winStartLabel(svc))}</strong></div>
          <div><span>登录身份</span><code>${esc(svc.startName || '—')}</code></div>
          ${svc.processId ? `<div><span>进程 PID</span><strong>${svc.processId}</strong></div>` : ''}
        </div>
        <section class="win-sheet-section">
          <h3>立即操作</h3>
          <div class="service-actions">
            ${btn('start', '启动', 'primary', startDisabled)}
            ${btn('restart', '重启', 'ghost', !running)}
            ${btn('stop', '停止', 'ghost danger-text', stopDisabled)}
          </div>
          <p class="settings-footnote">${icon('info', 14)} 已禁用启动的服务需要先把下方启动类型改为“自动”或“手动”才能启动。停止受保护服务前会要求输入服务名确认。</p>
        </section>
        <section class="win-sheet-section">
          <h3>启动设置</h3>
          <form id="win-startmode-form" class="win-startmode-form" data-win-name="${esc(svc.name)}" novalidate>
            <label class="field" for="win-startmode-select"><span class="field-label">Windows 启动类型</span>
              <select id="win-startmode-select" class="select-input" ${setModeBusy ? 'disabled' : ''}>
                <option value="auto" ${modeValue === 'auto' ? 'selected' : ''}>自动 · 登录系统时启动</option>
                <option value="delayed" ${modeValue === 'delayed' ? 'selected' : ''}>自动（延迟启动）· 登录后稍后启动</option>
                <option value="manual" ${modeValue === 'manual' ? 'selected' : ''}>手动 · 只有被显式启动时才运行</option>
                <option value="disabled" ${modeValue === 'disabled' ? 'selected' : ''}>禁用 · 禁止启动（也禁止手动启动）</option>
              </select>
            </label>
            <button type="submit" class="btn btn-primary btn-sm" ${setModeBusy ? 'disabled' : ''}>${icon('save', 14)} 应用启动类型</button>
          </form>
          <p class="settings-footnote">${icon('info', 14)} 修改启动类型不会立刻改变正在运行的状态；禁用后服务会保持运行直到你停止它或重启电脑。</p>
        </section>
      </div>
      <footer class="drawer-foot">
        <span class="drawer-foot-note">服务名：<code>${esc(svc.name)}</code></span>
        <button type="button" class="btn btn-ghost btn-sm" data-ui="close-win-service">关闭</button>
      </footer>
    </aside>
  </div>`;
}

function openWinService(name) {
  if (!state.ui.winServices?.some((svc) => svc.name === name)) return;
  if (!state.ui.winServiceName && !state.ui.drawerToolId && !state.ui.toolSettingsId && !state.ui.scheduleName && !state.ui.paletteOpen && !state.ui.confirm) state.ui.lastFocus = document.activeElement;
  state.ui.winServiceName = name;
  state.ui.drawerToolId = null;
  state.ui.toolSettingsId = null;
  state.ui.scheduleName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  renderOverlays();
}

function closeWinService() {
  state.ui.winServiceName = null;
  renderOverlays();
  restoreLastFocus();
}

function requestWindowsServiceAction(svc, action, startMode = '') {
  if (!svc || state.ui.winBusy) return;
  const label = svc.displayName || svc.name;
  const titleMap = { start: '启动 Windows 服务', stop: '停止 Windows 服务', restart: '重启 Windows 服务', setstartmode: '更改启动类型' };
  if (action === 'start') {
    if (svc.startMode === 'Disabled') {
      toast('该服务当前为禁用状态，请先在“管理”里把启动类型改为自动或手动。', 'error', 5200);
      return;
    }
    executeWindowsServiceAction({ name: svc.name, action: 'start' });
    return;
  }
  let message = '';
  if (action === 'stop') message = `停止“${label}”会让该服务及其依赖功能立即不可用。${svc.critical ? '它属于受系统保护的服务，请确认你了解影响。' : ''}`;
  else if (action === 'restart') message = `重启“${label}”会中断它当前的会话与连接，几秒后尝试自动恢复。${svc.critical ? '它属于受系统保护的服务，请确认你了解影响。' : ''}`;
  else if (action === 'setstartmode') {
    const oldLabel = winStartLabel(svc);
    const newLabel = WIN_MODE_LABELS[startMode] || startMode;
    message = `把“${label}”的启动类型从“${oldLabel}”改为“${newLabel}”？${startMode === 'disabled' ? '禁用后该服务将无法启动，直到改回自动或手动。' : ''}${svc.critical ? '它属于受系统保护的服务，请确认你了解影响。' : ''}`;
  }
  const payload = { name: svc.name, action };
  if (action === 'setstartmode') payload.startMode = startMode;
  openConfirm({
    kind: 'windows',
    payload,
    title: titleMap[action] || '确认操作',
    message,
    confirmLabel: action === 'stop' ? '确认停止' : action === 'restart' ? '确认重启' : '确认更改',
    tone: 'danger',
    requireText: svc.critical ? svc.name : null,
  });
}

function handleWinStartModeSubmit(form) {
  if (state.ui.winBusy) return;
  const name = form.dataset.winName;
  const svc = state.ui.winServices?.find((item) => item.name === name);
  const select = form.querySelector('#win-startmode-select');
  if (!svc || !select) return;
  const mode = select.value;
  if (mode === winStartModeValue(svc)) {
    toast('启动类型没有变化。', 'info', 2400);
    return;
  }
  requestWindowsServiceAction(svc, 'setstartmode', mode);
}

async function executeWindowsServiceAction(payload) {
  if (state.ui.winBusy) return null;
  state.ui.winBusy = `${payload.name}:${payload.action}`;
  state.ui.confirm = null;
  renderApp({ preserveScroll: true });
  let result = null;
  let failure = null;
  try {
    result = await api.action('winservice.control', payload);
  } catch (error) {
    failure = error;
  }
  if (failure instanceof AuthError) {
    state.ui.winBusy = null;
    handleSessionLost(failure.message);
    return null;
  }
  try {
    const data = await api.windowsServices(true);
    state.ui.winServices = Array.isArray(data?.services) ? data.services : [];
    state.ui.winServicesLoaded = true;
    state.ui.winServicesAt = Date.now();
    state.ui.winServicesError = '';
  } catch (error) {
    if (error instanceof AuthError) {
      state.ui.winBusy = null;
      handleSessionLost(error.message);
      return null;
    }
    state.ui.winServicesError = error instanceof ApiError ? error.message : '刷新 Windows 服务列表失败';
  }
  state.ui.winBusy = null;
  renderApp({ preserveScroll: true });
  if (result) toast(result.message || 'Windows 服务操作完成。', 'ok', 5000);
  else toast(failure instanceof ApiError ? failure.message : 'Windows 服务操作失败，请稍后再试。', 'error', 7000);
  return result;
}

// ---------------------------------------------------------------- settings

function switchHTML(dataAttr, checked, label, disabled = false) {
  return `<button type="button" class="switch ${checked ? 'is-on' : ''}" role="switch" aria-checked="${checked ? 'true' : 'false'}" aria-label="${esc(label)}" ${dataAttr} ${disabled ? 'disabled' : ''}><span class="switch-thumb" aria-hidden="true"></span></button>`;
}

function preferenceButtonHTML(pref, value, label, extraClass = '') {
  const active = state.data.preferences[pref] === value;
  return `<button type="button" class="choice-btn ${extraClass} ${active ? 'is-active' : ''}" data-pref="${esc(pref)}" data-pref-value="${esc(value)}" aria-pressed="${active ? 'true' : 'false'}"><span>${esc(label)}</span>${active ? icon('check', 14) : ''}</button>`;
}

function appearanceSectionHTML() {
  const prefs = state.data.preferences;
  const refreshOptions = [0, 15, 30, 60, 120];
  return `<section class="settings-card card" id="settings-appearance">
    <div class="settings-card-head">
      ${iconTile('sliders', 'amber', 22)}
      <div><h2>外观与称呼</h2><p>这些偏好保存在导航站里，每次打开都会按你的习惯呈现。</p></div>
    </div>
    <div class="setting-row">
      <div class="setting-copy">
        <label class="setting-label" for="display-name">怎么称呼你</label>
        <p>显示在左侧栏，最多 20 个字符。</p>
      </div>
      <div class="name-edit">
        <input id="display-name" class="text-input" type="text" maxlength="20" autocomplete="off" spellcheck="false" value="${esc(prefs.displayName)}">
        <button type="button" class="btn btn-ghost btn-sm" data-ui="save-name">保存</button>
      </div>
    </div>
    <div class="setting-divider"></div>
    <div class="setting-block">
      <div class="setting-copy"><span class="setting-label">主题</span><p>“跟随系统”会随 Windows 的深浅色自动切换。</p></div>
      <div class="theme-grid">
        ${THEME_OPTIONS.map((option) => {
          const active = prefs.theme === option.value;
          return `<button type="button" class="theme-choice ${active ? 'is-active' : ''}" data-pref="theme" data-pref-value="${option.value}" aria-pressed="${active ? 'true' : 'false'}">
            <span class="theme-choice-copy"><strong>${icon(option.icon, 15)} ${esc(option.label)}</strong><small>${esc(option.hint)}</small></span>
            ${active ? `<span class="choice-check">${icon('check', 13)}</span>` : ''}
          </button>`;
        }).join('')}
      </div>
    </div>
    <div class="setting-row setting-row--last">
      <div class="setting-copy">
        <label class="setting-label" for="refresh-seconds">状态自动刷新</label>
        <p>多久更新一次工具与服务状态；“关闭”表示仅在手动刷新时读取。</p>
      </div>
      <select id="refresh-seconds" class="select-input" data-pref-select="refreshSeconds" aria-label="状态自动刷新间隔">
        ${refreshOptions.map((sec) => `<option value="${sec}" ${Number(prefs.refreshSeconds) === sec ? 'selected' : ''}>${sec === 0 ? '关闭（仅手动刷新）' : sec === 120 ? '每 2 分钟' : `每 ${sec} 秒`}</option>`).join('')}
        ${refreshOptions.includes(Number(prefs.refreshSeconds)) ? '' : `<option value="${Number(prefs.refreshSeconds)}" selected>每 ${Number(prefs.refreshSeconds)} 秒</option>`}
      </select>
    </div>
  </section>`;
}

function lockbrightFormHTML() {
  const lock = state.data.lockbright || {};
  const cfg = lock.config || {};
  const running = Boolean(lock.running);
  const busy = state.ui.busyAction === 'lockbright.save';
  const disabled = Boolean(state.ui.busyAction);
  return `<section class="settings-card card" id="settings-lockbright">
    <div class="settings-card-head">
      ${iconTile('sun', 'sky', 22)}
      <div><h2>LockBright 智能调光</h2><p>夜间锁屏后，房间关灯就把内置屏调暗；早晨再按时恢复亮度。</p></div>
      <span class="settings-head-status">${statusPill(running ? 'ok' : 'warn', running ? '守护中' : '未运行')}</span>
    </div>
    <form id="lockbright-form" class="settings-form" novalidate>
      <fieldset class="form-section" ${disabled ? 'disabled' : ''}>
        <legend>${icon('clock', 15)} 时间与亮度</legend>
        <div class="form-grid">
          <label class="field" for="lb-night-start">
            <span class="field-label">夜间开始</span>
            <input class="text-input" id="lb-night-start" name="night_start" type="text" inputmode="numeric" maxlength="5" placeholder="HH:MM" autocomplete="off" spellcheck="false" value="${esc(cfg.night_start || '20:00')}" required>
            <small>通常设为入睡前后的时间，可以跨过零点。</small>
          </label>
          <label class="field" for="lb-morning-time">
            <span class="field-label">早晨时间</span>
            <input class="text-input" id="lb-morning-time" name="morning_time" type="text" inputmode="numeric" maxlength="5" placeholder="HH:MM" autocomplete="off" spellcheck="false" value="${esc(cfg.morning_time || '07:30')}" required>
            <small>到点把亮度拉满，同时也标志夜间时段结束。</small>
          </label>
          <label class="field" for="lb-morning-brightness">
            <span class="field-label">早晨目标亮度</span>
            <span class="input-unit"><input class="text-input" id="lb-morning-brightness" name="morning_brightness" type="number" min="0" max="100" step="1" inputmode="numeric" value="${esc(cfg.morning_brightness ?? 100)}" required><span>%</span></span>
            <small>每天早晨要恢复到的最亮值，0–100。</small>
          </label>
          <label class="field" for="lb-dim-brightness">
            <span class="field-label">调暗目标亮度</span>
            <span class="input-unit"><input class="text-input" id="lb-dim-brightness" name="dim_brightness" type="number" min="0" max="100" step="1" inputmode="numeric" value="${esc(cfg.dim_brightness ?? 0)}" required><span>%</span></span>
            <small>夜间关灯且锁屏时降到这个亮度，0 表示最暗。</small>
          </label>
          <label class="field" for="lb-check-interval">
            <span class="field-label">检查间隔</span>
            <span class="input-unit"><input class="text-input" id="lb-check-interval" name="check_interval_seconds" type="number" min="15" max="3600" step="1" inputmode="numeric" value="${esc(cfg.check_interval_seconds ?? 60)}" required><span>秒</span></span>
            <small>守护多久醒来看一次，15 秒到 1 小时；默认 60 秒。</small>
          </label>
        </div>
      </fieldset>
      <fieldset class="form-section" ${disabled ? 'disabled' : ''}>
        <legend>${icon('sliders', 15)} 行为开关</legend>
        <div class="toggle-list">
          <div class="toggle-row">
            <div><strong>解锁时恢复亮度</strong><p>回到电脑前、锁屏解除后，把亮度恢复到调暗之前的值。</p></div>
            ${switchHTML('data-form-toggle="restore_on_unlock"', cfg.restore_on_unlock !== false, '解锁时恢复亮度', disabled)}
          </div>
          <div class="toggle-row">
            <div><strong>把远程会话视为锁屏</strong><p>用 RDP 远程登录时，物理屏相当于处于锁屏状态；开启后也会按夜间规则测光与调暗。</p></div>
            ${switchHTML('data-form-toggle="treat_remote_as_locked"', cfg.treat_remote_as_locked !== false, '把远程会话视为锁屏', disabled)}
          </div>
        </div>
      </fieldset>
      <div class="form-actions">
        <p class="form-note">${icon('shield', 15)} 保存时会先备份旧配置，再重启 LockBright 守护使规则立即生效。仅控制笔记本内置屏。</p>
        <button type="submit" class="btn btn-primary" ${disabled ? 'disabled' : ''}>${busy ? spinnerHTML('正在保存并应用…') : `${icon('save', 16)} 保存并应用`}</button>
      </div>
    </form>
  </section>`;
}

function autostartSectionHTML() {
  const groups = state.data.autostart || [];
  return `<section class="settings-card card" id="settings-autostart">
    <div class="settings-card-head">
      ${iconTile('power', 'mint', 22)}
      <div><h2>开机自启</h2><p>选择哪些桌面服务在登录后自动开始值守；每个分组同时管理主任务与看门狗。</p></div>
    </div>
    <div class="autostart-list">
      ${groups
        .map((group) => {
          const busy = Boolean(state.ui.busyAction);
          return `<div class="autostart-row">
            <span class="autostart-mark">${icon(group.id === 'lockbright' ? 'sun' : 'clock', 18)}</span>
            <div class="autostart-copy"><strong>${esc(group.label)}</strong><p>${esc(group.description)}</p><small>${group.tasks.map((name) => `<code>${esc(name)}</code>`).join(' ')}</small></div>
            <div class="autostart-switch">${statusPill(group.enabled ? 'ok' : 'idle', group.enabled ? '已开启' : '已关闭')}${switchHTML(`data-autostart-group="${esc(group.id)}"`, Boolean(group.enabled), `${group.label} 开机自启`, busy || !group.available)}</div>
          </div>`;
        })
        .join('')}
    </div>
    <p class="settings-footnote">${icon('info', 15)} 关闭自启不会立刻停止正在运行的服务，只是下次登录时不再自动拉起；看门狗任务会一起关闭。DSH、微信桥接等核心服务保持常驻，不在导航站里停用。</p>
  </section>`;
}

function securitySettingsHTML() {
  const links = state.data.access?.links || [];
  return `<section class="settings-card card" id="settings-access">
    <div class="settings-card-head">
      ${iconTile('shield', 'green', 22)}
      <div><h2>访问与安全</h2><p>导航站能查看和调整本机服务，因此只对持有口令的人开放。</p></div>
    </div>
    <div class="security-banner">
      <span class="security-banner-icon">${icon('lock', 20)}</span>
      <div><strong>访问口令与登录状态</strong><p>口令只保存在这台电脑的 <code>portal/data/access-key.txt</code>。登录成功后，此浏览器会保持登录 180 天；口令轮换后，旧会话自动失效。</p></div>
    </div>
    <div class="security-links">
      ${links
        .map(
          (link) => `<div class="security-link-row">
            <div><strong>${esc(link.label)}</strong><code>${esc(link.url)}</code></div>
            <button type="button" class="icon-btn soft" data-copy="${esc(link.url)}" aria-label="复制${esc(link.label)}地址" title="复制地址">${icon('copy', 16)}</button>
          </div>`,
        )
        .join('')}
    </div>
    <p class="settings-footnote">${icon('info', 15)} 手机首次访问时，在登录页输入口令即可。桌面快捷方式已内嵌口令，适合这台电脑本人使用；请勿把带口令的链接转发给他人。</p>
    <div class="settings-inline-action">
      <div><strong>退出当前浏览器</strong><p>在共用电脑上用完时，退出登录并清除这里的会话 Cookie。</p></div>
      <button type="button" class="btn btn-ghost btn-sm" data-ui="logout">${icon('logout', 16)} 退出登录</button>
    </div>
  </section>`;
}

function aboutSettingsHTML() {
  return `<section class="settings-card card settings-about" id="settings-about">
    <div class="about-brand">
      <span class="brand-mark brand-mark--large">${brandMark(34)}</span>
      <div><h2>${esc(state.brand.name)} <span>${esc(state.brand.nameEn)}</span></h2><p>${esc(state.brand.tagline)} · 版本 ${esc(state.brand.version)}</p></div>
    </div>
    <p class="about-copy">这里是你的个人工具箱与系统设置入口。导航站只使用本机 Node.js 与浏览器原生能力，不加载外部字体或 CDN，不向第三方发送遥测。所有状态读自真实的进程、接口和 Windows 计划任务。</p>
    <div class="about-facts">
      <span>${icon('shield', 15)} 口令会话 + CSRF 防护</span>
      <span>${icon('server', 15)} 独立服务，不依赖 DSH 进程</span>
      <span>${icon('save', 15)} 操作与偏好只保存在本机</span>
    </div>
    <div class="shortcut-row"><span>快捷操作</span><kbd>Ctrl</kbd> + <kbd>K</kbd> 打开命令面板<span class="dot-sep">·</span><kbd>Esc</kbd> 关闭弹层</div>
  </section>`;
}

function settingsNavHTML() {
  const items = [
    ['appearance', 'sliders', '外观与称呼'],
    ['lockbright', 'sun', '智能调光'],
    ['access', 'shield', '访问与安全'],
    ['about', 'info', '关于渡口'],
  ];
  const activeId = items.some(([id]) => id === state.settingsFocus) ? state.settingsFocus : 'appearance';
  return `<aside class="settings-nav card" aria-label="设置分组">
    <p class="nav-section-label">设置</p>
    ${items
      .map(
        ([id, iconName, label]) => `<button type="button" class="settings-nav-item ${activeId === id ? 'is-active' : ''}" data-settings-jump="${id}">
          <span class="nav-icon">${icon(iconName, 18)}</span><span>${esc(label)}</span>${activeId === id ? `<span class="settings-nav-dot" aria-hidden="true"></span>` : ''}
        </button>`,
      )
      .join('')}
    <div class="settings-nav-tip"><span>${icon('bolt', 16)}</span><p>每个工具的开关、设置与固定都在“全部工具”卡片的开关和齿轮里；状态刷新间隔在“外观与称呼”中调整。</p></div>
  </aside>`;
}

function renderSettingsPage() {
  return `
    ${pageHeadHTML({
      title: '偏好设置',
      lede: '常用选项与桌面守护规则。',
    })}
    <div class="settings-layout">
      ${settingsNavHTML()}
      <div class="settings-content">
        ${appearanceSectionHTML()}
        ${lockbrightFormHTML()}
        ${securitySettingsHTML()}
        ${aboutSettingsHTML()}
      </div>
    </div>
  `;
}

function scrollToSettingsBlock(id, behavior = 'smooth') {
  if (!['appearance', 'lockbright', 'access', 'about'].includes(id)) return;
  state.settingsFocus = id;
  document.querySelectorAll('.settings-nav-item').forEach((btn) => {
    const active = btn.dataset.settingsJump === id;
    btn.classList.toggle('is-active', active);
    btn.querySelector('.settings-nav-dot')?.remove();
  });
  const activeBtn = document.querySelector(`.settings-nav-item[data-settings-jump="${id}"]`);
  if (activeBtn && !activeBtn.querySelector('.settings-nav-dot')) {
    const dot = document.createElement('span');
    dot.className = 'settings-nav-dot';
    dot.setAttribute('aria-hidden', 'true');
    activeBtn.append(dot);
  }
  const target = document.getElementById(`settings-${id}`);
  if (target) target.scrollIntoView({ behavior: behavior === 'auto' || reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  if (location.hash.startsWith('#/settings') && location.hash !== `#/settings/${id}`) {
    history.replaceState(null, '', `${location.pathname}${location.search}#/settings/${id}`);
  }
}

// ---------------------------------------------------------------- overlays

function entryButtonHTML(entry) {
  if (entry.kind === 'route' || entry.route) {
    return `<button type="button" class="btn btn-ghost btn-sm" data-nav-hash="${esc(entry.route)}">打开 ${icon('arrowRight', 15)}</button>`;
  }
  return `<button type="button" class="btn btn-ghost btn-sm" data-open-url="${esc(entry.url)}">打开 ${icon('arrowUpRight', 15)}</button>`;
}

function entryHTML(entry) {
  return `<div class="entry-row">
    <div class="entry-copy">
      <div class="entry-title"><strong>${esc(entry.label)}</strong>${entry.recommended ? '<span class="entry-badge">推荐</span>' : ''}</div>
      <span class="entry-endpoint">${esc(entry.displayUrl || endpointDisplay(entry.url || entry.route || ''))}</span>
      <p>${esc(entry.note || '')}</p>
    </div>
    ${entryButtonHTML(entry)}
  </div>`;
}

function drawerHTML(tool) {
  return `<div class="overlay-layer drawer-layer">
    <button type="button" class="overlay-backdrop" data-ui="close-drawer" aria-label="关闭详情遮罩" tabindex="-1"></button>
    <aside class="drawer card tone-${esc(tool.tone)}" role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-group">
          ${iconTile(tool.icon, tool.tone, 27)}
          <div>
            <p class="eyebrow">${esc(tool.en)} · ${esc(CATEGORY_NAMES[tool.category] || '')}</p>
            <h2 id="drawer-title">${esc(tool.name)}</h2>
          </div>
        </div>
        <button type="button" class="icon-btn" data-ui="close-drawer" aria-label="关闭详情">${icon('close', 20)}</button>
      </header>
      <div class="drawer-body">
        <div class="drawer-status">
          <div class="drawer-status-copy">${statusPill(tool.runtime.tone, tool.runtime.label)}<p>${esc(tool.runtime.detail)}</p></div>
          ${primaryButtonHTML(tool, { className: 'btn btn-primary btn-sm' })}
        </div>
        <p class="drawer-description">${esc(tool.longDescription)}</p>
        <section class="drawer-section">
          <h3>它能做什么</h3>
          <ul class="capability-list">
            ${(tool.capabilities || [])
              .map((item) => `<li><span class="capability-check">${icon('check', 13)}</span><span>${esc(item)}</span></li>`)
              .join('')}
          </ul>
        </section>
        ${(tool.entries || []).length
          ? `<section class="drawer-section"><h3>入口</h3><div class="entry-list">${tool.entries.map(entryHTML).join('')}</div></section>`
          : ''}
        <div class="drawer-tags">${(tool.tags || []).map((tag) => `<span>${esc(tag)}</span>`).join('')}</div>
        <div class="drawer-note">${icon('info', 18)}<div><strong>使用提示</strong><p>${esc(tool.note)}</p></div></div>
      </div>
      <footer class="drawer-foot">
        <div class="drawer-foot-left">
          ${powerSwitchHTML(tool.id, Boolean(tool.power?.on), `${tool.name} 开关`, { disabled: Boolean(state.ui.busyAction) })}
          <span class="drawer-power-label">${tool.power?.on ? '已开启' : '已关闭'}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-tool-settings="${esc(tool.id)}">${icon('settings', 15)} 设置</button>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-ui="close-drawer">关闭</button>
      </footer>
    </aside>
  </div>`;
}

function toolSettingsFieldsHTML(tool) {
  const s = tool.settings || {};
  if (tool.id === 'dsh') {
    const available = new Set((tool.entries || []).map((entry) => entry.via));
    const options = [
      ['http', '局域网 HTTP', '本机与同一 Wi-Fi 下最直接'],
      ['lanhttps', '局域网 HTTPS', '需要信任本机 DSH 的 CA；语音等功能可用'],
      ['tailscale', 'Tailscale HTTPS', '仅 tailnet 内设备；自动证书'],
    ];
    return `<label class="field" for="ts-dsh-entry"><span class="field-label">默认入口</span>
      <select class="select-input" id="ts-dsh-entry" name="entryPreference">
        ${options.map(([value, label, hint]) => { const has = available.has(value) || s.entryPreference === value; return `<option value="${value}" ${s.entryPreference === value ? 'selected' : ''} ${has ? '' : 'disabled'}>${esc(label)}${has ? '' : '（当前未找到入口）'} · ${esc(hint)}</option>`; }).join('')}
      </select>
      <small>决定“打开工作台”默认用哪个地址；全部入口仍在工具详情里可选。</small>
    </label>`;
  }
  if (tool.id === 'clock') {
    return `<label class="field" for="ts-clock-minutes"><span class="field-label">临时亮度默认时长（分钟）</span>
      <span class="input-unit"><input class="text-input" id="ts-clock-minutes" name="overrideMinutes" type="number" min="15" max="480" step="15" inputmode="numeric" value="${esc(s.overrideMinutes ?? 120)}" required><span>分钟</span></span>
      <small>总览卡片与命令面板里点击亮度档位时使用；15–480 分钟。</small>
    </label>`;
  }
  if (tool.id === 'sleep') {
    return `<div class="toggle-row">
      <div><strong>随导航站自动启动</strong><p>开启后，下次导航站服务启动时会自动拉起眠声本机服务；关闭它不会停止当前正在运行的服务。</p></div>
      ${switchHTML('data-form-toggle="autoStartWithPortal"', Boolean(s.autoStartWithPortal), '随导航站自动启动')}
    </div>`;
  }
  if (tool.id === 'spectrum') {
    return `<label class="field" for="ts-spectrum-source"><span class="field-label">默认音源</span>
      <select class="select-input" id="ts-spectrum-source" name="defaultSource">
        <option value="mic" ${s.defaultSource === 'mic' ? 'selected' : ''}>麦克风 · 实时采集房间声音</option>
        <option value="demo" ${s.defaultSource === 'demo' ? 'selected' : ''}>演示信号 · 不需要麦克风权限</option>
        <option value="system" ${s.defaultSource === 'system' ? 'selected' : ''}>系统音频 · 由浏览器询问分享来源</option>
      </select>
      <small>决定点击“打开频谱仪”时预选的音源；打开后仍可在页面内切换。</small>
    </label>`;
  }
  if (tool.id === 'dexcast') {
    return `<div class="form-grid form-grid--single">
      <label class="field" for="ts-dex-idle"><span class="field-label">空闲自动收起（秒）</span>
        <span class="input-unit"><input class="text-input" id="ts-dex-idle" name="idleTeardownSec" type="number" min="30" max="3600" step="1" inputmode="numeric" value="${esc(s.idleTeardownSec ?? 90)}" required><span>秒</span></span>
        <small>Mate X2 关闭 App 后等待多久收起 DeX，30–3600 秒。</small>
      </label>
      <label class="field" for="ts-dex-warm"><span class="field-label">唤醒超时（秒）</span>
        <span class="input-unit"><input class="text-input" id="ts-dex-warm" name="warmTimeoutSec" type="number" min="30" max="600" step="1" inputmode="numeric" value="${esc(s.warmTimeoutSec ?? 150)}" required><span>秒</span></span>
        <small>等待手机与无线显示接收端就绪的最长时间，30–600 秒。</small>
      </label>
    </div>`;
  }
  if (tool.id === 'wechat') {
    return `<label class="field" for="ts-wechat-chars"><span class="field-label">单条消息分片上限（字）</span>
      <span class="input-unit"><input class="text-input" id="ts-wechat-chars" name="maxChars" type="number" min="100" max="2000" step="10" inputmode="numeric" value="${esc(s.maxChars ?? 300)}" required><span>字</span></span>
      <small>写入微信桥接的 WECHAT_MAX_CHARS；100–2000。若桥接正在运行，保存会重启它以立即生效。</small>
    </label>`;
  }
  if (tool.id === 'ups') {
    return `<label class="field" for="ts-ups-low"><span class="field-label">低电量通知阈值（%）</span>
      <span class="input-unit"><input class="text-input" id="ts-ups-low" name="lowBatteryPercent" type="number" min="10" max="90" step="1" inputmode="numeric" value="${esc(s.lowBatteryPercent ?? 30)}" required><span>%</span></span>
      <small>UPS 放电时，剩余电量低于此值会发送一次“UPS 电量低”米家通知；10–90。保存时若守护正在运行会自动重启它。</small>
    </label>`;
  }
  if (tool.id === 'lingxi') {
    const autostart = s.autostartRegistered
      ? (s.autostartEnabled ? '已启用（DSH-Lingxi）' : '已停用（DSH-Lingxi 已注册）')
      : '未安装（没有找到 DSH-Lingxi 计划任务）';
    return `<div class="settings-readonly"><strong>${esc(tool.runtime.label)}</strong><p>${esc(tool.runtime.detail || '')}</p><p>登录自启：${esc(autostart)}。总开关会启用或停用 DSH-Lingxi 并启动或退出灵犀；“启动灵犀 / 唤出灵犀”按钮只负责启动与重新浮现。${s.autostartRegistered ? '' : '可运行 lingxi\\scripts\\install.ps1 注册计划任务。'}</p></div>`;
  }
  return `<div class="settings-readonly"><strong>${esc(tool.runtime.label)}</strong><p>${esc(tool.runtime.detail || '自动更新没有额外可保存选项。')}</p><p>使用上方的总开关同时启用或停用应用更新与 DSH 更新；关闭不会执行或回滚任何升级。</p></div>`;
}

const TOOL_SETTINGS_NOTES = {
  dsh: '切换默认入口后，下次点击“打开工作台”直接生效。',
  clock: '绿色时间外的临时覆盖时长由这里决定；不影响原生设置页里的外观与时间表。',
  sleep: '这个选项只决定下次导航站启动时是否自动开启眠声本机服务。',
  spectrum: '默认音源只影响打开时的预选，不会改变页面内的当前选择。',
  dexcast: '保存时如果守门服务正在运行，会自动重启它；进行中的投送会短暂中断，手机可重新连接。',
  wechat: '保存时如果桥接正在运行，会自动重启它；正在进行中的微信会话会短暂中断。',
  ups: '低电量阈值写入 mijia\\ups\\config.json；保存时若 UPS 守护正在运行会自动重启它以立即生效。',
  updates: '总开关同时控制每周的 winget 应用更新和 DSH 更新；DSH 更新前会先编译与冒烟测试，失败会回滚。',
  lingxi: '灵犀没有额外可保存选项；开关管理 DSH-Lingxi 登录自启与进程，启动与唤出使用工具卡按钮。',
};

function toolSettingsHTML(tool) {
  const s = tool.settings || {};
  const busy = Boolean(state.ui.busyAction);
  const saveBusy = state.ui.busyAction === `settings:${tool.id}`;
  const canSave = tool.id !== 'updates' && tool.id !== 'lingxi';
  return `<div class="overlay-layer drawer-layer settings-sheet-layer">
    <button type="button" class="overlay-backdrop" data-ui="close-tool-settings" aria-label="关闭工具设置遮罩" tabindex="-1"></button>
    <aside class="drawer settings-drawer card tone-${esc(tool.tone)}" role="dialog" aria-modal="true" aria-labelledby="tool-settings-title" tabindex="-1">
      <header class="drawer-head">
        <div class="drawer-title-group">
          ${iconTile(tool.icon, tool.tone, 27)}
          <div>
            <p class="eyebrow">TOOL SETTINGS · 工具设置</p>
            <h2 id="tool-settings-title">${esc(tool.name)}</h2>
          </div>
        </div>
        <button type="button" class="icon-btn" data-ui="close-tool-settings" aria-label="关闭工具设置">${icon('close', 20)}</button>
      </header>
      <div class="drawer-body">
        <section class="settings-power-row">
          <div>
            <p class="eyebrow">POWER · 总开关</p>
            <strong>${tool.power?.on ? '当前已开启' : '当前已关闭'}</strong>
            <p>${tool.power?.on ? '关闭会停止服务并同时停用对应登录自启与看门狗，直到再次开启。' : '开启会恢复对应的登录自启与看门狗，并尽量立即启动服务。'}</p>
          </div>
          ${powerSwitchHTML(tool.id, Boolean(tool.power?.on), `${tool.name} 开关`, { disabled: busy, small: false })}
        </section>
        <div class="drawer-section settings-state-line">
          ${statusPill(tool.runtime.tone, tool.runtime.label)}
          <p>${esc(tool.runtime.detail || '')}</p>
        </div>
        <form id="tool-settings-form" class="settings-form" data-tool-id="${esc(tool.id)}" novalidate>
          <fieldset class="form-section" ${busy ? 'disabled' : ''}>
            <legend>${icon('sliders', 15)} 工具选项</legend>
            ${toolSettingsFieldsHTML(tool)}
          </fieldset>
          ${canSave ? `<div class="form-actions">
            <p class="form-note">${icon('info', 15)} ${esc(TOOL_SETTINGS_NOTES[tool.id] || '保存后立即写入本机配置。')}</p>
            <button type="submit" class="btn btn-primary btn-sm" ${busy ? 'disabled' : ''}>${saveBusy ? spinnerHTML('正在保存…') : `${icon('save', 15)} 保存设置`}</button>
          </div>` : ''}
        </form>
        <div class="settings-sheet-links">
          <button type="button" class="btn btn-ghost btn-sm pin-action ${tool.pinned ? 'is-pinned' : ''}" data-pin-tool="${esc(tool.id)}">${icon(tool.pinned ? 'star' : 'starOutline', 15)} ${tool.pinned ? '已固定到总览' : '固定到总览'}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-tool-open="${esc(tool.id)}">${icon('info', 15)} 查看说明与入口</button>
        </div>
      </div>
      <footer class="drawer-foot">
        <span class="drawer-foot-note">${icon('shield', 14)} 保存会写入本机并记入最近操作</span>
        <button type="button" class="btn btn-ghost btn-sm" data-ui="close-tool-settings">关闭</button>
      </footer>
    </aside>
  </div>`;
}

function paletteAllCommands() {
  if (!state.data) return [];
  const commands = [];
  for (const tool of state.data.tools) {
    commands.push({
      kind: 'tool-primary',
      toolId: tool.id,
      label: tool.name,
      sub: `${tool.primary?.label || '打开'} · ${tool.runtime?.label || ''}`,
      icon: tool.icon,
      tone: tool.tone,
      keywords: `${tool.en} ${tool.collection} ${tool.description} ${(tool.tags || []).join(' ')} ${tool.runtime?.label || ''} ${tool.primary?.label || ''}`,
    });
  }
  const clock = state.data.clock || {};
  const clockTool = state.data.tools.find((tool) => tool.id === 'clock');
  const overrideMinutes = Number(clockTool?.settings?.overrideMinutes) || 120;
  const overrideLabel = minutesLabel(overrideMinutes);
  if (clock.online) {
    for (const level of [1, 0.6, 0.3, 0.1]) {
      const pct = Math.round(level * 100);
      commands.push({
        kind: 'action',
        action: 'clock.override',
        payload: { level, minutes: overrideMinutes },
        label: `桌面时钟临时调到 ${pct}%`,
        sub: `快速操作 · 亮度覆盖 ${overrideLabel}`,
        icon: 'clock',
        tone: 'coral',
        keywords: `clock deskclock 桌面时钟 亮度 brightness ${pct}%`,
      });
    }
    if (clock.overrideActive) {
      commands.push({
        kind: 'action',
        action: 'clock.clearOverride',
        payload: {},
        label: '桌面时钟恢复自动亮度',
        sub: '快速操作 · 回到时间表',
        icon: 'rotate',
        tone: 'mint',
        keywords: 'clock 桌面时钟 亮度 自动 时间表 恢复',
      });
    }
  }
  const sleepTool = state.data.tools.find((tool) => tool.id === 'sleep');
  if (sleepTool && sleepTool.power?.on === false) {
    commands.push({
      kind: 'action',
      action: 'power.set',
      payload: { target: 'sleep', on: true },
      label: '开启眠声本机服务',
      sub: '按需启动 · 睡眠声音日记',
      icon: 'moon',
      tone: 'indigo',
      keywords: 'sleep miansheng 眠声 启动 服务',
    });
  }
  const pageIcons = { overview: 'overview', tools: 'tools', services: 'services', scheduled: 'calendarClock', windows: 'server', settings: 'settings' };
  for (const page of PAGES) {
    commands.push({
      kind: 'nav',
      page,
      label: `前往${PAGE_TITLES[page]}`,
      sub: '页面导航',
      icon: pageIcons[page],
      tone: 'slate',
      keywords: `${page} ${PAGE_TITLES[page]} 页面 导航`,
    });
  }
  commands.push({
    kind: 'refresh',
    label: '刷新工具与服务状态',
    sub: '系统 · 立即重新读取',
    icon: 'refresh',
    tone: 'slate',
    keywords: 'refresh 刷新 状态 更新',
  });
  return commands;
}

function filteredPaletteCommands() {
  const list = paletteAllCommands();
  const query = state.ui.paletteQuery.trim().toLowerCase();
  if (!query) return list;
  const parts = query.split(/\s+/);
  return list.filter((cmd) => {
    const haystack = `${cmd.label} ${cmd.sub} ${cmd.keywords || ''}`.toLowerCase();
    return parts.every((part) => haystack.includes(part));
  });
}

function paletteResultsHTML() {
  const commands = filteredPaletteCommands();
  if (commands.length === 0) {
    return `<div class="palette-empty">${icon('search', 22)}<p>没有找到“${esc(state.ui.paletteQuery)}”。<br>试试工具名、用途或“亮度”“启动”“设置”。</p></div>`;
  }
  const selected = Math.max(0, Math.min(commands.length - 1, state.ui.paletteIndex));
  state.ui.paletteIndex = selected;
  return commands
    .map((cmd, index) => `<button type="button" id="palette-option-${index}" class="palette-item ${index === selected ? 'is-selected' : ''}" role="option" aria-selected="${index === selected ? 'true' : 'false'}" data-palette-index="${index}">
      <span class="icon-tile icon-tile--compact icon-tile--${esc(cmd.tone)}">${icon(cmd.icon, 17)}</span>
      <span class="palette-item-copy"><strong>${esc(cmd.label)}</strong><small>${esc(cmd.sub)}</small></span>
      ${index === selected ? `<span class="palette-enter">${icon('arrowRight', 15)}</span>` : ''}
    </button>`)
    .join('');
}

function paletteHTML() {
  const commands = filteredPaletteCommands();
  if (commands.length > 0) state.ui.paletteIndex = Math.max(0, Math.min(commands.length - 1, state.ui.paletteIndex));
  else state.ui.paletteIndex = 0;
  return `<div class="overlay-layer palette-layer">
    <button type="button" class="overlay-backdrop palette-backdrop" data-ui="close-palette" aria-label="关闭命令面板" tabindex="-1"></button>
    <section class="palette" role="dialog" aria-modal="true" aria-label="命令面板">
      <div class="palette-input-row">
        ${icon('search', 19)}
        <input id="palette-input" class="palette-input" type="text" placeholder="搜索工具、页面或操作…" autocomplete="off" spellcheck="false" value="${esc(state.ui.paletteQuery)}" aria-label="搜索工具、页面或操作" aria-controls="palette-results" aria-activedescendant="palette-option-${state.ui.paletteIndex}">
        <kbd>Esc</kbd>
      </div>
      <div class="palette-results" id="palette-results" role="listbox" aria-label="命令列表">${paletteResultsHTML()}</div>
      <footer class="palette-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 执行</span>
        <span><kbd>Esc</kbd> 关闭</span>
        <span class="palette-foot-tip">支持工具名、用途和操作词</span>
      </footer>
    </section>
  </div>`;
}

function confirmHTML() {
  const confirm = state.ui.confirm;
  if (!confirm) return '';
  const danger = confirm.tone === 'danger';
  return `<div class="overlay-layer confirm-layer">
    <button type="button" class="overlay-backdrop" data-ui="close-confirm" aria-label="取消操作" tabindex="-1"></button>
    <section class="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
      <span class="confirm-icon ${danger ? 'is-danger' : ''}">${icon(danger ? 'alertTriangle' : 'info', 24)}</span>
      <h3 id="confirm-title">${esc(confirm.title || '请确认')}</h3>
      <p id="confirm-message">${esc(confirm.message || '')}</p>
      ${confirm.requireText ? `<div class="confirm-typed">
        <label for="confirm-typed-input">这是受系统保护的服务。请输入服务名 <code>${esc(confirm.requireText)}</code> 以确认：</label>
        <input id="confirm-typed-input" class="text-input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(confirm.requireText)}">
      </div>` : ''}
      <div class="confirm-actions">
        <button type="button" class="btn btn-ghost confirm-cancel" data-ui="close-confirm">取消</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm-ok ${confirm.requireText ? 'disabled' : ''}>${esc(confirm.confirmLabel || '确定')}</button>
      </div>
    </section>
  </div>`;
}

function renderOverlays() {
  const root = document.getElementById('overlay-root');
  if (!root) return;
  if (state.ui.drawerToolId && !state.data?.tools.some((tool) => tool.id === state.ui.drawerToolId)) state.ui.drawerToolId = null;
  if (state.ui.toolSettingsId && !state.data?.tools.some((tool) => tool.id === state.ui.toolSettingsId)) state.ui.toolSettingsId = null;
  const tool = state.ui.drawerToolId ? state.data.tools.find((item) => item.id === state.ui.drawerToolId) : null;
  const settingsTool = state.ui.toolSettingsId ? state.data.tools.find((item) => item.id === state.ui.toolSettingsId) : null;
  const winSvc = state.ui.winServiceName ? (state.ui.winServices || []).find((item) => item.name === state.ui.winServiceName) : null;
  if (state.ui.winServiceName && !winSvc) state.ui.winServiceName = null;
  const scheduledTask = state.ui.scheduleName ? (state.data?.tasks || []).find((item) => item.name === state.ui.scheduleName) : null;
  if (state.ui.scheduleName && !scheduledTask) state.ui.scheduleName = null;
  const parts = [];
  if (tool) parts.push(drawerHTML(tool));
  if (settingsTool) parts.push(toolSettingsHTML(settingsTool));
  if (winSvc) parts.push(windowServiceSheetHTML(winSvc));
  if (scheduledTask) parts.push(scheduledSheetHTML(scheduledTask));
  if (state.ui.paletteOpen) parts.push(paletteHTML());
  if (state.ui.confirm) parts.push(confirmHTML());
  root.innerHTML = parts.join('');
  document.body.classList.toggle('has-overlay', parts.length > 0);
  const active = document.activeElement;
  if (state.ui.paletteOpen) {
    const input = document.getElementById('palette-input');
    if (input) {
      input.focus();
      if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length);
    }
    root.querySelector('.palette-item.is-selected')?.scrollIntoView({ block: 'nearest' });
  } else if (state.ui.confirm) {
    const dialog = root.querySelector('.confirm-dialog');
    if (dialog && !dialog.contains(active)) {
      const typed = dialog.querySelector('#confirm-typed-input');
      (typed || dialog.querySelector('.confirm-cancel'))?.focus();
    }
  } else if (tool || settingsTool || winSvc || scheduledTask) {
    const drawer = root.querySelector('.drawer');
    if (drawer && !drawer.contains(active)) drawer.focus();
  }
}

function restoreLastFocus() {
  const target = state.ui.lastFocus;
  state.ui.lastFocus = null;
  if (target && target.isConnected && typeof target.focus === 'function') {
    try {
      target.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

function openDrawer(toolId) {
  if (!state.data?.tools.some((tool) => tool.id === toolId)) return;
  if (!state.ui.drawerToolId && !state.ui.toolSettingsId && !state.ui.winServiceName && !state.ui.scheduleName && !state.ui.paletteOpen && !state.ui.confirm) state.ui.lastFocus = document.activeElement;
  state.ui.drawerToolId = toolId;
  state.ui.toolSettingsId = null;
  state.ui.winServiceName = null;
  state.ui.scheduleName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  renderOverlays();
}

function closeDrawer() {
  state.ui.drawerToolId = null;
  renderOverlays();
  restoreLastFocus();
}

function closeToolSettings() {
  state.ui.toolSettingsId = null;
  renderOverlays();
  restoreLastFocus();
}

function openToolSettings(toolId) {
  const tool = state.data?.tools.find((item) => item.id === toolId);
  if (!tool) return;
  if (toolId === 'lockbright') {
    state.ui.drawerToolId = null;
    state.ui.toolSettingsId = null;
    navigate('settings', 'lockbright');
    return;
  }
  if (!state.ui.drawerToolId && !state.ui.toolSettingsId && !state.ui.winServiceName && !state.ui.scheduleName && !state.ui.paletteOpen && !state.ui.confirm) state.ui.lastFocus = document.activeElement;
  state.ui.toolSettingsId = toolId;
  state.ui.drawerToolId = null;
  state.ui.winServiceName = null;
  state.ui.scheduleName = null;
  state.ui.paletteOpen = false;
  state.ui.confirm = null;
  renderOverlays();
}

function openPalette() {
  if (!state.authenticated || !state.data) return;
  state.ui.lastFocus = document.activeElement;
  state.ui.drawerToolId = null;
  state.ui.toolSettingsId = null;
  state.ui.winServiceName = null;
  state.ui.scheduleName = null;
  state.ui.confirm = null;
  state.ui.sidebarOpen = false;
  state.ui.paletteOpen = true;
  state.ui.paletteQuery = '';
  state.ui.paletteIndex = 0;
  renderOverlays();
}

function closePalette() {
  state.ui.paletteOpen = false;
  state.ui.paletteQuery = '';
  state.ui.paletteIndex = 0;
  renderOverlays();
  restoreLastFocus();
}

function refreshPaletteResults() {
  const results = document.getElementById('palette-results');
  if (!results) return;
  results.innerHTML = paletteResultsHTML();
  results.querySelector('.palette-item.is-selected')?.scrollIntoView({ block: 'nearest' });
}

function closeConfirm() {
  const target = state.ui.confirm?.returnFocus;
  state.ui.confirm = null;
  renderOverlays();
  if (target && target.isConnected && typeof target.focus === 'function') {
    try {
      target.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
}

function openConfirm(confirm) {
  state.ui.confirm = { ...confirm, returnFocus: document.activeElement };
  renderOverlays();
}

function closeSidebar() {
  state.ui.sidebarOpen = false;
  document.querySelector('.app-shell')?.classList.remove('is-nav-open');
}

// ------------------------------------------------------------------ actions

function openExternal(url) {
  if (!url) return;
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } catch {
    toast('无法打开新页面，请检查浏览器是否拦截了弹出窗口。', 'error');
  }
}

async function copyText(text) {
  const value = String(text || '');
  if (!value) return;
  let copied = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.top = '0';
      document.body.appendChild(area);
      area.select();
      copied = document.execCommand('copy');
      area.remove();
    } catch {
      copied = false;
    }
  }
  toast(copied ? '已复制到剪贴板。' : '复制没有成功，请手动选择文本复制。', copied ? 'ok' : 'error', 2400);
}

const ACTION_CONFIRM_META = {
  'clock.restart': { title: '重启桌面时钟', confirmLabel: '确认重启', tone: 'danger' },
  'sleep.stop': { title: '停止眠声服务', confirmLabel: '停止服务', tone: 'danger' },
};

function runActionPayloadFromButton(btn) {
  if (btn.dataset.level !== undefined) {
    return { level: Number(btn.dataset.level), minutes: Number(btn.dataset.minutes || 120) };
  }
  if (btn.dataset.payload) {
    try {
      return JSON.parse(btn.dataset.payload);
    } catch {
      return {};
    }
  }
  return {};
}

function handleRunActionClick(btn) {
  const actionId = btn.dataset.runAction;
  if (!actionId || state.ui.busyAction) return;
  const payload = runActionPayloadFromButton(btn);
  if (btn.dataset.confirm) {
    const meta = ACTION_CONFIRM_META[actionId] || { title: '请确认', confirmLabel: '确定', tone: 'danger' };
    openConfirm({ action: actionId, payload, title: meta.title, message: btn.dataset.confirm, confirmLabel: meta.confirmLabel, tone: meta.tone });
    return;
  }
  runAction(actionId, payload);
}

// After "Run now" on a scheduled task, fetch the finished result a few times
// instead of turning on continuous polling for the whole scheduled page. The
// page stays quiet until the user acts, but sees a short run finish by itself.
function schedulePostRunRefresh(name, attempt = 0) {
  const previous = runRefreshTimers.get(name);
  if (previous) clearTimeout(previous);
  const timer = setTimeout(async () => {
    runRefreshTimers.delete(name);
    if (!state.authenticated || state.page !== 'scheduled' || state.refreshInFlight || state.ui.busyAction) return;
    const before = state.data?.tasks?.find((task) => task.name === name);
    if (!before || before.statusKind !== 'running') return;
    try {
      const data = await api.dashboard();
      if (state.page !== 'scheduled' || state.ui.busyAction) return;
      acceptDashboard(data);
      state.lastRefresh = Date.now();
      renderApp({ preserveScroll: true });
    } catch (error) {
      if (error instanceof AuthError) handleSessionLost(error.message);
      return;
    }
    const after = state.data?.tasks?.find((task) => task.name === name);
    if (after?.statusKind === 'running' && attempt < 5) schedulePostRunRefresh(name, attempt + 1);
  }, attempt === 0 ? 2500 : 4500);
  runRefreshTimers.set(name, timer);
}

async function runAction(actionId, payload = {}, { busyKey = null } = {}) {
  if (state.ui.busyAction) return null;
  state.ui.busyAction = busyKey || actionId;
  state.ui.confirm = null;
  renderApp({ preserveScroll: true });
  let result = null;
  let failure = null;
  try {
    result = await api.action(actionId, payload);
  } catch (error) {
    failure = error;
  }
  if (failure instanceof AuthError) {
    state.ui.busyAction = null;
    handleSessionLost(failure.message);
    return null;
  }
  state.ui.busyAction = null;
  try {
    const data = await api.dashboard();
    acceptDashboard(data);
    state.lastRefresh = Date.now();
  } catch (error) {
    if (error instanceof AuthError) {
      handleSessionLost(error.message);
      return null;
    }
    // Keep the previous snapshot if refreshing fails; the action toast still reports its own result.
  }
  renderApp({ preserveScroll: true });
  if (result && actionId === 'schedule.set' && payload?.action === 'run') schedulePostRunRefresh(payload.name);
  if (result) toast(result.message || '操作完成。', 'ok', 4800);
  else toast(failure instanceof ApiError ? failure.message : '操作失败，请稍后再试。', 'error', 6500);
  return result;
}

function executeToolPrimary(toolId) {
  const tool = state.data?.tools.find((item) => item.id === toolId);
  if (!tool?.primary) return;
  if (state.ui.busyAction && tool.primary.kind === 'action') return;
  const primary = tool.primary;
  if (primary.kind === 'url') {
    openExternal(primary.url);
  } else if (primary.kind === 'route') {
    state.ui.drawerToolId = null;
    navigateHash(primary.route);
  } else if (primary.kind === 'action') {
    runAction(primary.id, primary.payload || {}, { busyKey: primaryBusyKey(primary) || null });
  }
}

function executePaletteCommand(index) {
  const commands = filteredPaletteCommands();
  const cmd = commands[index];
  if (!cmd) return;
  state.ui.paletteOpen = false;
  state.ui.paletteQuery = '';
  state.ui.paletteIndex = 0;
  if (cmd.kind === 'nav') {
    navigate(cmd.page);
  } else if (cmd.kind === 'refresh') {
    renderOverlays();
    refreshDashboard({ manual: true });
  } else if (cmd.kind === 'tool-primary') {
    renderOverlays();
    executeToolPrimary(cmd.toolId);
  } else if (cmd.kind === 'action') {
    renderOverlays();
    const busyKey = cmd.action === 'power.set' && cmd.payload?.target ? `power:${cmd.payload.target}` : null;
    runAction(cmd.action, cmd.payload || {}, { busyKey });
  }
}

function syncPinnedFromPreferences() {
  if (!state.data) return;
  const pinned = new Set(state.data.preferences.pinned || []);
  state.data.tools.forEach((tool) => {
    tool.pinned = pinned.has(tool.id);
  });
  state.data.summary.toolsPinned = pinned.size;
}

async function savePreferences(patch, { successToast = null, errorToast = true } = {}) {
  if (!state.data) return false;
  const seq = ++prefSeq;
  const previousPrefs = { ...state.data.preferences, pinned: [...(state.data.preferences.pinned || [])] };
  const previousPinned = state.data.tools.map((tool) => tool.pinned);
  state.data.preferences = { ...state.data.preferences, ...patch };
  if (Array.isArray(patch.pinned)) {
    const set = new Set(patch.pinned);
    state.data.tools.forEach((tool) => {
      tool.pinned = set.has(tool.id);
    });
    state.data.summary.toolsPinned = set.size;
  }
  applyLook();
  renderApp({ preserveScroll: true });
  try {
    const response = await api.savePreferences(patch);
    if (seq !== prefSeq) return true;
    if (response?.preferences) state.data.preferences = response.preferences;
    syncPinnedFromPreferences();
    applyLook();
    renderApp({ preserveScroll: true });
    if (successToast) toast(successToast, 'ok', 3000);
    return true;
  } catch (error) {
    if (seq !== prefSeq) return false;
    if (error instanceof AuthError) {
      handleSessionLost(error.message);
      return false;
    }
    state.data.preferences = previousPrefs;
    state.data.tools.forEach((tool, index) => {
      tool.pinned = previousPinned[index];
    });
    state.data.summary.toolsPinned = previousPinned.filter(Boolean).length;
    applyLook();
    renderApp({ preserveScroll: true });
    if (errorToast) toast(error instanceof ApiError ? error.message : '偏好保存失败，请稍后再试。', 'error', 5000);
    return false;
  }
}

function togglePin(toolId) {
  const tool = state.data?.tools.find((item) => item.id === toolId);
  if (!tool) return;
  const want = !tool.pinned;
  const nextPinned = state.data.tools.filter((item) => (item.id === toolId ? want : item.pinned)).map((item) => item.id);
  savePreferences(
    { pinned: nextPinned },
    { successToast: want ? `已把「${tool.name}」固定到总览。` : `已取消固定「${tool.name}」。` },
  );
}

async function saveDisplayName() {
  const input = document.getElementById('display-name');
  if (!input || !state.data) return;
  const value = input.value.trim();
  if (!value) {
    toast('称呼不能为空。', 'error', 3000);
    input.focus();
    return;
  }
  if (value === state.data.preferences.displayName) return;
  await savePreferences({ displayName: value }, { successToast: '称呼已保存。' });
}

function handleAutostartClick(btn) {
  const groupId = btn.dataset.autostartGroup;
  const group = state.data?.autostart.find((item) => item.id === groupId);
  if (!group || state.ui.busyAction) return;
  if (group.enabled) {
    openConfirm({
      action: 'autostart.set',
      payload: { group: groupId, enabled: false },
      title: '关闭开机自启',
      message: `关闭「${group.label}」的开机自启？当前正在运行的服务不会被停止，但下次登录后不会自动启动，看门狗也会一起关闭。`,
      confirmLabel: '关闭自启',
      tone: 'danger',
    });
  } else {
    runAction('autostart.set', { group: groupId, enabled: true });
  }
}

function handleLockbrightSubmit() {
  if (state.ui.busyAction) return;
  const form = document.getElementById('lockbright-form');
  if (!form) return;
  const numeric = (name) => {
    const el = form.elements[name];
    return el && String(el.value).trim() !== '' ? Number(el.value) : NaN;
  };
  const toggle = (name) => form.querySelector(`[data-form-toggle="${name}"]`)?.getAttribute('aria-checked') === 'true';
  const payload = {
    night_start: String(form.elements.night_start?.value || ''),
    morning_time: String(form.elements.morning_time?.value || ''),
    morning_brightness: numeric('morning_brightness'),
    dim_brightness: numeric('dim_brightness'),
    check_interval_seconds: numeric('check_interval_seconds'),
    restore_on_unlock: toggle('restore_on_unlock'),
    treat_remote_as_locked: toggle('treat_remote_as_locked'),
  };
  const errors = [];
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(payload.night_start)) errors.push('夜间开始时间不完整');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(payload.morning_time)) errors.push('早晨时间不完整');
  if (payload.night_start === payload.morning_time) errors.push('夜间开始与早晨时间不能相同');
  if (!Number.isInteger(payload.morning_brightness) || payload.morning_brightness < 0 || payload.morning_brightness > 100) errors.push('早晨亮度需要是 0–100 的整数');
  if (!Number.isInteger(payload.dim_brightness) || payload.dim_brightness < 0 || payload.dim_brightness > 100) errors.push('调暗目标需要是 0–100 的整数');
  if (!Number.isInteger(payload.check_interval_seconds) || payload.check_interval_seconds < 15 || payload.check_interval_seconds > 3600) errors.push('检查间隔需要是 15–3600 的整数秒');
  if (errors.length) {
    toast(`请先修正：${errors.join('；')}。`, 'error', 5200);
    return;
  }
  runAction('lockbright.save', payload);
}

async function handleLogout() {
  try {
    await api.logout();
  } catch (error) {
    if (!(error instanceof AuthError)) {
      toast(error instanceof ApiError ? error.message : '退出登录失败，请稍后再试。', 'error', 4000);
      return;
    }
  }
  state.next = '';
  window.location.replace(location.pathname);
}

function powerContext(target) {
  const tool = state.data?.tools.find((item) => item.id === target);
  if (tool) return { label: tool.name, offConfirm: tool.power?.offConfirm || '' };
  const service = state.data?.services.find((item) => item.id === target);
  if (service) return { label: service.name, offConfirm: service.power?.offConfirm || '' };
  return { label: target, offConfirm: '' };
}

function handlePowerClick(btn) {
  if (state.ui.busyAction) return;
  const target = String(btn.dataset.powerTarget || '');
  const currentlyOn = btn.dataset.powerOn === 'true';
  if (!target) return;
  if (target.startsWith('win:')) {
    const name = target.slice(4);
    const svc = state.ui.winServices?.find((item) => item.name === name);
    if (!svc || state.ui.winBusy) return;
    requestWindowsServiceAction(svc, currentlyOn ? 'stop' : 'start');
    return;
  }
  if (target.startsWith('task:')) {
    const name = target.slice(5);
    const task = state.data?.tasks?.find((item) => item.name === name);
    if (!task || !task.canToggle) return;
    if (!currentlyOn) {
      runAction('schedule.set', { name, action: 'enable' }, { busyKey: `task:${name}` });
      return;
    }
    openConfirm({
      kind: 'action',
      action: 'schedule.set',
      payload: { name, action: 'disable' },
      busyKey: `task:${name}`,
      title: `停用「${task.displayName}」的计划？`,
      message: task.offConfirm || '停用后 Windows 不再按计划自动启动这个任务；已经在运行的后台进程不会被结束。',
      confirmLabel: '确认停用',
      tone: 'danger',
    });
    return;
  }
  if (!currentlyOn) {
    runAction('power.set', { target, on: true }, { busyKey: `power:${target}` });
    return;
  }
  const ctx = powerContext(target);
  openConfirm({
    kind: 'action',
    action: 'power.set',
    payload: { target, on: false },
    busyKey: `power:${target}`,
    title: `关闭「${ctx.label}」？`,
    message: ctx.offConfirm || '关闭后会停止服务并同时停用对应自启，直到再次开启。',
    confirmLabel: '确认关闭',
    tone: 'danger',
  });
}

function handleToolSettingsSubmit(form) {
  if (state.ui.busyAction) return;
  const toolId = form.dataset.toolId;
  const tool = state.data?.tools.find((item) => item.id === toolId);
  if (!tool) return;
  const fd = new FormData(form);
  const settings = {};
  const toggleValue = (name) => form.querySelector(`[data-form-toggle="${name}"]`)?.getAttribute('aria-checked') === 'true';
  const intValue = (name, label, min, max) => {
    const raw = fd.get(name);
    const value = Number(raw);
    if (raw === null || String(raw).trim() === '' || !Number.isInteger(value) || value < min || value > max) {
      toast(`${label}必须是 ${min}–${max} 的整数。`, 'error', 5000);
      return null;
    }
    return value;
  };
  if (toolId === 'dsh') {
    settings.entryPreference = String(fd.get('entryPreference') || 'http');
  } else if (toolId === 'clock') {
    const minutes = intValue('overrideMinutes', '临时亮度默认时长（分钟）', 15, 480);
    if (minutes === null) return;
    settings.overrideMinutes = minutes;
  } else if (toolId === 'sleep') {
    settings.autoStartWithPortal = toggleValue('autoStartWithPortal');
  } else if (toolId === 'spectrum') {
    settings.defaultSource = String(fd.get('defaultSource') || 'mic');
  } else if (toolId === 'dexcast') {
    const idle = intValue('idleTeardownSec', '空闲自动收起（秒）', 30, 3600);
    if (idle === null) return;
    const warm = intValue('warmTimeoutSec', '唤醒超时（秒）', 30, 600);
    if (warm === null) return;
    settings.idleTeardownSec = idle;
    settings.warmTimeoutSec = warm;
  } else if (toolId === 'wechat') {
    const chars = intValue('maxChars', '单条消息分片上限（字）', 100, 2000);
    if (chars === null) return;
    settings.maxChars = chars;
  } else if (toolId === 'ups') {
    const low = intValue('lowBatteryPercent', '低电量通知阈值（%）', 10, 90);
    if (low === null) return;
    settings.lowBatteryPercent = low;
  } else {
    return;
  }
  runAction('tool.saveSettings', { tool: toolId, settings }, { busyKey: `settings:${toolId}` });
}

// ------------------------------------------------------------------- events

function handleUiClick(ui, event) {
  const action = ui.dataset.ui;
  switch (action) {
    case 'dismiss-toast':
      dismissToast(Number(ui.dataset.toastId));
      return true;
    case 'close-sidebar':
      closeSidebar();
      return true;
    case 'open-sidebar':
      state.ui.sidebarOpen = true;
      document.querySelector('.app-shell')?.classList.add('is-nav-open');
      return true;
    case 'open-palette':
      openPalette();
      return true;
    case 'close-palette':
      closePalette();
      return true;
    case 'close-drawer':
      closeDrawer();
      return true;
    case 'close-tool-settings':
      closeToolSettings();
      return true;
    case 'close-win-service':
      closeWinService();
      return true;
    case 'close-scheduled':
      closeScheduledTask();
      return true;
    case 'win-refresh':
      loadWindowsServices(true);
      return true;
    case 'close-confirm':
      closeConfirm();
      return true;
    case 'refresh':
      refreshDashboard({ manual: true });
      return true;
    case 'clear-tools-query': {
      state.ui.toolsQuery = '';
      const input = document.getElementById('tools-query');
      if (input) {
        input.value = '';
        input.focus();
      }
      updateToolsGrid();
      return true;
    }
    case 'save-name':
      saveDisplayName();
      return true;
    case 'logout':
      handleLogout();
      return true;
    default:
      return false;
  }
}

function handleDocumentClick(event) {
  if (!(event.target instanceof Element)) return;
  const target = event.target;

  const ui = target.closest('[data-ui]');
  if (ui && handleUiClick(ui, event)) return;

  if (target.closest('[data-confirm-ok]')) {
    const confirm = state.ui.confirm;
    if (!confirm) return;
    const typedEl = document.getElementById('confirm-typed-input');
    const typed = typedEl ? typedEl.value.trim() : '';
    if (confirm.requireText && typed !== confirm.requireText) {
      toast(`请输入完整的服务名 ${confirm.requireText} 再确认。`, 'error', 3800);
      typedEl?.focus();
      return;
    }
    state.ui.confirm = null;
    if (confirm.kind === 'windows') {
      const payload = { ...(confirm.payload || {}) };
      if (confirm.requireText) payload.confirmName = typed;
      executeWindowsServiceAction(payload);
    } else {
      const payload = { ...(confirm.payload || {}) };
      if (confirm.requireText) payload.confirmName = typed;
      runAction(confirm.action, payload, { busyKey: confirm.busyKey || null });
    }
    return;
  }

  const power = target.closest('[data-power-target]');
  if (power) {
    handlePowerClick(power);
    return;
  }

  const toolSettings = target.closest('[data-tool-settings]');
  if (toolSettings) {
    openToolSettings(toolSettings.dataset.toolSettings);
    return;
  }

  const scheduleOpen = target.closest('[data-schedule-open]');
  if (scheduleOpen) {
    openScheduledTask(scheduleOpen.dataset.scheduleOpen);
    return;
  }

  const scheduleRun = target.closest('[data-schedule-run]');
  if (scheduleRun) {
    handleScheduleRunClick(scheduleRun);
    return;
  }

  const winOpen = target.closest('[data-winservice-open]');
  if (winOpen) {
    openWinService(winOpen.dataset.winserviceOpen);
    return;
  }

  const winAction = target.closest('[data-winservice-action]');
  if (winAction) {
    const svc = state.ui.winServices?.find((item) => item.name === winAction.dataset.winserviceName);
    if (svc) requestWindowsServiceAction(svc, winAction.dataset.winserviceAction);
    return;
  }

  const winFilter = target.closest('[data-win-filter]');
  if (winFilter) {
    state.ui.winFilter = winFilter.dataset.winFilter;
    state.ui.winPage = 1;
    updateWinListRegion();
    return;
  }

  if (target.closest('[data-win-page]')) {
    const list = filteredWinServices();
    const totalPages = Math.max(1, Math.ceil(list.length / state.ui.winPageSize));
    const dir = target.closest('[data-win-page]').dataset.winPage;
    state.ui.winPage = Math.max(1, Math.min(totalPages, state.ui.winPage + (dir === 'next' ? 1 : -1)));
    updateWinListRegion();
    document.getElementById('win-list-region')?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
    return;
  }

  const pin = target.closest('[data-pin-tool]');
  if (pin) {
    togglePin(pin.dataset.pinTool);
    return;
  }

  const primary = target.closest('[data-tool-primary]');
  if (primary) {
    executeToolPrimary(primary.dataset.toolPrimary);
    return;
  }

  const run = target.closest('[data-run-action]');
  if (run) {
    handleRunActionClick(run);
    return;
  }

  const paletteItem = target.closest('[data-palette-index]');
  if (paletteItem) {
    executePaletteCommand(Number(paletteItem.dataset.paletteIndex));
    return;
  }

  const openUrl = target.closest('[data-open-url]');
  if (openUrl) {
    openExternal(openUrl.dataset.openUrl);
    return;
  }

  const copy = target.closest('[data-copy]');
  if (copy) {
    copyText(copy.dataset.copy);
    return;
  }

  const navHash = target.closest('[data-nav-hash]');
  if (navHash) {
    state.ui.drawerToolId = null;
    state.ui.confirm = null;
    state.ui.paletteOpen = false;
    navigateHash(navHash.dataset.navHash);
    return;
  }

  const nav = target.closest('[data-nav]');
  if (nav) {
    navigate(nav.dataset.nav);
    return;
  }

  const catLink = target.closest('[data-category-link]');
  if (catLink) {
    state.ui.toolsCategory = catLink.dataset.categoryLink;
    state.ui.toolsQuery = '';
    state.ui.sidebarOpen = false;
    if (state.page === 'tools') {
      renderApp({ preserveScroll: false });
      window.scrollTo(0, 0);
      if (location.hash !== '#/tools') history.replaceState(null, '', `${location.pathname}#/tools`);
    } else {
      navigate('tools');
    }
    return;
  }

  const filter = target.closest('[data-tools-filter]');
  if (filter) {
    state.ui.toolsCategory = filter.dataset.toolsFilter;
    renderApp({ preserveScroll: true });
    return;
  }

  if (target.closest('[data-tools-reset]')) {
    state.ui.toolsCategory = 'all';
    state.ui.toolsQuery = '';
    renderApp({ preserveScroll: true });
    return;
  }

  const pref = target.closest('[data-pref]');
  if (pref) {
    savePreferences({ [pref.dataset.pref]: pref.dataset.prefValue });
    return;
  }

  const prefToggle = target.closest('[data-pref-toggle]');
  if (prefToggle) {
    const key = prefToggle.dataset.prefToggle;
    savePreferences({ [key]: !state.data.preferences[key] });
    return;
  }

  const autostart = target.closest('[data-autostart-group]');
  if (autostart) {
    handleAutostartClick(autostart);
    return;
  }

  const formToggle = target.closest('[data-form-toggle]');
  if (formToggle) {
    const next = formToggle.getAttribute('aria-checked') !== 'true';
    formToggle.setAttribute('aria-checked', next ? 'true' : 'false');
    formToggle.classList.toggle('is-on', next);
    return;
  }

  const jump = target.closest('[data-settings-jump]');
  if (jump) {
    scrollToSettingsBlock(jump.dataset.settingsJump, 'smooth');
    return;
  }

  const toolOpen = target.closest('[data-tool-open]');
  if (toolOpen) {
    openDrawer(toolOpen.dataset.toolOpen);
  }
}

function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

function handleDocumentInput(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (target.id === 'login-key') {
    state.login.value = target.value;
  } else if (target.id === 'tools-query') {
    state.ui.toolsQuery = target.value;
    updateToolsGrid();
  } else if (target.id === 'palette-input') {
    state.ui.paletteQuery = target.value;
    state.ui.paletteIndex = 0;
    refreshPaletteResults();
  } else if (target.id === 'win-query') {
    state.ui.winQuery = target.value;
    state.ui.winPage = 1;
    updateWinListRegion();
  } else if (target.id === 'confirm-typed-input') {
    const ok = document.querySelector('[data-confirm-ok]');
    if (ok) ok.disabled = target.value.trim() !== (state.ui.confirm?.requireText || '');
  }
}

document.addEventListener('input', handleDocumentInput);

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target instanceof HTMLSelectElement && target.dataset.prefSelect) {
    const key = target.dataset.prefSelect;
    const value = key === 'refreshSeconds' ? Number(target.value) : target.value;
    savePreferences({ [key]: value });
  }
});

document.addEventListener('submit', (event) => {
  if (event.target.id === 'login-form') {
    handleLoginSubmit(event);
  } else if (event.target.id === 'lockbright-form') {
    event.preventDefault();
    handleLockbrightSubmit();
  } else if (event.target.id === 'tool-settings-form') {
    event.preventDefault();
    handleToolSettingsSubmit(event.target);
  } else if (event.target.id === 'win-startmode-form') {
    event.preventDefault();
    handleWinStartModeSubmit(event.target);
  }
});

document.addEventListener('click', handleDocumentClick);

document.addEventListener('keydown', (event) => {
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (state.ui.paletteOpen) closePalette();
    else if (state.authenticated && state.data) openPalette();
    return;
  }
  if (event.key === 'Escape') {
    if (state.ui.confirm) {
      event.preventDefault();
      closeConfirm();
    } else if (state.ui.paletteOpen) {
      event.preventDefault();
      closePalette();
    } else if (state.ui.drawerToolId) {
      event.preventDefault();
      closeDrawer();
    } else if (state.ui.toolSettingsId) {
      event.preventDefault();
      closeToolSettings();
    } else if (state.ui.winServiceName) {
      event.preventDefault();
      closeWinService();
    } else if (state.ui.scheduleName) {
      event.preventDefault();
      closeScheduledTask();
    } else if (state.ui.sidebarOpen) {
      event.preventDefault();
      closeSidebar();
    }
    return;
  }
  if (state.ui.paletteOpen) {
    if (event.target instanceof HTMLInputElement && event.target.id === 'palette-input') {
      const commands = filteredPaletteCommands();
      if (event.key === 'ArrowDown' && commands.length) {
        event.preventDefault();
        state.ui.paletteIndex = (state.ui.paletteIndex + 1) % commands.length;
        refreshPaletteResults();
      } else if (event.key === 'ArrowUp' && commands.length) {
        event.preventDefault();
        state.ui.paletteIndex = (state.ui.paletteIndex - 1 + commands.length) % commands.length;
        refreshPaletteResults();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        executePaletteCommand(state.ui.paletteIndex);
      }
    }
    return;
  }
  if (event.key === 'Enter' && event.target instanceof HTMLElement && event.target.id === 'display-name') {
    event.preventDefault();
    event.target.blur();
    saveDisplayName();
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    if (event.target instanceof Element) {
      const card = event.target.closest('.tool-card[data-tool-open]');
      if (card && event.target === card) {
        event.preventDefault();
        openDrawer(card.dataset.toolOpen);
      }
    }
    return;
  }
  if (event.key === '/' && state.authenticated && state.data && !isTypingTarget(event.target)) {
    if (!state.ui.paletteOpen && !state.ui.confirm && !state.ui.drawerToolId && !state.ui.toolSettingsId && !state.ui.winServiceName && !state.ui.scheduleName && !state.ui.sidebarOpen) {
      event.preventDefault();
      openPalette();
    }
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.authenticated && state.data) pollTick();
});

boot();
