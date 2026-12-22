/* audio-worklet.js — 在音频线程里做 10 Hz 特征提取，避免切后台时定时器被节流。
 * 输出：{type:'frame', frame:{t, rms, peak, low, mid, high, zcr, clipped}}
 * 可选：8 kHz / 16-bit PCM 小块，用于保存鼾声片段（默认关闭）。
 */

class Biquad {
  constructor(sr, f1, f2) {
    const nyq = sr / 2;
    const lo = Math.max(20, Math.min(f1, nyq * 0.95));
    const hi = Math.max(lo + 10, Math.min(f2, nyq * 0.98));
    const center = Math.sqrt(lo * hi);
    const q = Math.max(0.25, center / (hi - lo));
    const w0 = 2 * Math.PI * center / sr;
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    this.b0 = alpha / a0; this.b1 = 0; this.b2 = -alpha / a0;
    this.a1 = -2 * Math.cos(w0) / a0; this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2
      - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

class Band {
  constructor(sr, f1, f2) {
    this.a = new Biquad(sr, f1, f2);
    this.b = new Biquad(sr, f1, f2);
  }
  process(x) { return this.b.process(this.a.process(x)); }
}

class SleepMeter extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;
    this.frameLen = Math.max(128, Math.round(this.sr / 10));
    this.resetFrame();
    this.low = new Band(this.sr, 40, 300);
    this.mid = new Band(this.sr, 300, 2000);
    this.high = new Band(this.sr, 2000, 7000);
    this.prev = 0;
    this.sampleCount = 0;
    this.clipEnabled = false;

    // 8 kHz 片段：一阶低通 + 相位累加抽取。
    this.phase = 0;
    this.lp = 0;
    this.pcm = [];
    this.pcmStart = 0;
    this.pcmChunkSec = 0.5;

    this.port.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.type === 'config') {
        const enabling = !!msg.keepClips && !this.clipEnabled;
        this.clipEnabled = !!msg.keepClips;
        if (!this.clipEnabled) this.pcm = [];
        if (enabling) {
          this.pcm = [];
          this.pcmStart = this.sampleCount / this.sr;
          this.phase = 0;
          this.lp = 0;
        }
      }
      if (msg.type === 'ping') this.port.postMessage({ type: 'pong', t: this.sampleCount / this.sr });
    };
  }

  resetFrame() {
    this.sumSq = 0; this.peak = 0;
    this.lowSq = 0; this.midSq = 0; this.highSq = 0;
    this.zc = 0; this.clipped = 0; this.n = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const ch = input && input[0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        const x = ch[i];
        const lo = this.low.process(x);
        const mi = this.mid.process(x);
        const hi = this.high.process(x);
        this.sumSq += x * x;
        this.lowSq += lo * lo;
        this.midSq += mi * mi;
        this.highSq += hi * hi;
        const ax = x < 0 ? -x : x;
        if (ax > this.peak) this.peak = ax;
        if (ax > 0.995) this.clipped++;
        if (i > 0 && ((x >= 0) !== (this.prev >= 0)) && ax > 1e-5) this.zc++;
        this.prev = x;
        this.n++;
        this.sampleCount++;

        if (this.clipEnabled) this._pushPcm(x);
        if (this.n >= this.frameLen) this._emitFrame();
      }
    } else {
      // 没拿到输入时也持续发零帧，主线程可以据此判断麦克风断流。
      while (this.n < this.frameLen) {
        this.sumSq += 0; this.n++; this.sampleCount++;
      }
      if (this.n >= this.frameLen) this._emitFrame();
    }
    if (outputs && outputs[0]) {
      for (const channel of outputs[0]) channel.fill(0);
    }
    return true;
  }

  _emitFrame() {
    const n = Math.max(1, this.n);
    this.port.postMessage({
      type: 'frame',
      frame: {
        t: this.sampleCount / this.sr,
        rms: Math.sqrt(this.sumSq / n),
        peak: this.peak,
        low: Math.sqrt(this.lowSq / n),
        mid: Math.sqrt(this.midSq / n),
        high: Math.sqrt(this.highSq / n),
        zcr: this.zc / Math.max(1, n - 1),
        clipped: this.clipped / n
      }
    });
    this.resetFrame();
  }

  _pushPcm(x) {
    this.lp += 0.22 * (x - this.lp);
    this.phase += 8000 / this.sr;
    if (this.phase >= 1) {
      this.phase -= 1;
      const v = Math.max(-1, Math.min(1, this.lp));
      this.pcm.push(Math.round(v * 32767));
      if (this.pcm.length >= 8000 * this.pcmChunkSec) {
        const data = new Int16Array(this.pcm);
        this.port.postMessage(
          { type: 'pcm', start: this.pcmStart, sampleRate: 8000, data: data.buffer },
          [data.buffer]
        );
        this.pcmStart += this.pcm.length / 8000;
        this.pcm = [];
      }
    }
  }
}

registerProcessor('sleep-meter', SleepMeter);
