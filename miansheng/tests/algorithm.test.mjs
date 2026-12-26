import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODEL_FEATURES, SoundModel, featureVector, trainSoundModel, validateSoundModel, MIN_SAMPLES_PER_CLASS
} from '../src/sound-model.js';
import { applyConfidence, evaluateConfidence } from '../src/confidence.js';
import { summarizeDisturbances, mergeEventPeriods } from '../src/disturbance.js';
import { buildDemoReport } from '../src/demo.js';
import { buildWechatSummary, getDisturbances } from '../src/report-summary.js';
import { buildReportCardModel } from '../src/report-image.js';
import { analyzeNight } from '../src/analysis.js';
import { sleepScore } from '../src/scoring.js';
import { BreathEstimator } from '../src/dsp.js';
import { fuseWatch, findOngoingWatchSleep, watchRecordKey } from '../src/fusion.js';

function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const CENTERS = {
  quiet: [-66, 0.36, 0.42, 0.22, 0.05, 0.5, 0.9, 0],
  snore: [-38, 0.72, 0.23, 0.05, 0.035, 3.8, 5.5, 0],
  voice: [-40, 0.22, 0.58, 0.20, 0.13, 5.0, 2.0, 0],
  movement: [-34, 0.30, 0.34, 0.36, 0.2, 6.0, 3.2, 0.01],
  noise: [-43, 0.58, 0.24, 0.18, 0.09, 0.8, 0.7, 0]
};
const names = ['quiet', 'snore', 'voice', 'movement', 'noise'];

function secFromVector(v) {
  return { dbfs: v[0], lowRatio: v[1], midRatio: v[2], highRatio: v[3], zcr: v[4], dbStd: v[5], lowModDb: v[6], clipped: v[7], label: 'noise' };
}

function syntheticSamples(perClass = 6) {
  const rand = rng(42);
  const out = [];
  for (let c = 0; c < names.length; c++) {
    for (let s = 0; s < perClass; s++) {
      const center = CENTERS[names[c]];
      const features = [];
      for (let k = 0; k < 4; k++) {
        const v = center.map((x, j) => {
          const scale = [2.0, 0.035, 0.035, 0.025, 0.008, 0.35, 0.35, j === 7 ? 0.004 : 0][j];
          let n = x + (rand() * 2 - 1) * scale;
          if (j >= 1 && j <= 3) n = Math.max(0, Math.min(1, n));
          if (j === 7) n = Math.max(0, n);
          return Math.round(n * 1000) / 1000;
        });
        features.push(v);
      }
      out.push({ id: `s-${names[c]}-${s}`, label: names[c], features });
    }
  }
  return out;
}

test('sound model trains on-device, reports grouped out-of-sample metrics, and overrides only when confident', () => {
  const data = syntheticSamples(6);
  const raw = trainSoundModel(data, { folds: 3, seed: 7 });
  assert.equal(raw.labels.length, 5);
  assert.equal(raw.features.length, MODEL_FEATURES.length);
  assert.equal(raw.training.samples, 30);
  assert.equal(raw.training.cvFolds, 3);
  assert.equal(raw.usable, true, `macroF1=${raw.training.cvMacroF1}`);
  assert.ok(raw.training.cvMacroF1 >= 0.8);
  assert.ok(raw.training.cvAccuracy >= 0.8);
  const model = new SoundModel(raw);
  for (const label of names) {
    const sec = secFromVector(CENTERS[label]);
    model.apply(sec);
    assert.equal(sec.ruleLabel, 'noise');
    assert.equal(sec.label, label, `${label}: ${JSON.stringify(sec.model)}`);
    assert.equal(sec.labelSource, label === 'noise' ? 'rule' : 'model');
    assert.ok(sec.model.confidence >= 0.62);
    assert.equal(sec.model.label, label);
    // 没有模型时规则分类仍是原标签
    const plain = secFromVector(CENTERS[label]);
    assert.equal(plain.label, 'noise');
  }
  // 不达门槛的模型只能记录意见，不能改写标签
  const weak = new SoundModel({ ...raw, usable: false });
  const sec = secFromVector(CENTERS.snore);
  weak.apply(sec);
  assert.equal(sec.label, 'noise');
  assert.equal(sec.labelSource, 'rule');
  assert.equal(sec.model.label, 'snore');
});

