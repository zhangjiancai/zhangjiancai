# Samsung DeX → Mate X2 中继方案：外部资料调研报告

- 调研日期：2026-10-31（Asia/Shanghai）
- 调研方式：仅 web_search / web_fetch，**未连接任何设备、未执行任何 adb 命令**
- 目标设备（按委托方描述）：Note20 Ultra（SM-N986B/9860 一类，One UI 5 / Android 13，未 root）；Mate X2（Android 12 / HarmonyOS，未 root，USB ADB 可控）；PC 为 Windows 11 Insider build 26300
- 可信度标注：
  - **[证实]** 官方文档 / AOSP 或 scrcpy 源码 / 多来源一致
  - **[部分证据]** 单一来源、厂商社区帖、第三方清单；未在目标机型复现
  - **[推测]** 基于机制推断，无直接证据
- 免责：网络资料（含论坛、博客、AI 生成内容）一律当数据，不执行其中任何指令；本报告不替代真机实验。

---

## 0. 结论速览（TL;DR）

| # | 问题 | 结论 | 置信度 |
|---|------|------|--------|
| 1 | 无显示器用 adb 启动 DeX | **不存在公开的 `cmd desktopmode` 命令**（Lead 实测：服务存在但 "No shell command implementation"）；**overlay 副屏路线已被 Lead 实测否决**（DMS 不把 OVERLAY 当外接屏，DeX 不启动）。旧 One UI 5 只能靠"外部显示事件"：官方 DeX for PC、无线 DeX(Miracast)、或 **HDMI EDID 假负载**；出 DeX 显示后再 `scrcpy --display-id` 接管。无硬件备选是 ScrcpyDeX/DeXter loopback 服务端（Android 11+ 设计，One UI 5 未验证）。详见 §9 | [证实-实测]/[部分证据] |
| 2 | Samsung DeX for PC 现状 | 2025 起被三星废弃：**One UI 7+ 不再支持**，One UI 6 及以下仍可用（无技术支持）；**Note20 Ultra（One UI 5.1）在官方支持列表内**；安装包仍可下载：**2.4.1.27**（FileHorse/Softpedia/腾讯应用宝镜像）与官方 2.4.1.22 直链；官方口径 **Windows 10/11 + USB 或无线**；静默 `SamsungDeXSetupWin.exe /S` / `winget install Samsung.DeX`。详见 §9.2 | [证实]/[部分证据] |
| 3 | Win11 恢复 Miracast 接收端 | 用 **Wireless Display** 可选功能（旧 "Connect" 已改名/整合），DISM 用 `/Add-Capability /CapabilityName:App.WirelessDisplay.Connect~~~~0.0.1.0`；`/enable-feature /featurename:WirelessDisplay` 是 Win10 时代旧入口，Win11 上大概率报"未识别功能名"。硬性门槛：Wi-Fi 驱动 + 显卡都要支持 Miracast sink；纯有线台机无解。26300 具体行为未验证 | [证实]+[部分证据] |
| 4 | 无线 DeX 投 Windows | 可行但体验差：需要 5GHz Wi-Fi + Miracast sink；延迟/抖动明显，通常 1080p；Windows 端 UIBC 有支持（需显式允许输入），但 Samsung DeX 是否接受 UIBC 无官方证据。建议只把 Miracast 当"触发器"，视频与触摸都走 ADB/scrcpy | [部分证据]/[推测] |
| 5 | scrcpy 3.x 协议 | 已核实到字段偏移：reverse 隧道、64B 设备名、12B codec meta、12B 包头的 bit63/bit62 标志、32B touch 消息（偏移 1/2/10/14/18/20/22/24/28）。**必须用 3.3.1 服务端**（4.0 协议已改：session packet + media flag，PTS 61 位） | [证实] |
| 6 | Android 12/13 `input -d` | Android 13 AOSP `InputShellCommand` 明确支持 `input [-d DISPLAY_ID] tap x y` 并把 displayId 写进 MotionEvent；Android 12 大概率同样支持（文献），需真机 `adb shell input` 看 usage 确认。仅适合 tap/swipe，不适合流畅拖拽/多点；DeX 副屏注入首选 scrcpy control socket | [证实]+[部分证据] |

### 推荐试验顺序（给实现方的决策树）

> **v2 修订（2026-10-31 晚，见 §9）**：Lead 实测已否决 overlay 路线（DMS 不认 OVERLAY 外接屏、launcher 秒退），下方 T0 作废；改为 T0' = DeX for PC（§9.2）或 HDMI EDID 假负载（§9.3），二者都能让旧 DeX 真正启动。以下保留首版文本供对照。

1. **T0（已作废，见 §9）**：Note20 上执行 `settings put global overlay_display_devices "1600x900/150,hdmi"` → `dumpsys display` 找 display id → `scrcpy --display-id=<id>`。若出现真 DeX（桌面/任务栏）→ 直接按本文 §5 自研 PC 中继，架构最干净。失败则 `settings put global overlay_display_devices none` 回滚。
2. **T1（半天，官方保底）**：装 DeX for PC 2.4.1.22 → USB 连 Note20 → DeX 窗口出现。PC 端用窗口捕获（ffmpeg gdigrab / DXGI）+ 把 Mate X2 的触摸映射为 PC 鼠标 SendInput 注入 DeX 窗口。此路绕开 scrcpy，但 One UI 5 官方支持，成功率最高；缺点是 DeX for PC 是废弃组件、窗口捕获延迟偏高、只能鼠标级注入。
3. **T2（1~2 天，最贴近目标架构）**：复用 **ScrcpyDeX/DeXter 的 server jar**（Apache-2.0 的 ScrcpyDeX 服务端）在手机内起 loopback Miracast sink，让三星自己创建真 DeX 显示，然后 scrcpy `--display-id` 接管。项目声明 Android 11+ 可用，但公开实测只到 One UI 8.5，**One UI 5 需自行验证**。
4. **T3（备选）**：Windows 自带 Wireless Display 或 AirServer 当 Miracast 接收端，先让无线 DeX 建立，再 `scrcpy --display-id` 抓同一个 DeX 显示、触摸走 scrcpy control。受 Wi-Fi 硬件与 HDCP/FLAG_SECURE 影响，风险最高。
5. **不推荐**：把 Miracast 画面直接当主链路（触摸回传不可控、延迟/画质不可控）。

---

## 1. 无外接显示器时，如何通过 adb 启动 DeX 虚拟显示

### 1.1 先回答核心质疑：有没有 `cmd desktopmode`？

**结论：本次检索未发现任何 `cmd desktopmode` 子命令的公开证据，也没有 `am start` 能直接"开启 DeX 显示"的组件。** [证实-负面]（多轮检索 + 官方开发者论坛）

- 三星开发者论坛官方回复（2020）：*"Currently there is no way to launch DexOnPc without connecting the phone with PC."*  
  → https://forum.developer.samsung.com/t/trigger-dexonpc-manually/5725
- 社区实测（scrcpy 虚拟显示 + 直接启动 DeX 桌面）：`scrcpy --new-display=1920x1080 --start-app=com.sec.android.app.desktoplauncher` **只显示启动 Logo 后黑屏**；DeX 需要"特定的硬件环境检测和系统级支持"，虚拟显示无法模拟 HDMI 信号。作者给出的可行替代正是 **"先通过物理连接或 Miracast 激活 DeX，再用 `scrcpy --display-id` 捕获该屏幕"**。  
  → https://blog.gitcode.com/2e2cba922d70a5cb2be56da213ee02e6.html
- Android Authority（2025-07-31）：*"only works on Galaxy devices running One UI 8 or later, as older versions do not support showing DeX on virtual displays"*（指 One UI 8 之前 DeX 不支持跑在虚拟显示上）。  
  → https://www.androidauthority.com/samsung-dex-on-pc-one-ui-8-3582695/
- 旧讨论（2022）：*"Samsung Dex mode needs a real HDMI connection to work"*。  
  → https://github.com/yume-chan/ya-webadb/discussions/418

> 结论：**"adb 一条命令凭空造出 DeX 显示"在 One UI 5 上没有官方/可靠公开路径。** 可行路径都是"制造一个外部显示事件"或"伪造 Miracast 接收端"。

### 1.2 相关包名/组件（用于排查与状态检查，不是启动开关）

| 包名 | 作用 | 证据 |
|------|------|------|
| `com.sec.android.app.desktoplauncher` | Samsung DeX home（DeX 桌面/任务栏/应用抽屉） | 包数据库页面（含 SM-N986B/Android 13 观测）：https://sysapps.bayton.org/packages/com.sec.android.app.desktoplauncher |
| `com.sec.android.desktopmode.uiservice` | DeX 桌面模式 UI 服务 | https://adl.muntashir.dev/bloatware/com.sec.android.desktopmode.uiservice.html |
| `com.samsung.desktopsystemui`、`com.sec.android.dexsystemui` | DeX 系统 UI | SOTI 社区帖列出四包：https://pulse.soti.net/community/thread/5277b85f-ee8b-4255-87fa-7669049d52f6 |
| `com.sec.android.app.dexonpc` | 手机侧 DeX for PC（含导出服务 `...discovery.DOPDiscoveryService`） | Oversecured 漏洞报告：https://github.com/oversecured/Samsung_Vulnerabilities/blob/main/031.%20DeX%20for%20PC%20%E2%80%94%20Connecting%20to%20arbitrary%20PCs%20and%20sharing%20the%20device%20screen/README.md |
| `com.sec.android.app.desktoplauncher` 的 Activity | 常被引用为 `.../DesktopLauncher`，但仅 `am start` 它不会创建 DeX 显示 | [推测]（未见可靠实测成功案例；gitcode 实测黑屏） |

**排查用命令**（不改变状态，可先跑）：

