# Siri 2.6.0

> 喊一声 **Siri**，光珠从开始菜单旁慢慢亮起，划过屏幕停在你身边。它听得清你，也接得上 DeepSeek Harness 的手。

Siri 是住在 Windows 屏幕边缘的语音桌面助手：默认用专用本地声学关键词检测（KWS）直接听声学帧唤醒（旧本地 ASR 仅作兜底），心语幕内有可扩展的 **Siri 设置**（让 Siri 学你的叫法、朗读驱动/音色/语速/音调/音量、固定短语动作、本机语音历史），唤醒异常会从旧 ASR 自动恢复回 KWS，唤醒后用 SenseVoice 转写命令、自然中文朗读、空闲自动隐藏、四档可调动效（包括光珠自转的起步与速度），加上一个接进 **DeepSeek Harness（DSH）** 的大脑。问答、查资料、以及真正去操作电脑的请求，都交给 DSH；本地只为常见确定性指令保留毫秒级快速通道。

> 本文中的 Siri 是本机个人项目使用的名字，与 Apple 无关，也不对外分发。

![Siri 心语幕效果图](docs/proofs/07-conversation.png)

## 2.3：默认唤醒改为专用本地声学关键词检测（KWS）

2.2 及以前，默认唤醒是“本地 VAD + SenseVoice ASR 先把声音转写成文字，再用 `matchWakeWord` 对文字做音近匹配”。用户反馈“算法改一改，换成专用声学唤醒词 / 直接模式匹配”：旧路径空闲时就要跑约 240MB 的 SenseVoice，较慢，还可能把声音转写成 `The.`、`.` 之类再匹配失败，听起来就是“喊了没反应”。2.3 把**默认唤醒**换成专用本地声学关键词检测（KWS）；旧 ASR 路径保留，但只作为 KWS 不可用时的兜底。

- **算法是什么**：`sherpa-onnx-node` 的 `KeywordSpotter`，模型 `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`（chunk-8 int8，encoder 约 4.6MB + decoder / joiner，共约 **5.5MB**，Apache-2.0）；直接对麦克风 16k PCM 声学帧做流式模式匹配，**不先把音频转成文字**。空闲唤醒只跑这个 KWS 小模型，不再跑 SenseVoice；唤醒之后的命令识别仍由本地 SenseVoice 转写。
- **离线模型与关键词**：模型、`tokens.txt`、`keywords.txt` 与 `LICENSE` 随应用离线打包在 `models/kws/`，不需要联网下载。`keywords.txt` 只能包含 `<tokens> @label` 关键词行（不能有 `#` 注释行，否则原生 KeywordSpotter 会崩溃），共 **18** 个发音变体：

| 标签 | 变体数 | 发音（音素） |
| --- | ---: | --- |
| `siri` | 5 | 英文 CMU 音素：`S IH1 R IY0`、`S IY1 R IY0`、`S EH1 R IY0`、`S IH1 R IY1`、`S ER1 R IY0` |
| `hi_siri` | 2 | `hi siri` 两种英文音素 |
| `hey_siri` | 2 | `hey siri` 两种英文音素 |
| `xili` | 4 | 中文近音，按声母 + 带调韵母音素 |
| `sirui` | 2 | 同上 |
| `sili` | 2 | 同上 |
| `xirui` | 1 | 同上 |

- **阈值与参数**：默认 `keywordsThreshold 0.15`（2.3.1 起按真实用户声音校准，原 0.20；见上）、`keywordsScore 2.0`、`maxActivePaths 4`、单线程 CPU。研究期扫描 0.10–0.20 时固定样本正例 7/7、负例 0 误触；0.25 会漏。可用 `SIRI_KWS_THRESHOLD` / `SIRI_KWS_SCORE` / `SIRI_KWS_MAX_PATHS` / `SIRI_KWS_DIR` 等环境变量覆盖（用于研发 / 回归，不要把它当成万能调参）。
- **固定样本实测**：`node --test tests\kws\kws-worker.test.mjs` → **7/7 通过**（约 9–11s）。正例 **7/7** 全部命中对应 label；负例 **16 段在这些固定样本上 0 误触**；128ms 分块喂入 RTF≈**0.07**；worker 冷加载≈**2.2–2.4s**。这只是固定夹具，不代表对所有口音、噪声、远场“100% 准确”或“永不误触”；E2E / 打包 / 上线实测见下方验收表。

| 集合 | 样本内容 | 结果 |
| --- | --- | --- |
| 正例 7 段 | SAPI 男声「Siri.」、英文「Hi Siri…」、中文「西礼…」等 7 个唤醒夹具（含 `hi_siri` / `hey_siri` / `xili` 及 active-listen 循环） | 7/7 命中正确 label |
| 负例 16 段 | 静音；旧「日本」误触夹具 2 段；普通中英语音 4 段；上游模型自带的中英文测试语音 9 段 | 在这些固定样本上 0 误触 |

- **独立进程（必须）**：本机 `sherpa-onnx-node` 在同一个进程里同时创建 `OfflineRecognizer` 与 `KeywordSpotter` 会让原生绑定以 `0xC0000409` 崩溃。因此 KWS 在独立 Node 子进程 `src/voice/kws-worker.mjs` 里加载并通过 JSON-lines 通信（`wakeStart` / `wakeFeed`），与 SenseVoice 的 STT worker 分开；空闲时进程里只有 KWS 小模型。检测到关键词后立即 reset 唤醒流，避免重复命中。
- **新的交互节奏**：标准流程是 **“说 Siri → 听到轻音 → 说命令”**。KWS 只负责唤醒，不再识别同一句里的命令，所以默认不再保证“Siri 和命令一口气说完”。命中后展开心语幕 → 响约 0.49s 短轻音 → 等铃响 + 约 200ms 耳保护 → 才开始用 VoiceIO 采集命令、交本地 SenseVoice 转写 → 本地快速通道或 DSH。唤醒之后的命令识别、本地快速通道、DSH 桌面智能体、技能、提示音隔离、四档动画速率都不变。
- **旧 ASR 唤醒来兜底**：若 KWS 启动 / 模型加载失败、worker 退出或 IPC 报错，Renderer 自动回退到旧的 `WakeWordDetector`（本地 VAD → SenseVoice ASR → `matchWakeWord` 89 个近音写法 / 20 个问候前缀）；兜底路径仍支持“Siri，打开记事本”一口气说。`window.__siriForceLegacyWake = true` 可强制走旧路径用于测试。旧路径保留 2.1 的提示音隔离与灵敏度修复。
- **日志与诊断**：KWS 日志在 `%APPDATA%\Siri\logs\kws.log`（启动、`KWS ready` 模型 / 阈值 / 关键词数 / 加载耗时、退出、超时与错误）；主进程 `info()` 新增 `kws / kwsModel / kwsState`。主日志 `main.log` 仍记录 `wake detected` / `wake queued during launch`。打包体积因离线模型约增加 **5.5MB**。
- **边界**：KWS 只做唤醒，不能替代命令转写，也不理解语义；默认模式先说唤醒词再等轻音说命令。固定样本结果不等于任意环境准确率；0.25 会漏，0.10–0.20 研究范围内固定样本无漏无误，但噪声、远场、口音与麦克风差异仍可能影响命中。Renderer 的声学检测实现是 `src/renderer/services/wake-kws.js` 的 `AcousticWakeDetector`（2.3 已接入，实测见下方验收表）；KWS worker 冷启动约 2–3s，刚启动的这一小段时间内还没有开麦。

## 2.6：修掉反复的「The.」、保留真实语音历史、让个人唤醒不误伤（当前）

2.5 上线后你在 23:44–23:45 真的录了 8 种情景样本，也在 23:51–23:55 连续遇到把指令显示成 **The.** 的问题。我查了 `%APPDATA%\Siri\logs`、你的 DSH 会话历史和你保存的声学特征，确认问题不是麦克风硬件，也不是“每次都没说话”，而是三个连在一起的本机问题：

1. **KWS 在 23:40:53 因“麦克风连接中断了。”降级到旧 ASR，之后一直没有回到 KWS。** 当时的 `setSuppressed(true)`（打开设置/录学习样本时）不释放 KWS 自己的麦克风；Remote Audio 在另一路 `getUserMedia`（MicRecorder）打开时把 KWS 的 track 结束掉，而 `track.onended` 即使在 suppressed 状态也当成致命错误。于是后续 23:51:20 / 23:51:36 / 23:52:00 / 23:55:24 的 `wake detected` 都是旧 ASR 的 `Sri.`/`Siri.`（带标点，KWS 的标签只会是 `siri/xirui` 等），KWS 再也没被使用。**2.6 修复**：KWS 与旧 ASR 在 suppressed 时都真正释放麦克风/采集图，关闭设置或开始采指令时不再和另一路抢 Mic；suppressed 时的 track ended 不再触发 fallback；真正的临时麦克风错误会自动按 2s → 5s → 15s 重试 KWS（连续稳定 8s 后清零重试预算），也可通过唤醒开关/关闭设置触发恢复；模型缺失这类永久错误仍保持旧 ASR 兜底且不盲目重试。
2. **旧 ASR 持有麦克风 + 指令采集只拿到极短的残响/噪声时，SenseVoice 把噪声幻觉成 `The.`，并当成真实指令送给了 DSH。** 15:51–15:55 的 4 次交互，`The.`/`The。` 都在 DSH 会话里成为 user 消息，DSH 还被误导去查音频设备；但 15:56:51 手动开麦能正确识别整句。**2.6 修复**：唤醒/指令不再同时占麦；并新增噪声幻觉防护——规范化后是 `the`（`The.`、`The。`等）、`a/an/uh/um/hmm/mm/you` 等单字幻觉，或者 STT 的 VAD 判为无语音但 fallback 解码出 ≤4 字符的非中文碎片，一律不提交给 DSH，只提示「刚才只录到一点杂音，没听清。等轻音结束后再说一遍，好吗？」；正常短命令（如“停 / 打开 / 退下 / stop / open”）不受影响。历史上那 4 条 `The.` 还留在旧 DSH 会话里，**不会自动改写**；点“新对话”可清掉旧上下文。
3. **你的 8 个真实样本彼此差异太大，旧门限逻辑反而会把你自己挡掉。** state 中 `intraMin=0.512`、`intraMedian=0.534`，8 条样本的留一最高相似度只有 0.512–0.545；而 2.5 的 `GATE_MIN=0.56` 把门限夹到 0.56，高于最高正例相似度——即使 KWS 恢复，个人门控也会拒绝你。**2.6 修复**：新增最低一致性 `MIN_INTRA_FOR_ACTIVE=0.60`；正例≥3 且覆盖≥2 种但样本不够一致时不激活个人门控（`quality='inconsistent'`、`gateThreshold=null`），继续用通用 KWS（基础阈值 0.15 / 18 发音），保留你的样本并在设置里显示“样本差异较大，建议清空重录”；加载旧 2.5 状态时自动纠正（不会再出现门限高于 intraMin 的坏状态）。**你的 8 条旧样本不是被删了，但 raw 录音当时没保存，无法分析为什么差异大；建议用新版“语音历史”打开后清空重录。**

