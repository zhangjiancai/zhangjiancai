import { PATHS, LAN_TLS_DSH_PORT, LAN_TLS_DOCK_PORT } from './config.mjs';
import { getSnapshot, parseDshLinks, readTaskList, getNetworkInfo } from './system.mjs';
import { httpJson, httpStatus, parseClockFile, readJson, tcpReachable, tailLines } from './util.mjs';
import {
  findProc,
  parseDexcastLog,
  normalizeLockConfig,
  buildUpdatesSummary,
} from './services.mjs';
import { SCHEDULED_ORDER, normalizeScheduledTask } from './scheduled.mjs';
import { loadToolOptions } from './tool-options.mjs';
import { buildPowerDescriptor } from './power.mjs';
import { readUpsStatus } from './ups.mjs';
import { isLingxiProcess, LINGXI_TASK, readLingxiAvailability } from './lingxi.mjs';

const DSH_ALIVE_STATUS = new Set([200, 301, 302, 303, 307, 308, 401, 403]);

function dshProbeUrl(dshLinks) {
  try {
    if (dshLinks?.httpUrl) return new URL('/', dshLinks.httpUrl).toString();
  } catch {
    /* fall through */
  }
  return 'http://127.0.0.1:3080/';
}

export async function collectRuntime() {
  const snapshot = await getSnapshot({ waitMs: 25000, maxAgeMs: 4000 });
  const procs = Array.isArray(snapshot?.processes) ? snapshot.processes : [];
  const rawTasks = readTaskList(snapshot);
  const tasks = SCHEDULED_ORDER.map((name) => normalizeScheduledTask(rawTasks.find((t) => t.name === name) || { name, registered: false }, procs));
  const taskByName = new Map(tasks.map((task) => [task.name, task]));
  const network = getNetworkInfo();
  const dshLinks = parseDshLinks() || {};
  const lanIp = network.lanIp || dshLinks.lanIp || '';

  const clockPort = parseClockFile(PATHS.deskclockPortFile);
  const clockHealthPromise = clockPort ? httpJson(`http://127.0.0.1:${clockPort}/api/health`, { timeoutMs: 900 }).catch(() => null) : Promise.resolve(null);
  const clockStatePromise = clockPort ? httpJson(`http://127.0.0.1:${clockPort}/api/state`, { timeoutMs: 900 }).catch(() => null) : Promise.resolve(null);
  const sleepHealthPromise = httpJson('http://127.0.0.1:8778/api/health', { timeoutMs: 700 }).catch(() => null);
  const dshStatusPromise = httpStatus(dshProbeUrl(dshLinks), { timeoutMs: 1200 });
  const lanTlsDshPromise = lanIp ? tcpReachable(lanIp, LAN_TLS_DSH_PORT, 500) : Promise.resolve(false);
  const lanTlsPortalPromise = lanIp ? tcpReachable(lanIp, LAN_TLS_DOCK_PORT, 500) : Promise.resolve(false);

  const [clockHealth, rawClockState, sleepHealth, dshStatus, lanTlsDshOpen, lanTlsPortalOpen] = await Promise.all([
    clockHealthPromise,
    clockStatePromise,
    sleepHealthPromise,
    dshStatusPromise,
    lanTlsDshPromise,
    lanTlsPortalPromise,
  ]);

  const clockHostProc = findProc(procs, /DeskClockHost\.exe/i);
  const clockHealthOk = Boolean(clockHealth?.ok);
  const clockOnline = Boolean(clockHealthOk && clockPort && clockPort > 0);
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
  const dshRunning = DSH_ALIVE_STATUS.has(dshStatus);
  const lanTlsRunning = Boolean(lanTlsDshOpen && lanTlsPortalOpen);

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
  const dshUpdaterTask = taskByName.get('DSH-Auto-Update') || null;
  const winget = {
    task: updaterTask,
    dshTask: dshUpdaterTask,
    running: Boolean(updaterTask?.registered && updaterTask?.enabled && dshUpdaterTask?.registered && dshUpdaterTask?.enabled),
  };
  const upsProc = findProc(procs, /\bups-watcher\.ps1\b/i, /powershell|pwsh/i);
  const ups = {
    running: Boolean(upsProc),
    pid: upsProc?.id || null,
    status: readUpsStatus(),
  };
  const lingxiTask = taskByName.get(LINGXI_TASK) || null;
  const lingxiProcs = procs.filter((proc) => isLingxiProcess(proc, PATHS.lingxiDir));
  const lingxi = {
    running: lingxiProcs.length > 0,
    pid: lingxiProcs[0]?.id || null,
    pids: lingxiProcs.map((proc) => proc.id).filter((id) => Number.isInteger(id) && id > 0),
    variant: lingxiProcs.length
      ? (lingxiProcs.some((proc) => /^Lingxi\.exe$/i.test(proc.name || '')) ? 'packaged' : 'dev')
      : '',
    taskRegistered: Boolean(lingxiTask?.registered),
    taskEnabled: Boolean(lingxiTask?.registered && lingxiTask?.enabled),
    ...readLingxiAvailability(),
  };
  const lantern = {
    running: lanTlsRunning,
    dshRunning: Boolean(lanTlsDshOpen),
    portalRunning: Boolean(lanTlsPortalOpen),
    port: LAN_TLS_DSH_PORT,
    url: lanIp ? `https://${lanIp}:${LAN_TLS_DSH_PORT}/` : '',
    portalPort: LAN_TLS_DOCK_PORT,
    portalUrl: lanIp ? `https://${lanIp}:${LAN_TLS_DOCK_PORT}/` : '',
  };

  return {
    now: Date.now(),
    snapshotAt: snapshot?.capturedAt || null,
    snapshotOk: Boolean(snapshot),
    tasks,
    taskByName,
    network,
    dshLinks,
    dsh: {
      running: dshRunning,
      portOpen: dshRunning,
      status: dshStatus,
      token: dshLinks.token || '',
      httpUrl: dshLinks.httpUrl || '',
      httpsUrl: dshLinks.httpsUrl || '',
      lanHttpsUrl: dshLinks.lanHttpsUrl || '',
      lanUrl: dshLinks.lanUrl || '',
    },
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
    ups,
    lingxi,
    rawTasks,
    procs,
  };
}

