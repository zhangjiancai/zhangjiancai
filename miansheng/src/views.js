/* views.js — 纯渲染层。所有动态文本都经过 esc()。 */
import { LABELS, compositionList, formatClock } from './analysis.js';
import {
  breathSpark, compositionBar, esc, fmtTime, historyChart, noiseChart,
  qualityLabel, scoreRing, timeline, watchTimeline
} from './charts.js';
import { WATCH_STAGES } from './fusion.js';
import { icon } from './icons.js';
import { weatherLine } from './weather.js';

const pct = (x) => `${Math.round((x || 0) * 100)}%`;
const num = (v, fallback = '--') => Number.isFinite(v) ? v : fallback;

export function scheduleMinutes(bed, wake) {
  const [bh, bm] = (bed || '23:00').split(':').map(Number);
  const [wh, wm] = (wake || '07:00').split(':').map(Number);
  let d = (wh * 60 + wm) - (bh * 60 + bm);
  if (d <= 0) d += 24 * 60;
  return d;
}

function durationShort(min) {
  const m = Math.max(0, Math.round(min || 0));
  return m >= 60 ? `${Math.floor(m / 60)}小时${m % 60 ? `${m % 60}分` : ''}` : `${m}分钟`;
}

function dayLabel(ts) {
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
}

function fullDay(ts) {
  return new Date(ts).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
}

const ROOM_LABELS = {
  'Living room': '客厅',
  'Bedroom': '卧室',
  'Master bedroom': '主卧',
  'Second bedroom': '次卧',
  'Guest room': '客卧',
  'Kitchen': '厨房',
  'Study': '书房',
  'Balcony': '阳台',
  'Bathroom': '浴室'
};

function roomLabel(room) {
  return ROOM_LABELS[room] || room || '未标注';
}

function scoreTone(score) {
  if (!Number.isFinite(score)) return '';
  if (score >= 80) return 'good';
  if (score >= 65) return 'ok';
  return 'warn';
}

export function renderTonight({ settings, sessions, installAvailable, integrations, mijia, watch }) {
  const latest = sessions[0];
  const score = latest?.score?.total;
  const bed = settings.targetBedtime || '23:00';
  const wake = settings.targetWake || '07:00';
  const mins = scheduleMinutes(bed, wake);
  const sensor = settings.useMijia && mijia?.ok ? mijia.sensor : null;
  const lightSensor = settings.useMijia && mijia?.ok ? mijia.light : null;
  const watchLatest = watch?.ok ? watch.records?.[0] : null;
  const temp = num(sensor?.temperatureC ?? settings.tempC);
  const hum = num(sensor?.humidity ?? settings.humidity);
  const co2 = num(settings.co2);
  const lux = num(lightSensor?.lux ?? settings.lightLux);
  const weather = settings.weather;
  const bridgeOff = integrations && integrations.ok === false;

  return `
  <section class="home-grid">
    <article class="hero">
      ${latest ? `<a class="hero-score-badge" href="#/report/${esc(latest.id)}">${icon('spark')}<span>上一晚</span><b>${score ?? '--'}</b></a>` : ''}
      <div class="moon-stage" aria-hidden="true">
        <div class="orbit"></div>
        <div class="moon"><span class="moon-shadow"></span></div>
      </div>
      <div class="hero-copy">
        <span class="eyebrow">${latest ? '下一晚，继续听' : '第一晚，从声音开始'}</span>
        <h1>让声音<br>替你<em>守夜</em></h1>
        <p class="hero-sub">手表负责睡眠分期，手机负责听声音：翻身、打鼾、夜醒，还有房间里的噪音与空气。没有手表，也能独立完成一份声音报告。</p>
        <div class="hero-actions">
          <button class="btn btn-primary" data-action="preflight">${icon('moon')} 开始今晚</button>
          <button class="btn btn-ghost" data-action="demo">${icon('play')} 看示例报告</button>
        </div>
      </div>
      <div class="hero-meta">
        <span class="chip"><span class="dot"></span>预计 <strong>${durationShort(mins)}</strong></span>
        <span class="chip">${icon('lock')} 录音不出本机</span>
        ${sensor ? `<span class="chip">${icon('thermometer')} 卧室 <strong>${esc(sensor.temperatureC)}°C</strong> · ${esc(sensor.humidity)}%</span>` : ''}
        ${watchLatest ? `<span class="chip">${icon('heart')} 手表已连接</span>` : ''}
        ${weather ? `<span class="chip">${icon(weather.icon || 'cloud')} 室外 ${esc(weather.tempMin)}–${esc(weather.tempMax)}°C</span>` : ''}
      </div>
    </article>

    <div class="side-stack">
      <article class="card last-night">
        <div>
          <div class="last-night-top">
            <span class="eyebrow">上一晚</span>
            ${latest ? `<span class="tag ${latest.watch ? 'teal' : score >= 80 ? 'teal' : 'gold'}">${esc(latest.watch ? '手表 + 声音' : latest.score?.grade || '待分析')}</span>` : '<span class="tag">还没有记录</span>'}
          </div>
          ${latest ? `
            <div class="last-night-score">${score ?? '--'}<span>分</span></div>
            <h3>${esc(latest.score?.summary || '这一晚已经记录完成。')}</h3>
            <div class="mini-metrics">
              <div class="mini-metric"><b>${formatClock((latest.metrics?.tstMin || 0) * 60)}</b><span>${latest.watch ? '手表睡眠' : '估算睡眠'}</span></div>
              <div class="mini-metric"><b>${pct(latest.metrics?.sleepEfficiency)}</b><span>睡眠效率</span></div>
              <div class="mini-metric"><b>${latest.metrics?.awakenings ?? '--'}</b><span>持续夜醒</span></div>
            </div>
          ` : `
            <p class="muted tiny" style="margin:14px 0 10px;line-height:1.75">第一晚还空着。先看一份示例报告，再决定今晚要不要把手机放床头。</p>
            <button class="link-btn" data-action="demo">打开示例报告 ${icon('arrow')}</button>
          `}
        </div>
        ${latest ? `<a class="link-btn" href="#/report/${esc(latest.id)}" style="margin-top:18px">查看完整报告 ${icon('arrow')}</a>` : ''}
      </article>

      <article class="card env-mini">
        <div class="section-head" style="margin-bottom:0">
          <div><span class="eyebrow">卧室环境</span><p>${sensor ? '米家传感器实时读数' : '睡前的温度、湿度与空气'}</p></div>
          <div style="display:flex;gap:4px;align-items:center">
            ${sensor ? '<span class="tag teal">米家</span>' : ''}
            <button class="icon-btn" data-action="edit-env" aria-label="调整卧室环境">${icon('sliders')}</button>
          </div>
        </div>
        <div class="env-mini-grid">
          <div class="env-mini-cell">${icon('thermometer')}<div><b>${temp === '--' ? '--' : `${temp}°C`}</b><span>温度${sensor ? ' · 实时' : ''}</span></div></div>
          <div class="env-mini-cell">${icon('droplet')}<div><b>${hum === '--' ? '--' : `${hum}%`}</b><span>湿度${sensor ? ' · 实时' : ''}</span></div></div>
          <div class="env-mini-cell">${icon('wind')}<div><b>${co2 === '--' ? '--' : `${co2} ppm`}</b><span>CO₂</span></div></div>
          <div class="env-mini-cell">${icon('sun')}<div><b>${lux === '--' ? '--' : `${lux} lux`}</b><span>睡前光照${lightSensor ? ' · 实时' : ''}</span></div></div>
        </div>
        <div class="source-line">
          <span>${sensor
            ? `${icon('thermometer')} ${esc(sensor.name)} · ${esc(roomLabel(sensor.room))} · ${fmtTime(sensor.updatedAt)} 更新`
            : bridgeOff ? '本地桥未启动：房间值用手填' : '温度/湿度来自手动填写'}</span>
          ${watchLatest ? `<span title="来自 Mi Fitness">${icon('heart')} 手表 ${fmtTime(watchLatest.wakeUp * 1000, true)}</span>` : ''}
          ${lightSensor ? `<span title="来自米家人在传感器">${icon('sun')} ${esc(lightSensor.name)} · ${esc(roomLabel(lightSensor.room))} · ${fmtTime(lightSensor.updatedAt)} 更新</span>` : ''}
        </div>
        <div class="weather-line">
          <span>${weather ? esc(weatherLine(weather)) : '室外天气还没取'}</span>
          <button class="link-btn" data-action="weather">${weather ? '刷新' : '获取'}</button>
        </div>
      </article>
    </div>
  </section>

  <section class="home-lower">
    <article class="card quick-card">
      <div>
        <span class="eyebrow">睡前 3 件事</span>
        <h3 style="margin-top:8px">把变量降到最低，剩下的交给夜晚</h3>
        <div class="tonight-steps">
          <span class="step"><i>1</i>手机插上电</span>
          <span class="step"><i>2</i>麦克风朝上，别压住</span>
          <span class="step"><i>3</i>房间调暗、调凉</span>
        </div>
      </div>
      <div class="schedule">
        <div><small>入睡</small><div class="schedule-time">${esc(bed)}</div></div>
        <div class="schedule-line"></div>
        <div><small>起床</small><div class="schedule-time">${esc(wake)}</div></div>
      </div>
    </article>
    <article class="card quick-card">
      <div>
        <span class="eyebrow">手表 + 声音</span>
        <h3 style="margin-top:8px">分期交给手表，细节交给耳朵</h3>
        <p>手表知道深睡、浅睡和 REM，却听不到鼾声、翻身和房间噪声。眠声把两条时间轴对齐，让“睡得好不好”和“为什么”同时出现。</p>
        <div class="about-links">
          <button class="link-btn" data-action="methodology">评分怎么算 ${icon('arrow')}</button>
        </div>
      </div>
      ${installAvailable ? `<button class="btn btn-sm" data-action="install">${icon('download')} 安装</button>` : `<span class="tag teal">${icon('shield')} 本地优先</span>`}
    </article>
  </section>

  <p class="disclaimer">睡眠参考分基于声音与体动估算，不是脑电分期，也不能诊断失眠、睡眠呼吸暂停等疾病。若长期打鼾伴憋气、晨起头痛或白天嗜睡，请咨询睡眠专科。</p>`;
}

