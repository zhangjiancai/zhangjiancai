/* views.js — 纯渲染层。界面只保留关键信息；解释与边界收进“关于”和小感叹号。
 * 所有动态文本都经过 esc()。
 */
import { LABELS, formatClock } from './analysis.js';
import {
  breathSpark, compositionBar, esc, fmtTime, historyChart, noiseChart,
  qualityLabel, scoreRing, timeline, watchTimeline
} from './charts.js';
import { WATCH_STAGES } from './fusion.js';
import { icon } from './icons.js';
import { weatherLine } from './weather.js';
import { summarizeDisturbances } from './disturbance.js';
import { confidenceLevelName } from './confidence.js';

const pct = (x) => `${Math.round((Number(x) || 0) * 100)}%`;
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
  'Living room': '客厅', 'Bedroom': '卧室', 'Master bedroom': '主卧', 'Second bedroom': '次卧',
  'Guest room': '客卧', 'Kitchen': '厨房', 'Study': '书房', 'Balcony': '阳台', 'Bathroom': '浴室'
};
function roomLabel(room) { return ROOM_LABELS[room] || room || '未标注'; }

function scoreTone(score) {
  if (!Number.isFinite(score)) return '';
  if (score >= 80) return 'good';
  if (score >= 65) return 'ok';
  return 'warn';
}

/** 小型“感叹号”说明入口。长解释都收进弹窗，不在主界面堆段落。 */
function helpDot(help, label) {
  return `<button type="button" class="help-dot" data-action="help" data-help="${esc(help)}" aria-label="${esc(label || '查看说明')}" title="${esc(label || '查看说明')}">!</button>`;
}

function periodsFor(report, periods, limit = 4) {
  if (!periods?.length) return '<span class="muted">未发现</span>';
  return `<span class="period-list">${periods.slice(0, limit).map((p) => {
    const a = fmtTime(report.startedAt + p.start * 1000);
    const b = fmtTime(report.startedAt + p.end * 1000);
    return `<span class="period-chip">${a}–${b}${p.count > 1 ? ` · ${p.count} 次` : ''}</span>`;
  }).join('')}${periods.length > limit ? `<span class="muted">等 ${periods.length} 段</span>` : ''}</span>`;
}

function disturbancesOf(report) {
  if (report.disturbances?.snore && report.disturbances?.noise) return report.disturbances;
  const m = report.metrics || {};
  return summarizeDisturbances(report.events || [], {
    startSec: Number(m.sleepLatencyMin || 0) * 60,
    endSec: Number.isFinite(m.sleepEndSec) ? m.sleepEndSec : Number(report.durationSec || 0)
  });
}

