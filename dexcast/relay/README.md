# DexCast PC 中继（relay）

Note20 Ultra 的 Samsung DeX 画面（**推荐：`--source=scrcpy` 直连 scrcpy-server 抓 DeX 显示**）→ **本中继** → `adb reverse` → Mate X2 上的 DexCast App 解码显示；Mate X2 的触控 JSON 回到 PC 端，**经 scrcpy control 协议回注到 DeX 显示**。另保留 ffmpeg 抓窗口/capture 卡/pipe 等可插拔视频源用于开发自测。

- 协议：`../docs/protocol.md`（DX2V 视频协议 + 控制 JSON 协议，**已严格实现**）
- 环境：`../docs/env.md`
- 状态：**2026-10-31 自测通过**（冒烟 / 接管 / 慢客户端 / screen 源 / pipe 源 / stub sink / 优雅退出，详见 [tests/SELFTEST.md](tests/SELFTEST.md)）
- 依赖：Node v22（ESM）+ npm 装的 ffmpeg 二进制；`server.mjs` 本身**零运行时 npm 依赖**

## 目录

```
relay/
  server.mjs            中继服务端（视频 27183 + 控制 27184，可插拔视频源 + TouchSink）
  scrcpy-client.mjs     scrcpy 协议客户端（视频 socket 解析 + control 注入 + GOP 缓存 + 自动重连）【正式方案】
  config.json           配置：监听端口、源画面尺寸、ffmpeg 绝对路径、各视频源参数、adb serial、scrcpy 段
  package.json          npm 依赖（仅 @ffmpeg-installer/win32-x64 提供 ffmpeg.exe）
  README.md             本文档
  tests/
    sim-client.mjs      模拟 Mate X2 App：校验 DX2V 头 / SPS / PPS / IDR / 码流持续；可测"只发最新客户端"
    scrcpy-probe.mjs    scrcpy 协议真机自测：抓到 H.264 存文件、解析 NAL、可选触控注入
    scrcpy-touch-test.mjs 用窗口焦点变化验证 scrcpy control 触控/按键注入（真机，DeX display 2）
    feed-h264.mjs       裸 H.264 文件按实时节奏回放（自测 --source=pipe 用）
    slow-client-test.mjs 慢客户端测试：不读数据的客户端被断开且不阻塞源
    sample.h264         1s 1920x1080 baseline 测试样片（供 pipe 模式自测）
    SELFTEST.md         自测记录（实际输出）
```

## ffmpeg 安装结果（本机）

本机原先没有 ffmpeg。用 **npm 方案**装好（npm registry 正常，绕过系统代理 SSL 问题）：

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\relay
npm i @ffmpeg-installer/ffmpeg @ffmpeg-installer/win32-x64
```

验证（`ffmpeg -version` 可跑）：

```text
D:\zjc20\Documents\deepseek\dexcast\relay\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe
ffmpeg version N-92722-gf22fcd4483 Copyright (c) 2000-2018 the FFmpeg developers
configuration: ... --enable-gpl ... --enable-libx264 ...
```

- **最终可执行文件绝对路径**（已写入 `config.json` 的 `video.ffmpegPath`）：
  `D:\zjc20\Documents\deepseek\dexcast\relay\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe`
- 已确认该二进制包含：`libx264` 编码器、`testsrc2` 滤镜、`lavfi` / `gdigrab` 输入设备
- `gdigrab`（抓 Windows 桌面/窗口）可用，`--source=screen` 实测出图
- 若以后 ffmpeg 换位置：改 `config.json` 的 `video.ffmpegPath`，或启动时加 `--ffmpeg=<绝对路径>`

## 快速开始

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\relay

# 0) 【最终方案】scrcpy 源：抓手机 DeX 显示（当前 DeX 显示 id=2），触控走 scrcpy control 回注
node server.mjs --source=scrcpy --display-id=2 --touch=scrcpy --scrcpy-serial=192.168.31.158:38313
#   等价简写（--serial 在 scrcpy 模式下就是手机 Note20 的 serial）：
node server.mjs --source=scrcpy --display-id=2 --serial=192.168.31.158:38313

# 1) 开发自测：ffmpeg 测试图案源（启动时自动对 Mate X2 做 adb reverse）
node server.mjs

# 2) 另开一个终端自测（模拟 App）
node tests/sim-client.mjs                 # 冒烟：头 + 2s 码流 + SPS/PPS/IDR + touch
node tests/sim-client.mjs --takeover      # 只服务最新客户端：旧连接必须被踢
node tests/sim-client.mjs --seconds=5     # 采 5 秒
```

