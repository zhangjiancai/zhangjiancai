/* scoring.js — 睡眠参考分 + 卧室环境分 + 可执行建议。
 *
 * 分数由「时长 / 效率 / 连续性 / 打鼾 / 环境」五块组成，100 分制。
 * 它不是 PSG，也不是诊断工具；目的是把一晚的声音线索变成可比较的趋势。
 */
import { clamp } from './dsp.js';

const DURATION_MAX = 30;
const EFFICIENCY_MAX = 25;
const CONTINUITY_MAX = 20;
const SNORE_MAX = 15;
const ENV_MAX = 10;

export function sleepScore(report) {
  const m = report.metrics || {};
  const env = environmentScore(report.environment || {});
  const durationSec = Number.isFinite(m.durationSec) ? m.durationSec : 0;
  if (durationSec < 1800) {
    return { total: null, grade: '记录太短', gradeTone: 'muted', parts: {}, env, summary: '至少记录 30 分钟才能给出参考分。' };
  }
  if (!Number.isFinite(m.tstMin) || m.tstMin <= 0) {
    return {
      total: null, grade: '未检测到睡眠', gradeTone: 'muted', parts: {}, env,
      summary: '录音里没有检测到稳定睡眠片段，可能整夜清醒或声音持续干扰；这次不生成参考分。'
    };
  }

  const tst = Number.isFinite(m.tstMin) ? m.tstMin : 0;
  let duration;
  if (tst >= 450) duration = DURATION_MAX - 15 * clamp((tst - 540) / 180, 0, 1);
  else if (tst >= 360) duration = 18 + 12 * ((tst - 360) / 90);
  else if (tst >= 240) duration = 6 + 12 * ((tst - 240) / 120);
  else duration = 6 * clamp(tst / 240, 0, 1);

  const se = Number.isFinite(m.sleepEfficiency) ? m.sleepEfficiency : 0;
  const waso = Number.isFinite(m.wasoMin) ? m.wasoMin : 0;
  const awakenings = Number.isFinite(m.awakenings) ? m.awakenings : 0;
  const snoreRatio = Number.isFinite(m.snoreRatio) ? m.snoreRatio : 0;
  const efficiency = EFFICIENCY_MAX * clamp((se - 0.6) / 0.3, 0, 1);
  const wasoPenalty = 12 * clamp((waso - 20) / 100, 0, 1);
  const awakeningPenalty = 8 * clamp((awakenings - 1) / 5, 0, 1);
  const continuity = Math.max(0, CONTINUITY_MAX - wasoPenalty - awakeningPenalty);

  const snoreLimit = 0.4;
  let snore = SNORE_MAX * clamp(1 - Math.max(0, snoreRatio - 0.05) / (snoreLimit - 0.05), 0, 1);
  const longest = longestEvent(report.events, 'snore');
  if (longest > 10 * 60) snore = Math.max(0, snore - 2);

  // 环境完全没测时不白送分；按 0 计入并明确标成缺失，避免“没记录反而更好看”。
  const envPart = env.score === null || env.score === undefined ? 0 : env.score / 100 * ENV_MAX;
  let total = duration + efficiency + continuity + snore + envPart;
  total = Math.round(clamp(total, 1, 100));

  const parts = {
    duration: round1(duration),
    efficiency: round1(efficiency),
    continuity: round1(continuity),
    snore: round1(snore),
    environment: env.score === null || env.score === undefined ? null : round1(envPart)
  };

  const { grade, tone } = gradeFor(total);
  return {
    total,
    grade,
    gradeTone: tone,
    parts,
    env,
    summary: summarize(report, parts, total)
  };
}

function longestEvent(events, type) {
  if (!events || !events.length) return 0;
  return Math.max(0, ...events.filter((e) => e.type === type).map((e) => e.durationSec || 0));
}

function gradeFor(total) {
  if (total >= 90) return { grade: '睡得很好', tone: 'good' };
  if (total >= 80) return { grade: '整体不错', tone: 'good' };
  if (total >= 70) return { grade: '还算平稳', tone: 'ok' };
  if (total >= 55) return { grade: '有些吃力', tone: 'warn' };
  return { grade: '需要照顾', tone: 'bad' };
}

