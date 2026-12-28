'use strict'

/**
 * Siri 2.5 · 本机个性化唤醒声学模型（轻量、可解释、纯本地）
 *
 * 这里不是重新训练神经 KWS，也不是声纹识别。它学习的是「这个人怎么叫 Siri」：
 *   - 每句录音只在本机提取 13 维 MFCC（已做倒谱均值方差归一化），量化前的
 *     Float32 特征序列才落盘；原始 PCM 用完即丢，不上传、不写盘。
 *   - 同一说话人在不同音量 / 语速 / 情绪 / 情境下的叫法彼此相似；用子序列
 *     DTW（Dynamic Time Warping）找最像你的一句，得到 0–1 的相似度。
 *   - 通用的 sherpa-onnx KWS 仍是第一级候选器；学成（≥3 个正例、≥2 种情况）
 *     后，KWS 候选阈值可降到 0.10 以多抓一些轻声/模糊叫法，再由个人相似度
 *     门限决定是否真的唤醒，从而压住更多误唤醒。
 *
 * 该文件是 CommonJS：kws-worker.mjs 通过 createRequire 使用，main.cjs 也在
 * 持久化/日常追加样本时调用同一套纯函数，保证训练与应用一致。
 */

const crypto = require('node:crypto')

const MODEL = 'wake-personal-mfcc13-v1'
const SAMPLE_RATE = 16000
const DIMS = 13
const FFT_SIZE = 512
const WIN = 400 // 25 ms @ 16 kHz
const HOP = 160 // 10 ms @ 16 kHz
const N_MELS = 26

const MIN_POSITIVES = 3
const MIN_SCENARIOS = 2
const MAX_POSITIVES = 24
const MAX_NEGATIVES = 12
const CANDIDATE_THRESHOLD = 0.10
const GATE_MIN = 0.56
const GATE_MAX = 0.78
// Siri 2.6: 真实多情境样本彼此太不像时（低于这个最低一致性）不激活个人门控，
// 继续用通用 KWS；否则会把用户自己的正常叫法也挡掉。保留样本并提示重录。
const MIN_INTRA_FOR_ACTIVE = 0.60
// 个人门限取“正例之间最不相似的一对”下方一点：默认留 0.09 的余量，让用户
// 没录过的新情境也有机会通过；反例（别人的 Siri/普通话）只用来把门限抬高。
const GATE_MARGIN = 0.09
const NEGATIVE_MARGIN = 0.04

const MANUAL_SCENARIOS = Object.freeze(['normal', 'soft', 'far', 'fast', 'slow', 'tired', 'bright', 'noisy', 'walking'])
const POSITIVE_SCENARIOS = Object.freeze([...MANUAL_SCENARIOS, 'daily'])
const NEGATIVE_SCENARIO = 'negative'

const SCENARIO_LABELS = Object.freeze({
  normal: '平常叫一声',
  soft: '小声叫',
  far: '隔远一点',
  fast: '着急时叫',
  slow: '慢一点叫',
  tired: '刚睡醒叫',
  bright: '提高音调',
  noisy: '有背景声时叫',
  walking: '走动着叫',
  daily: '日常叫醒',
  negative: '反例',
})

// ---------------------------------------------------------------------------
// MFCC front-end（16 kHz，13 维 c1..c13，逐句 CMVN）
// ---------------------------------------------------------------------------

function hzToMel(f) { return 2595 * Math.log10(1 + f / 700) }
function melToHz(m) { return 700 * (Math.pow(10, m / 2595) - 1) }

