/* app.js — 路由、会话生命周期、录音管道、弹窗与所有交互。 */
import { AudioEngine } from './audio-engine.js';
import { OnlineFeatures } from './features.js';
import { analyzeNight, formatClock } from './analysis.js';
import { buildAdvice, compareWithSubjective, sleepScore } from './scoring.js';
import { buildDemoReport } from './demo.js';
import { icon, hydrateIcons } from './icons.js';
import { esc, qualityLabel } from './charts.js';
import * as store from './storage.js';
import { fetchWeather, geolocate } from './weather.js';
import { encodeWavBlob, slicePcm } from './wav.js';
import { fetchIntegrationStatus, fetchMijiaEnvironment, fetchWatchSleep } from './integrations.js';
import { fuseWatch, matchWatchRecord } from './fusion.js';
import { renderHistory, renderReport, renderSettings, renderSleepScreen, renderTonight } from './views.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let booted = false;

const state = {
  settings: { ...store.DEFAULT_SETTINGS },
  sessions: [],
  demoReport: null,
  session: null,
  engine: null,
  features: null,
  sleeping: false,
  starting: false,
  stopping: false,
  startedAt: 0,
  timer: null,
  wakeLock: null,
  battery: null,
  batteryListeners: false,
  wave: [],
  lastSecond: null,
  lastFrame: null,
  pcmChunks: [],
  pendingClips: [],
  clipCount: 0,
  clipUrls: new Map(),
  clipMeta: new Map(),
  installPrompt: null,
  routeToken: 0,
  activeSnapshot: null,
  lastSaveAt: 0,
  testEpochSec: 30,
  micTest: null,
  lightSensor: null,
  hiddenSince: null,
  integrations: null,
  mijia: null,
  watch: null,
  integrationBusy: false,
  mijiaBusy: false,
  sensorTimer: null
};

/* ---------------- boot & routing ---------------- */

async function boot() {
  if (booted) return;
  booted = true;
  state.settings = await store.getSettings();
  state.sessions = (await store.listSessions()).filter((s) => !s.isDemo);
  updateTopDate();
  wireGlobal();
  startSky();
  registerSW();
  setupBattery();
  await renderRoute();
  refreshIntegrations({ rerender: true }).catch(() => {});

  const active = await store.getActive();
  if (active?.startedAt && !state.sleeping) {
    state.activeSnapshot = active;
    setTimeout(() => showRecoverModal(active), 450);
  }

  const params = new URLSearchParams(location.search);
  if (params.get('clips') === '1') state.settings.keepClips = true;
  if (params.get('demo') === '1') setTimeout(openDemo, 350);
  if (params.get('selftest') === '1') {
    import('./selftest.js').then((m) => m.runSelfTest()).then((r) => {
      window.__selftestResult = r;
    }).catch((e) => { window.__selftestResult = { ok: false, error: e.message }; });
  }
  if (params.get('e2e') === '1') {
    const epoch = Math.max(5, Number(params.get('epoch') || 10));
    setTimeout(() => beginSleep({ testEpochSec: epoch }), 900);
  }
}

function parseRoute() {
  const raw = (location.hash || '#/tonight').replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  return { page: parts[0] || 'tonight', id: parts[1] || '' };
}

function updateTopDate() {
  const el = $('#top-date');
  if (el) el.textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
}

async function renderRoute() {
  if (state.sleeping) return;
  const { page, id } = parseRoute();
  const token = ++state.routeToken;
  updateTabs(page);
  const view = $('#view');
  if (!view) return;

  if (page === 'report') {
    let report = null;
    if (id === 'demo') report = state.demoReport || (state.demoReport = buildDemoReport());
    else if (id) report = state.sessions.find((s) => s.id === id) || await store.getSession(id);
    else report = state.sessions[0] || null;
    if (token !== state.routeToken) return;
    if (!report) {
      view.innerHTML = renderReport(null);
      hydrateIcons(view);
      document.title = '报告 · 眠声';
      return;
    }
    const clips = report.isDemo ? [] : await loadClipViews(report.id);
    if (token !== state.routeToken) return;
    view.innerHTML = renderReport(report, { clips });
    hydrateIcons(view);
    animateScore(view);
    document.title = `${report.isDemo ? '示例' : '睡眠'}报告 · 眠声`;
    view.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }

  if (page === 'history') {
    view.innerHTML = renderHistory({ sessions: state.sessions });
    hydrateIcons(view);
    document.title = '历史 · 眠声';
  } else if (page === 'settings') {
    view.innerHTML = renderSettings({
      settings: state.settings,
      installAvailable: !!state.installPrompt,
      integrations: state.integrations,
      mijia: state.mijia,
      watch: state.watch
    });
    hydrateIcons(view);
    document.title = '设置 · 眠声';
  } else {
    view.innerHTML = renderTonight({
      settings: state.settings,
      sessions: state.sessions,
      installAvailable: !!state.installPrompt,
      integrations: state.integrations,
      mijia: state.mijia,
      watch: state.watch
    });
    hydrateIcons(view);
    document.title = '眠声 · 用声音读懂睡眠';
  }
  updateTabs(page);
  view.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function updateTabs(page) {
  const active = page === 'report' ? 'report' : page;
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === active));
}

function navigate(hash) {
  if (location.hash === hash) renderRoute();
  else location.hash = hash;
}

function animateScore(view) {
  requestAnimationFrame(() => {
    const arc = view.querySelector('.value-arc');
    if (arc?.dataset.dash) arc.style.strokeDashoffset = arc.dataset.dash;
  });
}

async function loadClipViews(sessionId) {
  for (const url of state.clipUrls.values()) URL.revokeObjectURL(url);
  state.clipUrls.clear();
  state.clipMeta.clear();
  let rows = [];
  try { rows = await store.listClips(sessionId); } catch { rows = []; }
  const out = [];
  for (const c of rows) {
    if (!c.blob) continue;
    const url = URL.createObjectURL(c.blob);
    state.clipUrls.set(c.id, url);
    state.clipMeta.set(c.id, c);
    out.push({
      id: c.id,
      label: c.label,
      at: c.at,
      durationSec: c.durationSec,
      url
    });
  }
  return out;
}

async function refreshIntegrations({ rerender = false, force = false } = {}) {
  if (state.integrationBusy) return;
  state.integrationBusy = true;
  try {
    const status = await fetchIntegrationStatus();
    state.integrations = status;
    if (status.ok && status.available !== false) {
      const [m, w] = await Promise.all([
        state.settings.useMijia ? fetchMijiaEnvironment({ refresh: force }) : Promise.resolve(null),
        state.settings.useWatchSleep ? fetchWatchSleep({ days: 7, refresh: force }) : Promise.resolve(null)
      ]);
      state.mijia = m;
      state.watch = w;
    } else {
      state.mijia = null;
      state.watch = null;
    }
  } finally {
    state.integrationBusy = false;
  }
  if (rerender && !state.sleeping && ['tonight', 'settings'].includes(parseRoute().page)) {
    renderRoute();
  }
}

/* ---------------- global events ---------------- */