export function renderReport(report, { clips = [] } = {}) {
  if (!report) return emptyReport();
  const m = report.metrics || {};
  const score = report.score || {};
  const env = score.env || report.environmentScore || { components: {} };
  const comps = env.components || {};
  const weather = report.environment?.weather;
  const isDemo = !!report.isDemo;
  const total = score.total;
  const advice = report.advice || [];
  const quality = report.quality || {};
  const envMeasured = report.environment?.measured || {};
  const subjective = report.subjective;
  const confirmation = report.comparison;
  const watch = report.watch;
  const fusion = report.fusion;
  const stageSummary = report.stageSummary;
  const watchNotice = report.watchNotice;
  const watchError = report.integrationErrors?.watch;

  const metric = (label, value, unit, sub, tone = '', ico = 'clock') => `
    <div class="metric ${tone}">
      <span class="metric-label">${icon(ico)} ${label}</span>
      <div><span class="metric-value">${value}${unit ? `<small>${unit}</small>` : ''}</span><div class="metric-sub">${sub}</div></div>
    </div>`;

  const envRow = (key, ico) => {
    const c = comps[key] || {};
    if (!c || c.score === null || c.score === undefined) {
      return `<div class="env-row"><span class="env-ico">${icon(ico)}</span><div class="env-main"><b>${esc(c.name || key)}</b><div class="env-bar"><i style="width:0%"></i></div></div><div class="env-val"><b class="muted">--</b><span>未记录</span></div></div>`;
    }
    return `<div class="env-row">
      <span class="env-ico">${icon(ico)}</span>
      <div class="env-main"><b>${esc(c.name)} · <span class="muted">${esc(c.target)}</span></b><div class="env-bar"><i style="width:${c.score}%"></i></div></div>
      <div class="env-val"><b>${esc(c.value)}<span style="font-size:9px;color:var(--muted-2)"> ${esc(c.unit)}</span></b><span>${c.score} 分</span></div>
    </div>`;
  };

  const eventCount = report.events?.length || 0;
  const tags = [];
  tags.push(`<span class="tag teal">${icon(watch ? 'heart' : 'wave')} ${watch ? '手表 + 声音' : '声音估算'}</span>`);
  if (isDemo) tags.push('<span class="tag gold">示例数据</span>');
  if (watch?.source === 'demo_watch') tags.push('<span class="tag gold">示例手表</span>');
  if (m.confidence && m.confidence !== 'high') tags.push(`<span class="tag">${esc(qualityLabel(quality))}</span>`);
  if (m.snoreRatio > 0.1) tags.push(`<span class="tag gold">打鼾 ${pct(m.snoreRatio)}</span>`);
  if (m.awakenings >= 2) tags.push(`<span class="tag rose">夜醒 ${m.awakenings} 次</span>`);
  if (env.score !== null && env.score < 55) tags.push(`<span class="tag rose">环境 ${env.score} 分</span>`);

  return `
  <div class="report-head">
    <div>
      <span class="eyebrow">${isDemo ? '示例报告' : '睡眠报告'}</span>
      <h1>${dayLabel(report.startedAt)}的那一夜</h1>
      <p>${fmtTime(report.startedAt)} — ${fmtTime(report.endedAt)} · 卧床 ${formatClock(report.durationSec)} · ${eventCount} 个声音事件${watch ? ` · 手表与录音重合 ${fusion?.overlapMin ?? '--'} 分钟` : ''}</p>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      ${isDemo ? '' : `<button class="btn btn-sm btn-ghost" data-action="checkin" data-id="${esc(report.id)}">${icon('heart')} 补记体感</button>`}
      ${isDemo ? `<button class="btn btn-sm btn-primary" data-action="preflight">${icon('moon')} 开始我的今晚</button>` : `<button class="btn btn-sm btn-ghost" data-action="delete-session" data-id="${esc(report.id)}">${icon('trash')}</button>`}
    </div>
  </div>

  <section class="card report-hero">
    <div class="score-block">
      ${scoreRing(total)}
      <span class="score-grade">${esc(score.grade || '待分析')}</span>
    </div>
    <div class="report-summary">
      <h2>${esc(score.summary || '这一晚已经记录完成。')}</h2>
      <p>${scoreText(report, score)}</p>
      <div class="report-tags">${tags.join('')}</div>
      <div class="report-facts">
        <div class="report-fact"><b>${formatClock((m.tstMin || 0) * 60)}</b><span>${watch ? '手表睡眠时长' : '估算睡眠时长'}</span></div>
        <div class="report-fact"><b>${pct(m.sleepEfficiency)}</b><span>${watch ? '手表睡眠效率' : '睡眠效率'}</span></div>
        <div class="report-fact"><b>${m.awakenings ?? '--'}</b><span>${watch ? '手表夜醒' : '持续夜醒'}</span></div>
      </div>
    </div>
  </section>

  <section class="metric-grid">
    ${metric('入睡耗时', m.sleepLatencyMin ?? '--', '分', watch ? '手表记录的入睡延迟' : (m.sleepLatencyMin > 30 ? '比 20 分钟的理想值久' : '从按下开始到稳定入睡'), m.sleepLatencyMin > 30 ? 'warn' : '', 'clock')}
    ${metric('入睡后清醒', m.wasoMin ?? '--', '分', watch ? '手表睡眠内清醒' : 'WASO · 不含早上赖床', m.wasoMin > 60 ? 'warn' : '', 'wake')}
    ${metric('持续夜醒', m.awakenings ?? '--', '次', watch ? '手表 Awake 段数' : '连续清醒 ≥ 5 分钟', m.awakenings >= 3 ? 'warn' : '', 'heart')}
    ${metric('打鼾占比', m.snoreRatio !== undefined ? pct(m.snoreRatio) : '--', '', `约 ${m.snoreMin ?? 0} 分钟 · ${envMeasured.snoreEvents ?? 0} 段`, m.snoreRatio > 0.25 ? 'warn' : '', 'noise')}
    ${metric('呼吸频率', m.breathingBpm ?? '--', '次/分', m.breathingRange ? `常见区间 ${m.breathingRange[0]}–${m.breathingRange[1]}` : '需要更安静的片段', '', 'wave')}
  </section>

  <div class="report-grid">
    <div class="report-col">
      <article class="card timeline-card">
        <div class="section-head">
          <div><span class="eyebrow">整夜时间线</span><h2 style="margin-top:7px">${watch ? '手表分期 + 声音事件' : '声音里的夜晚'}</h2><p>${watch ? '上排是手表睡眠分期，下排是声音事件；两条时间轴已对齐。' : '每一格是一分钟；颜色来自体动与声音事件，不是脑电睡眠分期。'}</p></div>
          <span class="tag">${esc(report.quality?.confidence === 'high' ? '完整记录' : qualityLabel(report.quality))}</span>
        </div>
        ${watch ? `
          <div class="watch-block">
            <div class="watch-block-head"><span>${icon('heart')} 手表分期</span><span>${esc(watch.source === 'demo_watch' ? '示例' : 'Mi Fitness')} · ${formatClock(watch.durationMin * 60)}</span></div>
            ${watchTimeline(report.watchTimeline || [], report.startedAt, report.durationSec)}
            <div class="legend" style="margin-top:9px">
              ${['deep', 'light', 'rem', 'awake'].map((k) => `<span class="legend-item" style="color:${WATCH_STAGES[k].color}"><i></i>${WATCH_STAGES[k].name}</span>`).join('')}
            </div>
          </div>
          <div class="timeline-label">声音事件</div>
        ` : ''}
        <div class="timeline-wrap">${timeline(report.segments, report.startedAt, report.durationSec)}</div>
        <div class="legend">
          ${['quiet', 'snore', 'movement', 'noise', 'awake'].map((k) => `<span class="legend-item" style="color:${LABELS[k].color}"><i></i>${LABELS[k].name}</span>`).join('')}
        </div>
        <div class="composition">
          <div class="section-head" style="margin-bottom:10px"><div><h2 style="font-size:15px">睡眠构成</h2></div><span class="tiny muted">占估算睡眠时间</span></div>
          ${compositionBar(report.composition || {})}
        </div>
      </article>

      ${!watch && (watchNotice || watchError) ? `<div class="quality-note">${icon('heart')}<span>${watchError
        ? `手表数据没有取到：${esc(watchError)}。声音报告仍然有效。`
        : watchNotice.code === 'no_match'
          ? `手表最近一条记录是 ${fmtTime(watchNotice.latest?.bedtime * 1000, true)} → ${fmtTime(watchNotice.latest?.wakeUp * 1000, true)}，与这次录音重合不足 3 小时，所以没有融合。先在 Mi Fitness 同步，或确认录音时间与手表睡眠时间是否重叠。`
          : '最近没有手表睡眠记录。先在 Mi Fitness 里同步一次，再重新生成报告。'}</span></div>` : ''}

      <article class="card">
        <div class="section-head">
          <div><span class="eyebrow">声环境</span><h2 style="margin-top:7px">夜里的声音有多大</h2><p>${envMeasured.leqDba ? `估算平均 ${envMeasured.leqDba} dB(A)，峰值 ${envMeasured.maxDba} dB(A)` : '没有足够的声压数据'}</p></div>
          <span class="tag ${(env.components?.noise?.score || 0) >= 70 ? 'teal' : 'rose'}">${env.components?.noise?.score ?? '--'} 分</span>
        </div>
        ${noiseChart(report.noiseSeries || [], report.startedAt, report.durationSec)}
      </article>

      <article class="card">
        <div class="section-head">
          <div><span class="eyebrow">今晚可以试试</span><h2 style="margin-top:7px">只改一件事</h2><p>按影响大小排序，不要求一次全做到。</p></div>
        </div>
        <div class="advice-list">
          ${advice.map((a) => `<div class="advice ${esc(a.tone)}"><span class="advice-mark">${a.tone === 'good' ? '✓' : a.tone === 'warn' ? '!' : 'i'}</span><div><h4>${esc(a.title)}</h4><p>${esc(a.text)}</p></div></div>`).join('')}
        </div>
      </article>
    </div>

    <div class="report-col">
      <article class="card">
        <div class="section-head">
          <div><span class="eyebrow">卧室环境</span><h2 style="margin-top:7px">${env.score !== null ? `${env.score} 分 · ${env.grade}` : '还没有足够数据'}</h2><p>声音、温度、湿度、空气与光线</p></div>
          ${env.primary ? `<span class="tag ${env.components?.[env.primary]?.score >= 70 ? 'teal' : 'gold'}">短板：${esc(env.components?.[env.primary]?.name || '')}</span>` : ''}
        </div>
        <div class="env-list">
          ${envRow('noise', 'noise')}
          ${envRow('temp', 'thermometer')}
          ${envRow('humidity', 'droplet')}
          ${envRow('co2', 'wind')}
          ${envRow('light', 'sun')}
        </div>
        ${report.environment?.tempStats ? `<div class="env-note">${icon('thermometer')}<span>整夜温度 ${report.environment.tempStats.min}–${report.environment.tempStats.max}°C，平均 ${report.environment.tempStats.avg}°C${report.environment.humidityStats ? `；湿度 ${report.environment.humidityStats.min}–${report.environment.humidityStats.max}%，平均 ${report.environment.humidityStats.avg}%` : ''}。传感器房间：${esc(roomLabel(report.environment.source?.tempHumidity?.room))}。${!/(bed|卧室|主卧|次卧|客卧)/i.test(report.environment.source?.tempHumidity?.room || '') ? ' 如果它不在卧室，关掉「米家」开关或把传感器移到床边，环境分才代表卧室。' : ''}</span></div>` : ''}
        ${report.environment?.source?.light ? `<div class="env-note">${icon('sun')}<span>睡前光照${comps.light?.value != null ? ` ${esc(comps.light.value)} lux` : ''}来自 ${esc(report.environment.source.light.name || '米家人在传感器')}${report.environment.source.light.room ? `（${esc(roomLabel(report.environment.source.light.room))}）` : ''}，取开始守夜后记录到的最低值（关灯后）。${report.environment.source.light.room && !/(bed|卧室|主卧|次卧|客卧)/i.test(report.environment.source.light.room) ? ' 它不在卧室时，这个值只代表传感器所在的房间。' : ''}</span></div>` : ''}
        ${envMeasured.leqDba ? `<div class="env-note">${icon('noise')}<span>环境分里的“夜间噪音”取安静片段，已排除本人鼾声；鼾声在睡眠分里单独计算。${envMeasured.noiseEvents ? `整夜记录到 ${envMeasured.noiseEvents} 段环境声。` : ''}</span></div>` : ''}
        ${weather ? `<div class="env-note">${icon('cloud')}<span>室外 ${esc(weather.label)}，${esc(weather.tempMin)}–${esc(weather.tempMax)}°C，湿度 ${esc(weather.humidity)}%。室内环境仍以你填写的数值为准；开窗通风时可以把室外温度和噪音一起考虑。</span></div>` : ''}
        ${env.onlyNoise ? `<div class="env-note">${icon('info')}<span>这次只测了声环境。补充温度、湿度、CO₂ 和光照后，环境分会更完整。</span></div>` : ''}
        <div style="display:flex;gap:8px;margin-top:14px"><button class="btn btn-sm btn-ghost" data-action="edit-env">${icon('sliders')} 调整环境记录</button></div>
      </article>

      ${watch ? `<article class="card watch-card">
        <div class="section-head">
          <div><span class="eyebrow">手表睡眠</span><h2 style="margin-top:7px">深睡 ${watch.stages?.deep ?? '--'} 分钟</h2><p>${esc(watch.source === 'demo_watch' ? '示例手表数据' : '来自 Mi Fitness')} · 手表只负责分期，声音负责细节。</p></div>
          <span class="tag teal">${icon('heart')} ${esc(watch.source === 'demo_watch' ? '示例' : '已同步')}</span>
        </div>
        <div class="watch-stats">
          ${['deep', 'light', 'rem', 'awake'].map((k) => `<div class="watch-stat" style="--stage:${WATCH_STAGES[k].color}"><b>${watch.stages?.[k] ?? 0}<small>分</small></b><span>${WATCH_STAGES[k].name}</span></div>`).join('')}
        </div>
        <div class="watch-stage-list">
          ${['deep', 'light', 'rem', 'awake'].map((k) => {
            const st = stageSummary?.[k] || {};
            const mins = st.minutes ?? watch.stages?.[k] ?? 0;
            const totalWatch = (watch.durationMin || 0) + (watch.stages?.awake || 0) || 1;
            const pctv = Math.round(mins / totalWatch * 100);
            return `<div class="watch-stage-row">
              <span class="watch-dot" style="background:${WATCH_STAGES[k].color}"></span>
              <span class="watch-name">${WATCH_STAGES[k].name}</span>
              <span class="watch-pct"><i style="width:${Math.min(100, pctv)}%;background:${WATCH_STAGES[k].color}"></i></span>
              <span class="watch-stage-num">${mins} 分</span>
              <span class="watch-snore">${st.snoreMin ? `鼾 ${st.snoreMin} 分` : '无鼾声'}</span>
            </div>`;
          }).join('')}
        </div>
        <div class="watch-vitals">
          <span><b>${watch.avgHr ?? '--'}</b> 平均心率</span>
          <span><b>${watch.avgSpo2 ?? '--'}%</b> 平均血氧</span>
          <span><b>${watch.avgBreath ?? '--'}</b> 呼吸/分</span>
          <span><b>${watch.efficiency ?? '--'}%</b> 手表效率</span>
        </div>
        <div class="env-note">${icon('heart')}<span>${fusion?.mode === 'overlap'
          ? `手表与录音只重合 ${fusion.overlapMin} 分钟，时长/效率按重合段计算，避免把没录到的睡眠算进来。`
          : `录音覆盖了整段手表睡眠：睡眠分期、心率、血氧来自手表；打鼾、体动、环境声来自麦克风。`} 手表分期不是脑电 PSG，仍属于消费级估算。</span></div>
      </article>` : ''}

      <article class="card">
        <div class="section-head" style="margin-bottom:6px"><div><span class="eyebrow">呼吸</span><h2 style="margin-top:7px">夜里的节律</h2></div>${icon('wave')}</div>
        <div class="breath-big"><b>${m.breathingBpm ?? '--'}</b><span>次 / 分钟</span></div>
        <div class="breath-range">${m.breathingRange ? `常见区间 ${m.breathingRange[0]}–${m.breathingRange[1]} 次/分 · 成人静息常见 12–20` : '安静片段不足，今晚把手机放近一点再试'}</div>
        ${breathSpark(report.breathSeries || [])}
        <p class="tiny muted" style="margin-top:12px;line-height:1.7">从呼吸声的响度起伏里估周期。说话、风扇和宠物声会干扰；它不能替代呼吸监测。</p>
      </article>

      <article class="card">
        <div class="section-head" style="margin-bottom:10px"><div><span class="eyebrow">你的体感</span><h2 style="margin-top:7px">身体怎么说</h2></div></div>
        ${subjective ? `
          <div style="display:flex;align-items:center;gap:14px">
            <div style="font-size:34px">${['😫','😕','😐','🙂','😴'][Math.max(0, Math.min(4, subjective.feel - 1))]}</div>
            <div><b style="font-size:13px">晨起精神 ${subjective.feel}/5</b><p class="tiny muted" style="margin-top:4px">记得夜醒 ${subjective.recalledWake ?? '--'} 次${subjective.note ? ` · ${esc(subjective.note)}` : ''}</p></div>
          </div>
          ${confirmation ? `<div class="env-note" style="margin-top:14px">${icon('heart')}<span>${esc(confirmation.text)}</span></div>` : ''}
        ` : `
          <p class="tiny muted" style="line-height:1.7">声音能记录环境，但记录不了“睡醒后有没有恢复”。补一句体感，报告会更有意义。</p>
          <button class="btn btn-sm btn-ghost" style="margin-top:12px" data-action="checkin" data-id="${esc(report.id)}">${icon('plus')} 补记体感</button>
        `}
      </article>

      ${clips.length ? `<article class="card"><div class="section-head" style="margin-bottom:10px"><div><span class="eyebrow">声音片段</span><h2 style="margin-top:7px">听一听夜里发生了什么</h2><p>只保存在本机，可随时清空。</p></div></div><div class="clips">${clips.map((c) => `<div class="clip-row"><button class="icon-btn" data-action="play-clip" data-clip="${esc(c.id)}" aria-label="播放片段">${icon('play')}</button><div class="clip-meta"><b>${esc(c.label)}</b><span>${fmtTime(c.at)} · ${Math.round(c.durationSec)} 秒</span></div></div>`).join('')}</div></article>` : ''}

      ${quality.confidence && quality.confidence !== 'high' ? `<div class="quality-note">${icon('info')}<span><strong>${esc(qualityLabel(quality))}</strong>：${qualityText(quality)}</span></div>` : ''}
    </div>
  </div>

  <p class="disclaimer"><strong>这不是医疗设备。</strong> ${watch ? '手表提供了消费级睡眠分期，' : ''}声音本身无法独立区分 N1/N2/N3/REM；两者都不能诊断睡眠呼吸暂停。若你长期打鼾、被憋醒、晨起头痛或白天嗜睡，请到睡眠专科做正式评估。</p>`;
}