常用变体：

```powershell
node server.mjs --source=screen                       # 抓 Windows 桌面（缩放/letterbox 到 1920x1080）
node server.mjs --source=screen --touch=win-input     # 预留：注入 Windows 输入（当前 STUB，只记录）
node server.mjs --no-adb                              # 不执行 Mate X2 的 adb reverse（纯本机调试；不影响 scrcpy 手机隧道）
node server.mjs --width=1920 --height=1080 --stats    # 覆盖尺寸 + 每 5s 打印码流统计
node server.mjs --log-level=debug                     # 打印 ffmpeg stderr 等细节

# pipe 模式：把任意 H.264 Annex-B 流灌进中继（接 scrcpy/外部流，自测用）
node tests/feed-h264.mjs tests\sample.h264 | node server.mjs --source=pipe --no-adb
```

## CLI 参数

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `--source=<name>` | 视频源：`scrcpy`（DeX 显示，推荐）/ `ffmpeg` / `screen` / `dex-window` / `pipe`，或 `config.json` 里 `video.sources` 的任意自定义键 | `ffmpeg` |
| `--touch=<sink>` | 触控注入：`scrcpy`（正式方案，回注手机） / `log` / `win-input`(stub) / `adb`(stub) / `none`；`--source=scrcpy` 时默认 `scrcpy` | 按源决定 |
| `--touch-log` | 等价 `--touch=log` | — |
| `--no-adb` | 跳过对 **Mate X2** 的 `adb reverse`（不影响 scrcpy 手机隧道；仅本机调试用） | 执行 |
| `--serial=<s>` | 设备 serial：`--source=scrcpy` 时为**手机 Note20**；其它模式为 **Mate X2** | 见 config.json |
| `--scrcpy-serial=<s>` | 显式指定 scrcpy 手机 serial（优先于 `--serial`） | `config.scrcpy.serial` |
| `--display-id=<id>` | scrcpy 抓的手机 display id（**DeX 显示 = 2**；`scrcpy --list-displays` 查） | `config.scrcpy.displayId` |
| `--scrcpy-adb=<p>` / `--scrcpy-jar=<p>` | scrcpy 用的 adb.exe / scrcpy-server 路径 | config.scrcpy |
| `--scrcpy-max-size=<n>` / `--scrcpy-max-fps=<n>` / `--scrcpy-bitrate=<n>` | scrcpy 视频上限（长边/帧率/码率） | 1920 / 30 / 8000000 |
| `--scrcpy-port=<n>` | scrcpy 本地隧道起始端口（27190 起自动找空闲） | 27190 |
| `--scrcpy-log-level=<l>` | scrcpy-server 日志级别 `verbose|debug|info|warn|error` | info |
| `--adb-path=<p>` | adb.exe 绝对路径（Mate X2 reverse 用） | env.md 里的 SDK 路径 |
| `--ffmpeg=<p>` | ffmpeg 可执行文件绝对路径 | config.json |
| `--width=<n>` / `--height=<n>` | 源画面尺寸（ffmpeg/pipe 源写进 DX2V 头；scrcpy 源以实际 codec meta 为准） | 1920x1080 |
| `--host=<ip>` | 监听地址 | `127.0.0.1` |
| `--video-port=<n>` / `--control-port=<n>` | 视频 / 控制端口 | 27183 / 27184 |
| `--config=<path>` | 配置文件路径 | `./config.json` |
| `--log-level=<l>` | `debug`/`info`/`warn`/`error` | `info` |
| `--slow-client-ms=<n>` | 视频客户端背压持续多久后断开 | 3000 |
| `--stats` | 每 5s 打印一次码流统计 | 关 |
| `--exit-after-ms=<n>` | 启动 n ms 后优雅退出（自测用） | 关 |
| `-h, --help` | 帮助 | — |

## 视频通道（27183）

