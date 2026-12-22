/*!
 * dsp.js — 实时频谱仪 DSP 核心（无依赖）
 *
 * 浏览器：<script src="dsp.js"></script>  ->  window.SpecDSP
 * Node  ：const SpecDSP = require('./dsp.js')
 *
 * 内容：基-2 复数 FFT、窗函数（含相干增益修正）、单边幅度谱（dBFS）、
 *      功率域指数平均、抛物线插值峰值检测、峰值时间跟踪、音名换算。
 *
 * 标定：0 dBFS = 满量程正弦（幅度 1.0）；幅度 0.5 的正弦读数 -6.02 dBFS。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SpecDSP = api;
})(typeof globalThis !== 'undefined' ? globalThis : null, function () {
  'use strict';

  var DB_FLOOR = -200;

  /* ------------------------------------------------------------------ *
   * 窗函数
   * ------------------------------------------------------------------ */

  var WINDOWS = {
    hann: {
      label: 'Hann',
      hint: '通用首选，旁瓣 -31 dB',
      fn: function (n, N) { return 0.5 - 0.5 * Math.cos(2 * Math.PI * n / (N - 1)); }
    },
    hamming: {
      label: 'Hamming',
      hint: '旁瓣 -43 dB，主瓣略窄',
      fn: function (n, N) { return 0.54 - 0.46 * Math.cos(2 * Math.PI * n / (N - 1)); }
    },
    blackman: {
      label: 'Blackman',
      hint: '旁瓣 -58 dB',
      fn: function (n, N) {
        var x = 2 * Math.PI * n / (N - 1);
        return 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x);
      }
    },
    blackmanHarris: {
      label: 'Blackman-Harris',
      hint: '旁瓣 -92 dB，弱信号不被强信号淹没',
      fn: function (n, N) {
        var x = 2 * Math.PI * n / (N - 1);
        return 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
      }
    },
    rect: {
      label: '矩形（无窗）',
      hint: '主瓣最窄、整数周期频率最准，泄漏大',
      fn: function () { return 1; }
    }
  };

  var WINDOW_TYPES = Object.keys(WINDOWS);

  function createWindow(type, N) {
    var def = WINDOWS[type] || WINDOWS.hann;
    var w = new Float64Array(N);
    if (N === 1) { w[0] = 1; return w; }
    for (var n = 0; n < N; n++) w[n] = def.fn(n, N);
    return w;
  }

  /** 相干增益 sum(w)/N：正弦幅度修正 */
  function coherentGain(w) {
    var s = 0;
    for (var i = 0; i < w.length; i++) s += w[i];
    return s / w.length;
  }

  /** 等效噪声带宽（单位：线）：噪声底修正 */
  function enbw(w) {
    var s = 0, s2 = 0;
    for (var i = 0; i < w.length; i++) { s += w[i]; s2 += w[i] * w[i]; }
    return w.length * s2 / (s * s);
  }

  /* ------------------------------------------------------------------ *
   * 基-2 复数 FFT（迭代、原地、预计算旋转因子与位反转表）
   * ------------------------------------------------------------------ */

  function isPowerOfTwo(n) { return n >= 1 && (n & (n - 1)) === 0; }

  function normalizeFftSize(n) {
    n = Math.round(Number(n) || 0);
    if (!isFinite(n) || n < 64) n = 64;
    if (n > 65536) n = 65536;
    var p = 64;
    while (p * 2 <= n) p *= 2;
    return p;
  }

  function FFT(N) {
    if (!isPowerOfTwo(N)) throw new Error('FFT 长度必须是 2 的整数次幂，收到 ' + N);
    this.N = N;
    this.levels = Math.round(Math.log2(N));
    var half = N >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (var i = 0; i < half; i++) {
      this.cosTable[i] = Math.cos(2 * Math.PI * i / N);
      this.sinTable[i] = Math.sin(2 * Math.PI * i / N);
    }
    this.rev = new Uint32Array(N);
    for (var j = 0; j < N; j++) {
      var x = j, r = 0;
      for (var b = 0; b < this.levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
      this.rev[j] = r >>> 0;
    }
  }

  /** 正变换 X[k] = sum x[n] e^{-i2πkn/N}，原地覆盖 re/im */
  FFT.prototype.transform = function (re, im) {
    var n = this.N, rev = this.rev, cosT = this.cosTable, sinT = this.sinTable;
    var i, j, k, size, half, step, tpre, tpim, tre, tim;
    for (i = 0; i < n; i++) {
      j = rev[i];
      if (j > i) {
        tre = re[i]; re[i] = re[j]; re[j] = tre;
        tim = im[i]; im[i] = im[j]; im[j] = tim;
      }
    }
    for (size = 2; size <= n; size *= 2) {
      half = size >> 1;
      step = n / size;
      for (i = 0; i < n; i += size) {
        for (j = i, k = 0; j < i + half; j++, k += step) {
          var l = j + half;
          tpre = re[l] * cosT[k] + im[l] * sinT[k];
          tpim = -re[l] * sinT[k] + im[l] * cosT[k];
          re[l] = re[j] - tpre;
          im[l] = im[j] - tpim;
          re[j] += tpre;
          im[j] += tpim;
        }
      }
    }
  };

  /** 逆变换 x[n] = (1/N) sum X[k] e^{+i2πkn/N} */
  FFT.prototype.inverseTransform = function (re, im) {
    var n = this.N, i;
    for (i = 0; i < n; i++) im[i] = -im[i];
    this.transform(re, im);
    for (i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
  };

  /* ------------------------------------------------------------------ *
   * 分析器：时域 -> 单边幅度谱
   * ------------------------------------------------------------------ */

  function Analyzer(opts) {
    opts = opts || {};
    this.fftSize = 0;
    this.sampleRate = opts.sampleRate || 48000;
    this.windowType = opts.window || 'hann';
    this.setFftSize(opts.fftSize || 8192);
  }

  Analyzer.prototype.setFftSize = function (size) {
    size = normalizeFftSize(size);
    if (size === this.fftSize) return this;
    this.fftSize = size;
    this.nBins = (size >> 1) + 1;
    this.fft = new FFT(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.amp = new Float32Array(this.nBins);   // 已标定的单边峰值幅度
    this.db = new Float32Array(this.nBins);    // 20*log10(amp)
    this.freqs = new Float32Array(this.nBins);
    this._buildWindow();
    this._buildFreqs();
    return this;
  };

  Analyzer.prototype.setSampleRate = function (fs) {
    this.sampleRate = fs > 0 ? fs : 48000;
    this._buildFreqs();
    return this;
  };

  Analyzer.prototype.setWindow = function (type) {
    this.windowType = WINDOWS[type] ? type : 'hann';
    this._buildWindow();
    return this;
  };

  Analyzer.prototype._buildWindow = function () {
    this.window = createWindow(this.windowType, this.fftSize);
    this.coherentGain = coherentGain(this.window);
    this.enbw = enbw(this.window);
    // 单边谱：正弦峰值幅度 = |X[k]| * 2 / (N * CG)；DC / Nyquist 不乘 2
    this.scale = 2 / (this.fftSize * this.coherentGain);
  };

  Analyzer.prototype._buildFreqs = function () {
    this.binHz = this.sampleRate / this.fftSize;
    for (var k = 0; k < this.nBins; k++) this.freqs[k] = k * this.binHz;
  };

  /**
   * 处理一帧时域数据（右对齐：取最新的 fftSize 个点）。
   * 返回 this；结果在 this.amp / this.db 中（内部缓冲复用，勿长期持有）。
   */
  Analyzer.prototype.process = function (time) {
    var n = this.fftSize, re = this.re, im = this.im, w = this.window;
    var start = Math.max(0, time.length - n);
    var avail = time.length - start;
    var pad = n - avail;
    var i, k;
    for (i = 0; i < pad; i++) { re[i] = 0; im[i] = 0; }
    for (i = 0; i < avail; i++) { re[pad + i] = time[start + i] * w[pad + i]; im[pad + i] = 0; }
    this.fft.transform(re, im);

    var amp = this.amp, db = this.db, nBins = this.nBins, scale = this.scale;
    var halfScale = scale * 0.5;
    for (k = 0; k < nBins; k++) {
      var m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      var a = m * ((k === 0 || k === nBins - 1) ? halfScale : scale);
      amp[k] = a;
      db[k] = a > 1e-10 ? 20 * Math.log10(a) : DB_FLOOR;
    }
    return this;
  };

  /** 一次性算出 dB 数组（测试/离线用，会分配内存） */
  function spectrumDb(time, opts) {
    var a = new Analyzer(opts);
    a.process(time);
    return Float32Array.from(a.db);
  }

  /* ------------------------------------------------------------------ *
   * 功率域指数平均（看清稳定成分）：alpha=0 表示不平滑
   * ------------------------------------------------------------------ */

  function Averager(nBins) {
    this.power = new Float64Array(nBins || 0);
    this.db = new Float32Array(nBins || 0);
    this.ready = false;
  }

  Averager.prototype.resize = function (nBins) {
    if (this.power.length !== nBins) {
      this.power = new Float64Array(nBins);
      this.db = new Float32Array(nBins);
      this.ready = false;
    }
  };

  Averager.prototype.reset = function () { this.ready = false; };

  /** @param amp 已标定幅度谱（Analyzer.amp） */
  Averager.prototype.push = function (amp, alpha) {
    var n = amp.length, i, a;
    this.resize(n);
    var p = this.power, db = this.db;
    if (!this.ready || !(alpha > 0)) {
      for (i = 0; i < n; i++) { a = amp[i]; p[i] = a * a; }
      this.ready = true;
    } else {
      var keep = Math.min(0.999, alpha), fresh = 1 - keep;
      for (i = 0; i < n; i++) { a = amp[i]; p[i] = keep * p[i] + fresh * a * a; }
    }
    for (i = 0; i < n; i++) db[i] = p[i] > 1e-20 ? 10 * Math.log10(p[i]) : DB_FLOOR;
    return db;
  };

  /* ------------------------------------------------------------------ *
   * 滑动窗口最小值（Lemire 两遍法，O(n)）：用作峰值突出度的本底
   * ------------------------------------------------------------------ */

  function runningMin(v, k) {
    var n = v.length;
    if (k < 1) k = 1;
    if (k > n) k = n;
    var out = new Float64Array(n), f = new Float64Array(n), b = new Float64Array(n);
    var i, hi;
    for (i = 0; i < n; i++) f[i] = (i % k === 0) ? v[i] : Math.min(f[i - 1], v[i]);
    for (i = n - 1; i >= 0; i--) b[i] = (i % k === k - 1 || i === n - 1) ? v[i] : Math.min(b[i + 1], v[i]);
    for (i = 0; i < n; i++) { hi = Math.min(n - 1, i + k - 1); out[i] = Math.min(b[i], f[hi]); }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 峰值检测
   *   1) 局部极大（比左右线都高）
   *   2) 相对“局部本底”(滑动最小值) 的突出度 >= minProminenceDb
   *   3) 在最强峰的 relativeFloorDb 动态范围内
   *   4) 抛物线插值出亚线级频率
   * ------------------------------------------------------------------ */

  function findPeaks(db, binHz, opts) {
    opts = opts || {};
    var nBins = db.length;
    if (nBins < 3) return [];
    var maxPeaks = opts.maxPeaks || 8;
    var minDb = opts.minDb === undefined ? -140 : opts.minDb;
    var minProminenceDb = opts.minProminenceDb === undefined ? 8 : opts.minProminenceDb;
    var baselineBins = opts.baselineBins || 24;
    var minSeparationHz = opts.minSeparationHz || 0;
    var relativeFloorDb = opts.relativeFloorDb === undefined ? -70 : opts.relativeFloorDb;

    var globalMax = -Infinity, i, k;
    for (i = 0; i < nBins; i++) if (db[i] > globalMax) globalMax = db[i];
    var floorAbs = Math.max(minDb, globalMax + relativeFloorDb);

    var win = 2 * baselineBins + 1;
    var base = runningMin(db, Math.min(win, nBins));

    var out = [];
    for (k = 1; k < nBins - 1; k++) {
      var y0 = db[k - 1], y1 = db[k], y2 = db[k + 1];
      if (!(y1 >= y0 && y1 > y2)) continue;
      if (y1 < floorAbs) continue;
      var bi = Math.min(Math.max(k - baselineBins, 0), Math.max(0, nBins - win));
      if (y1 - base[bi] < minProminenceDb) continue;

      var denom = y0 - 2 * y1 + y2;
      var delta = denom !== 0 ? 0.5 * (y0 - y2) / denom : 0;
      if (!(delta > -1)) delta = -1;
      if (!(delta < 1)) delta = 1;
      var freq = (k + delta) * binHz;
      if (!(freq > 0)) continue;
      out.push({
        bin: k,
        delta: delta,
        freq: freq,
        db: y1 - 0.25 * (y0 - y2) * delta,
        binDb: y1,
        prominence: y1 - base[bi],
        baseline: base[bi]
      });
    }

    out.sort(function (a, b) { return b.db - a.db; });

    var picked = [];
    for (var p = 0; p < out.length && picked.length < maxPeaks; p++) {
      var cand = out[p];
      var sep = minSeparationHz > 0 ? minSeparationHz : Math.max(3 * binHz, cand.freq * 0.01);
      var ok = true;
      for (var q = 0; q < picked.length; q++) {
        if (Math.abs(picked[q].freq - cand.freq) < sep) { ok = false; break; }
      }
      if (ok) picked.push(cand);
    }
    return picked;
  }

  /* ------------------------------------------------------------------ *
   * 峰值跟踪：只有连续多帧都出现的峰才算“正在响的频率”
   * 瞬时噪声峰不会稳定命中同一频率，因此会被自动丢弃。
   * ------------------------------------------------------------------ */

  function PeakTracker(opts) {
    opts = opts || {};
    this.tolRatio = opts.tolRatio || 0.004;      // 匹配容差（相对频率）
    this.tolHz = opts.tolHz || 0;                // 绝对容差，0 = 自动 (2.5 条线)
    this.dbTol = opts.dbTol === undefined ? 12 : opts.dbTol; // 电平一致性容差 (dB)
    this.labelHits = opts.labelHits || 3;        // 连续命中帧数达标才显示
    this.maxMisses = opts.maxMisses || 2;        // 连续丢失帧数上限
    this.maxTracks = opts.maxTracks || 12;
    this.freqSmooth = opts.freqSmooth === undefined ? 0.6 : opts.freqSmooth;
    this.dbSmooth = opts.dbSmooth === undefined ? 0.5 : opts.dbSmooth;
    this.tracks = [];
    this.frames = 0;
  }

  PeakTracker.prototype.reset = function () { this.tracks = []; this.frames = 0; };

  PeakTracker.prototype.update = function (peaks, binHz) {
    var tracks = this.tracks, i, j;
    var used = [];
    for (j = 0; j < peaks.length; j++) used[j] = false;

    for (i = 0; i < tracks.length; i++) {
      var t = tracks[i];
      var tol = Math.max(this.tolHz || 2.5 * binHz, t.freq * this.tolRatio);
      var best = -1, bestErr = Infinity;
      for (j = 0; j < peaks.length; j++) {
        if (used[j]) continue;
        var err = Math.abs(peaks[j].freq - t.freq);
        // 真音频率稳定、电平也稳定；噪声峰两帧之间频率/电平都会乱跳
        if (err <= tol && Math.abs(peaks[j].db - t.db) <= this.dbTol && err < bestErr) { bestErr = err; best = j; }
      }
      if (best >= 0) {
        used[best] = true;
        var p = peaks[best];
        t.freq = t.freq * (1 - this.freqSmooth) + p.freq * this.freqSmooth;
        t.db = t.db * (1 - this.dbSmooth) + p.db * this.dbSmooth;
        t.hits++;
        t.misses = 0;
      } else {
        t.misses++;
        t.db -= 1.5; // 丢失帧电平衰减，避免残留显示
      }
    }

    for (j = 0; j < peaks.length; j++) {
      if (used[j]) continue;
      tracks.push({ freq: peaks[j].freq, db: peaks[j].db, hits: 1, misses: 0 });
    }

    var live = [];
    for (i = 0; i < tracks.length; i++) if (tracks[i].misses <= this.maxMisses) live.push(tracks[i]);
    live.sort(function (a, b) { return b.db - a.db; });
    if (live.length > this.maxTracks) live.length = this.maxTracks;
    this.tracks = live;
    this.frames++;

    var shown = [];
    for (i = 0; i < live.length; i++) if (live[i].hits >= this.labelHits) shown.push(live[i]);
    return shown;
  };

  /* ------------------------------------------------------------------ *
   * 音名 / 格式
   * ------------------------------------------------------------------ */

  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var A4 = 440;

  function frequencyToNote(freq) {
    if (!(freq > 0)) return null;
    var midiFloat = 69 + 12 * Math.log2(freq / A4);
    var midi = Math.round(midiFloat);
    if (midi < 0 || midi > 127) return null;
    var idx = ((midi % 12) + 12) % 12;
    return {
      midi: midi,
      name: NOTE_NAMES[idx],
      octave: Math.floor(midi / 12) - 1,
      cents: Math.round((midiFloat - midi) * 100),
      label: NOTE_NAMES[idx] + (Math.floor(midi / 12) - 1)
    };
  }

  function formatHz(freq, digits) {
    if (!isFinite(freq) || freq <= 0) return '--';
    if (freq >= 1000) return (freq / 1000).toFixed(digits === undefined ? 2 : digits) + ' kHz';
    return freq.toFixed(digits === undefined ? (freq < 100 ? 2 : 1) : digits) + ' Hz';
  }

  function formatDb(v) {
    if (!isFinite(v)) return '--';
    return (v > -0.05 ? '' : '') + v.toFixed(1) + ' dB';
  }

  /** 时域 RMS (dBFS)：总电平 */
  function rmsDb(samples) {
    var s = 0;
    for (var i = 0; i < samples.length; i++) s += samples[i] * samples[i];
    var r = Math.sqrt(s / Math.max(1, samples.length));
    return r > 1e-10 ? 20 * Math.log10(r) : DB_FLOOR;
  }

  return {
    DB_FLOOR: DB_FLOOR,
    WINDOWS: WINDOWS,
    WINDOW_TYPES: WINDOW_TYPES,
    NOTE_NAMES: NOTE_NAMES,
    FFT: FFT,
    Analyzer: Analyzer,
    Averager: Averager,
    PeakTracker: PeakTracker,
    createWindow: createWindow,
    coherentGain: coherentGain,
    enbw: enbw,
    runningMin: runningMin,
    normalizeFftSize: normalizeFftSize,
    spectrumDb: spectrumDb,
    findPeaks: findPeaks,
    frequencyToNote: frequencyToNote,
    formatHz: formatHz,
    formatDb: formatDb,
    rmsDb: rmsDb
  };
});
