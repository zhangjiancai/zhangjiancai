/* app.js — 路由、会话生命周期、录音管道、弹窗与所有交互。 */
import { AudioEngine } from './audio-engine.js';
import { OnlineFeatures } from './features.js';
import { analyzeNight, formatClock, LABELS } from './analysis.js';
import { buildAdvice, compareWithSubjective, sleepScore } from './scoring.js';
import { buildDemoReport } from './demo.js';
import { icon, hydrateIcons } from './icons.js';
import { esc, qualityLabel } from './charts.js';
import * as store from './storage.js';
import { fetchWeather, geolocate } from './weather.js';
import { encodeWavBlob, slicePcm } from './wav.js';
import { fetchIntegrationStatus, fetchMijiaEnvironment, fetchWatchSleep } from './integrations.js';
import { findOngoingWatchSleep, fuseWatch, matchWatchRecord, watchRecordKey } from './fusion.js';
import { renderHistory, renderReport, renderSettings, renderSleepScreen, renderTonight } from './views.js?v=1.3.0';
import { applyConfidence } from './confidence.js';
import {
  CAPTURE_SECONDS, MODEL_CLASSES, MODEL_LABEL_NAMES, MIN_SAMPLES_PER_CLASS,
  SoundModel, describeTrainingSamples, featureVector, trainSoundModel
} from './sound-model.js';
import { fetchWechatStatus, sendWechatReport } from './wechat.js';
import { renderReportPng } from './report-image.js';
import { buildWechatSummary } from './report-summary.js';
import {
  isBackgroundWorker, fetchBackgroundStatus, fetchBackgroundSettings, saveBackgroundSettings,
  fetchBackgroundReports, acknowledgeBackgroundReport, postBackgroundReport, postMorningReportCandidate,
  setForegroundLease, clearForegroundLeaseSoon, BACKGROUND_SETTING_KEYS
} from './background.js?v=1.3.0';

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
  wechat: null,
  model: null,
  samples: [],
  training: null,
  pushBusy: false,
  autoWatchBusy: false,
  autoWatchTimer: null,
  workerMode: false,
  background: null,
  backgroundSettingsVersion: 0,
  backgroundReady: false,
  backgroundError: null,
  backgroundWatch: null,
  backgroundTimer: null,
  backgroundSig: '',
  backgroundImportBusy: false,
  backgroundExportBusy: false,
  backgroundExportPending: false,
  backgroundLastReportId: '',
  backgroundRecoveredIds: [],
  backgroundLeaseTimer: null,
  foregroundTabId: '',
  foregroundLeaseSessionId: '',
  integrationBusy: false,
  mijiaBusy: false,
  sensorTimer: null
};

/* ---------------- boot & routing ---------------- */

async function boot() {
  if (booted) return;
  booted = true;
  if (isBackgroundWorker(location.search)) {
    await bootBackgroundWorker();
    return;
  }
  state.foregroundTabId = store.uid('tab');
  state.settings = await store.getSettings();
  await bootstrapBackgroundSettings();
  state.sessions = (await store.listSessions()).filter((s) => !s.isDemo);
  try {
    const rawModel = await store.getModel();
    state.model = rawModel ? new SoundModel(rawModel) : null;
  } catch (e) {
    console.warn('saved sound model invalid, ignored', e);
    state.model = null;
  }
  state.samples = await store.listSamples();
  updateTopDate();
  wireGlobal();
  startSky();
  registerSW();
  setupBattery();
  await renderRoute();
  refreshIntegrations({ rerender: true }).catch(() => {});
  startAutoWatchPolling();
  startBackgroundIntegration();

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
    syncPushButtons();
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
      watch: state.watch,
      model: state.model?.raw || null,
      samples: describeTrainingSamples(state.samples),
      wechat: state.wechat,
      background: state.background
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
      watch: state.watch,
      wechat: state.wechat,
      background: state.background
    });
    hydrateIcons(view);
    document.title = '眠声 · 睡眠声音日记';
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
      const [m, w, wc] = await Promise.all([
        state.settings.useMijia ? fetchMijiaEnvironment({ refresh: force }) : Promise.resolve(null),
        state.settings.useWatchSleep ? fetchWatchSleep({ days: 7, refresh: force }) : Promise.resolve(null),
        fetchWechatStatus()
      ]);
      state.mijia = m;
      state.watch = w;
      state.wechat = wc;
    } else {
      state.mijia = null;
      state.watch = null;
      state.wechat = await fetchWechatStatus();
    }
  } finally {
    state.integrationBusy = false;
  }
  if (rerender && !state.sleeping && ['tonight', 'settings'].includes(parseRoute().page)) {
    renderRoute();
  }
  syncPushButtons();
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
    if (!document.hidden && state.sleeping) { acquireWakeLock(); pulseForegroundLease(); }
    if (!document.hidden && !state.sleeping && !state.workerMode) {
      refreshBackgroundState({ importReports: true }).catch(() => {});
    }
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
    case 'help': openHelp(el.dataset.help); break;
    case 'privacy': openHelp('privacy'); break;
    case 'push-report': pushReportFromButton(el.dataset.id); break;
    case 'open-model': openSoundModel(); break;
    case 'train-capture': captureTrainingSample(el.dataset.class); break;
    case 'train-all': trainPersonalModel(); break;
    case 'train-reset': confirmResetModel(); break;
    case 'train-reset-confirm': resetPersonalModel(); break;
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
  if (state.background?.recording) {
    toast('本机后台正在守夜，到起床时间会自动结束并生成报告。');
    return;
  }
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

