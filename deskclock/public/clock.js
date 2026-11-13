import {
  DEFAULTS,
  clamp,
  clamp01,
  effectiveLevel,
  effectiveColor,
  hexToRgb,
} from './level.mjs';

/* ------------------------------------------------------------------ 元素 */

const canvas = document.getElementById('clock');
const ctx = canvas.getContext('2d', { alpha: false });
const sharp = document.createElement('canvas');
const sctx = sharp.getContext('2d');
// 光晕在半分辨率上算，再放大回去：blur 的像素代价直接降到 1/4。
const bloom = document.createElement('canvas');
const bctx = bloom.getContext('2d');

const driftEl = document.getElementById('drift');
const drawerEl = document.getElementById('drawer');
const drawerFrame = document.getElementById('settings-frame');
const toastEl = document.getElementById('toast');
const hintEl = document.getElementById('hint');

/* ------------------------------------------------------------------ 状态 */

const PARAMS = new URLSearchParams(location.search);
const TEST_TIME = PARAMS.get('t'); // ?t=09:41:07 冻结时间
const TEST_FADE = PARAMS.has('fade') ? clamp01(Number(PARAMS.get('fade')) || 0) : null; // ?fade=0.5 冻结过渡进度
const NO_SSE = PARAMS.has('noSSE');

let cfg = structuredClone(DEFAULTS);
let override = null;
let presence = null; // { idleSeconds, at } —— 宿主上报的「人还在不在电脑前」
let room = null; // { value, at } —— 米家人在传感器的状态
let sleepWindow = null; // { sleepIn, sleepOut } —— 手表睡眠记录
let wakeUntil = 0;
let dirty = true;
let drawerOpen = false;
let hintCount = 0;
let frameTimer = 0;
let lastPaintKey = '';

/** 上一帧/当前帧显示的数字，以及最近一次变化的时间，用于做逐段渐隐 */
const shown = {
  cur: null,
  prev: null,
  at: 0,
  colonCur: 1,
  colonPrev: 1,
  colonAt: 0,
};

function nowDate() {
  const d = new Date();
  if (TEST_TIME) {
    const [h, m, s] = String(TEST_TIME).split(':').map((v) => Number(v) || 0);
    d.setHours(h, m, s, 0);
  }
  return d;
}

let W = 0;
let H = 0;
let viewW = 0;
let viewH = 0;
let dpr = 1;

const DIGIT_SEGS = {
  '0': 'abcdef',
  '1': 'bc',
  '2': 'abdeg',
  '3': 'abcdg',
  '4': 'bcfg',
  '5': 'acdfg',
  '6': 'acdefg',
  '7': 'abc',
  '8': 'abcdefg',
  '9': 'abcdfg',
};

const SEG_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

/* ------------------------------------------------------------------ 尺寸 */

let viewportDirty = false;

function resize() {
  const dprNow = Math.min(2.5, window.devicePixelRatio || 1);
  const wNow = Math.round(driftEl.clientWidth);
  const hNow = Math.round(driftEl.clientHeight);
  if (!viewportDirty && wNow === W && hNow === H && dprNow === dpr) return;

  dpr = dprNow;
  W = wNow;
  H = hNow;
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  viewportDirty = false;

  canvas.width = Math.max(1, Math.round(W * dpr));
  canvas.height = Math.max(1, Math.round(H * dpr));
  sharp.width = canvas.width;
  sharp.height = canvas.height;
  bloom.width = Math.max(1, Math.ceil(canvas.width / 2));
  bloom.height = Math.max(1, Math.ceil(canvas.height / 2));
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sctx.imageSmoothingEnabled = true;
  dirty = true;
}

/* ------------------------------------------------------------------ 七段数码管几何 */

