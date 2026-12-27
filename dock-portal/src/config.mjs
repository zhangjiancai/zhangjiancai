import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE = path.resolve(ROOT, '..');
export const MIJIA_DIR = process.env.DOCK_MIJIA_DIR ? path.resolve(process.env.DOCK_MIJIA_DIR) : path.resolve(WORKSPACE, '..', 'mijia');
export const HOME = os.homedir();
export const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const SCRIPTS_DIR = path.join(ROOT, 'scripts');
export const DATA_DIR = process.env.DOCK_DATA_DIR ? path.resolve(process.env.DOCK_DATA_DIR) : path.join(ROOT, 'data');
export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
export const LOGS_DIR = path.join(ROOT, 'logs');
export const FFT_DIR = path.join(WORKSPACE, 'fft-spectrum');
export const LINGXI_DIR = process.env.DOCK_LINGXI_DIR
  ? path.resolve(process.env.DOCK_LINGXI_DIR)
  : path.join(WORKSPACE, '..', 'computer', 'lingxi');

export const PORT = Number(process.env.DOCK_PORT || 3090);
export const HOST = process.env.DOCK_HOST || '0.0.0.0';
export const VERSION = '1.5.0';
// The LAN TLS proxy (tools\lan-tls\proxy.mjs) terminates both safe-context entries.
export const LAN_TLS_DSH_PORT = 3443;
export const LAN_TLS_DOCK_PORT = 3444;
export const BRAND = Object.freeze({
  name: '渡口',
  nameEn: 'DOCK',
  tagline: '个人工具台',
  version: VERSION,
});

const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
const pwshCandidate = process.env.DOCK_PWSH || path.join(programFiles, 'PowerShell', '7', 'pwsh.exe');
export const PWSH = fs.existsSync(pwshCandidate) ? pwshCandidate : 'powershell.exe';
export const WINDOWS_POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const localAppData = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');

export const PATHS = Object.freeze({
  deskclock: path.join(WORKSPACE, 'deskclock'),
  deskclockServer: path.join(WORKSPACE, 'deskclock', 'server.mjs'),
  deskclockPortFile: path.join(WORKSPACE, 'deskclock', 'runtime-port.txt'),
  deskclockReset: path.join(WORKSPACE, 'deskclock', 'tools', 'reset-clock.ps1'),
  deskclockStop: path.join(WORKSPACE, 'deskclock', 'stop-clock.ps1'),
  deskclockStart: path.join(WORKSPACE, 'deskclock', 'start-clock.ps1'),
  sleepApp: path.join(WORKSPACE, 'sleep-app'),
  sleepServer: path.join(WORKSPACE, 'sleep-app', 'tools', 'serve.mjs'),
  sleepLog: path.join(WORKSPACE, 'sleep-app', 'logs', 'dock-server.log'),
  dexcast: path.join(WORKSPACE, 'dexcast'),
  dexcastService: path.join(WORKSPACE, 'dexcast', 'dexcast-service.ps1'),
  dexcastLog: path.join(WORKSPACE, 'dexcast', 'dexcast-service.log'),
  dexcastPortalSettings: path.join(WORKSPACE, 'dexcast', 'portal-settings.json'),
  wechatBridgeLog: path.join(HOME, 'deepseek-harness', 'wechat-bridge', '.state', 'logs', 'bridge.log'),
  wechatBridgeDir: path.join(HOME, 'deepseek-harness', 'wechat-bridge'),
  wechatEnv: path.join(HOME, 'deepseek-harness', 'wechat-bridge', '.env'),
  lockbrightDir: path.join(HOME, '.lockbright'),
  lockbrightConfig: path.join(HOME, '.lockbright', 'config.json'),
  lockbrightState: path.join(HOME, '.lockbright', 'state.json'),
  lockbrightLog: path.join(HOME, '.lockbright', 'lockbright.log'),
  lockbrightCli: path.join(localAppData, 'LockBright', 'app', 'run.py'),
  lockbrightPython: process.env.DOCK_PYTHON || 'C:\\Python314\\python.exe',
  webUrls: path.join(DSH_HOME, 'logs', 'web-gui-url.txt'),
  webLog: path.join(DSH_HOME, 'logs', 'web-gui.log'),
  launchHidden: path.join(DSH_HOME, 'tools', 'LaunchHidden', 'bin', 'LaunchHidden.exe'),
  lanTlsDir: path.join(DSH_HOME, 'tools', 'lan-tls'),
  lanTlsProxy: path.join(DSH_HOME, 'tools', 'lan-tls', 'proxy.mjs'),
  upsDir: path.join(MIJIA_DIR, 'ups'),
  upsWatcherScript: path.join(MIJIA_DIR, 'ups', 'ups-watcher.ps1'),
  upsConfigFile: path.join(MIJIA_DIR, 'ups', 'config.json'),
  upsStatusFile: path.join(MIJIA_DIR, 'ups', 'state', 'status.json'),
  upsLogFile: path.join(MIJIA_DIR, 'ups', 'logs', 'watcher.log'),
  lingxiDir: LINGXI_DIR,
  lingxiExe: path.join(LINGXI_DIR, 'dist', 'Lingxi-win32-x64', 'Lingxi.exe'),
  lingxiDevExe: path.join(LINGXI_DIR, 'node_modules', 'electron', 'dist', 'electron.exe'),
  agentScript: path.join(SCRIPTS_DIR, 'snapshot-agent.ps1'),
});

export function ensureDataDirs() {
  for (const dir of [DATA_DIR, BACKUP_DIR, LOGS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
