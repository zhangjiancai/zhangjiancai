import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDemoReport } from '../src/demo.js';
import { applyConfidence } from '../src/confidence.js';
import {
  mergeNightReport, pickNightReportCandidate, watchAlreadySentToday
} from '../src/morning-merge.js';
import { BackgroundStore } from '../tools/background-store.mjs';

function soundOnlyReport() {
  const demo = buildDemoReport();
  const report = JSON.parse(JSON.stringify(demo));
  report.id = 'night_sound_only';
  report.isDemo = false;
  delete report.demoNote;
  if (report.audioMetrics) report.metrics = { ...report.audioMetrics };
  delete report.watch;
  delete report.watchTimeline;
  delete report.fusion;
  delete report.stageSummary;
  delete report.audioMetrics;
  report.watchNotice = { code: 'no_records' };
  report.integrationErrors = { watch: '手表桥暂时没有今天记录', mijia: 'optional' };
  applyConfidence(report, { model: null, modelActive: false });
  return { report, watchRecord: { ...demo.watch, source: 'mi_fitness', sid: '2222954051' } };
}

test('mergeNightReport fuses later-synced watch data, recomputes score/confidence, and leaves input intact', () => {
  const { report, watchRecord } = soundOnlyReport();
  const beforeSnapshot = JSON.stringify(report);
  const timingScore = (r) => r.quality.confidenceDetails.factors.find((f) => f.key === 'timing').score;
  const timingBefore = timingScore(report);
  const result = mergeNightReport(report, watchRecord);
  assert.equal(result.ok, true);
  const merged = result.report;
  assert.equal(merged.id, 'night_sound_only');
  assert.equal(merged.watch.sid, '2222954051');
  assert.ok(merged.watchTimeline.length > 0);
  assert.ok(merged.fusion && ['watch', 'overlap'].includes(merged.fusion.mode));
  assert.equal(merged.metrics.source, 'watch+audio');
  assert.equal(merged.watchNotice, undefined);
  assert.equal(merged.integrationErrors?.watch, undefined);
  assert.equal(merged.integrationErrors?.mijia, 'optional');
  assert.ok(Number.isFinite(merged.score.total));
  assert.ok(Array.isArray(merged.advice) && merged.advice.length > 0);
  assert.ok(timingScore(merged) > timingBefore);
  assert.ok(merged.mergedAt > 0);
  // 原始报告不被修改
  assert.equal(JSON.stringify(report), beforeSnapshot);
  assert.equal(report.watch, undefined);
});

test('mergeNightReport is idempotent when re-run on an already fused report; no overlap is rejected', () => {
  const { report, watchRecord } = soundOnlyReport();
  const once = mergeNightReport(report, watchRecord).report;
  const twice = mergeNightReport(once, watchRecord);
  assert.equal(twice.ok, true);
  assert.equal(twice.report.metrics.tstMin, once.metrics.tstMin);
  assert.equal(twice.report.watch.sid, '2222954051');

  const unrelated = mergeNightReport(report, {
    ...watchRecord, bedtime: watchRecord.bedtime + 86400, wakeUp: watchRecord.wakeUp + 86400,
    segments: []
  });
  assert.equal(unrelated.ok, false);
  assert.equal(unrelated.reason, 'no_overlap');
});

test('pickNightReportCandidate only picks today non-demo reports and watchAlreadySentToday detects sent copies', () => {
  const now = new Date(2026, 11, 27, 9, 30, 0).getTime();
  const yesterday = new Date(2026, 11, 26, 8, 30, 0).getTime();
  const today = new Date(2026, 11, 27, 8, 30, 0).getTime();
  const base = {
    id: 'night_a', isDemo: false, startedAt: today - 7 * 3600e3, endedAt: today,
    durationSec: 7 * 3600, epochs: [{}], events: [], metrics: { tstMin: 400 }, score: { total: 80 }
  };
  const picked = pickNightReportCandidate([
    { report: { ...base, id: 'night_old', startedAt: yesterday - 3600e3, endedAt: yesterday } },
    { report: { ...base, id: 'night_demo', isDemo: true } },
    { report: base },
    { report: { ...base, id: 'night_later', endedAt: today + 60000, startedAt: today - 3600e3, durationSec: 3600 } }
  ], now);
  assert.equal(picked.id, 'night_later');
  assert.equal(pickNightReportCandidate([{ report: { ...base, id: 'night_old', startedAt: yesterday - 3600e3, endedAt: yesterday } }], now), null);
  assert.equal(watchAlreadySentToday({ wechatSentAt: now - 1000 }, now), true);
  assert.equal(watchAlreadySentToday({ wechatSentAt: yesterday }, now), false);
  assert.equal(watchAlreadySentToday({}, now), false);
});

test('BackgroundStore archives completed reports separately from the pending queue and survives ack', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miansheng-archive-test-'));
  try {
    const store = new BackgroundStore({ dir });
    store.ensure();
    const report = {
      id: 'night_20261227', startedAt: 1798297200000, endedAt: 1798324200000,
      durationSec: 27000, epochs: [{ t: 0 }], events: [], metrics: { tstMin: 400 }, score: { total: 82 }
    };
    const saved = store.addReport({ ...report, id: 'night_bg' }, []);
    assert.equal(saved.id, 'night_bg');
    assert.equal(store.pendingCount(), 1);
    let archived = store.listArchivedReports();
    assert.equal(archived.length, 1);
    assert.equal(archived[0].report.id, 'night_bg');
    assert.equal(archived[0].source, 'background');
    store.ackReport('night_bg');
    assert.equal(store.pendingCount(), 0);
    assert.equal(store.listArchivedReports().length, 1, 'ack of queue must not delete archive');

    const foreground = store.archiveReport({ ...report, id: 'night_fg' }, 'foreground');
    assert.equal(foreground.id, 'night_fg');
    assert.equal(store.pendingCount(), 0, 'foreground archive must not enter pending import queue');
    archived = store.listArchivedReports();
    assert.equal(archived.length, 2);
    assert.equal(archived.find((x) => x.report.id === 'night_fg').source, 'foreground');
    assert.throws(() => store.archiveReport({ ...report, id: '../bad' }), /编号无效/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