/** 生成某一段的六边形顶点（相对数字框左上角） */
function segPolygon(seg, w, h, t) {
  const hh = t / 2;
  const ch = t * 0.5;
  const g = t * 0.14;
  const xL = hh;
  const xR = w - hh;
  const yT = hh;
  const yM = h / 2;
  const yB = h - hh;

  const HBar = (y) => {
    const a = xL + g;
    const b = xR - g;
    return [
      [a, y],
      [a + ch, y - hh],
      [b - ch, y - hh],
      [b, y],
      [b - ch, y + hh],
      [a + ch, y + hh],
    ];
  };
  const VBar = (x, y0, y1) => {
    const a = y0 + g;
    const b = y1 - g;
    return [
      [x, a],
      [x + hh, a + ch],
      [x + hh, b - ch],
      [x, b],
      [x - hh, b - ch],
      [x - hh, a + ch],
    ];
  };

  switch (seg) {
    case 'a': return HBar(yT);
    case 'g': return HBar(yM);
    case 'd': return HBar(yB);
    case 'f': return VBar(xL, yT, yM);
    case 'b': return VBar(xR, yT, yM);
    case 'e': return VBar(xL, yM, yB);
    case 'c': return VBar(xR, yM, yB);
    default: return [];
  }
}

const geoCache = new Map();
function digitGeometry(w, h, t) {
  const key = `${w.toFixed(2)}|${h.toFixed(2)}|${t.toFixed(2)}`;
  let g = geoCache.get(key);
  if (g) return g;
  g = {};
  for (const s of SEG_LETTERS) g[s] = segPolygon(s, w, h, t);
  geoCache.set(key, g);
  if (geoCache.size > 40) geoCache.delete(geoCache.keys().next().value);
  return g;
}

function fillPolygon(poly, ox, oy) {
  if (!poly.length) return;
  sctx.beginPath();
  sctx.moveTo(poly[0][0] + ox, poly[0][1] + oy);
  for (let i = 1; i < poly.length; i++) sctx.lineTo(poly[i][0] + ox, poly[i][1] + oy);
  sctx.closePath();
  sctx.fill();
}

function fillColon(w, h, t, alpha, ox, oy) {
  if (alpha <= 0.002) return;
  const r = Math.max(2, t * 0.62);
  const cx = ox + w / 2;
  sctx.beginPath();
  for (const fy of [0.32, 0.68]) {
    const cy = oy + h * fy;
    sctx.moveTo(cx + r, cy);
    sctx.arc(cx, cy, r, 0, Math.PI * 2);
  }
  sctx.globalAlpha = alpha;
  sctx.fill();
}

/* ------------------------------------------------------------------ 布局 */

function layoutFor(cfg, vw, vh) {
  const nDigits = cfg.showSeconds ? 6 : 4;
  const nColons = cfg.showSeconds ? 2 : 1;
  const uDw = 0.56;
  const uCw = 0.2;
  const uGap = 0.09;
  const units = nDigits * uDw + nColons * uCw + (nDigits + nColons - 1) * uGap;
  const availW = vw * 0.86;
  const availH = vh * (cfg.showSeconds ? 0.42 : 0.56);
  const dh = Math.max(30, Math.min(availH, availW / units));
  return { dh, dw: dh * uDw, cw: dh * uCw, gap: dh * uGap, totalW: units * dh };
}

/* ------------------------------------------------------------------ 显示状态 */

function timeParts(cfg, now) {
  let h = now.getHours();
  if (cfg.hourFormat === 12) h = h % 12 || 12;
  return {
    hh: String(h).padStart(2, '0'),
    mm: String(now.getMinutes()).padStart(2, '0'),
    ss: String(now.getSeconds()).padStart(2, '0'),
  };
}

function sameParts(a, b) {
  return !!a && !!b && a.hh === b.hh && a.mm === b.mm && a.ss === b.ss;
}

function updateShown(parts, nowMs) {
  if (!shown.cur) {
    shown.cur = parts;
    shown.at = nowMs;
    return false;
  }
  if (sameParts(parts, shown.cur)) return false;
  shown.prev = shown.cur;
  shown.cur = parts;
  shown.at = nowMs;
  return true;
}

/** 数字切换的过渡进度 0..1；1 表示过渡结束 */
function fadeProgress(nowMs) {
  const ms = Number(cfg.motion?.fadeMs) || 0;
  if (TEST_FADE !== null) return TEST_FADE;
  if (ms <= 0 || !shown.prev) return 1;
  return clamp01((nowMs - shown.at) / ms);
}