function summarize(report, parts, total) {
  const m = report.metrics;
  if (parts.continuity < 12) return '夜里断得有点多，今晚可以先把房间噪音和睡前节奏降下来。';
  if (parts.duration < 20) return '睡眠时长偏短。比“睡得好”更优先的，是给自己留够 7 小时。';
  if (parts.snore < 9) return '打鼾占了不少时间，侧睡和通风可能比换枕头更有用。';
  if (parts.environment < 6) return '睡眠本身尚可，但卧室环境在拖后腿；优先处理噪音、温度或通风。';
  if (total >= 85) return '声音里的这一晚很安静，节律也完整。继续保持同样的作息。';
  return '整体平稳。把最容易改的那一项做好，通常比同时改五件事更有效。';
}

function round1(x) { return Math.round(x * 10) / 10; }

/* ---------------- 环境 ---------------- */

export function environmentScore(environment = {}) {
  const measured = environment.measured || {};
  const noise = noiseScore(measured);
  const temp = temperatureScore(pick(environment.tempC, environment.temperatureC));
  const humidity = humidityScore(pick(environment.humidity));
  const co2 = co2Score(pick(environment.co2));
  const light = lightScore(pick(environment.lightLux, environment.lux));

  const components = { noise, temp, humidity, co2, light };
  const weights = { noise: 35, temp: 20, humidity: 15, co2: 15, light: 15 };
  let sum = 0, weight = 0;
  const used = [];
  for (const [key, comp] of Object.entries(components)) {
    if (comp.score === null || comp.score === undefined) continue;
    sum += comp.score * weights[key];
    weight += weights[key];
    used.push(key);
  }
  const score = weight ? Math.round(sum / weight) : null;
  const { grade, tone } = envGrade(score);
  return {
    score,
    grade,
    tone,
    components,
    used,
    onlyNoise: used.length === 1 && used[0] === 'noise',
    primary: used.sort((a, b) => components[a].score - components[b].score)[0] || null
  };
}

