# Siri 2.2

> 喊一声 **Siri**，光珠从开始菜单旁慢慢亮起，划过屏幕停在你身边。它听得清你，也接得上 DeepSeek Harness 的手。

Siri 是住在 Windows 屏幕边缘的语音桌面助手：本机唤醒、SenseVoice 转写、自然中文朗读、空闲自动隐藏、可调慢的动效，加上一个接进 **DeepSeek Harness（DSH）** 的大脑。问答、查资料、以及真正去操作电脑的请求，都交给 DSH；本地只为常见确定性指令保留毫秒级快速通道。

> 本文中的 Siri 是本机个人项目使用的名字，与 Apple 无关，也不对外分发。

![Siri 心语幕效果图](docs/proofs/07-conversation.png)

## 2.2：动画速率可调，默认再慢一档

2.1 之后用户反馈：“动画速率可以设置吗，速度调的还是太快了；从开始菜单跳到右上还是太快了。” 2.2 把节奏做成 **四档可调、立即生效、重启记住** 的设置，并把默认档从原来 2.1 的节奏改成更慢的一档：

| 档位 | 动画时长倍率 | 开始菜单 → 右上角（起势 + 飞行） | 重新浮现（重生延迟 + 飞行） | 灵珠诞生 | 心语幕展开 / 收拢 |
| --- | --- | --- | --- | --- | --- |
| **标准** | 1.0×（2.1 原速） | 0.42s + 3.40s = **3.82s** | 0.90s + 3.20s = 4.10s | 约 4.19s | 1.02s / 0.58s |
| **舒缓** | 1.4× | 0.59s + 4.76s = **5.35s** | 1.26s + 4.48s = 5.74s | 约 5.87s | 1.43s / 0.81s |
| **很慢（默认）** | 1.9× | 0.80s + 6.46s = **7.26s** | 1.71s + 6.08s = 7.79s | 约 7.96s | 1.94s / 1.10s |
| **极慢** | 2.8× | 1.18s + 9.52s = **10.70s** | 2.52s + 8.96s = 11.48s | 约 11.73s | 2.86s / 1.62s |

- **在哪里调**：打开 Siri 心语幕，底部工具栏的 **「动画速率」** 下拉框选四档之一；光珠隐藏或面板收拢时，右键托盘光珠 → **动画速率** 单选同样可切。选择即时生效并写入 `%APPDATA%\Siri\state.json` 的 `motionPreset`（`normal / gentle / slow / slowest`），重启仍保留。已经起飞的弧线不会被中途改速，下一段动画用新档位。
- **哪些跟着慢**：开始菜单起飞 / 重新浮现的窗口飞行；灵珠诞生、呼吸、自转、状态平滑与星环流动；心语幕展开与收拢、内容错峰入场、灵气丝；回答墨入（每字间隔、单字淡入、尾部停顿）；隐藏渐隐与收拢前等待。一次切换同时作用于感知最强的所有部分，不只是飞行。
- **哪些不缩放**：空闲自动隐藏等待（面板 12s、光珠 45s）、语音唤醒 / 识别 / 主动聆听计时、约 0.49s 的唤醒轻铃与 200ms 耳保护、思考超时与 DSH 调用。`prefers-reduced-motion` 仍直接使用短/瞬时降级。
- **升级体验**：2.1 的旧 `state.json` 没有 `motionPreset`，2.2 首次启动会自动落到 **很慢 1.9×**；想回到旧节奏，选「标准」即可。调试/测试可用环境变量 `SIRI_MOTION_PRESET=normal|gentle|slow|slowest` 临时覆盖。

## 2.1 这次修了什么

用户反馈的是三件真实的事：**识别不好、一点不灵敏、怎么说不能打开电脑上的程序**。读日志后确认了根因，不是感觉问题：