### 本机语音历史（默认开启，只在本机）

“从我开始喊 Siri 开始，我的话有没有录音？”——**2.5 及以前：没有保存原始录音**。只保存了：你 8 条情景样本的 13 维 MFCC 特征（`kwsProfile.personal`，不是音频）、DSH 的文字会话、日志里的元数据；以及开发早期留在 `siri\.tmp\mic-calibrate\user-siri.wav` 的一小段旧研究录音（不属于运行时数据，从未进公开仓库）。因此 15:51–15:55 的 4 次 `The.` 原音已无法找回。**2.6 起（你明确要求后）**：

- 每次**成功唤醒**后：从 KWS 的 3 秒内存环形缓冲里截取**含唤醒词的最后 ≤2.4 秒**保存为 `wake.wav`（legacy 兜底时保存它自己捕获的唤醒段），把 VoiceIO 采集的**完整指令**保存为 `command.wav`，再写 `meta.json`（时间、模式 kws/legacy/manual、转写、STT 的 vadUsed/fallbackUsed/silence 等诊断、时长/字节数；答案稍后由主进程补上 `answer`/`answerAt`）。手动点麦克风（无唤醒词）时只保存 `command.wav`，`source:'manual'`。
- 每次**情景学习/反例**：除了原有声学特征，还把当时的**原始 PCM 保存为 `learning/<id>/clip.wav`** 和 `meta.json`（sampleKind、scenario、特征帧数等），方便以后复盘模板为什么相似度低、继续调模型。
- 位置与结构：`%APPDATA%\Siri\voice-history\interactions\<UTC时间戳-随机>\{wake.wav?, command.wav, meta.json}` 与 `%APPDATA%\Siri\voice-history\learning\<id>\{clip.wav, meta.json}`。WAV 为 16 kHz 单声道 16-bit PCM；每条约几十到几百 KB。默认最多保留 **200 次交互 + 100 条学习录音**，超出删最旧；设置里有“已保存 n 次 · m 条学习 · x MB”。
- 控制：设置新增「语音历史」分区，开关「保存本机语音历史」（默认开）、「打开历史文件夹」（也在托盘菜单）、「清空历史」（二段确认；只删 `voice-history`，不动声学特征/TTS/短语）。关闭后不再保存新录音（已有文件保留）；清空后计数归零。语音历史写入失败只记日志，不影响回答/唤醒。旧的 `kwsProfile.personal` 特征仍保留；原始录音只在 `voice-history`，关闭/清空可控。
- **范围与隐私**：只保存“成功唤醒后的交互”和“学习/反例录音”，**不是 24 小时录环境**；误唤醒但没说话、没叫醒的尝试不会进历史（只有未通过噪声防护的指令如果已触发 STT，会保存指令录音和 `The.` 文本，正好用于排查）。所有文件只在本机，**不上传、不进 Git、不进 DOCK、不进 `.tmp` 以外测试归档**；`docs`/DOCK 只说明路径。不要分享 `%APPDATA%\Siri\voice-history`、`state.json` 或 `.dsh` 登录态。
- 相关后端：`main/core/voice-history.cjs`（WAV 头/存储/清理/上限）、`kws-worker` 的 `wakeStart(...,{history})` → 接受唤醒时返回 `wakeAudio`（主进程截获，renderer 不接触）；VoiceIO 的 `transcribe` 带 `source:'command'` 触发落盘；`getSettings.voiceHistory`、`setVoiceHistoryEnabled`、`clearVoiceHistory`、`openVoiceHistoryFolder`。测试见 `tests/settings/voice-history.test.mjs`、`tests/e2e/voice-history.mjs`（真 Electron + 真 KWS worker + 真 STT：12 断言覆盖 wake.wav/command.wav/meta/回答/学习 clip/关闭不存/重开/清空）。

### 体积与跨机部署

- 可运行包 `dist\Siri-win32-x64` 约 **378.6 MB**（397,007,847 bytes；其中 Siri 自己的 `resources\app` 只有约 **10.8 MB**，其余主要是 Electron 运行时）；源码+文档证据约 109 MB（`docs\proofs` 验收截图/证据约 92 MB，纯程序/测试/脚本约 17 MB）；开发依赖 `node_modules` 约 415 MB 只用于开发/打包。公开仓库只有源码、测试、合成夹具与证据，不含 dist、依赖、你的 state/历史录音。
- 另一台 Windows 机台不是只拷一个 exe：需要 `dist\Siri-win32-x64` 整个目录 + Node.js 24 + DeepSeek Harness（含 `sherpa-onnx-node`、本机 DSH 登录态）+ 约 230 MB 的 SenseVoice 模型缓存；详细步骤、环境变量、可选 DOCK 与迁移注意见 **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**。

### Siri 2.6 验收（2026-12-29；lead 最终实测）

| 项目 | 结果 |
| --- | --- |
| 2.6 后端单测（lead 重跑） | settings **22/22**（30.0s；voice-history 3 + wake-personal 6 + TTS 8 + KWS 校准 5）；phrases 19/19；skills 72/72；wake/VAD/KWS **28/28**；kws-worker 7/7 |
| 界面预览（lead 重跑 + voice-dev 最终） | settings **68/68**（lead 80.7s；含语音历史开关/计数/二段清空、inconsistent 提示、320px）；旧预览 57/57；motion 68/68；bridge 11/11；mic-recorder **8/8**（voice-dev 最终；lead 有一次真实 fake-mic 仅收 768ms 的时序偶发，产品未改，独立重跑/最终通过） |
| 真实 Electron 设置（lead） | **24/24**（90.0s，0 pageErrors；getSettings 基线 165ms、previewStart 6913ms、normalNarrationStart 7760ms、kwsResumeAfterLearning 3574ms、recallAfterHide 230ms；4 分区；打开设置释放 KWS 麦克风并计数增长，关闭后新建 capture；学习/TTS/三短语动作；voiceHistory 默认开 0 计数） |
| 真实 Electron 语音历史（lead） | **12/12**（12.9s；真实 KWS worker + 真 STT：`wake.wav` + `command.wav` + `meta.json`、answer 附加、学习 `clip.wav`（RIFF/WAVE）、关闭不存/重开恢复/清空两树；renderer 从不接触 `wakeAudio`） |
| 噪声幻觉防护（lead 预览真实路径 + voice-dev） | `The.`/`The。`/大小写标点、a/an/uh/um/hmm/mm/you 等单字、`silence`、VAD 无语音的 ≤4 字符非中文 fallback 碎片 → 不提交 DSH，只提示杂音并恢复 listening；正常中文与「停」等短英文命令不被拦；VoiceIO 指令带 `source:'command'`。未用真人复现 The. 声学样本，真人复测待用户 |
| 唤醒三模式（lead） | `wake.mjs` **kws 15/15、legacy 13/13、fallback 13/13**（fallback 自动重试计数 0；三种模式均真实转写「现在几点了？」并答时间）；`wake-launch-e2e` 11/11；`kws-state` 9/9（re-enable 512ms）；`kws-bargein` 7/7（TTS 冻结 57→57）；`wake-launch-main` ok |
| 语音/回归全链路（lead） | active-listen normal 12/12、soft 12/12；autohide ok（面板 3306ms / 光珠 3418ms）；full ok（65.0s）；memory ok（83.6s，重启/冷重启上下文保留）；motion ok（30.3s）；lead 2.6 E2E 共 15 个步骤全部 exit=0、0 pageErrors |
| 故障注入恢复（voice-dev） | 真实 `track.onended` → legacy 172ms → 约 **1.85s** 自动恢复新 KWS（**10/10**）；`getUserMedia` active/maxActive 全程 1；新 detector feeding 恢复；legacy 生命周期 **8/8** |
| 2.6.0 打包（lead） | `Siri.exe` **2.6.0**；dist **378.6 MiB**（397,007,847 bytes），`resources\\app` **10.8 MiB**（11,362,830 bytes），含 `voice-history.cjs` 与 KWS 模型；无用户 state/voice-history/录音/密钥 |
| 打包版验收（lead） | `packaged.mjs` ok（DSH 答上海 + 语音答北京，errors=0）；`packaged-kws.mjs` **14/14**（打包 KWS 模型 + AudioWorklet、真实唤醒、转写「现在几点了？」并答时间）；`packaged-settings.mjs` **11/11**（2.6.0；真实学习只把特征存 kwsProfile，原始 `clip.wav` 43068 bytes RIFF/WAVE 存 voice-history；清空有效；TTS 保存回读；KWS resumed feeding） |
| 旧 2.5 state 自动升级（线上首次启动） | 升级前 `personal.active=true/gate=.56/8 正例`，无 `voiceHistory` → 2.6.0 启动后 `active=false/gate=null/8 正例与 stats .512/.534 保留`；`voiceHistory={enabled:true,maxInteractions:200,maxLearning:100}` 且两目录创建、0 文件；`sessionId`/`motionPreset=gentle`/TTS/短语保留；再启动幂等 |
| DOCK（lead） | 测试 **29/29**（11.3s）；只重启 `DSH-Personal-Portal`（旧 PID 13152 → 新 PID 7520），health **2.0.0**，工具 10 / 服务 10 / 任务 28，3080 未触碰；Chrome 1440×1000@2 真实入口 0 pageerror / 0 console error，2.6 文案齐全、截图更新；live **ok=true**：Siri 2.6.0 5 进程，KWS ready .15/18（loadMs 4080），无新 fallback/wake error |
| 归档 | 源码/测试/文档（含证据）同步到公开仓库的 `siri` 与 `dock-portal`；不包含 `.tmp`、真实录音、`state.json`、依赖、dist、密钥 |

