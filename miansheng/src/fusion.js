/* fusion.js — 把手表的睡眠分期和声音事件对到同一条时间轴。
 *
 * 手表（Mi Fitness）负责：入睡/起床、浅睡/深睡/REM/清醒、心率/血氧/呼吸。
 * 声音负责：打鼾、体动、环境噪声。
 * 本模块只做纯计算，不访问网络；拿不到手表时返回 null，不伪造分期。
 */
import { clamp } from './dsp.js';
import { summarizeDisturbances } from './disturbance.js';

export const WATCH_STAGES = {
  deep: { name: '深睡', short: '深睡', color: '#7085b3' },
  light: { name: '浅睡', short: '浅睡', color: '#6e9c95' },
  rem: { name: 'REM', short: 'REM', color: '#a58daf' },
  awake: { name: '清醒', short: '清醒', color: '#b57d83' },
  unknown: { name: '未知', short: '未知', color: '#34373c' }
};

const SLEEP_STAGES = new Set(['deep', 'light', 'rem']);

/** 同一条手表记录的唯一键，用来避免“停止后又被自动拉起来”。 */
export function watchRecordKey(record) {
  if (!record) return '';
  return `${record.sid || ''}|${record.bedtime || ''}|${record.wakeUp || ''}`;
}

/**
 * 只有“云端已经能看到、且刚开始不久”的进行中睡眠记录才允许触发现有页面自动记录。
 * Mi Fitness 的记录通常在手表同步后才出现；若晨间才同步，这里返回 null，不会伪造自动触发。
 */
export function findOngoingWatchSleep(records, nowMs = Date.now(), { maxStartAgeSec = 20 * 60, minDurationSec = 10 * 60 } = {}) {
  const now = nowMs / 1000;
  const list = (records || []).filter((rec) => {
    if (!rec || !Number.isFinite(rec.bedtime) || !Number.isFinite(rec.wakeUp)) return false;
    const age = now - rec.bedtime;
    return rec.bedtime <= now && rec.wakeUp > now && age <= maxStartAgeSec
      && (rec.wakeUp - rec.bedtime) >= minDurationSec;
  });
  list.sort((a, b) => b.bedtime - a.bedtime);
  return list[0] || null;
}

export function matchWatchRecord(records, session, { minOverlapSec = 3 * 3600, minSessionRatio = 0.5 } = {}) {
  if (!records?.length) return null;
  const start = Number(session.startedAt) / 1000;
  const end = Number(session.endedAt || Date.now()) / 1000;
  if (!(end > start)) return null;
  let best = null;
  for (const rec of records) {
    if (!rec || !Number.isFinite(rec.bedtime) || !Number.isFinite(rec.wakeUp) || rec.wakeUp <= rec.bedtime) continue;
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
    if (last && last.stage === item.stage && Math.abs(last.end - item.start) < 0.01) {
      last.end = item.end;
      last.minutes = (last.end - last.start) / 60;
    }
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
  const watchCoverage = clamp(overlapMin / watchMin, 0, 1);
  const sessionCoverage = clamp(overlapMin / sessionMin, 0, 1);
  const watchCovered = watchCoverage >= 0.8;
  const sessionCovered = sessionCoverage >= 0.5;
  // 只有“录音基本覆盖手表整晚”且“手表基本覆盖这次录音”时，才整晚采用手表时长；
  // 否则短手表落在长录音里会把没被手表覆盖的睡眠时段误丢掉。
  const full = watchCovered && sessionCoverage >= 0.8;

  const stages = stageMinutesBetween(record, full ? record.bedtime : a, full ? record.wakeUp : b);
  const stageSleep = stages.deep + stages.light + stages.rem;
  const tstMin = full ? record.durationMin : Math.round(stageSleep);
  const wasoMin = full ? record.awakeMin : Math.round(stages.awake);
  const awakenings = full ? record.awakeCount : countAwakeSegments(record, a, b);
  const efficiency = clamp(full ? record.efficiency / 100 : (tstMin / Math.max(1, overlapMin)), 0, 1);

  const audioMetrics = { ...report.metrics };
  const winStart = full ? record.bedtime : a;
  const winEnd = full ? record.wakeUp : b;
  const sessionStartAbs = report.startedAt / 1000;
  let snoreSecInWindow = 0;
  for (const e of report.epochs || []) {
    const ea = sessionStartAbs + (Number(e.t) || 0);
    const eb = ea + (Number(e.durationSec) || 30);
    const overlap = Math.max(0, Math.min(winEnd, eb) - Math.max(winStart, ea));
    if (overlap > 0) snoreSecInWindow += (Number(e.snoreSec) || 0) * (overlap / Math.max(1, Number(e.durationSec) || 30));
  }
  const snoreRatio = clamp(snoreSecInWindow / Math.max(1, tstMin * 60), 0, 1);
  const metrics = {
    ...report.metrics,
    tstMin,
    sleepEfficiency: Math.round(efficiency * 1000) / 1000,
    wasoMin,
    awakenings,
    sleepLatencyMin: full ? record.latencyMin : report.metrics.sleepLatencyMin,
    snoreRatio: Math.round(snoreRatio * 1000) / 1000,
    snoreMin: Math.round(snoreSecInWindow / 60),
    watchTstMin: record.durationMin,
    watchEfficiency: record.efficiency / 100,
    source: 'watch+audio'
  };

  const watchTimeline = buildWatchTimeline(record, { startedAt: report.startedAt, endedAt: report.endedAt });
  const stageSummary = audioByStage(report, record, { startedAt: report.startedAt, endedAt: report.endedAt });
  const relStart = Math.max(0, winStart - sessionStartAbs);
  const relEnd = Math.max(relStart + 1, Math.min((report.endedAt - report.startedAt) / 1000, winEnd - sessionStartAbs));
  report.disturbances = summarizeDisturbances(report.events || [], { startSec: relStart, endSec: relEnd });

  report.audioMetrics = audioMetrics;
  report.metrics = metrics;
  report.watch = record;
  report.watchTimeline = watchTimeline;
  report.stageSummary = stageSummary;
  report.fusion = {
    mode: full ? 'watch' : 'overlap',
    overlapMin: Math.round(overlapMin),
    sessionCovered: Math.round(sessionCoverage * 100) / 100,
    watchCovered: Math.round(watchCoverage * 100) / 100,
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
