import { TOOLS, CATEGORIES } from './catalog.mjs';
import { buildServices } from './runtime.mjs';
import { loadToolOptions, buildToolSettings } from './tool-options.mjs';
import { getPowerStates, POWER_META } from './power.mjs';

function compactDetail(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function cleanUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '';
  }
}

function dshEntries(runtime, preferred) {
  const dsh = runtime.dsh;
  const entries = [];
  if (dsh.httpUrl) {
    entries.push({ via: 'http', label: '局域网 HTTP', note: '本机与同一 Wi-Fi 下最直接，打开即用', url: '/go/dsh?via=http', displayUrl: cleanUrl(dsh.httpUrl), kind: 'url' });
  }
  if (dsh.lanHttpsUrl) {
    entries.push({ via: 'lanhttps', label: '局域网 HTTPS', note: '需要信任本机 DSH 的 CA；语音输入等安全上下文功能可用', url: '/go/dsh?via=lanhttps', displayUrl: cleanUrl(dsh.lanHttpsUrl), kind: 'url' });
  }
  if (dsh.httpsUrl) {
    entries.push({ via: 'tailscale', label: 'Tailscale HTTPS', note: '仅已加入 tailnet 的设备可用，使用自动签发的受信任证书', url: '/go/dsh?via=tailscale', displayUrl: cleanUrl(dsh.httpsUrl), kind: 'url' });
  }
  for (const entry of entries) entry.recommended = entry.via === preferred;
  entries.sort((a, b) => Number(b.recommended) - Number(a.recommended));
  return entries;
}

// The spectrum page lives on the same origin as the portal. Plain LAN HTTP is
// not a browser secure context, so getUserMedia is unavailable there even
// though the embedded tool itself is healthy. In that case offer the signed-in
// HTTPS handoff (and an always-available demo mode) instead of a dead end.
export function buildSpectrumView(runtime, options, context = null) {
  const enabled = options?.spectrum?.enabled !== false;
  const source = options?.spectrum?.defaultSource || 'mic';
  if (!enabled) {
    return {
      runtime: { tone: 'idle', label: '已关闭', detail: '内嵌频谱仪已关闭；打开右侧开关即可恢复' },
      entries: [],
      primary: null,
    };
  }

  const url = `/apps/spectrum/?src=${encodeURIComponent(source)}`;
  const secureContext = context == null ? true : Boolean(context.secureContext);
  if (!secureContext) {
    const canHandoff = Boolean(runtime?.lanTls?.portalRunning);
    const handoffUrl = `/go/secure?to=${encodeURIComponent(url)}`;
    const entries = [];
    if (canHandoff) {
      entries.push({
        label: '用 HTTPS 打开频谱仪',
        note: '自动切换到局域网 HTTPS 并保持登录；首次需信任本机 CA',
        url: handoffUrl,
        kind: 'url',
        recommended: true,
      });
    }
    entries.push({
      label: '演示模式打开',
      note: '当前 HTTP 连接不能使用麦克风；演示信号不需要权限',
      url: '/apps/spectrum/?src=demo',
      kind: 'url',
      recommended: !canHandoff,
    });
    return {
      runtime: {
        tone: 'warn',
        label: '需 HTTPS',
        detail: canHandoff
          ? '当前是 HTTP 连接，浏览器禁止使用麦克风。点“用 HTTPS 打开”即可继续，首次可能需信任本机 CA。'
          : '当前是 HTTP 连接，浏览器禁止使用麦克风。请在“服务状态”开启局域网 HTTPS 后重试，或在这台电脑上用 localhost 打开。',
      },
      entries,
      primary: canHandoff
        ? { kind: 'url', label: '用 HTTPS 打开', url: handoffUrl }
        : { kind: 'url', label: '演示模式打开', url: '/apps/spectrum/?src=demo' },
    };
  }

  return {
    runtime: {
      tone: 'ok',
      label: '内嵌可用',
      detail: context == null
        ? '已随导航站提供 · 麦克风在 localhost 或 HTTPS 下可用'
        : '已随导航站提供 · 当前是安全连接，可使用麦克风',
    },
    entries: [{ label: '打开频谱仪', note: '同一站内直接打开；无需单独启动服务', url, kind: 'url', recommended: true }],
    primary: { kind: 'url', label: '打开频谱仪', url },
  };
}