**边界（请你知道）**：真实嗓音下的修复效果仍需你本人复测；你的 8 条旧样本差异过大，2.6 自动停用了个人门控（样本保留），建议在「Siri 设置 → 语音唤醒」按提示清空重录；23:51–23:55 的 4 条 The. 原音与 8 条学习原音在旧版未保存，无法找回；语音历史只保存成功唤醒后的交互与学习/反例录音，不是 24 小时环境录音；噪声防护是保守拦截，不保证所有噪声/口音；新机部署未在第二台 Windows 机器演练。证据索引见 [docs/proofs/README.md](docs/proofs/README.md)，部署步骤见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 2.5：让 Siri 学你的叫法、听固定短语，旋转也更顺（历史）

2.4 的“重新读 Siri”只是让你按固定脚本读 5 遍「Siri」再读两句普通话，然后在固定的 18/19 个发音和 5 个阈值里挑一组；它既没有学你的嗓音，也只看了一次场景。用户指出：“你是要学习我在不同情况下读的 Siri……要尽可能把各种情况都获取到，你要学习我读 Siri 的方式，不是按照你的方式训练我。”2.5 把唤醒学习改成**本机声学模板学习**，把固定短语做成**真正会执行的短语动作**，并重做光珠旋转的起步。

### 让 Siri 学我的叫法（不再规定读法）

- **情景卡采集，不再固定朗读**：设置里不再要求“读 5 遍”。现在是 9 张情景卡：平常叫一声、小声叫、隔远一点、着急时叫、慢一点叫、刚睡醒叫、提高音调、有背景声时叫、走动着叫。每种情况都可以自然叫一声「Siri」，想录几次录几次；不用一次录完，可以分多次、在不同时间补录。界面显示已学 n 句、覆盖 x 种情况，以及离激活还差什么。
- **门槛**：至少 **3 个正例、覆盖 2 种情况** 后才开启个性化判别。每录一句，本机提取 13 维 MFCC 特征序列（逐句倒谱均值方差归一化），再用**子序列 DTW（动态时间规整）** 和已学的你的叫法比对。“你”的样本之间越相近、别人的声音越不像，门限就越稳。
- **两级唤醒**：通用的 sherpa-onnx KWS 仍是第一级候选器；个性化学成后，候选阈值自动从当前保存值降到 **0.10**（多听一些轻声/模糊的候选），再由本机个人相似度门限决定是否真的唤醒——只有像你的叫法才会叫醒。没学时默认仍是原来的 **0.15 / 18 个发音**。也可以另录**反例（可选）**：随便说一句不是叫它的话，或让别人／别的设备说一声「Siri」，帮它挡住别人的声音；反例只用来抬高门限，不会让门限低于正例的安全线。
- **日常继续学**：开关「日常叫醒时继续学」默认打开；只有在个性化学成、并且这次唤醒之后你确实接着发出了一条请求（约 30 秒内）时，才把那次候选的声学特征记为一条“日常叫醒”样本。误唤醒但没人接着说话、或只叫不用的那次不会入库。样本最多保留 24 条正例、12 条反例；满时先淘汰最旧的“日常叫醒”样本，不动你手录的情景样本。设置里可随时关掉或**清空已学的声音**。
- **隐私**：录音片段只在 `MicRecorder → main → kws-worker` 的内存里做特征提取，**原始 PCM 用完即丢、不写盘、不上传**。落盘的只有归一化后的 MFCC 数字序列（每条约 1–5 KB）和统计，保存在本机 `state.json` 的 `kwsProfile.personal`（设置界面只拿得到不含特征的摘要）。它**不是重新训练神经网络 KWS，也不是声纹身份识别**；学的是你在不同情境下“怎么叫 Siri”的声学形状，效果取决于你补了多少种情况，需用你自己的真实声音检验。
- 后端的旧 `kwsCalibrate` 阈值校准接口保留以兼容旧数据与测试，但设置界面主流程已改为上述学习；2.4 保存的阈值/轮次不会被清掉，清空个人样本只清个人特征。

### 固定短语动作：退下会真的退下，也可自定义

- 心语幕底部齿轮／托盘「Siri 设置…」→ **短语动作** 分区。内置三个安全动作：**退下 · 隐藏助手**、**打开 Siri 设置**、**开始新对话**。每个动作列出一组短语，可删、可加自己的、可恢复默认；固定整句匹配（忽略大小写／空格／标点，可带“吧／啦／呀／啊／嘛／哦／呗”等语气尾词），不是模糊子串匹配；后端严格校验中文报错（空、纯标点、过长、超量、同动作重复、跨动作冲突等），每条 1–24 字、每动作最多 24 条、合计最多 60 条。默认的“退下”类已占满 24 条，想加自己的可先删一条或恢复默认。
- **“退下”的完整链路**：说“退下／先这样／没事了／你可以走了…”等默认短语 → 主进程先于其它本地技能/DSH 命中 → 返回专属答复「好的，我先退下。」→ 界面按你的朗读设置把这一声说完 → 等语音真正结束（或无语音时文字停留片刻）后，调用强制隐藏把**整个 Siri（面板 + 光珠窗口）** 淡出隐藏；不要求自动隐藏已开启，面板展开或正开着设置时也能隐藏。之后喊 **Siri**、托盘「Siri 设置…」或渡口 DOCK「唤出 Siri」都能召回。旧的 `identity.skill` 只回应不隐藏的 bug 已修。
- **打开设置**：说“打开设置／Siri 设置”等 → 应答并打开心语幕的设置层；**新对话**：说“新对话／重新开始”等 → 主进程重置 DSH 会话、取消在途请求，界面清空可见会话并应答「好，我们重新开始。」。自定义短语优先于通用技能与 DSH，所以可以覆盖普通指令；本版只绑定这三个助手安全动作，不开放任意命令/脚本绑定。

### 光珠旋转：累计相位，不再“起步被踢一脚”

- 旧实现把旋转角直接算成 `已经运行的绝对时间 t × 当前转速系数（p.spin / swirl）`；状态从待机切到聆听、思考、说话时系数在上升，角度却重新乘绝对时间，角速度就额外挨了一脚，运行越久越夸张；切动画速率也会突变。2.5 把轨道头、星尘、花瓣、声纹丝、射线等所有自转改成**逐帧累计相位**（`相位 += 角速度 × 步长`），绝对时间只留给呼吸/闪烁等周期项。
- 角速度本身也平滑缓入缓出；四档“动画速率”（标准 1.0×、舒缓 1.4×、很慢 1.9×、极慢 2.8×）现在同时缩放**旋转稳态速度与加减速过程**，运行中切档不跳相位，也不会让“开启很久后第一次转”变得比刚启动更猛。CSS 的弹出/墨入/提示音等待节奏仍照旧；`prefers-reduced-motion` 仍是独立短降级，不随倍率放大。
- 预览动效测试新增了连续帧断言：在 t≈10s 与 t≈1000s 做同样的状态切换，响应一致；状态切换首帧角速度与相位连续无尖峰；1.4/1.9/2.8× 的旋转稳态速度按倍率放慢，起步 t50/t90 与峰值加速度也随倍率更舒缓。

### Siri 2.5 验收（当前，2026-12-28；lead 亲自重跑）