| 现象 | 真机根因 | 2.1 的修复 |
| --- | --- | --- |
| 说“打开记事本”，Siri 却答“我动不了你的电脑” | ① 提示音要响约 1.06 秒，但旧代码在 0.36–0.52 秒就开麦，提示音被麦克风录进去并转写成 **“日本。”**，整句成了“日本。打开记事本。”；② 这个句首杂音让本地技能没匹配上；③ DSH 的 Siri 大脑是纯 `chat` 预设，只有联网工具，没有终端/文件/电脑工具，所以它只能如实说不能操作 | ① 轻铃缩短到约 0.49 秒、更轻，只喊“Siri”时**等铃音彻底结束再等 200ms 才开麦**；② 命令提取允许前导噪声/口语填充，仍会打开记事本；③ 大脑换成 **`siri` 桌面智能体预设**，带 `pwsh`、文件读写/搜索、联网等 13 个工具，能实际运行命令打开程序 |
| 说了 Siri 没反应 / 要等很久 | 灵珠还在屏幕上（心语幕收拢后 45 秒内）时，旧代码只展开面板、不发聆听事件；起飞动画期间唤醒被直接忽略；唤醒门限偏高、要连续 2 个响帧、尾部静音等 700ms；主动聆听要持续约 0.07s 才起音、停顿 1.25 秒才收尾、6.8 秒没声就退出 | 语音唤醒在折叠态也会进入聆听；飞行/relaunch 中的唤醒排队到落地后补发；唤醒门限约降到 `max(0.008, 底噪×2+0.0015)`、1 帧起音、2 帧前导、约 470ms 收尾；主动聆听门限约 `max(0.008, 底噪×2.2+0.0015)`、48ms 起音、0.9s 收尾、9s 无语音超时、最长 16s；Siri 同音变体扩展到 89 个 |
| 语音转写有杂字，本地技能立刻放弃 | 技能原先只匹配整句开头；未命中就落到只会聊天的 DSH | 共享的语音容错规范化能从“日本。打开记事本。”这类转写里提取命令；本地不确定/找不到/启动失败时显式交回 DSH，而不是回一句“没找到” |

升级后**旧纯聊天会话会自动作废一次**（它们没有电脑工具），之后新建的会话照常持久记忆。

## 现在就能用

| 入口 / 操作 | 说明 |
| --- | --- |
| 说 **「Siri」** | 本地唤醒；轻铃后说命令或问题。灵珠隐藏/仅心语幕收拢/正在起飞时都能被唤醒 |
| 一口气说 **「Siri，打开记事本」** | 命令随唤醒句一起识别，直接提交，不额外开麦 |
| 开始菜单 / 桌面 → **Siri** | 完整启动仪式：星火诞生 → 弧线飞向右上角落定（默认很慢 1.9×：6.46s 飞行 + 0.80s 起势，约 7.26s；可在“动画速率”换档） |
| 托盘光珠（左键） | 唤出 / 收拢；右键含新对话、自动朗读、语音唤醒、空闲自动隐藏、**动画速率（四档）**、重新浮现、退出 |
| `Ctrl + Alt + L` / `Ctrl + Alt + Space` | 全局唤出 / 收拢，光珠隐藏时也有效 |
| 渡口 DOCK → **Siri** | 启动、唤出、运行状态、登录自启总开关；DOCK 2.0 第 10 件工具 |
| 心语幕 | 打字或点麦克风；`Enter` 发送、`Shift+Enter` 换行、`Esc` 收拢；底部选「动画速率」；关闭自动朗读只显示文字 |

**可以这样说**

- 「Siri」 → 轻铃结束，自动开始聆听。
- 「Siri，现在几点」 → 本地即答。
- 「Siri，打开记事本 / 打开设置 / 打开计算器 / 打开微信」 → 常见应用走本地快速通道。
- 「Siri，帮我打开电脑上的字符映射表」 → 本地不认识这个程序，交给 DSH；DSH 用自己的 `pwsh` 工具真的打开它。
- 「Siri，打开哔哩哔哩 / 搜索 明天天气」 → 浏览器/搜索快速通道。
- 「Siri，用一句话介绍杭州」 → DSH 回答；继续追问会记得上下文。
- 「关闭记事本」→ 本地安全关闭只允许记事本 / 计算器 / 画图 / 任务管理器；其它关闭请求由 DSH 判断并执行。

