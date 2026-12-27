# 灵犀语音模块 · `lingxi/src/voice`

本地中文听写（SenseVoiceSmall ONNX + Silero VAD，DSH 缓存/原生包）与自然中文朗读（`msedge-tts` 晓晓神经语音，失败/离线回退 Windows `System.Speech`）。

- 验收结果与实测耗时：[tests/voice/RESULTS.md](../../tests/voice/RESULTS.md)
- 自动化验收：在 `lingxi/` 下执行 `npm run test:voice`（34 项检查，Windows 实机，联网验证在线 TTS）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `stt-worker.mjs` | 常驻 stdio JSON-lines worker，普通 Node 子进程；加载一次模型，串行推理 |
| `stt.mjs` | 主进程推荐使用的 `STTClient`：启动/预热、超时、取消、自动重启、空闲卸载、共享实例 |
| `tts.mjs` | `synthesizeTTS()`：在线 Edge TTS，重试/总超时/取消，自动离线回退；幂等清理临时目录 |
| `speak-fallback.ps1` | 离线 System.Speech 合成脚本（纯 ASCII，文本经 UTF-8 临时文件传入） |
| `retry.mjs` | 通用 Abort 感知的指数退避重试和有界等待 |
| `wav.mjs` | 无依赖 WAV 解析/编码；按 RIFF 块大小读取，兼容 System.Speech 的非 44 字节头 |

## STT：主进程用 `STTClient`

```js
// 路径从 lingxi/ 根目录解析；若代码位于 src/main.cjs，请改为 './voice/stt.mjs'
import { STTClient } from './src/voice/stt.mjs'

const stt = new STTClient()               // 懒启动；空闲 5 分钟自动卸载，0 表示一直保持热
const ready = await stt.start()           // 可在应用启动/首次按下说话时预热；resolve ready 元数据
// ready: {type:'ready', engine:'sensevoice', model:'SenseVoiceSmall-int8', vadAvailable:true, loadMs, ...}

// pcm16: Buffer / Uint8Array / ArrayBuffer，16 kHz、单声道、signed 16-bit little-endian 裸字节
const result = await stt.transcribe(pcm16, { sampleRate: 16000, language: 'auto' })
console.log(result.text)                  // 例如 "今天天气怎么样？"
// 或直接传 WAV（必须是 16 kHz 单声道 PCM16）：await stt.transcribeWav(wavBuffer)
// 或已经 base64 编码好的 PCM16：await stt.transcribeBase64(base64, opts)

await stt.close()                         // 应用退出/切换设置时；可再次 start()/transcribe() 重新加载
```

共享单例（省去传 client）：

```js
import { warmupSTT, transcribe, transcribeBase64, transcribeWav, closeSTT, getSTT, getSTTStatus } from './src/voice/stt.mjs'
await warmupSTT()
const { text } = await transcribeWav(wavBuffer)
await closeSTT()
```

**构造参数**（均可选）：`nodePath`（默认：非 Electron 用当前 Node；Electron 内自动找系统 `node.exe`，也可用 `LINGXI_NODE_PATH`）、`workerPath`、`cwd`、`env`（追加给 worker 的环境变量，如 `{ LINGXI_THREADS: '4' }`）、`startupTimeoutMs=45000`、`requestTimeoutMs=60000`、`idleTimeoutMs=300000`。

**方法**：

- `start(): Promise<ReadyInfo>`：加载模型（已有热 worker 时立即返回）。worker 异常退出后，下一次请求会自动重启。
- `transcribe(pcm16, { sampleRate?, language?, vad?, timeoutMs?, signal? })`：`pcm16` 必须偶数长度、非空。`sampleRate` 只支持 `16000`；`language` 可 `auto|zh|en|yue|ja|ko`；`vad:false` 跳过 Silero 整段解码；`signal: AbortSignal` 可取消在途请求（取消后 worker 仍可复用）。
- `transcribeBase64(base64, opts)`、`transcribeWav(wav, opts)`：同契约的便捷入口；`transcribeWav` 只接受 16 kHz 单声道 PCM16 WAV。
- `ping(options?)`、`close()`。
- 返回：`{id, type:'result', text, ms, audioMs, vadUsed, fallbackUsed, silence, segments, language}`。`ms` 为 worker 内推理耗时；`fallbackUsed:true` 表示 Silero 未检出语音后回退整段解码；`silence:true` 表示近静音被拦截（此时 `text:''`）。`text` 保留 SenseVoice 输出的标点，可能带全角问号/句号；展示/命令匹配时可按需规范化。
- 错误为 `STTError`，带 `code`：`INVALID_AUDIO`、`INVALID_WAV`、`UNSUPPORTED_SAMPLE_RATE`、`UNSUPPORTED_LANGUAGE`、`AUDIO_TOO_LARGE`、`STT_TIMEOUT`、`STT_ABORTED`、`STT_WORKER_EXITED`、`STT_CLOSED` 等。

