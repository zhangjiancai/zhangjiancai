import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMorningReport, buildMorningSummary, localDayKey, minutesText,
  renderMorningSvg, selectMainSleepRecord
} from '../src/morning-report.js';

// 用本地时间构造，避免依赖机器时区。
const at = (day, h, m) => new Date(2026, 11, day, h, m, 0, 0);
const sec = (ms) => Math.floor(ms / 1000);

function record({ bed = at(26, 3, 36), wake = at(26, 10, 44), durationMin = 425, nap = false } = {}) {
  const bedMs = bed.getTime(), wakeMs = wake.getTime();
  if (nap) {
    return {
      day: localDayKey(wakeMs), bedtime: sec(at(26, 13, 3)), wakeUp: sec(at(26, 13, 28)),
      durationMin: 25, efficiency: 96, latencyMin: 1, awakeCount: 0,
      stages: { deep: 0, light: 0, rem: 0, awake: 0 }, segments: []
    };
  }
  const mid1 = bedMs + 44 * 60000;
  const mid2 = mid1 + 249 * 60000;
  return {
    day: localDayKey(wakeMs), bedtime: sec(bedMs), wakeUp: sec(wakeMs),
    durationMin, efficiency: 94, latencyMin: 20, awakeCount: 3,
    stages: { deep: 44, light: 249, rem: 132, awake: 3 },
    avgHr: 66, minHr: 60, maxHr: 75, avgSpo2: 98, minSpo2: 97,
    segments: [
      { start: sec(bedMs), end: sec(mid1), state: 2, stage: 'deep', durationMin: 44 },
      { start: sec(mid1), end: sec(mid2), state: 3, stage: 'light', durationMin: 249 },
      { start: sec(mid2), end: sec(wakeMs), state: 4, stage: 'rem', durationMin: 132 }
    ]
  };
}

test('selectMainSleepRecord picks today main sleep, ignores naps and yesterdays', () => {
  const yesterday = record({ bed: at(25, 2, 30), wake: at(25, 8, 41), durationMin: 369 });
  const nap = record({ nap: true });
  const main = record();
  const now = at(26, 20, 45).getTime();
  const picked = selectMainSleepRecord([nap, main, yesterday], now);
  assert.equal(picked, main);
  // 今天还没起 / 只有昨天 -> 不发旧报告
  assert.equal(selectMainSleepRecord([yesterday], now), null);
  assert.equal(selectMainSleepRecord([main], at(26, 3, 0).getTime()), null);
  // 时长阈值可以过滤短记录
  assert.equal(selectMainSleepRecord([{ ...main, durationMin: 30 }], now), null);
});

test('morning model and summary are honest about missing sound data and include watch/env values', () => {
  const rep = buildMorningReport(record(), {
    env: { ok: true, sensor: { room: '卧室', temperatureC: 6.6, humidity: 38 }, light: { lux: 0 }, fetchedAt: at(26, 9, 0).getTime() },
    nowMs: at(26, 9, 0).getTime()
  });
  assert.equal(rep.day, '2026-12-26');
  assert.equal(rep.sleepMin, 425);
  assert.equal(rep.efficiency, 94);
  assert.equal(rep.soundRecorded, false);
  assert.equal(rep.stages.find((s) => s.key === 'deep').minutes, 44);
  assert.equal(rep.stages.find((s) => s.key === 'deep').pct, 10);
  assert.equal(rep.stages.find((s) => s.key === 'awake').pct, null);
  assert.equal(rep.segments.length, 3);
  assert.equal(rep.env.temperatureC, 6.6);
  const text = buildMorningSummary(rep);
  assert.ok(text.includes('【眠声 · 睡眠报告】12月26日'));
  assert.ok(text.includes('03:36–10:44'));
  assert.ok(text.includes('深睡 44 分（10%）'));
  assert.ok(text.includes('平均心率 66（60–75）'));
  assert.ok(text.includes('6.6°C / 38% / 0 lux'));
  assert.ok(text.includes('不含打鼾/异响分析'));
  assert.ok(text.length <= 480);
});

test('summary degrades cleanly with no env and no HR, and minutesText handles hours', () => {
  const bare = { ...record(), avgHr: null, minHr: null, maxHr: null, avgSpo2: null, minSpo2: null };
  const rep = buildMorningReport(bare, { nowMs: at(26, 9, 0).getTime() });
  const text = buildMorningSummary(rep);
  assert.ok(!text.includes('卧室：'));
  assert.ok(!text.includes('平均心率'));
  assert.ok(text.length <= 480);
  assert.equal(minutesText(45), '45分钟');
  assert.equal(minutesText(60), '1小时');
  assert.equal(minutesText(425), '7小时5分');
});

test('SVG card contains title, stage colors, source disclaimer and escapes content', () => {
  const rep = buildMorningReport(record(), { nowMs: at(26, 9, 0).getTime() });
  const svg = renderMorningSvg(rep);
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('width="1080" height="1400"'));
  assert.ok(svg.includes('12月26日的睡眠总结'));
  assert.ok(svg.includes('#7085b3'));
  assert.ok(svg.includes('#6e9c95'));
  assert.ok(svg.includes('#a58daf'));
  assert.ok(svg.includes('不含打鼾、异响与声压分析'));
  assert.ok(svg.includes('不是医疗诊断'));
  // 无分段时也能画出兜底条，而不是空白
  const noSeg = buildMorningReport({ ...record(), segments: [] }, { nowMs: at(26, 9, 0).getTime() });
  const svg2 = renderMorningSvg(noSeg);
  assert.ok(svg2.includes('fill="#6e9c95"'));
});
