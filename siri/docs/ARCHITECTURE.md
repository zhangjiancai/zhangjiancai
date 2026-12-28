# Siri 2.6 架构

> 目标：**可扩展**（加能力不改内核）、**稳定**（每个外部依赖都可失败、可恢复）、**高效**（2.3 起默认用专用本地声学关键词检测 KWS 唤醒，旧 ASR 仅兜底；本地确定性操作毫秒级快速通道；通用问答与未命中的电脑操作交给 DSH 桌面智能体真正执行），以及**可调的从容节奏**（2.2 起动画速率四档可选、持久化、默认“很慢”）。

## 1. 总览

```
┌──────────────────────────── Electron 主进程（src/main.cjs 仅做编排） ───────────────────────────┐
│                                                                                               │
│  IPC Router (siri:call)                                                                       │
│       │                                                                                       │
│       ├─ WindowService ── 透明窗 / 命中图 / 点击穿透 / 起飞 / 展开收拢 / 渐隐 / 拖拽         │
│       ├─ AutomationService ── SkillRegistry + IntentRouter + 技能插件（src/skills/*.skill.cjs）│
│       ├─ BrainService ── DSH SDK 子进程 ──▶ sdk-preset（siri 桌面智能体：pwsh/文件/联网）     │
│       ├─ SttService ── SenseVoice ONNX 子进程（stdio JSON）
│       ├─ KwsService ── 独立 Node 子进程 ──▶ sherpa-onnx KeywordSpotter（默认唤醒，16k PCM）                                   │
│       └─ SpeechService ── Edge 自然语音 → 本机 System.Speech 回退                             │
│                                                                                               │
└───────────────▲───────────────────────────────────────────────────── stdio JSON ─────────────┘
                │ contextBridge `window.siri`（白名单 API）
┌───────────────┴──────────────────────── Renderer（沙箱页面，无 Node） ───────────────────────┐
│  经典脚本：services/wake-kws.js（默认 KWS）→ services/wake.js（旧 ASR 兜底）→ voice.js → mock.js → orb.js → app.js                           │
│  · AcousticWakeDetector（默认，services/wake-kws.js）：持续麦克风 16k PCM → 串行 wakeFeed → KWS 命中 → wakeDetected
│  · WakeWordDetector（旧 ASR 兜底）：VAD → SttService 转写 → 文本近音匹配；仅 KWS 不可用 / 强制 legacy 时使用   │
│  · OrbEngine：活光灵珠 Canvas（状态、呼吸、诞生、视线、声纹、慢节奏）                         │
│  · VoiceIO：提示音结束再采集 PCM16 + TTS 播放 + Analyser 振幅                                │
│  · app.js：状态机、心语幕 DOM、墨入、自动隐藏计时器、键盘/可访问性                           │
└───────────────────────────────────────────────────────────────────────────────────────────────┘
```

2.4 在语音与界面之上加了一层 **可扩展设置中心**（`src/renderer/services/settings-ui.js` + `src/main/core/settings.cjs`）：首批分区为「语音唤醒自动校准」与「朗读驱动」，状态分别落在 `state.json.kwsProfile` / `kwsProfileHistory` 与 `state.json.tts`，后续新增设置可按同一套分区/校验/持久化/IPC 模式扩展。

所有“会坏的外部东西”（DSH、STT、KWS、TTS、技能）都在独立的服务对象 / 子进程中，内核只通过事件和窄接口与它们交互。2.3 的 KWS 与 SenseVoice 分属**两个独立进程**：既避免本机 `sherpa-onnx-node` 同进程创建两类识别器时的 `0xC0000409` 原生崩溃，也让空闲唤醒只常驻约 5.5MB 的 KWS 小模型。

> Renderer 的 2.3 KWS 接线已完成：`services/wake-kws.js` / `AcousticWakeDetector`（`window.SiriWakeKws`）默认启用，失败自动回退 `services/wake.js` 的旧 `WakeWordDetector`。其余 2.0–2.2 架构（唤醒后的命令识别、本地快速通道、DSH 桌面智能体、自动隐藏、四档动效）不变。

## 2. 目录与职责

| 路径 | 职责 |
| --- | --- |
| `src/main.cjs` | 内核/组合根：加载配置与状态、创建并连接服务、注册 IPC / 托盘 / 热键 / 单实例、生命周期清理 |
| `src/main/core/config.cjs` | 全部默认值、动效与自动隐藏时长、唤醒词变体、环境变量覆盖、默认用户状态 |
| `src/main/core/logger.cjs` | 分文件日志（`main.log` / `brain.log` / `stt.log` / `kws.log` / `renderer.log` / `skills.log`），日志失败不影响业务 |
| `src/main/core/store.cjs` | 原子写入 JSON 状态（会话、偏好、位置） |
| `src/main/core/service-container.cjs` | 带依赖排序的服务注册/启动/停止/健康视图；单个服务启动失败不阻断其它服务 |
| `src/main/core/geometry.cjs` | 纯函数：锚点/边界、展开折叠几何、开始菜单起飞点、起飞弧线、命中测试 |
| `src/main/services/window.service.cjs` | 唯一拥有 BrowserWindow 的模块；起飞慢动画、命中图、拖拽、`hideOrb` 渐隐、`showOrb`、`relaunchFromStart` |
| `src/main/services/brain.service.cjs` | DSH SDK 子进程状态机：启动、预热排队、取消、新会话、看门狗、崩溃退避重启、迟到结果丢弃 |
| `src/main/services/stt.service.cjs` | SenseVoice worker：模型加载等待、单飞请求、超时、退出清理 |
| `src/main/services/kws.service.cjs` | Siri 2.3 `KwsService`：独立 KWS worker 子进程、就绪等待、请求超时、退出与 pending 拒绝、health/info |
| `src/main/services/speech.service.cjs` | 朗读文本清洗/截断、TTS 模块懒加载、在途请求失效 |
| `src/main/automation/` | 技能框架：注册表、意图路由、应用启动器、系统操作、用户技能目录（见 `docs/SKILLS.md`） |
| `src/skills/*.skill.cjs` | 内置技能：`identity`、`time`、`app`、`web`、`system` |
| `src/brain.mjs` | DSH SDK 桥（Node 子进程）：`siri` 桌面智能体预设 + 全权限无审批、续聊恢复、取消/失败后作废旧会话 |
| `src/voice/` | SenseVoice worker、WAV 工具、Edge/System.Speech TTS、重试/回退；独立 README |
| `src/voice/kws-worker.mjs` | 独立 Node 子进程，JSON-lines（`wakeStart` / `wakeFeed`）加载 `sherpa-onnx-node` `KeywordSpotter`；命中即 reset；与 SenseVoice 分进程避免原生崩溃 |
| `src/renderer/services/wake-kws.js` | 2.3 默认 `AcousticWakeDetector`：持续采集 16k PCM → 有界队列 → 严格串行喂 KWS；`wakeStart` reject、连续两次 `wakeFeed` 失败或麦克风断开时 `onError` 触发旧 ASR 回退 |
| `src/renderer/services/wake.js` | 旧 `WakeWordDetector`（VAD + SenseVoice ASR + 文本近音匹配）与 `matchWakeWord`；仅 KWS 不可用 / 强制 legacy 时兜底 |
| `src/renderer/voice.js` / `orb.js` / `app.js` | 主动语音播放/采集、灵珠 Canvas、界面状态机与自动隐藏 |
| `patches/siri-agent.patch.yml` | `sdk-preset` 启动补丁：新增并默认选择 `siri` 桌面智能体预设；Siri 人设 + `pwsh`/文件/搜索/联网/job 工具 |
| `models/kws/` | 离线 KWS 模型与关键词资产：`encoder.onnx`（约 4.6MB）+ `decoder.onnx` + `joiner.onnx`（int8）+ `tokens.txt` + `keywords.txt` + `LICENSE`；Apache-2.0，共约 5.5MB，随应用打包，不需联网下载 |
| `tests/kws/` | `kws-worker.test.mjs` 固定样本测试 + 上游负例夹具 + README：真实 `KwsService → kws-worker → KeywordSpotter` 路径 |
| `src/main/core/settings.cjs` | 2.4 纯函数设置模型：TTS 三模式（auto/edge/local）、14 个已核实 Edge 中文音色、语速 0.70–1.30×/音调 ±20Hz/音量 0.5–1.5×、默认值与严格校验；KWS profile 归一化（阈值 0.05–0.5、base/prefix_sir 变体） |
| `src/main/services/kws.service.cjs`（2.4） | `wakeStart(profile)` 将已保存 profile 交给 worker（配置变化才重建 spotter，2–3s）；`calibrate()` 传两段 PCM 并等待 180s；日志记录 `KWS calibrated` |
| `src/voice/kws-worker.mjs`（2.4） | 在独立进程内新增 `calibrate`：能量 VAD 分段、候选（base 18 发音 × 5 阈值，必要时 prefix_sir 19 发音）按奖励评估、只选 0 误唤醒且命中≥50% 的配置；按 profile 懒重建 KeywordSpotter；音频不写盘 |
| `src/voice/list-sapi-voices.ps1` | ASCII PowerShell 枚举已启用 Windows System.Speech 声音（SpeechService 缓存） |
| `src/renderer/services/settings-ui.js` | 可注册分区的 Siri 设置壳：唤醒状态卡/三步校准向导、TTS 草稿/试听/保存/恢复默认、焦点与 Esc 处理、诊断与测试 recorder hook |
| `src/renderer/services/mic-recorder.js` | 16 kHz PCM16 录音器（getUserMedia + AudioContext + ScriptProcessor；进度/能量、提前 stop、cancel 清理、中文错误映射）+ MockMicRecorder |
| `tests/settings/` | 后端单测：`tts-settings.test.mjs`（8 项）、`kws-calibrate.test.mjs`（5 项：合成 5×Siri+3 句普通句、评分、阈值 0.15、profile 应用、错误 PCM） |
| `tests/e2e/settings.mjs` | 真实 Electron 设置 E2E（24 项）：KWS 暂停/恢复、TTS 草稿/试听/保存/普通朗读、主进程 openSettings 事件、真实校准→profile→新 wakeStart；独立 state/tag |
| `config` | 所有可调参数在 `src/main/core/config.cjs` 与 `%APPDATA%\Siri\state.json`，环境变量可覆盖测试值 |

