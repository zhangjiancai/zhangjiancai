// 亮度优先级逻辑的回归测试。
//
//   node --test tools/test-level.mjs
//
// 这套「手动 > 睡眠 > 房间 > 活跃 > 时间表」的优先级是项目里最容易改坏的地方，
// 每次动 level.mjs 都该跑一遍。

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS,
  sanitizeConfig,
  computeLevel,
  effectiveLevel,
  roomOccupied,
  sleepPhase,
  presenceActive,
  inferSleepDecision,
  effectiveColor,
  blendHex,
  parseHM,
  inTimeWindow,
} from '../public/level.mjs';

// 固定日期，避免测试在午夜前后飘
const DAY = new Date(2026, 10, 13);
const at = (h, m = 0) => new Date(2026, 10, 13, h, m, 0, 0);
const ms = (h, m = 0) => at(h, m).getTime();

const cfg = () =>
  sanitizeConfig({
    color: '#ffffff',
    nightColor: '#ff0000',
    dimming: { mode: 'schedule' },
    presence: { enabled: true, activeMinutes: 10, activeFloor: 0.21 },
    linkage: { enabled: true, did: 'x', occupiedValue: 1, occupiedLevel: 0.45 },
    sleep: { enabled: true, sleepLevel: 0.03, graceMinutes: 20, wakeRampMinutes: 25 },
  });

const room = (value, t = Date.now()) => ({ value, ok: true, at: t });
const present = (idle, t = Date.now()) => ({ idleSeconds: idle, at: t });
const sleepWin = (inH, inM, outH, outM) => ({ sleepIn: ms(inH, inM), sleepOut: ms(outH, outM) });

const lvl = (c, h, m, opts = {}) =>
  effectiveLevel(c, at(h, m), opts.override ?? null, ms(h, m), 0, opts.presence ?? null, opts.room ?? null, opts.sleep ?? null);

// ---------------------------------------------------------------- 基础

test('parseHM / inTimeWindow', () => {
  assert.equal(parseHM('07:30'), 450);
  assert.equal(parseHM('24:00'), 0);
  assert.equal(parseHM('bad'), null);
  assert.equal(inTimeWindow(30, 23 * 60, 6 * 60), true); // 跨零点
  assert.equal(inTimeWindow(12 * 60, 23 * 60, 6 * 60), false);
});

test('sanitizeConfig 收敛非法值', () => {
  const c = sanitizeConfig({
    color: 'nope',
    glow: 99,
    thickness: -1,
    hourFormat: 13,
    dimming: { schedule: { points: [{ time: '25:99', level: 5 }] } },
    sleep: { sleepLevel: 9, graceMinutes: -5, wakeRampMinutes: 999 },
  });
  assert.equal(c.color, DEFAULTS.color);
  assert.equal(c.glow, 1.6);
  assert.equal(c.thickness, 0.06);
  assert.equal(c.hourFormat, 24);
  assert.ok(Array.isArray(c.dimming.schedule.points) && c.dimming.schedule.points.length > 0);
  assert.equal(c.sleep.sleepLevel, 1);
  assert.equal(c.sleep.graceMinutes, 0);
  assert.equal(c.sleep.wakeRampMinutes, 180);
});

test('时间表插值落在关键点之间', () => {
  const c = cfg();
  const noon = computeLevel(c.dimming.schedule, at(12, 0));
  const midnight = computeLevel(c.dimming.schedule, at(2, 0));
  assert.ok(Math.abs(noon - 1) < 0.02, `12:00 应接近 100%，实际 ${noon}`);
  assert.ok(midnight < 0.1, `02:00 应很暗，实际 ${midnight}`);
});

// ---------------------------------------------------------------- 优先级

test('手动覆盖压过一切（包括睡眠窗口）', () => {
  const c = cfg();
  const s = sleepWin(0, 30, 7, 0);
  const ov = { level: 0.5, until: ms(23, 0) };
  // 04:00 本来睡着只有 3%，手动 50% 必须赢
  assert.equal(lvl(c, 4, 0, { override: ov, sleep: s }).toFixed(3), '0.500');
});

test('手动覆盖到期后失效', () => {
  const c = cfg();
  const expired = { level: 0.5, until: ms(3, 0) };
  const v = lvl(c, 4, 0, { override: expired });
  assert.ok(v < 0.5, `到期后不应再是 50%，实际 ${v}`);
});

test('活跃保持只在窗口内生效，数据过期不生效', () => {
  const c = cfg();
  // 02:00：时间表约 7%，活跃下限 21%
  assert.equal(lvl(c, 2, 0, { presence: present(5, ms(2, 0)) }).toFixed(2), '0.21');
  // 空闲 30 分钟 > 10 分钟窗口
  assert.ok(lvl(c, 2, 0, { presence: present(1800, ms(2, 0)) }) < 0.2);
  // 上报时间戳是 5 分钟前的（过期）
  assert.ok(lvl(c, 2, 0, { presence: present(5, ms(2, 0) - 300_000) }) < 0.2);
  assert.equal(presenceActive(c, present(5, ms(2, 0)), ms(2, 0)), true);
});