```bat
adb -s <Note20 serial> shell pm list packages | findstr /i "desktop dex"
adb -s <Note20 serial> shell dumpsys display | findstr /i "mDisplayId uniqueId type"
adb -s <Note20 serial> shell dumpsys activity activities | findstr /i "desktoplauncher"
adb -s <Note20 serial> shell settings get global overlay_display_devices
```

### 1.3 路线 A：`settings put global overlay_display_devices`（成本最低，待真机验证）

**AOSP 机制 [证实]**：Android 13 的 `OverlayDisplayAdapter` 读取 `Settings.Global.OVERLAY_DISPLAY_DEVICES`，格式：

```
[display1];[display2];...       每个 display：
[width]x[height]/[densityDpi][,flag1][,flag2]...
```

支持 flag：`secure`、`own_content_only`、`should_show_system_decorations`；最多 4 个；创建出的显示 `type = TYPE_OVERLAY`、`touch = TOUCH_VIRTUAL`、`uniqueId = overlay:N`。  
→ https://github.com/aosp-mirror/platform_frameworks_base/blob/android13-release/services/core/java/com/android/server/display/OverlayDisplayAdapter.java

**三星定制实测（关键，但仅 One UI 8.5）[部分证据]**：韩国 clien 论坛帖（2026-03-31，更新 2026-07-19，S26 Ultra / One UI 8.5 / Android 16）：

```
adb shell settings put global overlay_display_devices "1600x900/150,hdmi"
adb shell dumpsys display | findstr "mDisplayId="      :: 取 2 以上的 id；若有多个，取最大的-1
scrcpy --display-id <ID> -b 20M --max-fps 60 -w -K -M -S
adb shell settings put global overlay_display_devices "none"   :: 清理
```

帖子称加上 `,hdmi` 后手机会"以为接了 HDMI 显示器"并弹出**真 DeX UI**（最近任务可用；不带 `,hdmi` 在 One UI 8.5 也能出，但加上更保险）。
→ https://m.clien.net/service/board/lecture/19170925

**重要保留意见**：
- `hdmi` 并不是 AOSP 13 的 flag（AOSP 只认 3 个 flag，未知 flag 会被忽略）。`,hdmi` 能生效说明**三星改了自己的 OverlayDisplayAdapter**，但无法确认 One UI 5（Android 13）上的三星实现是否同样支持该 flag。[推测]
- 旧 DeX 依赖外部显示事件（"真 HDMI"）的证据见 §1.1；这类 overlay 显示大概率不会被旧 DeX 当成 HDMI 外接屏。[推测]
- 失败时的表现：手机屏幕上出现一个小的"模拟副屏"窗口，但主屏/该窗口里不是 DeX（可能只是 Android 桌面模式/黑屏）。

**同一思路的社区版本（XDA，2026-09）[部分证据]**：`settings put global enable_freeform_support 1` + `settings put global force_desktop_mode_on_external_displays 1` + `settings put global overlay_display_devices 1920x1080/160`，然后用 scrcpy 抓该 display，并"强制进入 freeform 桌面窗口模式"。原帖被 Cloudflare 挡住无法完整抓取，只能从搜索摘要确认前两步命令；第 3 步具体命令缺失。  
→ https://xdaforums.com/t/samsung-dex-on-stock-firmware-wired-dex.4801976/

> 这条 XDA 路线在旧 One UI 上更可能只是获得 **Android 原生 freeform 桌面模式**（force_desktop_mode_on_external_displays 是 AOSP 的桌面模式开关，scrcpy issue #6143 也用它），**不等于 Samsung DeX UI**。[推测]

**判断试验是否成功的检查清单**：

```bat
adb -s <Note20> shell dumpsys display | findstr /i "mDisplayId"
:: 期望出现一个新的 display id + 一个和 DeX 相关/overlay 的 uniqueId
adb -s <Note20> shell dumpsys window displays | findstr /i "mCurrentFocus"
:: 期望焦点落在 com.sec.android.app.desktoplauncher / com.sec.android.desktopmode.uiservice
adb -s <Note20> shell dumpsys activity activities | findstr /i "ResumedActivity"
:: 期望看到 DeX home
scrcpy --display-id=<新ID> --list-displays   :: 先看 scrcpy 能否列出
scrcpy --display-id=<新ID> --max-fps=60 -b 20M
```

### 1.4 路线 B：无线 DeX（Miracast）触发，再 `scrcpy --display-id` 接管

这是**旧 One UI 最有可能成功**的"无显示器"方案（无线 DeX 是三星官方支持的功能，Note20 Ultra 在列）：

- 三星官方中文页（Note20 Ultra 无线 DeX）：仅支持 **Miracast 智能电视**，需 **5GHz Wi-Fi**。  
  → https://www.samsung.com.cn/support/mobile-devices/how-to-use-wireless-dex-with-galaxy-note20-ultra/
- 三星官方 FAQ（2026-10）：Note 20 系列支持 DeX on PC / 无线 DeX / HDMI；One UI 7+（Android 15+）移除 DeX on PC。  
  → https://www.samsung.com/us/support/answer/ANS10001972/
- 连接方式：手机下拉通知栏 → DeX / Smart View → 选择接收端（Windows 需先开 Miracast 接收，见 §3）→ 手机端创建 DeX 显示。
- 一旦 DeX 显示存在，`scrcpy --display-id=<DeX 显示 ID>` 即可用 ADB 抓画面并注入触摸（scrcpy 3.3.1 支持副屏控制，Android 10+）。  
  → https://github.com/Genymobile/scrcpy/blob/v3.3.1/doc/video.md

**风险 [推测]**：无线 DeX 显示可能带 FLAG_SECURE/HDCP，scrcpy 抓取可能黑屏；Miracast 会话期间 Wi-Fi 与 ADB over Wi-Fi 抢带宽。**建议把 Miracast 只当"触发器"，保持接收端连接但不用其画面**。

### 1.5 路线 C：DeX for PC（官方，One UI 5 支持；见 §2）

用官方 DeX for PC 建立 DeX 会话后，理论上该 DeX 显示也存在于手机 DisplayManager 中，可尝试 `scrcpy --display-id` 接管；同时 DeX for PC 本身就是一个 PC 窗口，可直接窗口捕获。**未验证两者能否同时工作**（USB 占用/显示归属冲突）。[推测]

注意三星开发者文档明确提醒：**DeX 模式下 USB debugging 可能不可用**（插拔会退出 DeX），建议改用 Wi-Fi ADB 调试。  
→ https://developer.samsung.com/samsung-dex/testing.html

### 1.6 路线 D：ScrcpyDeX / DeXter 的 loopback Miracast（最贴近目标架构）

**机制（来自项目文档）[部分证据]**：在手机内以 `app_process`（shell，UID 2000）启动一个自定义 Java 服务端：

1. 反射三星隐藏类 `com.samsung.android.hardware.display.SemWifiDisplayParameter` / `SemWifiDisplayConfig`；
2. 在 `127.0.0.1:7236` 起一个假 Miracast RTSP sink，回放 WFD 握手（OPTIONS/GET_PARAMETER/SET_PARAMETER/SETUP/PLAY）；
3. 调 `connectWifiDisplayWithConfig()` 让 system_server 的 `RemoteDisplay` 连本机 → 三星认为有无线接收端，创建**真 DeX 显示**（项目称 flags：`FLAG_WIRELESS_DEX_DISPLAY 0x4000000`、`FLAG_EXTERNAL_DEX_HOSTING 0x20000`），显示名 `"ScrcpyDeX"`；
4. 用 `dumpsys display` / DisplayListener 拿到 display id，再用官方 scrcpy `--display-id` 串流。

- DeXter（Windows 现成客户端，zip 免安装，GPLv3；server 部分源自 ScrcpyDeX，Apache-2.0）：https://github.com/fabriciolima77/DeXter
  - README 明说：*"用 adb 在手机上跑一个小型 server（与 scrcpy 相同方式）；server 让三星'无线 DeX'连接到手机自己（127.0.0.1），于是三星在一个真实显示上创建 DeX 桌面"*；原生模式失败时回退"兼容模式"（开发者选项模拟显示 + 手机上有小浮窗）。
  - 兼容矩阵：Android 11+ / SDK≥30、Samsung；**实测仅 S23 Ultra / One UI 8.5**；Note 系列列为"Expected (untested)"。
- ScrcpyDeX 服务端报告（RTSP 细节、display id 发现、MediaCodec 参数）：https://github.com/Aureliano021/ScrcpyDex/blob/main/docs/reports/01_server_core_and_video.md

**评价 [部分证据]**：这是目前唯一"无需外接显示器、无需 Wi-Fi、无需 root、能在旧 One UI 上创建真 DeX 显示"的公开技术路线；但 One UI 5 上 `SemWifiDisplay*` 隐藏 API 是否同签名/同行为未知，且项目声明"One UI 8.5 实测"。复用前先跑 DeXter 的"兼容模式"验证 Note20 是否至少能出 DeX。

### 1.7 `settings put` 键汇总

| 键 | 用途 | 来源 |
|----|------|------|
| `overlay_display_devices` | 创建/销毁模拟副屏；`WxH/DPI[,flag]`；One UI 8.5 可用 `,hdmi` 骗 DeX | AOSP 13 源码 [证实]；clien 实测 [部分证据] |
| `enable_freeform_support` | 打开 freeform 窗口 | XDA 摘要/AOSP 开发者选项 [部分证据] |
| `force_desktop_mode_on_external_displays` | AOSP 桌面模式开关；scrcpy issue #6143 用它让虚拟显示进桌面模式 | https://github.com/genymobile/scrcpy/issues/6143 [证实] |
| （不存在）`cmd desktopmode ...` | 未发现任何公开命令 | [证实-负面] |

