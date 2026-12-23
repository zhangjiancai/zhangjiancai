/* dsp.js — 纯计算层：数字滤波、分帧特征、呼吸周期估计。
 * 不依赖 DOM，浏览器与 Node 测试共用。
 */

export const EPS = 1e-12;

export const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
export const ampToDb = (amp) => 20 * Math.log10(Math.max(amp, 1e-7));
export const dbToAmp = (db) => Math.pow(10, db / 20);

export function mean(values) {
  if (!values.length) return 0;
  let s = 0;
  for (const v of values) s += v;
  return s / values.length;
}

export function median(values) {
  if (!values.length) return NaN;
  const a = values.slice().sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function quantile(values, q) {
  if (!values.length) return NaN;
  const a = values.slice().sort((x, y) => x - y);
  const pos = clamp(q, 0, 1) * (a.length - 1);
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

export function stdDev(values) {
  if (values.length < 2) return 0;
  const m = mean(values);
  let s = 0;
  for (const v of values) s += (v - m) * (v - m);
  return Math.sqrt(s / (values.length - 1));
}

/** RBJ Audio EQ Cookbook 带通（0 dB 峰值增益）。 */
export class BiquadBandpass {
  constructor(sampleRate, f1, f2) {
    const nyq = sampleRate / 2;
    const lo = Math.max(20, Math.min(f1, nyq * 0.95));
    const hi = Math.max(lo + 10, Math.min(f2, nyq * 0.98));
    const center = Math.sqrt(lo * hi);
    const q = Math.max(0.25, center / (hi - lo));
    const w0 = (2 * Math.PI * center) / sampleRate;
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b1 = 0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * Math.cos(w0)) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** 两级级联，滚降更接近真实频带能量。 */
export class Band {
  constructor(sampleRate, f1, f2) {
    this.a = new BiquadBandpass(sampleRate, f1, f2);
    this.b = new BiquadBandpass(sampleRate, f1, f2);
  }
  process(x) {
    return this.b.process(this.a.process(x));
  }
}

export const BANDS = {
  low: [40, 300],   // 鼾声基频、低频轰鸣
  mid: [300, 2000], // 人声、呼吸噪声
  high: [2000, 7000] // 翻身摩擦、环境嘶声
};

export function createBands(sampleRate) {
  return {
    low: new Band(sampleRate, ...BANDS.low),
    mid: new Band(sampleRate, ...BANDS.mid),
    high: new Band(sampleRate, ...BANDS.high)
  };
}

/**
 * 把一段 PCM 切成 100 ms 帧，输出与实时 AudioWorklet 完全同构的特征。
 * @param {Float32Array|number[]} samples 单声道 [-1,1]
 * @param {number} sampleRate
 * @param {number} frameSec
 */
export function analyzeSamples(samples, sampleRate, frameSec = 0.1) {
  const bands = createBands(sampleRate);
  const frameLen = Math.max(1, Math.round(sampleRate * frameSec));
  const frames = [];
  let sumSq = 0, peak = 0, lowSq = 0, midSq = 0, highSq = 0;
  let zc = 0, clipped = 0, prev = 0, n = 0;
  let start = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const lo = bands.low.process(x);
    const mi = bands.mid.process(x);
    const hi = bands.high.process(x);
    sumSq += x * x;
    lowSq += lo * lo;
    midSq += mi * mi;
    highSq += hi * hi;
    const ax = Math.abs(x);
    if (ax > peak) peak = ax;
    if (ax > 0.995) clipped++;
    if (i > 0 && ((x >= 0) !== (prev >= 0)) && ax > 1e-5) zc++;
    prev = x;
    n++;

    if (n >= frameLen || i === samples.length - 1) {
      frames.push({
        t: start / sampleRate,
        rms: Math.sqrt(sumSq / n),
        peak,
        low: Math.sqrt(lowSq / n),
        mid: Math.sqrt(midSq / n),
        high: Math.sqrt(highSq / n),
        zcr: zc / Math.max(1, n - 1),
        clipped: clipped / n
      });
      start += n;
      sumSq = peak = lowSq = midSq = highSq = zc = clipped = n = 0;
    }
  }
  return frames;
}

/**
 * 从 1 秒粒度的响度包络里找呼吸周期（自相关）。
 * 打鼾包络、呼吸声包络都以 6–30 次/分的频率起伏。
 */
export class BreathEstimator {
  constructor({ windowSec = 70, minBpm = 6, maxBpm = 30 } = {}) {
    this.windowSec = windowSec;
    this.minBpm = minBpm;
    this.maxBpm = maxBpm;
    this.values = []; // {t, db, active}
  }

  push(t, db, active = true) {
    this.values.push({ t, db, active });
    const cutoff = t - this.windowSec;
    while (this.values.length && this.values[0].t < cutoff) this.values.shift();
    if (this.values.length > 300) this.values.splice(0, this.values.length - 300);
  }

  estimate() {
    const vals = this.values;
    if (vals.length < 25) return null;
    const activeRatio = vals.filter((v) => v.active).length / vals.length;
    if (activeRatio < 0.45) return null;

    // 只用被当前秒分类为安静的片段；不能用非活跃秒的响度去“拼”出周期。
    // 若时间上有缺口，下面的 1 Hz 自相关只应看作包络线索，不是连续呼吸测量。
    const activeVals = vals.filter((v) => v.active && Number.isFinite(v.db));
    if (activeVals.length < 25) return null;
    const db = activeVals.map((v) => v.db);
    const spread = stdDev(db);
    if (!isFinite(spread) || spread < 0.35) return null;

    // 幅度域 + 7 秒滑动均值去趋势，去掉整晚缓慢漂移和空调底噪。
    const amp = db.map((d) => dbToAmp(d));
    const detr = [];
    const half = 3;
    for (let i = 0; i < amp.length; i++) {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - half); j <= Math.min(amp.length - 1, i + half); j++) {
        s += amp[j]; c++;
      }
      detr.push(amp[i] - s / c);
    }
    const m = mean(detr);
    const centered = detr.map((x) => x - m);
    let denom = 0;
    for (const x of centered) denom += x * x;
    if (denom < 1e-10) return null;

    const minLag = Math.max(2, Math.round(60 / this.maxBpm));
    const maxLag = Math.min(Math.floor(centered.length * 0.6), Math.round(60 / this.minBpm));
    let best = { lag: 0, corr: -Infinity };
    for (let lag = minLag; lag <= maxLag; lag++) {
      let num = 0;
      const n = centered.length - lag;
      for (let i = 0; i < n; i++) num += centered[i] * centered[i + lag];
      const corr = num / (denom * (n / centered.length));
      if (corr > best.corr) best = { lag, corr };
    }

    if (!isFinite(best.corr) || best.corr < 0.2) return null;
    // 抛物线插值，把整数秒滞后细化到亚秒。
    const c0 = this._corrAt(centered, denom, best.lag - 1);
    const c1 = best.corr;
    const c2 = this._corrAt(centered, denom, best.lag + 1);
    const den = c0 - 2 * c1 + c2;
    const frac = Math.abs(den) > 1e-9 ? clamp(0.5 * (c0 - c2) / den, -0.5, 0.5) : 0;
    const lag = best.lag + frac;
    const bpm = 60 / lag;
    if (bpm < this.minBpm || bpm > this.maxBpm) return null;

    const confidence = clamp((best.corr - 0.18) / 0.5, 0.05, 0.95)
      * clamp(spread / 1.5, 0.25, 1);
    return {
      bpm: Math.round(bpm * 10) / 10,
      confidence: Math.round(confidence * 100) / 100,
      corr: Math.round(best.corr * 100) / 100,
      periodSec: Math.round(lag * 10) / 10
    };
  }

  _corrAt(centered, denom, lag) {
    if (lag < 1 || lag >= centered.length) return 0;
    let num = 0;
    const n = centered.length - lag;
    for (let i = 0; i < n; i++) num += centered[i] * centered[i + lag];
    return num / (denom * (n / centered.length));
  }
}
