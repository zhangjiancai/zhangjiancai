import { DEFAULTS, clamp, clamp01, parseHM } from './level.mjs';

const embed = new URLSearchParams(location.search).has('embed');
if (embed) document.body.classList.add('embed');

const $ = (id) => document.getElementById(id);
const PRESETS = ['#ff8a3d', '#ffd166', '#7cf5c8', '#59c8ff', '#c084fc', '#ff6b9a', '#ffffff', '#ff3f1d'];

let cfg = structuredClone(DEFAULTS);
let loaded = false;
let saveTimer = 0;
const statusEl = $('status');

function setStatus(text, cls = '') {
  statusEl.textContent = text;
  statusEl.className = cls;
}

/* ------------------------------------------------------------------ 渲染表单 */

function renderAll() {
  $('color').value = cfg.color;
  $('nightColor').value = cfg.nightColor;
  $('colorShift').checked = !!cfg.dimming.colorShift;

  $('dimMode').value = cfg.dimming.mode;
  $('fixedLevel').value = String(Math.round(cfg.dimming.fixedLevel * 100));
  $('fixedLevelVal').textContent = Math.round(cfg.dimming.fixedLevel * 100) + '%';
  $('fixedRow').style.display = cfg.dimming.mode === 'fixed' ? '' : 'none';
  $('schedWrap').style.display = cfg.dimming.mode === 'schedule' ? '' : 'none';
  $('easing').value = cfg.dimming.schedule.easing || 'cosine';

  $('style').value = cfg.style;
  $('hourFormat').value = String(cfg.hourFormat);
  $('glow').value = String(Math.round(cfg.glow * 100));
  $('glowVal').textContent = Math.round(cfg.glow * 100) + '%';
  $('thickness').value = String(Math.round(cfg.thickness * 100));
  $('thicknessVal').textContent = Math.round(cfg.thickness * 100) + '%';
  $('secondsDim').value = String(Math.round(cfg.secondsDim * 100));
  $('secondsDimVal').textContent = Math.round(cfg.secondsDim * 100) + '%';
  $('showSeconds').checked = !!cfg.showSeconds;
  $('colonBlink').checked = !!cfg.colonBlink;
  $('showDate').checked = !!cfg.showDate;

  $('driftEnabled').checked = !!cfg.burnin.drift.enabled;
  $('ampX').value = String(Math.round(cfg.burnin.drift.amplitudeX));
  $('ampXVal').textContent = Math.round(cfg.burnin.drift.amplitudeX) + 'px';
  $('ampY').value = String(Math.round(cfg.burnin.drift.amplitudeY));
  $('ampYVal').textContent = Math.round(cfg.burnin.drift.amplitudeY) + 'px';
  $('period').value = String(Math.round(cfg.burnin.drift.periodMinutes));
  $('periodVal').textContent = Math.round(cfg.burnin.drift.periodMinutes) + ' 分';

  $('sleepEnabled').checked = cfg.sleep.enabled !== false;
  $('sleepLevel').value = String(Math.round(cfg.sleep.sleepLevel * 100));
  $('sleepLevelVal').textContent = Math.round(cfg.sleep.sleepLevel * 100) + '%';
  $('sleepGrace').value = String(Math.round(cfg.sleep.graceMinutes));
  $('sleepGraceVal').textContent = Math.round(cfg.sleep.graceMinutes) + ' 分';
  $('sleepRamp').value = String(Math.round(cfg.sleep.wakeRampMinutes));
  $('sleepRampVal').textContent = Math.round(cfg.sleep.wakeRampMinutes) + ' 分';
  $('sleepInfer').checked = cfg.sleep.infer.enabled !== false;
  $('sleepOnset').value = String(Math.round(cfg.sleep.infer.onsetMinutes));
  $('sleepOnsetVal').textContent = Math.round(cfg.sleep.infer.onsetMinutes) + ' 分';

  $('linkageEnabled').checked = !!cfg.linkage.enabled;
  $('linkageFloor').value = String(Math.round(cfg.linkage.occupiedLevel * 100));
  $('linkageFloorVal').textContent = Math.round(cfg.linkage.occupiedLevel * 100) + '%';
  $('linkageProp').textContent = `siid ${cfg.linkage.siid} / piid ${cfg.linkage.piid}`;

  $('presenceEnabled').checked = cfg.presence.enabled !== false;  $('presenceMinutes').value = String(Math.round(cfg.presence.activeMinutes));
  $('presenceMinutesVal').textContent = Math.round(cfg.presence.activeMinutes) + ' 分';
  $('presenceFloor').value = String(Math.round(cfg.presence.activeFloor * 100));
  $('presenceFloorVal').textContent = Math.round(cfg.presence.activeFloor * 100) + '%';

  $('fadeMs').value = String(Math.round(cfg.motion.fadeMs));  $('fadeMsVal').textContent = cfg.motion.fadeMs <= 0 ? '关' : Math.round(cfg.motion.fadeMs) + 'ms';
  $('colonStyle').value = cfg.motion.colonStyle || 'blink';
  $('colonFadeMs').value = String(Math.round(cfg.motion.colonFadeMs));
  $('colonFadeMsVal').textContent = cfg.motion.colonFadeMs <= 0 ? '关' : Math.round(cfg.motion.colonFadeMs) + 'ms';

  $('blankEnabled').checked = !!cfg.burnin.blank.enabled;
  $('blankFrom').value = cfg.burnin.blank.from;
  $('blankTo').value = cfg.burnin.blank.to;
  $('wakeOnInput').checked = cfg.burnin.blank.wakeOnInput !== false;
  $('pulseEnabled').checked = !!cfg.burnin.pulse.enabled;

  renderSwatches();
  renderSchedule();
  loadDevices();
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 房间联动：从米家设备列表里选一台 */
async function loadDevices() {
  const sel = $('linkageDevice');
  if (!sel) return;
  try {
    const s = await (await fetch('/api/xiaomi/status', { cache: 'no-store' })).json();
    const list = s.devices || [];
    if (!list.length) {
      sel.innerHTML = '<option value="">（需要先完成米家授权）</option>';
      return;
    }
    // 传感器排前面
    const scored = [...list].sort((a, b) => {
      const sa = /sensor|occupy|magnet|motion/i.test(a.model) ? 0 : 1;
      const sb = /sensor|occupy|magnet|motion/i.test(b.model) ? 0 : 1;
      return sa - sb;
    });
    sel.innerHTML =
      '<option value="">（不绑定）</option>' +
      scored
        .map((d) => `<option value="${escapeHtml(d.did)}">${escapeHtml(d.name || d.did)} — ${escapeHtml(d.model || '')}</option>`)
        .join('');
    sel.value = cfg.linkage.did || '';
  } catch {
    sel.innerHTML = '<option value="">（读取设备列表失败）</option>';
  }
}

function renderSwatches() {
  const wrap = $('swatches');
  wrap.innerHTML = '';
  for (const c of PRESETS) {
    const b = document.createElement('button');
    b.className = 'swatch';
    b.style.background = c;
    b.dataset.active = c.toLowerCase() === String(cfg.color).toLowerCase() ? '1' : '0';
    b.title = c;
    b.addEventListener('click', () => {
      cfg.color = c;
      $('color').value = c;
      renderSwatches();
      scheduleSave();
    });
    wrap.appendChild(b);
  }
}

function renderSchedule() {
  const rows = $('schedRows');
  rows.innerHTML = '';
  const pts = [...cfg.dimming.schedule.points].sort((a, b) => (parseHM(a.time) ?? 0) - (parseHM(b.time) ?? 0));

  pts.forEach((p, idx) => {
    const row = document.createElement('div');
    row.className = 'sched-row';

    const time = document.createElement('input');
    time.type = 'time';
    time.value = p.time;
    time.addEventListener('change', () => {
      const v = time.value || '00:00';
      cfg.dimming.schedule.points[idx] = { ...cfg.dimming.schedule.points[idx], time: v };
      renderSchedule();
      scheduleSave();
    });

    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '100';
    range.step = '1';
    range.value = String(Math.round(p.level * 100));
    range.addEventListener('input', () => {
      cfg.dimming.schedule.points[idx] = { ...cfg.dimming.schedule.points[idx], level: Number(range.value) / 100 };
      val.textContent = range.value + '%';
      scheduleSave();
    });

    const val = document.createElement('span');
    val.className = 'val';
    val.textContent = Math.round(p.level * 100) + '%';

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = '删除';
    del.addEventListener('click', () => {
      if (cfg.dimming.schedule.points.length <= 2) {
        setStatus('至少保留两个时间点', 'err');
        return;
      }
      cfg.dimming.schedule.points.splice(idx, 1);
      renderSchedule();
      scheduleSave();
    });

    row.append(time, range, val, del);
    rows.appendChild(row);
  });
}

/* ------------------------------------------------------------------ 保存 */

function scheduleSave() {
  if (!loaded) return;
  setStatus('保存中…');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 260);
}

