/* morning-merge.js — 把当晚的声音报告与后才同步到的手表睡眠记录合并。
 *
 * 纯函数，Node 定时任务与浏览器都能用：
 *   - 声音报告由后台/前台录音生成，可能因为手表晨间才同步而不含手表；
 *   - 等 Mi Fitness 当天主睡眠记录出现后，重新 fuseWatch、重算评分/建议/可信度；
 *   - 不修改传入的原始报告（深拷贝后返回），失败时明确返回 ok:false。
 */
import { fuseWatch, matchWatchRecord } from './fusion.js';
import { applyConfidence } from './confidence.js';
import { buildAdvice, compareWithSubjective, sleepScore } from './scoring.js';

function clearWatchNotice(report) {
  delete report.watchNotice;
  if (report.integrationErrors && typeof report.integrationErrors === 'object') {
    const rest = { ...report.integrationErrors };
    delete rest.watch;
    if (Object.keys(rest).length) report.integrationErrors = rest;
    else delete report.integrationErrors;
  }
}

/** 去掉旧的手表融合结果，回到纯声音指标，避免重复融合把声音指标覆盖丢。 */
function stripExistingFusion(report) {
  if (report.audioMetrics) report.metrics = { ...report.audioMetrics };
  delete report.watch;
  delete report.watchTimeline;
  delete report.fusion;
  delete report.stageSummary;
  delete report.audioMetrics;
}

/**
 * @param {object} report 已分析的声音报告（来自后台/前台 finalizeSession）
 * @param {object} watchRecord Mi Fitness 主睡眠记录
 * @returns {{ok:boolean, report?:object, match?:object, reason?:string}}
 */
export function mergeNightReport(report, watchRecord) {
  if (!report || typeof report !== 'object') return { ok: false, reason: 'bad_report' };
  if (!watchRecord) return { ok: false, reason: 'no_watch' };

  let merged;
  try { merged = JSON.parse(JSON.stringify(report)); }
  catch { return { ok: false, reason: 'bad_report' }; }

  const match = matchWatchRecord([watchRecord], merged);
  if (!match) return { ok: false, reason: 'no_overlap' };

  const hadWatch = !!merged.watch;
  if (hadWatch) stripExistingFusion(merged);
  fuseWatch(merged, watchRecord, match);
  clearWatchNotice(merged);

  merged.score = sleepScore(merged);
  merged.advice = buildAdvice(merged);
  merged.comparison = compareWithSubjective(merged, merged.subjective);
  // 后台 worker 使用规则基线；若报告原本用前台个人模型改写，沿用它的样本外指标，
  // 不假装在服务端重新训练或读取模型文件。
  const recognizer = report.quality?.confidenceDetails?.recognizer;
  let confidenceOptions = { model: null, modelActive: false };
  if (recognizer?.mode === 'personal-model' && Number.isFinite(Number(recognizer.cvMacroF1))) {
    confidenceOptions = {
      model: {
        usable: true,
        labels: ['quiet', 'snore', 'voice', 'movement', 'noise'],
        training: {
          cvMacroF1: Number(recognizer.cvMacroF1),
          cvAccuracy: Number(recognizer.cvAccuracy) || 0,
          cvFolds: recognizer.cvFolds ?? null
        }
      },
      modelActive: true
    };
  }
  applyConfidence(merged, confidenceOptions);
  merged.mergedAt = Date.now();
  merged.mergedWatchKey = `${watchRecord.sid || ''}|${watchRecord.bedtime || ''}|${watchRecord.wakeUp || ''}`;
  return { ok: true, report: merged, match, replaced: hadWatch };
}

/** 从归档报告里挑出“今天结束”的候选声音报告（用于早间合并）。 */
export function pickNightReportCandidate(reports, nowMs = Date.now()) {
  const today = localDayKeySafe(nowMs);
  const list = (Array.isArray(reports) ? reports : [])
    .map((item) => item?.report || item)
    .filter((r) => r && r.id && !r.isDemo
      && Number.isFinite(Number(r.startedAt)) && Number.isFinite(Number(r.endedAt))
      && Number(r.endedAt) > Number(r.startedAt)
      && Array.isArray(r.epochs) && Array.isArray(r.events)
      && r.metrics && r.score
      && localDayKeySafe(Number(r.endedAt)) === today);
  list.sort((a, b) => (Number(b.endedAt) - Number(a.endedAt))
    || (Number(b.durationSec || 0) - Number(a.durationSec || 0)));
  return list[0] || null;
}

function localDayKeySafe(ms) {
  const d = new Date(Number(ms));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function watchAlreadySentToday(report, nowMs = Date.now()) {
  return !!(report?.wechatSentAt && localDayKeySafe(Number(report.wechatSentAt)) === localDayKeySafe(nowMs));
}
