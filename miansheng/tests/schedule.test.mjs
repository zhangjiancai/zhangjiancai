import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_START_GRACE_MIN, autoStartDecision, backgroundWatchDecision, bedtimeOccurrenceAtOrBefore, formatClockMinutes,
  nextBedtimeOccurrence, parseClock, windowMinutes
} from '../src/schedule.js';
import { renderSettings, renderTonight } from '../src/views.js';
import { DEFAULT_SETTINGS } from '../src/storage.js';

// 用本地时间构造，避免测试依赖机器所在时区。
const at = (day, h, m, s = 0) => new Date(2026, 11, day, h, m, s, 0).getTime();

test('sleep window triggers at bedtime, within a 30-minute grace, and not before or too late', () => {
  const opts = { bedtime: '23:00', wake: '07:00' };
  const before = autoStartDecision({ ...opts, nowMs: at(24, 22, 59, 59) });
  assert.equal(before.shouldStart, false);
  assert.equal(before.reason, 'outside-window');
  assert.equal(new Date(before.nextAt).getDate(), 24);
  assert.equal(new Date(before.nextAt).getHours(), 23);

  const due = autoStartDecision({ ...opts, nowMs: at(24, 23, 0) });
  assert.equal(due.shouldStart, true);
  assert.equal(due.reason, 'due');
  assert.equal(due.key, '2026-12-24|23:00');
  assert.equal(due.ageMs, 0);
  assert.equal(due.at, at(24, 23, 0));

  assert.equal(autoStartDecision({ ...opts, nowMs: at(24, 23, 10) }).shouldStart, true);
  assert.equal(autoStartDecision({ ...opts, nowMs: at(24, 23, 30) }).shouldStart, true);
  const late = autoStartDecision({ ...opts, nowMs: at(24, 23, 30, 1) });
  assert.equal(late.shouldStart, false);
  assert.equal(late.reason, 'outside-window');
  assert.equal(new Date(late.nextAt).getDate(), 25);
  assert.equal(late.graceMs, AUTO_START_GRACE_MIN * 60 * 1000);
});

test('same sleep window is handled once, then the next night is a new key', () => {
  const first = autoStartDecision({ bedtime: '23:00', wake: '07:00', nowMs: at(24, 23, 5) });
  const duplicate = autoStartDecision({ bedtime: '23:00', wake: '07:00', nowMs: at(24, 23, 12), handledKey: first.key });
  assert.equal(duplicate.shouldStart, false);
  assert.equal(duplicate.reason, 'handled');
  assert.equal(duplicate.key, first.key);
  const nextNight = autoStartDecision({ bedtime: '23:00', wake: '07:00', nowMs: at(25, 23, 1), handledKey: first.key });
  assert.equal(nextNight.shouldStart, true);
  assert.notEqual(nextNight.key, first.key);
  assert.equal(nextNight.key, '2026-12-25|23:00');
});

test('cross-midnight bedtime keeps the occurrence date, and the wake boundary prevents late starts', () => {
  const cross = autoStartDecision({ bedtime: '23:50', wake: '07:00', nowMs: at(25, 0, 5) });
  assert.equal(cross.shouldStart, true);
  assert.equal(cross.key, '2026-12-24|23:50');
  assert.equal(cross.at, at(24, 23, 50));
  assert.equal(cross.ageMs, 15 * 60 * 1000);

  const end = autoStartDecision({ bedtime: '01:40', wake: '02:00', nowMs: at(24, 2, 5) });
  assert.equal(end.shouldStart, false);
  assert.equal(end.reason, 'window-ended');
  const inside = autoStartDecision({ bedtime: '01:40', wake: '02:00', nowMs: at(24, 1, 50) });
  assert.equal(inside.shouldStart, true);
});

test('clock helpers handle invalid input, next occurrence, and day-wrapping windows', () => {
  assert.equal(parseClock('23:05'), 23 * 60 + 5);
  assert.equal(parseClock('23:60', 42), 42);
  assert.equal(parseClock('nonsense', 42), 42);
  assert.equal(formatClockMinutes(23 * 60 + 5), '23:05');
  assert.equal(windowMinutes('23:00', '07:00'), 480);
  assert.equal(windowMinutes('23:00', '23:00'), 1440);
  const prev = bedtimeOccurrenceAtOrBefore(at(24, 22, 0), '23:00');
  assert.equal(prev.timestamp, at(23, 23, 0));
  const next = nextBedtimeOccurrence(at(24, 22, 0), '23:00');
  assert.equal(next.timestamp, at(24, 23, 0));
  const after = nextBedtimeOccurrence(at(24, 23, 1), '23:00');
  assert.equal(after.timestamp, at(25, 23, 0));
});

