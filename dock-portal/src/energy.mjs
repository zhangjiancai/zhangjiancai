// Real-time mains power for three bedroom power devices: 床 + 3主 + 空调插座.
//
// Mijia Smart Plug 3 (cuco.plug.v3, used by 床 and 3主):
//   2.1 switch (bool), 11.1 power-consumption (uint16, 0.01 kWh), 11.2 electric-power (float W)
// Mijia AC Partner 2 (lumi.acpartner.mcn02, 空调插座):
//   2.1 air-conditioner on (bool), 5.1 electric-power (float W)
//
// We reuse the already logged-in Mijia cloud CLI that lives with DeskClock.
// Each reading is read-only and takes ~2.5-3 s, so it must never run inside
// buildDashboard(): /api/dashboard stays fast and the frontend polls
// /api/energy on its own schedule. Results are cached briefly and concurrent
// callers share one in-flight refresh.

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { WORKSPACE } from './config.mjs';

const execFileP = promisify(execFile);

export const ENERGY_DEVICES = Object.freeze([
  Object.freeze({ id: 'bed', did: '2027486693', name: '米家智能插座床', shortName: '床', model: 'cuco.plug.v3', propertyIds: '2.1,11.1,11.2', powerKey: '11.2', stateKey: '2.1', energyKey: '11.1', stateOn: '已通电', stateOff: '已断电' }),
  Object.freeze({ id: 'main', did: '2029781809', name: '米家智能插座3主', shortName: '3主', model: 'cuco.plug.v3', propertyIds: '2.1,11.1,11.2', powerKey: '11.2', stateKey: '2.1', energyKey: '11.1', stateOn: '已通电', stateOff: '已断电' }),
  Object.freeze({ id: 'ac', did: '976908065', name: '空调插座', shortName: '空调插座', model: 'lumi.acpartner.mcn02', propertyIds: '2.1,5.1', powerKey: '5.1', stateKey: '2.1', energyKey: null, stateOn: '空调开', stateOff: '空调关' }),
]);

const DEFAULT_CLI = path.join(
  WORKSPACE,
  'deskclock',
  'gateway',
  'node_modules',
  '@eyaeya',
  'xgg-cli',
  'dist',
  'cli.js',
);

const CLOUD_TIMEOUT_MS = 15000;
const DEFAULT_CACHE_MS = 5000;

function cliPath() {
  return process.env.DOCK_XGG_CLI || DEFAULT_CLI;
}

function parseJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    /* fall through: some CLI paths may print a log line first */
  }
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(raw.slice(first, last + 1));
    } catch {
      /* keep null */
    }
  }
  return null;
}

/** Turn a cloud `results` array into the small snapshot shape used by the UI. */
export function parsePowerResults(payload, device = {}) {
  if (!payload || payload.ok !== true || !Array.isArray(payload.results)) {
    const detail = payload?.error?.message || payload?.message || '米家云没有返回有效读数';
    throw new Error(String(detail).slice(0, 160));
  }
  const byKey = new Map(payload.results.map((item) => [`${item?.siid}.${item?.piid}`, item]));
  const read = (key) => {
    const item = byKey.get(key);
    if (!item || item.status !== 'ok' || item.value === null || item.value === undefined) {
      throw new Error(`插座读数不完整（缺少 ${key}）`);
    }
    return item;
  };
  const sw = read(device.stateKey || '2.1');
  const power = read(device.powerKey || '11.2');
  const energy = device.energyKey ? read(device.energyKey) : null;
  const powerW = Number(power.value);
  if (!Number.isFinite(powerW) || powerW < 0) throw new Error('电功率读数异常');
  const energyRaw = energy ? Number(energy.value) : Number.NaN;
  const updatedAt = Math.max(Number(sw.updateTime || 0), Number(power.updateTime || 0), Number(energy?.updateTime || 0)) * 1000 || null;
  const on = sw.value === true;
  return {
    id: device.id || '',
    did: device.did || payload.results[0]?.did || '',
    name: device.name || device.shortName || device.did || '智能插座',
    shortName: device.shortName || device.name || '插座',
    on,
    stateLabel: on ? (device.stateOn || '已通电') : (device.stateOff || '已断电'),
    powerW: Math.round(powerW * 10) / 10,
    energyKwh: energy && Number.isFinite(energyRaw) ? Math.round(energyRaw) / 100 : null,
    deviceUpdatedAt: updatedAt,
  };
}