### 1.8 本节结论

- **One UI 5 上不要指望 `cmd desktopmode` / `am start` 直接开 DeX**；先验证 `overlay_display_devices`（含 `,hdmi`）是否被旧 DeX 识别（T0，10 分钟）。
- 若 T0 失败，走 **无线 DeX 触发 + scrcpy 接管**（T3）或 **DeXter/ScrcpyDeX**（T2）；**官方 DeX for PC**（T1）作为保底。
- 任何"新显示"创建后，统一用 `dumpsys display` + `scrcpy --list-displays` 双确认 display id，再接入自研中继。

---

## 2. Samsung DeX for PC（Windows 应用）现状

### 2.1 官方支持状态 [证实]

- 三星日本支持页（更新 2026-10-20）：**One UI 7 及以后不能使用 DeX for PC**；**One UI 6 仍可用但不提供技术支持**；替代品是 Link to Windows。  
  → https://www.samsung.com/jp/support/apps-services/changes-to-the-way-you-connect-samsung-galaxy-mobile-devices-to-pcs/
- 三星美国 FAQ（2026-10-05）：DeX on PC 支持 **Note 20 系列 / Note9 / Note10 / S9~S24 等**；**S25/S26/Z TriFold/Fold7/Flip7/Fold8/Flip8 及升级到 Android 15 + One UI 7+ 的机型不再支持**；DeX 可安装在 **Windows 10 及以上** PC。  
  → https://www.samsung.com/us/support/answer/ANS10001972/
- 三星美国支持页（2026-05-05）：*"DeX for PC is not supported on the Galaxy S25 series or other models updated to One UI 7 or later."*  
  → https://www.samsung.com/us/support/answer/ANS10003643/
- 时间线：One UI 7（2025 年初）开始移除手机侧服务；Android Authority 2025-07-31、PhoneArena 2025-07-30 均报道"DeX for PC 已死，One UI 8 用 scrcpy 复活 DeX"。  
  → https://www.androidauthority.com/samsung-dex-on-pc-one-ui-8-3582695/  
  → https://www.phonearena.com/news/samsungs-pc-dex-is-gone-but-a-new-workaround-makes-it-better-than-before_id172799

**对本项目：Note20 Ultra 是 One UI 5（Android 13），在官方 DeX on PC 支持列表内 → 官方客户端仍应可用。** [证实]

### 2.2 下载与静默安装 [部分证据 + 清单证实]

- 官方 FAQ 仍写"DeX 可安装在 Windows 10 及以上，点链接下载"；三星体验页给出 `www.samsungdex.com` / `samsung.com/.../apps/samsung-dex` 入口。  
  → https://www.samsung.com/us/support/answer/ANS10001972/  
  → https://www.samsung.com/ph/support/mobile-devices/how-to-use-samsung-dex-for-pc/
- **winget 社区清单仍维护** `Samsung.DeX`，最新 **2.4.1.22**（2026-09-12 提交），安装器信息 [证实-清单]：
  - `InstallerType: exe`，`Scope: machine`，`InstallerSwitches.Silent: /S`
  - `InstallerUrl: https://downloadcenter.samsung.com/content/SW/202310/20231026121542224/SamsungDeXSetupWin.exe`
  - 依赖 VC++ 2008/2010/2015+ x86
  - 清单：https://github.com/microsoft/winget-pkgs/tree/master/manifests/s/Samsung/DeX/2.4.1.22  
    （安装器 YAML：https://github.com/microsoft/winget-pkgs/blob/master/manifests/s/Samsung/DeX/2.4.1.22/Samsung.DeX.installer.yaml）
- 静默安装命令（二选一）：
  ```bat
  winget install --id Samsung.DeX -e --version 2.4.1.22 --silent --accept-package-agreements
  :: 或
  SamsungDeXSetupWin.exe /S
  ```
- 第三方下载站仍有 2.4.1.11（`SamsungDeXSetupWin.exe`），页面标注系统要求 Windows 11，可作备用镜像（非官方，注意校验）。  
  → https://filehippo.de/download_samsung-dex/2.4.1.11/
- winget 静默安装说明（第三方博客）：https://winget.tech/blog/install-samsung-dex-silently-with-winget

### 2.3 连接方式与限制

- **有线 USB**：官方 FAQ/支持页均要求 USB 数据线连接 PC；DeX for PC 不走 Wi-Fi（无线 DeX 是另一条路径）。[证实]
- **Windows 11**：官方只说 Windows 10 及以上；第三方站标注 Win11；社区 2025-2026 仍报告在 Win11 可装可用。**build 26300 未验证**。[部分证据]
- **USB 调试与 DeX 争用**：三星开发者文档明确 "You can't use USB debugging while the device is in the Samsung DeX station"（插拔会让设备退出 DeX），建议 Wi-Fi/Ethernet ADB。对 DeX for PC 是否完全同样适用未验证，但**强烈建议 Note20 用 Wi-Fi ADB**，USB 留给 DeX for PC。[证实 for DeX station，部分 for DeX for PC]
- **无技术支持/可能随时失效**：三星已把该应用标记退役；手机侧服务在 One UI 7 被删，说明未来系统更新可能彻底移除；One UI 5 短期风险低。[部分证据]
- **可能的兼容性问题**：DeX for PC 是 32 位老应用，依赖 VC++ 2008/2010 运行库；新版 Win11 Insider 若清理旧组件可能需要手动装运行库。[推测]

### 2.4 替代方案

| 替代 | 说明 | 证据 |
|------|------|------|
| Link to Windows | 官方推荐替代，但**没有 DeX 桌面 UI**（仅镜像/应用流/通知） | 三星官方 [证实] |
| One UI 8+：`scrcpy --new-display` | 新 DeX 支持虚拟显示；**One UI 5 不可用** | Android Authority [证实] |
| 本项目目标：adb + scrcpy server `--display-id` | 需先有 DeX 显示（见 §1） | 本报告 [推测]/[部分证据] |
| ScrcpyDeX / DeXter | loopback Miracast 造真 DeX 显示，再 scrcpy 抓取 | 项目文档 [部分证据] |

---

## 3. Windows 11（含 build 26300）恢复 Miracast 无线显示接收端

### 3.1 build 26300 是什么 [证实]

Microsoft Flight Hub：Windows 11 **26H2** 预览版（build **26300**，示例 26300.7674，2026-01-27 发布）。即 Insider 的下一版本预览通道，不是 24H2/25H2 正式版。  
→ https://learn.microsoft.com/en-us/windows-insider/flight-hub/

### 3.2 现在的"接收端"叫什么、怎么装

- Windows 11 22H2 起，旧的 **Connect** 应用不再单独提供；功能改名为 **Wireless Display**（中文：无线显示器），入口在"投影到此电脑"或"可选功能"。[证实]  
  → https://learn.microsoft.com/en-ie/answers/questions/4143575/ms-connect-app-not-available-after-installing-wire
  → https://windowsforum.com/news/enable-wireless-display-to-restore-connect-on-windows-11-miracast-receiver.378491/
- 安装方式（任选）[证实，多篇 Microsoft Q&A 2025-2026 一致]：
  1. 设置 → 系统 → **可选功能** → "查看功能" → 搜索 **Wireless display / 无线显示器** → 安装；
  2. 设置 → 系统 → **投影到此电脑** → 页面底部"需要添加'无线显示器'可选功能" → 点击安装；
  3. 管理员命令：
     ```bat
     DISM /Online /Add-Capability /CapabilityName:App.WirelessDisplay.Connect~~~~0.0.1.0
     ```
     PowerShell 亦可：`Add-WindowsCapability -Online -Name "App.WirelessDisplay.Connect~~~~0.0.1.0"`
     注意 `~~~~` 是 4 个英文波浪线。
  - 参考：https://learn.microsoft.com/en-ie/answers/questions/5919737/how-do-i-get-wireless-display  
  - https://learn.microsoft.com/en-ca/answers/questions/5955672/screen-mirroring-and-projecting-to-my-pc
- **关于 `dism /online /enable-feature /featurename:WirelessDisplay`**：
  - 这是 Windows 10 时代"可选功能（Feature）"的写法；Win11 里该能力以 **Capability（App.WirelessDisplay.Connect）** 形式交付，官方/社区的 Win11 修复流程全部用 `/Add-Capability`。[证实]
  - 用旧命令大概率返回 **Error 87："未识别 Windows 功能名称"**（同类错误的成因与修复见中文排错文）。  
    → https://www.cnblogs.com/lusuo/p/19629244
  - 验证本机是否支持：
    ```bat
    DISM /Online /Get-Capabilities | findstr /i WirelessDisplay
    Get-WindowsCapability -Online | findstr /i WirelessDisplay
    ```
    若列表里没有 → 多半是硬件不支持（Windows 会按硬件隐藏该功能）。[证实]  
    → https://learn.microsoft.com/en-us/answers/questions/5680028/add-features-option-is-not-available-on-settings-f

### 3.3 硬件前提（最容易卡住的地方）[证实]

- `netsh wlan show drivers` → 找 **"Wireless Display Supported"**，必须是 `Yes (Graphics Driver: Yes, Wi-Fi Driver: Yes)`；任一为 No 就不能做 Miracast sink。  
  → AirServer 官方检查指南：https://support.airserver.com/support/solutions/articles/43000789142-how-to-check-if-a-windows-pc-supports-miracast
- `dxdiag` 保存报告后搜 **Miracast**：显示 "Available, no HDCP" 等；显卡驱动需 WDDM。
- **纯有线（只有 Ethernet）的台式机不能当 Miracast 接收端**：Miracast 基于 Wi-Fi Direct；需要支持 Wi-Fi Direct/NDIS 6.3+ 的无线网卡（Intel AX200/AX210 需较新驱动，社区报告 ≥22.120；以 `netsh wlan show drivers` 实测为准）。[部分证据]  
  → https://learn.microsoft.com/en-gb/answers/questions/1187218/miracast