async function save() {
  try {
    const r = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cfg),
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    cfg = await r.json();
    setStatus('已保存 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }), 'ok');
  } catch (err) {
    setStatus('保存失败：' + err.message, 'err');
  }
}

/* ------------------------------------------------------------------ 事件绑定 */

$('color').addEventListener('input', (e) => {
  cfg.color = e.target.value;
  renderSwatches();
  scheduleSave();
});
$('nightColor').addEventListener('input', (e) => {
  cfg.nightColor = e.target.value;
  scheduleSave();
});
$('colorShift').addEventListener('change', (e) => {
  cfg.dimming.colorShift = e.target.checked;
  scheduleSave();
});

$('dimMode').addEventListener('change', (e) => {
  cfg.dimming.mode = e.target.value;
  $('fixedRow').style.display = cfg.dimming.mode === 'fixed' ? '' : 'none';
  $('schedWrap').style.display = cfg.dimming.mode === 'schedule' ? '' : 'none';
  scheduleSave();
});
$('fixedLevel').addEventListener('input', (e) => {
  cfg.dimming.fixedLevel = Number(e.target.value) / 100;
  $('fixedLevelVal').textContent = e.target.value + '%';
  scheduleSave();
});
$('easing').addEventListener('change', (e) => {
  cfg.dimming.schedule.easing = e.target.value;
  scheduleSave();
});
$('addPoint').addEventListener('click', () => {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(Math.floor(now.getMinutes() / 5) * 5).padStart(2, '0');
  cfg.dimming.schedule.points.push({ time: `${hh}:${mm}`, level: 0.5 });
  renderSchedule();
  scheduleSave();
});

