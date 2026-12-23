/* analysis.js — 从 epoch 序列推断入睡/夜醒/睡眠时间，并整理时间线。
 *
 * 重要：这里没有脑电/眼电，不能做 N1/N2/N3/REM 分期。
 * 只用「体动 + 声音事件 + 时长」估计睡/醒与连续性，报告里必须标明“估算”。
 */
import { clamp, mean, median, quantile } from './dsp.js';
import { summarizeDisturbances } from './disturbance.js';

export const LABELS = {
  quiet: { name: '安静睡眠', short: '安静', color: '#668c82' },
  snore: { name: '打鼾', short: '打鼾', color: '#c6a56b' },
  voice: { name: '人声', short: '人声', color: '#ae94b6' },
  movement: { name: '体动', short: '体动', color: '#8192a9' },
  noise: { name: '环境声', short: '环境', color: '#bd8d73' },
  awake: { name: '清醒', short: '清醒', color: '#b67c83' },
  missing: { name: '未记录', short: '缺失', color: '#34373c' }
};

const WAKE_MIN_MOTION = 18;      // 一个 30s epoch 里体动超过 18s
const AWAKENING_MIN_SEC = 300;   // 连续清醒 >= 5 分钟算一次夜醒
const ONSET_WINDOW_SEC = 600;    // 连续 10 分钟安静才认为入睡
const ONSET_QUIET_RATIO = 0.85;

function smoothAwake(flags) {
  const out = flags.slice();
  for (let i = 0; i < flags.length; i++) {
    let on = 0, n = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(flags.length - 1, i + 2); j++) {
      on += flags[j] ? 1 : 0;
      n++;
    }
    out[i] = on / n >= 0.6;
  }
  return out;
}

/**
 * @param {object} session
 * @param {Array} session.epochs
 * @param {number} session.durationSec
 * @param {Array} session.manualWakes 相对开始的秒数
 */
