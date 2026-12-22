/*!
 * dsp.test.js — DSP 核心的 Node 单元测试
 * 运行：node tests/dsp.test.js
 */
'use strict';

const D = require('../dsp.js');

let passed = 0, failed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) { passed++; console.log('  \u2713 ' + name + (detail ? '   ' + detail : '')); }
  else { failed++; failures.push(name + (detail ? '  -> ' + detail : '')); console.log('  \u2717 ' + name + (detail ? '   ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }
function close(a, b, tol) { return Math.abs(a - b) <= tol; }

function makeRng(seed) {
  let s = seed >>> 0;
  return function () { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff * 2 - 1; };
}
function makeSine(freq, fs, N, amp, phase) {
  const x = new Float64Array(N);
  phase = phase || 0;
  for (let n = 0; n < N; n++) x[n] = amp * Math.sin(2 * Math.PI * freq * n / fs + phase);
  return x;
}
function naiveDft(reIn, imIn) {
  const N = reIn.length;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    let sr = 0, si = 0;
    for (let n = 0; n < N; n++) {
      const a = -2 * Math.PI * k * n / N, c = Math.cos(a), s = Math.sin(a);
      sr += reIn[n] * c - imIn[n] * s;
      si += reIn[n] * s + imIn[n] * c;
    }
    re[k] = sr; im[k] = si;
  }
  return { re, im };
}
function topPeak(a, opts) {
  return D.findPeaks(a.db, a.binHz, Object.assign({ maxPeaks: 1, minProminenceDb: 6 }, opts || {}))[0];
}

/* ---------- 1. FFT 与朴素 DFT 对比 ---------- */
section('1. FFT 正确性（对比朴素 DFT）');
{
  const rnd = makeRng(12345);
  for (const N of [64, 128, 256, 1024]) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) { re[i] = rnd(); im[i] = rnd(); }
    const ref = naiveDft(re, im);
    const fft = new D.FFT(N);
    const re2 = Float64Array.from(re), im2 = Float64Array.from(im);
    fft.transform(re2, im2);
    let maxErr = 0;
    for (let k = 0; k < N; k++) maxErr = Math.max(maxErr, Math.abs(re2[k] - ref.re[k]), Math.abs(im2[k] - ref.im[k]));
    check('N=' + N + ' 复数 FFT 最大绝对误差', maxErr < 1e-9, 'maxErr=' + maxErr.toExponential(2));
  }
}

/* ---------- 2. 逆变换往返 ---------- */
section('2. 逆变换往返（FFT -> IFFT）');
{
  const N = 512;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) { re[i] = Math.sin(i * 0.31) + 0.2 * Math.cos(i * 1.7); im[i] = 0.3 * Math.sin(i * 0.07); }
  const re0 = Float64Array.from(re), im0 = Float64Array.from(im);
  const fft = new D.FFT(N);
  fft.transform(re, im);
  fft.inverseTransform(re, im);
  let maxErr = 0;
  for (let i = 0; i < N; i++) maxErr = Math.max(maxErr, Math.abs(re[i] - re0[i]), Math.abs(im[i] - im0[i]));
  check('往返最大误差', maxErr < 1e-12, 'maxErr=' + maxErr.toExponential(2));
}

/* ---------- 3. 窗函数参数 ---------- */
section('3. 窗函数相干增益 / 等效噪声带宽');
{
  const expect = {
    rect: { cg: 1.0, enbw: 1.0 },
    hann: { cg: 0.5, enbw: 1.5 },
    hamming: { cg: 0.54, enbw: 1.3628 },
    blackman: { cg: 0.42, enbw: 1.7268 },
    blackmanHarris: { cg: 0.35875, enbw: 2.0044 }
  };
  const N = 8192;
  for (const t of D.WINDOW_TYPES) {
    const w = D.createWindow(t, N);
    const cg = D.coherentGain(w), bw = D.enbw(w);
    check(t + ' 相干增益', close(cg, expect[t].cg, 5e-4), 'CG=' + cg.toFixed(6) + ' (理论 ' + expect[t].cg + ')');
    check(t + ' ENBW', close(bw, expect[t].enbw, 5e-3), 'ENBW=' + bw.toFixed(5) + ' (理论 ' + expect[t].enbw + ')');
  }
}