const FILTERS = (() => {
  const minHz = 60
  const maxHz = 7600
  const nBins = FFT_SIZE / 2 + 1
  const edges = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(hzToMel(minHz) + (hzToMel(maxHz) - hzToMel(minHz)) * (i / (N_MELS + 1))))
  const filters = []
  for (let m = 1; m <= N_MELS; m++) {
    const lo = edges[m - 1]
    const ce = edges[m]
    const hi = edges[m + 1]
    const weights = new Float32Array(nBins)
    let sum = 0
    for (let k = 0; k < nBins; k++) {
      const f = (k * SAMPLE_RATE) / FFT_SIZE
      let v = 0
      if (f >= lo && f <= ce) v = (f - lo) / Math.max(1e-9, ce - lo)
      else if (f > ce && f <= hi) v = (hi - f) / Math.max(1e-9, hi - ce)
      weights[k] = v
      sum += v
    }
    const norm = sum || 1
    for (let k = 0; k < nBins; k++) weights[k] /= norm
    filters.push(weights)
  }
  return filters
})()

// DCT-II 矩阵，第 0 行是 c0（能量，丢弃），保留 k=1..13。
const DCT = Array.from({ length: DIMS + 1 }, (_, k) =>
  Array.from({ length: N_MELS }, (_, n) => Math.cos((Math.PI * k * (n + 0.5)) / N_MELS)))

const HAMMING = (() => {
  const w = new Float32Array(WIN)
  for (let i = 0; i < WIN; i++) w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1))
  return w
})()