- 只监听 `127.0.0.1`。Mate X2 通过 `adb reverse tcp:27183 tcp:27183` 连到 PC。
- 每个客户端连上后立刻收到 **16 字节 DX2V 头**（大端），随后是连续的 H.264 Annex-B 字节流：

  | 偏移 | 长度 | 内容 |
  |------|------|------|
  | 0 | 4 | ASCII `DX2V` |
  | 4 | 1 | 版本 = 1 |
  | 5 | 1 | 编码 = 1（H.264 Annex-B） |
  | 6 | 2 | 保留 = 0 |
  | 8 | 4 | 源画面宽（u32 BE，来自 `config.json`/`--width`） |
  | 12 | 4 | 源画面高（u32 BE） |

- **只服务最新客户端**：新连接进来会把旧连接踢掉（协议要求，视频/控制各自独立）。
- **慢客户端不阻塞源**：源流永远被读空；某客户端 `write()` 出现背压时，该客户端期间的数据被丢弃（不会排队爆内存），背压持续超过 `--slow-client-ms`（默认 3000ms）就断开它。日志里能看到 `出现背压…丢帧` / `慢客户端，断开` / `丢帧 N 次`。
- **新客户端可立即解码**：scrcpy 源会缓存 **SPS/PPS + 最近一个 GOP**，新客户端连上后中继在 DX2V 头后立即补发（日志 `为新客户端补发 N 字节`），不用等下一个关键帧；ffmpeg 源的 x264 参数 `-g 30` 会在每个 IDR 前重复 SPS/PPS，最多等约 1s。
- **静态画面**：DeX 桌面不动时 scrcpy 编码器只输出少量变化帧/重复帧（实测 30fps 场景下仍约 4~10 帧/秒），App 保持最后一帧即可；中继不会因静态画面卡死（有 GOP 缓存 + 心跳帧）。
- 实测码流特性（ffmpeg 源 1920x1080@30fps，`-preset ultrafast -tune zerolatency`）：每帧被 x264 切成多 slice（每帧 8 个左右 NAL），SPS/PPS 出现在每个 IDR 前；App 侧按 Annex-B 起始码增量解析即可，不要假设"一个 TCP 包 = 一帧"。
- **scrcpy 源实测**（DeX display 2，1920x1080）：SPS/PPS config 包 30B，首个关键帧 ~39KB，基线 profile 66，Mate X2 可直解；DX2V 头尺寸自动取 scrcpy codec meta（`max_size=1920` 时若源是 1440x3088 会变成 896x1920，App 会按头做 letterbox）。

## 控制通道（27184）

- 换行分隔 JSON（UTF-8），逐行解析并打日志（时间/类型/坐标）：
  - `{"t":"hello","w":1920,"h":1080}` → 与服务端源尺寸比对，不一致时 WARN
  - `{"t":"touch","a":"down|move|up","x":100,"y":200}` → 坐标 clamp 到 `[0,w-1]/[0,h-1]` 后交给 TouchSink
  - `{"t":"key","k":"back"}` → 交给 TouchSink
- 非法 JSON / 未知类型只 WARN，不断连接；单行超过 64KB 断开。
- **只服务最新控制客户端**（新连接踢掉旧的）。
- `touch` 日志示例：`[ctrl] touch a=down x=100 y=200`（TouchSink=log 时另有一行 `[touch] down x=100 y=200`）。

### TouchSink 状态（触控注入）

| `--touch=` | 状态 | 行为 |
| --- | --- | --- |
| `scrcpy` | ✅ **已实现（正式方案）** | 把 down/move/up 编码成 scrcpy `INJECT_TOUCH_EVENT`(32B) 经 control socket 发到手机，带 display_id 注入 DeX 显示；`{"t":"key","k":"back"}` 映射 scrcpy 按键消息 |
| `log` | ✅ 已实现（默认非 scrcpy 源） | 只打日志，不注入（联调定位用） |
| `none` | ✅ 已实现 | 不处理 |
| `win-input` | 🟡 **STUB** | 预留 Windows SendInput 注入（PowerShell/C# 助手），不实现 |
| `adb` | 🟡 **STUB** | 预留 `adb shell input tap/swipe`，不实现 |

接下一步的位置：`server.mjs` 里的 `createTouchSink()` + `TouchSink` 子类（`LogTouchSink` / `StubTouchSink` / `NoopTouchSink`）。新增 sink 只需实现 `init()`、`handleHello()`、`handleTouch()`、`handleKey()`、`close()`，在 `createTouchSink` 里注册即可；控制通道、坐标 clamp、日志都不用改。

