import fs from 'node:fs';
import { PATHS } from './config.mjs';

// Siri 2.0 desktop voice assistant integration helpers.
//
// The portal must only ever start or stop Siri itself. The development
// fallback runs as a generic electron.exe, so a process is considered Siri
// only when its command line points inside the configured Siri project
// folder. Other Electron applications are deliberately left alone.

export const SIRI_TASK = 'DSH-Siri';

function normalizeForMatch(value) {
  return String(value || '').replace(/\//g, '\\').replace(/\\+/g, '\\').toLowerCase();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSiriProcess(proc, siriDir = PATHS.siriDir) {
  if (!proc || typeof proc !== 'object') return false;
  const name = String(proc.name || '');
  if (!/^(?:Siri\.exe|electron\.exe)$/i.test(name)) return false;
  const root = normalizeForMatch(siriDir).replace(/\\+$/, '');
  if (!root) return false;
  const cmd = normalizeForMatch(proc.cmd);
  // A packaged Siri.exe without a readable command line is still Siri.
  // electron.exe without a command line cannot be attributed safely.
  if (!cmd) return /^Siri\.exe$/i.test(name);
  const re = new RegExp(`${escapeRegExp(root)}(?=$|\\\\|"|\\s)`, 'i');
  return re.test(cmd);
}

export function resolveSiriLaunch({
  dir = PATHS.siriDir,
  packagedExe = PATHS.siriExe,
  devExe = PATHS.siriDevExe,
  exists = fs.existsSync,
} = {}) {
  if (exists(packagedExe)) return { mode: 'packaged', exe: packagedExe, args: [], cwd: dir };
  if (exists(devExe)) return { mode: 'dev', exe: devExe, args: [dir], cwd: dir };
  return null;
}

export function readSiriAvailability() {
  return {
    packagedAvailable: fs.existsSync(PATHS.siriExe),
    devAvailable: fs.existsSync(PATHS.siriDevExe),
  };
}
