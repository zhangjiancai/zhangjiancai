# 桌面时钟 DeskClock

把 Windows 桌面变成一块秒级时钟：**纯黑背景 + 只有一个彩色时钟**，像动态壁纸一样待在桌面图标下面，颜色随意换，带一整套防烧屏机制。

```
┌──────────────────────────────────────┐
│   [桌面图标] [桌面图标]              │  ← 图标在时钟上面
│            0 9 : 4 1 : 0 7           │  ← 只有这一块是亮的
│                                      │
└──────────────────────────────────────┘  ← 其余全是 #000000
```

它不是窗口、不置顶、不在任务栏、也不出现在 Alt+Tab 里 —— 打开任何程序都会正常盖住它，跟你原来的桌面壁纸一样。

---

## 快速开始

```powershell
cd D:\zjc20\Documents\deepseek\deskclock

# 壁纸模式（默认，就是你要的效果）
pwsh -File .\start-clock.ps1

# 全屏 kiosk（整台机器当专用时钟）
pwsh -File .\start-clock.ps1 -Mode kiosk

# 普通窗口（调试用）
pwsh -File .\start-clock.ps1 -Mode window

# 关掉
pwsh -File .\stop-clock.ps1
```

`start-clock.ps1` 依次做：拉起本地服务（端口被占就自动往后找）→ 拉起「屏幕常亮」守护 → 启动壁纸宿主。

**开机自启**（已装好，走 `wscript` 隐藏启动、不弹黑框）：

```powershell
pwsh -File .\install-autostart.ps1     # 注册两个计划任务
pwsh -File .\remove-autostart.ps1      # 取消
```

| 任务 | 触发 | 作用 |
| --- | --- | --- |
| `DSH-DeskClock` | 登录后 20 秒 | 拉起服务 + 壁纸时钟 |
| `DSH-DeskClock-Watchdog` | 每 5 分钟 | 宿主崩了自动重启（宿主正常时立即退出，开销≈0） |

---

## 怎么改设置

壁纸模式下时钟没有键盘焦点，用**托盘图标**（右下角托盘里叫「桌面时钟」）：

- 双击 → 打开设置页
- 右键 → **亮度**（100% / 60% / 30% / 10% / 3% / 恢复自动，临时覆盖 2 小时后自动回到时间表）
- 右键 → 打开设置 / 连接米家 / 手机遥控页 / 在浏览器里打开时钟 / 退出

也可以直接在浏览器访问：

- `http://127.0.0.1:7781/config` 完整设置页
- `http://127.0.0.1:7781/remote` 手机遥控页（同一局域网可用，躺床上调亮度）
- `http://127.0.0.1:7781/` 时钟本体（想在浏览器里全屏看时间时用）

设置**改完即时生效**，不用重启时钟（走 SSE 推送）。所有设置存在 `config.json`。

> 端口不保证是 7781：Windows 的 Hyper-V/WSL 会动态保留端口段，被占时服务会自动往后找，实际端口写在 `runtime-port.txt`。

---

## 动画

数字不是硬跳的：每秒变化时，**旧笔画按余辉式淡出、新笔画淡入**，是逐段（7 段里哪几段变就动哪几段）算的，不是整块淡入淡出。冒号可选「硬闪」或「缓慢呼吸」。

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 数字渐隐 | 220ms | 0 = 干脆跳变 |
| 冒号 | 硬闪 | 硬闪 / 呼吸 |
| 冒号过渡 | 关 | 打开后冒号明暗也带过渡 |

帧循环是**事件驱动**的：空闲时每秒只醒 1~2 次，只有过渡那 200 毫秒才跑 22fps，跑完立刻回到低频。壁纸要常驻 24 小时，不能一直烧 CPU。

实测开销（1470×924，8 线程）：**约 4% 单核 / 0.5% 总占用**。光晕在**半分辨率**上算完再放大回来（blur 的像素代价降到 1/4），肉眼无差别。

