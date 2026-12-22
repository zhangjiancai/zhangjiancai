/* selftest.js — 浏览器内自检：合成信号走完整 DSP/分类/评分链路。
 * 打开 ?selftest=1 或由 CDP 调用 window.__selftestResult。
 */
import { analyzeSamples, BreathEstimator } from './dsp.js';
import { OnlineFeatures } from './features.js';
import { buildDemoReport } from './demo.js';
import { environmentScore, sleepScore } from './scoring.js';
import { encodeWavBytes } from './wav.js';

function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function quietNoise(sr, sec, amp = 0.0015, seed = 1) {
  const rand = rng(seed);
  const out = new Float32Array(Math.floor(sr * sec));
  for (let i = 0; i < out.length; i++) out[i] = (rand() * 2 - 1) * amp;
  return out;
}

function snoreSignal(sr, sec) {
  const out = new Float32Array(Math.floor(sr * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const env = 0.22 + 0.78 * Math.pow(Math.max(0, Math.sin(2 * Math.PI * 0.25 * t - Math.PI / 2)), 2);
    const x = Math.sin(2 * Math.PI * 118 * t) * 0.8 + Math.sin(2 * Math.PI * 236 * t) * 0.25;
    out[i] = 0.20 * env * x;
  }
  return out;
}

function movementSignal(sr, sec) {
  const rand = rng(77);
  const out = new Float32Array(Math.floor(sr * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const env = t > 0.8 && t < sec - 0.8 ? 0.8 : 0;
    out[i] = (rand() * 2 - 1) * 0.22 * env;
  }
  return out;
}

function humSignal(sr, sec) {
  const out = new Float32Array(Math.floor(sr * sec));
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    out[i] = 0.035 * (Math.sin(2 * Math.PI * 100 * t) + 0.4 * Math.sin(2 * Math.PI * 200 * t));
  }
  return out;
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function runPipeline(samples, sr, epochSec = 10) {
  const frames = analyzeSamples(samples, sr);
  const epochs = [];
  const seconds = [];
  const events = [];
  const features = new OnlineFeatures({
    sampleRate: sr,
    epochSec,
    onEpoch: (e) => epochs.push(e),
    onSecond: (s) => seconds.push(s),
    onEvent: (e) => events.push(e)
  });
  for (const f of frames) features.pushFrame(f);
  features.flush();
  return { epochs, seconds, events, frames };
}

function makeReport(overrides = {}) {
  const demo = buildDemoReport();
  return {
    ...demo,
    ...overrides,
    metrics: { ...demo.metrics, ...(overrides.metrics || {}) },
    environment: { ...demo.environment, ...(overrides.environment || {}) }
  };
}

export async function runSelfTest() {
  const checks = [];
  const check = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, pass: true, detail });
    } catch (e) {
      checks.push({ name, pass: false, detail: e.message });
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

  const sr = 8000;
  await check('分帧与频带能量', () => {
    const frames = analyzeSamples(quietNoise(sr, 2), sr);
    assert(frames.length === 20, `期望 20 帧，得到 ${frames.length}`);
    assert(frames.every((f) => Number.isFinite(f.rms) && Number.isFinite(f.low)), '帧里有非有限值');
    return `${frames.length} 帧 / ${frames[0].t}s 步进`;
  });

  await check('呼吸周期估计（15 次/分）', () => {
    const est = new BreathEstimator();
    for (let t = 0; t < 75; t++) est.push(t, -50 + 6 * Math.sin(2 * Math.PI * 0.25 * t));
    const r = est.estimate();
    assert(r, '没有估出周期');
    assert(r.bpm >= 13 && r.bpm <= 17, `估计 ${r.bpm} bpm，超出 13–17`);
    return `${r.bpm} bpm / 置信度 ${r.confidence}`;
  });

  await check('鼾声识别', () => {
    const r = runPipeline(concat([quietNoise(sr, 15), snoreSignal(sr, 30)]), sr, 10);
    const snore = r.seconds.filter((s) => s.label === 'snore').length;
    assert(snore >= 12, `只识别到 ${snore} 秒鼾声`);
    assert(r.events.some((e) => e.type === 'snore'), '没有生成打鼾事件');
    return `${snore} 秒鼾声 / ${r.events.filter((e) => e.type === 'snore').length} 个事件`;
  });

  await check('体动与稳态低频区分', () => {
    const move = runPipeline(concat([quietNoise(sr, 12), movementSignal(sr, 6), quietNoise(sr, 12)]), sr, 10);
    const m = move.seconds.filter((s) => s.label === 'movement').length;
    assert(m >= 2, `只识别到 ${m} 秒体动`);
    const hum = runPipeline(concat([quietNoise(sr, 15), humSignal(sr, 30)]), sr, 10);
    const snore = hum.seconds.filter((s) => s.label === 'snore').length;
    assert(snore <= 2, `稳态空调低频被误判为鼾声 ${snore} 秒`);
    return `体动 ${m} 秒 / 低频轰鸣误判 ${snore} 秒`;
  });

  await check('整晚聚合与时间线', () => {
    const demo = buildDemoReport();
    assert(demo.metrics.tstMin > 300, `睡眠时长 ${demo.metrics.tstMin} 分钟偏短`);
    assert(demo.metrics.sleepEfficiency > 0.7, `睡眠效率 ${demo.metrics.sleepEfficiency}`);
    assert(demo.segments.length > 10, '时间线片段太少');
    assert(demo.score.total >= 60, `示例分数 ${demo.score.total} 偏低`);
    assert(demo.advice.length > 0, '没有生成建议');
    return `${demo.score.total} 分 / ${demo.metrics.tstMin} 分钟 / ${demo.segments.length} 段`;
  });

  await check('评分对差数据更严格', () => {
    const good = sleepScore(makeReport());
    const poor = sleepScore(makeReport({
      durationSec: 8 * 3600,
      metrics: { tstMin: 260, sleepEfficiency: 0.55, wasoMin: 150, awakenings: 6, snoreRatio: 0.55, snoreMin: 140 },
      environment: { tempC: 28, humidity: 78, co2: 2200, lightLux: 80, measured: { leqDba: 52, maxDba: 68, noiseEvents: 30, recordedMin: 480 } }
    }));
    assert(good.total > poor.total + 15, `好 ${good.total} / 差 ${poor.total}，区分度不足`);
    return `好 ${good.total} vs 差 ${poor.total}`;
  });

  await check('环境评分阈值', () => {
    const ideal = environmentScore({ tempC: 18, humidity: 50, co2: 700, lightLux: 0.5, measured: { leqDba: 27, maxDba: 38, noiseEvents: 1, recordedMin: 480 } });
    const bad = environmentScore({ tempC: 29, humidity: 82, co2: 2400, lightLux: 200, measured: { leqDba: 55, maxDba: 70, noiseEvents: 40, recordedMin: 480 } });
    assert(ideal.score >= 90, `理想环境 ${ideal.score}`);
    assert(bad.score <= 20, `糟糕环境 ${bad.score}`);
    return `理想 ${ideal.score} / 糟糕 ${bad.score}`;
  });

  await check('WAV 编码头', () => {
    const bytes = encodeWavBytes(new Int16Array([0, 100, -100, 32767]), 8000);
    const s = String.fromCharCode(...bytes.slice(0, 4));
    assert(s === 'RIFF', '缺少 RIFF');
    assert(bytes.length === 44 + 8, `长度 ${bytes.length}`);
    return `${bytes.length} bytes`;
  });

  await check('睡眠/清醒推断', () => {
    const demo = buildDemoReport();
    assert(demo.metrics.sleepLatencyMin >= 15 && demo.metrics.sleepLatencyMin <= 22, `入睡潜伏期 ${demo.metrics.sleepLatencyMin}`);
    assert(demo.metrics.awakenings >= 1, '示例里 12 分钟夜醒没有被计入');
    assert(demo.metrics.wasoMin >= 8, `WASO ${demo.metrics.wasoMin} 偏低`);
    return `潜伏 ${demo.metrics.sleepLatencyMin} 分 / 夜醒 ${demo.metrics.awakenings} 次 / WASO ${demo.metrics.wasoMin} 分`;
  });

  const result = {
    ok: checks.every((c) => c.pass),
    passed: checks.filter((c) => c.pass).length,
    total: checks.length,
    checks,
    at: new Date().toISOString()
  };
  console.log('[眠声自检]', result);
  if (new URLSearchParams(location.search).get('selftest') === '1') renderPanel(result);
  return result;
}

function renderPanel(result) {
  let el = document.getElementById('selftest-panel');
  if (!el) {
    el = document.createElement('div');
    el.id = 'selftest-panel';
    el.style.cssText = 'position:fixed;right:12px;top:12px;z-index:9999;width:min(380px,calc(100vw - 24px));max-height:70vh;overflow:auto;background:#0b1120;border:1px solid #2a3552;border-radius:14px;padding:14px;font:12px/1.6 ui-monospace,Consolas,monospace;color:#e8edf8;box-shadow:0 20px 60px #0009';
    document.body.appendChild(el);
  }
  el.innerHTML = `<b style="color:${result.ok ? '#6fd6c3' : '#ff7f96'}">SELFTEST ${result.passed}/${result.total} ${result.ok ? 'PASS' : 'FAIL'}</b>` +
    result.checks.map((c) => `<div style="margin-top:6px;color:${c.pass ? '#9aa4bb' : '#ff9aa8'}">${c.pass ? '✓' : '✗'} ${c.name}<br><span style="color:#68738e;font-size:10px">${c.detail}</span></div>`).join('');
}