function wireGlobal() {
  document.addEventListener('click', onGlobalClick);
  document.addEventListener('change', onSettingChange);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('.modal-backdrop')) closeModal();
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = e.target;
      const typing = t instanceof HTMLElement && (t.isContentEditable || t.closest('input, textarea, select'));
      if (!typing) { e.preventDefault(); toggleFullscreen(); }
    }
  });
  ['fullscreenchange', 'webkitfullscreenchange', 'msfullscreenchange'].forEach((name) => {
    document.addEventListener(name, syncFullscreenUI);
  });
  window.addEventListener('hashchange', renderRoute);
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    const btn = $('#install-btn');
    if (btn) btn.hidden = false;
    if (parseRoute().page === 'settings' && !state.sleeping && !$('.modal-backdrop')) renderRoute();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    const btn = $('#install-btn');
    if (btn) btn.hidden = true;
    toast('已安装到桌面。今晚可以像原生 App 一样打开。');
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.sleeping) acquireWakeLock();
    if (document.hidden && state.sleeping) state.hiddenSince = Date.now();
    if (!document.hidden && state.hiddenSince) {
      const gap = Date.now() - state.hiddenSince;
      state.hiddenSince = null;
      if (gap > 60000 && state.sleeping) toast('刚才页面被切到后台，音频可能中断了几秒。');
    }
  });
  window.addEventListener('pagehide', () => { if (state.sleeping) saveActiveSnapshot(); });
  window.addEventListener('beforeunload', (e) => {
    if (state.sleeping) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('resize', () => resizeSky());
  const screen = $('#sleep-screen');
  screen?.addEventListener('click', (e) => {
    if (!state.sleeping) return;
    if (e.target.closest('[data-action]')) return;
    screen.classList.toggle('dim');
  });
}

async function onGlobalClick(e) {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  if (!action) return;
  if (action === 'modal-backdrop') {
    if (e.target === el) closeModal();
    return;
  }
  if (el.tagName === 'BUTTON' && el.closest('form')) e.preventDefault();

  switch (action) {
    case 'preflight': openPreflight(); break;
    case 'begin-sleep': beginSleep(); break;
    case 'demo': openDemo(); break;
    case 'start-sleep': openPreflight(); break;
    case 'open-settings': navigate('#/settings'); break;
    case 'edit-env': openEnvModal(); break;
    case 'save-env': saveEnvModal(); break;
    case 'weather': doWeather(el); break;
    case 'refresh-integrations': refreshIntegrations({ rerender: true, force: true }); break;
    case 'watch-help': openWatchHelp(); break;
    case 'install': installApp(); break;
    case 'mic-test': startMicTest(); break;
    case 'mic-test-stop': stopMicTest(); break;
    case 'export': exportData(); break;
    case 'clear-data': confirmClearData(); break;
    case 'confirm-clear-data': confirmClearDataAction(); break;
    case 'delete-session': confirmDeleteSession(el.dataset.id); break;
    case 'confirm-delete-session': doDeleteSession(el.dataset.id); break;
    case 'checkin': openCheckin(el.dataset.id); break;
    case 'pick-mood': pickMood(el); break;
    case 'save-checkin': saveCheckin(el.dataset.id); break;
    case 'manual-wake': manualWake(); break;
    case 'dim': toggleDim(); break;
    case 'stop-sleep': openStopModal(); break;
    case 'finish-sleep': finishFromModal(); break;
    case 'close-modal': closeModal(); break;
    case 'methodology': openMethodology(); break;
    case 'about': openAbout(); break;
    case 'play-clip': playClip(el.dataset.clip); break;
    case 'recover-finalize': recoverFinalize(); break;
    case 'recover-discard': recoverDiscard(); break;
    case 'fullscreen': toggleFullscreen(); break;
    default: break;
  }
}

/* ---------------- home actions ---------------- */

function openDemo() {
  state.demoReport = buildDemoReport();
  closeModal({ silent: true });
  navigate('#/report/demo');
}

function openPreflight() {
  if (state.sleeping) return;
  const secure = AudioEngine.secure();
  const batteryWarn = state.battery && !state.battery.charging && state.battery.level < 0.3
    ? `<div class="env-note" style="border-color:rgba(255,127,150,.25);background:rgba(255,127,150,.06)">${icon('battery')}<span>手机电量约 ${Math.round(state.battery.level * 100)}%，且没有充电。整夜录音会耗电，建议先插上电。</span></div>` : '';
  openModal(`
    ${modalHead('今晚，准备好了吗', '开始后屏幕会保持常亮，麦克风会一直工作到明早你按结束。')}
    ${!secure ? `<div class="env-note" style="border-color:rgba(255,127,150,.3);background:rgba(255,127,150,.07)">${icon('lock')}<span>当前不是安全上下文。手机浏览器只有在 HTTPS 或 localhost 下才允许麦克风。请用电脑的 start-sleep.cmd 打开，或把应用部署到 HTTPS。</span></div>` : ''}
    <div class="consent-list" style="margin-top:16px">
      <div class="consent-item"><span class="consent-ico">${icon('mic')}</span><div><b>允许麦克风</b><p>浏览器会弹出一次权限请求。眠声只提取响度、频带和事件，不保存整夜录音。</p></div></div>
      <div class="consent-item"><span class="consent-ico">${icon('battery')}</span><div><b>插电 + 屏幕常亮</b><p>手机锁屏后浏览器可能暂停麦克风。请插上电，把屏幕亮度调低，再点熄灯模式。</p></div></div>
      <div class="consent-item"><span class="consent-ico">${icon('lock')}</span><div><b>不上传</b><p>记录只存在这台设备。打开「保留声音片段」才会保存几段 8 kHz 短音频，也只在本地。</p></div></div>
    </div>
    ${batteryWarn}
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">再等等</button>
      <button class="btn btn-primary" id="begin-sleep-btn" data-action="begin-sleep" ${!secure ? 'disabled' : ''}>${icon('moon')} 开始守夜</button>
    </div>
    <p class="modal-note">开始即表示你理解：这是睡眠参考工具，不是医疗设备。若打鼾伴随憋气或白天嗜睡，请就医。</p>
  `);
}

/* ---------------- recording ---------------- */

async function beginSleep({ testEpochSec = 30 } = {}) {
  if (state.sleeping || state.starting) return;
  if (!AudioEngine.secure()) {
    toast('麦克风只能在 HTTPS 或 localhost 下使用。', true);
    return;
  }
  state.starting = true;
  const btn = $('#begin-sleep-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = `${icon('mic')} 等待麦克风…`; }

  const engine = new AudioEngine({
    onFrame: (f) => {
      state.lastFrame = f;
      state.features?.pushFrame(f);
    },
    onPcm: (c) => handlePcm(c),
    onStatus: (s) => handleAudioStatus(s)
  });

  try {
    const info = await engine.start({ keepClips: !!state.settings.keepClips });
    if (state.settings.weatherEnabled) { /* 天气只在用户主动点按时获取，不在开始录音时偷偷定位 */ }
    const startedAt = Date.now();
    const sensor = state.settings.useMijia ? currentSensor() : null;
    const light = state.settings.useMijia ? currentLight() : null;
    const session = {
      id: store.uid('night'),
      startedAt,
      endedAt: null,
      durationSec: 0,
      epochs: [],
      events: [],
      manualWakes: [],
      settings: { ...state.settings },
      environment: {
        tempC: sensor?.temperatureC ?? state.settings.tempC,
        humidity: sensor?.humidity ?? state.settings.humidity,
        co2: state.settings.co2,
        lightLux: light?.lux ?? state.settings.lightLux,
        locationName: state.settings.locationName || '',
        weather: state.settings.weather || null,
        series: sensor ? [{
          t: 0,
          tempC: sensor.temperatureC,
          humidity: sensor.humidity,
          at: sensor.updatedAt || Date.now()
        }] : [],
        source: {
          tempHumidity: sensor ? {
            provider: 'mijia',
            name: sensor.name,
            room: sensor.room,
            updatedAt: sensor.updatedAt
          } : null,
          light: light ? {
            provider: 'mijia',
            name: light.name,
            room: light.room,
            updatedAt: light.updatedAt
          } : null
        }
      },
      subjective: null
    };

    state.engine = engine;
    state.session = session;
    state.startedAt = startedAt;
    state.sleeping = true;
    state.starting = false;
    state.stopping = false;
    state.wave = [];
    state.pcmChunks = [];
    state.pendingClips = [];
    state.clipCount = 0;
    state.testEpochSec = testEpochSec;
    state.features = new OnlineFeatures({
      sampleRate: info.sampleRate || 48000,
      splOffset: Number(state.settings.splOffset) || 95,
      epochSec: testEpochSec,
      onSecond,
      onEpoch,
      onEvent
    });

    closeModal({ silent: true });
    document.body.classList.add('sleeping');
    if (sky.raf) { cancelAnimationFrame(sky.raf); sky.raf = 0; }
    showSleepScreen(session);
    startTimer();
    acquireWakeLock();
    setupBattery();
    startLightSensor(session);
    startSensorPolling(session);
    state.settings.onboarded = true;
    store.saveSettings(state.settings);
    saveActiveSnapshot();
    toast(testEpochSec === 30 ? '开始守夜。明早按「结束」看报告。' : `测试模式：${testEpochSec} 秒一个分析片段`);
  } catch (err) {
    state.starting = false;
    try { await engine.stop(); } catch { /* noop */ }
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('moon')} 重试`; }
    const msg = err?.name === 'NotAllowedError'
      ? '麦克风权限被拒绝。请在浏览器地址栏的权限设置里允许麦克风，再试一次。'
      : err?.name === 'NotFoundError'
        ? '没有找到麦克风。请检查设备是否连接。'
        : (err?.message || '麦克风启动失败。');
    toast(msg, true);
    if ($('.modal-backdrop')) {
      const note = $('.modal-backdrop .env-note');
      if (note) note.innerHTML = `${icon('info')}<span>${esc(msg)}</span>`;
    }
  }
}

function showSleepScreen(session) {
  const screen = $('#sleep-screen');
  screen.innerHTML = renderSleepScreen(session);
  screen.hidden = false;
  hydrateIcons(screen);
  syncFullscreenUI();
  const clock = $('#sleep-clock');
  if (clock) clock.textContent = '00:00:00';
  drawSleepWave();
}

function hideSleepScreen() {
  const screen = $('#sleep-screen');
  if (!screen) return;
  screen.hidden = true;
  screen.classList.remove('dim');
  screen.innerHTML = '';
}

function startTimer() {
  if (state.timer) clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (!state.sleeping || !state.startedAt) return;
    const elapsed = (Date.now() - state.startedAt) / 1000;
    const clock = $('#sleep-clock');
    if (clock) clock.textContent = formatHMS(elapsed);
    const mode = $('#sleep-mode');
    if (mode && elapsed > 0) {
      mode.textContent = `本地处理 · 已记录 ${formatHMS(elapsed)}`;
    }
    if (Date.now() - state.lastSaveAt > 30000) saveActiveSnapshot();
  }, 1000);
}

function stopTimer() {
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
}

function onSecond(sec) {
  if (!state.sleeping || !state.session) return;
  state.lastSecond = sec;
  state.wave.push({ dba: sec.dba, label: sec.label });
  if (state.wave.length > 120) state.wave.shift();
  const stateEl = $('#sleep-state');
  if (stateEl) {
    const meta = {
      quiet: '呼吸平稳',
      snore: '检测到打鼾',
      movement: '翻身 / 体动',
      noise: '环境声'
    };
    const breath = state.features?.classifier?.breathEstimate;
    const extra = sec.label === 'quiet' && breath?.confidence > 0.35
      ? ` · 呼吸约 ${Math.round(breath.bpm)} 次/分`
      : '';
    stateEl.textContent = `${meta[sec.label] || '正在听'} · ${Math.round(sec.dba)} dB(A)${extra}`;
  }
  drawSleepWave();
}

function onEpoch(epoch) {
  if (!state.session) return;
  state.session.epochs.push(epoch);
  saveActiveSnapshot();
}

function onEvent(event) {
  if (!state.session) return;
  state.session.events.push(event);
  queueClip(event);
  const stateEl = $('#sleep-state');
  if (stateEl) {
    stateEl.textContent = `${event.label} · ${event.avgDba} dB(A) · 持续 ${Math.round(event.durationSec)} 秒`;
  }
  saveActiveSnapshot();
}

function handleAudioStatus(s) {
  if (s.state === 'error') {
    toast(s.message || '麦克风中断了', true);
    const mode = $('#sleep-mode');
    if (mode) mode.textContent = '麦克风中断';
  } else if (s.state === 'muted') {
    toast('麦克风暂时静音，检查是否被其它应用占用。', true);
  } else if (s.state === 'live' && s.mode === 'analyser') {
    const mode = $('#sleep-mode');
    if (mode) mode.textContent = '兼容模式 · 本地处理';
  }
}

function handlePcm(chunk) {
  if (!state.sleeping || !state.session || !state.settings.keepClips) return;
  state.pcmChunks.push(chunk);
  // 只保留最近 25 秒；事件结束时从这里裁一段，不在内存里囤整夜音频。
  const cutoff = chunk.start - 25;
  while (state.pcmChunks.length) {
    const first = state.pcmChunks[0];
    if (first.start + first.data.length / 8000 < cutoff) state.pcmChunks.shift();
    else break;
  }
  processPendingClips().catch(() => {});
}

function queueClip(event) {
  if (!state.settings.keepClips || !state.session) return;
  const max = Number(state.settings.maxClips) || 8;
  if (state.clipCount + state.pendingClips.length >= max) return;
  if (!['snore', 'noise', 'movement'].includes(event.type)) return;
  const end = event.end;
  const start = Math.max(0, end - 9);
  state.pendingClips.push({ event, start, end, due: Date.now() + 1400 });
  setTimeout(processPendingClips, 1600);
}

async function processPendingClips(force = false) {
  const jobs = state.pendingClips.filter((j) => force || Date.now() >= j.due);
  for (const job of jobs) {
    if (job.saving) continue;
    job.saving = true;
    try {
      const pcm = slicePcm(state.pcmChunks, job.start, job.end + 1, 8000);
      if (pcm.length < 400) continue;
      let peak = 0;
      for (let i = 0; i < pcm.length; i += 3) peak = Math.max(peak, Math.abs(pcm[i]));
      if (peak < 80) continue;
      const id = store.uid('clip');
      const blob = encodeWavBlob(pcm, 8000);
      const meta = {
        id,
        sessionId: state.session?.id || '',
        eventStart: job.event.start,
        at: state.startedAt + job.event.start * 1000,
        label: job.event.label,
        durationSec: Math.round(pcm.length / 8000 * 10) / 10,
        blob,
        createdAt: Date.now()
      };
      await store.saveClip(meta);
      await store.pruneClips(Number(state.settings.maxClips) || 8);
      job.event.clipId = id;
      state.clipCount++;
    } catch (e) {
      console.warn('clip save failed', e);
    } finally {
      state.pendingClips = state.pendingClips.filter((j) => j !== job);
    }
  }
}

async function flushClipJobs() {
  await processPendingClips(true);
}

async function finishFromModal() {
  const feel = Number($('.mood-btn.selected')?.dataset.feel || 0);
  const recalled = $('#recalled-wake')?.value;
  const note = $('#sleep-note')?.value?.trim() || '';
  const subjective = feel > 0
    ? { feel, recalledWake: recalled === '' ? null : Number(recalled), note }
    : null;
  closeModal({ silent: true });
  await finishSleep(subjective);
}

async function finishSleep(subjective = null) {
  if (!state.sleeping || !state.session || state.stopping) return;
  state.stopping = true;
  const session = state.session;
  stopTimer();
  try { state.features?.flush(); } catch (e) { console.warn(e); }
  try { await flushClipJobs(); } catch (e) { console.warn(e); }
  try { await state.engine?.stop(); } catch (e) { console.warn(e); }
  releaseWakeLock();
  stopLightSensor();
  stopSensorPolling();
  hideSleepScreen();
  document.body.classList.remove('sleeping');

  session.endedAt = Date.now();
  session.durationSec = Math.max(1, Math.round((session.endedAt - session.startedAt) / 1000));
  session.subjective = subjective;
  state.sleeping = false;
  state.engine = null;
  state.features = null;
  state.session = null;
  state.pcmChunks = [];
  state.pendingClips = [];
  state.clipCount = 0;
  state.stopping = false;
  if (!sky.reduced && !sky.raf) loopSky();

  try {
    const report = await finalizeSession(session);
    state.sessions = [report, ...state.sessions.filter((s) => s.id !== report.id)];
    navigate(`#/report/${report.id}`);
    toast('报告整理好了。');
  } catch (e) {
    console.error(e);
    toast('报告生成失败：' + e.message, true);
  }
}

async function finalizeSession(session) {
  summarizeEnvironmentSeries(session);
  const analysis = analyzeNight(session);
  const report = {
    ...session,
    ...analysis,
    subjective: session.subjective || null
  };

  let watchMatch = null;
  let watchError = null;
  let watchNotice = null;
  if (state.settings.useWatchSleep) {
    try {
      const r = await Promise.race([
        fetchWatchSleep({ start: session.startedAt, end: session.endedAt, days: 3 }),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, code: 'timeout', error: '手表桥响应超时' }), 15000))
      ]);
      if (r?.ok) {
        state.watch = r;
        watchMatch = matchWatchRecord(r.records, session);
        if (watchMatch) {
          fuseWatch(report, watchMatch.rec, watchMatch);
        } else {
          const latest = r.records?.[0];
          watchNotice = latest ? {
            code: 'no_match',
            count: r.records.length,
            latest: { day: latest.day, bedtime: latest.bedtime, wakeUp: latest.wakeUp, durationMin: latest.durationMin }
          } : { code: 'no_records' };
        }
      } else {
        watchError = r?.error || '没有取到手表记录';
      }
    } catch (e) {
      watchError = e.message || String(e);
    }
  }
  if (watchError) report.integrationErrors = { ...(report.integrationErrors || {}), watch: watchError };
  if (watchNotice) report.watchNotice = watchNotice;

  report.score = sleepScore(report);
  report.advice = buildAdvice(report);
  report.comparison = compareWithSubjective(report, report.subjective);
  const stored = serializeReport(report);
  await store.saveSession(stored);
  await store.clearActive();
  return stored;
}

