import path from 'node:path';
import { DATA_DIR, PATHS, ensureDataDirs } from './config.mjs';
import { readJson, readText, writeJsonAtomic, writeTextAtomic } from './util.mjs';
import { readUpsConfig } from './ups.mjs';

const FILE = path.join(DATA_DIR, 'tool-options.json');
const ENTRY_PREFERENCES = ['http', 'lanhttps', 'tailscale'];
const SPECTRUM_SOURCES = ['mic', 'demo', 'system'];

export const DEFAULT_TOOL_OPTIONS = Object.freeze({
  dsh: { entryPreference: 'http' },
  clock: { overrideMinutes: 120 },
  sleep: { autoStartWithPortal: false },
  spectrum: { defaultSource: 'mic', enabled: true },
  dexcast: { idleTeardownSec: 90, warmTimeoutSec: 150 },
});

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function normalizeToolOptions(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const dsh = input.dsh && typeof input.dsh === 'object' ? input.dsh : {};
  const clock = input.clock && typeof input.clock === 'object' ? input.clock : {};
  const sleep = input.sleep && typeof input.sleep === 'object' ? input.sleep : {};
  const spectrum = input.spectrum && typeof input.spectrum === 'object' ? input.spectrum : {};
  const dexcast = input.dexcast && typeof input.dexcast === 'object' ? input.dexcast : {};
  return {
    dsh: { entryPreference: ENTRY_PREFERENCES.includes(dsh.entryPreference) ? dsh.entryPreference : 'http' },
    clock: { overrideMinutes: clampInt(clock.overrideMinutes, 15, 480, 120) },
    sleep: { autoStartWithPortal: typeof sleep.autoStartWithPortal === 'boolean' ? sleep.autoStartWithPortal : false },
    spectrum: {
      defaultSource: SPECTRUM_SOURCES.includes(spectrum.defaultSource) ? spectrum.defaultSource : 'mic',
      enabled: typeof spectrum.enabled === 'boolean' ? spectrum.enabled : true,
    },
    dexcast: {
      idleTeardownSec: clampInt(dexcast.idleTeardownSec, 30, 3600, 90),
      warmTimeoutSec: clampInt(dexcast.warmTimeoutSec, 30, 600, 150),
    },
  };
}

export function loadToolOptions() {
  ensureDataDirs();
  return normalizeToolOptions(readJson(FILE, {}));
}

export function saveToolOptions(patch) {
  const next = normalizeToolOptions({ ...loadToolOptions(), ...(patch && typeof patch === 'object' ? patch : {}) });
  writeJsonAtomic(FILE, next);
  ensureDexcastConfigFile(next.dexcast);
  return next;
}

function ensureDexcastConfigFile(dexcast) {
  try {
    writeJsonAtomic(PATHS.dexcastPortalSettings, {
      idleTeardownSec: dexcast.idleTeardownSec,
      warmTimeoutSec: dexcast.warmTimeoutSec,
    });
  } catch {
    /* The DexCast folder may be absent on another machine; the portal remains usable. */
  }
}

export function readWechatMaxChars() {
  const raw = readText(PATHS.wechatEnv, 1024 * 1024);
  if (raw == null) return 300;
  const match = raw.match(/^\s*WECHAT_MAX_CHARS\s*=\s*(\d+)\s*$/m);
  if (!match) return 300;
  return clampInt(match[1], 50, 4000, 300);
}

export function writeWechatMaxChars(value) {
  const rawOriginal = readText(PATHS.wechatEnv, 4 * 1024 * 1024);
  if (rawOriginal == null) throw new Error('找不到微信桥接的 .env 文件，无法保存该设置。');
  const hadBom = rawOriginal.startsWith('\uFEFF');
  const raw = hadBom ? rawOriginal.slice(1) : rawOriginal;
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let replaced = false;
  const lines = raw.split(/\r?\n/).map((line) => {
    if (/^\s*WECHAT_MAX_CHARS\s*=/.test(line)) {
      replaced = true;
      return `WECHAT_MAX_CHARS=${value}`;
    }
    return line;
  });
  if (!replaced) {
    if (lines.length && lines[lines.length - 1] === '') lines.splice(lines.length - 1, 0, `WECHAT_MAX_CHARS=${value}`);
    else lines.push(`WECHAT_MAX_CHARS=${value}`);
  }
  let text = `${hadBom ? '\uFEFF' : ''}${lines.join(eol)}`;
  if (!text.endsWith(eol)) text += eol;
  writeTextAtomic(PATHS.wechatEnv, text);
}

export function buildToolSettings(runtime) {
  const options = loadToolOptions();
  return {
    dsh: { entryPreference: options.dsh.entryPreference },
    clock: { overrideMinutes: options.clock.overrideMinutes },
    sleep: { autoStartWithPortal: options.sleep.autoStartWithPortal },
    spectrum: { defaultSource: options.spectrum.defaultSource },
    lockbright: { ...(runtime?.lock?.config || {}) },
    dexcast: { ...options.dexcast },
    wechat: { maxChars: readWechatMaxChars() },
    ups: readUpsConfig(),
    updates: {},
    lingxi: {
      autostartRegistered: Boolean(runtime?.lingxi?.taskRegistered),
      autostartEnabled: Boolean(runtime?.lingxi?.taskEnabled),
    },
  };
}
