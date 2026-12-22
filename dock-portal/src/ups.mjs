// UPS watcher configuration and status readers shared by the portal.
import { PATHS } from './config.mjs';
import { readJson, writeJsonAtomic } from './util.mjs';

export const UPS_LOW_BATTERY_MIN = 10;
export const UPS_LOW_BATTERY_MAX = 90;
export const DEFAULT_UPS_CONFIG = Object.freeze({ lowBatteryPercent: 30 });

export function normalizeUpsConfig(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const n = Number(input.lowBatteryPercent);
  const low = Number.isFinite(n)
    ? Math.min(UPS_LOW_BATTERY_MAX, Math.max(UPS_LOW_BATTERY_MIN, Math.round(n)))
    : DEFAULT_UPS_CONFIG.lowBatteryPercent;
  return { lowBatteryPercent: low };
}

export function readUpsConfig(file = PATHS.upsConfigFile) {
  return normalizeUpsConfig(readJson(file, {}));
}

export function writeUpsConfig(patch, file = PATHS.upsConfigFile) {
  const next = normalizeUpsConfig({ ...readUpsConfig(file), ...(patch && typeof patch === 'object' ? patch : {}) });
  writeJsonAtomic(file, next);
  return next;
}

export function readUpsStatus(file = PATHS.upsStatusFile, now = Date.now()) {
  const raw = readJson(file, null);
  if (!raw || typeof raw !== 'object') {
    return {
      available: false,
      updatedAt: null,
      ageSeconds: null,
      stale: true,
      upsPresent: false,
      upsInstance: '',
      powerState: 'unknown',
      powerOnline: null,
      discharging: null,
      charging: null,
      critical: null,
      percent: null,
      lowBatterySent: false,
      pendingEvents: [],
      probeError: '',
    };
  }
  const updatedMs = Date.parse(raw.updatedAt || '');
  const ageSeconds = Number.isFinite(updatedMs) ? Math.max(0, Math.round((now - updatedMs) / 1000)) : null;
  const states = ['unknown', 'absent', 'online', 'on_battery', 'probe_error'];
  const percentRaw = Number(raw.percent);
  const percent = raw.percent !== null && raw.percent !== undefined && Number.isFinite(percentRaw)
    ? Math.min(100, Math.max(0, Math.round(percentRaw * 10) / 10))
    : null;
  return {
    available: true,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    ageSeconds,
    stale: ageSeconds === null || ageSeconds > 90,
    upsPresent: raw.upsPresent === true,
    upsInstance: typeof raw.upsInstance === 'string' ? raw.upsInstance : '',
    powerState: states.includes(raw.powerState) ? raw.powerState : 'unknown',
    powerOnline: typeof raw.powerOnline === 'boolean' ? raw.powerOnline : null,
    discharging: typeof raw.discharging === 'boolean' ? raw.discharging : null,
    charging: typeof raw.charging === 'boolean' ? raw.charging : null,
    critical: typeof raw.critical === 'boolean' ? raw.critical : null,
    percent,
    lowBatterySent: raw.lowBatterySent === true,
    pendingEvents: Array.isArray(raw.pendingEvents)
      ? raw.pendingEvents.filter((name) => typeof name === 'string').slice(0, 10)
      : [],
    probeError: typeof raw.probeError === 'string' ? raw.probeError : '',
  };
}
