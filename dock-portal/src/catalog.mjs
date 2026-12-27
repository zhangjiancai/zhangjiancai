export const CATEGORIES = Object.freeze([
  { id: 'work', name: '工作台' },
  { id: 'desktop', name: '桌面' },
  { id: 'health', name: '健康' },
  { id: 'lab', name: '实验室' },
  { id: 'connect', name: '连接' },
  { id: 'system', name: '系统' },
]);

export const TOOLS = Object.freeze([
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    en: 'DSH WEB GUI',
    collection: 'AI 工作台',
    category: 'work',
    icon: 'sparkles',
    tone: 'amber',
    description: '你的 AI 对话与自动化中枢，写代码、查资料、遥控整台电脑都从这里开始。',
    longDescription:
      'DeepSeek Harness 是这台电脑上真正的“总控台”：不仅能聊天，还能读写文件、运行脚本、调用工具和技能，甚至连接微信与你远程协作。',
    capabilities: [
      '与 DeepSeek 对话、写代码、处理文档和查资料',
      '通过插件、技能和工具执行本机自动化任务',
      '在 HTTPS 安全入口下使用语音输入，手机也能接入',
    ],
    tags: ['AI 对话', '自动化', '语音输入'],
    note: 'Web 服务每次重启都会轮换登录令牌；这里的入口会自动读取最新地址与令牌，无需手抄。',
  },
  {
    id: 'clock',
    name: '桌面时钟',
    en: 'DESKCLOCK',
    collection: '桌面壁纸',
    category: 'desktop',
    icon: 'clock',
    tone: 'coral',
    description: '把桌面变成一块纯黑背景的秒级时钟，带防烧屏、环境联动与手机遥控。',
    longDescription:
      'DeskClock 不是普通窗口，而是挂进壁纸层的桌面时钟：纯黑底、每秒跳动，颜色与亮度随时间变化，还能根据键盘活动和房间传感器判断你是否睡着。',
    capabilities: [
      '原生壁纸模式，低占用常驻桌面；桌面图标仍可用',
      '自动亮度时间表、临时亮度覆盖与睡眠联动',
      '独立设置页与手机遥控页，可调颜色、字体和防烧屏',
    ],
    tags: ['桌面壁纸', '智能亮度', '米家联动'],
    note: '导航站的“临时亮度”默认持续 2 小时，到时自动回到时间表。更多外观与米家选项请打开完整设置。',
  },
  {
    id: 'sleep',
    name: '眠声',
    en: 'MIANSHENG',
    collection: '睡眠日记',
    category: 'health',
    icon: 'moon',
    tone: 'indigo',
    description: '到点后台守夜、起床自动结束；听鼾声与异响，手表看睡眠分期，报告可发到微信。',
    longDescription:
      '眠声 1.3 是一款界面极简、本地优先的睡眠声音日记。Windows 本机后台到睡眠窗口自动守夜、到起床时间自动结束并生成报告，不依赖页面打开或前台；可选个人声音小模型在本机训练，默认不保存整夜录音，报告写清事件口径、可信度因子与限制。',
    capabilities: [
      '报告是否疑似打鼾、是否频繁异响，以及对应时段',
      '到睡眠窗口后台自动守夜，起床自动结束；无需保持页面打开或前台',
      '可选本地小模型；结合 Mi Fitness 手表分期、米家卧室环境',
      '报告自动回页面并生成状态图与总结；每天 09:00 把手表与声音合并成一份完整报告',
    ],
    tags: ['睡眠日记', '后台守夜', '个人小模型', '手表融合', '微信报告'],
    note: '后台自动守夜默认开启（当前 01:00–08:30，最多晚 30 分钟补启），由“定时服务 → 眠声后台守夜”与本机独立守护进程执行，页面可关闭或锁屏；用电脑默认麦克风，电脑需已登录且本机眠声服务运行。报告与片段会在页面下次打开时自动导入；手动在页面开始守夜时后台会避让。早间报告每天 09:00 等待手表睡眠同步，把后台声音报告与手表/环境合并成一份完整报告只推一次；没有声音报告时才退回手表简报并明确标注不含打鼾/异响。微信主动发送需近期有用户消息刷新上下文，失败会转入桥接待发队列。手机原生后台录音与音箱麦克风接入仍未做。',
  },
  {
    id: 'spectrum',
    name: '实时频谱仪',
    en: 'FFT SPECTRUM',
    collection: '声音实验室',
    category: 'lab',
    icon: 'waveform',
    tone: 'mint',
    description: '打开麦克风就能看见“现在有哪些频率在响”，频谱、瀑布图和稳定峰值一目了然。',
    longDescription:
      '一个零依赖的浏览器频谱分析工具：自带 FFT、五种窗函数、峰值跟踪、音名换算与导出功能，也能分析电脑正在播放的系统音频。',
    capabilities: [
      '实时频谱曲线、瀑布图与峰值保持',
      '稳定频率识别，并翻译成音名与音分偏差',
      '演示信号、麦克风、系统音频和内置测试音',
    ],
    tags: ['实时 FFT', '测音高', '瀑布图'],
    note: '已直接内嵌在导航站，不需要单独启动服务。麦克风只在 localhost 或 HTTPS 安全上下文中可用；从局域网 HTTP 入口打开时，点卡片上的“用 HTTPS 打开”会自动切换并保持登录。',
  },
  {
    id: 'lockbright',
    name: 'LockBright',
    en: '夜光管家',
    collection: '屏幕照护',
    category: 'desktop',
    icon: 'sun',
    tone: 'sky',
    description: '夜里锁屏后自动测光并调暗屏幕，早上再按时把亮度拉回来。',
    longDescription:
      'LockBright 是一个安静的夜间守夜人：只在“夜间 + 锁屏”或需要确认是否开灯时短暂测光，避免半夜黑屋子里屏幕刺眼，也不会保存摄像头画面。',
    capabilities: [
      '夜间锁屏且房间关灯时自动调暗，开灯或解锁后恢复',
      '每天早晨按设定时间把内置屏亮度拉满',
      '可配置夜间时段、目标亮度、测光确认次数与远程会话策略',
    ],
    tags: ['自动调光', '锁屏感知', '摄像头测光'],
    note: '仅控制笔记本内置屏。这里的设置会写入 LockBright 的原生配置并重启它的守护任务，使其立即生效。',
  },
  {
    id: 'dexcast',
    name: 'DexCast',
    en: '跨屏投送',
    collection: '手机互联',
    category: 'connect',
    icon: 'cast',
    tone: 'teal',
    description: '把 Note20 Ultra 的无线 DeX 投到 Mate X2，画面和触控都通过局域网直达。',
    longDescription:
      '不用 HDMI 假负载，也不用手机直接互连：这台电脑负责接收 Note20 的无线 DeX，再通过局域网把画面转发给 Mate X2 上的 DexCast App，并把点按与滑动反向注入。',
    capabilities: [
      'Mate X2 打开 App，后台服务自动唤醒 Note20 的无线 DeX',
      'H.264 硬件编码直传，在 Mate X2 上全屏观看并触控操作',
      '关闭 App 后约 90 秒自动收起，省电且无需手动清理',
    ],
    tags: ['无线 DeX', '手机互联', '局域网'],
    note: '需要电脑保持已登录、未锁屏且不睡眠，Note20 在线并开启无线调试。守门服务平时处于待命状态，等待手机 App 发起连接。',
  },
  {
    id: 'wechat',
    name: '微信桥接',
    en: 'WECHAT BRIDGE',
    collection: '消息入口',
    category: 'connect',
    icon: 'message',
    tone: 'green',
    description: '在微信里给这台电脑上的 DeepSeek Harness 发消息，也能把文件发回微信。',
    longDescription:
      '微信桥接把微信变成 DSH 的移动入口：普通文字直接作为提示词，斜杠命令在本地处理，图片和文件会下载到本机交给 AI，生成的图片与文件也能作为附件发回。',
    capabilities: [
      '纯文字即提示词，支持 /help、/new、/ws、/send 等本地指令',
      '接收图片与文件并交给 DSH 处理，媒体也可反向发送到微信',
      '由计划任务与 30 分钟空闲回收共同看护，常驻后台',
    ],
    tags: ['微信消息', '远程对话', '文件互传'],
    note: '导航站只读取桥接的运行状态，不提供重启或停止按钮，避免打断正在进行中的微信会话。修改桥接代码后请按原方式重启并验证。',
  },
  {
    id: 'ups',
    name: 'UPS 守护',
    en: 'UPS WATCHER',
    collection: '断电守护',
    category: 'system',
    icon: 'battery',
    tone: 'mint',
    description: 'UPS 接管供电时，把停电、来电和电量低通知发到米家。',
    longDescription:
      'UPS 守护由这台笔记本上的 HID 监听和米家事件桥组成：读取 Windows 识别到的 UPS 电池状态，在停电、来电或电量低于阈值时，让小米中枢网关产生虚拟事件，由已经配置好的米家 App 自动化通知手机。',
    capabilities: [
      '不依赖 NAS 或 Home Assistant，直接读取 Windows 识别到的 UPS HID 电池',
      '停电、来电、低电量三类事件经中枢网关虚拟事件送到米家 App',
      '可在此查看守护与 UPS 状态、重新启停，并调整低电量通知阈值',
    ],
    tags: ['UPS', '停电通知', '米家事件'],
    note: '总开关管理 DSH-UPS-Watcher 的登录自启、5 分钟看门狗和监听进程。保存新的低电量阈值时，若守护正在运行会自动重启它。接口、事件名和命令行控制方法见 README 的「UPS 守护」一节。',
  },
  {
    id: 'updates',
    name: '自动更新',
    en: 'MAINTENANCE',
    collection: '系统维护',
    category: 'system',
    icon: 'refresh',
    tone: 'slate',
    description: '每周一自动升级 winget 应用并更新 DSH，共用一个总开关。',
    longDescription:
      '这台电脑把例行维护交给同一组每周计划：周一早上先由 winget 升级应用，再错峰更新 DSH 的源码、依赖和构建，做冒烟测试后自动重启 Web GUI。DSH 更新无需守着微信确认，失败会回滚；本机的 CUA 无人值守批准、子智能体批量选择与 inspector 修复会随更新重放。',
    capabilities: [
      '每周一 09:30 自动检查并升级 winget 应用',
      '每周一 10:30 自动更新 DSH，编译、冒烟测试、重启并做 HTTP 验证',
      '同一个开关管理两项更新；服务页与定时服务页都能看到上次结果和下次运行时间',
    ],
    tags: ['winget', 'DSH', '周期任务', '维护日志'],
    note: '关闭总开关会同时停用软件与 DSH 的每周任务，不会回滚版本。winget 上次退出码为 1 通常表示个别应用需要手动更新；DSH 更新失败时保持或回滚到旧版并通知微信。日志分别在 ~/.dsh/logs/winget-update-*.log 与 ~/.dsh/logs/auto-update.log。',
  },
  {
    id: 'lingxi',
    name: '灵犀',
    en: 'LINGXI',
    collection: '桌面灵伴',
    category: 'desktop',
    icon: 'lingxi',
    tone: 'indigo',
    description: '住在屏幕边缘的一点灵光：点开就浮现，连上 DSH 用文字或语音陪你想事情。',
    longDescription:
      '灵犀 LINGXI 是一款安静的桌面灵伴。它收成一枚悬在屏幕边缘的光珠，不去抢窗口；需要时从开始菜单方向重新浮现，展开「心语幕」与你对话。背后通过 DSH 会话大脑获得回答，语音在本机用 SenseVoice 识别成文字，再用自然中文语音读给你听。',
    capabilities: [
      '常驻屏幕边缘，点击或再次唤出时从开始菜单方向重新浮现',
      '连上 DeepSeek Harness 回答问题，支持文字与语音两种方式',
      '本机 SenseVoice 识别中文，配合自然语音朗读回答',
    ],
    tags: ['桌面灵伴', 'DSH 对话', '语音与文字'],
    note: '工具卡的“启动灵犀 / 唤出灵犀”会打开桌面灵伴；左下角开关同时管理 DSH-Lingxi 登录自启与进程。灵犀没有额外工具选项；未找到打包版时会回退到开发用的 Electron 实例。',
  },
]);

export const TOOL_IDS = Object.freeze(TOOLS.map((tool) => tool.id));

export function getTool(id) {
  return TOOLS.find((tool) => tool.id === id) || null;
}
