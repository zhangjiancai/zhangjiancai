# Siri语音验收结果

> **2.1 更新（2026-12-27 晚，当前有效）**：既有 TTS/STT 基线在本轮重新跑过 **34/34**；新增唤醒/主动聆听回归：唤醒 + VAD 单测 **20/20**（`tests/wake/wake-match.test.mjs`、`tests/wake/wake-vad.test.mjs`、`tests/voice/voice-vad.test.mjs`）；`active-listen-e2e` 正常与 **轻声（RMS≈0.012，正常 16% 振幅）** 通过（轻铃 490ms、铃后约 206–210ms 开麦、转写「现在几点了？」无杂音）；`wake-launch-e2e` 通过；主进程完整飞行排队回归 `tests/e2e/wake-launch-main.mjs` 通过（唤醒在飞行中排队、落地后补发、DSH 答北京）；`tests/e2e/wake.mjs` 转写「中国的首都是哪里？」→ DSH 答北京，带命令唤醒不开主动采集。根因与修复见项目根 `README.md` 与 `docs/ARCHITECTURE.md` §5；下方为 2.0 的 STT/TTS 基线记录（仍有效）。

- 日期：2026-12-27（Asia/Shanghai）
- 环境：Windows / Node `v24.22.3`；普通 Node 子进程运行原生模块，未把原生 addon 加载进 Electron。
- STT 运行时：DSH 已安装的 `sherpa-onnx-node@1.13.8`（实际路径 `C:\Users\zjc20\deepseek-harness\packages\experimental\speech-to-text-sensevoice\node_modules\sherpa-onnx-node`，pnpm 符号链接，实测可绝对路径 `require`）。
- STT 模型：`C:\Users\zjc20\.dsh\speech-to-text\sensevoice\models\sensevoice-onnx\model.int8.onnx`（239,233,841 B）、同目录 `tokens.txt`（315,894 B）；VAD `…\models\silero\silero_vad.onnx`（1,807,522 B）。
- TTS 运行时：`msedge-tts@2.1.1`（lead 已在 `siri/package.json`/`node_modules` 安装）；离线 `powershell.exe` 5.1 + `System.Speech`，本机实际可用中文女声 `Microsoft Huihui Desktop`。
- 最终验收命令：在 `siri/` 下 `npm run test:voice` → **34/34 全部通过**（退出码 0）。机器当时有其他渲染/构建任务在并行跑，冷启动和 PowerShell 耗时比空闲时偏高；下表是这次通过时的实测值，并注明了空闲时的典型值。
- 原始记录：[output/test-report.json](output/test-report.json)、[output/test-run.log](output/test-run.log)；生成的音频：[edge-zh.mp3](output/edge-zh.mp3)、[fallback-zh.wav](output/fallback-zh.wav)、[edge-escaped.mp3](output/edge-escaped.mp3)。

> 快速结论：SenseVoiceSmall 对 System.Speech 合成的 **「今天天气怎么样」正确转写为「今天天气怎么样？」**（全角问号是模型补的标点；去标点规范化后与目标完全一致）。自然 TTS 首选 Edge 晓晓（实测 MP3 29,808 B、2.18 s），断网/失败可回退离线 SAPI 慧慧（WAV 153,278 B、3.95 s）。Windows Shell 实际识别两文件为 MP3 File / WAV File 并读出了时长、采样率、声道、比特率。

## 1. 测试方法

`tests/voice/voice-test.mjs` 共 34 项，覆盖：

