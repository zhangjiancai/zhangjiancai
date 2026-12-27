/* background-store.mjs — 后台守夜在磁盘上的持久化。
 * 设置、守护状态、待导入报告和录音片段都在 sleep-app/logs/background（不入库）。
 */
import fs from 'node:fs';
import path from 'node:path';

export const MANUAL_LEASE_TTL_MS = 5 * 60 * 1000;
const MAX_REPORT_BYTES = 12 * 1024 * 1024;
const ARCHIVE_KEEP_DAYS = 30;
const CLOCK_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

function storeError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}

function cleanClock(value, fallback) {
  const m = CLOCK_RE.exec(String(value ?? '').trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : fallback;
}

function cleanText(value, max) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function cleanNumber(value, min, max, integer = false) {
  if (value === null || value === '' || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(max, Math.max(min, n));
  return integer ? Math.round(clamped) : Math.round(clamped * 10) / 10;
}

function cleanWeather(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  try {
    const raw = JSON.stringify(value);
    if (raw.length > 6000) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

export function defaultBackgroundSettings() {
  return {
    enabled: true,
    targetBedtime: '23:00',
    targetWake: '07:00',
    tempC: null,
    humidity: null,
    co2: null,
    lightLux: null,
    splOffset: 95,
    keepClips: false,
    maxClips: 8,
    useMijia: true,
    useWatchSleep: true,
    autoPushWechat: true,
    soundModelEnabled: false,
    locationName: '',
    weather: null
  };
}

/** 只接受固定字段并逐项校验范围；未知字段不会落盘。 */
export function normalizeBackgroundSettings(input = {}, base = defaultBackgroundSettings()) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const s = { ...base };
  if ('enabled' in src) s.enabled = src.enabled !== false;
  if ('autoStartAtBedtime' in src) s.enabled = src.autoStartAtBedtime !== false;
  if ('targetBedtime' in src) s.targetBedtime = cleanClock(src.targetBedtime, s.targetBedtime);
  if ('targetWake' in src) s.targetWake = cleanClock(src.targetWake, s.targetWake);
  if ('tempC' in src) s.tempC = cleanNumber(src.tempC, -20, 60);
  if ('humidity' in src) s.humidity = cleanNumber(src.humidity, 0, 100, true);
  if ('co2' in src) s.co2 = cleanNumber(src.co2, 300, 5000, true);
  if ('lightLux' in src) s.lightLux = cleanNumber(src.lightLux, 0, 200000);
  if ('splOffset' in src) {
    const v = cleanNumber(src.splOffset, 70, 120);
    s.splOffset = v === null ? base.splOffset : v;
  }
  if ('keepClips' in src) s.keepClips = src.keepClips === true;
  if ('maxClips' in src) {
    const v = cleanNumber(src.maxClips, 0, 24, true);
    s.maxClips = v === null ? base.maxClips : v;
  }
  for (const key of ['useMijia', 'useWatchSleep', 'autoPushWechat']) {
    if (key in src) s[key] = src[key] !== false;
  }
  if ('soundModelEnabled' in src) s.soundModelEnabled = src.soundModelEnabled !== false;
  if ('locationName' in src) s.locationName = cleanText(src.locationName, 24);
  if ('weather' in src) s.weather = cleanWeather(src.weather);
  return s;
}

function cleanId(value) {
  const id = String(value ?? '');
  return /^[A-Za-z0-9_-]{1,100}$/.test(id) ? id : null;
}
function cleanOccurrenceKey(value) {
  const key = String(value ?? '');
  return /^[A-Za-z0-9_.:| -]{1,80}$/.test(key) ? key : null;
}

function cleanClips(clips, reportId) {
  if (clips === undefined) return [];
  if (!Array.isArray(clips)) throw storeError(400, 'bad_clips', '片段列表格式无效');
  if (clips.length > 24) throw storeError(413, 'too_many_clips', '后台片段数量超过限制');
  return clips.map((clip) => {
    if (!clip || typeof clip !== 'object') throw storeError(400, 'bad_clip', '片段格式无效');
    const id = cleanId(clip.id);
    if (!id) throw storeError(400, 'bad_clip_id', '片段编号无效');
    const dataBase64 = String(clip.dataBase64 || '');
    if (!dataBase64 || dataBase64.length > 3 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)) {
      throw storeError(400, 'bad_clip_data', '片段音频数据无效或过大');
    }
    return {
      id,
      sessionId: reportId,
      eventStart: Number(clip.eventStart) || 0,
      at: Number(clip.at) || 0,
      label: cleanText(clip.label, 40),
      durationSec: Math.max(0, Math.min(60, Number(clip.durationSec) || 0)),
      createdAt: Number(clip.createdAt) || Date.now(),
      dataBase64
    };
  });
}

function validateReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw storeError(400, 'bad_report', '报告不是对象');
  }
  const id = cleanId(report.id);
  if (!id) throw storeError(400, 'bad_report_id', '报告编号无效');
  if (!Number.isFinite(Number(report.startedAt)) || !Number.isFinite(Number(report.endedAt))) {
    throw storeError(400, 'bad_report_time', '报告时间无效');
  }
  if (Number(report.endedAt) <= Number(report.startedAt)) {
    throw storeError(400, 'bad_report_time', '报告结束时间必须晚于开始时间');
  }
  if (!Array.isArray(report.epochs) || !Array.isArray(report.events) || !report.metrics || !report.score) {
    throw storeError(400, 'incomplete_report', '报告缺少分析结果');
  }
  if (!Number.isFinite(Number(report.score.total))) {
    throw storeError(400, 'bad_report_score', '报告分数无效');
  }
  if (report.isDemo) throw storeError(400, 'demo_not_allowed', '示例报告不能进入后台报告队列');
  return id;
}

