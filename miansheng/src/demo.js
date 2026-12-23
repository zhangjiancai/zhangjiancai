/* demo.js — 不需要真的睡一晚，也能看完整报告。
 * 生成的是一组“像真的”的 epoch 特征，之后走和真实录音完全相同的分析/评分路径。
 */
import { analyzeNight } from './analysis.js';
import { buildAdvice, compareWithSubjective, sleepScore } from './scoring.js';
import { fuseWatch } from './fusion.js';
import { applyConfidence } from './confidence.js';

const STEP = 30;

function lastMorning() {
  const d = new Date();
  d.setHours(7, 0, 0, 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d;
}

function makeEpoch(t, kind, i) {
  const jitter = Math.sin(i * 0.73) * 1.4 + Math.sin(i * 0.19) * 0.8;
  let dba = 28.5 + jitter;
  let lowRatio = 0.43, highRatio = 0.17, zcr = 0.055;
  let snoreSec = 0, movementSec = 0, noiseSec = 0, quietSec = 30;
  let breath = 15.1 + Math.sin(i * 0.09) * 0.8;
  let conf = 0.58;

  if (kind === 'awake') {
    dba = 37 + jitter + Math.abs(Math.sin(i * 1.7)) * 4;
    lowRatio = 0.38; highRatio = 0.22; zcr = 0.09;
    movementSec = 22; quietSec = 5; breath = null; conf = 0;
  } else if (kind === 'snore') {
    dba = 49 + Math.sin(i * 0.47) * 2.8 + jitter;
    lowRatio = 0.69; highRatio = 0.10; zcr = 0.038;
    snoreSec = 23; quietSec = 7; breath = 16.2 + Math.sin(i * 0.11) * 0.7; conf = 0.72;
  } else if (kind === 'noise') {
    dba = 43.5 + jitter;
    lowRatio = 0.47; highRatio = 0.28; zcr = 0.11;
    noiseSec = 21; quietSec = 6; breath = null; conf = 0;
  } else if (kind === 'movement') {
    dba = 35.5 + jitter;
    lowRatio = 0.32; highRatio = 0.29; zcr = 0.13;
    movementSec = 14; quietSec = 12; breath = null; conf = 0;
  }

  return {
    t,
    durationSec: 30,
    dbfs: Math.round((dba - 95) * 10) / 10,
    dba: Math.round(dba * 10) / 10,
    dbMean: Math.round((dba - 1.5) * 10) / 10,
    dbP95: Math.round((dba + 3.2) * 10) / 10,
    dbMax: Math.round((dba + (kind === 'snore' ? 7 : 4.5)) * 10) / 10,
    dbMin: Math.round((dba - 4) * 10) / 10,
    dbStd: kind === 'snore' ? 4.2 : 2.1,
    lowRatio, highRatio, zcr,
    clippedPct: 0,
    quietSec, snoreSec, movementSec, noiseSec,
    breathBpm: breath === null ? null : Math.round(breath * 10) / 10,
    breathConf: conf,
    label: kind === 'awake' ? 'movement' : kind
  };
}

export function buildDemoReport() {
  const durationSec = 7 * 3600 + 42 * 60;
  const end = lastMorning();
  const start = new Date(end.getTime() - durationSec * 1000);
  const epochs = [];
  const n = Math.floor(durationSec / STEP);

  for (let i = 0; i < n; i++) {
    const t = i * STEP;
    const min = t / 60;
    let kind = 'quiet';
    // 躺下后 18 分钟才安静下来
    if (min < 18) kind = 'awake';
    // 03:12 左右醒了 12 分钟
    if (min >= 248 && min < 260) kind = 'awake';
    // 早醒后在床上躺了 8 分钟
    if (min >= 454) kind = 'awake';
    // 几段打鼾
    if ((min >= 55 && min < 92) || (min >= 175 && min < 205) || (min >= 310 && min < 345) || (min >= 392 && min < 414)) kind = 'snore';
    // 一次车声/关门声
    if (min >= 222 && min < 228) kind = 'noise';
    // 另外两次较短异响，方便演示“频繁异响”的口径（与上面合计 3 次）
    if ((min >= 120 && min < 122) || (min >= 260 && min < 263)) kind = 'noise';
    // 零星的翻身
    if ((min >= 145 && min < 147) || (min >= 289 && min < 291) || (min >= 370 && min < 372)) kind = 'movement';
    epochs.push(makeEpoch(t, kind, i));
  }

  const baseSession = {
    id: 'demo',
    isDemo: true,
    startedAt: start.getTime(),
    endedAt: end.getTime(),
    durationSec,
    epochs,
    events: buildEvents(epochs),
    manualWakes: [],
    environment: {
      tempC: 18.4,
      humidity: 52,
      co2: 780,
      lightLux: 0.7,
      locationName: '家 · 卧室',
      weather: {
        label: '大部晴朗',
        code: 1,
        tempMin: 11,
        tempMax: 21,
        humidity: 64,
        wind: 7,
        fetchedAt: end.getTime() - 12 * 3600 * 1000
      }
    },
    settings: {
      targetBedtime: '23:00',
      targetWake: '07:00',
      splOffset: 95
    },
    subjective: { feel: 4, recalledWake: 1, note: '半夜好像醒过一次。' }
  };

  const analysis = analyzeNight(baseSession);
  const report = {
    ...baseSession,
    ...analysis,
    id: 'demo',
    isDemo: true,
    score: null,
    advice: []
  };
  // 示例手表数据：没有真实账号也能看到融合后的报告。
  fuseWatch(report, buildDemoWatch(start, end));
  report.score = sleepScore(report);
  report.advice = buildAdvice(report);
  report.comparison = compareWithSubjective(report, report.subjective);
  applyConfidence(report, { modelActive: false });
  return report;
}

function buildDemoWatch(start, end) {
  const startSec = Math.floor(start.getTime() / 1000);
  const endSec = Math.floor(end.getTime() / 1000);
  const bed = startSec + 10 * 60;
  const wake = endSec - 2 * 60;
  const segments = [];
  let t = bed + 15 * 60; // 15 分钟入睡
  const push = (stage, min) => {
    segments.push({ start: t, end: t + min * 60, state: stage === 'deep' ? 2 : stage === 'light' ? 3 : stage === 'rem' ? 4 : 5, stage, durationMin: min });
    t += min * 60;
  };
  push('light', 22);
  for (let i = 0; i < 4; i++) {
    push('deep', 26);
    push('light', 18);
    push('rem', 18);
    push('light', 18);
    if (i === 1) push('awake', 4);
    if (i === 3) push('awake', 4);
  }
  push('deep', 25);
  push('light', 30);
  push('rem', 20);
  push('awake', 5);
  push('awake', 5);
  // 把最后一段裁到起床时间
  const overflow = t - wake;
  if (overflow > 0) {
    const last = segments[segments.length - 1];
    last.end -= overflow;
    last.durationMin = Math.round((last.end - last.start) / 60);
  }
  const by = { deep: 0, light: 0, rem: 0, awake: 0 };
  for (const s of segments) by[s.stage] += Math.max(0, (s.end - s.start) / 60);
  const awakeMin = Math.round(by.awake);
  const tst = Math.round(by.deep + by.light + by.rem);
  const windowMin = Math.max(1, (wake - bed) / 60);
  return {
    source: 'demo_watch',
    sid: 'demo-watch',
    day: end.toISOString().slice(0, 10),
    bedtime: bed,
    wakeUp: wake,
    bedTimestamp: startSec,
    outBedTimestamp: endSec,
    durationMin: tst,
    efficiency: Math.round(tst / windowMin * 100),
    latencyMin: 15,
    awakeMin,
    awakeCount: segments.filter((s) => s.stage === 'awake').length,
    sleepScore: null,
    stages: { deep: Math.round(by.deep), light: Math.round(by.light), rem: Math.round(by.rem), awake: awakeMin },
    segments,
    avgHr: 62, minHr: 54, maxHr: 78,
    avgSpo2: 97, minSpo2: 94, avgBreath: 14,
    updatedAt: wake,
    zoneOffset: 28800
  };
}

function buildEvents(epochs) {
  const events = [];
  let run = null;
  const push = (r) => {
    if (!r || r.type === 'quiet') return;
    const label = r.type === 'snore' ? '打鼾' : r.type === 'movement' ? '体动' : '环境声';
    events.push({
      type: r.type,
      label,
      start: r.start,
      end: r.end,
      durationSec: Math.round((r.end - r.start) * 10) / 10,
      peakDba: Math.round(r.peak),
      avgDba: Math.round(r.sum / Math.max(1, r.n)),
      confidence: r.type === 'snore' ? 0.8 : 0.85
    });
  };
  for (const e of epochs) {
    const type = e.movementSec >= 18 ? 'movement' : e.label;
    if (!run || run.type !== type) {
      push(run);
      run = { type, start: e.t, end: e.t + 30, peak: e.dba, sum: e.dba, n: 1 };
    } else {
      run.end = e.t + 30;
      run.peak = Math.max(run.peak, e.dba);
      run.sum += e.dba; run.n++;
    }
  }
  push(run);
  // 去掉太短的体动，保留可读的事件列表。
  return events.filter((e) => e.type !== 'movement' || e.durationSec >= 60);
}