function summarizeEnvironmentSeries(session) {
  const env = session.environment;
  if (!env) return;
  const series = Array.isArray(env.series) ? env.series : [];
  const temps = series.map((s) => Number(s.tempC)).filter(Number.isFinite);
  const hums = series.map((s) => Number(s.humidity)).filter(Number.isFinite);
  if (temps.length) {
    const avg = temps.reduce((a, b) => a + b, 0) / temps.length;
    env.tempC = Math.round(avg * 10) / 10;
    env.tempStats = {
      avg: Math.round(avg * 10) / 10,
      min: Math.round(Math.min(...temps) * 10) / 10,
      max: Math.round(Math.max(...temps) * 10) / 10,
      samples: temps.length
    };
  }
  if (hums.length) {
    const avg = hums.reduce((a, b) => a + b, 0) / hums.length;
    env.humidity = Math.round(avg);
    env.humidityStats = {
      avg: Math.round(avg),
      min: Math.round(Math.min(...hums)),
      max: Math.round(Math.max(...hums)),
      samples: hums.length
    };
  }
}

function serializeReport(report) {
  const { slots, ...rest } = report;
  return JSON.parse(JSON.stringify(rest));
}

function saveActiveSnapshot() {
  if (!state.session || !state.sleeping) return;
  const s = state.session;
  const snapshot = {
    ...s,
    durationSec: Math.max(0, Math.round((Date.now() - s.startedAt) / 1000)),
    savedAt: Date.now()
  };
  state.lastSaveAt = Date.now();
  store.saveActive(snapshot).catch(() => {});
}

