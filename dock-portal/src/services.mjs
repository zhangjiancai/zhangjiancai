import { PATHS } from './config.mjs';
import {
  getSnapshot,
  parseDshLinks,
  readTaskList,
  getNetworkInfo,
} from './system.mjs';
import {
  httpJson,
  parseClockFile,
  readJson,
  readText,
  tcpReachable,
  tailLines,
} from './util.mjs';

export const TASK_META = Object.freeze({
  'DSH-Personal-Portal': {
    displayName: '渡口导航站',
    description: '导航站本身与 5 分钟看护',
    scheduleText: '登录时启动 · 每 5 分钟看护',
    group: 'portal',
  },
  'DSH-Web-GUI': {
    displayName: 'DSH Web 工作台',
    description: 'AI 工作台与远程对话入口',
    scheduleText: '登录时启动 · 每 5 分钟看护',
    group: 'core',
  },
  'DSH-Web-LAN-TLS': {
    displayName: '局域网 HTTPS 入口',
    description: '自签证书反代，支撑安全上下文',
    scheduleText: '登录时启动',
    group: 'core',
  },
  'DSH-WeChat-Bridge': {
    displayName: '微信桥接',
    description: '微信消息、文件与 DSH 的通道',
    scheduleText: '登录时启动 · 定时看护',
    group: 'core',
  },
  'DSH-DeskClock': {
    displayName: '桌面时钟',
    description: '壁纸时钟、本地服务与房间联动',
    scheduleText: '登录后 20 秒启动',
    group: 'desktop',
  },
  'DSH-DeskClock-Watchdog': {
    displayName: '桌面时钟看门狗',
    description: '时钟异常时自动拉起',
    scheduleText: '每 5 分钟看护',
    group: 'desktop',
  },
  LockBright: {
    displayName: 'LockBright 守护',
    description: '夜间锁屏测光与自动调光',
    scheduleText: '登录时启动',
    group: 'desktop',
  },
  LockBrightWatchdog: {
    displayName: 'LockBright 看门狗',
    description: '守护进程退出后自动拉起',
    scheduleText: '每 2 分钟看护',
    group: 'desktop',
  },
  'DexCast Service': {
    displayName: 'DexCast 守门服务',
    description: '等待 Mate X2 并自动唤醒无线 DeX',
    scheduleText: '登录时启动',
    group: 'connect',
  },
  'DSH-Winget-AutoUpdate': {
    displayName: '应用自动更新',
    description: '每周一用 winget 自动升级应用',
    scheduleText: '每周一 09:30',
    group: 'system',
  },
  'DSH-Auto-Update': {
    displayName: 'DSH 自动更新',
    description: '每周一自动更新 DSH 并重启 Web GUI',
    scheduleText: '每周一 10:30',
    group: 'system',
  },
});