## 视频源可插拔（重点）

`--source` 决定码流从哪来，三种内置 + 任意自定义：

| `--source=` | 实现 | 用途 |
| --- | --- | --- |
| `scrcpy` | 自研 scrcpy 协议客户端（`scrcpy-client.mjs`）：push scrcpy-server → adb reverse 隧道 → 解析 video/control socket | **正式方案**：抓手机 DeX 显示（display 2），触控经 scrcpy control 回注；手机硬件 H.264 编码 |
| `ffmpeg`（默认） | spawn ffmpeg，stdout 即 H.264 Annex-B，直接转发 | 开发自测：lavfi `testsrc2` 测试图案，不依赖手机/桌面 |
| `screen` | spawn ffmpeg + `gdigrab desktop`，缩放 letterbox 到源尺寸 | 抓 Windows 桌面（旧临时方案） |
| `dex-window` | spawn ffmpeg + `gdigrab title=DeX` | 预留：抓 DeX for PC 窗口（已不需要，DeX 改为无线 WFD + scrcpy） |
| `pipe` | 直接读本进程 stdin 当作 H.264 Annex-B 转发 | 接外部 H.264 流（adb screenrecord 等），自测用 |

ffmpeg 参数模板**全部在 `config.json` 的 `video.sources.<name>` 数组中**，可以随便改；`{width}` / `{height}` / `{size}`（=`宽x高`）占位符会被替换。默认 `ffmpeg` 源的模板就是任务里给的测试图案命令：

```json
["-hide_banner","-nostdin","-loglevel","warning","-f","lavfi",
 "-i","testsrc2=size={width}x{height}:rate=30",
 "-c:v","libx264","-preset","ultrafast","-tune","zerolatency",
 "-profile:v","baseline","-pix_fmt","yuv420p","-g","30","-b:v","6M",
 "-f","h264","-"]
```

（`-nostdin` 防止 ffmpeg 抢终端 stdin；`-loglevel warning` + stderr 单独逐行打日志，保证 stdout 只有 H.264 字节。）

### 以后把 DeX 抓取方式换进来

1. **如果同事确定用 ffmpeg 抓窗口/虚拟屏**：在 `config.json` 的 `video.sources` 里新增/修改一个源（例如把 `dex-window` 的 `title=DeX` 改成实际窗口标题，或换成 `-f dshow`/其它输入），启动 `node server.mjs --source=dex-window`。**不需要改 `server.mjs`**。
2. **如果同事给出的是外部 H.264 流**（scrcpy、adb screenrecord、某个进程的 stdout）：用 `--source=pipe` 管道接入，如
   `adb -s R5CN81APA2X exec-out screenrecord --output-format=h264 - | node server.mjs --source=pipe`。
3. **如果源需要用代码驱动**：实现一个 `VideoSource` 子类（`EventEmitter`，emit `'data'`/`'fatal'`），在 `main()` 里按 `--source` 分支创建即可；其它部分全部复用。

## scrcpy 协议源（DeX 显示，正式方案）

实现：`scrcpy-client.mjs`（协议客户端，零外部依赖） + `server.mjs --source=scrcpy`（复用中继/触控/App 协议）。协议依据 `../docs/research-source.md §5`（scrcpy v3.3.1；本机 server 3.3.3，已从 dex 核对选项名与版本号）。