function manualWake() {
  if (!state.session) return;
  const t = (Date.now() - state.startedAt) / 1000;
  state.session.manualWakes.push(t);
  saveActiveSnapshot();
  toast('已记下这次醒来。');
  const stateEl = $('#sleep-state');
  if (stateEl) stateEl.textContent = '已记下醒来 · 继续听';
}

function toggleDim() {
  const screen = $('#sleep-screen');
  if (!screen) return;
  screen.classList.toggle('dim');
}

/* ---------------- stop modal ---------------- */

function openStopModal() {
  if (!state.sleeping) return;
  const elapsed = (Date.now() - state.startedAt) / 1000;
  openModal(`
    ${modalHead('要结束这一晚了吗？', `已经记录 ${formatHMS(elapsed)}。结束后会马上生成报告。`)}
    <div class="modal-section">
      <h3>晨起感觉</h3>
      <div class="mood-row" id="mood-row">
        ${[['😫', '很差', 1], ['😕', '没睡好', 2], ['😐', '一般', 3], ['🙂', '还不错', 4], ['😴', '睡饱了', 5]].map(([e, label, v]) => `<button class="mood-btn ${v === 4 ? 'selected' : ''}" data-action="pick-mood" data-feel="${v}"><span>${e}</span><b>${label}</b></button>`).join('')}
      </div>
    </div>
    <div class="field-grid" style="margin-top:16px">
      <div class="field"><label for="recalled-wake">记得夜醒几次？</label><select id="recalled-wake"><option value="">不记得</option>${[0, 1, 2, 3, 4].map((n) => `<option value="${n}">${n} 次</option>`).join('')}<option value="5">5 次以上</option></select></div>
      <div class="field"><label for="sleep-note">一句话（可选）</label><input id="sleep-note" type="text" maxlength="80" placeholder="如：半夜被车声吵醒"></div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">继续记录</button>
      <button class="btn btn-primary" data-action="finish-sleep">${icon('check')} 结束并生成报告</button>
    </div>
    <p class="modal-note">体感不会改变声音分数，只会和它并列展示。两者不一致时，报告会提醒你。</p>
  `);
}

function pickMood(el) {
  const row = el.closest('.mood-row');
  if (!row) return;
  row.querySelectorAll('.mood-btn').forEach((b) => b.classList.toggle('selected', b === el));
}

/* ---------------- check-in ---------------- */

async function openCheckin(id) {
  const report = id === 'demo' ? state.demoReport : (state.sessions.find((s) => s.id === id) || await store.getSession(id));
  if (!report) return;
  const cur = report.subjective || {};
  openModal(`
    ${modalHead('补一句体感', '声音记录环境，身体记录恢复。两者一起看，报告才完整。')}
    <div class="modal-section">
      <h3>晨起精神</h3>
      <div class="mood-row" id="mood-row">
        ${[['😫', '很差', 1], ['😕', '没睡好', 2], ['😐', '一般', 3], ['🙂', '还不错', 4], ['😴', '睡饱了', 5]].map(([e, label, v]) => `<button class="mood-btn ${(cur.feel || 4) === v ? 'selected' : ''}" data-action="pick-mood" data-feel="${v}"><span>${e}</span><b>${label}</b></button>`).join('')}
      </div>
    </div>
    <div class="field-grid" style="margin-top:16px">
      <div class="field"><label for="recalled-wake">记得夜醒几次？</label><select id="recalled-wake"><option value="">不记得</option>${[0, 1, 2, 3, 4].map((n) => `<option value="${n}" ${cur.recalledWake === n ? 'selected' : ''}>${n} 次</option>`).join('')}<option value="5" ${cur.recalledWake === 5 ? 'selected' : ''}>5 次以上</option></select></div>
      <div class="field"><label for="sleep-note">一句话（可选）</label><input id="sleep-note" type="text" maxlength="80" value="${esc(cur.note || '')}" placeholder="如：半夜被车声吵醒"></div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">取消</button>
      <button class="btn btn-primary" data-action="save-checkin" data-id="${esc(report.id)}">保存体感</button>
    </div>
  `);
}