---

## 断开远程后，把会话交还物理屏

锁屏界面（`LogonUI` 跑在 Winlogon 安全桌面）普通程序画不进去，所以「锁屏上显示实时时钟」做不到。
但你的真实需求是「远程断开后，物理机屏幕上还有时钟」—— 这个能做：

**RDP 断开 → `tscon <id> /dest:console` 把会话挪回物理控制台**，会话保持登录且不锁屏，
壁纸时钟继续显示。

```powershell
pwsh -File install-rdp-console.ps1     # 开启（建计划任务 DSH-DeskClock-RDPConsole，HIGHEST）
pwsh -File remove-rdp-console.ps1      # 关闭并清理
pwsh -File tools\rdp-console.ps1 -Status    # 看当前判定
```

看护进程每 **3 秒**检查一次，规则是：

| 情况 | 动作 |
| --- | --- |
| RDP 会话变成 `Disc`（断开） | 立刻（约 4 秒内）执行 `tscon`，不等宽限 |
| 断开前就已经锁屏（`LogonUI` 在该会话里） | **什么都不做** —— 手动 Win+L 绝不会被撤销 |
| 会话还是连着的 | 不做 |
| RDP 重新连上（`Disc`/控制台 → `Active`） | 不做任何事；会话回到远程客户端 |
| **接管成功（会话已回到物理控制台）** | 3 秒后自动"显示桌面"：`Shell.Application.MinimizeAll()`，等价于 Win+D，把残留窗口最小化，露出壁纸时钟 |

"显示桌面"走的是服务端接口 `POST /api/desktop/show`（`tools/show-desktop.ps1`）——
COM 对象不能跨会话，所以必须由**用户会话里**的服务进程执行，会话 0 的看护只负责触发。

> **必须跑在会话 0（SYSTEM）**：进程在自己的会话里，`qwinsta` 和 WTS API 都会把自己的会话
> 报成 `Active`，永远看不到 `Disc`。计划任务因此注册成 `/ru SYSTEM /sc onstart`。
> 这也是前面几轮「日志什么都看不到」的真正原因。

`tscon` 的退出码不可靠（`Start-Process` 重定向时可能读空），所以判定成功与否看**会话的实际状态**：
执行后会话不再 `Disc` 就算成功。

一键关闭：删掉 `rdp-console.enabled` 文件即可（看护进程会在下一轮退出）。

> **安全提醒**：交还后物理机处于解锁状态，在场的人可以直接操作。这台机器只在家用的话可以接受，
> 别在共用环境里开。
>
> **和 LockBright 的关系**：交还后会话是「未锁屏」，LockBright 就不会再在夜间把面板调到 0%，
> 双重降亮的冲突自动消失；它早上 07:30 拉满亮度的功能仍然有效。

---

## 睡眠联动（推断，不需要手表）

时钟按「你睡了没有」调整亮度，信号全在本地：**人在传感器 Pro 的 32 个分区 + 键鼠空闲**。

小米人在传感器 Pro 会把房间切成 **A-1…A-16 / B-1…B-16 共 32 个格子**，每格独立报「有人无人」。
时钟每 20 秒批量读一次（33 个属性一次请求），用**分区图有没有变化**判断你在不在动：

| 信号 | 含义 |
| --- | --- |
| 分区图 45 分钟没变化（夜间窗口 22:00–10:00） | 判定睡着 → 压暗到 3% |
| 分区图连续 2 次轮询都在变 | 判定起床（翻个身只算 1 次，不会误判） |
| 键鼠有输入 | 判定醒着 |

标定「床」之后更准：**只有床那一格有人，才可能判睡着**，坐在书桌前不会被当成睡觉。

设置页「房间联动（米家）」下面那排格子就是实时分区图，站到床边点「标为床」即可。

