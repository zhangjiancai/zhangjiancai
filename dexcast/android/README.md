# DexCast · Mate X2 接收端 App（`com.zjc.dexcast`）

原生 Java Android App，**不使用 Gradle / AndroidX**，直接用 Android SDK build-tools 命令行构建。
按 [`../docs/protocol.md`](../docs/protocol.md) 实现 DexCast 接收端：

- **视频通道** `127.0.0.1:27183`：先读 16 字节大端 `DX2V` 头（`DX2V` + 版本 1 + 编码 1 + 保留 2B + 源宽 u32 + 源高 u32），随后是 Annex-B H.264 码流，用 `MediaCodec` 硬解渲染到 `SurfaceView`。
- **控制通道** `127.0.0.1:27184`：换行分隔 JSON，上报 `hello` 与单指 `touch`（源画面像素坐标）。
- 全屏 immersive（隐藏状态栏/导航栏）、纯黑背景、屏幕常亮、等比居中 letterbox。
- 视频/控制断线各 1 s 自动重连，重连后重新读 DX2V 头。
- 左上角 **1/6 宽 × 1/6 高**区域内双击退出 App（避免无法退出）。

真机验证设备：Mate X2（`HSX0222817001610`，HarmonyOS 12 / Android 12 API 31，屏幕 2480×2200，当前 `wm size` override 2200×2480）。

---

## 目录结构

```
android/
├─ build.ps1                    # 一键构建（aapt2 → javac → d8 → 重打包 → zipalign → apksigner）
├─ app/
│  ├─ AndroidManifest.xml
│  ├─ res/values/{strings,styles}.xml
│  ├─ src/com/zjc/dexcast/
│  │  ├─ MainActivity.java      # 全屏 immersive、SurfaceView、触控映射、双击退出
│  │  ├─ VideoClient.java       # 27183 客户端：DX2V 头 / Annex-B 解析 / Access Unit 重组 / MediaCodec
│  │  ├─ ControlClient.java     # 27184 客户端：JSON 行（hello/touch），独立写线程（避免主线程网络）
│  │  └─ VideoSurfaceView.java  # 按视频宽高比测量的 SurfaceView（letterbox）
│  └─ tools/repack.py           # 把 classes.dex 打进 APK，并保证 resources.arsc 以 STORED 存储
├─ tests/
│  ├─ test-stream.mjs           # PC 侧测试服务端（27183 发头+循环 H.264；27184 打印收到的 JSON）
│  └─ sample.h264              # 1920x1080@30 测试样片（ffmpeg testsrc2 生成，约 6.6 MB）
└─ build/                      # 生成物：dexcast.apk、调试用 keystore、验证截图
```

## 构建

环境（均已写死在 `build.ps1` 顶部，无需 PATH）：

| 工具 | 路径 |
| --- | --- |
| JDK 17 | `C:\Users\zjc20\.jdks\jdk-17\jdk-17.0.19+10` |
| Android SDK | `C:\Users\zjc20\AppData\Local\Android\Sdk` |
| build-tools | `34.0.0`（aapt2 / d8 / zipalign / apksigner） |
| android.jar | `platforms\android-34\android.jar` |
| Python | `C:\Python314\python.exe` |

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\android
pwsh -File .\build.ps1
# 或：powershell -ExecutionPolicy Bypass -File .\build.ps1
```

输出：`build\dexcast.apk`（约 24 KB）。脚本可重复执行：每次清空中间产物，保留 `build\debug.keystore`。

构建流程：
1. `aapt2 compile` 资源 → `aapt2 link` 生成未签名 base APK（`--min-sdk-version 26 --target-sdk-version 34`）；
2. `javac -source 8 -target 8`（classpath 用 android.jar）；
3. `d8 --min-api 26` 生成 `classes.dex`；
4. `app/tools/repack.py` 重建 APK：加入 `classes.dex`，**`resources.arsc` 强制 STORED 不压缩**（Android 11+ 的安装硬性要求），并去掉旧 `META-INF`；
5. `zipalign -f -p 4` → `apksigner`（自建 debug keystore，v2/v3 方案）→ `apksigner verify`。

## 安装

```powershell
$adb = "C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe"
& $adb -s HSX0222817001610 install -r -t build\dexcast.apk
```

> **注意（华为/HarmonyOS）**：`adb install` 会在手机上弹出「未知来源安装」确认页，需要手动点 **CONTINUE → 完成/DONE**（或由脚本 `adb shell input tap` 代点），安装才会真正完成；在此之前 `adb install` 会一直阻塞（属正常现象，不是 App 问题）。

## 运行 / 验证

```powershell
$adb = "C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe"

# 1) 端口反向转发（设备 27183/27184 → PC 本地）
& $adb -s HSX0222817001610 reverse tcp:27183 tcp:27183
& $adb -s HSX0222817001610 reverse tcp:27184 tcp:27184

# 2) PC 侧测试服务端（循环播放 tests/sample.h264）
node tests\test-stream.mjs
#   可选参数：--file tests\sample.h264 --video-port 27183 --control-port 27184
#             --chunk-size 16384 --chunk-delay 20（默认约 800 KiB/s，接近实时）

# 3) 启动 App
& $adb -s HSX0222817001610 shell am start -n com.zjc.dexcast/.MainActivity

# 4) 截图验证（App 全屏、无系统栏、画面带 letterbox）
& $adb -s HSX0222817001610 shell screencap -p /sdcard/s.png
& $adb -s HSX0222817001610 pull /sdcard/s.png build\s.png