function pick(...values) {
  for (const v of values) {
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function envGrade(score) {
  if (score === null) return { grade: '未测量', tone: 'muted' };
  if (score >= 85) return { grade: '理想', tone: 'good' };
  if (score >= 70) return { grade: '舒适', tone: 'good' };
  if (score >= 55) return { grade: '一般', tone: 'ok' };
  if (score >= 40) return { grade: '有干扰', tone: 'warn' };
  return { grade: '不理想', tone: 'bad' };
}

export function noiseScore(measured = {}) {
  const leq = Number.isFinite(measured.leqDba) ? measured.leqDba : null;
  if (leq === null) {
    return { key: 'noise', name: '夜间噪音', value: null, unit: 'dB(A)', score: null, target: '≤ 30 dB(A)', detail: '未测到有效音频' };
  }
  let score;
  if (leq <= 30) score = 100;
  else if (leq <= 35) score = 100 - (leq - 30) * 6;
  else if (leq <= 40) score = 70 - (leq - 35) * 5;
  else if (leq <= 45) score = 45 - (leq - 40) * 5;
  else if (leq <= 55) score = 20 - (leq - 45) * 2;
  else score = 0;

  if (measured.maxDba > 45) score -= 8;
  if (measured.maxDba > 55) score -= 8;
  const perHour = measured.recordedMin > 0 ? (measured.noiseEvents || 0) / (measured.recordedMin / 60) : 0;
  if (perHour > 6) score -= 8;
  if (perHour > 15) score -= 7;
  score = Math.round(clamp(score, 0, 100));

  return {
    key: 'noise', name: '夜间噪音',
    value: round1(leq), unit: 'dB(A)',
    score, target: '≤ 30 dB(A)',
    detail: `峰值 ${measured.maxDba ?? '--'} dB(A) · ${measured.noiseEvents || 0} 次突发声`
  };
}

export function temperatureScore(c) {
  if (!Number.isFinite(c)) return { key: 'temp', name: '卧室温度', value: null, unit: '°C', score: null, target: '16–19 °C' };
  let score;
  if (c >= 16 && c <= 19) score = 100;
  else if (c > 19 && c <= 22) score = 82 - (c - 19) * 6;
  else if (c > 22 && c <= 25) score = 58 - (c - 22) * 10;
  else if (c > 25 && c <= 28) score = 22 - (c - 25) * 7;
  else if (c > 28) score = 0;
  else if (c >= 13) score = 55 + (c - 13) * 11;
  else score = Math.max(0, 30 + (c - 10) * 5);
  return { key: 'temp', name: '卧室温度', value: round1(c), unit: '°C', score: Math.round(clamp(score, 0, 100)), target: '16–19 °C' };
}

export function humidityScore(h) {
  if (!Number.isFinite(h)) return { key: 'humidity', name: '相对湿度', value: null, unit: '%', score: null, target: '40–60%' };
  let score;
  if (h >= 40 && h <= 60) score = 100;
  else if (h >= 30 && h < 40) score = 65 + (h - 30) * 3.5;
  else if (h > 60 && h <= 70) score = 100 - (h - 60) * 3.5;
  else if (h >= 20 && h < 30) score = 25 + (h - 20) * 4;
  else if (h > 70 && h <= 80) score = 65 - (h - 70) * 4;
  else score = 5;
  return { key: 'humidity', name: '相对湿度', value: round1(h), unit: '%', score: Math.round(clamp(score, 0, 100)), target: '40–60%' };
}

export function co2Score(ppm) {
  if (!Number.isFinite(ppm)) return { key: 'co2', name: '二氧化碳', value: null, unit: 'ppm', score: null, target: '< 1000 ppm' };
  let score;
  if (ppm <= 800) score = 100;
  else if (ppm <= 1000) score = 100 - (ppm - 800) * 0.1;
  else if (ppm <= 1500) score = 80 - (ppm - 1000) * 0.08;
  else if (ppm <= 2500) score = 40 - (ppm - 1500) * 0.03;
  else score = 0;
  return { key: 'co2', name: '二氧化碳', value: Math.round(ppm), unit: 'ppm', score: Math.round(clamp(score, 0, 100)), target: '< 1000 ppm' };
}

export function lightScore(lux) {
  if (!Number.isFinite(lux)) return { key: 'light', name: '睡前光照', value: null, unit: 'lux', score: null, target: '< 5 lux' };
  let score;
  if (lux <= 1) score = 100;
  else if (lux <= 5) score = 90 - (lux - 1) * 3;
  else if (lux <= 10) score = 72 - (lux - 5) * 4;
  else if (lux <= 30) score = 45 - (lux - 10) * 1.5;
  else if (lux <= 100) score = 15;
  else score = 5;
  return { key: 'light', name: '睡前光照', value: round1(lux), unit: 'lux', score: Math.round(clamp(score, 0, 100)), target: '< 5 lux' };
}

/* ---------------- 建议 ---------------- */

export function buildAdvice(report) {
  const m = report.metrics || {};
  const env = report.environment || {};
  const measured = env.measured || {};
  const envScore = environmentScore(env);
  const comps = envScore.components;
  const advice = [];
  const add = (tone, title, text) => advice.push({ tone, title, text });

  if (m.durationSec < 1800) {
    add('warn', '记录太短', '至少完整记录一晚（>5 小时）才能看出趋势。把手机插上电，睡前点开始即可。');
  }
  if (m.sleepLatencyMin > 30) {
    add('warn', '入睡偏慢', `估算用了 ${m.sleepLatencyMin} 分钟才睡着。躺下 20 分钟仍清醒就起身，去昏暗处做点无聊的事，困了再回床。`);
  } else if (m.sleepLatencyMin <= 20 && m.tstMin > 300) {
    add('good', '入睡很快', `约 ${m.sleepLatencyMin} 分钟进入稳定睡眠，作息节律不错。`);
  }
  if (m.wasoMin > 60) {
    add('warn', '夜醒时间偏长', `入睡后清醒约 ${m.wasoMin} 分钟、记录了 ${m.awakenings} 次持续夜醒。先排查噪音、过热和晚间酒精。`);
  } else if (m.awakenings >= 3) {
    add('info', '夜醒次数偏多', `夜里持续清醒 ${m.awakenings} 次。若白天困倦，建议连续记录两周看趋势。`);
  }
  if (m.snoreRatio > 0.25) {
    add('warn', '疑似鼾声较多', `约 ${Math.round(m.snoreRatio * 100)}% 的睡眠时间被标为鼾声（规则/个人模型推断，不是临床确认）。若伴随憋气、晨起头痛或白天嗜睡，请到睡眠专科评估。`);
  } else if (m.snoreRatio > 0.1) {
    add('info', '疑似有鼾声', `疑似鼾声约占 ${Math.round(m.snoreRatio * 100)}%。试试侧睡、抬高床头、睡前避免酒精，并观察白天精神。`);
  }

  if (comps.noise.score !== null && comps.noise.score < 55) {
    add('warn', '安静片段偏响（估算）', `安静片段平均估算声压 ${measured.leqDba} dB(A)。手机麦克风未经声级计校准，只能看自己的趋势；如果主观觉得吵，关窗、耳塞或稳定白噪音可能有用。`);
  } else if (comps.noise.score !== null && comps.noise.score < 80) {
    add('info', '偶有声响', `安静片段平均估算 ${measured.leqDba} dB(A)，最大估算 ${measured.maxDba} dB(A)（未校准）。突发的关门声、车声可能打断浅睡。`);
  }
  if (comps.temp.score !== null && comps.temp.score < 70) {
    add('warn', '卧室温度不在舒适区', `记录 ${comps.temp.value}°C，建议 16–19°C。被子厚度比空调温度更值得先调。`);
  }
  if (comps.humidity.score !== null && comps.humidity.score < 65) {
    add('info', '湿度需要调一下', `相对湿度 ${comps.humidity.value}%，建议 40–60%。太干会刺激鼻腔，太湿容易闷。`);
  }
  if (comps.co2.score !== null && comps.co2.score < 65) {
    add('warn', '通风不足', `CO₂ ${comps.co2.value} ppm。睡前开窗 10 分钟，或把门留一条缝，通常就能降到 1000 ppm 以下。`);
  }
  if (comps.light.score !== null && comps.light.score < 65) {
    add('info', '睡前光偏亮', `约 ${comps.light.value} lux。睡前一小时把主灯换成一盏低亮暖光，比“早点躺下”更容易让褪黑素上来。`);
  }
  if (comps.noise.score !== null && comps.noise.score >= 80 && m.durationSec >= 1800) {
    add('good', '安静片段较安静（估算）', `安静片段平均估算 ${measured.leqDba} dB(A)（手机麦克风未校准）；仅作与自己比较的趋势，不当作声级计读数。`);
  }
  if (!advice.length) {
    add('good', '今晚没什么大问题', '时长、连续性和环境都在合理区间。保持同一时间上床，比周末补觉更有用。');
  }

  const order = { warn: 0, info: 1, good: 2 };
  advice.sort((a, b) => (order[a.tone] ?? 3) - (order[b.tone] ?? 3));
  return advice.slice(0, 5);
}

export function compareWithSubjective(report, subjective) {
  if (!subjective || !subjective.feel) return null;
  const total = report.score?.total;
  if (!total) return null;
  const subjectiveScore = subjective.feel * 20;
  const diff = total - subjectiveScore;
  if (diff >= 18) return { tone: 'info', text: '声音估算比你的体感好不少。安静不等于恢复充分——如果长期觉得没睡够，优先看白天困倦和作息，而不是这一晚的分数。' };
  if (diff <= -18) return { tone: 'info', text: '你感觉比声音记录更差。可能是环境里有麦克风没捕捉到的干扰（光线、温度、压力），也可能需要关注睡眠呼吸问题。' };
  return { tone: 'info', text: '声音估算和你的体感大致同向，可作为自我观察的线索；两者测的不是同一件事，不等于互相验证。' };
}