function fftInPlace(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr
      const ti = im[i]; im[i] = im[j]; im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let j = 0; j < len / 2; j++) {
        const u = i + j
        const v = u + len / 2
        const tr = re[v] * cr - im[v] * ci
        const ti = re[v] * ci + im[v] * cr
        re[v] = re[u] - tr
        im[v] = im[u] - ti
        re[u] += tr
        im[u] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

function pcm16ToFloat(pcm) {
  const n = Math.floor(pcm.length / 2)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = pcm.readInt16LE(i * 2) / 32768
  return out
}

/** 20 ms 能量自适应 VAD，返回按时间排序的语音段（帧为 10 ms 特征帧单位）。 */
function activeSegments(samples) {
  const nFrames = Math.floor((samples.length - WIN) / HOP) + 1
  if (nFrames < 5) return []
  const rms = new Float32Array(nFrames)
  for (let i = 0; i < nFrames; i++) {
    let sum = 0
    const base = i * HOP
    for (let k = 0; k < WIN; k++) { const v = samples[base + k]; sum += v * v }
    rms[i] = Math.sqrt(sum / WIN)
  }
  const sorted = Float32Array.from(rms).sort()
  const floor = sorted[Math.floor(sorted.length * 0.2)] || 0
  const peak = sorted[sorted.length - 1] || 0
  const threshold = Math.max(0.003, Math.min(0.035, floor * 2.5), Math.min(0.035, peak * 0.035))
  const gapFrames = 35 // 350 ms 以内的停顿视为同一句
  const minActive = 5 // 50 ms 以上才算了语音
  const pad = 5
  const segments = []
  let start = -1
  let last = -1
  let count = 0
  const close = () => {
    if (start >= 0 && count >= minActive) {
      segments.push({
        start: Math.max(0, start - pad),
        end: Math.min(nFrames, last + 1 + pad),
        active: count,
      })
    }
    start = -1
    last = -1
    count = 0
  }
  for (let i = 0; i < nFrames; i++) {
    if (rms[i] > threshold) {
      if (start < 0) { start = i; count = 0 }
      last = i
      count += 1
    } else if (start >= 0 && i - last > gapFrames) {
      close()
    }
  }
  close()
  return { segments, nFrames, floor, peak, threshold }
}

function pickSegment(segments, pick = 'longest') {
  if (!Array.isArray(segments) || !segments.length) return null
  if (pick === 'last') return segments[segments.length - 1]
  if (pick === 'first') return segments[0]
  let best = segments[0]
  for (const seg of segments) if (seg.active > best.active) best = seg
  return best
}

/** 从 Float32 采样提取已 CMVN 的 MFCC 帧序列（flat Float32Array）。 */
function featuresFromSamples(samples, { pick = 'longest' } = {}) {
  if (!(samples instanceof Float32Array) || samples.length < WIN + HOP * 3) return null
  const analysis = activeSegments(samples)
  const seg = pickSegment(analysis?.segments, pick)
  if (!seg) return null
  const from = seg.start * HOP
  const to = Math.min(samples.length, seg.end * HOP + (WIN - HOP))
  const span = samples.subarray(from, to)
  if (span.length < WIN + HOP * 2) return null
  const nFrames = Math.floor((span.length - WIN) / HOP) + 1
  if (nFrames < 3) return null
  const pre = new Float32Array(span.length)
  pre[0] = span[0]
  for (let i = 1; i < span.length; i++) pre[i] = span[i] - 0.97 * span[i - 1]

  const re = new Float32Array(FFT_SIZE)
  const im = new Float32Array(FFT_SIZE)
  const power = new Float32Array(FFT_SIZE / 2 + 1)
  const mels = new Float32Array(N_MELS)
  const flat = new Float32Array(nFrames * DIMS)
  for (let fi = 0; fi < nFrames; fi++) {
    re.fill(0)
    im.fill(0)
    const base = fi * HOP
    for (let k = 0; k < WIN; k++) re[k] = pre[base + k] * HAMMING[k]
    fftInPlace(re, im)
    for (let k = 0; k < power.length; k++) power[k] = re[k] * re[k] + im[k] * im[k]
    for (let m = 0; m < N_MELS; m++) {
      const weights = FILTERS[m]
      let energy = 0
      for (let k = 0; k < weights.length; k++) energy += power[k] * weights[k]
      mels[m] = Math.log(Math.max(energy, 1e-10))
    }
    for (let k = 1; k <= DIMS; k++) {
      let s = 0
      const row = DCT[k]
      for (let m = 0; m < N_MELS; m++) s += row[m] * mels[m]
      flat[fi * DIMS + (k - 1)] = s
    }
  }
  // 逐句倒谱均值方差归一化：压住音量/麦克风增益/信道差异，保留音色与发音形状。
  const mean = new Float64Array(DIMS)
  const variance = new Float64Array(DIMS)
  for (let fi = 0; fi < nFrames; fi++) for (let d = 0; d < DIMS; d++) mean[d] += flat[fi * DIMS + d]
  for (let d = 0; d < DIMS; d++) mean[d] /= nFrames
  for (let fi = 0; fi < nFrames; fi++) {
    for (let d = 0; d < DIMS; d++) {
      const v = flat[fi * DIMS + d] - mean[d]
      variance[d] += v * v
      flat[fi * DIMS + d] = v
    }
  }
  for (let d = 0; d < DIMS; d++) {
    const std = Math.max(0.05, Math.sqrt(variance[d] / nFrames))
    for (let fi = 0; fi < nFrames; fi++) flat[fi * DIMS + d] /= std
  }
  const ms = Math.round(((seg.end - seg.start) * HOP / SAMPLE_RATE) * 1000)
  return { features: flat, frames: nFrames, dims: DIMS, ms, activeFrames: seg.active }
}

function featuresFromPcm(pcm, opts = {}) {
  if (!pcm || pcm.length < SAMPLE_RATE * 2 * 0.2) return null
  return featuresFromSamples(pcm16ToFloat(pcm), opts)
}

function encodeFeatures(flat) {
  const buf = Buffer.alloc(flat.length * 4)
  for (let i = 0; i < flat.length; i++) buf.writeFloatLE(flat[i], i * 4)
  return buf.toString('base64')
}

function decodeFeatures(sample) {
  const buf = Buffer.from(String(sample.data || ''), 'base64')
  const n = buf.length / 4
  const flat = new Float32Array(n)
  for (let i = 0; i < n; i++) flat[i] = buf.readFloatLE(i * 4)
  return { features: flat, frames: n / DIMS, dims: DIMS }
}

/** 从 PCM 提取可持久化的紧凑样本模板（仅特征，不含音频）。 */
function extractTemplate(pcm, opts = {}) {
  const f = featuresFromPcm(pcm, opts)
  if (!f) return null
  return { encoding: MODEL, frames: f.frames, dims: DIMS, ms: f.ms, data: encodeFeatures(f.features) }
}

// ---------------------------------------------------------------------------
// 子序列 DTW：参考模板必须被完整匹配，待测音频允许左右有额外上下文
// ---------------------------------------------------------------------------

const INF = 1e18

function frameDistance(tpl, ci, cand, cj) {
  const ti = ci * DIMS
  const cjIdx = cj * DIMS
  let s = 0
  for (let d = 0; d < DIMS; d++) { const v = tpl[ti + d] - cand[cjIdx + d]; s += v * v }
  return Math.sqrt(s / DIMS)
}

function dtwDistance(template, candidate) {
  const M = template.frames
  const N = candidate.frames
  if (!(M > 0) || !(N > 0)) return INF
  let prev = new Float64Array(N)
  let cur = new Float64Array(N)
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < N; j++) {
      let best = 0
      if (i > 0) {
        best = prev[j]
        if (j > 0 && prev[j - 1] < best) best = prev[j - 1]
        if (j > 1 && prev[j - 2] < best) best = prev[j - 2]
      }
      cur[j] = best + frameDistance(template.features, i, candidate.features, j)
    }
    const swap = prev; prev = cur; cur = swap
  }
  let m = INF
  for (let j = 0; j < N; j++) if (prev[j] < m) m = prev[j]
  return m / M
}