| 项目 | 结果与证据 |
| --- | --- |
| 预览设置（重写） | `node src/renderer/.preview/settings-test.mjs` → **51/51**（lead 49.4s；0 pageerror/console error）：9 情景卡/旧向导消失、3 正例激活、重复场景再录、反例、失败重试、取消清理、autoCollect off/失败回滚/on、清空二段确认不动 TTS/短语、短语默认/新增/空白/同动作重复/跨动作重复/超长/删除/恢复默认/保存/后端错误保留草稿/未保存离开守卫、mock 下退下等应答结束才隐藏/openSettings 不截断/newConversation 只留唯一应答、嵌套 data.action 无效、320px 无横向溢出并完成一次学习录音。截图 `docs/proofs/settings-25-01…09-*.png` + `settings-25-test-results.json`。旧预览 57/57（99.8s）、动效 68/68（39.8s）、bridge 11/11（4.3s）、录音器 8/8（6.5s）。 |
| 后端单测 | `tests/settings/wake-personal.test.mjs` **5/5**（约 18s，含真实 KWS worker 集成）；旧 TTS 8/8、kws-calibrate 5/5、kws-worker 7/7、唤醒/VAD/detector 27/27 仍过；`tests/phrases/*` **19/19**、`tests/skills/*` **72/72**。合成 TTS 夹具（Huihui 3 语速正例 vs Zira/David 假声）：intraMin 0.722、gate 0.632，Zira/David 0.534/0.477 被拒；真实 worker wakeStart `threshold=0.10/profileThreshold=0.15/personalActive=true/personalSamples=3/personalGateThreshold=0.632`；Huihui 接受并返回模板、Zira/David 拒绝且 keyword 为空；autoCollect=false 仍门控但无模板；无 personal 时恢复 .15 无门控；门控 2–12ms（首次提取冷启动约 2.5s）。**均为离线合成夹具，不代表真实用户准确率。** |
| 光珠动效 | `motion-test.mjs` **68/68**（原 51 项保留+17 项旋转连续帧断言）：9 条自转通道逐帧累计相位，源码中无 `t×spin/speed` 旋转项。t≈10s 与 t≈1000s 响应差 **0**；状态切换首帧最大 ΔrealOmega 0.001156 rad/s、最大相位二阶差 8.03e-4 rad、全程最大单帧 ΔrealOmega 0.0482 rad/s；thinking 稳态 ringHead realOmega 1.0/1.4/1.9/2.8× = 3.1964/2.2831/1.6823/1.1415 rad/s；idle→thinking t50 483/700/950/1400ms、t90 1183/1650/2250/3333ms、峰值加速度 3.3103/1.6887/0.9171/0.4223 rad/s²；运行中 1.0↔2.8 切档无相位跳变，速度 0.16s 缓动到新稳态；reduced-motion 恒 0.18/0.74795（不随倍率）；无头采样 60.0fps。`regress-2.5-motion.json` ok。 |
| 真机设置 E2E | `tests/e2e/settings.mjs`（`SIRI_E2E_TAG=lead25`）**24/24**，lead 114.5s（voice-dev 另两轮 90–100s 同过；timings：getSettings 3196ms、preview 13162ms、normal narration 12432ms、kws resume after learning 4619ms、recall after hide **101ms**；0 错误）。真实 2.5.0 main/services/worker：getSettings 14 Edge+3 本机、9 场景、3 动作（hide 24/op 4/new 5）；设置打开真实 KWS 冻结；TTS local/Huihui/1.08/+4/0.8 三处一致并真实试听/普通时间问答朗读；注入 SAPI Siri PCM 三次 normal/soft/far → personal active、gate 0.78、candidate 0.10、covered 3；反例 1 条；autoCollect off→on 持久化；关闭设置后真实 KWS 新 wakeStart `personalActive=true, personalSamples=3, threshold=0.10, profileThreshold=0.15, profileUpdatedAt==backend updatedAt`，feeding 恢复约 4.6s（含 worker 重建/机器负载）。真实短语：“打开设置”应答在设置打开后继续真实播完（121756 bytes/2536ms/GainNode .8）；“开始新对话”只留唯一 assistant 回复、无重复 newSession；“退下”真实朗读 2491ms，播放期间 `pendingDismiss=hide:waiting/hidden=false`，结束后才 hidden，主进程 hidden=true/expanded=false，真实 wakeDetected 召回并答“现在几点了？”。证据 `e2e-settings-25-results.json` + `e2e-settings-25-01…08.png`。 |
| 受影响回归（全部重跑） | `wake.mjs` ok：模式 kws，captureOpen→keyword 2000ms、距夹具说完 271ms、ack 56ms、chime 490ms、guard 215ms（activeGuard 218）、onWake→开麦 728ms，本地 time 作答；`active-listen normal` ok（+370ms、guard 205ms、ack 30ms、chimeToStart 720ms）/`soft` ok（+372ms、guard 204ms、ack 54ms、chimeToStart 716ms）；`wake-launch-e2e` ok（injected→landed 7864ms、expand→capture 144ms）；`wake-launch-main` ok；`kws-state` ok（reEnable 597ms；on/off/pending/TTS 抑制/静音无假唤醒）；`kws-bargein` ok（思考中 feed +8、裸唤醒打断取消原问、TTS 冻结 82→82、之后恢复）；`motion` ok；`autohide` ok（面板 3263ms、光珠 3534ms、总空闲 6797ms）；`full` ok（71.5s）；`memory` ok（83.0s；relaunch/冷重启上下文与会话保持）。全部 0 pageerror；原始 `docs/proofs/regress-2.5-*.json`。备注：autohide/full/memory 这三个旧脚本不带 `--user-data-dir`，会与仍在运行的生产 Siri 抢 Electron 单实例锁；首次批次因此启动即退出。停掉生产 Siri（DOCK power.set off，正好为升级）后逐项重跑，全部通过；其余 8 组在 Siri 运行时已通过。 |
| 打包版 2.5.0 | `dist\Siri-win32-x64\Siri.exe` **2.5.0**、**378.5 MB**；包内含 `src/voice/wake-personal.cjs`、`src/main/automation/phrases.cjs`、`settings.cjs`、`kws-worker.mjs`、`orb.js`、`settings-ui.js`、`models/kws`。`packaged-kws` **ok**（isPackaged 2.5.0；启动→listening 2186ms、capture→keyword 2094ms、距说完 365ms、ack 55ms、chime 490ms、guard 203ms（active 205ms）、onWake→开麦 715ms；阈值 .15/18、kws.log ready、本地 time 作答、0 pageerror；`e2e-packaged-kws-2.5-results.json`、两图）；`packaged.mjs` **ok**（40.5s，DSH 答上海 + 语音答北京、0 错误；`e2e-packaged-2.5-results.json`）。`packaged-settings.mjs` **ok 10 断言**（12.5s）：打包版齿轮打开设置、真实 getSettings 2.5.0 / 14 Edge+3 本机 / personal inactive 0 正例 0 反例 autoCollect true candidate 0.1 min 3/2 / 9 场景 / 3 动作默认 24-4-5；真实打包 `kwsLearnSample` 注入 16k SAPI「Siri」→ frames 58、positives 1、covered 1、inactive、state.json `kwsProfile.personal.positives[0].data` 仅特征且无 pcm/audio 字段；`kwsResetPersonal` → positives 0；`setTtsSettings` edge/云希/1.05×/+2Hz/110% 写 state 并回读；Esc 只关设置、KWS 以基础 .15/18 恢复；0 pageerror。证据 `e2e-packaged-settings-2.5-results.json`、`packaged-settings-2.5.png`。 |
| DOCK 线上 2.5.0 | DOCK 文案/README 2.5 同步（dock-dev；DOCK 版本仍 2.0.0、行为未改、tests 未改）；`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` **29/29**（首跑 1 例既有登录限速时序偶发失败，立即复跑全过）。只重启 `DSH-Personal-Portal` 加载新 catalog：health **2.0.0**、dashboard **10/10/28**、3080 未动；Chrome 无头生产入口 `dock-proof` **ok**、0 pageerror / 0 console error；Siri 卡含 `让 Siri 学我的叫法`/`短语动作`/`自转同步慢放` 与所有旧关键词，截图 `dock-siri-running.png`/`dock-siri-service.png` 更新，`dock-proof-results.json`/`dock-live-results.json` 为 2.5 数据。`dock-live` **ok**：`power.set off` → Siri 0 / task Disabled；`on` → Running、4→5 进程、静默 autostart +1；`=== Siri 2.5.0 starting`（15:22:19.030Z）→ KWS ready（阈值 0.15 / 18 / **loadMs 4369**，`kws.log` 2324 bytes）→ brain 握手 **12667ms**（15:22:32.429Z）；`siri.launch` 单实例，flight 15:22:35.269Z→15:22:41.448Z（delay 70 + duration 6080，landed +1，5 进程）；state 保留 session `session-683b8042bda1427ca1d92062e5493099`、motionPreset slow、wakeEnabled true、autoHideEnabled true、autoSpeak true、旧 kwsProfile（threshold .15/base/18、rounds 1）与 TTS 默认；自动补齐 `phraseSettings` 默认（hide 24/op 4/new 5）、kwsProfile 无 personal；启动后 main.log 0 新错误，Siri 5 进程/task Running。 |
| 边界 / 待你亲测 | ① 新唤醒学习用合成 TTS 夹具验证算法与全链路，**没有用你的真实嗓音在新界面里录过**；请亲自在设置里用 9 张情景卡自然叫几声（≥3 句且 ≥2 种情况激活），再看识别是否更懂你；效果取决于补录的情境，不满意可继续补录/加反例/清空。② `personal.template → personalTemplate → 下一条真实 ask 落盘 daily` 的 renderer 透传与 main 钩子已实现并有单测/预览覆盖，但真机 E2E 未通过真实声学命中触发这条日常样本链路；日常开关往返与模板提取已真机验证。③ 真机设置 E2E 用注入夹具 PCM 驱动真实 worker；真实麦克风录音器由 Chrome fake-mic 8/8 覆盖。④ 在线 Edge 试听沿用 2.4 后端探针与 mock，真机 E2E 只用本地 SAPI。⑤ 新唤醒模型只学“叫 Siri 的声学形状”（MFCC+DTW 模板），不是神经网络再训练/声纹；更多样本不等于绝对准确。⑥ 自动隐藏/全链路/记忆旧脚本需在无生产 Siri 运行时跑（共用 Electron user-data-dir）；产品本身不受影响。 |

## 2.4：设置中心——重新读 Siri 的自动校准，以及能换的朗读驱动（历史）

用户要求“这些功能需要重新做出设置界面：1，自动训练唤醒语音，就像是强化学习那样；还要有重新读 Siri 设置；2，朗读的驱动需要可以设置修改，这个声音太拉了。先设置这两。后面我再想想。你要是想加，你也加一定也行。这个就是我为什么要让你把前面的框架给定好。” 2.4 把设置做成心语幕内可扩展的 **Siri 设置** 层：底部工具栏的齿轮「Siri 设置」，以及托盘菜单「Siri 设置…」，都打开同一个设置面板（520×700 内滚动；Esc 只关设置、不收起心语幕；焦点进出与无障碍标签完整；后续加设置只需注册新分区，不需要改壳层）。

### 语音唤醒 · 自动校准

- **打开设置或校准录音期间，KWS 自动暂停喂流**（不会和录音抢麦、不会自触发）；关闭设置后自动以新 profile 重新 `wakeStart` 恢复监听（真机 E2E 实测恢复 4–19ms，且 `wakeStart` 返回的 `profileUpdatedAt` 与保存的 `updatedAt` 完全一致）。原有唤醒/心语幕/自动隐藏/排队逻辑不变。
- **状态卡**显示：引擎（`sherpa-onnx-kws`）、当前阈值、关键词数/变体、最近校准时间、第几轮、命中 x/y、误唤醒、奖励分、平均延迟；未校准时显示默认 **0.15 / 18 个发音**。主按钮是「重新读 Siri」（未校准时「开始校准」），随时可再读一轮，`rounds` 递增。
- **三步向导**：① 用平时叫它的方式自然说 **5 遍「Siri」**（每遍停约 1 秒；最长约 14–15 秒，可提前点「读完了」）；② 再说 **两句普通句子**（例如「今天天气怎么样？」「打开记事本」，最长约 10 秒）；③ 本机逐组试听评估（UI 明示约 20–40 秒；真机两次实测 16.8 秒与 32.2 秒）。录音用 `getUserMedia` + 16 kHz `AudioContext` → PCM16，显示进度、计时与能量条；权限/设备/取消都有中文提示与清理。
- **自动校准的规则（本机、按奖励选优）**：后端在 `src/voice/kws-worker.mjs` 中按能量把两段录音切成语音段，对候选（原有 18 个发音 × 阈值 0.10 / 0.12 / 0.15 / 0.18 / 0.20；若原发音覆盖不到 80% 再追加 19 个发音的 `sir` 前缀变体）逐组按生产同样的 128 ms 连续流试听。**命中一个 Siri 语音段 +2，普通句里误唤醒 −4，额外误命中 −1**；只考虑 **0 误唤醒** 的配置；优先命中多、误唤醒少、额外命中少、阈值更接近当前默认，最后才选变体。命中率低于 50%、普通句里也触发、完全没识别到等情况会**拒绝并保留旧设置**，中文提示重读。快速路径通常只需 5 组（约 20 秒）。**这不是神经网络在线强化学习，也不是声纹识别**；它是用你刚读的真实声音做本地自动评估/搜索，按结果选参数，反复重读会累积轮次与历史（`state.json.kwsProfile` / `kwsProfileHistory`）。**原始人声只在内存里处理，不上传、不写盘、不归档**；只保存阈值、变体、统计与时间。少量个人样本不代表对所有口音/噪声都准确。
- **结果与生效**：成功时显示「命中 5/5，误唤醒 0；已应用阈值 0.15（第 1 轮）」等结果，可「完成」或「再读一次」；关闭设置后下一声 Siri 使用新阈值/变体。默认值仍是 2.3.1 的 0.15 / 18 个发音；2.3.1 的真实声音校准（连续流 0.20 命中 3/5 → 0.15 命中 4/5）与“思考中可再喊 Siri 打断”保持有效，2.4 将阈值/变体改为可由个人 profile 覆盖。
- 真机 E2E（真实主进程/真实 KWS/真实校准后端，夹具 PCM 注入录音器）实测：**5/5 命中、0 误唤醒、阈值 0.15、评价分 +10、平均 186ms、第 1 轮**；`getSettings.wake` 与 `state.json.kwsProfile` 一致；关闭设置后新 `wakeStart` 带同一 `profileUpdatedAt`。真实 Chrome 假麦克风另验证真实录音器可采集 16 kHz PCM16、提前结束、取消释放与权限拒绝提示。