function urlForClock(runtime, suffix = '/') {
  if (!runtime.clock.online || !runtime.clock.port) return '';
  const host = runtime.network.lanIp || '127.0.0.1';
  return `http://${host}:${runtime.clock.port}${suffix}`;
}

export function buildServices(runtime, options = loadToolOptions()) {
  const services = [];
  const { clock, lock, dexcast, wechat, sleep, dsh, lanTls, ups, lingxi } = runtime;
  const power = (id) => buildPowerDescriptor(id, runtime, options);
  const taskOf = (name) => runtime.taskByName.get(name);
  const tasksDisabled = (names) => {
    const rows = names.map(taskOf);
    return rows.length > 0 && rows.every((row) => row?.registered && !row.enabled);
  };
  const helperKnown = runtime.snapshotOk;
  const unknownState = (s) => {
    s.tone = 'idle';
    s.label = '状态未知';
    s.detail = '主机状态采集暂时不可用，请稍后刷新重试。';
    s.attention = false;
  };

  // DSH Web workbench
  {
    const pref = options.dsh.entryPreference;
    const hasEntry = Boolean(dsh.httpUrl || dsh.httpsUrl || dsh.lanHttpsUrl);
    const service = {
      id: 'dsh',
      name: 'DSH Web 工作台',
      kind: '系统核心',
      icon: 'sparkles',
      tone: 'ok',
      label: '运行中',
      detail: '局域网与 Tailscale 入口均由它提供，是这台电脑的总控台。',
      attention: false,
      actions: [],
    };
    if (dsh.running) {
      service.actions = hasEntry ? [{ kind: 'url', label: '打开工作台', url: `/go/dsh?via=${pref}`, style: 'primary' }] : [];
    } else if (tasksDisabled(['DSH-Web-GUI'])) {
      service.tone = 'idle';
      service.label = '已关闭';
      service.detail = 'DSH Web 工作台已关闭，相关页面和入口暂时不可用；可从工具卡片或这里重新开启。';
    } else if (!helperKnown) {
      unknownState(service);
    } else {
      service.tone = 'warn';
      service.label = '离线';
      service.detail = '3080 端口没有响应，但计划任务仍是启用状态；可能正在启动或启动失败。';
      service.attention = true;
    }
    service.power = power('dsh');
    services.push(service);
  }

  // LAN HTTPS proxy
  {
    const service = {
      id: 'lan-tls',
      name: '局域网 HTTPS',
      kind: '安全入口',
      icon: 'shield',
      tone: lanTls.running ? 'ok' : 'warn',
      label: lanTls.running ? '运行中' : '未运行',
      detail: lanTls.running
        ? `DeepSeek Harness：${lanTls.url} · 渡口导航站：${lanTls.portalUrl}；为同一 Wi‑Fi 下的设备提供 HTTPS 安全上下文。`
        : `3443（DSH）${lanTls.dshRunning ? '正常' : '未监听'} · 3444（导航站）${lanTls.portalRunning ? '正常' : '未监听'}；依赖安全上下文的麦克风、语音输入等功能会受限。`,
      attention: !lanTls.running,
      actions: [],
    };
    if (!lanTls.running) {
      if (tasksDisabled(['DSH-Web-LAN-TLS'])) {
        service.tone = 'idle';
        service.label = '已关闭';
        service.detail = '局域网 HTTPS 入口已关闭；依赖 3443（DSH）或 3444（导航站）安全入口的麦克风、语音输入等功能暂时不可用。';
        service.attention = false;
      } else if (!helperKnown) {
        unknownState(service);
      }
    }
    service.power = power('lan-tls');
    services.push(service);
  }

  // WeChat bridge
  {
    const service = {
      id: 'wechat',
      name: '微信桥接',
      kind: '消息入口',
      icon: 'message',
      tone: 'ok',
      label: '运行中',
      detail: '微信里的消息由它转交给 DSH，生成的图片与文件也会从这里发回微信。',
      attention: false,
      actions: [],
    };
    if (!wechat.running) {
      if (tasksDisabled(['DSH-WeChat-Bridge'])) {
        service.tone = 'idle';
        service.label = '已关闭';
        service.detail = '微信桥接已关闭，微信里的消息暂时不会转交给 DSH。';
      } else if (!helperKnown) {
        unknownState(service);
      } else {
        service.tone = 'warn';
        service.label = '未运行';
        service.detail = '没有找到 bridge.mjs 进程，但计划任务未停用；可能正在启动或启动失败。';
        service.attention = true;
      }
    }
    service.power = power('wechat');
    services.push(service);
  }

  // DeskClock
  {
    const service = {
      id: 'clock',
      name: '桌面时钟',
      kind: '桌面体验',
      icon: 'clock',
      tone: 'ok',
      label: '运行中',
      detail: '',
      attention: false,
      actions: [],
    };
    const running = clock.online && clock.hostAlive;
    if (running) {
      const st = clock.state;
      service.detail = st
        ? `当前亮度 ${st.levelPct ?? '—'}% · ${st.overrideActive ? `临时亮度 ${st.overridePct}%，约 ${st.overrideRemainingMin} 分钟后恢复` : '按时间表自动调节'}`
        : '本地服务在线，壁纸宿主运行正常。';
      service.actions = [
        { kind: 'url', label: '打开设置', url: urlForClock(runtime, '/config'), style: 'primary' },
        { kind: 'action', id: 'clock.restart', label: '重启', style: 'ghost', confirm: '重启桌面时钟会让壁纸时钟短暂消失数秒，然后重新出现。确定继续？' },
      ];
    } else if (tasksDisabled(['DSH-DeskClock', 'DSH-DeskClock-Watchdog'])) {
      service.tone = 'idle';
      service.label = '已关闭';
      service.detail = '桌面时钟已关闭，壁纸时钟、登录自启和看门狗均已停用。';
    } else if (clock.online && !clock.hostAlive) {
      service.tone = 'warn';
      service.label = '服务在线 · 宿主离线';
      service.detail = '本地服务有响应，但壁纸时钟宿主没有在运行，桌面上暂时看不到时钟。';
      service.attention = true;
      service.actions = [{ kind: 'action', id: 'clock.restart', label: '恢复时钟', style: 'primary' }];
    } else {
      service.tone = 'warn';
      service.label = '离线';
      service.detail = '本地服务没有响应，但计划任务仍处于启用状态。点击右侧按钮可以重新拉起整套时钟。';
      service.attention = true;
      service.actions = [{ kind: 'action', id: 'clock.restart', label: '恢复时钟', style: 'primary' }];
    }
    service.power = power('clock');
    services.push(service);
  }

  // LockBright
  {
    const service = {
      id: 'lockbright',
      name: 'LockBright',
      kind: '桌面体验',
      icon: 'sun',
      tone: 'ok',
      label: '守护中',
      detail: `夜间 ${lock.config.night_start}–${lock.config.morning_time}，关灯调至 ${lock.config.dim_brightness}%，早上 ${lock.config.morning_brightness}%。`,
      attention: false,
      actions: [{ kind: 'route', label: '调整规则', route: '#/settings/lockbright', style: 'primary' }],
    };
    if (!lock.running) {
      if (tasksDisabled(['LockBright', 'LockBrightWatchdog'])) {
        service.tone = 'idle';
        service.label = '已关闭';
        service.detail = 'LockBright 已关闭，自动调光守护、登录自启与看门狗均已停用。';
      } else if (!helperKnown) {
        unknownState(service);
      } else {
        service.tone = 'warn';
        service.label = '未运行';
        service.detail = '调光守护没有运行，但计划任务未停用；夜间自动调暗与早晨恢复暂时不会执行。';
        service.attention = true;
      }
    }
    service.power = power('lockbright');
    services.push(service);
  }

  // DexCast
  {
    const dexLabels = {
      IDLE: ['待命守候', '守门中 · Mate X2 打开 DexCast 就会自动开始连接。'],
      WARMING: ['正在唤醒', '正在连接 Note20、启动无线显示接收端并等待 DeX 画面。'],
      ACTIVE: ['正在投送', 'DeX 画面与触控正在局域网内传输。'],
      TEARDOWN: ['正在收起', 'App 已关闭，正在关闭中继并让 Note20 回到普通模式。'],
    };
    const service = {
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
      actions: [{ kind: 'tool', toolId: 'dexcast', label: '查看说明', style: 'ghost' }],
    };
    if (!dexcast.running) {
      if (tasksDisabled(['DexCast Service'])) {
        service.tone = 'idle';
        service.label = '已关闭';
        service.detail = 'DexCast 守门服务已关闭，Mate X2 无法触发或继续 DeX 投送。';
        service.attention = false;
      } else if (!helperKnown) {
        unknownState(service);
      }
    }
    service.power = power('dexcast');
    services.push(service);
  }

  // MianSheng local service
  {
    const service = {
      id: 'sleep',
      name: '眠声本机服务',
      kind: '按需启动',
      icon: 'moon',
      tone: sleep.running ? 'ok' : 'idle',
      label: sleep.running ? '运行中' : '已关闭',
      detail: sleep.running
        ? '本地页面与米家 / 手表只读桥正在运行，可在本机浏览器直接打开。'
        : '眠声本机服务当前关闭；开启后几秒即可使用，不影响已保存的睡眠记录。',
      attention: false,
      actions: sleep.running
        ? [{ kind: 'url', label: '打开眠声', url: sleep.url, style: 'primary' }]
        : [{ kind: 'tool', toolId: 'sleep', label: '查看说明', style: 'ghost' }],
    };
    if (sleep.running) {
      service.actions.push({ kind: 'tool', toolId: 'sleep', label: '设置', style: 'ghost' });
    }
    service.power = power('sleep');
    services.push(service);
  }

  // Auto updates (scheduled)
  {
    const updater = buildUpdatesSummary(runtime.taskByName);
    const service = {
      id: 'updates',
      name: '自动更新',
      kind: '系统维护',
      icon: 'refresh',
      tone: updater.tone,
      label: updater.label,
      detail: updater.detail,
      attention: false,
      actions: [{ kind: 'tool', toolId: 'updates', label: '查看计划', style: 'ghost' }],
    };
    service.power = power('updates');
    services.push(service);
  }

  // UPS watcher + Mi Home event bridge
  {
    const task = taskOf('DSH-UPS-Watcher');
    const st = ups.status || {};
    const pctText = st.percent === null || st.percent === undefined ? '' : ` · 电量约 ${st.percent}%`;
    const service = {
      id: 'ups',
      name: 'UPS 守护',
      kind: '断电通知',
      icon: 'battery',
      tone: 'ok',
      label: '监听中',
      detail: '',
      attention: false,
      actions: [{ kind: 'tool', toolId: 'ups', label: '查看说明', style: 'ghost' }],
    };
    if (ups.running) {
      if (!st.available) {
        service.detail = '守护进程运行中，状态文件尚未生成；接入 UPS 后会自动开始监听。';
      } else if (st.stale) {
        service.tone = 'warn';
        service.label = '状态过期';
        service.attention = true;
        service.detail = '守护进程在运行，但状态文件超过 90 秒没有更新；请查看 UPS 监听日志。';
      } else if (!st.upsPresent) {
        service.detail = '守护进程运行中，尚未发现 UPS；把 UPS 的 USB 通讯线接到笔记本后会自动识别。';
      } else if (st.powerState === 'on_battery') {
        service.tone = 'warn';
        service.label = '电池供电';
        service.attention = true;
        service.detail = `市电中断，UPS 正在供电${pctText}；停电通知已触发。`;
      } else if (st.powerState === 'online') {
        service.label = 'UPS 在线';
        service.detail = `市电正常，UPS 已接入${pctText}；停电时会自动发米家通知。`;
      } else if (st.powerState === 'probe_error') {
        service.tone = 'warn';
        service.label = '监测异常';
        service.attention = true;
        service.detail = '守护进程在运行，但读取 Windows 电池状态失败；请查看 UPS 监听日志。';
      } else {
        service.detail = '守护进程运行中，正在等待 UPS 状态。';
      }
      service.actions.push({ kind: 'tool', toolId: 'ups', label: '设置', style: 'ghost' });
    } else if (task?.enabled) {
      service.tone = 'warn';
      service.label = '未运行';
      service.attention = true;
      service.detail = 'DSH-UPS-Watcher 已启用，但监听进程没有运行；请用工具开关重新启动它。';
    } else if (!helperKnown) {
      unknownState(service);
    } else {
      service.tone = 'idle';
      service.label = '已关闭';
      service.attention = false;
      service.detail = 'UPS 守护已关闭；停电时不会向米家发送通知，UPS 本身仍会继续供电。';
    }
    service.power = power('ups');
    services.push(service);
  }

  // Lingxi desktop companion
  {
    const service = {
      id: 'lingxi',
      name: '灵犀 LINGXI',
      kind: '桌面灵伴',
      icon: 'lingxi',
      tone: 'ok',
      label: '运行中',
      detail: '',
      attention: false,
      actions: [{ kind: 'tool', toolId: 'lingxi', label: '打开工具', style: 'ghost' }],
    };
    if (lingxi.running) {
      const variantNote = lingxi.variant === 'dev' ? ' · 开发回退实例（Electron）' : '';
      const autostartNote = lingxi.taskEnabled ? '登录自启已启用' : lingxi.taskRegistered ? '登录自启已停用' : '登录自启未安装';
      service.detail = `桌面灵伴正在屏幕边缘值守${variantNote}；${autostartNote}。在工具卡再次唤出会从开始菜单方向重新浮现。`;
    } else if (!helperKnown) {
      unknownState(service);
    } else if (lingxi.taskEnabled) {
      service.tone = 'warn';
      service.label = '未运行';
      service.attention = true;
      service.detail = 'DSH-Lingxi 登录自启已启用，但没有找到灵犀进程；请在工具卡点击“启动灵犀”，或用总开关重新开启。';
    } else if (!lingxi.taskRegistered) {
      service.tone = 'idle';
      service.label = '未安装自启';
      service.detail = '灵犀尚未运行，也没有找到 DSH-Lingxi 计划任务；仍可从工具卡直接启动，运行 lingxi\\scripts\\install.ps1 可注册登录自启。';
    } else {
      service.tone = 'idle';
      service.label = '已关闭';
      service.detail = '灵犀已关闭，DSH-Lingxi 登录自启已停用；打开工具开关会重新启用并启动。';
    }
    service.power = power('lingxi');
    services.push(service);
  }

  return { services, order: ['dsh', 'lan-tls', 'wechat', 'clock', 'lockbright', 'dexcast', 'sleep', 'updates', 'ups', 'lingxi'] };
}

export function summarize(runtime, services) {
  const healthy = services.filter((s) => s.tone === 'ok' || s.tone === 'info').length;
  const attention = services.filter((s) => s.attention).length;
  const idle = services.filter((s) => s.tone === 'idle').length;
  const enabled = services.filter((s) => s.power?.on).length;
  return {
    servicesTotal: services.length,
    servicesHealthy: healthy,
    servicesAttention: attention,
    servicesIdle: idle,
    servicesEnabled: enabled,
    hostHelperOk: runtime.snapshotOk,
  };
}
