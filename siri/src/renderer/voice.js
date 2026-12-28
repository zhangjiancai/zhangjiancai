// Siri · voice.js
// 经典脚本（file:// 下无需 ES module / CORS）；对外挂载 window.SiriVoice。
(() => {
  'use strict';
// 麦克风采集（PCM16 / 16 kHz）+ 静音收尾 + TTS 播放与振幅分析 + Mock 合成人声包络。
// 不依赖任何外部资源。

const TARGET_RATE = 16000;
const WAVE_N = 72;
// Active-listening VAD tuning (2026-12-27): softer threshold and faster onset/tail stop
// so whispered or short replies are captured, while the adaptive noise floor still
// rejects steady room noise. All captured chunks are kept from capture start onward.
const VOICE_VAD = Object.freeze({
  noiseFloorMin: 0.0015,
  noiseFloorMax: 0.04,
  minThreshold: 0.008,
  noiseMultiplier: 2.2,
  thresholdBias: 0.0015,
  onsetMs: 48,
  speechHoldRatio: 0.72,
  endSilenceMs: 900,
  emptyTimeoutMs: 9000,
  maxCaptureMs: 16000,
});

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;

/** Uint8Array / ArrayBuffer / Buffer-like → 独立 ArrayBuffer 拷贝（decodeAudioData 会转移所有权） */
function toArrayBuffer(input) {
  if (!input) return new ArrayBuffer(0);
  if (input instanceof ArrayBuffer) return input.slice(0);
  if (ArrayBuffer.isView(input)) {
    return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  }
  if (typeof input === 'string') {
    const bin = atob(input);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  if (Array.isArray(input)) return new Uint8Array(input).buffer;
  if (input && input.type === 'Buffer' && Array.isArray(input.data)) return new Uint8Array(input.data).buffer;
  if (input && input.buffer) return toArrayBuffer(input.buffer);
  return new ArrayBuffer(0);
}

function floatToPcm16(input, inRate) {
  if (!input || input.length === 0) return new ArrayBuffer(0);
  let out;
  if (Math.abs(inRate - TARGET_RATE) < 1) {
    out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const v = clamp(input[i], -1, 1);
      out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    }
  } else {
    const ratio = inRate / TARGET_RATE;
    const outLen = Math.max(1, Math.floor(input.length / ratio));
    out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = input[i0] ?? 0;
      const b = input[Math.min(i0 + 1, input.length - 1)] ?? a;
      const v = clamp(a + (b - a) * frac, -1, 1);
      out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    }
  }
  return out.buffer;
}

function friendlyMicError(error) {
  const name = String(error?.name || error?.message || '');
  if (/NotAllowed|Permission|Security/i.test(name)) return '还没有拿到麦克风的许可。允许Siri使用麦克风后，再点一下声纹好吗？';
  if (/NotFound|DevicesNotFound|Overconstrained/i.test(name)) return '没有找到可用的麦克风，检查一下设备连接好吗？';
  if (/NotReadable|TrackStart|Abort/i.test(name)) return '麦克风好像正被别的程序占用着，稍等一下再试好吗？';
  return '刚才没能打开麦克风，再试一次好吗？';
}

/* ----------------------------------------------------------------------------
 * Mock / 视觉：合成「人声包络」——不发声，只给 orb 与声纹提供有节奏的振幅。
 * ------------------------------------------------------------------------- */

function buildSpeechPlan(text) {
  const units = [];
  let raw = 0;
  for (const ch of Array.from(String(text || ''))) {
    let w = 1;
    let amp = 0.62 + 0.38 * Math.abs(Math.sin((raw + 1) * 12.9898) * 43758.5453 % 1);
    if (/[，,、；;：:]/.test(ch)) { w = 1.9; amp = 0; }
    else if (/[。！？!?…—]/.test(ch)) { w = 2.7; amp = 0; }
    else if (/\s/.test(ch)) { w = 0.7; amp = 0; }
    else if (/["“”‘’（）()《》「」【】]/.test(ch)) { w = 0.4; amp = 0; }
    units.push({ start: raw, dur: w, amp });
    raw += w;
  }
  if (!units.length) { units.push({ start: 0, dur: 1, amp: 0.6 }); raw = 1; }
  const unitMs = 172;
  const durationMs = clamp(raw * unitMs, 1500, 11000);
  const scale = durationMs / (raw * unitMs);
  for (const u of units) { u.start *= scale; u.dur *= scale; }
  return { units, durationMs, text: String(text || '') };
}

/** 0..1 振幅包络（模拟音节、停顿与句尾收束） */
function sampleSpeechPlan(plan, elapsed) {
  const { units, durationMs } = plan;
  if (elapsed < 0 || elapsed >= durationMs) return 0;
  // 二分找当前音节
  let lo = 0, hi = units.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (units[mid].start <= elapsed) lo = mid; else hi = mid - 1;
  }
  const u = units[lo];
  const p = clamp((elapsed - u.start) / Math.max(1, u.dur), 0, 1);
  let env;
  if (u.amp <= 0) {
    // 停顿：句尾余韵慢慢收掉
    env = 0.16 * Math.pow(1 - p, 2.4);
  } else {
    const arch = Math.pow(Math.sin(Math.PI * clamp(p * 1.04, 0, 1)), 0.72);
    const ripple = 0.78 + 0.22 * Math.sin(p * Math.PI * 3 + lo * 1.37);
    env = u.amp * (0.13 + 0.87 * arch * ripple);
  }
  // 整体起音与收音
  const attack = clamp(elapsed / 130, 0, 1);
  const release = clamp((durationMs - elapsed) / 260, 0, 1);
  return clamp(env * (0.45 + 0.55 * attack) * (0.35 + 0.65 * release), 0, 1);
}

function synthWave(elapsed, env, seed = 0) {
  const t = elapsed / 1000;
  const f = 118 + 46 * Math.sin(t * 2.1 + seed) + 22 * Math.sin(t * 5.3);
  return clamp(env * (0.62 * Math.sin(2 * Math.PI * f * t) + 0.26 * Math.sin(2 * Math.PI * f * 2.02 * t + 1.1) + 0.12 * Math.sin(2 * Math.PI * f * 3.1 * t + 0.4)), -1, 1);
}

/* ----------------------------------------------------------------------------
 * VoiceIO
 * ------------------------------------------------------------------------- */

class VoiceIO {
  constructor(handlers = {}) {
    this.h = handlers;
    this.cap = null;
    this.play = null;
    this.simSpeech = null;
    this.micLevel = 0;
    this.speechLevel = 0;
    this.wave = new Float32Array(WAVE_N);
    this._autoFired = false;
    this._playCtx = null;
    this._speakSeq = 0;
    this._lastTick = 0;
    this._mode = 'idle'; // idle | capture | speech
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('beforeunload', () => { try { this.cancelCapture(); } catch { /* ignore */ } });
    }
  }

  get capturing() { return !!this.cap; }
  get speaking() { return !!(this.play || this.simSpeech); }
  get captureMode() { return this.cap ? this.cap.mode : null; }

  /* ------------------------------- 采集 ------------------------------- */

  async startCapture({ allowSimulation = false, simDuration = 2900 } = {}) {
    this.cancelCapture();
    this._autoFired = false;
    this.micLevel = 0;
    this.wave.fill(0);
    const md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === 'function') {
      let stream = null;
      try {
        stream = await md.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
        const ok = await this._wireCapture(stream);
        if (ok) return true;
      } catch (error) {
        try { stream?.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
        if (!allowSimulation) {
          const friendly = new Error(friendlyMicError(error));
          friendly.code = 'mic';
          throw friendly;
        }
      }
    } else if (!allowSimulation) {
      const friendly = new Error('这台设备暂时没有办法使用麦克风。');
      friendly.code = 'mic';
      throw friendly;
    }
    // 预览 / Mock 没有麦克风时：给出一段柔和的「假想聆听」供演示，不产生任何真实音频上行。
    this.cap = {
      mode: 'sim',
      startedAt: performance.now(),
      simDuration,
      speech: true,
      chunks: [],
      level: 0,
    };
    return true;
  }

  async _wireCapture(stream) {
    let ctx;
    try { ctx = new AudioContext({ sampleRate: TARGET_RATE, latencyHint: 'interactive' }); }
    catch { ctx = new AudioContext(); }
    if (!ctx) throw new Error('no audio context');
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* ignore */ } }
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.5;
    const zero = ctx.createGain();
    zero.gain.value = 0;
    source.connect(analyser);
    zero.connect(ctx.destination);

    const cap = {
      mode: 'real', stream, ctx, source, analyser, zero,
      chunks: [],
      inRate: ctx.sampleRate || TARGET_RATE,
      startedAt: performance.now(),
      noiseFloor: 0.007,
      lastVoiceAt: 0,
      loudMs: 0,
      speech: false,
      level: 0,
      tap: null,
      processor: null,
    };
    let tap = null;
    try {
      if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
        const url = new URL('pcm-worklet.js', document.baseURI).href;
        await ctx.audioWorklet.addModule(url);
        tap = new AudioWorkletNode(ctx, 'pcm-tap', {
          numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit',
        });
        tap.port.onmessage = (event) => {
          if (this.cap !== cap) return;
          const data = event.data;
          if (data && data.samples && data.samples.length) cap.chunks.push(new Float32Array(data.samples));
        };
        analyser.connect(tap);
        tap.connect(zero);
        cap.tap = tap;
      }
    } catch (error) {
      tap = null;
      console.info('[voice] AudioWorklet unavailable, falling back to ScriptProcessor.', error?.message || error);
    }
    if (!tap) {
      try {
        const sp = ctx.createScriptProcessor(4096, 1, 1);
        sp.onaudioprocess = (event) => {
          if (this.cap !== cap) return;
          cap.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
        };
        analyser.connect(sp);
        sp.connect(zero);
        cap.processor = sp;
      } catch (error) {
        try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
        try { ctx.close(); } catch { /* ignore */ }
        throw error;
      }
    }
    this.cap = cap;
    return true;
  }

  /** 供 UI 每帧调用：更新电平、波形、静音检测。 */
  tick(now) {
    const dt = Math.min(64, Math.max(0, now - (this._lastTick || now)));
    this._lastTick = now;
    const cap = this.cap;
    if (cap) {
      if (cap.mode === 'real') {
        const arr = cap.buf || (cap.buf = new Float32Array(cap.analyser.fftSize));
        cap.analyser.getFloatTimeDomainData(arr);
        let sum = 0;
        for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
        const rms = Math.sqrt(sum / arr.length);
        if (rms < cap.noiseFloor * 1.8) cap.noiseFloor = cap.noiseFloor * 0.965 + rms * 0.035;
        cap.noiseFloor = clamp(cap.noiseFloor, VOICE_VAD.noiseFloorMin, VOICE_VAD.noiseFloorMax);
        const threshold = Math.max(VOICE_VAD.minThreshold, cap.noiseFloor * VOICE_VAD.noiseMultiplier + VOICE_VAD.thresholdBias);
        if (rms > threshold) {
          cap.lastVoiceAt = now;
          cap.loudMs += dt;
          if (!cap.speech && cap.loudMs >= VOICE_VAD.onsetMs) cap.speech = true;
        } else {
          // Hold the last-voice timestamp on quiet trailing syllables (hysteresis),
          // so a gentle ending isn't cut off by the 900ms silence tail.
          if (cap.speech && rms > threshold * VOICE_VAD.speechHoldRatio) cap.lastVoiceAt = now;
          cap.loudMs = Math.max(0, cap.loudMs - dt * 1.3);
        }
        const level = Math.min(1, Math.pow(rms * 6.4, 0.7));
        cap.level = level;
        this.micLevel = lerp(this.micLevel, level, level > this.micLevel ? 0.55 : 0.16);
        const step = arr.length / WAVE_N;
        for (let i = 0; i < WAVE_N; i++) {
          const idx = Math.min(arr.length - 1, Math.floor(i * step));
          const target = clamp(arr[idx] * 6.4, -1, 1);
          this.wave[i] += (target - this.wave[i]) * 0.62;
        }
        if (!this._autoFired) {
          const elapsed = now - cap.startedAt;
          const sinceVoice = now - (cap.lastVoiceAt || cap.startedAt);
          if (cap.speech && elapsed > 600 && sinceVoice >= VOICE_VAD.endSilenceMs) this._fireAuto('silence');
          else if (elapsed >= VOICE_VAD.maxCaptureMs) this._fireAuto('max');
          else if (!cap.speech && elapsed >= VOICE_VAD.emptyTimeoutMs) this._fireAuto('silence-empty');
        }
      } else {
        const el = now - cap.startedAt;
        const t = el / 1000;
        const syl = Math.abs(Math.sin(t * 3.1 + Math.sin(t * 1.3) * 0.8));
        const arch = 0.25 + 0.55 * Math.pow(syl, 1.6) + 0.16 * Math.pow(Math.abs(Math.sin(t * 7.3)), 2);
        const lvl = clamp(arch, 0, 1);
        cap.level = lvl;
        this.micLevel = lerp(this.micLevel, lvl, 0.3);
        for (let i = 0; i < WAVE_N; i++) {
          const x = i / WAVE_N;
          this.wave[i] = clamp((Math.sin(x * Math.PI * 6 - t * 9) * 0.5 + Math.sin(x * Math.PI * 13 + t * 5.2) * 0.32 + Math.sin(x * Math.PI * 23 - t * 13) * 0.18) * lvl * 1.25, -1, 1);
        }
        if (el >= cap.simDuration) this._fireAuto('sim');
      }
    } else {
      this.micLevel *= 0.8;
      if (this.micLevel < 0.002) this.micLevel = 0;
    }

    // ---- 朗读 / 模拟朗读 ----
    const play = this.play;
    const sim = this.simSpeech;
    if (play) {
      const arr = play.buf;
      play.analyser.getFloatTimeDomainData(arr);
      let sum = 0;
      for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
      const rms = Math.sqrt(sum / arr.length);
      const level = Math.min(1, Math.pow(rms * 5.5, 0.78));
      this.speechLevel = lerp(this.speechLevel, level, level > this.speechLevel ? 0.55 : 0.1);
      const step = arr.length / WAVE_N;
      for (let i = 0; i < WAVE_N; i++) {
        const idx = Math.min(arr.length - 1, Math.floor(i * step));
        this.wave[i] += (clamp(arr[idx] * 5.5, -1, 1) - this.wave[i]) * 0.6;
      }
      if (!cap && now - play.startedAt > play.durationMs + 260) this.finishSpeech();
    } else if (sim) {
      const el = now - sim.startedAt;
      if (el >= sim.durationMs) {
        this.finishSpeech();
      } else {
        const env = sampleSpeechPlan(sim.plan, el);
        this.speechLevel = lerp(this.speechLevel, env, env > this.speechLevel ? 0.42 : 0.2);
        for (let i = 0; i < WAVE_N; i++) {
          const target = synthWave(el + i * 4.2, env, 0.7);
          this.wave[i] += (target - this.wave[i]) * 0.55;
        }
      }
    } else if (!cap) {
      this.speechLevel *= 0.82;
      if (this.speechLevel < 0.002) this.speechLevel = 0;
      for (let i = 0; i < WAVE_N; i++) this.wave[i] *= 0.86;
    }
  }

  _fireAuto(reason) {
    if (this._autoFired) return;
    this._autoFired = true;
    try { this.h.onAutoStop?.(reason); } catch (error) { console.error('[voice] autoStop handler', error); }
  }

  /** 结束采集并取回 16k PCM16。无采集时返回 null。 */
  stopCapture() {
    const cap = this.cap;
    if (!cap) return null;
    this.cap = null;
    const now = performance.now();
    if (cap.mode === 'real') {
      try { cap.tap?.port?.close?.(); } catch { /* ignore */ }
      try { cap.processor?.disconnect(); } catch { /* ignore */ }
      try { cap.source?.disconnect(); cap.analyser?.disconnect(); cap.zero?.disconnect(); } catch { /* ignore */ }
      try { cap.stream?.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
      try { cap.ctx?.close?.().catch(() => {}); } catch { /* ignore */ }
      let total = 0;
      for (const c of cap.chunks) total += c.length;
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of cap.chunks) { merged.set(c, off); off += c.length; }
      return {
        pcm: floatToPcm16(merged, cap.inRate),
        sampleRate: TARGET_RATE,
        durationMs: Math.round(now - cap.startedAt),
        speechDetected: !!cap.speech,
        simulated: false,
        samples: total,
        inRate: cap.inRate,
      };
    }
    return {
      pcm: null,
      sampleRate: TARGET_RATE,
      durationMs: Math.round(now - cap.startedAt),
      speechDetected: false,
      simulated: true,
      samples: 0,
    };
  }

  cancelCapture() {
    const cap = this.cap;
    if (!cap) return;
    this.cap = null;
    if (cap.mode === 'real') {
      try { cap.tap?.port?.close?.(); } catch { /* ignore */ }
      try { cap.processor?.disconnect(); } catch { /* ignore */ }
      try { cap.source?.disconnect(); } catch { /* ignore */ }
      try { cap.analyser?.disconnect(); } catch { /* ignore */ }
      try { cap.zero?.disconnect(); } catch { /* ignore */ }
      try { cap.stream?.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
      try { cap.ctx?.close?.().catch(() => {}); } catch { /* ignore */ }
    }
    this._autoFired = true;
    this.micLevel = 0;
  }

  /* ------------------------------- 朗读 ------------------------------- */

  _ctx() {
    if (!this._playCtx || this._playCtx.state === 'closed') {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw new Error('这台设备不支持音频播放。');
      this._playCtx = new Ctor();
    }
    return this._playCtx;
  }

  /** 播放主进程 synthesizeSpeech 返回的音频。返回 true=已开始；false=被后来的请求取消。 */
  async playAudio(bytes, { volume = 1 } = {}) {
    this.stopSpeech();
    const token = ++this._speakSeq;
    const ctx = this._ctx();
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* ignore */ } }
    const ab = toArrayBuffer(bytes);
    if (!ab.byteLength) throw new Error('朗读音频是空的。');
    const buffer = await ctx.decodeAudioData(ab.slice(0));
    if (token !== this._speakSeq) return false;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.7;
    const gainNode = ctx.createGain();
    const requested = Number(volume);
    gainNode.gain.value = Number.isFinite(requested) ? Math.max(0.1, Math.min(2, requested)) : 1;
    src.connect(analyser);
    analyser.connect(gainNode);
    gainNode.connect(ctx.destination);
    this.play = {
      token, src, analyser, gainNode,
      buf: new Float32Array(analyser.fftSize),
      startedAt: performance.now(),
      durationMs: Math.round(buffer.duration * 1000),
    };
    src.onended = () => {
      if (this.play && this.play.token === token) this.finishSpeech();
    };
    try { this.h.onSpeechStart?.({ kind: 'real' }); } catch (error) { console.error(error); }
    try { src.start(); } catch (error) { this.finishSpeech(); throw error; }
    return true;
  }

  /** Mock / 预览：无音频的合成朗读（只驱动视觉与声纹，不发声）。 */
  simulateSpeech(text) {
    this.stopSpeech();
    const token = ++this._speakSeq;
    const plan = buildSpeechPlan(text);
    this.simSpeech = { token, plan, startedAt: performance.now(), durationMs: plan.durationMs };
    try { this.h.onSpeechStart?.({ kind: 'sim' }); } catch (error) { console.error(error); }
    return plan.durationMs;
  }

  /** 立即停止（本地播放与模拟朗读）。触发一次 onSpeechEnd（若之前在播）。 */
  stopSpeech() {
    this._speakSeq += 1;
    this.finishSpeech();
  }

  finishSpeech() {
    const was = !!(this.play || this.simSpeech);
    const play = this.play;
    this.play = null;
    this.simSpeech = null;
    if (play) {
      try { play.src.onended = null; } catch { /* ignore */ }
      try { play.src.stop(); } catch { /* ignore */ }
      try { play.src.disconnect(); play.analyser.disconnect(); play.gainNode?.disconnect(); } catch { /* ignore */ }
    }
    this.speechLevel = 0;
    if (was) {
      try { this.h.onSpeechEnd?.(); } catch (error) { console.error('[voice] speechEnd handler', error); }
    }
  }
}

  const voiceApi = { VoiceIO, WAVE_N, VOICE_VAD, toArrayBuffer, sampleSpeechPlan };
  if (typeof window !== 'undefined') window.SiriVoice = voiceApi;
  if (typeof module !== 'undefined' && module.exports) module.exports = voiceApi;
})();