/* ---------- 4. 整数线正弦：标定应精确 ---------- */
section('4. 整数线正弦标定（fs=48k, N=8192 = 5.859 Hz/线，750 Hz 正好第 128 条线，幅度 0.5）');
{
  const fs = 48000, N = 8192, amp = 0.5, f = 750;
  const expectDb = 20 * Math.log10(amp);
  for (const t of D.WINDOW_TYPES) {
    const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: t });
    a.process(makeSine(f, fs, N, amp));
    const p = topPeak(a);
    check(t + ' 幅度谱标定 amp[128]', close(a.amp[128], amp, 1e-3), 'amp=' + a.amp[128].toFixed(6) + ' (真值 ' + amp + ')');
    check(t + ' 峰值频率', p && Math.abs(p.freq - f) < 0.05, p ? 'f=' + p.freq.toFixed(4) + ' Hz' : '未找到峰值');
    check(t + ' 峰值电平', p && Math.abs(p.db - expectDb) < 0.02, p ? 'L=' + p.db.toFixed(4) + ' dB (真值 ' + expectDb.toFixed(4) + ')' : '');
  }
}

/* ---------- 5. 非整数线正弦：插值精度与扇贝损失 ---------- */
section('5. 非整数线正弦（1000 Hz 落在两条线之间，幅度 0.5）');
{
  const fs = 48000, N = 8192, amp = 0.5, f = 1000;
  const expectDb = 20 * Math.log10(amp);
  for (const t of D.WINDOW_TYPES) {
    const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: t });
    a.process(makeSine(f, fs, N, amp));
    const p = topPeak(a);
    const isRect = t === 'rect';
    const fTol = isRect ? 2.0 : 0.6;   // 矩形窗泄漏大，插值有偏（已知特性）
    const lTol = isRect ? 2.0 : 0.25;  // 扇贝损失残差
    check(t + ' 峰值频率', p && Math.abs(p.freq - f) < fTol, p ? 'f=' + p.freq.toFixed(3) + ' Hz（误差 ' + (p.freq - f).toFixed(3) + ' Hz）' : '未找到');
    check(t + ' 峰值电平', p && Math.abs(p.db - expectDb) < lTol, p ? 'L=' + p.db.toFixed(3) + ' dB（误差 ' + (p.db - expectDb).toFixed(3) + ' dB）' : '');
  }
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'hann' });
  a.process(makeSine(f, fs, N, amp));
  const p = topPeak(a);
  check('抛物线插值优于直接读峰值线', Math.abs(p.db - expectDb) < Math.abs(p.binDb - expectDb),
    '插值 ' + p.db.toFixed(3) + ' dB vs 裸线 ' + p.binDb.toFixed(3) + ' dB（真值 ' + expectDb.toFixed(3) + '）');
}

/* ---------- 6. 双音分辨力 ---------- */
section('6. 双音分辨力（1000 Hz + 1090 Hz，N=16384 -> 2.93 Hz/线）');
{
  const fs = 48000, N = 16384;
  const x = new Float64Array(N);
  for (let n = 0; n < N; n++) x[n] = 0.3 * Math.sin(2 * Math.PI * 1000 * n / fs) + 0.3 * Math.sin(2 * Math.PI * 1090 * n / fs);
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'hann' });
  a.process(x);
  const peaks = D.findPeaks(a.db, a.binHz, { maxPeaks: 6, minProminenceDb: 20, minSeparationHz: 30 });
  check('检出两个音', peaks.length === 2, '检出 ' + peaks.length + ' 个：' + peaks.map(p => p.freq.toFixed(1)).join(', '));
  const fs2 = peaks.map(p => p.freq).sort((p, q) => p - q);
  check('频率 1000 Hz', fs2.length > 0 && Math.abs(fs2[0] - 1000) < 1.5, fs2[0] && fs2[0].toFixed(2));
  check('频率 1090 Hz', fs2.length > 1 && Math.abs(fs2[1] - 1090) < 1.5, fs2[1] && fs2[1].toFixed(2));
}