**最终启动命令（当前 DeX 显示 id=2）**：

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\relay
node server.mjs --source=scrcpy --display-id=2 --touch=scrcpy --scrcpy-serial=192.168.31.158:38313
# --touch=scrcpy 在 --source=scrcpy 时是默认值，可省略；--serial 在 scrcpy 模式下也指 Note20 serial
```

运行流程（全自动，启动约 3~8s）：清理本 scid 残留 server → 按需 push `scrcpy-server` 到 `/data/local/tmp/scrcpy-server.jar`（按文件大小判断，已存在则跳过）→ 本地 127.0.0.1:27190+ 起 TCP 监听 → `adb reverse localabstract:scrcpy_<scid> tcp:<port>` → 手机 `app_process` 启动 `com.genymobile.scrcpy.Server 3.3.3` → 按序 accept video/control socket → 读 64B 设备名 + 12B codec meta（h264/宽/高）→ 解析 12B 包头（pts u64、bit63=config、bit62=关键帧、size u32）→ H.264 Annex-B 帧转发到 27183 客户端。

参数要点（`config.scrcpy`）：

| 配置 | 含义 | 当前值 |
| --- | --- | --- |
| `serial` | Note20 Wi-Fi ADB serial | `192.168.31.158:38313` |
| `displayId` | 要抓的 DeX 显示 | `2`（0=手机本体，6=overlay 模拟屏不用，7=WFD sink 无 task） |
| `jarPath` / `serverVersion` | scrcpy-server 路径与版本（必须与 server 匹配） | `..\tools\scrcpy\scrcpy-server` / `3.3.3` |
| `maxSize` / `maxFps` / `videoBitRate` | scrcpy 视频上限 | 1920 / 30 / 8000000 |
| `scid` | 隧道标识；`null`=每次启动随机（**多实例/并行测试安全**） | `null` |
| `killStaleServers` | 启动前清理**本 scid** 残留 server 进程（只按 `scid=xxxx` 精确匹配，绝不 pkill 全部） | `true` |

**踩坑记录（务必保留的修复）**：

1. **只传 scrcpy-server 必需参数**：`scid=... audio=false log_level=...` + 可选 `display_id/max_size/max_fps/video_bit_rate`。额外显式传 `send_dummy_byte/send_device_meta/send_codec_meta/send_frame_meta/clipboard_autosync/power_on/control/cleanup` 等"看起来无害"的默认值，会让 Samsung Android 13 上的 scrcpy-server 在握手后 `stack corruption detected` 崩溃（实测）。
2. **清理只能按 scid 精确匹配**：绝对不能 `pkill -f com.genymobile.scrcpy.Server`（会杀掉并行运行的其它 relay/scrcpy 会话，实测互相每 2.4s 杀一次）。启动/退出都只 pkill `scid=<本进程 scid>`。
3. **adb 只能用一个版本**：SDK `platform-tools\adb.exe` 与 `tools\scrcpy\adb.exe` 版本不同会互踢 adb server（表现为所有 adb 命令挂起）；`config.scrcpy.adbPath` 与 `config.adb.adbPath` 都用 SDK 的那个。
4. **退出清理**：正常 `Ctrl+C` / `--exit-after-ms` 会杀本 scid 的 scrcpy-server、移除 reverse、关 socket（adb 慢时有 2.5s 上限，不拖住退出）。强制杀 node 可能残留手机侧 server，需手动 `adb shell pkill -f "scid=<旧scid>"`。
5. **DeX/无线投屏注意**：DeX 由 Windows「无线显示接收端」承载，**不要关闭/杀该窗口**（一关 DeX 就断；最小化不影响）。

实测（2026-10-31，DeX display 2）：scrcpy 会话 1.2~2s 建立，`codec meta 1920x1080 h264`，SPS/PPS config 30B + 首关键帧 ~39KB，App 端 DX2V 头 1920x1080 出画；`--touch=scrcpy` 的 tap 坐标 (85,45) 成功在 DeX 桌面打开 Browser（通过 `dumpsys window` 焦点从 `desktoplauncher` 变为 `com.sec.android.app.sbrowser` 验证），BACK 键注入也能回到桌面。硬件实测脚本：`tests/scrcpy-probe.mjs`、`tests/scrcpy-touch-test.mjs`。

## adb reverse

本中继涉及**两条**隧道，注意区分：

1. **Mate X2 → PC**（视频/控制数据面，启动时自动、`--no-adb` 可跳过）：对 `config.adb.serial`=`HSX0222817001610` 执行
   `adb -s HSX0222817001610 reverse tcp:27183 tcp:27183` 和 `tcp:27184 tcp:27184`。
2. **Note20 scrcpy-server → PC**（scrcpy 协议隧道，仅 `--source=scrcpy`，**不受 `--no-adb` 影响**）：对 `config.scrcpy.serial` 执行
   `adb -s 192.168.31.158:38313 reverse localabstract:scrcpy_<scid> tcp:<27190+>`，退出时移除。

命令幂等；adb 路径取 `config.json` / `--adb-path`（默认 SDK `platform-tools\adb.exe`）。**设备没连/失败只 WARN，不阻塞服务**（服务照常监听；App 连不上时先查这条日志）。实测本机 2026-10-31 两条 Mate X2 reverse 均 OK。

## 自测

一键：

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\relay
node server.mjs --exit-after-ms=12000 &
node tests/sim-client.mjs            # 17/17 PASS
node tests/sim-client.mjs --takeover # 4/4 PASS
```