**日志文件（`%APPDATA%\Siri\logs\`）**

| 日志 | 内容 |
| --- | --- |
| `main.log` | 主进程生命周期、窗口 / 唤醒排队、服务状态与错误摘要 |
| `brain.log` | DSH SDK 子进程桥、Siri 桌面智能体预设就绪、问答 / 工具调用状态 |
| `stt.log` | SenseVoice worker 加载、命令转写耗时与错误 |
| `kws.log` | Siri 2.3 KWS worker 启动、`KWS ready`（engine / model / threshold / keywordsCount / loadMs）、退出、超时与推理错误 |
| `renderer.log` | Renderer 控制台与页面错误（含 KWS 失败后回退旧 ASR 的相关记录） |
| `skills.log` | 本地技能加载、匹配、让渡 DSH 与错误 |

## 3. 启动与生命周期

1. `main.cjs` 处理单实例锁、Chromium 标志、路径解析（`SIRI_STATE_DIR` / `SIRI_WORKSPACE` / `SIRI_DSH_REPO`）。
2. `boot()`：加载配置 → 日志 → `JsonStore` 状态 → 计算 `initialLaunch` / `initialHidden`。
   - 普通启动：`launching=true`，窗口出现在开始菜单上方并播放完整起飞。
   - `--autostart` 或 `--hidden`：`launching=false, hidden=true`，窗口以透明度 0 停靠，等待语音/热键/托盘/Tray 唤出。
   - `--no-launch-animation`：直接在右上角出现（测试/开发用）。
3. 注册 IPC、托盘、热键；创建 `ServiceContainer` 并依次启动 `window → brain → speech → automation → stt → kws`。KWS 启动 / 加载失败不会阻断其它服务；Renderer 会自动回退旧 ASR 唤醒。
4. Renderer `boot()`：读取 `bootstrap`（hidden/timing/config/info）→ 若隐藏则停掉灵珠 rAF → 启动唤醒监听（若启用）→ `rendererReady`。
5. `WindowService.markRendererReady()` 回发最新 `ready`（包含已提前就绪的大脑 / STT / KWS），然后按 `flightDelayMs + flightMs` 播放起飞。

退出：`before-quit/will-quit` → 幂等 `cleanup()`：注销热键、销毁窗口、停止 brain/STT/KWS、清托盘、清理定时器。Brain/STT/KWS 子进程随父进程终止；DOCK 的总开关额外使用进程树终止。

## 4. 服务容器与故障隔离

| 服务 | 启动 | 失败时 | 恢复 |
| --- | --- | --- | --- |
| Window | 创建透明置顶窗、指针轮询 | 日志 + 主界面仍可启动（若窗口创建失败由 Electron 报错） | 单实例重新浮现 / 重启 |
| Brain | 启动 Node 子进程并预热 DSH SDK | `error` 事件 + 错误码；active 会话作废 | 子进程退出后 0.6→8s 指数退避重启；IPC `retryBrain` 手动重启 |
| STT | 启动 SenseVoice worker | 请求 reject 并温和提示 | 下次 `transcribe` 自动重启；队列等待 ready（最长 60s），请求 45s 超时 |
| KWS | 启动独立 Node 子进程加载 `KeywordSpotter`；`KwsService` 等待 ready（默认 30s） | 启动失败 / worker 退出使 `wakeStart`、`wakeFeed` reject；Renderer `onError` 自动回退旧 ASR 唤醒，不弹系统框、不阻断页面与其它服务 | 下次 `wakeStart` / `wakeFeed` 发现无子进程时按需重启；重新启用语音唤醒或重启 Siri 也可恢复；持续失败则保持旧 ASR 兜底 |
| Speech | 懒加载 `tts.mjs` | 抛错 → 心语幕 toast，不阻塞文字回答 | 下次自动重新加载 |
| Automation | 加载内置+用户技能 | 坏技能被跳过并记日志；单技能执行有 8s 超时 | `reload()` 热重载用户技能；无匹配回退 DSH |

**KwsService 关键稳定性规则**

- `KwsService`（`src/main/services/kws.service.cjs`）是独立 Node 子进程 `src/voice/kws-worker.mjs` 的客户端：启动、等待 `ready`（默认 30s）、请求超时、退出清理与 pending 拒绝都由它管理；`health()` 暴露 ready / starting / pending / pid / model / engine / keywordsCount。
- worker 退出时 `ready=false`、`info=null`，所有 pending 与 ready 等待者被拒绝；Renderer 收到错误后自动回退旧 ASR 唤醒。下次 `wakeStart` / `wakeFeed` 发现 `proc` 不存在时会按需重新拉起。
- KWS 故意不与 SenseVoice STT 共享进程：本机 `sherpa-onnx-node` 同进程创建 `OfflineRecognizer` + `KeywordSpotter` 会原生崩溃 `0xC0000409`；分开后空闲唤醒只跑约 5.5MB 的 KWS 小模型，不再空跑 240MB 的 SenseVoice。

**BrainService 关键稳定性规则**

- `ask()` 在未就绪时进入 `pending`；`ready` 后按序发送。
- `activeIds` 集合 + 看门狗（240s）；`final/error/cancelled` 只接受当前 id，取消后的迟到回答不会上屏。
- 取消/出错/超时后主进程清空持久化 `sessionId`；`src/brain.mjs` 内部还会把该 DSH 会话加入 retired 名单，下一条提问自动开新会话，避免把已取消的问题补答出来。
- 正常关闭再打开会按持久化 sessionId `resumeSession()`；若会话被占用，brain 内置 8s 重试与 `session-busy` 降级（新会话，不卡死）。
- 所有用户可见错误映射为温和中文（friendlyBrainError），不弹系统框。

## 5. 语音路径

### 5.1 唤醒（2.3 默认：专用本地声学关键词检测 KWS；旧 ASR + 文本近音匹配仅兜底）

```
麦克风 ── getUserMedia ── AudioContext(16k) ── AudioWorklet(pcm-worklet.js) ── 128ms/帧 PCM16
  └─ Renderer AcousticWakeDetector（默认；services/wake-kws.js）
       持续采集 16k PCM → 串行 bridge.wakeStart() / bridge.wakeFeed({pcm, sampleRate:16000})（单块 ≤4s）
       → 主进程 KwsService → 独立 Node 子进程 src/voice/kws-worker.mjs
       → sherpa-onnx KeywordSpotter（模型 sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20，chunk-8 int8）
       → 16k 声学帧流式模式匹配（不转文字；默认阈值 0.15 [2.3.1 按用户真实声音校准，原 0.20] / score 2.0 / maxActivePaths 4 / CPU 单线程）
       → 命中 {keyword, tokens, timestamps, startTime, audioMs, ms} → worker 立即 reset 唤醒流
       → onWake({keyword, source:'kws'}) → bridge.wakeDetected({command:'', transcript:keyword})
       → 主进程：飞行/relaunch 中先排队（落地 10 秒内补发）；showOrb() + 发送 wake + expandPanel()
       → Renderer：短三音轻铃（约 0.49s）→ 等铃响结束 + 200ms 耳保护
       → VoiceIO 采集命令（约 0.9s 静音收尾，最长 16s）→ 本地 SenseVoice 转写 → 本地快速通道 / DSH
       仅只喊唤醒词；默认 KWS 不解析同一句命令（不再保证“Siri 和命令一口气说完”）
```

- **默认 KWS 原理**：`sherpa-onnx-node` 的 `KeywordSpotter` 直接对 16k PCM 声学帧做流式关键词检测；它不生成文字、不是 OCR，也不先调用 SenseVoice。空闲唤醒只加载约 5.5MB 的 KWS 小模型（encoder 约 4.6MB + decoder / joiner，chunk-8 int8，Apache-2.0，随应用离线打包在 `models/kws/`），不再空跑 240MB 的 SenseVoice。识别到关键词后立刻 `reset` 流，避免同一帧或后续帧重复触发。
- **关键词与阈值**：`models/kws/keywords.txt` 共 18 个发音变体：`siri` 5 个英文 CMU 音素（`S IH1 R IY0`、`S IY1 R IY0`、`S EH1 R IY0`、`S IH1 R IY1`、`S ER1 R IY0`）、`hi_siri` 2、`hey_siri` 2；中文近音 `xili` 4、`sirui` 2、`sili` 2、`xirui` 1（按声母 + 带调韵母音素）。默认 `keywordsThreshold=0.15`（2.3.1 起；原 0.20，按用户真实「Siri」录音校准）、`keywordsScore=2.0`、`maxActivePaths=4`、单线程 CPU。`keywords.txt` 只能有 `<tokens> @label` 行（token 必须在 `tokens.txt` 中；不能有 `#` 注释行，否则原生 KeywordSpotter 可能崩溃）。环境变量 `SIRI_KWS_*` 可覆盖（见 `models/kws/README.md`）。
- **独立进程与协议**：KWS 在 `src/voice/kws-worker.mjs` 中运行——本机 `sherpa-onnx-node` 在同一进程同时创建 `OfflineRecognizer` 与 `KeywordSpotter` 会原生崩溃 `0xC0000409`；分进程后 STT（SenseVoice）与 KWS 互不共享原生实例，也降低空闲占用。`src/main/services/kws.service.cjs`（`KwsService`）管理子进程、启动、`ready` 等待（默认 30s）、请求超时、退出与拒绝等待中的调用；`main.cjs` 启动并注册 `kws` 服务，IPC `wakeStart`（重置 / 新建流）与 `wakeFeed`（16k PCM16 分块，≤4s；非法音频 / 采样率 / 超大块拒绝），`info()` 增加 `kws / kwsModel / kwsState`。JSON-lines 协议：请求 `wakeStart` / `wakeFeed`；响应 `{keyword, tokens, timestamps, startTime, audioMs, ms}` 或 `{type:'error', code, message}`。
- **命中后的流程（新交互）**：KWS 只负责唤醒，不再输出命令文本。命中后主进程仍按 2.1 规则处理飞行 / relaunch 中唤醒的暂存排队；`showOrb()`、发送 `wake` 事件、展开心语幕。Renderer 播约 0.49s 轻铃，等铃响 + 约 200ms 耳保护后开始采集命令，交本地 SenseVoice 转写，再走本地快速通道或 DSH 桌面智能体。标准流程：**“说 Siri → 听到轻音 → 说命令”**；默认路径不等同一口气说「Siri，打开记事本」。**2.3.1 起**：大脑 `warming/thinking`（思考气泡显示、尚未朗读/展示答案）时 KWS 保持 listening/feeding；此时出现裸唤醒，`startListening()` 会先 `cancel` 上一问再进入新聆听（barge-in，`tests/wake/kws-bargein-e2e.mjs` 验证：思考中 feeding、唤醒打断后原问题不再回答）。
- **旧 ASR 兜底（2.0/2.1 旧路径）**：KWS 启动 / 模型加载失败、worker 退出或 IPC 报错时，Renderer 自动回退 `WakeWordDetector`（`services/wake.js`）：自适应能量 VAD 切音 → `bridge.transcribe` → SttService（SenseVoice）转写 → `matchWakeWord` 文本近音匹配（`Siri/siri/sri/西礼/思瑞/希里…` 89 个写法 + 20 个问候前缀，`serious/西里尔/斯里兰卡` 等负向保护）。兜底路径仍保留“同一句带命令”的能力（`Siri，打开记事本` 立即提交，不额外开麦），也保留 2.1 的门限与提示音修复。`window.__siriForceLegacyWake = true` 可强制走旧路径用于测试；回退只改变唤醒方式，不改命令识别 / DSH / 技能链路。
- **已验证范围（固定样本）**：`node --test tests\kws\kws-worker.test.mjs` → 7/7 通过（约 8.5s）：7/7 正例命中正确 label；16 个负例（静音、旧“日本”夹具 2 段、普通中英语音 4 段、上游模型自带 9 段测试语音）在这些固定样本上 0 误触；128ms 分块 RTF≈0.07；worker 冷加载≈2.2s。研究期扫描 0.10–0.20 时正例 7/7、负例 0 误触；0.25 会漏。以上不代表任意口音 / 噪声 / 远场的准确率，不能写成“100% 准确 / 永不误触”。**2.3.1 用户真实声音校准**：录下用户 5 次「Siri」+ 5 句「今天天气怎么样？」共 37.4s，用生产同样的 128ms 分块连续喂入整段：旧阈值 0.20 命中 3/5，新阈值 0.15 命中 4/5（第 5 次 ASR 听成 `Sly.`，仍漏）；16 个固定负例 + 6 段同录音非唤醒片段在 0.15 下 0 误唤醒。校准数据见 `docs/proofs/kws-user-voice-calibration.json`（原始人声不入库）。
- **提示音自拾取防护**：唤醒后的轻铃约 0.49s、音量降低；默认只喊“Siri”（KWS 只输出唤醒）时在轻铃结束 + 200ms 后才开麦，铃音不会被转写进命令。旧版这一环节曾把提示音转成“日本。打开记事本。”的句首杂音。
- **不再丢唤醒**：起飞 / relaunch 动画期间唤醒仍会排队，落地后补发；心语幕收拢但灵珠可见时的语音唤醒也会发 `wake` 并进入聆听。
- **抑制窗口（2.3.1）**：正在录音 / 转写、展示或朗读答案（`revealing` / `speaking` / `speakPending`）、尚未执行的唤醒命令（`pendingWake` / `wakeActionTimer`）期间 `setSuppressed(true)`：停止喂流、清空队列；解除后 KWS 自动调用 `wakeStart` 新建原生流再喂帧，旧 ASR 兜底走自身的短冷却。**大脑 `warming/thinking`（显示思考气泡但尚未发声）期间不再抑制**：KWS 继续喂流，用户此时喊 Siri 会打断并 `cancel` 上一问（`kws-bargein-e2e` 实测：思考中 `wakeFeedCount` +9/1.1s，裸唤醒进入录音、原问题无回答）。TTS 朗读期间 `wakeFeedCount` 冻结（实测 51→51），仅 `framesSeen` 增长；TTS/展示结束后 `wakeStartCount` 递增并恢复喂流，silence 夹具全程无误唤醒。
- 隐藏时唤醒检测继续监听（窗口透明度 0、页面仍可见），灵珠 rAF 停止省电；唤醒后恢复。隐私 / 开关：托盘「语音唤醒『Siri』」可随时关闭，立即释放麦克风并持久化；DOCK 亮灯状态不依赖麦克风。麦克风权限只授予 Siri 自己的页面（主进程 permission handler 白名单）。

- **2.4 个人 profile 与自动校准**：`state.json.kwsProfile` 存 `{threshold, variantSet, updatedAt, rounds, stats}`（默认 0.15 / `base` 18 发音；可选 `prefix_sir` 19 发音）。`main` 每次 `wakeStart` 传入已保存 profile；`kws-worker` 在签名（变体+阈值）变化时重建 spotter 并返回新 `threshold/variantSet/profileUpdatedAt`，测试与真机都核对过 `profileUpdatedAt == updatedAt`。`kwsCalibrate` 在 KWS worker 内同步完成：20ms RMS 帧自适应底噪切段（合并 ≤0.34s 停顿、至少 120ms 语音、100ms 边距）→ 5 个阈值 × base（若命中率 <80% 或没有安全候选，再追加 prefix_sir）→ 每候选按 128ms 分块重置流评估 → 命中段数×2 − 误唤醒×4 − 额外命中×1 的奖励；只保留 0 误唤醒候选；平局按命中多、误唤醒少、额外命中少、阈值靠近当前默认、base 优先生成最佳。命中<50%、普通句误唤醒、无语音都会拒绝并保留旧 profile；每次成功 main 写 state 并 `rounds+1`、追加 history。快速路径实测约 17–32s（取决于机器负载/录音长度），必要时最慢约 40s。原始 PCM 不落盘。**这是奖励评估的本地网格搜索，不是神经网络 RL / 声纹识别。** 2.3.1 的思考中可唤醒（warming/thinking 保持 feeding；TTS/reveal 仍抑制）保持不变，设置打开/校准录音时也暂停喂流。

### 5.1.1 Siri 2.5 个性化唤醒：学你不同情况下的叫法

2.4 的校准只是在固定的 18/19 个发音变体与 5 个阈值里挑一组，并让用户按固定脚本读；它没有学习用户本人的发音。2.5 在 KWS 前面加了一层**本机个性化声学模板判别**：