实测数据：一个人在房间时，只有 **A-4** 这一格是 1（他在书桌前），其余 31 格全 0 ——
所以不能用「整屋有人」这个聚合值，那永远是 1。

| 阶段 | 行为 |
| --- | --- |
| 入睡后 `grace` 分钟（默认 20） | 压暗到 `sleepLevel`（默认 3%） |
| 睡着期间 | 起夜（走动 / 动键鼠）不压暗 |
| 判定起床 | `wakeRamp` 分钟内余弦渐亮 |
| 白天 | 回到时间表 |

实测（房间模拟无人 + 关掉活跃保持）：

```
推断入睡  → sleepOut=null, source=inferred, 亮度 3.0%
出现活动  → sleepOut 被填上，亮度回到时间表 78%
```

参数在设置页「睡眠联动（手表）」里：睡着亮度 / 入睡宽限 / 起床渐亮 / 判定入睡时长。
没有权限、不联网、不读任何健康数据。

> 如果哪天拿到了真实手表数据（见下一节为什么拿不到），把它写进 `sleep` 对象即可，
> 下游逻辑完全一样 —— `source` 会变成 `watch`，推断自动让位。

---

## 手表数据（为什么读不到）

**结论：红米手表 / 小米手环的睡眠数据，在这台机器上拿不到。** 实测过三条路：

| 尝试 | 结果 |
| --- | --- |
| `mi-fitness` SDK 扫码登录 | 生成的码是小米账号登录码，**手机扫了提示「二维码不支持」** |
| 复用米家 `passToken` 换健康凭据 | 凭据拿到了（`STS 交换成功`），但读自己 uid 报 `FamilyMemberNotFoundError 未找到亲友` |
| 读亲友数据 | 只能读到共享给你的家人（`get_relatives` 返回 `Mom (UID: 2631359263)`），不包括你自己 |

根因：这个 SDK 的定位就是「通过亲友列表获取其他账号的健康数据」，不开放读自己。

要走通只能去小米开放平台注册开发者应用拿 OAuth 授权，代价远大于收益。
**所以时钟改用上面那套本地推断** —— 效果一样，还不依赖任何账号。

---

## 房间联动（米家人在传感器）

比「键鼠空闲」更准的信号：房间里的米家人体存在传感器报「有人」，时钟就保持亮度。

设置页 →「房间联动（米家）」：勾选启用 → 从下拉里选设备（31 台设备会自动列出，传感器排前面）→ 设亮度下限。

实测数据流：

```
人在传感器 Pro (xiaomi.sensor_occupy.p1)
  → siid 2 / piid 1 = occupancy-status  (0=无人, 1=有人)
  → xgg cloud device watch --follow --interval-ms 10000   （只读轮询）
  → 服务端 room 状态 → SSE 推给时钟页
  → 亮度 = max(时间表, 联动下限)
```

> **一个坑**：`xgg cloud device watch` 推的是「初始快照 + **值变化**」，值不变就一直没有事件。
> 所以不能用「多久没收到数据」来判断失效 —— 人在屋里坐着不动两小时，会被误判成无人。
> 现在改成看**监听进程存活状态**（`room.ok`），时间戳只做 12 小时的僵死兜底。

验证结果（把时间表临时压到 5% 测的）：

| 条件 | 实际亮度 |
| --- | --- |
| 有人（传感器 value=1） | 45%（联动下限生效） |
| 无人 | 回落到键盘活跃下限 21% |
| 手动覆盖 3% | 3%（手动永远优先） |

> **只读**。不控制你的任何设备，也不往网关里写规则。每 10 秒轮询一次。

---

## 活跃保持（不用米家也能用的联动）

时间表是死的，人是活的。凌晨 2 点时间表给 7%，但你人还在电脑前敲键盘 —— 这时候 7% 根本看不清。

宿主进程每 15 秒读一次系统的**键鼠空闲时间**（`GetLastInputInfo`）并上报给本地服务：