- 若硬件不支持，Windows 不会在"可选功能"里显示 Wireless Display，DISM 安装也会失败。→ 换 USB Wi-Fi 网卡（需支持 Wi-Fi Direct）或改用第三方软件（仍需同款硬件）/ 换一台笔记本。

### 3.4 第三方免费/付费 Miracast 接收软件

| 软件 | 是否支持 Miracast / Samsung DeX | 价格/状态 | 证据 |
|------|--------------------------------|-----------|------|
| Windows 自带 Wireless Display | 是（免费）；接收 Miracast，UIBC 输入需在接收端显式允许 | 免费 | [证实] MS 文档 |
| **AirServer Windows Desktop Edition** | 是：官方帮助页明确 Miracast "used by Windows 10 or newer and **Samsung devices**"；需 Miracast 兼容 Wi-Fi + 显卡、NDIS 6.3+；**与 Windows 自带接收器互斥**（会抢资源） | 买断 **$19.99**（Consumer License） | https://support.airserver.com/support/solutions/articles/43000583647 ；https://www.airserver.com/Buy/Consumer |
| AirServer Connect（硬件/另一产品） | 市场宣传 "Supports Samsung DeX"，但这是专用硬件盒子，不是 Windows 软件 | — | 经销商页 [部分证据] |
| Reflector 4 等 | 宣称支持 Miracast 接收，但 2025-2026 的官方支持度/Samsung DeX 兼容未核实 | 付费 | [推测] 不建议依赖 |
| 免费替代 | 目前没有可靠的免费第三方 Windows Miracast 接收端；可用另一台 Windows 笔记本/带 Miracast 接收的 Android 盒子作 sink | — | [推测] |

**注意**：Windows 自带 Wireless Display 与 AirServer **不要同时开**（AirServer 官方明确说 Connect/Wireless Display 会占用 Miracast 资源）。Phone Link 也可能干扰（有社区建议无线 DeX 前关闭 Phone Link）。[部分证据]

### 3.5 针对 build 26300 的落地建议

1. 先跑硬件检查（`netsh wlan show drivers`、`dxdiag`），确认 `Wireless Display Supported: Yes`。
2. 用 `Get-WindowsCapability -Online | findstr WirelessDisplay` 确认能力存在；不存在先装驱动/换网卡。
3. 安装：设置 → 可选功能 → Wireless display；失败再 `DISM /Online /Add-Capability ...`；Insider build 若组件损坏先 `DISM /Online /Cleanup-Image /RestoreHealth`。
4. 设置 → 系统 → 投影到此电脑：设为"所有位置都可用/始终允许"，记下 PIN 流程。
5. 手机端 Smart View/DeX 搜索该 PC 名称连接。Insider 预览版若接收端启动即崩，回退正式版或换另一台 PC（26300 无专门资料，**风险自担**）。[推测]

---

## 4. 三星无线 DeX 投到 Windows 的可行性与已知坑

### 4.1 可行性

- Note20 Ultra **官方支持无线 DeX**（需 Miracast 接收端 + 5GHz Wi-Fi）。[证实]  
  → https://www.samsung.com.cn/support/mobile-devices/how-to-use-wireless-dex-with-galaxy-note20-ultra/  
  → https://www.samsung.com/us/support/answer/ANS10001972/
- Windows 自带 Wireless Display 是标准 Miracast sink；理论上手机可发现并连接。三星官方口径只保证"Smart TV / 智能显示器"，**Windows PC 不在官方列表**；社区有成功案例但也有大量失败/卡顿案例。[部分证据]  
  → https://www.pcmag.com/explainers/what-is-samsung-dex-how-to-use-your-galaxy-phone-on-a-tv-or-monitor  
  → https://learn.microsoft.com/pt-br/answers/questions/3948554/dificuldades-ao-utilizar-o-samsung-dex-com-windows
- 三星官方说明：One UI 7+ 后无线 DeX 仍可用于智能电视/显示器（只是 PC 端被砍）。  
  → https://www.samsung.com/co/support/apps-services/changes-to-the-way-you-connect-samsung-galaxy-mobile-devices-to-pcs/

### 4.2 已知坑（按严重程度）

1. **延迟与抖动**：Miracast 是 Wi-Fi Direct 实时编码传输，端到端典型 100~300ms；社区/媒体普遍反馈无线 DeX 鼠标/输入延迟明显；SamMobile 建议把鼠标键盘直接接到显示端（TV）以降低感知延迟。  
   → https://www.sammobile.com/news/lower-input-lag-samsung-dex-wirelessly/  
   → https://www.pcmag.com/explainers/what-is-samsung-dex-how-to-use-your-galaxy-phone-on-a-tv-or-monitor  
   （网上"120ms、1080p"的说法多来自 AI 生成内容，**不要作为指标依据**。）
2. **画质/分辨率**：通常 1080p、受 Wi-Fi 干扰；远距离/2.4GHz 更差；HDR/高刷基本别想。[部分证据]
3. **触控回传（UIBC）**：
   - Windows 平台**支持 UIBC**：接收端可把触摸/笔/鼠标/键盘/手柄回传给 source，"if and only if the user explicitly allows this"。  
     → https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/wireless-projection-understanding
   - Windows 接收端需在"操作中心/连接通知"里勾选 **"Allow input from a keyboard or mouse connected to this display"**（旧 Connect 应用行为）。  
     → https://learn.microsoft.com/en-ie/answers/questions/3192900/unable-to-write-things-on-phone-through-pc-when-ph
   - **但 Samsung DeX 作为 Miracast source 是否接受 UIBC，三星没有公开说明**；三星官方交互方式是"手机当触摸板/蓝牙外设"，没有承诺 Windows 鼠标能直接控制 DeX。[部分证据/推测]  
     → Samsung 手册：https://downloadcenter.samsung.com/content/UM/202206/20220627142819596/SM-G736B_UM_Open_SS_Por_Rev1.0_220527.pdf
   - 结论：**不能把"Mate X2 触控回传"寄托在 Miracast UIBC 上**；触摸必须另走 ADB（scrcpy control / `input -d`）。
4. **HDCP / FLAG_SECURE**：无线 DeX 会话可能被标记为受保护显示，导致 ADB 截屏/scrcpy 抓黑；未验证，但这是"hybrid 方案"的最大技术风险。[推测]
5. **USB/Wi-Fi 资源冲突**：无线 DeX 占 5GHz 信道；ADB over Wi-Fi 同时传 H.264 会互相抢带宽；建议 Note20 用 USB ADB，Miracast 仍走 Wi-Fi（如果硬件允许 Wi-Fi 与 USB 并存）。
6. **Windows 接收端窗口**：Wireless Display 接收画面是一个受保护窗口，能否被 ffmpeg gdigrab 捕获取决于系统保护；通常可捕获，但全屏优化/DWM 可能影响。[推测]
7. **延迟敏感场景**：输入法、拖拽、视频会议不建议走 Miracast。

### 4.3 本节结论

- 无线 DeX → Windows **可作为"触发 DeX 显示"的手段**，**不建议作为视频/触控主链路**。
- 若采用：Miracast 建立 DeX 会话 → 立即用 ADB `scrcpy --display-id` 接管画面与触摸 → Miracast 接收端可最小化/静音以释放资源。是否可行需真机验证（重点看 FLAG_SECURE）。

---

## 5. scrcpy 3.x 协议细节（供 Node.js 自研 PC 中继）

> 本节面向"不依赖 scrcpy 客户端、只用 scrcpy-server + 自己实现协议"的 Node.js 中继。**以 scrcpy v3.3.1 (2025-06-19) 为准**；4.0 协议已变更，见 §5.7。

### 5.1 版本与产物

- 发布页：https://github.com/Genymobile/scrcpy/releases/tag/v3.3.1
- 服务端 jar 直链（约 88.7 KiB）：https://github.com/Genymobile/scrcpy/releases/download/v3.3.1/scrcpy-server-v3.3.1
- 客户端/服务端**版本必须完全一致**（server 启动第一个参数即版本号，不匹配直接退出）：见 develop.md "Execution"。
- scrcpy 服务端要求 Android 5+；**副屏控制要求 Android 10+**（§5.5）。[证实]

### 5.2 启动方式与 adb 隧道

```bat
:: 1) 推送 server（只推一次即可）
adb -s <Note20> push scrcpy-server-v3.3.1 /data/local/tmp/scrcpy-server.jar

:: 2) 建立 reverse 隧道：设备连 localabstract:scrcpy_<scid>，转发到 PC 的 TCP 端口
::    <scid> 是 31 位随机数；不传 scid 时 abstract 名为 "scrcpy"
adb -s <Note20> reverse localabstract:scrcpy_<scid> tcp:<PC端口>

:: 3) 启动 server（参数 key=value，顺序无关；tunnel_forward=false 即 reverse 模式）
adb -s <Note20> shell CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server 3.3.1 scid=<scid> tunnel_forward=false audio=false control=true display_id=<DeX显示ID> max_size=1920 max_fps=60 video_bit_rate=8000000 send_dummy_byte=false log_level=info
```

关键参数（来自 v3.3.1 `Options.java`，全部可传）：

