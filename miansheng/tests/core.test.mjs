import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSamples, BreathEstimator, stdDev } from '../src/dsp.js';
import { OnlineFeatures } from '../src/features.js';
import { analyzeNight, formatClock } from '../src/analysis.js';
import { buildDemoReport } from '../src/demo.js';
import { environmentScore, sleepScore } from '../src/scoring.js';
import { encodeWavBytes, slicePcm } from '../src/wav.js';

const SR = 8000;

function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function quiet(sec, amp = 0.0015, seed = 1) {
  const rand = rng(seed);
  const out = new Float32Array(Math.floor(SR * sec));
  for (let i = 0; i < out.length; i++) out[i] = (rand() * 2 - 1) * amp;
  return out;
}
function snore(sec) {
  const out = new Float32Array(Math.floor(SR * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const env = 0.22 + 0.78 * Math.pow(Math.max(0, Math.sin(2 * Math.PI * 0.25 * t - Math.PI / 2)), 2);
    out[i] = 0.2 * env * (Math.sin(2 * Math.PI * 118 * t) * 0.8 + Math.sin(2 * Math.PI * 236 * t) * 0.25);
  }
  return out;
}
function movement(sec) {
  const rand = rng(77);
  const out = new Float32Array(Math.floor(SR * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    out[i] = (rand() * 2 - 1) * 0.22 * (t > 0.7 && t < sec - 0.7 ? 0.9 : 0);
  }
  return out;
}
function hum(sec) {
  const out = new Float32Array(Math.floor(SR * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    out[i] = 0.035 * (Math.sin(2 * Math.PI * 100 * t) + 0.4 * Math.sin(2 * Math.PI * 200 * t));
  }
  return out;
}
function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function pipeline(samples, epochSec = 10) {
  const frames = analyzeSamples(samples, SR);
  const seconds = [], epochs = [], events = [];
  const f = new OnlineFeatures({
    sampleRate: SR, epochSec,
    onSecond: (s) => seconds.push(s),
    onEpoch: (e) => epochs.push(e),
    onEvent: (e) => events.push(e)
  });
  for (const frame of frames) f.pushFrame(frame);
  f.flush();
  return { seconds, epochs, events, frames };
}

test('100ms frames carry finite band energies', () => {
  const frames = analyzeSamples(quiet(2), SR);
  assert.equal(frames.length, 20);
  for (const f of frames) {
    assert.ok(Number.isFinite(f.rms));
    assert.ok(Number.isFinite(f.low));
    assert.ok(f.low >= 0 && f.high >= 0);
  }
});

test('breathing estimator finds 15 bpm envelope', () => {
  const est = new BreathEstimator();
  for (let t = 0; t < 75; t++) est.push(t, -50 + 6 * Math.sin(2 * Math.PI * 0.25 * t));
  const r = est.estimate();
  assert.ok(r);
  assert.ok(r.bpm >= 13 && r.bpm <= 17, `bpm=${r.bpm}`);
  assert.ok(r.confidence > 0.5);
});

test('snore signal is labelled and becomes an event', () => {
  const r = pipeline(concat([quiet(15), snore(30)]));
  const snoreSec = r.seconds.filter((s) => s.label === 'snore').length;
  assert.ok(snoreSec >= 12, `snore seconds=${snoreSec}`);
  assert.ok(r.events.some((e) => e.type === 'snore'));
  const ev = r.events.find((e) => e.type === 'snore');
  assert.ok(ev.durationSec >= 4);
});

test('movement is not swallowed by snore', () => {
  const r = pipeline(concat([quiet(12), movement(6), quiet(12)]));
  assert.ok(r.seconds.some((s) => s.label === 'movement'));
});

test('steady low hum is not classified as snore', () => {
  const r = pipeline(concat([quiet(15), hum(30)]));
  const snoreSec = r.seconds.filter((s) => s.label === 'snore').length;
  assert.ok(snoreSec <= 2, `hum misclassified as snore for ${snoreSec}s`);
});

test('demo report has plausible metrics and score', () => {
  const r = buildDemoReport();
  assert.ok(r.metrics.tstMin > 300 && r.metrics.tstMin < 560);
  assert.ok(r.metrics.sleepEfficiency > 0.75 && r.metrics.sleepEfficiency <= 1);
  assert.ok(r.metrics.sleepLatencyMin >= 10);
  assert.ok(r.metrics.awakenings >= 1);
  assert.ok(r.score.total >= 60 && r.score.total <= 100);
  assert.ok(r.segments.length > 5);
  assert.ok(r.advice.length > 0);
  assert.equal(r.quality.confidence, 'high');
});

test('sleep/wake inference finds latency, awakening and final wake', () => {
  const step = 30, n = 960;
  const epochs = [];
  for (let i = 0; i < n; i++) {
    let awake = false;
    if (i < 40) awake = true;                 // 20 min falling asleep
    if (i >= 480 && i < 500) awake = true;    // 10 min awakening at 4h
    if (i >= 944) awake = true;               // 8 min awake at the end
    epochs.push({
      t: i * step, durationSec: step,
      dbfs: awake ? -58 : -65, dba: awake ? 37 : 30,
      dbMean: awake ? 36 : 29, dbP95: awake ? 41 : 32, dbMax: awake ? 45 : 35,
      dbMin: awake ? 32 : 27, dbStd: 2,
      lowRatio: 0.4, highRatio: 0.2, zcr: 0.05, clippedPct: 0,
      quietSec: awake ? 5 : 28, snoreSec: 0, movementSec: awake ? 25 : 2,
      noiseSec: 0, breathBpm: 15, breathConf: 0.6,
      label: awake ? 'movement' : 'quiet'
    });
  }
  const a = analyzeNight({
    epochs, events: [], manualWakes: [], durationSec: n * step,
    environment: {}
  });
  assert.ok(Math.abs(a.metrics.sleepLatencyMin - 20) <= 1, `latency=${a.metrics.sleepLatencyMin}`);
  assert.equal(a.metrics.awakenings, 1);
  assert.ok(Math.abs(a.metrics.wasoMin - 10) <= 3, `waso=${a.metrics.wasoMin}`);
  assert.ok(Math.abs(a.metrics.tstMin - 442) <= 3, `tst=${a.metrics.tstMin}`);
  assert.ok(a.metrics.sleepEfficiency > 0.9 && a.metrics.sleepEfficiency <= 1);
});

test('score separates a good night from a poor one', () => {
  const good = buildDemoReport();
  const poor = {
    ...good,
    durationSec: 8 * 3600,
    metrics: { ...good.metrics, tstMin: 260, sleepEfficiency: 0.55, wasoMin: 150, awakenings: 6, snoreRatio: 0.55, snoreMin: 140 },
    environment: {
      ...good.environment,
      tempC: 28, humidity: 78, co2: 2200, lightLux: 80,
      measured: { ...good.environment.measured, leqDba: 52, maxDba: 68, noiseEvents: 30, recordedMin: 480 }
    }
  };
  const gs = sleepScore(good);
  const ps = sleepScore(poor);
  assert.ok(gs.total > ps.total + 20, `good=${gs.total} poor=${ps.total}`);
  assert.ok(ps.parts.environment < 3);
});

test('environment thresholds behave monotonically', () => {
  const ideal = environmentScore({ tempC: 18, humidity: 50, co2: 700, lightLux: 0.5, measured: { leqDba: 27, maxDba: 38, noiseEvents: 1, recordedMin: 480 } });
  const bad = environmentScore({ tempC: 29, humidity: 82, co2: 2400, lightLux: 200, measured: { leqDba: 55, maxDba: 70, noiseEvents: 40, recordedMin: 480 } });
  assert.ok(ideal.score >= 90);
  assert.ok(bad.score <= 20);
  assert.ok(ideal.components.temp.score > bad.components.temp.score);
  assert.ok(ideal.components.co2.score > bad.components.co2.score);
});

test('WAV header and PCM slicing', () => {
  const bytes = encodeWavBytes(new Int16Array([0, 100, -100, 32767]), 8000);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
  assert.equal(bytes.length, 44 + 8);
  const chunks = [
    { start: 10, data: Int16Array.from({ length: 8000 }, (_, i) => i) },
    { start: 11, data: Int16Array.from({ length: 8000 }, (_, i) => 10000 + i) }
  ];
  const out = slicePcm(chunks, 10.5, 11.25, 8000);
  assert.equal(out.length, 6000);
  assert.equal(out[0], 4000);
  assert.equal(out[5999], 11999);
});

test('formatClock keeps human units', () => {
  assert.equal(formatClock(7 * 3600 + 42 * 60), '7小时42分');
  assert.equal(formatClock(90), '1分');
  assert.equal(stdDev([1, 1, 1]), 0);
});
