# DexCast —— 把三星 Note20 Ultra 的 DeX 投到华为 Mate X2 上

一句话：**Note20 Ultra 通过 Wi‑Fi 跑无线 DeX → 这台 Windows 电脑当 Miracast 接收端和中继 → Mate X2 上的 DexCast App 通过局域网直连电脑、全屏显示 DeX 桌面，并在 Mate X2 上点按/滑动反向操作 DeX。**

> 已装成**常驻服务**：电脑开着时，**Mate X2 随时打开 DexCast App，约 15~20 秒就能连上 Note20 的 DeX**；关掉 App 90 秒后自动收起（Note20 恢复普通手机）。**Mate X2 的数据通道完全走局域网，不需要 adb。**
>
> ⚠️ **重要前提**：电脑必须保持「**已登录 + 未锁屏**」——接收端是 UWP「无线显示」应用，Windows 锁屏/断开远程会话会把它挂起，手机就扫不到电脑（表现为 DeX 界面「No compatible display found」或服务里「接收端启动失败」）。建议关闭自动锁屏/睡眠。

![Mate X2 上的 DeX 桌面（局域网直连）](docs/img/matex2_lan_dex.png)
*Mate X2 实拍（截图）：全屏显示 Note20 的 DeX 桌面（上下黑边是 16:9 → 屏幕比例的自适应留边）*

![在 Mate X2 上点按打开浏览器](docs/img/matex2_lan_browser.png)
*在 Mate X2 上点「浏览器」图标，Note20 的 DeX 里真的打开了 Samsung Browser —— 触控双向*

---

## 一、当前的连接方式（重点）

| 链路 | 用什么连 | 说明 |
| --- | --- | --- |
| Note20 ↔ 电脑 | **Wi‑Fi**（无线 DeX / Miracast）+ **无线 adb** | 无线 adb 只在 Wi‑Fi 上，不插线；用来触发 DeX、抓画面、注入触控 |
| 电脑 ↔ Mate X2 | **局域网 TCP 直连**（Wi‑Fi） | Mate X2 的 App 直接连电脑的 `192.168.31.102:27183/27184`，**不用 adb、不用 USB、不用 adb reverse** |

- **Mate X2 完全不需要 adb**：手动点一下桌面上的 DexCast 图标就能用（App 默认连 `192.168.31.102`）。
- **Note20 需要无线 adb**（这是当前免 root 方案的硬性条件）：DeX 的「启动、画面抓取（scrcpy-server）、触控回注」都必须有 shell 权限；没有 root 的情况下只有 adb 能给这个权限。好消息是它是**无线 adb**，不用插线。
- 电脑上会用到：Windows 可选功能「Wireless Display」（Miracast 接收端）+ PC 中继（Node.js）+ scrcpy-server（跑在 Note20 上，adb 推过去的临时文件）。

---

## 二、怎么用（日常）——「随时打开就连上」

### 推荐：装一次常驻服务，之后 Mate X2 打开 App 就能看 DeX

本机已经装好并验证：**电脑开机登录后自动在后台挂起**，Mate X2 一打开 DexCast App（它自己会连 `192.168.31.102`）→ 后台服务收到请求 → 自动唤醒 Note20、启动无线 DeX、拉起中继 → Mate X2 约 **15~20 秒**后出画面；关掉 App 约 **90 秒**后自动收起（Note20 恢复普通手机，省电）。全程不需要手动跑脚本。

![随时打开就连上：服务自动拉起 DeX](docs/img/service_auto_dex.png)
*Mate X2 上打开 DexCast 后，后台服务自动激活 Note20 的无线 DeX（图中右侧是 DeX 的通知栏）*

安装 / 卸载（本机已安装，这一步只在换电脑时做）：
```powershell
cd D:\zjc20\Documents\deepseek\dexcast
# 安装为「登录时自启」的隐藏计划任务，并立即启动
powershell -ExecutionPolicy Bypass -File .\install-dexcast-service.ps1
# 停止并卸载
powershell -ExecutionPolicy Bypass -File .\install-dexcast-service.ps1 -Uninstall
```

