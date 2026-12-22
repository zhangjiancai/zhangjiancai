import test from 'node:test';
import assert from 'node:assert/strict';
import { fuseWatch, matchWatchRecord, stageMinutesBetween, WATCH_STAGES } from '../src/fusion.js';

function session(hours = 8) {
  const startedAt = new Date('2026-11-15T03:00:00+08:00').getTime();
  return { startedAt, endedAt: startedAt + hours * 3600 * 1000, durationSec: hours * 3600 };
}

function watch(startSec, endSec) {
  const segs = [];
  let t = startSec + 15 * 60;
  const push = (stage, min) => {
    segs.push({ start: t, end: t + min * 60, stage, durationMin: min, state: 0 });
    t += min * 60;
  };
  push('light', 105);
  push('deep', 60);
  push('light', 60);
  push('rem', 30);
  push('deep', 60);
  push('light', 60);
  push('rem', 30);
  push('awake', 10);
  push('light', 30);
  return {
    source: 'mi_fitness',
    bedtime: startSec + 15 * 60,
    wakeUp: endSec,
    bedTimestamp: startSec,
    outBedTimestamp: endSec,
    durationMin: 435,
    efficiency: 96,
    latencyMin: 15,
    awakeMin: 10,
    awakeCount: 1,
    stages: { deep: 120, light: 255, rem: 60, awake: 10 },
    segments: segs,
    avgHr: 62, avgSpo2: 97, avgBreath: 14
  };
}

test('watch record matches an overlapping session', () => {
  const s = session(8);
  const rec = watch(s.startedAt / 1000 + 600, s.endedAt / 1000 - 600);
  const m = matchWatchRecord([rec], s);
  assert.ok(m);
  assert.equal(m.rec, rec);
  assert.ok(m.overlapSec > 6 * 3600);
});

test('a short or non-overlapping watch record is rejected', () => {
  const s = session(8);
  const short = watch(s.startedAt / 1000 + 600, s.startedAt / 1000 + 3600);
  assert.equal(matchWatchRecord([short], s), null);
  const other = watch(s.endedAt / 1000 + 7200, s.endedAt / 1000 + 10800);
  assert.equal(matchWatchRecord([other], s), null);
});

test('stage minutes respect deep/light mapping', () => {
  const s = session(8);
  const rec = watch(s.startedAt / 1000 + 600, s.endedAt / 1000 - 600);
  const st = stageMinutesBetween(rec, rec.bedtime, rec.wakeUp);
  assert.ok(st.deep > 0);
  assert.ok(st.light > st.deep);
  assert.equal(st.awake, 10);
});

test('fuseWatch overrides timing metrics but keeps audio snore', () => {
  const s = session(8);
  const rec = watch(s.startedAt / 1000 + 600, s.endedAt / 1000 - 600);
  const report = {
    ...s,
    metrics: { durationSec: 8 * 3600, tstMin: 450, sleepEfficiency: 0.9, wasoMin: 20, awakenings: 1, snoreMin: 60, snoreRatio: 0.13, sleepLatencyMin: 10, breathingBpm: 15 },
    epochs: [
      { t: 3600, durationSec: 30, snoreSec: 20, movementSec: 0 },
      { t: 7200, durationSec: 30, snoreSec: 30, movementSec: 0 }
    ],
    events: [{ type: 'noise', start: 7200, end: 7260, durationSec: 60 }],
    environment: { tempC: 18 },
    quality: { confidence: 'high' }
  };
  const out = fuseWatch(report, rec);
  assert.equal(out.metrics.source, 'watch+audio');
  assert.equal(out.metrics.tstMin, rec.durationMin);
  assert.equal(out.metrics.sleepEfficiency, 0.96);
  assert.ok(out.fusion);
  assert.ok(out.watchTimeline.length > 0);
  assert.ok(out.stageSummary.deep.snoreMin >= 0);
  assert.equal(WATCH_STAGES.deep.name, '深睡');
  assert.ok(out.metrics.snoreRatio > 0);
  assert.equal(out.audioMetrics.tstMin, 450);
});