- **采集**：设置里用 9 张情景卡（normal/soft/far/fast/slow/tired/bright/noisy/walking）让用户在不同真实情况自然叫「Siri」，可反复补录、不要求一次录完；另可录反例（`kind:'negative'`，随便一句普通话或别人的「Siri」）。每句由 Renderer `MicRecorder` 得 16k PCM16 → `bridge.call('kwsLearnSample', {kind, scenario, pcm, sampleRate:16000})` → `KwsService.extractSample` → worker `extractSample`；worker 调 `wake-personal.cjs` 的能量 VAD、13 维 MFCC（c1..c13，逐句 CMVN）得到约 1–5 KB 特征序列，返回 `{encoding:'wake-personal-mfcc13-v1', frames, dims:13, ms, data}`。**原始 PCM 只在内存里用完即丢，不写盘、不上传**；主进程 `wakePersonal.addSample()` 合并进 `state.json.kwsProfile.personal` 并重算统计，设置界面只收到 `publicPersonal` 摘要（无特征 data）。
- **数据模型**：`kwsProfile.personal = {version:1, model:'wake-personal-mfcc13-v1', active, gateThreshold, candidateThreshold:0.10, autoCollect, positives:[…最多24], negatives:[…最多12], stats:{intraMin, intraMedian, negativeMax}, updatedAt}`。每条样本保存 `id/scenario/scenarioLabel/source('scene'|'daily'|'negative')/createdAt/ms/frames/encoding/data`。`normalizePersonal()` 校验 model/版本/frames/dims/base64 长度，未知字段忽略，未知 model 返回 null。正例满 24 条时优先淘汰最旧的 `daily` 样本，再淘汰最旧手录样本；负例只保留最近 12 条。
- **激活与门限**：至少 `MIN_POSITIVES=3` 个正例且覆盖 `MIN_SCENARIOS=2` 种情况；`wake-personal.cjs` 解码所有正例特征，对每条正例计算与其余正例（作为参考模板）的最高子序列 DTW 相似度 `1/(1+平均距离)`，得到 `intraMin / intraMedian`；反例对所有正例的最高相似度得 `negativeMax`。`active=true` 时 `gateThreshold = clamp(min(intraMin-0.09, max(intraMin-0.09, negativeMax+0.04)), 0.56, 0.78)`（反例只抬高门限，且不会超过 `intraMin-0.01`）。`publicPersonal` 输出 active/positives/negatives/coveredCount/scenariosCovered/samples摘要/gateThreshold/candidateThreshold/minPositives/minScenarios/intraMin/intraMedian/negativeMax/autoCollect/updatedAt。该算法是**模板匹配式的发音/说话方式学习，不是神经网络再训练，也不是声纹识别**。
- **运行期门控**：`kws-worker.wakeStart(profile)` 把 `wake-personal.prepareRuntimePersonal(profile.personal)` 缓存为 `runtimePersonal`；`createSpotter` 的 `keywordsThreshold` 在激活时取 `min(profile.threshold, 0.10)`（否则保存的基础阈值如 0.15），签名 `variantSet|effectiveThreshold|p0/p1` 变化才重建 native spotter。worker 维护最近 3 秒 PCM 环形缓冲；`wakeFeed` 每次 KWS 原生命中后先 `reset(stream)`，若 `runtimePersonal` 存在则用环形音频 `featuresFromSamples(samples,{pick:'last'})` 提取归一化 MFCC，和各模板做子序列 DTW，取最高 `score`；`score >= gateThreshold` 才返回 `keyword`，否则 `keyword:''` 并继续尝试该块剩余音频。每帧决策带 `personal:{active,evaluated,accepted,score,bestScenario,bestScenarioLabel,threshold,candidateMs,latencyMs,fallback?,template?}`；若特征提取失败则 `accepted:true,fallback:true`，不丢真实唤醒。`template` 仅在 `accepted && autoCollect` 时附带。`wakeStart` 结果平铺 `threshold/profileThreshold/personalActive/personalSamples/personalGateThreshold/personalCandidateThreshold/personalAutoCollect`；`info()` 也补 `kwsPersonalActive/kwsPersonalSamples/kwsEffectiveThreshold`。
- **日常继续学**：`autoCollect` 默认 true（`setWakePersonalOptions({autoCollect:boolean})` 可改；持久化在 personal 内，空 personal 也保存偏好）。激活后每次被门控接受的唤醒候选会带 `template`；Renderer `wake-kws.js` 把 `result.personal.template` 挂到 onWake evt 的 `personalTemplate`，`app.js dispatchWakeSignal` 放进 `wakeDetected` payload；main `handleWakeDetected` 仅当当前 personal active 且 autoCollect 时暂存 `pendingDailyTemplate`（30 秒过期）。直到用户真的提出下一条 `ask` 请求（`handleAsk` 开头）才 `wakePersonal.addSample(..., {scenario:'daily', source:'daily'})` 写入并重算门限；误唤醒后无人继续、或只叫不用，不会入库，下次唤醒覆盖暂存。`maybeCommitDailySample` 失败只记日志，不影响正常回答。
- **清空 / 旧阈值**：`kwsResetPersonal` 仅移除 `kwsProfile.personal`（保留 threshold/rounds/stats 与 TTS/短语设置），置 `pendingDailyTemplate=null`；`kwsSetPersonalOptions` 不改变样本。旧 `kwsCalibrate` 仍可用并保留 personal，轮次继续累加；旧 2.4 校准界面从可见 UI 移除。
- **验证（合成 TTS 夹具，不代表真实用户准确率）**：`tests/settings/wake-personal.test.mjs` 5 项：合成 SAPI Huihui 三个语速正例 → intraMin 0.722、gate 0.632；Zira/David 说「Siri」最高相似度约 0.53/0.48 < gate；真实 worker 端到端：正例接受且带模板、Zira/David 候选被拒、autoCollect=false 不返回模板、无 personal 恢复基础阈值 0.15 且无门控；门控特征+DTW 延迟实测约 2–12ms/次（首次样本提取冷启动约 2.5s，后续约 12–20ms）。原始特征/录音不入库；夹具位于 `tests/wake/fixtures/personal/*.pcm`（离线合成）。

### 5.1.2 Siri 2.6：The. 事故根因、唤醒恢复、噪声防护与语音历史

真实事故（2026-12-28 23:40–23:56）：用户录了 8 条真实情景样本后，`renderer.log` 在 15:40:53Z 出现 `acoustic wake unavailable, falling back to legacy ASR: 麦克风连接中断了。`。之后 4 次唤醒（main.log `wake detected transcript:"Sri."/"Siri."`，带标点是旧 ASR；KWS 标签只会是 `siri/xirui` 等）都由 legacy ASR 触发；DSH 会话 `session-e038…` 收到 4 条 user 消息全是 `The.`/`The。`，DSH 还被误导去排查音频硬件，而 15:56:51 手动开麦能正确识别 15 字。

- **事故链**：2.5 `AcousticWakeDetector`（`wake-kws.js`）在 `setSuppressed(true)` 时只置 `_holding=true`，不释放自己的 `getUserMedia`/AudioContext；`track.onended` 在 `!closed && this.capture===capture && this.enabled` 时无条件 `_fail('麦克风连接中断了。')`（未看 suppressed）。用户打开设置/开始 `MicRecorder` 录音时，Remote Audio 的第二路 `getUserMedia` 使 KWS 的 track ended → 即使在 suppressed 也触发 `_fail` → `fallbackFromAcousticWake()` 删除 KWS 并安装 legacy WakeWordDetector；旧 `fallbackFromAcousticWake` 没有任何回 KWS 的路径，于是进程余下时间都停在旧 ASR。旧 `wake.js` 的 `setSuppressed(true)` 同样只置标志、不释放采集图，legacy 与 VoiceIO 指令采集同时持麦；短/噪声/残响音频走到 `stt-worker.mjs` 的“Silero 无语音但非近静音 → fallback decode”路径，SenseVoice 输出 `The.`。renderer `finishListening` 见非空 text 就 `submitText()`，于是 `The.` 成为 DSH 的真实 user 消息。
- **唤醒引擎恢复（2.6）**：`wake-kws.js` 与 `wake.js` 的 `setSuppressed(true)` 都真正停止采集图/释放麦克风；unsuppress 时 KWS/legacy 重新创建 capture；KWS 的 track ended / capture error 在 suppressed 或主动关闭状态不触发致命错误。真正未抑制时的临时麦克风错误仍先切 legacy 兜底，但 `app.js` 新增 `WAKE_RECOVERY_DELAYS=[2000,5000,15000]` 有界重试：先停 legacy，再 `buildKwsWakeDetector()` 创建新的 KWS detector 替换，成功后 `wakeRuntime.mode='kws'`、`window.__siriWakeMode='kws'`、清 lastReason、重新套用 config/enabled/suppression；稳定 8s 后清零重试预算（`armKwsStableTimer`）。模型/encoder 缺失等永久错误不进入重试，`SIRI_WAKE_E2E_MODE=fallback` 仍保持 legacy 可测。`window.__siriWakeRecoveryDebug={isTransientWakeError,delaysMs}` 与 `wakeRuntime` 的 `recoveryAttempts/recoveryResult` 供诊断。打开设置时 KWS 麦克风也释放，`MicRecorder` 不再与其抢麦。
- **The. 噪声幻觉防护（2.6）**：`app.js` 纯函数 `isLikelyNoiseTranscript(text, meta)`（挂 `window.__siriNoiseGuard`）规范化（NFKC+小写+去空白/标点/符号）后：空文本、`the`/`a`/`an`/`uh`/`um`/`hmm`/`mm`/`you` 单字、`meta.silence===true`、或 `meta.fallbackUsed && compact.length<=4` 且非中文且不在短英文命令白名单（stop/hide/open/close/quit/play/time/help/yes/no/ok/by…）都视为噪声。`finishListening` 在 `submitText` 前拦截，显示 `NOISE_TRANSCRIPT_NOTE`（“刚才只录到一点杂音，没听清。等轻音结束后再说一遍，好吗？”），不创建用户/助手 turn、不调 DSH。正常中文短命令与合法英文短命令不受影响。旧 DSH 会话里的历史 `The.` 不自动改写，用户可新对话清除上下文。
- **个人门限质量（2.6）**：真实 8 条样本 LOO 最高相似度仅 0.512–0.545，`intraMin=0.512`；2.5 的 `GATE_MIN=.56` 把门限夹到 .56 > intraMin，会拒绝用户自己的叫法。`wake-personal.cjs` 新增 `MIN_INTRA_FOR_ACTIVE=0.60`：仅当正例≥3、覆盖≥2 且 `intraMin≥0.60` 才 `active=true` 并计算 `gateThreshold`（仍 0.56–0.78 夹取并受 `intraMin-0.01` 限制）；否则 `active=false, gateThreshold=null`，`publicPersonal.quality` 为 `'active' | 'inconsistent' | 'insufficient'`（够数量但 intraMin 不够 → inconsistent）。`normalizePersonal` 发现旧 2.5 存了 `active:true` 但 `intraMin<0.60` / gate 高于 intraMin-0.005 / 缺统计时调用 `refreshPersonal` 自动纠正为 inactive（保留样本、KWS 回到基础 .15/18），不删除用户数据。设置 UI 对 inconsistent 显示样本差异提示并引导清空重录；`publicPersonal.minIntra=0.60`。
- **语音历史存储（2.6，用户要求，默认开，仅本机）**：`src/main/core/voice-history.cjs`（纯 CJS）提供 `normalizeVoiceHistorySettings`、`pcmToWav`（44B RIFF/WAVE header，mono PCM16）、`VoiceHistoryStore`。`state.voiceHistory={enabled:true,maxInteractions:200,maxLearning:100}`；目录 `<stateDir>/voice-history/{interactions,learning}`。
  - 交互：`main` 的 `wakeStart` 传 `history` 给 worker；worker 每帧把音频写内存环形缓冲（3s），接受 KWS 唤醒时 `wakeFeed` 返回 `wakeAudio:{pcm16base64,sampleRate:16000,ms,bytes}`（ring 末尾 ≤2.4s，含唤醒词）；main 在 `handleCall('wakeFeed')` 截获到 `pendingWakeCapture` 并从返回给 renderer 的对象中删除 `wakeAudio`（renderer 拿不到原始唤醒音频）。legacy 由 `wake.js` 在 onWake evt 附 `wakeAudioBase64`，renderer `dispatchWakeSignal` 放进 `wakeDetected`；main `handleWakeDetected` 存 `pendingWakeCapture(mode:'legacy')`。`VoiceIO.finishListening` 的 `bridge.call('transcribe', {pcm,sampleRate,language,source:'command'})` 经 main `case 'transcribe'`，成功后 `recordVoiceInteraction(payload,result)`：取 120s 内 pending 唤醒音频（有则 `wake.wav`）与 `command.wav` 落盘，meta 含 `id,kind:'interaction',createdAt,mode,source,transcript,answer:null,answerAt:null,wake?,command,stt{sanitized}`；`publishAnswer` 调 `attachAnswerToVoiceHistory` 补 answer/answerAt。VoiceIO 手动麦克风路径同样 source command（无 wake.wav，mode manual）。legacy detector 自身的 wake 转写不加 source，不会误记。主在转写前失败/无 text 仍保存命令音频（`The.` 等可排查）。`pendingWakeCapture` 在保存后清空；TTL 120s。
  - 学习：`learnWakeSample` 在 feature 提取/写 state 成功后，若 history enabled 调 `saveLearning({sampleKind,scenario,scenarioLabel,pcm,sample,at})` 写 `clip.wav`（原始 16k PCM16）+ meta（sampleKind、scenario/scenarioLabel、frames/dims/encoding/ms、clip ms/bytes）。失败只记日志不影响学习结果。
  - `maxInteractions/maxLearning` 上限超出删最旧目录；`setVoiceHistoryEnabled` 严格 boolean 写 state（关闭只跳过新保存，已有保留）；`clearVoiceHistory` 删除两棵树并重建空目录；`openVoiceHistoryFolder` 用 `shell.openPath`；`getSettings.voiceHistory=info()` 返回 `{enabled,dir,interactions,learning,entries,bytes,maxInteractions,maxLearning}`。`VoiceHistoryStore.info()` 统计目录/字节。托盘新增「打开语音历史文件夹」。
  - Renderer：`settings-ui.js` 新增「语音历史」分区（开关、计数、打开文件夹、二段清空确认、错误回滚、320px 适配）；`mock.js` 对齐。只保存成功唤醒交互与学习录音，**不持续录制空闲环境**；历史仅本机，不入库/DOCK/不自动上传。