function scoreText(report, score) {
  const m = report.metrics || {};
  const parts = score.parts || {};
  const bits = [];
  if (Number.isFinite(parts.duration)) bits.push(`时长 ${parts.duration}/30`);
  if (Number.isFinite(parts.efficiency)) bits.push(`效率 ${parts.efficiency}/25`);
  if (Number.isFinite(parts.continuity)) bits.push(`连续性 ${parts.continuity}/20`);
  if (Number.isFinite(parts.snore)) bits.push(`打鼾 ${parts.snore}/15`);
  if (Number.isFinite(parts.environment)) bits.push(`环境 ${parts.environment}/10`);
  const base = `卧床 ${formatClock(report.durationSec)}，${report.watch ? '手表记录睡着' : '估算睡着'} ${formatClock((m.tstMin || 0) * 60)}。`;
  return `${base}${bits.length ? ` 评分构成：${bits.join(' · ')}。` : ''} 分数用于比较自己的趋势，不用于和别人比。`;
}

function qualityText(q) {
  const flags = q.flags || [];
  if (flags.includes('short')) return '记录不足 3 小时，时长和连续性指标参考性有限。';
  if (flags.includes('gaps')) return '有一段音频缺失（可能是系统暂停了浏览器），时长可能被低估。';
  if (flags.includes('mic_quiet')) return '麦克风几乎收不到声音，可能被被子挡住或离得太远。';
  if (flags.includes('clipping')) return '有持续削波，可能是风直吹麦克风或音量过大。';
  if (flags.includes('noisy')) return '环境整体偏吵，声音事件可能掩盖了呼吸和体动。';
  return '数据完整度一般，建议连续记录几晚看趋势。';
}

