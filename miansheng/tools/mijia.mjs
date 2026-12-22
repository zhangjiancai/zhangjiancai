/* 米家云桥 — 只读。
 * 复用 deskclock/gateway 里已登录的 @eyaeya/xgg-cli，不写入任何设备。
 *
 * 两个设备，各管一摊：
 *   温湿度计（miaomiaoce.sensor_ht.*）  → 温度 / 湿度 / 电量
 *   人在传感器（xiaomi.sensor_occupy.p1）→ 光照 / 有人无人
 * 属性用明确的 siid.piid：裸名 occupancy-status 在 p1 的 spec 里出现在十几个服务下，
 * xgg-cli 会以 CONFIG/ambiguous 拒绝（2026-11-15 实测）。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

/** 人在传感器的属性号（MIoT spec v2: occupancy-sensor service）。 */
const P_OCCUPANCY_STATUS = '2.1';
const P_ILLUMINATION = '2.5';

/**
 * 设备列表（含房间名、型号）的缓存时长。改完米家里的房间名/设备名后，
 * 最多等这么久就自动跟上，不用重启本地服务（2026-11-15：改房间名后
 * 服务端一直显示旧房间，因为发现结果被永久缓存了）。
 */
const DISCOVERY_TTL_MS = 10 * 60 * 1000;

function parseJson(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  try { return JSON.parse(t); } catch { /* fall through */ }
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try { return JSON.parse(t.slice(first, last + 1)); } catch { /* fall through */ }
  }
  for (const line of t.split(/\r?\n/).reverse()) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try { return JSON.parse(s); } catch { /* keep looking */ }
  }
  return null;
}

function errorOf(stderr, stdout) {
  const j = parseJson(stdout);
  const msg = j?.error?.message || j?.error?.details?.reason || j?.message || String(stderr || '').trim() || '米家云读取失败';
  return msg.slice(0, 400);
}

/** 从温湿度计读数里取温度/湿度/电量；结构和原来一致。 */
function temperatureHumidityOf(results) {
  const by = new Map();
  for (const r of results || []) by.set(`${r.siid}.${r.piid}`, r);
  const temp = by.get('3.1001');
  const hum = by.get('3.1002');
  const battery = by.get('2.1003');
  if (!temp || temp.status !== 'ok' || !hum || hum.status !== 'ok') return null;
  const updatedAt = Math.max(
    Number(temp.updateTime || 0),
    Number(hum.updateTime || 0),
    Number(battery?.updateTime || 0)
  ) * 1000 || Date.now();
  return {
    temperatureC: Number(temp.value),
    humidity: Number(hum.value),
    battery: battery?.value ?? null,
    updatedAt
  };
}

/**
 * 从人在传感器读数里取光照/有人无人。
 * @param {object} json xgg-cli `cloud device get --properties 2.5,2.1` 的输出
 * @returns {{lux:number, occupied:(boolean|null), updatedAt:number}|null}
 */
export function parsePresenceRead(json) {
  const results = json?.results;
  if (!Array.isArray(results)) return null;
  const by = new Map();
  for (const r of results) by.set(`${r.siid}.${r.piid}`, r);
  const illum = by.get(P_ILLUMINATION);
  const raw = illum?.value;
  if (raw === null || raw === undefined || raw === '') return null;
  const lux = Number(raw);
  if (!illum || illum.status !== 'ok' || !Number.isFinite(lux)) return null;
  const occ = by.get(P_OCCUPANCY_STATUS);
  return {
    lux: Math.round(lux * 10) / 10,
    occupied: occ && occ.status === 'ok' ? Number(occ.value) === 1 : null,
    updatedAt: Number(illum.updateTime || 0) * 1000 || Date.now()
  };
}

/** 温湿度计 / 人在传感器的模型与名称特征（云列表里的 model + spec_type + name）。 */
function isTemperatureHumidity(d) {
  return /sensor_ht|temperature-humidity/i.test(`${d?.model || ''} ${d?.spec_type || ''}`) || /温湿度/.test(d?.name || '');
}
function isPresence(d) {
  return /sensor_occupy|occupancy-sensor/i.test(`${d?.model || ''} ${d?.spec_type || ''}`) || /人在传感器|存在传感器|人体存在|人体传感器/.test(d?.name || '');
}

export class MijiaBridge {
  constructor({ gatewayDir, sensorDid = '', lightDid = '', timeout = 50000, cacheMs = 60000 } = {}) {
    this.gatewayDir = gatewayDir;
    this.sensorDid = sensorDid;
    this.lightDid = lightDid;
    this.timeout = timeout;
    this.cacheMs = cacheMs;
    this.cache = null;
    this.lastError = null;
    this.lastLightError = null;
    this.device = null;
    this.lightDevice = null;
    this.discovered = false;
    this.discoveredAt = 0;
  }

  get cli() {
    return path.join(this.gatewayDir || '', 'node_modules', '@eyaeya', 'xgg-cli', 'dist', 'cli.js');
  }

