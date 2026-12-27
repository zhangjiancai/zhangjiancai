// Catalogue of every scheduled task authored / registered by us on this
// machine. `normalizeScheduledTask` combines this static catalogue with a fresh
// Task Scheduler snapshot and the process list from snapshot-agent.ps1.

import { isLingxiProcess } from './lingxi.mjs';

export const SCHEDULED_GROUPS = Object.freeze({
  core: {
    label: '核心工具与入口',
    description: '已在“全部工具 / 服务状态”里管理的核心服务；这里展示它们背后的计划任务，启停由所属工具的总开关负责。',
  },
  desktop: {
    label: '桌面与远程辅助',
    description: '让桌面时钟在 RDP 断开后继续显示、让远程会话可恢复的辅助任务。',
  },
  maintenance: {
    label: '系统维护与更新',
    description: '清理、体检与更新流程。每周的应用更新与 DSH 更新统一由“自动更新”工具的开关管理；DSH 更新会重启 Web GUI。',
  },
  startup: {
    label: '硬件与登录启动',
    description: 'Dell 散热定时切换，以及为第三方程序登记的免 UAC 登录启动 / 守活任务。',
  },
});

// control:
//   tool      managed by a DOCK tool's true power switch
//   service   managed by a DOCK service card switch (LAN HTTPS)
//   self      DOCK itself; protected from being switched off here
//   schedule  independent task: enable/disable switch (+ optional Run now)
//   readonly  shown for completeness, but deliberately not switchable / runnable
export const SCHEDULED_META = Object.freeze({
  'DSH-Personal-Portal': {
    displayName: '渡口 DOCK 自身',
    description: '渡口导航站进程与 5 分钟看护。',
    longDescription:
      '渡口 DOCK 本身由这个计划任务在登录后 12 秒隐藏启动，并每 5 分钟检查一次端口与存活。它是当前页面的来源，所以这里只展示状态，不提供关闭按钮，避免在网页里断掉自己的看门狗。',
    scheduleText: '登录后 12 秒 · 每 5 分钟看护',
    group: 'core', icon: 'overview', tone: 'amber', control: 'self', triggerKind: 'logon',
    safety: '要停用、重装或升级渡口本身，请使用 scripts\\register-task.ps1 或 scripts\\install.ps1。',
    logPath: '%LOCALAPPDATA%\\LaunchHidden\\dock-portal.out.log',
  },
  'DSH-Web-GUI': {
    displayName: 'DeepSeek Harness Web',
    description: 'DSH Web 工作台与每 5 分钟看护。',
    longDescription:
      'DeepSeek Harness 的 Web 界面与后台会话由它启动并提供 3080 端口，每 5 分钟看护一次。局域网 HTTPS 与 Tailscale 入口都转发到它。',
    scheduleText: '登录后 15 秒 · 每 5 分钟看护',
    group: 'core', icon: 'sparkles', tone: 'amber', control: 'tool', toolId: 'dsh', triggerKind: 'logon',
    logPath: '~/.dsh/logs/web-gui.log',
  },
  'DSH-Web-LAN-TLS': {
    displayName: '局域网 HTTPS 入口',
    description: '自签证书反代 3443 → DSH Web GUI。',
    longDescription:
      '为手机和同一 Wi-Fi 下的设备提供 HTTPS 安全上下文，让语音输入等功能可用。由“服务状态”里的“局域网 HTTPS”开关管理。',
    scheduleText: '登录时',
    group: 'core', icon: 'shield', tone: 'mint', control: 'service', serviceId: 'lan-tls', triggerKind: 'logon',
    logPath: '%LOCALAPPDATA%\\LaunchHidden\\lan-tls.out.log',
  },
  'DSH-WeChat-Bridge': {
    displayName: '微信桥接',
    description: '微信 ↔ DSH 的消息、文件与看护。',
    longDescription:
      '把微信消息与文件交给 DSH，并把图片、文件发回微信；每 30 分钟看护一次。关闭时会中断当前微信会话，请用“微信桥接”工具的开关操作。',
    scheduleText: '登录时 · 每 30 分钟看护',
    group: 'core', icon: 'message', tone: 'mint', control: 'tool', toolId: 'wechat', triggerKind: 'logon',
    logPath: 'wechat-bridge\\.state\\logs\\bridge.log',
  },
  'DSH-DeskClock': {
    displayName: '桌面时钟',
    description: '壁纸时钟、本地服务与米家联动。',
    longDescription:
      '登录后 20 秒启动 DeskClock 的本地服务与壁纸宿主。关闭桌面时钟时，会同时停用这个任务和它的看门狗。',
    scheduleText: '登录后 20 秒',
    group: 'core', icon: 'clock', tone: 'coral', control: 'tool', toolId: 'clock', triggerKind: 'logon',
    logPath: 'deskclock\\logs\\launcher.log',
  },
  'DSH-DeskClock-Watchdog': {
    displayName: '桌面时钟看门狗',
    description: '每 5 分钟检查并拉起桌面时钟。',
    longDescription:
      '每 5 分钟检查一次桌面时钟的服务与宿主，缺失时自动拉起。它与 DSH-DeskClock 一起由“桌面时钟”工具开关管理。',
    scheduleText: '每 5 分钟',
    group: 'core', icon: 'clock', tone: 'coral', control: 'tool', toolId: 'clock', triggerKind: 'interval',
  },
  LockBright: {
    displayName: 'LockBright 守护',
    description: '夜间锁屏测光与自动调光。',
    longDescription:
      '在夜间锁屏时测光并调暗屏幕，早上恢复亮度，支持解锁恢复与米家联动。请使用 LockBright 工具的开关启停。',
    scheduleText: '登录时',
    group: 'core', icon: 'sun', tone: 'amber', control: 'tool', toolId: 'lockbright', triggerKind: 'logon',
  },
  LockBrightWatchdog: {
    displayName: 'LockBright 看门狗',
    description: '每 2 分钟检查 LockBright 守护。',
    longDescription:
      '每 2 分钟检查一次 LockBright 守护进程，发现退出则拉起。它与 LockBright 一起由 LockBright 工具开关管理。',
    scheduleText: '每 2 分钟',
    group: 'core', icon: 'sun', tone: 'amber', control: 'tool', toolId: 'lockbright', triggerKind: 'interval',
  },
  'DexCast Service': {
    displayName: 'DexCast 守门服务',
    description: '等待 Mate X2 并按需唤醒无线 DeX。',
    longDescription:
      '后台等待 Mate X2 的 DexCast App 连接，收到连接后自动唤醒 Note20、启动无线投屏并在空闲后收起。由 DexCast 工具的开关管理。',
    scheduleText: '登录时',
    group: 'core', icon: 'cast', tone: 'sky', control: 'tool', toolId: 'dexcast', triggerKind: 'logon',
    logPath: 'dexcast\\dexcast-service.log',
  },
  'DSH-UPS-Watcher': {
    displayName: 'UPS 守护',
    description: '读取 UPS 电池状态，并在停电、来电、电量低时发送米家事件。',
    longDescription:
      '登录后 20 秒启动，并由任务计划每 5 分钟看护一次。监听进程通过 USB HID 读取 Windows 识别到的 UPS 电池，在停电、来电和电量低时用 xgg 调用中枢网关产生虚拟事件，由米家 App 自动化通知手机。由“UPS 守护”工具的开关管理；关闭会停用登录自启与看门狗并停止监听。',
    scheduleText: '登录后 20 秒 · 每 5 分钟看护',
    group: 'core', icon: 'battery', tone: 'mint', control: 'tool', toolId: 'ups', triggerKind: 'logon',
    logPath: 'mijia\\ups\\logs\\watcher.log',
  },
  'DSH-Lingxi': {
    displayName: '灵犀 LINGXI',
    description: '登录时静默停靠屏幕边缘的桌面灵伴（Lingxi.exe --autostart）。',
    longDescription:
      '由灵犀的 scripts\\install.ps1 注册：当前用户登录 8 秒后以 Limited/Interactive 直接启动 Lingxi.exe --autostart（Electron GUI 无控制台），安静停靠在屏幕边缘。默认注册为停用，只有 -EnableTask 或渡口的总开关才会启用。打开工具开关会启用并启动它；关闭会停用任务并退出灵犀进程。',
    scheduleText: '登录后 8 秒',
    group: 'core', icon: 'lingxi', tone: 'indigo', control: 'tool', toolId: 'lingxi', triggerKind: 'logon',
    logPath: '%APPDATA%\\Lingxi\\logs\\main.log',
  },
  'DSH-MianSheng-MorningReport': {
    displayName: '眠声早间报告',
    description: '每天 09:00 等手表睡眠同步后，把声音报告与手表/环境合并成一份完整报告推送到微信。',
    longDescription:
      '由眠声的 tools\\install-morning-report-task.ps1 注册，每天 09:00 经 LaunchHidden 启动 node tools\\morning-report.mjs：等待当天主睡眠记录同步（最长约 3 小时），把后台/前台归档的声音报告与手表分期重新融合、重算评分并生成完整报告 PNG（声音+手表+环境）只发一次；没有声音报告时才退回手表睡眠简报（明确标注无声音记录）。可在渡口单独启停与立即运行；画完整报告图需要眠声 8778 本机服务在运行，任务本身不受眠声服务开关影响。',
    scheduleText: '每天 09:00',
    group: 'core', icon: 'clock', tone: 'indigo', control: 'schedule', triggerKind: 'daily', canRun: true,
    runLabel: '立即发送早间报告',
    runConfirm: '立即运行一次眠声早间报告？会读取手表与米家数据并通过微信桥推送到你的微信；当天已经发过时脚本会自动跳过。',
    offConfirm: '停用后每天 09:00 不再自动生成和推送眠声早间报告；手表、米家与本机眠声服务不受影响，仍可在眠声页面手动生成完整报告。',
    safety: '只读取 Mi Fitness 与米家云数据，写眠声 logs/ 与微信桥 outbox；不会修改浏览器里的录音或报告。',
    note: '改触发时间用眠声 tools\\install-morning-report-task.ps1 -At "HH:mm" 重新注册；状态在 sleep-app\\logs\\morning-report-state.json（lastMode=merged 表示已合并发送），声音报告归档在 sleep-app\\logs\\background\\archive\\，日志在 sleep-app\\logs\\morning-report.log。',
    logPath: 'sleep-app\\logs\\morning-report.log',
  },
  'DSH-MianSheng-BackgroundWatch': {
    displayName: '眠声后台守夜',
    description: '到睡眠窗口自动守夜，起床自动结束并导出报告；不依赖页面打开或前台。',
    longDescription:
      '由眠声的 tools\\install-background-watch-task.ps1 注册，登录时启动并每 5 分钟看护 Node 守护进程。守护进程按眠声后台设置（当前 01:00–08:30）到「通常上床」自动启动独立无头 Chrome 用电脑默认麦克风录音，到「通常起床」自动结束、分析并导出完整声音报告。报告先放 sleep-app\\logs\\background\\reports，眠声页面下次打开或开着时自动导入浏览器历史；开启微信自动推送时会自动发送。可在渡口启停任务与立即启动守护；停用计划只阻止后续自启与看护，已运行的守护或录音不会立刻停止。',
    scheduleText: '登录时 · 每 5 分钟看护',
    group: 'core', icon: 'moon', tone: 'indigo', control: 'schedule', triggerKind: 'logon', canRun: true,
    runLabel: '立即启动后台守夜守护',
    runConfirm: '立即启动一次眠声后台守夜守护进程？它会常驻等待睡眠窗口；已经在运行时不会重复启动。',
    offConfirm: '停用后不再随登录启动或每 5 分钟看护眠声后台守夜；当前已运行的守护进程和正在录的这一晚不会立即停止。要立刻停下，请同时结束任务并停止后台 Chrome，或直接停用眠声服务。',
    safety: '只在本机使用默认麦克风录音、写眠声 logs/background 与后台专用浏览器 profile；报告经眠声 8778 同源接口回传。不改 DSH、微信桥或其它工具。',
    note: '改作息请到眠声设置（通常上床/通常起床/自动开始），会即时同步到 logs\\background\\settings.json；重装用 tools\\install-background-watch-task.ps1 -Bedtime HH:mm -Wake HH:mm -Start。状态见 logs\\background\\status.json，日志见 logs\\background\\watch.log。',
    logPath: 'sleep-app\\logs\\background\\watch.log',
  },

  'DSH-DeskClock-RDPConsole': {
    displayName: 'RDP 断开回桌面时钟',
    description: 'RDP 断开后把会话交还物理控制台，让桌面时钟继续显示。',
    longDescription:
      '以 SYSTEM 身份在系统启动时拉起一个每 3 秒巡检的监视器：当 RDP 会话断开时用 tscon 把会话交还物理控制台，壁纸时钟就能重新显示。只有原本未锁定的会话才会被交还，并持续写心跳文件。',
    scheduleText: '系统启动时',
    group: 'desktop', icon: 'monitor', tone: 'sky', control: 'schedule', triggerKind: 'logon', canRun: true,
    runLabel: '启动监视',
    runConfirm: '立即启动一次 RDP 会话回迁监视器？如果监视进程已经在运行，渡口会拒绝重复启动。',
    offConfirm:
      '停用后，下次开机不再自动启动 RDP 会话回迁监视器。本次登录已经运行的监视进程会继续工作，重启电脑后才会消失。',
    safety: '监视器只在检测到会话断开时把会话交还物理控制台，不会主动断开正在使用的 RDP。',
    note: '计划开关只控制下次启动；需要查看心跳可读取 deskclock\\logs\\rdp-console-state.json。',
    logPath: 'deskclock\\logs\\rdp-console.log',
  },
  'DSH-DeskClock-Unlock': {
    displayName: 'DeskClock 会话解锁（一次性）',
    description: 'SYSTEM 权限的一次性远程解锁任务，已执行。',
    longDescription:
      'DeskClock 远程解锁按钮曾使用的一次性 SYSTEM 任务：通过保存的凭据解锁当前会话。触发时间为 2026-12-01 23:59，已经执行过一次，目前没有后续计划。',
    scheduleText: '一次性 · 2026-12-01 已执行',
    group: 'desktop', icon: 'lock', tone: 'slate', control: 'readonly', triggerKind: 'oneshot',
    safety:
      '高风险：任务以 SYSTEM 运行并可使用保存的解锁凭据。渡口只展示它的状态，不提供立即运行或修改开关，也不要在计划任务程序之外触发它。',
    logPath: 'deskclock\\logs\\unlock.log',
  },
  'DSH-RDP-Keeper': {
    displayName: 'RDP 桌面保活（旧方案）',
    description: '用 WSL 隐形 RDP 会话保持桌面渲染；已被新方案取代。',
    longDescription:
      '早期方案：在 WSL 中维持一个隐形的 xfreerdp 客户端，让 RDP 断开后 Windows 桌面继续渲染，避免壁纸时钟消失。现在由“RDP 断开回桌面时钟”接管，这个任务保持停用。',
    scheduleText: '启动后 45 秒 / 登录后 10 秒（当前停用）',
    group: 'desktop', icon: 'monitor', tone: 'slate', control: 'readonly', triggerKind: 'logon',
    safety:
      '旧方案且当前停用。不要同时运行多个 keeper，可能把当前 RDP 会话踢掉；请确认新方案不可用后，再由专门的维护流程启用。',
    logPath: '~/.dsh/keeper.out.log',
  },

  'DSH-Prune-WslCrashes': {
    displayName: 'WSL 崩溃转储看护',
    description: '清理 WSL 崩溃转储；检测到崩溃循环时自动止血。',
    longDescription:
      '每 10 分钟检查临时目录里的 WSL 崩溃转储，保留最近 2 份。如果 15 分钟内出现 3 次以上崩溃循环，会关闭 .wslconfig 的 WSLg（guiApplications）并重启 WSL 止血，同时尽力通过微信通知。',
    scheduleText: '每 10 分钟',
    group: 'maintenance', icon: 'hardDrive', tone: 'indigo', control: 'schedule', triggerKind: 'interval', canRun: true,
    runLabel: '立即检查清理',
    runConfirm:
      '立即执行一次 WSL 崩溃转储看护？正常只清理旧转储；如果检测到崩溃循环，脚本可能关闭 WSLg 并重启 WSL。',
    offConfirm: '停用后不再每 10 分钟清理 WSL 崩溃转储和检测崩溃循环；已经存在的转储不会被删除。',
    safety: '正常情况下只处理 %TEMP%\\wsl-crashes 下的转储并写日志；仅在崩溃循环时可能重启 WSL。',
    logPath: '~/.dsh/prune-wsl-crashes.log',
  },
  'DSH-PC-Hang-Report': {
    displayName: '电脑异常报告',
    description: '收集最近 12 小时的卡顿 / 异常证据并推送到微信。',
    longDescription:
      '调用 hang-report 收集事件日志、死机转储等信息，生成报告并通过微信桥接推送。原计划是 2026-11-23 13:00 的一次性任务，已执行；现在没有下次计划，可直接点“立即生成报告”。',
    scheduleText: '一次性 · 原定 2026-11-23 13:00',
    group: 'maintenance', icon: 'alertTriangle', tone: 'coral', control: 'schedule', triggerKind: 'oneshot', canRun: true,
    runLabel: '立即生成报告',
    runConfirm:
      '立即生成一次电脑异常报告并发送到微信？收集可能需要几十秒到数分钟，并会在 ~/.dsh/logs 写入报告与日志。',
    offConfirm: '停用后这个一次性任务不会再次被自动触发；它目前也没有下次运行时间。',
    safety: '报告会通过微信桥接推送到你的微信；桥接不可用时只保存在本地或进入待发队列。',
    logPath: '~/.dsh/logs/scheduled-hang-report.log',
  },
  'DSH-Winget-AutoUpdate': {
    displayName: '应用自动更新（winget）',
    description: '每周一 09:30 自动升级已安装应用，与 DSH 更新共用开关。',
    longDescription:
      '每周一 09:30 通过 winget 升级已安装应用并保存日志、通知微信。退出码 1 通常表示个别应用需要手动更新。由“自动更新”工具的总开关管理；该开关同时控制每周 DSH 更新。',
    scheduleText: '每周一 09:30',
    group: 'maintenance', icon: 'refresh', tone: 'sky', control: 'tool', toolId: 'updates', triggerKind: 'weekly',
    logPath: '~/.dsh/logs/winget-update-*.log',
  },
  'DSH-Auto-Update': {
    displayName: 'DSH 自动更新（每周）',
    description: '每周一 10:30 自动更新、编译并重启 DSH。',
    longDescription:
      '每周一 10:30 通过 auto-update-dsh.ps1 -Scheduled -NoConfirm 检查上游 master，自动安装依赖、编译、做新区启动冒烟测试，再重启 Web GUI 并验证 HTTP；失败会回滚到旧版本并通知微信。无需微信确认，本机 CUA 自动批准、子智能体批量选择和 inspector 补丁会按补丁文件重放。与 winget 更新共用“自动更新”工具的总开关。',
    scheduleText: '每周一 10:30',
    group: 'maintenance', icon: 'refresh', tone: 'sky', control: 'tool', toolId: 'updates', triggerKind: 'weekly',
    safety: '更新 DSH 会重启 Web GUI，可能中断当前会话；请用“自动更新”工具的总开关启用或停用，不在定时服务页直接触发。',
    logPath: '~/.dsh/logs/auto-update.log',
  },
  'DSH-Auto-Update-Once': {
    displayName: 'DSH 自动更新（一次性）',
    description: '更新脚本按需重新注册的一次性更新任务。',
    longDescription:
      'auto-update-dsh.ps1 -Schedule 会在 Web GUI 进程树之外注册这个一次性任务并执行更新、重启与验证；最近一次于 2026-12-15 完成。它仍保留只读，避免在页面内误触更新而中断当前会话。',
    scheduleText: '一次性 · 由更新脚本按需重排',
    group: 'maintenance', icon: 'refresh', tone: 'slate', control: 'readonly', triggerKind: 'oneshot',
    safety:
      '直接运行会更新 DSH、可能需要微信确认并重启 Web GUI。请使用更新流程或一次性任务脚本，不要从渡口手动触发。',
    logPath: '~/.dsh/logs/auto-update.log',
  },
  'DSH-Web-GUI-LAN-Switch': {
    displayName: 'DSH LAN 模式切换（旧一次性任务）',
    description: '早期用于把 Web GUI 切到 LAN 模式的一次性任务。',
    longDescription:
      '早期为了在 Web GUI 进程树之外切换 LAN 监听模式而登记的一次性任务，执行后会自行停用；现在切换 LAN 模式有专用流程，这个历史任务保持停用。',
    scheduleText: '一次性 · 2026-11-02 已执行',
    group: 'maintenance', icon: 'globe', tone: 'slate', control: 'readonly', triggerKind: 'oneshot',
    safety: '直接运行可能切换 DSH 的监听模式并影响当前连接；渡口不提供立即运行或重新启用。',
    logPath: '~/.dsh/logs/web-lan.log',
  },

  'Dell-Thermal-Quiet': {
    displayName: 'Dell 散热：Quiet 安静',
    description: '每天 00:00 把 Dell 散热切到 Quiet 安静模式。',
    longDescription:
      '调用 Dell Command Power Manager 的接口，把散热策略设为 Quiet（安静）；每天午夜自动执行，适合夜间降低风扇噪音。',
    scheduleText: '每天 00:00',
    group: 'startup', icon: 'fan', tone: 'mint', control: 'schedule', triggerKind: 'daily', canRun: true,
    runLabel: '立即切到 Quiet',
    runConfirm: '立即把 Dell 散热切到 Quiet 安静模式？当前散热策略会立刻改变。',
    offConfirm: '停用后每天 00:00 不再自动切到 Quiet 安静模式；当前散热策略不会改变。',
    logPath: '~/.dsh/logs/dell-thermal.log',
  },
  'Dell-Thermal-Ultra': {
    displayName: 'Dell 散热：Ultra 性能',
    description: '每天 08:00 把 Dell 散热切到 Ultra 高性能模式。',
    longDescription:
      '调用 Dell Command Power Manager 的接口，把散热策略设为 Ultra（高性能）；每天 08:00 自动执行，为白天的工作负载准备更高散热上限。',
    scheduleText: '每天 08:00',
    group: 'startup', icon: 'fan', tone: 'coral', control: 'schedule', triggerKind: 'daily', canRun: true,
    runLabel: '立即切到 Ultra',
    runConfirm: '立即把 Dell 散热切到 Ultra 高性能模式？当前散热策略会立刻改变，风扇可能更积极。',
    offConfirm: '停用后每天 08:00 不再自动切到 Ultra 高性能模式；当前散热策略不会改变。',
    logPath: '~/.dsh/logs/dell-thermal.log',
  },
  'noUAC.GPUTweakIII': {
    displayName: 'GPU Tweak III（免 UAC 启动）',
    description: '登录时以最高权限启动 ASUS GPU Tweak III。',
    longDescription:
      '为第三方工具登记的计划任务：登录时直接以最高权限启动 ASUS GPU Tweak III，绕过 UAC 弹窗。它只负责启动这个程序，不是程序本身。',
    scheduleText: '登录时',
    group: 'startup', icon: 'monitor', tone: 'sky', control: 'schedule', triggerKind: 'logon', canRun: true,
    runLabel: '立即启动',
    runConfirm: '立即以最高权限启动 GPU Tweak III？若它已经打开，通常只会激活已有窗口。',
    offConfirm: '停用后下次登录不会自动启动 GPU Tweak III，也不会关闭当前正在运行的程序。',
    safety: '第三方显卡工具（ASUS GPU Tweak III），不在渡口代码仓库内。',
  },
  'noUAC.LenovoOrGLance': {
    displayName: 'LenovoOrGLance（免 UAC 启动）',
    description: '登录时以最高权限启动 LenovoOrGLance。',
    longDescription:
      '为第三方工具登记的计划任务：登录时直接以最高权限启动 LenovoOrGLance，绕过 UAC 弹窗。它只负责启动这个程序。',
    scheduleText: '登录时',
    group: 'startup', icon: 'settings', tone: 'slate', control: 'schedule', triggerKind: 'logon', canRun: true,
    runLabel: '立即启动',
    runConfirm: '立即以最高权限启动 LenovoOrGLance？若它已经打开，通常只会激活已有窗口。',
    offConfirm: '停用后下次登录不会自动启动 LenovoOrGLance，也不会关闭当前正在运行的程序。',
    safety: '第三方工具（LenovoOrGLance），不在渡口代码仓库内。',
  },
  'noUAC.ThrottleStop': {
    displayName: 'ThrottleStop（免 UAC 启动）',
    description: '登录时以最高权限启动 ThrottleStop。',
    longDescription:
      '为第三方工具登记的计划任务：登录时直接以最高权限启动 ThrottleStop，绕过 UAC 弹窗。它只负责启动这个程序。',
    scheduleText: '登录时',
    group: 'startup', icon: 'cpu', tone: 'coral', control: 'schedule', triggerKind: 'logon', canRun: true,
    runLabel: '立即启动',
    runConfirm: '立即以最高权限启动 ThrottleStop？若它已经打开，通常只会激活已有窗口。',
    offConfirm: '停用后下次登录不会自动启动 ThrottleStop，也不会关闭当前正在运行的程序。',
    safety: '第三方处理器调校工具（ThrottleStop），不在渡口代码仓库内。',
  },
  PayGuardKeepAlive: {
    displayName: 'PayGuard 守活',
    description: '每分钟尝试拉起 PayGuard 支付安全控件。',
    longDescription:
      '登录后循环运行、每分钟尝试启动 PayGuard.exe，让支付安全控件保持在线。它是为第三方程序登记的守活任务，不包含在渡口代码仓库中。',
    scheduleText: '每天 00:00 起 · 每 1 分钟看护',
    group: 'startup', icon: 'shield', tone: 'sky', control: 'schedule', triggerKind: 'interval', canRun: true,
    runLabel: '立即拉起 PayGuard',
    runConfirm: '立即尝试拉起 PayGuard.exe？若它已经在运行，通常不会重复打开。',
    offConfirm: '停用后不再每分钟拉起 PayGuard；已经运行的 PayGuard 不会被关闭。',
    safety: '第三方支付安全控件（PayGuard），不在渡口代码仓库内。',
  },
});