## 听觉与说话

### 语音唤醒到底怎么做的？

一句话：**本地语音识别（ASR）先把麦克风里的话转成文字，再用音近词文本规则匹配“Siri”**。它不是读屏 OCR，不是声纹/“听声辨人”的模式分类，也不是 Porcupine / Picovoice 那类专门训练的声学唤醒词模型。

1. `services/wake.js` 用 WebAudio + AudioWorklet 采集麦克风 16k PCM、单声道 128ms/帧；持续在本地内存里滚动。
2. **自适应能量 VAD** 判断是否有说话声（底噪估计 + 阈值门限；1 帧起音、2 帧前导）；切成一段语音后交给本机 STT worker。STT 内部还会用 Silero VAD 再切分一次。
3. 本机 **SenseVoiceSmall INT8 ONNX** 把这段语音**转写成文字**（例如实际得到 `siri中国的首都是哪里？`、`Sri。`、`西礼打开记事本`）。这一步是语音识别，不是对屏幕上的文字做 OCR；音频只在内存和本机 worker 里流转，**不上传云端**。
4. 纯函数 `matchWakeWord` 在转写文字句首做近音词匹配：89 个常见写法（`Siri`、`siri`、吞音的 `sri`、`西里/西礼/希里/思瑞/思睿/…`，也支持拼写 `S.I.R.I.`）与 20 个问候前缀（嘿/嗯/呃/你好/哈喽…）。拉丁变体后必须有边界（不把 `serious` 当 `seri`），对“西里尔/斯里兰卡”等真实词有负向保护。
5. 命中后有两种情况：转写里唤醒词后面还有命令（“Siri，打开记事本”）就把剩余文字直接交本地快速通道或 DSH；只有唤醒词，就响 0.49s 轻铃、等铃后 200ms 再开主动聆听采集命令。

所以它是“**VAD 切音 → 本地 ASR 转文字 → 文本匹配 Siri 变体**”。优点：同一句可带命令、不需要专门训练，能用同一套 SenseVoice 识别中英文；代价：每次都要先跑 ASR，延迟与算力比专用声学唤醒词检测高，口音/远场/噪声会影响转写结果。本轮没有换成专用唤醒词模型，只把 VAD 门限、收尾等待、近音变体、提示音自拾取和采集时机修好。

- **补充细节**：转写支持 `Siri`、`siri`、`sri`、`西礼`、`思瑞`、`希里` 等 89 个近音写法与 20 个问候前缀；对 `serious`、`西里尔`、`斯里兰卡` 等有负向保护。音频不上传云端。
- **铃音与开麦**：只喊唤醒词时，新的三音轻铃约 0.49 秒；铃响完后等约 200ms 才开始采集，避免旧版把铃音转写成“日本。”。带完整命令的唤醒不启动采集。自测提示音到开麦约 0.72 秒。
- **更灵敏的主动聆听**：命令段振幅只有正常 16% 的轻声夹具也能识别；停顿约 0.9 秒自动收尾，最长可听 16 秒；PCM 从开始到结束完整保留，不固定裁掉开头。
- **抑制与保护**：主动聆听/转写、思考、朗读、墨入、待执行的唤醒命令期间暂停唤醒匹配；朗读结束后 800ms 冷却。朗读中的打断目前用点击 / `Esc` / 热键。
- **说**：默认 `zh-CN-XiaoxiaoNeural`（Edge 自然语音，需联网，只发送最终朗读的回答）；失败回退本机 System.Speech；关闭“自动朗读”只显示文字。

## 连接 DSH：Siri 的大脑会动手