`tests/sim-client.mjs` 会做这些硬校验（不是只看"有字节"）：

- DX2V 头：magic/version/codec/reserved/宽高全部与配置一致；
- 从码流里解析 **SPS(7)/PPS(8)/IDR(5)** 都存在，并**真正解析 SPS 语法**得到 1920x1080，与头对比；
- profile_idc = 66（baseline）确认；
- 数据持续流入：2s 采集窗口内每块间隔 < 1.5s，且覆盖 >60% 时间（防"0 字节卡死"）；
- 控制通道 hello + down/move/up 全部发出，服务端日志逐条可查。

完整自测记录（含实际输出）见 [tests/SELFTEST.md](tests/SELFTEST.md)。

### scrcpy 源真机自测（Note20）

```powershell
# 1) 只验证协议/视频：抓 DeX 画面存 .h264，打印 codec/NAL 统计
node tests/scrcpy-probe.mjs --display-id=2 --seconds=3
#   再用 ffmpeg 解帧确认：ffmpeg -f h264 -i tests/scrcpy-display2-probe.h264 -vsync 0 tests/dexframe-%03d.png

# 2) 只验证触控/按键注入（不需要 App）：用窗口焦点变化判定
node tests/scrcpy-touch-test.mjs --display-id=2 --tap=85,45
#   期望：tap 后 display 2 焦点变 com.sec.android.app.sbrowser，BACK 后回到 desktoplauncher

# 3) 端到端（中继 + 模拟 App）：起中继后另开终端发 tap，焦点应变成 Browser
node server.mjs --source=scrcpy --display-id=2 --no-adb --video-port=27283 --control-port=27284
node tests/sim-client.mjs --video-port=27283 --control-port=27284 --touch-x=85 --touch-y=45
```

## 已知问题 / 备注

- **adb 版本务必统一**：同时使用 SDK 与 `tools\scrcpy\adb.exe`（版本不同）会让 adb server 反复重启/挂起；本项目所有 adb 调用统一用 SDK `platform-tools\adb.exe`。
- **同一时间只跑一个 relay 实例**：默认占用 27183/27184 和 scrcpy 隧道端口；并行测试请改 `--video-port/--control-port` 并把 `config.scrcpy.scid` 设成不同值（或保持 `null` 随机，但仍要不同端口 + 不同 `--scrcpy-port`）。**不要**用 broad pkill 清理 scrcpy-server（会误杀其它会话，见 scrcpy 章节踩坑记录）。
- **DeX 无线投屏**：Windows「无线显示」接收窗口不能关（关了 DeX 断）；display 2 才是 DeX 桌面，display 6 是 overlay 模拟屏、display 7 是 WFD sink 显示，都别抓。
- npm 装的 ffmpeg 是 **2018 年的 N-92722 构建**（4.x），`libx264`/`gdigrab`/`testsrc2` 都可用；将来若要 `ddagrab`（DXGI 抓屏、更省 CPU）等新特性需要换新版 ffmpeg（改 `video.ffmpegPath`/`--ffmpeg` 即可，config 里其他不用动）。
- **强制杀 node 会留下 ffmpeg/scrcpy-server 孤儿进程**（Windows 无进程组自动回收）；正常 `Ctrl+C`/`--exit-after-ms` 都会优雅退出并清理（自测已验证 0 残留）。排障：`Get-Process ffmpeg | Stop-Process`；手机侧 `adb shell pkill -f "scid=<旧scid>"`。
- 端口被占用时启动会报 `监听失败: EADDRINUSE ...` 并以退出码 1 退出。
- 系统代理 `127.0.0.1:7897` 下 curl 直连 github 有 SSL 问题；本项目全部走 npm/本地，无需外网（GitHub API 用 `curl.exe --ssl-no-revoke` 可通）。
- 本目录仅服务端；Mate X2 App 见 `../android/`（另一同事）。对端实现要点：连上先读满 16 字节头、按 Annex-B 起始码增量解析（SPS/PPS/IDR 可能跨包、每帧多 slice）、连不上/断开按 1s 重试。
