/* features.js — 实时特征聚合、逐秒声学分类、事件切分。
 * 输入是 audio-worklet.js / dsp.analyzeSamples 产出的 100 ms 帧。
 */
import { ampToDb, BreathEstimator, clamp, median, quantile, stdDev } from './dsp.js';


export const DEFAULTS = {
  epochSec: 30,
  splOffset: 95,      // dBFS -> 估算 dB(A)，可在设置里校准
  snoreLevel: 7,      // 高于本底多少 dB 才可能判为鼾声
  movementLevel: 9,
  noiseLevel: 8
};

export class SignalClassifier {
  constructor({ splOffset = DEFAULTS.splOffset, model = null } = {}) {
    this.splOffset = splOffset;
    this.model = model || null;
    this.floor = null;
    this.floorWarmup = [];
    this.lastLabel = 'quiet';
    this.breath = new BreathEstimator();
    this.breathEstimate = null;
    this.dbHistory = [];
    this.seconds = 0;
  }

  /** @param {{t:number,dbfs:number,lowRatio:number,highRatio:number,zcr:number,clipped:number}} sec */
  classify(sec) {
    const db = sec.dbfs;
    if (this.floor === null) {
      this.floorWarmup.push(db);
      if (this.floorWarmup.length >= 10) this.floor = median(this.floorWarmup);
    }

    const floor = this.floor === null ? db : this.floor;
    const level = db - floor;

    // 本底只慢慢向上爬，遇到更安静的时刻快速回落。
    if (this.floor !== null && level < 3.5) {
      const rate = db < this.floor ? 0.08 : 0.012;
      this.floor += rate * (db - this.floor);
    }

    this.breathEstimate = this.breath.estimate();
    const periodicity = this.breathEstimate ? this.breathEstimate.corr : 0;
    const bpm = this.breathEstimate ? this.breathEstimate.bpm : 0;

    let label = 'quiet';
    const low = sec.lowRatio;
    const high = sec.highRatio;
    const zcr = sec.zcr;

    this.dbHistory.push(db);
    if (this.dbHistory.length > 12) this.dbHistory.shift();
    // 用最近 3 秒判断“稳态”。窗口太长会把“安静 -> 空调突然启动”的跳变
    // 误当成呼吸起伏；3 秒足够抓住 0.2–0.3 Hz 的鼾声包络变化。
    const recent = this.dbHistory.slice(-3);
    const enough = recent.length >= 3;
    const steady = enough && stdDev(recent) < 0.8;

    const snoreShape = low > 0.48 && zcr < 0.17 && level > 6;
    const periodic = periodicity > 0.26 && bpm >= 8 && bpm <= 30;
    // 稳态低频（空调/冰箱）没有呼吸起伏，不能只凭“低频多”判成鼾声。
    if (snoreShape && enough && !steady && (periodic || level > 12)) {
      label = 'snore';
    } else if (level > 13 && (high > 0.16 || zcr > 0.11 || sec.clipped > 0.02)) {
      label = 'movement';
    } else if (level > 8.5) {
      label = 'noise';
    } else if (level > 6 && low > 0.62 && !periodic) {
      // 持续低频轰鸣（空调、冰箱）：算环境声，不算鼾声。
      label = 'noise';
    }

    sec.ruleLabel = label;
    sec.labelSource = 'rule';
    sec.label = label;
    // 可选：本地训练的个人模型只在留出验证合格且概率足够高时覆盖规则标签。
    if (this.model) this.model.apply(sec);
    label = sec.label;

    // 安静到几乎无声的帧不喂给呼吸估计，避免把本底噪声当呼吸。
    const active = label === 'quiet' || label === 'snore';
    this.breath.push(sec.t, db, active);
    sec.label = label;
    sec.level = Math.round(level * 10) / 10;
    sec.periodicity = Math.round(periodicity * 100) / 100;
    sec.steady = steady;
    sec.breathBpm = this.breathEstimate ? this.breathEstimate.bpm : null;
    this.lastLabel = label;
    this.seconds++;
    return label;
  }
}

const EVENT_MIN = { snore: 4, voice: 1, movement: 1, noise: 4 };
const EVENT_LABEL = { snore: '打鼾', voice: '人声', movement: '体动', noise: '环境声' };

/** 逐秒标签 -> 连续事件，短间隔同类事件合并。 */
export class EventTracker {
  constructor({ onEvent } = {}) {
    this.onEvent = onEvent;
    this.run = null;
    this.events = [];
  }

  push(sec) {
    const label = sec.label;
    if (!this.run) {
      this.run = { label, start: sec.t, end: sec.t + 1, seconds: [sec] };
      return;
    }
    if (label === this.run.label) {
      this.run.end = sec.t + 1;
      this.run.seconds.push(sec);
      if (this.run.seconds.length > 900) this.run.seconds.shift();
      return;
    }
    this._close(this.run);
    this.run = { label, start: sec.t, end: sec.t + 1, seconds: [sec] };
  }