export function analyzeNight(session) {
  const epochs = (session.epochs || []).slice().sort((a, b) => a.t - b.t);
  const durationSec = Math.max(1, Math.round(session.durationSec || 0));
  const step = epochs.length > 1
    ? median(epochs.slice(1).map((e, i) => e.t - epochs[i].t)) || 30
    : 30;
  const totalSlots = Math.max(1, Math.ceil(durationSec / step));
  const scale = Math.max(0.2, step / 30);
  const bySlot = new Map();
  for (const e of epochs) bySlot.set(Math.round(e.t / step), e);

  const slots = [];
  for (let i = 0; i < totalSlots; i++) {
    const e = bySlot.get(i);
    if (e) {
      const motion = e.movementSec || 0;
      const noise = e.noiseSec || 0;
      // “我醒了”只标记按下时刻所在的那个 epoch，不追溯改写此前 5 分钟。
      const manual = (session.manualWakes || []).some((m) => m >= e.t && m < e.t + step);
      const rawAwake = manual || motion >= WAKE_MIN_MOTION * scale || (motion >= 8 * scale && noise >= 8 * scale);
      slots.push({ ...e, index: i, awakeRaw: rawAwake, missing: false });
    } else {
      slots.push({
        t: i * step, durationSec: step, index: i, missing: true, awakeRaw: false,
        dba: null, label: 'missing', quietSec: 0, snoreSec: 0, movementSec: 0,
        voiceSec: 0, noiseSec: 0, modelSec: 0, breathBpm: null, breathConf: 0
      });
    }
  }

  const awakeSmoothed = smoothAwake(slots.map((s) => s.awakeRaw));
  slots.forEach((s, i) => { s.awake = awakeSmoothed[i] && !s.missing; });

  // 入睡：从开始起，首个「接下来 10 分钟里 >=85% 非清醒」的位置。
  let onsetIdx = -1;
  const win = Math.max(1, Math.round(ONSET_WINDOW_SEC / step));
  for (let i = 0; i < slots.length; i++) {
    const slice = slots.slice(i, i + win);
    if (slice.length < Math.min(win, 6)) break;
    const ok = slice.filter((s) => !s.awake && !s.missing).length / slice.length;
    if (ok >= ONSET_QUIET_RATIO) { onsetIdx = i; break; }
  }
  if (onsetIdx < 0) {
    const first = slots.findIndex((s) => !s.missing);
    onsetIdx = first >= 0 ? first : 0;
  }

  // 最后一段连续清醒（>=5 分钟）从睡眠期里剔除，作为“早上醒来后的赖床”。
  let lastWakeStart = slots.length;
  for (let i = slots.length - 1; i >= 0; i--) {
    if (slots[i].awake) lastWakeStart = i;
    else break;
  }
  const finalWakeSec = (slots.length - lastWakeStart) * step;
  const hasFinalWake = lastWakeStart > onsetIdx && finalWakeSec >= AWAKENING_MIN_SEC;
  const sleepEndIdx = hasFinalWake ? lastWakeStart : slots.length;

  const onsetSec = Math.min(onsetIdx * step, durationSec);
  const sleepEndSec = Math.min(sleepEndIdx * step, durationSec);
  const inSleep = slots.slice(onsetIdx, sleepEndIdx);

  let wasoSec = 0;
  let sleepSec = 0;
  let quietSec = 0, snoreSec = 0, voiceSec = 0, movementSec = 0, noiseSec = 0;
  let awakeRuns = [];
  let run = 0;

  for (const s of inSleep) {
    const d = s.durationSec || step;
    if (s.missing) continue;
    if (s.awake) {
      wasoSec += d;
      run += d;
    } else {
      if (run >= AWAKENING_MIN_SEC) awakeRuns.push(run);
      run = 0;
      sleepSec += d;
      quietSec += d * ((s.quietSec || 0) / d);
      snoreSec += d * ((s.snoreSec || 0) / d);
      voiceSec += d * ((s.voiceSec || 0) / d);
      movementSec += d * ((s.movementSec || 0) / d);
      noiseSec += d * ((s.noiseSec || 0) / d);
    }
  }
  if (run >= AWAKENING_MIN_SEC) awakeRuns.push(run);

  // 睡眠中的体动如果很短，仍算睡眠；这里从“睡眠构成”里单列但不重复计时。
  const composition = {
    quiet: Math.max(0, quietSec),
    snore: Math.max(0, snoreSec),
    voice: Math.max(0, voiceSec),
    movement: Math.max(0, movementSec),
    noise: Math.max(0, noiseSec)
  };
  const compTotal = Object.values(composition).reduce((a, b) => a + b, 0) || 1;

  const recordedSec = slots.filter((s) => !s.missing).reduce((a, s) => a + (s.durationSec || step), 0);
  const coverage = clamp(recordedSec / durationSec, 0, 1);
  const tst = Math.max(0, sleepSec);
  const sleepEfficiency = durationSec > 0 ? Math.min(1, tst / durationSec) : 0;

  const breathEpochs = slots.filter((s) => !s.missing && s.breathBpm && s.breathConf >= 0.22 && !s.awake);
  const breathing = breathEpochs.length
    ? Math.round(median(breathEpochs.map((s) => s.breathBpm)) * 10) / 10
    : null;
  const breathSamples = breathEpochs.map((s) => s.breathBpm);
  const breathingRange = breathSamples.length >= 4
    ? [Math.round(quantile(breathSamples, 0.1)), Math.round(quantile(breathSamples, 0.9))]
    : null;

  // 环境底噪要排除本人鼾声/体动，否则“打鼾”会被误算成“房间吵”。
  const noiseEpochs = slots.filter((s) => !s.missing && Number.isFinite(s.dba));
  const ambientEpochs = noiseEpochs.filter((s) =>
    (s.label === 'quiet' || s.label === 'noise')
    && (s.snoreSec || 0) <= 2
    && (s.voiceSec || 0) <= 2
    && (s.movementSec || 0) <= 2
  );
  const noiseAvg = ambientEpochs.length
    ? 10 * Math.log10(ambientEpochs.reduce((a, s) => a + Math.pow(10, s.dba / 10), 0) / ambientEpochs.length)
    : null;
  const noiseP95 = ambientEpochs.length ? quantile(ambientEpochs.map((s) => s.dba), 0.95) : null;
  const noiseMax = ambientEpochs.length ? Math.max(...ambientEpochs.map((s) => s.dbMax || s.dba)) : null;
  const noiseFloor = ambientEpochs.length ? quantile(ambientEpochs.map((s) => s.dba), 0.1) : null;

  const allEvents = (session.events || []).slice().sort((a, b) => a.start - b.start);
  const noiseEvents = allEvents.filter((e) => e.type === 'noise');
  const voiceEvents = allEvents.filter((e) => e.type === 'voice');
  const snoreEvents = allEvents.filter((e) => e.type === 'snore');
  const movementEvents = allEvents.filter((e) => e.type === 'movement');

  const clipping = mean(noiseEpochs.map((s) => s.clippedPct || 0));
  const medianDb = median(noiseEpochs.map((s) => s.dbfs));
  const flags = [];
  if (durationSec < 3 * 3600) flags.push('short');
  if (coverage < 0.85) flags.push('gaps');
  if (clipping > 0.5) flags.push('clipping');
  if (medianDb < -78) flags.push('mic_quiet');
  if (noiseAvg !== null && noiseAvg > 48) flags.push('noisy');
  const confidence = flags.includes('short') || flags.includes('gaps') || flags.includes('mic_quiet')
    ? (flags.length >= 2 ? 'low' : 'medium')
    : (durationSec >= 5 * 3600 && clipping < 0.2 ? 'high' : 'medium');

  const segments = buildSegments(slots, step, durationSec);
  const disturbances = summarizeDisturbances(allEvents, { startSec: onsetSec, endSec: sleepEndSec });
  const noiseSeries = noiseEpochs.map((s) => ({ t: s.t, dba: s.dba }));
  const breathSeries = slots
    .filter((s) => !s.missing && s.breathBpm)
    .map((s) => ({ t: s.t, bpm: s.breathBpm, conf: s.breathConf }));

  const metrics = {
    durationSec,
    timeInBedMin: Math.round(durationSec / 60),
    sleepLatencyMin: Math.round(onsetSec / 60),
    sleepEndSec: Math.round(sleepEndSec),
    tstMin: Math.round(tst / 60),
    wasoMin: Math.round(wasoSec / 60),
    awakenings: awakeRuns.length,
    sleepEfficiency: Math.round(sleepEfficiency * 1000) / 1000,
    snoreRatio: tst > 0 ? Math.round((snoreSec / tst) * 1000) / 1000 : 0,
    snoreMin: Math.round(snoreSec / 60),
    voiceMin: Math.round(voiceSec / 60),
    quietRatio: compTotal > 0 ? Math.round((composition.quiet / compTotal) * 1000) / 1000 : 0,
    movementMin: Math.round(movementSec / 60),
    noiseDuringSleepMin: Math.round(noiseSec / 60),
    breathingBpm: breathing,
    breathingRange,
    coverage: Math.round(coverage * 1000) / 1000,
    confidence,
    flags
  };

  const environment = {
    ...(session.environment || {}),
    measured: {
      leqDba: noiseAvg === null ? null : Math.round(noiseAvg * 10) / 10,
      p95Dba: noiseP95 === null ? null : Math.round(noiseP95 * 10) / 10,
      maxDba: noiseMax === null ? null : Math.round(noiseMax * 10) / 10,
      floorDba: noiseFloor === null ? null : Math.round(noiseFloor * 10) / 10,
      noiseEvents: noiseEvents.length,
      voiceEvents: voiceEvents.length,
      noiseEventMin: Math.round(noiseEvents.reduce((a, e) => a + e.durationSec, 0) / 60),
      snoreEvents: snoreEvents.length,
      movementEvents: movementEvents.length,
      clippingPct: Math.round(clipping * 10) / 10,
      recordedMin: Math.round(recordedSec / 60)
    }
  };

  return {
    metrics,
    composition,
    environment,
    segments,
    slots,
    noiseSeries,
    breathSeries,
    events: allEvents,
    disturbances,
    quality: {
      coverage: metrics.coverage,
      confidence,
      flags,
      medianDbfs: Number.isFinite(medianDb) ? Math.round(medianDb * 10) / 10 : null,
      clippingPct: Math.round(clipping * 10) / 10
    }
  };
}