// Lingxi is a small always-available desktop companion: its primary button
// launches it, or summons the already-running Electron instance again. The
// login autostart task is reported separately from the live process so a
// missing task is never presented as a working on/off switch.
export function buildLingxiView(runtime) {
  const l = runtime?.lingxi || {};
  const running = Boolean(l.running);
  const known = runtime?.snapshotOk !== false;
  const primary = { kind: 'action', id: 'lingxi.launch', payload: {}, label: running ? '唤出灵犀' : '启动灵犀' };

  if (!known) {
    return {
      runtime: { tone: 'idle', label: '状态未知', detail: '主机状态采集暂时不可用，请稍后刷新重试；仍可尝试启动或唤出灵犀。' },
      entries: [],
      primary,
    };
  }

  const taskRegistered = Boolean(l.taskRegistered);
  const taskEnabled = Boolean(l.taskEnabled) && taskRegistered;
  const autostartText = !taskRegistered ? '登录自启未安装' : taskEnabled ? '登录自启已启用' : '登录自启已停用';
  if (running) {
    return {
      runtime: {
        tone: 'ok',
        label: '运行中',
        detail: `住在屏幕边缘的桌面灵伴正在运行 · ${autostartText}${l.variant === 'dev' ? ' · 开发回退实例（Electron）' : ''}`,
      },
      entries: [],
      primary,
    };
  }
  if (taskEnabled) {
    return {
      runtime: {
        tone: 'warn',
        label: '未运行',
        detail: 'DSH-Lingxi 登录自启已启用，但灵犀进程不在运行；点击右侧开关可重新启动。',
      },
      entries: [],
      primary,
    };
  }
  return {
    runtime: {
      tone: 'idle',
      label: taskRegistered ? '已关闭' : '未启动',
      detail: taskRegistered
        ? '灵犀已关闭，登录自启已停用；点击开关或“启动灵犀”即可重新开启。'
        : '灵犀尚未运行；未找到 DSH-Lingxi 计划任务，登录自启未安装。仍可先启动使用，运行 lingxi\\scripts\\install.ps1 可注册登录自启。',
    },
    entries: [],
    primary,
  };
}

