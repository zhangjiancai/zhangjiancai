import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BackgroundStore, defaultBackgroundSettings, normalizeBackgroundSettings
} from '../tools/background-store.mjs';

function tempStore(now = () => Date.now()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miansheng-bg-test-'));
  const store = new BackgroundStore({ dir, now, leaseTtlMs: 1000 });
  store.ensure();
  return { dir, store };
}

function sampleReport(id = 'night_test_report') {
  return {
    id,
    startedAt: 1798297200000,
    endedAt: 1798324200000,
    durationSec: 27000,
    epochs: [{ t: 0 }],
    events: [{ type: 'snore', start: 100, end: 110 }],
    metrics: { tstMin: 400 },
    score: { total: 82, grade: '不错' },
    startedBy: 'schedule',
    backgroundWatch: { key: '2026-12-26|01:00', endAt: 1798324200000 }
  };
}

test('background settings normalize clock fields, ignore unknown keys, and persist versioned changes', () => {
  const { store } = tempStore();
  assert.deepEqual(store.getSettings().settings, defaultBackgroundSettings());
  const saved = store.saveSettings({
    targetBedtime: '1:05', targetWake: '8:30', autoStartAtBedtime: true, keepClips: true,
    splOffset: 200, maxClips: 999, tempC: 18.55, unknownField: 'ignored'
  });
  assert.equal(saved.version, 1);
  assert.equal(saved.settings.targetBedtime, '01:05');
  assert.equal(saved.settings.targetWake, '08:30');
  assert.equal(saved.settings.enabled, true);
  assert.equal(saved.settings.keepClips, true);
  assert.equal(saved.settings.splOffset, 120);
  assert.equal(saved.settings.maxClips, 24);
  assert.equal(saved.settings.tempC, 18.6);
  assert.equal(saved.settings.unknownField, undefined);
  const second = store.saveSettings({ enabled: false });
  assert.equal(second.version, 2);
  assert.equal(second.settings.enabled, false);
  assert.equal(second.settings.targetBedtime, '01:05');
  assert.equal(normalizeBackgroundSettings({ targetBedtime: 'bad', targetWake: '99:99' }).targetBedtime, '23:00');
});

test('background report queue stores report and clips, validates, and acknowledges by id', () => {
  const { store } = tempStore();
  const clip = {
    id: 'clip_1', eventStart: 100, at: 1798297200000, label: '打鼾', durationSec: 9,
    dataBase64: Buffer.from('RIFF-test-audio').toString('base64')
  };
  const saved = store.addReport(sampleReport(), [clip]);
  assert.equal(saved.id, 'night_test_report');
  assert.equal(saved.clips, 1);
  assert.equal(store.pendingCount(), 1);
  const all = store.listReports();
  assert.equal(all.length, 1);
  assert.equal(all[0].report.score.total, 82);
  assert.equal(all[0].clips[0].dataBase64, clip.dataBase64);
  assert.equal(store.ackReport('night_test_report'), true);
  assert.equal(store.ackReport('night_test_report'), false);
  assert.equal(store.pendingCount(), 0);

  assert.throws(() => store.addReport({ ...sampleReport(), id: '../escape' }), /编号无效/);
  assert.throws(() => store.addReport({ ...sampleReport('night_demo'), isDemo: true }), /示例报告/);
  assert.throws(() => store.addReport({ ...sampleReport('night_bad'), score: null }), /缺少分析结果/);
  assert.throws(() => store.addReport(sampleReport('night_clip'), [{ ...clip, dataBase64: '<script>' }]), /音频数据无效/);
});

test('manual foreground lease expires, and stale daemon status is not reported as recording', () => {
  let clock = 1798297200000;
  const { store } = tempStore(() => clock);
  let lease = store.setLease({ active: true, sessionId: 'night_manual', tabId: 'tab_1' });
  assert.equal(lease.active, true);
  clock += 900;
  assert.equal(store.getLease().active, true);
  clock += 200;
  assert.equal(store.getLease().active, false);
  store.setLease({ active: false });
  assert.equal(store.getLease().active, false);

  store.saveStatus({
    running: true, phase: 'recording', recording: true, targetBedtime: '01:00', targetWake: '08:30',
    occurrenceKey: '2026-12-27|01:00', startedAt: clock, endsAt: clock + 27000000, lastError: null
  });
  assert.equal(store.getStatus().recording, true);
  clock += 121000;
  const stale = store.getStatus();
  assert.equal(stale.running, false);
  assert.equal(stale.recording, false);
  assert.equal(stale.phase, 'offline');
  assert.match(stale.lastError, /未响应/);
});

test('daemon state round-trips recording metadata and rejects malformed input', () => {
  const { store } = tempStore();
  store.saveDaemonState({
    handledKey: '2026-12-26|01:00',
    recording: { key: '2026-12-26|01:00', endAt: 1798324200000 }
  });
  assert.deepEqual(store.getDaemonState(), {
    handledKey: '2026-12-26|01:00',
    recording: { key: '2026-12-26|01:00', endAt: 1798324200000 }
  });
  store.saveDaemonState({ recording: { key: '../bad', endAt: 1 } });
  assert.equal(store.getDaemonState().recording, null);
});
