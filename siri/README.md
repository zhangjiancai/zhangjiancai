# Siri 2.0

> 说一声 **Siri**，一点光从屏幕边缘醒来。安静时自己收起，不占桌面，也不挡你正在做的事。

Siri 是一套 Windows 桌面语音助手：本地语音唤醒词 **Siri**、更慢更从容的诞生/飞行/展开动效、空闲自动隐藏，以及可插拔的技能框架。问答连本机 DeepSeek Harness（DSH），电脑操作走本地意图路由，毫秒级响应。

> 本文中的 Siri 是本机个人项目使用的名字，与 Apple 无关，也不对外分发。

![Siri 心语幕效果图](docs/proofs/07-conversation.png)

## 2.0 有什么不同

| 能力 | 说明 |
| --- | --- |
| **语音唤醒词「Siri」** | 应用隐藏在屏幕边缘、灵珠不可见时仍持续本地监听。说出「Siri」会以三音轻铃唤醒心语幕；可以只说「Siri」等它开始聆听，也可以一口气说「Siri，打开记事本」「Siri，中国的首都是哪里？」直接执行。 |
| **空闲自动隐藏** | 回答与朗读结束、没有新操作约 **12 秒**后，心语幕自己收拢；再过约 **45 秒**，光珠渐隐（1.8 秒慢淡出）并从鼠标命中中完全退出。此时灵珠动画停止渲染，只剩唤醒监听。再次喊 Siri、按热键、点托盘或从开始菜单启动都能唤回。 |
| **动画整体放慢** | 起飞从 1.75s → **3.4s**；灵珠诞生 2.95s → **约 4.2s**；心语幕展开 0.82s → **1.02s**，收拢 0.34s → **0.58s**；回答墨入延后约 40%；灵珠呼吸、自转、状态过渡全部更慢。`prefers-reduced-motion` 仍直接落到终态。 |
| **可扩展架构** | 内核只做编排；窗口 / 大脑 / 语音识别 / 朗读 / 自动化分别是独立服务，有统一容器、健康视图、超时与恢复；新增能力只需添加一个 `*.skill.cjs`。见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。 |
| **高效操作电脑** | 本地技能：打开/关闭应用、打开网站、搜索、锁屏、时间日期、自我介绍/帮助。不经过网络或 DSH，通常几毫秒到几十毫秒；通用知识与复杂问题才交给 DSH。见 [docs/SKILLS.md](docs/SKILLS.md)。 |
| **更稳的记忆与取消** | 正常退出重开仍记得上一场对话；取消/出错/超时的旧 DSH 会话立即作废，迟到回答不会冒出来，也不会把取消的问题补答出来。 |

## 现在就能用

| 入口 / 操作 | 说明 |
| --- | --- |
| 说 **「Siri」** | 语音唤醒；听到轻铃后直接说命令或问题 |
| 开始菜单 / 桌面 → **Siri** | 完整启动仪式：从开始按钮附近星火诞生 → 3.4s 缓出弧线飞到屏幕右上角 → 落定涟漪 |
| 运行中再从开始菜单点一次 | 单实例：不打开第二个窗口，重新播放完整浮现动画，不丢当前对话 |
| 托盘光珠（左键） | 唤出 / 收拢心语幕；右键菜单含新对话、自动朗读、**语音唤醒「Siri」开关**、**空闲自动隐藏开关**、重新浮现、退出 |
| `Ctrl + Alt + L` / `Ctrl + Alt + Space` | 全局唤出 / 收拢；即使光珠已隐藏也有效 |
| 渡口 DOCK → **Siri** | 启动、唤出、运行状态、登录自启总开关；DOCK 2.0 第 10 件工具 |
| 心语幕 | 打字或点麦克风；`Enter` 发送、`Shift+Enter` 换行、`Esc` 收拢；关闭“自动朗读”只显示文字 |
| 拖拽光珠 | 松手后记住位置；下次启动/唤醒回到该处 |

**一句话示例**

- 「Siri」 → 轻铃，心语幕慢慢展开，直接进入聆听。
- 「Siri，现在几点」 → 本地即答。
- 「Siri，打开记事本」 / 「打开设置」 / 「打开计算器」 / 「打开微信」。
- 「Siri，打开哔哩哔哩」 / 「搜索 明天天气」。
- 「Siri，锁屏」。
- 「Siri，用一句话介绍杭州」 → 交给 DSH；继续问「那里最适合什么时候去？」会沿用上下文。
- 「关闭记事本」→ 仅允许关闭记事本 / 计算器 / 画图 / 任务管理器。

