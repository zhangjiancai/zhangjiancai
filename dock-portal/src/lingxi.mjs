import fs from 'node:fs';
import { PATHS } from './config.mjs';

// 灵犀 LINGXI desktop companion integration helpers.
//
// The portal must only ever start or stop Lingxi itself. The development
// fallback runs as a generic electron.exe, so a process is considered Lingxi
// only when its command line points inside the configured Lingxi project
// folder. Other Electron applications are deliberately left alone.

export const LINGXI_TASK = 'DSH-Lingxi';

function normalizeForMatch(value) {
  return String(value || '').replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isLingxiProcess(proc, lingxiDir = PATHS.lingxiDir) {
  if (!proc || typeof proc !== 'object') return false;
  const name = String(proc.name || '');
  if (!/^(?:Lingxi\.exe|electron\.exe)$/i.test(name)) return false;
  const root = normalizeForMatch(lingxiDir).replace(/\\+$/, '');
  if (!root) return false;
  const cmd = normalizeForMatch(proc.cmd);
  // A packaged Lingxi.exe without a readable command line is still Lingxi.
  // electron.exe without a command line cannot be attributed safely.
  if (!cmd) return /^Lingxi\.exe$/i.test(name);
  const re = new RegExp(`${escapeRegExp(root)}(?=$|\\\\|"|\\s)`, 'i');
  return re.test(cmd);
}

export function resolveLingxiLaunch({
  dir = PATHS.lingxiDir,
  packagedExe = PATHS.lingxiExe,
  devExe = PATHS.lingxiDevExe,
  exists = fs.existsSync,
} = {}) {
  if (exists(packagedExe)) return { mode: 'packaged', exe: packagedExe, args: [], cwd: dir };
  if (exists(devExe)) return { mode: 'dev', exe: devExe, args: [dir], cwd: dir };
  return null;
}

export function readLingxiAvailability() {
  return {
    packagedAvailable: fs.existsSync(PATHS.lingxiExe),
    devAvailable: fs.existsSync(PATHS.lingxiDevExe),
  };
}
