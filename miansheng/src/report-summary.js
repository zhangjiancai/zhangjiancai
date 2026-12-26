/* report-summary.js — 微信摘要与图片共用的文字口径（纯函数，可单测）。 */
import { summarizeDisturbances } from './disturbance.js';

const pct = (x) => `${Math.round((Number(x) || 0) * 100)}%`;

function hm(ts) {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function dateLabel(ts) {
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
}

function windowOf(report) {
  const m = report.metrics || {};
  const startSec = Number(m.sleepLatencyMin || 0) * 60;
  const endSec = Number.isFinite(m.sleepEndSec) ? m.sleepEndSec : Number(report.durationSec || 0);
  return { startSec, endSec };
}

export function getDisturbances(report) {
  if (report.disturbances?.snore && report.disturbances?.noise) return report.disturbances;
  return summarizeDisturbances(report.events || [], windowOf(report));
}

/** 整夜声压摘要：优先用分析阶段算好的环境统计，缺省时从逐段声压序列估算。 */
export function getNoiseStats(report) {
  const measured = report?.environment?.measured || {};
  const vals = (report?.noiseSeries || []).map((s) => Number(s?.dba)).filter(Number.isFinite);
  const avg = Number.isFinite(measured.leqDba)
    ? measured.leqDba
    : vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
  const max = Number.isFinite(measured.maxDba)
    ? measured.maxDba
    : vals.length ? Math.round(Math.max(...vals) * 10) / 10 : null;
  const floor = Number.isFinite(measured.floorDba)
    ? measured.floorDba
    : vals.length ? Math.round(Math.min(...vals) * 10) / 10 : null;
  return { avg, max, floor, samples: vals.length };
}

/** 把逐 30 秒声压序列按时间分箱，最长约 120 个点，供图表/报告长图共用。 */
export function buildNoiseBins(report, { maxBins = 120 } = {}) {
  const durationSec = Math.max(1, Number(report?.durationSec) || 0);
  const valid = (report?.noiseSeries || []).filter((s) =>
    Number.isFinite(s?.dba) && Number.isFinite(s?.t) && s.t >= 0 && s.t <= durationSec
  );
  if (valid.length < 2) return { binSec: 60, bins: [], samples: valid.length };
  const binSec = Math.max(60, Math.ceil(durationSec / maxBins / 60) * 60);
  const map = new Map();
  for (const s of valid) {
    const k = Math.floor(s.t / binSec);
    const b = map.get(k) || { t: k * binSec, sum: 0, n: 0 };
    b.sum += s.dba;
    b.n++;
    map.set(k, b);
  }
  const bins = [...map.values()]
    .sort((a, b) => a.t - b.t)
    .map((b) => ({ t: b.t, v: Math.round((b.sum / b.n) * 10) / 10 }));
  return { binSec, bins, samples: valid.length };
}

function periodText(report, periods, max = 2) {
  const list = (periods || []).slice(0, max).map((p) => {
    const a = hm(report.startedAt + p.start * 1000);
    const b = hm(report.startedAt + p.end * 1000);
    return `${a}–${b}`;
  });
  return list.join('、');
}

function minutesText(sec) {
  const m = Math.round((Number(sec) || 0) / 60);
  return m >= 60 ? `${Math.floor(m / 60)}小时${m % 60 ? `${m % 60}分` : ''}` : `${m}分钟`;
}

export function buildWechatSummary(report, { maxChars = 480 } = {}) {
  if (!report) return '';
  const m = report.metrics || {};
  const watch = report.watch;
  const hasWatch = !!watch;
  const demo = !!report.isDemo;
  const d = getDisturbances(report);
  const conf = report.quality?.confidenceDetails;
  const levelName = conf?.levelName || { high: '高', medium: '中', low: '低' }[report.quality?.confidence] || '低';
  const scoreTxt = Number.isFinite(conf?.score) ? `${conf.score}/100` : '--';
  const snorePeriods = periodText(report, d.snore.periods, 2);
  const noisePeriods = periodText(report, d.noise.periods, 2);
  const lines = [];
  lines.push(`【${demo ? '示例 · 非真实记录' : '眠声'}】${dateLabel(report.startedAt)}睡眠总结`);
  lines.push(`${hm(report.startedAt)}–${hm(report.endedAt)} · ${hasWatch ? '手表 + 声音' : '仅声音'} · ${m.tstMin ?? '--'} 分钟${hasWatch ? '（手表）' : '（估算）'} · 效率 ${pct(m.sleepEfficiency)}`);
  lines.push(`打鼾：${d.snore.present ? `有，约 ${minutesText(d.snore.totalSec)}，${pct(m.snoreRatio)}，${snorePeriods || '时段未定'}` : '未发现持续打鼾'}`);
  lines.push(`异响：${d.noise.present ? `${d.noise.frequent ? '频繁' : '偶有'}，${d.noise.count} 次、约 ${minutesText(d.noise.totalSec)}${noisePeriods ? `，${noisePeriods}` : ''}` : '未发现明显异响'}`);
  const ns = getNoiseStats(report);
  if (ns.avg !== null) lines.push(`声压：估算平均 ${ns.avg} dB(A)，峰值 ${ns.max ?? '--'} dB(A)（未校准，看趋势）`);
  lines.push(`置信度：${levelName}（${scoreTxt}）· ${conf?.recognizer?.mode === 'personal-model' ? '规则 + 个人模型' : '规则基线'}${hasWatch ? ` · 手表重合 ${report.fusion?.overlapMin ?? '--'} 分钟` : ' · 无手表融合'}`);
  lines.push('手表负责分期；声音负责打鼾与异响。这是睡眠参考，不是医疗诊断。');
  return lines.join('\n').slice(0, maxChars);
}

export { pct, hm, dateLabel, periodText, minutesText };