1. WAV 工具：解析 SAPI 带 18 字节 `fmt ` 扩展的 WAV、编码往返、坏输入拒绝。
2. 直接用 `RawWorker` 启动 `stt-worker.mjs`，严格解析 stdout JSON-lines：`ready`、VAD 转录、预热复测、`vad:false` 整段解码、短句、低音量、英语、静音、各种错误后继续可用、EOF 干净退出。
3. 用 `STTClient` 验证主进程实际会用的 API：`start` / `transcribeWav` / `transcribe` / `transcribeBase64` / `ping` / 并发关联 / 取消 / 超时回收与自动重载 / `close`。
4. 用 `SIRI_VAD_THRESHOLD=1` 强制 Silero 不产出片段，验证「VAD 无结果时整段回退」不会丢句；再用 `idleTimeoutMs=400` 验证空闲自动卸载。
5. TTS：真实联网 Edge、SSML 特殊字符、强制离线 SAPI、`timeoutMs=30` 自动回退、`fallback:false` 抛错、AbortSignal 取消、输入校验、重试工具的成功/耗尽/退避中取消、临时目录清理。
6. 用 Windows Shell 属性处理器（`Shell.Application` → `ExtendedProperty('System.Media.Duration')`、`System.Audio.EncodingBitrate`、`System.Audio.SampleRate`、`System.Audio.ChannelCount`、`System.ItemTypeText`）扫描刚生成的新 MP3/WAV 文件。脚本在每轮开始先删除旧音频产物，避免旧文件造成假通过。
7. 全中文语音夹具均由 Windows System.Speech 合成、16 kHz / 16-bit / 单声道（`scripts/voice/make-fixtures.ps1`）。主线用 Huihui Desktop；英语夹具用 Zira Desktop。

## 2. STT 实测结果

| 检查 | 实际输出 / 结果 | 耗时（最终验收，负载偏高） | 备注 |
| --- | --- | --- | --- |
| worker 加载就绪 | `{"type":"ready","engine":"sensevoice","model":"SenseVoiceSmall-int8","vadAvailable":true,"threads":2,...}` | ready 5,395 ms；其中 `loadMs` 5,059 | 多次运行约 2.9–5.4 s（空闲探针 3.1–3.6 s）；常驻 worker 不重复加载 |
| 主句：今天天气怎么样（VAD） | **`今天天气怎么样？`**，`vadUsed:true`、`segments:1`、`fallbackUsed:false`、`audioMs:2737` | 推理 **299 ms**（roundtrip 304 ms，含 IPC） | 首次推理；此前空闲探针 131–219 ms |
| 同句第二次（常驻预热） | `今天天气怎么样？` | 推理 **221 ms**（roundtrip 225 ms） | 与首次文本一致 |
| 同句 `vad:false` 裸 PCM 整段解码 | `今天天气怎么样？` | 推理 **252 ms** | 与 VAD 文本一致 |
| 短句：你好（总音频 1,365 ms） | **`你好。`**，`vadUsed:true`、`segments:1` | **98 ms** | 没有被 VAD 误删；实际语音很短 |
| 低音量同句（SAPI Volume=8，峰值 0.0262 / RMS 0.00230） | `今天天气怎么样？`，`vadUsed:true` | 231 ms | 低音量仍识别 |
| 英语：Hello, how are you?（`language:'en'`） | `Hello, how are you?`，`vadUsed:true` | 174 ms | 顺手验证多语言提示 |
| 1 秒数字静音 | **`""`**，`silence:true`，`fallbackUsed:false` | VAD 路径 10 ms；`vad:false` 路径 0 ms | 已消除模型原本会输出的幻觉 token（探测时曾出现 `그.`） |
| 强制 Silero 找不到片段（测试专用 `SIRI_VAD_THRESHOLD=1`） | `今天天气怎么样？`；`vadUsed:false`、**`fallbackUsed:true`**、`segments:0` | 推理 1,006 ms（该 worker 加载/推理遇负载） | 证明无 VAD 分段时自动整段解码，短/弱语音不致丢句 |
| 非 16k / 非法语言 / 非 base64 / 奇数 PCM 字节 | 均回结构化 `error`：`UNSUPPORTED_SAMPLE_RATE`、`UNSUPPORTED_LANGUAGE`、`INVALID_AUDIO`、`INVALID_AUDIO` | 合计 239 ms | 错误后同一 worker 还能正常转录 |
| 非法 JSON / 未知消息类型 | `{"id":null,"type":"error","code":"INVALID_JSON",...}` / `UNKNOWN_TYPE` | — | ping 也返回 `pong`；bad input 不崩 worker |
| stdin EOF | 退出码 **0** | 68 ms | 模型原生手通常会保活进程，worker 显式 flush 后退出 |
| STTClient 启动 | `start()` ready | 3,687 ms | 独立于 raw worker 再启动一次（测试刻意多验证客户端） |
| STTClient 天气句 | `今天天气怎么样？` | 230 ms | `base64` helper 214 ms；并发「天气 + 你好」各自结果未串 |
| STTClient AbortSignal | `STT_ABORTED` / `AbortError`，随后请求返回 `你好。` | 19 ms 内在途请求被取消 | worker 继续可用 |
| STTClient 1 ms 超时 | 拒绝 `STT_TIMEOUT`；下一次请求自动重启 worker 并成功识别 `你好。` | 恢复调用总耗时 **4,493 ms**（含重新加载） | 修复了超时杀 worker 时 stdin `write EOF` 未处理异常；现在管道错误监听并安全回收 |
| STTClient 空闲卸载 | `idleTimeoutMs=400` 后 `state:'stopped', pid:null` | 观测约 580 ms 检查窗口 | 再次使用可按需重载 |