- 官方 SDK：`profile: sdk-preset` + `patches/siri-agent.patch.yml` 新增并默认选择 **`siri` 桌面智能体**；`src/brain.mjs` 以 `DSH_PERMISSION_MODE=danger-full-access` 启动子进程，会话权限是 `danger-full-access` + `approval: never`（无人值守，不能停下来等终端审批）。
- **工具目录（13 个）**：`pwsh`、`read`、`write`、`edit`、`apply_patch`、`read_image`、`glob`、`grep`、`job_list`、`job_output`、`job_kill`、`web_search`、`web_fetch`。没有子代理、插件管理、计划任务或闲聊工具。Siri 人设要求：用户要求打开/启动电脑上的程序、查本机状态时，先调用工具**真正去做**，再口语汇报，绝不能回答“不能操作电脑”；语音转写夹带杂字时按上下文判断。
- **安全边界**：这是真实的电脑操作权限，不是只读沙箱；能唤醒 Siri 的声音都可能触发请求。人设要求只做用户要求的事；删除/覆盖文件、关机、重启、卸载、结束进程、改系统设置、发送消息等破坏性或对外影响操作，必须先复述关键对象并等用户下一条消息明确确认。提示词约束不等于系统级封闭；请在本机可信环境使用，可用托盘关闭语音唤醒或用 DOCK 总开关退出。
- `provider: deepseek-account`、`model: deepseek-flash`，共用 `~/.dsh` 登录态，不需要额外 API Key；`reasoningEffort: low`、`maxTokens: 2048`。
- DSH 启动时预热；首问如果还在加载会显示“正在唤醒 DSH…”，不会弹错。冷启动明显慢于本地技能：DSH 就绪约 10–40 秒，首个带工具调用的请求约 15–25 秒；之后带工具调用通常几秒。
- DSH 子进程退出自动退避重连；取消/出错/超时作废旧会话，迟到回答不会上屏；正常退出重开或冷重启恢复同一 `sessionId`。升级到 2.1 的首次启动会丢弃旧 `chat` 预设会话一次。

## 架构一览

```
Electron 主进程 src/main.cjs（仅组合根）
├─ core/            config（含四档 motion 预设/倍率）· logger · store · service-container · geometry
├─ services/        window.service · brain.service · stt.service · speech.service
├─ automation/      SkillRegistry · IntentRouter · Launcher/System · 用户技能热加载
├─ skills/          identity · time · app · web · system（lib/text.cjs 语音容错）
├─ brain.mjs        DSH SDK stdio 桥（Node 子进程）
└─ voice/           SenseVoice worker / TTS / WAV / 重试回退
Renderer src/renderer/
├─ services/wake.js 本地唤醒引擎（低门限 VAD → STT → 匹配）
├─ voice.js         PCM 采集、自适应 VAD、TTS 播放、振幅分析
├─ orb.js           灵珠 Canvas（诞生/呼吸/状态平滑随 motionScale）
└─ app.js           状态机、心语幕、墨入与 --m-* 时长、动画速率选择、提示音/开麦时序、自动隐藏
```

详细职责、状态机、IPC、故障隔离、扩展点与安全边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；写技能见 [docs/SKILLS.md](docs/SKILLS.md)。

| 路径 | 内容 |
| --- | --- |
| `src/main.cjs` + `src/main/core` + `src/main/services` | 内核、配置与动效预设、服务容器、窗口/大脑/STT/TTS 服务、唤醒排队、旧会话迁移 |
| `src/main/automation` + `src/skills` | 意图路由、语音容错、向 DSH 让渡、本地电脑操作技能；用户技能放 `%APPDATA%\Siri\skills` |
| `src/renderer` | 心语幕与唤醒前端（含 `API.md`、`DESIGN.md`、`services/wake.js`） |
| `src/brain.mjs` + `patches/siri-agent.patch.yml` | DSH 会话桥、Siri 桌面智能体预设 |
| `src/voice` | 本机语音识别、自然语音合成、离线回退 |
| `tests/` | 技能、唤醒、语音、大脑、动效、端到端、记忆、DSH 实操、打包版测试 |
| `docs/` | 架构、技能开发、验收截图与证据 |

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

