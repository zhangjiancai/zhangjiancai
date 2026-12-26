/* report-image.js — 把报告画成一张可直接发微信的 PNG（浏览器 Canvas，本地生成）。
 * 布局与文案口径在 buildReportCardModel 里，Node 可测试；真正画图仅在浏览器调用。
 */
import { LABELS, formatClock } from './analysis.js';
import { WATCH_STAGES } from './fusion.js';
import { evaluateConfidence } from './confidence.js';
import {
  getDisturbances, getNoiseStats, buildNoiseBins,
  pct, hm, periodText, minutesText, dateLabel
} from './report-summary.js';

const W = 1080, PAD = 72, INNER = W - PAD * 2;
const NOISE_CHART_H = 300;
const C = {
  bg: '#0d0f11', card: '#15181b', card2: '#1a1e22', line: '#2a2e33',
  text: '#ece9e2', muted: '#9a9da3', faint: '#72767c', accent: '#d8c8a8',
  good: '#8fb5a1', warn: '#d0ae77', bad: '#c99494', track: '#25292e'
};

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif';

function pickColors() {
  return {
    sound: Object.fromEntries(Object.entries(LABELS).map(([k, v]) => [k, v.color])),
    watch: Object.fromEntries(Object.entries(WATCH_STAGES).map(([k, v]) => [k, v.color]))
  };
}

export function buildReportCardModel(report) {
  const m = report.metrics || {};
  const d = getDisturbances(report);
  const conf = report.quality?.confidenceDetails || evaluateConfidence(report);
  const hasWatch = !!report.watch && Array.isArray(report.watchTimeline) && report.watchTimeline.length > 0;
  const score = report.score?.total;
  const stats = [
    { label: hasWatch ? '手表睡眠' : '估算睡眠', value: m.tstMin > 0 ? formatClock(m.tstMin * 60) : '--' },
    { label: '睡眠效率', value: pct(m.sleepEfficiency) },
    { label: hasWatch ? '手表夜醒' : '持续夜醒', value: String(m.awakenings ?? '--') },
    { label: '打鼾占比', value: pct(m.snoreRatio) },
    { label: '异响次数', value: String(d.noise.count ?? 0) }
  ];
  const snoreDetail = d.snore.present
    ? `约 ${minutesText(d.snore.totalSec)}，占睡眠 ${pct(m.snoreRatio)}`
    : '未发现持续打鼾（≥1 分钟）';
  const snorePeriods = d.snore.periods.length ? `时段：${periodText(report, d.snore.periods, 3)}` : '时段：—';
  const noiseDetail = d.noise.present
    ? `${d.noise.count} 次，约 ${minutesText(d.noise.totalSec)}${d.noise.frequent ? '；达到频繁口径' : '；未达频繁口径'}`
    : '未发现明显异响';
  const noisePeriods = d.noise.periods.length ? `时段：${periodText(report, d.noise.periods, 3)}` : '时段：—';
  const noiseTrend = buildNoiseBins(report);
  const noiseTrendStats = getNoiseStats(report);
  const height = (hasWatch ? 1880 : 1780) + NOISE_CHART_H + 24;
  return {
    width: W, height, hasWatch, demo: !!report.isDemo,
    brand: '眠声 · 睡眠报告',
    title: `${dateLabel(report.startedAt)}的睡眠总结`,
    subtitle: `${hm(report.startedAt)}–${hm(report.endedAt)} · 卧床 ${formatClock(report.durationSec || 0)} · ${hasWatch ? '手表 + 声音' : '仅声音估算'}`,
    score: Number.isFinite(score) ? String(score) : '--',
    grade: report.score?.grade || '记录太短',
    summary: report.score?.summary || '这一晚已完成记录。',
    stats,
    snore: { label: '打鼾', value: d.snore.present ? '有' : '未发现', detail: snoreDetail, periods: snorePeriods },
    noise: { label: '异常声响', value: d.noise.frequent ? '频繁' : d.noise.present ? '偶有' : '无', detail: noiseDetail, periods: noisePeriods },
    noiseTrend: { ...noiseTrend, stats: noiseTrendStats },
    confidence: conf,
    sourceText: hasWatch
      ? `时序：${report.watch?.source === 'demo_watch' ? '示例手表记录' : 'Mi Fitness 手表'}（与录音重合 ${report.fusion?.overlapMin ?? '--'} 分钟）　事件：麦克风 · ${conf.recognizer.name}`
      : `时序：仅声音估算　事件：麦克风 · ${conf.recognizer.name}`,
    footer: '手表负责分期，麦克风负责声音事件。置信度为证据质量分，不是临床准确率或患病概率；非医疗设备。'
  };
}