export function renderHistory({ sessions }) {
  const list = sessions.filter((s) => s.score?.total).sort((a, b) => b.startedAt - a.startedAt);
  if (!list.length) {
    return `
    <div class="report-head"><div><span class="eyebrow">历史</span><h1>还没有夜晚可以比较</h1><p>连续记录几晚后，趋势比单晚分数更有意义。</p></div></div>
    <div class="card empty">
      <div class="empty-moon"></div>
      <h3>第一晚还没发生</h3>
      <p>今晚把手机放床头，明早这里就会出现第一条记录。也可以先看一份示例报告。</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
        <button class="btn btn-primary" data-action="preflight">${icon('moon')} 开始今晚</button>
        <button class="btn btn-ghost" data-action="demo">${icon('play')} 示例报告</button>
      </div>
    </div>`;
  }
  const recent = list.slice(0, 7);
  const avg = Math.round(recent.reduce((a, s) => a + s.score.total, 0) / recent.length);
  const avgDur = recent.reduce((a, s) => a + (s.metrics?.tstMin || 0), 0) / recent.length;
  const avgEff = recent.reduce((a, s) => a + (s.metrics?.sleepEfficiency || 0), 0) / recent.length;
  const best = list.reduce((a, s) => s.score.total > a.score.total ? s : a, list[0]);
  return `
  <div class="report-head">
    <div><span class="eyebrow">历史</span><h1>你的睡眠趋势</h1><p>最近 ${list.length} 晚 · 分数用于看自己的变化，不用于横向比较</p></div>
    <button class="btn btn-sm btn-primary" data-action="preflight">${icon('moon')} 开始今晚</button>
  </div>
  <div class="history-layout">
    <div class="settings-col">
      <article class="card trend-card">
        <div class="section-head"><div><span class="eyebrow">最近 14 晚</span><h2 style="margin-top:7px">分数在往哪走</h2></div><span class="tag gold">最好 ${best.score.total} 分</span></div>
        <div class="trend-stats">
          <div class="trend-stat"><b>${avg}</b><span>近 7 晚均分</span></div>
          <div class="trend-stat"><b>${avgDur ? formatClock(avgDur * 60) : '--'}</b><span>平均睡眠</span></div>
          <div class="trend-stat"><b>${avgEff ? pct(avgEff) : '--'}</b><span>平均效率</span></div>
        </div>
        ${historyChart(list)}
        <div class="chart-caption">每个点是一晚。分数波动 5–10 分很常见，连续两周的方向更值得看。</div>
      </article>
      <article class="card">
        <div class="section-head"><div><span class="eyebrow">全部记录</span><h2 style="margin-top:7px">夜晚清单</h2></div><span class="tag">${list.length} 晚</span></div>
        <div class="night-list">
          ${list.map((s) => {
            const tags = [];
            if (s.watch) tags.push('<span class="tag teal">手表</span>');
            if (s.metrics?.snoreRatio > 0.1) tags.push('<span class="tag gold">打鼾</span>');
            if (s.metrics?.awakenings >= 2) tags.push('<span class="tag rose">夜醒</span>');
            if ((s.score?.env?.score ?? 100) < 60) tags.push('<span class="tag">环境</span>');
            if (!tags.length) tags.push('<span class="tag teal">平稳</span>');
            return `<a class="night-row" href="#/report/${esc(s.id)}">
              <div class="night-score">${s.score.total}</div>
              <div class="night-main"><b>${dayLabel(s.startedAt)} · ${esc(s.score.grade)}</b><span>${fmtTime(s.startedAt)}–${fmtTime(s.endedAt)} · 睡眠 ${formatClock((s.metrics?.tstMin || 0) * 60)} · 效率 ${pct(s.metrics?.sleepEfficiency)}</span></div>
              <div class="night-tags">${tags.join('')}</div>
            </a>`;
          }).join('')}
        </div>
      </article>
    </div>
    <div class="settings-col">
      <article class="card">
        <div class="section-head"><div><span class="eyebrow">最近一晚</span><h2 style="margin-top:7px">发生了什么</h2></div></div>
        <div class="breath-big"><b>${list[0].score.total}</b><span>分 · ${esc(list[0].score.grade)}</span></div>
        <p class="tiny muted" style="line-height:1.75">${esc(list[0].score.summary || '')}</p>
        <div class="comp-bar" style="margin-top:16px">${compositionBar(list[0].composition || {}).match(/<div class="comp-bar">([\s\S]*?)<\/div>/)?.[1] || ''}</div>
        <div class="mini-metrics" style="margin-top:16px">
          <div class="mini-metric"><b>${list[0].metrics?.awakenings ?? '--'}</b><span>持续夜醒</span></div>
          <div class="mini-metric"><b>${pct(list[0].metrics?.snoreRatio)}</b><span>打鼾占比</span></div>
          <div class="mini-metric"><b>${list[0].metrics?.breathingBpm ?? '--'}</b><span>呼吸/分</span></div>
        </div>
        <a class="btn btn-sm btn-ghost" style="margin-top:16px" href="#/report/${esc(list[0].id)}">${icon('arrow')} 打开报告</a>
      </article>
      <article class="card">
        <span class="eyebrow">数据与隐私</span>
        <h3 style="font-family:var(--serif);font-size:19px;font-weight:500;margin-top:8px">只属于你的夜晚</h3>
        <p class="tiny muted" style="line-height:1.75;margin-top:7px">所有记录存在本机 IndexedDB。没有账号、没有云端同步、没有分析 SDK。你可以在设置里一次清空。</p>
        <a class="link-btn" href="#/settings" style="margin-top:12px;display:inline-flex">打开数据设置 ${icon('arrow')}</a>
      </article>
    </div>
  </div>`;
}