### 5.2 主动聆听与朗读

- `VoiceIO`（voice.js）沿用已验证的 AudioWorklet PCM 采集；更灵敏的自适应 VAD：门限约 `max(0.008, 底噪×2.2+0.0015)`、起音约 40–60ms、约 0.9s 静音自动收尾、9s 无语音提示、最长 16s；16k PCM 完整交给 SenseVoice（不固定裁掉开头）。
- TTS 在 `SpeechService` 中合成，返回 `Uint8Array` 给渲染层，用 WebAudio `decodeAudioData` 播放；`AnalyserNode` 驱动灵珠搏动和底部声纹。主进程不直接播放，方便随时打断与功率反馈。
- 朗读失败（网络+本机都失败）只 toast 提示，文字保留。

- **2.4 朗读驱动设置**：`state.json.tts` 默认 `{mode:'auto', edgeVoice:'zh-CN-XiaoxiaoNeural', localVoice:'Microsoft Huihui Desktop', rate:0.93, pitchHz:0, volume:1.0}`。`SpeechService.synthesize(payload,{autoSpeak,ttsSettings})` 把 `mode` 映射到 `tts.mjs`：`auto` 在线 + 失败回退本机；`edge` 在线且 `fallback:false`（失败不朗读、不再降级慧慧）；`local` 直接 `offline:true` 走 System.Speech 选 `localVoice`。音调以 `formatEdgePitch(pitchHz)`（如 `+2Hz`）传 Edge，本机模式忽略；语速 0.70–1.30×；音量不进合成，由 Renderer `VoiceIO.playAudio(bytes,{volume})` 的 GainNode（0.1–2 clamp）作用于普通朗读与试听。`ttsPreview` 用草稿设置合成（`force:true` 绕过 autoSpeak），`setTtsSettings` 严格校验并保存 + emitConfig；`listLocalVoices()` 用 `list-sapi-voices.ps1` 枚举并缓存（本机：David/Zira/Huihui）。旧 state 无 `tts` 时 boot 用 `voiceName` 生成默认；`publicConfig().tts` 同步。Edge 超时/失败在 `edge` 模式直接报错，`auto` 才回退；默认仍 auto。系统默认输出设备/Remote Audio 不由此设置改变。

## 6. 自动隐藏状态机（Renderer 驱动，主进程提供透明度与命中控制）

```
        ┌─────────────── 用户操作 / 唤醒 / 回答 / 朗读 ───────────────┐
        ▼                                                           │
   [可见·展开] ── 空闲 panelAutoHideMs(12s) ──▶ 收起过场(0.58s) ─▶ [可见·光珠]
        ▲                                                           │ 空闲 orbAutoHideMs(45s)
        │ 热键/托盘/再次开始菜单                                     ▼
   [恢复/重生] ◀── 唤醒/热键/托盘 ── [隐藏·透明度0] ◀── 渐隐 orbFadeMs(1.8s)
                                        ▲
                          仍持续监听 “Siri”（默认 KWS；失败回退 ASR；灵珠 rAF 已停）
```

- 计时器只在 `visual === 'idle'`、非启动/收起/等待唤醒命令且 `autoHideEnabled` 时安排；思考/朗读/录音/墨入/错误提示出现会自动取消，转回 idle 时重新计时。
- 键盘输入、点击、拖拽、语音唤醒会重置计时器；主进程 `blur` 仍会立即收拢心语幕（点别的软件即退场），之后按光珠计时自动隐藏。
- 隐藏实现为 `win.setOpacity()` 1→0（32ms 步进、easeInOut）并在开始时立刻释放命中（点击穿透）；窗口保持 `showInactive` 和 `backgroundThrottling:false`，所以语音唤醒/热键可立即唤回。
- 自动隐藏可用托盘开关、`SIRI_AUTO_HIDE_ENABLED=0` 或 `state.json.autoHideEnabled=false` 停用；时长由 `config.timing` 或环境变量调整（`SIRI_AUTO_HIDE_PANEL_MS` / `SIRI_AUTO_HIDE_ORB_MS` / `SIRI_ORB_FADE_MS`）。

## 7. 慢下来的动效语言

| 动效 | v1 | Siri 2.0 |
| --- | --- | --- |
| 开始菜单 → 右上角 | 1.75s 起飞 + 40ms 延迟 | **3.40s 起飞 + 420ms 延迟**，弧线 42px |
| 再次浮现（relaunch） | 0.62s 后重生，1.75s 飞行 | **0.90s 后重生，3.20s 飞行** |
| 灵珠诞生 | 2.95s | **约 4.2s**（BIRTH_TIME_SCALE=1.42），落定涟漪 2.4s |
| 珍珠环境节奏 / 状态过渡 | 1.0x / 时间常数 0.24s | **0.77x / 0.42s**，视线/悬停/拖拽同步放慢 |
| 心语幕展开 / 收拢 | 0.82s / 0.34s | **1.02s / 0.58s**（主进程等 680ms 再缩窗） |
| 心语幕内容错峰入场 | 0.5–0.72s | **0.72–0.9s**，更晚的 thread/dock 延迟 |
| 墨入显现 | 约 0.76–4.3s | **约 1.0–6.2s**，每字间隔与淡入都更长 |
| 状态呼吸点/思考星光 | 0.95–2.8s | **1.5–3.9s** |

动效参数集中在 `config.timing`（起飞/延迟/缩窗/渐隐/自动隐藏/唤醒静音）与 `orb.js` 的 `BIRTH_TIME_SCALE`、`AMBIENT_TEMPO`、CSS 过渡；`prefers-reduced-motion` 仍直接落终态。

### 7.1 动效速率预设（Siri 2.2）

- 预设定义在 `src/main/core/config.cjs` 的 `MOTION_PRESETS`：`normal 标准 1.0×`、`gentle 舒缓 1.4×`、`slow 很慢 1.9×`（`DEFAULT_MOTION_PRESET`）、`slowest 极慢 2.8×`。`buildConfig` 先生成可能带环境变量覆盖的基础时长；boot 读取 `state.motionPreset`（缺省/非法时落 `slow`；`SIRI_MOTION_PRESET` 可临时覆盖本次运行）；`applyMotionPreset(config, key)` 从 `config.baseTiming` 乘以倍率，覆盖 `flightMs / flightDelayMs / relaunchBirthDelayMs / relaunchFlightMs / windowShrinkDelayMs / orbFadeMs`，不会重复叠乘。`panelAutoHideMs`、`orbAutoHideMs` 与唤醒/STT 计时不参与缩放。
- 主进程 `publicConfig()` 下发 `motion: { preset, scale, defaultPreset, presets[] }` 与已缩放的 `timing`；`setMotionPreset` IPC 校验 key、写 `state.json.motionPreset`、重算 `config.timing`（WindowService 持同一 config 引用，下段动画立即用新值）并 `emitConfig()`；托盘“动画速率”单选调用同一函数。已经在飞的动画不会中途改速。
- Renderer `applyMotion` 把倍率应用到：`:root` 预计算的 `--m-*` 时长变量（心语幕展开/收拢的 clip/transform/opacity/内部 stagger、tether、turnIn、blankIn、思考/星光/涟漪等），`OrbEngine.setMotionScale()`（环境/诞生/状态平滑都按 `dt/scale`，默认 1.9× 下诞生约 8s），以及 `buildInk()`（每 token 延迟、淡入时长、尾部停顿与 `revealMs`/`revealTimer` 同步按倍率）。`prefers-reduced-motion` 的短降级不缩放。心语幕底部 `#motion-select` 直接选四档，选择时调用 `setMotionPreset`；MOCK_MODE 只做本地预览。
- 只读诊断 `window.__siriMotionDiag()` 暴露当前 preset/scale、选项值、`dataset.motion`、`orbScale`、已解析的 `--m-*` 值及墨入时长样例，供 E2E/排障；不暴露隐私数据。

### 7.2 Siri 2.5 光珠旋转：相位积分与平滑起步

2.2 的 `applyMotion` 已把倍率传给 CSS 和 `OrbEngine.setMotionScale`，但旧的旋转角公式会把“已运行绝对时间 `t`（环境时间）”直接乘以当前可变转速系数 `p.spin/swirl`（轨道头、星尘、花瓣、声纹丝、射线等）。状态切换时 `p.spin` 指数上升而角度仍按 `t × 系数` 重算，多出 `t × d(系数)/dt` 的角速度尖峰，运行越久越夸张；切速率/倍率时也会突变。2.5 的 `orb.js` 改为：

- 每层自转使用**逐帧累计相位** `phase += angularVelocity × step`（覆盖率 `_updateRotation()` 在 `_frame` 每帧调用），绘制只用累计相位 + 初始种子；绝对时间 `t` 只用于呼吸/闪烁等周期项。旧的 `t×spin` / `t×speed` 旋转项已清除（预览测试有源码静态断言）。
- 转速改变时角速度连续并平滑缓入缓出；运行 10s 与 1000s 后同一状态切换的响应一致。倍率同时缩放**稳态环境转速**与**加速/减速过程**（`setMotionScale` 的 1.0/1.4/1.9/2.8×），运行中切档不跳相位，速度平滑过渡到新稳态；`prefers-reduced-motion` 仍走 2.1 的短降级（环境倍率 ×0.18，不随预设放大）。
- 预览 `.preview/motion-test.mjs` 新增连续帧断言：状态切换首帧角速度/相位连续无尖峰；10s vs 1000s 响应一致；1.4/1.9/2.8× 稳态转速按 1/scale 放慢且 t50/t90 递增、峰值加速度递减；运行中切档相位连续；reduced-motion 保持短降级且与倍率无关。`tests/e2e/motion.mjs` 覆盖四档 UI/持久化/飞行节奏不回归。

## 8. 意图路由与电脑操作（高效）

- 一次提问先进入 `automation.handle(text)`；路由器按 priority 顺序询问每个技能的纯 `match(text)`，命中后执行并返回说话用答案 + 结构化数据。技能共享 `src/skills/lib/text.cjs` 的语音容错规范化：可从前导杂音、重复唤醒词、礼貌填充和标点中提取真正命令（例如“日本。打开记事本。”仍会打开记事本），但“怎么打开…/打开是什么意思”等知识/疑问句不会误执行。
- **本地即答**（不碰网络/DSH）：时间日期、身份/帮助/感谢、打开/关闭白名单应用、打开常用网站/域名、明确的搜索请求、锁屏。典型耗时毫秒级。2.5 起「退下」等固定短语动作在 automation 之前由 `phrases.cjs` 匹配（见 §8.2）。
- **本地只做快速通道，不垄断电脑操作**：对“打开应用”但目标未知/模糊、开始菜单发现失败/超时、启动失败，技能返回 `{handled:false, fallbackToDsh:true, reason}`；main 看到 `handled` 为 false 就交给 `BrainService.ask()`。所以在本地别名表之外的程序（例如“字符映射表”、设备管理器、任意安装路径的程序）也由 DSH 桌面智能体用 `pwsh` 真正打开，不由本地回一句“没找到”。其它技能无匹配同样交给 DSH。
- 技能安全边界：不提供关机/重启/删除/发消息；关闭只允许记事本/计算器/画图/任务管理器；应用发现过滤卸载器/重置/恢复工具；应用/URL 统一经 `explorer.exe` GUI trampoline（detached + stdio ignore + unref，**不传 windowsHide**，否则 libuv 会把目标 GUI 窗口一起隐藏；explorer 是 GUI 子系统不产生控制台），PowerShell/taskkill 继续隐藏；用户技能执行 8s 超时且错误不外泄路径。
- 应用发现：启动时后台预热 `Get-StartApps` 缓存（约 600ms 后，在空闲时运行）；常见内置应用有已验证的静态 AUMID 兜底。找不到/不确定时让渡给 DSH，而不是本地给终点答复。真机“打开微信”可能依本机 StartApps 是否有 `Weixin` 条目而由本地或 DSH 完成。
- 扩展方式见 `docs/SKILLS.md`：把 `*.skill.cjs` 放到 `%APPDATA%\Siri\skills\` 或 `src/skills/`，无需改内核。

## 8.1 Siri 2.4 设置中心（可扩展设置层）

- **入口**：心语幕底栏齿轮 `#btn-settings`（「Siri 设置」）或托盘菜单「Siri 设置…」。托盘调用 `openSettingsFromTray()`：若窗口在起飞中则 `pendingOpenSettings=true`，落地后 `showOrb()` → `expandPanel('settings')` → 发送 `{kind:'openSettings'}`；否则立即。Renderer `openSettings()` 在 veil 内打开设置层并暂停 KWS（`isBusyForWake` 含 `settingsOpen / calibrationActive`），关闭时重算抑制并触发新的 `wakeStart`（新 profile）。Modal 焦点管理：打开记下原焦点、Tab 循环、Esc 只关设置、关闭回齿轮；设置打开时 `orb-stage` inert 且 pointer-events none，避免抢占点击；自动隐藏计时器在设置打开期间不生效。
- **设置壳**：`SettingsUI` 定义可注册分区（`registerSection`/当前 wake + tts），统一负责加载 `getSettings`（首次约 2–3s 枚举本机语音，显示骨架/错误态）、保存草稿、保存/试听状态、Toast/反馈、防重复、清理。新增设置建议：settings.cjs 加默认值与校验 → state/defaultState/boot 归一化 → main IPC + emitConfig → settings-ui registerSection（或独立 JS 分区）→ mock.js 对齐 → 预览/E2E → API.md/DESIGN.md。这样加设置不需要重写壳层或唤醒/语音核心。
- **唤醒分区**：状态卡 + 三步向导见 §5.1；录音器 `MicRecorder` 以 getUserMedia（echoCancellation/noiseSuppression/autoGainControl）+ AudioContext(16000) + ScriptProcessor(4096) 得 PCM16，实时更新进度/能量，支持提前「读完了」/取消/关闭清理；错误映射中文。发送 `kwsCalibrate({positivePcm,negativePcm,sampleRate:16000})`（ArrayBuffer）；分析中禁用重复提交、显示已用秒数。成功显示 `stats`（命中/总段、误唤醒 0、评价分、平均延迟 ms、轮次、阈值/关键词/变体），并刷新状态卡；「完成」只回设置主视图，仍需 Esc/× 关闭设置才恢复 KWS。失败保留旧 profile，显示 worker/main 的中文原因，可重试；迟到结果用 token/epoch 丢弃，若后端已落盘新 profile，app 收到 stale 标记时会 reset KWS 以刷新。
- **朗读分区**：按 `modes/voices` 动态渲染；草稿 state 与已保存 `state.tts` 分离（未保存标记）；切 mode 时音色列表切到 Edge/本机且保留两边选择；`rate/pitchHz/volume` 滑杆显示数值；local 时禁用音调并给说明。试听调用 `ttsPreview({settings:draft,text})` → `voice.playAudio(res.audio,{volume:draft.volume})`；失败显示中文提示（保留 tts.mjs 细节可选）；试听不影响 autoSpeak 或保存状态；关闭/收起停止试听。保存调用 `setTtsSettings(draft)`，用返回值更新已保存；恢复默认用 `defaults.tts` 回填草稿不自动保存。普通朗读 `maybeSpeak` 用已保存的 `state.tts.volume` 传 GainNode；`speak` IPC 用 savedTtsSettings。
- **状态与校验**：见 `src/main/core/settings.cjs`（纯函数，Node 单测 8 项）；主进程 `settings.cjs` 校验失败会抛中文消息经 IPC reject；`publicConfig().tts` 与 `info().kwsThreshold/kwsVariantSet/kwsCalibratedAt` 提供诊断；不把原始人声或设置写入日志。