function font(size, weight = 400) { return `${weight} ${size}px ${FONT}`; }

function rr(ctx, x, y, w, h, r, fill, stroke) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, rad);
  else {
    ctx.moveTo(x + rad, y); ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad); ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad); ctx.closePath();
  }
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); }
}

function txt(ctx, s, x, y, { size = 24, color = C.text, weight = 400, align = 'left' } = {}) {
  ctx.font = font(size, weight); ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic';
  ctx.fillText(String(s ?? ''), x, y);
}

function wrap(ctx, s, x, y, maxWidth, { size = 24, color = C.muted, weight = 400, lineHeight = 36, maxLines = 2 } = {}) {
  ctx.font = font(size, weight); ctx.textAlign = 'left';
  const chars = Array.from(String(s ?? ''));
  const lines = []; let line = '';
  for (const ch of chars) {
    if (ctx.measureText(line + ch).width > maxWidth && line) { lines.push(line); line = ch; if (lines.length >= maxLines) break; }
    else line += ch;
  }
  if (lines.length < maxLines && line) lines.push(line);
  else if (lines.length >= maxLines && line && ctx.measureText(lines[maxLines - 1] + line).width <= maxWidth) lines[maxLines - 1] += line;
  ctx.fillStyle = color; ctx.font = font(size, weight);
  lines.forEach((l, i) => ctx.fillText(l, x, y + i * lineHeight));
  return y + lines.length * lineHeight;
}

function drawBar(ctx, x, y, w, h, parts, colors, duration) {
  rr(ctx, x, y, w, h, Math.min(12, h / 2), C.track);
  ctx.save(); rr(ctx, x, y, w, h, Math.min(12, h / 2)); ctx.clip();
  for (const p of parts || []) {
    const a = Math.max(0, Math.min(duration, p.start)), b = Math.max(a, Math.min(duration, p.end));
    if (b <= a) continue;
    ctx.fillStyle = colors[p.label || p.stage] || C.faint;
    const left = x + (a / duration) * w;
    const width = Math.max(1, ((b - a) / duration) * w);
    ctx.fillRect(left, y, width, h);
  }
  ctx.restore();
}

function legend(ctx, x, y, items, colors, size = 19) {
  let cx = x;
  for (const [key, name] of items) {
    if (cx + 150 > x + INNER - 56) break;
    rr(ctx, cx, y - 9, 8, 8, 2, colors[key] || C.faint);
    txt(ctx, name, cx + 16, y, { size, color: C.muted });
    ctx.font = font(size); cx += 16 + ctx.measureText(name).width + 26;
  }
}

/**
 * @param {object} report 分析后的报告
 * @param {{createCanvas?:()=>any}} env 测试可注入画布工厂；默认浏览器 document.createElement
 */