$('style').addEventListener('change', (e) => { cfg.style = e.target.value; scheduleSave(); });
$('hourFormat').addEventListener('change', (e) => { cfg.hourFormat = Number(e.target.value); scheduleSave(); });
$('glow').addEventListener('input', (e) => {
  cfg.glow = Number(e.target.value) / 100;
  $('glowVal').textContent = e.target.value + '%';
  scheduleSave();
});
$('thickness').addEventListener('input', (e) => {
  cfg.thickness = Number(e.target.value) / 100;
  $('thicknessVal').textContent = e.target.value + '%';
  scheduleSave();
});
$('secondsDim').addEventListener('input', (e) => {
  cfg.secondsDim = Number(e.target.value) / 100;
  $('secondsDimVal').textContent = e.target.value + '%';
  scheduleSave();
});
$('showSeconds').addEventListener('change', (e) => { cfg.showSeconds = e.target.checked; scheduleSave(); });
$('colonBlink').addEventListener('change', (e) => { cfg.colonBlink = e.target.checked; scheduleSave(); });
$('showDate').addEventListener('change', (e) => { cfg.showDate = e.target.checked; scheduleSave(); });

$('driftEnabled').addEventListener('change', (e) => { cfg.burnin.drift.enabled = e.target.checked; scheduleSave(); });
$('ampX').addEventListener('input', (e) => {
  cfg.burnin.drift.amplitudeX = Number(e.target.value);
  $('ampXVal').textContent = e.target.value + 'px';
  scheduleSave();
});
$('ampY').addEventListener('input', (e) => {
  cfg.burnin.drift.amplitudeY = Number(e.target.value);
  $('ampYVal').textContent = e.target.value + 'px';
  scheduleSave();
});
$('period').addEventListener('input', (e) => {
  cfg.burnin.drift.periodMinutes = Number(e.target.value);
  $('periodVal').textContent = e.target.value + ' 分';
  scheduleSave();
});