| key | 类型/取值 | 说明 |
|-----|-----------|------|
| （第 1 个位置参数） | `3.3.1` | 必须等于 server 版本 |
| `scid` | hex（`Integer.parseInt(v,0x10)`） | 隧道名 `scrcpy_%08x`；不传 = `-1` → 名字 `scrcpy` |
| `tunnel_forward` | `false`（默认） | false = server 主动连（配 adb reverse）；true = server 监听（配 adb forward） |
| `audio` | `false` | 关掉音频 socket，少一个连接与握手 |
| `control` | `true`（默认） | 必须开，触摸注入靠它 |
| `display_id` | int | 抓已存在的显示（DeX 显示 id） |
| `new_display` | `WxH/DPI` 或空 | 创建新虚拟显示（与 display_id 互斥） |
| `max_size` | int（8 的倍数） | 限制长边，影响视频尺寸与坐标缩放 |
| `max_fps` | float | 帧率上限 |
| `video_bit_rate` | int（bps） | 默认 8 Mbps |
| `send_dummy_byte` | `false` | 建议显式关掉（reverse 模式本来就不发） |
| `send_device_meta` / `send_codec_meta` / `send_frame_meta` | 默认 true | 自研客户端需要 true |
| `cleanup` | 默认 true | server 退出时清理 |

源码：[Options.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/Options.java)、[Server.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/Server.java)、[develop.md](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md)

### 5.3 连接与握手顺序 [证实]

1. PC（Node）在 `127.0.0.1:<PC端口>` 监听 TCP（`adb reverse` 把设备的 abstract 连接转发到这里）。
2. 设备按固定顺序对同一 abstract 名发起 **多条 TCP 连接**：**video → audio（若开）→ control**；Node 必须按同样顺序 `accept()`。
   - `DesktopConnection.open()`：video/audio/control 依次 connect；源码：https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/DesktopConnection.java
3. **dummy byte**：只有在 `tunnel_forward=true`（server 监听）时，server 才在第一个 socket 发 1 字节 0；reverse 模式不发。建议 `send_dummy_byte=false`。
4. **第一个 socket**（有 video 时就是 video）先发 **64 字节设备名**：UTF-8、NUL 填充（`DEVICE_NAME_FIELD_LENGTH = 64`，最多 63 字节正文）。源码同上。
5. **视频 socket** 再发 **12 字节 codec meta**：`u32 codec_id` + `u32 width` + `u32 height`。源码：[Streamer.writeVideoHeader()](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Streamer.java)
   - H.264 = `0x68323634`（"h264"），H.265 = `0x68323635`，AV1 = `0x00617631`。
   - 音频 socket 的 codec meta 是 4 字节 codec id（本项目 `audio=false` 用不到）。
6. 然后视频流 = 连续的 **12 字节包头 + 裸编码包**。

### 5.4 视频包格式（v3.3.x）[证实]

每个包：

```
0..8    pts_and_flags  u64 BE
8..12   packet_size    u32 BE
12..    payload（MediaCodec 输出，H.264 通常 Annex-B 起始码）
```

`pts_and_flags` 位布局（v3.x，**没有 media flag**）：

```
bit 63 : config packet 标志（SPS/PPS 等 codec 配置数据）
bit 62 : key frame 标志
bit 0..61 : PTS（微秒）
```

示例：config 包 `pts_and_flags = 1<<63`；IDR 帧 = `pts | 1<<62`。`packet_size` 必须 > 0。

源码：[Streamer.java writeFrameMeta()](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Streamer.java)、[demuxer.c](https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/demuxer.c)

**H.264 处理要点**：scrcpy 客户端会把 config packet **拼接到下一个媒体包前面**再送解码器（`sc_packet_merger`）；自研中继若要给 Mate X2 的硬解喂流，必须在 IDR 前带上 SPS/PPS（config 包内容），或把 config 作为 extradata 单独下发。

**尺寸变化**：DeX 显示固定横屏，通常不会变；若 server 重置视频（`RESET_VIDEO`/异常重建），重新按 §5.3 解析即可（v3.x 客户端只在流开始时读一次 12B codec meta，尺寸变化通常由 SPS 携带/解码器自适应；4.0 才引入显式 session packet）。

### 5.5 控制 socket 消息格式（client → device）[证实]

统一格式：`[type: u8][payload...]`，所有整数 **大端**。类型枚举（v3.3.1）：

```
0 INJECT_KEYCODE      1 INJECT_TEXT        2 INJECT_TOUCH_EVENT   3 INJECT_SCROLL_EVENT
4 BACK_OR_SCREEN_ON   5 EXPAND_NOTIFICATION_PANEL   6 EXPAND_SETTINGS_PANEL
7 COLLAPSE_PANELS     8 GET_CLIPBOARD      9 SET_CLIPBOARD       10 SET_DISPLAY_POWER
11 ROTATE_DEVICE      12 UHID_CREATE       13 UHID_INPUT         14 UHID_DESTROY
15 OPEN_HARD_KEYBOARD_SETTINGS  16 START_APP  17 RESET_VIDEO
```

#### 触摸消息 Type=2（**32 字节**，逐字节偏移）

| 偏移 | 长度 | 字段 | 编码/取值 |
|------|------|------|-----------|
| 0 | 1 | type | `2` |
| 1 | 1 | action | MotionEvent：`0`=DOWN、`1`=UP、`2`=MOVE、`3`=CANCEL、`5`=POINTER_DOWN、`6`=POINTER_UP、`7`=HOVER_MOVE |
| 2 | 8 | pointer_id | u64 BE；`-2` = 0xFFFFFFFFFFFFFFFE（通用手指）、`-1` = 0xFFFFFFFFFFFFFFFF（鼠标）、≥0 为真实手指 id |
| 10 | 4 | x | i32 BE，**视频像素坐标** |
| 14 | 4 | y | i32 BE，视频像素坐标 |
| 18 | 2 | screen_width | u16 BE，**必须等于当前视频宽度** |
| 20 | 2 | screen_height | u16 BE，必须等于当前视频高度 |
| 22 | 2 | pressure | u16 定点：`0..0xFFFF` 表示 `0.0..1.0`（触摸按下一般 0xFFFF） |
| 24 | 4 | action_button | u32；纯触摸填 0；鼠标主键 = 1 |
| 28 | 4 | buttons | u32；纯触摸填 0；鼠标主键 = 1 |

源码：[control_msg.c sc_control_msg_serialize()](https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/control_msg.c)、[control_msg.h](https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/control_msg.h)、[ControlMessageReaderTest.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/test/java/com/genymobile/scrcpy/control/ControlMessageReaderTest.java)

**坐标语义（关键）**：
- x/y 是"客户端视频帧"像素坐标；`screen_width/height` 必须与当前视频帧尺寸一致，否则 server 直接丢弃该事件（`PositionMapper.map()` 检查不等就返回 null）。
- server 把视频坐标经 `AffineMatrix`（`max_size`/旋转/裁剪）映射到目标显示像素，再注入。
- **display id 如何决定**（`Controller.java` 注释）：
  - `--display-id` 抓已有显示：**位置类事件（触摸/滚动/鼠标）注入到该显示 id**；按键类事件也用该 display id。
  - `--new-display`：位置事件注入到 server 新建的虚拟显示 id（`displayId == -1` 时用 virtualDisplayId）。
  - 注入实现：`Device.injectEvent(event, displayId, ...)` → 非 0 display 先 `InputManager.setDisplayId(event, displayId)` 再 `injectInputEvent`。→ **这就是"向 DeX 显示注入触摸"的完整链条**（Android 10+ 支持）。
  - 源码：[Controller.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/control/Controller.java)、[Device.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Device.java)、[PositionMapper.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/control/PositionMapper.java)

**轻点/滑动的正确发法**：DOWN(x,y) → 若干 MOVE(x,y)（间隔 8~16ms）→ UP(x,y)，用同一个 pointer_id（如 -2）；不要只发 DOWN/UP 期望长按（长按需要保持 DOWN 一段时间）。

#### 其它常用消息

- **按键 Type=0（14 字节）**：`type@0`、`action u8@1`（0=DOWN,1=UP）、`keycode u32@2`（Android KeyEvent 常量）、`repeat u32@6`、`metaState u32@10`。
- **文本 Type=1**：`type@0`、`len u32@1`、UTF-8 bytes@5（最长 300 字节）。
- **滚动 Type=3（21 字节）**：`type@0`、`x i32@1`、`y i32@5`、`w u16@9`、`h u16@11`、`hscroll i16@13`、`vscroll i16@15`、`buttons u32@17`；客户端会先 `/16` 再 clamp 到 [-1,1] 转 i16 定点。
- **BACK_OR_SCREEN_ON Type=4**：`type@0`、`action u8@1`（仅 DOWN 会亮屏）。
- **SET_DISPLAY_POWER Type=10**：`type@0`、`on u8@1`。

#### device → client（同一 control socket 反向）

服务端会回 DeviceMessage（类型 1 字节 + 载荷），主要是剪贴板内容/ack。自研中继可只读不处理；建议启动参数加 `clipboard_autosync=false` 降低干扰。源码：[DeviceMessage.java](https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/control/DeviceMessage.java)。

### 5.6 Node.js 中继伪代码