function buildSegments(slots, step, durationSec) {
  const bins = [];
  const binSec = 60;
  const count = Math.ceil(durationSec / binSec);
  for (let i = 0; i < count; i++) {
    const from = i * binSec, to = Math.min((i + 1) * binSec, durationSec);
    const overlap = slots.filter((s) => s.t < to && s.t + step > from && !s.missing);
    if (!overlap.length) {
      bins.push({ t: from, label: 'missing', dba: null });
      continue;
    }
    let awakeSec = 0, total = 0;
    const weights = {};
    let dbaSum = 0, dbaN = 0;
    for (const s of overlap) {
      const d = Math.min(s.t + step, to) - Math.max(s.t, from);
      total += d;
      if (s.awake) awakeSec += d;
      else weights[s.label] = (weights[s.label] || 0) + d;
      if (Number.isFinite(s.dba)) { dbaSum += s.dba * d; dbaN += d; }
    }
    const label = awakeSec / total >= 0.5
      ? 'awake'
      : Object.entries(weights).sort((a, b) => b[1] - a[1])[0]?.[0] || 'quiet';
    bins.push({ t: from, label, dba: dbaN ? Math.round((dbaSum / dbaN) * 10) / 10 : null });
  }
  const segments = [];
  for (const b of bins) {
    const last = segments[segments.length - 1];
    if (last && last.label === b.label) last.end = b.t + binSec;
    else segments.push({ start: b.t, end: b.t + binSec, label: b.label });
  }
  return segments;
}

export function compositionList(composition) {
  const total = Object.values(composition).reduce((a, b) => a + b, 0) || 1;
  return ['quiet', 'snore', 'movement', 'noise', 'voice'].map((key) => ({
    key,
    ...LABELS[key],
    seconds: Math.round(composition[key] || 0),
    pct: Math.round(((composition[key] || 0) / total) * 1000) / 10
  }));
}

export function formatClock(totalSec, { withSeconds = false } = {}) {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (withSeconds) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return h > 0 ? `${h}小时${m}分` : `${m}分`;
}

export function formatHM(totalSec) {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}`;
}