function similarity(template, candidate) {
  if (!template || !candidate) return 0
  const d = dtwDistance(template, candidate)
  return Number.isFinite(d) ? 1 / (1 + d) : 0
}

function round3(v) { return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null }

// ---------------------------------------------------------------------------
// Personal 数据模型
// ---------------------------------------------------------------------------

function createPersonal({ autoCollect = true } = {}) {
  return {
    version: 1,
    model: MODEL,
    active: false,
    gateThreshold: null,
    candidateThreshold: CANDIDATE_THRESHOLD,
    autoCollect: autoCollect !== false,
    positives: [],
    negatives: [],
    stats: { intraMin: null, intraMedian: null, negativeMax: null },
    updatedAt: null,
  }
}

function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v) }

function cleanSample(s, kind) {
  if (!isPlainObject(s)) return null
  const frames = Number(s.frames)
  const dims = Number(s.dims)
  if (!Number.isInteger(frames) || frames < 3 || frames > 600 || dims !== DIMS) return null
  const data = typeof s.data === 'string' ? s.data : ''
  if (!data || data.length > 80000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null
  let buf
  try { buf = Buffer.from(data, 'base64') } catch { return null }
  if (buf.length !== frames * dims * 4) return null
  const scenario = kind === 'negative' ? NEGATIVE_SCENARIO : (POSITIVE_SCENARIOS.includes(s.scenario) ? s.scenario : 'normal')
  const source = kind === 'negative' ? 'negative' : (s.source === 'daily' || scenario === 'daily' ? 'daily' : 'scene')
  const ms = Number(s.ms)
  return {
    id: typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 80) : `smp-${crypto.randomUUID()}`,
    scenario,
    scenarioLabel: typeof s.scenarioLabel === 'string' && s.scenarioLabel.trim()
      ? s.scenarioLabel.trim().slice(0, 40)
      : (SCENARIO_LABELS[scenario] || scenario),
    source,
    createdAt: typeof s.createdAt === 'string' && s.createdAt ? s.createdAt.slice(0, 40) : null,
    ms: Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : null,
    encoding: MODEL,
    frames,
    dims,
    data,
  }
}