test('sound model refuses to train without enough labelled samples or compatible feature schema', () => {
  const data = syntheticSamples(6).filter((s) => s.label !== 'voice' || s.id.endsWith('-0') || s.id.endsWith('-1'));
  assert.throws(() => trainSoundModel(data), (e) => e.code === 'insufficient_samples' && e.perClass.voice === 2);
  const raw = trainSoundModel(syntheticSamples(MIN_SAMPLES_PER_CLASS), { folds: 3 });
  assert.ok(raw.training.cvFolds >= 2);
  assert.throws(() => validateSoundModel({ ...raw, features: ['x'] }), /维度|不兼容/);
  assert.throws(() => validateSoundModel({ ...raw, weights: [] }), /权重/);
  assert.throws(() => new SoundModel({ ...raw, labels: ['snore', 'snore'] }), /类别/);
  assert.equal(featureVector({ dbfs: 1, lowRatio: 3, midRatio: -1, highRatio: 0.2, zcr: 99, dbStd: 2, lowModDb: 3, clipped: 0 }).length, 8);
});

test('confidence is explainable, bounded, and lower without watch timing evidence', () => {
  const report = buildDemoReport();
  const conf = report.quality.confidenceDetails;
  assert.ok(conf && conf.score > 0 && conf.score <= 100);
  assert.equal(conf.level, 'high');
  assert.equal(conf.factors.reduce((a, f) => a + f.weight, 0), 100);
  assert.equal(conf.timing.source, 'demo_watch');
  assert.equal(conf.recognizer.mode, 'rules');
  const noWatch = buildDemoReport();
  delete noWatch.watch; delete noWatch.fusion; delete noWatch.watchTimeline;
  const c2 = applyConfidence(noWatch, { modelActive: false }).quality.confidenceDetails;
  assert.ok(c2.score < conf.score, `${c2.score} should be < ${conf.score}`);
  assert.equal(c2.timing.source, 'sound-only');
  assert.ok(c2.factors.find((f) => f.key === 'timing').score <= 12);
  assert.notEqual(c2.level, 'high');
  // 模型实际改写 50% 秒且样本外 macro-F1 0.9 时，只提高对应识别部分
  const raw = { usable: true, labels: names, training: { cvMacroF1: 0.9, cvAccuracy: 0.9, cvFolds: 3 } };
  const r = buildDemoReport();
  const totalSec = r.epochs.reduce((s, e) => s + e.durationSec, 0);
  r.epochs.forEach((e, i) => { e.modelSec = i % 2 === 0 ? e.durationSec : 0; });
  const base = evaluateConfidence({ ...r, epochs: r.epochs.map((e) => ({ ...e, modelSec: 0 })) }, { model: raw, modelActive: true });
  const withModel = evaluateConfidence(r, { model: raw, modelActive: true });
  assert.equal(withModel.recognizer.mode, 'personal-model');
  assert.ok(withModel.factors.find((f) => f.key === 'recognition').score > base.factors.find((f) => f.key === 'recognition').score);
  assert.ok(totalSec > 0);
});

test('disturbances: frequent abnormal sound = >=3 events or >=10 minutes, only inside sleep window', () => {
  const events = [
    { type: 'snore', start: 100, end: 220, durationSec: 120, peakDba: 50 },
    { type: 'noise', start: 1000, end: 1004, durationSec: 4, peakDba: 55 },
    { type: 'voice', start: 1100, end: 1102, durationSec: 2, peakDba: 51 },
    { type: 'movement', start: 1200, end: 1210, durationSec: 10, peakDba: 54 },
    { type: 'noise', start: 1300, end: 1305, durationSec: 5, peakDba: 59 },
    { type: 'noise', start: 50, end: 55, durationSec: 5, peakDba: 70 } // 入睡前，不算
  ];
  const d = summarizeDisturbances(events, { startSec: 80, endSec: 1450 });
  assert.equal(d.noise.count, 3);
  assert.equal(d.noise.frequent, true);
  assert.equal(d.noise.voiceCount, 1);
  assert.equal(d.noise.ambientCount, 2);
  assert.equal(d.snore.present, true);
  assert.equal(d.snore.periods[0].start, 100);
  const d2 = summarizeDisturbances([{ type: 'noise', start: 100, end: 104 }, { type: 'noise', start: 200, end: 204 }], { startSec: 0, endSec: 500 });
  assert.equal(d2.noise.frequent, false);
  const merged = mergeEventPeriods([{ type: 'noise', start: 10, end: 14, durationSec: 4 }, { type: 'noise', start: 100, end: 104, durationSec: 4 }], 120);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 2);
  const demo = buildDemoReport();
  assert.equal(demo.disturbances.noise.frequent, true);
  assert.equal(demo.disturbances.noise.count, 3);
  assert.equal(getDisturbances(demo).noise.count, 3);
});

