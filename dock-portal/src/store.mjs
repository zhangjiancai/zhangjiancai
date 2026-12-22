import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BACKUP_DIR, DATA_DIR, ensureDataDirs } from './config.mjs';
import { TOOL_IDS } from './catalog.mjs';
import { clampInt, readJson, readText, writeJsonAtomic, writeTextAtomic } from './util.mjs';

const KEY_FILE = path.join(DATA_DIR, 'access-key.txt');
const SECRET_FILE = path.join(DATA_DIR, 'session-secret.txt');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ACTIVITY_FILE = path.join(DATA_DIR, 'audit.jsonl');
const ACCESS_INFO_FILE = path.join(DATA_DIR, 'access-info.json');

export const DEFAULT_SETTINGS = Object.freeze({
  displayName: 'ZJC',
  theme: 'dark',
  accent: 'amber',
  density: 'comfortable',
  reduceMotion: false,
  pinned: ['dsh', 'clock', 'spectrum', 'sleep'],
  refreshSeconds: 30,
});

const THEMES = new Set(['auto', 'dark', 'light']);
const ACCENTS = new Set(['amber', 'jade', 'sky']);
const DENSITIES = new Set(['comfortable', 'compact']);

let cachedSecret = null;

export function ensureRuntime() {
  ensureDataDirs();
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  if (!readText(SECRET_FILE)?.trim()) {
    writeTextAtomic(SECRET_FILE, `${crypto.randomBytes(32).toString('hex')}\n`);
  }
  if (!normalizeKey(readText(KEY_FILE))) {
    const key = generateAccessKey();
    writeTextAtomic(KEY_FILE, `${key}\n`);
    const info = readAccessInfo();
    writeJsonAtomic(ACCESS_INFO_FILE, { ...info, rotatedAt: new Date().toISOString() });
  }
  if (!fs.existsSync(SETTINGS_FILE)) {
    writeJsonAtomic(SETTINGS_FILE, DEFAULT_SETTINGS);
  }
  // Ensure any missing optional dirs exist after a clean checkout.
  fs.mkdirSync(path.dirname(ACCESS_INFO_FILE), { recursive: true });
}

export function normalizeKey(input) {
  return String(input ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function generateAccessKey() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const groups = [];
  for (let g = 0; g < 4; g += 1) {
    let group = '';
    for (let i = 0; i < 4; i += 1) group += alphabet[crypto.randomInt(0, alphabet.length)];
    groups.push(group);
  }
  return `DOCK-${groups.join('-')}`;
}

export function getAccessKey() {
  return readText(KEY_FILE, 4096)?.trim() || '';
}

export function rotateAccessKey() {
  ensureRuntime();
  const key = generateAccessKey();
  writeTextAtomic(KEY_FILE, `${key}\n`);
  const info = readAccessInfo();
  writeJsonAtomic(ACCESS_INFO_FILE, { ...info, rotatedAt: new Date().toISOString() });
  return key;
}

export function getSessionSecret() {
  if (cachedSecret) return cachedSecret;
  ensureRuntime();
  const hex = readText(SECRET_FILE, 4096)?.trim();
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    const fresh = crypto.randomBytes(32).toString('hex');
    writeTextAtomic(SECRET_FILE, `${fresh}\n`);
    cachedSecret = Buffer.from(fresh, 'hex');
  } else {
    cachedSecret = Buffer.from(hex, 'hex');
  }
  return cachedSecret;
}

function normalizePinned(value) {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.pinned];
  const valid = new Set(value.filter((item) => typeof item === 'string' && TOOL_IDS.includes(item)));
  return TOOL_IDS.filter((id) => valid.has(id)).slice(0, TOOL_IDS.length);
}

export function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const displayName = String(input.displayName ?? DEFAULT_SETTINGS.displayName).trim().slice(0, 20) || DEFAULT_SETTINGS.displayName;
  return {
    displayName,
    theme: THEMES.has(input.theme) ? input.theme : DEFAULT_SETTINGS.theme,
    accent: ACCENTS.has(input.accent) ? input.accent : DEFAULT_SETTINGS.accent,
    density: DENSITIES.has(input.density) ? input.density : DEFAULT_SETTINGS.density,
    reduceMotion: typeof input.reduceMotion === 'boolean' ? input.reduceMotion : DEFAULT_SETTINGS.reduceMotion,
    pinned: normalizePinned(input.pinned),
    refreshSeconds: clampInt(input.refreshSeconds, 0, 300, DEFAULT_SETTINGS.refreshSeconds),
  };
}

export function loadSettings() {
  ensureRuntime();
  return normalizeSettings(readJson(SETTINGS_FILE, DEFAULT_SETTINGS));
}

export function saveSettings(patch) {
  const current = loadSettings();
  const next = normalizeSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
  writeJsonAtomic(SETTINGS_FILE, next);
  return next;
}

export function updatePinned(toolId, pinned) {
  if (!TOOL_IDS.includes(toolId)) throw new Error('unknown tool');
  const settings = loadSettings();
  const set = new Set(settings.pinned);
  if (pinned) set.add(toolId);
  else set.delete(toolId);
  const next = TOOL_IDS.filter((id) => set.has(id));
  return saveSettings({ pinned: next });
}

export function readAccessInfo() {
  return readJson(ACCESS_INFO_FILE, {}) || {};
}

export function getAccessInfo() {
  return readAccessInfo();
}

export function appendActivity(entry) {
  try {
    ensureRuntime();
    const stat = fs.statSync(ACTIVITY_FILE, { throwIfNoEntry: false });
    if (stat && stat.size > 2 * 1024 * 1024) {
      try {
        fs.renameSync(ACTIVITY_FILE, path.join(DATA_DIR, 'audit.1.jsonl'));
      } catch {
        // A concurrent writer may hold the file briefly; keep appending in that case.
      }
    }
    fs.appendFileSync(ACTIVITY_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    // Audit logging must never break a user-facing action.
  }
}

export function getActivities(limit = 12) {
  const text = readText(ACTIVITY_FILE, 512 * 1024);
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-limit)
    .reverse()
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .map((item) => ({
      ts: item.ts || null,
      action: item.action || '',
      label: item.label || '',
      ok: item.ok !== false,
      detail: item.detail || '',
    }));
}

export { KEY_FILE, SECRET_FILE, SETTINGS_FILE, ACTIVITY_FILE, ACCESS_INFO_FILE };