test('房间有人在：拉高到联动下限；ok=false 不生效', () => {
  const c = cfg();
  assert.equal(lvl(c, 2, 0, { room: room(1, ms(2, 0)) }).toFixed(2), '0.45');
  assert.ok(lvl(c, 2, 0, { room: room(0, ms(2, 0)) }) < 0.2);
  assert.ok(lvl(c, 2, 0, { room: { value: 1, ok: false, at: ms(2, 0) } }) < 0.2);
  // 12 小时前的事件：超过僵死兜底窗口
  assert.equal(roomOccupied(c, room(1, ms(2, 0) - 13 * 3600_000), ms(2, 0)), false);
  // 30 分钟前的静止事件：仍然算有人（watch 只在变化时推送）
  assert.equal(roomOccupied(c, room(1, ms(2, 0) - 30 * 60_000), ms(2, 0)), true);
});

test('睡眠：入睡后宽限才压暗，起床后渐亮，起夜不压暗', () => {
  const c = cfg();
  const s = sleepWin(0, 30, 7, 0);

  assert.equal(sleepPhase(c, s, ms(0, 40)), null, '宽限内不应压暗');
  assert.equal(sleepPhase(c, s, ms(1, 10)).phase, 'asleep');
  assert.equal(lvl(c, 4, 0, { sleep: s, room: room(0, ms(4, 0)) }).toFixed(2), '0.03');

  // 睡中起夜：房间有人 → 不压暗
  assert.equal(lvl(c, 4, 0, { sleep: s, room: room(1, ms(4, 0)) }).toFixed(2), '0.45');

  // 起床渐亮：07:12 在 3%~100% 之间；07:30 之后回到时间表
  const waking = lvl(c, 7, 12, { sleep: s, room: room(0, ms(7, 12)) });
  assert.ok(waking > 0.03 && waking < 1, `渐亮中应是中间值，实际 ${waking}`);
  assert.equal(sleepPhase(c, s, ms(7, 30)), null);

  // 睡眠开关关掉就完全不生效
  const off = sanitizeConfig({ ...c, sleep: { ...c.sleep, enabled: false } });
  assert.equal(sleepPhase(off, s, ms(4, 0)), null);
});

test('定时全黑窗口：区间内为 0，唤醒期内例外', () => {
  const c = sanitizeConfig({ burnin: { blank: { enabled: true, from: '01:00', to: '06:00', wakeOnInput: true } } });
  assert.equal(effectiveLevel(c, at(3, 0), null, ms(3, 0)), 0);
  assert.ok(effectiveLevel(c, at(3, 0), null, ms(3, 0), ms(3, 0) + 30_000) > 0);
  assert.ok(effectiveLevel(c, at(7, 0), null, ms(7, 0)) > 0);
});

// ---------------------------------------------------------------- 颜色

test('推断睡眠：夜间窗口 + 连续无活动时长', () => {
  const inf = { enabled: true, from: '22:00', to: '10:00', onsetMinutes: 45 };
  assert.equal(inferSleepDecision(inf, 50, 23 * 60), true, '23:00 空闲 50 分钟应判定入睡');
  assert.equal(inferSleepDecision(inf, 30, 23 * 60), false, '空闲不够不应判定');
  assert.equal(inferSleepDecision(inf, 120, 15 * 60), false, '白天不推断');
  assert.equal(inferSleepDecision(inf, 60, 7 * 60), true, '凌晨在夜窗内应判定');
  assert.equal(inferSleepDecision({ ...inf, enabled: false }, 60, 23 * 60), false, '关掉就不推断');
});

test('推断模式：开放式睡眠窗口（还不知道几点醒）', () => {
  const c = cfg();
  const s = { sleepIn: ms(1, 0), sleepOut: null };
  assert.equal(sleepPhase(c, s, ms(1, 10)), null, '宽限 20 分钟内不压暗');
  assert.equal(sleepPhase(c, s, ms(1, 30)).phase, 'asleep', '过宽限应判睡着');
  assert.equal(sleepPhase(c, s, ms(9, 0)).phase, 'asleep', '一直睡就一直算睡着');
  // 超过 48 小时的陈旧推断记录作废
  assert.equal(sleepPhase(c, s, ms(1, 0) + 49 * 3600_000), null);
});

test('低亮度时颜色向夜间色过渡', () => {
  const c = cfg();
  assert.equal(effectiveColor(c, 1), '#ffffff');
  const dark = effectiveColor(c, 0.05);
  assert.notEqual(dark, '#ffffff');
  assert.equal(blendHex('#000000', '#ffffff', 0.5), '#808080');
});

test('关闭夜间变色后颜色恒定', () => {
  const c = sanitizeConfig({ color: '#ffffff', dimming: { colorShift: false } });
  assert.equal(effectiveColor(c, 0.02), '#ffffff');
});