**行为细节**：请求在单个 worker 内按行顺序执行并可并发排队；一次超时会拒绝该请求、回收卡住的 worker 并拒绝其它排队请求，下一次请求自动重载。请求取消仅丢弃响应，不会杀掉正常推理的 worker。解包后的 PCM 上限默认 4 MiB（约 131 秒；`LINGXI_STT_MAX_BYTES` 可调）。默认 Silero `threshold=0.5`、`minSpeech=0.25s`、`minSilence=0.5s`、`maxSpeech=30s`、首段补回 0.3s 起始音频；Silero 无结果且不是近静音时自动整段识别。近静音判定为 `peak < 0.002 || rms < 0.0005`，避免 SenseVoice 在纯静音上产生幻觉 token。若 Silero 模型缺失/初始化失败，仍可整段识别（`ready.vadAvailable:false`，stderr 有说明）。

## STT：直接驱动 worker（不想用客户端时）

```text
node src/voice/stt-worker.mjs
```

stdout 只输出一行一个 JSON；诊断都在 stderr。启动加载完后发：

```json
{"type":"ready","engine":"sensevoice","model":"SenseVoiceSmall-int8","precision":"int8","language":"multilingual","threads":2,"vadAvailable":true,"vad":true,"loadMs":5059,"initMs":5038}
```

每行 stdin 请求：

```json
{"id":"1","type":"transcribe","pcm16base64":"...","sampleRate":16000,"language":"auto"}
```

可选 `"vad":false` 强制整段解码。`id` 会原样回传（字符串或数字均可）；请求串行。成功返回：

```json
{"id":"1","type":"result","text":"今天天气怎么样？","ms":299,"audioMs":2737,"vadUsed":true,"fallbackUsed":false,"silence":false,"segments":1,"language":"auto"}
```

失败返回 `{"id":"1","type":"error","code":"INVALID_AUDIO","message":"..."}`。JSON 本身无法解析时 `id` 为 `null`、`code:"INVALID_JSON"`；未知类型 `UNKNOWN_TYPE`。另支持 `{"id":"p","type":"ping"}` → `pong`、`{"id":"q","type":"shutdown"}` → 先发 `bye` 再退出；关闭 stdin（EOF）也会以退出码 0 干净退出。`sampleRate` 仅接受 `16000`（省略默认 16000），base64 解码后必须非空、字节数为偶数；否则返回结构化错误且 worker 可继续工作。近静音输入直接返回空 `text`（`silence:true`），不会送给模型。

路径与调优环境变量（都可选）：

| 变量 | 默认/说明 |
| --- | --- |
| `DSH_HOME` | 默认 `%USERPROFILE%\.dsh`；模型在其 `speech-to-text/sensevoice/models/` 下 |
| `LINGXI_SENSEVOICE_MODEL`、`LINGXI_SENSEVOICE_TOKENS`、`LINGXI_SILERO_VAD` | 覆盖三个模型文件路径 |
| `LINGXI_DSH_CHECKOUT` / `DSH_CHECKOUT` | 默认 `C:\Users\zjc20\deepseek-harness`，用于查找 DSH 的 `sherpa-onnx-node` |
| `LINGXI_SHERPA_NODE` 或 `LINGXI_SHERPA_NODE_PATH` | 直接指定 `sherpa-onnx-node` 包目录；也先尝试 `lingxi/node_modules`，再试 DSH 路径 |
| `LINGXI_THREADS` | CPU 线程数，默认 2（1–16） |
| `LINGXI_STT_MAX_BYTES` | 解码后 PCM 字节上限，默认 4 MiB |
| `LINGXI_VAD_THRESHOLD`、`LINGXI_VAD_ONSET_PADDING` | 默认 0.5、0.3 秒；`threshold=1` 用于测试整段回退路径 |