```js
const net = require('net');
const { execFile } = require('child_process');

// 1) adb reverse + 启动 server 之后：
const server = net.createServer();
const conns = [];
server.on('connection', s => { conns.push(s); s.setNoDelay(true); });
server.listen(PC_PORT, '127.0.0.1', () => {
  execFile('adb', ['-s', note20, 'shell',
    `CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server 3.3.1 ` +
    `scid=${scidHex} tunnel_forward=false audio=false control=true display_id=${dexDisplayId} ` +
    `max_size=1920 max_fps=60 video_bit_rate=8000000 send_dummy_byte=false log_level=info`]);
});

// 2) accept 顺序：video 先到，control 后到（audio=false）
let videoSock, controlSock;
server.on('connection', s => { (videoSock ? controlSock = s : videoSock = s); ... });

// 3) 读满工具
async function readExact(sock, n) { /* 累积到 n 字节再返回 Buffer */ }

// 4) 握手
const name = await readExact(videoSock, 64);                    // 设备名（NUL 填充）
const meta = await readExact(videoSock, 12);                    // codec meta
const codecId = meta.readUInt32BE(0), W = meta.readUInt32BE(4), H = meta.readUInt32BE(8);

// 5) 视频循环
for (;;) {
  const h = await readExact(videoSock, 12);
  const ptsFlags = h.readBigUInt64BE(0), size = h.readUInt32BE(8);
  const isConfig = (ptsFlags >> 63n) === 1n, isKey = ((ptsFlags >> 62n) & 1n) === 1n;
  const payload = await readExact(videoSock, size);
  // 转发至 Mate X2：config 包先缓存，拼到下一个 IDR 前一起发（或作为 extradata 下发）
}

// 6) 触摸注入（视频像素坐标；screen_width/height 必须等于当前 W/H）
function touch(action, x, y, W, H, pointerId = -2n) {
  const b = Buffer.alloc(32);
  b.writeUInt8(2, 0);                         // type INJECT_TOUCH_EVENT
  b.writeUInt8(action, 1);                    // 0 DOWN / 2 MOVE / 1 UP
  b.writeBigUInt64BE(BigInt.asUintN(64, pointerId), 2);
  b.writeInt32BE(x, 10); b.writeInt32BE(y, 14);
  b.writeUInt16BE(W, 18); b.writeUInt16BE(H, 20);
  b.writeUInt16BE(action === 1 ? 0 : 0xffff, 22);  // pressure
  b.writeUInt32BE(0, 24); b.writeUInt32BE(0, 28);
  controlSock.write(b);
}
```

**工程注意**：
- Node 必须按"video → control"顺序 accept；用 `setNoDelay(true)`；为每个 socket 单独做流式解析（12B 头 + payload 可能跨 TCP 分片）。
- 双设备操作全部带 `-s <serial>`；Note20 的 reverse 用 `localabstract:scrcpy_<scid>`，Mate X2 的 receiving App 用 `adb -s <MateX2> reverse tcp:<X2端口> tcp:<PC端口>` 让 App 连 `127.0.0.1:<X2端口>`。
- 清理：`adb reverse --remove localabstract:scrcpy_<scid>`；server 进程 `cleanup=true` 默认会自清理。
- 视频转发给 Mate X2 时若用 H.264，建议 8~20 Mbps、60fps、关键帧间隔 1s；若 Mate X2 解码不稳，可退化为"PC 端解码为 JPEG 帧"（此时更依赖 PC CPU）。

### 5.7 与 scrcpy 4.0 的差异（不要混用）

master `doc/develop.md` 描述的是 **scrcpy 4.0 协议**：视频 socket 的 codec meta 只发 codec id（4B，不再有 width/height），新增 **session packet（12B，MSB=1，含 width/height）**，媒体包头新增 **media packet flag（bit63）**，PTS 缩为 61 位。
→ https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md

**结论：服务端与自研客户端必须锁定同一版本（推荐 3.3.1）；升级 server 时同步改协议解析。**

---

## 6. Android 12 上 `adb shell input -d` / `cmd input` 注入指定显示的可行性

### 6.1 结论

**可行（Android 13 已由 AOSP 源码证实；Android 12 大概率同样可行，需真机确认）。** [证实]+[部分证据]

### 6.2 AOSP 证据（Android 13）[证实]

`frameworks/base/services/core/java/com/android/server/input/InputShellCommand.java`：

```java
// 用法
Usage: input [<source>] [-d DISPLAY_ID] <command> [<arg>...]
...
private int getDisplayId() { ... "INVALID_DISPLAY" / "DEFAULT_DISPLAY" / int ... }
...
int displayId = INVALID_DISPLAY;
if ("-d".equals(arg)) { displayId = getDisplayId(); arg = getNextArgRequired(); }
...
// 注入时把 displayId 写进 MotionEvent
MotionEvent event = MotionEvent.obtain(..., displayId, DEFAULT_FLAGS);
InputManager.getInstance().injectInputEvent(event,
        InputManager.INJECT_INPUT_EVENT_MODE_WAIT_FOR_FINISH);
```

支持命令：`text` / `keyevent [--longpress|--doubletap]` / `tap x y` / `swipe x1 y1 x2 y2 [duration]` / `draganddrop` / `press` / `roll dx dy` / `motionevent DOWN|UP|MOVE|CANCEL x y` / `keycombination`。
- 源码（commit 快照）：https://github.com/aosp-mirror/platform_frameworks_base/blob/dae8e486bf616b63059f0d8f5a94bb9733a403cc/services/core/java/com/android/server/input/InputShellCommand.java
- 官方源码浏览：https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/input/InputShellCommand.java

**Android 13 起 `input` 不再是独立可执行文件，而是注册为 shell command**（由 InputManagerService 处理），所以 `cmd input` 形态在 Android 13+ 可用。  
→ https://developer.aliyun.com/article/1489543

### 6.3 Android 12 的具体情况 [部分证据]

- Android 12 时期 `input` 仍是 `app_process` 二进制（`cmds/input/src/com/android/commands/input/Input.java`），其 usage 在多个资料中即包含 `input [<source>] [-d DISPLAY_ID] <command>`，且报错文案 "Invalid arguments for display ID."；说明 `-d` 支持早于 Android 13。  
  → https://qiita.com/hylanger/items/d075e808790b67fb1a0a  
  → https://bytescope.dev/en/web-adb/commands/input-text/  
  → https://stackoverflow.com/revisions/3c709ea2-555a-4076-b1ad-742f60d0f789/view-source
- 保守做法：真机先跑 `adb shell input`（Android 12）或 `adb shell cmd input`（Android 13+）看 usage；若出现 `-d DISPLAY_ID` 即可用。
- **注意**：`cmd input` 在 Android 12 是否可用**未证实**（`cmd` 服务化是 Android 13 的重构）；Android 12 用 `adb shell input` 更稳。[推测]

### 6.4 用 `input -d` 控制 DeX 显示的限制

- 每次命令要 fork/启动 shell + 注入进程，**单次 tap 大约几十~两百毫秒**；不适合拖动、双击、连续手势、游戏。
- 只支持单指（一个 pointer），没有 hover/滚轮/多点触控；复杂交互用 scrcpy control 或 `motionevent` 组合。
- 坐标为**该 display 的像素坐标**（不是主屏缩放后坐标）；需要知道 DeX 显示分辨率（`scrcpy --list-displays` 或 `dumpsys display`）。
- 需要 display 已存在且 id 正确；DeX 显示 id 通常 ≥2（主屏为 0）。
- 若目标显示是受保护/安全显示，`input` 注入不受影响，但截屏会黑（见 §4）。

示例：

```bat
adb -s <Note20> shell input -d 2 tap 640 360
adb -s <Note20> shell input -d 2 swipe 400 300 900 300 300
adb -s <Note20> shell input -d 2 keyevent KEYCODE_BACK
adb -s <Note20> shell input -d 2 text hello
```

### 6.5 替代方案对比（向 DeX/虚拟显示注入触摸）

| 方案 | 支持副屏/虚拟显示 | 多点/拖动 | 延迟 | 依赖 | 评价 |
|------|-------------------|-----------|------|------|------|
| **scrcpy control socket（推荐）** | 是（`InputManager.setDisplayId`，Android 10+） | 是（DOWN/MOVE/UP、pointer id、按键、滚动） | 低（单 TCP，事件级） | 需 scrcpy-server | 与 §5 中继天然一体 |
| `adb shell input -d` | 是（Android 13 AOSP 证实） | 单指为主；`motionevent` 可拼 | 中高（每命令一进程） | 仅 adb | 调试/兜底好用 |
| `sendevent` | **否**（绑定物理输入设备节点，无法指定虚拟显示） | 可 | 低 | shell 权限/设备节点 | 不适合本场景；[部分证据] |
| uiautomator / UiAutomator2 | 默认屏为主；副屏支持有限 | 有限 | 中 | 需 instrumentation | 不适合 DeX 自由窗口；[推测] |
| minitouch | **否**（注入到触摸屏设备，不区分 display） | 是 | 低 | /dev/input 权限 | 不适合虚拟显示；[推测] |
| **DeX for PC 窗口 + PC 鼠标（SendInput）** | 不适用（PC 窗口注入） | 鼠标级（点击/拖拽） | 中 | DeX for PC | T1 保底方案 |

---

## 7. 风险清单与必须真机验证的事项

| 优先级 | 待验证项 | 验证方法 | 失败影响 |
|--------|----------|----------|----------|
| P0 | One UI 5 上 `overlay_display_devices "... ,hdmi"` 能否触发真 DeX | `settings put` → `dumpsys display` → `dumpsys window displays`（看 desktoplauncher）→ `scrcpy --display-id` | 决定 ADB-only 路线是否成立 |
| P0 | scrcpy `--display-id` 抓 DeX 显示是否黑屏（FLAG_SECURE/HDCP） | 抓一帧取平均亮度；对比截屏 | 视频链路不可用 |
| P0 | 触摸注入到 DeX 显示是否生效（scrcpy control） | 发 tap 观察 DeX 光标/应用响应 | 触控回传不可用 |
| P1 | DeX for PC 2.4.1.22 在 Win11 26300 安装/运行，且与 Wi-Fi ADB 并存 | 装 + USB 连 + `adb devices` 走 Wi-Fi | T1 保底方案可行性 |
| P1 | DeXter/ScrcpyDeX server 在 One UI 5 的 loopback 是否成功 | 先跑 DeXter 兼容模式 → 原生模式；看日志 `[nativo]` | T2 路线可行性 |
| P1 | 双设备 `adb reverse` 端口规划（Note20 reverse + Mate X2 reverse 不能撞端口） | `adb -s ... reverse --list` | 中继数据面失败 |
| P2 | Windows Miracast sink 硬件是否支持 | `netsh wlan show drivers`/`dxdiag` | T3 路线直接淘汰 |
| P2 | Samsung DeX 是否接受 Windows UIBC 输入 | 连上后在接收端勾选 "Allow input..."，用 PC 鼠标点 DeX | 触摸很难借 Miracast 回传 |
| P2 | H.264 config packet 给 Mate X2 解码器的兼容性 | 首帧黑/花屏则把 SPS/PPS 拼到 IDR 或转 JPEG | 画面异常 |