  flush() {
    if (this.run) this._close(this.run);
    this.run = null;
    if (this._mergeTimer) clearTimeout(this._mergeTimer);
  }

  _close(run) {
    const dur = run.end - run.start;
    const min = EVENT_MIN[run.label] || 0;
    if (!EVENT_LABEL[run.label] || dur < min) return;

    const levels = run.seconds.map((s) => s.dba || s.dbfs || -100);
    const event = {
      type: run.label,
      label: EVENT_LABEL[run.label],
      start: Math.round(run.start * 10) / 10,
      end: Math.round(run.end * 10) / 10,
      durationSec: Math.round(dur * 10) / 10,
      peakDba: Math.round(Math.max(...levels)),
      avgDba: Math.round(levels.reduce((a, b) => a + b, 0) / levels.length),
      confidence: run.label === 'snore'
        ? clamp(0.45 + dur / 120, 0.45, 0.92)
        : run.label === 'voice' ? 0.62 : 0.8
    };

    const prev = this.events[this.events.length - 1];
    if (prev && prev.type === event.type && event.start - prev.end <= 20) {
      prev.end = event.end;
      prev.durationSec = Math.round((prev.end - prev.start) * 10) / 10;
      prev.peakDba = Math.max(prev.peakDba, event.peakDba);
      prev.avgDba = Math.round((prev.avgDba + event.avgDba) / 2);
      prev.confidence = Math.max(prev.confidence, event.confidence);
    } else {
      this.events.push(event);
      if (this.onEvent) this.onEvent(event);
    }
  }
}

/** 把秒级数据聚合成 AASM 风格的 30 秒 epoch（但只用于声学统计）。 */
export class EpochAggregator {
  constructor({ epochSec = 30, onEpoch } = {}) {
    this.epochSec = epochSec;
    this.onEpoch = onEpoch;
    this.buffer = [];
    this.index = 0;
  }

  push(sec) {
    const epochStart = this.index * this.epochSec;
    if (sec.t + 1 <= epochStart) return;
    if (sec.t >= epochStart + this.epochSec) {
      this._flush();
      this.index++;
      // 跳过空隙（页面卡顿/切后台）时也要推进 epoch 编号。
      while (sec.t >= (this.index + 1) * this.epochSec) this.index++;
    }
    this.buffer.push(sec);
  }

  flush() { this._flush(); }

  _flush() {
    if (!this.buffer.length) return;
    const secs = this.buffer;
    this.buffer = [];
    const t = this.index * this.epochSec;
    const dbs = secs.map((s) => s.dbfs);
    const dba = secs.map((s) => s.dba);
    const leqDbfs = 10 * Math.log10(secs.reduce((a, s) => a + Math.pow(10, s.dbfs / 10), 0) / secs.length);
    const quietSec = secs.filter((s) => s.label === 'quiet').length;
    const snoreSec = secs.filter((s) => s.label === 'snore').length;
    const voiceSec = secs.filter((s) => s.label === 'voice').length;
    const movementSec = secs.filter((s) => s.label === 'movement').length;
    const noiseSec = secs.filter((s) => s.label === 'noise').length;
    const modelSec = secs.filter((s) => s.labelSource === 'model').length;

    // 主导标签必须达到各自的最低占比；先满足门槛的标签里取占比最高者。
    const candidates = [
      ['snore', snoreSec, 0.18],
      ['voice', voiceSec, 0.18],
      ['movement', movementSec, 0.2],
      ['noise', noiseSec, 0.35]
    ].filter(([, n, share]) => n >= Math.max(1, Math.ceil(secs.length * share)));
    candidates.sort((a, b) => b[1] - a[1]);
    const label = candidates[0]?.[0] || 'quiet';

    const breathSecs = secs.filter((s) => s.breathBpm && s.periodicity > 0.22);
    const breathBpm = breathSecs.length
      ? Math.round(median(breathSecs.map((s) => s.breathBpm)) * 10) / 10
      : null;
    const breathConf = breathSecs.length
      ? Math.round(median(breathSecs.map((s) => s.periodicity)) * 100) / 100
      : 0;

    const epoch = {
      t,
      durationSec: secs.length,
      dbfs: Math.round(leqDbfs * 10) / 10,
      dba: Math.round((leqDbfs + (secs[0].splOffset || DEFAULTS.splOffset)) * 10) / 10,
      dbMean: Math.round((dbs.reduce((a, b) => a + b, 0) / dbs.length) * 10) / 10,
      dbP95: Math.round(quantile(dba, 0.95) * 10) / 10,
      dbMax: Math.round(Math.max(...dba) * 10) / 10,
      dbMin: Math.round(Math.min(...dba) * 10) / 10,
      dbStd: Math.round(stdDev(dba) * 10) / 10,
      lowRatio: Math.round((secs.reduce((a, s) => a + s.lowRatio, 0) / secs.length) * 100) / 100,
      highRatio: Math.round((secs.reduce((a, s) => a + s.highRatio, 0) / secs.length) * 100) / 100,
      zcr: Math.round((secs.reduce((a, s) => a + s.zcr, 0) / secs.length) * 1000) / 1000,
      clippedPct: Math.round((secs.reduce((a, s) => a + s.clipped, 0) / secs.length) * 1000) / 10,
      quietSec,
      snoreSec,
      voiceSec,
      movementSec,
      noiseSec,
      modelSec,
      breathBpm,
      breathConf,
      label
    };
    if (this.onEpoch) this.onEpoch(epoch);
  }
}

