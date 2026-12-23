/* charts.js — 纯 SVG 图表（无 canvas 依赖，缩放不糊）。 */
import { LABELS } from './analysis.js';
import { WATCH_STAGES } from './fusion.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmtTime(ts, withDate = false) {
  if (!ts) return '--:--';
  const d = new Date(ts);
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (!withDate) return time;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

export function scoreRing(score) {
  const value = Number.isFinite(score) ? Math.max(0, Math.min(100, score)) : 0;
  const r = 92;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - value / 100);
  return `
  <div class="score-ring" role="img" aria-label="睡眠参考分 ${score ?? '--'} 分">
    <svg viewBox="0 0 218 218">
      <defs>
        <linearGradient id="scoreGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#6fd6c3"/><stop offset=".52" stop-color="#e8c47a"/><stop offset="1" stop-color="#f4dda6"/>
        </linearGradient>
      </defs>
      <circle class="track" cx="109" cy="109" r="${r}"/>
      <circle class="value-arc" cx="109" cy="109" r="${r}"
        stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${c.toFixed(2)}"
        data-dash="${offset.toFixed(2)}"/>
    </svg>
    <div class="score-ring-center">
      <b>${Number.isFinite(score) ? score : '--'}</b>
      <span>睡眠参考分</span>
    </div>
  </div>`;
}

export function timeline(segments, startedAt, durationSec) {
  if (!segments?.length) return '<div class="timeline-track"></div>';
  const total = Math.max(1, durationSec);
  const parts = segments.map((s) => {
    const width = Math.max(0.15, ((s.end - s.start) / total) * 100);
    const meta = LABELS[s.label] || LABELS.quiet;
    const from = fmtTime(startedAt + s.start * 1000);
    const to = fmtTime(startedAt + Math.min(total, s.end) * 1000);
    return `<i class="timeline-seg" style="flex:0 0 ${width.toFixed(3)}%;background:${meta.color};opacity:${s.label === 'missing' ? 0.35 : 0.88}" title="${from}–${to} ${meta.name}"></i>`;
  }).join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((p) => fmtTime(startedAt + total * p * 1000));
  return `
    <div class="timeline-track">${parts}</div>
    <div class="timeline-axis">${ticks.map((t) => `<span>${t}</span>`).join('')}</div>`;
}

export function watchTimeline(segments, startedAt, durationSec) {
  if (!segments?.length) return '';
  const total = Math.max(1, durationSec);
  const parts = segments.map((s) => {
    const meta = WATCH_STAGES[s.stage] || WATCH_STAGES.unknown;
    const width = Math.max(0.12, ((s.end - s.start) / total) * 100);
    const from = fmtTime(startedAt + s.start * 1000);
    const to = fmtTime(startedAt + Math.min(total, s.end) * 1000);
    return `<i class="watch-seg" style="flex:0 0 ${width.toFixed(3)}%;background:${meta.color}" title="${from}–${to} ${meta.name}"></i>`;
  }).join('');
  return `<div class="watch-track">${parts}</div>`;
}

export function compositionBar(composition) {
  const keys = ['quiet', 'snore', 'movement', 'noise', 'voice'];
  const total = keys.reduce((a, k) => a + (composition[k] || 0), 0) || 1;
  const segs = keys.filter((k) => composition[k] > 0).map((k) => {
    const pct = composition[k] / total * 100;
    return `<i class="comp-seg" style="flex:0 0 ${Math.max(0.6, pct).toFixed(2)}%;background:${LABELS[k].color}" title="${LABELS[k].name} ${pct.toFixed(1)}%"></i>`;
  }).join('');
  const legend = keys.map((k) => `<span><i style="display:inline-block;width:6px;height:6px;border-radius:2px;background:${LABELS[k].color};margin-right:5px"></i>${LABELS[k].short}<b>${Math.round((composition[k] || 0) / total * 100)}%</b></span>`).join('');
  return `<div class="comp-bar">${segs}</div><div class="comp-legend">${legend}</div>`;
}