**自动隐藏时长都可以调**：`state.json` 的 `autoHideEnabled` 或托盘开关；细调见下文环境变量 / `src/main/core/config.cjs` 的 `DEFAULT_TIMING`（`panelAutoHideMs` 12000、`orbAutoHideMs` 45000、`orbFadeMs` 1800 等）。

## 听觉与说话

- **本地唤醒与转写**：`src/renderer/services/wake.js` 用 WebAudio 采集 16k PCM，自适应能量 VAD 切出语音段，交给本机 SenseVoiceSmall（INT8 ONNX + Silero VAD）转写，再用纯函数 `matchWakeWord` 匹配句首的 Siri 变体（实测覆盖 `Siri`、`siri`、`sri` 吞音、`he siri`、`Hi, Siri`、`西礼` 等；不会把 `serious` 当成 `seri`）。音频只在内存中流转，**不上传云端**。
- 唤醒识别期间，主动聆听/对话思考/朗读/墨入时自动暂停监听，避免 Siri 被自己的声音触发；朗读结束后恢复。关闭唤醒开关会立即释放麦克风。
- **说**：默认 `zh-CN-XiaoxiaoNeural`（微软 Edge 自然语音，需要联网；只发送最终要朗读的回答）。失败自动回退本机 System.Speech；关闭「自动朗读」则完全不外发。

## 它依然是一颗活着的灵珠

- 深空玻璃珠体、虹彩边缘、六片流动能量丝、星核、微尘与轨道；待机呼吸/自转都调慢了，更接近“活着的光”，而不是一个状态指示器。
- 状态：待机 / 靠近悬停 / 聆听 / 辨认 / 思考 / 说话 / 出错；拖动形变、落定涟漪、声纹振幅驱动灵珠搏动。
- “心语幕”不是普通聊天窗口：不对称的深色半透明薄片、无标题栏无任务栏按钮、只在光珠和面板实际可见处接收鼠标，其余透明区域点击穿透。
- 回答以墨入方式显现，速度比 1.0 更从容。

## 连接 DSH

- 官方 SDK，`profile: sdk-preset` + `patches/siri-chat.patch.yml` 选择 chat 预设并写入 Siri 人设；只有人设与 `web_search` / `web_fetch`，无终端、文件、桌面操作工具。
- `provider: deepseek-account`、`model: deepseek-flash`，共用本机 `~/.dsh` 登录态，不需要额外 API Key；`reasoningEffort: low`、`maxTokens: 2048`。
- DSH 子进程与 Siri 分离，启动时预热；首问如果 DSH 还在加载，会显示“正在唤醒 DSH…”，不会弹错。
- 本地技能未命中的问题才进 DSH，因此「现在几点」「打开设置」等不必等待模型。
- 失败/登录失效/超时均转为温和中文提示；DSH 运行或子进程异常退出时自动退避重连。

## 架构一览

```
Electron 主进程 src/main.cjs（仅组合根）
├─ core/            config · logger · store · service-container · geometry
├─ services/        window.service · brain.service · stt.service · speech.service
├─ automation/      SkillRegistry · IntentRouter · Launcher/System · 用户技能热加载
├─ skills/          identity · time · app · web · system
├─ brain.mjs        DSH SDK stdio 桥（Node 子进程）
└─ voice/           SenseVoice worker / TTS / WAV / 重试回退
Renderer src/renderer/
├─ services/wake.js 本地唤醒引擎（VAD → STT → 匹配）
├─ voice.js         PCM 采集、TTS 播放、振幅分析
├─ orb.js           灵珠 Canvas
└─ app.js           状态机、心语幕、墨入、自动隐藏计时
```

详细职责、状态机、IPC 合约、故障隔离、扩展点与安全边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；写技能见 [docs/SKILLS.md](docs/SKILLS.md)。

### 目录