async function saveCheckin(id) {
  const report = id === 'demo' ? state.demoReport : (state.sessions.find((s) => s.id === id) || await store.getSession(id));
  if (!report) return;
  const feel = Number($('.mood-btn.selected')?.dataset.feel || 3);
  const recalledRaw = $('#recalled-wake')?.value;
  const recalledWake = recalledRaw === '' ? null : Number(recalledRaw);
  const note = $('#sleep-note')?.value?.trim() || '';
  report.subjective = { feel, recalledWake, note };
  report.comparison = compareWithSubjective(report, report.subjective);
  if (id === 'demo') {
    state.demoReport = report;
  } else {
    const stored = serializeReport(report);
    await store.saveSession(stored);
    const idx = state.sessions.findIndex((s) => s.id === stored.id);
    if (idx >= 0) state.sessions[idx] = stored;
  }
  closeModal();
  toast('体感已保存。');
  renderRoute();
}

/* ---------------- environment ---------------- */

function openEnvModal() {
  const s = state.settings;
  openModal(`
    ${modalHead('卧室环境', '这些数值只在本地参与环境评分。没有检测仪的项目留空即可。')}
    <div class="field-grid">
      <div class="field"><label for="env-temp">温度 °C</label><input id="env-temp" type="number" inputmode="decimal" step="0.5" min="5" max="40" value="${s.tempC ?? ''}" placeholder="18.5"></div>
      <div class="field"><label for="env-hum">湿度 %</label><input id="env-hum" type="number" inputmode="numeric" step="1" min="0" max="100" value="${s.humidity ?? ''}" placeholder="50"></div>
      <div class="field"><label for="env-co2">CO₂ ppm（可选）</label><input id="env-co2" type="number" inputmode="numeric" step="10" min="300" max="5000" value="${s.co2 ?? ''}" placeholder="780"></div>
      <div class="field"><label for="env-lux">睡前光照 lux（可选）</label><input id="env-lux" type="number" inputmode="decimal" step="0.1" min="0" max="2000" value="${s.lightLux ?? ''}" placeholder="1"></div>
    </div>
    <div class="field" style="margin-top:12px"><label for="env-place">房间标签</label><input id="env-place" type="text" maxlength="24" value="${esc(s.locationName || '')}" placeholder="如 家 · 主卧"></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">取消</button>
      <button class="btn btn-primary" data-action="save-env">保存</button>
    </div>
    <p class="modal-note">建议区间：温度 16–19°C，湿度 40–60%，CO₂ &lt; 1000 ppm，睡前光照 &lt; 5 lux。噪音由麦克风在整夜自动记录。</p>
  `);
}