- 窗口内（默认 3 分钟）有输入 → 亮度 `max(时间表, 下限)`，默认下限 30%
- 超过窗口没输入 → 乖乖回落到时间表的值
- 上报超过 90 秒没更新（宿主挂了）→ 不参与判断，避免卡在一个虚高的亮度

这条完全是本地的，不依赖任何账号/网络，也不需要米家。

---

## 防烧屏做了什么

1. **纯黑底** —— `#000000`。OLED 上这部分像素是关掉的，LCD 上也不发光。
2. **软件调光** —— 不碰系统亮度，直接对整个波形做透明度，纯黑部分不受影响，不会「黑底发灰」。
3. **双层光晕** —— 数字外圈两层模糊叠加，边缘是渐变的，没有锐利的高对比边界。
4. **像素漂移** —— 整个时钟按 Lissajous 轨迹缓慢游走（默认横向 ±14px、纵向 ±9px、周期 11 分钟，横纵周期故意不同，避免规律性回到原点）。
5. **时段亮度曲线** —— 按一天里的时间点插值调亮度，清晨渐亮、睡前渐暗。
6. **夜间变色** —— 变暗的同时颜色向暖红过渡，减少蓝光与高亮区域。
7. **定时全黑** —— 可选：睡着那几小时整个屏幕纯黑，动鼠标/按键临时点亮（kiosk 模式有效）。
8. **呼吸微调** —— 可选：亮度极缓慢起伏，避免长时间恒定。
9. **屏幕常亮守护** —— `keepawake.ps1` 用 `SetThreadExecutionState` 让显示器不睡，不改系统电源设置，退出即恢复。

默认亮度曲线：

| 时间 | 06:30 | 07:30 | 09:00 | 12:00 | 19:00 | 21:30 | 23:00 | 00:30 | 02:00 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 亮度 | 16% | 55% | 90% | 100% | 85% | 42% | 22% | 14% | 7% |

两点之间余弦缓动过渡。

---

## 外观可调项

主色 / 夜间色、光晕强度、笔画粗细、秒的亮度、七段数码管 / 字体排印两种样式、12-24 小时制、是否显示秒、冒号闪烁、是否显示日期。

---

## 它是怎么塞进桌面的

Windows 的桌面是 `explorer.exe` 画出来的一棵树。在你这台机器（Win11 26H2）上实测结构是：

```
Progman  ("Program Manager")
├─ SHELLDLL_DefView   ← 桌面图标
├─ SysListView32
└─ WorkerW            ← 壁纸层
```

宿主程序（`host/`，C# + WebView2）做的事：

1. 建一个无边框、无任务栏、不抢焦点的窗口，里面装 WebView2 打开时钟页面；
2. `SetParent` 到那个壁纸层 `WorkerW`；
3. 尺寸跟着壁纸层的客户区走（不是跟着屏幕，避免多屏/DPI 算错）；
4. 后台每 5 秒检查父窗口还在不在 —— explorer 崩溃重启、改分辨率后会自动重新挂载；
5. 关掉 Chromium 的「被遮挡就降频/停渲染」，否则壁纸层会被判定为不可见、时钟冻住。

判断是否挂成功用 `GetAncestor(GA_PARENT)` 而不是 `GetParent`（后者对非 `WS_CHILD` 窗口返回的是 owner，会误判）。

### 开机自启的坑：WorkerW 可能还没建好

开机登录后 20 秒启动时，`explorer.exe` 有时**还没把 `WorkerW` 建出来**，只有 `Progman` 和 `SHELLDLL_DefView`。
旧的兜底逻辑是「给 Progman 发 `0x052C` 让 shell 建层 → 直接挂 Progman」，问题是**发完没有重新查找**：
后来建出来的 `WorkerW` 会把时钟整个盖住，表现就是**壁纸上看不到时钟**，而且
`EnsureAttached()` 发现父窗口没变还会认为一切正常、永不纠正。