$('blankEnabled').addEventListener('change', (e) => { cfg.burnin.blank.enabled = e.target.checked; scheduleSave(); });$('blankFrom').addEventListener('change', (e) => { cfg.burnin.blank.from = e.target.value || '01:30'; scheduleSave(); });
$('blankTo').addEventListener('change', (e) => { cfg.burnin.blank.to = e.target.value || '06:30'; scheduleSave(); });
$('wakeOnInput').addEventListener('change', (e) => { cfg.burnin.blank.wakeOnInput = e.target.checked; scheduleSave(); });
$('pulseEnabled').addEventListener('change', (e) => { cfg.burnin.pulse.enabled = e.target.checked; scheduleSave(); });

$('presenceEnabled').addEventListener('change', (e) => { cfg.presence.enabled = e.target.checked; scheduleSave(); });

$('sleepEnabled').addEventListener('change', (e) => { cfg.sleep.enabled = e.target.checked; scheduleSave(); });
$('sleepLevel').addEventListener('input', (e) => {
  cfg.sleep.sleepLevel = Number(e.target.value) / 100;
  $('sleepLevelVal').textContent = e.target.value + '%';
  scheduleSave();
});
$('sleepGrace').addEventListener('input', (e) => {
  cfg.sleep.graceMinutes = Number(e.target.value);
  $('sleepGraceVal').textContent = e.target.value + ' 分';
  scheduleSave();
});
$('sleepRamp').addEventListener('input', (e) => {
  cfg.sleep.wakeRampMinutes = Number(e.target.value);
  $('sleepRampVal').textContent = e.target.value + ' 分';
  scheduleSave();
});
$('sleepInfer').addEventListener('change', (e) => { cfg.sleep.infer.enabled = e.target.checked; scheduleSave(); });
$('sleepOnset').addEventListener('input', (e) => {
  cfg.sleep.infer.onsetMinutes = Number(e.target.value);
  $('sleepOnsetVal').textContent = e.target.value + ' 分';
  scheduleSave();
});
$('sleepRefresh').addEventListener('click', async () => {
  setStatus('正在读取手表睡眠…');
  try {
    const r = await (await fetch('/api/sleep/refresh', { method: 'POST' })).json();
    if (r.ok) setStatus('已读取：' + fmtSleep(r.sleep), 'ok');
    else setStatus('读取失败：' + (r.error || '未知'), 'err');
    pollNow();
  } catch (err) {
    setStatus('读取失败：' + err.message, 'err');
  }
});
$('sleepTest').addEventListener('click', async () => {
  const d = new Date();
  const inD = new Date(d); inD.setHours(0, 30, 0, 0);
  const outD = new Date(d); outD.setHours(7, 0, 0, 0);
  try {
    const r = await fetch('/api/sleep/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sleepIn: inD.getTime(), sleepOut: outD.getTime() }),
    });
    const j = await r.json();
    setStatus('已注入测试睡眠窗口，当前亮度 ' + Math.round((j.level || 0) * 100) + '%', 'ok');
    pollNow();
  } catch (err) {
    setStatus('注入失败：' + err.message, 'err');
  }
});