> 原生模块不在 `lingxi/package.json` 里重复安装，直接加载 DSH 已安装的 `sherpa-onnx-node@1.13.8`（pnpm 符号链接已现场核实可被绝对路径 `require`）。换机器/迁移时需同步设置上述路径，或在 `lingxi` 安装同版本原生包并布置模型。

## TTS：`synthesizeTTS(text, options?)`

```js
// 同样：从 lingxi/ 根目录解析；在 src/main.cjs 内改为 './voice/tts.mjs'
import { synthesizeTTS, DEFAULT_TTS_VOICE, DEFAULT_FALLBACK_VOICE } from './src/voice/tts.mjs'

const r = await synthesizeTTS('你好，我是灵犀。今天也想陪在你身边。')
// r = {audio: Buffer, format:'mp3', engine:'edge-tts', voice:'zh-CN-XiaoxiaoNeural', ms, attempts}
// 写入临时文件播放：fs.writeFileSync(path.join(os.tmpdir(), `lingxi-${Date.now()}.mp3`), r.audio)
// renderer 也可直接 Blob/URL.createObjectURL(r.audio) 播放；由调用方管理自己的播放缓存。

const offline = await synthesizeTTS('别担心，我在这里。', { offline: true })
// offline = {audio: Buffer, format:'wav', engine:'system-speech', voice:'Microsoft Huihui Desktop', ms, attempts:0, fallbackUsed:false}
```

**返回对象**：`audio: Buffer`、`format: 'mp3' | 'wav'`、`engine: 'edge-tts' | 'system-speech'`、`voice`（实际使用的声音；离线时是脚本最终选中的 SAPI voice）、`ms`（含重试/回退的总耗时）、`attempts`（已发起的 Edge 尝试次数；离线直达为 0）；Edge 失败后回退时还有 `fallbackUsed:true` 与 `fallbackReason`。别名：`synthesize`，以及默认导出。

**选项**：

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `voice` | `zh-CN-XiaoxiaoNeural` | Edge 神经女声短名，需符合 `zh-CN-xxx` 一类的严格格式；另如 `zh-CN-XiaoyiNeural` |
| `rate` | `0.93` | Edge 相对语速：数值 0.5–2，或 `"+10%"` / `"-10%"` / `"slow"` 等标准词（略慢更温柔） |
| `pitch` | `"+0Hz"` | 如 `"+2Hz"`、`"-1st"`、`"high"`、`"+5%"` |
| `volume` | `100` | 0–100 或 `"+10%"` 等 |
| `timeoutMs` | `9000` | **整个 Edge 阶段的总预算**（含重试与退避），超时转离线 |
| `retries` | `1` | 首次失败后的额外重试次数（0–5）；退避 `retryDelayMs` 指数增长，预算不足则不再开新尝试 |
| `retryDelayMs` | `250` | 首次重试前的退避基数（毫秒） |
| `fallback` | `true` | Edge 无法合成时是否允许本地回退；`false` 则直接抛错 |
| `offline` | `false` | `true` 跳过 Edge，直接走 System.Speech（完全离线） |
| `fallbackVoice` | `Microsoft Huihui Desktop` | 首选 SAPI 声音名；若未安装，脚本自动退到其他中文女声/中文声音/默认声音，返回值里的 `voice` 始终是实际选择 |
| `fallbackRate` | 由 `rate` 推导 | System.Speech 整数 -10..10；默认 `rate:0.93` → `-1` |
| `fallbackVolume` | 由 `volume` 推导 | 0–100 整数 |
| `fallbackTimeoutMs` | `30000` | System.Speech 子进程上限；本机满载时冷启动曾超过 10 秒，因此留足余量 |
| `signal` | — | `AbortSignal`；取消在线请求/退避或杀掉离线子进程，抛 `TTSError{code:'TTS_ABORTED', name:'AbortError'}`，取消后不会回退 |