export class BackgroundStore {
  constructor({ dir, now = Date.now, leaseTtlMs = MANUAL_LEASE_TTL_MS } = {}) {
    if (!dir) throw new Error('BackgroundStore needs dir');
    this.dir = path.resolve(dir);
    this.now = now;
    this.leaseTtlMs = leaseTtlMs;
    this.settingsFile = path.join(this.dir, 'settings.json');
    this.statusFile = path.join(this.dir, 'status.json');
    this.daemonFile = path.join(this.dir, 'daemon-state.json');
    this.leaseFile = path.join(this.dir, 'lease.json');
    this.reportsDir = path.join(this.dir, 'reports');
    this.archiveDir = path.join(this.dir, 'archive');
  }

  ensure() {
    fs.mkdirSync(this.reportsDir, { recursive: true });
    fs.mkdirSync(this.archiveDir, { recursive: true });
  }

  _read(file, fallback = null) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
  }

  _write(file, value) {
    this.ensure();
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  getSettings() {
    const file = this._read(this.settingsFile);
    return {
      settings: normalizeBackgroundSettings(file?.settings || {}, defaultBackgroundSettings()),
      version: Number(file?.version) || 0,
      updatedAt: Number(file?.updatedAt) || 0
    };
  }

  saveSettings(input = {}) {
    const current = this.getSettings();
    const settings = normalizeBackgroundSettings(input, current.settings);
    const record = { settings, version: current.version + 1, updatedAt: this.now() };
    this._write(this.settingsFile, record);
    return record;
  }

  getStatus() {
    const file = this._read(this.statusFile, {}) || {};
    const updatedAt = Number(file.updatedAt) || 0;
    const stale = file.running === true && this.now() - updatedAt > 120000;
    return {
      running: !!file.running && !stale,
      phase: stale ? 'offline' : (cleanText(file.phase, 24) || 'offline'),
      recording: !!file.recording && !stale,
      targetBedtime: cleanClock(file.targetBedtime, ''),
      targetWake: cleanClock(file.targetWake, ''),
      occurrenceKey: cleanText(file.occurrenceKey, 64) || '',
      startedAt: Number(file.startedAt) || null,
      endsAt: Number(file.endsAt) || null,
      lastError: stale ? '后台守夜服务未响应' : (cleanText(file.lastError, 400) || null),
      updatedAt,
      pendingReports: this.pendingCount(),
      now: this.now()
    };
  }

  saveStatus(status = {}) {
    const record = { ...status, updatedAt: this.now() };
    this._write(this.statusFile, record);
    return record;
  }

  getDaemonState() {
    const file = this._read(this.daemonFile, {}) || {};
    const r = file.recording;
    const rk = r && typeof r === 'object' ? cleanOccurrenceKey(r.key) : null;
    return {
      handledKey: cleanOccurrenceKey(file.handledKey) || '',
      recording: rk
        ? { key: rk, endAt: Number(r.endAt) || 0 }
        : null
    };
  }

  saveDaemonState(state = {}) {
    const rk = state.recording ? cleanOccurrenceKey(state.recording.key) : null;
    const next = {
      handledKey: cleanOccurrenceKey(state.handledKey) || '',
      recording: rk
        ? { key: rk, endAt: Number(state.recording.endAt) || 0 }
        : null
    };
    this._write(this.daemonFile, next);
    return next;
  }

  setLease({ active = false, sessionId = '', tabId = '' } = {}) {
    const record = {
      active: active === true,
      sessionId: cleanText(sessionId, 100),
      tabId: cleanText(tabId, 100),
      lastSeen: this.now()
    };
    this._write(this.leaseFile, record);
    return this.getLease();
  }

  getLease() {
    const file = this._read(this.leaseFile, {}) || {};
    const fresh = this.now() - (Number(file.lastSeen) || 0) <= this.leaseTtlMs;
    return {
      active: file.active === true && fresh,
      sessionId: cleanText(file.sessionId, 100),
      tabId: cleanText(file.tabId, 100),
      lastSeen: Number(file.lastSeen) || 0,
      expiresAt: (Number(file.lastSeen) || 0) + this.leaseTtlMs
    };
  }

  addReport(report, clips = []) {
    const id = validateReport(report);
    const cleanedClips = cleanClips(clips, id);
    const payload = {
      report: { ...report, id, isDemo: false },
      clips: cleanedClips,
      receivedAt: this.now()
    };
    const raw = JSON.stringify(payload);
    if (Buffer.byteLength(raw) > MAX_REPORT_BYTES) {
      throw storeError(413, 'report_too_large', '后台报告及片段超过容量限制');
    }
    this._write(path.join(this.reportsDir, `${id}.json`), payload);
    // 额外保留一份归档：前台页面导入并 ack 后，早间合并任务仍能拿到声音报告与手表合并。
    this.archiveReport(payload.report, 'background');
    return { id, receivedAt: payload.receivedAt, clips: cleanedClips.length };
  }

  /** 归档一份已完成的报告，不进入前台待导入队列。 */
  archiveReport(report, source = 'foreground') {
    const id = validateReport(report);
    const payload = {
      report: { ...report, id, isDemo: false },
      source: cleanText(source, 40) || 'foreground',
      archivedAt: this.now()
    };
    const raw = JSON.stringify(payload);
    if (Buffer.byteLength(raw) > MAX_REPORT_BYTES) {
      throw storeError(413, 'report_too_large', '报告超过归档容量限制');
    }
    this.ensure();
    this._write(path.join(this.archiveDir, `${id}.json`), payload);
    this.pruneArchive();
    return { id, archivedAt: payload.archivedAt };
  }

  listArchivedReports() {
    let files = [];
    try { files = fs.readdirSync(this.archiveDir).filter((f) => f.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const name of files) {
      const id = cleanId(name.slice(0, -5));
      if (!id) continue;
      const payload = this._read(path.join(this.archiveDir, name));
      if (!payload?.report?.id) continue;
      out.push(payload);
    }
    return out.sort((a, b) => (a.archivedAt || 0) - (b.archivedAt || 0));
  }

  pruneArchive() {
    const cutoff = this.now() - ARCHIVE_KEEP_DAYS * 24 * 3600 * 1000;
    try {
      for (const name of fs.readdirSync(this.archiveDir)) {
        if (!name.endsWith('.json')) continue;
        const file = path.join(this.archiveDir, name);
        try {
          if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
        } catch { /* ignore one file */ }
      }
    } catch { /* archive dir may not exist yet */ }
  }

  listReports() {
    let files = [];
    try { files = fs.readdirSync(this.reportsDir).filter((f) => f.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const name of files) {
      const id = cleanId(name.slice(0, -5));
      if (!id) continue;
      const payload = this._read(path.join(this.reportsDir, name));
      if (!payload?.report?.id) continue;
      out.push(payload);
    }
    return out.sort((a, b) => (a.receivedAt || 0) - (b.receivedAt || 0));
  }

  pendingCount() {
    try { return fs.readdirSync(this.reportsDir).filter((f) => f.endsWith('.json')).length; } catch { return 0; }
  }

  ackReport(id) {
    const safeId = cleanId(id);
    if (!safeId) throw storeError(400, 'bad_report_id', '报告编号无效');
    const file = path.join(this.reportsDir, `${safeId}.json`);
    try { fs.unlinkSync(file); return true; } catch (e) {
      if (e.code === 'ENOENT') return false;
      throw e;
    }
  }
}