| 路径 | 内容 |
| --- | --- |
| `src/main.cjs` + `src/main/core` + `src/main/services` | 内核、配置、服务容器、窗口/大脑/STT/TTS 服务 |
| `src/main/automation` + `src/skills` | 意图路由与电脑操作技能；用户技能放在 `%APPDATA%\Siri\skills` |
| `src/renderer` | 心语幕与唤醒前端（含 `API.md`、`DESIGN.md`、`services/wake.js`） |
| `src/brain.mjs` + `patches` | DSH 会话桥与人设补丁 |
| `src/voice` | 本机语音识别、自然语音合成、离线回退 |
| `tests/` | 技能、唤醒、大脑、语音、端到端与记忆测试 |
| `docs/` | 架构、技能开发、验收截图与证据 |
| `scripts/` | 打包、安装/卸载、图标生成 |

## 构建与安装

前置（本机已满足）：Windows 10/11 x64、Node.js 24、本机 DSH 源码与 `~/.dsh` 登录态、`~/.dsh/speech-to-text/sensevoice` 已缓存模型。

```powershell
cd D:\zjc20\Documents\computer\siri
npm install
node node_modules\electron\install.js       # 仅当 Electron 运行时未落盘
npm run package                             # → dist\Siri-win32-x64\Siri.exe
pwsh -File scripts\install.ps1              # 开始菜单 + 桌面「Siri」快捷方式；注册 DSH-Siri（默认停用）
pwsh -File scripts\install.ps1 -EnableTask -StartNow   # 可选：启用登录静默自启并立即启动
```