## 8.2 Siri 2.5 固定短语动作与自定义

- **模块**：`src/main/automation/phrases.cjs`（纯 CJS，供 main、测试、默认校验共用）是唯一短语来源；`src/skills/identity.skill.cjs` 移除了旧的退下/隐藏分支，只保留问候/介绍/能力/帮助/感谢/晚安。旧 `identity` 退下只应答不隐藏的断链由此修复。
- **动作目录**：`PHRASE_ACTION_IDS = ['hide','openSettings','newConversation']`；`PHRASE_ACTIONS` 每项 `{id,label,description,reply,defaults}`。默认答复 `hide:'好的，我先退下。'`、`openSettings:'好的，设置打开了。'`、`newConversation:'好，我们重新开始。'`。默认短语：hide 24 条（旧 `DISMISS_RE` 的 21 个基础写法 + 退下了/拜拜了/再见了）、openSettings 4 条、newConversation 5 条（详见 `publicPhraseSettings`/README）。`PHRASE_LIMITS={maxLength:24,maxPerAction:24,maxTotal:60}`。
- **匹配**：`compactPhrase = trim().toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'')`；输入与配置短语做整句比较，或输入在短语后只多出可选语气尾词（`吧啦呀啊嘛哦呗`）；不剥「了」、不做子串/模糊匹配。`matchPhraseAction(text, valuesOrSettings)` 返回 `{actionId, phrase}` 或 null。默认/自定义短语同一规则；`Siri 设置！`→openSettings，`Bye-bye`/`BYE`→hide。
- **校验/持久化**：`state.json.phraseSettings` 保存 `{hide:[…],openSettings:[…],newConversation:[…]}`，boot 用 `normalizePhraseSettings(raw,{strict:false})` 补齐；`setPhraseActions(payload)` 用 `strict:true` 校验（非数组、非字符串、空、纯标点、超 24 字、超 24 条/总计 60、动作内重复、跨动作重复、未知动作键均中文报错，`code='PHRASE_SETTINGS_INVALID'`）后写盘，返回 `{ok, phrases: publicPhraseSettings(next)}`。`publicPhraseSettings` 为 `{values, actions:[{id,label,description,reply,defaults,phrases}]}`；`getSettings` 原样透传。
- **执行优先级**：`main.handleAsk` 在 `automation.handle`/DSH 之前先 `matchPhraseAction(text, state.phraseSettings)`；命中后 `runPhraseAction` 发 `publishAnswer({local:true, skillId:'phrases', action:<id>, actionId:<id>, text:action.reply})`。自定义短语因此优先于通用本地技能和 DSH；本版只绑定三个助手控制动作（不执行任意命令/脚本）。未命中、校验失败或异常时才继续旧 automation/DSH 流程。
- **hide 全链路**：answer 带顶层 `action:'hide'`；Renderer `handleAnswer`/`maybeSpeak` 记下应答语音 Promise 并 arm `pendingDismiss`（新交互/唤醒/打开设置会 cancelPendingDismiss）。正常朗读结束后（或 autoSpeak 关/TTS 失败/无音频时文字停留后）进入 `dismissAssistant('command')`，调用 `bridge.call('hideOrb',{reason:'command',force:true})`。`WindowService.hideOrb(reason,{instant=false,force=false})`：force:false 保持原自动隐藏语义（expanded 返回 `{ok:false,reason:'expanded'}`）；force:true 时若 expanded 先清 collapseTimer、expanded=false、hitRegions=null、blur/取消焦点并给 renderer 发 `{kind:'collapse',reason}`（**不** emit 内部 `'collapsed'`，避免 main 的 stopSpeech 打断应答），然后按 orbFadeMs 淡出，结束后 bounds 回小窗、opacity=0、发 `{kind:'hidden',reason}`、_notifyState；已 hidden/fade 中再调返回 `{ok:true,already:true}` 不重复；showOrb/expandPanel 可正常召回。`hideOrb` IPC 透传 `force/instant`。
- **openSettings / newConversation**：`openSettings` answer 带 action，由 Renderer 打开设置层；`newConversation` 先由 main 清 done timers、`stopSpeech('new-session')`、`brainSvc.cancelAll()`、清 `state.sessionId` 并 `brainSvc.newSession()`，再发 `action:'newConversation'` 的答复，Renderer 仅清可见会话 UI 并展示答复（不重复发 newSession）。
- **测试**：`tests/phrases/phrases.test.mjs` 12/12、`tests/phrases/window-hide.test.mjs` 7/7（伪 window harness：force:false 拒绝展开态；expanded→force fade→hidden/state/小窗 bounds→showOrb/expandPanel 恢复；instant；幂等/fade 中 showOrb 取消；pending collapseTimer 清理；自动隐藏不变）；`tests/skills/*` 72/72 更新 identity/automation 对退下的归属。

## 9. IPC 合约（preload `window.siri`）

动作（renderer → main `call`）：`bootstrap`、`rendererReady`、`expand`、`collapse`、`ask`、`cancel`、`newSession`、`retryBrain`、`transcribe`、`wakeStart`、`wakeFeed`、`speak`、`stopSpeech`、`setAutoSpeak`、`setWakeEnabled`、`setAutoHideEnabled`、`setMotionPreset`、`setHitRegions`、`dragStart`、`dragEnd`、`wakeDetected`、`wakeError`、`hideOrb`、`getStatus`、`relaunch`、`openDock`、`quit`、**`getSettings`、`setTtsSettings`、`ttsPreview`、`kwsCalibrate`**。

事件（main → renderer）：`ready`、`status`、`answer`、`error`、`expand`、`collapse`、`wake`、`hidden`、`relaunch`、`landed`、`pointer`、`drag`、`config`、`stopSpeech`、`brainReady`、`sttReady`、`cancelled`、**`openSettings`**（2.4）。

- `bootstrap` 额外包含 `hidden`、`launching`、`timing`；`config` 事件携带 `publicConfig()`（含 `motion` 预设/倍率、已缩放的动效时长、wake 词表与所有自动隐藏时长）。主进程 `info()` 增加 `kws`（ready 布尔）、`kwsModel`（`sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`）与 `kwsState`（`ready / warming / offline`）；`wakeStart` 返回模型与阈值信息（`engine/model/threshold/keywordsCount/chunkMs/loadMs`），`wakeFeed` 返回 `{keyword, tokens, timestamps, startTime, audioMs, ms}`。Renderer 的 IPC、诊断字段与测试开关见 `src/renderer/API.md`。
- **2.4 设置 IPC**：`getSettings` → `{version, wake, tts, defaults:{tts}}`（`wake` 含 engine/model/threshold/variantSet/variantLabel/keywordsCount/updatedAt/rounds/stats/defaultThreshold/ready/state/variantSets/history；`tts` 含 mode/edgeVoice/localVoice/rate/pitchHz/volume/modes/voices:{edge,local}；本地枚举首次约 2.7s 并缓存）；`setTtsSettings(flat draft)` → 校验（中文报错）→ 写 state.tts/voiceName → emitConfig → `{ok,tts}`；`ttsPreview({settings?,text?})` → `{id,audio,format,engine,voice}`（force 试听，不改 state）；`kwsCalibrate({positivePcm,negativePcm,sampleRate})` → 调用 `kwsSvc.calibrate()`，成功后由 main 生成 profile（rounds+1/updatedAt）写 state.kwsProfile/kwsProfileHistory，返回 `{ok,applied,profile,message,evaluation}`，失败 reject 中文（保留旧 profile）；`wakeStart` 无 payload 时 main 自动带 `savedKwsProfile()`；`speak` 用 `savedTtsSettings()`；`setTtsSettings`/`setWakeEnabled` 等 emit config 时 `publicConfig().tts` 同步。完整字段/错误文案见 `src/renderer/API.md` §9.8 与 Siri README 2.4。
- **Siri 2.5 新增 IPC**：
  - 动作：`kwsLearnSample({kind:'positive'|'negative', scenario, pcm, sampleRate:16000})` → `{ok:true, applied:true, sample摘要, personal:publicPersonal, message}`；`kwsSetPersonalOptions({autoCollect})` → `{ok:true, personal}`；`kwsResetPersonal({})` → `{ok:true, applied:true, wake}`；`setPhraseActions({values}|{hide,openSettings,newConversation})` → `{ok:true, phrases:{values,actions}}`。
  - 动作：`wakeStart(profile)` 现在由 main 传入含 personal 的 profile，worker 返回 `threshold/profileThreshold/personalActive/personalSamples/personalGateThreshold/personalCandidateThreshold/personalAutoCollect/profileUpdatedAt`；`wakeFeed` 返回在旧字段外增加 `personal:{active,evaluated,accepted,score,bestScenario,bestScenarioLabel,threshold,candidateMs?,latencyMs,fallback?,template?}`（拒绝候选时 `keyword:''`；`template` 仅 accepted && autoCollect）；`hideOrb({reason, force?, instant?})`；`getSettings` 返回追加 `wake.personal/wake.scenarios/wake.effectiveThreshold` 与 `phrases:{values,actions}`。
  - 事件：`answer` 对短语动作可带顶层 `action:'hide'|'openSettings'|'newConversation'`、`actionId`、`skillId:'phrases'`、`local:true`；`wakeDetected` 可携带 `personalTemplate`（日常继续学用，特征非音频）。Renderer 细节见 `src/renderer/API.md`/`DESIGN.md`。
- **Siri 2.6 新增 IPC**：`getSettings.voiceHistory`（`{enabled,dir,interactions,learning,entries,bytes,maxInteractions,maxLearning}`）；动作 `setVoiceHistoryEnabled({enabled:boolean})` → `{ok:true,voiceHistory}`；`clearVoiceHistory({})` → `{ok:true,voiceHistory}`；`openVoiceHistoryFolder({})` → `{ok:true,dir}`；`transcribe({pcm,sampleRate,language,source:'command'})` 的 `source` 仅 VoiceIO 指令路径带（legacy 探测器转写不带；main 会以该标志保存交互历史）；`wakeStart(profile,{history:boolean})` / `wakeFeed` 的 `wakeAudio` 只到 main、不返 renderer；legacy `wakeDetected` 可带 `wakeAudioBase64`；`getSettings.wake.personal` 新 `quality:'active'|'inconsistent'|'insufficient'` 与 `minIntra:0.60`；`kwsLearnSample` 成功后由 main 顺带保存 `learning/.../clip.wav`（返回契约不变）。`voiceHistory` 全字段与测试见 README 2.6 / API.md §9.10。
- 所有字段与语义见 `src/renderer/API.md`；改契约时同步该文档与 `preload.cjs` / `main.cjs`。

## 10. 扩展点与路线

1. **加技能**：新增 `*.skill.cjs`（推荐）→ 立即可用；无需重启也可 `automation.reload()`（可在设置面板/DSH 工具中触发）。
2. **换/增推理后端**：实现与 `BrainService` 相同的事件接口（`ask/cancel/retry/stop` → `ready/status/final/error/cancelled`）并注册进容器；主进程其它部分无需改。
3. **换/增语音**：替换 `SttService`/`speech.mjs` 适配器；Renderer 只依赖 `transcribe`/`speak` IPC。
4. **新唤醒词**：默认 KWS 修改 `models/kws/keywords.txt`（每行 `<tokens> @label`，token 必须存在于 `tokens.txt`；不能有 `#` 注释行）并重跑 `tests/kws/kws-worker.test.mjs`；旧 ASR 兜底改 `config.wake.words/greetings` 与 `matchWakeWord`。`KwsService` / `kws-worker.mjs` 的独立进程边界不要合并回主进程（否则原生绑定会崩溃）。后续可探索按置信度二次确认与更多口音 / 远场夹具。
5. **流式回答/打断**：DSH SDK 目前只在最终提交 `assistant/message`，Siri 先以思考态覆盖等待并用完整回答做墨入；后续可接流式帧（`onNotification` 观察或协议扩展），保持 `answer` 最终事件不变。
6. **语音打断（barge-in）**：需要回声消除/双讲检测后，在 speaking 阶段放行唤醒词并先停 TTS；当前安全策略是在朗读时抑制唤醒，避免自触发。
7. **设置界面**：目前偏好可通过渲染层静态配置、托盘开关与环境变量调；可加设置面板读写 `state.json`（自动隐藏时长、唤醒词、语音选择）。
8. **远程/多端**：DOCK 可继续作为控制面（启动、开关、自启状态），Renderer 无 Node 权限，所有特权动作留在主进程。