test('WeChat summary and PNG card model carry the required caveats and example labels', () => {
  const demo = buildDemoReport();
  const summary = buildWechatSummary(demo);
  for (const needle of ['示例', '非真实记录', '打鼾', '异响', '置信度', '规则基线']) assert.ok(summary.includes(needle), `missing ${needle}: ${summary}`);
  assert.ok(summary.length <= 480);
  const card = buildReportCardModel(demo);
  assert.equal(card.demo, true);
  assert.equal(card.hasWatch, true);
  assert.equal(card.noise.value, '频繁');
  assert.equal(card.stats.length, 5);
  assert.equal(card.confidence.score, demo.quality.confidenceDetails.score);
  assert.ok(card.noiseTrend.bins.length >= 2);
  assert.ok(Number.isFinite(card.noiseTrend.stats.avg));
  assert.ok(card.footer.includes('不是临床准确率'));
  assert.ok(card.height <= 2600);
  const noWatch = buildDemoReport();
  delete noWatch.watch; delete noWatch.watchTimeline; delete noWatch.fusion;
  assert.equal(buildReportCardModel(noWatch).hasWatch, false);
});

test('breathing estimator ignores inactive seconds instead of fitting periodic noise', () => {
  const est = new BreathEstimator();
  for (let t = 0; t < 60; t++) {
    const active = t < 30;
    est.push(t, active ? -50 : -50 + 8 * Math.sin(2 * Math.PI * 0.25 * t), active);
  }
  // 30 个活跃秒都是常数，没有起伏；不能靠 30 个非活跃秒拼出 15 次/分。
  assert.equal(est.estimate(), null);
});

test('all-awake night and missing environment do not get misleading free credit', () => {
  const step = 30, n = 600;
  const epochs = Array.from({ length: n }, (_, i) => ({
    t: i * step, durationSec: step, dbfs: -45, dba: 50, lowRatio: 0.4, highRatio: 0.2, zcr: 0.08, clippedPct: 0,
    quietSec: 5, snoreSec: 0, movementSec: 25, noiseSec: 0, breathBpm: null, breathConf: 0, label: 'movement'
  }));
  const a = analyzeNight({ epochs, events: [], manualWakes: [], durationSec: n * step, environment: {} });
  assert.equal(a.metrics.tstMin, 0);
  const s = sleepScore({ ...a, environment: {} });
  assert.equal(s.total, null);
  assert.equal(s.grade, '未检测到睡眠');
  const demo = buildDemoReport();
  const noEnv = buildDemoReport();
  delete noEnv.environment.measured;
  // 清掉温度、湿度、CO₂、光照，环境分应缺失而不是白送 6 分
  for (const k of ['tempC', 'humidity', 'co2', 'lightLux']) delete noEnv.environment[k];
  delete noEnv.score; delete noEnv.advice;
  const scored = sleepScore({ ...noEnv, environment: {} });
  assert.equal(scored.parts.environment, null);
  assert.ok(scored.total < demo.score.total);
});