现在的处理：

1. 发完 `0x052C` 后**重新扫描 6 次**（每次 250ms），扫到 `WorkerW` 就用它；
   `0x052C` 全进程只发一次，避免反复让 shell 创建 WorkerW；
2. 如果仍然只能挂 `Progman`，看门狗每 5 秒重试一次，真正的 `WorkerW` 一出现就**自动升级重挂**
   （最多 5 分钟），日志会写 `发现真正的壁纸层…重新挂载`。

排查用宿主日志 `%LOCALAPPDATA%\DeskClock\host.log`，正常应看到：

```
已挂到壁纸层 WorkerW 0x10616（Progman 下的 WorkerW），尺寸 1920x1080
```

出现 `（兜底 Progman）` 就说明只挂到了壳上，时钟不可见。

---

## HTTP API

服务监听本机；项目目录下存在 `lan.enabled` 文件时监听 `0.0.0.0`（手机遥控需要）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/state` | 当前状态：`{level, color, override, presence, room, config, serverTime}` |
| POST | `/api/presence` | 宿主上报键鼠空闲：`{"idleSeconds":42}`；会通过 SSE 推给时钟 |
| GET | `/api/xiaomi/status` | 米家授权/设备/网关绑定状态（服务重启会自动从本地凭据恢复） |
| GET | `/api/config` | 读取配置 |
| PUT / PATCH | `/api/config` | 写配置（PATCH 深合并，服务端会做范围收敛） |
| POST | `/api/override` | 临时亮度 `{"level":0.2,"minutes":30}`；`{"clear":true}` 恢复自动 |
| GET | `/api/events` | SSE 推送（`state` / `notice`） |
| POST | `/api/message` | 在时钟上弹一句提示 `{"text":"该睡了","seconds":6}` |
| GET | `/api/health` | 存活检查 |

```powershell
# 临时压到 5%，40 分钟后自动恢复
Invoke-RestMethod http://192.168.31.217:7781/api/override -Method POST `
  -ContentType 'application/json' -Body '{"level":0.05,"minutes":40}'