export function noiseChart(slots, startedAt, durationSec) {
  const valid = (slots || []).filter((s) => Number.isFinite(s.dba) && !s.missing);
  if (valid.length < 4) return '<div class="empty" style="padding:30px 0"><p class="muted tiny">这一晚没有足够的声压数据。</p></div>';
  const W = 760, H = 158, left = 34, right = 10, top = 14, bottom = 26;
  const yMin = 20, yMax = 80;
  const binSec = Math.max(60, Math.ceil(durationSec / 120 / 60) * 60);
  const bins = [];
  for (let t = 0; t < durationSec; t += binSec) {
    const vals = valid.filter((s) => s.t >= t && s.t < t + binSec).map((s) => s.dba);
    if (vals.length) bins.push({ t, v: vals.reduce((a, b) => a + b, 0) / vals.length });
  }
  if (bins.length < 2) return '';
  const x = (t) => left + (t / durationSec) * (W - left - right);
  const y = (v) => top + (1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * (H - top - bottom);
  const line = bins.map((b, i) => `${i ? 'L' : 'M'}${x(b.t).toFixed(1)},${y(b.v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(bins[bins.length - 1].t).toFixed(1)},${H - bottom} L${x(bins[0].t).toFixed(1)},${H - bottom} Z`;
  const grid = [30, 45, 60].map((v) => `
    <line x1="${left}" y1="${y(v)}" x2="${W - right}" y2="${y(v)}" stroke="rgba(255,255,255,.07)" stroke-dasharray="3 5"/>
    <text x="${left - 7}" y="${y(v) + 4}" text-anchor="end" fill="#8c8c89" font-size="20">${v}</text>`).join('');
  const ticks = [0, .33, .66, 1].map((p) => {
    const t = durationSec * p;
    return `<text x="${x(t)}" y="${H - 6}" text-anchor="${p === 0 ? 'start' : p === 1 ? 'end' : 'middle'}" fill="#8c8c89" font-size="20">${fmtTime(startedAt + t * 1000)}</text>`;
  }).join('');
  return `
  <div class="chart-wrap">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="整夜声压变化">
      <defs>
        <linearGradient id="noiseFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#7fa095" stop-opacity=".22"/><stop offset="1" stop-color="#7fa095" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${grid}
      <path d="${area}" fill="url(#noiseFill)"/>
      <path d="${line}" fill="none" stroke="#8aafa1" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(bins[bins.length - 1].t).toFixed(1)}" cy="${y(bins[bins.length - 1].v).toFixed(1)}" r="3" fill="#d6c6a8"/>
      ${ticks}
    </svg>
  </div>
  <div class="chart-caption">整夜估算声压（dB(A)），虚线为 30 / 45 / 60 参考线。手机麦克风未经声级计校准，数值看趋势比看绝对值更可靠。</div>`;
}

export function historyChart(sessions) {
  const list = (sessions || []).filter((s) => Number.isFinite(s.score?.total)).slice(0, 14).reverse();
  if (!list.length) return '';
  const W = 720, H = 190, left = 30, right = 16, top = 18, bottom = 30;
  const x = (i) => left + (list.length === 1 ? (W - left - right) / 2 : (i / (list.length - 1)) * (W - left - right));
  const y = (v) => top + (1 - (v - 40) / 60) * (H - top - bottom);
  const pts = list.map((s, i) => ({ x: x(i), y: y(s.score.total), s }));
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L${pts[pts.length - 1].x.toFixed(1)},${H - bottom} L${pts[0].x.toFixed(1)},${H - bottom} Z`;
  const grid = [40, 60, 80, 100].map((v) => `
    <line x1="${left}" y1="${y(v)}" x2="${W - right}" y2="${y(v)}" stroke="rgba(255,255,255,.055)" stroke-dasharray="3 5"/>
    <text x="${left - 7}" y="${y(v) + 3}" text-anchor="end" fill="#8c8c89" font-size="20">${v}</text>`).join('');
  const labels = pts.map((p, i) => {
    if (list.length > 7 && i % 2 === 0 && i !== list.length - 1) return '';
    const d = new Date(p.s.startedAt);
    const anchor = i === 0 ? 'start' : i === list.length - 1 ? 'end' : 'middle';
    return `<text x="${p.x}" y="${H - 8}" text-anchor="${anchor}" fill="#8c8c89" font-size="20">${d.getMonth() + 1}/${d.getDate()}</text>`;
  }).join('');
  const dots = pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="3.2" fill="#d6c6a8" stroke="#131518" stroke-width="2"/>`).join('');
  return `
  <div class="chart-wrap">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近期睡眠分数趋势">
      <defs><linearGradient id="histFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d6c6a8" stop-opacity=".18"/><stop offset="1" stop-color="#d6c6a8" stop-opacity="0"/></linearGradient></defs>
      ${grid}
      <path d="${area}" fill="url(#histFill)"/>
      <path d="${line}" fill="none" stroke="#d6c6a8" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>
      ${dots}${labels}
    </svg>
  </div>`;
}

export function breathSpark(slots) {
  const vals = (slots || []).filter((s) => s.breathBpm).map((s) => s.breathBpm);
  const bars = [];
  const n = 30;
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i / n * vals.length);
    const to = Math.max(from + 1, Math.floor((i + 1) / n * vals.length));
    const chunk = vals.slice(from, to);
    const avg = chunk.length ? chunk.reduce((a, b) => a + b, 0) / chunk.length : 15;
    const h = 10 + Math.min(34, Math.abs(avg - 12) * 4 + 8);
    bars.push(`<i style="height:${h.toFixed(0)}%"></i>`);
  }
  return `<div class="mini-bars" aria-hidden="true">${bars.join('')}</div>`;
}

export function qualityLabel(q) {
  if (!q) return '未知';
  if (q.confidence === 'high') return '数据完整';
  if (q.confidence === 'medium') return '参考性中等';
  return '参考性较低';
}

export { esc };