- 登录自启：`DSH-Siri` 登录后 8 秒以 `Siri.exe --autostart` 静默停靠（透明度 0，无起飞动画），语音唤醒持续工作；说 Siri 或按热键/托盘/DOCK 唤出。
- 卸载：`pwsh -File scripts\uninstall.ps1`（保留设置）；`-Purge` 同时清理 `%APPDATA%\Siri`。
- 开发调试：`npm start`；路径可用 `SIRI_STATE_DIR`、`SIRI_WORKSPACE`、`SIRI_DSH_REPO`、`SIRI_NODE`、`SIRI_BRAIN_PERMISSION_MODE` 覆盖。
- 测试用时长覆盖：`SIRI_MOTION_PRESET`（normal/gentle/slow/slowest，临时覆盖本次动效档位；旧 E2E 固定 normal 以保持确定性）、`SIRI_FLIGHT_MS`、`SIRI_FLIGHT_DELAY_MS`、`SIRI_RELAUNCH_BIRTH_MS`、`SIRI_RELAUNCH_FLIGHT_MS`、`SIRI_AUTO_HIDE_PANEL_MS`、`SIRI_AUTO_HIDE_ORB_MS`、`SIRI_ORB_FADE_MS`、`SIRI_WAKE_ENABLED`、`SIRI_AUTO_HIDE_ENABLED`、`SIRI_SKILL_DRY_RUN` 等。
- 日志：`%APPDATA%\Siri\logs\`（`main.log`、`brain.log`、`stt.log`、`renderer.log`、`skills.log`）；状态：`%APPDATA%\Siri\state.json`。

### 渡口 DOCK（2.0.0）

DOCK 第 10 件工具 **Siri**（`id: siri`）已同步为 2.1 文案：工具卡主按钮「启动 Siri / 唤出 Siri」调用 `siri.launch`；总开关 `power.set {target:"siri"}` 开 = 启用 `DSH-Siri` 并经任务静默启动，关 = 停用登录自启并结束 Siri 自己的进程树。DOCK 自身版本保持 2.0.0，行为与 2.0 一致。详见 `D:\zjc20\Documents\deepseek\portal\README.md` 第 18 章。

## 排障

| 现象 | 看这里 |
| --- | --- |
| 喊 Siri 没反应 | 托盘右键确认「语音唤醒『Siri』」已勾选；Windows 麦克风隐私允许桌面应用；看 `logs\main.log` 是否出现 `wake detected` / `wake queued during launch`、`logs\stt.log` 是否 ready。唤醒依赖本地 SenseVoice，首次加载约 3–5 秒。 |
| 刚启动/正在飞入时喊 Siri | 2.1 不再忽略：识别后会排队，落地立即展开；首次冷启动请等 STT 就绪（几秒）。 |
| 问完要等几秒才听到 DSH 回答 | DSH 是真实智能体。冷启动约 10–40 秒；带工具调用的首问约 15–25 秒；之后通常几秒。本地即答不走这条慢路径。 |
| 说“打开记事本”没出现窗口 | 看 `logs\skills.log` 的 handled/deferred；2.1 本地失败会交 DSH，`main.log` 应有 `routed to local fast path` 或 `local fast path deferred to DSH` → `routed to DSH desktop agent`。 |
| 说打开某个程序，DSH 问确认或没执行 | 破坏性操作（删除/关机/卸载/结束进程等）按人设先复述确认；普通打开程序应直接执行。看 `logs\brain.log` 的完成记录与 `~/.dsh/sessions/` 的 `tool/call`。 |
| 光珠消失了 | 空闲自动隐藏（默认面板 12s 后收拢、光珠再过 45s 消失）。喊 Siri、按 `Ctrl+Alt+L`、点托盘即可；可在托盘取消。 |
| 动画还是太快 / 想自己调 | 打开心语幕，底部「动画速率」选「标准 / 舒缓 / 很慢 / 极慢」；或托盘右键 → 动画速率。默认「很慢 1.9×」；「标准」就是 2.1 的旧节奏。选择写入 `%APPDATA%\Siri\state.json` 的 `motionPreset`，重启保持；自动隐藏等待、唤醒识别与提示音不受影响。 |
| DSH 一直“正在唤醒” / 报登录失效 | 看 `logs\brain.log`；确认 DSH Web GUI 与账号登录可用；可点新对话或重启 Siri。 |
| DSH 回答里出现命令/路径/英文 | 人设明确要求不要把工具名、路径、命令读给用户；可在 `patches/siri-agent.patch.yml` 收紧人设后重启。 |
| DOCK 卡片或服务页仍是旧文案 | 重启 `DSH-Personal-Portal` 任务；确认 `/api/health` 2.0.0、`DSH-Siri` 由当前 `scripts\install.ps1` 注册。 |

## 验证与截图

> 本轮最终验证明细见下方表格与 [docs/proofs/README.md](docs/proofs/README.md)。所有 E2E 均记录机器可读的 `results.json`。

| 验证 | 结果 |
| --- | --- |
| 技能/自动化 `tests/skills/*.test.mjs` | **71/71 通过**（新增语音容错与让渡契约，含真实失败句“日本。打开记事本。”、能力问句、URL/疑问守卫） |
| 动效预设单测 `tests/motion/config.test.mjs` | **6/6 通过**：四档倍率、默认 slow 1.9×、从基础时长缩放不叠乘、自动隐藏/唤醒计时不缩放、环境变量时长与倍率组合、非法预设回退 |
| Renderer 动效专项 / 桥接 / 回归 | `motion-test.mjs` **51/51**、`motion-bridge-test.mjs` **11/11**、既有 `test.mjs` **57/57**；520px@1.5DPR 无溢出；reduced-motion 保持短降级；新版设计 proof `01`–`09` 已重拍（默认显示「很慢 1.9×」控件） |
| 动效速率 E2E `tests/e2e/motion.mjs` | **ok**：旧 2.1 state 无 `motionPreset` 首次启动自动落 slow 1.9×，真实飞行 `delay:798 + duration:6460`（7.26s）；面板四档选择极慢 2.8× → `state.json` 持久化、renderer/CSS/orbScale 同步；完全退出重开仍是极慢，新飞行 `delay:1176 + duration:9520`（10.70s）；选标准立即回 1.0× / 3400ms；0 页面/控制台错误 |
| 唤醒/语音 VAD 单测 | **20/20 通过**（wake-match、wake-vad、voice-vad） |
| 既有语音/TTS 回归 | **34/34 通过** |
| 大脑冒烟 / 控制路径 | **18/18** + **10/10** 通过（新的 `siri` 预设下真实问答、续聊、取消、超时、newSession、跨进程 resume） |
| DSH 实操 `tests/brain/agent-tools.mjs` | **ok**：`siri` 预设暴露 13 工具、`danger-full-access`+`approval:never`，`pwsh` 实际执行 `Start-Process notepad.exe`，24.5s 出现可见 Notepad 窗口（句柄/标题有效） |
| 真机语音唤醒 `tests/e2e/wake.mjs` | **ok**：隐藏启动 → 假麦克风「Siri，中国的首都是哪里？」→ 本次转写「Siri.中国的首都是哪里？」（含命令）→ `captureStarts=0` 不开主动采集 → DSH 答「北京。它是中国的政治和文化中心。」；E2E 也兼容 VAD 把“Siri.”与后半句切成两段时走主动聆听的正常路径，两种路径都只提交纯命令、无“日本”杂字；chime 490ms、旧时序归一化为 470/3800/260、1 帧起音、2 帧前导、89 词/20 问候；0 页面错误 |
| 主动聆听（正常/轻声）`tests/voice/active-listen-e2e.mjs` | **ok（正常+轻声 16% 振幅）**：提示音 490ms，铃后约 208ms 才请求开麦，铃起到开麦约 760ms；转写「现在几点了？」无杂音，本地 time 正确作答；轻声夹具（RMS≈0.012，正常 16%）亦通过 |
| 起飞中唤醒（renderer）`tests/voice/wake-launch-e2e.mjs` | **ok**：launching 时不被抑制；早到 pending 跨过旧 2.6s 保护线并在约 6.24s 落地后补发；展开→采集约 283ms |
| 起飞中唤醒（主进程全链路）`tests/e2e/wake-launch-main.mjs` | **ok**：正常启动 + 3s 延迟/9s 飞行；假麦克风在飞行中说「Siri，中国的首都是哪里？」→ `wake queued during launch`（11:34:06）→ 约 5.7s 后落地自动 `delivering queued wake` → 路由 DSH → 面板展开并答「中国的首都是北京。」；0 页面错误 |
| 自动隐藏 `tests/e2e/autohide.mjs` | **ok**（测试时长 2.8s/3.8s）：面板 3253ms 自动收拢回 240×240，光珠再 3458ms 后渐隐；唤醒后重新展开并进入聆听，0 页面错误；自动隐藏等待不受动效档位缩放 |
| 全链路 `tests/e2e/full.mjs` | **ok**，65.97s，0 页面/控制台错误：慢起飞/展开、本地时间即答、DSH 首问 7.20s、续问 1.55s、朗读 speaking、主动语音答「北京。」、收起、relaunch（测试固定 `motionPreset:"normal"`，2.2 默认慢速由 motion E2E 单独验证） |
| 记忆 `tests/e2e/memory.mjs` | **ok**：relaunch 保留 2 条 turns 并答出「杭州。」；完全退出冷重启后恢复同一 `sessionId`，仍答出杭州；0 页面错误 |
| DSH 实操 E2E `tests/e2e/agent-action.mjs` | **ok**：Siri 界面输入「帮我打开电脑上的字符映射表」→ 本地快速通道让渡 `app-not-found` → DSH 10.28s 答「字符映射表已经打开了，你可以在窗口里挑选并复制需要的字符。」（非「即答」）→ 真实出现 **Character Map** 可见窗口（PID 3684，句柄 7080516）；测试后关闭，0 页面错误 |
| 真机本地电脑操作 `tests/e2e/skills-live.mjs` | **ok**（系统空闲时复跑）：时间即答 250ms；打开记事本 303ms 返回，随后出现可见 Notepad 窗口；关闭记事本 992ms 且进程确认退出，0 页面错误。全套并行跑时曾遇 Windows 延迟弹出记事本（>6s，测试仍判 ok）；单跑清场后通过 |
| 打包版 `tests/e2e/packaged.mjs` | **ok**：`Siri.exe` **2.2.0** 真实启动（`isPackaged:true`，372.8 MB）；DSH 7.26s 答「上海是面向世界的国际化大都市，海纳百川、充满活力。」→ speaking → 假麦克风语音问答「中国的首都是北京。」；0 错误（测试固定 normal 档，2.2 默认慢速由 motion 专项验证） |
| 渡口 DOCK | **29/29**；只重启 `DSH-Personal-Portal` 上线 2.2 展示，health 仍 2.0.0，dashboard 工具 10 / 服务 10，真实 Chrome 打生产入口 0 错误；Siri 卡显示「四档动画速率（默认很慢 1.9×，可在 Siri 面板底部与托盘切换）」且运行中 / 唤出 Siri。`power.set on` → `DSH-Siri` Running、Siri **2.2.0** 进程 5 个、静默 autostart、`brain.log` 新就绪 10.88s；线上首启 `state.motionPreset="slow"`，`main.log` 记录默认缩放时序；再 `siri.launch` 单实例重新浮现，`delay:70 + duration:6080`，约 6.16s 后 `launch flight landed`；`motion-test.mjs` 实测四档、持久化与重启保持全过 |

## 备份

源代码、图标、测试与文档归档在公开仓库 `https://github.com/zhangjiancai/zhangjiancai` 的 `siri/`（DOCK 代码在 `dock-portal/`）。`dist/`、`node_modules/`、日志、`%APPDATA%\Siri` 运行态与 DSH 会话不入库。