## 11. 安全与隐私边界

- Renderer：`contextIsolation:true, nodeIntegration:false`，仅暴露 `window.siri` 白名单；严格 CSP，无远程脚本/字体/CDN；外链一律 `shell.openExternal` 打开系统默认浏览器。
- 麦克风只授予 Siri 窗口；默认唤醒音频在本机内存中由独立 KWS 子进程的 `KeywordSpotter` 直接做声学匹配（离线约 5.5MB 模型，不转文字），命中后的命令采集与旧 ASR 兜底才交给本地 SenseVoice；**都不上传云端**。
- Edge TTS 需要联网，会把最终朗读文本发给微软；离线回退是本机 System.Speech；关闭“自动朗读”可完全避免文本外发。
- 问题与回答按现有 DSH 账号配置发送给 DeepSeek。Siri 的 DSH 会话使用启动补丁新增的 `siri` 桌面智能体预设：人设为 Siri，工具严格限为 `pwsh`、`read`/`write`/`edit`/`apply_patch`/`read_image`、`glob`/`grep`、`job_list`/`job_output`/`job_kill`、`web_search`/`web_fetch`，不挂子代理、插件管理、计划任务或对话问答工具。`src/brain.mjs` 以 `DSH_PERMISSION_MODE=danger-full-access` 启动子进程（新会话 `sandbox: danger-full-access`、`approval: never`），否则无人值守的语音助手会被审批提示卡住。这是**真实的电脑操作权限，不是只读沙箱**；能唤醒 Siri 的声音都可能触发请求。安全靠：Siri 人设要求只做用户要求的事、删除/覆盖/关机/卸载等破坏性操作需复述并等用户下一条明确确认、不执行无关命令；本机可信环境使用，可用托盘关掉语音唤醒或用 DOCK 总开关退出。提示约束不等于系统级封闭。
- 本地技能侧：所有本机启动/锁屏/关闭都经技能注册表；技能无法直接执行任意 shell 字符串（`openUri` 仅 http/https；appId 校验字符集；关闭仅白名单进程）。DSH 工具调用不走本地白名单，由模型按人设与 DSH 规则决定并执行。
- 不向日志写入麦克风音频；日志只含事件、耗时与错误。

- **2.4 设置隐私**：校准录音（正例 5×Siri、负例普通句）只存在 Renderer 内存并作为 IPC ArrayBuffer 发给本机 KWS worker；worker 只在内存中分段/评分，**不写录音文件、不上传**；落盘仅 `state.json.kwsProfile`（阈值/变体/统计/时间）与 `kwsProfileHistory`。设置失败/关闭/取消时 Renderer 停 tracks、关 AudioContext、清定时器与队列。`setTtsSettings` 只允许 14 个白名单在线音色、已枚举本机音色、固定范围数值；`localVoice` 经 Pattern 校验后才进 `speak-fallback.ps1` 参数；`ttsPreview` 文本截断 200 字；无任何 API key 或网络上传自建服务（仅 msedge-tts 在线合成请求照旧）。DOCK 不读取/不修改 tts/kwsProfile。

- **2.5 个性化唤醒与短语隐私**：个人唤醒学习录音只在 Renderer 内存/MicRecorder → IPC ArrayBuffer → main → kws-worker 内存流转；worker 内存中提取 13 维 MFCC 后即丢原始 PCM（只有 `extractSample` 返回的归一化特征 base64，约 1–5KB/句）才经 main 写入 `state.json.kwsProfile.personal`；不上传外部。`publicPersonal` 不把 `data` 发给 renderer/设置界面；`kwsPersonal*` 诊断只有布尔/数量/门限。日常继续学仅在 active + autoCollect 且有后续真实 ask 时把候选特征追加为 daily；设置可关/清空。特征虽非原始音频，仍属个人声学数据，只存本机 `%APPDATA%\Siri\state.json`，不进日志、归档或 DOCK。短语动作只支持 hide/openSettings/newConversation 三个安全本地动作，不执行 shell/任意脚本；`phraseSettings` 写 state.json，DOCK 不读取、不修改。`phrases` 匹配与学习后端均无网络/自建服务调用。学习样本与 `state.json` 不随公开仓库提交（仅合成 TTS 测试夹具入库）。

- **2.6 语音历史与声学隐私**：用户明确要求保留真实语音供迭代后，新增 `%APPDATA%\Siri\voice-history` 原始 WAV（`wake.wav` 为 KWS 3s 内存 ring 末尾 ≤2.4s，含唤醒词；`command.wav` 为 VoiceIO 指令；`learning/.../clip.wav` 为情景/反例原始录音）+ meta。此目录**仅本机**，绝不上传、不进 Git、不打包进 dist、不进 DOCK；`main.core.voice-history.cjs` 默认开启、上限 200/100、可关闭、可二段清空、可打开文件夹；文件写入失败不影响回答/唤醒。KWS 唤醒音频只被 main 截获，renderer 返回值里删除 `wakeAudio`。`getSettings.voiceHistory` 只暴露路径/计数/字节/上限，不暴露录音内容。用户 2.5 时期的 8 条真实学习样本只保存了 MFCC 特征（无原始 WAV）；2.6 起学习录音原始 WAV 才落盘。旧的 `.tmp\mic-calibrate\user-siri.wav` 是开发期研究录音，留在 `.tmp`、永不归档；不要把 `voice-history`/`state.json`/`.dsh` 登录态分享或提交。`docs/DEPLOYMENT.md` 明确列出这些限制与跨机拷贝步骤。

## 12. 测试矩阵（可复跑）

| 层 | 命令 | 覆盖 |
| --- | --- | --- |
| 唤醒匹配 | `node --test tests/wake/wake-match.test.mjs` | 实测 SenseVoice 转写、误触、边界、命令提取、近音变体 |
| KWS 声学唤醒 worker | `node --test tests/kws/kws-worker.test.mjs` | 资产与 18 条关键词 / tokens 校验；独立 KWS worker 子进程；7/7 正例命中正确 label；16 个负例在这些固定样本上 0 误触；`wakeStart` 重置再检出；非法音频 / 采样率 / 超大块拒绝；模型缺失时启动失败可触发回退（约 9–11s） |
| KWS 渲染层检测器 | `node --test tests/wake/kws-detector.test.mjs` | PCM16 转换；有界串行队列、丢最旧帧、绝不并发 `wakeFeed`；命中只发一次裸唤醒并停喂；suppress→resume 重新 `wakeStart`；disable 释放麦克风、enable 重建；`wakeStart` reject 只 onError 一次；单次 feed 失败容忍、连续两次失败触发回退（7/7） |
| 技能/自动化 | `node --test tests/skills/*.test.mjs` | 各技能计划、路由优先级、坏技能、超时、用户技能热加载、安全边界 |
| 大脑冒烟 | `node tests/brain/brain-smoke.mjs` | 新 `siri` 预设下的真实问答、续聊、newSession、跨进程 resume |
| DSH 实操 | `node tests/brain/agent-tools.mjs` | `siri` 预设暴露 13 个工具、全权限无审批、pwsh 实际打开可见 Notepad 窗口 |
| 真机语音唤醒（2.3 默认 KWS） | `node tests/e2e/wake.mjs`（`SIRI_WAKE_E2E_MODE=legacy\|fallback` 为兜底） | 隐藏启动 + 假麦克风 `active-listen-loop.wav` → 声学 KWS 唤醒（距「Siri.」说完约 362ms，ack 31ms）→ 490ms 轻铃 + 204ms guard → 采集「现在几点了？」→ 本地 time 作答；强制 legacy 与缺 encoder 真故障 fallback 都通过（20/20 旧逻辑与 7/7 新检测器单测保留） |
| 托盘启停与忙时抑制 | `node tests/wake/kws-state-e2e.mjs` | wake off 释放麦克风/AudioContext、feed 冻结；on 重新 `wakeStart`（621ms 内恢复）；thinking/TTS 时 suppressed/holding/feeding=false，真实 TTS 期间只增 `framesSeen` 不增 `wakeFeedCount`，结束后恢复；silence 夹具无假唤醒、无 fallback |
| 自动隐藏 | `node tests/e2e/autohide.mjs` | 面板自动收拢→灵珠渐隐→热键/唤醒恢复并开始聆听 |
| 全链路功能 | `node tests/e2e/full.mjs` | 起飞、展开、即答（技能）、DSH、续问、朗读、主动语音、收起、relaunch |
| DSH 实操 E2E | `node tests/e2e/agent-action.mjs` | 通过 Siri 界面请求打开“字符映射表”→非本地即答→DSH pwsh 打开真实窗口 |
| 起飞中唤醒 E2E | `node tests/e2e/wake-launch-main.mjs`、`node tests/voice/wake-launch-e2e.mjs`、`node tests/voice/active-listen-e2e.mjs` | 长飞行中 KWS 已采集时注入裸唤醒→主进程排队（waitedMs 6665）→落地补发→主动聆听捕获纯命令问题→DSH 答北京；renderer 端早到 pending 跨过旧 2.6s guard，落地展开→采集 238ms；主动聆听 normal/soft 都通过，提示音不混入命令 |
| 动效预设单测 | `node --test tests/motion/config.test.mjs` | 四档倍率、默认 slow、从基础时长缩放不叠乘、非动画计时不缩放、环境变量基础时长与倍率组合、非法预设回退 |
| 动效速率 E2E | `node tests/e2e/motion.mjs` | 旧 state 升级默认 slow（飞行 798+6460ms）；面板四档选择→极慢 2.8× 持久化→重启后飞行 1176+9520ms；切回 standard 立即恢复 1×；renderer 诊断/orbScale/CSS 变量同步 |
| 记忆 | `node tests/e2e/memory.mjs` | relaunch 不清会话；退出冷重启恢复同一 sessionId |
| 思考中打断 / 忙时抑制 | `node tests/wake/kws-bargein-e2e.mjs`、`node tests/wake/kws-state-e2e.mjs` | 思考中 KWS 持续喂流；裸唤醒打断、`cancel` 上一问并进入聆听，原问题无回答；TTS speaking 时 `suppressed/holding`、`wakeFeedCount` 冻结，TTS/展示结束后新流恢复；wake off 释放麦克风、on 重新 `wakeStart`（wakeStartCount 递增，静默夹具无假唤醒） |
| 打包版 | `node tests/e2e/packaged.mjs`、`node tests/e2e/packaged-kws.mjs` | 打包 exe **2.3.1** 的 DSH、朗读、语音问答；打包版真实 KWS 加载 `resources/app/models/kws/`、KWS ready 写入 `kws.log`、声学唤醒→轻铃→采集「现在几点了？」→本地 time 作答（启动到 listening 1774ms、距「Siri.」说完约 +401ms、ack 13ms、chime 490ms、guard 205ms、onWake→开麦 717ms；阈值 0.15） |
| 大脑/语音/渲染/DOCK | 各目录 README 中命令 | DSH SDK 边界、TTS 回退、Canvas/交互回归、DOCK 29 项 |