export const TASK_ORDER = Object.freeze(Object.keys(TASK_META));

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatShort(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const UPDATE_TASKS = Object.freeze([
  { name: 'DSH-Winget-AutoUpdate', label: '应用更新', schedule: '每周一 09:30' },
  { name: 'DSH-Auto-Update', label: 'DSH 更新', schedule: '每周一 10:30' },
]);

/** 汇总“自动更新”工具统一管理的两个计划任务。 */
export function buildUpdatesSummary(taskByName) {
  const rows = UPDATE_TASKS.map((item) => ({ ...item, task: taskByName?.get?.(item.name) || null }));
  const ready = rows.filter((row) => row.task?.registered && row.task?.enabled);
  if (ready.length === 0) {
    return {
      tone: 'idle',
      label: '已停用',
      detail: `自动更新计划已停用。${rows.map((row) => `${row.label} ${row.schedule}`).join('；')}。`,
    };
  }
  if (ready.length !== rows.length) {
    const missing = rows.filter((row) => !row.task?.registered).map((row) => row.label);
    const disabled = rows.filter((row) => row.task?.registered && !row.task?.enabled).map((row) => row.label);
    const parts = [];
    if (missing.length) parts.push(`${missing.join('、')}未注册`);
    if (disabled.length) parts.push(`${disabled.join('、')}已停用`);
    return {
      tone: 'warn',
      label: '计划不完整',
      detail: `自动更新计划不完整：${parts.join('，')}。请用“自动更新”工具的总开关重新开启。`,
    };
  }
  const parts = rows.map((row) => {
    const next = row.task.nextRun ? formatShort(row.task.nextRun) : '等待计划';
    return `${row.label}：下次 ${next}，上次 ${row.task.lastResultText || '—'}`;
  });
  return { tone: 'ok', label: '计划就绪', detail: `${parts.join('。')}。` };
}

function lastResultText(task) {
  if (!task || !task.registered) return '—';
  const code = Number(task.lastResult);
  if (!Number.isFinite(code)) return '—';
  if (code === 0) return '成功';
  if (code === 267009) return '运行中';
  if (code === 267011) return '尚未运行';
  if (code === 2147946720) return '常驻运行中';
  if (task.name === 'DSH-Winget-AutoUpdate' && code === 1) return '有应用未更新';
  return `0x${(code >>> 0).toString(16).toUpperCase()}`;
}

export function normalizeTask(row) {
  const meta = TASK_META[row.name] || {};
  if (!row.registered) {
    return {
      name: row.name,
      displayName: meta.displayName || row.name,
      description: meta.description || '',
      scheduleText: meta.scheduleText || '',
      group: meta.group || 'other',
      registered: false,
      enabled: false,
      state: 'Missing',
      stateLabel: '未注册',
      lastRun: null,
      nextRun: null,
      lastResult: null,
      lastResultText: '—',
    };
  }
  const stateLabel = { Running: '运行中', Ready: '就绪', Disabled: '已停用', Queued: '排队中' }[row.state] || row.state || '未知';
  return {
    name: row.name,
    displayName: meta.displayName || row.name,
    description: meta.description || '',
    scheduleText: meta.scheduleText || '',
    group: meta.group || 'other',
    registered: true,
    enabled: Boolean(row.enabled),
    state: row.state || 'Unknown',
    stateLabel: row.enabled === false ? '已停用' : stateLabel,
    lastRun: row.lastRun || null,
    nextRun: row.nextRun || null,
    lastResult: row.lastResult ?? null,
    lastResultText: lastResultText(row),
  };
}

export function findProc(procs, regex, nameRegex = null) {
  for (const proc of procs || []) {
    if (nameRegex && !nameRegex.test(proc.name || '')) continue;
    if (regex.test(proc.cmd || '')) return proc;
  }
  return null;
}

export function normalizeLockConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const time = (value, fallback) => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback);
  const percent = (value, fallback) => (Number.isFinite(Number(value)) ? Math.min(100, Math.max(0, Math.round(Number(value)))) : fallback);
  return {
    night_start: time(cfg.night_start, '20:00'),
    morning_time: time(cfg.morning_time, '07:30'),
    morning_brightness: percent(cfg.morning_brightness, 100),
    dim_brightness: percent(cfg.dim_brightness, 0),
    check_interval_seconds: Number.isFinite(Number(cfg.check_interval_seconds)) ? Math.min(3600, Math.max(15, Math.round(Number(cfg.check_interval_seconds)))) : 60,
    restore_on_unlock: typeof cfg.restore_on_unlock === 'boolean' ? cfg.restore_on_unlock : true,
    treat_remote_as_locked: typeof cfg.treat_remote_as_locked === 'boolean' ? cfg.treat_remote_as_locked : true,
  };
}

export function parseDexcastLog() {
  const lines = tailLines(PATHS.dexcastLog, 80, 32 * 1024);
  let last = null;
  for (const line of lines) {
    const match = line.match(/\[service:([A-Z]+)\]\s*(.+)$/);
    if (match) last = { state: match[1], message: match[2], line };
  }
  return last;
}