export function renderTonight({ settings, sessions, installAvailable, integrations, mijia, watch, wechat = null, background = null }) {
  const latest = sessions[0];
  const score = latest?.score?.total;
  const bed = settings.targetBedtime || '23:00';
  const wake = settings.targetWake || '07:00';
  const mins = scheduleMinutes(bed, wake);
  const sensor = settings.useMijia && mijia?.ok ? mijia.sensor : null;
  const lightSensor = settings.useMijia && mijia?.ok ? mijia.light : null;
  const watchLatest = settings.useWatchSleep && watch?.ok ? watch.records?.[0] : null;
  const bridgeOff = integrations && integrations.ok === false;
  const autoWatch = !!(settings.useWatchSleep && settings.autoRecordWithWatch);
  const autoBed = settings.autoStartAtBedtime !== false;
  const bgRecording = !!background?.recording;
  const wechatAuto = !!settings.autoPushWechat;
  const wechatReady = !!(wechat?.ok && wechat?.configured);
  const latestDist = latest ? disturbancesOf(latest) : null;
  const eventCount = latest ? (latestDist?.noise?.count || 0) + (latestDist?.snore?.count || 0) : 0;
  const latestConf = latest?.quality?.confidenceDetails;
  const envLine = sensor
    ? `${esc(roomLabel(sensor.room))} · ${esc(sensor.temperatureC)}°C / ${esc(sensor.humidity)}%`
    : (settings.tempC != null || settings.humidity != null)
      ? `${settings.tempC != null ? `${esc(settings.tempC)}°C` : '温度未填'} / ${settings.humidity != null ? `${esc(settings.humidity)}%` : '湿度未填'}`
      : '尚未读取或填写';

  return `
  <section class="home-simple">
    <header class="page-intro">
      <span class="eyebrow">今晚</span>
      <h1>把夜晚交给声音。</h1>
      <p class="lede">手机听鼾声与环境，手表看睡眠分期。录音只在本机处理。</p>
    </header>

    <article class="start-panel">
      <div class="start-copy">
        <span class="section-kicker">睡眠记录</span>
        <h2>准备好了，就开始。</h2>
        <p class="meta-line">预计 ${durationShort(mins)} · ${esc(bed)}–${esc(wake)} · ${autoBed ? (bgRecording ? '本机后台守夜中，到点自动结束' : `到 ${esc(bed)} 自动开始，${esc(wake)} 自动结束`) : '手动开始'}</p>
      </div>
      <div class="start-actions">
        <button class="btn btn-primary" data-action="preflight" ${bgRecording ? 'disabled' : ''}>${icon('moon')} ${bgRecording ? '后台守夜中' : '开始今晚'}</button>
        <button class="btn btn-quiet" data-action="demo">示例报告</button>
      </div>
      <div class="status-line">
        <span class="status-item ${watchLatest ? 'on' : ''}"><i></i>${watchLatest ? '手表已连接' : '手表待同步'}</span>
        <span class="status-item ${sensor ? 'on' : ''}"><i></i>${sensor ? '卧室已连接' : '环境未连接'}</span>
        <span class="status-item ${autoBed ? 'on' : ''}"><i></i>${autoBed ? (bgRecording ? '后台正在守夜' : `${esc(bed)} 到点自动开始`) : '到点自动开始已关闭'}</span>
        <span class="status-item ${autoWatch ? 'on' : ''}"><i></i>${autoWatch ? '手表入睡后自动记录' : '手表自动记录关闭'}</span>
        <span class="status-item ${wechatAuto && wechatReady ? 'on' : ''}"><i></i>${wechatAuto ? (wechatReady ? '报告自动发微信' : '微信桥未就绪') : '手动发微信'}</span>
      </div>
      ${background && background.ok === false ? `<p class="fineprint">后台守夜服务未连接：${esc(background.error || '本机服务未就绪')}</p>` : ''}
    </article>

    <div class="home-panels">
      <article class="card latest-card">
        <div class="card-head">
          <span class="section-kicker">上一晚</span>
          ${latest ? `<a class="text-link" href="#/report/${esc(latest.id)}">完整报告 ${icon('arrow')}</a>` : ''}
        </div>
        ${latest ? `
          <div class="latest-main">
            <div class="latest-score">
              <b>${score ?? '--'}</b>
              <span>${esc(latest.score?.grade || '待分析')}</span>
            </div>
            <div class="latest-facts">
              <div><b>${formatClock((latest.metrics?.tstMin || 0) * 60)}</b><span>${latest.watch ? '手表睡眠' : '估算睡眠'}</span></div>
              <div><b>${pct(latest.metrics?.snoreRatio)}</b><span>打鼾占比</span></div>
              <div><b>${eventCount}</b><span>声音事件</span></div>
              <div><b>${latestConf ? `${latestConf.levelName} · ${latestConf.score}` : qualityLabel(latest.quality)}</b><span>可信度</span></div>
            </div>
          </div>
          <p class="latest-summary">${esc(latest.score?.summary || '')}</p>
        ` : `
          <div class="empty-inline">
            <p>第一晚还空着。</p>
            <button class="text-link" data-action="demo">看一份示例报告 ${icon('arrow')}</button>
          </div>
        `}
      </article>

      <article class="card device-card">
        <div class="card-head">
          <span class="section-kicker">设备与联动</span>
          <span class="head-tools">${helpDot('watch', '关于手表联动与自动记录')}${helpDot('wechat', '关于微信报告')}</span>
        </div>
        <div class="info-rows">
          <div class="info-row">
            <span>手表</span>
            <b>${watchLatest ? `已同步 · ${esc(watchLatest.day)} · ${formatClock((watchLatest.durationMin || 0) * 60)}` : (bridgeOff ? '本地桥未运行' : '在 Mi Fitness 同步后读取')}</b>
          </div>
          <div class="info-row">
            <span>卧室</span>
            <b>${envLine}${lightSensor ? ` · ${esc(lightSensor.lux)} lux` : ''}</b>
          </div>
          <div class="info-row">
            <span>微信</span>
            <b>${wechatReady ? (wechatAuto ? '每晚报告完成后自动发送' : '在报告页手动发送') : '本机微信桥未连接或未登录'}</b>
          </div>
        </div>
        <div class="card-foot">
          <button class="text-link" data-action="edit-env">调整环境</button>
          <button class="text-link" data-action="weather">${settings.weather ? '刷新天气' : '获取室外天气'}</button>
          ${installAvailable ? `<button class="text-link" data-action="install">安装到桌面</button>` : ''}
        </div>
        ${settings.weather ? `<p class="fineprint">${esc(weatherLine(settings.weather))}</p>` : ''}
      </article>
    </div>

    <footer class="page-foot">
      <span>睡眠参考工具，不用于医疗诊断。</span>
      <button class="text-link" data-action="about">关于眠声</button>
    </footer>
  </section>`;
}