**VAD 参数（默认）**：`threshold=0.5`、`minSpeechDuration=0.25 s`、`minSilenceDuration=0.5 s`、`maxSpeechDuration=30 s`、`windowSize=512`、首段补回 `onsetPadding=0.3 s`。静音拦截：`peak < 0.002 || rms < 0.0005`。待机常驻由主进程的 `STTClient` 管理，默认 5 分钟空闲卸载，`idleTimeoutMs:0` 可一直热。

## 3. TTS 实测结果

测试文本（在线默认）：`你好，我是Siri。今天也想陪在你身边。`；离线/回退文本：`别担心，我在这里。`。

| 检查 | 结果 | 耗时 / 体积 |
| --- | --- | --- |
| Edge 在线默认（`zh-CN-XiaoxiaoNeural`，`rate:0.93`，`pitch:'+0Hz'`） | `engine:'edge-tts'`, `format:'mp3'`, `attempts:1`；MP3 帧头 `fff364c4` | **2,177 ms**，**29,808 B**（多次 1.5–2.6 s） |
| Edge 文本含 `< > & " '` | `Siri <测试> & "朋友" 你好。` 正常生成，未破坏 SSML | 1,631 ms，17,136 B（`edge-escaped.mp3`） |
| 强制离线 `{offline:true}` | `engine:'system-speech'`, `format:'wav'`, `voice:'Microsoft Huihui Desktop'`, `attempts:0`；WAV 24 kHz / 16-bit / 单声道 / data 153,232 B / 时长 3,192 ms | **3,946 ms**，**153,278 B**（多次 2.2–5.7 s） |
| `timeoutMs:30, retries:1` 自动回退 | `engine:'system-speech'`、`fallbackUsed:true`、`attempts:1`、`fallbackReason:"Edge TTS timed out after 30 ms"`；WAV 有效 | 总 **3,482 ms**（30 ms 在线预算 + 离线） |
| `fallback:false` 且 25 ms 超时 | 直接拒绝 `TTSError{code:'EDGE_TIMEOUT', attempts:1}`，不启动本地 | 35 ms |
| 在途 `AbortSignal`（60 ms 后 abort） | `TTSError{code:'TTS_ABORTED', name:'AbortError'}`，不回退本地 | 实测 63 ms 返回 |
| 输入校验 | 空文本 → `TTS_INVALID_INPUT`；坏 Edge voice（`fallback:false`）→ `TTS_INVALID_VOICE`；坏 `fallbackVoice` → `TTS_INVALID_OPTIONS` | 均为同步快速拒绝 |
| 重试工具：失败 2 次后第 3 次成功（`retries:2, retryDelayMs:15`） | `{value:{attempt:3}, attempts:3}`；调用次数 3 | 79 ms（退避 15+30 ms，含调度开销） |
| 重试工具：持续失败（`retries:2, retryDelayMs:5`） | 原错误保留且 `error.attempts===3` | 44 ms |
| 重试工具：在 1000 ms 退避中被 AbortSignal 打断 | `AbortError`，只发起过 1 次尝试 | 47 ms 返回，而非等待 1000 ms |
| 临时文件清理 | 成功/离线/超时回退/取消后，`%TEMP%\siri-tts-*` 新残余 **0**（运行前 0、运行后 0） | — |