function fmtSleep(s) {
  if (!s) return '（无）';
  const f = (ms) => new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  return f(s.sleepIn) + ' → ' + f(s.sleepOut);
}

$('linkageEnabled').addEventListener('change', (e) => { cfg.linkage.enabled = e.target.checked; scheduleSave(); });$('linkageDevice').addEventListener('change', (e) => { cfg.linkage.did = e.target.value; scheduleSave(); });
$('linkageFloor').addEventListener('input', (e) => {
  cfg.linkage.occupiedLevel = Number(e.target.value) / 100;
  $('linkageFloorVal').textContent = e.target.value + '%';
  scheduleSave();
});

async function labelZone(name) {
  try {
    const r = await fetch('/api/zones/label', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const j = await r.json();
    if (!r.ok) {
      setStatus(j.error || '标记失败', 'err');
      return;
    }
    cfg.zones = j.zones;
    setStatus(`已标记「${name === 'bed' ? '床' : '走道'}」= ${j.zones[name].join(',')}`, 'ok');
    pollNow();
  } catch (err) {
    setStatus('标记失败：' + err.message, 'err');
  }
}

$('markBed').addEventListener('click', () => labelZone('bed'));
$('markHall').addEventListener('click', () => labelZone('hall'));
$('clearZones').addEventListener('click', async () => {
  for (const name of ['bed', 'hall']) {
    await fetch('/api/zones/label', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, clear: true }),
    });
  }
  cfg.zones = { bed: [], hall: [] };
  setStatus('已清除标定', 'ok');
  pollNow();
});

$('linkageTest').addEventListener('click', async () => {  const cur = lastState?.room?.value ?? 0;
  const next = Number(cur) === 1 ? 0 : 1;
  setStatus('正在模拟' + (next === 1 ? '有人' : '无人') + '…');
  try {
    const r = await fetch('/api/linkage/simulate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ value: next, seconds: 30 }),
    });
    const j = await r.json();
    const now = Math.round((j.level || 0) * 100);
    const off = Math.round((j.levelWithoutLinkage || 0) * 100);
    setStatus(
      `已模拟${next === 1 ? '有人' : '无人'} 30 秒：亮度 ${now}%（没有联动时是 ${off}%）`,
      'ok',
    );
    setTimeout(pollNow, 300);
  } catch (err) {
    setStatus('模拟失败：' + err.message, 'err');
  }
});
$('presenceMinutes').addEventListener('input', (e) => {
  cfg.presence.activeMinutes = Number(e.target.value);
  $('presenceMinutesVal').textContent = e.target.value + ' 分';
  scheduleSave();
});
$('presenceFloor').addEventListener('input', (e) => {
  cfg.presence.activeFloor = Number(e.target.value) / 100;
  $('presenceFloorVal').textContent = e.target.value + '%';
  scheduleSave();
});

$('fadeMs').addEventListener('input', (e) => {
  cfg.motion.fadeMs = Number(e.target.value);
  $('fadeMsVal').textContent = cfg.motion.fadeMs <= 0 ? '关' : e.target.value + 'ms';
  scheduleSave();
});
$('colonStyle').addEventListener('change', (e) => { cfg.motion.colonStyle = e.target.value; scheduleSave(); });
$('colonFadeMs').addEventListener('input', (e) => {
  cfg.motion.colonFadeMs = Number(e.target.value);
  $('colonFadeMsVal').textContent = cfg.motion.colonFadeMs <= 0 ? '关' : e.target.value + 'ms';
  scheduleSave();
});

$('resetBtn').addEventListener('click', async () => {
  cfg = structuredClone(DEFAULTS);
  renderAll();
  await save();
});

$('closeBtn').addEventListener('click', () => {
  if (embed && window.parent !== window) window.parent.postMessage({ type: 'close-settings' }, '*');
  else window.close();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && embed && window.parent !== window) {
    window.parent.postMessage({ type: 'close-settings' }, '*');
  }
});

