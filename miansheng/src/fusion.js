/* fusion.js — 把手表的睡眠分期和声音事件对到同一条时间轴。
 *
 * 手表（Mi Fitness）负责：入睡/起床、浅睡/深睡/REM/清醒、心率/血氧/呼吸。
 * 声音负责：打鼾、体动、环境噪声。
 * 本模块只做纯计算，不访问网络；拿不到手表时返回 null，不伪造分期。
 */
import { clamp } from './dsp.js';

export const WATCH_STAGES = {
  deep: { name: '深睡', short: '深睡', color: '#6b8afd' },
  light: { name: '浅睡', short: '浅睡', color: '#6fd6c3' },
  rem: { name: 'REM', short: 'REM', color: '#c79bf2' },
  awake: { name: '清醒', short: '清醒', color: '#ff8f9f' },
  unknown: { name: '未知', short: '未知', color: '#3a4258' }
};

const SLEEP_STAGES = new Set(['deep', 'light', 'rem']);

export function matchWatchRecord(records, session, { minOverlapSec = 3 * 3600, minSessionRatio = 0.5 } = {}) {
  if (!records?.length) return null;
  const start = Number(session.startedAt) / 1000;
  const end = Number(session.endedAt || Date.now()) / 1000;
  if (!(end > start)) return null;
  let best = null;
  for (const rec of records) {
    const a = Math.max(start, rec.bedtime);
    const b = Math.min(end, rec.wakeUp);
    const overlap = Math.max(0, b - a);
    if (overlap < minOverlapSec) continue;
    const sessionRatio = overlap / (end - start);
    const watchRatio = overlap / Math.max(1, rec.wakeUp - rec.bedtime);
    if (sessionRatio < minSessionRatio) continue;
    const score = overlap + (watchRatio >= 0.8 ? 3600 : 0) + (rec.durationMin >= 300 ? 600 : 0);
    if (!best || score > best.score) best = { rec, overlapSec: overlap, sessionRatio, watchRatio, score };
  }
  return best;
}

export function stageMinutesBetween(record, start, end) {
  const out = { deep: 0, light: 0, rem: 0, awake: 0, unknown: 0 };
  const segs = (record.segments || []).filter((s) => s.end > start && s.start < end);
  if (segs.length) {
    for (const s of segs) {
      const dur = Math.max(0, Math.min(end, s.end) - Math.max(start, s.start)) / 60;
      out[s.stage] = (out[s.stage] || 0) + dur;
    }
  } else {
    const span = Math.max(1, record.wakeUp - record.bedtime);
    const ratio = Math.max(0, Math.min(1, (end - start) / span));
    for (const k of Object.keys(out)) out[k] = (record.stages?.[k] || 0) * ratio;
  }
  return out;
}

export function countAwakeSegments(record, start, end) {
  return (record.segments || []).filter((s) => s.stage === 'awake' && s.end > start && s.start < end).length;
}

export function buildWatchTimeline(record, session) {
  const start = Number(session.startedAt) / 1000;
  const end = Number(session.endedAt || Date.now()) / 1000;
  const segs = [];
  for (const s of record.segments || []) {
    const a = Math.max(start, s.start);
    const b = Math.min(end, s.end);
    if (b <= a) continue;
    const item = { start: a - start, end: b - start, stage: s.stage, minutes: (b - a) / 60 };
    const last = segs[segs.length - 1];
    if (last && last.stage === item.stage) last.end = item.end;
    else segs.push(item);
  }
  return segs;
}