function envRow(key, ico, comps) {
  const c = comps[key] || {};
  if (!c || c.score === null || c.score === undefined) {
    return `<div class="env-row"><span class="env-ico">${icon(ico)}</span><div class="env-main"><b>${esc(c.name || key)}</b><div class="env-bar"><i style="width:0%"></i></div></div><div class="env-val"><b class="muted">--</b><span>未记录</span></div></div>`;
  }
  return `<div class="env-row">
    <span class="env-ico">${icon(ico)}</span>
    <div class="env-main"><b>${esc(c.name)} · <span class="muted">${esc(c.target)}</span></b><div class="env-bar"><i style="width:${c.score}%"></i></div></div>
    <div class="env-val"><b>${esc(c.value)}<span class="unit"> ${esc(c.unit)}</span></b><span>${c.score} 分</span></div>
  </div>`;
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
  const conf = quality.confidenceDetails || null;
  const envMeasured = report.environment?.measured || {};
  const subjective = report.subjective;
  const confirmation = report.comparison;
  const watch = report.watch;
  const fusion = report.fusion;
  const stageSummary = report.stageSummary;
  const watchNotice = report.watchNotice;
  const watchError = report.integrationErrors?.watch;
  const dist = disturbancesOf(report);
  const lightSrc = report.environment?.source?.light;
  const tempSrc = report.environment?.source?.tempHumidity;

  const metricCard = (label, value, unit, sub, tone = '', ico = 'clock', help = '') => `
    <div class="metric ${tone}">
      <span class="metric-label">${icon(ico)} ${label}${help ? helpDot(help, `${label}说明`) : ''}</span>
      <div class="metric-value">${value}${unit ? `<small>${unit}</small>` : ''}</div>
      <div class="metric-sub">${sub}</div>
    </div>`;

  const confLevel = conf?.level || quality.confidence || 'low';
  const factors = conf?.factors || [];
  const eventCount = report.events?.length || 0;
  const confLine = conf
    ? `数据 ${conf.factors.find((f) => f.key === 'data')?.score ?? '--'}/${conf.factors.find((f) => f.key === 'data')?.weight ?? '--'} · 识别 ${conf.recognizer.mode === 'personal-model' ? '规则 + 个人模型' : '规则基线'} · 时序 ${conf.timing.source === 'sound-only' ? '仅声音' : '手表 + 声音'}`
    : '按数据完整度、信号质量、识别依据和时序依据综合评估。';

  return `
  <div class="report-page">
    <div class="report-head">
      <div>
        <span class="eyebrow">${isDemo ? '示例报告 · 非真实记录' : '睡眠报告'}</span>
        <h1>${dayLabel(report.startedAt)} · 睡眠总结</h1>
        <p>${fmtTime(report.startedAt)}–${fmtTime(report.endedAt)} · 卧床 ${formatClock(report.durationSec)} · ${eventCount} 个声音事件${watch ? ` · 与手表重合 ${fusion?.overlapMin ?? '--'} 分钟` : ''}</p>
      </div>
      <div class="report-actions">
        <button class="btn btn-sm btn-primary" data-action="push-report" data-id="${esc(report.id)}">${icon('send')} 发到微信</button>
        ${isDemo ? '' : `<button class="btn btn-sm btn-quiet" data-action="checkin" data-id="${esc(report.id)}">${icon('heart')} 体感</button>`}
        ${isDemo ? `<button class="btn btn-sm btn-quiet" data-action="preflight">开始我的今晚</button>` : `<button class="icon-btn danger" data-action="delete-session" data-id="${esc(report.id)}" aria-label="删除这条记录" title="删除">${icon('trash')}</button>`}
      </div>
    </div>

    <section class="card report-hero quiet-hero">
      <div class="score-block">${scoreRing(total)}<span class="score-grade">${esc(score.grade || '待分析')}</span></div>
      <div class="report-summary">
        <h2>${esc(score.summary || '这一晚已经记录完成。')}</h2>
        <div class="report-facts">
          <div class="report-fact"><b>${formatClock((m.tstMin || 0) * 60)}</b><span>${watch ? '手表睡眠时长' : '估算睡眠时长'}</span></div>
          <div class="report-fact"><b>${m.awakenings ?? '--'}</b><span>${watch ? '手表夜醒' : '持续夜醒'}</span></div>
          <div class="report-fact"><b>${m.snoreMin ?? 0}<small>分</small></b><span>打鼾</span></div>
          <div class="report-fact"><b>${dist.noise.count}<small>次</small></b><span>${dist.noise.frequent ? '频繁异响' : '异响'}</span></div>
        </div>
      </div>
    </section>

    <section class="metric-grid">
      ${metricCard('睡眠效率', pct(m.sleepEfficiency), '', watch ? '手表睡眠 ÷ 手表卧床' : '估算睡眠 ÷ 卧床')}
      ${metricCard('打鼾占比', pct(m.snoreRatio), '', `约 ${m.snoreMin ?? 0} 分钟 · ${dist.snore.count} 段`, m.snoreRatio > 0.25 ? 'warn' : '', 'noise', 'noise')}
      ${metricCard('异常声响', dist.noise.frequent ? '频繁' : dist.noise.present ? '偶有' : '未发现', '', `${dist.noise.count} 次 · 约 ${dist.noise.totalMin} 分钟`, dist.noise.frequent ? 'warn' : '', 'wave', 'noise')}
      ${metricCard('呼吸包络', m.breathingBpm ?? '--', '次/分', m.breathingRange ? `响度周期 ${m.breathingRange[0]}–${m.breathingRange[1]} · 非呼吸测量` : '安静片段不足 · 非呼吸测量', '', 'wave')}
      ${metricCard('睡眠参考分', total ?? '--', '分', isDemo ? '示例，仅作界面演示' : '用于和自己的趋势比较', scoreTone(total), 'spark', 'score')}
    </section>

    <div class="report-grid">
      <div class="report-col main-col">
        <article class="card timeline-card">
          <div class="card-head">
            <div><span class="section-kicker">整夜状态</span><h2>${watch ? '手表分期与声音事件' : '这一夜的声音'}</h2></div>
            <span class="head-tools">${helpDot('confidence', '状态图与可信度怎么读')}<span class="tag">${esc(conf?.levelName ? `${conf.levelName}可信` : qualityLabel(quality))}</span></span>
          </div>
          ${watch ? `
            <div class="watch-block">
              <div class="watch-block-head"><span>${icon('heart')} 手表分期</span><span>${esc(watch.source === 'demo_watch' ? '示例数据' : 'Mi Fitness')} · ${formatClock(watch.durationMin * 60)}</span></div>
              ${watchTimeline(report.watchTimeline || [], report.startedAt, report.durationSec)}
              <div class="legend">${['deep', 'light', 'rem', 'awake'].map((k) => `<span class="legend-item" style="color:${WATCH_STAGES[k].color}"><i></i>${WATCH_STAGES[k].name}</span>`).join('')}</div>
            </div>
            <div class="timeline-label">声音事件</div>
          ` : ''}
          <div class="timeline-wrap">${timeline(report.segments, report.startedAt, report.durationSec)}</div>
          <div class="legend">
            ${['quiet', 'snore', 'movement', 'noise', 'voice'].map((k) => `<span class="legend-item" style="color:${LABELS[k].color}"><i></i>${LABELS[k].name}</span>`).join('')}
          </div>
          ${!watch && (watchNotice || watchError) ? `<p class="inline-note">${icon('heart')}<span>${watchError ? `未取到手表数据：${esc(watchError)}。声音报告仍可用。` : watchNotice.code === 'no_match' ? `手表记录与本次录音重合不足，未融合。` : '最近没有手表记录。先同步 Mi Fitness。'}</span>${helpDot('watch', '手表融合说明')}</p>` : ''}
        </article>

        <article class="card noise-card">
          <div class="card-head">
            <div><span class="section-kicker">声环境</span><h2>分贝时间分布</h2></div>
            ${envMeasured.leqDba ? `<span class="tag">平均 ${esc(envMeasured.leqDba)} · 峰值 ${esc(envMeasured.maxDba)} dB(A)</span>` : ''}
          </div>
          ${noiseChart(report.noiseSeries || [], report.startedAt, report.durationSec)}
        </article>

        <article class="card events-card">
          <div class="card-head">
            <div><span class="section-kicker">时段</span><h2>打鼾与异常声响</h2></div>
            ${helpDot('noise', '异响与频繁的判断口径')}
          </div>
          <div class="event-summary-row">
            <div class="event-type"><i style="background:${LABELS.snore.color}"></i><span>打鼾</span></div>
            <div class="event-val"><b>${dist.snore.present ? `有 · 约 ${dist.snore.totalMin} 分钟` : '未发现'}</b><span>占睡眠 ${pct(m.snoreRatio)}${dist.snore.longestSec ? ` · 最长一段 ${Math.round(dist.snore.longestSec / 60)} 分钟` : ''}</span></div>
            <div class="event-periods">${periodsFor(report, dist.snore.periods)}</div>
          </div>
          <div class="event-summary-row">
            <div class="event-type"><i style="background:${LABELS.noise.color}"></i><span>环境声 / 人声</span></div>
            <div class="event-val"><b>${dist.noise.frequent ? '频繁' : dist.noise.present ? '偶有' : '无'} · ${dist.noise.count} 次 · 约 ${dist.noise.totalMin} 分钟</b><span>频繁口径：≥3 次，或累计 ≥10 分钟</span></div>
            <div class="event-periods">${periodsFor(report, dist.noise.periods)}</div>
          </div>
        </article>

        <article class="card advice-card">
          <div class="card-head"><div><span class="section-kicker">建议</span><h2>今晚只改一件事</h2></div></div>
          <div class="advice-list">
            ${advice.map((a) => `<div class="advice ${esc(a.tone)}"><span class="advice-mark">${a.tone === 'good' ? '✓' : a.tone === 'warn' ? '!' : 'i'}</span><div><h4>${esc(a.title)}</h4><p>${esc(a.text)}</p></div></div>`).join('')}
          </div>
        </article>
      </div>

      <div class="report-col side-col">
        <article class="card confidence-card">
          <div class="card-head">
            <div><span class="section-kicker">可信度</span><h2>${conf ? `${conf.levelName} · ${conf.score}/100` : qualityLabel(quality)}</h2></div>
            ${helpDot('confidence', '可信度如何计算')}
          </div>
          ${factors.length ? `
            <div class="factor-list">
              ${factors.map((f) => `<div class="factor-row">
                <div class="factor-top"><span>${esc(f.name)}</span><b>${f.score}/${f.weight}</b></div>
                <div class="factor-bar"><i style="width:${Math.max(0, Math.min(100, (f.score / f.weight) * 100))}%"></i></div>
              </div>`).join('')}
            </div>
          ` : `<p class="fineprint">${confLine}</p>`}
          ${conf ? `<p class="fineprint">${conf.recognizer.mode === 'personal-model'
            ? `已启用个人声音模型：样本外 macro-F1 ${conf.recognizer.cvMacroF1}，实际改写 ${Math.round(conf.recognizer.modelShare * 100)}% 的秒。`
            : '当前为规则基线，未使用个人训练模型。'}</p>` : ''}
          ${conf ? `<p class="fineprint">${esc(conf.timing.note)}</p>` : ''}
          <button class="text-link" data-action="help" data-help="confidence">看计算方式 ${icon('arrow')}</button>
        </article>

        ${watch ? `<article class="card watch-card">
          <div class="card-head">
            <div><span class="section-kicker">手表睡眠</span><h2>深睡 ${watch.stages?.deep ?? '--'} 分钟</h2></div>
            <span class="tag">${esc(watch.source === 'demo_watch' ? '示例' : 'Mi Fitness')}</span>
          </div>
          <div class="watch-stats">
            ${['deep', 'light', 'rem', 'awake'].map((k) => `<div class="watch-stat" style="--stage:${WATCH_STAGES[k].color}"><b>${watch.stages?.[k] ?? 0}<small>分</small></b><span>${WATCH_STAGES[k].name}</span></div>`).join('')}
          </div>
          <div class="watch-vitals">
            <span><b>${watch.avgHr ?? '--'}</b> 平均心率</span>
            <span><b>${watch.avgSpo2 ?? '--'}%</b> 平均血氧</span>
            <span><b>${watch.avgBreath ?? '--'}</b> 呼吸/分</span>
            <span><b>${watch.efficiency ?? '--'}%</b> 效率</span>
          </div>
          <p class="fineprint">${fusion?.mode === 'overlap'
            ? `时长为重合段的估算；录音覆盖了手表睡眠的 ${Math.round((fusion.sessionCovered || 0) * 100)}%。`
            : `时长、分期与生命体征来自手表；打鼾、体动和环境声来自麦克风。`}</p>
        </article>` : ''}

        <details class="card more-details">
          <summary><span class="section-kicker">更多</span><span>环境、呼吸与明细</span><span class="chev">+</span></summary>
          <div class="more-body">
            <div class="subsection">
              <h3>声环境口径</h3>
              ${envMeasured.leqDba ? `<p class="fineprint">估算平均 ${envMeasured.leqDba} dB(A)，峰值 ${envMeasured.maxDba} dB(A)，安静片段均值；分贝时间分布见上方卡片。</p>` : '<p class="fineprint">没有足够的声压数据。</p>'}
            </div>
            <div class="subsection">
              <h3>卧室环境 ${env.score !== null && env.score !== undefined ? `<small>${env.score} 分 · ${esc(env.grade || '')}</small>` : ''}</h3>
              <div class="env-list">
                ${envRow('noise', 'noise', comps)}
                ${envRow('temp', 'thermometer', comps)}
                ${envRow('humidity', 'droplet', comps)}
                ${envRow('co2', 'wind', comps)}
                ${envRow('light', 'sun', comps)}
              </div>
              ${report.environment?.tempStats ? `<p class="detail-note">整夜温度 ${report.environment.tempStats.min}–${report.environment.tempStats.max}°C，平均 ${report.environment.tempStats.avg}°C${report.environment.humidityStats ? `；湿度 ${report.environment.humidityStats.min}–${report.environment.humidityStats.max}%，平均 ${report.environment.humidityStats.avg}%` : ''}。${tempSrc ? `来自 ${esc(tempSrc.name || '米家温湿度计')}（${esc(roomLabel(tempSrc.room))}）。` : ''}</p>` : ''}
              ${lightSrc ? `<p class="detail-note">睡前光照${comps.light?.value != null ? ` ${esc(comps.light.value)} lux` : ''}来自 ${esc(lightSrc.name || '米家人在传感器')}${lightSrc.room ? `（${esc(roomLabel(lightSrc.room))}）` : ''}，取开始守夜后记录到的最低值（关灯后）。${lightSrc.room && !/(bed|卧室|主卧|次卧|客卧)/i.test(lightSrc.room) ? ' 它不在卧室时，这个值只代表传感器所在房间。' : ''}</p>` : ''}
              ${envMeasured.leqDba ? `<p class="detail-note">环境分里的夜间噪音取安静片段，已排除本人鼾声；鼾声单独计入睡眠参考分。</p>` : ''}
              ${weather ? `<p class="detail-note">室外 ${esc(weather.label)}，${esc(weather.tempMin)}–${esc(weather.tempMax)}°C，湿度 ${esc(weather.humidity)}%。仅作背景参考。</p>` : ''}
              <button class="text-link" data-action="edit-env">调整环境记录</button>
            </div>
            <div class="subsection">
              <h3>包络周期与体感</h3>
              <div class="breath-inline"><b>${m.breathingBpm ?? '--'}</b><span>次 / 分钟</span>${m.breathingRange ? `<em>常见 ${m.breathingRange[0]}–${m.breathingRange[1]}</em>` : ''}</div>
              ${breathSpark(report.breathSeries || [])}
              <p class="detail-note">从安静片段的响度起伏估周期，不是呼吸频率测量。说话、风扇和宠物声都会干扰。</p>
              ${subjective ? `<p class="detail-note">晨起精神 ${subjective.feel}/5${subjective.recalledWake != null ? ` · 记得夜醒 ${subjective.recalledWake} 次` : ''}${subjective.note ? ` · ${esc(subjective.note)}` : ''}${confirmation ? `<br>${esc(confirmation.text)}` : ''}</p>` : `<p class="detail-note">还没有补记体感。<button class="text-link" data-action="checkin" data-id="${esc(report.id)}">补一句</button></p>`}
            </div>
            ${clips.length ? `<div class="subsection"><h3>声音片段</h3><div class="clips">${clips.map((c) => `<div class="clip-row"><button class="icon-btn" data-action="play-clip" data-clip="${esc(c.id)}" aria-label="播放片段">${icon('play')}</button><div class="clip-meta"><b>${esc(c.label)}</b><span>${fmtTime(c.at)} · ${Math.round(c.durationSec)} 秒</span></div></div>`).join('')}</div></div>` : ''}
            ${quality.flags?.length || quality.confidence !== 'high' ? `<div class="subsection"><h3>记录质量</h3><p class="detail-note">${esc(quality.flags?.length ? (quality.flags.includes('short') ? '记录不足 3 小时，时长与连续性指标参考性有限。' : quality.flags.includes('gaps') ? '有一段音频缺失，时长可能被低估。' : quality.flags.includes('mic_quiet') ? '麦克风几乎收不到声音，可能被遮挡或离得太远。' : quality.flags.includes('clipping') ? '有持续削波，可能是风直吹麦克风。' : quality.flags.includes('noisy') ? '环境整体偏吵，可能掩盖较轻的声音。' : '数据完整度一般。') : '数据完整度一般。')}</p></div>` : ''}
            <button class="text-link" data-action="methodology">评分、模型与边界 ${icon('arrow')}</button>
          </div>
        </details>
      </div>
    </div>

    <footer class="page-foot">
      <span>${isDemo ? '这是合成示例，不代表真实的一晚。' : '数字是估算，不是诊断。'}${watch ? ' 手表分期亦为消费级算法。' : ' 仅凭声音不能区分深睡、浅睡和 REM。'}</span>
      <button class="text-link" data-action="methodology">方法与边界</button>
    </footer>
  </div>`;
}