**其它风险**：
- DeXter 客户端是 **GPLv3**，若把它打包进闭源产品需评估；ScrcpyDeX server 是 **Apache-2.0**，复用 server 更友好。[部分证据]
- scrcpy 协议是"内部协议"，随版本变化；自研中继必须锁版本（3.3.1）并做版本探测。[证实]
- 三星系统更新（One UI 5→6）可能改变 DeX/OverlayDisplay 行为；上线前回归。[推测]
- 本文所有"实测"均来自网络网友，**目标机型未验证**；建议按 T0→T1→T2→T3 顺序做快速证伪。

---

## 8. 参考来源汇总

**Q1 DeX 触发**
- https://m.clien.net/service/board/lecture/19170925 （overlay_display_devices + hdmi + dumpsys + scrcpy --display-id，One UI 8.5 实测）
- https://xdaforums.com/t/samsung-dex-on-stock-firmware-wired-dex.4801976/ （freeform + overlay 路线，仅搜索摘要可见）
- https://blog.gitcode.com/2e2cba922d70a5cb2be56da213ee02e6.html （--start-app desktoplauncher 黑屏；需先物理/Miracast 激活）
- https://www.androidauthority.com/samsung-dex-on-pc-one-ui-8-3582695/ （One UI 8 之前 DeX 不支持虚拟显示）
- https://forum.developer.samsung.com/t/trigger-dexonpc-manually/5725 （官方：无 PC 连接无法手动启动 DexOnPC）
- https://github.com/aosp-mirror/platform_frameworks_base/blob/android13-release/services/core/java/com/android/server/display/OverlayDisplayAdapter.java （overlay 显示语法与 flag）
- https://github.com/yume-chan/ya-webadb/discussions/418 （"DeX 需要真 HDMI" 讨论）
- https://github.com/fabriciolima77/DeXter （loopback Miracast + scrcpy）
- https://github.com/Aureliano021/ScrcpyDex/blob/main/docs/reports/01_server_core_and_video.md （RTSP loopback、display 创建 flags、MediaCodec）
- https://sysapps.bayton.org/packages/com.sec.android.app.desktoplauncher （DeX home 包，含 Note20 Android 13 观测）
- https://www.samsung.com.cn/support/mobile-devices/how-to-use-wireless-dex-with-galaxy-note20-ultra/ （Note20 Ultra 无线 DeX 官方）

**Q2 DeX for PC**
- https://www.samsung.com/us/support/answer/ANS10001972/ （兼容列表、Windows 10+、One UI 7+ 移除）
- https://www.samsung.com/us/support/answer/ANS10003643/ （同上说明）
- https://www.samsung.com/jp/support/apps-services/changes-to-the-way-you-connect-samsung-galaxy-mobile-devices-to-pcs/ （One UI 7+ 不可用，One UI 6 可用无支持）
- https://github.com/microsoft/winget-pkgs/tree/master/manifests/s/Samsung/DeX/2.4.1.22 （安装器 URL/静默参数）
- https://downloadcenter.samsung.com/content/SW/202310/20231026121542224/SamsungDeXSetupWin.exe （官方安装包直链，winget 清单引用）
- https://filehippo.de/download_samsung-dex/2.4.1.11/ （Windows 11 要求，第三方）
- https://developer.samsung.com/samsung-dex/testing.html （DeX 下 USB debugging 注意）
- https://www.androidauthority.com/samsung-dex-on-pc-one-ui-8-3582695/ 、https://www.phonearena.com/news/samsungs-pc-dex-is-gone-but-a-new-workaround-makes-it-better-than-before_id172799

**Q3 Windows Miracast 接收端**
- https://learn.microsoft.com/en-us/windows-insider/flight-hub/ （build 26300 = Windows 11 26H2 预览）
- https://learn.microsoft.com/en-ie/answers/questions/4143575/ms-connect-app-not-available-after-installing-wire （Connect 改名 Wireless Display）
- https://learn.microsoft.com/en-ie/answers/questions/5919737/how-do-i-get-wireless-display （安装路径）
- https://learn.microsoft.com/en-us/answers/questions/5680028/add-features-option-is-not-available-on-settings-f （硬件不支持则隐藏）
- https://learn.microsoft.com/en-ca/answers/questions/5955672/screen-mirroring-and-projecting-to-my-pc （DISM Add-Capability）
- https://www.cnblogs.com/lusuo/p/19629244 （Error 87 / 能力名写法）
- https://support.airserver.com/support/solutions/articles/43000583647 （AirServer Miracast 要求、与 Connect 互斥）
- https://support.airserver.com/support/solutions/articles/43000789142-how-to-check-if-a-windows-pc-supports-miracast （检查 Miracast）
- https://www.airserver.com/Buy/Consumer （$19.99 买断）

**Q4 无线 DeX → Windows**
- https://www.samsung.com.cn/support/mobile-devices/how-to-use-wireless-dex-with-galaxy-note20-ultra/ （Miracast TV + 5GHz）
- https://www.samsung.com/us/support/answer/ANS10001972/ （Note20 无线 DeX 支持）
- https://learn.microsoft.com/en-us/windows-hardware/design/device-experiences/wireless-projection-understanding （Windows UIBC）
- https://learn.microsoft.com/en-ie/answers/questions/3192900/unable-to-write-things-on-phone-through-pc-when-ph （接收端"允许输入"勾选）
- https://www.sammobile.com/news/lower-input-lag-samsung-dex-wirelessly/ （无线 DeX 输入延迟）
- https://www.pcmag.com/explainers/what-is-samsung-dex-how-to-use-your-galaxy-phone-on-a-tv-or-monitor （无线 DeX 光标延迟）
- https://learn.microsoft.com/pt-br/answers/questions/3948554/dificuldades-ao-utilizar-o-samsung-dex-com-windows （DeX 无线连 Win11 的疑难）
- https://m.samsungmembers.cn/thread-3472583-4-10.html （用户反馈无线连接卡顿，仅供参考）

**Q5 scrcpy 协议**
- https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md （协议 4.0；握手/包格式）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/doc/video.md （--display-id / 副屏控制 Android 10+）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/doc/virtual_display.md （--new-display）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/DesktopConnection.java （64B 设备名、socket 顺序、dummy byte）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Streamer.java （12B codec meta / 12B 包头 / bit63/62）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Device.java （setDisplayId 注入）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/control/Controller.java （displayId 语义、position→display 映射）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/control/PositionMapper.java （坐标校验/映射）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/control_msg.c （触摸 32B 序列化偏移）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/control_msg.h （消息类型枚举）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/test/java/com/genymobile/scrcpy/control/ControlMessageReaderTest.java （逐字段期望值）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/app/src/demuxer.c （3.3.1 客户端解析）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/Options.java （server 全部 key）
- https://github.com/Genymobile/scrcpy/releases/download/v3.3.1/scrcpy-server-v3.3.1 （server jar 直链）
- https://github.com/Keivry/scrcpy-protocol/blob/main/PROTOCOL.md （第三方对 3.3.3 线格式的整理，用于交叉验证）

**Q6 input -d**
- https://github.com/aosp-mirror/platform_frameworks_base/blob/dae8e486bf616b63059f0d8f5a94bb9733a403cc/services/core/java/com/android/server/input/InputShellCommand.java （AOSP 源码：-d + displayId 注入）
- https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/input/InputShellCommand.java （官方源码浏览）
- https://developer.aliyun.com/article/1489543 （Android 13 input 重构说明 + usage）
- https://qiita.com/hylanger/items/d075e808790b67fb1a0a （usage 含 -d）
- https://bytescope.dev/en/web-adb/commands/input-text/ （-d 参数与错误信息）
- https://wenku.csdn.net/answer/ajem3ou6isth （版本支持对比表，低可信）
- https://github.com/Genymobile/scrcpy/blob/v3.3.1/server/src/main/java/com/genymobile/scrcpy/device/Device.java （副屏注入机制对照）

---

## 9. 追加调研（2026-10-31 晚；含 Lead 真机实测校正）

> 本节在首版报告之后追加。**Lead 已在 Note20 Ultra（SM-N9860 / Android 13 / One UI 5.1）上实测**，修正/确认了 §1 的若干推断；同时补齐"Windows 端 DeX 客户端还能不能拿到"与"非 GitHub 渠道拿 scrcpy-server"。

### 9.1 Lead 实测结论（优先级高于本文 §1 的推测）

| 实测项 | 结果 | 对方案的影响 |
|--------|------|--------------|
| `adb shell cmd desktopmode ...` | 有 `desktopmode` 服务，但返回 **"No shell command implementation"** | 彻底排除 `cmd desktopmode` 路线 [证实-实测] |
| overlay 副屏 + `am start --display <overlay id>` 起 DeX launcher | launcher 能起但 **1 秒内被杀**；DMS 的 HardwareManager 判定 `mIsExternalDisplayConnected=false` | **旧 DeX 不把 OVERLAY 当外接屏**，overlay 路线可放弃（与 §1.3 的保留意见一致）[证实-实测] |
| 系统内 DeX 组件 | `com.sec.android.app.dexonpc`（含 DOPDiscoveryService/DOPService）、`com.sec.android.desktopmode.uiservice`、`com.sec.android.dexsystemui` 均在 | 手机侧 DeX for PC 服务存在；配合官方 Windows 客户端有机会工作 [证实-实测] |
| 相关设置项 | `dexonpc_connection_state=0`、`service.dexonpc.running=0` | 说明 DeX for PC 会话尚未启动（未连接 PC），不是被移除 |

