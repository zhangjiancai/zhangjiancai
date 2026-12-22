/* audio-engine.js — 麦克风采集 + AudioWorklet（失败时退回 AnalyserNode）。
 * 只把 10 Hz 特征和可选片段交给上层，不把整夜音频留在内存。
 */

export class AudioEngine {
  constructor({ onFrame, onPcm, onStatus } = {}) {
    this.onFrame = onFrame;
    this.onPcm = onPcm;
    this.onStatus = onStatus;
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.source = null;
    this.gain = null;
    this.analyser = null;
    this.timer = null;
    this.running = false;
    this.mode = 'idle';
    this.keepClips = false;
    this.frames = 0;
  }

  static secure() {
    return typeof window !== 'undefined'
      && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1');
  }

  async start({ keepClips = false } = {}) {
    if (this.running) return this.info();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('这个浏览器不支持麦克风采集，建议使用最新版 Chrome / Edge / Safari。');
    }
    if (!AudioEngine.secure()) {
      throw new Error('麦克风只能在 HTTPS 或 localhost 下使用。请用 start-sleep.cmd 在本机打开，或把应用部署到 HTTPS。');
    }

    this.keepClips = keepClips;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      },
      video: false
    });

    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC({ latencyHint: 'playback' });
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    this.source = this.ctx.createMediaStreamSource(this.stream);

    try {
      if (!this.ctx.audioWorklet) throw new Error('no audioWorklet');
      await this.ctx.audioWorklet.addModule(new URL('./audio-worklet.js', import.meta.url));
      this.node = new AudioWorkletNode(this.ctx, 'sleep-meter', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1]
      });
      this.node.port.onmessage = (ev) => this._message(ev.data);
      this.node.port.postMessage({ type: 'config', keepClips: this.keepClips });
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0;
      this.source.connect(this.node);
      this.node.connect(this.gain);
      this.gain.connect(this.ctx.destination);
      this.mode = 'worklet';
      this._status('live', 'AudioWorklet 运行中', { mode: this.mode });
    } catch (err) {
      console.warn('AudioWorklet unavailable, falling back to AnalyserNode', err);
      this._startFallback();
    }

    this.running = true;
    for (const track of this.stream.getAudioTracks()) {
      track.onended = () => {
        if (this.running) this._status('error', '麦克风被系统或其它应用中断');
      };
      track.onmute = () => this._status('muted', '麦克风暂时静音');
      track.onunmute = () => this._status('live', '麦克风恢复');
    }
    this._status('live', '正在守夜', this.info());
    return this.info();
  }

  _startFallback() {
    this.mode = 'analyser';
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.source.connect(this.analyser);
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 0;
    this.analyser.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    const bins = new Float32Array(this.analyser.frequencyBinCount);
    const td = new Float32Array(this.analyser.fftSize);
    const nyq = this.ctx.sampleRate / 2;
    const binHz = nyq / bins.length;
    let start = this.ctx.currentTime;
    this.timer = setInterval(() => {
      if (!this.analyser) return;
      this.analyser.getFloatFrequencyData(bins);
      this.analyser.getFloatTimeDomainData(td);
      let sumSq = 0, peak = 0, zc = 0, clipped = 0;
      for (let i = 0; i < td.length; i++) {
        const x = td[i];
        sumSq += x * x;
        const ax = Math.abs(x);
        if (ax > peak) peak = ax;
        if (ax > 0.995) clipped++;
        if (i > 0 && ((x >= 0) !== (td[i - 1] >= 0)) && ax > 1e-5) zc++;
      }
      const band = (f1, f2) => {
        let p = 0;
        for (let i = Math.ceil(f1 / binHz); i <= Math.floor(f2 / binHz) && i < bins.length; i++) {
          p += Math.pow(10, bins[i] / 10);
        }
        return Math.sqrt(p);
      };
      const t = this.ctx.currentTime - start;
      this._message({
        type: 'frame',
        frame: {
          t,
          rms: Math.sqrt(sumSq / td.length),
          peak,
          low: band(40, 300),
          mid: band(300, 2000),
          high: band(2000, 7000),
          zcr: zc / (td.length - 1),
          clipped: clipped / td.length
        }
      });
    }, 100);
    this._status('degraded', '使用兼容模式收音', { mode: this.mode });
  }

  _message(msg) {
    if (!msg) return;
    if (msg.type === 'frame') {
      this.frames++;
      if (this.onFrame) this.onFrame(msg.frame);
    } else if (msg.type === 'pcm') {
      if (this.onPcm) {
        this.onPcm({
          start: msg.start,
          sampleRate: msg.sampleRate,
          data: new Int16Array(msg.data)
        });
      }
    } else if (msg.type === 'pong') {
      this.lastPong = msg.t;
    }
  }

  _status(state, message, extra = {}) {
    if (this.onStatus) this.onStatus({ state, message, ...extra });
  }

  setKeepClips(enabled) {
    this.keepClips = !!enabled;
    if (this.node) this.node.port.postMessage({ type: 'config', keepClips: this.keepClips });
  }

  info() {
    return {
      mode: this.mode,
      sampleRate: this.ctx?.sampleRate || null,
      frames: this.frames,
      state: this.ctx?.state || 'closed',
      keepClips: this.keepClips
    };
  }

  async stop() {
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    try { this.node?.port.postMessage({ type: 'close' }); } catch { /* noop */ }
    try { this.node?.disconnect(); } catch { /* noop */ }
    try { this.source?.disconnect(); } catch { /* noop */ }
    try { this.gain?.disconnect(); } catch { /* noop */ }
    try { this.analyser?.disconnect(); } catch { /* noop */ }
    try { this.stream?.getTracks().forEach((t) => t.stop()); } catch { /* noop */ }
    try { await this.ctx?.close(); } catch { /* noop */ }
    this.node = this.source = this.gain = this.analyser = this.ctx = this.stream = null;
    this.mode = 'idle';
    this._status('stopped', '已停止收音');
  }
}