async function saveEnvModal() {
  const read = (id) => {
    const v = $(id)?.value?.trim();
    if (v === '' || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  state.settings.tempC = read('#env-temp');
  state.settings.humidity = read('#env-hum');
  state.settings.co2 = read('#env-co2');
  state.settings.lightLux = read('#env-lux');
  state.settings.locationName = $('#env-place')?.value?.trim() || '';
  await store.saveSettings(state.settings);
  closeModal();
  toast('卧室环境已更新。');
  renderRoute();
}

async function doWeather(btn) {
  if (!state.settings.weatherEnabled) {
    toast('先到设置里允许「主动获取室外天气」。');
    return;
  }
  const old = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = `${icon('refresh')} 定位中…`; }
  try {
    const pos = await geolocate();
    if (btn) btn.innerHTML = `${icon('cloud')} 取天气…`;
    const w = await fetchWeather(pos.lat, pos.lon);
    state.settings.weather = w;
    if (!state.settings.locationName) state.settings.locationName = '当前位置';
    await store.saveSettings(state.settings);
    toast(`室外 ${w.tempMin}–${w.tempMax}°C · ${w.label}`);
    if (!['settings', 'tonight'].includes(parseRoute().page)) {
      // 当前在报告页：只更新设置，不跳转。
    } else renderRoute();
  } catch (err) {
    toast(err.message || '天气获取失败。', true);
    if (btn) { btn.disabled = false; btn.innerHTML = old; }
  }
}

/* ---------------- settings ---------------- */

async function onSettingChange(e) {
  const el = e.target.closest('[data-setting]');
  if (!el) return;
  const key = el.dataset.setting;
  let value;
  if (el.type === 'checkbox') value = el.checked;
  else if (el.type === 'number' || el.type === 'range') value = el.value === '' ? null : Number(el.value);
  else value = el.value;
  if (key === 'splOffset') {
    if (!Number.isFinite(value)) value = 95;
    value = Math.max(70, Math.min(120, value));
    el.value = value;
  }
  state.settings[key] = value;
  await store.saveSettings(state.settings);
  if (key === 'keepClips' && state.sleeping && state.engine) state.engine.setKeepClips(value);
  if (key === 'keepClips' || key === 'weatherEnabled' || key === 'useMijia' || key === 'useWatchSleep') toast('设置已保存。');
  if ((key === 'useMijia' || key === 'useWatchSleep') && value) {
    refreshIntegrations({ rerender: true, force: true });
  }
}

/* ---------------- delete / clear / export ---------------- */

function confirmDeleteSession(id) {
  if (!id) return;
  openModal(`
    ${modalHead('删除这条记录？', '对应的声音片段也会一起删除，无法恢复。')}
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">取消</button>
      <button class="btn btn-danger" data-action="confirm-delete-session" data-id="${esc(id)}">删除</button>
    </div>
  `);
}

async function doDeleteSession(id) {
  await store.deleteSession(id);
  state.sessions = state.sessions.filter((s) => s.id !== id);
  closeModal();
  toast('记录已删除。');
  navigate('#/history');
}

function confirmClearData() {
  openModal(`
    ${modalHead('清空全部记录？', '所有睡眠报告、声音片段和未完成记录都会从本机删除。设置会保留。')}
    <div class="env-note" style="border-color:rgba(255,127,150,.3);background:rgba(255,127,150,.07)">${icon('trash')}<span>这个操作不能撤销。如果只是想省空间，可以先导出 JSON 备份。</span></div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="close-modal">取消</button>
      <button class="btn btn-danger" data-action="confirm-clear-data">确认清空</button>
    </div>
  `);
}

async function confirmClearDataAction() {
  await store.clearSessions();
  state.sessions = [];
  closeModal();
  toast('本机记录已清空。');
  navigate('#/tonight');
}

async function exportData() {
  try {
    const data = await store.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    a.href = url;
    a.download = `眠声-睡眠记录-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`已导出 ${data.sessions.length} 条记录。`);
  } catch (e) {
    toast('导出失败：' + e.message, true);
  }
}

/* ---------------- recovery ---------------- */

function showRecoverModal(active) {
  if (state.sleeping) return;
  const elapsed = active.durationSec || Math.max(0, (Date.now() - active.startedAt) / 1000);
  openModal(`
    ${modalHead('发现一段没结束的记录', `从 ${new Date(active.startedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 开始，约 ${formatClock(elapsed)}。可能是浏览器被关闭或手机重启了。`)}
    <div class="consent-list">
      <div class="consent-item"><span class="consent-ico">${icon('report')}</span><div><b>生成报告</b><p>用已经保存的片段估算这一晚，缺失的部分会标注为“未记录”。</p></div></div>
      <div class="consent-item"><span class="consent-ico">${icon('trash')}</span><div><b>丢弃</b><p>删除这段未完成的记录。不会影响之前的报告。</p></div></div>
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="recover-discard">丢弃</button>
      <button class="btn btn-primary" data-action="recover-finalize">生成报告</button>
    </div>
  `);
}

async function recoverFinalize() {
  const active = state.activeSnapshot;
  if (!active) return;
  const last = active.epochs?.length ? Math.max(...active.epochs.map((e) => e.t + 30)) : 0;
  const session = {
    ...active,
    endedAt: active.startedAt + Math.max(last, 1) * 1000,
    durationSec: Math.max(last, 1),
    subjective: null
  };
  state.activeSnapshot = null;
  closeModal({ silent: true });
  try {
    const report = await finalizeSession(session);
    state.sessions = [report, ...state.sessions.filter((s) => s.id !== report.id)];
    toast('未完成的记录已整理成报告。');
    navigate(`#/report/${report.id}`);
  } catch (e) {
    toast('恢复失败：' + e.message, true);
  }
}

async function recoverDiscard() {
  state.activeSnapshot = null;
  await store.clearActive();
  closeModal();
  toast('已丢弃未完成的记录。');
}

/* ---------------- clip playback ---------------- */

function playClip(id) {
  const url = state.clipUrls.get(id);
  if (!url) return;
  const audio = new Audio(url);
  audio.play().catch(() => toast('播放失败。', true));
  toast(`播放 ${state.clipMeta.get(id)?.label || '声音片段'}…`);
}

/* ---------------- modal ---------------- */

function modalHead(title, subtitle = '') {
  return `<div class="modal-head"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><button class="modal-close" data-action="close-modal" aria-label="关闭">${icon('close')}</button></div>`;
}

function openModal(html, { wide = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-backdrop" data-action="modal-backdrop"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">${html}</div></div>`;
  document.body.classList.add('modal-open');
  hydrateIcons(root);
  setTimeout(() => {
    const first = root.querySelector('input, select, .btn-primary') || root.querySelector('.modal-close');
    first?.focus({ preventScroll: true });
  }, 80);
}

function closeModal({ silent = false } = {}) {
  const root = $('#modal-root');
  if (!root.innerHTML) return;
  root.innerHTML = '';
  document.body.classList.remove('modal-open');
  if (!silent) { /* hook for future */ }
}

/* ---------------- install / fullscreen ---------------- */

async function installApp() {
  if (state.installPrompt) {
    state.installPrompt.prompt();
    const choice = await state.installPrompt.userChoice;
    if (choice.outcome === 'accepted') toast('正在安装…');
    state.installPrompt = null;
    const btn = $('#install-btn');
    if (btn) btn.hidden = true;
    if (parseRoute().page === 'settings') renderRoute();
    return;
  }
  openModal(`
    ${modalHead('安装到桌面', '安装后可以全屏打开，像原生 App 一样，不需要每次输入网址。')}
    <div class="consent-list">
      <div class="consent-item"><span class="consent-ico">${icon('phone')}</span><div><b>Android / Chrome</b><p>地址栏右侧的菜单 →「安装应用」或「添加到主屏幕」。</p></div></div>
      <div class="consent-item"><span class="consent-ico">${icon('phone')}</span><div><b>iPhone / Safari</b><p>底部分享按钮 →「添加到主屏幕」。iOS 的屏幕常亮和后台录音限制更严格，建议插电并保持页面在前台。</p></div></div>
      <div class="consent-item"><span class="consent-ico">${icon('lock')}</span><div><b>需要 HTTPS</b><p>手机浏览器只在 HTTPS 页面允许麦克风。电脑 localhost 也可以。</p></div></div>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `);
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement || null;
}

/** 全屏状态变化后同步所有入口的图标、标签和 body class。 */
function syncFullscreenUI() {
  const on = Boolean(fullscreenElement());
  document.body.classList.toggle('is-fullscreen', on);
  $$('[data-action="fullscreen"]').forEach((btn) => {
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? '退出全屏' : '进入全屏');
    if (btn.hasAttribute('title')) btn.setAttribute('title', on ? '退出全屏（F / Esc）' : '全屏（F）');
    const holder = btn.querySelector('[data-icon]');
    const wanted = on ? 'collapse' : 'expand';
    if (holder && holder.dataset.icon !== wanted) {
      holder.dataset.icon = wanted;
      delete holder.dataset.iconDone;
      holder.innerHTML = '';
    }
  });
  hydrateIcons(document);
}

async function toggleFullscreen() {
  try {
    if (fullscreenElement()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
      if (exit) await exit.call(document);
    } else {
      const el = document.documentElement;
      const request = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
      if (!request) {
        toast('这个浏览器不支持网页全屏。iPhone 请先「添加到主屏幕」，从桌面图标打开就是全屏。', true);
        syncFullscreenUI();
        return;
      }
      try {
        await request.call(el, { navigationUI: 'hide' });
      } catch {
        await request.call(el); // 旧版 Safari 不接受选项参数
      }
    }
  } catch (e) {
    console.warn('fullscreen failed', e);
    toast('没能切换全屏。可以试试点浏览器菜单里的全屏，或把应用安装到桌面。', true);
  }
  // fullscreenchange 是异步的，这里再兜底同步一次。
  setTimeout(syncFullscreenUI, 80);
}

/* ---------------- wake lock / battery / time ---------------- */

async function acquireWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try {
    if (state.wakeLock && !state.wakeLock.released) return;
    state.wakeLock = await navigator.wakeLock.request('screen');
    state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
  } catch (e) {
    console.warn('wake lock failed', e);
  }
}

function releaseWakeLock() {
  try { state.wakeLock?.release(); } catch { /* noop */ }
  state.wakeLock = null;
}

function currentSensor() {
  const m = state.mijia;
  return m?.ok && m.sensor ? m.sensor : null;
}

/** 米家人在传感器的光照读数（带房间信息）；没连上就是 null。 */
function currentLight() {
  const m = state.mijia;
  return m?.ok && m.light && Number.isFinite(Number(m.light.lux)) ? m.light : null;
}

async function sampleMijia() {
  if (!state.settings.useMijia || state.mijiaBusy) return null;
  state.mijiaBusy = true;
  try {
    const r = await fetchMijiaEnvironment({ refresh: true });
    if (!r?.ok || !r.sensor) return null;
    state.mijia = r;
    if (!state.sleeping || !state.session) return r;
    const sensor = r.sensor;
    const env = state.session.environment;
    env.tempC = sensor.temperatureC;
    env.humidity = sensor.humidity;
    env.source = {
      ...(env.source || {}),
      tempHumidity: {
        provider: 'mijia',
        name: sensor.name,
        room: sensor.room,
        updatedAt: sensor.updatedAt
      }
    };
    env.series = env.series || [];
    const t = Math.max(0, (Date.now() - state.startedAt) / 1000);
    const last = env.series[env.series.length - 1];
    if (!last || t - last.t >= 60) {
      env.series.push({ t, tempC: sensor.temperatureC, humidity: sensor.humidity, at: sensor.updatedAt || Date.now() });
      if (env.series.length > 400) env.series.splice(0, env.series.length - 400);
    } else {
      last.tempC = sensor.temperatureC;
      last.humidity = sensor.humidity;
      last.at = sensor.updatedAt || Date.now();
    }
    // 光照：记最低值。开始守夜时往往还开着灯，关灯后读到的那次才是真正的「睡前光照」。
    const light = r.light;
    if (light && Number.isFinite(Number(light.lux))) {
      env.source = {
        ...(env.source || {}),
        light: { provider: 'mijia', name: light.name, room: light.room, updatedAt: light.updatedAt }
      };
      env.lightLux = env.lightLux == null ? light.lux : Math.min(Number(env.lightLux), Number(light.lux));
    }
    return r;
  } finally {
    state.mijiaBusy = false;
  }
}

function startSensorPolling(session) {
  stopSensorPolling();
  if (!state.settings.useMijia) return;
  const initial = currentSensor();
  const stale = !initial || (Date.now() - (initial.updatedAt || 0) > 10 * 60 * 1000);
  if (stale) sampleMijia().catch(() => {});
  state.sensorTimer = setInterval(() => {
    if (state.sleeping) sampleMijia().catch(() => {});
  }, 5 * 60 * 1000);
}

function stopSensorPolling() {
  if (state.sensorTimer) {
    clearInterval(state.sensorTimer);
    state.sensorTimer = null;
  }
}

async function startLightSensor(session) {
  // 米家人在传感器已经给了房间光照，就不再用手机的环境光传感器
  //（它测的是手机背面、且多数机型根本没有这个 API）。
  if (state.settings.useMijia && currentLight()) return;
  if (!('AmbientLightSensor' in window)) return;
  try {
    const sensor = new AmbientLightSensor({ frequency: 1 });
    sensor.addEventListener('reading', () => {
      if (!state.sleeping || !state.session) return;
      const env = state.session.environment;
      if (env.source?.light) return; // 米家已经接管，别覆盖
      const lux = Number(sensor.illuminance);
      if (Number.isFinite(lux)) env.lightLux = Math.round(lux * 10) / 10;
    });
    sensor.start();
    state.lightSensor = sensor;
  } catch {
    // 大多数桌面浏览器没有环境光传感器；有则用，没有就用手填。
  }
}

function stopLightSensor() {
  try { state.lightSensor?.stop(); } catch { /* noop */ }
  state.lightSensor = null;
}

async function setupBattery() {
  if (!navigator.getBattery) {
    const el = $('#sleep-battery');
    if (el) el.innerHTML = `${icon('battery')} 电量未知 · 建议插电`;
    return;
  }
  try {
    state.battery = await navigator.getBattery();
    if (!state.batteryListeners) {
      state.battery.addEventListener('levelchange', updateBatteryUI);
      state.battery.addEventListener('chargingchange', updateBatteryUI);
      state.batteryListeners = true;
    }
    updateBatteryUI();
  } catch { /* noop */ }
}

function updateBatteryUI() {
  const el = $('#sleep-battery');
  if (!el || !state.battery) return;
  const pct = Math.round(state.battery.level * 100);
  const charging = state.battery.charging;
  el.classList.toggle('low', !charging && pct < 25);
  el.innerHTML = `${icon('battery')} ${pct}% · ${charging ? '充电中' : '未充电'}`;
}

function formatHMS(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/* ---------------- mic test ---------------- */

async function startMicTest() {
  stopMicTest();
  const panel = $('#mic-test-panel');
  if (panel) panel.hidden = false;
  if (!AudioEngine.secure()) {
    toast('麦克风只能在 HTTPS 或 localhost 下测试。', true);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(analyser);
    const td = new Float32Array(analyser.fftSize);
    const start = Date.now();
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(td);
      let sum = 0;
      for (const v of td) sum += v * v;
      const rms = Math.sqrt(sum / td.length);
      const db = 20 * Math.log10(Math.max(rms, 1e-7));
      const width = Math.max(2, Math.min(100, (db + 90) / 70 * 100));
      const fill = $('#mic-meter-fill');
      if (fill) fill.style.width = `${width}%`;
      const text = $('#mic-test-text');
      if (text) text.textContent = `${db.toFixed(1)} dBFS · ${db > -35 ? '很响' : db > -60 ? '正常说话' : '很安静'}`;
      if (Date.now() - start > 5000) stopMicTest();
    }, 100);
    state.micTest = { stream, ctx, timer };
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? '麦克风权限被拒绝。' : '麦克风测试失败。', true);
  }
}

function stopMicTest() {
  const t = state.micTest;
  if (!t) return;
  clearInterval(t.timer);
  try { t.stream.getTracks().forEach((x) => x.stop()); } catch { /* noop */ }
  try { t.ctx.close(); } catch { /* noop */ }
  state.micTest = null;
  const text = $('#mic-test-text');
  if (text) text.textContent = '测试结束。电平条能随声音变化就说明麦克风正常。';
}

/* ---------------- static content modals ---------------- */

function openMethodology() {
  openModal(`
    ${modalHead('评分怎么算', '把一晚拆成 30 秒片段，再用五块可解释的指标拼成 100 分。')}
    <div class="modal-section">
      <h3>睡眠参考分（100）</h3>
      <div class="advice-list">
        <div class="advice info"><span class="advice-mark">30</span><div><h4>时长 · 30 分</h4><p>以 7.5 小时为满分区，过短扣分，长期超过 9 小时也轻微扣分。</p></div></div>
        <div class="advice info"><span class="advice-mark">25</span><div><h4>睡眠效率 · 25 分</h4><p>估算睡眠时间 ÷ 卧床时间。90% 以上满分，60% 以下为 0。</p></div></div>
        <div class="advice info"><span class="advice-mark">20</span><div><h4>连续性 · 20 分</h4><p>入睡后清醒时间（WASO）与持续 ≥5 分钟的夜醒次数。短暂翻身不算夜醒。</p></div></div>
        <div class="advice info"><span class="advice-mark">15</span><div><h4>打鼾 · 15 分</h4><p>打鼾时间占估算睡眠的比例。超过 40% 为 0，特别长的连续打鼾额外扣分。</p></div></div>
        <div class="advice info"><span class="advice-mark">10</span><div><h4>环境 · 10 分</h4><p>噪音、温度、湿度、CO₂、睡前光照的加权结果，缺失项不参与。</p></div></div>
      </div>
    </div>
    <div class="modal-section">
      <h3>环境参考区间</h3>
      <p class="tiny muted" style="line-height:1.85">噪音：卧室夜间 ≤30 dB(A)，峰值尽量 ≤45 dB(A)（WHO 1999/2018 社区噪音指南）。温度：16–19°C。湿度：40–60%。CO₂：<1000 ppm，越低越接近通风良好。光照：睡前 <5 lux。<br>这些是人群参考值，个体偏好和习惯会不同；分数用来观察自己的变化。</p>
    </div>
    <div class="modal-section">
      <h3>为什么不能做睡眠分期</h3>
      <p class="tiny muted" style="line-height:1.85">N1/N2/N3/REM 需要脑电、眼电和肌电。单靠麦克风只能推断“像睡着的安静片段”和声音事件，不能可靠区分浅睡、深睡和 REM。因此报告只给出睡/醒与连续性估计，不展示虚假的“深睡比例”。</p>
    </div>
    <div class="modal-section">
      <h3>参考</h3>
      <p class="tiny muted" style="line-height:1.9">
        AASM Sleep Scoring Manual（30 秒 epoch、WASO、觉醒定义）<br>
        WHO Environmental Noise Guidelines for the European Region (2018)<br>
        WHO Community Noise Guidelines (1999)：卧室 LAeq 30 dB / LAmax 45 dB<br>
        Sleep Foundation：卧室温度 15.6–19.4°C、湿度 30–50%<br>
        “End-to-End Sleep Staging Using Nocturnal Sounds from Microphone Chips for Mobile Devices”, Nature and Science of Sleep, 2022
      </p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

function openWatchHelp() {
  openModal(`
    ${modalHead('手表授权 / 同步', '眠声通过本机 Node 桥只读 Mi Fitness 云端的睡眠记录；token 不进入浏览器。')}
    <div class="modal-section">
      <h3>先让手表同步</h3>
      <p class="tiny muted" style="line-height:1.9">打开手机的「小米运动健康 / Mi Fitness」→ 设备 → 同步。手表不会实时上传睡眠，通常早上同步一次后，云端才有完整的一晚。<br>同步完成后回到这里点「刷新」。</p>
    </div>
    <div class="modal-section">
      <h3>如果显示未授权</h3>
      <p class="tiny muted" style="line-height:1.9">token 过期时需要重新扫一次码。在电脑上运行：</p>
      <pre class="code-block">cd D:\\zjc20\\Documents\\deepseek\\deskclock
.\\venv\\Scripts\\python.exe tools\\watch_login.py</pre>
      <p class="tiny muted" style="line-height:1.9">然后用米家/小米账号扫码。二维码会写到 <code>runtime\\watch-qr.png</code>，token 写到 <code>runtime\\watch-token.json</code>。眠声不会把 token 发给浏览器。</p>
    </div>
    <div class="modal-section">
      <h3>为什么要绕开亲友接口</h3>
      <p class="tiny muted" style="line-height:1.9">公开的 mi-fitness SDK 只提供“亲友”数据路径，读自己的 UID 会报 FamilyMemberNotFound。这里直接调用 Mi Fitness App 使用的自身数据端点 <code>get_fitness_data_by_time</code>，只读 <code>key=sleep</code>，不写任何数据。</p>
    </div>
    <div class="modal-section">
      <h3>隐私边界</h3>
      <p class="tiny muted" style="line-height:1.9">手表记录只落在本机 IndexedDB 和这份 token 文件里。手机通过 Tailscale/HTTPS 访问时，数据走你指定的反代，不经过眠声的第三方服务器（也没有这样的服务器）。</p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

function openAbout() {
  openModal(`
    ${modalHead('眠声使用说明', '一个本地优先的睡眠声音日记。')}
    <div class="modal-section">
      <h3>怎么用</h3>
      <p class="tiny muted" style="line-height:1.9">睡前把手机插电，放在床头，麦克风不要被被子或枕头挡住；点「开始今晚」，允许麦克风，调低亮度再点「熄灯」。点右上角的全屏按钮（电脑也可以按 F）可以隐藏浏览器地址栏；iPhone 的 Safari 不支持网页全屏，把应用「添加到主屏幕」后从桌面打开才是全屏。早上点「结束」，回答一个晨起体感，就会生成报告。</p>
    </div>
    <div class="modal-section">
      <h3>它会记录什么</h3>
      <p class="tiny muted" style="line-height:1.9">每 100 ms 的响度、低频/中频/高频能量、过零率与削波比例；每 30 秒汇总成片段。默认不保存整夜音频。打开「保留声音片段」后，只保存事件附近几秒的 8 kHz WAV，最多 8 段。</p>
    </div>
    <div class="modal-section">
      <h3>手机上的限制</h3>
      <p class="tiny muted" style="line-height:1.9">浏览器不是原生录音机。锁屏、系统省电、其它应用抢占麦克风都可能让录音中断。请保持屏幕常亮并插电；iOS 的限制通常比 Android 更严格。若需要临床级记录，请使用经过验证的睡眠监测设备。</p>
    </div>
    <div class="modal-section">
      <h3>隐私</h3>
      <p class="tiny muted" style="line-height:1.9">没有账号和服务器。报告存在浏览器 IndexedDB。唯一的外部请求是你主动点「室外天气」时向 Open-Meteo 发送经纬度；不授权定位就不请求。导出 JSON 由你自己保存。</p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

/* ---------------- sky ---------------- */

let sky = { canvas: null, ctx: null, stars: [], raf: 0, w: 0, h: 0, reduced: false };

function startSky() {
  const canvas = $('#stars');
  if (!canvas) return;
  sky.canvas = canvas;
  sky.ctx = canvas.getContext('2d');
  sky.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  resizeSky();
  sky.stars = Array.from({ length: 120 }, () => ({
    x: Math.random(), y: Math.random(), r: Math.random() * 1.35 + 0.25,
    p: Math.random() * Math.PI * 2, s: 0.2 + Math.random() * 0.8,
    gold: Math.random() < 0.12
  }));
  if (sky.reduced) drawSky(0);
  else loopSky();
}

function resizeSky() {
  const c = sky.canvas;
  if (!c) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  sky.w = window.innerWidth;
  sky.h = window.innerHeight;
  c.width = Math.floor(sky.w * dpr);
  c.height = Math.floor(sky.h * dpr);
  c.style.width = sky.w + 'px';
  c.style.height = sky.h + 'px';
  sky.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (sky.reduced) drawSky(0);
}

function loopSky(t = 0) {
  if (state.sleeping) { sky.raf = 0; return; }
  drawSky(t / 1000);
  sky.raf = requestAnimationFrame(loopSky);
}

function drawSky(t) {
  const { ctx, w, h, stars } = sky;
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  for (const s of stars) {
    const tw = 0.55 + 0.45 * Math.sin(t * s.s + s.p);
    ctx.globalAlpha = tw * 0.8;
    ctx.fillStyle = s.gold ? '#e8c47a' : '#dfe8ff';
    ctx.beginPath();
    ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/* ---------------- toast ---------------- */

let toastTimer = 0;
function toast(msg, isError = false) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 4600 : 3000);
}

/* ---------------- sleep wave ---------------- */

function drawSleepWave() {
  const canvas = $('#sleep-wave');
  if (!canvas || !state.sleeping) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = canvas.clientWidth || 420;
  const ch = canvas.clientHeight || 70;
  if (canvas.width !== Math.floor(cw * dpr) || canvas.height !== Math.floor(ch * dpr)) {
    canvas.width = Math.floor(cw * dpr);
    canvas.height = Math.floor(ch * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const barW = 2;
  const gap = 3;
  const total = Math.max(1, Math.floor(cw / (barW + gap)));
  const values = state.wave.slice(-total);
  const offset = Math.max(0, total - values.length);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const norm = Math.max(0.05, Math.min(1, (v.dba - 22) / 45));
    const bh = 4 + norm * (ch - 16);
    const x = (offset + i) * (barW + gap);
    const color = v.label === 'snore' ? '232,196,122' : v.label === 'movement' ? '155,140,240' : v.label === 'noise' ? '240,160,122' : '111,214,195';
    const grad = ctx.createLinearGradient(0, ch - bh, 0, ch);
    grad.addColorStop(0, `rgba(${color},.85)`);
    grad.addColorStop(1, `rgba(${color},.08)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    const r = 1.3;
    const x0 = x, y0 = ch - bh, w0 = barW, h0 = bh;
    ctx.roundRect ? ctx.roundRect(x0, y0, w0, h0, r) : ctx.rect(x0, y0, w0, h0);
    ctx.fill();
  }
}

/* ---------------- service worker ---------------- */

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (!location.protocol.startsWith('http')) return;
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

/* ---------------- test hooks ---------------- */

window.__miansheng = {
  state,
  beginSleep,
  finishSleep,
  finalizeSession,
  buildDemoReport,
  analyzeNight,
  sleepScore,
  buildAdvice,
  store
};

document.addEventListener('DOMContentLoaded', boot, { once: true });
if (document.readyState !== 'loading') boot();