```

---

## 文件结构

```
deskclock/
├── server.mjs                本地服务：静态页 + 配置持久化 + SSE + API
├── public/
│   ├── index.html            时钟页（纯黑全屏）
│   ├── clock.js              渲染引擎：七段数码管、光晕、漂移、调光
│   ├── clock.css
│   ├── level.mjs             共享逻辑（亮度曲线/颜色插值/配置清洗）
│   ├── config.html/js        设置面板
│   └── remote.html           手机遥控页
├── host/                     C# 壁纸宿主（WebView2）
│   ├── DeskClockHost.csproj
│   ├── Program.cs
│   ├── ClockForm.cs          WorkerW 挂载 + 托盘菜单 + 自愈
│   ├── Native.cs             Win32 封装
│   └── NuGet.config          华为云镜像（nuget.org 在国内常年连不上）
├── start-clock.ps1           启动器（服务 + 常亮 + 时钟窗口）
├── stop-clock.ps1            关闭
├── build-host.ps1            重新编译宿主
├── keepawake.ps1             屏幕常亮守护
├── run-clock.vbs             隐藏启动 start-clock.ps1（登录自启用）
├── run-keepawake.vbs         隐藏启动 keepawake.ps1
├── install-autostart.ps1     注册登录自启计划任务
├── remove-autostart.ps1      取消
├── gateway/                 米家中枢网关联动（xgg CLI + 说明）
│   └── README.md
├── tools/
│   ├── preview.mjs           无头 Chrome 截图 + 控制台日志（调试前端）
│   ├── capture-wallpaper.ps1 只截壁纸层（不影响上层窗口）
│   ├── check-encoding.ps1    检查 .ps1/.vbs 有没有混入非 ASCII
│   ├── doctor.ps1            一键自检（服务/宿主/常亮/任务/编码）
│   ├── find-gateway-url.py   从浏览器记录里找极客版地址
│   └── gateway-login.ps1     6 位码登录网关 + 导出设备清单
├── config.json               你的设置（自动生成）
├── runtime-port.txt          实际监听端口（自动生成）
└── lan.enabled               存在即开启局域网访问
```

> `.ps1` / `.vbs` 全部只用 ASCII —— 它们由 `powershell.exe` 5.1 / `wscript` 拉起，无 BOM 的中文会被按 GBK 解码，轻则乱码重则直接语法错误。
> 改完跑一下 `pwsh -File tools\check-encoding.ps1` 自检。

---

## 调试

**一键自检**（服务、宿主、挂载、常亮、两个计划任务、亮度、米家/手表桥、房间联动、编码、亮度逻辑测试）：

```powershell
pwsh -File tools\doctor.ps1
```

亮度那套「手动 > 睡眠 > 房间 > 活跃 > 时间表」的优先级是最容易改坏的地方，单独有回归测试：

```powershell
node --test tools\test-level.mjs     # 11 项，全部应 pass
```

```
=== DeskClock doctor ===
server health               PASS   port 7781, up 36s
host process                PASS   pid 9152
wallpaper layer             PASS   已挂到壁纸层 WorkerW 0x1E0E4E（Progman 下的 WorkerW），尺寸 2940x1848
display awake               PASS   SetThreadExecutionState held by host
task DSH-DeskClock          PASS   Status: Ready
task DSH-DeskClock-Watchdog PASS   Status: Ready
clock level                 PASS   30% (idle 88s, color #ff6c30)
xiaomi bridge               PASS   phase=pending, ready=True
ps1/vbs encoding            PASS   all pure ASCII
all checks passed
```

其它：

```powershell
# 前端：抓一张真实渲染的图，并打印页面控制台错误
node tools\preview.mjs "http://127.0.0.1:7781/?noSSE=1&t=09:41:07" shots\day.png 1920 1080

# 壁纸层：不打扰上层窗口地截一张
pwsh -File tools\capture-wallpaper.ps1 -Out shots\wp.png

# 宿主日志
Get-Content "$env:LOCALAPPDATA\DeskClock\host.log" -Tail 20
```

`?t=HH:MM:SS` 冻结时间，`?noSSE=1` 关长连接（无头截图必须开，否则 Chrome 等不到「加载完成」）。

日志：`logs/server.log`、`logs/launcher.log`、`%LOCALAPPDATA%\DeskClock\host.log`。

---

## 米家联动

见 [gateway/README.md](gateway/README.md)。

**入口：托盘图标 → 「连接米家…」**，或直接打开 `http://127.0.0.1:7781/mijia`。

那是一个三步向导：手机米家 App 扫码 → 选设备 → 通过云端自动取 6 位码并绑定中枢网关。
二维码 3 分钟过期会自动换新的，不用手抄验证码。

已就绪：中枢网关极客版地址 `http://192.168.31.110/`、协议工具链 `@eyaeya/xgg-cli@3.2.2`。
绑定成功后 `gateway/inventory.json` 里就是你家的设备/规则/变量清单。

手表（Redmi Watch）的睡眠数据在小米运动健康云里，中枢网关读不到 —— 要让时钟按真实入睡时间变暗，
还需要单独的睡眠数据接入（同一套米家云授权可以复用）。

---

## 已知限制

- 壁纸层窗口只覆盖**主屏**。多屏要扩展需要每屏一个宿主。
- 局域网 API 没有鉴权，同网段设备都能改亮度/配置。家里局域网可以接受，外网别开。
- 时钟本身不联网，断网照常走。
- 换用户登录会话、explorer 强制重启后，宿主会在 5 秒内自动重新挂载；宿主进程本身被杀，看门狗会在 5 分钟内拉起来（实测 12 秒）。