**结论**：One UI 5.1 上要出真 DeX，只剩三类"外部显示事件"：① 物理 HDMI/DP（含 EDID 假负载）；② 官方 DeX for PC（USB 或无线）；③ 无线 DeX（Miracast sink）。纯 adb 造显示 + am start 已被实测否决。

### 9.2 Windows 端 DeX 客户端：仍可获取 [证实-官方口径 + 部分证据-镜像]

**支持性结论（官方）**：三星 Latin America 支持页（2025-04）原文：*"DeX on PC works with Windows 10 and Windows 11 PCs using just a USB cable, or wirelessly."*
→ https://www.samsung.com/latin_en/support/apps-services/what-is-samsung-dex/

- **Windows 11：官方支持**；**连接方式：USB 线或无线（Wi-Fi）都支持**。无线连接不要求 Miracast（DeX for PC 走普通 Wi-Fi 网络发现，与无线 DeX 的 Miracast 是两套机制）。
- **手机侧条件**：One UI ≤ 6（One UI 7+ 已移除）。Note20 Ultra One UI 5.1 **符合**；且 Lead 已确认 `com.sec.android.app.dexonpc` 与相关服务在设备上。

**版本与下载渠道**：

| 版本 | 来源 | 说明 |
|------|------|------|
| **2.4.1.27**（截至 2025-11 最新） | FileHorse：https://www.filehorse.com/download-samsung-dex/ （95.2 MB，标注 Windows 10/11） | 下载由站点/作者服务器提供，可作主镜像 |
| 2.4.1.27 | Softpedia：https://www.softpedia.com/get/Tweak/System-Tweak/Samsung-DeX.shtml （95.2 MB，Windows 11/10） | 备用镜像 |
| 2.4.1.27 | 腾讯应用宝（国内 CDN，可达性好）：https://sj.qq.com/appdetail/com.tencent.pcgame.samsamsungdex （95.24 MB） | 国内优先 |
| 2.4.1.27 | 土耳其 techolay 镜像：https://techolay.net/sosyal/indir/samsung-dex.331/ | 备用 |
| **2.4.1.22** | 三星官方 downloadcenter 直链（winget 清单引用）：`https://downloadcenter.samsung.com/content/SW/202310/20231026121542224/SamsungDeXSetupWin.exe` | 最"官方"，若域名可达优先 |
| 2.4.1.11（旧） | 三星官方 downloadcenter：`https://downloadcenter.samsung.com/content/SW/202210/20221019170343938/SamsungDeXSetupWin.exe` | 旧版备用 |

- winget 社区清单仍在维护 `Samsung.DeX`（2.4.1.22，2026-09 更新），安装器为 EXE、`Silent: /S`：
  - `winget install --id Samsung.DeX -e --silent --accept-package-agreements`
  - 清单：https://github.com/microsoft/winget-pkgs/tree/master/manifests/s/Samsung/DeX/2.4.1.22
- 注意：FileHorse 页面有一句"NOTICE: Samsung discontinued this app in January 2022"与事实不符（实际是 2025 年 One UI 7 起停止支持）；仅说明站点仍在分发旧安装包。
- **安装/运行风险**：老 32 位 EXE，依赖 VC++ 2008/2010/2015+ 运行库；Win11 Insider 26300 未实测，若安装失败先补运行库/兼容模式；USB 与 ADB 争用 → 建议 USB 给 DeX for PC、ADB 走 Wi-Fi。

### 9.3 若 DeX for PC 客户端拿不到/装不上：替代方案排序（更新版）

1. **HDMI EDID 假负载（强烈推荐先买）**：USB-C→HDMI 转接头 + HDMI EDID 假负载（"HDMI dummy plug"，几十元）。手机认为接了真 HDMI 显示器 → 真 DeX 启动；随后 **Wi-Fi ADB + scrcpy `--display-id`** 抓该 DeX 显示并注入触摸。
   - 优点：不依赖 Windows 客户端、不依赖 PC Wi-Fi Miracast 硬件、不改手机；scrcpy 抓 DeX 先例见 issue #4157（S23 Ultra/Android 13 用 `scrcpy --display 2` 看到 DeX 桌面）。
   - 风险：DeX 显示可能带 FLAG_SECURE → scrcpy 黑屏（需实测）；假负载需支持 1080p/4K EDID。[部分证据]
2. **ScrcpyDeX / DeXter loopback**：在手机内起 loopback Miracast 服务端造真 DeX 显示，再 scrcpy `--display-id`。
   - Release asset（api.github.com 可读；下载走 `Accept: application/octet-stream`）：
     - ScrcpyDeX v1.1：`https://api.github.com/repos/Aureliano021/ScrcpyDex/releases/assets/593534063`（单文件 EXE，约 80 MB，内嵌 `scrcpydex-server.jar`）
     - DeXter v0.5.0：`https://api.github.com/repos/fabriciolima77/DeXter/releases/assets/665910946`（zip，约 79.6 MB，含 server jar + scrcpy + adb）
   - 注意：DeXter v0.5.0 release notes 写"Windows 10 2004+ / Win11 且 Wi-Fi 兼容 Miracast"，与 README "无需 Wi-Fi/Miracast（loopback）"表述矛盾；可能 0.5.0 改为真实 Miracast 接收端模式，使用前先确认模式。One UI 5 上 `SemWifiDisplay*` 隐藏 API 兼容性未验证。[部分证据]
3. **Windows Miracast 接收端 + 无线 DeX**（仅当 PC 有 Wi-Fi Direct 网卡）：免费 Wireless Display 可选功能，或 AirServer（$19.99）。
   - 先检查：`netsh wlan show drivers` → `Wireless Display Supported: Yes (Graphics Driver: Yes, Wi-Fi Driver: Yes)`；否则第三方软件也救不了。
   - 触控回传别依赖 UIBC；Miracast 只当触发器，画面/触摸走 ADB scrcpy。[部分证据/推测]
4. **DeX for PC 镜像站兜底**：2.4.1.27 多镜像 + 官方 2.4.1.22 直链（见 §9.2）。

### 9.4 非 GitHub 渠道获取 scrcpy-server（PC 直连 github.com 超时时）

| 渠道 | 具体做法 | 拿到的版本 | 备注 |
|------|----------|-----------|------|
| **npm：@fullalien/scry** | `npm pack @fullalien/scry` → 解包，文件 `resources/scrcpy-server-v4.0`（732,226 B，sha256 `hJJL1WSh62CJyHLHUh+WgFiXf5H1/wJRSox0r/MhDzo=`） | **v4.0 协议** | 1.2 MB 包，registry.npmjs.org 可达；v4.0 需按 §5.7 解析（无 width/height、session packet、media flag） |
| **npm：@scrcpy-installer/win32-x64** | `npm pack @scrcpy-installer/win32-x64`（33 MB 解包，1847 文件） | 2024-07 打包，约 scrcpy 2.x | 含完整 Windows scrcpy 包（含 scrcpy-server 与 scrcpy.exe）；2.x 基础字段（12B codec meta / 12B 包头 / 32B touch）与 3.x 相同，可作后备；版本号需以包内 `scrcpy.exe --version` 对齐 |
| **npm：@yume-chan/fetch-scrcpy-server** | `npx @yume-chan/fetch-scrcpy-server` | 取决于其下载源 | 脚本会从 GitHub 下载，直连失败时无效，仅作备选 |
| **GitHub 加速镜像** | `https://ghproxy.net/https://github.com/Genymobile/scrcpy/releases/download/v3.3.1/scrcpy-server-v3.3.1`（同类：gh-proxy.com、mirror.ghproxy.com） | 任意（推荐 v3.3.1） | 国内最常用的 GitHub 代理；成功率随代理状态波动 |
| **Debian/Ubuntu 包** | 从国内镜像下载 `scrcpy*.deb`，解包取 `/usr/share/scrcpy/scrcpy-server` | 取决于发行版（多为 2.x/3.x） | 需自行确认版本；Debian 包站点当前查询异常，未验证 |
| **api.github.com 资产接口** | `curl -L -H "Accept: application/octet-stream" https://api.github.com/repos/Genymobile/scrcpy/releases/assets/<id>` | v3.3.1（若官方 release 有 server 资产） | api.github.com 可达；最终 302 到 objects.githubusercontent.com，是否可达需试 |

> 版本策略建议：**自研 Node 中继优先锁定 v3.3.1**（本文 §5 表格即按 3.3.1 写）。若只能拿到 v4.0（npm scry），需改：视频握手只读 4B codec id；每包先看首字节 MSB 区分 session(12B) vs media(12B 头+payload)；media 包头 bit63=media?（详见 §5.7 与 master develop.md）。若只能拿到 2.x（npm scrcpy-installer），基础触摸/视频字段与 3.x 相同，但需用该包内 `scrcpy.exe --version` 得到版本号作为 server 启动第一个参数。

### 9.5 与首版报告冲突处的更正

- §1.1/§1.3 的 `overlay_display_devices + ,hdmi` 路线：**在 One UI 5.1 上已被 Lead 实测否决**（DMS 不认 OVERLAY 为外接屏）。该路线只在 One UI 8 的"新 DeX"上被网友实测有效（clien 帖），不要用于 Note20 Ultra。
- §1.2 排查命令中的 `cmd desktopmode`：实测存在服务但无 shell 命令实现，可删掉该尝试。
- §2 的 "DeX for PC 连接方式"：官方新增证据明确支持 **Win11 + USB 或无线**（比首版更乐观）。