export function renderHistory({ sessions }) {
  const list = sessions.filter((s) => s.score?.total).sort((a, b) => b.startedAt - a.startedAt);
  if (!list.length) {
    return `
    <section class="home-simple">
      <header class="page-intro"><span class="eyebrow">历史</span><h1>还没有夜晚可以比较。</h1><p class="lede">连续记录几晚后，趋势比单晚分数更有意义。</p></header>
      <div class="card empty">
        <h3>第一晚还没发生</h3>
        <p>今晚把手机放床头，明早这里就会出现第一条记录。也可以先看一份示例。</p>
        <div class="empty-actions"><button class="btn btn-primary" data-action="preflight">开始今晚</button><button class="btn btn-quiet" data-action="demo">示例报告</button></div>
      </div>
    </section>`;
  }
  const recent = list.slice(0, 7);
  const avg = Math.round(recent.reduce((a, s) => a + s.score.total, 0) / recent.length);
  const avgDur = recent.reduce((a, s) => a + (s.metrics?.tstMin || 0), 0) / recent.length;
  const avgEff = recent.reduce((a, s) => a + (s.metrics?.sleepEfficiency || 0), 0) / recent.length;
  return `
  <div class="history-page">
    <header class="report-head">
      <div><span class="eyebrow">历史</span><h1>睡眠趋势</h1><p>最近 ${list.length} 晚 · 只和自己的变化比较</p></div>
      <button class="btn btn-sm btn-primary" data-action="preflight">${icon('moon')} 开始今晚</button>
    </header>
    <div class="history-layout">
      <div class="settings-col">
        <article class="card trend-card">
          <div class="card-head"><div><span class="section-kicker">近 14 晚</span><h2>分数在往哪走</h2></div></div>
          <div class="trend-stats">
            <div class="trend-stat"><b>${avg}</b><span>近 7 晚均分</span></div>
            <div class="trend-stat"><b>${avgDur ? formatClock(avgDur * 60) : '--'}</b><span>平均睡眠</span></div>
            <div class="trend-stat"><b>${avgEff ? pct(avgEff) : '--'}</b><span>平均效率</span></div>
          </div>
          ${historyChart(list)}
          <p class="fineprint">每个点是一晚。短期波动很常见，连续两周的方向更值得看。</p>
        </article>
        <article class="card">
          <div class="card-head"><div><span class="section-kicker">全部记录</span><h2>夜晚清单</h2></div><span class="tag">${list.length} 晚</span></div>
          <div class="night-list">
            ${list.map((s) => {
              const tags = [];
              if (s.watch) tags.push('<span class="tag">手表</span>');
              if (s.metrics?.snoreRatio > 0.1) tags.push('<span class="tag gold">打鼾</span>');
              if (s.disturbances?.noise?.frequent) tags.push('<span class="tag warn">异响偏多</span>');
              if (!tags.length) tags.push('<span class="tag">平稳</span>');
              return `<a class="night-row" href="#/report/${esc(s.id)}">
                <div class="night-score">${s.score.total}</div>
                <div class="night-main"><b>${dayLabel(s.startedAt)} · ${esc(s.score.grade)}</b><span>${fmtTime(s.startedAt)}–${fmtTime(s.endedAt)} · 睡眠 ${formatClock((s.metrics?.tstMin || 0) * 60)} · 打鼾 ${pct(s.metrics?.snoreRatio)}</span></div>
                <div class="night-tags">${tags.join('')}</div>
              </a>`;
            }).join('')}
          </div>
        </article>
      </div>
      <div class="settings-col">
        <article class="card">
          <div class="card-head"><span class="section-kicker">最近一晚</span><span class="tag">${sessions[0]?.id === list[0].id ? '最新' : '有分数'}</span></div>
          <div class="latest-score compact"><b>${list[0].score.total}</b><span>${esc(list[0].score.grade)}</span></div>
          <p class="fineprint">${esc(list[0].score.summary || '')}</p>
          <div class="home-panels single">
            <div class="mini-facts"><b>${list[0].metrics?.awakenings ?? '--'}</b><span>夜醒</span></div>
            <div class="mini-facts"><b>${pct(list[0].metrics?.snoreRatio)}</b><span>打鼾占比</span></div>
            <div class="mini-facts"><b>${list[0].metrics?.breathingBpm ?? '--'}</b><span>呼吸/分</span></div>
          </div>
          <a class="text-link" href="#/report/${esc(list[0].id)}">打开报告 ${icon('arrow')}</a>
        </article>
        <article class="card">
          <div class="card-head"><span class="section-kicker">数据与隐私</span>${helpDot('privacy', '关于本机数据与隐私')}</div>
          <p class="fineprint">记录只存在这台设备的浏览器里。没有账号、云端同步或分析 SDK。</p>
          <div class="card-foot"><button class="text-link" data-action="export">导出记录</button><a class="text-link" href="#/settings">数据设置 ${icon('arrow')}</a></div>
        </article>
      </div>
    </div>
  </div>`;
}

