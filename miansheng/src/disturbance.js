/* disturbance.js — “是否打鼾 / 是否频繁异响、发生在哪些时段”的可解释汇总。
 *
 * 口径提前写死，报告、微信摘要和测试共用：
 *   - 打鼾：睡眠窗口内 type=snore 的事件；至少 1 分钟才算“有打鼾”。
 *   - 异响：睡眠窗口内 type=noise（环境声）或 type=voice（人声）的事件，
 *           体动和不属于本人的鼾声不算异响。
 *   - 频繁异响：整晚 ≥3 次异响事件，或异响累计 ≥10 分钟。
 *   - 时段：相隔不超过 gapSec 的同类事件合并为一段，仅用于展示。
 */
import { clamp } from './dsp.js';

export const FREQUENT_NOISE_MIN_EVENTS = 3;
export const FREQUENT_NOISE_MIN_SEC = 10 * 60;
export const SNORE_PRESENT_MIN_SEC = 60;

function inWindow(e, startSec, endSec) {
  return Number.isFinite(e?.start) && e.start >= startSec && e.start < endSec;
}

function round(n, digits = 1) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** 将事件按时间合并为连续“时段”。输入不必已排序。 */
export function mergeEventPeriods(events, gapSec = 120) {
  const sorted = (events || []).slice().sort((a, b) => a.start - b.start);
  const periods = [];
  for (const e of sorted) {
    const end = e.end ?? e.start + (e.durationSec || 0);
    const last = periods[periods.length - 1];
    if (last && e.start - last.end <= gapSec) {
      last.end = Math.max(last.end, end);
      last.count++;
      last.durationSec += e.durationSec || Math.max(0, end - e.start);
      last.maxDba = Math.max(last.maxDba, e.peakDba ?? e.avgDba ?? 0);
      if (!last.types.includes(e.type)) last.types.push(e.type);
      last.eventStarts.push(e.start);
    } else {
      periods.push({
        start: e.start,
        end,
        count: 1,
        durationSec: e.durationSec || Math.max(0, end - e.start),
        maxDba: e.peakDba ?? e.avgDba ?? 0,
        types: [e.type],
        eventStarts: [e.start]
      });
    }
  }
  return periods.map((p) => ({
    ...p,
    start: round(p.start),
    end: round(p.end),
    durationSec: round(p.durationSec, 0),
    maxDba: round(p.maxDba, 0)
  }));
}

/**
 * @param {Array} events 报告里的声音事件（相对录音开始的秒）
 * @param {{startSec?:number,endSec?:number}} window 通常取分析出的“入睡→最终醒来”
 */
export function summarizeDisturbances(events = [], { startSec = 0, endSec = Infinity } = {}) {
  // 推理阶段可能出现“入睡”晚于“醒来”的短记录，此时退化为整个记录窗口。
  const a = Number.isFinite(startSec) && startSec >= 0 && startSec < endSec ? startSec : 0;
  const b = Number.isFinite(endSec) && endSec > a ? endSec : Infinity;
  const inSleep = (events || []).filter((e) => inWindow(e, a, b));
  const snoreEvents = inSleep.filter((e) => e.type === 'snore');
  const noiseEvents = inSleep.filter((e) => e.type === 'noise' || e.type === 'voice');
  const snoreSec = snoreEvents.reduce((sum, e) => sum + (e.durationSec || 0), 0);
  const noiseSec = noiseEvents.reduce((sum, e) => sum + (e.durationSec || 0), 0);

  return {
    window: { startSec: round(a), endSec: Number.isFinite(b) ? round(b) : null },
    snore: {
      present: snoreSec >= SNORE_PRESENT_MIN_SEC,
      totalSec: round(snoreSec, 0),
      totalMin: round(snoreSec / 60),
      count: snoreEvents.length,
      longestSec: round(snoreEvents.reduce((m, e) => Math.max(m, e.durationSec || 0), 0), 0),
      periods: mergeEventPeriods(snoreEvents, 60)
    },
    noise: {
      present: noiseEvents.length > 0,
      frequent: noiseEvents.length >= FREQUENT_NOISE_MIN_EVENTS || noiseSec >= FREQUENT_NOISE_MIN_SEC,
      count: noiseEvents.length,
      voiceCount: noiseEvents.filter((e) => e.type === 'voice').length,
      ambientCount: noiseEvents.filter((e) => e.type === 'noise').length,
      totalSec: round(noiseSec, 0),
      totalMin: round(noiseSec / 60),
      threshold: { events: FREQUENT_NOISE_MIN_EVENTS, minutes: FREQUENT_NOISE_MIN_SEC / 60 },
      periods: mergeEventPeriods(noiseEvents, 180)
    }
  };
}
