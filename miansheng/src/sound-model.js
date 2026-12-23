/* sound-model.js — 本地个人声音分类器。
 *
 * 这是一个很小的多项逻辑回归（softmax）：8 个可解释的逐秒声学特征 → 5 个类别。
 * 训练、验证、推理都在本机完成；没有预训练权重，也不会把样本发出去。
 * 它不是医学模型，样本外指标只描述“这几组已标注样本”，不等于对陌生夜晚的保证。
 */
import { clamp, mean, stdDev } from './dsp.js';

export const MODEL_SCHEMA = 'miansheng-sound-model/1';
export const MODEL_CLASSES = [
  { id: 'quiet', name: '安静 / 平稳呼吸', hint: '安静躺着，或平稳的呼吸声' },
  { id: 'snore', name: '打鼾', hint: '睡眠中的规律鼾声' },
  { id: 'voice', name: '人声', hint: '说话、咳嗽、梦话；不是鼾声' },
  { id: 'movement', name: '体动 / 被褥', hint: '翻身、摩擦床单或被子' },
  { id: 'noise', name: '环境声', hint: '空调、风扇、车声等不是本人发出的声音' }
];
export const MODEL_LABEL_IDS = MODEL_CLASSES.map((c) => c.id);
export const MODEL_LABEL_NAMES = Object.fromEntries(MODEL_CLASSES.map((c) => [c.id, c.name]));

/** 训练与实时推理共用的特征顺序；秒级特征来自 OnlineFeatures / SignalClassifier。 */
export const MODEL_FEATURES = [
  { id: 'dbfs', name: '音量 dBFS' },
  { id: 'lowRatio', name: '低频占比' },
  { id: 'midRatio', name: '中频占比' },
  { id: 'highRatio', name: '高频占比' },
  { id: 'zcr', name: '过零率' },
  { id: 'dbStd', name: '秒内音量起伏' },
  { id: 'lowModDb', name: '低频包络起伏' },
  { id: 'clipped', name: '削波比例' }
];
export const MIN_SAMPLES_PER_CLASS = 3;
export const CAPTURE_SECONDS = 4;

function finite(x, fallback = 0) {
  const n = Number(x);
  return Number.isFinite(n) ? n : fallback;
}

/** 从逐秒特征取模型输入。必须保持顺序不变，模型对象里也会保存这份 schema。 */
export function featureVector(sec = {}) {
  return [
    finite(sec.dbfs, -100),
    clamp(finite(sec.lowRatio), 0, 1),
    clamp(finite(sec.midRatio), 0, 1),
    clamp(finite(sec.highRatio), 0, 1),
    clamp(finite(sec.zcr), 0, 1),
    finite(sec.dbStd, 0),
    finite(sec.lowModDb, 0),
    clamp(finite(sec.clipped), 0, 1)
  ];
}