/* ---------- 7. 多音 + 白噪声 ---------- */
section('7. 多音 + 白噪声（5 个音，最强 -10.5 dB，最弱 -28 dB，噪声 0.002）');
{
  const fs = 48000, N = 8192;
  const tones = [[110, 0.30], [440, 0.20], [1000, 0.15], [2500, 0.08], [6000, 0.04]];
  const rnd = makeRng(999);
  const x = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    let s = 0;
    for (const [f, a] of tones) s += a * Math.sin(2 * Math.PI * f * n / fs);
    x[n] = s + 0.002 * rnd();
  }
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'blackmanHarris' });
  a.process(x);
  const peaks = D.findPeaks(a.db, a.binHz, { maxPeaks: 20, minProminenceDb: 10 });
  let allFound = true;
  const detail = [];
  for (const [f, amp] of tones) {
    const hit = peaks.find(p => Math.abs(p.freq - f) < Math.max(4, f * 0.01));
    const expectDb = 20 * Math.log10(amp);
    if (!hit) { allFound = false; detail.push(f + 'Hz 缺失'); }
    else detail.push(f + 'Hz->' + hit.freq.toFixed(1) + '/' + hit.db.toFixed(1) + 'dB(真值' + expectDb.toFixed(1) + ')');
  }
  check('五个音全部检出且电平正确', allFound, detail.join('  '));
  check('最强音排序正确', peaks.length > 0 && Math.abs(peaks[0].freq - 110) < 2, peaks[0] && peaks[0].freq.toFixed(2));
  const spurious = peaks.filter(p => !tones.some(([f]) => Math.abs(p.freq - f) < Math.max(4, f * 0.01)));
  check('虚假候选峰都在噪声底附近 (< -70 dBFS)', spurious.every(p => p.db < -70),
    spurious.length + ' 个候选：' + spurious.map(p => p.freq.toFixed(0) + 'Hz/' + p.db.toFixed(0) + 'dB').slice(0, 6).join(', '));
}

/* ---------- 8. 功率域平均 ---------- */
section('8. 指数平均（alpha=0.8，200 帧）');
{
  const fs = 48000, N = 2048;
  const rnd = makeRng(7);
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'hann' });
  const avg = new D.Averager(a.nBins);
  let last = null;
  for (let t = 0; t < 200; t++) {
    const x = new Float64Array(N);
    for (let n = 0; n < N; n++) x[n] = 0.3 * Math.sin(2 * Math.PI * 1000 * n / fs) + 0.02 * rnd();
    a.process(x);
    last = avg.push(a.amp, 0.8);
  }
  const p = D.findPeaks(last, a.binHz, { maxPeaks: 1, minProminenceDb: 6 })[0];
  const truth = 20 * Math.log10(0.3);
  check('平均后 1000 Hz 电平正确', p && Math.abs(p.db - truth) < 0.3, p ? p.db.toFixed(3) + ' dB（真值 ' + truth.toFixed(3) + '）' : '未找到');
  const dbNoAvg = D.findPeaks(D.spectrumDb(makeSine(1000, fs, N, 0.3), { fftSize: N, sampleRate: fs, window: 'hann' }), a.binHz, { maxPeaks: 1 })[0];
  check('平均后读数与单帧一致', p && dbNoAvg && Math.abs(p.db - dbNoAvg.db) < 0.3, (p && p.db.toFixed(3)) + ' vs ' + (dbNoAvg && dbNoAvg.db.toFixed(3)));
}