### 朗读驱动（TTS）

- **为什么加**：今日 04:44 的日志里，Edge 在线语音失败后自动回退到了 Windows 本机 `Microsoft Huihui Desktop`，声音很机械，所以用户说“这个声音太拉了”。现在设置里可直接换驱动、换音色、调语速/音调/音量并试听。
- **朗读方式**三档：`自动`（在线 Edge 神经音色优先，失败时回退本机语音）；`仅在线神经`（只用 Edge 神经音色，失败不朗读，**不再悄悄降级**成机械声）；`本机语音`（离线 Windows System.Speech，音色取决于已安装语音）。默认仍为“自动”。
- **音色**：14 个已核实的 Edge 中文神经音色——晓晓、晓伊、云健、云希、云扬、云夏、晓北（东北）、晓妮（陕西）、曉臻 / 曉雨 / 雲哲（台湾）、曉曼 / 曉佳 / 雲龍（粤语）；以及从本机枚举的 SAPI 声：慧慧（中文女声）、Zira（英女）、David（英男）。默认 `zh-CN-XiaoxiaoNeural`。实测在线云希合成 2.9 秒成功，本机慧慧（离线）合成成功（冷启动约 9 秒）；真实 Electron 里用慧慧试听 236,416 字节并播放，关闭设置后的普通「现在几点了？」问答也按保存的驱动与音量真实朗读。
- **可调参数**：语速 0.70–1.30×（默认 0.93×）；音调 −20..+20 Hz（仅在线神经音色，本机模式禁用并注明）；朗读音量 0.50–1.50×（WebAudio GainNode，默认 1.00×；普通朗读与试听都生效）。音调/音量滑杆实时显示数值；本机模式仍可用语速与音量。
- **试听 / 保存 / 恢复默认**：「试听」用当前**草稿**设置合成并播放（不保存、不受“朗读·关”影响，可停止）；「保存设置」写入 `state.json.tts` 并立即用于之后的朗读（`getSettings` 回读一致，`publicConfig().tts` 同步）；「恢复默认」把草稿还原为默认值（再保存）；改动未保存有标记；保存/试听/分析防重复点击，报错显示中文提示；关闭设置或收起面板会停止试听。旧 state 无需迁移：缺少 `tts` 时按旧 `voiceName` 生成默认（自动/晓晓/慧慧/0.93×/+0Hz/1.0×）。
- **仍然独立的音频问题**：系统当前把声音输出送到「Remote Audio」（远程桌面音频）。如果远程桌面客户端没有开启声音回放，换什么音色都听不到；Siri 设置不会更改 Windows 默认输出设备，DOCK 也不参与设置/朗读引擎。另：仅在线模式需要网络，Edge 超时/失败会直接报错，不再回退慧慧——想稳中有退路就选“自动”。

### 架构与扩展点

- `src/main/core/settings.cjs`：TTS 三个模式/14 个在线音色/默认值与校验、`normalizeKwsProfile` 与候选变体表；`state.json` 新增 `tts`、`kwsProfile`、`kwsProfileHistory`（`defaultState` 与 boot 自动补齐/归一化）。
- `src/main.cjs` 新增 IPC：`getSettings`、`setTtsSettings`、`ttsPreview`、`kwsCalibrate`；`speak` 使用已保存 TTS 设置；`wakeStart` 带上已保存 profile；`info()` 增加 `kwsThreshold / kwsVariantSet / kwsCalibratedAt`；托盘新增「Siri 设置…」并发送 `{kind:'openSettings'}` 事件（起飞中会排队到落地）。`SpeechService` 按 `mode/edgeVoice/localVoice/rate/pitchHz` 调 `tts.mjs`，并新增 `listLocalVoices()`（`src/voice/list-sapi-voices.ps1` 枚举，缓存）。`KwsService` 增加 `wakeStart(profile)` 与 `calibrate()`；`kws-worker.mjs` 按 profile 懒重建 spotter（2–3 秒，仅配置变化时）并实现本机校准。
- Renderer：`services/mic-recorder.js`（真实 16k PCM16 录音/取消/清理 + MockMicRecorder）；`services/settings-ui.js`（可 `registerSection` 的设置壳、唤醒状态卡/三步向导、TTS 草稿/试听/保存/恢复、焦点管理、diag）；`app.js` 集成 settings 状态、`openSettings` 事件、Esc 优先关设置、设置打开时暂停 KWS、关闭后恢复并刷新 profile、普通朗读传音量；`voice.js` 的 `playAudio(bytes,{volume})` 加 GainNode。API 详见 `src/renderer/API.md` §9.7–9.8，设计见 `src/renderer/DESIGN.md` §9。

### Siri 2.4 验收（历史）

| 验证 | 结果 |
| --- | --- |
| 后端单测 `node --test tests\settings\*.test.mjs` | **13/13 通过**（`tts-settings.test.mjs` 8/8：默认/旧 state 升级、三模式与 14 在线/3 本机声音、严格校验中文报错、语速/音调/音量边界、profile 归一化；`kws-calibrate.test.mjs` 5/5：合成 5×Siri + 3 句普通句自动切 5 段/≥3 段，候选阈值 0.10/0.12/0.15/0.18/0.20，5/5 命中 0 误唤醒，平局选 0.15，profile 可重载，不同变体重建 19 关键词，静音/缺段/超长/错误采样率被拒；约 29s） |
| 既有 KWS/唤醒单测 | `kws-worker.test.mjs` **7/7**（0.15、18 关键词、7 正例、16 负例 0 误触）；wake/detector/VAD 合计 **27/27** 仍通过 |
| 设置预览专项 `src\renderer\.preview\settings-test.mjs` | **31/31**，0 pageerror/console error：打开/关闭/Esc/焦点、唤醒卡、完整校准正向 + 错误/重试/再校准 rounds、未知/加载失败态、TTS 三模式/音色/滑杆/未保存标记/试听/保存/恢复默认、320px 无横向溢出；截图 `docs/proofs/settings-01…09-*.png`、`settings-test-results.json` |
| 录音器预览 `mic-recorder-test.mjs` | **8/8**：Chrome 假麦克风真实 `getUserMedia` → 16 kHz PCM16（约 1024ms/32768 bytes）、提前 stop、cancel 清理、权限拒绝中文映射、MockMicRecorder 不调用 getUserMedia；`mic-recorder-test-results.json` |
| 旧预览回归 | `test.mjs` **57/57**、`motion-test.mjs` **51/51**、`motion-bridge-test.mjs` **11/11**（新增齿轮/设置层/320 紧凑底栏后重跑） |
| 真实 Electron 设置 E2E `tests/e2e/settings.mjs` | **24/24**（lead 重跑约 47s，独立 state）：真实 `getSettings`（14 Edge + 真实枚举 3 本机声音）；齿轮打开设置 **604ms**；设置打开后真实 KWS `suppressed=true/feeding=false/holding=true`，450ms 内 `wakeFeedCount` 冻结；试听草稿 → 真实本地慧慧 synthesize 4093ms 并 `VoiceIO.playAudio`（GainNode 0.8）、不保存；保存后 `getSettings.tts` 与 `state.json.tts` 三处一致；关闭后普通「现在几点了？」问答用保存设置真实朗读（约 4.7s 同步合成），随后 KWS 恢复（约 3.1s 后）；主进程 `openSettings` 事件打开设置并再次暂停 KWS；真实校准向导 5×Siri 12.476s + 3 句普通句 10.25s → analyzing 16.803s（总 19.388s；另一次高负载 32.17s）→ 5/5、0 误唤醒、阈值 0.15、base 18、reward +10、186ms、rounds 1 → 写入 `kwsProfile` → 关闭设置后 8ms 内新 `wakeStart` 带同一 `profileUpdatedAt`；0 页面/控制台错误。证据 `docs/proofs/e2e-settings-results.json`、`e2e-settings-01…10.png`；原始 `.tmp` 结果 4 处一致。 |
| 设置/朗读后端实测 | 本机 SAPI 枚举 3 个（David/Zira/Huihui）；本机慧慧离线合成成功（首次约 9–19s），在线云希/Edge 合成成功 2.9s；未强行断言在线分支在每次 E2E 中成功（网络波动），由真实预览 + 独立 TTS 测试覆盖 |