/* ------------------------------------------------------------------ 载入 + 实时状态 */

async function load() {
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (r.ok) cfg = await r.json();
  } catch {
    /* 用默认值 */
  }
  loaded = true;
  renderAll();
  setStatus('');
}

async function pollNow() {
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (!r.ok) return;
    const s = await r.json();
    lastState = s;
    const pct = Math.round((s.level ?? 0) * 100);
    $('nowLevel').textContent = `当前 ${pct}%`;
    document.documentElement.style.setProperty('--accent', s.color || '#ff8a3d');

    const live = $('linkageLive');
    if (live) {
      const r2 = s.room;
      if (!r2 || r2.value === null || r2.value === undefined) {
        live.textContent = s.config?.linkage?.enabled ? '等待设备数据…' : '';
      } else {
        const age = Math.max(0, Math.round((Date.now() - (r2.at || 0)) / 1000));
        const tag = s.roomSim ? '（模拟）' : r2.ok === false ? '（监听中断）' : '';
        live.textContent = `当前值 ${r2.value}${tag}（${age}s 前）`;
      }
    }

    if ($('linkageLog')) renderLinkageLog();

    const sl = $('sleepLive');
    if (sl) {
      if (!s.sleep) {
        sl.textContent = '（还没有睡眠数据：未接手表时会在夜间自动推断）';
      } else {
        const kind = s.sleep.source === 'test' ? '测试注入' : s.sleep.source === 'inferred' ? '本地推断' : '手表';
        sl.textContent = fmtSleep(s.sleep) + '（' + kind + '）';
      }
    }
  } catch {
    /* ignore */
  }
}

let lastState = null;

async function renderLinkageLog() {
  try {
    const r = await (await fetch('/api/linkage/events', { cache: 'no-store' })).json();
    renderZoneMap(r);
    const list = r.events || [];
    if (!list.length) {
      $('linkageLog').textContent = r.enabled ? '（还没有状态变化，传感器一直没动过）' : '（未启用）';
      return;
    }
    $('linkageLog').textContent =
      '最近变化：\n' +
      list
        .slice(0, 6)
        .map((e) => {
          const t = new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false });
          const what = Number(e.value) === 1 ? '有人' : '无人';
          return `  ${t}  ${what}${e.source === 'test' ? '（测试）' : ''}`;
        })
        .join('\n');
  } catch {
    /* ignore */
  }
}

/** 画 32 个分区的占用图，并标出「静止时长」 */
function renderZoneMap(data) {
  const box = $('zoneMap');
  if (!box) return;
  const zones = data.zones;
  if (!zones) {
    box.innerHTML = '<div class="hint">（还没有分区数据）</div>';
    $('zoneInfo').textContent = '';
    return;
  }

  const build = (row) => {
    const cells = [];
    for (let n = 1; n <= 16; n++) {
      const k = `${row}-${n}`;
      cells.push(`<span class="${zones[k] === 1 ? 'on' : ''}" title="${k}"></span>`);
    }
    return `<div class="zonerow"><b>${row}</b><div class="zonegrid">${cells.join('')}</div></div>`;
  };
  box.innerHTML = build('A') + build('B');

  const occ = (data.occupied || []).join(', ') || '无';
  const since = data.changedAt ? Math.round((Date.now() - data.changedAt) / 1000) : null;
  $('zoneInfo').textContent =
    `有人：${occ}` + (since !== null ? `　静止 ${since}s` : '');

  const z = cfg.zones || {};
  const bits = [];
  if ((z.bed || []).length) bits.push(`床 = ${z.bed.join(',')}`);
  if ((z.hall || []).length) bits.push(`走道 = ${z.hall.join(',')}`);
  $('zoneLabels').textContent = bits.length ? bits.join('　') : '还没标定（标了「床」就只在床边才判睡着）';
}

load();
setInterval(pollNow, 2000);
pollNow();