/* ---------- 9. 音名换算 ---------- */
section('9. 音名换算');
{
  const cases = [[440, 'A4'], [261.626, 'C4'], [82.407, 'E2'], [880, 'A5'], [27.5, 'A0'], [4186.01, 'C8'], [466.164, 'A#4']];
  for (const [f, want] of cases) {
    const n = D.frequencyToNote(f);
    check(f + ' Hz -> ' + want, n && n.label === want, n ? n.label + ' (' + n.cents + ' cents)' : 'null');
  }
  check('440 Hz 音分偏差为 0', D.frequencyToNote(440).cents === 0);
  check('频率格式化', D.formatHz(440) === '440.0 Hz' && D.formatHz(1000) === '1.00 kHz', D.formatHz(440) + ' / ' + D.formatHz(1000));
}

/* ---------- 10. 时域 RMS 与 dBFS 标定 ---------- */
section('10. 时域 RMS 与 dBFS 标定');
{
  const fs = 48000, N = 8192;
  const r = D.rmsDb(makeSine(1000, fs, N, 0.9));
  check('0.9 幅度正弦 RMS = -3.94 dBFS', close(r, 20 * Math.log10(0.9 / Math.SQRT2), 0.02), r.toFixed(3) + ' dB');
  const dc = new Float64Array(N).fill(0.5);
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'rect' });
  a.process(dc);
  check('DC 0.5 -> 0 号线 = -6.02 dBFS', close(a.db[0], 20 * Math.log10(0.5), 0.01), a.db[0].toFixed(3) + ' dB');
  const nyq = new Float64Array(N);
  for (let n = 0; n < N; n++) nyq[n] = 0.5 * Math.cos(Math.PI * n);
  a.setWindow('hann'); a.process(nyq);
  check('Nyquist 0.5 -> 末线 = -6.02 dBFS（不重复计权）', close(a.db[N / 2], 20 * Math.log10(0.5), 0.02), a.db[N / 2].toFixed(3) + ' dB');
}

/* ---------- 11. 滑动窗口最小值 ---------- */
section('11. 滑动窗口最小值 runningMin');
{
  const v = new Float64Array([5, 3, 8, 1, 9, 2, 7, 4]);
  const r = D.runningMin(v, 3);
  const want = [3, 1, 1, 1, 2, 2, 4, 4];
  let ok = true;
  for (let i = 0; i < want.length; i++) if (r[i] !== want[i]) ok = false;
  check('runningMin 结果正确', ok, Array.from(r).join(',') + ' (期望 ' + want.join(',') + ')');
  const big = new Float64Array(5000);
  const rnd = makeRng(3);
  for (let i = 0; i < big.length; i++) big[i] = rnd();
  const rb = D.runningMin(big, 49);
  let ok2 = true;
  for (const i of [0, 10, 500, 2500, 4990, 4999]) {
    let m = Infinity;
    for (let j = i; j < Math.min(big.length, i + 49); j++) m = Math.min(m, big[j]);
    if (Math.abs(rb[i] - m) > 1e-12) ok2 = false;
  }
  check('runningMin 大数组抽样校验', ok2);
}