**错误**（`TTSError.code`）：`TTS_INVALID_INPUT`（非字符串/空文本）、`TTS_TEXT_TOO_LONG`（规范化后 > 5000 字符）、`TTS_INVALID_OPTIONS`、`TTS_INVALID_VOICE`、`EDGE_UNAVAILABLE`、`EDGE_TIMEOUT`、`EDGE_STREAM_ERROR`、`EDGE_STREAM_CLOSED`、`EDGE_BAD_AUDIO`、`EDGE_RESPONSE_TOO_LARGE`、`EDGE_TTS_FAILED`；离线/SAPI 失败合并为 `TTS_FAILED`，其 `edgeError`、`localError` 保留原始错误；非法静态选项（如非法 `fallbackVoice`）直接抛对应 `TTSError`。`fallback:false` 时保留原始 Edge 错误。

**行为与安全**：

- 文本先做 Unicode well-formed 规范化、去非法 XML 控制符、折叠空白；用户输入经 XML 转义后才交给 `msedge-tts` 的 SSML 模板（该库本身直接拼接输入）。`voice`/`pitch` 等插值参数均经白名单/正则校验。
- 在线使用 `msedge-tts@2.1.1` 的 `AUDIO_24KHZ_48KBITRATE_MONO_MP3`；每次尝试新建 `MsEdgeTTS`，只接受以 MPEG 帧同步或 ID3 开头、长度合理的 Buffer；结束/错误/超时/取消都会 `close()` WebSocket。**在线会把朗读文本发送给 Microsoft Edge Read Aloud 服务**；需要隐私/断网时传 `{offline:true}`。
- 离线通过 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File speak-fallback.ps1` 调用 System.Speech，输入写 UTF-8 临时 `input.txt`，在独立 `lingxi-tts-*` 临时目录生成 `speech.wav` + `meta.json`，回读为 Buffer 后 `rm`；超时/取消会杀子进程，之后同样清理。脚本为纯 ASCII（Windows PowerShell 5.1 对无 BOM UTF-8 不可靠），中文/特殊字符不经命令行，避免引号/编码问题。
- 不向磁盘保留最终音频（由调用方决定是否缓存/播放）；每次调用全在内存返回 Buffer。
- 本机 `powershell.exe` 的 System.Speech 只有 `Microsoft Huihui Desktop` 等 Desktop 声音可用，因此实际离线女声是 Huihui；`Microsoft Yaoyao` 在 `powershell.exe` 下不会被脚本选中（如显式指定则自动退回 Huihui）。

## 便捷工具

```js
import { parseWav, extractPcm16, encodeWav } from './src/voice/wav.mjs'
import { runWithRetries, delay } from './src/voice/retry.mjs'
```

- `parseWav(buf)` → `{format:'pcm', sampleRate, channels, bitsPerSample, blockAlign, dataSize, durationMs, pcm}`；仅 PCM16，按块解析（System.Speech 的 `fmt ` 块可能 18 字节、data 偏移可能 38）。非法输入抛 `INVALID_WAV`。`extractPcm16(buf,{requireSampleRate,requireMono})` 支持多声道求平均降为单声道；`encodeWav(pcm,{sampleRate=16000})` 生成标准 44 字节头 WAV。
- `runWithRetries(operation, {retries, retryDelayMs, deadline, signal, createAbortError})`：返回 `{value, attempts}`；最后一次错误会带 `attempts`；`delay(ms, signal)` 可被 AbortSignal 立即打断。`tts.mjs` 用它实现 Edge 总预算重试。

## 测试资产

- `tests/voice/fixtures/*.wav`：Windows System.Speech 合成，16 kHz/单声道/PCM16；`scripts/voice/make-fixtures.ps1` 可重建（纯 ASCII、文本以 base64 传入）。
- `tests/voice/voice-test.mjs` / `windows-audio-info.ps1`：34 项验收；`tests/voice/output/` 会生成 `edge-zh.mp3`、`fallback-zh.wav`、`edge-escaped.mp3`、`test-report.json`。
- 结果与已知限制见 [RESULTS.md](../../tests/voice/RESULTS.md)。