async function beginSleep({ testEpochSec = 30, trigger = 'manual', watchTrigger = null } = {}) {
  if (state.sleeping || state.starting) return false;
  if (!state.workerMode && state.background?.recording) {
    toast('本机后台正在守夜，到起床时间会自动结束并生成报告。');
    return false;
  }
  if (!AudioEngine.secure()) {
    toast('麦克风只能在 HTTPS 或 localhost 下使用。', true);
    return false;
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
    const useModel = !!(state.model?.usable && state.settings.soundModelEnabled !== false);
    const session = {
      id: store.uid('night'),
      startedAt,
      endedAt: null,
      durationSec: 0,
      epochs: [],
      events: [],
      manualWakes: [],
      startedBy: trigger,
      backgroundWatch: state.workerMode && state.backgroundWatch
        ? { key: state.backgroundWatch.key, endAt: state.backgroundWatch.endAt }
        : null,
      watchTrigger: watchTrigger ? {
        sid: watchTrigger.sid || '', bedtime: watchTrigger.bedtime, wakeUp: watchTrigger.wakeUp,
        key: watchRecordKey(watchTrigger)
      } : null,
      recognition: {
        engine: useModel ? 'rules+personal-model' : 'rules',
        modelCreatedAt: useModel ? state.model.raw.createdAt : null,
        cvMacroF1: useModel ? state.model.raw.training?.cvMacroF1 : null
      },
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
    state.backgroundError = null;
    state.features = new OnlineFeatures({
      sampleRate: info.sampleRate || 48000,
      splOffset: Number(state.settings.splOffset) || 95,
      epochSec: testEpochSec,
      model: useModel ? state.model : null,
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
    if (!state.workerMode) startForegroundLease(session.id);
    state.settings.onboarded = true;
    store.saveSettings(state.settings);
    saveActiveSnapshot();
    toast(trigger === 'watch'
      ? '手表显示已入睡，已自动开始记录。'
      : trigger === 'schedule'
        ? state.workerMode
          ? '到睡眠窗口了，后台已自动开始守夜。'
          : '到睡眠窗口了，已自动开始记录。明早按「结束」看报告。'
      : testEpochSec === 30 ? '开始守夜。明早按「结束」看报告。' : `测试模式：${testEpochSec} 秒一个分析片段`);
    return true;
  } catch (err) {
    state.starting = false;
    try { await engine.stop(); } catch { /* noop */ }
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('moon')} 重试`; }
    const msg = err?.name === 'NotAllowedError'
      ? '麦克风权限被拒绝。请在浏览器地址栏的权限设置里允许麦克风，再试一次。'
      : err?.name === 'NotFoundError'
        ? '没有找到麦克风。请检查设备是否连接。'
        : (err?.message || '麦克风启动失败。');
    toast(trigger === 'schedule' || trigger === 'watch' ? `自动开始失败：${msg}` : msg, true);
    if (state.workerMode) state.backgroundError = msg;
    if ($('.modal-backdrop')) {
      const note = $('.modal-backdrop .env-note');
      if (note) note.innerHTML = `${icon('info')}<span>${esc(msg)}</span>`;
    }
    return false;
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
      quiet: '安静',
      snore: '检测到打鼾',
      voice: '检测到人声 / 咳嗽',
      movement: '翻身 / 体动',
      noise: '环境声'
    };
    const breath = state.features?.classifier?.breathEstimate;
    const extra = sec.label === 'quiet' && breath?.confidence > 0.35
      ? ` · 包络周期约 ${Math.round(breath.bpm)} 次/分`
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
  if (!['snore', 'noise', 'movement', 'voice'].includes(event.type)) return;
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
  if (!state.sleeping || !state.session || state.stopping) return null;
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
  if (!state.workerMode) stopForegroundLease(session.id);
  state.engine = null;
  state.features = null;
  state.session = null;
  state.pcmChunks = [];
  state.pendingClips = [];
  state.clipCount = 0;
  state.stopping = false;
  if (!state.workerMode && !sky.reduced && !sky.raf) loopSky();

  try {
    const report = await finalizeSession(session);
    state.sessions = [report, ...state.sessions.filter((s) => s.id !== report.id)];
    await markOngoingWatchHandled();
    if (state.workerMode) {
      state.backgroundWatch = session.backgroundWatch || state.backgroundWatch;
      await exportBackgroundReport(report);
      // 不在这里单独推微信：早间任务会等 Mi Fitness 手表睡眠记录同步后，
      // 把声音报告与手表/环境合并成一份完整报告再发送，避免先发一份仅声音版本。
    } else {
      navigate(`#/report/${report.id}`);
      toast('报告整理好了。');
      try { await postMorningReportCandidate(report); } catch (e) { console.warn('archive report candidate failed', e); }
      if (state.settings.autoPushWechat) {
        const canPushNow = !!report.watch || state.settings.useWatchSleep === false || new Date().getHours() >= 12;
        if (canPushNow) {
          setTimeout(() => { pushReportToWechat(report, { auto: true }).catch(() => {}); }, 350);
        } else {
          toast('报告已保存；等手表睡眠同步后由早间任务合并成完整报告再发微信。');
        }
      }
      refreshBackgroundState({ importReports: false }).catch(() => {});
    }
    return report;
  } catch (e) {
    console.error(e);
    if (state.workerMode) state.backgroundError = '报告生成失败：' + e.message;
    else toast('报告生成失败：' + e.message, true);
    return null;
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
  applyConfidence(report, {
    model: state.model?.raw || null,
    modelActive: !!(state.model?.usable && state.settings.soundModelEnabled !== false && session.recognition?.engine === 'rules+personal-model')
  });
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
  if (!state.workerMode) syncBackgroundSettings().catch(() => {});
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
    if (!state.workerMode) syncBackgroundSettings().catch(() => {});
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
  if (['keepClips', 'weatherEnabled', 'useMijia', 'useWatchSleep', 'autoRecordWithWatch', 'autoStartAtBedtime', 'soundModelEnabled', 'autoPushWechat'].includes(key)) toast('设置已保存。');
  if ((key === 'useMijia' || key === 'useWatchSleep') && value) {
    refreshIntegrations({ rerender: true, force: true });
  }
  if (key === 'autoRecordWithWatch' && value) {
    setTimeout(() => maybeAutoStartFromWatch().catch(() => {}), 200);
  }
  if (BACKGROUND_SETTING_KEYS.includes(key)) {
    syncBackgroundSettings().then(() => refreshBackgroundState({ importReports: false })).catch(() => {});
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

/* ---------------- 本机后台守夜 ----------------
 * 自动开始/结束由 tools/background-watch.mjs 驱动独立的无头浏览器完成，不依赖此页。
 * 这里的职责只有：同步设置、显示状态、心跳避让，以及把后台生成的报告导入 IndexedDB。
 */

function backgroundErrorText(e) {
  return String(e?.message || e || '本机后台服务不可用').slice(0, 240);
}

function backgroundSettingsPatch(s = {}) {
  return {
    targetBedtime: s.targetBedtime, targetWake: s.targetWake,
    autoStartAtBedtime: s.enabled !== false, tempC: s.tempC, humidity: s.humidity, co2: s.co2,
    lightLux: s.lightLux, splOffset: s.splOffset, keepClips: !!s.keepClips, maxClips: s.maxClips,
    useMijia: s.useMijia !== false, useWatchSleep: s.useWatchSleep !== false,
    autoPushWechat: s.autoPushWechat !== false, locationName: s.locationName || '',
    weather: s.weather || null
  };
}

/** 后台设置是跨页面的唯一作息来源；新设备打开时先采用它，不能用本地默认值覆盖。 */
async function adoptBackgroundSettingsRecord(record) {
  if (state.workerMode || !record?.settings || Number(record.version) <= 0) return false;
  Object.assign(state.settings, backgroundSettingsPatch(record.settings));
  state.backgroundSettingsVersion = Number(record.version);
  await store.saveSettings(state.settings);
  return true;
}

async function bootstrapBackgroundSettings() {
  if (state.workerMode) return false;
  try {
    const record = await fetchBackgroundSettings();
    if (Number(record.version) > 0) {
      await adoptBackgroundSettingsRecord(record);
      state.background = {
        ...(state.background || {}), ok: true, error: null,
        settings: { settings: record.settings, version: record.version, updatedAt: record.updatedAt }
      };
    } else {
      // 第一次升级：把此浏览器已有作息写入本机后台。
      state.background = { ...(state.background || {}), settings: record };
      await syncBackgroundSettings();
    }
    return true;
  } catch (e) {
    state.background = { ...(state.background || {}), ok: false, error: backgroundErrorText(e) };
    return false;
  }
}

async function syncBackgroundSettings() {
  if (state.workerMode) return false;
  try {
    const saved = await saveBackgroundSettings(state.settings);
    state.backgroundSettingsVersion = Number(saved.version);
    state.background = {
      ...(state.background || {}), ok: true, error: null,
      settings: { settings: saved.settings, version: saved.version, updatedAt: saved.updatedAt }
    };
    return true;
  } catch (e) {
    state.background = { ...(state.background || {}), ok: false, error: '本机后台服务未就绪' };
    return false;
  }
}

function shouldRerenderForBackground() {
  if (state.sleeping || state.starting || state.stopping) return false;
  if (!['tonight', 'settings'].includes(parseRoute().page)) return false;
  if ($('.modal-backdrop')) return false;
  const active = document.activeElement;
  if (active && active.matches?.('input, textarea, select, [contenteditable="true"]')) return false;
  return true;
}

function startBackgroundIntegration() {
  if (state.workerMode || state.backgroundTimer) return;
  refreshBackgroundState({ importReports: true }).catch(() => {});
  state.backgroundTimer = setInterval(() => {
    refreshBackgroundState({ importReports: true }).catch(() => {});
  }, 15000);
}

async function refreshBackgroundState({ importReports = true, rerender = false } = {}) {
  if (state.workerMode) return state.background;
  let changed = false;
  try {
    const status = await fetchBackgroundStatus();
    const signature = [
      status.phase, status.recording, status.occurrenceKey, status.startedAt, status.endsAt,
      status.lastError, status.pendingReports, status.settings?.version
    ].join('|');
    if (status.settings && Number(status.settings.version) > Number(state.backgroundSettingsVersion || 0)) {
      try {
        if (await adoptBackgroundSettingsRecord(status.settings)) changed = true;
      } catch { /* 本地保存失败时仍展示后台状态 */ }
    }
    state.background = { ...status, ok: true, error: null };
    if (signature !== state.backgroundSig) {
      state.backgroundSig = signature;
      changed = true;
    }
    if (importReports && Number(status.pendingReports) > 0) {
      if (await importBackgroundReports()) changed = true;
    }
  } catch (e) {
    state.background = { ...(state.background || {}), ok: false, error: backgroundErrorText(e) };
    const signature = `offline:${state.background.error}`;
    if (signature !== state.backgroundSig) {
      state.backgroundSig = signature;
      changed = true;
    }
  }
  if ((changed || rerender) && shouldRerenderForBackground()) renderRoute();
  return state.background;
}

function base64FromArrayBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function backgroundClipsPayload(sessionId) {
  const out = [];
  for (const clip of await store.listClips(sessionId)) {
    if (!clip?.blob) continue;
    const buffer = await clip.blob.arrayBuffer();
    out.push({
      id: clip.id, eventStart: clip.eventStart, at: clip.at, label: clip.label,
      durationSec: clip.durationSec, createdAt: clip.createdAt,
      dataBase64: base64FromArrayBuffer(buffer)
    });
  }
  return out;
}

async function importBackgroundReports() {
  if (state.backgroundImportBusy || state.workerMode) return false;
  state.backgroundImportBusy = true;
  let imported = false;
  try {
    const data = await fetchBackgroundReports();
    for (const item of data.reports || []) {
      const report = item?.report;
      if (!report?.id) continue;
      let existing = state.sessions.find((s) => s.id === report.id);
      if (!existing) {
        existing = await store.getSession(report.id);
        if (!existing) {
          await store.saveSession(report);
          state.sessions = [report, ...state.sessions.filter((s) => s.id !== report.id)];
          imported = true;
        }
      }
      if (existing && report.watch && !existing.watch) {
        // 早间任务在手表同步后把同一份报告合并更新，覆盖之前的仅声音版本。
        const updated = { ...existing, ...report, subjective: report.subjective ?? existing.subjective ?? null };
        await store.saveSession(updated);
        state.sessions = [updated, ...state.sessions.filter((s) => s.id !== report.id)];
        imported = true;
      }
      for (const clip of item.clips || []) {
        if (await store.getClip(clip.id)) continue;
        const binary = atob(clip.dataBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        await store.saveClip({
          id: clip.id, sessionId: report.id, eventStart: clip.eventStart, at: clip.at,
          label: clip.label, durationSec: clip.durationSec, createdAt: clip.createdAt,
          blob: new Blob([bytes], { type: 'audio/wav' })
        });
      }
      if (item.clips?.length) await store.pruneClips(Number(state.settings.maxClips) || 8);
      await acknowledgeBackgroundReport(report.id);
    }
    if (imported) {
      state.sessions.sort((a, b) => b.startedAt - a.startedAt);
      toast('后台守夜的报告已送达。');
    }
  } finally {
    state.backgroundImportBusy = false;
  }
  return imported;
}

async function exportBackgroundReport(report) {
  if (!state.workerMode || !report?.id) return false;
  state.backgroundExportBusy = true;
  state.backgroundLastReportId = report.id;
  try {
    const clips = await backgroundClipsPayload(report.id);
    await postBackgroundReport(report, clips);
    state.backgroundExportPending = false;
    state.backgroundError = null;
    return true;
  } catch (e) {
    state.backgroundExportPending = true;
    state.backgroundError = '报告回传失败：' + backgroundErrorText(e);
    return false;
  } finally {
    state.backgroundExportBusy = false;
  }
}

async function backgroundExportLast() {
  if (!state.backgroundLastReportId) return false;
  const report = state.sessions.find((s) => s.id === state.backgroundLastReportId)
    || await store.getSession(state.backgroundLastReportId);
  return report ? exportBackgroundReport(report) : false;
}

function pulseForegroundLease() {
  if (state.workerMode || !state.sleeping || !state.foregroundTabId) return;
  setForegroundLease({
    active: true, sessionId: state.session?.id || '', tabId: state.foregroundTabId
  }).catch(() => {});
}

function startForegroundLease(sessionId) {
  if (state.workerMode) return;
  if (state.backgroundLeaseTimer) clearInterval(state.backgroundLeaseTimer);
  state.foregroundLeaseSessionId = sessionId;
  pulseForegroundLease();
  state.backgroundLeaseTimer = setInterval(pulseForegroundLease, 30000);
}

function stopForegroundLease(sessionId = '') {
  if (state.workerMode) return;
  if (state.backgroundLeaseTimer) clearInterval(state.backgroundLeaseTimer);
  state.backgroundLeaseTimer = null;
  clearForegroundLeaseSoon({
    active: false, sessionId: sessionId || state.foregroundLeaseSessionId || '',
    tabId: state.foregroundTabId
  });
  state.foregroundLeaseSessionId = '';
}

function backgroundStatusSnapshot() {
  return {
    ready: !!state.backgroundReady,
    workerMode: !!state.workerMode,
    sleeping: !!state.sleeping,
    starting: !!state.starting,
    stopping: !!state.stopping,
    sessionId: state.session?.id || null,
    startedAt: state.sleeping ? state.startedAt : null,
    backgroundWatch: state.backgroundWatch
      ? { key: state.backgroundWatch.key, endAt: state.backgroundWatch.endAt } : null,
    error: state.backgroundError || null,
    recoveredReportIds: [...(state.backgroundRecoveredIds || [])],
    exportPending: !!state.backgroundExportPending,
    exportReportId: state.backgroundLastReportId || null,
    frames: state.engine?.frames || 0,
    updatedAt: Date.now()
  };
}

async function loadBackgroundRuntimeSettings() {
  const record = await fetchBackgroundSettings();
  const s = record.settings;
  Object.assign(state.settings, {
    targetBedtime: s.targetBedtime, targetWake: s.targetWake,
    autoStartAtBedtime: s.enabled !== false, tempC: s.tempC, humidity: s.humidity, co2: s.co2,
    lightLux: s.lightLux, splOffset: s.splOffset, keepClips: !!s.keepClips, maxClips: s.maxClips,
    useMijia: s.useMijia !== false, useWatchSleep: s.useWatchSleep !== false,
    autoPushWechat: s.autoPushWechat !== false, soundModelEnabled: false,
    autoRecordWithWatch: false, weatherEnabled: false, autoStartHandledKey: '', watchAutoHandledKey: '',
    locationName: s.locationName || '', weather: s.weather || null
  });
  state.model = null;
  return s;
}

async function finalizeRecoveredBackground(active) {
  if (!active?.startedAt) return null;
  const last = active.epochs?.length ? Math.max(...active.epochs.map((e) => e.t + 30)) : 0;
  const durationSec = Math.max(last, 1);
  const session = {
    ...active, endedAt: active.startedAt + durationSec * 1000,
    durationSec, subjective: null
  };
  state.activeSnapshot = null;
  try {
    const report = await finalizeSession(session);
    state.sessions = [report, ...state.sessions.filter((s) => s.id !== report.id)];
    state.backgroundWatch = session.backgroundWatch || state.backgroundWatch;
    state.backgroundRecoveredIds.push(report.id);
    await exportBackgroundReport(report);
    return report;
  } catch (e) {
    state.backgroundError = '恢复未完成后台记录失败：' + backgroundErrorText(e);
    return null;
  }
}

async function bootBackgroundWorker() {
  state.workerMode = true;
  document.body.classList.add('background-worker');
  try {
    await loadBackgroundRuntimeSettings();
    await refreshIntegrations({ rerender: false, force: true }).catch(() => {});
    const active = await store.getActive();
    if (active) {
      state.activeSnapshot = active;
      await finalizeRecoveredBackground(active);
    }
  } catch (e) {
    state.backgroundError = backgroundErrorText(e);
    console.warn('background worker boot failed', e);
  } finally {
    state.backgroundReady = true;
  }
}

async function backgroundStart({ key = null, endAt = null } = {}) {
  if (state.sleeping || state.starting) return backgroundStatusSnapshot();
  state.backgroundError = null;
  try {
    await loadBackgroundRuntimeSettings();
    await refreshIntegrations({ rerender: false, force: true }).catch(() => {});
    state.backgroundWatch = key ? { key: String(key), endAt: Number(endAt) || 0 } : null;
    const ok = await beginSleep({ trigger: 'schedule' });
    if (!ok) {
      state.backgroundWatch = null;
      if (!state.backgroundError) state.backgroundError = '守夜启动失败';
    }
  } catch (e) {
    state.backgroundError = backgroundErrorText(e);
    state.backgroundWatch = null;
  }
  return backgroundStatusSnapshot();
}

async function backgroundFinish() {
  if (state.sleeping) await finishSleep(null);
  else if (state.activeSnapshot) await finalizeRecoveredBackground(state.activeSnapshot);
  if (state.backgroundExportPending) await backgroundExportLast();
  if (!state.sleeping) state.backgroundWatch = null;
  return backgroundStatusSnapshot();
}

/* ---------------- 手表自动记录 ---------------- */

function startAutoWatchPolling() {
  if (state.autoWatchTimer) clearInterval(state.autoWatchTimer);
  // 页面在前台时每 90 秒检查一次；后台定时器会被浏览器节流，不保证准点。
  state.autoWatchTimer = setInterval(() => {
    if (!state.sleeping && !state.starting && !state.stopping) {
      maybeAutoStartFromWatch().catch((e) => console.warn('auto watch check failed', e));
    }
  }, 90000);
}

async function markOngoingWatchHandled() {
  try {
    const rec = findOngoingWatchSleep(state.watch?.records || [], Date.now());
    if (rec) {
      state.settings.watchAutoHandledKey = watchRecordKey(rec);
      await store.saveSettings(state.settings);
    }
  } catch { /* 自动记录是可选功能，失败不影响主流程 */ }
}

/**
 * 仅当 Mi Fitness 云端已经返回一条“现在正在进行、且开始不超过 20 分钟”的睡眠记录时，
 * 才开始录音。云端通常晨间才同步；此时不会触发，更不会补录已经过去的夜晚。
 */
async function maybeAutoStartFromWatch({ force = true } = {}) {
  if (!(state.settings.useWatchSleep && state.settings.autoRecordWithWatch)) return false;
  if (state.sleeping || state.starting || state.stopping || state.autoWatchBusy) return false;
  if (document.visibilityState !== 'visible') return false;
  if (state.activeSnapshot) return false;
  if (!state.integrations?.ok) return false;
  state.autoWatchBusy = true;
  try {
    const r = await fetchWatchSleep({ days: 1, refresh: force });
    if (!r?.ok) return false;
    state.watch = r;
    const rec = findOngoingWatchSleep(r.records || [], Date.now());
    if (!rec) return false;
    const key = watchRecordKey(rec);
    if (key === state.settings.watchAutoHandledKey) return false;
    state.settings.watchAutoHandledKey = key;
    await store.saveSettings(state.settings);
    if (!AudioEngine.secure()) {
      toast('手表显示正在睡眠，但当前不是可录音的安全上下文。', true);
      return false;
    }
    toast('手表显示你已入睡，正在自动开始记录。');
    await beginSleep({ trigger: 'watch', watchTrigger: rec });
    return !!state.sleeping;
  } catch (e) {
    console.warn('auto watch start failed', e);
    return false;
  } finally {
    state.autoWatchBusy = false;
  }
}

/* ---------------- 微信报告 ---------------- */

function syncPushButtons() {
  $$('[data-action="push-report"]').forEach((btn) => {
    btn.disabled = !!state.pushBusy;
    btn.innerHTML = state.pushBusy ? '发送中…' : `${icon('send')} 发到微信`;
  });
}

async function pushReportFromButton(id) {
  const report = id === 'demo'
    ? (state.demoReport || (state.demoReport = buildDemoReport()))
    : (state.sessions.find((s) => s.id === id) || await store.getSession(id));
  if (!report) { toast('没有找到这份报告。', true); return; }
  await pushReportToWechat(report, { auto: false });
}

/**
 * 浏览器生成 PNG 与总结 → 本地眠声服务校验并调用已登录的微信桥。
 * 示例报告可以手动发送（图片与摘要都会标注“示例”），但不会自动推送。
 */
async function pushReportToWechat(report, { auto = false } = {}) {
  if (!report) return { ok: false, error: '没有报告' };
  if (state.pushBusy) return { ok: false, error: '正在发送上一份报告' };
  state.pushBusy = true;
  syncPushButtons();
  try {
    let wc = state.wechat;
    if (!wc?.ok || !wc?.configured || !wc?.pushToken) {
      wc = await fetchWechatStatus();
      state.wechat = wc;
    }
    if (!wc?.ok || !wc?.configured || !wc?.pushToken) throw new Error(wc?.error || '本机微信桥未就绪');
    const { blob } = await renderReportPng(report);
    const summary = buildWechatSummary(report);
    const result = await sendWechatReport({
      pngBlob: blob, summary, sessionId: report.id, demo: !!report.isDemo, pushToken: wc.pushToken
    });
    if (!result.ok) throw new Error(result.error || '微信发送失败');
    report.wechatSentAt = result.at || Date.now();
    if (!report.isDemo) {
      const stored = serializeReport(report);
      await store.saveSession(stored);
      const idx = state.sessions.findIndex((s) => s.id === stored.id);
      if (idx >= 0) state.sessions[idx] = stored;
      try { await postMorningReportCandidate(stored); } catch { /* 归档失败不影响手动发送 */ }
    }
    toast(report.isDemo ? '示例报告已发到微信，已标注“示例”。' : '睡眠报告已发到微信。');
    return { ok: true, ...result };
  } catch (e) {
    const message = String(e?.message || e).slice(0, 240);
    toast(`微信发送失败：${message}`, true);
    return { ok: false, error: message };
  } finally {
    state.pushBusy = false;
    syncPushButtons();
  }
}

/* ---------------- 个人声音模型训练 ---------------- */

function trainingRemaining(s = describeTrainingSamples(state.samples)) {
  return MODEL_CLASSES.reduce((n, c) => n + Math.max(0, MIN_SAMPLES_PER_CLASS - (s.perClass[c.id] || 0)), 0);
}

function renderTrainingModal() {
  const s = describeTrainingSamples(state.samples);
  const raw = state.model?.raw || null;
  const t = raw?.training || null;
  const busy = !!state.training?.busy;
  const ready = trainingRemaining(s) === 0;
  return `${modalHead('个人声音模型', '用几段自己的声音，训练一个只在本机运行的小分类器。')}
    <p class="modal-lead">每类录 ${CAPTURE_SECONDS} 秒，至少 ${MIN_SAMPLES_PER_CLASS} 段。只保存逐秒特征，不保存原始录音；训练和推理都在本机。</p>
    <div class="train-grid">
      ${MODEL_CLASSES.map((c) => `<div class="train-class">
        <div class="train-class-copy"><b>${esc(c.name)}</b><span>${esc(c.hint)}</span></div>
        <div class="train-class-side">
          <span class="train-count ${(s.perClass[c.id] || 0) >= MIN_SAMPLES_PER_CLASS ? 'done' : ''}">${s.perClass[c.id] || 0}/${MIN_SAMPLES_PER_CLASS}</span>
          <button class="btn btn-sm btn-quiet" data-action="train-capture" data-class="${c.id}" ${busy || state.sleeping ? 'disabled' : ''}>${state.training?.capturing === c.id ? '录音中…' : `录 ${CAPTURE_SECONDS} 秒`}</button>
        </div>
      </div>`).join('')}
    </div>
    <div class="train-status" role="status">${esc(state.training?.message || (ready ? '样本数量已够，可以训练。理想情况是每类 6 段以上，并在不同夜晚补样本。' : `还差 ${trainingRemaining(s)} 段样本。`))}</div>
    <div class="modal-actions">
      <button class="btn btn-quiet" data-action="train-reset" ${busy || !s.samples ? 'disabled' : ''}>清空样本</button>
      <button class="btn btn-primary" data-action="train-all" ${busy || !ready ? 'disabled' : ''}>训练并保存</button>
    </div>
    ${raw && t ? `<div class="model-result">
      <div class="model-result-head"><b>${raw.usable ? '当前模型可用' : '样本外表现不足'}</b><span>macro-F1 ${t.cvMacroF1} · 准确率 ${Math.round(t.cvAccuracy * 100)}% · ${t.cvFolds} 折 · ${t.samples} 段 / ${t.seconds} 秒</span></div>
      <p class="fineprint">${raw.usable ? '训练后已保存并启用；之后每秒的模型概率 ≥0.62 且与规则不同，才会改写标签。' : '当前模型不会覆盖规则结果；建议检查标签是否录错，或每类再补几段。'} ${t.warning ? esc(t.warning) : ''}</p>
    </div>` : ''}
    <div class="train-classes-help">
      <span><i style="background:${LABELS.quiet.color}"></i>安静 / 呼吸</span>
      <span><i style="background:${LABELS.snore.color}"></i>打鼾</span>
      <span><i style="background:${LABELS.voice.color}"></i>人声</span>
      <span><i style="background:${LABELS.movement.color}"></i>体动</span>
      <span><i style="background:${LABELS.noise.color}"></i>环境声</span>
    </div>
    <p class="modal-note">验证按整段样本分层留出，避免同一段录音的相邻秒同时进训练和验证；指标只描述这几段样本，不代表陌生夜晚或临床准确性。 <button class="text-link" data-action="help" data-help="model">它怎么工作</button></p>`;
}

function refreshTrainingModal() {
  if (!$('.modal-backdrop')) return;
  openModal(renderTrainingModal(), { wide: true });
}

function openSoundModel() {
  if (state.sleeping || state.starting) { toast('正在守夜，结束后再调整声音模型。', true); return; }
  if (!state.training) state.training = { busy: false, capturing: null, message: '' };
  openModal(renderTrainingModal(), { wide: true });
}

async function captureTrainingSample(kind) {
  if (!MODEL_LABEL_NAMES[kind]) return;
  if (state.training?.busy) return;
  if (state.sleeping || state.starting) { toast('正在守夜，结束后再采集样本。', true); return; }
  if (!AudioEngine.secure()) { toast('录样本需要 HTTPS 或 localhost 的安全上下文。', true); return; }
  if (!state.training) state.training = { busy: false, capturing: null, message: '' };
  const frames = [];
  const engine = new AudioEngine({ onFrame: (f) => frames.push(f) });
  state.training = { busy: true, capturing: kind, message: `正在录「${MODEL_LABEL_NAMES[kind]}」${CAPTURE_SECONDS} 秒，请保持声音稳定…` };
  refreshTrainingModal();
  let started = false;
  try {
    const info = await engine.start({ keepClips: false });
    started = true;
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_SECONDS * 1000));
    await engine.stop();
    started = false;
    const seconds = [];
    const features = new OnlineFeatures({
      sampleRate: info.sampleRate || 48000,
      splOffset: Number(state.settings.splOffset) || 95,
      epochSec: 60,
      onSecond: (sec) => seconds.push(sec)
    });
    for (const frame of frames) features.pushFrame(frame);
    features.flush();
    const vectors = seconds.filter((sec) => sec.frames >= 8).map(featureVector);
    if (vectors.length < 2) throw new Error('有效声音太短，请靠近一点再录一次');
    await store.saveSample({ id: store.uid('snd'), label: kind, features: vectors, createdAt: Date.now() });
    state.samples = await store.listSamples();
    state.training = { busy: false, capturing: null, message: `已保存一段「${MODEL_LABEL_NAMES[kind]}」样本（${vectors.length} 秒）。` };
    toast('样本已保存到本机。');
  } catch (e) {
    if (started) { try { await engine.stop(); } catch { /* noop */ } }
    const msg = e?.name === 'NotAllowedError' ? '麦克风权限被拒绝。' : (e?.message || '录音失败');
    state.training = { busy: false, capturing: null, message: `没有录成：${msg}` };
    toast(`样本采集失败：${msg}`, true);
  } finally {
    refreshTrainingModal();
  }
}

async function trainPersonalModel() {
  if (state.training?.busy) return;
  if (state.sleeping || state.starting) { toast('正在守夜，结束后再训练模型。', true); return; }
  state.samples = await store.listSamples();
  if (!state.training) state.training = { busy: false, capturing: null, message: '' };
  state.training = { busy: true, capturing: null, message: '正在训练并做整段样本留出验证…' };
  refreshTrainingModal();
  await new Promise((resolve) => setTimeout(resolve, 30));
  try {
    const raw = trainSoundModel(state.samples);
    await store.saveModel(raw);
    state.model = new SoundModel(raw);
    state.settings.soundModelEnabled = true;
    await store.saveSettings(state.settings);
    state.training = {
      busy: false, capturing: null,
      message: raw.usable
        ? `已保存并启用。样本外 macro-F1 ${raw.training.cvMacroF1}，准确率 ${Math.round(raw.training.cvAccuracy * 100)}%。`
        : '模型已保存，但样本外表现不足，不会覆盖规则结果。'
    };
    toast(raw.usable ? '个人声音模型已保存并启用。' : '模型已保存，但表现不足，暂不改写规则结果。', !raw.usable);
  } catch (e) {
    state.training = { busy: false, capturing: null, message: e?.message || '训练失败' };
    toast(e?.message || '训练失败', true);
  } finally {
    refreshTrainingModal();
    if (parseRoute().page === 'settings') renderRoute();
  }
}

function confirmResetModel() {
  openModal(`
    ${modalHead('清空个人模型？', '已采集的声音特征样本和训练结果都会删除，之后回到纯规则识别。')}
    <div class="modal-actions">
      <button class="btn btn-quiet" data-action="open-model">取消</button>
      <button class="btn btn-danger" data-action="train-reset-confirm">清空</button>
    </div>
  `);
}

async function resetPersonalModel() {
  await store.clearSamples();
  await store.clearModel();
  state.samples = [];
  state.model = null;
  state.training = { busy: false, capturing: null, message: '已清空样本和模型。' };
  closeModal({ silent: true });
  openSoundModel();
  if (parseRoute().page === 'settings') renderRoute();
  toast('个人模型和样本已清空。');
}

/* ---------------- static content modals ---------------- */

function openMethodology() {
  openModal(`
    ${modalHead('评分、模型与边界', '把一晚拆成 30 秒片段；每个数字都写清来源。')}
    <div class="modal-section">
      <h3>睡眠参考分（100）</h3>
      <p class="modal-copy"><b>时长 30</b>：以 7.5 小时为满分区，过短明显扣分，过长轻微扣分。<br>
      <b>效率 25</b>：睡眠时间 ÷ 卧床时间；90% 以上满分，60% 以下为 0。<br>
      <b>连续性 20</b>：入睡后清醒时间与持续 ≥5 分钟的夜醒次数。<br>
      <b>打鼾 15</b>：打鼾时间 ÷ 睡眠时间；≥40% 为 0，最长一段超过 10 分钟再扣 2 分。<br>
      <b>环境 10</b>：噪音、温度、湿度、CO₂、光照的加权分；缺失项不参与。</p>
      <p class="modal-note">分数只用于和自己的趋势比较。环境参考：夜间平均 ≤30 dB(A)、峰值 ≤45 dB(A)，温度 16–19°C，湿度 40–60%，CO₂ &lt;1000 ppm，睡前光照 &lt;5 lux。</p>
    </div>
    <div class="modal-section">
      <h3>声音怎么变成事件</h3>
      <p class="modal-copy">每 100 ms 提取响度、40–300 Hz / 300–2 kHz / 2–7 kHz 能量、过零率与削波；每 1 秒聚合一次，再每 30 秒汇总。规则用“高出本底多少 + 低频占比 + 过零率 + 是否稳定”区分鼾声、体动和环境声；稳态空调低频不算鼾声。报告里的“呼吸包络”只是安静片段响度起伏的自相关周期，不是呼吸频率测量。默认不保存原始音频。</p>
      <p class="modal-copy"><b>打鼾</b>：入睡后至最终醒来前，规则/模型标成 snore 的秒数累计；≥1 分钟才算“有打鼾”。<br>
      <b>异常声响</b>：同一窗口内 type=noise（环境声）或 voice（人声）的事件；体动与本人鼾声不算。事件最短持续噪声 4 秒、人声 1 秒；间隔 ≤20 秒的同类事件会合并。<br>
      <b>频繁异响</b>：整晚 ≥3 次异响，或累计 ≥10 分钟。时段仅把相邻异响按间隔合并展示，便于回看。</p>
    </div>
    <div class="modal-section">
      <h3>个人声音模型（可选）</h3>
      <p class="modal-copy">在“设置 → 个人声音模型”里，为安静/呼吸、打鼾、人声、体动/被褥、环境声各录至少 3 段 4 秒样本。只保存 8 个逐秒特征，不保存录音。模型是多项逻辑回归（softmax），在浏览器内用全批量 Adam 训练；按整段样本做分层 K 折留出，同一段录音的相邻秒不会跨训练/验证。最终模型再用全部样本拟合一次。</p>
      <p class="modal-copy">启用后，只有模型在留出验证中 macro-F1 ≥0.5 且准确率 ≥60%，并且某一秒的 softmax 最高概率 ≥0.62、且与规则标签不同，才改写该秒标签；否则保留规则结果。概率未经外部校准，样本外指标只描述已录的那几段样本，不代表陌生夜晚或临床准确性。</p>
    </div>
    <div class="modal-section">
      <h3>可信度：证据质量分，不是患病概率</h3>
      <p class="modal-copy">四项相加为 0–100；≥80 为高，≥60 为中，否则为低。<br>
      <b>数据完整度 30</b>：65% × 覆盖率 + 35% × 时长充足度（5 小时封顶）。<br>
      <b>信号质量 15</b>：满分起扣；削波 −50%、几乎无声 −65%、环境过吵 −25%。<br>
      <b>声音识别证据 25</b>：纯规则固定按 0.55 计；启用个人模型时，对模型实际改写的秒用其样本外 macro-F1，其余秒仍按 0.55 混合。<br>
      <b>时序依据 30</b>：手表覆盖整晚时按时长覆盖率计；只重合一段时按重合录音覆盖率 ×0.65 计；无手表时纯声音最多按 0.40 × 覆盖率计，因为“安静地醒着”可能被误判为睡着。</p>
      <p class="modal-note">可信度不改变睡眠参考分。它描述证据强弱，不是统计置信区间，也不是诊断概率。</p>
    </div>
    <div class="modal-section">
      <h3>手表与手机的边界</h3>
      <p class="modal-copy">手表只读 Mi Fitness 云端的睡眠分期、心率、血氧和呼吸；需要手表先同步。睡眠中时长、效率、夜醒和分期来自手表；打鼾、异响、体动来自麦克风。仅凭声音不能可靠区分 N1/N2/N3/REM，所以没有手表时不显示深睡比例，只给声音估算的睡/醒与连续性。两者都不是 PSG，不能诊断或筛查呼吸暂停。</p>
      <p class="modal-note">如果打鼾伴随憋气、憋醒、晨起头痛或白天明显嗜睡，请到睡眠专科评估。</p>
    </div>
    <div class="modal-section">
      <h3>参考</h3>
      <p class="modal-note">
        AASM Sleep Scoring Manual（30 秒 epoch、WASO、觉醒定义）<br>
        WHO Environmental Noise Guidelines for the European Region (2018)<br>
        WHO Community Noise Guidelines (1999)：卧室 LAeq 30 dB / LAmax 45 dB<br>
        Sleep Foundation：卧室温度、湿度区间；End-to-End Sleep Staging Using Nocturnal Sounds（2022）
      </p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

function openWatchHelp() {
  openModal(`
    ${modalHead('手表与智能音箱', '手表负责睡眠分期；麦克风只来自浏览器。')}
    <div class="modal-section">
      <h3>手表何时有数据</h3>
      <p class="modal-copy">在手机「小米运动健康 / Mi Fitness」里同步后，眠声通过本机 Node 桥只读云端记录；token 不进入浏览器。通常早上同步一次，云端才有完整的一晚。同步后回来点「刷新」。</p>
    </div>
    <div class="modal-section">
      <h3>自动记录的真实边界</h3>
      <p class="modal-copy">打开「手表入睡后自动记录」后，页面在前台且麦克风已授权时，每 90 秒读一次云端；只有发现“正在进行且开始不超过 20 分钟”的睡眠记录，才开始录音。它不能绕过后台/锁屏限制，也不能补录已经过去的夜晚。若 Mi Fitness 到早上才同步，云端触发不会发生，需要手动按「开始今晚」。要稳定做到“手表一判睡就开录”，需要原生前台服务或带实时睡眠状态的设备接口，而不是当前云端桥。</p>
    </div>
    <div class="modal-section">
      <h3>为什么不用小爱音箱的麦克风</h3>
      <p class="modal-copy">本机米家账号里有两台 Xiaomi 智能音箱 Pro，但公开 MIoT 规格只暴露扬声器音量、播放、麦克风静音（布尔）和语音指令等，没有原始音频流、实时声级或录音接口。眠声无法读取音箱麦克风；当前录音来自浏览器的手机/电脑麦克风。更好的选择是靠近床头的独立麦克风设备，或未来接入具备音频流的原生设备。</p>
    </div>
    <div class="modal-section">
      <h3>授权失效时</h3>
      <p class="modal-copy">token 过期需要重新扫码。请在本机按 README 的“手表授权 / 同步说明”运行登录脚本；不要把 token 或二维码贴到聊天里。</p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

function openAbout() {
  openModal(`
    ${modalHead('眠声使用说明', '一个本地优先的睡眠声音日记。')}
    <div class="modal-section">
      <h3>怎么用</h3>
      <p class="modal-copy">睡前把手机插电、放床头，麦克风不要被挡住；点「开始今晚」并允许麦克风，再点「熄灯」。守夜页右上角可全屏（电脑也可按 F）；iPhone 请先「添加到主屏幕」。早上点「结束」，补一句体感，就会生成报告，并可按设置自动发到微信。</p>
    </div>
    <div class="modal-section">
      <h3>它会记录什么</h3>
      <p class="modal-copy">每 100 ms 的响度、分频带能量、过零率与削波比例；每 30 秒汇总为片段。默认不保存原始音频。打开「保留声音片段」后，只保存事件附近几秒的 8 kHz WAV，最多 8 段，且只在本机。</p>
    </div>
    <div class="modal-section">
      <h3>边界</h3>
      <p class="modal-copy">手动在浏览器里守夜时，锁屏、省电、其它应用抢麦克风都可能让录音中断，请插电并保持屏幕常亮；开启「到睡眠窗口自动开始」后，由本机后台自动守夜，到起床时间自动结束。本应用不是医疗设备，声音无法独立完成深浅睡/REM 分期；手表分期也是消费级算法。若打鼾伴憋气、晨起头痛或白天嗜睡，请就医。</p>
    </div>
    <div class="modal-section">
      <h3>隐私</h3>
      <p class="modal-copy">没有账号和第三方后端。报告、声音特征和可选片段存在浏览器 IndexedDB。外部请求只有你主动点的 Open-Meteo 天气，以及本机 Node 桥只读米家 / Mi Fitness。微信报告由本机已登录的微信桥发送给已配对用户。点 <button class="text-link" data-action="privacy">隐私说明</button> 看明细。</p>
    </div>
    <div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">知道了</button></div>
  `, { wide: true });
}

function openHelp(key) {
  if (key === 'watch') return openWatchHelp();
  if (key === 'score' || key === 'model') return openMethodology();
  const content = {
    confidence: {
      title: '可信度怎么算',
      sub: '证据质量分（0–100），不是患病概率。',
      body: `<p class="modal-copy">四项权重相加，报告里的每项都能复算：</p>
        <div class="formula-list">
          <div><b>数据完整度 · 30</b><span>65% × 录入覆盖率 + 35% × 时长充足度（5 小时封顶）。</span></div>
          <div><b>信号质量 · 15</b><span>满分起扣：削波 −50%、几乎无声 −65%、环境过吵 −25%。</span></div>
          <div><b>声音识别证据 · 25</b><span>纯规则固定按 0.55 计；启用个人模型时，模型实际改写的那部分秒用样本外 macro-F1，其余仍按 0.55 混合。</span></div>
          <div><b>时序依据 · 30</b><span>手表覆盖整晚时按覆盖率；只重合一段时按录音覆盖率 ×0.65；无手表时最多按 0.40 × 覆盖率——安静地醒着可能被误判为睡着。</span></div>
        </div>
        <p class="modal-copy">≥80 高，≥60 中，否则低。手表只提高睡眠时序的依据，不把打鼾/异响的识别概率变高。可信度不改变睡眠参考分。softmax 概率未经外部校准；它是证据强弱，不是统计置信区间或诊断结论。</p>`
    },
    noise: {
      title: '打鼾与异响的口径',
      sub: '只看入睡后到最终醒来之前。',
      body: `<p class="modal-copy"><b>打鼾</b>：type=snore 的秒数累计，≥1 分钟才算“有”。<br><b>异常声响</b>：环境声（noise）或人声（voice）；体动和本人鼾声不算。<br><b>频繁</b>：整晚异响 ≥3 次，或累计 ≥10 分钟。<br>事件最短持续：鼾声 4 秒、环境声 4 秒、人声 1 秒、体动 1 秒。相隔 ≤20 秒的同类事件会合并。报告里的时段只是把相邻异响按间隔合并，便于回看。</p>
        <p class="modal-note">鼾声不等于呼吸暂停；本应用不能诊断或筛查 OSA。伴侣、宠物与窗外的声音会混入，规则结果也可能误判，个人模型的样本外指标只描述已标注样本。</p>`
    },
    wechat: {
      title: '微信睡眠报告',
      sub: '一张 PNG 状态图 + 一段睡眠总结。',
      body: `<p class="modal-copy">浏览器在本机把报告画成 PNG（整夜手表分期、声音状态、打鼾/异响时段、可信度），再交给本机眠声服务；服务校验尺寸与内容后，调用已登录的微信桥发给已配对用户。bot token 和收件人都留在本机，不进入页面。</p>
        <p class="modal-copy">「报告完成后自动发微信」打开时，真实报告生成后会自动尝试发送；示例报告只支持手动发送，图片和摘要都会标明“示例 · 非真实记录”。发送失败会在页面提示。微信桥的 iLink 主动推送上下文会过期，需要先在微信里给桥接发一条消息或检查桥接状态。</p>
        <p class="modal-note">报告是睡眠参考，不是医疗诊断。</p>`
    },
    schedule: {
      title: '睡眠窗口自动守夜',
      sub: '到点自动开始，起床自动结束。',
      body: `<p class="modal-copy">打开「到睡眠窗口自动开始」后，本机后台守夜进程会在「通常上床」时刻自动开始，最多晚 30 分钟仍会补启。它独立运行，不需要保持眠声页面打开、在前台，也不需要页面自己申请麦克风；页面关掉或电脑锁屏都不会影响这一晚的守夜。</p>
        <p class="modal-copy">到「通常起床」时刻会自动结束录音、整理报告。下次打开眠声时，这份报告会自动出现在历史和报告页；开启「报告完成后自动发微信」时也会自动尝试发送。若你已经在页面里手动开始守夜，后台会避让，不会重复开始。</p>
        <p class="modal-note">后台守夜在装着眠声本机服务的 Windows 电脑上运行，使用电脑的默认麦克风；电脑需保持开机并已登录该用户。手机可以只用来查看和控制设置。</p>`
    },
    privacy: {
      title: '数据与隐私',
      sub: '没有账号，没有第三方后端。',
      body: `<p class="modal-copy">报告、设置、个人模型的逐秒特征与可选短音频保存在浏览器 IndexedDB；原始整夜录音默认不保存。米家与 Mi Fitness 由本机 Node 桥只读访问，token 仅在电脑本地文件。室外天气只在你点按钮并允许定位时发给 Open-Meteo。微信报告经本机已登录的微信桥发送；发送后的图片副本保存在本机 logs/wechat-outbox。</p>
        <p class="modal-note">清除浏览器站点数据或卸载 PWA 可能删除报告。重要记录请到设置里导出 JSON。</p>`
    }
  }[key];
  if (!content) return openAbout();
  openModal(`
    ${modalHead(content.title, content.sub)}
    <div class="modal-section">${content.body}</div>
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
    const color = v.label === 'snore' ? '198,165,107' : v.label === 'voice' ? '174,148,182' : v.label === 'movement' ? '129,146,169' : v.label === 'noise' ? '189,141,115' : '102,140,130';
    ctx.fillStyle = `rgba(${color},.78)`;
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
  store,
  pushReportToWechat,
  maybeAutoStartFromWatch,
  backgroundStatus: backgroundStatusSnapshot,
  backgroundStart,
  backgroundFinish,
  backgroundExportLast,
  importBackgroundReports,
  refreshBackgroundState,
  syncBackgroundSettings,
  renderReportPng,
  buildWechatSummary,
  trainSoundModel,
  SoundModel,
  openSoundModel,
  openHelp,
  captureTrainingSample,
  trainPersonalModel
};

document.addEventListener('DOMContentLoaded', boot, { once: true });
if (document.readyState !== 'loading') boot();