/** 冒号的透明度（含硬闪 / 呼吸两种风格 + 过渡） */
function colonAlpha(cfg, nowMs) {
  if (!cfg.colonBlink) return 1;

  const style = cfg.motion?.colonStyle === 'breath' ? 'breath' : 'blink';
  let target;
  if (style === 'breath') {
    const phase = (nowMs % 2000) / 2000;
    target = 0.32 + 0.68 * (0.5 + 0.5 * Math.cos(2 * Math.PI * phase));
  } else {
    target = Math.floor(nowMs / 500) % 2 === 0 ? 1 : 0.12;
  }

  if (Math.abs(target - shown.colonCur) > 0.004) {
    shown.colonPrev = shown.colonCur;
    shown.colonCur = target;
    shown.colonAt = nowMs;
  }

  const ms = Number(cfg.motion?.colonFadeMs) || 0;
  if (ms <= 0) return shown.colonCur;
  const p = clamp01((nowMs - shown.colonAt) / ms);
  if (p >= 1) return shown.colonCur;
  const eased = 0.5 - 0.5 * Math.cos(Math.PI * p);
  return shown.colonPrev + (shown.colonCur - shown.colonPrev) * eased;
}

/* ------------------------------------------------------------------ 主绘制 */

function render(cfg, now, level, nowMs) {
  const color = effectiveColor(cfg, level);
  const rgb = hexToRgb(color);

  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sctx.clearRect(0, 0, W, H);
  sctx.globalCompositeOperation = 'source-over';
  sctx.fillStyle = `rgb(${rgb.r},${rgb.g},${rgb.b})`;
  sctx.globalAlpha = 1;

  const parts = shown.cur;
  let prev = shown.prev;

  // 截图/调试：强制构造一个「上一秒」作为过渡起点
  if (TEST_FADE !== null) {
    const d = new Date(now.getTime() - 1000);
    prev = timeParts(cfg, d);
  }

  const p = fadeProgress(nowMs);
  const colon = colonAlpha(cfg, nowMs);

  let thicknessPx;
  if (cfg.style === 'font') {
    thicknessPx = drawFontStyle(cfg, parts, prev, p, colon);
  } else {
    thicknessPx = drawSegmentStyle(cfg, parts, prev, p, colon);
  }

  composite(cfg, thicknessPx);
  sctx.globalAlpha = 1;
}

function flatChars(cfg, parts) {
  const out = [parts.hh[0], parts.hh[1], parts.mm[0], parts.mm[1]];
  if (cfg.showSeconds) out.push(parts.ss[0], parts.ss[1]);
  return out;
}

function drawSegmentStyle(cfg, parts, prevParts, p, colonAlphaValue) {
  const { dh, dw, cw, gap, totalW } = layoutFor(cfg, viewW, viewH);
  const t = dh * clamp(cfg.thickness, 0.06, 0.32);
  const geo = digitGeometry(dw, dh, t);

  const cur = flatChars(cfg, parts);
  const prev = prevParts ? flatChars(cfg, prevParts) : null;

  // 元素顺序：数字 数字 : 数字 数字 [: 数字 数字]
  const seq = [
    { k: 'd', i: 0 },
    { k: 'd', i: 1 },
    { k: 'c' },
    { k: 'd', i: 2 },
    { k: 'd', i: 3 },
  ];
  if (cfg.showSeconds) seq.push({ k: 'c' }, { k: 'd', i: 4 }, { k: 'd', i: 5 });

  let x = (W - totalW) / 2;
  const y = (H - dh) / 2;
  const secFrom = 4;

  for (const item of seq) {
    if (item.k === 'c') {
      fillColon(cw, dh, t, colonAlphaValue, x, y);
      sctx.globalAlpha = 1;
      x += cw + gap;
      continue;
    }

    const i = item.i;
    const curSet = new Set(DIGIT_SEGS[cur[i]] || '');
    const prevSet = new Set(prev && p < 1 ? DIGIT_SEGS[prev[i]] || '' : '');
    const groupAlpha = i >= secFrom ? clamp(cfg.secondsDim, 0.1, 1) : 1;

    for (const s of SEG_LETTERS) {
      let a = 0;
      if (curSet.has(s) && prevSet.has(s)) a = 1;
      else if (curSet.has(s)) a = p;
      else if (prevSet.has(s)) a = 1 - p;

      if (a <= 0.004) continue;
      sctx.globalAlpha = a * groupAlpha;
      fillPolygon(geo[s], x, y);
    }

    sctx.globalAlpha = 1;
    x += dw + gap;
  }

  sctx.globalAlpha = 1;

  if (cfg.showDate) drawDateFooter(cfg, dh, y + dh);

  return t;
}