export async function collectRuntime() {
  const snapshot = await getSnapshot({ waitMs: 25000 });
  const procs = Array.isArray(snapshot?.processes) ? snapshot.processes : [];
  const rawTasks = readTaskList(snapshot);
  const tasks = TASK_ORDER.map((name) => normalizeTask(rawTasks.find((t) => t.name === name) || { name, registered: false }));
  const taskByName = new Map(tasks.map((task) => [task.name, task]));
  const network = getNetworkInfo();
  const dshLinks = parseDshLinks() || {};
  const lanIp = network.lanIp || dshLinks.lanIp || '';

  const clockPort = parseClockFile(PATHS.deskclockPortFile);
  const clockHealthPromise = clockPort ? httpJson(`http://127.0.0.1:${clockPort}/api/health`, { timeoutMs: 900 }).catch(() => null) : Promise.resolve(null);
  const clockStatePromise = clockPort ? httpJson(`http://127.0.0.1:${clockPort}/api/state`, { timeoutMs: 900 }).catch(() => null) : Promise.resolve(null);
  const sleepHealthPromise = httpJson('http://127.0.0.1:8778/api/health', { timeoutMs: 700 }).catch(() => null);
  const dshPortOpenPromise = tcpReachable('127.0.0.1', 3080, 500);
  const lanTlsOpenPromise = lanIp ? tcpReachable(lanIp, 3443, 500) : Promise.resolve(false);

  const [clockHealth, rawClockState, sleepHealth, dshPortOpen, lanTlsOpen] = await Promise.all([
    clockHealthPromise,
    clockStatePromise,
    sleepHealthPromise,
    dshPortOpenPromise,
    lanTlsOpenPromise,
  ]);

  const clockHostProc = findProc(procs, /DeskClockHost\.exe/i);
  const clockHealthOk = Boolean(clockHealth?.ok);
  const clockOnline = clockHealthOk && clockPort && clockPort > 0;
  let clockState = null;
  if (clockOnline && rawClockState) {
    const level = Number(rawClockState.level);
    const levelAwake = Number(rawClockState.levelAwake);
    const override = rawClockState.override && typeof rawClockState.override === 'object' ? rawClockState.override : null;
    const until = Number(override?.until) || 0;
    const overrideActive = Boolean(override) && until > Date.now();
    clockState = {
      port: clockPort,
      levelPct: Number.isFinite(level) ? Math.round(level * 100) : null,
      levelAwakePct: Number.isFinite(levelAwake) ? Math.round(levelAwake * 100) : null,
      overrideActive,
      overridePct: overrideActive ? Math.round(Number(override.level) * 100) : null,
      overrideRemainingMin: overrideActive ? Math.max(1, Math.ceil((until - Date.now()) / 60000)) : 0,
      cursorHidden: Boolean(rawClockState.cursor?.hidden),
      color: typeof rawClockState.color === 'string' ? rawClockState.color : '',
      hostAlive: Boolean(clockHostProc),
      online: true,
    };
  }

  const sleepOk = Boolean(sleepHealth?.ok && sleepHealth?.app === 'miansheng');
  const dshRunning = Boolean(dshPortOpen);
  const lanTlsRunning = Boolean(lanTlsOpen);

  const wechatProc = findProc(procs, /\bbridge\.mjs\b/i);
  const lockConfigRaw = readJson(PATHS.lockbrightConfig, {});
  const lockConfig = normalizeLockConfig(lockConfigRaw);
  const lockProc = findProc(procs, /LockBright[\\/].*run\.py/i);
  const lockState = readJson(PATHS.lockbrightState, {}) || {};
  const lock = {
    running: Boolean(lockProc),
    pid: lockProc?.id || null,
    config: lockConfig,
    state: {
      dimmed: Boolean(lockState.dimmed),
      baselineBrightness: Number.isFinite(Number(lockState.baseline_brightness)) ? Number(lockState.baseline_brightness) : null,
      lastMorningDate: lockState.last_morning_date || null,
    },
    logTail: tailLines(PATHS.lockbrightLog, 3, 16 * 1024),
  };

  const dexProc = findProc(procs, /dexcast-service\.ps1/i, /powershell|pwsh/i);
  const dexLog = parseDexcastLog();
  const dexcast = {
    running: Boolean(dexProc),
    pid: dexProc?.id || null,
    state: dexLog?.state || null,
    message: dexLog?.message || '',
  };

  const wechat = {
    running: Boolean(wechatProc),
    pid: wechatProc?.id || null,
    logTail: tailLines(PATHS.wechatBridgeLog, 5, 24 * 1024),
  };

  const updaterTask = taskByName.get('DSH-Winget-AutoUpdate') || null;
  const winget = {
    task: updaterTask,
    running: Boolean(updaterTask?.enabled),
  };

  const lantern = { running: lanTlsRunning, port: 3443, url: lanIp ? `https://${lanIp}:3443/` : '' };

  return {
    now: Date.now(),
    snapshotAt: snapshot ? new Date().toISOString() : null,
    snapshotOk: Boolean(snapshot),
    tasks,
    taskByName,
    network,
    dshLinks,
    dsh: { running: dshRunning, portOpen: dshPortOpen, token: dshLinks.token || '', httpUrl: dshLinks.httpUrl || '', httpsUrl: dshLinks.httpsUrl || '', lanHttpsUrl: dshLinks.lanHttpsUrl || '', lanUrl: dshLinks.lanUrl || '' },
    lanTls: lantern,
    clock: {
      online: clockOnline,
      port: clockPort,
      healthOk: clockHealthOk,
      hostAlive: Boolean(clockHostProc),
      state: clockState,
    },
    sleep: { running: sleepOk, url: 'http://127.0.0.1:8778/' },
    lock,
    dexcast,
    wechat,
    winget,
    rawTasks,
    procs,
  };
}

