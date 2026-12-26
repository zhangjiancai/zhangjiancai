/* morning-report.js — 每日早间报告：纯函数，供 Node 定时任务与单测共用。
 *
 * 数据来自本机已接入的 Mi Fitness 手表睡眠记录与米家卧室环境读数。
 * 没有当晚的浏览器声音录音时，报告必须明确写出“不含打鼾/异响分析”，
 * 不伪造声音相关指标，也不把消费级手表分期说成医疗诊断。
 */

const pad2 = (n) => String(n).padStart(2, '0');

export const STAGES = [
  { key: 'deep', name: '深睡', color: '#7085b3' },
  { key: 'light', name: '浅睡', color: '#6e9c95' },
  { key: 'rem', name: 'REM', color: '#a58daf' },
  { key: 'awake', name: '清醒', color: '#b57d83' }
];

const STAGE_BY_STATE = { 2: 'deep', 3: 'light', 4: 'rem', 5: 'awake' };

export function localDayKey(ms) {
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatClock(ms) {
  const d = new Date(Number(ms));
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function dateLabel(ms) {
  const d = new Date(Number(ms));
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function minutesText(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h}小时${r ? `${r}分` : ''}`;
}

/**
 * 从手表记录里挑出“昨晚/今晨的主睡眠”。
 * - 只看起床时间落在今天（本地日）的记录；
 * - 时长低于 minDurationMin 的（例如午睡）不当作整夜报告；
 * - 有多条主睡眠时取时长最长、其次起床最晚的一条；
 * - 起床时间不能在 now 之后。
 */
export function selectMainSleepRecord(records, nowMs = Date.now(), { minDurationMin = 60 } = {}) {
  const now = Number(nowMs);
  const today = localDayKey(now);
  const tooOldMs = now - 36 * 3600 * 1000;
  const candidates = (Array.isArray(records) ? records : []).filter((r) => {
    if (!r) return false;
    const bed = Number(r.bedtime) * 1000;
    const wake = Number(r.wakeUp) * 1000;
    if (!Number.isFinite(bed) || !Number.isFinite(wake) || wake <= bed) return false;
    if (Number(r.durationMin) < minDurationMin) return false;
    if (wake > now + 5 * 60 * 1000) return false;
    if (bed < tooOldMs) return false;
    return localDayKey(wake) === today;
  });
  candidates.sort((a, b) => (Number(b.durationMin) - Number(a.durationMin)) || (Number(b.wakeUp) - Number(a.wakeUp)));
  return candidates[0] || null;
}

/** 规范化手表分期时间线（秒级，相对 bedtime 的偏移留给绘制阶段计算）。 */
export function normalizeWatchSegments(record) {
  const bed = Number(record?.bedtime) || 0;
  const wake = Number(record?.wakeUp) || 0;
  if (!bed || wake <= bed) return [];
  const out = [];
  for (const s of Array.isArray(record.segments) ? record.segments : []) {
    const a = Number(s?.start), b = Number(s?.end);
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
    const stage = s.stage && STAGES.some((x) => x.key === s.stage) ? s.stage : STAGE_BY_STATE[Number(s.state)] || 'unknown';
    out.push({
      start: Math.max(bed, a),
      end: Math.min(wake, b),
      stage
    });
  }
  return out.filter((s) => s.end > s.start).sort((x, y) => x.start - y.start);
}

function pickEnv(env) {
  if (!env || env.ok === false) return null;
  const sensor = env.sensor || null;
  const light = env.light || null;
  if (!sensor && !light) return null;
  return {
    room: sensor?.room || light?.room || '',
    temperatureC: Number.isFinite(Number(sensor?.temperatureC)) ? Number(sensor.temperatureC) : null,
    humidity: Number.isFinite(Number(sensor?.humidity)) ? Number(sensor.humidity) : null,
    lux: Number.isFinite(Number(light?.lux)) ? Number(light.lux) : null,
    fetchedAt: Number(env.fetchedAt) || Date.now()
  };
}

/** 由一条手表记录（可选环境读数）生成报告模型。 */
export function buildMorningReport(record, { env = null, nowMs = Date.now() } = {}) {
  if (!record) throw new Error('缺少手表睡眠记录');
  const bedMs = Number(record.bedtime) * 1000;
  const wakeMs = Number(record.wakeUp) * 1000;
  const sleepMin = Math.max(0, Math.round(Number(record.durationMin) || 0));
  const rawStages = record.stages || {};
  const stageMinutes = {
    deep: Math.max(0, Math.round(Number(rawStages.deep) || 0)),
    light: Math.max(0, Math.round(Number(rawStages.light) || 0)),
    rem: Math.max(0, Math.round(Number(rawStages.rem) || 0)),
    awake: Math.max(0, Math.round(Number(rawStages.awake) || 0))
  };
  const stageTotal = stageMinutes.deep + stageMinutes.light + stageMinutes.rem;
  const stages = STAGES.map((st) => ({
    ...st,
    minutes: stageMinutes[st.key],
    pct: st.key === 'awake'
      ? null
      : (stageTotal > 0 ? Math.round((stageMinutes[st.key] / stageTotal) * 100) : null)
  }));
  const segments = normalizeWatchSegments(record);
  const heart = {
    avg: Number(record.avgHr) || null,
    min: Number(record.minHr) || null,
    max: Number(record.maxHr) || null
  };
  const spo2 = {
    avg: Number(record.avgSpo2) || null,
    min: Number(record.minSpo2) || null
  };
  const model = {
    day: localDayKey(wakeMs),
    title: `${dateLabel(wakeMs)}的睡眠总结`,
    startedAt: bedMs,
    endedAt: wakeMs,
    sleepMin,
    efficiency: Number.isFinite(Number(record.efficiency)) ? Math.round(Number(record.efficiency)) : null,
    latencyMin: Math.max(0, Math.round(Number(record.latencyMin) || 0)),
    awakeCount: Math.max(0, Math.round(Number(record.awakeCount) || 0)),
    awakeMin: stageMinutes.awake,
    stages,
    segments,
    heart,
    spo2,
    avgBreath: Number(record.avgBreath) || null,
    score: Number(record.sleepScore) || null,
    env: pickEnv(env),
    soundRecorded: false,
    generatedAt: Number(nowMs) || Date.now()
  };
  model.badge = '手表睡眠简报 · 无声音记录';
  model.subtitle = `${formatClock(bedMs)}–${formatClock(wakeMs)} · 手表记录 · 睡眠 ${minutesText(sleepMin)}${model.efficiency != null ? ` · 效率 ${model.efficiency}%` : ''}`;
  return model;
}

function envLine(env) {
  if (!env) return '';
  const bits = [];
  if (env.temperatureC != null) bits.push(`${env.temperatureC}°C`);
  if (env.humidity != null) bits.push(`${env.humidity}%`);
  if (env.lux != null) bits.push(`${env.lux} lux`);
  return bits.join(' / ');
}

/** 微信文字摘要（≤ 480 字），与图片口径一致。 */
export function buildMorningSummary(model, { maxChars = 480 } = {}) {
  if (!model) return '';
  const lines = [];
  lines.push(`【眠声 · 睡眠报告】${dateLabel(model.endedAt)}`);
  lines.push(`${formatClock(model.startedAt)}–${formatClock(model.endedAt)} · 睡眠 ${minutesText(model.sleepMin)}${model.efficiency != null ? ` · 效率 ${model.efficiency}%` : ''}`);
  const s = model.stages;
  const stageParts = s.map((x) => `${x.name} ${x.minutes} 分${x.pct != null ? `（${x.pct}%）` : ''}`);
  lines.push(stageParts.join(' · '));
  const detail = [`入睡耗时 ${model.latencyMin} 分钟`, `夜醒 ${model.awakeCount} 次`];
  if (model.heart.avg) {
    const range = model.heart.min && model.heart.max ? `（${model.heart.min}–${model.heart.max}）` : '';
    detail.push(`平均心率 ${model.heart.avg}${range}`);
  }
  if (model.spo2.avg) detail.push(`血氧 ${model.spo2.avg}%`);
  lines.push(detail.join(' · '));
  const env = envLine(model.env);
  if (env) lines.push(`卧室：${env}（当前读数）`);
  lines.push('昨晚没有声音记录，本报告仅由 Mi Fitness 手表睡眠与米家环境生成，不含打鼾/异响分析。非医疗诊断。');
  return lines.join('\n').slice(0, maxChars);
}

export function escapeXml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Segoe UI", sans-serif';

function textEl(s, x, y, { size = 24, fill = '#ece9e2', weight = 400, anchor = 'start', opacity = 1 } = {}) {
  return `<text x="${x}" y="${y}" font-family='${FONT}' font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" opacity="${opacity}">${escapeXml(s)}</text>`;
}

function rectEl(x, y, w, h, r, fill, stroke = 'none') {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`;
}

/** 生成 1080×1400 的 SVG 报告卡片；由 headless Chrome 截成 PNG。 */
export function renderMorningSvg(model) {
  const W = 1080, H = 1400, PAD = 72, INNER = W - PAD * 2;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(rectEl(0, 0, W, H, 0, '#0d0f11'));
  parts.push(textEl('眠声', PAD, 86, { size: 30, weight: 600 }));
  parts.push(textEl('MIANSHENG  /  SLEEP REPORT', PAD + 86, 84, { size: 16, fill: '#72767c' }));
  parts.push(textEl(model.badge, W - PAD, 84, { size: 18, fill: '#d8c8a8', anchor: 'end' }));
  parts.push(textEl(model.title, PAD, 172, { size: 48, weight: 600 }));
  parts.push(textEl(model.subtitle, PAD, 220, { size: 22, fill: '#9a9da3' }));

  // 四个关键指标
  const gap = 12, tw = (INNER - gap * 3) / 4;
  const stats = [
    { label: '睡眠时长', value: minutesText(model.sleepMin) },
    { label: '入睡耗时', value: `${model.latencyMin} 分钟` },
    { label: '夜醒次数（手表）', value: `${model.awakeCount} 次` },
    { label: '平均心率', value: model.heart.avg ? `${model.heart.avg} bpm` : '--' }
  ];
  stats.forEach((st, i) => {
    const x = PAD + i * (tw + gap), y = 252;
    parts.push(rectEl(x, y, tw, 138, 22, '#15181b'));
    parts.push(textEl(st.value, x + tw / 2, y + 68, {
      size: String(st.value).length > 7 ? 29 : 34, weight: 500, anchor: 'middle'
    }));
    parts.push(textEl(st.label, x + tw / 2, y + 108, { size: 18, fill: '#72767c', anchor: 'middle' }));
  });

  // 整夜睡眠分期
  const sy = 416, sh = 342;
  parts.push(rectEl(PAD, sy, INNER, sh, 26, '#15181b'));
  parts.push(textEl('整夜睡眠分期', PAD + 32, sy + 54, { size: 26, weight: 500 }));
  parts.push(textEl(`${formatClock(model.startedAt)}–${formatClock(model.endedAt)}`, W - PAD - 32, sy + 53, { size: 18, fill: '#72767c', anchor: 'end' }));
  const bx = PAD + 32, bw = INNER - 64, barY = sy + 86, barH = 40;
  parts.push(rectEl(bx, barY, bw, barH, 14, '#25292e'));
  const colorOf = Object.fromEntries(STAGES.map((s) => [s.key, s.color]));
  const totalSec = Math.max(1, (model.endedAt - model.startedAt) / 1000);
  const drawable = model.segments.length
    ? model.segments
    : model.stages.filter((s) => s.minutes > 0).map((s) => {
      const sec = s.minutes * 60;
      return { start: model.startedAt / 1000, end: model.startedAt / 1000 + sec, stage: s.key };
    });
  const clipId = 'stageclip';
  parts.push(`<defs><clipPath id="${clipId}"><rect x="${bx}" y="${barY}" width="${bw}" height="${barH}" rx="14"/></clipPath></defs>`);
  parts.push(`<g clip-path="url(#${clipId})">`);
  let cursor = model.startedAt / 1000;
  for (const seg of drawable) {
    const a = Math.max(model.startedAt / 1000, Number(seg.start));
    const b = Math.min(model.endedAt / 1000, Number(seg.end));
    if (b <= a) continue;
    // 手表分段缺失的兜底：从游标开始顺序铺开。
    const leftSec = model.segments.length ? a : cursor;
    const widthSec = model.segments.length ? (b - a) : Math.max(0, Math.min(totalSec - (cursor - model.startedAt / 1000), b - a));
    const x = bx + ((leftSec - model.startedAt / 1000) / totalSec) * bw;
    const w = Math.max(1, (widthSec / totalSec) * bw);
    parts.push(`<rect x="${x.toFixed(2)}" y="${barY}" width="${w.toFixed(2)}" height="${barH}" fill="${colorOf[seg.stage] || '#34373c'}"/>`);
    cursor = leftSec + widthSec;
  }
  parts.push('</g>');
  [0, 0.25, 0.5, 0.75, 1].forEach((p, i) => {
    const ms = model.startedAt + (model.endedAt - model.startedAt) * p;
    const x = i === 0 ? bx : i === 4 ? bx + bw : bx + bw * p;
    parts.push(textEl(formatClock(ms), x, barY + barH + 34, {
      size: 17, fill: '#72767c', anchor: i === 0 ? 'start' : i === 4 ? 'end' : 'middle'
    }));
  });
  const colW = bw / 4;
  model.stages.forEach((st, i) => {
    const cx = bx + i * colW, cy = sy + 216;
    parts.push(`<rect x="${cx}" y="${cy - 11}" width="11" height="11" rx="3" fill="${st.color}"/>`);
    parts.push(textEl(st.name, cx + 20, cy, { size: 19, fill: '#9a9da3' }));
    parts.push(textEl(`${st.minutes} 分`, cx, cy + 54, { size: 34, weight: 500 }));
    parts.push(textEl(st.pct != null ? `占睡眠 ${st.pct}%` : '未计入睡眠时长', cx, cy + 88, { size: 18, fill: '#72767c' }));
  });

  // 心率 / 血氧 / 卧室环境
  const dy = 786, dh = 232;
  parts.push(rectEl(PAD, dy, INNER, dh, 26, '#15181b'));
  parts.push(textEl('心率 · 血氧 · 卧室环境', PAD + 32, dy + 52, { size: 24, weight: 500 }));
  const rows = [];
  if (model.heart.avg) {
    const range = model.heart.min && model.heart.max ? `（${model.heart.min}–${model.heart.max}）` : '';
    rows.push(['心率', `平均 ${model.heart.avg} bpm${range}`]);
  } else {
    rows.push(['心率', '手表记录未提供']);
  }
  rows.push(['血氧', model.spo2.avg ? `平均 ${model.spo2.avg}%${model.spo2.min ? `（最低 ${model.spo2.min}%）` : ''}` : '手表记录未提供']);
  if (model.avgBreath) rows.push(['呼吸', `平均 ${model.avgBreath} 次/分`]);
  const env = envLine(model.env);
  rows.push(['卧室', env ? `${env}（当前读数）` : '没有可用环境读数']);
  rows.slice(0, 4).forEach(([label, value], i) => {
    const y = dy + 96 + i * 34;
    parts.push(textEl(label, PAD + 32, y, { size: 19, fill: '#72767c' }));
    parts.push(textEl(value, PAD + 108, y, { size: 21, fill: '#ece9e2' }));
  });

  // 数据说明
  const ny = 1044, nh = 198;
  parts.push(rectEl(PAD, ny, INNER, nh, 26, '#15181b', '#2a2e33'));
  parts.push(textEl('数据说明', PAD + 32, ny + 48, { size: 22, weight: 500, fill: '#d8c8a8' }));
  const notes = [
    '昨晚没有在眠声页面进行声音录音，本报告不含打鼾、异响与声压分析。',
    '来源：Mi Fitness 手表睡眠记录 + 米家卧室环境读数（当前）。',
    '手表分期是消费级估计，本报告仅作睡眠参考，不是医疗诊断。'
  ];
  notes.forEach((line, i) => {
    parts.push(textEl(line, PAD + 32, ny + 88 + i * 34, { size: 19, fill: i === 2 ? '#72767c' : '#9a9da3' }));
  });

  const gen = new Date(model.generatedAt);
  const genTxt = `${gen.getFullYear()}/${pad2(gen.getMonth() + 1)}/${pad2(gen.getDate())} ${pad2(gen.getHours())}:${pad2(gen.getMinutes())}`;
  parts.push(textEl('眠声 · 本地生成 · 不上传录音', PAD, 1326, { size: 17, fill: '#72767c' }));
  parts.push(textEl(`生成于 ${genTxt}`, W - PAD, 1326, { size: 17, fill: '#72767c', anchor: 'end' }));
  parts.push('</svg>');
  return parts.join('\n');
}

export function renderMorningHtml(model) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>眠声早间报告</title>` +
    `<style>html,body{margin:0;padding:0;background:#0d0f11;overflow:hidden}svg{display:block}</style>` +
    `</head><body>${renderMorningSvg(model)}</body></html>`;
}