export function buildTools(runtime, preferences, services = null, context = null) {
  const options = loadToolOptions();
  const settingsMap = buildToolSettings(runtime);
  const powerStates = getPowerStates(runtime, options);
  const svcList = (services || buildServices(runtime, options)).services;
  const svc = new Map(svcList.map((s) => [s.id, s]));
  const pinned = new Set(preferences?.pinned || []);
  const powerFor = (id) => ({
    targetId: id,
    on: Boolean(powerStates[id]),
    label: powerStates[id] ? '已开启' : '已关闭',
    offConfirm: POWER_META[id]?.offConfirm || '',
  });

  const tools = TOOLS.map((base) => {
    const common = {
      ...base,
      pinned: pinned.has(base.id),
      runtime: { tone: 'idle', label: '', detail: '' },
      entries: [],
      primary: null,
      power: powerFor(base.id),
      settings: settingsMap[base.id] || {},
    };

    if (base.id === 'dsh') {
      const s = svc.get('dsh');
      const pref = options.dsh.entryPreference;
      const entries = dshEntries(runtime, pref);
      const prefLabel = entries.find((entry) => entry.recommended)?.label || '真实入口';
      const running = runtime.dsh.running;
      return {
        ...common,
        runtime: {
          tone: s.tone,
          label: s.label,
          detail: running ? `Web 服务在线 · 默认入口：${prefLabel}` : s.detail,
        },
        entries,
        primary: running && entries.length
          ? { kind: 'url', label: '打开工作台', url: entries[0].url }
          : { kind: 'route', label: '查看服务状态', route: '#/services' },
      };
    }

    if (base.id === 'clock') {
      const s = svc.get('clock');
      const c = runtime.clock;
      const st = c.state;
      const host = runtime.network.lanIp || '127.0.0.1';
      const baseUrl = c.online && c.port ? `http://${host}:${c.port}` : '';
      const running = Boolean(c.online && c.hostAlive);
      const entries = running && baseUrl
        ? [
            { label: '打开时钟', note: '在浏览器里全屏看时间，支持键盘快捷键', url: `${baseUrl}/`, kind: 'url', recommended: true },
            { label: '完整设置', note: '外观、亮度曲线、防烧屏、米家联动与维护', url: `${baseUrl}/config`, kind: 'url' },
            { label: '手机遥控', note: '同一 Wi-Fi 下用手机调亮度与设置', url: `${baseUrl}/remote`, kind: 'url' },
          ]
        : [];
      let primary;
      if (running) {
        primary = { kind: 'url', label: '打开时钟', url: `${baseUrl}/` };
      } else {
        primary = { kind: 'action', id: 'power.set', payload: { target: 'clock', on: true }, label: '启动时钟' };
      }
      return {
        ...common,
        runtime: {
          tone: s.tone,
          label: s.label,
          detail: running
            ? (st ? `当前亮度 ${st.levelPct ?? '—'}% · ${st.overrideActive ? `临时覆盖 ${st.overridePct}%，约 ${st.overrideRemainingMin} 分钟后自动恢复` : '按时间表自动调节'}` : '服务在线，壁纸宿主运行正常')
            : s.detail,
        },
        entries,
        primary,
      };
    }

    if (base.id === 'sleep') {
      const s = svc.get('sleep');
      const running = runtime.sleep.running;
      return {
        ...common,
        runtime: {
          tone: s.tone,
          label: running ? '运行中' : '已关闭',
          detail: running ? '1.2.1 · 本机服务运行在 127.0.0.1:8778 · 早间报告每天 09:00 推微信' : '已关闭 · 开启后几秒即可在本机浏览器使用；不影响已保存记录；早间报告仍按计划任务发送',
        },
        entries: running
          ? [{ label: '本机打开眠声', note: '只在运行导航站这台电脑的浏览器上有效；手机录音需要 HTTPS', url: 'http://127.0.0.1:8778/', kind: 'url', recommended: true }]
          : [],
        primary: running
          ? { kind: 'url', label: '打开眠声', url: 'http://127.0.0.1:8778/' }
          : { kind: 'action', id: 'power.set', payload: { target: 'sleep', on: true }, label: '启动眠声' },
      };
    }

    if (base.id === 'spectrum') {
      return { ...common, ...buildSpectrumView(runtime, options, context) };
    }

    if (base.id === 'lockbright') {
      const s = svc.get('lockbright');
      const l = runtime.lock;
      return {
        ...common,
        runtime: {
          tone: s.tone,
          label: s.label,
          detail: s.detail,
        },
        entries: [{ label: '调整 LockBright 设置', note: '在这里修改夜间时段、目标亮度和行为开关', route: '#/settings/lockbright', kind: 'route', recommended: true }],
        primary: { kind: 'route', label: '调整设置', route: '#/settings/lockbright' },
      };
    }

    if (base.id === 'dexcast') {
      const s = svc.get('dexcast');
      return {
        ...common,
        runtime: { tone: s.tone, label: s.label, detail: compactDetail(s.detail) },
        entries: [],
        primary: runtime.dexcast.running
          ? { kind: 'route', label: '查看连接状态', route: '#/services' }
          : { kind: 'action', id: 'power.set', payload: { target: 'dexcast', on: true }, label: '启动服务' },
      };
    }

    if (base.id === 'wechat') {
      const s = svc.get('wechat');
      return {
        ...common,
        runtime: { tone: s.tone, label: s.label, detail: compactDetail(s.detail) },
        entries: [],
        primary: { kind: 'route', label: '查看桥接状态', route: '#/services' },
      };
    }

    if (base.id === 'ups') {
      const s = svc.get('ups');
      return {
        ...common,
        runtime: { tone: s.tone, label: s.label, detail: compactDetail(s.detail) },
        entries: [],
        primary: { kind: 'route', label: '查看守护状态', route: '#/services' },
      };
    }

    if (base.id === 'updates') {
      const s = svc.get('updates');
      return {
        ...common,
        runtime: { tone: s.tone, label: s.label, detail: compactDetail(s.detail) },
        entries: [],
        primary: { kind: 'route', label: '查看更新计划', route: '#/services' },
      };
    }

    if (base.id === 'lingxi') {
      return { ...common, ...buildLingxiView(runtime) };
    }

    return common;
  });

  return tools;
}

export function summarizeTools(tools, servicesSummary) {
  const toolsOnline = tools.filter((tool) => tool.power?.on).length;
  const pinned = tools.filter((tool) => tool.pinned).length;
  return {
    ...servicesSummary,
    toolsTotal: tools.length,
    toolsOnline,
    toolsPinned: pinned,
  };
}

export { CATEGORIES };