function median(nums) {
  if (!nums.length) return null
  const a = [...nums].sort((x, y) => x - y)
  const mid = Math.floor(a.length / 2)
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

/** 根据正例/反例重新估算相似度门限与激活状态（纯计算）。 */
function refreshPersonal(personal) {
  const p = {
    ...createPersonal({ autoCollect: personal?.autoCollect !== false }),
    ...(isPlainObject(personal) ? personal : {}),
    version: 1,
    model: MODEL,
  }
  const positives = Array.isArray(p.positives) ? p.positives.map(s => cleanSample(s, 'positive')).filter(Boolean) : []
  let negatives = Array.isArray(p.negatives) ? p.negatives.map(s => cleanSample(s, 'negative')).filter(Boolean) : []
  if (positives.length > MAX_POSITIVES) positives.splice(0, positives.length - MAX_POSITIVES)
  if (negatives.length > MAX_NEGATIVES) negatives.splice(0, negatives.length - MAX_NEGATIVES)
  const decodedPos = positives.map(decodeFeatures)
  const decodedNeg = negatives.map(decodeFeatures)
  let intraMin = null
  let intraMedian = null
  if (decodedPos.length >= 2) {
    const each = []
    for (let i = 0; i < decodedPos.length; i++) {
      let best = 0
      for (let j = 0; j < decodedPos.length; j++) {
        if (i === j) continue
        const s = similarity(decodedPos[j], decodedPos[i])
        if (s > best) best = s
      }
      each.push(best)
    }
    intraMin = round3(Math.min(...each))
    intraMedian = round3(median(each))
  }
  let negativeMax = null
  if (decodedNeg.length && decodedPos.length) {
    let worst = 0
    for (const neg of decodedNeg) {
      let best = 0
      for (const tpl of decodedPos) {
        const s = similarity(tpl, neg)
        if (s > best) best = s
      }
      if (best > worst) worst = best
    }
    negativeMax = round3(worst)
  }
  const covered = new Set(positives.map(s => s.scenario))
  const enough = positives.length >= MIN_POSITIVES && covered.size >= MIN_SCENARIOS && intraMin !== null
  const active = enough && intraMin >= MIN_INTRA_FOR_ACTIVE
  let gateThreshold = null
  if (active) {
    const rawMin = round3(intraMin)
    let raw = rawMin - GATE_MARGIN
    if (negativeMax !== null) raw = Math.max(raw, negativeMax + NEGATIVE_MARGIN)
    raw = Math.min(raw, rawMin - 0.01)
    gateThreshold = round3(Math.min(GATE_MAX, Math.max(GATE_MIN, raw)))
  }
  return {
    version: 1,
    model: MODEL,
    active,
    gateThreshold,
    candidateThreshold: CANDIDATE_THRESHOLD,
    autoCollect: p.autoCollect !== false,
    positives,
    negatives,
    stats: { intraMin, intraMedian, negativeMax },
    updatedAt: typeof p.updatedAt === 'string' && p.updatedAt ? p.updatedAt : null,
  }
}

function normalizePersonal(raw) {
  if (!isPlainObject(raw) || raw.model !== MODEL || Number(raw.version) !== 1) return null
  const rawPos = Array.isArray(raw.positives) ? raw.positives : []
  const rawNeg = Array.isArray(raw.negatives) ? raw.negatives : []
  if (!rawPos.length && !rawNeg.length) {
    return createPersonal({ autoCollect: raw.autoCollect !== false })
  }
  const positives = rawPos.map(s => cleanSample(s, 'positive')).filter(Boolean).slice(-MAX_POSITIVES)
  const negatives = rawNeg.map(s => cleanSample(s, 'negative')).filter(Boolean).slice(-MAX_NEGATIVES)
  const stats = isPlainObject(raw.stats) ? raw.stats : null
  const statsValid = stats
    && (stats.intraMin === null || Number.isFinite(Number(stats.intraMin)))
    && (stats.intraMedian === null || Number.isFinite(Number(stats.intraMedian)))
    && (stats.negativeMax === null || Number.isFinite(Number(stats.negativeMax)))
  const base = {
    positives,
    negatives,
    autoCollect: raw.autoCollect !== false,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : null,
  }
  const gateN = raw.gateThreshold === null ? null : Number(raw.gateThreshold)
  const inconsistentStoredActive = raw.active === true && (
    !statsValid || raw.stats.intraMin === null || Number(raw.stats.intraMin) < MIN_INTRA_FOR_ACTIVE
    || gateN === null || !Number.isFinite(gateN) || gateN > Number(raw.stats.intraMin) - 0.005
  )
  if (!statsValid || typeof raw.active !== 'boolean' || (raw.gateThreshold !== null && !Number.isFinite(Number(raw.gateThreshold))) || inconsistentStoredActive) {
    return refreshPersonal(base)
  }
  // 已持久化的统计只做结构校验；样本变化时一律走 addSample/refreshPersonal 重算。
  return {
    version: 1,
    model: MODEL,
    active: raw.active,
    gateThreshold: raw.gateThreshold === null ? null : Number(raw.gateThreshold),
    candidateThreshold: CANDIDATE_THRESHOLD,
    autoCollect: raw.autoCollect !== false,
    positives,
    negatives,
    stats: {
      intraMin: stats.intraMin === null ? null : Number(stats.intraMin),
      intraMedian: stats.intraMedian === null ? null : Number(stats.intraMedian),
      negativeMax: stats.negativeMax === null ? null : Number(stats.negativeMax),
    },
    updatedAt: base.updatedAt,
  }
}

/**
 * 追加一条已提取的模板（正例或反例），重算门限并返回新 personal。
 * `template` 来自 kws-worker 的 extractSample 结果或 wakeFeed 的 personal.template。
 */
function addSample(personal, template, meta = {}) {
  const base = normalizePersonal(personal) || createPersonal({ autoCollect: personal?.autoCollect !== false })
  const kind = meta.kind === 'negative' ? 'negative' : 'positive'
  if (!isPlainObject(template)) throw new Error('没有收到可用的声音样本。')
  const createdAt = typeof meta.createdAt === 'string' && meta.createdAt ? meta.createdAt : new Date().toISOString()
  const scenario = kind === 'negative' ? NEGATIVE_SCENARIO : (POSITIVE_SCENARIOS.includes(meta.scenario) ? meta.scenario : 'normal')
  const built = {
    id: `smp-${crypto.randomUUID()}`,
    scenario,
    scenarioLabel: typeof meta.scenarioLabel === 'string' && meta.scenarioLabel.trim()
      ? meta.scenarioLabel.trim().slice(0, 40) : (SCENARIO_LABELS[scenario] || scenario),
    source: kind === 'negative' ? 'negative' : (scenario === 'daily' || meta.source === 'daily' ? 'daily' : 'scene'),
    createdAt,
    ms: template.ms,
    encoding: MODEL,
    frames: template.frames,
    dims: DIMS,
    data: template.data,
  }
  const clean = cleanSample(built, kind)
  if (!clean) throw new Error('声音样本格式无效，请再录一次。')
  const positives = [...base.positives]
  const negatives = [...base.negatives]
  if (kind === 'negative') {
    negatives.push(clean)
    if (negatives.length > MAX_NEGATIVES) negatives.splice(0, negatives.length - MAX_NEGATIVES)
  } else {
    if (positives.length >= MAX_POSITIVES) {
      const dailyIdx = positives.findIndex(s => s.source === 'daily')
      if (dailyIdx >= 0) positives.splice(dailyIdx, 1)
      else positives.shift()
    }
    positives.push(clean)
  }
  return refreshPersonal({ ...base, positives, negatives, updatedAt: createdAt })
}

function setAutoCollect(personal, autoCollect) {
  const base = normalizePersonal(personal) || createPersonal({ autoCollect })
  return { ...base, autoCollect: autoCollect !== false }
}

/** 把已保存的 personal 准备好给实时门控用；未激活/无有效模板时返回 null。 */
function prepareRuntimePersonal(personal) {
  const p = normalizePersonal(personal)
  if (!p || p.active !== true || !Number.isFinite(p.gateThreshold) || !p.positives.length) return null
  const templates = []
  for (const sample of p.positives) {
    try {
      const decoded = decodeFeatures(sample)
      if (decoded.frames > 0 && decoded.features.length === decoded.frames * DIMS) {
        templates.push({ id: sample.id, scenario: sample.scenario, scenarioLabel: sample.scenarioLabel, features: decoded.features, frames: decoded.frames })
      }
    } catch { /* skip a broken sample, keep the rest */ }
  }
  if (!templates.length) return null
  return { active: true, gateThreshold: p.gateThreshold, autoCollect: p.autoCollect, templates, positives: p.positives.length, stats: p.stats }
}

function publicPersonal(personal) {
  const p = normalizePersonal(personal)
  if (!p || (!p.positives.length && !p.negatives.length)) {
    const base = p || createPersonal()
    return {
      active: false,
      quality: 'insufficient',
      positives: 0,
      negatives: 0,
      coveredCount: 0,
      scenariosCovered: [],
      samples: [],
      gateThreshold: null,
      candidateThreshold: CANDIDATE_THRESHOLD,
      minPositives: MIN_POSITIVES,
      minScenarios: MIN_SCENARIOS,
      minIntra: MIN_INTRA_FOR_ACTIVE,
      maxPositives: MAX_POSITIVES,
      intraMin: null,
      intraMedian: null,
      negativeMax: null,
      autoCollect: base.autoCollect !== false,
      updatedAt: base.updatedAt || null,
    }
  }
  const covered = [...new Set(p.positives.map(s => s.scenario))]
  const enough = p.positives.length >= MIN_POSITIVES && covered.length >= MIN_SCENARIOS
  const quality = p.active ? 'active' : (enough ? 'inconsistent' : 'insufficient')
  const brief = (s, kind) => ({
    id: s.id, kind, scenario: s.scenario, scenarioLabel: s.scenarioLabel,
    createdAt: s.createdAt, ms: s.ms, source: s.source, frames: s.frames,
  })
  const samples = [
    ...p.positives.map(s => brief(s, 'positive')),
    ...p.negatives.map(s => brief(s, 'negative')),
  ].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
  return {
    active: p.active,
    quality,
    positives: p.positives.length,
    negatives: p.negatives.length,
    coveredCount: covered.length,
    scenariosCovered: covered,
    samples,
    gateThreshold: p.gateThreshold,
    candidateThreshold: CANDIDATE_THRESHOLD,
    minPositives: MIN_POSITIVES,
    minScenarios: MIN_SCENARIOS,
    minIntra: MIN_INTRA_FOR_ACTIVE,
    maxPositives: MAX_POSITIVES,
    intraMin: p.stats.intraMin,
    intraMedian: p.stats.intraMedian,
    negativeMax: p.stats.negativeMax,
    autoCollect: p.autoCollect !== false,
    updatedAt: p.updatedAt,
  }
}

module.exports = {
  MODEL, SAMPLE_RATE, DIMS, MIN_POSITIVES, MIN_SCENARIOS, MAX_POSITIVES, MAX_NEGATIVES,
  CANDIDATE_THRESHOLD, GATE_MIN, GATE_MAX, GATE_MARGIN, NEGATIVE_MARGIN, MIN_INTRA_FOR_ACTIVE,
  MANUAL_SCENARIOS, POSITIVE_SCENARIOS, NEGATIVE_SCENARIO, SCENARIO_LABELS,
  pcm16ToFloat, activeSegments, featuresFromSamples, featuresFromPcm,
  encodeFeatures, decodeFeatures, extractTemplate, dtwDistance, similarity, refreshPersonal,
  createPersonal, normalizePersonal, addSample, setAutoCollect, prepareRuntimePersonal, publicPersonal,
}