export function audioByStage(report, record, session) {
  const start = Number(session.startedAt) / 1000;
  const end = Number(session.endedAt || Date.now()) / 1000;
  const out = {
    deep: { name: '深睡', minutes: 0, snoreMin: 0, noiseEvents: 0, movementMin: 0 },
    light: { name: '浅睡', minutes: 0, snoreMin: 0, noiseEvents: 0, movementMin: 0 },
    rem: { name: 'REM', minutes: 0, snoreMin: 0, noiseEvents: 0, movementMin: 0 },
    awake: { name: '清醒', minutes: 0, snoreMin: 0, noiseEvents: 0, movementMin: 0 }
  };
  const epochs = report.epochs || [];
  for (const seg of record.segments || []) {
    if (!out[seg.stage]) continue;
    const a = Math.max(start, seg.start);
    const b = Math.min(end, seg.end);
    if (b <= a) continue;
    out[seg.stage].minutes += (b - a) / 60;
    for (const e of epochs) {
      const ea = report.startedAt / 1000 + e.t;
      const eb = ea + (e.durationSec || 30);
      const ov = Math.max(0, Math.min(b, eb) - Math.max(a, ea));
      if (!ov) continue;
      const ratio = ov / Math.max(1, e.durationSec || 30);
      out[seg.stage].snoreMin += (e.snoreSec || 0) / 60 * ratio;
      out[seg.stage].movementMin += (e.movementSec || 0) / 60 * ratio;
    }
    out[seg.stage].noiseEvents += (report.events || []).filter((ev) =>
      ev.type === 'noise'
      && report.startedAt / 1000 + ev.start >= a
      && report.startedAt / 1000 + ev.start < b
    ).length;
  }
  for (const k of Object.keys(out)) {
    out[k].minutes = Math.round(out[k].minutes);
    out[k].snoreMin = Math.round(out[k].snoreMin);
    out[k].movementMin = Math.round(out[k].movementMin);
  }
  return out;
}

/**
 * 把手表记录融合进 report（就地修改并返回）。
 * 手表覆盖了大部分睡眠时用整条手表记录；否则只用与录音重合的部分。
 */
export function fuseWatch(report, record, match = null) {
  if (!record) return report;
  const sessionStart = report.startedAt / 1000;
  const sessionEnd = report.endedAt / 1000;
  const a = Math.max(sessionStart, record.bedtime);
  const b = Math.min(sessionEnd, record.wakeUp);
  const overlapMin = Math.max(0, (b - a) / 60);
  const sessionMin = Math.max(1, (sessionEnd - sessionStart) / 60);
  const watchMin = Math.max(1, (record.wakeUp - record.bedtime) / 60);
  const watchCovered = overlapMin / watchMin >= 0.8;
  const sessionCovered = overlapMin / sessionMin >= 0.5;
  const full = watchCovered;

  const stages = stageMinutesBetween(record, full ? record.bedtime : a, full ? record.wakeUp : b);
  const stageSleep = stages.deep + stages.light + stages.rem;
  const tstMin = full ? record.durationMin : Math.round(stageSleep);
  const wasoMin = full ? record.awakeMin : Math.round(stages.awake);
  const awakenings = full ? record.awakeCount : countAwakeSegments(record, a, b);
  const efficiency = clamp(full ? record.efficiency / 100 : (tstMin / Math.max(1, overlapMin)), 0, 1);

  const audioMetrics = { ...report.metrics };
  const snoreRatio = clamp((report.metrics.snoreMin || 0) / Math.max(1, tstMin), 0, 1);
  const metrics = {
    ...report.metrics,
    tstMin,
    sleepEfficiency: Math.round(efficiency * 1000) / 1000,
    wasoMin,
    awakenings,
    sleepLatencyMin: full ? record.latencyMin : report.metrics.sleepLatencyMin,
    snoreRatio: Math.round(snoreRatio * 1000) / 1000,
    watchTstMin: record.durationMin,
    watchEfficiency: record.efficiency / 100,
    source: 'watch+audio'
  };

  const watchTimeline = buildWatchTimeline(record, { startedAt: report.startedAt, endedAt: report.endedAt });
  const stageSummary = audioByStage(report, record, { startedAt: report.startedAt, endedAt: report.endedAt });

  report.audioMetrics = audioMetrics;
  report.metrics = metrics;
  report.watch = record;
  report.watchTimeline = watchTimeline;
  report.stageSummary = stageSummary;
  report.fusion = {
    mode: full ? 'watch' : 'overlap',
    overlapMin: Math.round(overlapMin),
    sessionCovered: Math.round(sessionCovered * 100) / 100,
    watchCovered: Math.round(watchCovered * 100) / 100,
    audioTstMin: audioMetrics.tstMin,
    watchTstMin: record.durationMin,
    tstDeltaMin: record.durationMin - audioMetrics.tstMin,
    audioEfficiency: audioMetrics.sleepEfficiency,
    watchEfficiency: record.efficiency / 100,
    source: 'watch+audio'
  };
  report.quality = {
    ...(report.quality || {}),
    sources: { sleep: 'mi_fitness', audio: 'microphone', environment: report.environment?.source || null }
  };
  return report;
}

export function watchStageLabel(stage) {
  return WATCH_STAGES[stage] || WATCH_STAGES.unknown;
}