test('home and settings describe automatic background watch without the old page restrictions', () => {
  const settings = { ...DEFAULT_SETTINGS, targetBedtime: '23:00', targetWake: '07:00' };
  const on = renderTonight({ settings, sessions: [], installAvailable: false, integrations: null, mijia: null, watch: null });
  assert.match(on, /到 23:00 自动开始，07:00 自动结束/);
  assert.match(on, /23:00 到点自动开始/);
  assert.doesNotMatch(on, /保持此页打开|保持屏幕常亮/);
  const off = renderTonight({ settings: { ...settings, autoStartAtBedtime: false }, sessions: [], installAvailable: false, integrations: null, mijia: null, watch: null });
  assert.match(off, /手动开始/);
  assert.match(off, /到点自动开始已关闭/);

  const html = renderSettings({ settings, installAvailable: false, integrations: null, mijia: null, watch: null, wechat: null });
  assert.match(html, /data-setting="autoStartAtBedtime"/);
  assert.match(html, /到睡眠窗口自动开始/);
  assert.match(html, /由本机后台守夜：到 23:00 自动开始，到 07:00 自动结束并生成报告/);
  assert.match(html, /后台自动开始，起床自动结束/);
  assert.doesNotMatch(html, /须此页打开|关页或锁屏|起床时间不会自动结束|起床不会自动结束/);

  const recording = renderTonight({
    settings, sessions: [], installAvailable: false, integrations: null, mijia: null, watch: null,
    background: { ok: true, recording: true, phase: 'recording' }
  });
  assert.match(recording, /本机后台守夜中，到点自动结束/);
  assert.match(recording, /后台守夜中/);
  assert.match(recording, /后台正在守夜/);
});

test('background watch starts at bedtime and ends automatically at wake time', () => {
  const opts = { bedtime: '01:00', wake: '08:30' };
  const before = backgroundWatchDecision({ ...opts, nowMs: at(26, 0, 59, 59) });
  assert.equal(before.action, 'idle');
  assert.equal(before.reason, 'outside-window');
  const due = backgroundWatchDecision({ ...opts, nowMs: at(26, 1, 0) });
  assert.equal(due.action, 'start');
  assert.equal(due.key, '2026-12-26|01:00');
  assert.equal(due.endAt, at(26, 8, 30));
  const grace = backgroundWatchDecision({ ...opts, nowMs: at(26, 1, 30) });
  assert.equal(grace.action, 'start');
  const late = backgroundWatchDecision({ ...opts, nowMs: at(26, 1, 30, 1) });
  assert.equal(late.action, 'idle');
  assert.equal(late.reason, 'outside-window');

  const recording = { key: due.key, endAt: due.endAt };
  const during = backgroundWatchDecision({ ...opts, nowMs: at(26, 7, 59, 59), recording });
  assert.equal(during.action, 'record');
  assert.equal(during.endAt, at(26, 8, 30));
  const wake = backgroundWatchDecision({ ...opts, nowMs: at(26, 8, 30), recording });
  assert.equal(wake.action, 'stop');
  assert.equal(wake.reason, 'wake');
  assert.equal(wake.handledKey, due.key);
  const stopped = backgroundWatchDecision({ ...opts, nowMs: at(26, 8, 30, 5), handledKey: wake.handledKey });
  assert.equal(stopped.action, 'idle');
  assert.equal(stopped.reason, 'handled');
});

test('background watch honors the switch, marks wake handled, and supports cross-midnight windows', () => {
  const opts = { bedtime: '23:50', wake: '07:00' };
  const due = backgroundWatchDecision({ ...opts, nowMs: at(26, 23, 55) });
  assert.equal(due.action, 'start');
  assert.equal(due.key, '2026-12-26|23:50');
  const recording = { key: due.key, endAt: due.endAt };
  assert.equal(backgroundWatchDecision({ ...opts, nowMs: at(27, 0, 5), recording }).action, 'record');
  const wake = backgroundWatchDecision({ ...opts, nowMs: at(27, 7, 0), recording });
  assert.equal(wake.action, 'stop');
  assert.equal(wake.handledKey, '2026-12-26|23:50');
  const disabled = backgroundWatchDecision({ ...opts, nowMs: at(27, 2, 0), recording, enabled: false });
  assert.equal(disabled.action, 'stop');
  assert.equal(disabled.reason, 'disabled');
  assert.equal(disabled.handledKey, undefined);
  const reenabled = backgroundWatchDecision({ ...opts, nowMs: at(26, 23, 52), enabled: true });
  assert.equal(reenabled.action, 'start');
});