export function renderSettings({ settings, installAvailable, integrations, mijia, watch }) {
  const s = settings;
  const sensor = mijia?.ok ? mijia.sensor : null;
  const lightSensor = mijia?.ok ? mijia.light : null;
  const latestWatch = watch?.ok ? watch.records?.[0] : null;
  const bridge = integrations?.ok && integrations.available !== false;
  const bridgeChecked = !!integrations;
  return `
  <div class="report-head">
    <div><span class="eyebrow">设置</span><h1>把夜晚调成你的样子</h1><p>改动会自动保存在本机；没有账号，也不需要联网。</p></div>
  </div>
  <div class="settings-grid">
    <div class="settings-col">
      <article class="card">
        <div class="section-head"><div><span class="eyebrow">作息</span><h2 style="margin-top:7px">你的睡眠窗口</h2><p>只用来计算预计时长和睡前提醒，不会限制录音。</p></div>${icon('clock')}</div>
        <div class="field-grid">
          <div class="field"><label for="set-bed">通常上床</label><input id="set-bed" type="time" value="${esc(s.targetBedtime)}" data-setting="targetBedtime"></div>
          <div class="field"><label for="set-wake">通常起床</label><input id="set-wake" type="time" value="${esc(s.targetWake)}" data-setting="targetWake"></div>
        </div>
        <div class="env-note" style="margin-top:14px">${icon('moon')}<span>今晚预计 ${durationShort(scheduleMinutes(s.targetBedtime, s.targetWake))}。周末补觉不超过 1 小时，节律会更稳。</span></div>
      </article>

      <article class="card">
        <div class="section-head"><div><span class="eyebrow">卧室</span><h2 style="margin-top:7px">睡前环境</h2><p>能测的自动测，测不到的按实际填。留空就不参与评分。</p></div><button class="btn btn-sm btn-ghost" data-action="weather">${icon('cloud')} 天气</button></div>
        <div class="field-grid">
          <div class="field"><label for="set-temp">温度</label><div class="input-with-unit"><input id="set-temp" type="number" inputmode="decimal" min="5" max="40" step="0.5" value="${s.tempC ?? ''}" placeholder="如 18.5" data-setting="tempC"><span>°C</span></div><span class="hint">建议 16–19°C</span></div>
          <div class="field"><label for="set-hum">相对湿度</label><div class="input-with-unit"><input id="set-hum" type="number" inputmode="numeric" min="0" max="100" step="1" value="${s.humidity ?? ''}" placeholder="如 50" data-setting="humidity"><span>%</span></div><span class="hint">建议 40–60%</span></div>
          <div class="field"><label for="set-co2">二氧化碳（可选）</label><div class="input-with-unit"><input id="set-co2" type="number" inputmode="numeric" min="300" max="5000" step="10" value="${s.co2 ?? ''}" placeholder="如 780" data-setting="co2"><span>ppm</span></div><span class="hint">没有检测仪就留空</span></div>
          <div class="field"><label for="set-lux">睡前光照（可选）</label><div class="input-with-unit"><input id="set-lux" type="number" inputmode="decimal" min="0" max="2000" step="0.1" value="${s.lightLux ?? ''}" placeholder="如 1" data-setting="lightLux"><span>lux</span></div><span class="hint">${lightSensor ? '米家人在传感器已连接，以传感器为准' : '关灯后通常 &lt; 5'}</span></div>
        </div>
        <div class="field" style="margin-top:12px"><label for="set-place">房间标签（可选）</label><input id="set-place" type="text" maxlength="24" value="${esc(s.locationName || '')}" placeholder="如 家 · 主卧" data-setting="locationName"></div>
        <div class="weather-line"><span>${s.weather ? esc(weatherLine(s.weather)) : '还没有室外天气数据'}</span><span class="tag ${s.weatherEnabled ? 'teal' : ''}">${s.weatherEnabled ? '允许主动获取' : '已关闭'}</span></div>
        <div class="setting-row" style="border-top:1px solid var(--line);margin-top:6px">
          <div class="setting-copy"><b>允许主动获取室外天气</b><span>只有你点「室外天气」时才请求定位，经纬度会发给 Open-Meteo。关掉后完全离线。</span></div>
          <div class="setting-control"><label class="switch"><input type="checkbox" data-setting="weatherEnabled" ${s.weatherEnabled ? 'checked' : ''}><i></i></label></div>
        </div>
      </article>

      <article class="card">
        <div class="section-head"><div><span class="eyebrow">录音</span><h2 style="margin-top:7px">麦克风与片段</h2><p>整夜只提取 10 Hz 特征；默认不保存任何音频。</p></div>${icon('mic')}</div>
        <div class="setting-row">
          <div class="setting-copy"><b>保留声音片段</b><span>把打鼾/体动/环境声前后几秒存成 8 kHz WAV，最多 ${s.maxClips || 8} 段。关掉则完全不落盘。</span></div>
          <div class="setting-control"><label class="switch"><input type="checkbox" data-setting="keepClips" ${s.keepClips ? 'checked' : ''}><i></i></label></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>麦克风测试</b><span>说一句话或制造一点声音，确认电平和频带正常。测试不会保存。</span></div>
          <div class="setting-control"><button class="btn btn-sm btn-ghost" data-action="mic-test">${icon('mic')} 测试 5 秒</button></div>
        </div>
        <div id="mic-test-panel" hidden>
          <div class="mic-meter"><i id="mic-meter-fill"></i></div>
          <div class="mic-test-row"><span class="tiny muted" id="mic-test-text">等待麦克风…</span><button class="link-btn" data-action="mic-test-stop">停止</button></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>声压校准偏移</b><span>默认 95 dB。若你有声级计，可让估算 dB(A) 更接近真实值；没有就保持默认。</span></div>
          <div class="setting-control"><div class="input-with-unit" style="width:108px"><input type="number" min="70" max="120" step="1" value="${s.splOffset}" data-setting="splOffset"><span>dB</span></div></div>
        </div>
      </article>

      <article class="card">
        <div class="section-head">
          <div><span class="eyebrow">数据源</span><h2 style="margin-top:7px">米家 & 手表</h2><p>只读本地桥：米家温湿度计 + 人在传感器（光照）+ Mi Fitness 睡眠记录。</p></div>
          <button class="btn btn-sm btn-ghost" data-action="refresh-integrations">${icon('refresh')} 刷新</button>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <b>米家温湿度计</b>
            <span>${sensor
              ? `${esc(sensor.name)} · ${esc(roomLabel(sensor.room))} · <b style="color:var(--teal)">${esc(sensor.temperatureC)}°C / ${esc(sensor.humidity)}%</b> · ${fmtTime(sensor.updatedAt)} 更新`
              : bridge ? (mijia?.error ? esc(mijia.error) : '尚未取到读数') : '本地桥未运行，使用手动填写的环境值'}</span>
          </div>
          <div class="setting-control" style="display:flex;gap:10px;align-items:center">
            ${sensor ? '<span class="tag teal">已连接</span>' : ''}
            <label class="switch"><input type="checkbox" data-setting="useMijia" ${s.useMijia ? 'checked' : ''}><i></i></label>
          </div>
        </div>
        ${sensor ? `<div class="source-detail">${icon('battery')} 电量 ${sensor.battery ?? '--'}% · 数据延迟 ${sensor.ageSec ?? '--'} 秒 · 整夜每 5 分钟采样一次</div>` : ''}
        <div class="setting-row">
          <div class="setting-copy">
            <b>米家人在传感器（光照）</b>
            <span>${lightSensor
              ? `${esc(lightSensor.name)} · ${esc(roomLabel(lightSensor.room))} · <b style="color:var(--teal)">${esc(lightSensor.lux)} lux</b> · ${fmtTime(lightSensor.updatedAt)} 更新`
              : bridge ? (mijia?.lightError ? esc(mijia.lightError) : '没找到带光照的人在传感器，光照按手填写入') : '本地桥未运行，光照按手填写入'}</span>
          </div>
          <div class="setting-control" style="display:flex;gap:10px;align-items:center">
            ${lightSensor ? `<span class="tag teal">已连接</span><span class="tiny muted">${lightSensor.occupied === true ? '有人' : lightSensor.occupied === false ? '无人' : ''}</span>` : ''}
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <b>Mi Fitness 手表</b>
            <span>${latestWatch
              ? `最近记录 ${fmtTime(latestWatch.bedtime * 1000, true)} → ${fmtTime(latestWatch.wakeUp * 1000, true)} · 睡眠 ${formatClock(latestWatch.durationMin * 60)} · 深睡 ${latestWatch.stages?.deep ?? '--'} 分`
              : bridge ? (watch?.error ? esc(watch.error) : '还没有可用的手表记录；在 Mi Fitness 里同步一次') : '本地桥未运行；手表数据不可用'}</span>
          </div>
          <div class="setting-control" style="display:flex;gap:10px;align-items:center">
            ${latestWatch ? '<span class="tag teal">已连接</span>' : ''}
            <label class="switch"><input type="checkbox" data-setting="useWatchSleep" ${s.useWatchSleep ? 'checked' : ''}><i></i></label>
          </div>
        </div>
        ${latestWatch ? `<div class="source-detail">${icon('heart')} 深睡 ${latestWatch.stages?.deep ?? '--'} 分 · 浅睡 ${latestWatch.stages?.light ?? '--'} 分 · REM ${latestWatch.stages?.rem ?? '--'} 分 · 平均心率 ${latestWatch.avgHr ?? '--'} bpm · 血氧 ${latestWatch.avgSpo2 ?? '--'}%</div>` : ''}
        ${!bridgeChecked ? `<div class="env-note">${icon('refresh')}<span>正在检查本地桥…</span></div>` : !bridge ? `<div class="env-note">${icon('info')}<span>当前页面没有连接到本地桥。用 <b>start-sleep.cmd</b> 从本机打开，或通过 Tailscale HTTPS 访问同一台机器，才能读取米家/手表。</span></div>` : ''}
        <div class="about-links">
          <button class="link-btn" data-action="watch-help">手表授权 / 同步说明 ${icon('arrow')}</button>
        </div>
      </article>

      <article class="card">
        <div class="section-head"><div><span class="eyebrow">数据</span><h2 style="margin-top:7px">本机数据</h2><p>导出 JSON 备份，或一键清空。卸载 PWA 也可能清除这些数据。</p></div>${icon('shield')}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm btn-ghost" data-action="export">${icon('download')} 导出记录</button>
          <button class="btn btn-sm btn-ghost" data-action="clear-data">${icon('trash')} 清空全部</button>
          ${installAvailable ? `<button class="btn btn-sm btn-ghost" data-action="install">${icon('phone')} 安装到桌面</button>` : ''}
        </div>
      </article>
    </div>

    <div class="settings-col">
      <article class="card">
        <span class="eyebrow">隐私</span>
        <h3 style="font-family:var(--serif);font-size:21px;font-weight:500;margin-top:8px">录音不出本机</h3>
        <div class="consent-list" style="margin-top:16px">
          <div class="consent-item"><span class="consent-ico">${icon('lock')}</span><div><b>没有第三方后端</b><p>特征提取、评分、历史都在浏览器里完成。米家/手表桥只运行在这台机器的本地 Node 服务里。</p></div></div>
          <div class="consent-item"><span class="consent-ico">${icon('mic')}</span><div><b>默认不留音频</b><p>只有你打开「保留声音片段」时，才会保存几段 8 kHz 的短音频，且只存本机。</p></div></div>
          <div class="consent-item"><span class="consent-ico">${icon('cloud')}</span><div><b>外部请求只有两类</b><p>你主动点天气时的 Open-Meteo；以及本地桥只读米家/Mi Fitness 云端。小米 token 留在本机文件里，不进浏览器、不上传。</p></div></div>
        </div>
      </article>

      <article class="card">
        <span class="eyebrow">关于</span>
        <h3 style="font-family:var(--serif);font-size:21px;font-weight:500;margin-top:8px">眠声 MianSheng</h3>
        <p class="tiny muted" style="line-height:1.75;margin-top:7px">版本 1.1 · 本地优先的睡眠声音日记。现在可以融合米家温湿度计和 Mi Fitness 手表分期；评分模型参考 AASM 的睡眠效率/夜醒定义、WHO 卧室噪音建议与常见睡眠卫生区间，但做了消费级简化。</p>
        <div class="about-links">
          <button class="link-btn" data-action="methodology">评分与环境阈值 ${icon('arrow')}</button>
          <button class="link-btn" data-action="about">使用说明 ${icon('arrow')}</button>
        </div>
      </article>

      <article class="card flat">
        <span class="eyebrow">重要</span>
        <p class="tiny muted" style="line-height:1.8;margin-top:8px">本应用不是医疗设备。它不能诊断失眠、睡眠呼吸暂停或其它疾病，也不能替代多导睡眠监测（PSG）。如果打鼾伴随呼吸暂停、憋醒、晨起头痛或白天嗜睡，请优先就医。</p>
      </article>
    </div>
  </div>`;
}