function urlForClock(runtime, suffix = '/') {
  if (!runtime.clock.online || !runtime.clock.port) return '';
  const host = runtime.network.lanIp || '127.0.0.1';
  return `http://${host}:${runtime.clock.port}${suffix}`;
}

export function buildServices(runtime) {
  const services = [];
  const { clock, lock, dexcast, wechat, winget, sleep, dsh, lanTls, network } = runtime;

  const dshUrl = dsh.httpUrl || dsh.httpsUrl || dsh.lanHttpsUrl ? '/go/dsh?via=http' : '';
  services.push({
    id: 'dsh',
    name: 'DSH Web 工作台',
    kind: '系统核心',
    icon: 'sparkles',
    tone: dsh.running ? 'ok' : 'warn',
    label: dsh.running ? '运行中' : '离线',
    detail: dsh.running ? '局域网与 Tailscale 入口均由它提供，是这台电脑的总控台。' : '3080 端口未响应，请检查 DSH-Web-GUI 计划任务。',
    attention: !dsh.running,
    actions: dsh.running && dshUrl ? [{ kind: 'url', label: '打开工作台', url: dshUrl, style: 'primary' }] : [],
  });

  services.push({
    id: 'lan-tls',
    name: '局域网 HTTPS',
    kind: '安全入口',
    icon: 'shield',
    tone: lanTls.running ? 'ok' : 'warn',
    label: lanTls.running ? '运行中' : '未运行',
    detail: lanTls.running ? `${lanTls.url} 为手机和同一 Wi-Fi 设备提供 HTTPS 安全上下文。` : '3443 端口未监听；手机语音输入等功能会受限。',
    attention: !lanTls.running,
    actions: [],
  });

  services.push({
    id: 'wechat',
    name: '微信桥接',
    kind: '消息入口',
    icon: 'message',
    tone: wechat.running ? 'ok' : 'warn',
    label: wechat.running ? '运行中' : '未运行',
    detail: wechat.running
      ? '微信里的消息由它转交给 DSH，生成的图片与文件也会从这里发回微信。'
      : '没有找到 bridge.mjs 进程，微信远程入口暂时不可用。',
    attention: !wechat.running,
    actions: [],
  });

  let clockTone;
  let clockLabel;
  let clockDetail;
  let clockActions;
  if (clock.online && clock.hostAlive) {
    const st = clock.state;
    clockTone = 'ok';
    clockLabel = '运行中';
    clockDetail = st
      ? `当前亮度 ${st.levelPct ?? '—'}% · ${st.overrideActive ? `临时亮度 ${st.overridePct}%，约 ${st.overrideRemainingMin} 分钟后恢复` : '按时间表自动调节'}`
      : '本地服务在线，壁纸宿主运行正常。';
    clockActions = [
      { kind: 'url', label: '打开设置', url: urlForClock(runtime, '/config'), style: 'primary' },
      { kind: 'action', id: 'clock.restart', label: '重启', style: 'ghost', confirm: '重启桌面时钟会让壁纸时钟短暂消失数秒，然后重新出现。确定继续？' },
    ];
  } else if (clock.online && !clock.hostAlive) {
    clockTone = 'warn';
    clockLabel = '服务在线 · 宿主离线';
    clockDetail = '本地服务有响应，但壁纸时钟宿主没有在运行，桌面上暂时看不到时钟。';
    clockActions = [{ kind: 'action', id: 'clock.restart', label: '恢复时钟', style: 'primary' }];
  } else {
    clockTone = 'warn';
    clockLabel = '离线';
    clockDetail = '本地服务没有响应，壁纸时钟可能已经消失。点击右侧按钮可以重新拉起整套时钟。';
    clockActions = [{ kind: 'action', id: 'clock.restart', label: '恢复时钟', style: 'primary' }];
  }
  services.push({
    id: 'clock',
    name: '桌面时钟',
    kind: '桌面体验',
    icon: 'clock',
    tone: clockTone,
    label: clockLabel,
    detail: clockDetail,
    attention: !(clock.online && clock.hostAlive),
    actions: clockActions,
  });

  services.push({
    id: 'lockbright',
    name: 'LockBright',
    kind: '桌面体验',
    icon: 'sun',
    tone: lock.running ? 'ok' : 'warn',
    label: lock.running ? '守护中' : '未运行',
    detail: lock.running
      ? `夜间 ${lock.config.night_start}–${lock.config.morning_time}，关灯调至 ${lock.config.dim_brightness}%，早上 ${lock.config.morning_brightness}%。`
      : '调光守护没有运行；夜间自动调暗与早晨恢复亮度暂时不会执行。',
    attention: !lock.running,
    actions: [{ kind: 'route', label: '调整规则', route: '#/settings/lockbright', style: 'primary' }],
  });

  const dexLabels = {
    IDLE: ['待命守候', '守门中 · Mate X2 打开 DexCast 就会自动开始连接。'],
    WARMING: ['正在唤醒', '正在连接 Note20、启动无线显示接收端并等待 DeX 画面。'],
    ACTIVE: ['正在投送', 'DeX 画面与触控正在局域网内传输。'],
    TEARDOWN: ['正在收起', 'App 已关闭，正在关闭中继并让 Note20 回到普通模式。'],
  };
  services.push({
    id: 'dexcast',
    name: 'DexCast 守门服务',
    kind: '手机互联',
    icon: 'cast',
    tone: dexcast.running ? (dexcast.state === 'WARMING' || dexcast.state === 'TEARDOWN' ? 'info' : 'ok') : 'warn',
    label: dexcast.running ? (dexLabels[dexcast.state]?.[0] || '守候中') : '未运行',
    detail: dexcast.running
      ? (dexLabels[dexcast.state]?.[1] || '后台守门服务正在运行，等待或正在服务手机连接。')
      : '没有找到 dexcast-service.ps1 进程，Mate X2 打开 App 时不会自动拉起 DeX。',
    attention: !dexcast.running,
    actions: dexcast.running
      ? [{ kind: 'tool', toolId: 'dexcast', label: '查看说明', style: 'ghost' }]
      : [{ kind: 'action', id: 'dexcast.start', label: '启动服务', style: 'primary' }],
  });

  services.push({
    id: 'sleep',
    name: '眠声本机服务',
    kind: '按需启动',
    icon: 'moon',
    tone: sleep.running ? 'ok' : 'idle',
    label: sleep.running ? '运行中' : '按需启动',
    detail: sleep.running
      ? '本地页面与米家 / 手表只读桥正在运行，可在本机浏览器直接打开。'
      : '尚未启动。点击右侧按钮后几秒即可打开；不需要整夜常驻。',
    attention: false,
    actions: sleep.running
      ? [
          { kind: 'url', label: '打开眠声', url: sleep.url, style: 'primary' },
          { kind: 'action', id: 'sleep.stop', label: '停止', style: 'ghost', confirm: '停止眠声本机服务？已经保存的睡眠记录不受影响，正在进行的页面会话可能需要重新打开。' },
        ]
      : [{ kind: 'action', id: 'sleep.start', label: '启动服务', style: 'primary' }],
  });

  const updater = buildUpdatesSummary(runtime.taskByName);
  services.push({
    id: 'updates',
    name: '自动更新',
    kind: '系统维护',
    icon: 'refresh',
    tone: updater.tone,
    label: updater.label,
    detail: updater.detail,
    attention: false,
    actions: [{ kind: 'tool', toolId: 'updates', label: '查看计划', style: 'ghost' }],
  });

  return { services, order: ['dsh', 'lan-tls', 'wechat', 'clock', 'lockbright', 'dexcast', 'sleep', 'updates'] };
}

