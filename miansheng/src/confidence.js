/* confidence.js — 把“这一晚的数据有多可信”拆成公开、可复算的四个因子。
 *
 * 这是工程上的证据质量分（0–100），不是患病概率，也不是统计意义上的置信区间。
 *   A 数据完整度 30：录音覆盖率 65% + 时长充足度 35%（5 小时封顶）。
 *   B 信号质量   15：从满分扣削波 / 麦克风过小声 / 环境过吵。
 *   C 识别证据   25：规则基线固定按 55% 计；启用个人模型时，按模型覆盖的秒数与
 *                    样本外 macro-F1 加权取代基线。没有经过外部验证，不虚报。
 *   D 时序依据   30：手表覆盖整段时用其覆盖率；只重合一段时按录音覆盖率折算；
 *                    纯声音没有脑电参考，且“安静地醒着”可能误判，上限 40%。
 * 等级：≥80 高，≥60 中，否则低。报告只负责说明证据强弱，不改变睡眠参考分。
 */
import { clamp } from './dsp.js';

export const CONFIDENCE_WEIGHTS = { data: 30, signal: 15, recognition: 25, timing: 30 };
export const RULE_RECOGNIZER_RELIABILITY = 0.55;

const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;

export function confidenceLevel(score) {
  if (!Number.isFinite(score)) return 'low';
  if (score >= 80) return 'high';
  if (score >= 60) return 'medium';
  return 'low';
}

export function confidenceLevelName(level) {
  return level === 'high' ? '高' : level === 'medium' ? '中' : '低';
}

/**
 * @param {object} report 分析后的报告（需含 quality / metrics / events / epochs / fusion / watch）
 * @param {{model?:object|null, modelActive?:boolean}} options 当前启用的个人模型原始对象
 */