**Windows 自身格式识别（Shell 属性处理器读取本轮刚写出的文件）**：

| 文件 | `System.ItemTypeText` | 时长 `System.Media.Duration` | 编码比特率 `EncodingBitrate` | 采样率 `SampleRate` | 声道 `ChannelCount` |
| --- | --- | --- | --- | --- | --- |
| `output/edge-zh.mp3`（29,808 B） | **MP3 File** | **4,968 ms** | **48,000** | **24,000 Hz** | **1** |
| `output/fallback-zh.wav`（153,278 B） | **WAV File** | **3,192.3 ms** | **384,000** | **24,000 Hz** | **1** |

> 这说明 Windows 的媒体属性处理器能解析这两个文件（而不只是我们检查了魔数）。本次未做也不声称人耳主观听感评分；音频已保存到 `output/` 可直接试听。离线回退只保证清晰可播，自然度不如在线神经语音。

## 4. 验收中发现并修掉的问题

1. **System.Speech 的 WAV 不是固定 44 字节头**：实际 `fmt ` 块 18 字节、`data` 位于偏移 38。`wav.mjs` 改为按 RIFF 块长度遍历并兼容奇数补位；错误/截断/非 PCM 输入给出 `INVALID_WAV`。
2. **静音幻觉**：早期用 `vad:true` 时 1 秒数字静音在 VAD 无片段后会回退整段解码，SenseVoice 输出 `그.`。加入近静音拦截（`peak<0.002 || rms<0.0005`）后，静音返回 `text:""`、`silence:true`；非静音但 VAD 无结果仍会整段回退（用 threshold=1 验证）。
3. **超时回收导致 Node 进程未捕获异常**：`child.kill()` 时 stdin Socket 异步发 `write EOF`，客户端原本没有该 error 监听，验收进程被带崩。现给 stdin/stdout/stderr 都挂管道错误监听，退出/超时统一拒绝对应 Promise；新增「超时→自动重载→成功识别」验收项。
4. **离线回退超时过紧**：并发负载下 Windows PowerShell + System.Speech 冷启动一次超过 10 s，原默认 10 s 会把离线回退也杀掉。已把 `fallbackTimeoutMs` 默认提高到 **30,000 ms**（正常 2–6 s 返回）；同时测试每轮先删旧音频，避免 Windows 格式检查误用上一轮 WAV 的假通过。
5. **Windows PowerShell 5.1 脚本编码**：无 BOM 的 UTF-8 中文注释在 `powershell.exe` 下按 ANSI 解码，测试夹具脚本首句曾因此被吞。两个 `.ps1` 现在均为 **纯 ASCII**（中文以 UTF-8 临时文件/base64 传递），根因与规避已验证。

## 5. 对外接口速查

详细说明见 [`src/voice/README.md`](../../src/voice/README.md)；接口在首次回报后已固定，后续改动只修 bug/健壮性，不改变签名。