  configured() {
    return !!(this.gatewayDir && fs.existsSync(this.cli));
  }

  async _run(args, timeout = this.timeout) {
    const r = await execFileP(process.execPath, [this.cli, ...args], {
      cwd: this.gatewayDir,
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
    });
    return r;
  }

  /** 一次设备列表同时认出温湿度计和人在传感器；任一缺失都不算失败。结果缓存 10 分钟。 */
  async _discover() {
    if (this.discovered && Date.now() - this.discoveredAt < DISCOVERY_TTL_MS) return;
    const { stdout, stderr } = await this._run(['cloud', 'device', 'list'], 60000);
    const j = parseJson(stdout);
    if (!j?.ok) throw new Error(errorOf(stderr, stdout));
    const list = j.devices || [];

    const th = this.sensorDid
      ? list.find((d) => String(d.did) === String(this.sensorDid))
      : list.find(isTemperatureHumidity);
    if (!th && !this.sensorDid) throw new Error('米家账号里没有找到温湿度计');
    if (th) {
      this.sensorDid = String(th.did);
      this.device = th;
    } else {
      this.device = { did: this.sensorDid, name: '米家温湿度计', model: '', room: '' };
    }

    const light = this.lightDid
      ? list.find((d) => String(d.did) === String(this.lightDid))
      : list.find(isPresence);
    if (light) {
      this.lightDid = String(light.did);
      this.lightDevice = light;
    }
    this.discovered = true;
    this.discoveredAt = Date.now();
  }

  read({ force = false } = {}) {
    if (this.inflight) return this.inflight;
    this.inflight = this._read({ force }).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  async _read({ force = false } = {}) {
    if (!this.configured()) {
      return { ok: false, code: 'not_configured', error: '米家桥未配置：找不到 deskclock/gateway 或 xgg-cli' };
    }
    if (!force && this.cache && Date.now() - this.cache.at < this.cacheMs) {
      return { ...this.cache.data, cached: true };
    }
    try {
      await this._discover();

      const thOut = await this._run([
        'cloud', 'device', 'get', '--did', this.sensorDid,
        '--properties', 'temperature,relative-humidity,battery-level'
      ]);
      const thJson = parseJson(thOut.stdout);
      if (!thJson?.ok) throw new Error(errorOf(thOut.stderr, thOut.stdout));
      const th = temperatureHumidityOf(thJson.results);
      if (!th) throw new Error('温湿度计没有返回有效读数');

      const sensor = {
        did: this.sensorDid,
        name: this.device?.name || '米家温湿度计',
        model: this.device?.model || '',
        room: this.device?.room || '',
        online: this.device?.isOnline ?? true,
        temperatureC: th.temperatureC,
        humidity: th.humidity,
        battery: th.battery,
        updatedAt: th.updatedAt,
        ageSec: Math.max(0, Math.round((Date.now() - th.updatedAt) / 1000))
      };

      // 人在传感器是「锦上添花」：读不到不能连累温湿度，所以单独 try。
      let light = null;
      this.lastLightError = null;
      if (this.lightDid) {
        try {
          const lightOut = await this._run([
            'cloud', 'device', 'get', '--did', this.lightDid,
            '--properties', `${P_ILLUMINATION},${P_OCCUPANCY_STATUS}`
          ]);
          const lightJson = parseJson(lightOut.stdout);
          if (!lightJson?.ok) throw new Error(errorOf(lightOut.stderr, lightOut.stdout));
          const parsed = parsePresenceRead(lightJson);
          if (!parsed) throw new Error('人在传感器没有返回有效光照');
          light = {
            did: this.lightDid,
            name: this.lightDevice?.name || '米家人在传感器',
            model: this.lightDevice?.model || '',
            room: this.lightDevice?.room || '',
            online: this.lightDevice?.isOnline ?? true,
            lux: parsed.lux,
            occupied: parsed.occupied,
            updatedAt: parsed.updatedAt,
            ageSec: Math.max(0, Math.round((Date.now() - parsed.updatedAt) / 1000))
          };
        } catch (err) {
          this.lastLightError = String(err.message || err).slice(0, 300);
        }
      }

      const data = {
        ok: true,
        source: 'mijia',
        sensor,
        light,
        ...(this.lastLightError ? { lightError: this.lastLightError } : {}),
        fetchedAt: Date.now()
      };
      this.cache = { at: Date.now(), data };
      this.lastError = null;
      return data;
    } catch (err) {
      this.lastError = String(err.message || err).slice(0, 500);
      return { ok: false, code: 'mijia_error', error: this.lastError, fetchedAt: Date.now() };
    }
  }

  status() {
    return {
      configured: this.configured(),
      sensorDid: this.sensorDid || null,
      lightDid: this.lightDid || null,
      lightDevice: this.lightDevice
        ? { name: this.lightDevice.name, model: this.lightDevice.model, room: this.lightDevice.room }
        : null,
      lastError: this.lastError,
      lastLightError: this.lastLightError,
      cached: this.cache?.data || null
    };
  }
}