function dateText() {
  return new Date().toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });
}

function drawDateFooter(cfg, dh, clockBottom) {
  const size = dh * 0.085;
  sctx.save();
  sctx.globalAlpha = 0.5;
  sctx.font = `400 ${size.toFixed(1)}px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif`;
  sctx.textAlign = 'center';
  sctx.textBaseline = 'top';
  sctx.fillText(dateText(), W / 2, clockBottom + dh * 0.14);
  sctx.restore();
}

function drawFontStyle(cfg, parts, prevParts, p, colonAlphaValue) {
  const family = cfg.fontFamily || DEFAULTS.fontFamily;
  const full = cfg.showSeconds ? `${parts.hh}:${parts.mm}:${parts.ss}` : `${parts.hh}:${parts.mm}`;
  const prefix = `${parts.hh}:${parts.mm}`;

  let size = 200;
  sctx.font = `400 ${size}px ${family}`;
  const w0 = sctx.measureText(full).width || 1;
  size = size * ((viewW * 0.84) / w0);
  const maxH = viewH * (cfg.showSeconds ? 0.46 : 0.62);
  if (size > maxH) size = maxH;

  const drawBlock = (pp, alpha) => {
    const f = cfg.showSeconds ? `${pp.hh}:${pp.mm}:${pp.ss}` : `${pp.hh}:${pp.mm}`;
    const pre = `${pp.hh}:${pp.mm}`;
    sctx.font = `600 ${size.toFixed(1)}px ${family}`;
    const fullW = sctx.measureText(f).width;
    const preW = sctx.measureText(pre).width;
    const x = (W - fullW) / 2;
    const y = H / 2;

    sctx.globalAlpha = alpha;
    sctx.fillText(pre, x, y);
    if (cfg.showSeconds) {
      sctx.globalAlpha = alpha * clamp(cfg.secondsDim, 0.1, 1);
      sctx.fillText(f.slice(pre.length), x + preW, y);
    }
    sctx.globalAlpha = 1;
    return { x, y };
  };

  sctx.save();
  sctx.textAlign = 'left';
  sctx.textBaseline = 'middle';

  let box;
  if (prevParts && p < 1) {
    drawBlock(prevParts, 1 - p);
    box = drawBlock(parts, p);
  } else {
    box = drawBlock(parts, 1);
  }

  if (cfg.showDate) {
    const dsize = size * 0.11;
    sctx.globalAlpha = 0.5;
    sctx.font = `400 ${dsize.toFixed(1)}px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif`;
    sctx.textAlign = 'center';
    sctx.textBaseline = 'top';
    sctx.fillText(dateText(), W / 2, box.y + size * 0.5 + size * 0.12);
  }

  sctx.restore();
  return size * 0.12;
}

/** 合成：先叠光晕，再盖实心数字，保证颜色不被冲白 */
function composite(cfg, thicknessPx) {
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.filter = 'none';
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cw, ch);

  const glow = clamp(cfg.glow, 0, 1.6);
  if (glow <= 0.02) {
    ctx.drawImage(sharp, 0, 0);
    return;
  }

  const base = Math.max(1.5, thicknessPx * dpr);
  const bw = bloom.width;
  const bh = bloom.height;

  // 半分辨率下 blur 半径也要减半
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.globalCompositeOperation = 'source-over';
  bctx.globalAlpha = 1;
  bctx.filter = 'none';
  bctx.clearRect(0, 0, bw, bh);
  bctx.globalCompositeOperation = 'lighter';

  bctx.filter = `blur(${((base * 1.7) / 2).toFixed(1)}px)`;
  bctx.globalAlpha = Math.min(1, glow * 0.36);
  bctx.drawImage(sharp, 0, 0, bw, bh);

  bctx.filter = `blur(${((base * 0.55) / 2).toFixed(1)}px)`;
  bctx.globalAlpha = Math.min(1, glow * 0.6);
  bctx.drawImage(sharp, 0, 0, bw, bh);

  bctx.filter = 'none';
  bctx.globalAlpha = 1;

  ctx.globalCompositeOperation = 'lighter';
  ctx.drawImage(bloom, 0, 0, cw, ch);

  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.drawImage(sharp, 0, 0);
}

