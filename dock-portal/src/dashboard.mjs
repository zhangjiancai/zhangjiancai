import { BRAND, PORT } from './config.mjs';
import { loadSettings, getActivities, getAccessInfo } from './store.mjs';
import { buildServices, collectRuntime, summarize } from './runtime.mjs';
import { buildTools, summarizeTools } from './tools.mjs';
import { getHostProfile, getHostError, getSnapshotSync } from './system.mjs';

export function buildAccessLinks(runtime) {
  const info = getAccessInfo();
  const links = [];
  const lanIp = runtime.network.lanIp;
  if (lanIp) {
    links.push({
      id: 'lan',
      label: '局域网入口',
      url: `http://${lanIp}:${PORT}/`,
      hint: '同一 Wi-Fi 下的电脑与手机',
    });
  }
  links.push({
    id: 'local',
    label: '本机回环',
    url: `http://127.0.0.1:${PORT}/`,
    hint: '只在这台电脑的浏览器上有效',
  });
  if (runtime.lanTls?.portalRunning && runtime.lanTls?.portalUrl) {
    links.push({
      id: 'lanhttps',
      label: '局域网 HTTPS',
      url: runtime.lanTls.portalUrl,
      hint: '同一 Wi‑Fi；首次需信任本机 CA；麦克风等安全上下文功能可用',
    });
  }
  const tailscaleUrl = typeof info.tailscaleUrl === 'string' && /^https:\/\//.test(info.tailscaleUrl) ? info.tailscaleUrl : '';
  if (tailscaleUrl) {
    links.push({
      id: 'tailnet',
      label: 'Tailscale HTTPS',
      url: tailscaleUrl,
      hint: '在 tailnet 内使用；安全上下文可用麦克风',
    });
  }
  return { links, tailscaleHttps: Boolean(tailscaleUrl) };
}

export async function buildDashboard({ session, context = null }) {
  const runtime = await collectRuntime();
  const preferences = loadSettings();
  const built = buildServices(runtime);
  const tools = buildTools(runtime, preferences, built, context);
  const summary = summarizeTools(tools, summarize(runtime, built.services));

  const host = getHostProfile(getSnapshotSync());
  host.hostHelperError = ''; // never leak helper stderr or paths to the browser
  const access = buildAccessLinks(runtime);

  return {
    generatedAt: new Date().toISOString(),
    preferences,
    csrf: session.csrf,
    brand: BRAND,
    host,
    summary,
    tools,
    services: built.services,
    // Kept as an empty array for older clients; power now lives on each tool/service.
    autostart: [],
    tasks: runtime.tasks,
    lockbright: {
      running: runtime.lock.running,
      config: runtime.lock.config,
      state: runtime.lock.state,
    },
    clock: runtime.clock.online && runtime.clock.state
      ? runtime.clock.state
      : { online: false, hostAlive: runtime.clock.hostAlive, port: runtime.clock.port || null },
    access: {
      ...access,
      rdpTarget: runtime.network.rdpTarget,
      lanIp: runtime.network.lanIp,
      tailscaleIp: runtime.network.tailscaleIp,
      tailscaleHost: runtime.network.tailscaleHost,
      keyStoredLocally: true,
    },
    activity: getActivities(12),
    system: {
      snapshotAt: runtime.snapshotAt,
      hostHelperOk: runtime.snapshotOk,
      hostHelperError: runtime.snapshotOk ? '' : getHostError() || '主机状态采集暂不可用',
    },
  };
}