日常只需要：
1. 电脑开着（登录状态，服务在后台；不需要登录后手动操作）；
2. Note20 开着机、连着同一 Wi‑Fi、无线调试开着（服务会自动 `adb connect`，端口变了会用 mDNS 自动发现）；
3. Mate X2 上也**点开 DexCast App** → 等十几秒出 DeX；
4. 不用了直接退出/杀 App → 90 秒后服务自动收起 DeX。

日志：`dexcast-service.log`（服务状态机）、`relay\dexcast-relay.log`（中继/视频）。  
服务参数（改默认行为需改 `dexcast-service.ps1` 顶部/参数并重跑 `install-dexcast-service.ps1`）：`-IdleTeardownSec=90`（App 关闭后收起时间）、`-WarmTimeoutSec=150`。

### 手动模式（调试/临时用，与常驻服务二选一）

如果不想用常驻服务（或服务已卸载），可以用一次性脚本：
```powershell
cd D:\zjc20\Documents\deepseek\dexcast
powershell -ExecutionPolicy Bypass -File .\start-dexcast.ps1 -NoWait   # 启动（可用 -NoMateX2Adb、-UpdateApp、-ShowReceiver）
powershell -ExecutionPolicy Bypass -File .\stop-dexcast.ps1            # 停止
```
> ⚠️ 装了常驻服务时不要再用 `start-dexcast.ps1`（会抢端口），要么先用 `install-dexcast-service.ps1 -Uninstall` 停掉服务，要么只让服务干活。

前置（本机已完成，换电脑才需要重做）：
1. Windows 可选功能 **Wireless Display**（`App.WirelessDisplay.Connect`）已安装 —— 让电脑能当 Miracast 接收器；
   换电脑时装法（管理员 PowerShell）：
   `dism /online /add-capability /capabilityname:App.WirelessDisplay.Connect~~~~0.0.1.0`
2. **Samsung DeX for PC**（三星官方客户端）已安装 —— 本方案不依赖它，但建议保留；
3. Note20 与电脑在**同一个 Wi‑Fi**，Note20 已开「无线调试」并与本机电脑配对过；
4. Mate X2 与电脑在**同一个 Wi‑Fi**；DexCast App 已安装（换 APK 时可用 USB adb 装一次，之后可完全不用 adb）；
5. 电脑防火墙已放行 TCP 27183/27184（安装/启动脚本都会自动加规则）。

Mate X2 操作方式：
- **单指点按** = DeX 鼠标左键点击
- **单指按住拖动** = 拖动窗口/滚动列表
- 左上角 1/6 区域**双击** = 退出 App

**App 连接目标（PC 的 IP）**：App 默认连 `192.168.31.102`（`start-dexcast.ps1` 装/启 App 时会同步当前 IP）；常驻服务不依赖 Mate X2 的 adb。如果电脑 IP 变了：手动模式下重跑 `start-dexcast.ps1` 即可同步；或临时用 USB 执行 `adb shell am start -n com.zjc.dexcast/.MainActivity --es pc_host <新IP>`。

---

## 三、架构

```
┌──────────────┐   Wi-Fi 无线 DeX（Miracast/WFD）   ┌─────────────────────────────┐
│ Note20 Ultra │ ────────────────────────────────▶ │ Windows 电脑                 │
│  DeX 桌面    │                                    │ 1) Wireless Display 接收端   │
│  (display 2) │                                    │    (Miracast sink，窗口移屏外)│
└──────────────┘                                    │ 2) relay（Node.js 中继）     │
        ▲                                           │    - scrcpy 协议抓 display 2 │
        │ 触控回注：scrcpy control 协议（display 2） │    - 硬件 H.264 原样转发      │
        │ 走 Note20 的无线 adb                        │    - 触控 JSON → scrcpy 控制  │
        │                                           │    - 监听 0.0.0.0:27183/27184│
        │                                           └──────────────┬──────────────┘
        │                                                          │ 局域网 TCP（Wi-Fi）
        │                                                          │ 无需 adb / 无需 USB
        │                                                          ▼
        │                                           ┌─────────────────────────────┐
        └───────────────────────────────────────────│ Mate X2 上的 DexCast App    │
                                                    │ - 直连 192.168.31.102:27183  │
                                                    │ - MediaCodec 硬解 H.264      │
                                                    │ - SurfaceView 全屏/letterbox │
                                                    │ - 触控 → JSON 回传            │
                                                    └─────────────────────────────┘
```