async function runCloudRead(device, options = {}) {
  const runner = options.runner || execFileP;
  const timeout = options.timeoutMs || CLOUD_TIMEOUT_MS;
  const cli = options.cli || cliPath();
  try {
    const { stdout } = await runner(
      process.execPath,
      [cli, 'cloud', 'device', 'get', '--did', device.did, '--properties', device.propertyIds || '2.1,11.1,11.2', '--source', 'device'],
      {
        cwd: path.dirname(cli),
        timeout,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, NO_COLOR: '1', XGG_NO_NEXT_HINT: '1' },
      },
    );
    return parsePowerResults(parseJson(stdout), device);
  } catch (error) {
    // Never surface command lines, paths or credentials to the browser.
    if (error?.killed || error?.code === 'ETIMEDOUT') throw new Error('米家云读取超时');
    if (error?.message && /^插座读数不完整|^电功率读数异常|^米家云没有返回有效读数/.test(error.message)) throw error;
    if (error?.code === 'ENOENT') throw new Error('米家云读取工具未找到');
    throw new Error('米家云读取失败');
  }
}

/**
 * Build a cached, single-flight reader. The default export is wired to the
 * real CLI; tests inject `readDevice` and `now`.
 */
export function createEnergyReader({
  devices = ENERGY_DEVICES,
  readDevice = runCloudRead,
  cacheMs = DEFAULT_CACHE_MS,
  now = () => Date.now(),
  timeoutMs = CLOUD_TIMEOUT_MS,
} = {}) {
  let cache = null;
  let inflight = null;

  function withTimeout(promise) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('米家云读取超时')), timeoutMs + 1000);
      timer.unref?.();
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); },
      );
    });
  }

  async function refresh() {
    const startedAt = now();
    const settled = await Promise.all(devices.map(async (device) => {
      try {
        const value = await withTimeout(readDevice(device, { timeoutMs }));
        return { ...value, id: device.id, did: device.did, name: device.name, shortName: device.shortName, stateLabel: value.stateLabel || (device.stateOn && value.on ? device.stateOn : device.stateOff || '') };
      } catch (error) {
        return { id: device.id, did: device.did, name: device.name, shortName: device.shortName, stateLabel: '', error: error?.message || '米家云读取失败' };
      }
    }));
    const failed = settled.filter((item) => item.error);
    const complete = failed.length === 0;
    const totalPowerW = complete
      ? Math.round(settled.reduce((sum, item) => sum + item.powerW, 0) * 10) / 10
      : null;
    const snapshot = {
      ok: complete,
      partial: failed.length > 0 && failed.length < settled.length,
      stale: false,
      totalPowerW,
      devices: settled,
      error: complete ? '' : failed.map((item) => `${item.shortName}：${item.error}`).join('；'),
      fetchedAt: now(),
      readDurationMs: Math.max(0, now() - startedAt),
      cacheMs,
      source: 'MIoT electric-power（床/3主 11.2；空调插座 5.1）',
    };
    if (complete || !cache) {
      // Cache partial results briefly too, so an outage does not hammer the cloud.
      cache = snapshot;
    } else {
      // At least one device failed after a good reading: keep showing the last known
      // values but flag them stale instead of a blank card.
      cache = { ...cache, stale: true, ok: false, error: snapshot.error, lastAttemptAt: snapshot.fetchedAt };
    }
    return cache;
  }

  return {
    async snapshot({ force = false } = {}) {
      if (!force && cache && now() - cache.fetchedAt < cacheMs) return cache;
      if (inflight) return inflight;
      inflight = refresh().finally(() => { inflight = null; });
      return inflight;
    },
    clearCache() { cache = null; },
    peek() { return cache; },
  };
}

const defaultReader = createEnergyReader();

export function getEnergySnapshot(options = {}) {
  return defaultReader.snapshot(options);
}

export function resetEnergyCache() {
  defaultReader.clearCache();
}