export function buildAutostart(runtime) {
  const groups = [
    {
      id: 'deskclock',
      label: '桌面时钟',
      description: '登录后自动启动壁纸时钟，并保留每 5 分钟看门狗。',
      tasks: ['DSH-DeskClock', 'DSH-DeskClock-Watchdog'],
    },
    {
      id: 'lockbright',
      label: 'LockBright',
      description: '登录后自动启动锁屏调光守护，并保留每 2 分钟看门狗。',
      tasks: ['LockBright', 'LockBrightWatchdog'],
    },
  ];
  return groups.map((group) => {
    const rows = group.tasks.map((name) => runtime.taskByName.get(name) || { name, registered: false, enabled: false });
    const available = rows.every((row) => row.registered);
    return {
      id: group.id,
      label: group.label,
      description: group.description,
      tasks: group.tasks,
      available,
      enabled: available && rows.every((row) => row.enabled),
    };
  });
}

export function summarize(runtime, services) {
  const healthy = services.filter((s) => s.tone === 'ok' || s.tone === 'info').length;
  const attention = services.filter((s) => s.attention).length;
  const idle = services.filter((s) => s.tone === 'idle').length;
  return {
    servicesTotal: services.length,
    servicesHealthy: healthy,
    servicesAttention: attention,
    servicesIdle: idle,
    hostHelperOk: runtime.snapshotOk,
  };
}

export function serviceHealth(runtime, id) {
  return buildServices(runtime).services.find((s) => s.id === id) || null;
}