关键点：
- **Note20 不需要外接屏幕/HDMI 假负载**：Win11 自带的无线显示接收端就是一个标准 Miracast 显示器，三星会自动把 DeX 桌面无线开到它上面。
- **视频不是截屏**：中继直接用 scrcpy 协议从手机取 **手机硬件编码的 H.264**（`--display-id=2`），延迟和清晰度远好于抓窗口/截屏。
- **Mate X2 数据通道是纯局域网**：App 自己作为 TCP 客户端连电脑；不依赖 adb reverse、不需要电脑去连手机。
- **触控双向**：Mate X2 App 把触摸坐标按 letterbox 换算成 DeX 源坐标，经电脑中继用 scrcpy 控制协议注入到 Note20 的 display 2。

---

## 四、目录与组件

| 路径 | 说明 |
| --- | --- |
| `dexcast-service.ps1` | **常驻服务**：守门 → 被 Mate X2 App 触发后自动唤醒/启动 DeX + 中继；空闲自动收起 |
| `install-dexcast-service.ps1` | 安装/卸载常驻服务（注册登录自启计划任务、隐藏窗口、立即启动） |
| `start-dexcast.ps1` | 手动一键启动（探测 IP / 防火墙 / 接收端 / 触发 DeX / 起中继 / 拉起 App / 等 Mate X2 连上） |
| `stop-dexcast.ps1` | 手动一键停止（关中继 / 退 App / 断 DeX） |
| `android/` | Mate X2 接收端 App 源码 + `build/dexcast.apk` + 构建脚本 `build.ps1` |
| `relay/` | PC 中继（Node.js）。`server.mjs` 支持 ffmpeg/screen/pipe/scrcpy 多种视频源 |
| `relay/scrcpy-client.mjs` | scrcpy-server 协议客户端（解析 H.264、编码触控注入） |
| `docs/protocol.md` | Mate X2 App ↔ 中继 的视频/控制协议（DX2V 头 + H.264 Annex-B + JSON 行） |
| `docs/research-source.md` | 立项时的技术调研（DeX 激活方式、scrcpy 协议、DeX for PC 等） |
| `docs/env.md` | 本机环境与设备参数速查 |
| `tools/scrcpy/` | scrcpy 3.3.3（只用到 `scrcpy-server` 和 adb；中继不用 scrcpy 客户端） |

技术栈：Android 原生 Java（无 gradle，aapt2/javac/d8/apksigner 直接构建）/ Node.js（零外部依赖，除备用 ffmpeg）/ Windows 可选功能 Wireless Display + adb（只用于 Note20 无线调试）。

---

## 五、已验证（真机）

- [x] **常驻服务「随时连上」**：装成登录自启任务后，Mate X2 打开 App → 服务自动唤醒 Note20 + 启动无线 DeX + 起中继 → 约 15~20 秒出画面；关掉 App 90 秒后自动收起（Note20 恢复普通手机），再次打开 App 又自动恢复
- [x] `start-dexcast.ps1` 从零启动全链路（含 Note20 无线 DeX 激活、自动点手机确认框）
- [x] 视频：scrcpy 抓 DeX `display_id=2`，H.264 1920×1080，Mate X2 MediaCodec 硬解，全屏沉浸、等比留边
- [x] **Mate X2 局域网直连**：中继日志里客户端来自 `192.168.31.226`（Mate X2 的 Wi‑Fi IP），两端 `adb reverse --list` 为空 → 数据链路不经过 adb
- [x] 触控：Mate X2 点按 DeX 桌面「浏览器」→ Note20 display 2 前台变成 `com.sec.android.app.sbrowser/.SBrowserMainActivity`；点「Play 商店」→ `com.android.vending/.AssetBrowserActivity`
- [x] 断线重连：中继断开后 App 显示 `Waiting for PC...` 并自动重连、重读 DX2V 头恢复画面
- [x] 接收端窗口**最小化会挂起断流**，本方案把它**移到屏幕外**（保持接收，电脑屏幕可正常使用）
- [x] 两台手机锁屏时脚本/服务会尝试唤醒（Note20 无密码锁时可 adb 自动解锁；有密码锁需人工解锁一次）
- [x] Note20 无线调试端口变化时，服务会用 mDNS 自动发现新地址（无需手工改配置）

