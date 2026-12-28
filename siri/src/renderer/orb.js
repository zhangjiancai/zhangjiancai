// Siri · orb.js
// 经典脚本；对外挂载 window.SiriOrb。
(() => {
  'use strict';
// 「活光灵珠」—— 高 DPI Canvas 2D 绘制：深空玻璃珠、三层流动能量丝、星核、呼吸光环、
// 外圈微尘、前后穿插的轨道、聆听声纹环、思考星环、说话涟漪、诞生与飞行拖尾。
// 全部离线、零依赖、60fps 目标。

const TAU = Math.PI * 2;
const LOGICAL = 240;
const CX = 120;
const CY = 120;
const BASE_R = 56;

const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const rgba = (c, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1).toFixed(3)})`;

function easeOutCubic(t) { t = clamp(t); const u = 1 - t; return 1 - u * u * u; }
function easeInOutCubic(t) { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
function easeOutBack(t, s = 1.70158) {
  t = clamp(t);
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}
function sat(x) { return clamp(x); }
function smoothstep(a, b, x) { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RGB = {
  azure: [86, 166, 255],
  cyan: [106, 226, 255],
  ice: [168, 236, 255],
  violet: [148, 118, 255],
  orchid: [196, 148, 255],
  indigo: [96, 96, 232],
  warm: [255, 226, 194],
  gold: [255, 190, 126],
  white: [247, 249, 255],
  rose: [255, 108, 98],
  amber: [255, 158, 96],
};

// 每个状态的目标「气质」参数（engine 逐帧向它们平滑靠拢）
const PRESETS = {
  idle: {
    energy: 0.64, flow: 0.78, swirl: 0.05, glow: 0.55, bloom: 1.0, violet: 0.44, warm: 0.26,
    crimson: 0.0, radius: 1.0, ring: 0.38, dust: 0.76, spin: 0.42, halo: 0.64, wave: 0.0,
  },
  hover: {
    energy: 0.86, flow: 0.92, swirl: 0.06, glow: 0.8, bloom: 1.035, violet: 0.44, warm: 0.32,
    crimson: 0.0, radius: 1.035, ring: 0.54, dust: 1.0, spin: 0.62, halo: 0.88, wave: 0.0,
  },
  listening: {
    energy: 1.0, flow: 1.06, swirl: 0.1, glow: 0.9, bloom: 1.075, violet: 0.34, warm: 0.2,
    crimson: 0.0, radius: 1.02, ring: 0.74, dust: 0.95, spin: 0.95, halo: 0.88, wave: 1.0,
  },
  recognizing: {
    energy: 0.96, flow: 1.1, swirl: 0.6, glow: 0.84, bloom: 0.93, violet: 0.72, warm: 0.2,
    crimson: 0.0, radius: 0.982, ring: 0.9, dust: 0.82, spin: 1.7, halo: 0.72, wave: 0.45,
  },
  thinking: {
    energy: 1.08, flow: 1.3, swirl: 1.0, glow: 0.92, bloom: 0.86, violet: 0.9, warm: 0.1,
    crimson: 0.0, radius: 0.952, ring: 1.04, dust: 1.18, spin: 2.5, halo: 0.82, wave: 0.0,
  },
  answering: {
    energy: 0.95, flow: 0.96, swirl: 0.08, glow: 0.8, bloom: 1.06, violet: 0.38, warm: 0.62,
    crimson: 0.0, radius: 1.012, ring: 0.58, dust: 0.96, spin: 0.72, halo: 0.78, wave: 0.0,
  },
  speaking: {
    energy: 1.12, flow: 1.08, swirl: 0.05, glow: 0.98, bloom: 1.14, violet: 0.26, warm: 0.95,
    crimson: 0.0, radius: 1.03, ring: 0.86, dust: 1.12, spin: 0.86, halo: 0.98, wave: 0.95,
  },
  error: {
    energy: 0.58, flow: 0.55, swirl: 0.26, glow: 0.44, bloom: 0.93, violet: 0.1, warm: 0.32,
    crimson: 1.0, radius: 0.972, ring: 0.24, dust: 0.42, spin: 0.22, halo: 0.44, wave: 0.0,
  },
};

const RING_DEFS = [
  { r: 73, tilt: -0.42, flat: 0.30, dir: 1, speed: 0.36, phase: 0.4, width: 1.2, hue: 0 },
  { r: 88, tilt: 0.50, flat: 0.19, dir: -1, speed: 0.28, phase: 2.1, width: 0.95, hue: 1 },
  { r: 63, tilt: 1.10, flat: 0.50, dir: 1, speed: 0.52, phase: 4.2, width: 0.9, hue: 2 },
];

const BIRTH_DURATION = 2.95;
// Siri 2.0 — 慢下来的呼吸与诞生。剧情时间仍以 BIRTH_DURATION 为基准，
// 但每帧只推进 1/1.42，实际诞生时长约 4.2 秒；环境自转/呼吸放慢 1.3 倍。
const BIRTH_TIME_SCALE = 1.42;
const AMBIENT_TEMPO = 1.3;
// Siri 2.5 — 自转相位积分：
// 旧实现把环/花瓣/微尘/星芒/声纹弧的角度写成 `t × 可变转速系数`。状态切换时系数在平滑变化，
// 角速度多出 `t × d(系数)/dt` 的一脚，运行越久越夸张。现在每层维护自己的「累计相位 + 角速度」：
//   phase += omega × ambientRate(≈1/(1.3×motionScale)) × realDt
//   omega  以临界阻尼弹簧追向由当前平滑参数算出的目标角速度（story 时间，倍率大 → 加速也更慢）
//   ambientRate 在倍率/降低动效切换时做 0.16s 真实时间缓动（角度连续不跳变，速度短缓动）
// 周期性的呼吸/闪烁/摇摆仍允许直接使用环境时间 t。
const ROTATION_SMOOTH_TIME = 0.20;       // story 秒：角速度临界阻尼缓入/缓出（90% ≈ 0.39 story s）
const ROTATION_RATE_SMOOTH_TIME = 0.16;  // 真实秒：运行中切档（motionScale）时环境时间流速的短暂缓动
const REDUCED_AMBIENT_RATE = 0.18;       // prefers-reduced-motion：沿用 2.1 的慢环境相

// 临界阻尼弹簧推进一步（把角速度 omegaArr[i] 平滑到 target）。accArr[i] 为角速度对角速度的导数估计。
// 数学形式来自 critical damped spring 的闭式步进，避免大步长发散；小过冲时夹到目标。
function stepAngularVelocity(omegaArr, accArr, i, target, dt, smoothTime) {
  const cur = omegaArr[i];
  const acc = accArr[i];
  if (Math.abs(target - cur) < 1e-9 && Math.abs(acc) < 1e-9) {
    omegaArr[i] = target;
    accArr[i] = 0;
    return;
  }
  const w = 2 / smoothTime;
  const x = w * dt;
  const ex = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (acc + w * change) * dt;
  let nextAcc = (acc - w * temp) * ex;
  let out = target + (change + temp) * ex;
  if ((target - cur > 0) === (out > target)) { out = target; nextAcc = 0; }
  if (Math.abs(out - target) < 1e-9 && Math.abs(nextAcc) < 1e-7) { out = target; nextAcc = 0; }
  omegaArr[i] = out;
  accArr[i] = nextAcc;
}

function makeGlowSprite(rgb) {
  const size = 96;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.1, rgba(rgb, 0.96));
  grad.addColorStop(0.3, rgba(rgb, 0.5));
  grad.addColorStop(0.6, rgba(rgb, 0.14));
  grad.addColorStop(0.86, rgba(rgb, 0.03));
  grad.addColorStop(1, rgba(rgb, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

function ringPoint(a, rad, tilt, flat) {
  const x = Math.cos(a) * rad;
  const y = Math.sin(a) * rad * flat;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  return { x: x * ct - y * st, y: x * st + y * ct };
}

class OrbEngine {
  constructor(canvas, { reducedMotion = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.reduced = !!reducedMotion;
    // Siri 2.2：用户可选的动效倍率（相对 2.1 基线）。1 = 2.1 原速；默认由 app 设成 slow 的 1.9。
    this.motionScale = 1;
    this.t = 13.7;
    this.running = false;
    this.scale = 1;
    this.target = 'idle';
    this.forced = null;
    this.p = { ...PRESETS.idle };
    this.gaze = { x: 0, y: 0, tx: 0, ty: 0 };
    this.press = 0;
    this.dragAmt = 0;
    this.hoverAmt = 0;
    this.levelMic = 0;
    this.levelSpeech = 0;
    this.signalWave = null;
    this.motes = [];
    this.innerDust = [];
    this.rings = RING_DEFS.map((r) => ({ ...r }));
    this.sparks = [];
    this.ripples = [];
    this.birthState = { active: true, t: 0 };
    this.arrival = 0;
    this.trailDir = { x: -0.92, y: 0.38 };
    this.trailDirTx = { x: -0.92, y: 0.38 };
    this._last = 0;
    this._rlClock = 0;
    this._trailAcc = 0;
    this._dragAcc = 0;
    this._frame = this._frame.bind(this);
    this.sprites = {
      cyan: makeGlowSprite(RGB.cyan), violet: makeGlowSprite(RGB.violet), warm: makeGlowSprite(RGB.warm),
      white: makeGlowSprite(RGB.white), rose: makeGlowSprite(RGB.rose), amber: makeGlowSprite(RGB.amber),
      orchid: makeGlowSprite(RGB.orchid), azure: makeGlowSprite(RGB.azure),
    };
    this._seedParticles();
    this._initRotation();
    this._resize();
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(canvas);
    }
    window.addEventListener('resize', () => this._resize());
  }

  /* ------------------------------ public API ------------------------------ */

  start() {
    if (this.running) return;
    this.running = true;
    this._last = performance.now();
    requestAnimationFrame(this._frame);
  }

  stop() {
    this.running = false;
  }

  setReducedMotion(value) {
    this.reduced = !!value;
    if (this.reduced && this.birthState.active) this.birthState = { active: false, t: BIRTH_DURATION };
    if (this.rot && !this.running) this.rot.rate = this._rotationRateTarget();
  }

  /**
   * Siri 2.2 · 动效节奏：倍率越大，所有“剧情时间”推进越慢。
   * 只缩放运动本身（呼吸/自转、诞生、平滑、涟漪、火花）；麦克风/朗读振幅仍实时响应。
   * prefers-reduced-motion 走独立短降级，不受此倍率放大。
   */
  setMotionScale(scale) {
    const n = Number(scale);
    this.motionScale = Number.isFinite(n) && n > 0 ? Math.min(6, Math.max(0.25, n)) : 1;
    // 运行中切档由 _updateRotation 对 rotRate 做 0.16s 真实时间缓动（速度平滑、相位不跳）；
    // 尚未启动 / 已停息时（如 app 在首帧前设置默认 1.9×）直接对齐稳态节奏，避免首帧无谓缓变。
    if (this.rot && !this.running) this.rot.rate = this._rotationRateTarget();
    return this.motionScale;
  }

  setState(state) {
    if (typeof state === 'string' && PRESETS[state]) this.target = state;
  }

  setForcedState(state) {
    this.forced = state && PRESETS[state] ? state : null;
  }

  /** CSS px (window 坐标) → 视线目标；inside=false 时目光放松回中心 */
  setPointerPoint(x, y, inside = true) {
    if (!inside || !Number.isFinite(x) || !Number.isFinite(y)) {
      this.gaze.tx = 0;
      this.gaze.ty = 0;
      return;
    }
    const dx = clamp((x - (window.innerWidth - 120)) / 190, -1, 1);
    const dy = clamp((y - 120) / 180, -1, 1);
    this.gaze.tx = dx;
    this.gaze.ty = dy;
  }

  resetGaze() {
    this.gaze.tx = 0;
    this.gaze.ty = 0;
  }

  setPress(on) {
    this.pressTarget = on ? 1 : 0;
  }

  setDrag(on) {
    this.dragTarget = on ? 1 : 0;
  }

  setSignal(mic, speech, wave) {
    this.levelMic = clamp(Number(mic) || 0);
    this.levelSpeech = clamp(Number(speech) || 0);
    this.signalWave = wave || null;
  }

  /* -------- Siri 2.5 · 自转相位积分（所有旋转通道） -------- */

  _rotationRateTarget() {
    if (this.reduced) return REDUCED_AMBIENT_RATE;
    return 1 / ((this.motionScale || 1) * AMBIENT_TEMPO);
  }

  /** 由当前平滑状态参数推导的「环境时间角速度」（rad / 环境秒）。稳态数值与 2.2 的 t×系数一致。 */
  _rotationTargets(p = this.p) {
    const swirl = clamp(p.swirl);
    const spin = p.spin;
    return {
      ringHead: this.rings.map((def) => def.speed * def.dir * (1 + spin * 1.9 + swirl * 2.8) * 1.35),
      ringBead: this.rings.map((def) => def.speed * def.dir * (2.6 + swirl * 3.2)),
      motes: this.motes.map((m) => m.speed * (0.32 + spin * 0.72) * (1 + swirl * 1.5)),
      dust: this.innerDust.map((d) => d.speed * (0.5 + spin * 0.7) * (1 + swirl * 1.8)),
      petals: [spin * 0.62],
      wisps: [spin * 1.14],
      rays: [0.17 + swirl * 2.2],
      vortex: [2.7],
      // 聆听时两缕慢转光弧：k=0 → +0.42，k=1 → −0.59（与旧公式 (0.42 + k×0.17)×(k?−1:1) 一致）
      voiceArcs: [0.42, -0.59],
    };
  }

  _initRotation() {
    const targets = this._rotationTargets(this.p);
    // 以 2.2 的初始环境时间 t=13.7 作为固定种子：启动瞬间的相位与旧版一致，不产生视觉跳变。
    const seedTime = 13.7;
    const make = (arr) => ({
      phase: Float64Array.from(arr, (w) => seedTime * w),
      omega: Float64Array.from(arr),
      acc: new Float64Array(arr.length),
    });
    this.rot = {
      rate: this._rotationRateTarget(),
      ringHead: make(targets.ringHead), ringBead: make(targets.ringBead),
      motes: make(targets.motes), innerDust: make(targets.dust),
      petals: make(targets.petals), wisps: make(targets.wisps),
      rays: make(targets.rays), vortex: make(targets.vortex), voiceArcs: make(targets.voiceArcs),
    };
  }

  /**
   * 每帧推进所有旋转相位（在 _update 之后调用，使用更新后的 p）。
   * storyDt：已按 motionScale 放慢的剧情步长（临界阻尼弹簧 / 起步加速度也随倍率变缓）。
   * realDt：真实帧步长（用于环境时间流速 rotRate 的短缓动与相位累计，保证切档速度平滑）。
   */
  _updateRotation(storyDt, realDt) {
    const rot = this.rot;
    if (!rot) return;
    const rateTarget = this._rotationRateTarget();
    rot.rate += (rateTarget - rot.rate) * (1 - Math.exp(-realDt / ROTATION_RATE_SMOOTH_TIME));
    if (Math.abs(rateTarget - rot.rate) < 1e-6) rot.rate = rateTarget;
    const targets = this._rotationTargets(this.p);
    const advance = (channel, targetArr) => {
      const phase = channel.phase, omega = channel.omega, acc = channel.acc;
      for (let i = 0; i < omega.length; i++) {
        stepAngularVelocity(omega, acc, i, targetArr[i], storyDt, ROTATION_SMOOTH_TIME);
        phase[i] += omega[i] * rot.rate * realDt;
      }
    };
    advance(rot.ringHead, targets.ringHead);
    advance(rot.ringBead, targets.ringBead);
    advance(rot.motes, targets.motes);
    advance(rot.innerDust, targets.dust);
    advance(rot.petals, targets.petals);
    advance(rot.wisps, targets.wisps);
    advance(rot.rays, targets.rays);
    advance(rot.vortex, targets.vortex);
    advance(rot.voiceArcs, targets.voiceArcs);
  }

  /**
   * Siri 2.5 · 只读旋转诊断（E2E / 回归用；不做任何修改，只在调用时分配快照）。
   * phase 为累计相位（rad）；omega 为环境时间角速度（rad/环境秒）；realOmega = omega×rotRate（rad/真实秒）；
   * targetOmega 为当前平滑状态参数对应的目标角速度；accel 为临界阻尼弹簧的角加速度状态。
   */
  rotationDiag() {
    const rot = this.rot;
    if (!rot) return null;
    const targets = this._rotationTargets(this.p);
    const rate = rot.rate;
    const pack = (channel, targetArr) => Array.from(channel.omega, (w, i) => ({
      phase: channel.phase[i], omega: w, accel: channel.acc[i], targetOmega: targetArr[i], realOmega: w * rate,
    }));
    return {
      motionScale: this.motionScale, reduced: this.reduced,
      rotRate: rate, rotRateTarget: this._rotationRateTarget(),
      smoothTime: ROTATION_SMOOTH_TIME, rateSmoothTime: ROTATION_RATE_SMOOTH_TIME,
      ambientTempo: AMBIENT_TEMPO, storyT: this.t,
      layers: {
        ringHead: pack(rot.ringHead, targets.ringHead),
        ringBead: pack(rot.ringBead, targets.ringBead),
        motes: pack(rot.motes, targets.motes),
        innerDust: pack(rot.innerDust, targets.dust),
        petals: pack(rot.petals, targets.petals),
        wisps: pack(rot.wisps, targets.wisps),
        rays: pack(rot.rays, targets.rays),
        vortex: pack(rot.vortex, targets.vortex),
        voiceArcs: pack(rot.voiceArcs, targets.voiceArcs),
      },
    };
  }

  /** 重新开始诞生：0 → 星火 → 爆开 → 能量丝花瓣舒展 → 回弹落定 */
  birth() {
    this.birthState = { active: true, t: 0 };
    this.arrival = 0;
    this.sparks.length = 0;
    this.ripples.length = 0;
    this._trailAcc = 0;
    this._trailShot = 0;
    this._dragAcc = 0;
    this.ripples.push({ age: 0, life: 2.0, travel: 58, strength: 0.55, warm: 0.7 });
  }

  /** 窗口在右上角落定：一道轻柔的落定涟漪与回弹 */
  landed() {
    this.arrival = 1;
    this.ripples.push({ age: 0, life: 2.4, travel: 68, strength: 0.8, warm: 0.5 });
    this.ripples.push({ age: 0.12, life: 2.0, travel: 46, strength: 0.55, warm: 0.2 });
    this._burst(22, 1.0);
  }

  pulse(strength = 0.6, warm = 0.3) {
    this.arrival = Math.max(this.arrival, 0.35 * strength);
    this.ripples.push({ age: 0, life: 1.25, travel: 34 + 18 * strength, strength: clamp(strength), warm });
  }

  /* ------------------------------ internals ------------------------------ */

  _seedParticles() {
    const rand = mulberry32(0x1a2b3c4d);
    this.motes = [];
    for (let i = 0; i < 30; i++) {
      const inner = i >= 22;
      this.motes.push({
        baseR: inner ? 50 + rand() * 14 : 64 + rand() * 46,
        a0: rand() * TAU,
        speed: (rand() > 0.35 ? 1 : -1) * (0.06 + rand() * 0.26),
        size: inner ? 1.4 + rand() * 2.6 : 2.0 + rand() * 4.8,
        phase: rand() * TAU,
        twinkle: 0.35 + rand() * 0.9,
        hue: Math.floor(rand() * 4),
        squash: 0.82 + rand() * 0.24,
        inner,
      });
    }
    this.innerDust = [];
    for (let i = 0; i < 18; i++) {
      this.innerDust.push({
        baseR: 0.2 + rand() * 0.6,
        a0: rand() * TAU,
        speed: (rand() > 0.3 ? 1 : -1) * (0.25 + rand() * 0.75),
        size: 2.6 + rand() * 4.2,
        phase: rand() * TAU,
        twinkle: 0.5 + rand() * 1.3,
        hue: Math.floor(rand() * 3),
      });
    }
  }

  _resize() {
    const css = this.canvas.clientWidth || LOGICAL;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const px = Math.max(1, Math.round(css * dpr));
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
    this.scale = px / LOGICAL;
  }

  _frame(now) {
    if (!this.running) return;
    requestAnimationFrame(this._frame);
    const rawDt = (now - this._last) / 1000;
    if (!(rawDt > 0)) return;
    if (this.reduced && rawDt < 0.07) return;
    this._last = now;
    const dt = Math.min(0.05, Math.max(0.001, rawDt));
    // mdt = 剧情时间步长（随动效倍率放慢）；ts = 环境时间步长（呼吸/自转）。
    // reduced-motion 仍是 2.1 的短/瞬时降级（mdt 原速、环境 ×0.18），不随倍率放大。
    const motion = this.motionScale || 1;
    const mdt = this.reduced ? dt : dt / motion;
    const ts = this.reduced ? dt * 0.18 : mdt / AMBIENT_TEMPO;
    this.t += ts;
    this._update(mdt, ts);
    this._updateRotation(mdt, dt);
    this._draw();
  }

  _signals() {
    const eff = this.forced || this.target;
    let mic = this.levelMic;
    let speech = this.levelSpeech;
    let wave = this.signalWave;
    if (this.forced) {
      const t = this.t;
      wave = new Float32Array(72);
      if (eff === 'listening') {
        for (let i = 0; i < 72; i++) {
          const x = i / 72;
          wave[i] = clamp((Math.sin(x * Math.PI * 5 - t * 8.4) * 0.55 + Math.sin(x * Math.PI * 11 + t * 4.7) * 0.3 + Math.sin(x * Math.PI * 19 - t * 11) * 0.16) * 0.9, -1, 1);
        }
        mic = clamp(0.28 + 0.26 * Math.sin(t * 1.05) + 0.24 * Math.pow(Math.abs(Math.sin(t * 2.15 + Math.sin(t * 0.7))), 1.5) + 0.06 * Math.sin(t * 6.3), 0, 1);
        speech = 0;
      } else if (eff === 'speaking') {
        for (let i = 0; i < 72; i++) {
          const x = i / 72;
          const env = 0.45 + 0.4 * Math.abs(Math.sin(t * 3.2 + 0.5));
          wave[i] = clamp((Math.sin(x * Math.PI * 7 + t * 5.1) * 0.55 + Math.sin(x * Math.PI * 15 - t * 7.3) * 0.32 + Math.sin(x * Math.PI * 23 + t * 2.1) * 0.15) * env, -1, 1);
        }
        speech = clamp(0.34 + 0.42 * Math.pow(Math.abs(Math.sin(t * 3.15 + Math.sin(t * 0.8) * 0.7)), 1.3) + 0.12 * Math.abs(Math.sin(t * 7.1)) + 0.06 * Math.sin(t * 0.9), 0, 1);
        mic = 0;
      } else {
        mic = 0;
        speech = 0;
      }
    }
    return { mic: clamp(mic), speech: clamp(speech), wave };
  }

  _update(dt, ts) {
    const state = this.forced || this.target;
    const preset = PRESETS[state] || PRESETS.idle;
    const k = 1 - Math.exp(-dt / 0.42);
    const p = this.p;
    for (const key in preset) p[key] = p[key] + (preset[key] - p[key]) * k;

    // hover / press / drag 平滑
    this.hoverAmt += ((state === 'hover' ? 1 : 0) - this.hoverAmt) * (1 - Math.exp(-dt / 0.34));
    this.press += ((this.pressTarget || 0) - this.press) * (1 - Math.exp(-dt / (this.pressTarget ? 0.045 : 0.14)));
    this.dragAmt += ((this.dragTarget || 0) - this.dragAmt) * (1 - Math.exp(-dt / 0.24));

    // 视线
    const gk = 1 - Math.exp(-dt / 0.42);
    this.gaze.x += (this.gaze.tx - this.gaze.x) * gk;
    this.gaze.y += (this.gaze.ty - this.gaze.y) * gk;

    // 拖拽方向（用视线变化近似指针方向）
    if (this.dragAmt > 0.25) {
      const gvx = this.gaze.x - (this._prevGx ?? this.gaze.x);
      const gvy = this.gaze.y - (this._prevGy ?? this.gaze.y);
      const mag = Math.hypot(gvx, gvy);
      if (mag > 0.0035) {
        this.trailDirTx.x = -gvx / mag;
        this.trailDirTx.y = -gvy / mag;
      }
      const dk = 1 - Math.exp(-dt / 0.12);
      this.trailDir.x += (this.trailDirTx.x - this.trailDir.x) * dk;
      this.trailDir.y += (this.trailDirTx.y - this.trailDir.y) * dk;
    }
    this._prevGx = this.gaze.x;
    this._prevGy = this.gaze.y;

    // 诞生计时
    const birth = this.birthState;
    if (birth.active) {
      birth.t += dt / BIRTH_TIME_SCALE;
      if (birth.t >= BIRTH_DURATION) birth.active = false;
    }
    this.arrival *= Math.exp(-dt / 1.5);
    if (this.arrival < 0.002) this.arrival = 0;

    // 微尘/涟漪/火花
    for (const r of this.ripples) r.age += dt;
    this.ripples = this.ripples.filter((r) => r.age < r.life);

    const sig = this._signals();
    if ((this.forced || this.target) === 'speaking' && sig.speech > 0.1) {
      this._rlClock -= dt;
      if (this._rlClock <= 0) {
        this.ripples.push({ age: 0, life: 1.35 + Math.random() * 0.25, travel: 32 + sig.speech * 26, strength: 0.38 + sig.speech * 0.5, warm: 0.6 + Math.random() * 0.3 });
        this._rlClock = 0.3 + (1 - sig.speech) * 0.22;
        if (this.ripples.length > 9) this.ripples.shift();
      }
    } else {
      this._rlClock = Math.max(0, this._rlClock);
    }

    // 飞行 / 诞生拖尾
    let trailRate = 0;
    if (birth.active) {
      const bt = birth.t;
      if (bt > 0.08 && bt < 2.0) trailRate = 150 * clamp(1 - (bt - 0.3) / 1.65);
      if (bt > 0.6) this.trailDir.x += (-0.92 - this.trailDir.x) * (1 - Math.exp(-dt / 0.4));
      if (bt > 0.6) this.trailDir.y += (0.38 - this.trailDir.y) * (1 - Math.exp(-dt / 0.4));
    } else if (this.dragAmt > 0.3) {
      trailRate = 70 * this.dragAmt;
    }
    if (trailRate > 0) {
      this._trailAcc += trailRate * dt;
      while (this._trailAcc >= 1) {
        this._trailAcc -= 1;
        this._spawnSpark('trail', birth.active ? 0.35 : 0.4);
      }
    } else {
      this._trailAcc = Math.min(this._trailAcc, 2);
    }
    // 更新火花
    for (const s of this.sparks) {
      s.age += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const damp = Math.exp(-1.5 * dt);
      s.vx *= damp;
      s.vy *= damp;
    }
    this.sparks = this.sparks.filter((s) => s.age < s.life);
  }

  _pickSparkColor(warmBias = 0.4) {
    const r = Math.random();
    if (this.p.crimson > 0.4) return r < 0.5 ? 'amber' : 'rose';
    if (r < 0.34 + warmBias * 0.2) return 'warm';
    if (r < 0.68) return 'cyan';
    if (r < 0.86) return 'violet';
    return 'white';
  }

  _spawnSpark(mode, strength = 1) {
    if (this.sparks.length > 110) return;
    if (mode === 'trail') {
      const dir = this.trailDir;
      const ang = Math.atan2(dir.y, dir.x) + (Math.random() - 0.5) * 1.6;
      const rim = BASE_R * (0.55 + Math.random() * 0.55);
      const x = Math.cos(ang) * rim * 0.8 + (Math.random() - 0.5) * 12;
      const y = Math.sin(ang) * rim * 0.8 + (Math.random() - 0.5) * 12;
      const spd = (34 + Math.random() * 84) * strength;
      this.sparks.push({
        x, y,
        vx: Math.cos(ang) * spd + dir.x * spd * 0.35,
        vy: Math.sin(ang) * spd + dir.y * spd * 0.35,
        age: 0, life: 0.5 + Math.random() * 0.7,
        size: 4.5 + Math.random() * 8.5,
        color: this._pickSparkColor(0.7),
      });
    } else {
      const ang = Math.random() * TAU;
      const rad = BASE_R * (0.9 + Math.random() * 0.25);
      const spd = 48 + Math.random() * 95;
      this.sparks.push({
        x: Math.cos(ang) * rad, y: Math.sin(ang) * rad,
        vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
        age: 0, life: 0.55 + Math.random() * 0.75,
        size: 4 + Math.random() * 8,
        color: this._pickSparkColor(0.55),
      });
    }
  }

  _burst(count, strength = 1) {
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * TAU + Math.random() * 0.4;
      const rad = BASE_R * (0.94 + Math.random() * 0.15);
      const spd = (46 + Math.random() * 105) * strength;
      if (this.sparks.length > 130) break;
      this.sparks.push({
        x: Math.cos(ang) * rad, y: Math.sin(ang) * rad,
        vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd,
        age: 0, life: 0.55 + Math.random() * 0.8,
        size: 4.5 + Math.random() * 8.5,
        color: this._pickSparkColor(0.45),
      });
    }
  }

  _spriteFor(hue, crimson) {
    if (crimson > 0.4) return hue % 2 ? this.sprites.rose : this.sprites.amber;
    return [this.sprites.cyan, this.sprites.violet, this.sprites.warm, this.sprites.white][hue % 4];
  }

  /* ------------------------------- drawing ------------------------------- */

  _draw() {
    const ctx = this.ctx;
    const S = this.scale;
    ctx.setTransform(S, 0, 0, S, 0, 0);
    ctx.clearRect(0, 0, LOGICAL, LOGICAL);
    ctx.save();
    ctx.translate(CX, CY);

    const p = this.p;
    const t = this.t;
    const swirl = clamp(p.swirl);
    const violetT = clamp(p.violet);
    const warmT = clamp(p.warm);
    const crimson = clamp(p.crimson);
    const E = p.energy;
    const birth = this.birthState;
    const bt = birth.active ? birth.t : 99;
    const introR = birth.active ? (bt < 0.1 ? 0 : clamp(easeOutBack(clamp((bt - 0.1) / 1.02, 0, 1), 1.35), 0, 1.13)) : 1;
    const introOpen = birth.active ? clamp(easeOutCubic(clamp((bt - 0.08) / 0.88, 0, 1))) : 1;
    const introSpread = birth.active ? easeOutCubic(clamp((bt - 0.28) / 1.6, 0, 1)) : 1;
    const introAlpha = birth.active ? clamp((bt - 0.2) / 1.0, 0, 1) : 1;

    // 调色：由状态权重混合
    const err = mix(RGB.rose, RGB.amber, 0.52);
    let primary = mix(mix(RGB.cyan, RGB.violet, violetT * 0.96), err, crimson * 0.8);
    primary = mix(primary, RGB.warm, warmT * 0.3 * (1 - crimson));
    let secondary = mix(RGB.orchid, RGB.violet, 0.25 + violetT * 0.35);
    secondary = mix(secondary, RGB.cyan, 0.2 * (1 - warmT));
    secondary = mix(secondary, RGB.warm, warmT * 0.34 * (1 - crimson));
    secondary = mix(secondary, err, crimson * 0.8);
    let warm = mix(mix(RGB.warm, RGB.gold, warmT * 0.85), RGB.amber, crimson * 0.8);

    const sig = this._signals();
    const eff = this.forced || this.target;
    const mc = eff === 'listening' ? sig.mic : 0;
    const sp = eff === 'speaking' ? sig.speech : 0;

    const breathe = 0.5 + 0.30 * Math.sin(t * 0.72) + 0.20 * Math.sin(t * 1.17 + 1.3);
    let Rm = p.radius;
    Rm *= 1 + 0.013 * breathe;
    Rm *= 1 + this.hoverAmt * 0.026 - this.press * 0.05 + this.dragAmt * 0.012;
    Rm *= 1 + mc * 0.072 + sp * 0.062;
    Rm *= 1 + this.arrival * 0.045;
    Rm *= 1 + 0.012 * Math.sin(t * 1.7 + 0.4) * (1 - swirl);
    // 错误态：更慢的呼吸、几乎不增长
    if (crimson > 0.3) Rm *= 1 - 0.02 * crimson + 0.008 * crimson * Math.sin(t * 0.9);
    const R = BASE_R * Rm;
    const Rvis = Math.max(0.001, R * Math.max(0, introR));

    // 拖拽形变（沿运动方向略微拉长）
    const dragWarp = this.dragAmt;
    let warpAng = 0;
    if (dragWarp > 0.01) {
      warpAng = Math.atan2(-this.trailDir.y, -this.trailDir.x);
    }
    ctx.save();
    if (dragWarp > 0.01) {
      ctx.rotate(warpAng + Math.PI / 2);
      ctx.scale(1 + dragWarp * 0.055 * (1 + 0.02 * Math.sin(t * 11)), 1 - dragWarp * 0.024);
      ctx.rotate(-(warpAng + Math.PI / 2));
    }

    this._drawAura(ctx, { primary, secondary, warm, crimson }, p, t, R, E, mc, sp, crimson, introAlpha, introSpread);

    // 诞生：星火与冲击环（在珠子后面）
    if (birth.active && bt < 1.15) this._drawBirthBehind(ctx, { primary, secondary, warm }, R, bt);

    // 后半圈轨道 & 外侧微尘
    this._drawRings(ctx, { primary, secondary, warm, crimson }, p, t, R, false, introAlpha, introSpread, mc, sp, E, swirl);
    this._drawMotes(ctx, { warm, crimson }, p, t, R, false, introAlpha, introSpread, mc, sp);

    // 玻璃珠本体
    if (Rvis > 0.25 && bt > 0.055) {
      this._drawSphere(ctx, { primary, secondary, warm, crimson }, p, t, Rvis, R, sig, bt, swirl, E, breathe, mc, sp, crimson);
    }

    // 前半圈轨道 & 前侧微尘
    this._drawRings(ctx, { primary, secondary, warm, crimson }, p, t, R, true, introAlpha, introSpread, mc, sp, E, swirl);
    this._drawMotes(ctx, { warm, crimson }, p, t, R, true, introAlpha, introSpread, mc, sp);

    // 说话涟漪
    this._drawRipples(ctx, { primary, secondary, warm }, R, sp);

    // 聆听/说话的外圈声纹
    if (introAlpha > 0.05) this._drawVoiceRing(ctx, { primary, secondary, warm, crimson }, p, t, R, Rvis, eff, mc, sp, sig.wave, introAlpha);

    // 拖尾/爆裂火花
    this._drawSparks(ctx, introAlpha);

    // 诞生前置闪辉
    if (birth.active && bt < 0.58) this._drawBirthFront(ctx, { primary, warm }, R, bt);

    ctx.restore();
    ctx.restore();

    // 悬停时的极轻外晕（CSS 之外不加矩形，纯径向渐隐）
    void warmT;
  }

  _drawAura(ctx, col, p, t, R, E, mc, sp, crimson, introAlpha, introSpread) {
    const halo = p.halo * (0.9 + 0.1 * Math.sin(t * 0.72 + 0.8)) * (1 + this.hoverAmt * 0.18 + this.arrival * 0.3 + mc * 0.16 + sp * 0.16);
    const alpha = clamp(halo * (0.7 + 0.3 * E) * introSpread + (1 - introSpread) * 0.15);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    let g = ctx.createRadialGradient(0, 0, R * 0.45, 0, 0, 119);
    g.addColorStop(0, rgba(col.primary, 0.25 * alpha));
    g.addColorStop(0.32, rgba(col.secondary, 0.16 * alpha));
    g.addColorStop(0.66, rgba(col.primary, 0.055 * alpha));
    g.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, 119, 0, TAU); ctx.fill();

    g = ctx.createRadialGradient(0, 0, R * 0.74, 0, 0, R * 1.9);
    g.addColorStop(0, rgba(col.primary, 0.27 * alpha));
    g.addColorStop(0.4, rgba(mix(col.primary, col.warm, 0.45 + 0.3 * sp), (0.085 + 0.14 * sp) * alpha));
    g.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, R * 1.9, 0, TAU); ctx.fill();
    ctx.restore();
    void crimson;
  }

  _drawBirthBehind(ctx, col, R, bt) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    // 中心星火：先一点，再亮起
    const grow = easeOutCubic(clamp(bt / 0.22));
    const fade = clamp(1 - Math.pow(bt / 0.98, 1.6));
    const a = grow * fade;
    if (a > 0.005) {
      const s1 = 40 + 110 * grow;
      ctx.globalAlpha = clamp(0.92 * a);
      ctx.drawImage(this.sprites.warm, -s1 / 2, -s1 / 2, s1, s1);
      const s2 = 20 + 58 * grow;
      ctx.globalAlpha = clamp(0.95 * a);
      ctx.drawImage(this.sprites.white, -s2 / 2, -s2 / 2, s2, s2);
      ctx.globalAlpha = 1;
      // 四向星芒
      const rot = bt * 0.9;
      for (let i = 0; i < 4; i++) {
        const ang = rot + (i * Math.PI) / 2;
        const len = (i % 2 === 0 ? 62 : 30) * grow * (0.55 + 0.45 * fade);
        const dx = Math.cos(ang), dy = Math.sin(ang);
        const grad = ctx.createLinearGradient(dx * 3, dy * 3, dx * len, dy * len);
        grad.addColorStop(0, rgba(RGB.white, 0.9 * a));
        grad.addColorStop(0.5, rgba(col.warm, 0.45 * a));
        grad.addColorStop(1, rgba(col.warm, 0));
        ctx.strokeStyle = grad;
        ctx.lineWidth = i % 2 === 0 ? 1.7 : 1;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(dx * 3, dy * 3); ctx.lineTo(dx * len, dy * len); ctx.stroke();
      }
    }
    // 两道扩散的光环（带一点回弹）
    const rings = [
      { delay: 0.06, dur: 0.82, from: 5, to: 103, width: 1.9, color: RGB.warm, strength: 0.62 },
      { delay: 0.2, dur: 0.92, from: 4, to: 88, width: 1.4, color: col.primary, strength: 0.5 },
    ];
    for (const r of rings) {
      const u = clamp((bt - r.delay) / r.dur);
      if (u <= 0 || u >= 1) continue;
      const e = 1 - Math.pow(1 - u, 2.2);
      const rad = lerp(r.from, r.to, e);
      const al = Math.pow(1 - u, 1.7) * r.strength;
      ctx.strokeStyle = rgba(r.color, al);
      ctx.lineWidth = lerp(r.width, 0.45, u);
      ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.stroke();
      ctx.strokeStyle = rgba(r.color, al * 0.22);
      ctx.lineWidth = lerp(7, 1.5, u);
      ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }

  _drawBirthFront(ctx, col, R, bt) {
    const f = clamp(1 - bt / 0.58);
    if (f <= 0) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const a = Math.pow(f, 2.2);
    const rad = R * 2.25;
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
    g.addColorStop(0, rgba(RGB.white, 0.94 * a));
    g.addColorStop(0.2, rgba(col.warm, 0.62 * a));
    g.addColorStop(0.48, rgba(col.primary, 0.2 * a));
    g.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.fill();
    const s = 72 * (0.5 + 0.5 * (1 - f));
    ctx.globalAlpha = clamp(a * 0.85);
    ctx.drawImage(this.sprites.white, -s / 2, -s / 2, s, s);
    ctx.restore();
  }

  _drawRings(ctx, col, p, t, R, front, introAlpha, introSpread, mc, sp, E, swirl) {
    const alphaMul = introAlpha;
    if (alphaMul < 0.01) return;
    const ringBase = clamp(p.ring, 0, 1.3);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (let idx = 0; idx < this.rings.length; idx++) {
      const def = this.rings[idx];
      const sway = Math.sin(t * 0.17 + idx * 1.9) * 0.11;
      const tilt = def.tilt + sway + p.swirl * 0.22 * Math.sin(idx * 2.1 + t * 0.2);
      const flat = clamp(def.flat * (1 - p.swirl * 0.2) + 0.04, 0.08, 0.8);
      let rad = def.r * (0.9 + 0.1 * p.radius) + 1.6 * Math.sin(t * 0.8 + idx * 1.7);
      rad = lerp(rad * 0.42, rad, easeOutCubic(introSpread));
      rad += mc * (3.2 + idx * 1.1) + sp * (2.4 + idx * 0.9);
      rad -= swirl * Math.min(6, rad * 0.07);
      const col1 = idx === 1 ? mix(col.warm, col.primary, 0.32) : idx === 2 ? col.secondary : col.primary;
      const A0 = ringBase * alphaMul * (0.6 + 0.4 * E);
      // 淡的全轨（只画前后半边）
      ctx.save();
      ctx.rotate(tilt);
      ctx.scale(1, flat);
      ctx.beginPath();
      if (front) ctx.ellipse(0, 0, rad, rad, 0, 0.02, Math.PI - 0.02);
      else ctx.ellipse(0, 0, rad, rad, 0, Math.PI + 0.02, TAU - 0.02);
      ctx.lineWidth = def.width / Math.max(0.5, Math.sqrt(flat)) * 0.8;
      ctx.strokeStyle = rgba(col1, clamp((0.11 + 0.12 * swirl + 0.06 * mc) * A0));
      ctx.stroke();
      ctx.restore();

      // 彗尾光弧
      const arcs = swirl > 0.5 ? 2 : 1;
      for (let a = 0; a < arcs; a++) {
        const span = lerp(1.25, 2.0, swirl) * (a === 0 ? 1 : 0.56);
        const head = this.rot.ringHead.phase[idx] + def.phase + a * 2.66;
        const segs = 26;
        for (let s = 0; s < segs; s++) {
          const u0 = s / segs;
          const u1 = (s + 1) / segs;
          const ang0 = head - span + span * u0;
          const ang1 = head - span + span * u1;
          const mid = (ang0 + ang1) / 2;
          const sn = Math.sin(mid);
          if (front ? sn < -0.02 : sn > 0.02) continue;
          const p0 = ringPoint(ang0, rad, tilt, flat);
          const p1 = ringPoint(ang1, rad, tilt, flat);
          const fade = Math.pow(Math.sin(Math.PI * ((u0 + u1) / 2)), 1.5);
          const A = clamp((0.45 + 0.5 * swirl + 0.2 * mc) * fade * A0);
          if (A < 0.01) continue;
          const cc = mix(col1, col.warm, 0.22 + 0.38 * (1 - u1));
          ctx.strokeStyle = rgba(cc, A);
          ctx.lineWidth = (def.width + 0.28 * swirl) * (0.72 + 0.5 * fade);
          ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
          if (s % 3 === 0 && fade > 0.45) {
            ctx.strokeStyle = rgba(cc, A * 0.2);
            ctx.lineWidth = 4.2;
            ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
          }
        }
      }

      // 思考时：沿轨道飞驰的光珠
      if (swirl > 0.3 && front) {
        const beads = 3;
        for (let b = 0; b < beads; b++) {
          const ba = this.rot.ringBead.phase[idx] + b * (TAU / beads) + idx * 1.3;
          if (Math.sin(ba) <= 0) continue;
          const bp = ringPoint(ba, rad, tilt, flat);
          const sz = 7 + 6 * swirl + 2 * Math.sin(t * 4 + b + idx);
          ctx.globalAlpha = clamp((0.32 + 0.58 * swirl) * A0);
          const spr = idx === 0 ? this.sprites.warm : idx === 1 ? this.sprites.violet : this.sprites.cyan;
          ctx.drawImage(spr, bp.x - sz / 2, bp.y - sz / 2, sz, sz);
          ctx.globalAlpha = 1;
        }
      }
    }
    ctx.restore();
  }

  _drawMotes(ctx, col, p, t, R, front, introAlpha, introSpread, mc, sp) {
    if (introAlpha < 0.01) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const swirl = p.swirl;
    const crimson = col.crimson;
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      const isFront = i % 2 === 0;
      if (isFront !== front) continue;
      if (!front && !m.inner) continue; // 后侧只画内圈微尘，避免抢戏
      const ang = m.a0 + this.rot.motes.phase[i];
      let rad = m.baseR;
      rad = lerp(rad * 0.42 + 14, rad, easeOutCubic(introSpread));
      rad *= 1 - swirl * 0.16;
      rad += -sp * -4 + mc * 2.2 + Math.sin(t * 0.5 + m.phase) * 3.2;
      rad = Math.max(30, rad);
      const x = Math.cos(ang) * rad + this.gaze.x * 2.6;
      const y = Math.sin(ang) * rad * m.squash + this.gaze.y * 2.6;
      const tw = 0.4 + 0.6 * Math.pow(0.5 + 0.5 * Math.sin(t * m.twinkle * 1.4 + m.phase), 2);
      const a = clamp(tw * p.dust * introAlpha * (m.inner ? 0.72 : 0.85) * (0.85 + 0.2 * mc));
      if (a < 0.02) continue;
      const spr = crimson > 0.4
        ? (m.hue % 2 ? this.sprites.amber : this.sprites.rose)
        : [this.sprites.cyan, this.sprites.violet, this.sprites.warm, this.sprites.white][m.hue % 4];
      const size = m.size * (2.6 + 0.5 * Math.sin(t * 1.1 + m.phase)) * (1 + sp * 0.12);
      ctx.globalAlpha = a;
      ctx.drawImage(spr, x - size / 2, y - size / 2, size, size);
    }
    ctx.restore();
  }

  _drawSphere(ctx, col, p, t, Rvis, R, sig, bt, swirl, E, breathe, mc, sp, crimson) {
    const gx = this.gaze.x, gy = this.gaze.y;
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, Rvis, 0, TAU);
    ctx.clip();

    // 深空玻璃底
    const Rg = Rvis;
    let bg = ctx.createRadialGradient(-Rg * 0.28, -Rg * 0.36, Rg * 0.04, 0, 0, Rg * 1.04);
    bg.addColorStop(0, 'rgba(40, 47, 98, 0.985)');
    bg.addColorStop(0.34, 'rgba(20, 25, 60, 0.985)');
    bg.addColorStop(0.7, 'rgba(10, 12, 31, 0.99)');
    bg.addColorStop(1, 'rgba(4, 5, 14, 1)');
    ctx.fillStyle = bg;
    ctx.fillRect(-Rg - 2, -Rg - 2, Rg * 2 + 4, Rg * 2 + 4);

    // 内部状态光
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const ig = ctx.createRadialGradient(gx * Rg * 0.08, gy * Rg * 0.08 + Rg * 0.02, 1, 0, 0, Rg * 0.96);
    ig.addColorStop(0, rgba(mix(col.primary, col.warm, 0.32), 0.32 + 0.14 * sp));
    ig.addColorStop(0.42, rgba(col.secondary, 0.15 + 0.09 * sp));
    ig.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = ig;
    ctx.beginPath(); ctx.arc(0, 0, Rg, 0, TAU); ctx.fill();
    ctx.restore();

    // 能量丝花瓣
    this._drawPetals(ctx, col, p, t, Rg, sig, bt, swirl, E, mc, sp, crimson);

    // 珠内微尘
    this._drawInnerDust(ctx, col, p, t, Rg, swirl, E, bt);

    // 玻璃内阴影 + 菲涅尔边缘
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const vg = ctx.createRadialGradient(0, 0, Rg * 0.45, 0, 0, Rg);
    vg.addColorStop(0, 'rgba(2,3,10,0)');
    vg.addColorStop(0.72, 'rgba(2,3,12,0.22)');
    vg.addColorStop(0.93, 'rgba(2,3,12,0.56)');
    vg.addColorStop(1, 'rgba(1,2,8,0.82)');
    ctx.fillStyle = vg;
    ctx.beginPath(); ctx.arc(0, 0, Rg, 0, TAU); ctx.fill();

    ctx.globalCompositeOperation = 'lighter';
    const fg = ctx.createRadialGradient(-Rg * 0.16, -Rg * 0.2, Rg * 0.55, 0, 0, Rg);
    fg.addColorStop(0, rgba(col.primary, 0));
    fg.addColorStop(0.72, rgba(col.primary, 0.06));
    fg.addColorStop(0.9, rgba(mix(col.primary, RGB.white, 0.45), 0.3 * Math.min(1.15, E)));
    fg.addColorStop(0.985, rgba(mix(col.primary, RGB.white, 0.65), 0.5));
    fg.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = fg;
    ctx.beginPath(); ctx.arc(0, 0, Rg, 0, TAU); ctx.fill();
    ctx.restore();

    // 星核
    this._drawCore(ctx, col, p, t, Rg, swirl, E, breathe, sp, mc, gx, gy, crimson);

    // 镜面高光、月牙、底部焦散
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // 左上月牙高光
    const hl = ctx.createLinearGradient(-Rg * 0.74, -Rg * 0.78, Rg * 0.12, -Rg * 0.52);
    hl.addColorStop(0, 'rgba(255,255,255,0)');
    hl.addColorStop(0.28, 'rgba(255,255,255,0.62)');
    hl.addColorStop(0.62, 'rgba(232,244,255,0.34)');
    hl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = hl;
    ctx.beginPath(); ctx.arc(-Rg * 0.04, -Rg * 0.04, Rg * 0.80, -2.63, -1.5);
    ctx.lineWidth = Rg * 0.06; ctx.globalAlpha = 0.55; ctx.stroke();
    ctx.lineWidth = Rg * 0.024; ctx.globalAlpha = 0.9; ctx.stroke();
    ctx.lineWidth = Rg * 0.009; ctx.globalAlpha = 1; ctx.stroke();

    // 主镜面光斑
    ctx.save();
    ctx.translate(-Rg * 0.36, -Rg * 0.42);
    ctx.rotate(-0.58);
    ctx.scale(Rg * 0.26, Rg * 0.125);
    const sg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    sg.addColorStop(0, 'rgba(255,255,255,0.74)');
    sg.addColorStop(0.55, 'rgba(240,248,255,0.28)');
    sg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sg;
    ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill();
    ctx.restore();

    // 次镜面光点
    ctx.save();
    ctx.translate(-Rg * 0.53, -Rg * 0.13);
    ctx.rotate(-0.3);
    ctx.scale(Rg * 0.05, Rg * 0.105);
    const sg2 = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    sg2.addColorStop(0, 'rgba(255,255,255,0.5)');
    sg2.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sg2;
    ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill();
    ctx.restore();

    // 底部折射焦散光弧
    const ca = mix(mix(col.primary, col.warm, 0.42), RGB.white, 0.18);
    ctx.save();
    ctx.rotate(0.02);
    ctx.strokeStyle = rgba(ca, clamp(0.26 + 0.24 * Math.min(1, sp + mc) + crimson * 0.1));
    ctx.lineWidth = Rg * 0.038;
    ctx.beginPath(); ctx.arc(0, 0, Rg * 0.795, 0.34, 1.12); ctx.stroke();
    ctx.strokeStyle = rgba(mix(ca, RGB.white, 0.5), 0.62);
    ctx.lineWidth = Rg * 0.012;
    ctx.beginPath(); ctx.arc(0, 0, Rg * 0.808, 0.42, 1.0); ctx.stroke();
    ctx.restore();

    // 左下极淡的反光弧
    ctx.strokeStyle = rgba(mix(col.secondary, RGB.white, 0.35), 0.16);
    ctx.lineWidth = Rg * 0.022;
    ctx.beginPath(); ctx.arc(0, 0, Rg * 0.82, 2.05, 2.62); ctx.stroke();

    ctx.restore(); // highlights
    ctx.restore(); // clip

    // 外缘细描边
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const rim = ctx.createLinearGradient(-Rg * 0.72, -Rg * 0.76, Rg * 0.72, Rg * 0.86);
    rim.addColorStop(0, rgba(mix(col.primary, RGB.white, 0.55), 0.62));
    rim.addColorStop(0.42, rgba(col.primary, 0.18));
    rim.addColorStop(1, rgba(mix(col.secondary, col.warm, 0.28), 0.48));
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.15;
    ctx.beginPath(); ctx.arc(0, 0, Math.max(0.1, Rg - 0.56), 0, TAU); ctx.stroke();
    ctx.restore();
    void bt;
  }

  _drawPetals(ctx, col, p, t, Rg, sig, bt, swirl, E, mc, sp, crimson) {
    const n = 6;
    const gx = this.gaze.x, gy = this.gaze.y;
    const flow = p.flow;
    const birthActive = bt < BIRTH_DURATION;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const N = 30;
    const seed = [0, 1.07, 2.13, 3.1, 4.23, 5.3];

    // ---- 第一层：六片虹膜能量丝（青蓝 ↔ 紫晶，暖白染在瓣尖） ----
    for (let k = 0; k < n; k++) {
      let open = 1;
      if (birthActive) {
        const raw = (bt - 0.24 - k * 0.06) / 1.12;
        if (raw <= 0) continue;
        open = easeOutBack(clamp(raw), 1.25);
      }
      if (open <= 0.02) continue;
      const dir = k % 2 === 0 ? 1 : -1;
      const base = seed[k] + dir * this.rot.petals.phase[0] + Math.sin(t * 0.27 + k * 1.7) * 0.16 + gx * 0.14;
      const sweep = lerp(1.04 + 0.12 * Math.sin(t * 0.5 + k), TAU * 1.7 + 0.35 * Math.sin(t * 1.3 + k), swirl);
      const rMin = lerp(0.12, 0.43, swirl);
      const rAmp = lerp(0.79, 0.42, swirl) * p.bloom * (1 + sp * 0.14 + mc * 0.08);
      const rPow = lerp(0.82, 0.34, swirl);
      const pts = new Float32Array((N + 1) * 2);
      for (let i = 0; i <= N; i++) {
        const u = i / N;
        const petalShape = Math.pow(Math.sin(Math.PI * u), rPow);
        const petalRn = rMin + rAmp * petalShape;
        const spiralRn = lerp(0.4, 0.88, u) * (1 + 0.05 * Math.sin(u * TAU * 2 + k * 1.3));
        let rn = lerp(petalRn, spiralRn, swirl);
        rn *= 0.3 + 0.7 * open;
        rn += 0.024 * Math.sin(u * 9 + t * 1.9 + k * 2.1) * (0.5 + flow * 0.6) * rn;
        const ang = base + dir * (u - 0.5) * sweep * open + 0.055 * Math.sin(u * 8 + t * 1.2 + k) * flow;
        const rr = Rg * rn;
        const gshift = Math.max(0, 1 - rn) * Rg * 0.13;
        pts[i * 2] = Math.cos(ang) * rr + gx * gshift;
        pts[i * 2 + 1] = Math.sin(ang) * rr + gy * gshift;
      }
      const sx = pts[0], sy = pts[1];
      const mx = pts[N], my = pts[N + 1];
      const ex = pts[N * 2], ey = pts[N * 2 + 1];
      const grad = ctx.createLinearGradient(sx, sy, Math.max(mx, ex), Math.max(my, ey));
      const cBase = mix(col.primary, RGB.white, 0.12 + crimson * 0.04);
      const cBody = k % 2 === 0 ? col.primary : col.secondary;
      const cTip = mix(cBody, col.warm, 0.2 + p.warm * 0.44);
      grad.addColorStop(0, rgba(cBase, 0.22));
      grad.addColorStop(0.4, rgba(cBody, 0.86));
      grad.addColorStop(0.82, rgba(cTip, 0.95));
      grad.addColorStop(1, rgba(cTip, 0.24));

      const path = new Path2D();
      path.moveTo(pts[0], pts[1]);
      for (let i = 1; i <= N; i++) path.lineTo(pts[i * 2], pts[i * 2 + 1]);
      ctx.strokeStyle = grad;
      // 柔和宽光晕（充满颜色的丝雾）
      ctx.globalAlpha = clamp((0.072 + 0.032 * flow) * E * (0.55 + 0.45 * open));
      ctx.lineWidth = (6.1 + sp * 2.9 + mc * 1.1) * (0.72 + 0.28 * open);
      ctx.stroke(path);
      // 中间体
      ctx.globalAlpha = clamp((0.17 + 0.06 * flow) * (0.55 + 0.45 * E) * (0.5 + 0.5 * open));
      ctx.lineWidth = 2.35;
      ctx.stroke(path);
      // 细亮丝
      ctx.globalAlpha = clamp(0.8 * (0.56 + 0.44 * E) * (0.35 + 0.65 * open));
      ctx.lineWidth = 0.95 + swirl * 0.3 + sp * 0.1;
      ctx.stroke(path);
      // 端点的一粒光
      if (swirl < 0.55) {
        ctx.globalAlpha = clamp(0.5 * E * (0.4 + 0.6 * open));
        const dot = 6.4 + sp * 1.9 + mc * 0.9;
        const spr = k % 2 === 0 ? (p.warm > 0.6 ? this.sprites.warm : this.sprites.cyan) : this.sprites.violet;
        ctx.drawImage(spr, ex - dot / 2, ey - dot / 2, dot, dot);
      }
    }

    // ---- 第二层：三缕暖白游丝，只在星核周围打转 ----
    for (let k = 0; k < 3; k++) {
      let open = 1;
      if (birthActive) {
        const raw = (bt - 0.46 - k * 0.055) / 1.05;
        if (raw <= 0) continue;
        open = easeOutBack(clamp(raw), 1.2);
      }
      if (open <= 0.02) continue;
      const dir = k % 2 === 0 ? 1 : -1;
      const base = k * (TAU / 3) + 0.9 + dir * this.rot.wisps.phase[0] + Math.sin(t * 0.4 + k * 2.1) * 0.2 + gx * 0.17;
      const sweep = lerp(1.78 + 0.2 * Math.sin(t * 0.45 + k), TAU * 1.45, swirl);
      const wN = 22;
      const pts = new Float32Array((wN + 1) * 2);
      for (let i = 0; i <= wN; i++) {
        const u = i / wN;
        let rn = 0.1 + 0.3 * Math.pow(Math.sin(Math.PI * u), 0.72) * (0.86 + 0.14 * p.bloom) + 0.2 * swirl;
        rn *= 0.38 + 0.62 * open;
        rn += 0.014 * Math.sin(u * 7 + t * 2.4 + k * 1.7);
        const ang = base + dir * (u - 0.5) * sweep * open + 0.1 * Math.sin(u * 6 + t * 2 + k);
        const rr = Rg * rn;
        const gshift = Math.max(0, 1 - rn) * Rg * 0.16;
        pts[i * 2] = Math.cos(ang) * rr + gx * gshift;
        pts[i * 2 + 1] = Math.sin(ang) * rr + gy * gshift;
      }
      const grad = ctx.createLinearGradient(pts[0], pts[1], pts[wN * 2], pts[wN * 2 + 1]);
      const cw = mix(col.warm, RGB.white, 0.35);
      grad.addColorStop(0, rgba(cw, 0.16));
      grad.addColorStop(0.45, rgba(cw, 0.82));
      grad.addColorStop(1, rgba(mix(col.warm, col.primary, 0.3), 0.18));
      const path = new Path2D();
      path.moveTo(pts[0], pts[1]);
      for (let i = 1; i <= wN; i++) path.lineTo(pts[i * 2], pts[i * 2 + 1]);
      ctx.strokeStyle = grad;
      ctx.globalAlpha = clamp(0.055 * E * open);
      ctx.lineWidth = 4.6;
      ctx.stroke(path);
      ctx.globalAlpha = clamp(0.62 * E * (0.55 + 0.45 * open) * (1 - swirl * 0.35));
      ctx.lineWidth = 0.82;
      ctx.stroke(path);
    }

    // ---- 思考态：玻璃内圈的星环弧光 ----
    if (swirl > 0.06) {
      ctx.strokeStyle = rgba(mix(col.secondary, RGB.white, 0.4), 0.74);
      ctx.globalAlpha = clamp(0.4 * swirl * E);
      ctx.lineWidth = 0.95 + swirl * 0.9;
      const arcR = Rg * 0.865;
      const a0 = this.rot.vortex.phase[0];
      ctx.beginPath(); ctx.arc(0, 0, arcR, a0, a0 + 1.25 + swirl * 1.6); ctx.stroke();
      ctx.globalAlpha = clamp(0.28 * swirl);
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(0, 0, Rg * 0.735, a0 + 2.2, a0 + 3.0 + swirl); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    void sig;
  }

  _drawInnerDust(ctx, col, p, t, Rg, swirl, E, bt) {
    if (bt < 0.45 && bt < BIRTH_DURATION) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const gx = this.gaze.x, gy = this.gaze.y;
    for (let i = 0; i < this.innerDust.length; i++) {
      const d = this.innerDust[i];
      const ang = d.a0 + this.rot.innerDust.phase[i];
      let br = d.baseR;
      br = lerp(br, 0.7 + 0.09 * Math.sin(i * 1.9 + t * 1.4), swirl * 0.55);
      const rad = Rg * br + Math.sin(t * 0.9 + d.phase) * 1.6;
      const x = Math.cos(ang) * rad + gx * Rg * 0.09 * (1 - br * 0.5);
      const y = Math.sin(ang) * rad * 0.94 + gy * Rg * 0.09 * (1 - br * 0.5);
      const tw = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * d.twinkle + d.phase), 2);
      ctx.globalAlpha = clamp(tw * 0.72 * (0.6 + 0.4 * E));
      const spr = p.crimson > 0.4 ? (i % 2 ? this.sprites.amber : this.sprites.rose) : [this.sprites.cyan, this.sprites.violet, this.sprites.warm][d.hue % 3];
      const sz = d.size * (1 + 0.18 * Math.sin(t * 1.3 + d.phase));
      ctx.drawImage(spr, x - sz / 2, y - sz / 2, sz, sz);
    }
    ctx.restore();
    void col;
  }

  _drawCore(ctx, col, p, t, Rg, swirl, E, breathe, sp, mc, gx, gy, crimson) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.35 + Math.sin(t * 0.9));
    const cin = Rg * 0.245 * (1 - swirl * 0.12 + sp * 0.22 + mc * 0.07) * (0.93 + 0.09 * breathe);
    const cx = gx * Rg * 0.13 + Math.sin(t * 0.63) * 0.8;
    const cy = gy * Rg * 0.13 + Math.cos(t * 0.81) * 0.7;
    let cw = mix(col.warm, RGB.white, clamp(0.58 - p.warm * 0.46, 0.14, 0.6));
    cw = mix(cw, col.primary, 0.32 * clamp((p.violet - 0.5) * 2));
    const intensity = clamp(E * (0.85 + 0.15 * pulse) + sp * 0.25, 0, 1.3);

    // 中心光晕（克制一点，把颜色留给能量丝）
    let g = ctx.createRadialGradient(cx, cy, 0, cx, cy, cin * 3.0);
    g.addColorStop(0, rgba(RGB.white, 0.9));
    g.addColorStop(0.1, rgba(cw, 0.72));
    g.addColorStop(0.3, rgba(col.primary, 0.26 * intensity));
    g.addColorStop(0.62, rgba(col.secondary, 0.085 * intensity));
    g.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, cin * 3.0, 0, TAU); ctx.fill();

    // 星芒
    const rayRot = this.rot.rays.phase[0] + (p.violet - 0.4) * 0.8;
    const rayN = 8;
    ctx.lineCap = 'round';
    for (let i = 0; i < rayN; i++) {
      const major = i % 4 === 0;
      const ang = rayRot + (i * TAU) / rayN;
      const len = cin * (major
        ? (2.55 + 0.55 * Math.sin(t * 1.7 + i)) * (1 - sp * 0.2) * (1 - swirl * 0.25) * (1 + mc * 0.12)
        : (1.3 + 0.25 * Math.sin(t * 2.1 + i * 2)) * (1 - swirl * 0.18));
      const dx = Math.cos(ang), dy = Math.sin(ang);
      const ox = cx + dx * cin * 0.2, oy = cy + dy * cin * 0.2;
      const ex = cx + dx * len, ey = cy + dy * len;
      const rg = ctx.createLinearGradient(ox, oy, ex, ey);
      rg.addColorStop(0, rgba(cw, 0.84 * clamp(intensity)));
      rg.addColorStop(0.42, rgba(mix(cw, col.primary, 0.55), 0.28 * clamp(intensity)));
      rg.addColorStop(1, rgba(cw, 0));
      ctx.strokeStyle = rg;
      ctx.lineWidth = major ? 1.2 : 0.8;
      ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ex, ey); ctx.stroke();
    }

    // 炽白核：小、亮、像一颗嵌在玻璃里的星
    const ng = ctx.createRadialGradient(cx - cin * 0.06, cy - cin * 0.06, 0, cx, cy, cin * 0.78);
    ng.addColorStop(0, 'rgba(255,255,255,1)');
    ng.addColorStop(0.3, rgba(cw, 0.95));
    ng.addColorStop(0.62, rgba(mix(cw, col.primary, 0.5), 0.46));
    ng.addColorStop(1, rgba(col.primary, 0));
    ctx.fillStyle = ng;
    ctx.beginPath(); ctx.arc(cx, cy, cin * 0.78, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.beginPath(); ctx.arc(cx, cy, Math.max(1.4, cin * 0.15), 0, TAU); ctx.fill();

    // 错误态：核心上覆一层极淡的暗红，避免刺眼
    if (crimson > 0.05) {
      ctx.fillStyle = rgba(mix(RGB.rose, RGB.amber, 0.5), 0.1 * crimson);
      ctx.beginPath(); ctx.arc(cx, cy, cin * 0.95, 0, TAU); ctx.fill();
    }
    ctx.restore();
    void p;
  }

  _drawRipples(ctx, col, R, sp) {
    if (!this.ripples.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const r of this.ripples) {
      const u = clamp(r.age / r.life);
      const rad = R + 4 + easeOutCubic(u) * r.travel;
      const al = Math.pow(1 - u, 1.8) * r.strength * (0.45 + 0.18 * sp);
      const cc = mix(col.warm, col.primary, 1 - r.warm);
      ctx.strokeStyle = rgba(cc, al);
      ctx.lineWidth = lerp(2.1, 0.55, u);
      ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.stroke();
      ctx.strokeStyle = rgba(col.primary, al * 0.24);
      ctx.lineWidth = lerp(7, 2, u);
      ctx.beginPath(); ctx.arc(0, 0, rad, 0, TAU); ctx.stroke();
    }
    ctx.restore();
  }

  _drawVoiceRing(ctx, col, p, t, R, Rvis, eff, mc, sp, wave, introAlpha) {
    const isListening = eff === 'listening';
    const isSpeaking = eff === 'speaking';
    const isRecognizing = eff === 'recognizing';
    const amt = isListening ? (0.55 + 0.45 * mc) * p.wave : isSpeaking ? p.wave : isRecognizing ? 0.34 : 0;
    if (!isListening && !isSpeaking && !isRecognizing) return;
    if (amt < 0.03) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const alphaIn = introAlpha;
    const baseR = Rvis + (isListening ? 9.5 + mc * 3.2 : isSpeaking ? 11.5 + sp * 3 : 9.5);

    if (isListening) {
      // 一圈从珠缘向外生长的声纹光针：随声量变长、变亮、变粗
      const n = 60;
      const grad = ctx.createRadialGradient(0, 0, baseR - 2, 0, 0, baseR + 30);
      grad.addColorStop(0, rgba(mix(col.primary, RGB.cyan, 0.35), 0.16 * amt));
      grad.addColorStop(0.5, rgba(col.primary, 0.07 * amt));
      grad.addColorStop(1, rgba(col.primary, 0));
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(0, 0, baseR + 30, 0, TAU); ctx.fill();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU - Math.PI / 2;
        const wvRaw = Math.abs(wave ? wave[(i * 6) % wave.length] : Math.sin(i * 0.73 + t * 3));
        // 让波峰聚在左右两侧，形成有机的轮廓（不是均匀的齿轮）
        const shape = 0.65 + 0.35 * Math.pow(Math.abs(Math.sin(a * 1.5 + t * 0.5)), 1.2);
        const len = (2 + 21 * Math.pow(clamp(mc * 1.25), 0.9) * (0.18 + 0.95 * wvRaw)) * amt * shape;
        const r0 = baseR + 1.5 * Math.sin(i * 2.17 + t * 1.2) + 1.2 * Math.sin(a * 3 + t * 0.8);
        const x0 = Math.cos(a) * r0, y0 = Math.sin(a) * r0;
        const x1 = Math.cos(a) * (r0 + len), y1 = Math.sin(a) * (r0 + len);
        const f = i / n;
        const cc = mix(mix(col.primary, RGB.ice, 0.35), col.secondary, f * 0.8);
        const al = clamp((0.26 + 0.62 * Math.min(1, mc * 1.35)) * (0.4 + 0.6 * wvRaw) * amt * alphaIn);
        ctx.strokeStyle = rgba(cc, al);
        ctx.lineWidth = 1.35 + wvRaw * 1.05;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        if (wvRaw > 0.55) {
          ctx.strokeStyle = rgba(cc, al * 0.16);
          ctx.lineWidth = 5.2;
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        }
      }
      // 两缕慢转的光弧，让声纹圆不那么规整
      for (let k = 0; k < 2; k++) {
        const a0 = this.rot.voiceArcs.phase[k] + k * 2.4;
        ctx.strokeStyle = rgba(mix(col.primary, RGB.ice, 0.4), 0.3 * amt * alphaIn);
        ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.arc(0, 0, baseR + 26 + k * 5 + 1.5 * Math.sin(t * 0.9 + k), a0, a0 + 0.95 + 0.25 * Math.sin(t * 0.7 + k)); ctx.stroke();
      }
      ctx.strokeStyle = rgba(mix(col.primary, RGB.ice, 0.3), 0.2 * amt * alphaIn);
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(0, 0, baseR - 2.6, 0, TAU); ctx.stroke();
    } else if (isSpeaking) {
      // 低语时：较少的粗光针，暖白→蜜桃→浅青，配合向外荡开的涟漪
      const n = 44;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU - Math.PI / 2;
        const wvRaw = Math.abs(wave ? wave[(i * 5) % wave.length] : Math.sin(i * 0.73 + t * 3));
        const len = (1.6 + 10.5 * Math.min(1, 0.25 + sp * 0.85) * (0.2 + 0.9 * wvRaw)) * amt;
        const r0 = baseR + 1.4 * Math.sin(i * 1.9 + t * 1.1);
        const x0 = Math.cos(a) * r0, y0 = Math.sin(a) * r0;
        const x1 = Math.cos(a) * (r0 + len), y1 = Math.sin(a) * (r0 + len);
        const f = i / n;
        const cc = mix(mix(col.warm, RGB.white, 0.12), col.primary, f * 0.68);
        const al = clamp((0.3 + 0.52 * Math.min(1, sp * 1.25 + 0.15)) * (0.45 + 0.55 * wvRaw) * amt * alphaIn);
        ctx.strokeStyle = rgba(cc, al);
        ctx.lineWidth = 1.7 + wvRaw * 0.9;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        if (i % 3 === 0 && wvRaw > 0.5) {
          ctx.strokeStyle = rgba(cc, al * 0.2);
          ctx.lineWidth = 5.4;
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        }
      }
      ctx.strokeStyle = rgba(mix(col.warm, col.primary, 0.3), 0.2 * amt * alphaIn);
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(0, 0, baseR - 2.4, 0, TAU); ctx.stroke();
    } else if (isRecognizing) {
      // 辨认中：一圈明灭的星屑，收束成细细的环
      const n = 48;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * TAU - Math.PI / 2;
        const tw = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(t * 5 + i * 0.9), 2);
        const len = 1.2 + 6.5 * tw;
        const r0 = baseR + 1 + 1.4 * Math.sin(i * 1.9 + t * 3);
        const x0 = Math.cos(a) * r0, y0 = Math.sin(a) * r0;
        ctx.strokeStyle = rgba(mix(col.primary, col.secondary, i / n), clamp(0.5 * tw * amt * alphaIn));
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + Math.cos(a) * len, y0 + Math.sin(a) * len); ctx.stroke();
      }
    }
    ctx.restore();
    void R; void p;
  }

  _drawSparks(ctx, introAlpha) {
    if (!this.sparks.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (const s of this.sparks) {
      const u = clamp(s.age / s.life);
      const a = Math.pow(1 - u, 1.5) * clamp(introAlpha + 0.25);
      if (a < 0.02) continue;
      const spr = this.sprites[s.color] || this.sprites.cyan;
      const size = s.size * (1.15 - 0.45 * u);
      ctx.globalAlpha = clamp(a * 0.9);
      ctx.drawImage(spr, s.x - size / 2, s.y - size / 2, size, size);
      ctx.globalAlpha = clamp(a * 0.5);
      ctx.strokeStyle = 'rgba(255,244,232,0.8)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x - s.vx * 0.055, s.y - s.vy * 0.055);
      ctx.stroke();
    }
    ctx.restore();
  }
}

  window.SiriOrb = { OrbEngine };
})();