/** 简单可复现的 PRNG，只用于切分样本，避免每次运行得到不同的验证结果。 */
function mulberry32(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(list, seed) {
  const arr = list.slice();
  const rand = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function standardizer(rows) {
  const F = rows[0].x.length;
  const mu = Array.from({ length: F }, (_, j) => mean(rows.map((r) => r.x[j])));
  const sd = Array.from({ length: F }, (_, j) => Math.max(1e-3, stdDev(rows.map((r) => r.x[j]))));
  return { mean: mu, std: sd };
}

function normalize(x, stats) {
  return x.map((v, j) => (v - stats.mean[j]) / stats.std[j]);
}

function softmax(logits) {
  const m = Math.max(...logits);
  const ex = logits.map((z) => Math.exp(z - m));
  const s = ex.reduce((a, b) => a + b, 0) || 1;
  return ex.map((e) => e / s);
}

/**
 * 拟合带 L2 的多项逻辑回归。样本很少，用全批量 Adam，不引入任何依赖。
 * rows: [{x:number[], y:number, w:number}]
 */
export function fitSoftmax(rows, K, { epochs = 420, lr = 0.055, l2 = 0.02 } = {}) {
  if (!rows.length || !Number.isFinite(K) || K < 2) throw new Error('训练样本或类别数无效');
  const F = rows[0].x.length;
  const stats = standardizer(rows);
  const xs = rows.map((r) => normalize(r.x, stats));
  const W = Array.from({ length: K }, () => new Float64Array(F));
  const b = new Float64Array(K);
  const mW = Array.from({ length: K }, () => new Float64Array(F));
  const vW = Array.from({ length: K }, () => new Float64Array(F));
  const mb = new Float64Array(K);
  const vb = new Float64Array(K);
  const beta1 = 0.9, beta2 = 0.999, eps = 1e-8;
  const totalW = rows.reduce((a, r) => a + r.w, 0) || 1;

  for (let ep = 1; ep <= epochs; ep++) {
    const dW = Array.from({ length: K }, () => new Float64Array(F));
    const db = new Float64Array(K);
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const y = rows[i].y;
      const w = rows[i].w / totalW;
      const z = W.map((row, k) => b[k] + row.reduce((s, v, j) => s + v * x[j], 0));
      const p = softmax(z);
      for (let k = 0; k < K; k++) {
        const err = (p[k] - (k === y ? 1 : 0)) * w;
        db[k] += err;
        for (let j = 0; j < F; j++) dW[k][j] += err * x[j];
      }
    }
    // L2 只约束权重，不约束偏置。
    for (let k = 0; k < K; k++) {
      for (let j = 0; j < F; j++) dW[k][j] += l2 * W[k][j];
    }
    const t = ep;
    for (let k = 0; k < K; k++) {
      for (let j = 0; j < F; j++) {
        mW[k][j] = beta1 * mW[k][j] + (1 - beta1) * dW[k][j];
        vW[k][j] = beta2 * vW[k][j] + (1 - beta2) * dW[k][j] * dW[k][j];
        const mh = mW[k][j] / (1 - Math.pow(beta1, t));
        const vh = vW[k][j] / (1 - Math.pow(beta2, t));
        W[k][j] -= lr * mh / (Math.sqrt(vh) + eps);
      }
      mb[k] = beta1 * mb[k] + (1 - beta1) * db[k];
      vb[k] = beta2 * vb[k] + (1 - beta2) * db[k] * db[k];
      const mhb = mb[k] / (1 - Math.pow(beta1, t));
      const vhb = vb[k] / (1 - Math.pow(beta2, t));
      b[k] -= lr * mhb / (Math.sqrt(vhb) + eps);
    }
  }
  return {
    mean: stats.mean,
    std: stats.std,
    weights: W.map((row) => Array.from(row)),
    bias: Array.from(b),
    predict(x) {
      const nx = normalize(x, stats);
      return softmax(W.map((row, k) => b[k] + row.reduce((s, v, j) => s + v * nx[j], 0)));
    }
  };
}

function classWeights(rows, K) {
  const counts = new Array(K).fill(0);
  for (const r of rows) counts[r.y]++;
  return rows.map((r) => ({ ...r, w: rows.length / (K * Math.max(1, counts[r.y])) }));
}

function metricsFor(pairs, K) {
  const cm = Array.from({ length: K }, () => new Array(K).fill(0));
  for (const { y, pred } of pairs) cm[y][pred]++;
  const total = pairs.length || 1;
  let correct = 0;
  for (let k = 0; k < K; k++) correct += cm[k][k];
  const f1 = [];
  for (let k = 0; k < K; k++) {
    const tp = cm[k][k];
    const fp = cm.reduce((s, row) => s + row[k], 0) - tp;
    const fn = cm[k].reduce((a, b) => a + b, 0) - tp;
    f1.push((tp || fp || fn) ? (2 * tp) / Math.max(1, 2 * tp + fp + fn) : 0);
  }
  return {
    accuracy: Math.round((correct / total) * 1000) / 1000,
    macroF1: Math.round(mean(f1) * 1000) / 1000,
    confusion: cm
  };
}

/**
 * 在“整段样本”粒度做分层 K 折交叉验证，再用全部数据训练最终模型。
 * 同一段录音切出的多个秒不会同时落入训练和验证，避免虚高的验证分。
 */
export function trainSoundModel(samples, { folds = 3, seed = 20261224 } = {}) {
  const clean = [];
  for (const s of samples || []) {
    if (!s || !MODEL_LABEL_IDS.includes(s.label) || !Array.isArray(s.features)) continue;
    const features = s.features.filter((x) => Array.isArray(x) && x.length === MODEL_FEATURES.length && x.every(Number.isFinite));
    if (!features.length) continue;
    clean.push({ id: String(s.id || clean.length), label: s.label, features });
  }
  if (!clean.length) throw new Error('还没有带标签的声音样本');
  const perClass = Object.fromEntries(MODEL_LABEL_IDS.map((id) => [id, clean.filter((s) => s.label === id).length]));
  const missing = MODEL_LABEL_IDS.filter((id) => perClass[id] < MIN_SAMPLES_PER_CLASS);
  if (missing.length) {
    const err = new Error(`每个类别至少需要 ${MIN_SAMPLES_PER_CLASS} 段样本；还缺：${missing.map((id) => MODEL_LABEL_NAMES[id]).join('、')}`);
    err.code = 'insufficient_samples';
    err.perClass = perClass;
    throw err;
  }
  const K = MODEL_LABEL_IDS.length;
  const k = Math.max(2, Math.min(folds, 6, ...MODEL_LABEL_IDS.map((id) => perClass[id])));
  const foldBySample = new Map();
  for (const id of MODEL_LABEL_IDS) {
    const group = shuffle(clean.filter((s) => s.label === id), seed + MODEL_LABEL_IDS.indexOf(id));
    group.forEach((s, i) => foldBySample.set(s.id, i % k));
  }
  const yOf = (s) => MODEL_LABEL_IDS.indexOf(s.label);
  const toRows = (list) => list.flatMap((s) => s.features.map((x) => ({ x, y: yOf(s) })));
  const oof = [];
  let trainedFolds = 0;
  for (let f = 0; f < k; f++) {
    const train = clean.filter((s) => foldBySample.get(s.id) !== f);
    const test = clean.filter((s) => foldBySample.get(s.id) === f);
    const trainRows = toRows(train);
    if (!train.length || !test.length || new Set(trainRows.map((r) => r.y)).size < 2) continue;
    const model = fitSoftmax(classWeights(trainRows, K), K);
    trainedFolds++;
    for (const sample of test) {
      const probs = MODEL_LABEL_IDS.map(() => 0);
      for (const x of sample.features) {
        const p = model.predict(x);
        for (let c = 0; c < K; c++) probs[c] += p[c] / sample.features.length;
      }
      const pred = probs.indexOf(Math.max(...probs));
      oof.push({ y: yOf(sample), pred, sampleId: sample.id });
    }
  }
  if (!oof.length) throw new Error('样本太少，无法进行留出验证；每个类别再多加一段');
  const cv = metricsFor(oof, K);
  const allRows = toRows(clean);
  const finalFit = fitSoftmax(classWeights(allRows, K), K);
  const trainPairs = allRows.map((r) => ({ y: r.y, pred: finalFit.predict(r.x).indexOf(Math.max(...finalFit.predict(r.x))) }));
  const trainM = metricsFor(trainPairs, K);
  const usable = cv.macroF1 >= 0.5 && cv.accuracy >= 0.6;
  const warnings = [];
  if (!usable) warnings.push('样本外表现不足：当前模型不会覆盖规则结果，请继续采集或检查标签。');
  if (Math.min(...Object.values(perClass)) < 6) warnings.push('每类样本仍少于 6 段，验证波动会很大。');
  return {
    schema: MODEL_SCHEMA,
    version: 1,
    createdAt: Date.now(),
    labels: MODEL_LABEL_IDS.slice(),
    features: MODEL_FEATURES.map((f) => f.id),
    mean: finalFit.mean,
    std: finalFit.std,
    weights: finalFit.weights,
    bias: finalFit.bias,
    usable,
    training: {
      samples: clean.length,
      seconds: clean.reduce((a, s) => a + s.features.length, 0),
      perClass,
      cvFolds: trainedFolds,
      cvAccuracy: cv.accuracy,
      cvMacroF1: cv.macroF1,
      trainAccuracy: trainM.accuracy,
      confusion: cv.confusion,
      warning: warnings.join(' ') || null
    }
  };
}

/** 校验导入或从 IndexedDB 读出的模型，拒绝坏数据。 */
export function validateSoundModel(m) {
  if (!m || m.schema !== MODEL_SCHEMA || m.version !== 1) throw new Error('不是眠声支持的声音模型文件');
  if (!Array.isArray(m.labels) || m.labels.length < 2 || m.labels.some((l) => !MODEL_LABEL_IDS.includes(l)) || new Set(m.labels).size !== m.labels.length) throw new Error('模型的类别列表无效');
  const K = m.labels.length, F = MODEL_FEATURES.length;
  if (!Array.isArray(m.mean) || m.mean.length !== F || !Array.isArray(m.std) || m.std.length !== F) throw new Error('模型的特征维度不匹配');
  if (!Array.isArray(m.weights) || m.weights.length !== K || m.weights.some((r) => !Array.isArray(r) || r.length !== F || r.some((v) => !Number.isFinite(v)))) throw new Error('模型权重无效');
  if (!Array.isArray(m.bias) || m.bias.length !== K || m.bias.some((v) => !Number.isFinite(v))) throw new Error('模型偏置无效');
  if (m.features && (m.features.length !== F || m.features.some((f, i) => f !== MODEL_FEATURES[i].id))) throw new Error('模型特征顺序不兼容，请用当前版本重新训练');
  return m;
}

export class SoundModel {
  constructor(raw) {
    validateSoundModel(raw);
    this.raw = raw;
    this.labels = raw.labels.slice();
    this.mean = raw.mean.slice();
    this.std = raw.std.map((v) => Math.max(1e-3, Number(v) || 1));
    this.weights = raw.weights.map((r) => r.slice());
    this.bias = raw.bias.slice();
    this.usable = raw.usable !== false;
    this.training = raw.training || {};
  }

  predict(sec) {
    const x = featureVector(sec).map((v, j) => (v - this.mean[j]) / this.std[j]);
    const logits = this.weights.map((row, k) => this.bias[k] + row.reduce((s, v, j) => s + v * x[j], 0));
    const probs = softmax(logits);
    let top = 0;
    for (let k = 1; k < probs.length; k++) if (probs[k] > probs[top]) top = k;
    return { label: this.labels[top], confidence: Math.round(probs[top] * 1000) / 1000, probabilities: probs };
  }

  /**
   * 给规则标签增加模型意见。只有模型在留出验证中达到最低门槛且 top 概率 ≥ threshold
   * 才允许改写标签；否则保留规则标签，并在 sec.model 里记录“不同意见”供审计。
   */
  apply(sec, { threshold = 0.62 } = {}) {
    const base = sec.label;
    const p = this.predict(sec);
    sec.ruleLabel = base;
    sec.model = { label: p.label, confidence: p.confidence, probabilities: p.probabilities };
    let label = base;
    if (this.usable && p.label !== base && p.confidence >= threshold) label = p.label;
    sec.label = label;
    sec.labelSource = label !== base ? 'model' : 'rule';
    return label;
  }
}

/** 训练数据摘要，用于设置页/训练面板。 */
export function describeTrainingSamples(samples) {
  const perClass = Object.fromEntries(MODEL_LABEL_IDS.map((id) => [id, 0]));
  let seconds = 0;
  for (const s of samples || []) {
    if (!MODEL_LABEL_IDS.includes(s?.label)) continue;
    perClass[s.label]++;
    seconds += Array.isArray(s.features) ? s.features.length : 0;
  }
  return { perClass, samples: Object.values(perClass).reduce((a, b) => a + b, 0), seconds };
}