export function evaluateConfidence(report = {}, { model = null, modelActive = false } = {}) {
  const metrics = report.metrics || {};
  const quality = report.quality || {};
  const flags = Array.isArray(quality.flags) ? quality.flags : [];
  const durationSec = Math.max(0, Number(metrics.durationSec ?? report.durationSec) || 0);
  const coverage = clamp(Number(quality.coverage ?? metrics.coverage ?? 0) || 0);
  const durationAdequacy = clamp(durationSec / (5 * 3600));

  // A. 数据完整度
  const dataEvidence = clamp(0.65 * coverage + 0.35 * durationAdequacy);
  const dataPoints = CONFIDENCE_WEIGHTS.data * dataEvidence;

  // B. 信号质量
  let signalEvidence = 1;
  if (flags.includes('clipping')) signalEvidence -= 0.5;
  if (flags.includes('mic_quiet')) signalEvidence -= 0.65;
  if (flags.includes('noisy')) signalEvidence -= 0.25;
  signalEvidence = clamp(signalEvidence);
  const signalPoints = CONFIDENCE_WEIGHTS.signal * signalEvidence;

  // C. 识别证据：规则基线 + 可选个人模型（按实际覆盖的秒数折算）
  const epochs = Array.isArray(report.epochs) ? report.epochs : [];
  const totalSec = epochs.reduce((sum, e) => sum + (Number(e.durationSec) || 0), 0);
  const modelSec = epochs.reduce((sum, e) => sum + (Number(e.modelSec) || 0), 0);
  const modelShare = totalSec > 0 ? clamp(modelSec / totalSec) : 0;
  const modelDataOk = !!(modelActive && model && model.usable !== false && Array.isArray(model.labels));
  const cvMacroF1 = clamp(Number(model?.training?.cvMacroF1) || 0, 0, 1);
  let recognizerEvidence = RULE_RECOGNIZER_RELIABILITY;
  let recognizerMode = 'rules';
  let recognizerName = '规则基线（未启用个人模型）';
  if (modelDataOk && cvMacroF1 > 0) {
    // 模型只在它真正改写标签的那些秒上取代规则；其余仍按规则基线计。
    recognizerEvidence = clamp(RULE_RECOGNIZER_RELIABILITY * (1 - modelShare) + cvMacroF1 * modelShare, 0, 1);
    recognizerMode = 'personal-model';
    recognizerName = '规则 + 个人声音模型';
  }
  const recognizerPoints = CONFIDENCE_WEIGHTS.recognition * recognizerEvidence;

  // D. 时序依据
  const fusion = report.fusion || null;
  const hasWatchFusion = !!fusion && !!report.watch;
  let timingEvidence = 0.4 * coverage;
  let timingSource = 'sound-only';
  let timingNote = `纯声音估计：安静地醒着可能被当成睡着，证据最多按 ${Math.round(0.4 * 30)}/30 计。`;
  if (hasWatchFusion) {
    const watchCovered = clamp(Number(fusion.watchCovered) || 0);
    const sessionCovered = clamp(Number(fusion.sessionCovered) || 0);
    if (fusion.mode === 'watch') {
      timingEvidence = sessionCovered;
      timingNote = `手表覆盖了本次录音的 ${Math.round(sessionCovered * 100)}%（录音覆盖手表的 ${Math.round(watchCovered * 100)}%），整晚时长与分期采用手表。`;
    } else {
      timingEvidence = 0.65 * sessionCovered;
      timingNote = `手表与录音只重合 ${fusion.overlapMin ?? '--'} 分钟，仅重合段采用手表，时序可信度相应降低。`;
    }
    timingSource = report.watch.source === 'demo_watch' ? 'demo_watch' : 'watch+audio';
  }
  timingEvidence = clamp(timingEvidence);
  if (!(Number(metrics.tstMin) > 0)) {
    timingEvidence = Math.min(timingEvidence, 0.15);
    timingNote = '没有检测到稳定的睡眠片段；时序依据很弱，这次不应把高低等级当作睡眠质量结论。';
  }
  const timingPoints = CONFIDENCE_WEIGHTS.timing * timingEvidence;

  const raw = dataPoints + signalPoints + recognizerPoints + timingPoints;
  const score = clamp(Math.round(raw), 0, 100);
  const level = confidenceLevel(score);

  const factors = [
    {
      key: 'data', name: '数据完整度', weight: CONFIDENCE_WEIGHTS.data, score: round1(dataPoints),
      detail: `覆盖率 ${Math.round(coverage * 100)}%，时长充足度 ${Math.round(durationAdequacy * 100)}%（5 小时封顶）。`
    },
    {
      key: 'signal', name: '信号质量', weight: CONFIDENCE_WEIGHTS.signal, score: round1(signalPoints),
      detail: flags.length ? `标记：${flags.join('、')}；对应因子按权重扣分。` : '没有削波、持续过小声或环境过吵的标记。'
    },
    {
      key: 'recognition', name: '声音识别证据', weight: CONFIDENCE_WEIGHTS.recognition, score: round1(recognizerPoints),
      detail: recognizerMode === 'personal-model'
        ? `个人模型样本外 macro-F1 ${round2(cvMacroF1)}，实际改写 ${Math.round(modelShare * 100)}% 的录音秒；其余按规则基线 ${RULE_RECOGNIZER_RELIABILITY} 计。`
        : `未启用个人模型，按规则基线 ${RULE_RECOGNIZER_RELIABILITY} 计；它不是准确率，只表示“未经个人数据验证”。`
    },
    {
      key: 'timing', name: '时序依据', weight: CONFIDENCE_WEIGHTS.timing, score: round1(timingPoints),
      detail: timingNote
    }
  ];

  const summary = `${confidenceLevelName(level)} · ${score}/100。数据 ${round1(dataPoints)}/${CONFIDENCE_WEIGHTS.data}，信号 ${round1(signalPoints)}/${CONFIDENCE_WEIGHTS.signal}，识别 ${round1(recognizerPoints)}/${CONFIDENCE_WEIGHTS.recognition}，时序 ${round1(timingPoints)}/${CONFIDENCE_WEIGHTS.timing}。`;

  return {
    version: 1,
    score,
    level,
    levelName: confidenceLevelName(level),
    factors,
    summary,
    recognizer: {
      mode: recognizerMode,
      name: recognizerName,
      reliability: round2(recognizerEvidence),
      base: RULE_RECOGNIZER_RELIABILITY,
      cvMacroF1: modelDataOk ? round2(cvMacroF1) : null,
      cvAccuracy: modelDataOk ? round2(Number(model?.training?.cvAccuracy) || 0) : null,
      cvFolds: modelDataOk ? (model?.training?.cvFolds ?? null) : null,
      modelShare: round2(modelShare),
      note: 'softmax 概率未经外部校准；样本外分数只针对已标注样本。'
    },
    timing: { source: timingSource, evidence: round2(timingEvidence), note: timingNote },
    disclaimer: '这是证据质量分，不是患病概率，也不代表临床准确性。'
  };
}

/** 把置信度写回报告（旧报告/演示报告也走同一条路径）。就地修改并返回 report。 */
export function applyConfidence(report, options = {}) {
  if (!report) return report;
  const details = evaluateConfidence(report, options);
  report.quality = {
    ...(report.quality || {}),
    confidence: details.level,
    confidenceDetails: details,
    confidenceScore: details.score
  };
  report.metrics = { ...(report.metrics || {}), confidence: details.level };
  return report;
}