| 设置模型 / 校验（2.4） | `node --test tests/settings/tts-settings.test.mjs` | **8/8**：默认与旧 state 升级；3 模式 + 14 Edge 中文音色 + 本机音色列表；严格校验中文报错（模式/在线音色/本机音色/语速/音调/音量）；部分更新合并与取整；KWS profile 阈值/变体/统计/轮次归一化；defaultState/buildConfig 新字段 |
| KWS 自动校准后端（2.4） | `node --test tests/settings/kws-calibrate.test.mjs` | **5/5**（约 29s）：KwsService→worker 对 5×Siri（1s 间隔）+3 句普通句合成 PCM 自动切 5 段 / ≥3 段；base×5 阈值全部 5/5、0 误唤醒、reward 10，平局选 0.15；返回 profile/keywordsFile（无 # 注释）；`wakeStart(profile)` 应用并更新 profileUpdatedAt；切 prefix_sir/.20 重建 19 关键词；恢复 base/.15；静音/缺普通句/空/超长/错误采样率拒绝且 KWS 仍健康 |
| 设置预览 / 录音器（2.4） | `node src/renderer/.preview/settings-test.mjs`、`mic-recorder-test.mjs` | **31/31**（打开/关闭/Esc/焦点、唤醒卡、校准正向+错误/重试/再校准、TTS 三模式/音色/滑杆/未保存/试听/保存/恢复默认、320px 无溢出、0 pageerror）；**8/8**（Chrome 假麦克风真实 getUserMedia 16k PCM16 约 1024ms/32768 bytes、提前 stop、cancel 清理、权限拒绝中文、MockMicRecorder 不调用 getUserMedia）；旧预览 57/57、motion 51/51、bridge 11/11 同时通过 |
| 设置真机 E2E（2.4） | `node tests/e2e/settings.mjs`（`SIRI_E2E_TAG=...`） | **24/24**（约 47s；独立 .tmp）：真实 getSettings 14 Edge+3 本机；齿轮→设置层 604ms；设置打开后 KWS 暂停冻结 feed；本地慧慧 ttsPreview→VoiceIO GainNode 0.8；保存 tts 三处一致；关闭后普通时间问答真实朗读，随后 KWS 恢复；main openSettings 事件；真实校准向导（注入 5×Siri 12.476s + 3 句普通句 10.25s）analyzing 16.803s（总 19.388s；另一次 32.17s）→5/5/0/.15/base/18/reward+10/186ms/rounds 1；kwsProfile 写入 state；关闭后新 wakeStart 8ms 内带同 profileUpdatedAt；0 页面/控制台错误 |
| 受影响 E2E 回归（2.4） | `wake.mjs`、`active-listen-e2e.mjs`（normal/soft）、`wake-launch-e2e.mjs`、`wake-launch-main.mjs`、`kws-state-e2e.mjs`、`kws-bargein-e2e.mjs`、`autohide.mjs`、`full.mjs`、`motion.mjs`、`memory.mjs` | 全部 **ok**：KWS 默认阈值 .15，capture→关键词 2097ms/+368ms、ack38、chime490、guard202；normal/soft +323/+325ms；launch e2e 9715ms/106ms；bargein feed +10、TTS 冻结 59→59；autohide 3372ms/总空闲 6747ms；full 77.7s；memory 80.2s；0 pageerror；结果 `docs/proofs/regress-2.4-*.json` |
| 打包版（2.4） | `node tests/e2e/packaged-kws.mjs`、`packaged.mjs`、`packaged-settings.mjs` | Siri.exe **2.4.0**，378.3MB，设置脚本/资产随包：packaged-kws 启动到 listening 1752ms、capture→关键词 2095ms/+366ms/ack40/chime490/guard205/开麦718ms；packaged 基础 ok；packaged-settings **ok**（真实打包 main：getSettings 2.4.0、14 Edge+3 真实本机、默认 wake .15/18/base；setTtsSettings edge/云希/1.05×/+2Hz/110% 写 state 并回读；Esc 只关设置、KWS 恢复；0 错误） |
| DOCK 线上（2.4） | 同 2.0–2.3.1 的 DOCK API/Chrome 检查 | DOCK 29/29；仅重启 DSH-Personal-Portal，health 2.0.0，10/10/28，Chrome 0 错误，Siri 卡含 `Siri 设置`/`自动校准`/`朗读驱动` 文案，截图/结果更新；Siri.exe 2.4.0 5 进程、task Running、静默 autostart +1，KWS ready loadMs 2995（threshold .15/18，kws.log 1791 bytes），brain 握手 10010ms；siri.launch `delay:70+duration:6080`（05:47:12.608→05:47:18.764Z），state session/motion slow/wake true 保留；旧 state 自动补 tts 默认与 kwsProfile:null |
| 个性化唤醒模型（2.5） | `node --test tests/settings/wake-personal.test.mjs` | **5/5**（约 18s，含 KwsService→真实 worker 集成）：MFCC 13 维模板紧凑/确定性/拒静音；≥3 正例且 ≥2 情况才 active；合成 Huihui 三语速正例 intraMin 0.722/gate 0.632，Zira/David 相似度约 0.534/0.477 被拒；加反例 negativeMax 0.534 门限不降；normalize/round-trip/坏模板丢弃/24 正例上限/日样本先淘汰/autoCollect；真实 worker：`extractSample` 3 次→personal，`wakeStart` 返回 threshold .10/profile .15/personalActive true/gate .632；Huihui 候选接受且返回 compact template（frames 58 等）、Zira/David 拒绝 `keyword:''`、autoCollect=false 无 template、无 personal 恢复 .15/无门控；门控 2–12ms，首次提取冷启动约 2.5s，24 样本重算约 220ms |
| 短语动作与强制隐藏（2.5） | `node --test tests/phrases/*.test.mjs`、`node --test tests/skills/*.test.mjs` | phrases **12/12**（默认/公开视图/严格校验中文错/宽容回退/旧退下变体+语气词/openSettings/newConversation/英文大小写空格标点/非子串与陈述不误触/自定义增删重排/恢复默认）+ window-hide **7/7**（force:false 保持 expanded 拒绝；expanded→force fade→hidden/state/小窗 bounds→showOrb/expandPanel 恢复；instant；hidden/fade 幂等与 fade 中 showOrb 取消；pending collapseTimer 清理；collapsed 自动隐藏不变；窗口缺失不抛）= **19/19**；skills **72/72**（identity 移除退下，automation 迁移） |
| 设置预览 / 录音器（2.5） | `node src/renderer/.preview/settings-test.mjs`、`mic-recorder-test.mjs`、`test.mjs`、`motion-test.mjs`、`motion-bridge-test.mjs` | 设置 **51/51**（lead 49.4s，0 pageerror/console error；9 场景卡/录音/激活/反例/开关/清空/错误重试；短语增删保存校验恢复默认/离开守卫；mock 退下等待语音结束、autoSpeak 关约 650ms、打开设置不截断、新对话只留唯一应答、嵌套 data.action 无效；320px 无溢出）；mic **8/8**；旧预览 **57/57**、动效 **68/68**、bridge **11/11**（lead 99.8/39.8/4.3s） |
| 光珠旋转相位/速率（2.5） | 同上 `motion-test.mjs` + `tests/e2e/motion.mjs` | **68/68**（新增 17 项）：9 通道 `_updateRotation` 相位积分、源码无 t×spin/speed；t≈10s vs t≈1000s phase/realOmega 差 0；状态序列首帧最大 ΔrealOmega 0.001156 rad/s、首帧相位误差 1.9e-5 rad、全程最大单帧 ΔrealOmega 0.0482 rad/s、相位二阶差 8.03e-4 rad；ringHead 速度 .7245→1.1533→3.1964→1.0373→.7245；thinking 稳态 1.0/1.4/1.9/2.8× = 3.1964/2.2831/1.6823/1.1415 rad/s（最大比值误差 0.0003）；t50 483/700/950/1400ms、t90 1183/1650/2250/3333ms、峰值加速度 3.3103/1.6887/0.9171/0.4223 rad/s²（≈1/scale²）；运行中 1.0↔2.8 切档首帧相位连续（.9364/1.1781），0.16s 缓动到新稳态；reduced rotRate .18、ringHead .74795（normal .234×）；无头 60.0fps；`tests/e2e/motion.mjs` ok（默认 slow 798+6460、极慢持久化 1176+9520、回标准 1×），0 错误 |
| 设置真机 E2E（2.5） | `node tests/e2e/settings.mjs`（`SIRI_E2E_TAG=lead25`） | **24/24**（lead 114.5s；voice-dev 90–100s 另两轮同过；独立 .tmp）：真实 2.5.0 getSettings（14 Edge+3 本机、9 场景、3 动作 24/4/5、初始 personal inactive 0/0、autoCollect true、candidate .1、min 3/2）；设置打开 KWS 冻结；TTS local/Huihui/1.08/+4Hz/0.8 试听 236416 bytes/GainNode .8 并真实保存/朗读；注入 SAPI Siri PCM 三次 normal/soft/far + 反例 1 → personal active 3 正例/3 情况/1 反例、gate .78、candidate .10、covered 3；autoCollect off→on 写 state；关闭设置后新 wakeStart `personalActive=true, personalSamples=3, threshold=.10, profileThreshold=.15, profileUpdatedAt==updatedAt`，feeding 恢复（含重建约 3.8–4.6s）；真实短语：打开设置应答 121756 bytes/2536ms 继续播完、开始新对话只留唯一回复、退下真实朗读 2491ms 后 hidden（播放期间 hidden=false/pendingDismiss waiting）、main hidden=true/expanded=false、真实 wakeDetected 召回约 101ms（voice-dev 83–125ms）并答时间；lead timings getSettings 3196ms/preview 13162ms/narration 12432ms/kws resume 4619ms；0 pageerror/console error；`e2e-settings-25-results.json` + 01…08.png |
| 受影响 E2E 回归（2.5） | `wake.mjs`、`active-listen-e2e`（normal/soft）、`wake-launch-e2e`、`wake-launch-main`、`kws-state-e2e`、`kws-bargein-e2e`、`autohide`、`full`、`motion`、`memory` | 全部 **ok**（lead）：wake captureOpen→keyword 2000ms/+271ms/ack56/chime490/guard215/chimeToStart728；active normal +370ms/guard205/ack30、soft +372ms/guard204/ack54；wake-launch-e2e injected→landed 7864ms/expand→capture 144ms；wake-launch-main ok；kws-state reEnable 597ms；kws-bargein feed +8、TTS 冻结 82→82；motion ok；autohide 3263/3534ms/总6797ms；full 71.5s；memory 83.0s（relaunch/冷重启会话保持）；0 pageerror；`regress-2.5-*.json`。备注：autohide/full/memory 旧脚本无 --user-data-dir，会与运行中的生产 Siri 抢单实例锁而启动失败；via DOCK off（升级准备）后逐项重跑通过；其余 8 组运行时已过 |
| 打包版（2.5） | `node tests/e2e/packaged-kws.mjs`、`packaged.mjs`、`packaged-settings.mjs` | Siri.exe **2.5.0**，378.5MB，`wake-personal.cjs`/`phrases.cjs`/settings/kws-worker/orb/settings-ui/models 随包；packaged-kws ok（启动→listening 2186ms、capture→keyword 2094ms/+365ms/ack55/chime490/guard203/开麦715ms、阈值 .15/18、kws.log ready、本地 time 作答、0 错误）；packaged ok（40.5s，DSH 答上海+语音答北京）；packaged-settings ok 10 断言（12.5s：getSettings 2.5.0/14+3/9 场景/3 动作 24-4-5/初始 personal inactive；真实打包 kwsLearnSample 合成 PCM→frames58/positives1/covered1/inactive，state.json personal 仅特征无 pcm/audio，reset→0；TTS 保存回读；Esc 只关设置、恢复 .15/18/feeding；0 错误） |
| DOCK 线上（2.5） | 同 2.0–2.4 的 DOCK API/Chrome 检查 | DOCK tests 29/29（约 9.4–16.7s；首跑 1 例既有登录限速时序偶发失败，复跑全过）；只重启 DSH-Personal-Portal，health 2.0.0、10/10/28、3080 未动；Siri 卡含 `让 Siri 学我的叫法`/`短语动作`/`自转同步慢放` + 旧关键词；Chrome proof ok:true/errors []/0 错误，截图与 dock-proof-results.json 更新；dock-live ok:true：power.set on→Running 5 进程、静默 autostart +1，`=== Siri 2.5.0 starting` 15:22:19.030Z→KWS ready 15:22:24.137Z（.15/18，loadMs 4369，kws.log 2324 bytes）→brain 握手 12667ms（15:22:32.429Z）；siri.launch 单实例 flight 15:22:35.269→15:22:41.448Z（delay70+duration6080，landed+1）；state 保留旧 session `session-683b8042…`/slow/wake true/旧 kwsProfile（.15/base/18/rounds1/stats）与 TTS 默认，新增 phraseSettings 默认（hide24/op4/new5），kwsProfile 无 personal；启动后新错误 0 |