/* ------------------------------------------------------------------ 循环 */

function driftOffset(cfg, now) {
  const d = cfg.burnin?.drift;
  if (!d?.enabled) return { x: 0, y: 0 };
  const secs = now.getTime() / 1000;
  const px = Math.max(60, d.periodMinutes * 60);
  const py = px * 1.37;
  return {
    x: Math.sin((2 * Math.PI * secs) / px) * d.amplitudeX,
    y: Math.sin((2 * Math.PI * secs) / py + 1.1) * d.amplitudeY,
  };
}

/**
 * 事件驱动的帧循环：空闲时每秒只醒 1~2 次，只有过渡动画期间才 30fps。
 * 壁纸层常驻 24 小时，不能一直烧 CPU。
 */
function frame() {
  frameTimer = 0;

  const now = nowDate();
  const nowMs = Date.now();

  if (driftEl.clientWidth !== W || driftEl.clientHeight !== H || window.devicePixelRatio !== dpr) {
    viewportDirty = true;
  }
  if (viewportDirty) resize();

  const level = effectiveLevel(cfg, now, override, nowMs, wakeUntil, presence, room, sleepWindow);

  const pulse = cfg.burnin?.pulse;
  let shownLevel = level;
  if (pulse?.enabled && level > 0.001) {
    const k = Math.sin((2 * Math.PI * nowMs) / (pulse.periodSeconds * 1000));
    shownLevel = clamp(level * (1 + k * pulse.amount), 0, 1);
  }
  canvas.style.opacity = level <= 0.001 ? '0' : shownLevel.toFixed(4);

  const off = driftOffset(cfg, now);
  driftEl.style.transform = `translate3d(${off.x.toFixed(2)}px,${off.y.toFixed(2)}px,0)`;

  const parts = timeParts(cfg, now);
  const changed = updateShown(parts, nowMs);
  const p = fadeProgress(nowMs);
  const colon = colonAlpha(cfg, nowMs);

  const fadeMs = Number(cfg.motion?.fadeMs) || 0;
  const colonFadeMs = Number(cfg.motion?.colonFadeMs) || 0;
  const fading =
    (fadeMs > 0 && p < 1) ||
    (colonFadeMs > 0 && Math.abs(shown.colonCur - colon) > 0.004);

  const paintKey = `${Math.floor(now.getTime() / 1000)}|${cfg.colonBlink ? Math.floor(now.getTime() / 500) : 0}|${dirty ? 1 : 0}`;
  if (dirty || changed || fading || paintKey !== lastPaintKey) {
    lastPaintKey = paintKey;
    dirty = false;
    try {
      render(cfg, now, level, nowMs);
    } catch (err) {
      console.error('render failed', err);
    }
  }

  // 下一次唤醒：过渡中约 22fps，否则对准下一个秒/半秒边界
  let delay;
  if (fading) {
    delay = 45;
  } else {
    const toSecond = 1000 - (nowMs % 1000) + 6;
    const toHalf = cfg.colonBlink ? 500 - (nowMs % 500) + 6 : 1000;
    delay = Math.max(20, Math.min(toSecond, toHalf));
  }
  frameTimer = setTimeout(frame, delay);
}

function kick() {
  if (frameTimer) {
    clearTimeout(frameTimer);
    frameTimer = 0;
  }
  frame();
}

/* ------------------------------------------------------------------ 配置同步 */

function applyState(s) {
  if (!s) return;
  if (s.config) cfg = s.config;
  override = s.override || null;
  if (s.presence) presence = s.presence;
  if (s.room) room = s.room;
  if (s.sleep !== undefined) sleepWindow = s.sleep;
  dirty = true;
  if (!frameTimer) kick();
}

async function loadInitial() {
  try {
    const r = await fetch('/api/state', { cache: 'no-store' });
    if (r.ok) applyState(await r.json());
  } catch {
    /* 离线时用默认配置，时钟照常走 */
  }
}

