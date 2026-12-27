# Siri 2.3.1 架构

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

### 5.2 主动聆听与朗读

- `VoiceIO`（voice.js）沿用已验证的 AudioWorklet PCM 采集；更灵敏的自适应 VAD：门限约 `max(0.008, 底噪×2.2+0.0015)`、起音约 40–60ms、约 0.9s 静音自动收尾、9s 无语音提示、最长 16s；16k PCM 完整交给 SenseVoice（不固定裁掉开头）。
- TTS 在 `SpeechService` 中合成，返回 `Uint8Array` 给渲染层，用 WebAudio `decodeAudioData` 播放；`AnalyserNode` 驱动灵珠搏动和底部声纹。主进程不直接播放，方便随时打断与功率反馈。
- 朗读失败（网络+本机都失败）只 toast 提示，文字保留。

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

## 8. 意图路由与电脑操作（高效）

- 一次提问先进入 `automation.handle(text)`；路由器按 priority 顺序询问每个技能的纯 `match(text)`，命中后执行并返回说话用答案 + 结构化数据。技能共享 `src/skills/lib/text.cjs` 的语音容错规范化：可从前导杂音、重复唤醒词、礼貌填充和标点中提取真正命令（例如“日本。打开记事本。”仍会打开记事本），但“怎么打开…/打开是什么意思”等知识/疑问句不会误执行。
- **本地即答**（不碰网络/DSH）：时间日期、身份/帮助/感谢/退下、打开/关闭白名单应用、打开常用网站/域名、明确的搜索请求、锁屏。典型耗时毫秒级。
- **本地只做快速通道，不垄断电脑操作**：对“打开应用”但目标未知/模糊、开始菜单发现失败/超时、启动失败，技能返回 `{handled:false, fallbackToDsh:true, reason}`；main 看到 `handled` 为 false 就交给 `BrainService.ask()`。所以在本地别名表之外的程序（例如“字符映射表”、设备管理器、任意安装路径的程序）也由 DSH 桌面智能体用 `pwsh` 真正打开，不由本地回一句“没找到”。其它技能无匹配同样交给 DSH。
- 技能安全边界：不提供关机/重启/删除/发消息；关闭只允许记事本/计算器/画图/任务管理器；应用发现过滤卸载器/重置/恢复工具；应用/URL 统一经 `explorer.exe` GUI trampoline（detached + stdio ignore + unref，**不传 windowsHide**，否则 libuv 会把目标 GUI 窗口一起隐藏；explorer 是 GUI 子系统不产生控制台），PowerShell/taskkill 继续隐藏；用户技能执行 8s 超时且错误不外泄路径。
- 应用发现：启动时后台预热 `Get-StartApps` 缓存（约 600ms 后，在空闲时运行）；常见内置应用有已验证的静态 AUMID 兜底。找不到/不确定时让渡给 DSH，而不是本地给终点答复。真机“打开微信”可能依本机 StartApps 是否有 `Weixin` 条目而由本地或 DSH 完成。
- 扩展方式见 `docs/SKILLS.md`：把 `*.skill.cjs` 放到 `%APPDATA%\Siri\skills\` 或 `src/skills/`，无需改内核。

## 9. IPC 合约（preload `window.siri`）

动作（renderer → main `call`）：`bootstrap`、`rendererReady`、`expand`、`collapse`、`ask`、`cancel`、`newSession`、`retryBrain`、`transcribe`、`wakeStart`、`wakeFeed`、`speak`、`stopSpeech`、`setAutoSpeak`、`setWakeEnabled`、`setAutoHideEnabled`、`setMotionPreset`、`setHitRegions`、`dragStart`、`dragEnd`、`wakeDetected`、`wakeError`、`hideOrb`、`getStatus`、`relaunch`、`openDock`、`quit`。

事件（main → renderer）：`ready`、`status`、`answer`、`error`、`expand`、`collapse`、`wake`、`hidden`、`relaunch`、`landed`、`pointer`、`drag`、`config`、`stopSpeech`、`brainReady`、`sttReady`、`cancelled`。

- `bootstrap` 额外包含 `hidden`、`launching`、`timing`；`config` 事件携带 `publicConfig()`（含 `motion` 预设/倍率、已缩放的动效时长、wake 词表与所有自动隐藏时长）。主进程 `info()` 增加 `kws`（ready 布尔）、`kwsModel`（`sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`）与 `kwsState`（`ready / warming / offline`）；`wakeStart` 返回模型与阈值信息（`engine/model/threshold/keywordsCount/chunkMs/loadMs`），`wakeFeed` 返回 `{keyword, tokens, timestamps, startTime, audioMs, ms}`。Renderer 的 IPC、诊断字段与测试开关见 `src/renderer/API.md`。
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

> **2.3.1 验收（2026-12-28）**：在 2.3.0 全部通过的基础上，2.3.1 把 KWS 阈值从 0.20 降到 **0.15**（关键词表仍 18 变体），并允许在大脑思考时继续听唤醒词、可打断上一问；TTS 朗读/展示答案期间仍抑制防自拾取。真实用户声音（5 次「Siri」、5 句普通问句，37.4s）生产式连续流：旧 0.20 命中 **3/5**，新 0.15 命中 **4/5**（第 5 次仍漏），16 固定负例 + 6 段同录音非唤醒片段 0 误唤醒（`docs/proofs/kws-user-voice-calibration.json`，原始人声不入库）。重测：KWS worker **7/7**（0.15）、detector **7/7**、默认 KWS E2E（阈值 0.15、captureOpen→keyword 2096ms、距 Siri 说完 +367ms、ack 30ms、chime 490ms、guard 202ms、onWake→开麦 724ms）、`kws-state-e2e` **ok**、新增 `kws-bargein-e2e` **ok**（思考中 feeding、裸唤醒打断取消原问题、TTS 冻结 51→51、结束后恢复）、`packaged`/`packaged-kws` **ok**（Siri.exe **2.3.1**，378.1 MB，启动到 listening 1774ms，距 Siri 说完 +401ms）。DOCK 与线上以 `docs/proofs/README.md` 和 Siri README 的 2.3.1 记录为准。固定样本与单人校准结果不能外推为任意口音 / 噪声 / 远场 100% 准确；第 5 次样本仍漏，需继续用真实使用反馈校准。