- STT worker：`node src/voice/stt-worker.mjs`，普通 Node 子进程，JSON-lines。`ready` → 每行 `{id,type:"transcribe",pcm16base64,sampleRate:16000,language:"auto"}` → `{id,type:"result",text,ms,audioMs,vadUsed,fallbackUsed,silence,segments,language}` 或 `{id,type:"error",code,message}`。默认启用 Silero，请求可带 `vad:false`；可选 `ping` / `shutdown`，stdin EOF 退出 0。
- STT 主进程客户端：`import { STTClient, STTError } from './src/voice/stt.mjs'`；`new STTClient({idleTimeoutMs?, startupTimeoutMs?, requestTimeoutMs?, nodePath?, env?})`；`start()`、`transcribe(pcm16,{sampleRate:16000,language:'auto',vad?,timeoutMs?,signal?})`、`transcribeBase64`、`transcribeWav`（仅 16 kHz 单声道 PCM16）、`ping`、`close`。共享简写：`getSTT`、`warmupSTT`、`transcribe`、`transcribeBase64`、`transcribeWav`、`closeSTT`、`getSTTStatus`。
- TTS：`import { synthesizeTTS, synthesize, TTSError } from './src/voice/tts.mjs'`；`await synthesizeTTS(text, opts)` → `{audio:Buffer, format:'mp3'|'wav', engine:'edge-tts'|'system-speech', voice, ms, attempts, fallbackUsed?, fallbackReason?}`。默认 `{voice:'zh-CN-XiaoxiaoNeural', rate:0.93, pitch:'+0Hz', volume:100, timeoutMs:9000, retries:1, retryDelayMs:250, fallback:true, fallbackVoice:'Microsoft Huihui Desktop', fallbackTimeoutMs:30000}`；`offline:true` 强制离线；`fallback:false` 禁止回退；可传 `signal`。在线阶段总预算 9 s（含重试），超时/失败自动回退；失败且回退关闭时保留 `EDGE_*` 错误。
- 辅助：`wav.mjs` 的 `parseWav` / `extractPcm16` / `encodeWav`；`retry.mjs` 的 `runWithRetries` / `delay`。

## 6. 已知限制与注意事项

- **在线 TTS 需联网**且会把待朗读文本发到 Microsoft Edge Read Aloud；若产品要求完全离线，调用方传 `{offline:true}`，或接受失败后自动回退慧慧。断网时首次在线尝试可能先耗掉部分预算再回退，需要立即离线时请直接传 `offline:true`。
- **STT 资源不在 siri 项目内**：使用本机 DSH 缓存模型和 DSH 的 `sherpa-onnx-node`，验收环境路径写死为默认回退；迁移/打包到未装 DSH 的电脑时，需设置 `SIRI_DSH_CHECKOUT` / `SIRI_SHERPA_NODE` / `DSH_HOME` 或同步提供同版本原生包与模型文件。`msedge-tts` 已由 lead 加进 `siri/package.json`，STT 原生包未重复安装到项目。
- **STT 采样率固定 16 kHz、单声道 PCM16**；离线 SAPI WAV 是 24 kHz，适合直接播放，但不经重采样不能直接喂给 `transcribeWav`（测试用 16 kHz SAPI WAV）。非 16k 输入会得到明确错误，不会悄悄按错速率识别。
- **模型/同音字**：探索性测试「Siri，打开音乐」被 SenseVoice 转成「灵夕打开音乐。」（同音字差异）；本次必须验证的「今天天气怎么样」「你好」「Hello, how are you?」及低音量句均正确。若未来用专名/唤醒词，建议做同音/近音容错或命令白名单，不要依赖逐字完全相等。
- **未覆盖**：人耳听感评分、真实麦克风/远场噪声、连续长录音的多段切分、不同 Windows 版本/语言包的 SAPI 声音。离线回退默认假设本机有中文 SAPI 女声，并按实际选中的声音返回 `voice`。
- 测试依赖本机联网验证 Edge；若 CI 无外网，核心 STT 与离线 TTS 测试仍可跑，但 `TTS online` 项会失败（或按需仅运行离线探针；当前验收脚本未提供离线冒烟开关）。