function switchControl(setting, checked, label) {
  return `<label class="switch"><input type="checkbox" data-setting="${setting}" aria-label="${esc(label)}" ${checked ? 'checked' : ''}><i></i></label>`;
}

export function renderSettings({ settings, installAvailable, integrations, mijia, watch, model = null, samples = null, wechat = null, background = null }) {
  const s = settings;
  const sensor = s.useMijia && mijia?.ok ? mijia.sensor : null;
  const lightSensor = s.useMijia && mijia?.ok ? mijia.light : null;
  const latestWatch = s.useWatchSleep && watch?.ok ? watch.records?.[0] : null;
  const bridge = integrations?.ok && integrations.available !== false;
  const bridgeChecked = !!integrations;
  const training = model?.training || null;
  const sampleCount = samples ? Object.values(samples.perClass || {}).reduce((a, b) => a + b, 0) : null;
  const wechatReady = !!(wechat?.ok && wechat?.configured);
  const autoBed = s.autoStartAtBedtime !== false;
  return `
  <div class="settings-page">
    <header class="page-intro">
      <span class="eyebrow">设置</span>
      <h1>按你的习惯来。</h1>
      <p class="lede">改动自动保存在本机。长说明都收在旁边的感叹号里。</p>
    </header>
    <div class="settings-simple">
      <article class="card">
        <div class="card-head"><div><span class="section-kicker">作息</span><h2>睡眠窗口</h2></div>${helpDot('schedule', '关于睡眠窗口')}</div>
        <div class="field-grid">
          <div class="field"><label for="set-bed">通常上床</label><input id="set-bed" type="time" value="${esc(s.targetBedtime)}" data-setting="targetBedtime"></div>
          <div class="field"><label for="set-wake">通常起床</label><input id="set-wake" type="time" value="${esc(s.targetWake)}" data-setting="targetWake"></div>
        </div>
        <p class="fineprint">预计今晚 ${durationShort(scheduleMinutes(s.targetBedtime, s.targetWake))} · ${autoBed ? '后台自动开始，起床自动结束' : '仅手动开始'}</p>
        <div class="setting-row" style="border-top:1px solid var(--line);margin-top:4px">
          <div class="setting-copy"><b>到睡眠窗口自动开始</b><span>由本机后台守夜：到 ${esc(s.targetBedtime)} 自动开始，到 ${esc(s.targetWake)} 自动结束并生成报告。${background?.recording ? '正在守夜。' : ''}</span></div>
          <div class="setting-control">${switchControl('autoStartAtBedtime', autoBed, '到睡眠窗口自动开始')}</div>
        </div>
        ${background && background.ok === false ? `<p class="fineprint">后台守夜服务未连接：${esc(background.error || '本机服务未就绪')}</p>` : ''}
      </article>

      <article class="card">
        <div class="card-head"><div><span class="section-kicker">卧室</span><h2>环境</h2></div><button class="btn btn-sm btn-quiet" data-action="weather">${icon('cloud')} ${s.weather ? '刷新天气' : '获取天气'}</button></div>
        <div class="field-grid">
          <div class="field"><label for="set-temp">温度</label><div class="input-with-unit"><input id="set-temp" type="number" inputmode="decimal" min="5" max="40" step="0.5" value="${s.tempC ?? ''}" placeholder="18.5" data-setting="tempC"><span>°C</span></div></div>
          <div class="field"><label for="set-hum">相对湿度</label><div class="input-with-unit"><input id="set-hum" type="number" inputmode="numeric" min="0" max="100" step="1" value="${s.humidity ?? ''}" placeholder="50" data-setting="humidity"><span>%</span></div></div>
          <div class="field"><label for="set-co2">二氧化碳（可选）</label><div class="input-with-unit"><input id="set-co2" type="number" inputmode="numeric" min="300" max="5000" step="10" value="${s.co2 ?? ''}" placeholder="780" data-setting="co2"><span>ppm</span></div></div>
          <div class="field"><label for="set-lux">睡前光照（可选）</label><div class="input-with-unit"><input id="set-lux" type="number" inputmode="decimal" min="0" max="2000" step="0.1" value="${s.lightLux ?? ''}" placeholder="1" data-setting="lightLux"><span>lux</span></div></div>
        </div>
        <div class="field compact-field"><label for="set-place">房间标签（可选）</label><input id="set-place" type="text" maxlength="24" value="${esc(s.locationName || '')}" placeholder="家 · 主卧" data-setting="locationName"></div>
        <p class="fineprint">${s.weather ? esc(weatherLine(s.weather)) : '没有室外天气数据。'} · ${s.weatherEnabled ? '天气仅在点按钮时获取' : '主动定位已关闭'}</p>
      </article>

      <article class="card">
        <div class="card-head">
          <div><span class="section-kicker">数据源</span><h2>米家与手表</h2></div>
          <span class="head-tools">${helpDot('watch', '手表与音箱的接入边界')}<button class="btn btn-sm btn-quiet" data-action="refresh-integrations">${icon('refresh')} 刷新</button></span>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>米家温湿度计</b><span>${sensor ? `${esc(sensor.name)} · ${esc(roomLabel(sensor.room))} · ${esc(sensor.temperatureC)}°C / ${esc(sensor.humidity)}%` : bridge ? '等待读数；可在上方手动填写' : '本地桥未运行，使用手动值'}</span></div>
          <div class="setting-control">${switchControl('useMijia', s.useMijia, '使用米家温湿度计')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>人在传感器 · 光照</b><span>${lightSensor ? `${esc(lightSensor.name)} · ${esc(roomLabel(lightSensor.room))} · ${esc(lightSensor.lux)} lux` : '没有可用读数时按手动值'}</span></div>
          <div class="setting-control"><span class="tag ${lightSensor ? 'teal' : ''}">${lightSensor ? '在线' : '未读数'}</span></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>Mi Fitness 手表</b><span>${latestWatch ? `最近记录 ${fmtTime(latestWatch.bedtime * 1000, true)}–${fmtTime(latestWatch.wakeUp * 1000)} · 睡眠 ${formatClock((latestWatch.durationMin || 0) * 60)} · 深睡 ${latestWatch.stages?.deep ?? '--'} 分` : bridge ? '还没有记录，先在 Mi Fitness 同步' : '本地桥未运行'}</span></div>
          <div class="setting-control">${switchControl('useWatchSleep', s.useWatchSleep, '使用手表睡眠数据')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>手表入睡后自动记录</b><span>云端出现刚开始的睡眠记录时自动开录；要求本页在前台、麦克风已授权。默认关闭，避免意外录音。</span></div>
          <div class="setting-control">${switchControl('autoRecordWithWatch', s.autoRecordWithWatch, '手表入睡后自动开始记录')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>微信睡眠报告</b><span>${wechatReady ? '本机微信桥已就绪，PNG 状态图与总结发给已配对用户' : '尚未连接本机微信桥；可在报告页手动重试'}</span></div>
          <div class="setting-control">${switchControl('autoPushWechat', s.autoPushWechat, '报告完成后自动发送到微信')}</div>
        </div>
        ${!bridgeChecked ? `<p class="fineprint">正在检查本地桥…</p>` : !bridge ? `<p class="fineprint">当前页面没有连接到本地眠声服务；用 start-sleep.cmd 或 HTTPS 入口访问同一台机器。</p>` : ''}
        <p class="fineprint">${s.weatherEnabled ? '定位天气已开启' : '定位天气已关闭'} · <button class="text-link" data-action="watch-help">同步与授权说明</button></p>
      </article>

      <article class="card">
        <div class="card-head"><div><span class="section-kicker">声音识别</span><h2>个人声音模型</h2></div>${helpDot('model', '关于个人声音模型')}</div>
        <div class="setting-row">
          <div class="setting-copy"><b>${model ? (model.usable ? '模型已就绪' : '模型样本外表现不足') : '还没有个人模型'}</b><span>${model && training ? `${training.samples} 段样本 · 样本外 macro-F1 ${training.cvMacroF1} · 准确率 ${Math.round(training.cvAccuracy * 100)}%` : '用几段自己的打鼾、人声和环境声训练一个本地小分类器'}</span></div>
          <div class="setting-control"><button class="btn btn-sm btn-quiet" data-action="open-model">${model ? '查看 / 重训' : '开始训练'}</button></div>
        </div>
        ${model ? `<div class="setting-row"><div class="setting-copy"><b>使用个人模型参与识别</b><span>只在置信度足够时覆盖规则标签；关闭后回到纯规则。</span></div><div class="setting-control">${switchControl('soundModelEnabled', s.soundModelEnabled !== false, '使用个人声音模型')}</div></div>` : ''}
        <div class="setting-row">
          <div class="setting-copy"><b>保留声音片段</b><span>事件前后约 9 秒，8 kHz，最多 ${s.maxClips || 8} 段；默认关闭。</span></div>
          <div class="setting-control">${switchControl('keepClips', s.keepClips, '保留声音片段')}</div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><b>麦克风测试</b><span>说一句话或制造一点声音，确认电平和频带正常。</span></div>
          <div class="setting-control"><button class="btn btn-sm btn-quiet" data-action="mic-test">${icon('mic')} 测试 5 秒</button></div>
        </div>
        <div id="mic-test-panel" hidden>
          <div class="mic-meter"><i id="mic-meter-fill"></i></div>
          <div class="mic-test-row"><span class="tiny muted" id="mic-test-text">等待麦克风…</span><button class="link-btn" data-action="mic-test-stop">停止</button></div>
        </div>
        <details class="advanced">
          <summary>高级 · 声压校准与开关</summary>
          <div class="setting-row">
            <div class="setting-copy"><b>声压校准偏移</b><span>默认 95 dB；有参考声级计才需要调整。</span></div>
            <div class="setting-control"><div class="input-with-unit narrow"><input type="number" min="70" max="120" step="1" value="${s.splOffset}" data-setting="splOffset"><span>dB</span></div></div>
          </div>
          <div class="setting-row">
            <div class="setting-copy"><b>允许主动获取室外天气</b><span>仅在点「获取天气」时定位并请求 Open-Meteo。</span></div>
            <div class="setting-control">${switchControl('weatherEnabled', s.weatherEnabled, '允许主动获取天气')}</div>
          </div>
        </details>
        ${model && training?.warning ? `<p class="inline-note">${icon('info')}<span>${esc(training.warning)}</span></p>` : ''}
        ${sampleCount != null && !model ? `<p class="fineprint">已采集 ${sampleCount} 段样本。</p>` : ''}
      </article>

      <article class="card">
        <div class="card-head"><div><span class="section-kicker">数据</span><h2>本机数据与关于</h2></div>${helpDot('privacy', '关于隐私与数据')}</div>
        <div class="card-foot">
          <button class="btn btn-sm btn-quiet" data-action="export">${icon('download')} 导出记录</button>
          <button class="btn btn-sm btn-quiet" data-action="clear-data">${icon('trash')} 清空全部</button>
          ${installAvailable ? `<button class="btn btn-sm btn-quiet" data-action="install">${icon('phone')} 安装到桌面</button>` : ''}
        </div>
        <div class="card-foot plain">
          <button class="text-link" data-action="about">使用说明与边界</button>
          <button class="text-link" data-action="methodology">评分、模型与置信度</button>
          <button class="text-link" data-action="privacy">隐私说明</button>
        </div>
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
    <div class="sleep-tip">插电 · 屏幕常亮 · 麦克风不要被遮挡；轻触空白处可熄灯。</div>
  </div>`;
}

function emptyReport() {
  return `<div class="report-head"><div><span class="eyebrow">报告</span><h1>还没有报告</h1><p>完成一晚记录，或先打开示例报告。</p></div></div>
  <div class="card empty"><h3>夜晚还没被记录</h3><p>把手机放床头，点「开始今晚」。也可以先看一份示例。</p><div class="empty-actions"><button class="btn btn-primary" data-action="preflight">开始今晚</button><button class="btn btn-quiet" data-action="demo">示例报告</button></div></div>`;
}

export { durationShort, dayLabel, scoreTone };