| 受影响的既有 E2E（2.4.0 全重跑） | `wake.mjs` **ok**（阈值 0.15，capture→关键词 2097ms、距「Siri.」+368ms、ack 38ms、chime 490ms、guard 202ms、onWake→开麦 718ms、本地 time 作答、0 错误）；active-listen normal **ok**（+323ms、guard 213ms）与 soft **ok**（+325ms、guard 206ms）；`wake-launch-e2e` **ok**（injected→landed 9715ms、expand→capture 106ms）；`wake-launch-main` **ok**；`kws-state-e2e` **ok**（on/off 重建、pending/TTS 抑制、无假唤醒）；`kws-bargein-e2e` **ok**（思考中 feed +10、裸唤醒打断并取消原问、TTS 冻结 59→59、之后恢复）；`autohide` **ok**（3372ms/总空闲 6747ms）；`full` **ok**（77.7s）；`motion` **ok**；`memory` **ok**（80.2s）。全部 0 pageerror；原始 `regress-2.4-*.json`。2.3.1 的 legacy/fallback、agent-action、skills-live 对应模块未改动，沿用上轮通过基线；本轮未单独重跑那三项 |
| 打包版 2.4.0 | `dist\Siri-win32-x64\Siri.exe` **2.4.0**，**378.3 MB**；包内 `settings.cjs`、`list-sapi-voices.ps1`、`settings-ui.js`、`mic-recorder.js`、`models/kws` 均在。`packaged-kws` **ok**（`isPackaged:true`、2.4.0、阈值 0.15/18、kws.log ready；启动到 listening **1752ms**、捕获开启→关键词 **2095ms**（距「Siri.」+366ms）、ack 40ms、chime 490ms、guard 205ms（活跃 209ms）、onWake→开麦 718ms；「现在几点了？」午后作答，0 pageerror；证据 `e2e-packaged-kws-2.4-results.json`、`packaged-kws-2.4-*.png`）。`packaged.mjs` **ok**（2.4.0、DSH 答上海 + 语音答北京、0 错误；`e2e-packaged-2.4-results.json`）。新增 `tests/e2e/packaged-settings.mjs` **ok / 8 断言**（`e2e-packaged-settings-results.json`、`packaged-settings-2.4.png`）：齿轮打开设置层；打包 main 的 `getSettings` 返回 2.4.0、**14 个 Edge + 3 个真实枚举本机语音**（David/Zira/Huihui；包内 PS1 生效）、默认 wake .15/18/base；`setTtsSettings` 草稿 edge/云希/1.05×/+2Hz/110% 写入 state 并回读一致；Esc 只关设置、veil 保持展开、KWS 恢复 feeding；0 错误。**旧 state 升级**：线上 2.3.1 旧 state 首次用 2.4.0 启动自动补 `tts` 默认与 `kwsProfile:null`，保留原 session、motionPreset=slow、wakeEnabled=true |
| DOCK 2.4 同步与线上 | DOCK 测试 **29/29**（最终 README/catalog 后复跑）；只重启 `DSH-Personal-Portal`（3080 未动），health **2.0.0**、dashboard **10/10/28**；真实 Chrome 无头 0 pageerror / 0 console error，Siri 卡/服务卡显示 2.4 文案（`Siri 设置` / `自动校准` / `朗读驱动`，旧关键词与四档动画/默认很慢 1.9× 保留），截图 `dock-siri-running.png`、`dock-siri-service.png` 已重拍，`dock-proof-results.json`/`dock-live-results.json` 为 2.4.0 数据。`power.set off` → Siri.exe=0/任务 Disabled；`on` → task Running、Siri **5 个进程**、静默 autostart +1；`=== Siri 2.4.0 starting`（05:46:59Z）→ **KWS ready**（threshold 0.15 / keywords 18 / **loadMs 2995**，`kws.log` 1791 bytes）→ brain 就绪握手 **10010ms**；`siri.launch` 单实例“重新唤出…不会打开第二个实例”，`launch flight begins→landed` `delay:70+duration:6080`（05:47:12.608Z→05:47:18.764Z，landed +1），仍 5 进程；state 保留原 session（session-c7c25f2…）、`motionPreset=slow`、`wakeEnabled=true`。DOCK 不参与设置/校准/朗读引擎 |
| 边界 / 说明 | 校准向导的真机测试用测试录音器注入 5×Siri 12.476s + 3 句普通句 10.25s（驱动真实后端）；真实麦克风由 Chrome 假麦克风录音器测试覆盖；**lead 没有替你在线上用真人麦克风点「重新读 Siri」**，你可以自己点。在线云希 preview 2.9s 成功、本机慧慧离线成功；真机 E2E 的试听/普通朗读用本机慧慧以免网络波动。今晨“Edge 失败→慧慧机械声”现在可换神经音色或选「仅在线神经」规避；默认仍「自动」会回退。系统默认输出仍是 Remote Audio，远程桌面客户端没开声音回放时换音色也听不到 |

## 2.3.1：按你的真实声音校准，并可在它思考时再叫醒它

2026-12-28 凌晨，用户反馈“我现在喊 Siri，它不响”，并主动读了 5 遍「Siri」给 Siri 校准。实际用 Electron 的 `getUserMedia`（与 Siri 相同的 16 kHz / 单声道 / echoCancellation+noiseSuppression+autoGainControl，输入设备为 `Default - Remote Audio`）录了 37.4 秒：5 次「Siri」，每次后接一句「今天天气怎么样？」。

- **用真实声音测旧设置**：用当时生产的 18 个关键词、按生产相同的 128 ms 分块把整段录音连续喂入（不切段、不中途重置），旧阈值 **0.20 只命中 3/5**（第 1、2、4 次；第 1 次以 `x ī r uì`，即“西瑞”这个中文近音命中），第 3、5 次漏检。这与线上日志吻合：01:52:47 那次唤醒就是 `xirui`。
- **2.3.1 的改动**：默认阈值从 **0.20 降到 0.15**（18 个关键词、score 2.0、maxActivePaths 4、单线程 CPU 均不变）。同一段真实录音变成 **4/5 命中**（第 1–4 次；命中时刻 10.11 / 16.51 / 20.74 / 23.94 秒，约在每次「Siri」说完后 0.1–0.36 秒）。**第 5 次仍然漏检**（SenseVoice 听成 `Sly.`；更低阈值与一批额外发音变体也没有匹配上）。**16 个固定负例 + 同一段录音里的 6 段非唤醒声音（5 句「今天天气怎么样？」与开头环境声）在 0.15 下 0 误唤醒**。这仅是你这 5 次录音的结果，不是对任意口音 / 噪声的准确率保证；额外加 `S IH1 R` 等前缀在连续流里没有比原 18 个关键词的 4/5 更好，所以没有改词表。
- **思考时可以再叫醒**：日志显示 01:52:49 它收到一句被误转写的“不想。”后，DSH 想了 **73 秒**才回答；那段时间以及之后的朗读/墨入期间 KWS 都被抑制，所以你这时再怎么喊 Siri 都不会响应。2.3.1 起，它在**等待大脑（warming / thinking、显示思考气泡）时继续听唤醒词**；这时再喊 Siri 会立即展开并**取消上一问**，重新进入聆听。真正**朗读与展示答案（revealing / speaking）时仍暂停唤醒**，防止它听见自己的声音；录音 / 转写 / 等待唤醒命令时也照旧暂停。
- **2.3.1 实测**：新增 `tests/wake/kws-bargein-e2e.mjs` **ok**——思考中 KWS 持续喂流（1.1 秒内 `wakeFeedCount +9`），此时裸唤醒能打断并取消原问题（原问题不再产生回答）；TTS 朗读期间 `wakeFeedCount` 冻结（51→51），朗读/展示结束后自动新建流恢复；0 pageerror。`tests/kws/kws-worker.test.mjs` 在阈值 0.15 下 **7/7**（7 正例、16 固定负例 0 误触）；`tests/e2e/wake.mjs` 默认 KWS、`tests/wake/kws-state-e2e.mjs`、`packaged-kws.mjs`（**2.3.1**）与 `packaged.mjs` 都重新通过。
- **如果还是完全没声音**：系统当前把输出送到「Remote Audio」（远程桌面音频）。这与唤醒是两回事：请检查远程桌面客户端是否开启声音回放；或者告诉我，我可以把默认播放设备切到本机 Realtek 扬声器（远程端可能就听不到了）。
- 证据：`docs/proofs/kws-user-voice-calibration.json`（只保存测量与识别文本，**不归档原始人声录音**）、`kws-bargein-results.json`、`e2e-wake-results.json`、`kws-state-results.json`、`e2e-packaged-kws-results.json`。

## 2.2（历史）：动画速率可调，默认再慢一档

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
| 说 **「Siri」** | 默认由专用本地声学关键词检测（KWS）唤醒；听到短轻音并等铃后约 200ms，再说命令或问题。灵珠隐藏 / 仅心语幕收拢 / 正在起飞时都能排队唤醒 |
| 先说「Siri」，听到轻音后说命令 | 默认 KWS 只负责唤醒：等铃响 + 约 200ms 耳保护后自动开始采集命令（如「打开记事本」「现在几点」）。仅当 KWS 失败回退旧 ASR 唤醒时，才可一口气说「Siri，打开记事本」 |
| 开始菜单 / 桌面 → **Siri** | 完整启动仪式：星火诞生 → 弧线飞向右上角落定（默认很慢 1.9×：6.46s 飞行 + 0.80s 起势，约 7.26s；可在“动画速率”换档） |
| 托盘光珠（左键） | 唤出 / 收拢；右键含新对话、自动朗读、语音唤醒、空闲自动隐藏、**动画速率（四档）**、重新浮现、退出 |
| `Ctrl + Alt + L` / `Ctrl + Alt + Space` | 全局唤出 / 收拢，光珠隐藏时也有效 |
| 渡口 DOCK → **Siri** | 启动、唤出、运行状态、登录自启总开关；DOCK 2.0 第 10 件工具 |
| 心语幕 | 打字或点麦克风；`Enter` 发送、`Shift+Enter` 换行、`Esc` 收拢；底部选「动画速率」；关闭自动朗读只显示文字 |

**可以这样说**

- 先说 **「Siri」** → 听到短轻音结束，等约 200ms 耳保护后自动开始聆听。
- 听到轻音后说 **「现在几点」** → 本地即答。
- 听到轻音后说 **「打开记事本 / 打开设置 / 打开计算器 / 打开微信」** → 常见应用走本地快速通道。
- 听到轻音后说 **「帮我打开电脑上的字符映射表」** → 本地不认识这个程序，交给 DSH；DSH 用自己的 `pwsh` 工具真的打开它。
- 听到轻音后说 **「打开哔哩哔哩 / 搜索 明天天气」** → 浏览器 / 搜索快速通道。
- 听到轻音后说 **「用一句话介绍杭州」** → DSH 回答；继续追问会记得上下文。
- 听到轻音后说 **「关闭记事本」** → 本地安全关闭只允许记事本 / 计算器 / 画图 / 任务管理器；其它关闭请求由 DSH 判断并执行。
- 仅旧 ASR 兜底唤醒（KWS 不可用或强制 legacy）时：可一口气说「Siri，打开记事本」等；默认 KWS 路径不等同一口气指令，请先说「Siri」→ 听轻音 → 说命令。

## 听觉与说话

### 语音唤醒到底怎么做的？

一句话：**2.3 默认由专用本地声学关键词模型（KWS）直接听声学帧匹配唤醒词，不再先把空闲唤醒的音频转写成文字；旧的 VAD → SenseVoice ASR → 文本近音匹配只作为 KWS 不可用时的兜底。**