---

## 六、已知限制 / 注意

1. **电脑要开着并保持「已登录 + 未锁屏」**：Miracast 接收端（UWP 无线显示）+ 中继都跑在这台电脑上。常驻服务挂在登录会话里（不是 Windows 服务）；**Windows 锁屏、注销、断开远程会话、睡眠/关机都不行**——锁屏会导致接收端 UWP 被挂起，手机扫描不到电脑。建议电源计划关闭睡眠、关闭屏幕保护/自动锁屏（账户登录选项里「需要登录」设为「从不」更省心）。
2. **Note20 需要保持解锁亮屏**（启动时）：DeX 启动要求手机解锁；脚本会设置 30 分钟屏幕超时并尝试唤醒，但如果手机有密码锁，仍需要你手动解锁一次。DeX 跑起来后 Note20 屏幕会变成触控板，通常不会再锁。
3. **Mate X2 不要锁屏/折叠**：锁屏时 App 拿不到 Surface；脚本会设置常亮 + 30 分钟超时，但请不要按电源键锁屏或折叠手机。
4. **无声音回传**：目前只有画面 + 触控，声音仍在 Note20 上播放（可后续加音频通道）。
5. **单指触控**：暂不支持双指缩放/多指手势；滚动用单指拖动。
6. **分辨率**：DeX 固定 1920×1080，Mate X2 内屏 2480×2200 → 上下黑边自适应。可在 Note20 DeX 设置里改分辨率，但需重跑脚本。
7. **延迟**：Note20 ↔ 电脑的无线 DeX 本身有额外延迟；scrcpy 抓取 → 电脑 → 局域网到 Mate X2 这一段是低延迟的。日常办公/浏览够用，不适合高帧率游戏。
8. **Note20 的系统版本限制**：免 root 的 DeX 画面抓取依赖 scrcpy-server（Android 11+），三星 One UI 7 之后 DeX for PC 官方支持结束，但本方案不依赖 DeX for PC。

---

## 七、为什么不能「两台手机完全直连」？

- 三星 DeX 是「往一块外接显示器输出桌面」：Note20 只认 **HDMI**、**无线 DeX（Miracast 接收器，如电视/本接收端）**、**DeX for PC** 三类接收端。
- Mate X2 是手机，USB‑C **没有视频输入能力**（手机不是显示器），也不会被 Note20 识别成 DeX 显示器；USB‑C 对 USB‑C 直连当显示器 = 不行。
- 纯软件绕过（在 Note20 里伪装成 Miracast 接收器、让 DeX 开在自己身上，开源 DeXter 的思路）需要 `CONFIGURE_WIFI_DISPLAY` 权限；本机 Note20 是三星签名权限，adb shell 拿不到（实测 `SecurityException`）→ 免 root 走不通。

### 为什么 Note20 必须用无线 adb？（不用 adb 的替代方案）

当前免 root 方案里，Note20 侧要做的三件「特权操作」都只有 shell 权限能做：
1. 触发/控制无线 DeX（点快捷开关、点手机确认框）；
2. 抓 DeX 虚拟显示的画面（scrcpy-server 以 shell 身份跑）；
3. 把 Mate X2 的触控注入 DeX（scrcpy control / `input -d 2`）。