- 登录自启：`DSH-Siri` 登录后 8 秒以 `Siri.exe --autostart` 静默停靠（透明度 0，无起飞动画），但语音唤醒持续工作；说 Siri 或按热键/托盘/DOCK 唤出。
- 卸载：`pwsh -File scripts\uninstall.ps1`（保留设置）；`-Purge` 同时清理 `%APPDATA%\Siri`。
- 开发调试：`npm start`；路径可用 `SIRI_STATE_DIR`、`SIRI_WORKSPACE`、`SIRI_DSH_REPO`、`SIRI_NODE` 覆盖。
- 测试用时长覆盖：`SIRI_FLIGHT_MS`、`SIRI_FLIGHT_DELAY_MS`、`SIRI_RELAUNCH_BIRTH_MS`、`SIRI_RELAUNCH_FLIGHT_MS`、`SIRI_AUTO_HIDE_PANEL_MS`、`SIRI_AUTO_HIDE_ORB_MS`、`SIRI_ORB_FADE_MS`、`SIRI_WAKE_ENABLED`、`SIRI_AUTO_HIDE_ENABLED`、`SIRI_SKILL_DRY_RUN` 等。
- 日志：`%APPDATA%\Siri\logs\`（`main.log`、`brain.log`、`stt.log`、`renderer.log`、`skills.log`）；状态：`%APPDATA%\Siri\state.json`。

### 渡口 DOCK（2.0.0）

渡口 DOCK 第 10 件工具 **Siri**（`id: siri`）：工具卡主按钮「启动 Siri / 唤出 Siri」调用 `siri.launch`（打包版优先，已运行时再次启动触发单实例重新浮现）；总开关 `power.set {target:"siri"}` 开 = 启用 `DSH-Siri` 并经任务静默启动，关 = 停用登录自启并只结束 Siri 自己的进程树；服务页第 10 卡与定时服务 `DSH-Siri` 同步显示。详见 `D:\zjc20\Documents\deepseek\portal\README.md` 第 18 章。

## 排障

| 现象 | 看这里 |
| --- | --- |
| 喊 Siri 没反应 | 托盘右键确认「语音唤醒『Siri』」已勾选；Windows 麦克风隐私允许桌面应用；看 `logs\main.log` 是否出现 `wake detected`、`logs\stt.log` 是否 ready。唤醒依赖本地 SenseVoice，首次加载约 3–5 秒。 |
| 刚启动就喊 Siri 没反应 | 正常启动的前约 4 秒在播放起飞动画，期间暂停唤醒；`--autostart` 静默启动没有这个问题。等轻铃或落定后再喊。 |
| 光珠消失了 | 这是空闲自动隐藏（默认面板 12s 后收拢、光珠再过 45s 消失）。喊 Siri、按 `Ctrl+Alt+L`、点托盘即可；不想要可在托盘取消「空闲自动隐藏」。 |
| 回答时界面突然收拢 | 自动收拢只在 idle 时发生；若在朗读结束 12 秒内没有操作会收起。打字/点击会重置计时。 |
| 说“打开记事本”没出现窗口 | 查看 `logs\skills.log`；启动器经 `explorer.exe shell:AppsFolder` 打开，窗口应可见；如 StartApps 缓存未好，应用名可能提示“还在读取开始菜单”。 |
| DSH 一直“正在唤醒” / 回答报登录失效 | 看 `logs\brain.log`；确认 DSH Web GUI 与账号登录可用；可点新对话或重启 Siri。冷启动 DSH 通常 10–25 秒。 |
| 语音有文字但没声音 | 自动朗读是否被静音；Edge TTS 失败会自动回退本机语音（`main.log` 的 `synthesized` 记录 engine/fallback）；系统输出设备是否可用。 |
| 光珠挡鼠标 / 点不到 | 命中区仅光珠 98px 半径与展开后的心语幕；异常时按热键收起或托盘退出重启。 |
| DOCK 卡片或服务页仍是旧状态 | 重启 `DSH-Personal-Portal` 任务；确认运行的是 2.0.0 且 `DSH-Siri` 已由新的 `scripts\install.ps1` 注册。 |

## 验证与截图

| 验证 | 结果 |
| --- | --- |
| 技能/自动化 `tests/skills/*.test.mjs` | **60/60 通过**（含 dryRun 真实默认 launcher、超时、坏技能、用户热加载、安全过滤） |
| 唤醒匹配 `tests/wake/wake-match.test.mjs` | **4/4 通过**（实测 SenseVoice 转写 7 例 + 误触负例） |
| 真机语音唤醒 `tests/e2e/wake.mjs` | **ok**：隐藏启动 → 假麦克风「Siri，中国的首都是哪里？」→ 本地转写 `sri中国的首都是哪里？` → 唤醒 → DSH「中国的首都是北京。」，0 页面异常 |
| 真机自动隐藏 `tests/e2e/autohide.mjs` | **ok**（测试时长 2.8s/3.8s）：面板 3368ms 自动收拢回 240×240；光珠再 3436ms 后渐隐；调唤醒后重新展开并进入聆听 |
| 全链路 `tests/e2e/full.mjs` | **ok**，77.67s，0 页面/控制台错误：慢起飞、展开、时间即答、DSH 首问 6.2s、朗读（speaking）、续问 1.16s、主动语音、收起、relaunch 保留历史 |
| 记忆 `tests/e2e/memory.mjs` | **ok**：relaunch 保留 2 条 turns 并答出杭州；完全退出冷重启后恢复同一 `sessionId`，仍答出杭州 |
| 真机电脑操作 `tests/e2e/skills-live.mjs` | **ok**：时间即答 311ms；打开记事本 156ms 并出现可见 Notepad 窗口；关闭记事本 809ms 且进程确认退出 |
| 打包版 `tests/e2e/packaged.mjs` | **ok**：`Siri.exe` 2.0.0 直接启动；DSH 回答上海简介、自动朗读 speaking、假麦克风语音答北京；0 页面错误 |
| DSH 大脑 / 语音 / 渲染回归 | 大脑冒烟 18/18 + 控制 10/10；语音 34/34；渲染 Mock 回归 v1 基线 57/57；Siri 2.0 更名/慢动效后用同一 renderer 重新生成全部设计 proof（0 页面错误），并由 Electron 真机 E2E 重新验收 |
| 渡口 DOCK | **29/29** 测试；生产重启到 **2.0.0**；`siri.launch` 启动（flight landed=1）→ 再次唤出（flight 2）→ 总开关 OFF（Siri 进程 5→0、worker=0、任务 Disabled）→ ON（`DSH-Siri` Enabled、静默 autostart、随后可召回）全部实测通过 |

真机/设计截图与原始结果都在 [docs/proofs/](docs/proofs/README.md)：重点看 `wake-02-wake-answer.png`、`autohide-03-woken-listening.png`、`real-09-speaking.png`、`dock-siri-running.png`。DOCK 线上详细验收记录在 `D:\zjc20\Documents\deepseek\portal\README.md` 第 18 章。

## 备份

源代码、图标、测试与文档归档在公开仓库 `https://github.com/zhangjiancai/zhangjiancai` 的 `siri/`（DOCK 代码在 `dock-portal/`）。`dist/`、`node_modules/`、日志、`%APPDATA%\Siri` 运行态与 DSH 会话不入库。