test('manual wake marks only its own epoch; 10s epochs use proportionally scaled thresholds', () => {
  const step = 30, n = 40;
  const quietEpoch = (i) => ({
    t: i * step, durationSec: step, dbfs: -65, dba: 30, lowRatio: 0.4, highRatio: 0.2, zcr: 0.05, clippedPct: 0,
    quietSec: 28, snoreSec: 0, movementSec: 2, noiseSec: 0, breathBpm: 15, breathConf: 0.6, label: 'quiet'
  });
  const epochs = Array.from({ length: n }, (_, i) => quietEpoch(i));
  const a = analyzeNight({ epochs, events: [], manualWakes: [1000], durationSec: n * step, environment: {} });
  assert.ok(a.metrics.wasoMin <= 2, `waso=${a.metrics.wasoMin}`);
  // 10 秒全段体动（10/10）应按比例达到清醒阈值，而不是永远算睡眠
  const short = Array.from({ length: 20 }, (_, i) => ({
    ...quietEpoch(i), t: i * 10, durationSec: 10, quietSec: 0, movementSec: 10, label: 'movement'
  }));
  const b = analyzeNight({ epochs: short, events: [], manualWakes: [], durationSec: 200, environment: {} });
  assert.equal(b.metrics.tstMin, 0);
});

test('short watch inside a long recording uses overlap semantics and counts snore only in the watch window', () => {
  const startSec = Math.floor(new Date('2026-11-15T03:00:00+08:00').getTime() / 1000);
  const hours = 8;
  const startedAt = startSec * 1000;
  const watchBed = startSec + 2 * 3600, watchWake = startSec + 6 * 3600;
  const segs = [
    { start: watchBed + 900, end: watchBed + 2 * 3600, stage: 'light', durationMin: 115 },
    { start: watchBed + 2 * 3600, end: watchBed + 3 * 3600, stage: 'deep', durationMin: 60 },
    { start: watchBed + 3 * 3600, end: watchWake, stage: 'light', durationMin: 60 }
  ];
  const rec = { source: 'mi_fitness', bedtime: watchBed, wakeUp: watchWake, durationMin: 235, efficiency: 98, latencyMin: 15, awakeMin: 0, awakeCount: 0, stages: {}, segments: segs };
  const epochs = [
    { t: 600, durationSec: 30, snoreSec: 30 }, // 入睡前，不应进手表窗
    ...[3 * 3600, 3 * 3600 + 30, 3 * 3600 + 60, 3 * 3600 + 90].map((t) => ({ t, durationSec: 30, snoreSec: 30 }))
  ];
  const report = {
    startedAt, endedAt: startedAt + hours * 3600 * 1000, durationSec: hours * 3600,
    metrics: { durationSec: hours * 3600, tstMin: 430, snoreMin: 5, snoreRatio: 0.3, sleepEfficiency: 0.9, awakow: 2, awakenings: 1, wasoMin: 15, sleepLatencyMin: 10 },
    epochs, events: [{ type: 'noise', start: 1800, end: 1804, durationSec: 4 }, { type: 'snore', start: 3 * 3600, end: 3 * 3600 + 120, durationSec: 120 }],
    environment: {}, quality: { confidence: 'high' }
  };
  const out = fuseWatch(report, rec);
  assert.equal(out.fusion.mode, 'overlap');
  assert.ok(out.fusion.sessionCovered <= 0.51);
  assert.equal(out.metrics.snoreMin, 2);
  assert.equal(out.disturbances.noise.count, 0, 'pre-watch noise should not count inside watch sleep window');
  // 短手表的全时长字段明确单独保留，不与重合段混淆
  assert.equal(out.metrics.watchTstMin, 235);
  assert.ok(out.watchTimeline.every((s) => s.end - s.start > 0));
});

test('watch ongoing-sleep trigger requires fresh, currently ongoing record and emits stable key', () => {
  const now = 1_800_000_000_000;
  const nowSec = now / 1000;
  const ending = { sid: 'a', bedtime: nowSec - 120, wakeUp: nowSec + 3600, durationMin: 60 };
  const stale = { sid: 'b', bedtime: nowSec - 1800, wakeUp: nowSec + 3600, durationMin: 80 };
  const finished = { sid: 'c', bedtime: nowSec - 600, wakeUp: nowSec - 1, durationMin: 10 };
  assert.equal(findOngoingWatchSleep([ending, stale, finished], now)?.sid, 'a');
  assert.equal(findOngoingWatchSleep([stale, finished], now), null);
  assert.equal(findOngoingWatchSleep([], now), null);
  assert.notEqual(watchRecordKey(ending), watchRecordKey(stale));
  assert.match(watchRecordKey(ending), /a\|/);
});