若完全不使用 adb，可选的替代：
- **官方 Samsung DeX for PC（无线）**：由三星客户端自己处理手机侧特权，然后改成「抓 Windows 上的 DeX 窗口」→ Mate X2。缺点是画质/延迟是窗口抓取级别，且无线 DeX for PC 需要先完成一次配对；
- **root 手机**：可以直接装采集/注入服务，不建议；
- **HDMI EDID 假负载 + Note20 发送端 App**：DeX 在 HDMI 假负载上跑起来后，仍需要 Shizuku/adb 这类通道去抓那个显示并注入触控（普通 App 的 MediaProjection 只能抓默认屏幕）。

所以现状是：**Mate X2 侧已完全不用 adb；Note20 侧保留无线 adb（不插线），这是体验最好、最稳的折中。**

---

## 八、常见问题

| 现象 | 处理 |
| --- | --- |
| 打开 Mate X2 上的 DexCast 后一直 `Waiting for PC...` | ① 电脑是否开机并已登录、**没有锁屏/断开远程会话**；② 看 `dexcast-service.log` 是否在 WARMING/ACTIVE；③ Note20 是否解锁亮屏（有密码锁需人工解锁一次）；④ 看 `relay\dexcast-relay.log` |
| Note20 的 DeX 连接页显示 **「No compatible display found」** | Windows 侧接收端没在广播：通常是**电脑锁屏/会话断开**导致 UWP 接收端被挂起。解锁电脑保持登录即可；必要时重启一次「Wireless Display」应用（任务管理器结束 `Receiver.exe`，开始菜单重新打开它） |
| 常驻服务没在跑 | `powershell -File install-dexcast-service.ps1` 重新安装/启动；日志看 `dexcast-service.log` |
| 启动脚本报「90 秒内无线 DeX 没有连上」 | 检查电脑的 `Wireless Display` 是否在运行；Note20 是否**解锁亮屏**；Note20 与电脑是否同一 Wi‑Fi；Note20 无线调试是否还连着（`adb connect 192.168.31.158:38313`） |
| 脚本说「没等到 Mate X2 连上来」 | 确认 Mate X2 与电脑同一 Wi‑Fi、已点开 DexCast App；确认电脑防火墙放行了 27183/27184；确认 App 里的 PC IP 与当前电脑 IP 一致（脚本/服务会打印当前 IP） |
| Mate X2 上只有黑屏 + `Waiting for PC (IP)...` | 中继没起/显示 id 变了/防火墙拦了：看 `relay\dexcast-relay.log`，重启服务或重跑 `start-dexcast.ps1` |
| Mate X2 锁屏后不恢复 | 解锁手机，App 会自动重连（1 秒重试） |
| 电脑 IP 变了 | 有 adb 时重跑 `start-dexcast.ps1` 或服务安装脚本会同步新 IP；没有 adb 时用 USB 执行 `adb shell am start -n com.zjc.dexcast/.MainActivity --es pc_host <新IP>` |
| Note20 重启后无线调试端口变了 | 常驻服务会自动用 mDNS 发现新端口；手动脚本需要把新地址填进 `$Note20` |
| 想彻底停掉常驻服务（含禁止开机自启） | `powershell -File install-dexcast-service.ps1 -Uninstall` |
| 想看到电脑上的接收端画面（调试） | 手动模式：`start-dexcast.ps1 -ShowReceiver` |

---

## 九、环境（本机）

- Note20 Ultra：SM‑N9860，Android 13（One UI 5.1），无线 adb `192.168.31.158:38313`
- Mate X2：HUAWEI TET‑AN50，Android 12，LAN IP `192.168.31.226`（App 直连电脑，不依赖 adb）
- 电脑：Windows 11（Wireless Display 可选功能已装）、局域网 IP `192.168.31.102`、Node.js v22、Android SDK 34/36、JDK 17
- scrcpy：3.3.3（只用 server 端，`tools/scrcpy/scrcpy-server`）

更多细节见 `docs/`（协议、调研、环境）与 `relay/README.md`、`android/README.md`。