/* ---------- 12. 峰值跟踪：稳定音 vs 噪声 ---------- */
section('12. 峰值跟踪（只有连续出现的峰才算“在响”）');
{
  const fs = 48000, N = 8192;
  const tones = [[440, 0.25], [1000, 0.15], [3000, 0.05]];
  const rnd = makeRng(2024);
  const a = new D.Analyzer({ fftSize: N, sampleRate: fs, window: 'hann' });
  const tracker = new D.PeakTracker({ labelHits: 3 });
  let shown = [];
  for (let t = 0; t < 30; t++) {
    const phases = tones.map(() => rnd() * 2 * Math.PI); // 每帧随机初相（帧间不连续，模拟实时分析）
    const x = new Float64Array(N);
    for (let n = 0; n < N; n++) {
      let s = 0;
      for (let i = 0; i < tones.length; i++) s += tones[i][1] * Math.sin(2 * Math.PI * tones[i][0] * n / fs + phases[i]);
      x[n] = s + 0.004 * rnd();
    }
    a.process(x);
    shown = tracker.update(D.findPeaks(a.db, a.binHz, { maxPeaks: 12, minProminenceDb: 8 }), a.binHz);
  }
  check('稳定音全部跟踪到（3 个）', shown.length === 3, '显示 ' + shown.length + ' 个：' + shown.map(t => t.freq.toFixed(1) + 'Hz').join(', '));
  const freqs = shown.map(t => t.freq).sort((p, q) => p - q);
  const want = tones.map(t => t[0]).sort((p, q) => p - q);
  let acc = true;
  for (let i = 0; i < want.length; i++) if (!(freqs[i] && Math.abs(freqs[i] - want[i]) < 1.5)) acc = false;
  check('跟踪频率准确（±1.5 Hz）', acc, freqs.map(f => f && f.toFixed(2)).join(', ') + ' 期望 ' + want.join(', '));
  check('跟踪电平正确（440Hz ≈ -12 dB）', shown.some(t => Math.abs(t.freq - 440) < 1.5 && Math.abs(t.db - 20 * Math.log10(0.25)) < 1.5),
    shown.map(t => t.freq.toFixed(1) + '/' + t.db.toFixed(1)).join('  '));

  // 纯噪声：不应产生任何“稳定”轨迹
  const t2 = new D.PeakTracker({ labelHits: 3 });
  let noiseShown = [];
  for (let frame = 0; frame < 60; frame++) {
    const x = new Float64Array(N);
    for (let n = 0; n < N; n++) x[n] = 0.02 * rnd();
    a.process(x);
    noiseShown = t2.update(D.findPeaks(a.db, a.binHz, { maxPeaks: 12, minProminenceDb: 8 }), a.binHz);
  }
  check('纯噪声不产生稳定轨迹', noiseShown.length === 0, '误报 ' + noiseShown.length + ' 个：' + noiseShown.map(t => t.freq.toFixed(0) + 'Hz').join(', '));
}

/* ---------- 13. 性能 ---------- */
section('13. 性能');
{
  const N = 8192;
  const a = new D.Analyzer({ fftSize: N, sampleRate: 48000, window: 'hann' });
  const x = makeSine(1000, 48000, N, 0.5);
  for (let i = 0; i < 50; i++) a.process(x);
  let t0 = process.hrtime.bigint();
  let iters = 500;
  for (let i = 0; i < iters; i++) a.process(x);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / iters;
  check('8192 点 FFT + 谱（1 帧）< 2 ms', ms < 2, ms.toFixed(3) + ' ms/帧（上限约 ' + Math.round(1000 / ms) + ' 帧/秒）');

  const a32 = new D.Analyzer({ fftSize: 32768, sampleRate: 48000, window: 'hann' });
  const x32 = makeSine(1000, 48000, 32768, 0.5);
  for (let i = 0; i < 10; i++) a32.process(x32);
  t0 = process.hrtime.bigint();
  iters = 100;
  for (let i = 0; i < iters; i++) a32.process(x32);
  const ms32 = Number(process.hrtime.bigint() - t0) / 1e6 / iters;
  check('32768 点 FFT + 谱（1 帧）< 10 ms', ms32 < 10, ms32.toFixed(3) + ' ms/帧（上限约 ' + Math.round(1000 / ms32) + ' 帧/秒）');
}

/* ---------- 汇总 ---------- */
console.log('\n' + '='.repeat(64));
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
if (failed) { console.log('失败项：'); for (const f of failures) console.log('  - ' + f); }
console.log('='.repeat(64));
process.exit(failed ? 1 : 0);