1. **声学采集**：Renderer 用 WebAudio + AudioWorklet 采集麦克风 16k PCM、单声道约 128ms/帧；默认 `AcousticWakeDetector` 持续采集，按序调用主进程 `wakeStart`（新建 / 重置唤醒流）与 `wakeFeed`（16k PCM16 分块，单块 ≤4s）。
2. **专用 KWS（默认）**：主进程 `KwsService` 把音频转发给独立 Node 子进程 `src/voice/kws-worker.mjs`，由 `sherpa-onnx-node` 的 `KeywordSpotter` 在 CPU 上单线程流式解码。模型是离线随包携带的 `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`（chunk-8 int8，约 5.5MB）；关键词表 `models/kws/keywords.txt` 共 18 个中英文发音变体（`siri` 5、`hi_siri` 2、`hey_siri` 2、`xili` 4、`sirui` 2、`sili` 2、`xirui` 1）。它直接匹配音素 / 声学模式，不生成文字，因此不会出现“先转成 `The.` / `.` 再匹配失败”的问题；空闲时不再跑 240MB 的 SenseVoice。
3. **为什么必须单独进程**：本机 `sherpa-onnx-node` 在同一进程同时创建 `OfflineRecognizer` 与 `KeywordSpotter` 会原生崩溃 `0xC0000409`；把 KWS 放进独立 worker 后，空闲唤醒的常驻进程里只有 KWS 小模型。检测到关键词后 worker 立即 `reset` 唤醒流；主进程返回 `{keyword,tokens,timestamps,startTime,audioMs,ms}`，Renderer 进入 `onWake`。
4. **命中之后**：主进程仍然处理飞行 / relaunch 排队（落地补发）；`showOrb` → 发送 `wake` → 展开心语幕。Renderer 响约 0.49s 的短轻音，**等铃响结束 + 约 200ms 耳保护**后才用 VoiceIO 采集命令；PCM 交本地 SenseVoice 转写后，走本地快速通道或 DSH。提示音隔离、折叠态唤醒、起飞排队、朗读 / 思考期间抑制等逻辑沿用 2.1–2.2。
5. **旧 ASR 兜底**：若 KWS 启动 / 加载失败、worker 退出或 IPC 报错，自动回退旧 `WakeWordDetector`（`services/wake.js`）：自适应能量 VAD 切音 → SenseVoice 转写 → `matchWakeWord` 在句首匹配 89 个近音写法 / 20 个问候前缀，并对 `serious` / `西里尔` / `斯里兰卡` 等误触做负向保护。兜底模式仍可一口气说「Siri，打开记事本」；`window.__siriForceLegacyWake = true` 可强制切换测试。旧路径的 2.1 门限、收尾与提示音修复仍保留。
6. **固定样本实测**：`node --test tests\kws\kws-worker.test.mjs` → 7/7 通过（约 8.5s）；7/7 正例全部命中对应 label，16 个负例在这些固定样本上 0 误触；128ms 分块 RTF≈0.07，worker 冷加载≈2.2s。研究期阈值扫描 0.10–0.20：正例 7/7、负例 0 误触；0.25 会漏。只见于这些固定样本，不代表任意口音 / 噪声 / 远场都“100% 准确”或“永不误触”。