export function renderSleepScreen(session) {
  const started = session.startedAt;
  return `
  <div class="sleep-top">
    <span class="sleep-live"><i></i>正在守夜</span>
    <span class="sleep-top-right">
      <span id="sleep-mode">本地处理 · 不上传</span>
      <button class="sleep-fs" data-action="fullscreen" aria-label="进入全屏" aria-pressed="false" aria-keyshortcuts="F" title="全屏（F）">
        <span class="icon" data-icon="expand"></span>
      </button>
    </span>
  </div>
  <div class="sleep-main" id="sleep-main">
    <div class="sleep-date">${fullDay(started)}</div>
    <div class="sleep-clock" id="sleep-clock">00:00:00</div>
    <div class="sleep-state"><span class="dot"></span><span id="sleep-state">正在听</span></div>
    <canvas class="sleep-wave" id="sleep-wave" width="840" height="140" aria-hidden="true"></canvas>
  </div>
  <div class="sleep-bottom">
    <div class="sleep-battery" id="sleep-battery">${icon('battery')} 检查电量…</div>
    <div class="sleep-controls">
      <button class="btn" data-action="manual-wake">${icon('wake')} 我醒了</button>
      <button class="btn" data-action="dim">${icon('moon')} 熄灯</button>
      <button class="btn btn-danger" data-action="stop-sleep">${icon('stop')} 结束</button>
    </div>
    <div class="sleep-tip">屏幕保持常亮，手机插电，麦克风别被被子盖住。<br>轻触空白处进入熄灯模式；右上角可全屏。</div>
  </div>`;
}

function emptyReport() {
  return `<div class="report-head"><div><span class="eyebrow">报告</span><h1>还没有报告</h1><p>完成一晚记录，或先打开示例报告。</p></div></div>
  <div class="card empty"><div class="empty-moon"></div><h3>夜晚还没被记录</h3><p>把手机放床头，点「开始今晚」。也可以先看一份示例。</p><div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center"><button class="btn btn-primary" data-action="preflight">${icon('moon')} 开始今晚</button><button class="btn btn-ghost" data-action="demo">${icon('play')} 示例报告</button></div></div>`;
}

export { durationShort, dayLabel, scoreTone };