# 5) 触控验证：服务端应打印 touch JSON（源坐标）
& $adb -s HSX0222817001610 shell input swipe 600 1000 900 1000 300

# 6) 退出 App：左上角 (1/6 宽, 1/6 高) 区域内双击
& $adb -s HSX0222817001610 shell "input tap 200 250; input tap 200 250"   # 2200×2480 屏幕上即左上角
# 或强制停止：& $adb -s HSX0222817001610 shell am force-stop com.zjc.dexcast
```

`tests\sample.h264` 由 ffmpeg 生成（本机 HarmonyOS 没有 `screenrecord`，故未用设备录屏）：

```powershell
ffmpeg -f lavfi -i "testsrc2=size=1920x1080:rate=30" -t 8 -c:v libx264 `
  -profile:v baseline -level 4.0 -pix_fmt yuv420p `
  -x264-params "keyint=30:min-keyint=30:scenecut=0:repeat-headers=1" -f h264 tests\sample.h264
```

## 实现要点

- **Annex-B 解析**：任意 TCP 分片鲁棒。从累积缓冲里按 `00 00 01` 切 NAL；缓冲区末尾“未完成的 NAL”会**连同起始码一起保留**到下一次 read（这是关键：否则跨 read 边界的 NAL——包括每个 IDR——会被当作垃圾丢掉，表现为解码器永远收不到关键帧、黑屏）。
- **Access Unit 重组**：遇到 VCL NAL 且 `first_mb_in_slice == 0` 时输出上一帧；SEI 归入下一帧。SPS/PPS 从码流中提取后作为 `csd-0/csd-1` 配置 `MediaCodec`，流内重复的 SPS/PPS 忽略。
- **解码渲染**：`MediaCodec`（`video/avc`）直接输出到 `SurfaceView` 的 Surface；`VideoSurfaceView.onMeasure` 按 DX2V 头的源宽高比缩小测量尺寸，父 `FrameLayout` 居中 → letterbox 不拉伸。
- **断线重连**：视频/控制各自独立线程，异常后 `sleep 1000ms` 重连；视频重连会重新读头并按新尺寸重建解码器。
- **触控映射**：`getRawX/getRawY` 减去 SurfaceView 在屏幕上的位置，按显示区域尺寸换算成源像素并 clamp 到 `[0,w-1]/[0,h-1]`；letterbox 黑边区域的触摸会被 clamp 到边缘。
- **主线程网络**：触控事件在 UI 线程，只入队；实际 socket 写由 `DexCastControlWriter` 线程完成（避免 `NetworkOnMainThreadException`）。
- **全屏常亮**：`FLAG_KEEP_SCREEN_ON` + immersive flags + Android 11+ `WindowInsetsController`（状态栏/导航栏/刘海区域都隐藏）；`Theme.NoTitleBar.Fullscreen` 黑色窗口背景。
- 适配 `targetSdk 34 / minSdk 26`，已在 Android 12（API 31）Mate X2 上运行验证。

## 调试

```powershell
& $adb -s HSX0222817001610 logcat -s DexCast DexCastVideo DexCastControl
```

- `DexCast`：Activity / 触控 / 全屏；
- `DexCastVideo`：DX2V 头、NAL/解码阶段、每 2 s 一次的 watchdog（`stage`、`bytes`、`nals`、`flushes`、`fed`、`rendered`，以及卡住时长 `stuckMs`）；
- `DexCastControl`：控制通道连接、hello / touch 发送、PC→App 行。

APK 带 `android:debuggable="true"`，方便 `run-as` / 抓日志调试。

## 真机验证记录（2026-10-31，Mate X2 `HSX0222817001610`）

| 验证项 | 结果 | 证据 |
| --- | --- | --- |
| 安装启动、全屏无系统栏、黑底 | ✅ 画面全屏显示，状态栏/导航栏均不可见，上下黑边为 letterbox | `build\screen3.png` |
| H.264 硬解出画（1920×1080 源，2200×1238 居中显示） | ✅ `rendered` 持续增长，截图见彩条测试图 | `build\screen3.png`、`build\screen7.png` |
| 断开视频后显示 `Waiting for PC...` | ✅ 冻结最后一帧 + 居中状态文字 | `build\screen5.png` |
| 杀服务 1.2 s 后重启，App 自动重连并重新读头 | ✅ 新连接收到新 DX2V 头，画面恢复 | `build\screen4.png`、`build\screen6.png` |
| 触控上报（源坐标） | ✅ `input swipe 600 1000 → 900 1000` 得到 `down(524,331)`、`up(785,331)`（按 1920×1080 letterbox 映射，数值吻合） | 测试服务端日志 |
| 左上角双击退出 | ✅ Activity 被 finish，回到桌面 | logcat `double tap in exit region -> finish()` |
| 退出后再次启动 | ✅ 重连并出画 | `build\screen7.png` |

## 已知限制 / 遗留

- 华为安装需手机端点一次「未知来源」确认（见上）；无法完全免交互。
- PC → App 的 `hud` 消息（v1 可选）只打日志，不显示。
- 多指触控、返回键映射（协议预留 `{"t":"key","k":"back"}`）未实现；按系统返回键等价于直接退出 App。
- 若视频源中途**分辨率变化**且不带新的 `DX2V` 头，当前实现不会重建解码器（协议规定重连才重读头，正常链路不会遇到）。
- 解码调试日志较详细（watchdog 每 2 s 一行），量产时可去掉 `VideoClient` 内的诊断日志。