- **提示音与命令采集**：短轻铃约 0.49 秒；铃响后约 200ms 才开始采集命令，避免把提示音录进去（旧版把提示音转成“日本。打开记事本。”的句首杂音）。主动聆听同样保留自适应 VAD、轻声门限、约 0.9s 静音收尾与最长 16s 限制；KWS 唤醒与命令采集 / STT 是两段独立流程。
- **抑制与保护**：主动聆听 / 转写、思考、朗读、墨入、待执行的唤醒命令期间暂停唤醒检测；朗读结束后 800ms 冷却并清空缓冲。朗读中的打断目前用点击 / `Esc` / 热键。
- **隐私 / 开关**：麦克风音频只在内存与本机 worker 之间流转，不上传云端；KWS 模型离线随包。托盘「语音唤醒「Siri」」可随时关闭；关闭会立即释放麦克风并持久化。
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
├─ services/        window.service · brain.service · stt.service · kws.service · speech.service
├─ automation/      SkillRegistry · IntentRouter · Launcher/System · 用户技能热加载
├─ skills/          identity · time · app · web · system（lib/text.cjs 语音容错）
├─ brain.mjs        DSH SDK stdio 桥（Node 子进程）
└─ voice/           SenseVoice worker / KWS worker（独立进程）/ TTS / WAV / 重试回退
models/kws/         离线 KWS 模型（encoder/decoder/joiner/tokens/keywords，约 5.5MB，Apache-2.0）
Renderer src/renderer/
├─ services/wake-kws.js 默认 AcousticWakeDetector：持续采集 → 串行喂 KWS；启动/连续失败时回退旧 ASR
├─ services/wake.js     旧 WakeWordDetector（ASR + 文本近音匹配），KWS 不可用时兜底
├─ voice.js         PCM 采集、自适应 VAD、TTS 播放、振幅分析
├─ orb.js           灵珠 Canvas（诞生/呼吸/状态平滑随 motionScale）
└─ app.js           状态机、心语幕、墨入与 --m-* 时长、动画速率选择、提示音/开麦时序、自动隐藏
```

详细职责、状态机、IPC、故障隔离、扩展点与安全边界见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)；写技能见 [docs/SKILLS.md](docs/SKILLS.md)。

| 路径 | 内容 |
| --- | --- |
| `src/main.cjs` + `src/main/core` + `src/main/services` | 内核、配置与动效预设、服务容器、窗口 / 大脑 / STT / KWS / TTS 服务、唤醒排队、旧会话迁移 |
| `src/main/automation` + `src/skills` | 意图路由、语音容错、向 DSH 让渡、本地电脑操作技能；用户技能放 `%APPDATA%\Siri\skills` |
| `src/renderer` | 心语幕与唤醒前端（含 `API.md`、`DESIGN.md`、`services/wake-kws.js` 默认声学唤醒检测、`services/wake.js` 旧 ASR 兜底） |
| `src/brain.mjs` + `patches/siri-agent.patch.yml` | DSH 会话桥、Siri 桌面智能体预设 |
| `src/voice` | 本机语音识别、KWS 独立 worker（`kws-worker.mjs`）、自然语音合成、离线回退 |
| `models/kws/` | 离线 KWS 模型与关键词资产（encoder/decoder/joiner、tokens、keywords、LICENSE；Apache-2.0，约 5.5MB） |
| `tests/` | 技能、唤醒（含 `tests/kws/` KWS worker）、语音、大脑、动效、端到端、记忆、DSH 实操、打包版测试 |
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
- 开发调试：`npm start`；路径可用 `SIRI_STATE_DIR`、`SIRI_WORKSPACE`、`SIRI_DSH_REPO`、`SIRI_NODE`、`SIRI_BRAIN_PERMISSION_MODE` 覆盖；KWS 可用 `SIRI_KWS_DIR`、`SIRI_KWS_THRESHOLD`、`SIRI_KWS_SCORE`、`SIRI_KWS_MAX_PATHS` 等覆盖（详见 `models/kws/README.md`）。强制回退旧 ASR 唤醒：在 renderer 设置 `window.__siriForceLegacyWake = true` 后重新开启语音唤醒（仅测试 / 排障）。
- 测试用时长覆盖：`SIRI_MOTION_PRESET`（normal/gentle/slow/slowest，临时覆盖本次动效档位；旧 E2E 固定 normal 以保持确定性）、`SIRI_FLIGHT_MS`、`SIRI_FLIGHT_DELAY_MS`、`SIRI_RELAUNCH_BIRTH_MS`、`SIRI_RELAUNCH_FLIGHT_MS`、`SIRI_AUTO_HIDE_PANEL_MS`、`SIRI_AUTO_HIDE_ORB_MS`、`SIRI_ORB_FADE_MS`、`SIRI_WAKE_ENABLED`、`SIRI_AUTO_HIDE_ENABLED`、`SIRI_SKILL_DRY_RUN` 等。
- 日志：`%APPDATA%\Siri\logs\`（`main.log`、`brain.log`、`stt.log`、`kws.log`、`renderer.log`、`skills.log`）；状态：`%APPDATA%\Siri\state.json`。KWS 专属日志是 `kws.log`。

### 渡口 DOCK（2.0.0）

DOCK 第 10 件工具 **Siri**（`id: siri`）已同步为 2.3 文案（默认 KWS 声学唤醒、旧 ASR 仅兜底、新交互与 `kws.log` 指引）：工具卡主按钮「启动 Siri / 唤出 Siri」调用 `siri.launch`；总开关 `power.set {target:"siri"}` 开 = 启用 `DSH-Siri` 并经任务静默启动，关 = 停用登录自启并结束 Siri 自己的进程树。DOCK 只负责启动 / 唤出、进程与自启，不碰 KWS 引擎、模型、阈值或识别逻辑；DOCK 自身版本保持 2.0.0，行为与 2.0–2.2 一致。详见 `D:\zjc20\Documents\deepseek\portal\README.md` 第 18 章。

## 排障

| 现象 | 看这里 |
| --- | --- |
| 喊 Siri 没反应 | 托盘右键确认「语音唤醒『Siri』」已勾选；Windows 麦克风隐私允许桌面应用；先看 `logs\kws.log` 是否有 `KWS ready`（模型名 / threshold / keywordsCount / loadMs）与 KWS 启动 / 退出 / 超时错误，再看 `logs\main.log` 是否出现 `wake detected` / `wake queued during launch`；若 KWS 报错，Siri 会自动回退旧 ASR 唤醒并写 `renderer.log`。首次 KWS 加载约 2.2 秒（固定样本 worker 测量）；旧 ASR 回退首次加载约 3–5 秒。 |
| 说完「Siri」紧接着说命令，没执行 | 2.3 默认 KWS **只负责唤醒**：请先说「Siri」→ 听到轻音结束 + 约 200ms 耳保护后 → 再说命令。只有旧 ASR 兜底（KWS 失败或 `window.__siriForceLegacyWake = true`）时才支持一口气说「Siri，打开记事本」。看 `logs\kws.log` 是否 `KWS ready`、`logs\main.log` 是否 `wake detected`、`logs\stt.log` 是否识别到命令。 |
| 刚启动/正在飞入时喊 Siri | 2.1 起不再忽略：语音唤醒会排队，落地后展开并响轻音；随后再说命令（2.3 默认 KWS）。命令转写仍需 SenseVoice ready（看 `logs\stt.log`）。 |
| 问完要等几秒才听到 DSH 回答 | DSH 是真实智能体。冷启动约 10–40 秒；带工具调用的首问约 15–25 秒；之后通常几秒。本地即答不走这条慢路径。 |
| 说“打开记事本”没出现窗口 | 看 `logs\skills.log` 的 handled/deferred；2.1 本地失败会交 DSH，`main.log` 应有 `routed to local fast path` 或 `local fast path deferred to DSH` → `routed to DSH desktop agent`。 |
| 说打开某个程序，DSH 问确认或没执行 | 破坏性操作（删除/关机/卸载/结束进程等）按人设先复述确认；普通打开程序应直接执行。看 `logs\brain.log` 的完成记录与 `~/.dsh/sessions/` 的 `tool/call`。 |
| 光珠消失了 | 空闲自动隐藏（默认面板 12s 后收拢、光珠再过 45s 消失）。喊 Siri、按 `Ctrl+Alt+L`、点托盘即可；可在托盘取消。 |
| 动画还是太快 / 想自己调 | 打开心语幕，底部「动画速率」选「标准 / 舒缓 / 很慢 / 极慢」；或托盘右键 → 动画速率。默认「很慢 1.9×」；「标准」就是 2.1 的旧节奏。选择写入 `%APPDATA%\Siri\state.json` 的 `motionPreset`，重启保持；自动隐藏等待、唤醒识别与提示音不受影响。 |
| DSH 一直“正在唤醒” / 报登录失效 | 看 `logs\brain.log`；确认 DSH Web GUI 与账号登录可用；可点新对话或重启 Siri。 |
| DSH 回答里出现命令/路径/英文 | 人设明确要求不要把工具名、路径、命令读给用户；可在 `patches/siri-agent.patch.yml` 收紧人设后重启。 |
| DOCK 卡片或服务页仍是旧文案 | 重启 `DSH-Personal-Portal` 任务；确认 `/api/health` 2.0.0、`DSH-Siri` 由当前 `scripts\install.ps1` 注册。 |

## 验证与截图

> 2.3.1 的校准、思考中打断与重测见上；以下是 2.3.0 初版验收表，关键项已在 2.3.1 重跑并更新数值。2.2 验收保留为历史；证据目录见 [docs/proofs/README.md](docs/proofs/README.md)。

### Siri 2.3 验收（历史）

| 验证 | 结果 |
| --- | --- |
| KWS worker `node --test tests\kws\kws-worker.test.mjs` | **7/7 通过**，约 **9–11s**：KWS 资产 / 18 条关键词与 tokens 校验、`KwsService` 独立子进程启动、正例、负例、`wakeStart` 重置再检出、非法音频 / 采样率 / 超大块拒绝、模型缺失时启动失败可触发回退 |
| 正例（7 段固定夹具） | **7/7 命中对应 label**：SAPI 男声「Siri.」、英文「Hi Siri…」、中文「西礼…」等（含 `hi_siri` / `hey_siri` / `xili`、active-listen 循环） |
| 负例（16 段固定夹具） | **在这些固定样本上 0 误触**：静音、旧「日本」误触夹具 2 段、普通中英语音 4 段、上游模型自带的 9 段中文 / 英文测试语音 |
| 性能（worker） | 128ms 分块喂入 **RTF≈0.07**；worker 冷加载≈**2.2s**；研究期阈值扫描 0.10–0.20：正例 7/7、负例 0 误触；0.25 会漏。以上不代表任意口音 / 噪声 / 远场都 100% 准确或永不误触 |
| 2.3.1 用户真实声音校准（37.4 秒，5 次「Siri」+ 5 句普通问句） | 旧 0.20：**3/5** 命中；新 **0.15：4/5** 命中（第 5 次仍漏，ASR 听成 `Sly.`）；16 固定负例 + 6 段同录音非唤醒声音 **0 误唤醒**；详见 `docs/proofs/kws-user-voice-calibration.json`（不入库原始人声） |
| 思考中打断 `tests/wake/kws-bargein-e2e.mjs` | **ok**：大脑思考（显示气泡）时 KWS 持续 `feeding`（1.1s 内 `wakeFeedCount +9`）→ 再喊 Siri 立即展开进入聆听、`pendingWake=null`，原 DSH 问题被 `cancel` 且从未回答；TTS 朗读时 `suppressed/holding`、`wakeFeedCount` 冻结 51→51，朗读/展示结束后自动新流恢复；0 pageerror |
| 渲染层与回归单测 | `kws-detector.test.mjs` **7/7**（串行有界队列、命中只唤醒一次并停喂、suppress→resume 新流、disable 释放/重建、wakeStart reject、单次失败容忍/连续两次回退）；旧唤醒/VAD 合计 **27/27**；技能 **71/71**；TTS/语音 **34/34**；动效配置 **6/6**；预览 `test.mjs` **57/57**、`motion-test.mjs` **51/51**、`motion-bridge-test.mjs` **11/11** |
| 默认 KWS 真机 E2E `tests/e2e/wake.mjs` | **ok（2.3.1 阈值 0.15 重测）**：隐藏启动 + 假麦克风 `active-listen-loop.wav` → `sherpa-onnx-kws` 阈值 0.15、18 关键词、16k AudioWorklet，**捕获开启→关键词 2096ms（距夹具「Siri.」说完约 +367ms）**，ack 30ms、chime 请求 3ms；轻铃 **490ms**，铃后 **202ms** 请求开麦（实际捕获 205ms）、onWake→开麦 724ms → VoiceIO 转写「现在几点了？」（无“日本/The/.”）→ 本地 time 作答；面板展开且只开一次采集，0 pageerror。KWS 只负责裸唤醒，不再保证同一句带命令 |
| 旧 ASR 兜底 E2E `SIRI_WAKE_E2E_MODE=legacy\|fallback` | **都 ok**：`__siriForceLegacyWake=true` 强制 `legacy-forced`（旧 89 词/20 问候、470/3800/260 时序）；故意缺 `SIRI_KWS_ENCODER` 让 worker fatal → `wakeStart` reject → 自动 `legacy-fallback`（reason 记录）→ 旧 ASR 仍醒来并捕获「现在几点了？」本地作答；chime 490ms、guard 201/220ms，0 pageerror |
| 主动聆听正常 / 轻声 `tests/voice/active-listen-e2e.mjs` | **normal + soft 都 ok**：KWS 唤醒距夹具「Siri.」说完约 +393ms（soft +475ms）；chime 490ms、guard 211/206ms、实际捕获活跃 218/209ms；轻声命令段 16% 振幅（RMS≈0.012）也准确转写并由 time 作答，提示音不混入命令 |
| 托盘启停与忙时抑制 `tests/wake/kws-state-e2e.mjs` | **ok**：wake off 释放麦克风/AudioContext、`framesSeen/wakeFeedCount` 冻结；wake on 重新 `wakeStart`、开麦并恢复 feeding（621ms）；思考/TTS 朗读时 `suppressed/holding`、`feeding=false`，真实 TTS 期间仅 `framesSeen` 增长、`wakeFeedCount` 不变；TTS 结束+reveal 后自动新建流恢复；silence 夹具 0 假唤醒、无 fallback、0 pageerror |
| 飞行 / 展开期间排队 | renderer `wake-launch-e2e.mjs` **ok**：早到裸唤醒跨过旧 2.6s guard，飞行中保持 pending 并暂停喂流，`injected→landed 9593ms`，落地展开→采集 **238ms**。主进程 `wake-launch-main.mjs` **ok**：长飞行中 KWS 采集中注入裸唤醒 → `wake queued during launch`（transcript `Siri`）→ `waitedMs=6665` 后 `launch landed; delivering queued wake` → 面板展开、轻铃、主动聆听、DSH 答「北京。」；0 pageerror |
| 受影响的既有 E2E（2.3 重跑） | `autohide` **ok**（面板 3698ms 收拢、总空闲 7154ms 后光珠隐藏、模拟裸唤醒后展开聆听）；`motion` **ok**（四档动效/持久化）；`full` **ok**（起飞/本地/DSH/朗读/主动语音/relaunch）；`memory` **ok**（relaunch 与冷重启保持会话）；`agent-action` **ok**（DSH 真正打开 Character Map 可见窗口）；`skills-live` **ok**（空闲复跑：打开并关闭 Notepad 真实窗口；整套并发时曾因 Windows 延迟创建窗口失败一次） |
| 打包版 `tests/e2e/packaged.mjs`、`packaged-kws.mjs` | **两者都 ok（2.3.1 重测）**：`dist\Siri-win32-x64\Siri.exe` **2.3.1**、378.1 MB（较 2.2 约 +5.3 MB）；`isPackaged:true`，`resources/app/models/kws/` 含 encoder/decoder/joiner、tokens、keywords、LICENSE；常态 DSH 答上海 + 语音答北京 0 错误。**打包版真 KWS**：`getStatus` 的 `kws=true / kwsModel=sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20 / kwsState=ready`，`kws.log` 有 `KWS ready` 与 `loadMs`；启动到 listening **1774ms**、捕获开启→关键词 **2130ms（距夹具「Siri.」说完约 +401ms）**、ack 13ms、chime 490ms、guard 205ms（实际活跃 207ms）、onWake→开麦 717ms；「现在几点了？」本地 time 作答，0 pageerror，未走旧 ASR；阈值 0.15 |
| DOCK 同步与线上（2.3.1） | DOCK 测试 **29/29**；仅重启 `DSH-Personal-Portal`，health **2.0.0**、dashboard **10/10/28**；真实 Chrome 无头访问生产入口 0 pageerror / 0 console error，Siri 卡/服务卡仍为运行中 / 登录自启已启用，截图 `dock-siri-running.png`、`dock-siri-service.png` 已重拍。`power.set off` 后 `Siri.exe=0`、任务 Disabled；`power.set on` → `DSH-Siri Running`、Siri **2.3.1** **5 个进程**、静默 autostart +1、`main.log` 出现 `=== Siri 2.3.1 starting`（18:36:48Z）；主日志与 `kws.log` 均见 `KWS ready`（**threshold 0.15 / keywords 18 / loadMs 2608**，`kws.log` 748 bytes）；brain 就绪握手 **9557ms**。`siri.launch` 单实例唤出，重新浮现 `delay:70 + duration:6080`（18:37:01.817→18:37:07.975Z，landed +1），仍 5 进程；线上 state 保留原 `sessionId`（session-40652a…）、`motionPreset=slow`、`wakeEnabled=true`。证据：`dock-live-results.json`、`dock-proof-results.json` |

### Siri 2.2 验收记录（历史）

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