/**
 * 一站式在线特征管道。
 * onSecond(sec) / onEpoch(epoch) 每个回调都能拿到已经带 label 的数据。
 */
export class OnlineFeatures {
  constructor({
    sampleRate = 48000,
    splOffset = DEFAULTS.splOffset,
    epochSec = DEFAULTS.epochSec,
    onSecond,
    onEpoch,
    onEvent,
    model = null
  } = {}) {
    this.sampleRate = sampleRate;
    this.splOffset = splOffset;
    this.classifier = new SignalClassifier({ splOffset, model });
    this.events = new EventTracker({ onEvent });
    this.epochs = new EpochAggregator({ epochSec, onEpoch });
    this.onSecond = onSecond;
    this.secStart = null;
    this.acc = null;
    this.seconds = 0;
  }

  _newSecond(t) {
    return {
      t, splOffset: this.splOffset,
      sumSq: 0, peak: 0, sumLow: 0, sumMid: 0, sumHigh: 0,
      sumDb: 0, sumDb2: 0, sumLowDb: 0, sumLowDb2: 0,
      zc: 0, clipped: 0, n: 0
    };
  }

  pushFrame(frame) {
    if (this.secStart === null) this.secStart = Math.floor(frame.t);
    while (frame.t >= this.secStart + 1) {
      this._finishSecond(this.secStart);
      this.secStart++;
    }
    if (!this.acc) this.acc = this._newSecond(this.secStart);
    const a = this.acc;
    a.sumSq += frame.rms * frame.rms;
    a.peak = Math.max(a.peak, frame.peak || 0);
    a.sumLow += frame.low * frame.low;
    a.sumMid += frame.mid * frame.mid;
    a.sumHigh += frame.high * frame.high;
    const frameDb = ampToDb(frame.rms);
    const lowDb = ampToDb(frame.low);
    a.sumDb += frameDb;
    a.sumDb2 += frameDb * frameDb;
    a.sumLowDb += lowDb;
    a.sumLowDb2 += lowDb * lowDb;
    a.zc += frame.zcr || 0;
    a.clipped += frame.clipped || 0;
    a.n++;
  }

  _finishSecond(t) {
    const a = this.acc;
    this.acc = null;
    if (!a || !a.n) return;
    const rms = Math.sqrt(a.sumSq / a.n);
    const low = Math.sqrt(a.sumLow / a.n);
    const mid = Math.sqrt(a.sumMid / a.n);
    const high = Math.sqrt(a.sumHigh / a.n);
    const energy = low * low + mid * mid + high * high + 1e-12;
    const dbfs = ampToDb(rms);
    const meanDb = a.sumDb / a.n;
    const meanLowDb = a.sumLowDb / a.n;
    const sec = {
      t,
      frames: a.n,
      dbfs: Math.round(dbfs * 10) / 10,
      dba: Math.round((dbfs + this.splOffset) * 10) / 10,
      peakDbfs: Math.round(ampToDb(a.peak) * 10) / 10,
      lowRatio: Math.round((low * low / energy) * 100) / 100,
      midRatio: Math.round((mid * mid / energy) * 100) / 100,
      highRatio: Math.round((high * high / energy) * 100) / 100,
      zcr: Math.round((a.zc / a.n) * 1000) / 1000,
      clipped: Math.round((a.clipped / a.n) * 1000) / 1000,
      dbStd: Math.round(Math.sqrt(Math.max(0, a.sumDb2 / a.n - meanDb * meanDb)) * 100) / 100,
      lowModDb: Math.round(Math.sqrt(Math.max(0, a.sumLowDb2 / a.n - meanLowDb * meanLowDb)) * 100) / 100,
      splOffset: this.splOffset
    };
    this.classifier.classify(sec);
    this.events.push(sec);
    this.epochs.push(sec);
    this.seconds++;
    if (this.onSecond) this.onSecond(sec);
  }

  flush() {
    if (this.acc && this.acc.n) this._finishSecond(this.secStart);
    this.events.flush();
    this.epochs.flush();
  }

  get currentEventList() { return this.events.events; }
}
