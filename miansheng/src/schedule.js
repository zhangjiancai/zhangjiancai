/* schedule.js — 睡眠窗口触发纯计算：只负责“现在该不该自动开始”，不碰麦克风。
 *
 * 规则：
 *   - 在目标上床时刻起，最多晚 graceMs（默认 30 分钟）仍可触发；
 *   - 如果已经过了当天起床时刻（例如目标是 01:40 上床、02:00 起床，现在 02:05），不触发；
 *   - 同一个“日期 + 上床时间”只触发一次；手动跨过窗口结束后也会标记已处理；
 *   - 起床时间只用于边界校验，不自动结束录音。
 */
export const AUTO_START_GRACE_MIN = 30;

const pad2 = (n) => String(n).padStart(2, '0');

export function parseClock(text, fallback = null) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(text ?? ''));
  if (!m) return fallback;
  const h = Number(m[1]), min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return h * 60 + min;
}

export function formatClockMinutes(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

export function localDayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function atLocalDay(nowMs, minutes) {
  const d = new Date(nowMs);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d.getTime();
}

/** 最近一次“已经到点”的上床时刻（可能是昨天）；key 是本地日期 + 目标时间。 */
export function bedtimeOccurrenceAtOrBefore(nowMs, bedtime = '23:00') {
  const bed = parseClock(bedtime, 23 * 60);
  let t = atLocalDay(nowMs, bed);
  if (t > nowMs) {
    const d = new Date(t);
    d.setDate(d.getDate() - 1);
    t = d.getTime();
  }
  return { timestamp: t, key: `${localDayKey(t)}|${formatClockMinutes(bed)}` };
}

/** 严格晚于 nowMs 的下一次上床时刻，用于“下次自动开始”提示。 */
export function nextBedtimeOccurrence(nowMs, bedtime = '23:00') {
  const prev = bedtimeOccurrenceAtOrBefore(nowMs, bedtime);
  if (prev.timestamp > nowMs) return prev;
  const d = new Date(prev.timestamp);
  d.setDate(d.getDate() + 1);
  return { timestamp: d.getTime(), key: `${localDayKey(d.getTime())}|${formatClockMinutes(parseClock(bedtime, 23 * 60))}` };
}

export function windowMinutes(bedtime = '23:00', wake = '07:00') {
  const bed = parseClock(bedtime, 23 * 60);
  const wakeM = parseClock(wake, 7 * 60);
  let dur = (wakeM - bed + 1440) % 1440;
  if (dur === 0) dur = 1440;
  return dur;
}

/**
 * @param {{nowMs?:number, bedtime?:string, wake?:string, handledKey?:string, graceMs?:number}} opts
 * @returns {{shouldStart:boolean, reason:string, key:string, at:number, nextAt:number, ageMs:number, graceMs:number}}
 */
export function autoStartDecision({
  nowMs = Date.now(), bedtime = '23:00', wake = '07:00', handledKey = '',
  graceMs = AUTO_START_GRACE_MIN * 60 * 1000
} = {}) {
  const now = Number(nowMs);
  const occ = bedtimeOccurrenceAtOrBefore(now, bedtime);
  const next = nextBedtimeOccurrence(now, bedtime);
  const ageMs = now - occ.timestamp;
  const endAt = occ.timestamp + windowMinutes(bedtime, wake) * 60 * 1000;
  const base = { key: occ.key, at: occ.timestamp, nextAt: next.timestamp, ageMs, graceMs };
  if (handledKey === occ.key) return { ...base, shouldStart: false, reason: 'handled' };
  if (ageMs < 0 || ageMs > graceMs) return { ...base, shouldStart: false, reason: 'outside-window' };
  if (now >= endAt) return { ...base, shouldStart: false, reason: 'window-ended' };
  return { ...base, shouldStart: true, reason: 'due' };
}
