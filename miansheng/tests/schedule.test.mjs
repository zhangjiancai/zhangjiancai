import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_START_GRACE_MIN, autoStartDecision, bedtimeOccurrenceAtOrBefore, formatClockMinutes,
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

test('home and settings expose auto-start state without hiding the browser requirement', () => {
  const settings = { ...DEFAULT_SETTINGS, targetBedtime: '23:00', targetWake: '07:00' };
  const on = renderTonight({ settings, sessions: [], installAvailable: false, integrations: null, mijia: null, watch: null });
  assert.match(on, /到 23:00 自动开始（保持此页打开）/);
  assert.match(on, /23:00 到点自动开始/);
  const off = renderTonight({ settings: { ...settings, autoStartAtBedtime: false }, sessions: [], installAvailable: false, integrations: null, mijia: null, watch: null });
  assert.match(off, /手动开始 · 插电并保持屏幕常亮/);
  assert.match(off, /到点自动开始已关闭/);

  const html = renderSettings({ settings, installAvailable: false, integrations: null, mijia: null, watch: null, wechat: null });
  assert.match(html, /data-setting="autoStartAtBedtime"/);
  assert.match(html, /到睡眠窗口自动开始/);
  assert.match(html, /须此页打开且在前台、麦克风已授权/);
  assert.match(html, /起床时间不会自动结束/);
});