export function drawReportCard(report, { createCanvas } = {}) {
  const model = buildReportCardModel(report);
  const canvas = createCanvas ? createCanvas(model.width, model.height) : document.createElement('canvas');
  canvas.width = model.width; canvas.height = model.height;
  const ctx = canvas.getContext('2d');
  const colors = pickColors();
  const duration = Math.max(1, report.durationSec || 1);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, model.width, model.height);
  ctx.textBaseline = 'alphabetic';

  // 顶部
  txt(ctx, '眠声', PAD, 84, { size: 27, color: C.text, weight: 600 });
  txt(ctx, 'MIANSHENG  /  SLEEP REPORT', PAD + 80, 83, { size: 17, color: C.faint });
  if (model.demo) {
    ctx.font = font(19, 500); const bw = ctx.measureText('示例 · 非真实记录').width + 36;
    rr(ctx, W - PAD - bw, 56, bw, 42, 21, null, C.accent);
    txt(ctx, '示例 · 非真实记录', W - PAD - bw / 2, 84, { size: 19, color: C.accent, align: 'center' });
  } else {
    txt(ctx, '本地生成 · 不上传录音', W - PAD, 83, { size: 19, color: C.faint, align: 'right' });
  }
  txt(ctx, model.title, PAD, 166, { size: 50, weight: 600 });
  txt(ctx, model.subtitle, PAD, 214, { size: 24, color: C.muted });

  // 总分 / 结论
  let y = 252;
  rr(ctx, PAD, y, INNER, 216, 26, C.card, C.line);
  txt(ctx, model.score, PAD + 38, y + 118, { size: 88, color: C.accent, weight: 500 });
  ctx.font = font(88, 500); const sw = ctx.measureText(model.score).width;
  txt(ctx, '/ 100', PAD + 44 + sw, y + 116, { size: 23, color: C.faint });
  txt(ctx, model.grade, PAD + 42, y + 166, { size: 25, color: C.text });
  txt(ctx, '睡眠参考分', PAD + 42, y + 42, { size: 19, color: C.faint });
  rr(ctx, PAD + 278, y + 34, 1, 148, 0.5, C.line);
  wrap(ctx, model.summary, PAD + 316, y + 72, INNER - 350, { size: 29, color: C.text, weight: 500, lineHeight: 44, maxLines: 3 });
  txt(ctx, '分数仅用于和自己的趋势比较', PAD + 316, y + 176, { size: 19, color: C.faint });
  y += 216 + 24;

  // 五个指标
  const gap = 12, tw = (INNER - gap * 4) / 5;
  model.stats.forEach((s, i) => {
    const x = PAD + i * (tw + gap);
    rr(ctx, x, y, tw, 136, 20, C.card);
    txt(ctx, s.value, x + tw / 2, y + 67, { size: s.value.length > 6 ? 27 : 33, color: C.text, weight: 500, align: 'center' });
    txt(ctx, s.label, x + tw / 2, y + 108, { size: 19, color: C.faint, align: 'center' });
  });
  y += 136 + 24;

  // 状态时间线
  const timelineH = model.hasWatch ? 382 : 284;
  rr(ctx, PAD, y, INNER, timelineH, 26, C.card);
  txt(ctx, '整夜状态', PAD + 32, y + 50, { size: 27, weight: 500 });
  txt(ctx, model.hasWatch ? '手表分期 × 声音事件' : '声音事件（无手表分期）', W - PAD - 32, y + 49, { size: 19, color: C.faint, align: 'right' });
  const bx = PAD + 32, bw = INNER - 64;
  let ty = y + 92;
  if (model.hasWatch) {
    txt(ctx, '手表分期', bx, ty, { size: 19, color: C.muted });
    ty += 16;
    drawBar(ctx, bx, ty, bw, 30, report.watchTimeline || [], colors.watch, duration);
    ty += 58;
    legend(ctx, bx, ty, [['deep', '深睡'], ['light', '浅睡'], ['rem', 'REM'], ['awake', '清醒']], colors.watch);
    ty += 38;
    txt(ctx, '声音事件', bx, ty, { size: 19, color: C.muted });
    ty += 16;
    drawBar(ctx, bx, ty, bw, 42, report.segments || [], colors.sound, duration);
    ty += 72;
    legend(ctx, bx, ty, [['quiet', '安静'], ['snore', '打鼾'], ['movement', '体动'], ['noise', '环境'], ['voice', '人声']], colors.sound);
    ty += 38;
  } else {
    txt(ctx, '声音事件', bx, ty, { size: 19, color: C.muted });
    ty += 16;
    drawBar(ctx, bx, ty, bw, 46, report.segments || [], colors.sound, duration);
    ty += 76;
    legend(ctx, bx, ty, [['quiet', '安静'], ['snore', '打鼾'], ['movement', '体动'], ['noise', '环境'], ['voice', '人声']], colors.sound);
    ty += 40;
  }
  [0, 0.25, 0.5, 0.75, 1].forEach((p, i) => {
    txt(ctx, hm(report.startedAt + duration * p * 1000), i === 0 ? bx : i === 4 ? bx + bw : bx + bw * p, ty, {
      size: 18, color: C.faint, align: i === 0 ? 'left' : i === 4 ? 'right' : 'center'
    });
  });
  y += timelineH + 24;

  // 分贝时间分布
  const trend = model.noiseTrend || { bins: [], stats: {} };
  rr(ctx, PAD, y, INNER, NOISE_CHART_H, 26, C.card);
  txt(ctx, '分贝时间分布', PAD + 32, y + 50, { size: 27, weight: 500 });
  const trendStats = trend.stats || {};
  txt(ctx,
    trendStats.avg !== null && trendStats.avg !== undefined
      ? `估算平均 ${trendStats.avg} · 峰值 ${trendStats.max ?? '--'} dB(A)`
      : '无可用声压数据',
    W - PAD - 32, y + 49, { size: 19, color: C.faint, align: 'right' });
  const plotLeft = bx + 44, plotW = bw - 44;
  const plotTop = y + 82, plotH = 138, plotBottom = plotTop + plotH;
  if ((trend.bins || []).length >= 2) {
    const yMin = 20, yMax = 80;
    const yOf = (v) => plotTop + (1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * plotH;
    const xOf = (t) => plotLeft + (Math.max(0, Math.min(duration, t)) / duration) * plotW;
    ctx.save();
    ctx.setLineDash([5, 6]);
    ctx.strokeStyle = 'rgba(255,255,255,.09)';
    ctx.lineWidth = 1.2;
    for (const v of [30, 45, 60]) {
      const gy = yOf(v);
      ctx.beginPath(); ctx.moveTo(plotLeft, gy); ctx.lineTo(plotLeft + plotW, gy); ctx.stroke();
      txt(ctx, String(v), plotLeft - 10, gy + 6, { size: 18, color: C.faint, align: 'right' });
    }
    ctx.restore();
    const pts = trend.bins.map((b) => ({ x: xOf(b.t), y: yOf(b.v) }));
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.lineTo(pts[pts.length - 1].x, plotBottom);
    ctx.lineTo(pts[0].x, plotBottom);
    ctx.closePath();
    ctx.fillStyle = 'rgba(127,160,149,.16)';
    ctx.fill();
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = '#8aafa1';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.beginPath();
    ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
    ctx.fillStyle = C.accent;
    ctx.fill();
    [0, 0.25, 0.5, 0.75, 1].forEach((p, i) => {
      txt(ctx, hm(report.startedAt + duration * p * 1000), plotLeft + plotW * p, plotBottom + 28, {
        size: 18, color: C.faint, align: i === 0 ? 'left' : i === 4 ? 'right' : 'center'
      });
    });
  } else {
    txt(ctx, '这一晚没有足够的声压数据。', bx, y + 166, { size: 22, color: C.muted });
  }
  txt(ctx, '虚线为 30 / 45 / 60 dB(A) 参考；手机麦克风未校准，看趋势比看绝对值可靠。', bx, y + 281, { size: 17, color: C.faint });
  y += NOISE_CHART_H + 24;

  // 打鼾 / 异常声响
  const eventsH = 400;
  rr(ctx, PAD, y, INNER, eventsH, 26, C.card);
  txt(ctx, '打鼾与异常声响', PAD + 32, y + 50, { size: 27, weight: 500 });
  txt(ctx, '仅统计入睡后至最终醒来前的记录', W - PAD - 32, y + 49, { size: 19, color: C.faint, align: 'right' });
  const drawEvent = (item, top, accent) => {
    rr(ctx, PAD + 32, top + 30, 8, 8, 4, accent);
    txt(ctx, item.label, PAD + 54, top + 43, { size: 23, color: C.muted });
    txt(ctx, item.value, PAD + 54, top + 88, { size: 34, weight: 500, color: C.text });
    ctx.font = font(34, 500); const vw = ctx.measureText(item.value).width;
    txt(ctx, item.detail, PAD + 54 + vw + 24, top + 84, { size: 23, color: C.muted });
    txt(ctx, item.periods, PAD + 54, top + 125, { size: 21, color: C.faint });
  };
  drawEvent(model.snore, y + 70, colors.sound.snore);
  rr(ctx, PAD + 32, y + 224, bw, 1, 0.5, C.line);
  drawEvent(model.noise, y + 230, colors.sound.noise);
  y += eventsH + 24;

  // 可信度
  const confH = 354;
  rr(ctx, PAD, y, INNER, confH, 26, C.card);
  txt(ctx, '可信度', PAD + 32, y + 50, { size: 27, weight: 500 });
  txt(ctx, `${model.confidence.levelName} · ${model.confidence.score}/100`, W - PAD - 32, y + 52, { size: 31, color: C.accent, weight: 500, align: 'right' });
  const fgap = 16, fw = (bw - fgap) / 2;
  model.confidence.factors.forEach((f, i) => {
    const fx = bx + (i % 2) * (fw + fgap), fy = y + 88 + Math.floor(i / 2) * 74;
    txt(ctx, f.name, fx, fy + 22, { size: 21, color: C.muted });
    txt(ctx, `${f.score}/${f.weight}`, fx + fw, fy + 22, { size: 20, color: C.text, align: 'right' });
    rr(ctx, fx, fy + 34, fw, 7, 3.5, C.track);
    rr(ctx, fx, fy + 34, Math.max(7, fw * Math.max(0, Math.min(1, f.score / f.weight))), 7, 3.5, i === 0 ? C.good : i === 1 ? C.accent : i === 2 ? C.warn : C.good);
  });
  txt(ctx, model.sourceText, bx, y + 257, { size: 19, color: C.muted });
  txt(ctx, model.footer, bx, y + 292, { size: 18, color: C.faint });
  txt(ctx, `生成于 ${new Date().toLocaleString('zh-CN', { hour12: false })}`, W - PAD - 32, y + confH - 26, { size: 17, color: C.faint, align: 'right' });
  return canvas;
}

export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('报告图片生成失败')), 'image/png');
  });
}

export async function renderReportPng(report) {
  const canvas = drawReportCard(report);
  const blob = await canvasToPngBlob(canvas);
  return { blob, width: canvas.width, height: canvas.height };
}