| 语音历史 / 唤醒恢复后端（2.6） | `node --test tests/settings/voice-history.test.mjs tests/settings/wake-personal.test.mjs`、`node tests/e2e/voice-history.mjs` | voice-history **3/3**（归一化/上限 200+100、WAV 头、wake+command+meta+回答、关闭不存、清空）；wake-personal **6/6**（8 条不一致样本→`inconsistent`、旧坏 active .512/.56 自动纠正并停用门控保留样本、真实 worker `wakeStart(profile,{history:true})` 仅在接受候选时携带 `wakeAudio` ≤2.4s/bytes 校验、拒绝或无 history 不带）；settings 合计 **22/22**（30.0s）。真实 Electron `voice-history.mjs` **12/12**（12.9s）：真实 KWS 唤醒后 main 截获 `wakeAudio`、renderer 无该字段；`wake.wav`+`command.wav`+`meta.json`、answer/answerAt、学习 `clip.wav`+meta、关闭不存/重开恢复/清空，WAV RIFF/WAVE 校验 |
| 设置预览 / 录音器（2.6） | `node src/renderer/.preview/settings-test.mjs`、`test.mjs`、`motion-test.mjs`、`motion-bridge-test.mjs`、`mic-recorder-test.mjs` | lead：settings **68/68**（80.7s，0 错误；语音历史第四分区：默认开/关、计数、打开文件夹、二段清空、失败回滚与旧后端缺失降级、`inconsistent` 8 正例/8 场景提示与清空重录建议、旧 5 遍向导不存在、320px 无溢出；The. 噪声防护纯谓词与 mock 真实 UI 路径：拒绝 `The.`/`The。`/单字/无语音短 fallback，保留中文与「停」等短命令）；旧预览 57/57、motion 68/68、bridge 11/11、mic 8/8（mic 由 voice-dev 最终跑出；lead 一次 fake-mic 仅收 768ms 的时序偶发，独立重跑/最终通过） |
| 设置真机 E2E（2.6） | `node tests/e2e/settings.mjs`（`SIRI_E2E_TAG=lead26`） | lead **24/24**（90.0s，0 pageErrors）：真实 2.6 main/services/KWS/STT/TTS；getSettings 基线 165ms；设置打开 KWS suppressed 后真正释放麦克风（captureReleasedCount 增长）且关闭后新建 capture；TTS、3 正例+反例学习/autoCollect、三短语动作（退下应答后强制隐藏并真实唤醒召回 230ms）；voiceHistory 初值 enabled true/0 计数；4 分区标题与 320px 可读。截图 `e2e-settings-26-01..08.png`、结果 `e2e-settings-26-results.json` |
| 真实唤醒三模式 / 主动聆听（2.6） | `node tests/e2e/wake.mjs`、`node tests/voice/active-listen-e2e.mjs`、`node tests/voice/wake-launch-e2e.mjs`、`node tests/wake/kws-state-e2e.mjs`、`node tests/wake/kws-bargein-e2e.mjs`、`node tests/e2e/wake-launch-main.mjs` | lead 全部 exit=0：wake **kws 15/15**（26.1s；真实声学 KWS，轻铃 490ms + guard 212ms，用户只见「现在几点了？」并答时间）、**legacy 13/13**（20.8s）、**fallback 13/13**（20.2s；模型缺失保持 legacy，自动重试计数 0）；active-listen normal **12/12**、soft **12/12**；wake-launch-e2e **11/11**；kws-state **9/9**（off 释放/on 512ms 新流/pending 与 TTS 抑制/静默无假唤醒）；kws-bargein **7/7**（思考中 feed +8、TTS 冻结 57→57）；wake-launch-main ok。2.6 命令优先假麦克风夹具（`active-listen-cmd-first-*.wav`，旧 wake-first 保留给 VAD/KWS 单测）解决释放麦克风后每次 getUserMedia 从文件头重播的问题 |
| 故障注入恢复 / 生命周期（2.6） | voice-dev `tests/wake/wake-recovery-test.mjs`、legacy lifecycle unit | 真实 Electron 故障注入 **10/10**：真实 `track.onended` → legacy 172ms → 约 **1.85s** 自动恢复新 KWS；getUserMedia active/maxActive 全程 **1**（打开 3/停止 2），legacy 与 KWS 不重叠，新 detector 恢复 feeding，stale fallback reason 清空；legacy 生命周期 **8/8**（setSuppressed 释放 track/ctx、解除后新流、unexpected ended 只 onError 一次、onWake `wakeAudioBase64` 与送 STT PCM 字节一致） |
| 受影响 E2E 回归（2.6） | `autohide.mjs`、`full.mjs`、`memory.mjs`、`motion.mjs` | lead 全部 ok：autohide 12.7s（面板 3306ms/光珠 3418ms）；full 65.0s；memory 83.6s（relaunch 与冷重启上下文保留、sessionStable）；motion 30.3s；全部 0 pageErrors。结果 `regress-2.6-*.json` |
| 打包版（2.6） | `node tests/e2e/packaged.mjs`、`packaged-kws.mjs`、`packaged-settings.mjs` | Siri.exe **2.6.0**，dist **378.6 MiB**（397,007,847 bytes），resources/app **10.8 MiB**（11,362,830 bytes），`voice-history.cjs`/KWS 模型随包、无 state/录音。packaged ok（DSH 答上海 + 语音答北京，0 errors）；packaged-kws **14/14**（打包 KWS 模型、AudioWorklet capture `useWorklet=true`、captureOpenedCount=1、真实唤醒→「现在几点了？」→答 1:03；chime 490ms/guard 207ms/ack 45ms/captureOpen→keyword 7107ms；首次沿用旧 wake-first 夹具误收 `Siri.` 后已切 command-first 并在唤醒前记录 worklet，重跑 14/14，非产品缺陷）；packaged-settings **11/11**（2.6.0、真实学习只把特征存 kwsProfile、voice-history 学习 `clip.wav` 43068 bytes RIFF/WAVE、清空、TTS 保存回读、KWS resumed feeding） |
| DOCK 线上（2.6） | `tests\{unit,api,energy}.test.mjs`、`.tmp\dock-live-v26.ps1`、`.tmp\dock-proof-v26.mjs` | DOCK **29/29**（11.3s）；仅重启 DSH-Personal-Portal（PID 13152→7520），health **2.0.0**、工具 **10** / 服务 **10** / 任务 **28**、3080 未触碰；真实 Chrome 0 pageerror / 0 console error，Siri 卡含 2.6 文案与旧关键词，截图 `dock-siri-running.png` / `dock-siri-service.png`、`dock-proof-results.json` 更新。`dock-live-results.json` **ok=true**：off→0 进程/Disabled，on→4 进程/Running/自启启用/delta 1，`siri.launch`→**5 进程**、flightLandedDelta 1；`=== Siri 2.6.0 starting` 17:06:19.663Z；KWS ready 17:06:24.429Z `.15/18 loadMs 4080`；brain ready 17:06:31.835Z 握手 11639ms；flight 17:06:34.191Z→17:06:38.750Z（4.559s，gentle）；旧 `personal.active=true/gate=.56/8 正例` 迁移为 `active=false/gate=null/8 正例与 stats .512/.534 保留`，`voiceHistory` 默认 `{enabled:true,200,100}` 且两目录 0 文件，sessionId/motionPreset/TTS/短语保留，无新 fallback/wake error |

> **2.3.1 验收（2026-12-28）**：在 2.3.0 全部通过的基础上，2.3.1 把 KWS 阈值从 0.20 降到 **0.15**（关键词表仍 18 变体），并允许在大脑思考时继续听唤醒词、可打断上一问；TTS 朗读/展示答案期间仍抑制防自拾取。真实用户声音（5 次「Siri」、5 句普通问句，37.4s）生产式连续流：旧 0.20 命中 **3/5**，新 0.15 命中 **4/5**（第 5 次仍漏），16 固定负例 + 6 段同录音非唤醒片段 0 误唤醒（`docs/proofs/kws-user-voice-calibration.json`，原始人声不入库）。重测：KWS worker **7/7**（0.15）、detector **7/7**、默认 KWS E2E（阈值 0.15、captureOpen→keyword 2096ms、距 Siri 说完 +367ms、ack 30ms、chime 490ms、guard 202ms、onWake→开麦 724ms）、`kws-state-e2e` **ok**、新增 `kws-bargein-e2e` **ok**（思考中 feeding、裸唤醒打断取消原问题、TTS 冻结 51→51、结束后恢复）、`packaged`/`packaged-kws` **ok**（Siri.exe **2.3.1**，378.1 MB，启动到 listening 1774ms，距 Siri 说完 +401ms）。DOCK 与线上以 `docs/proofs/README.md` 和 Siri README 的 2.3.1 记录为准。固定样本与单人校准结果不能外推为任意口音 / 噪声 / 远场 100% 准确；第 5 次样本仍漏，需继续用真实使用反馈校准。
> **2.4 验收（2026-12-28）**：设置中心（唤醒自动校准/重新读 Siri + 朗读驱动设置）已完成并上线 **Siri 2.4.0**。后端单测 13/13、KWS worker 7/7、旧唤醒 27/27、预览设置 31/31、录音器 8/8、旧预览 57/51/11；设置真机 E2E 24/24；受影响 E2E（wake/active 正常+轻声/launch-e2e+main/kws-state/bargein/autohide/full/motion/memory）全部 ok；打包版 2.4.0（378.3MB）的 KWS、基础与设置三项 E2E 全 ok（启动到 listening 1752ms、capture→关键词 2095ms/+366ms；打包版 getSettings 14+3 本机、TTS 保存与回读、Esc 关设置后 KWS 恢复）；DOCK 29/29、线上 2.0.0 / 10/10/28 / Chrome 0 错误，Siri 2.4.0 运行 5 进程 + KWS ready 2995ms + brain 握手 10010ms，单实例唤出。**边界**：校准是本地奖励评估搜索而非神经网络 RL/声纹；原始人声只在本机内存、不写盘不入库；真人麦克风向导在线上由用户自行发起（真机 E2E 用测试录音器注入 PCM，真实录音器由 Chrome 假麦克风覆盖）；默认自动 TTS 仍可能回退本机慧慧，避机械声选「仅在线神经」或换神经音色，但需联网；系统默认输出 Remote Audio 未变。证据 `docs/proofs/README.md` 的 2.4 节与 Siri README 2.4 验收表。

> **2.5 验收（2026-12-28）**：Siri 2.5.0 完成并在生产上线。核心交付：① 唤醒学习由「固定 5 遍挑阈值/变体」改为 **9 张情景卡的本机个性化声学模板学习**（`wake-personal.cjs`：13 维 MFCC+逐句 CMVN+子序列 DTW；≥3 正例且 ≥2 情况激活；激活后 KWS 候选阈值 min(基础,0.10)，个人相似度门限 0.56–0.78 由正例 LOO 与反例共同决定；最多 24 正例/12 反例，可关/清空；日常唤醒仅在有后续真实 ask 时追加 daily 特征；原始 PCM 只在内存用完即丢，仅存特征于 `state.json.kwsProfile.personal`；不是神经网络再训练/声纹）。② **固定短语动作**：新 `phrases.cjs` 三动作 hide/openSettings/newConversation、default hide 24/op 4/new 5、严格校验/整句+可选尾词匹配/自定义存 `state.json.phraseSettings`；「退下」真实应答结束后强制隐藏整个 Siri（`hideOrb force`），可召回；打开设置不截断应答、新对话由 main 重置且 renderer 只清 UI；旧 identity 退下只答不隐已修。③ **光珠旋转**：`orb.js` 9 通道相位积分+临界阻尼角速度，四档动画速率同时缩放稳态转速与加减速，运行中切档不跳相位，reduced 保持短降级；68 项动效预览、真实 E2E motion 与 60fps 采样通过。验证：lead 重跑 previews（settings 51/51、mic 8/8、old 57/57、motion 68/68、bridge 11/11）、后端（settings 18/18、phrases 19/19、skills 72/72、wake/VAD/detector 27/27、kws-worker 7/7）、真机 settings E2E 24/24、受影响 11 组回归全 ok、2.5.0 打包（378.5MB）三项 E2E 全 ok（packaged-settings 10 断言含真实打包 kwsLearnSample/reset）、DOCK 29/29 与线上 2.5.0（health 2.0.0、10/10/28、Chrome 0 错误、5 进程、KWS loadMs 4369、brain 握手 12667ms、单实例 flight 6.08s）。**边界**：个性化学习仅用合成 SAPI/TTS 夹具验证机制与完整链路，未用用户真实声音录入；`daily` 自动样本链路的真实声学端到端未由 E2E 触发；真机录音用注入夹具，真实 getUserMedia 由 Chrome fake-mic 套件覆盖；在线 Edge 仅 2.4 后端探针+mock，真机用本地 SAPI。详见 `docs/proofs/README.md` 2.5 节与 `docs/proofs/regress-2.5-*.json`。

> **2.6 验收（2026-12-29）**：**Siri 2.6.0 完成并上线**，DOCK 仍 2.0.0。① **The. 根因**：KWS 在打开设置/录音的第二路 getUserMedia 时 track ended，旧 `setSuppressed` 不释放且 suppressed 下 ended 仍当致命错误 → 永久回退 legacy；legacy 又与 VoiceIO 同时持麦，短/噪声音频经 SenseVoice fallback decode 成 `The.` 并提交 DSH。2.6 让 KWS/legacy 抑制时真正释放麦克风并解除时新建 capture；意外临时麦克风错误按 2s→5s→15s 自动重试 KWS（稳定 8s 重置），模型缺失等永久错误不重试。② **噪声防护**：`isLikelyNoiseTranscript` 拦截规范化 `the` 及 a/an/uh/um/hmm/mm/you 等单字、`silence`、VAD 无语音但 fallback 解码的 ≤4 字符非中文碎片，不送 DSH，只提示杂音；正常中文/短英文命令不拦。预览真实路径验证 `The.` 被拒、`停` 得到回答；未用真人复现 The. 样本。③ **个人门控质量**：`MIN_INTRA_FOR_ACTIVE=0.60`，用户 8 条真实样本 `intraMin=.512/.534` 低于 0.60 → `quality='inconsistent'`、`active=false, gateThreshold=null`，保留样本并显示差异提示，继续通用 KWS .15/18；旧 2.5 坏 active 启动自动纠正（线上实测同一 state 已是 active=false）。④ **本机语音历史**：2.6 起 KWS/legacy 成功唤醒交互保存 `%APPDATA%\Siri\voice-history\interactions\<id>\{wake.wav?,command.wav,meta.json}`（wake.wav=3s ring 末尾 ≤2.4s；meta 含时间/mode/transcript/answer/STT 诊断/时长字节；手动点麦仅 command.wav）；学习/反例保存 `learning\<id>\{clip.wav,meta.json}`；默认开，上限 200+100 超出删最旧；设置第四分区与托盘可打开文件夹、关闭（已有保留）、二段清空；仅本机，不上传、不进 Git/DOCK/打包，renderer 拿不到 wakeAudio；语音写入失败不影响回答。⑤ **验证规模**：lead 后端 22+19+72+28+7 全过；真实 Electron 15 步全 exit 0（settings 24/24、voice-history 12/12、wake kws 15/15、legacy 13/13、fallback 13/13、active normal/soft 12/12、wake-launch-e2e 11/11、kws-state 9/9、kws-bargein 7/7、wake-launch-main/autohide/full/memory/motion ok）；预览 68/57/68/11/8 全过；voice-dev 恢复 10/10、生命周期 8/8。⑥ **打包与上线**：Siri.exe **2.6.0**（378.6 MiB，app 10.8 MiB）；packaged ok / packaged-kws 14/14 / packaged-settings 11/11；DOCK 测试 29/29、线上 ok=true（Siri 5 进程、KWS ready .15/18 loadMs 4080、brain 握手 11639ms、flight 4.559s、Chrome 0 错误）。⑦ **边界**：过去 4 条 The. 原音与 8 条学习原音未存（仅特征/文字/日志）无法追回；真实嗓音复测、坏样本清空重录与第二台 Windows 机器部署仍待用户/后续；语音历史不是 24 小时环境录音，噪声防护不保证覆盖所有口音/噪声。部署见 `docs/DEPLOYMENT.md`；完整证据索引 `docs/proofs/README.md`；归档在公开仓库 `zhangjiancai/zhangjiancai` 的 `siri/` 与 `dock-portal/`。