export const SCHEDULED_ORDER = Object.freeze(Object.keys(SCHEDULED_META));

function hasProcess(procs, predicate) {
  for (const proc of procs || []) {
    if (predicate(String(proc.name || ''), String(proc.cmd || ''))) return true;
  }
  return false;
}

// Some tasks launch detached long-running helpers, so Task Scheduler reports
// "Ready" while the real process is alive. These targeted checks complement
// the task State instead of guessing from it.
export function taskHasLiveProcess(name, procs) {
  switch (name) {
    case 'DSH-Personal-Portal':
      return hasProcess(procs, (n, c) => n === 'node.exe' && /portal[\\/]server\.mjs/i.test(c));
    case 'DSH-Web-GUI':
      return hasProcess(procs, (n, c) => n === 'node.exe' && /apps[\\/]cli[\\/]src[\\/]bin\.ts/i.test(c) && /\bweb\b/i.test(c));
    case 'DSH-Web-LAN-TLS':
      return hasProcess(procs, (n, c) => /lan-tls[\\/]proxy\.mjs/i.test(c));
    case 'DSH-WeChat-Bridge':
      return hasProcess(procs, (n, c) => n === 'node.exe' && /\bbridge\.mjs\b/i.test(c));
    case 'DSH-DeskClock':
      return hasProcess(procs, (n) => /^DeskClockHost\.exe$/i.test(n));
    case 'LockBright':
      return hasProcess(procs, (n, c) => /LockBright[\\/].*run\.py/i.test(c));
    case 'LockBrightWatchdog':
      return hasProcess(procs, (n, c) => /LockBright[\\/].*watchdog\.py/i.test(c));
    case 'DexCast Service':
      return hasProcess(procs, (n, c) => /powershell|pwsh/i.test(n) && /dexcast-service\.ps1/i.test(c));
    case 'DSH-UPS-Watcher':
      return hasProcess(procs, (n, c) => /powershell|pwsh/i.test(n) && /ups-watcher\.ps1/i.test(c));
    case 'DSH-Lingxi':
      return hasProcess(procs, (n, c) => isLingxiProcess({ name: n, cmd: c }));
    case 'DSH-MianSheng-BackgroundWatch':
      return hasProcess(procs, (n, c) => n === 'node.exe' && /background-watch\.mjs/i.test(c));
    case 'DSH-DeskClock-RDPConsole':
      return hasProcess(procs, (n, c) => /powershell|pwsh/i.test(n) && /rdp-console\.ps1["']?\s+-Watch\b/i.test(c));
    case 'DSH-RDP-Keeper':
      return hasProcess(
        procs,
        (n, c) => (/powershell|pwsh/i.test(n) && /run_rdp_keeper\.ps1/i.test(c)) || (n === 'wscript.exe' && /run_rdp_keeper_hidden/i.test(c)),
      );
    case 'noUAC.GPUTweakIII':
      return hasProcess(procs, (n) => n === 'GPU Tweak III.exe');
    case 'noUAC.LenovoOrGLance':
      return hasProcess(procs, (n) => n === 'LenovoOrGLance.exe');
    case 'noUAC.ThrottleStop':
      return hasProcess(procs, (n) => n === 'ThrottleStop.exe');
    case 'PayGuardKeepAlive':
      return hasProcess(procs, (n) => n === 'PayGuard.exe');
    default:
      return false;
  }
}

export function scheduledResultText(name, lastResult, lastRun) {
  if (lastResult === null || lastResult === undefined) return '—';
  const code = Number(lastResult);
  if (!Number.isFinite(code)) return '—';
  if (code === 0) return '成功';
  if (code === 267009) return '运行中';
  if (code === 267011) return '尚未运行';
  if (code === 267014) return '上次被终止';
  if (code === 2147946720) return '常驻运行中';
  if (name === 'DSH-Winget-AutoUpdate' && code === 1) return '有应用未更新';
  if (code === 1) return '失败（退出码 1）';
  return `0x${(code >>> 0).toString(16).toUpperCase()}`;
}

function resultKind(name, lastResult, lastRun) {
  if (lastResult === null || lastResult === undefined) return 'idle';
  const code = Number(lastResult);
  if (code === 0 || code === 267009 || code === 2147946720) return 'ok';
  if (code === 267011 || code === 267014) return 'idle';
  return 'warn';
}

export function normalizeScheduledTask(row, procs = []) {
  const meta = SCHEDULED_META[row.name] || {
    displayName: row.name,
    description: '',
    longDescription: '',
    scheduleText: '',
    group: 'maintenance',
    icon: 'clock',
    tone: 'slate',
    control: 'readonly',
    triggerKind: 'manual',
  };
  const registered = Boolean(row.registered);
  const enabled = Boolean(row.enabled);
  const rawState = registered ? String(row.state || 'Unknown') : 'Missing';
  const processActive = registered ? taskHasLiveProcess(row.name, procs) : false;
  const taskRunning = registered && rawState === 'Running';
  const active = taskRunning || processActive;
  const stateLabels = { Running: '运行中', Ready: '就绪', Disabled: '已停用', Queued: '排队中', Unknown: '未知', Missing: '未注册' };
  const stateLabel = !registered ? '未注册' : !enabled ? '已停用' : stateLabels[rawState] || rawState;

  let statusKind;
  let statusLabel;
  let statusTone;
  if (!registered) {
    statusKind = 'missing';
    statusLabel = '未找到任务';
    statusTone = 'warn';
  } else if (!enabled && processActive) {
    statusKind = 'off-running';
    statusLabel = '计划已停用 · 进程仍在运行';
    statusTone = 'warn';
  } else if (!enabled) {
    statusKind = 'off';
    statusLabel = '已停用';
    statusTone = 'idle';
  } else if (active) {
    statusKind = 'running';
    statusLabel = taskRunning ? '运行中' : '运行中（后台进程）';
    statusTone = 'ok';
  } else if (row.nextRun) {
    statusKind = 'scheduled';
    statusLabel = '等待计划';
    statusTone = 'info';
  } else if (meta.triggerKind === 'manual') {
    statusKind = 'manual';
    statusLabel = '仅登记 · 无触发器';
    statusTone = 'idle';
  } else if (meta.triggerKind === 'oneshot') {
    statusKind = 'expired';
    statusLabel = row.lastRun ? '已执行（一次性）' : '已过期（一次性）';
    statusTone = 'idle';
  } else {
    statusKind = 'scheduled';
    statusLabel = '已启用';
    statusTone = 'info';
  }

  const lastResult = row.lastResult ?? null;
  return {
    name: row.name,
    displayName: meta.displayName,
    description: meta.description,
    longDescription: meta.longDescription,
    scheduleText: meta.scheduleText,
    group: meta.group,
    groupLabel: SCHEDULED_GROUPS[meta.group]?.label || meta.group,
    icon: meta.icon,
    tone: meta.tone,
    control: meta.control,
    toolId: meta.toolId || null,
    serviceId: meta.serviceId || null,
    triggerKind: meta.triggerKind || 'manual',
    canRun: Boolean(meta.canRun),
    canRunNow: Boolean(meta.canRun && registered && enabled && !active),
    canToggle: meta.control === 'schedule',
    runLabel: meta.runLabel || '立即运行',
    runConfirm: meta.runConfirm || '',
    offConfirm: meta.offConfirm || '',
    safety: meta.safety || '',
    note: meta.note || '',
    logPath: meta.logPath || '',
    registered,
    enabled,
    state: rawState,
    stateLabel,
    lastRun: row.lastRun || null,
    nextRun: enabled ? row.nextRun || null : null,
    lastResult,
    lastResultText: registered ? scheduledResultText(row.name, lastResult, row.lastRun) : '—',
    lastResultKind: registered ? resultKind(row.name, lastResult, row.lastRun) : 'idle',
    active,
    processActive,
    statusKind,
    statusLabel,
    statusTone,
  };
}