function connectSSE() {
  if (!('EventSource' in window)) return;
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => {
    try {
      applyState(JSON.parse(e.data));
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('presence', (e) => {
    try {
      presence = JSON.parse(e.data);
      dirty = true;
      kick();
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('room', (e) => {
    try {
      const next = JSON.parse(e.data);
      // 服务端每 10 秒会推一次心跳（值可能没变），只有值变了才需要重绘
      const changed = !room || room.value !== next.value || room.ok !== next.ok;
      room = next;
      if (changed) {
        dirty = true;
        kick();
      }
    } catch {
      /* ignore */
    }
  });
  es.addEventListener('notice', (e) => {
    try {
      const d = JSON.parse(e.data);
      showToast(d.text, d.seconds);
    } catch {
      /* ignore */
    }
  });
  es.onerror = () => {
    es.close();
    setTimeout(connectSSE, 3000);
  };
}

let toastTimer = 0;
function showToast(text, seconds = 6) {
  if (!text) return;
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), Math.max(1, seconds) * 1000);
}

/* ------------------------------------------------------------------ 设置抽屉 */

function toggleDrawer(open) {
  drawerOpen = typeof open === 'boolean' ? open : !drawerOpen;
  drawerEl.classList.toggle('open', drawerOpen);
  drawerEl.setAttribute('aria-hidden', String(!drawerOpen));
  if (drawerOpen) {
    const want = '/config?embed=1';
    if (!drawerFrame.getAttribute('src') || drawerFrame.getAttribute('src') === 'about:blank') {
      drawerFrame.src = want;
    } else {
      try {
        drawerFrame.contentWindow.location.reload();
      } catch {
        drawerFrame.src = want;
      }
    }
  }
}

/* ------------------------------------------------------------------ 交互 */

function wake() {
  wakeUntil = Date.now() + 30_000;
}

function showHint() {
  if (drawerOpen || hintCount > 4) return;
  hintCount++;
  hintEl.classList.add('show');
  setTimeout(() => hintEl.classList.remove('show'), 2600);
}

let lastMove = 0;
window.addEventListener('pointermove', () => {
  wake();
  const t = Date.now();
  if (t - lastMove > 20000) {
    lastMove = t;
    showHint();
  }
});

window.addEventListener('keydown', (e) => {
  wake();
  if (e.key === 'c' || e.key === 'C') {
    toggleDrawer();
    e.preventDefault();
  } else if (e.key === 'Escape') {
    toggleDrawer(false);
  }
});

document.getElementById('drawer-close').addEventListener('click', () => toggleDrawer(false));
window.addEventListener('message', (e) => {
  if (e.data?.type === 'close-settings') toggleDrawer(false);
});

window.addEventListener('contextmenu', (e) => e.preventDefault());

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    dirty = true;
    requestWakeLock();
    kick();
  }
});
window.addEventListener('focus', () => {
  dirty = true;
  kick();
});

/* ------------------------------------------------------------------ 屏幕常亮（兜底） */

let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    }
  } catch {
    /* 不支持就算了，宿主进程自己也持有 SetThreadExecutionState */
  }
}

/* ------------------------------------------------------------------ 启动 */

function boot() {
  viewportDirty = true;
  resize();
  window.addEventListener('resize', () => {
    viewportDirty = true;
    kick();
  });

  loadInitial();
  if (!NO_SSE) connectSSE();
  requestWakeLock();
  if (document.fonts?.ready) document.fonts.ready.then(() => { dirty = true; kick(); });

  kick();

  window.__clock = {
    get config() { return cfg; },
    get level() { return effectiveLevel(cfg, new Date(), override, Date.now(), 0, presence, room, sleepWindow); },
    get fadeProgress() { return fadeProgress(Date.now()); },
    redraw() { dirty = true; kick(); },
    setConfig(c) { cfg = c; dirty = true; kick(); },
    debug() {
      const L = layoutFor(cfg, viewW, viewH);
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        dpr: window.devicePixelRatio,
        viewW,
        viewH,
        W,
        H,
        dh: Math.round(L.dh),
        totalW: Math.round(L.totalW),
        canvasCss: canvas.clientWidth,
        canvasCssH: canvas.clientHeight,
        canvasBacking: canvas.width,
        driftCss: driftEl.clientWidth,
        bodyW: document.body.clientWidth,
        visualScale: window.visualViewport?.scale ?? null,
      };
    },
  };
}

boot();
