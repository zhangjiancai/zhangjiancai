# 渡口 DOCK · 个人工具箱导航站

> 把散落在电脑上的工具、服务与设置，泊到同一个入口。

渡口 DOCK 是一个在本机独立运行的个人工具箱与系统控制台：集中导航现有功能，读取真实的进程、接口和 Windows 服务状态，并让每一件工具都能在页面上开启、关闭和调整常用选项。它不依赖 DSH 的网页进程。

当前版本 **v2.0.0**（2026-12-27：第 10 件工具升级为 **Siri** 桌面语音助手。DOCK 已同步 **Siri 2.1 / 2.2 / 2.3 / 2.4 / 2.5 / 2.6** 展示口径（2.2 新增四档动画速率，默认很慢 1.9×，可在 Siri 面板底部与托盘设置；2.3 默认改用专用本地声学关键词检测 KWS，旧 ASR 仅作兜底；2.4 设置中心支持唤醒自动校准与朗读驱动 / 音色 / 语速 / 音调 / 音量设置；2.5 唤醒分区升级为「让 Siri 学我的叫法」个性化声学模板学习，新增「短语动作」，并让光珠自转随四档动画速率平滑慢放；2.6 修复 The. 误提交与麦克风释放 / 回退，个人门控不一致时自动停用坏门控，并新增本机「语音历史」默认开、只存成功唤醒后的唤醒 / 指令与学习录音，可关闭 / 清空）：Siri 是 DSH 的语音桌面入口，本地唤醒 / 提示音隔离 / 空闲自动隐藏，常见应用指令走本地快速通道，未命中交给 DSH 桌面智能体调用 PowerShell、文件与联网工具真正操作电脑；可从渡口启动、唤出，并通过总开关管理 `DSH-Siri` 登录自启与进程。更早已有 2026-12-26 眠声 1.3.0 后台守夜、2026-12-25 每周 DSH 自动更新、2026-12-24 晚 v1.4.1 修复实时频谱仪麦克风并新增局域网 HTTPS 入口 `3444`、UPS 守护、简洁界面、定时服务、实时功率与全量启停）。

![总览](docs/overview.png)

## 1. 打开方式

| 入口 | 地址 | 适用场景 |
| --- | --- | --- |
| 桌面 / 开始菜单快捷方式 | 双击 **渡口 DOCK** | 最方便；快捷方式已内嵌访问口令 |
| 局域网 HTTP | `http://192.168.31.22:3090/` | 同一 Wi‑Fi 下的电脑和手机；首次需输入口令 |
| 局域网 HTTPS | `https://192.168.31.22:3444/` | 同一 Wi‑Fi；自签 CA（与 DSH 3443 同一张证书）；安全上下文，可用麦克风 |
| Tailscale HTTPS | `https://zjc20250914.tail92dd7d.ts.net:8443/` | 已加入 tailnet 的设备；安全上下文，手机可用麦克风 |

- 访问口令在 [`data/access-key.txt`](data/access-key.txt)。带口令的完整链接写在 `data/access-links.txt`（均只保存在本机，别转发给他人）。
- 快捷方式位于真实桌面 `D:\OneDrive_Personal\OneDrive\Desktop\渡口 DOCK.url` 和开始菜单程序目录，搜索“渡口”也能打开。
- 服务只面向本机 / 局域网 / tailnet，没有公网端口。
- 升级后旧页面请刷新一次；新版本为 **v2.0.0**。直接用局域网 HTTP 打开频谱仪时，卡片会显示“需 HTTPS”，点“用 HTTPS 打开”会自动衔接登录并跳到安全入口；详见第 14 节。Siri 2.1 的定位、启动、唤出、状态口径与总开关见第 18 节。

## 2. 里面有什么

### 总览

- 顶部是一条**主机概况**：主机名、局域网地址、在线工具数、正常服务数、当前时间和日期。去掉了大号问候语、装饰图、「此刻」大时钟等装饰；时间仍会实时更新。
- **常用工具**：固定常用工具，点击直接打开或启动；没有固定时给出简单提示。
- **桌面时钟控制卡**：实时亮度、临时覆盖状态、100 / 60 / 30 / 10% 覆盖档位、恢复自动、打开时钟 / 完整设置 / 手机遥控。档位持续时长来自桌面时钟设置里的“临时亮度默认时长”（默认 120 分钟）。
- **实时功率**、**服务状态**、**主机状态**（Windows 版本 / CPU / 内存 / D 盘 / 电量）、**即将运行**（最近 4 个自动任务）、**最近操作**。

### 实时功率（床 + 3主 + 空调插座）

![实时功率](docs/energy-card.jpg)

总览在「常用工具 / 桌面时钟」下方有一张 **实时功率** 卡：大数字是「米家智能插座床」、「米家智能插座3主」和「空调插座」（米家空调伴侣2）当前 **电功率（W）的合计**，右侧是三只设备的分项、开关状态和设备读数时间。手机 390px 截图见 [`docs/energy-card-mobile.png`](docs/energy-card-mobile.png)。

- **数据口径**：合计 = 床 `cuco.plug.v3` 的 `11.2 electric-power`（W，float）+ 3主（同型号同属性）+ 空调插座 `lumi.acpartner.mcn02` 的 `5.1 electric-power`（W，float）；不含「米家智能插座3电脑」。床/3主的 `2.1` 是插座开关（显示「已通电 / 已断电」）；空调插座的 `2.1` 是空调开关（显示「空调开 / 空调关」），**不是**市电插孔的继电器状态。`11.1 power-consumption`（0.01 kWh）只有床/3主有，目前返回 0，卡上不展示。
- **数据来源**：复用 `../deskclock/gateway` 里已登录的 `@eyaeya/xgg-cli`，对每只设备执行只读的 `cloud device get --did <did> --properties ... --source device`（床/3主：`2.1,11.1,11.2`；空调插座：`2.1,5.1`）。默认 CLI 路径由 `WORKSPACE` 推导；可用环境变量 `DOCK_XGG_CLI` 覆盖。
- **刷新节奏**：前端每 5 秒轮询 `/api/energy`；后端有 5 秒缓存与 single-flight，每次云端直读约 2.4–3.1 秒，所以读数通常约 8–10 秒更新一次（看「更新于」和设备读数时间）。`/api/energy` 需要登录，独立于 `/api/dashboard`：不会拖慢总览其他内容（实测 dashboard 约 0.6 秒，energy 首读约 2.7 秒、缓存命中约 3 毫秒）。
- **异常时**：任一只读不到时合计显示 `—` 并注明「读数不完整」，其余仍显示；三只都失败且之前有过成功读数时保留上次数据并标「上次读数 / 米家云暂时不可用」，不会谎称实时。从未成功则显示错误提示。
- **只读**：只读取开关和电功率属性，不写入任何设备，也不改米家极客版规则；米家云登录态失效时卡片会报错，可用 `node ..\deskclock\gateway\node_modules\@eyaeya\xgg-cli\dist\cli.js cloud device get --did 976908065 --properties 2.1,5.1 --source device` 排查登录态。

### 全部工具（10 件，全部可开关）

![全部工具](docs/tools.png)

每张工具卡片都有：

- **左下角电源开关**：开启 / 关闭对应工具，关闭前会弹出影响说明并二次确认。
- **右上角齿轮**：打开该工具的设置抽屉。
- **星标**：固定到总览；命令面板 `Ctrl+K` 也可以搜索工具、页面与操作。

| 工具 | 开关语义 | 设置项（齿轮） | 状态来源 |
| --- | --- | --- | --- |
| DeepSeek Harness | 启用 `DSH-Web-GUI` 任务并启动；关闭时停用任务、停止 DSH Web 并验证入口不可达 | 默认入口：局域网 HTTP / 局域网 HTTPS / Tailscale HTTPS | 对真实 DSH HTTP 入口的响应探测（不只看 3080 TCP） |
| 桌面时钟 DeskClock | 启用 `DSH-DeskClock` + 看门狗并启动整套服务；关闭时停用两个任务并停止宿主与服务 | 临时亮度默认时长 15–480 分钟 | 动态读取 `deskclock/runtime-port.txt` + `/api/health` + `/api/state` |
| 眠声 MianSheng | 启动 / 停止 127.0.0.1:8778 本机服务；开启时同时记录“随导航站启动”。后台守夜守护是“定时服务”页里的独立任务，不随本开关启停 | 是否随导航站自动启动（作息在眠声设置里改） | `/api/health`（校验 `app=miansheng`） |
| 实时频谱仪 FFT | 开启 / 关闭内嵌服务；关闭后 `/apps/spectrum/*` 返回 503 说明页 | 默认音源：麦克风 / 演示信号 / 系统音频 | 配置持久化在 `data/tool-options.json`，无需单独进程 |
| LockBright | 启用 `LockBright` + 看门狗并拉起守护；关闭时停用任务、先尝试恢复屏幕亮度、再停止守护 | 齿轮直接跳到偏好设置里的“智能调光”完整表单 | 进程快照 + `~/.lockbright/config.json` / `state.json` |
| DexCast | 启用 `DexCast Service` 并启动守门服务；关闭时停用任务、停止守门与接收端 | 空闲自动收起 30–3600 秒；唤醒超时 30–600 秒（保存时如正在运行会重启守门服务） | 进程快照 + 服务日志，不探测 27183 端口 |
| 微信桥接 | 启用 `DSH-WeChat-Bridge` 并启动；关闭时停用任务、停止桥接进程 | 单条消息分片上限 100–2000 字（写入 `WECHAT_MAX_CHARS`，保存时如正在运行会重启桥接） | `bridge.mjs` 进程快照 + 最近日志 |
| 自动更新 | 一个开关同时启用 / 停用 `DSH-Winget-AutoUpdate` 与 `DSH-Auto-Update`；任一项缺失或停用则显示未完全开启 | 无额外可保存项；抽屉显示两项更新的状态与下次运行 | `DSH-Winget-AutoUpdate` + `DSH-Auto-Update` 计划任务状态 |
| UPS 守护 | 启用 `DSH-UPS-Watcher` 并拉起监听；关闭时停用任务、登录自启与看门狗并停止监听进程 | 低电量通知阈值 10–90%（写入 `mijia\ups\config.json`，运行中保存会重启监听） | 进程快照 + `mijia/ups/state/status.json`（UPS 是否接入、市电/电池、电量、事件队列） |
| Siri | 启用 `DSH-Siri` 并经该任务启动 Siri（任务未注册时直接启动并提示）；关闭时停用任务并只退出 Siri 相关进程 | 无额外可保存项；齿轮只读显示运行 / 登录自启状态与注册方法 | 进程快照（`Siri.exe`，或命令行指向 `siri` 目录的 `electron.exe`）+ `DSH-Siri` 任务状态；打包 exe 优先，缺失时回退开发用 Electron |

![工具设置](docs/tool-settings.png)

**统一开关语义**：开 = 启用相关登录自启 / 看门狗任务（如有）+ 启动服务 + 用新快照或真实 HTTP/TCP 探测验证；关 = 停用相关任务 + 停止进程 + 验证不可用。这样不会出现“页面关了但下次登录又自己起来”。眠声与内嵌频谱仪的应用层开关不管理系统计划任务；眠声的后台守夜守护（`DSH-MianSheng-BackgroundWatch`）与早间报告是“定时服务”页里可单独启停的独立任务。旧的“开机自启分组”已由每件工具的开关取代，设置页不再单独出现。

工具设置保存后写入 [`data/tool-options.json`](src/tool-options.mjs)。其中 DexCast 的两个时间参数还会同步写入 `dexcast/portal-settings.json`，由 `dexcast-service.ps1` 启动时读取（只在没有显式传参时作为默认值，日志会记录实际生效的值）。UPS 的低电量阈值与监听共用 `mijia/ups/config.json`。

Siri 的工具卡主按钮「启动 Siri / 唤出 Siri」独立于总开关：它调用 `siri.launch`，优先启动打包版 `siri\dist\Siri-win32-x64\Siri.exe`，尚未打包时回退到 `siri\node_modules\electron\dist\electron.exe` + `siri` 项目目录；已在运行时再次启动会由 Electron 单实例转交主实例重新唤出（重新浮现），不打开第二个窗口。左下角总开关另管 `DSH-Siri` 登录自启与进程，未找到该任务时不会假称已开启自启，只启动/退出进程并给出注册提示。Siri 的本地唤醒、提示音隔离、语音识别、空闲自动隐藏、本地快速通道与 DSH 桌面智能体由 Siri 项目提供，DOCK 只负责启动与进程 / 自启管理；Siri 2.2 的动画速率设置与 2.1 的定位、根因与验收见第 18 节。

### 自动更新与每周 DSH 更新（2026-12-25）

“自动更新”工具（工具 `id: updates`、电源 `target: updates`、服务卡 `id: updates`）现在统一管理两个每周计划，不再把 DSH 更新独立成一个开关：

| 计划任务 | 时间 | 行为 |
| --- | --- | --- |
| `DSH-Winget-AutoUpdate` | 每周一 09:30 | 先升级 winget 应用，日志 `~/.dsh/logs/winget-update-*.log`；退出码 1 表示个别应用未更新。 |
| `DSH-Auto-Update` | 每周一 10:30（与软件更新错峰） | 自动更新 DSH 源码，安装依赖、清理并编译，冒烟测试通过后自动重启 Web GUI 并验证 HTTP；失败会回滚。 |

- **统一开关**：`POST /api/actions` 的 `{"action":"power.set","payload":{"target":"updates","on":true|false}}` 会同时启用或停用上面两个任务并核对新快照；关闭只停计划，不会回滚已安装版本或执行任何升级。`getPowerStates().updates` 只有两个任务都已注册且启用才为真，状态不完整时服务卡显示“计划不完整”。重新开启会恢复两者原来的每周触发器。
- **DSH 的无人值守流程**：`DSH-Auto-Update` 以当前用户 Interactive + Highest 经 `LaunchHidden.exe` 隐藏运行 `auto-update-dsh.ps1 -Scheduled -NoConfirm`。它检查官方 `master`，备份旧 HEAD 与 DSH 配置，重置到目标后重放 `~/.dsh/tools/patches/0001-inspector-windows-reserved-ports.patch` 与 `0002-local-customizations.patch`，再做依赖安装、清理、`build:artifacts`、备用端口（3199–3210）冒烟测试、重启 `DSH-Web-GUI`、验证 401/303/最终 200 并更新链接文件。重启验证失败会回滚、重新编译并验证旧版；结果通过微信通知。无需守着微信回复 `/approve`。
- **本机定制不能丢**：`0002-local-customizations.patch` 保存 CUA `autoApprove` 无人值守批准（新版还跳过首次使用提示）、子智能体模型“全选 / 取消全选”及对应测试与文档；`0001` 让 inspector 跳过 Windows 保留端口（EACCES）。`0002` 缺失或三方合并也无法干净应用时，更新器会立即恢复旧 HEAD 并在编译前失败、发微信提示，不会只用上游代码继续。维护办法：在最新上游上重放本地两个 `local: ... (auto-update)` 提交，导出补丁替换这两份文件；下一次计划会用新补丁，DOCK 代码未变时无需重注册任务。
- **配置与运维**：调度在 `~/.dsh/tools/auto-update-dsh.json`，安装/状态/预览用 `install-auto-update-task.ps1 [-Status|-DryRun|-At HH:mm -DayOfWeek Monday|-Start|-Uninstall]`；`-Start` 会真正更新并重启 DSH，平时不要从 DOCK 直接触发。详细状态与最后日志：`~/.dsh/logs/auto-update-state.json`、`auto-update.log`。另有一个只读的一次性任务 `DSH-Auto-Update-Once`，供 agent 在 Web 进程树外用 `-Schedule -AtMinutes N` 临时注册，保留微信确认。
- **排障**：服务卡“计划不完整”先看哪个任务未注册/停用；更新失败看 `auto-update.log`，补丁冲突会写“本机定制补丁无法干净应用到 … 已恢复旧版本源码且未编译”。`DSH-Auto-Update` 上次退出码 1 表示本轮失败或回滚过，0 表示最新/成功。修改任务时间后同步更新 `src/scheduled.mjs` 的 `scheduleText` 和服务文案，避免页面与真实计划不一致。

### UPS 守护（v1.3.0 新增）

UPS 守护把 UPS 的 HID 电池状态变成米家事件：这台笔记本读取 Windows 识别到的 UPS，经 xgg 米家云授权调用中枢网关的「产生虚拟事件」，米家 App 里预建的三条自动化再把事件变成手机通知。UPS 本身不是米家设备，也不需要 NAS、Home Assistant 或 NUT。

- **工具入口**：全部工具 / 服务状态中的 `UPS 守护`（工具 `id: ups`，服务 `id: ups`，电源 `target: ups`）。它可以查看守护状态与 UPS 电量，真正启停 `DSH-UPS-Watcher` 的登录自启、5 分钟看门狗和监听进程，并修改低电量阈值。
- **状态口径**：`running` 取 `pwsh.exe` 命令行中的 `ups-watcher.ps1`；`mijia/ups/state/status.json` 由监听进程每 20 秒左右写入，含 `updatedAt`、`upsPresent`、`upsInstance`、`powerState`（`absent` / `online` / `on_battery` / `probe_error`）、`percent`、`lowBatterySent`、`pendingEvents`。状态文件超过 90 秒视为过期，DOCK 显示「状态过期 / 需关注」。
- **米家事件**：`ups_on_battery`（市电中断）、`ups_on_mains`（市电恢复）、`ups_low_battery`（放电且电量 ≤ 阈值，或 UPS 报 Critical）。对应米家 App 自动化「UPS 市电中断」「UPS 市电恢复」「UPS 电量低」。中枢网关 DID `1221196711`，动作 SIID `4` / AIID `1`。
- **监听文件**：`D:\zjc20\Documents\mijia\ups\ups-watcher.ps1`；配置 `mijia/ups/config.json`；状态 `mijia/ups/state/status.json`；日志 `mijia/ups/logs/watcher.log`；任务 `DSH-UPS-Watcher`（登录后 20 秒 + 每 5 分钟看门狗）。米家自动化定义源在 `mijia/ups/automations/`，接线、断电演练和完整验收清单见 [UPS 到货操作手册](../../mijia/ups/README.md)。
- **GitHub 备份**：本仓库 `zhangjiancai/dock-portal`（私有，`main`）；UPS 工具独立仓库 `zhangjiancai/mijia-ups`（私有，`main`）。恢复步骤见第 11 节。

**控制接口**（均需先登录 DOCK 并带 `X-Dock-CSRF`）：

| 操作 | 接口 / 载荷 | 说明 |
| --- | --- | --- |
| 读取状态 | `GET /api/dashboard` | `tools[].id == "ups"`（runtime、power、settings）、`services[].id == "ups"`、`tasks[]` 里的 `DSH-UPS-Watcher` |
| 开启 | `POST /api/actions` `{"action":"power.set","payload":{"target":"ups","on":true}}` | 启用任务；若监听未运行则启动并等待进程出现 |
| 关闭 | `POST /api/actions` `{"action":"power.set","payload":{"target":"ups","on":false}}` | 先停用任务，再结束监听进程并验证退出；UPS 仍会供电，只是不再发米家事件 |
| 修改阈值 | `POST /api/actions` `{"action":"tool.saveSettings","payload":{"tool":"ups","settings":{"lowBatteryPercent":30}}}` | 10–90 的整数；写入 `mijia/ups/config.json`；若监听在运行会自动重启它 |

底层事件调用（排障用；正常由监听脚本自动执行）：

```text
node tools/xgg-latest/node_modules/@eyaeya/xgg-cli/dist/cli.js cloud device action --did 1221196711 --siid 4 --aiid 1 --inputs '["ups_on_battery"]' --no-snapshot
```

> 该链路依赖米家云。UPS 要同时带光猫和路由，停电但外网通时通知才发得出去；外网同时断则事件由监听脚本排队重试，恢复联网后再发。详见 UPS 操作手册。

### 服务状态

![服务状态](docs/services.png)

- 10 张服务卡片：DSH、局域网 HTTPS、微信桥接、桌面时钟、LockBright、DexCast、眠声、自动更新、UPS 守护、Siri；每张卡片右上角都有与工具一致的电源开关。
- 关闭后会如实显示“已关闭”，不再算作“需关注”；只有“任务仍启用但进程/入口不可用”才显示为需关注。
- 下方原来是受管计划任务表，现改为 **定时服务汇总卡**：显示 28 个自建任务的运行 / 等待 / 停用 / 历史数量，并可一键打开完整的“定时服务”页。再下方是入口与网络（局域网、本机回环、Tailscale HTTPS、RDP）。

### 定时服务（28 个自建计划任务全部接入）

![定时服务](docs/scheduled.png)

左侧导航的 **定时服务** 汇总本机所有由我们编写或登记的计划任务。当前共 **28 项**（自 2026-12-22 起陆续接入；全部位于计划任务根目录，包含现有工具的守护、维护工具、一次性流程和第三方程序的登录辅助）：

| 分组 | 数量 | 任务（Windows 任务名） | 接入方式 |
| --- | ---: | --- | --- |
| 核心工具与入口 | 11 | `DSH-Personal-Portal`、`DSH-Web-GUI`、`DSH-Web-LAN-TLS`、`DSH-WeChat-Bridge`、`DSH-DeskClock`、`DSH-DeskClock-Watchdog`、`LockBright`、`LockBrightWatchdog`、`DexCast Service`、`DSH-UPS-Watcher`、`DSH-Siri` | 渡口自身受保护只读；LAN HTTPS 由服务开关管理；其余由对应 10 件工具中的工具总开关真正启停 |
| 桌面与远程辅助 | 3 | `DSH-DeskClock-RDPConsole`、`DSH-DeskClock-Unlock`、`DSH-RDP-Keeper` | RDP 回迁监视器可独立开关 / 启动；SYSTEM 解锁一次性任务和旧 RDP Keeper 只读展示 |
| 系统维护与更新 | 6 | `DSH-Prune-WslCrashes`、`DSH-PC-Hang-Report`、`DSH-Winget-AutoUpdate`、`DSH-Auto-Update`、`DSH-Auto-Update-Once`、`DSH-Web-GUI-LAN-Switch` | WSL 清理与异常报告可独立开关 / 立即运行；每周 winget 与 DSH 更新都由“自动更新”工具的总开关管理；一次性 DSH 更新和旧 LAN 切换只读展示 |
| 硬件与登录启动 | 6 | `Dell-Thermal-Quiet`、`Dell-Thermal-Ultra`、`noUAC.GPUTweakIII`、`noUAC.LenovoOrGLance`、`noUAC.ThrottleStop`、`PayGuardKeepAlive` | 全部可独立开关计划，并可立即运行一次 |

**控制分级（共 28 项）**：

- **独立可控（11 项，绿标“独立可控”）**：RDP 回迁监视器、WSL 崩溃转储看护、电脑异常报告、眠声早间报告、眠声后台守夜、Dell 散热 Quiet、Dell 散热 Ultra、GPU Tweak III（免 UAC 启动）、LenovoOrGLance（免 UAC 启动）、ThrottleStop（免 UAC 启动）、PayGuard 守活。
  - 行内有“计划”开关：启用 / 停用 Windows 计划任务（停用前确认），不会杀死已经在运行的后台进程。
  - 详情抽屉有“立即运行”按钮。只有任务已启用、存在可运行动作且当前没有运行 / 没有对应进程时可用；已经在运行的任务（例如 RDP 回迁监视器、ThrottleStop、PayGuard）会禁用重复运行并说明原因。
  - 立即运行会二次确认；任务完成后，页面会在后台补拉几次结果（最长约 25 秒），让“等待计划 / 上次结果”自动更新，不需要打开持续轮询。
- **工具 / 服务管理（12 项）**：由现有工具的真正总开关管理（DSH、桌面时钟 ×2、微信桥接、LockBright ×2、DexCast、自动更新 ×2 即 winget 与每周 DSH、UPS 守护、Siri）或“服务状态”里的局域网 HTTPS 开关管理；行内提供“工具开关 / 服务开关”按钮，详情里可跳转到对应工具抽屉或服务页。自动更新工具的总开关一次管理两个任务；Siri 的总开关同时管理 `DSH-Siri` 与 Siri 进程。
- **渡口自身（1 项，受保护只读）**：`DSH-Personal-Portal` 不提供关闭，避免在网页里断掉自己的看门狗；维护请使用 `scripts\register-task.ps1` 或 `scripts\install.ps1`。
- **只读展示（4 项）**：`DSH-DeskClock-Unlock`（SYSTEM 一次性解锁，涉及保存凭据）、`DSH-RDP-Keeper`（已停用的旧方案，重复 keeper 可能踢掉 RDP）、`DSH-Auto-Update-Once`（直接运行会更新 DSH 并重启 Web GUI）、`DSH-Web-GUI-LAN-Switch`（旧 LAN 切换一次性任务）。它们显示完整状态与原因，但不提供开关或立即运行，服务端也会拒绝操作。每周的 `DSH-Auto-Update` 已改为 `control: 'tool'`，只能随“自动更新”总开关一起启停。

**状态不是只看计划任务状态**：快照同时检查进程（例如 RDP 回迁监视器 `rdp-console.ps1 -Watch`、LockBright、LAN HTTPS、DexCast 守门服务、ThrottleStop / GPU Tweak III / LenovoOrGLance / PayGuard 等）。所以“任务状态 Ready 但后台进程还在”会显示为“运行中（后台进程）”；计划已停用但进程还在会以警示色显示“计划已停用 · 进程仍在运行”。一次性任务显示“已执行（一次性）”，没有触发器的登记任务显示“仅登记 · 无触发器”，已停用任务不宣传下次运行时间。

**其它接入点**：总览“即将运行”按全部 28 个任务的下次运行时间排序显示最近 4 项；命令面板可搜索“前往定时服务”；初始化不再只查 11 个任务，状态助手白名单和进程枚举均已扩充。任务详情中会列出计划、上次 / 下次运行、上次结果（含常驻运行中 / 已终止 / 失败等中文解释）与日志位置（可复制）。

![定时服务详情](docs/scheduled-detail.png)

### Windows 服务

![Windows 服务](docs/windows.png)

左侧导航的 **Windows 服务** 管理本机 `Win32_Service` 中登记的全部服务（验证时 **341 项**，随系统与驱动安装变化）：

- **懒加载**：首次进入页面才读取，列表不进入总览的自动轮询；搜索、筛选、翻页全部在浏览器内存中完成，不重复请求服务器。
- **搜索 / 筛选 / 分页**：按显示名、服务名、描述或登录身份搜索；可按 运行中 / 已停止 / 自动启动 / 已禁用 / 受保护 筛选；每页 25 行。
- **每行**：电源开关立即启停；“管理”打开详情抽屉。
- **详情抽屉**：完整描述、服务名、状态、启动类型（含自动延迟）、登录身份、PID；启动 / 停止 / 重启；修改启动类型为 自动 / 自动（延迟启动）/ 手动 / 禁用。
- **保护分级（据 2026-12-19 本机审计）**：
  - **31 个硬保护服务**（如 `Schedule`、`Winmgmt`、`RpcSs`、`DcomLaunch`、`TermService`、`Tailscale`、`HipsDaemon` 等）：停止、重启或改启动类型前必须**准确输入服务名**确认；只点“确认”无效。服务端也校验 `confirmName`，绕过前端直接调用 API 同样被拒绝。
  - **44 个谨慎提醒服务**（安全、音频、网络、虚拟化、输入等）：详情里显示提醒，执行停止/重启/改类型需要普通二次确认。
  - 其余服务仍会走确认对话，并写入审计。
- **禁用启动类型**：服务被禁用后不能手动启动；先把启动类型改回自动/手动。UI 会禁用启动按钮并给出提示。
- **不会自动刷新此页**，避免后台变化打断你的查看；需要新数据时点“刷新列表”或顶部刷新。读取一次约 1.8–4 秒（走 Windows CIM）。

本页覆盖的是 Windows 服务（`Win32_Service`，包括驱动厂商和第三方安装的服务）。内核驱动（`Win32_SystemDriver`）和厂商 / 系统自带计划任务不在 Windows 服务页范围；“定时服务”页只列我们编写的 28 个自建计划任务，不包含 Microsoft / Dell / NVIDIA / 浏览器更新器等厂商任务。

### 偏好设置

![偏好设置](docs/settings.png)

- **外观与称呼**：称呼、跟随系统 / 深色 / 浅色、状态自动刷新间隔（**关闭（仅手动）/ 15 / 30 / 60 / 120 秒**，默认 **30 秒**）。v1.4.0 起界面固定为中性素色，强调色 / 界面密度 / 减少动效的界面控制已移除（后端仍兼容旧偏好字段）；主题选择改为简洁的文字按钮。
- **LockBright 智能调光**：夜间开始、早晨时间、早晨亮度、调暗目标、检查间隔、解锁恢复、远程会话视为锁屏。保存前校验，保存时备份旧配置并重启 LockBright 守护。
- **访问与安全**：查看入口、复制链接、退出登录、口令与 Cookie 说明。
- **关于渡口**：版本与快捷键。

### 移动端

<img src="docs/mobile-overview.png" alt="手机总览" width="300"> <img src="docs/mobile-windows.png" alt="手机 Windows 服务" width="300"> <img src="docs/mobile-scheduled.png" alt="手机定时服务" width="300">

390px 宽度下单列显示；工具卡片、开关、定时服务行与 Windows 服务行的“管理”按钮均可用；Windows 服务筛选条可横向滑动。详情与设置抽屉在手机上为近全屏。首次打开时输入口令；建议直接用 Tailscale HTTPS 地址，浏览器会记住登录。

## 3. 性能优化（v1.1 起）

用户反馈“GUI 时不时会卡”，这轮同时处理了前端渲染、浏览器合成与后端采集：

| 来源 | 旧版 | v1.1 |
| --- | --- | --- |
| 自动刷新间隔 | 默认 15 秒（5–120） | 默认 30 秒，可选 0（仅手动）/ 15 / 30 / 60 / 120 |
| 自动刷新重建范围 | 每 15 秒整壳 `renderApp()` 重建侧栏、顶栏、页面和遮罩 | 只替换 `#main`；侧栏只在焦点不在侧栏内时更新计数；顶栏、遮罩、弹层保持同一 DOM 节点；滚动位置不变 |
| 打开弹层 / 输入 / 设置页 / Windows 服务页 / 定时服务页时 | 部分仍触发 | 一律暂停自动刷新；标签页隐藏时暂停 |
| 时钟 | 每秒无条件查询并写 DOM | 隐藏时跳过；文本未变不写入 |
| 模糊滤镜 | 7 处 `backdrop-filter` 与大半径 `filter: blur` | 全部移除，改为不透明/半透明实色背景 |
| 进程快照 | 每 7 秒自动采集全量进程（约 280 项 / 80KB） | 按需采集；只枚举 13 类关键进程（原 8 类 + `GPU Tweak III.exe` / `LenovoOrGLance.exe` / `ThrottleStop.exe` / `PayGuard.exe` / `wscript.exe`）；无页面请求时不做 CIM |
| 计划任务清单 | 快照固定 11 个受管任务，服务页任务表只读 | 快照收集全部 24 个自建任务并附带状态判定；新增“定时服务”页不自动轮询，只在进入 / 手动刷新 / 操作后请求，立即运行后最多补拉 5 次结果 |
| 快照/任务/服务并发 | 各请求可叠加 | 快照 single-flight；Windows 服务 15 秒缓存 + in-flight 合并；服务列表不进 dashboard |
| Windows 服务 DOM | — | 首次进入才加载；每页 25 行；搜索/筛选/分页只重绘列表区；行样式不使用卡片阴影与渐变 |

验证记录（2026-12-19 晚，生产实例，无其他高负载时）：

- 认证后 `/api/dashboard`：命中 4 秒内快照约 **90–101 ms**；触发新快照约 **0.69 s**；Windows 服务首次 / 刷新读取约 **1.8 s**（更早的冷查询约 3–4 s）。
- 可见标签页空闲 35 秒观察（含一次 30 秒自动刷新）：`#main` 直接子节点变更 **1 次**、侧栏健康块 **1 次**、`.sidebar-nav` / `.topbar` / `#overlay-root` / `#app` 全为 **0 次**；顶栏、导航、应用壳层节点身份保持不变；期间仅 **1 次** `/api/dashboard` 请求；**0 个 >50ms 长任务**。
- 1440px 与 390px 宽度下 `scrollWidth === innerWidth`，无横向溢出；手机工具卡 8 张、8 个开关、无卡片内部溢出。
- 旧版 headless 基线（优化前）：空闲 20 秒 59.94 FPS、无 >50ms 长任务，但每次自动刷新仍是整壳重建，点击刷新到新 DOM 约 122 ms；真实桌面上的卡顿感更可能来自全壳重绘、动画/滤镜合成以及后台每 7 秒 CIM 采集的叠加。此轮已把这些触发源全部收敛。
- v1.2 把 24 个任务及其说明、日志路径等一并放进 dashboard 数据（约 33 KB JSON，仍每 30 秒一次请求，没有新增轮询接口）；定时服务页本身暂停自动刷新，因此查看长列表、打开详情或切开关时不会被轮询重绘打断。

## 4. 可以执行的操作

| 操作 ID | 用途 | 影响与保护 |
| --- | --- | --- |
| `power.set` | 统一开关：`{target, on}`，target 为 10 件工具或 `lan-tls` | 开=启用任务并启动验证；关=停用任务/看门狗并停止验证。DSH、微信关闭前需确认；DexCast 关闭前确认并收起接收端；其余按工具影响说明确认。UPS 关闭后会停止监听并停用 `DSH-UPS-Watcher`。Siri（`siri`）：开=启用 `DSH-Siri` 并启动，关=停用任务并只退出 Siri 相关进程；任务未注册时只启动/退出进程并如实提示 |
| `siri.launch` | 启动或唤出 Siri（无需参数） | 优先启动打包版 `siri\dist\Siri-win32-x64\Siri.exe`；缺失时回退 `siri\node_modules\electron\dist\electron.exe` + `siri` 项目目录。已运行时再次启动由 Electron 单实例转交主实例重新唤出（重新浮现）。无控制台窗口、写审计，需登录 + CSRF |
| `tool.saveSettings` | 保存工具设置：`{tool, settings}` | 字段级校验；Sleep/Spectrum/DSH/Clock 写入选项文件；DexCast 同步服务配置并可按需重启；WeChat 写 `.env` 并可按需重启桥接；UPS 写 `mijia/ups/config.json` 并可按需重启监听；Siri 没有可保存选项（设置抽屉只读展示运行 / 自启状态） |
| `winservice.control` | Windows 服务：`{name, action, startMode?, confirmName?}` | 受保护服务的停止/重启/改类型必须 `confirmName===name`；无确认返回 HTTP 428；操作后刷新服务快照并写审计 |
| `schedule.set` | 定时服务：`{name, action: 'enable' \| 'disable' \| 'run'}` | 只允许独立可控的 9 个任务；工具 / 服务管理的任务返回 409，只读与渡口自身任务返回 403 / 409；运行前要求任务已启用、可运行且当前不处于运行中；全部写审计 |
| `clock.override` | 临时亮度 3 / 10 / 30 / 60 / 100% | 默认 120 分钟，可由桌面时钟设置改为 15–480 分钟；只调用 DeskClock `/api/override`，到期自动恢复 |
| `clock.clearOverride` | 清除临时亮度 | 恢复时间表 |
| `clock.restart` | 重启桌面时钟全套服务与宿主 | 经 `deskclock/tools/reset-clock.ps1` 自身重拉；服务页需确认；最多等待 90 秒并校验宿主进程 |
| `sleep.start` / `sleep.stop` | 启停眠声本机服务 | 停止前用 netstat 找 8778 监听 PID，并用新快照确认命令行含 `serve.mjs`；`power.set` 会额外维护随导航站启动选项 |
| `lockbright.save` | 校验、备份、写入并重启 LockBright | 保留其余原始配置；写前备份到 `data/backups/` |
| `autostart.set` | 旧版自启分组接口（仅兼容保留） | 新 UI 不再使用；通过各工具开关管理 |
| `dexcast.start` | 旧版启动守门服务接口（仅兼容保留） | 新 UI 用 `power.set`；旧接口也受益于本次 DexCast 脚本修复 |

所有操作都要求登录会话 + `X-Dock-CSRF` 请求头，串行执行，并写入 `data/audit.jsonl`（页面“最近操作”展示最近 12 条）。失败同样记录。

### 关键安全修复：DexCast 不再误杀 DOCK 与其他 Node 应用

原 DexCast 服务脚本的 `Stop-Relay` 会结束所有“命令行包含 `server.mjs` 且不含 `tsx`”的 `node.exe`，而渡口 DOCK 的生产与开发实例正好都叫 `portal\server.mjs`。因此**启动或停止 DexCast 的关键时刻可能把 DOCK 一起杀掉**（2026-12-19 测试中实际触发过一次，随后已定位并修复）。

现在 `dexcast-service.ps1` 以及 `start-dexcast.ps1`、`stop-dexcast.ps1`、`install-dexcast-service.ps1` 的清理条件已收紧为同时匹配 `--source=scrcpy` 和 `--no-adb`，只结束 DexCast 自己的中继进程。修复后重新执行 DexCast 关→开，DOCK 生产与开发进程均存活；请勿把匹配改回宽条件。

### DeskClock 重启修复

旧版 `launchClockReset` 直接用 Node `spawn(..., {detached:true})` 启动 `powershell.exe`，在这台机器的非交互宿主中未真正执行（`reset.log` 无新记录，时钟 50 秒未恢复）。v1.1 改为**同步运行** `reset-clock.ps1`（不带 `-Detached`），由脚本自身用 `Start-Process` 重拉独立进程后再返回；生产与开发实例的“关→开”均已验证成功。Windows PowerShell 启动在高负载下偶尔很慢（实测有一次整套恢复用了约 70 秒），因此开/关等待窗口已放宽到 90 秒；超时提示会建议稍后刷新，脚本仍可能在后台完成。另外修正了等待宿主进程时的旧快照复用问题，现在会推进快照时间阈值直到看到新进程。

## 5. 访问安全

- 首次访问必须输入访问口令（`DOCK-XXXX-XXXX-XXXX-XXXX`）。口令文件、Cookie 签名密钥只在本机，不会通过 API 返回。
- 登录后写入 `HttpOnly`、`SameSite=Lax` 的 `dock_session` Cookie，最长 180 天；HMAC 签名，修改口令后旧会话全部失效。
- 登录失败按来源限速：5 分钟内连续失败 8 次，锁定 60 秒。
- 所有状态修改请求需要 `X-Dock-CSRF`；前端零外部依赖，无外部字体、CDN 或统计。
- **DSH 令牌不进入看板 JSON、页面 DOM 或日志**：`/go/dsh?via=http|lanhttps|tailscale` 只在已登录会话中返回 302 到最新真实地址，带 `Referrer-Policy: no-referrer`；新标签页地址栏最终仍会显示 DSH 自己的令牌。
- 口令轮换：`node scripts/rotate-key.mjs`，随后运行 `pwsh -File scripts/create-shortcut.ps1` 更新快捷方式与 `data/access-links.txt`。
- 页面使用严格 CSP：导航站 `script-src 'self'`；只有频谱仪嵌入路径允许内联脚本。静态只从白名单目录读取，频谱仪仅开放 `index.html`、`dsp.js`、`shot-demo.png`。
- **权限说明**：计划任务 `DSH-Personal-Portal` 以当前用户 `zjc20` 的 `Highest` 交互进程运行，以修改计划任务、启停桌面工具和 Windows 服务。口令与 Cookie 是唯一远程边界，请像保护 DSH token 一样保护它们；不要把端口映射到公网。任何拿到口令的人都能关闭 DSH、微信桥接或关键 Windows 服务，这正是保护确认存在的原因。

## 6. 运行与运维

| 项 | 值 |
| --- | --- |
| 计划任务 | `DSH-Personal-Portal`（Highest，当前用户 Interactive） |
| 启动方式 | 登录后 12 秒 + 每 5 分钟看门狗，经 `LaunchHidden.exe` 隐藏启动 `node server.mjs` |
| 监听 | `0.0.0.0:3090`（LAN HTTP） |
| HTTPS | `tailscale serve --bg --https=8443 http://127.0.0.1:3090`（仅 tailnet） |
| 进程日志 | `%LOCALAPPDATA%\LaunchHidden\dock-portal.out.log` |
| 任务操作日志 | `%LOCALAPPDATA%\LaunchHidden\launcher.log` |
| 应用日志 / 审计 | `logs/`、`data/audit.jsonl` |
| 本机健康检查 | `http://127.0.0.1:3090/api/health` |

常用命令（在 `D:\zjc20\Documents\deepseek\portal` 下）：

```powershell
pwsh -File scripts\install.ps1                 # 重新注册任务、启动、配置 Tailscale、更新快捷方式
pwsh -File scripts\register-task.ps1 -Status   # 任务状态 + 健康检查
pwsh -File scripts\create-shortcut.ps1         # 重建桌面/开始菜单快捷方式与 access-links.txt
pwsh -File scripts\enable-tailscale-serve.ps1  # 重新挂载 Tailscale Serve 8443
node scripts\rotate-key.mjs                    # 轮换口令（之后运行 create-shortcut.ps1）
```

重启生产实例（不要动 DSH 的 3080 进程树）：

```powershell
Stop-ScheduledTask DSH-Personal-Portal
Get-NetTCPConnection -LocalPort 3090 -State Listen |
  ForEach-Object { taskkill /PID $_.OwningProcess /T /F }
Start-ScheduledTask DSH-Personal-Portal
# 轮询 http://127.0.0.1:3090/api/health，看到 version "1.2.0"
```

注意：计划任务壳是 `LaunchHidden.exe` 等待 Node，`Stop-ScheduledTask` 不保证杀掉 Node；按上面先停任务再按 3090 端口结束进程树，确认端口释放后再启动。

## 7. 目录结构

```text
portal/
├─ server.mjs                   # HTTP 入口：静态、鉴权、API、/go/dsh、/apps/spectrum/
├─ src/
│  ├─ config.mjs                # 路径、端口、品牌与系统位置
│  ├─ catalog.mjs               # 10 件工具的中文内容、分类与图标
│  ├─ store.mjs                 # 口令 / 会话密钥 / 偏好 / 审计读写
│  ├─ auth.mjs                  # 口令校验、签名 Cookie、CSRF、登录限速
│  ├─ system.mjs                # 长驻 PowerShell 状态助手（按需快照/任务/Windows 服务）
│  ├─ services.mjs              # 服务任务元数据与旧版兼容函数
│  ├─ runtime.mjs               # 服务运行时状态、电源描述、摘要（v1.1 新）
│  ├─ power.mjs                 # 11 个电源目标元数据与状态判定（v1.3 加入 UPS；v2.0.0 接入 Siri）
│  ├─ tool-options.mjs          # 工具选项读写、微信 .env 与 DexCast 配置同步（v1.1 新）
│  ├─ win-services.mjs          # Windows 服务硬保护 / 谨慎名单（v1.1 新）
│  ├─ scheduled.mjs             # 28 个自建定时任务目录、状态归一化与进程判定（含 DSH-Siri）
│  ├─ ups.mjs                   # UPS 配置与状态文件读取、阈值归一化（v1.3 新）
│  ├─ siri.mjs                  # Siri 路径解析（打包版优先 / Electron 回退）、Siri 进程精确匹配（v2.0.0 新）
│  ├─ tools.mjs                 # 工具运行时状态、入口、主操作、power/settings
│  ├─ actions.mjs               # 白名单操作（power.set / tool.saveSettings / winservice.control / schedule.set 等）
│  ├─ preferences.mjs           # 偏好校验（refreshSeconds 0–300）
│  ├─ dashboard.mjs             # 总览数据组装
│  └─ energy.mjs                # 床 + 3主 + 空调插座 实时电功率：米家云只读 + 缓存/single-flight
├─ public/
│  ├─ index.html                # 单页壳 + 首次加载动画
│  ├─ manifest.webmanifest
│  ├─ favicon.svg / favicon.ico / apple-touch-icon.png
│  └─ assets/
│     ├─ app.js                 # 原生 ES 模块：路由、渲染、交互、设置、定时服务、Windows 服务
│     ├─ api.js                 # fetch 封装与 CSRF
│     ├─ icons.js
│     ├─ theme-boot.js          # 首屏前应用缓存外观
│     └─ styles.css             # 设计令牌、主题、组件、响应式；v1.1 移除模糊滤镜
├─ scripts/
│  ├─ snapshot-agent.ps1        # 常驻 PowerShell：快照 + 白名单任务启停 + Win32 服务操作
│  ├─ register-task.ps1 / enable-tailscale-serve.ps1 / create-shortcut.ps1
│  ├─ rotate-key.mjs / install.ps1
├─ tests/
│  ├─ unit.test.mjs             # 单元测试
│  ├─ api.test.mjs              # 真实 HTTP 端到端测试（隔离数据目录）
│  └─ energy.test.mjs           # 功率解析、合计、缓存、并发与异常降级
├─ data/                        # 运行数据：口令、密钥、偏好、tool-options、备份、审计（不入库）
├─ docs/                        # 说明用界面截图（v1.1 已更新）
└─ logs/
```

## 8. 实现要点与已踩过的坑

- **PowerShell 启动慢**：长驻 `snapshot-agent.ps1` 通过 JSON 行协议复用进程。v1.1 移除了后台每 7 秒快照；只按需刷新，单一 in-flight Promise 合并并发；快照超时不会立即杀可能仍在处理任务操作的助手，只有连续两次长超时才重建。
- **进程过滤**：只枚举 `node.exe / pythonw.exe / python.exe / powershell.exe / pwsh.exe / DeskClockHost.exe / LaunchHidden.exe / Receiver.exe`，以及 v1.2 为定时服务判定增加的 `GPU Tweak III.exe / LenovoOrGLance.exe / ThrottleStop.exe / PayGuard.exe / wscript.exe`，与 v2.0.0 为 Siri 增加的 `Siri.exe / electron.exe`，降低 WMI 开销；如果以后新增工具依赖其他进程名，要同步扩充过滤表。`electron.exe` 只在命令行命中 Siri 项目目录时才视为 Siri 进程，不会误伤其他 Electron 应用。
- **计划任务白名单**：`snapshot-agent.ps1` 的 `$taskNames` 现在包含全部 28 个自建任务；`schedule.set` 只对 `scheduled.mjs` 中 `control: 'schedule'` 的 11 项开放启用 / 停用 / 运行，其余在服务端拒绝。计划开关 != 结束进程，连续后台服务（RDP 回迁监视器）停用计划后当前进程会继续工作到重启；已有工具管理的任务仍由 `power.set` 做真正的启停。一次性任务（如异常报告）可手动运行，但涉及 DSH 自动更新或 SYSTEM 解锁的任务必须保持只读。
- **DexCast 27183 是唤醒端口**：不能拿 TCP 探测当存活检查（会触发唤醒手机）；只在守门进程已停止后短探一次做残留清理，且绝不结束 `portal\server.mjs`。
- **Windows 服务单线程队列**：`winservices` 和快照共用助手 stdin 队列，因此列表接口不放进自动轮询；前端懒加载 + 缓存 + in-flight 合并，避免多个标签页拖住快照。
- **Windows 服务延迟启动标志**：CIM `Win32_Service.DelayedAutoStart` 已直接提供，优先用它而不是逐个注册表读取；`setstartmode` 写注册表 `DelayedAutostart` 以设置/清除延迟标志。
- **`Disable` 不等于停止**：停用计划任务不影响已经在运行的进程，所以关闭开关时总是先改任务状态再显式停止并校验；开启时总是恢复任务并启动。
- **快照时间阈值**：等待新进程出现时，必须把下一次等待阈值推进到已见快照的 `capturedAt + 1ms`，否则会一直拿动作进行中的旧快照，漏掉后来启动的 DeskClock 宿主（v1.1 修复）。
- **DexCast 中继清理**：见第 4 节，宽匹配 `server.mjs` 会误杀 DOCK，必须同时匹配 `--source=scrcpy --no-adb`。
- **微信桥接重启**：保存分片上限时如果桥接在运行会重启它，会中断当前微信会话；`.env` 其他行与 BOM/换行保持原样，仅替换 `WECHAT_MAX_CHARS`。
- **DSH token 轮换**：`/go/dsh` 每次读取最新 `~/.dsh/logs/web-gui-url.txt`，默认入口偏好只是选择 `via`，不会缓存旧链接。

## 9. 已知边界

- **DSH 关闭未在本回合实测**：实现路径已写好（停用任务 → COM 停止 → 轮询真实入口不可达 → 仅匹配 DSH Web 进程做兜底），但当前会话本身运行在 DSH Web GUI 中，实际关闭会中断工具调用；本轮只验证了 `power.set dsh on` 的“已在运行”路径及安全校验。以后应从另一台设备操作或在空闲回合验证 DSH 的关闭与再开启。
- 受保护 Windows 服务的停止/改启动类型没有实际执行（只验证了服务端拒绝与前端“输入服务名才可确认”）；实际系统可能会因权限、依赖或 SCM 保护拒绝某些操作，页面会如实显示错误，不会谎报成功。
- 某些按需触发的 Windows 服务（例如 FontCache / 字体缓存）即使停止成功，也可能立刻被系统重新拉起；“停止”返回的是当时 SCM 状态，刷新后可能看到又变为运行中。测试稳定启停建议用 `PrintNotify` 等普通按需服务。
- 导航站不是所有应用完整设置的替代品：DeskClock 的外观 / 米家 / 防烧屏完整配置仍在 `/config`；DSH 插件与系统设置仍在 DSH 内；LockBright 摄像头阈值等高级项仍在原生配置。
- Windows 服务页覆盖 `Win32_Service`（341 项）；不覆盖内核驱动服务、未纳入目录的厂商计划任务。
- 定时服务页覆盖我们编写 / 登记的 28 个计划任务；不包含 Microsoft、Dell、NVIDIA、浏览器更新器等厂商任务。只读的 4 项（SYSTEM 一次性解锁、旧 RDP Keeper、一次性 DSH 更新、旧 LAN 切换）和渡口自身任务不能在页面里开关或触发；每周 DSH 更新已归入“自动更新”总开关。DSH 更新会重启 Web GUI，SYSTEM 解锁涉及保存凭据，这是有意的安全边界。
- Siri 的启动/唤出与开关依赖 Siri 项目自身：打包版 `Siri.exe` 由 Siri 的 `npm run package` 产出，登录自启由 `siri\scripts\install.ps1` 注册（默认停用，不自动注册）。未找到任务时渡口只启动/退出进程并明确提示“登录自启未安装”；未找到任何可执行文件时 `siri.launch` 返回 409 并说明缺什么，不会拉起别的 Electron 应用。
- 定时服务的“计划开关”只改变 Windows 任务计划状态，不会杀死已在运行的后台进程或第三方程序：RDP 回迁监视器当前进程会继续到重启；免 UAC 启动的 GPU Tweak III / LenovoOrGLance / ThrottleStop 以及 PayGuard 也不会因为停用计划就被关闭。需要立即停止这些程序时请使用它们自己的窗口 / 退出方式。
- 定时服务的“立即运行”依赖 Windows 任务计划程序按原动作执行；Dell 散热立即切换会真实改变当前散热策略，异常报告会尝试发微信；测试期间只实际触发过 WSL 崩溃转储看护，其它运行入口做了可用性 / 禁用态检查。
- 眠声本机服务只绑定 `127.0.0.1:8778`；手机录音仍需 HTTPS 安全上下文。DexCast 仍依赖手机、未锁屏等真实前提。
- 本机 IP 由 DHCP 分配；入口文件与快捷方式按当前 IP 生成，IP 变化后重跑 `create-shortcut.ps1`。

## 10. 验证记录（2026-12-19 v1.1；2026-12-20 v1.2 追加）

**v1.3.0（2026-12-22）· UPS 守护与工具归档**

- 自动测试：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **21/21 通过**。新增 UPS 配置/状态归一化测试；API 断言 dashboard 为 9 件工具、9 张服务卡、25 个自建任务，且 `ups` 的 `power.targetId`、`settings.lowBatteryPercent` 与 `DSH-UPS-Watcher` 的任务归属正确；非法阈值 5% 返回 400。
- 生产升级：`DSH-Personal-Portal` 重启后 `/api/health` 返回 `version=1.3.0`；登录后 dashboard `tools=9 / services=9 / tasks=25`；`ups` 显示“ok · 监听中 · 守护进程运行中，尚未发现 UPS”，任务 `DSH-UPS-Watcher` 为 Running / processActive=true。
- 生产实机控制（经登录会话 + CSRF 调用真实 `/api/actions`）：`power.set {target:"ups",on:false}` → 任务 Disabled、监听进程 0、`power.on=false`；再 `on:true` → 任务 Running、进程 1、`power.on=true`。`tool.saveSettings {tool:"ups",settings:{lowBatteryPercent:31}}` → 配置写入 31，监听自动重启，日志 `low=31%`；恢复为 30 后日志 `low=30%`、配置为 30。全程未改动其它工具。
- 浏览器：用户实际打开了新版 DOCK 的 UPS 守护设置抽屉，页面显示“当前已开启 / 监听中 / 低电量通知阈值 30%”，左侧工具数为 9、版本 v1.3.0。
- 尚未完成：真实 UPS 的 HID 识别、电量百分比与拔电演练（等 UPS 到货）。GitHub 推送已完成：`dock-portal` 与 `mijia-ups` 两个私有仓库均已推送 `main`。
- GitHub 推送时遇到的两点：账号 2FA 必须由用户手机批准（gh 用 `--no-expiring`）；终端 gh 走代理 7897 时偶发 `unexpected EOF`，最终用 `$env:HTTP_PROXY=$null; $env:HTTPS_PROXY=$null` 直连取码、手机批准后成功；git push 直连被 reset 时加 `-c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897` 即可。

**自动测试（2026-12-20，v1.2）**：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **20/20 通过**：v1.1 的 11 项 + 实时功率 7 项 + 定时服务 2 项单元测试。API 端到端追加断言：dashboard 暴露 24 个自建任务且包含控制 / 状态字段；`schedule.set` 对未知任务返回 404、非法动作 400、只读任务 403、工具管理任务 409、渡口自身 409，均不执行任何系统修改。

**定时服务实测（开发隔离实例 3091 + 生产实例 3090）**：

- 扫描：本机计划任务根目录 24 个自建任务，按核心工具 9 / 桌面与远程 3 / 系统维护与更新 6 / 硬件与登录启动 6 分组；状态助手白名单同步扩展到 24，进程枚举新增 GPU Tweak III、LenovoOrGLance、ThrottleStop、PayGuard、wscript，快照仍正常完成（dashboard 约 0.6–0.8 秒）。
- 控制：`DSH-Prune-WslCrashes` 经真实 API 与生产页面分别完成“停用计划 → 验证已停用 / 下一步不显示 → 启用 → 等待计划 → 立即运行（二次确认）→ 运行中 → 自动补拉到成功、等待计划”。停用时立即运行被服务端 409 拒绝；只读的 `DSH-Auto-Update-Once`、工具管理的 `DSH-Web-GUI`、渡口自身的 `DSH-Personal-Portal`、活动中的 `DSH-DeskClock-RDPConsole` 均被对应守卫拒绝；测试结束该任务已启用、Ready、最近一次结果成功，未改变其它任务状态。
- 生产页面（1440×1000，Chrome headless）：定时服务页 24 行 / 4 组 / 9 个独立计划开关；RDP 回迁监视器详情显示“运行中（后台进程）”且立即运行禁用；WSL 清理详情显示计划开关、立即运行、日志路径与安全提示；只读任务详情没有开关与运行按钮；桌面时钟详情可跳转到工具抽屉并真正启停；1440px 与 390px 均无横向溢出。截图：`docs/scheduled.png`、`docs/scheduled-detail.png`、`docs/mobile-scheduled.png`。
- 生产 `/api/dashboard`：version 1.2.0、tasks 24、独立可控 9 项全部处于预期状态（RDP 监视 / GPU Tweak III / ThrottleStop / PayGuard 为运行中，Dell 两个散热任务、WSL 清理等待计划，LenovoOrGLance 待登录启动，异常报告为已执行一次性可直接运行）；Tailnet 8443 `/api/health` 返回 version 1.2.0。
- 回归：v1.1 的 8 工具开关、设置与 Windows 服务能力测试仍通过；本轮未关闭 DSH / 微信桥接 / LockBright / DexCast 的当前运行状态；生产上用户此前已关闭的 LockBright、DexCast 与眠声保持关闭，未被自动恢复。

**v1.1 自动测试基线**：`node --test tests\unit.test.mjs tests\api.test.mjs` → **11/11 通过**。覆盖：9 个电源目标元数据、选项归一化与边界、refreshSeconds 0/300、工具 power/settings 结构、Windows 服务鉴权读取与字段、Winservice 校验、受保护服务 428 拒绝、错误 `confirmName` 拒绝、非法的 clock/wechat 设置。

**2026-12-19 深夜追加 · 实时功率卡（床 + 3主 + 空调插座）**：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **18/18 通过**（新增 7 项 energy 测试，`/api/energy` 未登录返回 401）。生产 `/api/energy` 实测三只设备：床 186 W + 3主 83 W + 空调插座 2 W = 271 W；随后页面多轮自动刷新继续变化（例如 92、113、172 W，空调插座一直 2 W、状态「空调关」），证明读的是实时电功率而非固定值。Chrome 实际登录后总览显示「实时功率」卡；1440px 与 390px 宽均无横向溢出，无前端报错；桌面截图 `docs/energy-card.jpg`、手机截图 `docs/energy-card-mobile.png`。

**真实系统操作（开发隔离实例 3091 + 生产实例 3090，同机同代码；操作后均恢复）**：

- 开关关闭→开启实测通过：局域网 HTTPS、微信桥接、桌面时钟、LockBright、DexCast、眠声（含“随导航站自动启动”经一次服务重启验证）、自动更新任务。DSH 只验证“已在运行”安全路径，未停止。
- 工具设置：DSH 入口 `lanhttps`→恢复 `http` 且 dashboard/推荐入口跟随；桌面时钟默认覆盖 45/60/90 分钟→恢复 120 并用于总览按钮与命令面板；频谱仪默认音源 `demo`→恢复 `mic`，关闭时 `/apps/spectrum/` 实际返回 503，后台卡片显示“已关闭”；DexCast `idleTeardownSec=95 / warmTimeoutSec=160` → 日志实际出现 `IdleTeardownSec=95` → 恢复 90/150；微信 `maxChars` 310 → `.env` 行变为 310、桥接重启并恢复“开始监听” → 恢复 300；眠声 `autoStartWithPortal=true` → 重启开发实例后 8778 自动起来 → 关闭并复位。非法值均被 400 拒绝且不落盘。
- Windows 服务：列表 341 项、硬保护 31、谨慎 44；`PrintNotify` 经生产页面 → 管理抽屉 → 启动 → 状态 Running → 停止确认 → Stopped；`FontCache` 启停与启动类型 Manual→Auto 恢复已验证（该服务可能被触发拉起，见已知边界）；对 Task Scheduler 的不带确认停止请求返回 428，不执行。
- DexCast 误杀修复：修复前一次关→开导致生产、开发两个 DOCK 进程与任务壳退出；修复 `Stop-Relay` 匹配后重新关→开，DOCK 生产与开发均存活，DexCast 重启日志正常；生产随后重新由任务拉起并部署 v1.1。
- DeskClock 恢复：修复重启脚本启动方式与快照轮询后，开发实例关→开成功（约 22 秒），`reset.log` 记录完整，宿主进程与 7717 健康恢复。

**生产页面检查（Chrome headless，1440×1000 / 手机 390×844）**：

- 页面加载后右下版本 v1.1.0；工具页 8 卡 / 8 开关 / 8 齿轮；服务页 8 卡 / 8 开关；设置页没有旧“开机自启”分组，自动刷新选项为 关闭/15/30/60/120，当前 30。
- 工具齿轮 → 时钟设置保存 90 → 恢复 120，保存后抽屉保留、显示新值并写入审计；服务页眠声卡片开关开→确认关均成功。
- Windows 服务页：懒加载 25 行、统计与分页显示正常；搜索 `PrintNotify` 后进入管理抽屉启动/停止成功；搜索 `Schedule` 点停止出现“受保护服务”确认框，空/错误服务名按钮禁用、准确输入后启用，取消不会修改服务，抽屉仍显示运行中。
- 390px 下总览、工具、Windows 服务页无横向溢出；Windows 筛选条仅自身横向滚动。1440px 同样无溢出。
- 空闲 35 秒自动刷新观察见第 3 节；生产 `/api/health` 与 Tailnet 8443 健康检查均返回 `version: 1.1.0`。

## 11. GitHub 备份与恢复（统一在 zhangjiancai/zhangjiancai）

**约定（用户 2026-12-22 晚纠正）：每新增或改造一个自建电脑工具，都要同时写进渡口，并把代码和必要文档上传到已有 GitHub 仓库 [`zhangjiancai/zhangjiancai`](https://github.com/zhangjiancai/zhangjiancai)；一个工具一个文件夹，不要单独建仓库。** 该仓库是公开仓库：token、cookie、口令、私钥、会话票据、运行日志和 `data/` 等绝不入库。这条规则已写入用户级 `AGENTS.md` 的 5.3。

本机工具的备份文件夹如下（都在 `zhangjiancai/zhangjiancai` 的 `main` 分支）：

| 文件夹 | 工具 | 内容 / 备注 |
| --- | --- | --- |
| `dock-portal` | 渡口 DOCK v1.4.0 | 本仓库源码、脚本、测试、README、docs 截图；含 `src/ups.mjs` 与 UPS 接入。排除 `data/`（口令/会话密钥/审计）、`logs/`、`node_modules/` |
| `mijia-ups` | UPS 守护 | `ups-watcher.ps1`、`config.json`、`automations/*.json`、`register-task.ps1`、手册；排除 `logs/`、`state/`、xgg `node_modules/` |
| `deskclock` | 桌面时钟 DeskClock | 服务端/浏览器源码、Windows 宿主、启动脚本、`config.example.json`、tools 等（公开备份原有；实际 `config.json`、运行时令牌、截图未入库） |
| `miansheng` | 眠声 MianSheng | PWA、`src/`、测试、演示音频、截图、启动/HTTPS 脚本；排除 `logs/`、`*.pid`、`.certs/`、`integration.json` |
| `fft-spectrum` | 实时频谱仪 | `index.html`、`dsp.js`、测试、工具、截图、启动脚本 |
| `lockbright` | LockBright | `run.py`、`watchdog.py`、`lb/`、安装脚本、测试、文档、`config.example.json`（公开备份原有）；实际配置/状态在 `~/.lockbright` |
| `dexcast` | DexCast | 中继源码/测试、Android 源码与 `build.ps1`、`android/build/dexcast.apk`、`tools/dexter-src`、服务脚本和文档；排除 `node_modules/`、日志、`probe/`、大型第三方安装包、Gradle 中间产物 |
| `autoclick` | AutoClick 原型 | Android 源码、构建/测试工具、文档、`dist/*.apk`；排除构建中间产物、调试签名、相机报告 PDF、临时文件 |
| `supportassist-control` | SupportAssist 开关 | C# 源码、构建/安装脚本、`app/*.exe`、文档截图、测试；排除 `bin/`、`obj/`、日志 |
| `launchhidden` | LaunchHidden | C# 源码、csproj、README、迁移/回滚脚本；排除 `bin/`、`obj/`、日志 |
| `wechat-bridge` | 微信桥接 | 桥接/路由/预处理/媒体/发送等源码、测试、脚本、`.env.example`、README/COMMANDS（公开备份原有，仅同步可公开的白名单文件）；`.env`、`.state/`、`node_modules/`、日志不入库 |
| `winget-auto-update` | winget 自动更新 | 主脚本、普通用户重试助手、配置、任务安装脚本、旧启动器、README；日志/结果/outbox/`*.bak-*` 不含 |
| `dsh-windows-tools` | DSH 周边运维脚本 | `start-web.ps1` 等 Web GUI 生命周期、`auto-update-dsh.ps1` / `install-auto-update-task.ps1` / `auto-update-dsh.json`（每周无人值守更新）、`patches/0001` inspector 补丁与 `patches/0002-local-customizations.patch`（CUA 自动批准、子智能体批量选择）、`lan-tls` 代理/证书生成、`cam-send.ps1`、`dell-thermal.ps1`、死机报告、RDP keeper 控制、自启调优；DSH 本体/凭据/日志/TLS 私钥/运行态文件不含 |

**全量恢复**：先 `git clone https://github.com/zhangjiancai/zhangjiancai.git D:\zjc20\Documents\github-backups\zhangjiancai`，再按文件夹复制回各工具的原位置：

1. `dock-portal\` → `D:\zjc20\Documents\deepseek\portal`，运行 `pwsh -File scripts\install.ps1` 重建 DOCK 任务、口令与入口；`/api/health` 应为 `version: 1.4.0`。
2. `launchhidden\` → `%USERPROFILE%\.dsh\tools\LaunchHidden`，按其 README 编译出 `bin\LaunchHidden.exe`（其它工具的登录自启依赖它）。
3. `dsh-windows-tools\` 的脚本、`patches\` 和 `lan-tls\` 放回 `%USERPROFILE%\.dsh\tools\`，按需运行 `lan-tls\gen-certs.ps1` 重新生成本机证书；运行 `install-auto-update-task.ps1` 重建每周 DSH 更新任务（默认周一 10:30，无人值守）。`winget-auto-update\` 的脚本/文档也复制到该目录，再运行 `install-winget-update-task.ps1` 重建软件更新任务。
4. 应用：`deskclock\`、`fft-spectrum\`、`lockbright\`、`dexcast\`、`autoclick\` → `D:\zjc20\Documents\deepseek\<同名>`；`miansheng\` → `…\deepseek\sleep-app`；`supportassist-control\` → `%USERPROFILE%\.dsh\tools\SupportAssistControl`；`wechat-bridge\` → `C:\Users\zjc20\deepseek-harness\wechat-bridge`。各文件夹的 README / `BACKUP.md` 有依赖和重建命令。
5. 恢复 `mijia/tools/xgg-latest`：在该目录 `npm install @eyaeya/xgg-cli@3.6.2`，然后 `cloud login` 扫码授权米家云（登录态不入库）。DOCK 的旧版实时功率卡仍使用 `deskclock/gateway` 的旧 xgg 路径；UPS 用新的 `mijia/tools/xgg-latest`。
6. `mijia-ups\` → `D:\zjc20\Documents\mijia\ups`，运行 `register-task.ps1` 重建 `DSH-UPS-Watcher`；按手册接线并演练。米家账号里的三条自动化在云端，不随电脑丢失。
7. 重新登录/授权各工具；`data/`、`.env`、`.state/`、`.certs/`、`~/.xgg` 等凭据或运行数据需重新生成/配置。

**没有上传的内容**：`router-recon`（含真实 cookies/token 响应的研究目录）、`mock-2027`、`research`、`output`、`camera_report` 等资料/报告/临时输出；DSH 本体和第三方依赖；任何 token、cookie、口令、私钥、会话票据、日志或用户数据。仓库不包含 DOCK 登录口令、session secret、DSH token、小米账号 token、xgg 云授权文件。
## 12. 简洁界面与侧边栏修复（v1.4.0）

用户反馈：侧边栏里的“工具分类”和底部看板重叠；整体界面太花哨，希望简简单单。本版做了结构重写和视觉减法。

- **重叠根因**：旧 `.sidebar-nav` 使用 `flex: 1; min-height: 0`，导航内容比剩余空间高时溢出可见区域，压在 `.sidebar-foot` 的“5 项已开启”看板上。现在侧边栏只含纯导航：`.sidebar-nav { flex: 0 0 auto; overflow: visible }`，底部主机名/版本用 `margin-top: auto` 自然排在后面；`.sidebar-inner` 允许整体纵向滚动，任何窗口高度都不会重叠。工具分类不再放进侧边栏，只在「全部工具」页顶部的分类筛选条里出现。
- **侧边栏 / 顶栏**：去掉彩色品牌图标、`PERSONAL TOOLBOX` 英文标、头像圆钮、搜索快捷键框、底部服务看板。导航只保留两组：工具（总览 / 全部工具 / 服务状态）、系统（定时服务 / Windows 服务 / 偏好设置）；顶栏只保留当前页名、搜索、刷新、设置。
- **总览**：去掉大字问候、装饰波形/圆环、`此刻` 大号时钟卡片和所有营销文案。新顶部是一条主机概况（主机名、LAN 地址、在线工具数、正常服务数、实时 HH:MM 与日期）；下面依次是常用工具、桌面时钟、实时功率、服务状态、主机状态、即将运行、最近操作。命名改为平实中文（主机状态 / 服务状态 / 即将运行）。
- **登录 / 启动**：登录页改为居中 360px 简单卡片（品牌、访问口令、登录按钮、提示），去掉左侧宣传区、光晕和插画；加载页只剩品牌与“正在加载…”。
- **视觉**：新增覆盖层 `public/assets/simple.css`（在 `styles.css` 之后加载）。纯深/浅中性色、细 1px 边框、8–10px 小圆角；全局去掉 `background-image` 渐变、`box-shadow`、`text-shadow`、动画和过渡（只保留加载 spinner）；图标变单色小号，实心主按钮用中性色。保留深色 / 浅色 / 跟随系统三种主题。
- **偏好设置**：外观与称呼只保留称呼、主题（纯文字按钮）、状态自动刷新间隔。强调色、界面密度、减少动效的界面控件已移除；旧的后端偏好字段与校验仍兼容，`data/settings.json` 中旧值不会导致错误。LockBright 规则、访问安全、关于不变。
- **修改文件**：`public/assets/app.js`（侧边栏、顶栏、登录、启动、总览、页头、偏好设置模板）、新 `public/assets/simple.css`、`public/index.html`（加载新样式、简化初始加载页）、`package.json` / `src/config.mjs`（1.4.0）。

**验证（2026-12-22 晚，Chrome headless / 生产 DOCK）**：

- `node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **21/21 通过**；`node --check public\assets\app.js` 通过；生产 `DSH-Personal-Portal` 重启后 `/api/health` 返回 `version=1.4.0`。
- 无头浏览器检查 `1708×961`、`1440×1000`、`1280×620`、`1280×420`：侧边栏导航底边到页脚顶边的间距分别为 **541.4 / 580.4 / 200.4 / 0.4 px**（全部为上方导航在页脚之上，无重叠）；`390×844` 手机侧栏抽屉打开后间距 **417.9 px**。旧版有重叠的 `1708×961` 与 `1440×1000` 现均正常。
- `1708×961`、`1440×1000`、`1280×620`、`1280×420`、`390×844` 的 `scrollWidth` 均不大于视口宽度，无横向溢出；总览、全部工具、服务状态、定时服务、Windows 服务、偏好设置、工具设置抽屉、命令面板、登录页均实际渲染成功；页面运行期 **0 个 JS 异常**。
- 深色与浅色主题均截图检查；手机侧栏、工具设置抽屉、命令面板正常。`docs/` 下 13 张界面截图已全部用新版界面重新生成。

## 13. 眠声 1.2.1 接入说明（2026-12-24）

**定位与本机状态**：眠声仍是本机 Node 只读服务 + 浏览器 PWA，不新增渡口进程或 Windows 计划任务。服务绑定 `127.0.0.1:8778`，当前 `GET /api/health` 返回 `{app:"miansheng",version:3}`；DOCK 的「眠声」工具卡/服务卡、`sleep.start` / `sleep.stop`、`power.set {target:"sleep"}` 继续按 8778 健康检查与监听 PID 管理，无需新增权限。应用文件在 `D:\zjc20\Documents\deepseek\sleep-app`，日志在 `logs\sleep-server.log` / `logs\wechat-outbox\`（出站 PNG 副本，不入库）。

**这轮变化（对用户可见）**：

- **界面**：极简炭黑 + 暖白（`simple.css` 覆盖层）；页面只留关键信息和折叠明细，长说明收进顶栏「关于」与 `!` 提示弹窗。DOCK 工具卡同步更新描述与能力列表。
- **声音算法**：新增 `src/sound-model.js` 本地个人模型（5 类：安静/呼吸、打鼾、人声、体动/被褥、环境声；8 个逐秒特征；整段样本分层 K 折；只有样本外 macro-F1 ≥0.5、准确率 ≥0.6 且该秒最高概率 ≥0.62、并与规则不同才改写标签）。训练样本只存逐秒特征，路径在浏览器 IndexedDB（`samples` / `model` store），不存原始录音，不进 DOCK 数据目录。
- **打鼾 / 异响口径**：只统计入睡后至最终醒来前；打鼾 ≥1 分钟才为“有”；异响 = 环境声或人声事件，频繁 = 整晚 ≥3 次或累计 ≥10 分钟；报告与微信摘要同时给出时段。这些是应用口径，不是临床阈值。
- **可信度**：0–100 证据质量分 = 数据完整度 30 + 信号质量 15 + 声音识别证据 25 + 时序依据 30；≥80 高、≥60 中，否则低。报告和帮助弹窗逐项展示算法；不是准确率、置信区间或患病概率。无手表时纯声音时序最多 0.40×覆盖率。
- **手表融合修正**：整晚手表模式要求“录音覆盖手表 ≥80% 且手表覆盖录音 ≥80%”；否则只用重合段。鼾声占比只在手表窗口内取分子；短手表不再吞掉长录音。自动记录为可选开关，默认关闭；仅当前台页面轮询到“进行中且开始 ≤20 分钟”的 Mi Fitness 记录才触发，云端通常晨间才同步，**不保证实时、不补录**。
- **睡眠窗口到点自动开始（1.2.1，新增，默认开启）**：浏览器内本地时间判断（`src/schedule.js` + app 的 10 秒检查），到 `targetBedtime` 起 30 分钟内且页面可见、安全上下文、麦克风已授权时自动调用开始守夜；同一日期+目标时间只触发一次，手动结束/恢复时也会把当前窗口记成已处理；起床时间不自动结束。纯前端能力，无新接口、无计划任务、无新增后台进程。关页/锁屏/未授权不会启动，Mi Fitness 手表路径不受影响。
- **小米音箱麦克风**：米家规格（`xiaomi.wifispeaker.oh2p`）只有麦克风静音布尔 `4/1`，没有音频流/声级/录音能力，未接入；浏览器麦克风才是录音来源。
- **微信报告**：报告页「发到微信」或设置里的自动开关，生成 1080×1880/1780 PNG + ≤480 字摘要；示例会标“示例 · 非真实记录”且不自动推。复用本机已登录的 `wechat-bridge\send-media.mjs`，bot token 与收件人不进浏览器。

**新增/变更接口（均为眠声 8778，不是 DOCK 接口）**：

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/wechat/status` | GET | 同源访问；返回 `enabled/configured/error/recent` 和随机 `pushToken`（仅防跨站盲调用，不是用户认证） |
| `/api/wechat/report` | POST | 必须同源 + 请求头 `X-Miansheng-Push: <pushToken>` + `application/json`；正文 `{pngBase64, summary, sessionId, demo}`；PNG ≤5 MB、尺寸宽 320–1600/高 300–2600；摘要 ≤500 字符；每小时最多 12 次。成功返回发送摘要信息，不返回收件人或微信凭据 |

**验证与当前阻碍**：

- 眠声 `npm test` 40/40 通过（原 22 + algorithm 10 + wechat 3 + schedule 5）。`schedule.test.mjs` 覆盖就寝前/准时/30 分钟宽限/超时/同晚去重/跨午夜/起床边界/首页与设置提示；本地接口同源/token/错误输入/固定参数调用测试用临时假桥脚本。
- 1.2.1 用 Headless Chrome + 假麦克风验证：把目标上床时间设为当前分钟，到点自动开始（守夜页开始计时、`startedBy='schedule'`），结束生成报告；再次调用不重开。
- Headless Chrome 实测首页/报告/设置/个人模型弹窗（1440 与 390），假麦克风真实录 4 秒样本成功；假麦克风 14 秒 e2e 生成报告和可信度正常；示例 PNG 已生成在眠声 `shots/wechat-report-demo.png`。
- 真实米家/手表只读桥正常（2026-12-24 00:19–00:23：卧室 9.9°C/59%，3 lux；手表最近 2026-12-23 02:27–08:45、376 分钟）。
- **真实微信发送当前被 iLink 的 `context_token` 过期挡住**（`ret=-2 prepare failed`），页面提示“先在微信里给桥接发一条消息（例如 /status）再重试”。DOCK 微信桥/眠声服务状态仍是“运行/已配置”，发送失败原因可在眠声报告页 toast 或 `/api/wechat/status.recent` 看到；给桥接发一条消息后重试即可，无需改 DOCK。
- 眠声 HTTPS 手机入口仍未运行（443 由 DSH 使用）；手机录音需另给眠声配安全上下文。不要把 8778 暴露到公网。

**1.2.1 使用提醒**：要省心，睡前先点一次「开始今晚」完成麦克风授权，之后保持眠声页面打开；到通常上床时间后自动开始。页面不可见、关页、锁屏或未授权时不会触发；起床后仍需手动点「结束」。

**2026-12-26 追加、2026-12-27 改为合并完整报告：眠声早间报告**

- **计划任务**：`DSH-MianSheng-MorningReport`，每天 **09:00** 经 `LaunchHidden` 启动 `D:\zjc20\Documents\deepseek\sleep-app\tools\morning-report.mjs`；已加入渡口“定时服务”目录（`control: schedule`、`triggerKind: daily`、`canRun: true`），可单独启停和“立即发送早间报告”，不属于眠声本机服务开关。
- **工作方式（合并版）**：后台守夜起床结束时把声音报告与片段入队 `/api/background/report` 并归档到 `logs\background\archive\`；早间任务读取本机 `WatchBridge`（Mi Fitness 云）最近 3 天记录，只选起床时间在今天、≥60 分钟的主睡眠（忽略午睡/旧记录），当天未同步时最多等待 180 分钟（每 120 秒重试）。手表同步后，用 `src/morning-merge.js` 把归档声音报告与手表分期重新融合（`fuseWatch`）、重算评分/建议/可信度，再通过 `tools/render-report.mjs`（临时页面 + headless Chrome + `report-image.js`）生成 1080×2204/2104 完整报告 PNG，摘要用 `buildWechatSummary`，经微信桥**只发一次**；合并版会放回待导入队列，前台页面用含手表的版本覆盖仅声音版。
- **回退**：当天没有任何声音报告时，退化为读米家环境并生成 1080×1400 手表睡眠简报（明确写“无声音记录 / 不含打鼾、异响与声压分析”）；有声音报告但到截止时间手表仍未同步时发声音报告；前台今天已发过（归档带 `wechatSentAt`）则早间任务跳过。后台 worker 不再在结束时单独推微信，前台手动结束在中午前且未融合手表时也先归档等早间合并。
- **状态与日志**：`sleep-app\logs\morning-report-state.json`（`lastSentDay` 去重、`lastMode=merged` 表示已合并发送）、`sleep-app\logs\morning-report.log`、`sleep-app\logs\morning-report-<日期>.png`、`sleep-app\logs\background\archive\`、`sleep-app\logs\wechat-outbox\`。微信 `context_token` 不新鲜时摘要写进 `wechat-bridge\.state\outbox\`，等用户下一条消息补发。
- **配置与注册**：`integration.json` 可放 `morningReport: { enabled, time, waitMinutes, pollSeconds, minDurationMin }`（`tools\install-morning-report-task.ps1 -At "HH:mm"` 改触发时间，`-Status` / `-Start` / `-Uninstall`）。手动验证 `node tools\morning-report.mjs --dry-run --no-wait` / `--force --no-wait`。
- **验证**：2026-12-26 手表简报回退路径发送成功；2026-12-27 实测声音报告（01:00–08:30，`night_my4o0fof_wqwbpq`）与 11:31 同步的手表记录（02:36–10:42）合并为一份完整报告（overlap 354 分钟，1080×2204 PNG 294,569 字节）并只发送这一份，状态 `lastMode=merged`；眠声测试 54/54 通过（原 50 + 合并/归档 4），渡口测试 26/26 通过（定时服务目录覆盖 27 个任务）。

> 注：上面 2026-12-24 写的“不新增 Windows 计划任务”仅描述当时状态；2026-12-26 的眠声早间报告是唯一新增项。

## 14. 实时频谱仪麦克风修复（v1.4.1，2026-12-24 晚）

**问题**：从导航站常用的局域网 HTTP（`http://192.168.31.22:3090/`）点开实时频谱仪，卡片写着“内嵌可用 · 麦克风在 localhost 或 HTTPS 下可用”，实际却用不了。原因有三处：① `3090` 是普通 HTTP，不是浏览器安全上下文，`navigator.mediaDevices` 不存在；② FFT 旧代码直接调用 `getUserMedia` 抛出 TypeError，而 `.catch` 里的报错又被回退用的 `setSource('demo')` 清空，既不提示也不出画面；③ 导航站状态没按当前连接判断，且本机 HTTPS 代理只有 `3443 → DSH 3080`，没有导航站的 HTTPS 入口。

**修复**：

- `~\.dsh\tools\lan-tls\proxy.mjs`（统一仓库 `dsh-windows-tools/lan-tls/` 有同步副本）同一进程现在监听两个 HTTPS 入口：**3443 → 127.0.0.1:3080（DSH）**、**3444 → 127.0.0.1:3090（渡口 DOCK）**，沿用同一张自签证书（SAN 已包含局域网 IP 与 localhost）。两者由计划任务 `DSH-Web-LAN-TLS` / “服务状态 → 局域网 HTTPS”开关统一管理；对 DOCK 上游会带上 `X-Forwarded-Proto: https`。`src/runtime.mjs` 与 `src/actions.mjs` 的健康探测要求 3443 和 3444 都在监听，半启动状态在重新开启开关时会先清理旧代理再启动。
- `src/secure-context.mjs` + `src/tools.mjs` 的 `buildSpectrumView`：按 Host 与 `socket.encrypted` / `X-Forwarded-Proto` 判断安全上下文（`localhost`、`127.x`、`::1` 也算安全）。安全连接下频谱仪卡片仍为“内嵌可用”，直接打开；局域网 HTTP 下改为 **“需 HTTPS”**，主按钮为 **“用 HTTPS 打开”**（`/go/secure?to=...`），同时提供“演示模式打开”，不再错误地宣称麦克风可用。
- `server.mjs` + `src/auth.mjs` 的登录衔接：`/go/secure?to=<仅限 /apps/spectrum/...>` 只对已登录 HTTP 会话签发 HMAC-SHA256 票据；票据绑定会话 sid、目标路径，有效期 300 秒。新标签页到 `https://192.168.31.22:3444/__dock_handoff?ticket=...` 验签成功即建立 HTTPS 入口会话并 302 到频谱仪，**无需再次输入口令**。非法目标返回 400，未登录/篡改/过期票据回到登录页。
- **Cookie 隔离**：Cookie 只按主机名、不按端口区分；如果 3444 也用 `dock_session` 且带 Secure，就会覆盖同主机的 HTTP 会话。现在 3444 入口使用独立的 `dock_session_tls`（Secure、HttpOnly、SameSite=Lax），HTTP 与 Tailscale 仍用 `dock_session`，两边可同时保持登录。在 3444 登出时会同时清除两个 Cookie。
- `src/dashboard.mjs`：入口与网络补上“局域网 HTTPS = `https://192.168.31.22:3444/`”；服务卡详情同时显示 3443（DSH）与 3444（导航站）状态。
- `D:\zjc20\Documents\deepseek\fft-spectrum\index.html`：音源启动前先检查 `window.isSecureContext` 与 `navigator.mediaDevices`。HTTP 下不再抛异常，而是明确提示“当前是普通 HTTP 连接，浏览器不允许使用麦克风…”，给出直达 HTTPS 的链接，并自动回退 **演示信号** 保持画面与 FPS；权限拒绝、无设备、设备被占用、未勾选共享音频分别有中文提示。修复错误被回退清空的问题，并处理快速切换音源时旧请求晚到的竞态（停掉过期音轨）。

**验证（2026-12-24 20:20 左右）**：

- `node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **25/25 通过**（新增请求安全上下文、票据有效期/防篡改、频谱卡状态、Cookie 隔离用例）；`fft-spectrum\tests\dsp.test.js` 69/69；FFT 内联脚本 `node --check` 通过。
- 生产环境重启 `DSH-Web-LAN-TLS` 后 3443、3444 均由新代理监听；`DSH-Personal-Portal` 重启后 `/api/health` 返回 `1.4.1`；`https://192.168.31.22:3444/` 返回 200，3443 仍正常指向 DSH。HTTP dashboard 的 spectrum 为 `warn / 需 HTTPS`，primary 为 `/go/secure?to=%2Fapps%2Fspectrum%2F%3Fsrc%3Dmic`；HTTPS dashboard 为 `ok / 内嵌可用`，primary `/apps/spectrum/?src=mic`。
- Headless Chrome 159 + `--use-fake-device-for-media-stream` + `tests/test-audio.wav` 全流程：HTTP 登录导航站 → 工具卡显示“需 HTTPS / 用 HTTPS 打开” → 跟 `go/secure` 跳转 → HTTPS 频谱页 `isSecureContext=true`、`state.src='mic'`、无报错，稳定读出 **300.1 / 1199.9 / 3500.1 Hz**（−12.9 / −17.3 / −22.7 dBFS）；刷新后仍保持登录并自动进麦克风。截图见 [`docs/spectrum-https.png`](docs/spectrum-https.png)（假麦克风的三个测试音）。
- 同一浏览器随后再开 HTTP 频谱页：安全上下文为 false、无 `mediaDevices` 异常，自动回退 `demo`（FPS > 0），`errBox` 显示 HTTP 说明与 `https://192.168.31.22:3444/apps/spectrum/?src=mic` 直达链接；原 HTTP 会话在切换 HTTPS 后仍保留，无需重新登录。

**怎么用 / 排障**：从局域网 HTTP 的 DOCK 点实时频谱仪卡片或抽屉里的 **“用 HTTPS 打开”**，新标签页会进入 `https://192.168.31.22:3444/apps/spectrum/?src=mic` 并弹出麦克风授权，允许后即可。首次访问 HTTPS 入口时需信任本机 CA（`~\.dsh\tools\lan-tls\ca.cer`，与 DSH 3443 共用），没装可点浏览器的“继续访问”；已加入 tailnet 的设备也可直接用 Tailscale HTTPS 8443。运行导航站这台电脑也可打开 `http://localhost:3090/`，localhost 本身是安全上下文。若没有“用 HTTPS 打开”按钮，去“服务状态 → 局域网 HTTPS”确认 3443、3444 都在监听。直接停留在 HTTP 频谱页只会进演示模式，这是浏览器的安全限制，不是设备或代码故障。

### 频谱仪分析设置速查（2026-12-24 补）

| 设置 | 含义 | 往哪调 |
| --- | --- | --- |
| FFT 点数 | 每帧取多少采样点。分辨率 = 采样率 ÷ 点数，窗长 = 点数 ÷ 采样率。48 kHz 下：1024 点 ≈ 46.9 Hz/线、21 ms；8192 点 ≈ 5.86 Hz/线、171 ms；32768 点 ≈ 1.46 Hz/线、683 ms | 越大频率越细、反应越慢。旧下拉把 1024 点的约 21 ms 和 32768 点的约 0.68 s 错标成 Hz/线，已更正为约 46.9 / 1.46 Hz/线（48 kHz），顶部按实际采样率实时显示 |
| 窗函数 | 减少截断造成的频谱泄漏；Blackman-Harris 旁瓣约 -92 dB，弱峰不易被强峰的泄漏淹没，但主瓣更宽、峰更胖 | Hann 通用；找弱信号用 Blackman-Harris；矩形窗只在频率正好落在整数条线时最准 |
| 平均 | 功率域指数平均，0 = 不平滑、每帧更新；越大越平稳但越慢 | 音乐/人声 0～0.5；稳定啸叫/共振 0.7～0.9；当前 0.00 跳动会较明显 |
| 灵敏度 | 候选峰必须比周围局部本底至少高多少 dB | **数字越大越严格**（不是越灵敏）；默认 8，当前 30 会挡掉很多弱峰 |
| 峰值门限 | 只保留与最强峰相差不超过这个值的峰（相对最强峰的动态范围） | 越大越愿意显示弱峰、越小越干净；默认 60，当前 110 是最宽范围 |
| 频率轴 | 对数 = 低频展开、每个倍频程等宽；线性 = 每 Hz 等宽 | 看音乐/环境噪声用对数；比较靠得很近的高频峰用线性。高亮的是当前选择 |
| 峰值保持 | 把各频率出现过的最高点留在图上并缓慢衰减（历史轨迹，不是当前值） | 亮起 = 开启；再点关闭 |
| 自动量程 | 纵轴 dB 范围自动跟随最强信号（当前约 90 dB 窗） | 亮起 = 开启；关闭后固定当前上下限，信号变大可能顶出画面 |

右侧“正在响的频率”还要连续多帧稳定命中才列出（不是单帧峰值）；当前 `32768 + Blackman-Harris + 平均 0 + 灵敏度 30 + 峰值门限 110` 的组合是“频率极细、背景较严格、无时间平滑、动态范围最宽”。若想恢复通用观感：点数 8192、Hann、平均 0.6、灵敏度 8、峰值门限 60。设置项的解释也已补进频谱仪页面的“怎么用 / 读数怎么看”折叠说明，测试音与截图验证见 `fft-spectrum/README.md`。

## 14.1 频谱仪：测试音直连、真正暂停、高频上限与 48 kHz 设置（2026-12-25 晚）

**用户反馈与根因**：点“▶ 播放测试音”频谱没反应；按暂停后瀑布图还在滚；高频听不到；录音机 48 kHz 怎么设。

- **测试音没反应**：旧版 `OscillatorNode` 只接扬声器（`ctx.destination`），而默认音源 `state.src='demo'` 是 `DemoSynth` 合成的演示画面，两者完全无关；原提示要求先切“系统/标签页音频”再回放，操作绕且容易被误解为坏了。实测基线：`toneOn=true` 时峰值仍是 110/220/440/1000/2500/6300/15700 Hz。
- **不能暂停**：旧版 `frame()` 在 `state.paused` 时仍每帧调用 `redraw()`；`drawWaterfall()` 每帧下移一行，`drawSpectrum()` 对峰值保持做 `hold - 0.28` 衰减。所以 FFT 虽然停了，瀑布和橙色峰值保持线还动；内置测试音也一直响。基线实测暂停 600 ms 后 `spec`、`fall` 两张 canvas PNG 都变了。
- **高频无声**：不是 FFT 丢频率。48 kHz 的奈奎斯特上限是 24 kHz；测试音滑块最高 20 kHz；15~20 kHz 对笔记本扬声器/蓝牙耳机和不少成年人是听不见的，演示信号中的 15.7 kHz 也只是合成来画谱。要先看峰值读数，不要用耳朵判断。

**改动（`D:\zjc20\Documents\deepseek\fft-spectrum\index.html`）**：

- 新增内置音源 `tone`（状态栏“音源”显示“内置测试音”）。点“▶ 播放测试音”会 `setPaused(false)` 并切到 `tone`，不再停留在演示画面；同时解除暂停。停止后回演示信号，切“演示信号”也会停测试音。
- 测试音用同一枚振荡器+增益节点，既接 `ctx.destination` 外放，也接独立的 `toneAnalyser → toneMute(0) → destination` 分析支路（`window.__app.audio` 可读状态）；不经过麦克风/声卡回环。`timeData()` 在 `src==='tone'` 时读 `toneAnalyser`，采样率随 `AudioContext.sampleRate` 校正。增益节点创建时就设为设定电平（默认 −24 dBFS），避免从默认 1.0 起振的短暂爆音；设备采样率较低时测试音上限自动收窄到 49% 防混叠。
- 麦克风/系统/标签页采集路径保持原样。**先播放测试音，再点麦克风**：测试音继续外放、分析器改看真实采集；用麦克风时记得戴耳机避免啸叫。切回演示或停止后再点播放可回内置直连。
- 暂停：`frame()` 在暂停时不再处理 FFT 或逐帧重绘，只在改设置/鼠标移动/窗口尺寸变化时用最后一帧数据重绘；`drawSpectrum` 跳过峰值保持衰减，`drawWaterfall` 不推进，`liveCheck` 不刷新，`setPaused` 把测试音增益设为 0；继续时恢复增益、重置 dt/fps 计时。频谱、瀑布、峰值保持、峰值表与状态读数全部冻结，内置测试音静音（外部麦克风/系统声源本身不会被静音）。按钮显示“继续”，角标带“已暂停”，空格快捷键照旧。
- 帮助与 README 增加：暂停口径、奈奎斯特上限、48 kHz/Windows 声卡设置、录音机 App 与硬件录音笔建议。Windows 路径：`Win+R` → `mmsys.cpl` → 播放/录制设备 → 属性 → 高级 → 默认格式 24 位（或 16 位）48000 Hz；网页无采样率下拉，跟随 AudioContext（Windows 默认播放设备的混合格式），状态栏会显示 `48.0 kHz（上限 24.0 kHz）`，同时显示实际 Hz/线。
- `tools/cdp.js`：加 `CDP_USER_GESTURE=1`（以真实用户手势运行 `Runtime.evaluate`）；退出改为先 `Browser.close` 再清理进程树，避免无头 Chrome 残留渲染/音频进程拖慢 DSP 性能测试（本次曾因此出现 2 项 perf 假失败，清理后重跑 69/69）。

**验证（2026-12-25 晚）**：

- `fft-spectrum\tests\dsp.test.js` → **69/69**；`tests\browser.test.js` → **15/15**。浏览器回归在无头 Chrome 159（页面 `file://...?src=demo`）中真实点击：演示模式 7 个内置音 → 暂停后两张 canvas/状态栏/峰值表 800 ms 完全不变 → 暂停中点播放自动解除暂停并切 `tone`，440.04 Hz / −23.99 dBFS → 滑块 15.7 kHz 读 15704.81 Hz / −23.9 dBFS → 暂停时测试音增益读数 0 → 继续后增益回到 0.0631、两张 canvas 恢复变化并读回 15.7 kHz → 停止后回演示 7 音 → 页面自检 **13/13**。
- 用户手势（未加自动播放豁免）实测：点播放后 `AudioContext.state=running`、`sampleRate=48000`；440 Hz 立即出现 −23.99 dBFS；手动拖到滑块顶 20 kHz，读回 **20000.09 Hz**（近奈奎斯特时振幅会被浏览器带限/硬件链路轻微衰减，频率读数仍正确）。
- 假麦克风回归（`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-audio-capture=…\tests\test-audio.wav`，`?src=mic`）：48 kHz 下读出 **300.1 / 1199.9 / 3500.1 Hz**；点播放测试音切 `tone` 后 `audio.stream=null`（麦克风轨道已释放）；再点“麦克风”`toneOn=true` 且仍读回 300/1200/3500；点“演示信号”后 `toneOn=false` 回 7 音。无错误提示。
- 生产入口核对：登录 `http://127.0.0.1:3090` 后 `GET /apps/spectrum/?src=demo` 返回 200、`Cache-Control: no-cache`，内容与本地修复后的 `index.html` 逐字节相同（63647 字节），`dsp.js` 也一致；导航站直接读 `FFT_DIR`，**本次无需重启 DOCK**，刷新页面即可。DOCK 版本仍为 1.4.1。

**排障速查**：先看状态栏“音源”。显示“演示信号”时频谱是合成画面，不是麦克风也不是测试音；点播放测试音后应显示“内置测试音”。若显示麦克风但没峰，看 `errBox` 的安全上下文/权限提示，HTTPS 入口用 3444（HTTP 3090 会自动回退演示）。想知道采样率：状态栏“采样率 48.0 kHz（上限 24.0 kHz）”；点了麦克风或测试音后仍是 44.1 kHz，回 Windows 把默认播放设备高级格式设为 48000 Hz 再刷新。FFT 点数和窗长的关系、Hann/Blackman-Harris/矩形窗、平均/灵敏度/峰值门限的详细口径见第 14 节及 `fft-spectrum\README.md` 的“常见问题”。

## 15. 每周 DSH 自动更新接入（2026-12-25）

- **调度**：`DSH-Auto-Update`（Highest / Interactive / LaunchHidden）已从无触发器的登记任务改为**每周一 10:30**的 `MSFT_TaskWeeklyTrigger`（`DaysOfWeek=2` 即周一、每 1 周、无随机延迟）；`NextRun=2026-12-28 10:30`，`ExecutionTimeLimit=PT5H`，`StartWhenAvailable=True`，电池供电也运行。动作带 `-Scheduled -NoConfirm`，无需微信确认；配置在 `~/.dsh/tools/auto-update-dsh.json`，安装脚本 `install-auto-update-task.ps1` 已改为优先使用该配置并更新任务动作。
- **DOCK 集成**：`DSH-Winget-AutoUpdate`（周一 09:30）与 `DSH-Auto-Update`（周一 10:30）在 `src/scheduled.mjs` 都为 `control: 'tool'`、`toolId: 'updates'`；`src/power.mjs` 的 `updates` 状态要求两者都已注册且启用，`src/actions.mjs` 的 `power.set target=updates` 同时启用/停用两者。`src/services.mjs` 的 `buildUpdatesSummary()` 被 `src/runtime.mjs` 与旧服务构造共用，服务卡/工具设置抽屉显示两项各自的下次运行与上次结果，缺一项时显示“计划不完整”。工具目录和 `public/assets/app.js` 的只读设置说明同步改为“应用 + DSH 共用总开关”。`DSH-Auto-Update-Once` 仍保持只读。
- **保留本机定制**：为 `auto-update-dsh.ps1` 增加必需的 `patches/0002-local-customizations.patch`：将原 12 月 15 日的 CUA `autoApprove` 与子智能体模型批量选择（13 个文件）提交为本地提交并移植到 12 月 23 日上游 `e018ed8b99`（0.4.0-alpha.1）；还让 `autoApprove` 跳过上游新增的首次使用提示，避免无人值守时仍然弹问题。inspector 保留端口补丁也更新到同一上游。`0002` 应用失败会恢复旧 HEAD 并抛错，不构建也不丢弃定制；更新前 DSH 工作区已提交干净，旧本地提交主题以 `(auto-update)` 结尾，更新器白名单可识别。首次正式更新已于 12-25 晚完成（见第 16 节）；更新器对以后上游移动使用三方合并，冲突时则安全中止。
- **自动化验证**：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **26/26 通过**；覆盖 `updates` 任一项关闭即 off、控制分级 `{self:1, tool:10, service:1, schedule:9, readonly:4}`、DSH 周计划周任务状态，以及 `buildUpdatesSummary` 完整/部分/未注册分支。生产 `DSH-Personal-Portal` 已重启并保持 `1.4.1`，`/api/dashboard` 的 `updates` 工具 `power.on=true`，服务卡为“计划就绪”：`应用更新：下次 12-28 09:30，上次 有应用未更新。DSH 更新：下次 12-28 10:30，上次 尚未运行。`
- **更新前预演（2026-12-25 00:10–00:27）**：临时 worktree 安装新版依赖后 `pnpm run build:artifacts` → 9/9 gate 通过；相关 Vitest 通过（子智能体控制器/组件 55 项，CUA 访问/首次提示/权限 149 项；迁移修正后全部通过；另 inspector 端口测试包含在前一批 112 项中）。用新版构建在 3199 端口启动临时实例，登录跳转及首页均 200、首页 60,342 字节且无 stderr/插件告警；验证后已结束临时进程。为兼容 0.4.0-alpha.1 的 `auxiliary-models` 升级指南，已把线上 profile `cordis.patch.yml` 的 `cot-translation.config.provider` 从 `deepseek-account` 改为 `llm`，旧 profile 备份在 `~/.dsh/backup/pre-weekly-update-20261225-0025`；改前冒烟只有这 1 个可选插件未激活，改后为 0 告警。此次预演后，正式升级已在 12-25 晚执行。
- **生产开关实测**：通过真实 DOCK API 发送 `power.set updates false` 后两个任务均 `Disabled`、`power.on=false`、服务卡“已停用”；发送 `on=true` 后两者恢复 `Enabled`，下次运行分别为 12-28 09:30 / 10:30，`power.on=true`、服务卡“计划就绪”。过程中没有触发任何更新，也没有执行回滚。

## 16. 首次正式升级与 DeepSeek 更新后测试（2026-12-25 晚）

- **正式升级**：用户要求不再等到周一、由 DeepSeek 直接更新并做更新后测试，20:29:31 手动启动 `DSH-Auto-Update` 的计划任务（动作仍是 `-Scheduled -NoConfirm`，进程树外运行）。更新器把 `0deccb363e` 更新到上游 `e018ed8b99`，干净重放 `0001`/`0002` 并提交为本地提交 `bcbdde98fc`；`pnpm install --frozen-lockfile`、clean、`build:artifacts` 完成，日志 `run-gates: 9 passed, 0 failed, 0 skipped in 716.08s`。20:46:52 更新成功（约 17 分钟），`auto-update-state.json` 为 `lastResult=success`、`lastBuildHead=bcbdde98fc…`、`pendingRestart=false`；`DSH-Web-GUI` 重启到新 `node` 进程，任务 `LastTaskResult=0`，下次触发器仍为 12-28 10:30。
- **重启续跑**：本次升级恰好实际验证了 `session-auto-resume`：当前会话的 running 标记在 Host 重启后触发恢复，第一次恢复因旧写句柄尚未释放报 `session/writer-held`，第二次状态 `resumed`，DeepSeek 在本会话中继续执行更新后测试。以后只要该 bundle 保持启用，每周自动更新重启也能接回被中断的 DeepSeek 回合。
- **更新后测试（全部在新版本实例上运行）**：`pnpm dsh --version` → `0.4.0-alpha.1`。Vitest：子智能体控制器/组件/apply **3 文件 55/55**、CUA 访问/首次提示/权限 **3 文件 149/149**、inspector 保留端口 **5/5**（共 **209/209**）。渡口 DOCK `unit + api + energy` **26/26**；生产 `/api/dashboard` 的 `updates` 为 `power.on=true`、服务卡 `计划就绪 / ok`，详情“DSH 更新：下次 12-28 10:30，上次 成功”。Web 日志本次新启动段无 `did not activate`、`invalid config` 或 warning。
- **CUA 实机**：更新后调用 `cua.getCapabilities()` → `platform=windows`、`sessionLocked=false`、辅助功能/屏幕权限均 true；`cua.listApps()` 正常返回运行中的 `Chrome`。当前 CUA 辅助进程（20:47:59 启动）父进程是当前新版 DSH，说明 `autoApprove` 补丁、应用桥与新首次提示跳过在正式版本中可用。
- **已知小问题**：升级前在旧实例仍运行时跑的备用端口冒烟实例报告 `cua-windows` 未激活——旧 `dsh-cua-windows.exe` 正占用 native 输出文件，`.NET` 复制重试 10 次后失败；该告警只影响预重启的冒烟临时实例，正式重启后 CUA 已实机验证正常，旧辅助进程已退出。微信 update 通知因 iLink `context_token` 不新鲜返回 `ret=-2`，不影响更新/重启；用户下次给微信桥发消息后可恢复推送。

## 17. 眠声 1.3.0 后台自动守夜接入（2026-12-26）

- **行为变化**：眠声的睡眠窗口自动守夜从浏览器页面定时器改为 Windows 独立后台栈：计划任务 `DSH-MianSheng-BackgroundWatch`（登录自启 + 每 5 分钟看门狗、Interactive 当前用户、LaunchHidden 隐藏启动 `node tools\background-watch.mjs`）常驻；到「通常上床」（当前 01:00）由守护进程启动独立无头 Chrome 的 `?worker=1` 页面用电脑默认麦克风录音，到「通常起床」（当前 08:30）自动结束、分析并把报告和片段导出到 `sleep-app\logs\background\reports\`；页面下次打开时自动导入 IndexedDB。**不再要求眠声页面保持打开或前台，不依赖页面麦克风授权；锁屏不影响，起床自动结束。** 30 分钟宽限仅用于守护进程/电脑晚起后的补启。手动在页面开始守夜会登记 5 分钟 lease，后台避让；后台设置是跨浏览器权威来源，页面启动先读取，设置修改即回写。
- **任务接入**：`src/scheduled.mjs` 新增 `DSH-MianSheng-BackgroundWatch`（`control: schedule`、`triggerKind: logon`、`canRun: true`、`group: core`），并在 `taskHasLiveProcess` 用 `node.exe` + `background-watch.mjs` 识别常驻守护。`scripts/snapshot-agent.ps1` 的任务白名单同时补上 `DSH-MianSheng-BackgroundWatch` 与原先遗漏的 `DSH-MianSheng-MorningReport`，因此生产看板现在能真实显示这两项。当前自建任务总数 **27**，控制分级 `{self:1, tool:10, service:1, schedule:11, readonly:4}`，`core` 组 12 项，可立即运行 11 项。
- **DOCK 开关边界**：眠声工具卡/服务卡的电源开关仍只管理 8778 本机服务（`sleep.start` / `sleep.stop` / `autoStartWithPortal`）；后台守夜与早间报告是“定时服务”页里可单独启停/立即启动的 `schedule` 任务，不受眠声服务电源开关管理。`schedule.set` 的“停用”只阻止后续自启与看门狗，不会立即掐断已运行的守护或正在录的夜晚；关闭说明已写明这一点。更改守夜时间应到眠声「设置 → 作息」，不要改计划任务。
- **目录与文档**：`src/catalog.mjs` 的眠声卡片更新为 1.3 后台自动守夜口径与能力；DOCK 版本 `src/config.mjs` → 1.4.2。眠声 README 4.1、BACKUP 与本文件同步记录：新文件 `src/background.js`、`tools/background-watch.mjs`、`tools/background-store.mjs`、`tools/background-config.mjs`、`tools/install-background-watch-task.ps1`，新接口 `/api/background/{status,settings,reports,report,ack,lease}`（均同源校验，报告/片段有大小、条数与结构校验），`logs/background/` 不入库。
- **验证（2026-12-26）**：眠声 `npm test` → **50/50**；DOCK `node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **26/26**。眠声隔离测试服务 8791 + 守护 `--fake-mic` 设 22:58–23:00：22:58:45 自动开录、23:00:00 自动结束并导出 75 秒/3 epochs 报告、`pendingReports=1`；全新临时浏览器自动导入该报告与模拟片段 WAV。生产配置为 01:00–08:30、自动开始开、保留片段开；新开临时浏览器首页/设置显示“到 01:00 自动开始，08:30 自动结束”、旧限制文案为 0，且新浏览器未覆盖后台设置。生产 DOCK 已重启并核对 `/api/health` 为 `1.4.2`、`/api/dashboard` 任务 27 项，`DSH-MianSheng-BackgroundWatch` 为 `registered=true / enabled=true / 运行中 / active=true`，`DSH-MianSheng-MorningReport` 为 `等待计划 / 可立即运行`。

## 18. Siri 2.0 接入（v2.0.0，2026-12-27）

> 第 10 件工具 **Siri** 的 2.0 接入记录见下；**2026-12-27 晚已按 Siri 2.1 同步 DOCK 展示与文档**（见「Siri 2.1 更新」），并已同步 **Siri 2.2 四档动画速率可调** 的展示与文档（见「Siri 2.2 更新」）；**Siri 2.3 的默认唤醒改为专用本地声学关键词检测（KWS），旧 ASR 仅作兜底**（见「Siri 2.3 更新」）；2.4 新增 Siri 设置中心（自动校准与朗读驱动设置，见「Siri 2.4 更新」）；2.5 升级为「让 Siri 学我的叫法」个性化唤醒学习、短语动作与平滑自转（见「Siri 2.5 更新」）；2.6 修复 The. 误提交 / 麦克风释放与回退、个人门控质量，并新增默认开启的本机语音历史（见「Siri 2.6 更新」）。Siri 是 **DSH 的语音桌面入口**：本地唤醒、外放提示音隔离、空闲自动隐藏；常见应用指令走可扩展技能的本地快速通道，未命中交给 DSH 桌面智能体，可按请求调用 PowerShell、文件与联网工具真正操作电脑。Siri 的语音、动效与技能由独立的 Siri 项目提供；渡口 DOCK 只做启动 / 唤出、进程与登录自启管理，不代理或改写这些能力。

### Siri 2.1 更新（2026-12-27 晚）

- **版本口径**：Siri 应用版本将升为 **2.1.0**；DOCK 展示同步不改变 DOCK 自身版本，`src/config.mjs` 的 `VERSION` 仍为 **2.0.0**。本轮只改 DOCK 的 catalog 文案、README 与受文案影响的测试断言，不改 `power` / `actions` 行为、不改 Siri 项目。
- **定位纠正**：Siri 不是“完全本地、只会几个固定技能”的助手，也不是“DSH 只能聊天”的问答框。它是 DSH 的语音桌面入口：本地唤醒 + 可扩展的常用指令快速通道；未命中的请求交给 DSH，而 DSH 在 2.1 中运行于 **Siri 桌面智能体预设**，能按用户请求调用工具真正操作电脑。DOCK 工具卡、详情与设置说明同步为这一口径，不再沿用 2.0 的“开放问题交给 DSH 回答、本机指令只由技能处理”旧描述。
- **2.1 修复的根因（Siri 项目侧）**：
  1. **唤醒提示音被麦克风自拾取**：现场日志与真实会话原文确认，2.0 的唤醒提示音尚未播完就开麦，提示音被本机麦克风拾取并转写为“日本。”混入命令；主动聆听的起始门限偏高、句尾静音等待过长，用户说完后迟迟不提交，体感“不灵敏”。2.1 的修复是把唤醒轻铃缩短到约 0.49 秒并降低音量，只喊名字时等提示音结束并留出约 200ms 耳保护间隔后才开麦（不是音频回声消除）；同时降低主动聆听与唤醒门限、缩短尾部静音等待，让正常音量/轻声与正常停顿的中文更快落定；**语音侧最终结果见下方验收记录（已回填）**。
  2. **灵珠可见但心语幕收拢时不进入聆听**：2.0 中灵珠仍在屏幕上（心语幕已收拢）时，语音唤醒只把面板重新展开，却没通知渲染层开始聆听；2.1 改为只要来源是语音唤醒，即使灵珠可见也发送 `wake` 事件，展开后自动聆听。若恰逢启动入场动画（约数秒），唤醒会暂存，动画落地后 10 秒内补送，不再丢掉刚开口的那一句。
  3. **DSH 只能聊天**：2.0 的 Siri 大脑使用纯 chat 预置，没有电脑操作工具，用户想“打开电脑上的程序”时只能说不会或给出步骤。2.1 改为 `sdk-preset` + `patches/siri-agent.patch.yml` 的 `siri` 桌面智能体预设，挂载 `pwsh`、文件读写 / 搜索、`web_search` / `web_fetch` 等工具，以 `DSH_PERMISSION_MODE=danger-full-access` 运行；Siri 人格提示要求先调用工具真正去做再口语汇报，语音转写里夹带多余字词或同音错字也要按上下文理解意图。语音 / 技能异常容错同步加强，不因一次识别或技能失败卡死整个链路。
- **能力边界与安全口径**（务必按此理解，不夸大）：
  - **本地**：唤醒词检测、VAD / 语音识别（SenseVoice）、提示音隔离、TTS 外放、空闲自动隐藏，以及 identity / time / app / web / system 等可扩展本地技能在本机完成；常见应用打开 / 关闭（本地关闭仅白名单四应用）、查时间、打开网站、锁屏可本地即答。不是“所有事都不出本机”：复杂问题、工具调用与联网查资料依赖 DSH 及其使用的模型 / 工具；Edge TTS 可能联网并回退本机语音。
  - **未命中交给 DSH**：本地快速通道只覆盖常见指令，未命中（包括没登记的应用、更复杂的电脑操作）由 DSH 桌面智能体处理，回答与工具结果再经 Siri 朗读。DOCK 不缓存、不展示 DSH 的模型、语音或技能内部状态。
  - **全权限工具**：DSH 桌面智能体拥有与 DSH 本机会话同等的 `danger-full-access` 权限（PowerShell、文件、联网工具），能在用户请求下真正操作电脑。安全约束来自 Siri 人格提示与 DSH 会话规则（只做用户要求的事、不做无关命令或文件改动、删除 / 格式化 / 关机 / 重启除非用户明确具体要求否则先确认、不向用户念命令 / 路径 / 内部细节），**不是只读沙箱，也没有“危险操作白名单”可神化**；提示词约束不等于系统级封闭保证。能唤醒 Siri 的声音都可能触发请求，请在可信环境下使用并谨慎对待敏感指令；不使用时可用 Siri 托盘 / 设置关闭语音唤醒，或用 DOCK 总开关停用整个 Siri。
- **DOCK 侧不变项**：本轮 DOCK 只同步展示文案、文档与受文案影响的测试断言；`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、服务卡 / 进程识别 / 设置只读说明的**行为与 2.0 完全一致**。DOCK 自身版本仍为 `2.0.0`（`config.VERSION` 未改）；Siri 应用版本由 Siri 项目打包决定（见其 README / 验收）。

### Siri 2.2 更新（2026-12-27 晚）

- **版本口径**：Siri 应用版本将升为 **2.2.0**；DOCK 展示同步仍不改 DOCK 自身版本（`src/config.mjs` 的 `VERSION` 保持 **2.0.0**），不改 `power` / `actions` 行为，不改 Siri 项目文件。Siri 2.1 的定位、根因与最终验收记录继续保留在下方。
- **用户反馈与方案**：2.1 的动画仍然偏快，尤其是从开始菜单飞到右上角的入场；用户也询问动画速率能否设置。2.2 新增**四档动画速率**，界面与托盘都可选并持久化：

| 档位 | 倍率 | 说明 |
| --- | ---: | --- |
| 标准 | 1.0× | 即 2.1 原速 |
| 舒缓 | 1.4× | 比标准更从容 |
| 很慢 | 1.9× | **默认** |
| 极慢 | 2.8× | 最慢节奏 |

- **默认“很慢 1.9×”档的参考时长**：开始菜单 → 右上角飞行约 **7.26s**（6.46s 飞行 + 0.80s 延迟；2.1 原速约 3.8s = 3.4s 飞行 + 0.42s 延迟）；灵珠诞生约 **8s**；心语幕展开约 **1.94s**、收拢约 **1.10s**；墨入与灵珠呼吸 / 自转同步慢放。**极慢 2.8×** 档飞行约 **10.7s**；**标准 1.0×** 即 2.1 原速。以上为方案参考值，最终实测数据由 lead 验收后回填（见验收记录）。
- **不缩放的部分**：只有动画时长随档位缩放；自动隐藏等待（12s / 45s）、语音唤醒、STT、提示音等非动画时长不变，不会因为选更慢档位而延长这些等待或降低唤醒 / 识别响应。
- **如何设置**：打开 Siri 自己**面板底部的「动画速率」选择控件**，或在 **Siri 托盘右键菜单** 里选择四档之一；选中后立即生效，并持久化写入 `%APPDATA%\Siri\state.json` 的 `motionPreset` 字段，重启 Siri 后保持。DOCK 的设置抽屉仍是只读的运行 / 登录自启说明，不代理、不保存该选项（`tool.saveSettings` 不接收 `siri`）；DOCK 也不读取 `motionPreset`。
- **DOCK 侧不变项**：`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、服务卡 / 进程识别 / 总开关语义都与 2.0 / 2.1 一致。本轮仅同步工具卡与 README 的 2.2 展示口径。

### Siri 2.3 更新（2026-12-28）

- **版本口径**：Siri 2.3 初版为 **2.3.0**（后续 2.3.1 用户声音校准见下）；DOCK 仍为 **2.0.0**（`src/config.mjs` 的 `VERSION` 未改）。本轮 DOCK 只同步展示文案与 README，不改 `power` / `actions` / 进程识别 / 计划任务；DOCK 只负责启动 / 唤出、运行状态与 `DSH-Siri` 登录自启，**不碰 KWS 引擎、模型、阈值或识别逻辑**。
- **痛点与方案**：2.2 及以前，唤醒是“本地 VAD + SenseVoice ASR 先转写成文字，再做 `matchWakeWord` 近音匹配”；空闲唤醒也要先跑 240MB 的 ASR，较慢，且可能把声音转成 `The.`、`.` 之类再匹配失败。2.3 的**默认唤醒**改为专用本地声学关键词检测（KWS）：`sherpa-onnx-node` 的 `KeywordSpotter`，模型 `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`（chunk-8 int8，encoder 约 4.6MB + decoder / joiner，共约 **5.5MB**，Apache-2.0，随 Siri 离线打包在 `models/kws/`）。它直接对麦克风 16k PCM 声学帧做流式模式匹配，不先转成文字；空闲唤醒不再跑 SenseVoice。
- **关键词与阈值**：`models/kws/keywords.txt` 共 **18** 个发音变体：`siri` 5 种英文 CMU 音素（`S IH1 R IY0`、`S IY1 R IY0`、`S EH1 R IY0`、`S IH1 R IY1`、`S ER1 R IY0`）、`hi siri` 2 种、`hey siri` 2 种；中文近音 `xili` 4、`sirui` 2、`sili` 2、`xirui` 1（按声母 + 带调韵母音素）。默认 `keywordsThreshold 0.15`（2.3.1 起；初版 0.20）、`keywordsScore 2.0`、`maxActivePaths 4`、单线程 CPU。
- **已实测（仅固定样本）**：`node --test tests\kws\kws-worker.test.mjs` → **7/7 通过**（约 8.5s）：7/7 正例（SAPI 男声 “Siri.”、英文 “Hi Siri…”、中文 “西礼…” 等）全部命中对应 label；16 个负例（静音、旧 “日本” 夹具、普通中英语音、上游模型自带 9 段测试语音）**在这些固定样本上 0 误触**；128ms 分块喂入 RTF≈0.07；worker 冷加载≈2.2s。研究期在 0.10–0.20 扫描时正例 7/7、负例 0 误触；0.25 会漏。**这些只代表固定夹具，不代表对所有口音、噪声、远场“百分之百准确”或“永不误触”。**
- **独立进程与回退**：KWS 在独立 Node 子进程 `siri\src\voice\kws-worker.mjs` 中加载（本机 `sherpa-onnx-node` 在同一进程同时创建 `OfflineRecognizer` 与 `KeywordSpotter` 会原生崩溃 `0xC0000409`；分开后空闲只有 KWS 小模型）。`siri\src\main\services\kws.service.cjs` 管理子进程就绪 / 超时 / 退出，主进程 `info()` 新增 `kws / kwsModel / kwsState`，日志新增 `%APPDATA%\Siri\logs\kws.log`。**KWS 启动或加载失败会自动回退旧的 ASR 转写 + 文本匹配唤醒**（渲染层 `window.__siriForceLegacyWake=true` 可强制回退测试）；回退路径仍支持一口气说“Siri，打开记事本”。
- **新交互**：标准流程是 **“说 Siri → 听到轻音 → 说命令”**。KWS 只负责唤醒，不再保证“Siri 和命令一口气说完”；检测到 label 后展开心语幕 → 短轻音 → 等铃响 + 约 200ms 耳保护 → 才开始采集命令并交本地 SenseVoice → 本地快速通道 / DSH。唤醒后的命令识别、本地快速通道、DSH 桌面智能体、技能、提示音隔离、四档动画速率等都不变。
- **如何看唤醒诊断（DOCK 不显示 KWS 状态）**：看 `%APPDATA%\Siri\logs\kws.log`（应出现 `KWS ready`，含 engine / model / threshold / keywords / loadMs；以及启动、进程退出、超时和错误）；再看 `main.log` 的 `wake detected` / `wake queued during launch`、`stt.log` 的命令识别、`renderer.log` 的页面错误。Siri 运行信息 `info().kws / kwsModel / kwsState` 可确认 KWS 是否 ready；若 KWS 加载失败 / 崩溃，日志会有 `KWS` 相关错误并自动回退旧 ASR 唤醒。模型文件在 `siri\models\kws\`（`encoder.onnx`、`decoder.onnx`、`joiner.onnx`、`tokens.txt`、`keywords.txt`），可用环境变量 `SIRI_KWS_DIR` 等覆盖（详见 Siri README / ARCHITECTURE）。DOCK 只读取 `Siri.exe` / `electron.exe` 进程与 `DSH-Siri` 任务，不读取 `kws.log`、`kwsState` 或模型。
- **DOCK 侧不变项**：`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、服务卡 / 进程识别 / 总开关语义都与 2.0–2.2 一致。本轮仅同步工具卡与 README 的 2.3 展示口径。

### Siri 2.3.1 更新（2026-12-28 凌晨，按用户真实声音校准）

- **起因**：用户反馈“我现在喊 Siri，它不响”，并主动读了 5 遍「Siri」给 Siri 校准。实际用与 Siri 相同的 Electron `getUserMedia` 通路（`Default - Remote Audio`，16 kHz、单声道、回声消除/降噪/自动增益）录了 37.4 秒：5 次「Siri」+ 每次后接「今天天气怎么样？」。
- **阈值校准**：用当时生产相同的 18 个关键词、128 ms 分块把整段录音连续喂入 KWS：旧阈值 **0.20 命中 3/5**（第 1 次以“西瑞”xīruì 命中，第 2、4 次英文命中；第 3、5 次漏），新阈值 **0.15 命中 4/5**（前 4 次，约在每次「Siri」说完后 0.1–0.36 秒；第 5 次 ASR 听成 `Sly.`，仍漏）。16 个固定负例 + 同一段录音的 6 段非唤醒声音（5 句「今天天气怎么样？」和开头环境声）在 0.15 下 **0 误唤醒**。18 个关键词、score 2.0、maxActivePaths 4、单线程 CPU 均未改；新增前缀 / 短词等实验在连续流里不如原 18 词（3/5），故未采用。这是单人单段录音的结果，不是普遍准确率承诺。
- **思考中可再叫醒（barge-in）**：日志显示 01:52 那次 KWS 被误转写的“不想。”打断后，DSH 花了 **73 秒**才回答；这期间以及之后朗读/墨入时唤醒都被暂停，所以再喊 Siri 无响应。2.3.1 起，大脑 `warming / thinking`（思考气泡显示中）时 KWS 仍持续 listening/feeding；此时裸唤醒会立即展开并**取消上一问**，重新进入聆听。真正**朗读或展示答案（speaking / revealing）时仍暂停唤醒**，防止听见自己的声音；录音/转写/等待唤醒命令时照旧暂停。`tests/wake/kws-bargein-e2e.mjs` 实测：思考中 `wakeFeedCount` 1.1 秒 +9，裸唤醒打断后原 DSH 问题无回答；TTS 朗读时 `wakeFeedCount` 冻结 51→51，结束后恢复。
- **版本与打包**：Siri 版本 **2.3.1**（`Siri.exe` 为 2.3.1，378.1 MB）；DOCK `VERSION` 仍 **2.0.0**，DOCK 不碰 KWS 引擎、模型或阈值，只负责展示文案、启停/唤出、状态与服务。`power.set` / `siri.launch` / 计划任务语义不变。
- **另一个“没声音”的原因**：同一时间的日志与本机音频设备显示声音输出到「Remote Audio」（远程桌面音频）。若远程桌面客户端没有打开声音回放，轻铃和朗读都听不到；这与唤醒命中率是两件事。DOCK 不更改系统音频默认设备。
- 证据与测量：`siri/docs/proofs/kws-user-voice-calibration.json`（不归档原始人声）、`kws-bargein-results.json`、`e2e-wake-results.json`、`kws-state-results.json`、`e2e-packaged-kws-results.json`；详细阈值/重测见 `siri/README.md` 的 2.3.1 节。

### Siri 2.4 更新（2026-12-28）

- **版本口径**：Siri 应用版本升为 **2.4.0**；DOCK 仍为 **2.0.0**（`src/config.mjs` 的 `VERSION` 未改）。本轮只改 DOCK 的 catalog 文案与 README；`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、进程识别与总开关语义均不变。**DOCK 只负责启动 / 唤出、运行状态、登录自启与文档，不碰 Siri 的校准、朗读引擎、音色或设置文件。**
- **为什么加设置中心**：2.4 把原来需要手改 / 写死的项放进 Siri 自己的设置中心（目前两个分区，后续可按分区继续扩展）：
  1. **语音唤醒 · 自动校准**：2.3.1 已按用户真实「Siri」录音把默认阈值调到 **0.15 / 18 个关键词**；但每个人的口音、麦克风和房间都不同。2.4 可在 Siri 里重新读 Siri，让本机用你的声音自动评估、按奖励选优并保存个人 profile，不必再找开发手调。
  2. **朗读驱动设置**：今天 04:44 的日志里，Edge TTS 失败后自动回退到本机 `Microsoft Huihui Desktop`，声音很机械，用户反馈“这个声音太拉了”。2.4 可以选其他自然神经音色，或选「仅在线神经」避免悄悄降级成慧慧；也可强制只用离线本机语音。
- **如何打开**：Siri 心语幕底部工具栏新增齿轮 **「Siri 设置」** 按钮；Siri 托盘右键菜单新增 **「Siri 设置…」**。在 Siri 面板内打开设置层（520×700 内滚动），`Esc` 关闭设置**不收起面板**，有焦点管理；不打断现有对话与自动隐藏。打开设置或校准期间自动暂停 KWS，避免抢麦 / 自触发；关闭设置 / 校准结束后 KWS 自动以新 profile 恢复监听（E2E 实测 8ms）。DOCK 的只读设置抽屉不提供也不代理这些选项。
- **语音唤醒 · 自动校准（本机自动试听评估，不是神经网络强化学习，也不是声纹识别）**：
  - 设置页显示当前引擎 `sherpa-onnx-kws`、阈值、关键词数、最近校准时间、第几轮、命中 x/y、误唤醒、评价分、平均延迟；主按钮「重新读 Siri」（未校准时「开始校准」）。
  - 向导：① 自然读 5 遍「Siri」（每遍停约 1 秒，录音约 12–15 秒 / 可提前点「读完了」）；② 读两句普通句子（如「今天天气怎么样？」「打开记事本」）；③ 本机逐组评估（UI 明示约 20–40 秒；实测快速路径约 23s、最慢约 40s）→ 自动选最佳阈值 / 发音变体并保存。完成示例：「校准完成：命中 5/5，误唤醒 0；已应用阈值 0.15（第 1 轮）」；可选「完成」或「再读一次」（下一轮 rounds +1）。
  - 后端按奖励自动搜索候选：命中 +2、误唤醒 −4、额外命中 −1；只选 0 误唤醒；候选含 18 个原发音 × 阈值 `0.10 / 0.12 / 0.15 / 0.18 / 0.20`，必要时附加 `sir` 前缀的 19 发音变体。低于 50% 命中或全程误唤醒会拒绝并保留旧设置；默认阈值仍 0.15 / 18 个关键词。
  - 隐私：**原始人声录音不上传、不保存**，只在本机内存中处理；校准后只把阈值 / 统计 / profile 写入 `%APPDATA%\Siri\state.json` 的 `kwsProfile` / `kwsProfileHistory`。
- **朗读驱动设置**：
  - 引擎三档：**自动**（在线神经音色优先，失败回退本机语音）、**仅在线神经**（只用 Edge 神经音色，失败不朗读，不再自动降级成机械声）、**本机语音**（离线 Windows SAPI）。
  - 在线音色：14 个已核实的 Edge 中文神经音色（晓晓、晓伊、云健、云希、云扬、云夏、晓北[东北]、晓妮[陕西]、曉臻 / 曉雨 / 雲哲[台湾]、曉曼 / 曉佳 / 雲龍[粤语]）；本机语音枚举到 `Huihui`（中文女声）/ `Zira`（英女）/ `David`（英男）。
  - 参数：语速 `0.70–1.30×`；音调 `−20..+20Hz`（仅 Edge，本机语音禁用并注明）；朗读音量 `0.5–1.5×`（WebAudio 增益，普通朗读与试听共用）。「试听」使用当前草稿（不保存、不受「自动朗读」开关影响），「保存设置」持久化 `state.json.tts` 并立即用于后续朗读；支持「恢复默认」、未保存标记 / 提示、保存中 / 试听中 / 校准中防重复提交，关闭时停止试听并恢复 KWS。默认值：`auto / zh-CN-XiaoxiaoNeural / Microsoft Huihui Desktop / rate 0.93 / pitchHz 0 / volume 1.0`。
  - 实测：云希在线合成 2.9s 成功；本机慧慧离线合成成功。
  - DOCK 不读、不写 `kwsProfile` / `kwsProfileHistory` / `tts`，也不提供语音或音色设置；这些都在 Siri 自己的设置中心操作。

### Siri 2.5 更新（2026-12-28）

- **版本口径**：Siri 应用版本升为 **2.5.0**；DOCK 仍为 **2.0.0**（`src/config.mjs` 的 `VERSION` 未改）。本轮只改 DOCK 的 catalog 文案与 README；`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、进程识别与总开关语义不变。**DOCK 只展示说明，不参与 Siri 的唤醒学习、短语匹配 / 执行、朗读或动效计算，也不读取 / 写入 Siri 的 state 设置。**
- **用户纠偏**：2.4 的唤醒校准是按固定脚本读 5 遍后挑固定阈值 / 发音变体，没有真正学用户的嗓音与不同情境，被用户称为“按系统的方式训练用户”。2.5 改成 **「让 Siri 学我的叫法」**：由用户在不同情况下自然叫 Siri，让本机学**你怎么叫**。另外新增固定短语动作（「退下」会真正隐藏 Siri 且可自定义），并修复光珠旋转起步突兀、让四档动画速率同时作用于自转。
- **1）个性化唤醒学习（本机声学模板学习，不是神经网络再训练，也不是声纹识别）**：
  - 设置页唤醒分区主流程为 **「让 Siri 学我的叫法」**：9 张情景卡——**平常叫一声 / 小声叫 / 隔远一点 / 着急时叫 / 慢一点叫 / 刚睡醒叫 / 提高音调 / 有背景声时叫 / 走动着叫**。每种情况自然叫一声「Siri」，可反复补录、跨多次慢慢收集，不再要求固定读 5 遍或一次录完。可选录反例（随便一句普通话或让别人 / 别的设备说一声 Siri）；可「清空已学的声音」。
  - **激活条件与算法**：至少 **3 个正例且覆盖 2 种情况**后激活个性化判别。本机对每句提取 **13 维 MFCC**（逐句均值方差归一化），落盘约 **1–5KB / 句的声学特征序列**（不是原音频）；用**子序列 DTW** 与你自己的模板比对。通用 `sherpa-onnx` KWS 作第一级候选；激活后候选阈值自动从保存值（默认 **0.15**）降到 **0.10** 多抓轻声 / 模糊候选，再由个人相似度门限决定是否真正唤醒（实测合成样本门限 **0.632**，别的 TTS 声音约 0.53 被拒、你的三种叫法被接受，个人门控仅约 **2–12ms**）。**默认未学时仍是 0.15 / 18 发音**。
  - **「日常叫醒时继续学」默认打开**：学成后，只有唤醒后约 **30 秒内确实接着发出请求**，才把那次候选的声学特征记为 `daily` 样本；误唤醒后无人继续不会入库。最多 **24 条正例 / 12 条反例**，满时先淘汰最旧的 `daily`。设置里可关闭、可清空。仅存本机 `state.json` 的 `kwsProfile.personal`；**原始 PCM 只在内存用完即丢、不写盘、不上传**；DOCK 不读取、不修改这些字段。
  - **兼容与边界**：旧固定 5 遍校准 UI 撤下；旧阈值 / 统计字段与后端 `kwsCalibrate` 兼容保留；2.5 的学习不清除旧阈值 / TTS / 短语。效果取决于用户补录的情境数量与本人真实声音，**不能保证对每个人都更准**；不是神经网络再训练、不是声纹识别，也不是“100% 准确”。
- **2）固定短语动作与自定义（「退下」真的退下）**：
  - 设置新增第三分区 **「短语动作」**：三个内置安全动作——**退下 · 隐藏助手**、**打开 Siri 设置**、**开始新对话**；每个动作可删 / 加自己的短语、恢复默认。**固定整句匹配**（忽略大小写 / 空格 / 标点，可带 吧 / 啦 / 呀 / 啊 / 嘛 / 哦 / 呗 等语气尾词；不是模糊子串）；每条 1–24 字、每动作最多 24 条、合计最多 60 条；中文校验（空、纯标点、过长、超量、重复、跨动作冲突）。默认 `hide` 24 条（退下、你先退下、你退下、先退下、退到一边、你可以退下了、你可以走了、你走吧、先这样、没事了、没有事了、你先休息吧、去休息吧、休息吧、下去吧、下吧、再见、拜拜、byebye、bye、先休息、退下了、拜拜了、再见了）；`openSettings` 4 条；`newConversation` 5 条。默认 `hide` 已满 24 条，想加自己的可先删一条或恢复默认。
  - **「退下」完整链路**：说出默认 / 自定义 hide 短语 → 主进程在其它本地技能与 DSH 之前精确命中 → 专属答复「好的，我先退下。」→ 等应答语音真正说完（无语音时文字停留片刻）→ **强制隐藏整个 Siri（面板 + 光珠窗口；即使自动隐藏关闭、面板展开或设置开着也能隐藏；不复用会被拦截的自动隐藏路径）** → 之后喊 Siri、托盘「Siri 设置…」或渡口 DOCK 唤出可恢复。用户明确要“应一声再消失”；自定义 hide 短语同样生效，且优先于普通本地技能 / DSH。
  - 「打开设置」→ 应答并打开 Siri 设置层；「新对话」→ main 重置 DSH 会话 / 取消在途，界面清空可见会话并应答「好，我们重新开始。」。本版只绑定这三个助手安全动作，**不开放任意命令 / 脚本绑定**。
  - 短语配置仅写 `state.json` 的 `phraseSettings`；DOCK 不参与短语匹配 / 执行，只展示工具说明，不读不写该字段。
- **3）光珠旋转：起步平滑 + 动画速率覆盖自转**：
  - 修复旧 `orb.js` 用“绝对运行时间 × 当前可变转速系数”算旋转角导致状态切换时角速度被额外踢一脚、运行越久越夸张的问题；现在**轨道 / 星尘 / 花瓣 / 声纹丝 / 射线全部逐帧累计相位**，角速度平滑缓入缓出。
  - 四档动画速率（**标准 1.0× / 舒缓 1.4× / 很慢 1.9× 默认 / 极慢 2.8×**）同时缩放自转稳态速度与加减速过程，切换预设不跳相位；`prefers-reduced-motion` 仍为短降级。预览动效测试新增连续帧断言（t≈10s 与 t≈1000s 响应一致、无尖峰、倍率越大转速和加速度越小）；预计 **68 项预览动效断言**（最终以 lead 回填为准）。

### Siri 2.6 更新（2026-12-29）

- **版本口径**：Siri 应用版本升为 **2.6.0**；DOCK 仍为 **2.0.0**（`src/config.mjs` 的 `VERSION` 未改）。本轮只改 DOCK catalog 与 README；`siri.launch`、`power.set {target:"siri"}`、`DSH-Siri` 登录自启、`install.ps1`、进程识别与计划任务语义不变。**DOCK 只展示说明，不参与录音 / 历史 / 唤醒修复 / 个人门控 / 短语等，也不读取 / 写入 Siri 的 state 或语音历史。**
- **用户真实反馈**：23:44–23:45 用户在设置里真的录了 8 条情景样本；23:51–23:55 连续 4 次语音指令在会话历史里都变成 `The.` / `The。`，DSH 被误导去排查音频设备；15:56 手动开麦能正确识别整句，确认不是硬件问题。用户还要求“从我开始喊 Siri 开始的话要有录音 / 历史记录，供下次迭代使用”，并问项目大小与其他机台部署方法。
- **1）The. 根因与修复**：
  - **根因链**：23:40:53 KWS 因「麦克风连接中断了。」降级旧 ASR；旧 `wake-kws.js` 的 `setSuppressed(true)` 不释放 KWS 麦克风；用户打开设置 / 用 MicRecorder 录音导致 Remote Audio 第二路 `getUserMedia` 使 KWS track ended，即使 suppressed 也被当致命错误 → fallback；旧 `fallbackFromAcousticWake` 没有恢复路径，剩余时间都在 legacy ASR；legacy 也不释放麦克风、与 VoiceIO 指令采集同时持麦；短 / 噪声 / 残响音频被 SenseVoice 幻觉为 `The.` 并提交给 DSH（4 次 user 消息全是 The.）。
  - **2.6 修复**：KWS 与 legacy 在 suppressed 时都真正释放麦克风 / 采集图，不再与设置录音或指令采集抢麦；suppressed 时 track ended 不算致命错误；临时麦克风错误先 legacy 兜底，再按 **2s→5s→15s** 自动重试 KWS（稳定 8s 后重置预算）；模型缺失等永久错误保持 legacy，不盲目重试。
  - **噪声幻觉防护**：新增 `isLikelyNoiseTranscript`：`The.` / `The。` / `the` 及 `a / an / uh / um / hmm / mm / you` 等单字，或 VAD 无语音但 fallback 解码的 **≤4 字符非中文碎片**，一律不提交 DSH，只提示没听清请再说；正常短命令不受影响。旧会话里的 4 条 `The.` 不会自动改写，可新对话。
- **2）个人门限质量修复（保留 8 条样本，但先停用坏门控）**：用户真实 8 样本 `intraMin` **0.512**、median **.534**（LOO 最高仅 .512–.545），旧算法把门限夹到 .56 > intraMin，会拒绝用户自己。2.6 新增 `MIN_INTRA_FOR_ACTIVE=0.60`：样本量够但 intraMin<.60 时 `quality='inconsistent'`、`active=false`、`gateThreshold=null`，保留样本但不用坏门控，继续通用 KWS（**.15 / 18**）；旧 2.5 坏 active 状态启动时自动纠正；设置显示“样本差异较大，建议清空重录”。**2.6 上线后会保留用户 8 条特征样本但自动停用个人门控，直到用户重录到一致。**
- **3）本机语音历史（默认开启，只在本机）**：
  - 位置 `%APPDATA%\Siri\voice-history`：`interactions\<UTCid>\{wake.wav?, command.wav, meta.json}` 与 `learning\<id>\{clip.wav, meta.json}`。WAV 为 **16k mono PCM16**。`wake.wav` 为 KWS 内存 3 秒环形缓冲末尾 **≤2.4 秒**（含唤醒词；legacy 用自己唤醒段）；`command.wav` 是 VoiceIO 指令；`meta.json` 含时间、mode（`kws / legacy / manual`）、transcript、answer / answerAt、STT 诊断、时长 / 字节。情景学习 / 反例除原有声学特征外，现在也把原始 PCM 存 `clip.wav` + meta。
  - **只保存“成功唤醒后的交互”与“学习 / 反例录音”，不是 24 小时录环境**；没叫醒的尝试 / 误唤醒没说话不入库；未通过噪声防护的指令若已触发 STT 也会保存 `command.wav` + The. 文本方便排查。默认最多 **200 次交互 + 100 条学习录音**，超出删最旧。
  - **设置新增「语音历史」分区**：默认开、可关闭（关闭后不存新录音，已有保留）、计数「n 次交互 · m 条学习 · x MB」、「打开历史文件夹」（托盘也有同名菜单）、「清空历史」（二段确认，只删 `voice-history`，不动声学特征 / TTS / 短语）。新 IPC：`getSettings.voiceHistory`、`setVoiceHistoryEnabled`、`clearVoiceHistory`、`openVoiceHistoryFolder`。
  - **隐私**：原始录音仅在本机，不上传、不进 Git、不进 DOCK、不打包；DOCK 只展示说明，**不读不写 `voice-history` / `kwsProfile` / `tts` / `phraseSettings`**。旧 2.5 及以前没有保存原始指令录音（只有声学特征、DSH 文字会话和旧 `.tmp\mic-calibrate\user-siri.wav` 研究录音），**过去 4 次 The. 的原音无法追回**；2.6 起才保存。
- **4）大小与部署（供“其他机台怎么部署”）**：`dist\Siri-win32-x64` 约 **378.5MB**（Siri 自身 app 约 10.7MB，其余 Electron）；公开仓库约 **93MB**；开发 `node_modules` 约 **415MB**，不随包；其他机台需要**整个 `dist` 目录** + **Node.js 24** + **DSH**（含 `sherpa-onnx-node` 与登录态）+ 约 **230MB SenseVoice 模型缓存**；详见 `siri\docs\DEPLOYMENT.md`。**DOCK 可选，不随 Siri 包分发。**

### 入口与操作

- **DOCK「全部工具 → 桌面」第 10 件工具卡「Siri」**：工具 id `siri`、英文名 `SIRI`，catalog 置末尾以保留原有 9 件工具顺序；icon `siri`（轨道星点图标，随迁移改名），tone `indigo`，分类 `desktop`。搜索「Siri / 语音唤醒 / 自动隐藏 / 可扩展技能 / 桌面语音助手」或命令面板也能找到。
- 工具卡右下主按钮：未运行时「启动 Siri」，运行中「唤出 Siri」；每次都调用 `siri.launch`。
- 工具详情抽屉展示运行态、登录自启状态与启动 / 唤出主按钮。右上角齿轮的设置抽屉只读显示运行态、自启是否已注册 / 启用以及注册提示，没有额外可保存选项（`tool.saveSettings` 不接收 `siri`）。
- 工具卡左下总开关与服务状态页第 10 张卡「Siri」的开关：`power.set {target:"siri", on}`。
- 「定时服务 → 核心工具与入口」中的 `DSH-Siri`（`control:'tool'`、`toolId:'siri'`）不能在该页直接启停，由 Siri 总开关负责。

### 文件与状态口径

| 项 | 路径 / 口径 |
| --- | --- |
| Siri 项目 | `D:\zjc20\Documents\computer\siri`（可用环境变量 `DOCK_SIRI_DIR` 覆盖） |
| 打包版（优先） | `siri\dist\Siri-win32-x64\Siri.exe` |
| 开发回退 | `siri\node_modules\electron\dist\electron.exe`，参数为 `D:\zjc20\Documents\computer\siri`，cwd 同上 |
| Siri 自身日志 / 状态 | `%APPDATA%\Siri\logs\main.log`（另有 `brain.log`、`stt.log`、`kws.log`、`renderer.log`、`skills.log`）、`%APPDATA%\Siri\state.json`（由 Siri 主进程管理，DOCK 不读取、不修改） |
| Siri KWS 声学唤醒资产（2.3 / 2.3.1 / 2.4 / 2.5 / 2.6） | 模型与关键词表：`siri\models\kws\`（`encoder.onnx`、`decoder.onnx`、`joiner.onnx`、`tokens.txt`、`keywords.txt`，约 5.5MB，Apache-2.0，随 Siri 离线打包）；独立 worker `siri\src\voice\kws-worker.mjs`，服务 `siri\src\main\services\kws.service.cjs`；默认 `sherpa-onnx KeywordSpotter`、默认阈值 **0.15**（2.3.1 按用户真实声音校准；2.4 起可按 `kwsProfile` / 2.5 `kwsProfile.personal` 影响；2.6 intraMin<0.60 时自动停用坏门控并继续通用 KWS .15/18）、18 个发音变体、单线程 CPU；2.4 提供本机自动校准（按奖励试听评估，不是神经网络 RL）；2.5 起结合 `wake-personal.cjs` 做两级判别（KWS 候选；激活个人学习后候选阈值可到 0.10，再由 13 维 MFCC + 子序列 DTW 个人相似度门控）；2.6 修复 suppressed 时真正释放麦克风 / track ended 不算致命错误、临时麦克风错误回退旧 ASR 后 2s→5s→15s 重试 KWS、永久错误保持旧 ASR，并加 The. 等噪声幻觉防护；KWS 启动 / 加载失败自动回退旧 SenseVoice ASR + 文本近音匹配。DOCK 不读取、不调用这些文件。 |
| Siri 2.4 设置中心（Siri 项目内） | 后端 `siri\src\main\core\settings.cjs`、`siri\src\voice\list-sapi-voices.ps1`、`siri\src\voice\kws-worker.mjs`（校准）；Renderer `siri\src\renderer\services\settings-ui.js`、`siri\src\renderer\services\mic-recorder.js`；测试 `siri\tests\settings\`、`siri\tests\e2e\settings.mjs`。校准原始人声仅在本机内存处理、不上传不保存；设置持久化在 `%APPDATA%\Siri\state.json` 的 `kwsProfile` / `kwsProfileHistory` / `tts`。DOCK 不读取、不写入、不代理这些设置。 |
| Siri 2.5 个性化唤醒 / 短语动作 / 平滑自转（Siri 项目内） | 个性化：`siri\src\voice\wake-personal.cjs`（13 维 MFCC + 子序列 DTW）、`siri\src\voice\kws-worker.mjs`（KWS 候选 + 个人门控）；短语：`siri\src\main\automation\phrases.cjs`，设置扩展 `siri\src\main\core\settings.cjs` / `siri\src\renderer\services\settings-ui.js`；自转：`siri\src\renderer\orb.js`；测试 `siri\tests\settings\wake-personal.test.mjs`、`siri\tests\phrases\`。声学特征与短语配置存 `state.json` 的 `kwsProfile.personal` / `phraseSettings`（旧 `kwsCalibrate` / 阈值 / 统计字段兼容保留）；原始唤醒 / 指令 / 学习录音从 2.6 起由本机「语音历史」保存（见下）。DOCK 不读取、不写入、不参与学习 / 匹配 / 执行。 |
| Siri 2.6 本机语音历史 / 唤醒恢复 / 部署（Siri 项目内） | 历史存储：`siri\src\main\core\voice-history.cjs`（`%APPDATA%\Siri\voice-history` 的 interactions wake/command/meta 与 learning clip/meta；默认最多 200 交互 + 100 学习，默认开、可关闭 / 清空 / 打开文件夹；原始录音只在本机、不上传、不进 Git / DOCK / 打包）；唤醒恢复：`siri\src\renderer\services\wake-kws.js`、`siri\src\voice\wake-personal.cjs`（`MIN_INTRA_FOR_ACTIVE=0.60` / inconsistent 质量门槛）、`siri\src\voice\kws-worker.mjs`；部署：`siri\docs\DEPLOYMENT.md`（dist ≈378.5MB、仓库 ≈93MB、node_modules ≈415MB 不随包、其他机台需 dist + Node.js 24 + DSH / sherpa-onnx-node / 登录态 + SenseVoice 缓存约 230MB）；测试 `siri\tests\settings\voice-history.test.mjs`、`siri\tests\e2e\voice-history.mjs`。DOCK 不读取 / 不写入 / 不参与。 |
| 计划任务 | `DSH-Siri`：动作直接执行 `Siri.exe --autostart`，WorkingDirectory 为该 exe 目录，AtLogOn 当前用户 + 8 秒延迟，Limited / Interactive，不经 LaunchHidden；由 `siri\scripts\install.ps1` 注册，**默认注册为 Disabled**，`-EnableTask` 才启用，`-StartNow` 只立即启动。DOCK 不自动注册计划任务。 |
| 进程识别 | `src/siri.mjs` 的 `isSiriProcess()`：仅当进程名为 `Siri.exe`（无命令行时也算）或 `electron.exe` 且命令行（`/`→`\` 规范化、忽略大小写）指向本项目目录及路径边界时才算 Siri。其他 Electron 应用、同前缀兄弟目录、`node.exe` 的大脑 / 语音子进程都不算；关闭开关时绝不按映像名 `electron.exe` 全杀。 |
| 路径辅助 | `resolveSiriLaunch()` 打包版优先（无参数），仅开发回退存在时为 Electron + 项目目录，都不存在返回 `null`；`readSiriAvailability()` 只读报告 `packagedAvailable` / `devAvailable`。 |

`runtime.siri`（`src/runtime.mjs` 从进程快照 + `DSH-Siri` 任务实时计算）字段：

- `running` / `pid` / `pids`：是否存在 / 哪些被匹配的 Siri 进程（含主进程与 Electron 子进程）。
- `variant`：`packaged`（检测到 `Siri.exe`）、`dev`（仅 `electron.exe` 回退）或空。
- `taskRegistered` / `taskEnabled`：`DSH-Siri` 是否已注册 / 已启用；未注册时都为 false。
- `packagedAvailable` / `devAvailable`：两个可执行文件当前是否存在（只读 `fs.existsSync`）。
- **`power.on` = `running`**（是否正在运行），登录自启单独由 `taskEnabled` 展示，两者不混为一谈：
  - 运行中：工具「运行中」（ok）；详情注明登录自启已启用 / 已停用 / 未安装，以及是否为开发回退实例。
  - 未运行但任务已启用：工具「未运行」（warn）；服务卡标为需关注，提示用开关重新启动。
  - 未运行、任务已注册但停用：工具「已关闭」（idle）。
  - 未运行且任务未注册：工具「未启动」（idle），如实提示登录自启未安装，仍可启动；服务卡「未安装自启」。
  - 主机快照不可用：工具 / 服务「状态未知」；工具仍保留启动 / 唤出按钮。
- 服务状态页第 10 张卡「Siri」（kind 桌面语音助手），状态与工具同源；dashboard 的 `toolsTotal` / `servicesTotal` 均为 10。
- Siri 2.x 的唤醒（含 KWS 的 `kws / kwsModel / kwsState` 与 `kws.log`）、隐藏、动效、技能、DSH 桌面智能体状态，以及 2.4 / 2.5 / 2.6 的 `kwsProfile` / `kwsProfileHistory` / `kwsProfile.personal` / `tts` / `phraseSettings` / `voiceHistory` 与本机 `%APPDATA%\Siri\voice-history` 原始录音属于 Siri 主进程自身；DOCK 只以「Siri.exe / electron.exe」进程与 `DSH-Siri` 任务为口径，不读取、不写入、不打包、不参与唤醒学习、语音历史、短语匹配 / 执行、朗读或自转计算。

### 动作与接口

所有动作仍走 `POST /api/actions`：必须已登录会话（无会话 401）+ `X-Dock-CSRF`（缺失或错误 403），由 `performAction` 串行执行并写 `data/audit.jsonl`（成功、失败都写）。未新增独立 HTTP 路由，也未改动登录、Cookie、CSP、静态白名单与 Windows 服务硬保护逻辑。

| 动作 | 请求 | 行为 |
| --- | --- | --- |
| `siri.launch` | `{ "action": "siri.launch" }`（`payload` 可省略） | `src/actions.mjs`：`resolveSiriLaunch()` 选打包版或 Electron 回退，用独立进程、`detached:true`、`windowsHide:true`、`stdio:'ignore'` 启动（不出现控制台窗口）。**已运行时仍会再启动一次**，由 Electron 单实例锁把请求交给主实例，触发重新唤出 / 浮现，而不是打开第二个窗口；首个实例不带 `--autostart`，播放完整入场动效。20 秒内未出现 Siri 进程返回 504；找不到可执行文件返回 409；子进程报错或非零退出返回 502。审计标签：`启动 Siri`、`启动 Siri（开发回退实例）`、`唤出 Siri`。 |
| `power.set` `{target:"siri", on:true}` | 同 `/api/actions` | 读取新快照确认 `DSH-Siri`：已注册则先启用任务并等待快照确认 enabled，随后若未运行则**通过任务计划程序启动 `DSH-Siri`**（与登录自启相同的 Limited / Interactive 身份、`--autostart` 静默待命），等待 Siri 进程出现（最多 25 秒）。任务启动指令失败返回 502，未见进程返回 504；已在运行则直接返回。任务未注册时不自动注册，仍直接启动 Siri（开发回退或打包版，20 秒等待），并在返回消息中写明“本次未能启用登录自启”。 |
| `power.set` `{target:"siri", on:false}` | 同 `/api/actions` | 已注册则先停用 `DSH-Siri` 并等待快照确认；随后只对 `isSiriProcess` 命中的 PID 逐个 `taskkill /PID <pid> /T /F`（进程树），等待快照确认全部消失（最多 15 秒），仍存在返回 502。任务未注册时只退出进程并如实说明。 |
| `tool.saveSettings` | — | Siri 没有可保存选项，设置抽屉只读展示状态与注册方法；`tool.saveSettings` 不接收 `siri`。 |

`power.set` 的布尔校验（非布尔 400）在进入 `setPowerTarget` 前执行；`POWER_TARGETS` 含 `siri`，`POWER_META.siri.offConfirm` 说明关闭会退出 Siri 并停用登录自启。

### 启动、唤出、停止与排障

- **启动**：点工具卡「启动 Siri」或调用 `siri.launch`。优先启动打包版；打包版不存在时才回退到 Electron + Siri 项目目录（开发调试）。
- **唤出**：Siri 运行中时主按钮文案变为「唤出 Siri」，点击仍调用 `siri.launch`（再次启动程序），单实例把它转成重新浮现，不产生第二个实例。Siri 自己的语音唤醒词「Siri」与全局热键由 Siri 主进程处理，不经过 DOCK。
- **停止 / 自启**：用总开关（`power.set`）。开启 = 启用 `DSH-Siri` 并经该任务启动（任务未注册时直接启动并提示无法启用自启）；关闭 = 停用任务 + 只结束 Siri 相关进程树。不要用计划任务的 `Stop` 直接结束 Electron（会留下子进程或漏关）。
- 返回 **409 / 找不到程序**：确认 `siri\dist\Siri-win32-x64\Siri.exe` 已由 `npm run package` 生成，或 `siri\node_modules\electron\dist\electron.exe` 已安装；也可用 `DOCK_SIRI_DIR` 指向其他 Siri 目录。
- **启动超时 504 / 非零退出 502**：看 `%APPDATA%\Siri\logs\main.log`、`brain.log`、`stt.log`、`renderer.log`，或直接双击 `Siri.exe` 排除打包 / 依赖问题。开发回退实例在进程表里显示为 `electron.exe`，命令行包含 `siri` 项目目录。
- **开关开启后提示“登录自启未安装”**：运行 `pwsh -File D:\zjc20\Documents\computer\siri\scripts\install.ps1` 注册（默认停用、不启动）；之后再在 DOCK 打开开关，或注册时加 `-EnableTask`。DOCK 不会自动注册任务。
- **关闭后仍有进程**：在任务管理器确认是 `Siri.exe`，还是命令行包含 `siri` 项目目录的 `electron.exe`。若进程命令行不在该项目目录，DOCK 有意不结束它（防止误杀其他 Electron 应用）；也可从 Siri 托盘菜单退出或重试开关。
- **核对状态**：登录后看 `GET /api/dashboard` 的 `tools[id=siri].power`、`services[id=siri]`、`tasks[name=DSH-Siri]`；或 `Get-ScheduledTask -TaskName DSH-Siri`。快照助手 `$taskNames` 已包含 `DSH-Siri`，`$wanted` 已加入 `Siri.exe`、`electron.exe`。
- **登录自启时机**：当前用户登录 8 秒后以 Limited / Interactive 直接执行 `Siri.exe --autostart`，静默待在屏幕边缘（不播放入场动效）；之后可由语音唤醒词「Siri」、热键或 DOCK 的「唤出 Siri」重新唤出。
- **升级 Siri 后**：可用 `siri\scripts\install.ps1` 重建快捷方式与任务（`-NoShortcuts` / `-NoDesktop` / `-NoTask` 可跳过对应步骤）。DOCK 通过实时进程 / 任务快照即可看到新状态；但 DOCK 自身代码改动需统一重启 DOCK 后才生效（旧的快照助手进程不会热加载新脚本）。
- **旧工具迁移**：原 `lingxi` / 「灵犀」工具、`src/lingxi.mjs`、`lingxi` 图标键与 `DSH-Lingxi` 任务条目已从渡口移除并替换为 `siri` / Siri；旧任务目前仍为 Disabled，由 lead 清理，DOCK 不再读取或展示它。

### 验证结果（Siri 2.0 接入，2026-12-27，DOCK 侧）

- 完整测试 `node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（上一版的 28 项基线全部保留并改为 Siri 断言 + 1 项迁移清理测试）。覆盖：
  - catalog 10 件；`siri` 的 name `Siri` / en `SIRI` / category `desktop` / icon `siri` / tone `indigo`；描述含“语音唤醒说 Siri”“自动隐藏”“可扩展技能”，长描述含 DSH 与 2.0 能力；置末尾。
  - `POWER_TARGETS` 含 `siri`、不含旧工具 id；`getPowerStates` 跟随 `runtime.siri.running`；`SCHEDULED_META['DSH-Siri']` 为 tool / siri / logon；任务总数 28、控制分级 `{self:1, tool:11, service:1, schedule:11, readonly:4}`、core 组 13。
  - `resolveSiriLaunch`：打包版优先（args 为空）、仅 Electron 存在时回退为 `[siriDir]` + cwd `siriDir`、都不存在返回 null；`isSiriProcess`：打包 / 回退 / 大小写 / 正反斜杠、无命令行、其他 Electron、`node.exe`、同前缀兄弟目录都判断正确；`SIRI_TASK === 'DSH-Siri'`。
  - `buildSiriView`：运行中（打包 / 开发回退）、任务启用但未运行（warn）、已关闭、未注册（未启动 + install.ps1 提示）、快照不可用（状态未知）；主按钮始终是 `siri.launch`，已运行时文案为「唤出 Siri」、未运行时为「启动 Siri」。
  - API 端到端（隔离 `DOCK_DATA_DIR` + 临时端口）：`/api/health` version `2.0.0`；dashboard `toolsTotal=10 / servicesTotal=10 / tools=10 / services=10 / tasks=28`；`tasks[DSH-Siri]` 为 control tool / toolId siri；`tools[siri]` 的 icon / 描述 / power / settings / primary 与 `services[siri].power` 正确，旧 id 不再出现；未登录 `siri.launch` → 401；已登录但无 CSRF 的 `siri.launch` 与 `power.set siri` → 403；`power.set siri on:"yes"` → 400。
  - 迁移清理测试：扫描 `server.mjs`、`src/*.mjs`、前端 `app.js` / `icons.js`、`scripts/snapshot-agent.ps1` 不含旧工具标识；旧辅助模块已删除、`src/siri.mjs` 存在、catalog / power / scheduled 不再暴露旧 id，README 第 18 章标题为 Siri 2.0。
- 只读实机探针：直接执行 `scripts\snapshot-agent.ps1` 输出 `ok=True tasks=28`，其中 `DSH-Siri` 本轮实测时 `registered=false / state=Missing`（Siri 2.0 尚未由 lead 安装注册，不虚假显示为运行）；进程表当时无 `Siri.exe` / `electron.exe`。`node --check` 通过所有改动的 `.mjs` 与前端 `app.js` / `icons.js`；PowerShell 解析通过。
- **未在本轮执行（移交 lead 打包、统一重启 DOCK 后做线上验证；本轮未重启生产 DOCK、未启动 Siri、未改 Siri 项目与系统任务）**：真实打包版 `Siri.exe` 的启动与再次唤出；`DSH-Siri` 注册后 `power.set on/off` 的真实任务 / 进程树切换；浏览器里 Siri 卡片与设置抽屉的渲染截图；`/api/health` 返回 `2.0.0` 与生产 dashboard 10 / 10 / 28 的确认；Siri 2.0 的语音唤醒、空闲自动隐藏、动效与技能实测。DOCK 侧测试不依赖真实 Siri 启动即可保持原 9 件工具功能与全部守卫。

### Siri 2.1 验收记录（2026-12-27 晚，lead 已回填最终结果）

**根因与修复**
- [x] **现场根因**：真实会话原文是「日本。打开记事本。」。2.0 的唤醒轻铃约 1.06 秒，但只喊唤醒词后 0.36–0.52 秒就启动主动聆听，提示音被麦克风拾取并被 SenseVoice 转写成「日本。」混入命令；句首杂音使本地技能未命中，而 DSH 当时是纯 chat 预设（只有 web 工具），只能回答不能操作电脑。另：灵珠可见但心语幕收拢时旧代码只展开面板不发聆听事件；起飞期间唤醒被直接忽略；唤醒/聆听 VAD 门限偏高、尾部静音偏长。
- [x] **DSH 桌面智能体预设（实测）**：`siri/patches/siri-agent.patch.yml` 以 `sdk-preset` 注册并默认选择 `siri` 预设；`siri/src/brain.mjs` 只给 Siri 子进程设置 `DSH_PERMISSION_MODE=danger-full-access`。会话事件实测 `permission/preset danger-full-access`、`sandbox/mode danger-full-access`、`approval/policy never`。工具目录实测 13 个：`pwsh`、`read`、`write`、`edit`、`apply_patch`、`read_image`、`glob`、`grep`、`job_list`、`job_output`、`job_kill`、`web_search`、`web_fetch`（无子代理、插件管理、计划任务）。真实 harness：`pwsh "Start-Process calc.exe"` 打开计算器，19.943s（含冷启动）；`pwsh "Start-Process notepad.exe"` 打开 **可见 Notepad 窗口**，24.503s（含冷启动；句柄 68421404，标题 `access-key.txt - Notepad`，之后仅关闭测试启动的进程）。证据：`siri/tests/brain/evidence/agent-tools.json`、`siri/docs/proofs/agent-tools-evidence.json`、`brain-smoke.json`、`brain-controls.json`。
- [x] **界面级 DSH 实操**：`siri/tests/e2e/agent-action.mjs` 通过 Siri 界面输入「帮我打开电脑上的字符映射表」→ 本地快速通道 19ms 显式让渡（`app-not-found`）→ DSH 13.812s 回答「字符映射表已经帮你打开了。」（非本地即答）→ 真实出现可见 **Character Map** 窗口（PID 19376、句柄 16057454、标题 Character Map），测试后已关闭。截图 `siri/docs/proofs/agent-veil-agent-answer.png`，结果 `e2e-agent-results.json`。
- [x] **提示音不自拾取 / 更灵敏**：轻铃重写为约 0.49 秒的更轻三音；只喊“Siri”时等提示音结束 + 约 200ms 耳保护间隔后才开麦。实测 `active-listen-e2e`：chime 490ms、铃结束→开麦请求 206–210ms、实际采集中位仅再 2ms、请求提示音→开麦约 723–736ms；转写「现在几点了？」无“日本”杂字，time 本地回答。轻声夹具（命令段 RMS≈0.012，为正常 16% 振幅，低于旧门限 0.016）也转写成功。wake E2E 转写「中国的首都是哪里？」→ DSH「中国的首都是北京。」；带完整命令的唤醒 `captureStarts=0`。唤醒词扩到 89 个近音写法/20 个问候，防误触边界与“西里尔/斯里兰卡”等负向保护保留。结果：`e2e-wake-results.json`、`active-listen-results.json`、`active-listen-soft-results.json`、`wake-launch-results.json`。
- [x] **折叠态 / 起飞中唤醒**：`main.cjs` 在语音来源时即使灵珠可见也发送 `wake`；起飞/relaunch 中唤醒排队、落地 10 秒内补发，渲染层在 launching/expanding 期间保留 pendingWake。renderer 注入测试：早到唤醒跨过旧 2.6s 保护线，6.24s 落地后自动展开并开始采集（无多余延迟）。**主进程真实飞行排队 E2E**：`siri/tests/e2e/wake-launch-main.mjs` 通过——正常启动 + 3s 延迟/9s 飞行，假麦克风在飞行中说「Siri，中国的首都是哪里？」→ `wake queued during launch` → 落地（已等 4081ms）自动 `delivering queued wake` → 路由 DSH → 面板展开并答「中国的首都是北京。」，0 页面错误。结果：`siri/docs/proofs/wake-launch-main-results.json`、截图 `wake-launch-queued-answer.png`。
- [x] **本地快速通道容错与让渡**：`日本。打开记事本。` → 打开记事本；口语变体/设备前缀/重复 Siri 已覆盖；未知应用（字符映射表）、歧义、启动失败、发现失败/预算耗尽 → `{handled:false, fallbackToDsh:true}`，主进程不朗读本地拒绝而交给 DSH；能力问句「你能打开电脑上的程序吗」由 identity 肯定介绍（Through DSH）；疑问/陈述句不执行。技能/自动化测试 **71/71** 通过。
- [x] **2.1.0 打包与上线**：`siri/dist/Siri-win32-x64/Siri.exe` 版本 **2.1.0**（约 372.8 MB，包内为 `patches/siri-agent.patch.yml`，旧 chat 补丁已移除）。打包版 E2E：`Siri.exe` 2.1.0 启动，DSH 7.152s 答上海，speaking，语音问答答「中国的首都是北京。」，0 错误。全链路 E2E 74.95s（DSH 首问 6.902s、续问 1.292s、语音答「北京，咱们中国的首都。」、0 页面/控制台错误）；记忆 E2E 验证 relaunch 与完全退出冷重启后恢复同一 sessionId；autohide 3320ms/3463ms。证据：`siri/docs/proofs/e2e-packaged-results.json`、`e2e-full-results.json`、`e2e-memory-results.json`、`e2e-autohide-results.json`、`e2e-skills-results.json`（时间 400ms、打开记事本 208ms 可见、关闭 1502ms 确认退出）。升级首次启动写入 `brainGeneration:"siri-desktop-agent-v1"` 并作废旧 chat sessionId 一次。
- [x] **DOCK 展示线上验收**：只重启 `DSH-Personal-Portal`（未动 3080 的 DSH-Web-GUI）；`GET /api/health` → `version:"2.0.0"`；dashboard 工具 10 / 服务 10；Siri 卡/详情/设置说明显示 2.1 口径（DSH 语音桌面入口、外放提示音隔离、本地快速通道未命中交 DSH、PowerShell/文件/联网真正操作电脑），无“完全本地/DSH 只聊天”误导。真实 Chrome 生产入口 0 页面/控制台错误；截图 `siri/docs/proofs/dock-siri-running.png`、`dock-siri-service.png`；结果 `dock-proof-results.json`。DOCK 测试 **29/29**。`siri.launch` / `power.set` 行为与 2.0 一致：`power.set on` 后 `DSH-Siri` Enabled+Running、Siri 2.1.0 进程 5 个、静默 autostart 增量 1、`brain.log` 出现「Siri 桌面智能体（可操作电脑）」就绪（10.488s）；再 `siri.launch` 返回“正在重新唤出…不会打开第二个实例”，`launch flight landed` 增量 1。结果：`siri/docs/proofs/dock-live-results.json`。
- [x] **安全边界复核**：`DSH_PERMISSION_MODE` 仅写入 Siri 的 brain 子进程 env，未改共享 `~/.dsh/profiles` 或 Web 会话语义；新预设工具白名单仅 13 个，未挂子代理/插件/计划任务。Siri 人设要求只做用户请求，破坏性/对外影响操作（删除/覆盖、关机/重启、卸载、结束进程、改系统设置、发消息）必须先复述并等用户下一条消息确认；普通打开程序/只读查询可直接执行。这是真实电脑操作权限与提示词约束，**不是系统级只读沙箱**。能唤醒 Siri 的声音可能触发请求，可信环境使用；可用托盘关语音唤醒或用 DOCK 总开关退出。已知边界：本轮未见真人真实扬声器/麦克风实测（自动化为假麦克风 + 真机进程实测）；蓝牙/强混响下若尾音超过耳保护间隔，仍可能有少量残留；DSH 冷启动/首轮工具调用 10–25s。

> 证据目录：`D:\zjc20\Documents\computer\siri\docs\proofs\`（所有 PNG/JSON 已随统一仓库归档）。DOCK 侧只同步展示文案与文档，`power/actions` 行为未改。

### Siri 2.2 验收记录（2026-12-27 晚，lead 已回填最终实测）

**展示同步与 DOCK 侧**
- [x] **展示同步**：catalog 与 README 已写入四档动画速率（标准 1.0×、舒缓 1.4×、很慢 1.9× 默认、极慢 2.8×）、面板底部「动画速率」与托盘右键菜单设置、持久化 `state.json.motionPreset`，以及非动画时长不缩放；保留 2.0 / 2.1 标题与 DSH 桌面智能体 / 本地快速通道 / PowerShell / 真正操作电脑等旧口径；tags 保持 4 个。DOCK `VERSION` 仍 **2.0.0**。
- [x] **DOCK 测试**：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（README 最终回填与 catalog 定稿后复跑）。

**Siri 2.2.0 实测**
- [x] **打包与版本**：`siri\dist\Siri-win32-x64\Siri.exe` 已重建为 **2.2.0**（约 372.8 MB）。打包版 E2E `ok:true`、`version:2.2.0`：DSH 答上海 **7.264s**「上海是面向世界的国际化大都市，海纳百川、充满活力。」→ speaking → 语音问答「中国的首都是北京。」，0 错误。线上首次启动后 `state.json.motionPreset="slow"`（旧 2.1 state 无此字段自动补默认），同一已有 `sessionId`/历史保留；退出重启保持。
- [x] **实测时长（默认很慢 1.9×）**：`tests/e2e/motion.mjs` 真实 Electron 日志：旧 state 升级首启飞行 `delay:798, duration:6460`（合计 **7.258s**）；选择极慢后持久化，完全退出重开仍为极慢，新飞行 `delay:1176, duration:9520`（合计 **10.696s**）；选标准立即恢复 `delay:420, duration:3400` 与 1.0×。`motion-test.mjs`：灵珠诞生 **4189 / 5865 / 7959 / 11729 ms**（默认约 7.96s≈8s）；心语幕展开 clip **1020 / 1428 / 1938 / 2856ms**、收拢 **580 / 812 / 1102 / 1624ms**（默认约 1.94s / 1.10s）；tether 1350/1890/2565/3780ms、turnIn 820/1148/1558/2296ms；固定样例墨入 reveal 4667/6534/8867/13068ms，真实 93 字回答 normal 6383ms → slow 12128ms（1.9000×），`--d`/`--ad` 比值 1.9002/1.9005。线上 Siri 2.2.0 日志：`motion preset {preset:"slow",scale:1.9,...}`；再 `siri.launch` 重新浮现 `delay:70, duration:6080`，约 6.16s 后 `launch flight landed`；`brain.log` 新就绪 10.877s，Siri 2.2.0 进程 5 个、`DSH-Siri=Running`、`motionPreset=slow`，窗口可见。证据：`siri/docs/proofs/e2e-motion-results.json`、`motion-selftest-results.json`、`dock-live-results.json`、`e2e-packaged-results.json`。
- [x] **设置入口与持久化**：真实 Electron 面板底部原生 `select#motion-select` 有四项（标准 1.0× / 舒缓 1.4× / 很慢 1.9× / 极慢 2.8×），打开时选中当前档；`selectOption('slowest')` 后 `state.json`、renderer diag（preset/scale/selectValue/dataset/orbScale）、CSS 变量、OrbEngine 均立即为 2.8×；Toast「动画节奏：极慢（2.8×）」；重启保持。托盘「动画速率」单选项与面板共用 `config.motion.presets` 与同一个 `setMotionPreset` IPC（代码/构建已验证；原生托盘菜单点击未做 UI 自动化，面板路径已完整实测）。DOCK 只读、不代理该选项。
- [x] **非动画时长不回归**：`motion-test`/`motion` E2E 明确 auto-hide 仍 12000/45000，唤醒/STT/轻铃/耳保护不被倍率影响；`reduced-motion` 保持 1× 短降级（ink 0.22s、tether 0.01ms、CSS 基准值）。2.2 回归（旧 E2E 固定 normal 以保确定性）：motion、autohide（3253/3458ms）、wake（chime 490ms；含命令时 captureStarts=0；DSH 答北京）、active-listen（铃后 208ms 开麦、铃起 760ms；无杂音）、wake-launch（renderer 与主进程全链路，主进程真实飞行排队 5.7s 后补发→DSH 答北京）、full（65.97s，DSH 7.20s、续问 1.55s）、memory（relaunch/冷重启保持同一 sessionId）、agent-action（DSH 10.28s 打开 Character Map 可见窗口）、skills-live（系统空闲复跑：时间 250ms、打开记事本 303ms 后可见、关闭 992ms）全部通过；技能 71/71、唤醒/VAD 20/20、motion 单测 6/6、预览回归 57/57、motion 专项 51/51、bridge 11/11。`skills-live` 在整套回归并发时曾出现 Windows 延迟启动 Notepad（首轮 >6s，测试仍 ok；随后单跑清场后通过），非 2.2 动效回归。
- [x] **DOCK 线上展示验收**：仅重启 `DSH-Personal-Portal`；`/api/health` 仍 **2.0.0**，dashboard 工具 10 / 服务 10；Siri 卡描述含「四档动画速率（默认很慢 1.9×，可在 Siri 面板底部与托盘切换）」与旧关键词，运行中 / 唤出 Siri；真实 Chrome 生产入口 0 pageerror / 0 console error，截图 `siri/docs/proofs/dock-siri-running.png`、`dock-siri-service.png` 已更新；`power.set {target:"siri",on:true}` 正常启用 `DSH-Siri` 并静默启动 2.2.0，`siri.launch` 正常重新唤出；DOCK 行为与 2.0/2.1 一致。
- [x] **已知风险 / 备注**：默认很慢档的起飞约 7.26s、重新浮现（重生延迟+飞行）约 7.79s；线上 `siri.launch` 日志的飞行段为 `delay:70 + duration:6080`，约 6.16s 落地。想回原速选「标准 1.0×」；切换只影响之后开始的动画，已经进行中的飞行/墨入不追溯重排；极慢档超长回答墨入最久可达约 20s（语音朗读不等待墨入，用户可随时点击麦克风/Esc/热键打断；期间自动隐藏按 revealMs 延后）。飞行/展开期间唤醒继续沿用 2.1 排队策略；这些均为设计取舍，不阻断回答与唤醒。DOCK 不负责语音唤醒方式；2.2 当时唤醒为本地 VAD + SenseVoice ASR 转文字 + 文本音近匹配（非 OCR、非专用声学唤醒词模型）；2.3 已改为专用本地声学 KWS，详见 Siri README。

### Siri 2.3 验收记录（2026-12-28，lead 已回填最终实测）

**已实测 / 已确认**

- [x] **KWS worker 7 项测试**：`node --test tests\kws\kws-worker.test.mjs` → **7/7 通过**（约 8.5s）。覆盖：资产与 18 条关键词 / tokens 校验；`KwsService` 启动独立 KWS 子进程（engine `sherpa-onnx-kws`、model `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`、int8、threshold 0.20、score 2、keywordsCount 18）；7/7 正例命中正确 label；16 个负例在这些固定样本上 0 误触；`wakeStart` 重置后可再次检出；非法音频 / 采样率 / 超大块被拒绝；模型缺失时启动失败可触发回退。冷加载≈2.2s、128ms 分块 RTF≈0.07；研究期阈值扫描 0.10–0.20 正例 7/7、负例 0 误触，0.25 会漏。
- [x] **DOCK 展示与测试（2.3 同步）**：catalog 与 README 已写入 2.3 KWS 口径（KWS 默认、ASR 仅兜底、标准“说 Siri → 听到轻音 → 说命令”、18 变体 / 阈值 / 5.5MB 模型 / `kws.log`、固定样本不夸大）；保留 2.0 / 2.1 / 2.2 历史标题与既有测试关键词 / tags；DOCK `VERSION` 仍 2.0.0。`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（文案落盘后复跑，未改 tests）。
- [x] **DOCK 行为未改**：dock-dev 同步展示阶段只改 `src\catalog.mjs` 与 `README.md`（DOCK 侧），未改 `power` / `actions` / 计划任务 / 进程识别；Siri 侧只改 README 与 ARCHITECTURE 文档。随后 lead 完成 2.3.0 打包、仅重启 DOCK 并上线，见下。

**Siri 2.3.0 实测（lead 回填）**

- [x] **Renderer / 默认 KWS E2E**：`src/renderer/services/wake-kws.js` 的默认 `AcousticWakeDetector` 已接入，实际测试文件是 `siri/tests/e2e/wake.mjs`（默认 KWS 模式，隐藏启动 + 假麦克风 `active-listen-loop.wav`）→ **ok**。`wakeEngineMode="kws"`、`engine="sherpa-onnx-kws"`、阈值 0.2、18 关键词、16k AudioWorklet；捕获开启→关键词 **2091ms**（距夹具「Siri.」说完约 +362ms），ack 31ms、chime 请求 8ms、轻铃 **490ms**、铃后 **204ms** 请求开麦（实际捕获 212ms）、onWake→开麦 734ms；VoiceIO 转写「现在几点了？」（无“日本/The/.”），本地 time 作答；只开一次主动采集、0 pageerror。**默认 KWS 只负责裸唤醒，不解析同一句命令**（新交互「说 Siri → 听到轻音 → 说命令」）。
- [x] **旧 ASR 兜底 / 回归**：`SIRI_WAKE_E2E_MODE=legacy`（强制 `__siriForceLegacyWake=true`，旧 89 词/20 问候与 470/3800/260 时序）与 `fallback`（故意缺 `SIRI_KWS_ENCODER` → worker fatal → `wakeStart` reject → 自动回退 `legacy-fallback`，reason 记录）都 **ok**，旧 ASR 仍被唤醒、捕获「现在几点了？」并本地作答，0 pageerror。主动聆听 normal/soft 都 ok（soft 命令段 16% 振幅仍准确转写）；`kws-state-e2e` ok（wake off 释放麦克风并冻结 feed；on 重新 `wakeStart`、621ms 内恢复；thinking/TTS 朗读时 `suppressed/holding/feeding=false`，真实 TTS 期间只增 `framesSeen` 不增 `wakeFeedCount`，结束+reveal 后自动新建流恢复；无假唤醒）；`wake-launch-e2e` ok（早到裸唤醒跨过 2.6s 旧 guard，`injected→landed 9593ms`，落地展开→采集 238ms）；`wake-launch-main` ok（长飞行中注入裸唤醒 → `wake queued during launch` → `waitedMs=6665` 后落地补发 → DSH 答「北京。」，0 pageerror）。受影响 E2E 全部重跑通过：`autohide`（面板 3698ms 收拢、总空闲 7154ms 后光珠隐藏、唤醒后展开聆听）、`motion`（四档与持久化）、`full`、`memory`（relaunch/冷重启同会话）、`agent-action`（DSH 真开 Character Map）、`skills-live`（打开/关闭 Notepad；并发整套时曾因 Windows 延迟创建窗口失败一次，空闲复跑通过）。单测：KWS worker **7/7**（7/7 正例正确 label、16 个负例固定样本 0 误触、冷加载≈2.2–2.4s、RTF≈0.07）、KWS 检测器 **7/7**、旧唤醒/VAD+检测器合计 **27/27**、技能 **71/71**、语音/TTS **34/34**、动效配置 **6/6**、预览回归 **57/57**（修正一处 520→760ms 等待，原小于 640ms 的 veil 隐藏过渡延迟）、motion 专项 **51/51**、bridge **11/11**。
- [x] **2.3.0 打包与升级**：`siri/dist/Siri-win32-x64/Siri.exe` 已重建为 **2.3.0**，总计 **378.1 MB**（较 2.2 约 **+5.3 MB**）；`resources/app/models/kws/` 随包含 encoder/decoder/joiner、tokens、keywords、LICENSE。`packaged.mjs` **ok**：`isPackaged:true`、2.3.0、DSH 答上海 + 语音答北京、0 错误。新增 `packaged-kws.mjs` **ok**：打包 exe 真实加载包内 KWS，`getStatus` 的 `kws=true / kwsModel=sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20 / kwsState=ready`，`kws.log` 有 `KWS ready` 与 `loadMs`；启动到 listening **2686ms**、捕获开启→关键词 **2159ms**（距夹具「Siri.」说完约 +430ms）、ack 24ms、chime 490ms、guard 221ms（实际活跃 335ms）、onWake→开麦 736ms；转写「现在几点了？」本地 time 作答，未走旧 ASR，0 pageerror。证据：`siri/docs/proofs/e2e-packaged-kws-results.json`、`packaged-kws-01-wake-listening.png`、`packaged-kws-02-wake-answer.png`。
- [x] **DOCK 线上展示与行为**：lead 仅重启 `DSH-Personal-Portal`（未动 3080 的 DSH-Web-GUI）；health `2.0.0`，dashboard **工具 10 / 服务 10 / 任务 28**。Siri 卡与详情文案显示 2.3 KWS 口径（`专用声学关键词检测`、`旧本地 ASR 仅作兜底`、`标准流程是「说 Siri → 听到轻音 → 说命令」`、`四档动画速率（默认很慢 1.9×…）`、`PowerShell` / `真正操作电脑` 等旧关键词全部保留，旧“本地唤醒为本地 VAD”主描述已不在）。真实 Chrome 无头访问生产入口 **0 pageerror / 0 console error**，截图已更新为 `siri/docs/proofs/dock-siri-running.png`、`dock-siri-service.png`，结果 `dock-proof-results.json`、`dock-live-results.json`。**上线链路实测**：`power.set off` 后 `Siri.exe=0`、`DSH-Siri=Disabled`；`power.set {target:"siri",on:true}` → `DSH-Siri=Running`、`Siri.exe` **5 个**、静默 autostart 增量 1、`main.log` 出现 `=== Siri 2.3.0 starting`（17:43:42Z）；`KWS ready` 在主日志和 `kws.log` 均出现（threshold 0.2 / keywords 18 / **loadMs 3966**，`kws.log` 519 bytes）；`brain.log` 新出现「Siri 桌面智能体（可操作电脑）」就绪（握手 **20307ms**）。`siri.launch` 返回“已经在运行，正在重新唤出…不会打开第二个实例”；重新浮现飞行 `delay:70 + duration:6080`（17:44:11.420Z→17:44:17.629Z），`launch flight landed` +1，Siri 仍 5 进程。线上 `state.json` 保留原 `sessionId`、`motionPreset="slow"`、`wakeEnabled=true`。
- [x] **边界 / 已知风险**：KWS 固定样本 7/7、16 负例 0 误触与线上实测仅代表这些夹具与本机环境，不代表任意口音、噪声、远场 100% 准确或永不误触；`SIRI_KWS_THRESHOLD` 可调但 0.25 会漏。默认 KWS 只负责唤醒，**不再保证“Siri 和命令一口气说完”**；需说 Siri → 听轻音/看到聆听 → 说命令。启动初期 KWS worker 冷加载约 2–4s（线上本次 3.966s，极端负载曾达 9s），此窗口尚未开麦；旧 ASR 兜底只在 KWS 启动/加载/连续 feed 失败时触发，不因漏检而触发；兜底仍可一口气说命令。DOCK 不负责 KWS 模型/阈值/日志，`%APPDATA%\Siri\logs\kws.log` 与 `window.__siriWake.getDiagnostics()` 用于排障。

### Siri 2.3.1 验收记录（2026-12-28 凌晨，lead 已实测）

- [x] **用户真实声音校准**：用与 Siri 相同的 Electron `getUserMedia` 通路（`Default - Remote Audio`，16 kHz 单声道，回声消除/降噪/自动增益）录下用户 5 次「Siri」+ 5 句「今天天气怎么样？」，共 37.4 秒（原始人声**不入库**）。用 18 个原有关键词、128 ms 分块连续喂 KWS：旧阈值 0.20 命中 **3/5**，新阈值 **0.15 命中 4/5**（前 4 次，约在每次「Siri」说完后 0.1–0.36 秒；第 5 次 ASR 听成 `Sly.`，仍漏）；16 个固定负例 + 同录音 6 段非唤醒（5 句普通问句 + 开头环境声）在 0.15 下 **0 误唤醒**。证据：`siri\docs\proofs\kws-user-voice-calibration.json`。
- [x] **思考中可再叫醒（barge-in）**：2.3.1 起 KWS 在 `warming / thinking`（思考气泡显示）期间继续喂流；裸唤醒进入聆听并 `cancel` 上一问，原问题不再回答；TTS 朗读/展示答案期间仍抑制（`wakeFeedCount` 冻结 51→51），结束后自动新流恢复。`siri\tests\wake\kws-bargein-e2e.mjs` **ok**（0 pageerror）；`kws-state-e2e.mjs` 仍 ok（wake off 释放、on 重新 `wakeStart`、静音夹具无假唤醒）。
- [x] **重测**：KWS worker `node --test tests\kws\kws-worker.test.mjs` **7/7**（阈值 0.15；7 正例正确 label、16 固定负例 0 误触；约 10.4s）；默认 KWS E2E **ok**（captureOpen→关键词 2096 ms、距夹具「Siri.」说完约 +367 ms、ack 30 ms、chime 490 ms、guard 202 ms、onWake→开麦 724 ms；转写「现在几点了？」本地 time 作答）；`packaged.mjs` 与 `packaged-kws.mjs` 对最终 **Siri.exe 2.3.1**（378.1 MB）均 **ok**（打包版真 KWS：启动到 listening 1774 ms、捕获开启→关键词 2130 ms、距「Siri.」说完约 +401 ms、ack 13 ms、chime 490 ms、guard 205 ms、onWake→开麦 717 ms，`kws.log` 有 ready）。
- [x] **DOCK 2.3.1 同步与线上**：DOCK 测试 **29/29**（catalog/README 定稿后复跑）；lead 仅重启 `DSH-Personal-Portal`（3080 未动），health 仍 **2.0.0**、dashboard **工具 10 / 服务 10 / 任务 28**；真实 Chrome 无头访问生产入口 0 pageerror / 0 console error，Siri 卡/服务卡仍为运行中 / 登录自启已启用，截图 `siri\docs\proofs\dock-siri-running.png`、`dock-siri-service.png`（本轮重拍），结果 `dock-proof-results.json`、`dock-live-results.json`（2.3.1 数据）。上线链路：`power.set off` → `Siri.exe=0`、`DSH-Siri=Disabled`；`power.set on` → 任务 Running、Siri.exe **5 个**、静默 autostart +1、`main.log` 出现 `=== Siri 2.3.1 starting`（18:36:48Z）；主日志与 `kws.log` 均见 `KWS ready`（**threshold 0.15 / keywords 18 / loadMs 2608**，`kws.log` 748 bytes）；新 brain 就绪握手 **9557 ms**；`siri.launch` 单实例“重新唤出…不会打开第二个实例”，`launch flight begins → landed` `delay:70 + duration:6080`（18:37:01.817Z→18:37:07.975Z），仍 5 进程。线上 `state.json` 保留原 sessionId（`session-40652a…`）、`motionPreset="slow"`、`wakeEnabled=true`。
- [x] **已知边界 / 提醒**：以上仅为用户单人单段录音（5 次正例，仍有 1 次漏检）与固定夹具的结果，不是普遍准确率保证；若某种口音/叫法持续漏检，仍需再录样本调整关键词或阈值。旧 ASR 兜底只在 KWS 启动/加载/连续 feed 失败时触发（不因漏检触发）。KWS 冷启动约 2–4 秒（本次线上 loadMs 2608 ms）内尚未开麦；默认只做裸唤醒，需听轻音后再讲命令；朗读/展示答案期间仍暂停唤醒以防自听（可用界面/快捷键打断）。**“不响”的另一个独立原因**：RDP 会话默认输出是「Remote Audio」；若远程桌面客户端没有声音回放，轻铃和朗读都听不到，需要开启远程音频或改用本机扬声器输出（DOCK 不做音频路由）。

### Siri 2.4 验收记录（2026-12-28，lead 已回填最终实测）

**Siri 侧已实测（lead / voice-dev 提供，DOCK 草稿记录）**

- [x] **设置后端单测**：`tests\settings\tts-settings.test.mjs` **8/8**、`tests\settings\kws-calibrate.test.mjs` **5/5**（合成 5 遍 Siri + 3 句普通句：自动切出 5 段 / ≥3 段，5/5 命中 0 误唤醒，选阈值 0.15；profile 可应用；静音 / 缺段 / 超长被拒）。旧 KWS worker `tests\kws\kws-worker.test.mjs` **7/7** 仍过。
- [x] **预览 UI**：`src\renderer\.preview\settings-test.mjs` **31/31**（打开 / 关闭 / Esc、校准正流程 + 错误 / 重试 / 再校准、TTS 切换引擎 / 音色 / 滑杆 / 试听 / 保存 / 默认、320px 无横向溢出、0 pageerror）；旧预览回归 **57/57**、motion **51/51**、bridge **11/11** 仍过（voice-dev 实测日志）。
- [x] **真实 Electron E2E**：`tests\e2e\settings.mjs` **24/24**（独立 state；真实 KWS / 主进程 / 本地读取 settings；TTS 草稿 + 试听经 VoiceIO GainNode 0.8；保存 `state.json.tts`；真实普通时间问答用本地驱动朗读；主进程 `openSettings` 事件打开设置；完整校准向导 5/5 / 0 / 阈值 .15 / 第 1 轮并写 state；关闭后 8ms KWS 恢复且 `profileUpdatedAt` 一致；0 页面 / 控制台错误）。
- [x] **DOCK 展示与测试（2.4 同步）**：catalog 与 README 已写入设置中心（心语幕底部齿轮 / 托盘「Siri 设置…」、自动校准、朗读驱动 / 14 个在线神经音色 / 本机语音 / 语速 / 音调 / 音量 / 试听、默认 0.15 / 18 词、隐私）；保留 2.0–2.3.1 历史标题与验收记录，旧关键词 / tags 未变；`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（文案落盘后复跑，tests 未改）；DOCK `VERSION` 仍 **2.0.0**。
- [x] **DOCK 行为未改**：本轮 dock-dev 只改 `src\catalog.mjs` 与 `README.md`（DOCK 侧）；未改 `power` / `actions` / 计划任务 / 进程识别 / Siri 项目；未重启 DOCK / Siri、未打包、未归档。

**Siri 2.4.0 实测（lead 回填）**

- [x] **设置后端 / 预览 / 真机 E2E**：`tests\settings\*.test.mjs` **13/13**（TTS 设置 8 项 + KWS 校准 5 项；约 29s）；`kws-worker.test.mjs` **7/7**、唤醒/VAD/detector **27/27** 仍过。预览：`settings-test.mjs` **31/31**（0 pageerror/console error；`settings-test-results.json` + `settings-01…09-*.png`）、`mic-recorder-test.mjs` **8/8**（Chrome 假麦克风真实 16k PCM16 录音/提前停止/取消清理/权限拒绝）、旧回归 `test.mjs` **57/57**、`motion-test.mjs` **51/51**、`motion-bridge-test.mjs` **11/11**。真实 Electron `tests/e2e/settings.mjs` **24/24**（lead 重跑 47.4s，独立 state）：真实 `getSettings`（14 Edge + 实测 3 本机声音）；齿轮打开设置 604ms；设置打开后 KWS `feeding=false/holding` 450ms 内 feed 冻结；本地慧慧试听 4093ms 并 `VoiceIO.playAudio` GainNode 0.8、不保存；保存后 `getSettings.tts` 与 `state.json.tts` 一致；关闭后「现在几点了？」按保存设置真实朗读，随后 KWS 恢复；主进程 `openSettings` 事件重开设置；真实校准向导（测试录音器 hook 注入 5×Siri 12.476s + 3 句普通句 10.25s）→ analyzing 16.803s/总 19.388s（另一次高负载 32.17s）→ 命中 5/5、误唤醒 0、阈值 0.15、base 18、reward +10、平均 186ms、rounds 1 → `state.json.kwsProfile`/`getSettings.wake` 一致 → 关闭后 8ms 内新 `wakeStart` 的 `profileUpdatedAt == updatedAt`；0 页面/控制台错误。证据 `siri\docs\proofs\e2e-settings-results.json`、`e2e-settings-01…10.png`。
- [x] **受影响 E2E 全重跑（2.4.0）**：`wake.mjs` 默认 KWS **ok**（阈值 0.15，captureOpen→关键词 2097ms、距「Siri.」+368ms、ack 38ms、chime 490ms、guard 202ms、onWake→开麦 718ms、转写「现在几点了？」本地 time 答 0 错误）；active-listen normal **ok**（+323ms、guard 213ms）与 soft **ok**（+325ms、guard 206ms）；`wake-launch-e2e` **ok**（injected→landed 9715ms、expand→capture 106ms）；`wake-launch-main` **ok**；`kws-state-e2e` **ok**（wake off/on 重建、pending/TTS 抑制、无假唤醒）；`kws-bargein-e2e` **ok**（思考中 feeding +10、裸唤醒打断取消原问、TTS 冻结 59→59、结束后恢复）；`autohide` **ok**（面板 3372ms、总空闲 6747ms 后隐藏、唤醒恢复）；`full` **ok**（77.7s）；`motion` **ok**；`memory` **ok**（80.2s，relaunch/冷重启同会话）；全部 0 pageerror。原始结果 `siri\docs\proofs\regress-2.4-*.json`。2.3.1 的 legacy/fallback、agent-action、skills-live 回归基线未改动对应模块（前一轮已通过）；本轮未重跑 DSH 操作类 E2E 的独立两项，由 full 的 DSH/本地问答链路覆盖。
- [x] **2.4.0 打包**：`dist\Siri-win32-x64\Siri.exe` **2.4.0**，**378.3 MB**；包内含 `src\main\core\settings.cjs`、`src\voice\list-sapi-voices.ps1`、`src\renderer\services\settings-ui.js`、`mic-recorder.js`、models/kws。**打包版 KWS** `packaged-kws.mjs` **ok**：`isPackaged:true`、2.4.0、阈值 0.15/18 关键词、`kws.log` 有 ready；启动到 listening 1752ms、捕获开启→关键词 2095ms（距「Siri.」说完 +366ms）、ack 40ms、chime 490ms、guard 205ms（实际 209ms）、onWake→开麦 718ms，「现在几点了？」time 作答 0 错误（`e2e-packaged-kws-2.4-results.json`、`packaged-kws-2.4-*.png`）。**打包版基础** `packaged.mjs` **ok**（DSH 答上海 + 语音答北京、0 错误；`e2e-packaged-2.4-results.json`）。**新增打包版设置** `packaged-settings.mjs` **ok**（`e2e-packaged-settings-results.json`、`packaged-settings-2.4.png`）：打开设置层，真实打包 main 的 `getSettings` 返回 2.4.0、14 在线 + 3 本机语音（David/Zira/Huihui，证明包内 PS1 生效）、默认 wake .15/18/base；`setTtsSettings` 草稿 edge/云希/1.05×/+2Hz/110% 持久化并与 getSettings 回读一致；Esc 只关设置、面板保持展开、KWS 恢复 feeding；0 页面错误。**旧 state 升级**：线上旧 2.3.1 state 首次以 2.4.0 启动自动补齐 `tts={mode:auto, edgeVoice:Xiaoxiao, localVoice:Huihui, rate:0.93,pitchHz:0,volume:1}` 与 `kwsProfile:null`，保留原 session/motionPreset=slow/wakeEnabled=true。
- [x] **DOCK 线上（仅重启 DSH-Personal-Portal；3080 未动）**：DOCK 测试 **29/29**（最终 README/catalog 后复跑）；health 仍 **2.0.0**、dashboard **工具 10 / 服务 10 / 任务 28**；生产 Chrome 无头访问 0 pageerror / 0 console error；Siri 卡/服务卡已显示 2.4 文案（`Siri 设置` / `自动校准` / `朗读驱动`/四档动画与旧关键词保留），截图 `siri\docs\proofs\dock-siri-running.png`、`dock-siri-service.png` 已重拍，`dock-proof-results.json` 与 `dock-live-results.json` 为 2.4.0 数据。`power.set off` → Siri.exe=0/任务 Disabled；`power.set on` → task Running、Siri.exe **5 个**、静默 autostart +1；`main.log` `=== Siri 2.4.0 starting`（05:46:59Z）→ **KWS ready**（threshold 0.15 / keywords 18 / loadMs 2995；`kws.log` 1791 bytes）→ brain 就绪握手 10010ms；`siri.launch` 单实例“重新唤出…不会打开第二个实例”，`launch flight begins→landed` `delay:70+duration:6080`（05:47:12.608Z→05:47:18.764Z），landed +1、仍 5 进程；state 保留原 session `session-c7c25f2…`、`motionPreset=slow`、`wakeEnabled=true`。
- [x] **关于真实用户与朗读**：本轮设置向导的真机校准用测试录音器 hook 注入 5×Siri + 3 句普通句，驱动的是真实校准后端/KWS/profile 落盘；真实麦克风录音器由 Chrome 假麦克风预览测试覆盖，**没有替用户在线上点真人校准**——用户可以自己点「重新读 Siri」再生成本人口音 profile。TTS 在线云希 preview 后端实测 2.9s 成功、本机慧慧离线成功；真机 E2E 的试听/普通朗读用本机慧慧验证（避免网络波动）。用户 04:44 遇到的“Edge 失败→回退慧慧机械声”现在可通过换其他神经音色或选「仅在线神经」避免；默认「自动」仍会在网络失败时回退慧慧；用户实际听感/是否满意仍待本人试听后反馈。
- [x] **已知边界 / 备注**：唤醒校准是本地自动试听评估 / 按奖励选优（命中 +2、误唤醒 −4、额外命中 −1；只选 0 误唤醒且命中 ≥50% 的配置），**不是神经网络强化学习，也不是声纹识别**；样本/口音/噪声不同效果不同，不承诺普遍准确率。原始人声只在本机内存中处理、不上传不写盘不归档；只保存阈值/统计/profile。Edge TTS 需联网，默认「自动」会回退本机语音，若要避免机械声可选「仅在线神经」，但断网时不朗读；本机语音音调不可调；系统默认输出仍是 Remote Audio，若远程桌面客户端没开声音回放，换音色也听不到。DOCK 不参与设置，仅展示入口与说明。


### Siri 2.5 验收记录（2026-12-28，lead 已回填最终实测）

**Siri 侧已实测（lead 提供；DOCK 草稿记录）**

- [x] **个性化唤醒后端单测**：`tests\settings\wake-personal.test.mjs` **5/5**（含真实 worker 集成，约 18s）；旧 TTS 设置 **8/8**、旧 KWS 校准 **5/5**、旧 KWS worker **7/7** 仍过。
- [x] **短语动作与技能**：`tests\phrases\*.test.mjs` **19/19**；skills **72/72**。
- [x] **DOCK 展示与测试（2.5 同步）**：catalog 与 README 已写入 2.5 个性化唤醒学习、短语动作与平滑自转；保留 2.0–2.4 历史标题 / 已填验收记录（数字未改）与旧关键词 / tags；DOCK `VERSION` 仍 **2.0.0**。`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（文案落盘后复跑，tests 未改）。
- [x] **DOCK 行为未改**：本轮 dock-dev 只改 `src\catalog.mjs` 与 `README.md`（DOCK 侧）；未改 `power` / `actions` / 计划任务 / 进程识别 / Siri 项目；未重启 DOCK / Siri、未打包、未归档。

**Siri 2.5.0 实测（lead 回填；证据在 `siri\\docs\\proofs\\README.md` 2.5 节与 `siri\\docs\\proofs\\*25*` / `regress-2.5-*`）**

- [x] **设置界面预览**：`siri\\src\\renderer\\.preview\\settings-test.mjs` **51/51**（49.4s；0 pageerror/console error；截图 `settings-25-01…09-*.png`）。9 张情景卡、录音/完成/取消/失败重试、3 正例（normal/soft/far）激活「正在按你的叫法守听」、重复场景再录、反例、autoCollect off/失败回滚/on、清空二段确认不动 TTS/短语、旧固定 5 遍向导不存在；「短语动作」默认/新增/空白/同动作重复/跨动作重复/超长/删除/恢复默认/保存/后端错误保留草稿/未保存离开守卫；mock 下「退下」等应答结束才隐藏（autoSpeak 关约 650ms 停留）、「打开设置」不截断朗读、「开始新对话」只留唯一应答、嵌套 `data.action` 无效；320px 无横向溢出并完成一次学习录音。旧预览 57/57、动效 68/68、bridge 11/11、录音器 8/8。后端：wake-personal 5/5（约 18s，真实 worker 集成）、TTS 8/8、kws-calibrate 5/5、kws-worker 7/7、唤醒 27/27、phrases 19/19、skills 72/72。
- [x] **真机 E2E（个性化唤醒机制；本人真声待用户）**：真实 Electron `tests/e2e/settings.mjs` **24/24**（lead 重跑约 114.5s，另有 voice-dev 90–100s 两轮同过；0 错误）。真实 `getSettings` 2.5.0：14 Edge+3 本机、9 场景、3 动作（真实默认 hide 24/op 4/new 5）、personal 初始 inactive 0/0、autoCollect true、candidate 0.1、min 3/2。设置打开时真实 KWS suppressed/feeding=false/holding 且 feedCount 冻结；真实本地慧慧试听 236416 bytes/GainNode 0.8；TTS local/Huihui/1.08/+4Hz/0.8 保存回读一致、关闭后普通时间问答按新设置真实朗读。**真实 UI+worker `kwsLearnSample`** 注入合成 SAPI Siri PCM（1.495s/真实模板 64 帧）三次 normal/soft/far → positives 3、covered 3、active、gate **0.78**、candidate 0.10、旧 threshold/profileThreshold 仍 0.15；反例 1 条（negativeMax 0.523）；autoCollect off→on 往返写 state；关闭设置后真实 KWS 新 `wakeStart`：`personalActive=true, personalSamples=3, personalGateThreshold=0.78, personalCandidateThreshold=0.10, threshold=0.10, profileThreshold=0.15, profileUpdatedAt==backend updatedAt`，feeding 恢复（约 3.8–4.6s，含 worker 重建/负载）。**尚未用你的真实嗓音录过**；机制用合成夹具验证（见边界）。「日常继续学」的 autoCollect 开关往返、worker 在有条件时返回 `personal.template`、renderer 透传 `personalTemplate` 与 main 的 pending 钩子已实现/单测，但**真机 E2E 没有通过真实声学命中触发 `daily` 追加**；需你日常使用验证，不宣称已端到端实测。
- [x] **真机 E2E（短语动作）**：真实 main `ask`：`打开设置`→顶层 action=openSettings、应答「好的，设置打开了。」、设置层在展开态打开并在其后继续真实播放应答（121756 bytes/2536ms/GainNode .8，不截断）；`开始新对话`→action=newConversation、旧可见对话清空、仅唯一 assistant 回复「好，我们重新开始。」、无重复 newSession；`退下`→应答「好的，我先退下。」真实本地 TTS 2491ms，播放期间 visual=speaking、`pendingDismiss=hide:waiting`、hidden=false，**结束后**才 hidden（首个 hidden 采样 speaking=false，约 2.6s 后），main getStatus hidden=true/expanded=false、renderer `.is-hidden`/veil inert；随后真实 main `wakeDetected` 召回（showOrb→expandPanel→wake）得到 hidden=false/expanded=true、is-hidden 移除、lead `recallAfterHideMs` **101ms**（voice-dev 83–125ms），并正确处理排队的时间问题。短语 19/19 单测覆盖整句/语气词/大小写空格标点/非子串/自定义/校验；window force hide 7/7 伪 window 测试覆盖展开态强制、淡出、hidden、小窗 bounds、showOrb/expandPanel 恢复、幂等、fade 取消、旧自动隐藏语义不变。tray 图标点击未模拟（齿轮/真实 openSettings 事件与输入动作路径已验证）。自定义 hide 优先于普通本地技能/DSH 由 main 先 `matchPhraseAction` 再 automation 的结构保证，并含临时自定义短语测试（预览/部分真机步骤）；三动作外文本不误触已单测。
- [x] **动效与回归**：`motion-test.mjs` **68/68**（原 51 + 17 项旋转断言）：9 通道逐帧累计相位；t≈10s vs t≈1000s 响应差 **0**；状态切换首帧最大 ΔrealOmega 0.001156 rad/s、首帧相位误差 1.9e-5 rad、全程最大单帧 ΔrealOmega 0.0482 rad/s、最大相位二阶差 8.03e-4 rad；thinking 稳态 ringHead realOmega 1.0/1.4/1.9/2.8× = 3.1964/2.2831/1.6823/1.1415 rad/s（1/scale 最大误差 0.0003）；idle→thinking t50 483/700/950/1400ms、t90 1183/1650/2250/3333ms、峰值加速度 3.3103/1.6887/0.9171/0.4223 rad/s²；运行中 1.0↔2.8 切档相位连续、速度 0.16s 缓动到新稳态；reduced-motion rotRate .18/ringHead .74795 不随倍率；无头 60.0fps（p95 16.9ms）。真实 E2E 批次（lead）：settings 24/24、wake ok（capture→keyword 2000ms、afterFixture 271ms、ack 56ms、chime 490ms、guard 215ms、chimeToStart 728ms、本地 time 答 23:09）、active normal ok（+370ms/guard 205/ack 30）、soft ok（+372ms/guard 204/ack 54）、wake-launch-e2e ok（injected→landed 7864ms、expand→capture 144ms）、wake-launch-main ok、kws-state ok（reEnable 597ms）、kws-bargein ok（feed +8、TTS 冻结 82→82）、motion ok、autohide ok（3263/3534ms、总 6797ms）、full ok（71.5s）、memory ok（83.0s；relaunch/冷重启会话保持）。11 组 `regress-2.5-*.json` 全 ok、0 pageerror。备注：autohide/full/memory 旧脚本不带 `--user-data-dir`，在 Siri 运行时抢 Electron 单实例锁会启动失败；本轮停掉生产 Siri 后逐项重跑全过，其余 8 组在运行时已过；属旧测试隔离缺口，不是产品回归。
- [x] **2.5.0 打包与升级**：`Siri.exe` **2.5.0**、约 **378.5 MB**；`wake-personal.cjs`/`phrases.cjs`/settings/kws-worker/orb/settings-ui/models 随包验证通过。`packaged-kws` **ok**（2.5.0；启动→listening 2186ms、capture→keyword 2094ms/+365ms、ack 55ms、chime 490ms、guard 203ms（active 205ms）、开麦 715ms、阈值 .15/18，kws.log ready、本地 time 答、0 错误）；`packaged.mjs` **ok**（40.5s，DSH 答上海+语音答北京，0 错误）；`packaged-settings.mjs` **ok 10 断言**（12.5s）：真实打包 getSettings 2.5.0/14+3/9 场景/3 动作 24-4-5/初始 personal inactive，真实打包 `kwsLearnSample` 合成 SAPI PCM → frames 58、positives 1、covered 1、inactive、state.json `kwsProfile.personal.positives[0].data` 仅特征无 pcm/audio、`kwsResetPersonal` → 0，TTS edge/云希/1.05×/+2Hz/110% 保存回读，Esc 只关设置、KWS 恢复 .15/18/feeding，0 pageerror。旧线上 2.4 state 升级 2.5.0 后保留 session `session-683b8042bda1427ca1d92062e5493099`、motionPreset slow、wakeEnabled true、autoHideEnabled true、autoSpeak true、旧 kwsProfile（threshold .15/base/18/rounds 1/stats）与 TTS 默认；自动补 `phraseSettings` 默认（hide24/op4/new5），`kwsProfile` 仍无 personal（尚未学习）；不清用户设置。
- [x] **DOCK 线上展示**：只重启 `DSH-Personal-Portal` 加载新 catalog（旧 pid 15108 停→任务启动）；health **2.0.0**、dashboard **工具 10 / 服务 10 / 任务 28**、3080 未动；Siri 卡/详情/README 含 2.5 文案（让 Siri 学我的叫法 / 短语动作 / 自转同步慢放）且旧关键词保留；Chrome 无头生产入口 `dock-proof` **ok:true**、errors []、0 pageerror/console error，截图 `dock-siri-running.png`（109472 bytes）/`dock-siri-service.png` 更新；DOCK 测试 **29/29**（首跑 1 例既有登录限速时序偶发失败，立即复跑全过）。`dock-live` **ok:true**：`power.set on` → Running、5 进程、静默 autostart delta 1；`=== Siri 2.5.0 starting` 15:22:19.030Z → KWS ready 15:22:24.137Z（threshold .15/18、**loadMs 4369**，`kws.log` 2324 bytes）→ brain 握手 **12667ms**（15:22:32.429Z，pid 12036）；`siri.launch` 单实例 flight 15:22:35.269Z→15:22:41.448Z（delay 70+duration 6080、landed +1、5 进程）；state 含新旧字段（`phraseSettings` 默认 24/4/5；`kwsProfile` 无 personal；TTS 默认；旧 session/motion/wake 保留）；启动后 main.log 新错误 0；Siri 5 进程、task Running、3080/3090 监听。
- [x] **已知边界 / 备注**：个性化唤醒是本机 13 维 MFCC + 子序列 DTW 的声学模板学习，**不是神经网络再训练，也不是声纹识别**；未激活时仍是默认 0.15/18 发音，激活后候选阈值取 min(基础,0.10) 并由个人相似度门限（实测合成样本 0.632/真机夹具 0.78，随样本变化；公式：正例 LOO 最低相似度 −0.09，反例最高相似度 +0.04 可抬高门限，夹在 0.56–0.78）判定。效果取决于本人补录情境与声音，需本人验证、不承诺普遍准确率；合成夹具（SAPI Huihui 作本人、Zira/David 作旁人）只证明机制/全链路，**未用用户真实声音录过**。原始 PCM 只在内存用完即丢、不写盘不上传；仅存特征到本机 `state.json.kwsProfile.personal`（每条约 1–5KB，最多 24 正例/12 反例），设置界面只拿到不含 data 的摘要；日常继续学仅在 active+autoCollect 且唤醒后 30 秒内有真实 ask 才追加 daily，真机 E2E 未触达该日常声学链路，待日常使用验证，可关闭/清空。旧 5 遍校准 UI 撤下，旧阈值/统计字段与后端 `kwsCalibrate` 兼容保留。短语只做固定整句匹配（可带吧/啦/呀/啊/嘛/哦/呗；不剥了；不是模糊子串），仅绑定 hide/openSettings/newConversation 三安全动作，不开放任意命令/脚本；默认 hide 24 条已满。DOCK 不参与学习/短语/朗读/动效计算，不读不写 Siri 的 `kwsProfile.personal`、`phraseSettings`、TTS/动效设置，仅展示与启停/唤出。

### Siri 2.6 验收记录（2026-12-29，lead 已回填最终实测）

**结论：Siri 2.6.0 已打包上线。** 打包 exe 版本 2.6.0，dist 378.6 MiB；线上 Siri 5 个进程（`DSH-Siri` Running / 登录自启已启用），DOCK 仍 2.0.0，只重启了 `DSH-Personal-Portal`（旧 PID 13152 → 新 PID 7520），3080 未触碰。The. 修复、唤醒恢复、噪声防护、语音历史与旧坏个人门控自动停用均有 lead 独立重跑或线上证据。

- [x] **后端单测（lead 重跑）**：`tests\settings\*.test.mjs` **22/22**（30.0s；voice-history 3 + wake-personal 6 + tts-settings 8 + kws-calibrate 5）；phrases **19/19**、skills **72/72**、wake/VAD/KWS **28/28**（voice-dev 补真 capture 释放/抑制 ended 用例后 lead 复跑）、kws-worker **7/7**。新增覆盖：音历史设置归一化/WAV 头/写入 wake+command+meta+回答/关闭不存/上限 200+100 淘汰/清空；8 条不一致样本→`quality='inconsistent'`、旧坏 active(.512 gate .56) 自动纠正、worker `wakeStart(profile,{history:true})` 接受唤醒才携带 `wakeAudio`（拒绝候选或无 history 不携带）。
- [x] **界面预览（lead 重跑 + voice-dev 最终）**：settings **68/68**（lead 80.7s 重跑；`settings-26-test-results.json`、0 pageerror/console error）覆盖语音历史开关/计数/二段清空/打开失败、`inconsistent` 8 正例 8 场景提示与清空重录建议、320px；旧 test **57/57**（115.4s）、motion **68/68**（41.1s）、bridge **11/11**（3.9s）、mic-recorder **8/8**（voice-dev 最终；lead 有一次真实 fake-mic 只收 768ms 的时序偶发，不改变产品代码，后续 8/8）。截图 `settings-26-01-main.png` … `settings-26-10-narrow-320-history.png` 已归档到 Siri `docs\proofs`。
- [x] **噪声幻觉防护（预览真实页面路径 + mock STT）**：`isLikelyNoiseTranscript` 纯谓词覆盖 `The.`/`The。`/大小写+空格标点变体、a/an/uh/um/hmm/mm/you、silence、`fallbackUsed` ≤4 字符非中文碎片 → 不提交 DSH，显示「刚才只录到一点杂音…」并清空输入/恢复 listening；真实页面路径 `VoiceIO` 指令带 `source:'command'`，`The.` 被拦截无 user/answer，正常短命令「停」不被拦并得到回答。未用真实麦克风复现 The. 声学样本，真人复测仍待用户。
- [x] **真实 Electron 设置与语音历史（lead 重跑）**：settings **24/24**（90.0s，0 pageErrors；getSettings 基线 165ms、previewStart 6913ms、normalNarrationStart 7760ms、kwsResumeAfterLearning 3574ms、recallAfterHide 230ms；4 分区、打开设置 KWS suppressed 释放麦克风 `captureReleasedCount` 增长、关闭后新 `wakeStart` 新建 capture、学习 3 正例+反例/autoCollect、TTS、短语动作「退下」应答后强制隐藏并召回、voiceHistory 默认开 0 计数）；voice-history **12/12**（12.9s）：真实 KWS worker + 真实 STT，唤醒后 `wakeFeed` 不向 renderer 暴露 `wakeAudio`，落盘 `wake.wav`+`command.wav`+`meta.json`，真实 transcript、answer 附加、学习 `clip.wav`（RIFF/WAVE），关闭不存/重开恢复/清空两树。voice-dev 独立复跑同脚本 12/12。
- [x] **真实唤醒三模式与全链路（lead 最终 15 个 E2E 步骤全部 exit=0）**：`tests\e2e\wake.mjs` kws **15/15**（26.1s；真实声学 KWS 命中 `siri`、轻铃 490ms + guard 212ms、用户最终只看到「现在几点了？」并答时间）；legacy **13/13**（20.8s）、fallback **13/13**（20.2s；模型缺失时保持 legacy，自动重试计数 0）；active-listen normal **12/12**（18.8s）、soft **12/12**（18.3s）；wake-launch-e2e **11/11**（18.7s）；kws-state **9/9**（14.5s，re-enable 512ms、fresh stream、无 fallback）；kws-bargein **7/7**（29.6s，思考中 feed 增长、TTS 时冻结 57→57 后恢复）；wake-launch-main ok（28.3s）；autohide ok（12.7s，面板 3306ms / 光珠 3418ms）；full ok（65.0s）；memory ok（83.6s，重启与冷重启后对话上下文保留、sessionStable）；motion ok（30.3s）。三次 wake 模式均真实转写「现在几点了？」并回答时间。证据：`regress-2.6-*.json`、`e2e-settings-26-results.json`、`e2e-settings-26-01..08.png`、`e2e-voice-history-2.6-results.json`、`wake-recovery-26-results.json`。
- [x] **故障注入恢复（voice-dev 最终）**：真实 `track.onended` → legacy（172ms）→ 约 **1.85s** 自动恢复新 KWS；`getUserMedia` active/maxActive 全程 **1**（打开 3 / 停止 2），legacy 与 KWS 不重叠，新 detector feeding 恢复；**10/10**。legacy 生命周期 **8/8**（抑制释放/新流恢复、意外 ended 只报 onError 一次、onWake `wakeAudioBase64` 与送 STT 的 16k PCM 字节一致）。`wake.mjs` 因 2.6 每次 capture 都重新 getUserMedia（Chromium fake-audio 从文件头重播）新增命令优先夹具；旧 wake-first 夹具保留给 VAD/KWS 单测。
- [x] **2.6.0 打包与打包版验收**：`node scripts\package.mjs` → `Siri.exe` **2.6.0**；dist **378.6 MiB**（397,007,847 bytes），`resources\app` **10.8 MiB**（11,362,830 bytes），含 `src\main\core\voice-history.cjs` 与 KWS 模型，无用户 state/voice-history/真实录音/密钥。`packaged.mjs` ok（2.6.0，DSH 问答「上海…」与语音回答「中国的首都是北京。」，errors=0）；`packaged-kws.mjs` **14/14**（打包内 KWS 模型、AudioWorklet 采集、真实声学唤醒、转写「现在几点了？」并本地答 1:03；轻铃 490ms、guard 207ms）；`packaged-settings.mjs` **11/11**（真实 2.6 main：getSettings 2.6.0/14 在线音色/阈值 .15/18；学习 1 正例后 `kwsProfile` 仅存特征无原始音频字段；同一学习调用保存 `voice-history\learning\...\clip.wav` 43068 bytes、RIFF/WAVE，可清空；TTS 存 Edge Yunxi 1.05×/+2Hz/1.1×；关闭设置后 KWS resumed feeding）。首次打包版 KWS 用例仍用旧 wake-first 夹具，2.6 释放麦克风后新 VoiceIO 流重播唤醒词导致转写 `Siri.`；已把打包版用例切到命令优先夹具并在唤醒前抓取 `useWorklet`（2.6 唤醒后释放 capture 会清零该标志），重跑 14/14——属测试适配，不是产品缺陷。证据 `e2e-packaged*-2.6-results.json`、`packaged-*.png`。
- [x] **旧 2.5 state 自动升级（线上首次启动观察）**：升级前 `state.json` 为 `kwsProfile.personal.active=true, gateThreshold=0.56, positives=8, stats={intraMin:.512,intraMedian:.534}`，无 `voiceHistory` 字段。2.6.0 首次启动后同一文件变为 `active=false, gateThreshold=null, positives=8`（样本与统计保留），`voiceHistory={enabled:true,maxInteractions:200,maxLearning:100}`，`%APPDATA%\Siri\voice-history\{interactions,learning}` 已创建且 0 文件；`motionPreset=gentle`、`sessionId=session-e038…`、TTS/短语等旧设置保留。旧坏门控被停用，继续通用 KWS .15/18；第二次启动结果相同（幂等）。证据 `dock-live-results.json` 的 `migration`。
- [x] **DOCK 展示、测试与线上验收**：`node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` → **29/29 通过**（文案落盘后 lead 复跑）。仅重启 `DSH-Personal-Portal` 加载新 catalog（PID 13152 → 7520），`/api/health` → **2.0.0**；dashboard **工具 10 / 服务 10 / 任务 28**。`power.set {target:'siri',on:true}`：从 Disabled/0 进程 → 任务 Running、登录自启启用、4 进程、`onAutostartDelta=1`；`siri.launch` → **5 进程**，`flightLandedDelta=1`（flight begins 17:06:34.191Z → landed 17:06:38.750Z，4.559s，gentle）。`main.log`：17:06:19.663Z `=== Siri 2.6.0 starting`；`KWS ready` 17:06:24.429Z `threshold 0.15, keywords 18, loadMs 4080`（`kws.log` 同）；STT ready SenseVoiceSmall-int8；brain ready 17:06:31.835Z（握手 11639ms）；新增日志无 renderer `acoustic wake unavailable/falling back to legacy`、无 `wake error`。真实 Chrome 1440×1000@2 生产入口 **0 pageerror / 0 console error**，Siri 卡与服务卡显示 2.6（语音历史、The.、唤醒、KWS 声学关键词检测、旧 ASR 仅做兜底、自动校准、短语动作、四档/很慢 1.9× 等）；截图已更新 `docs\proofs\dock-siri-running.png`、`dock-siri-service.png`，结果 `dock-live-results.json`、`dock-proof-results.json`。DOCK 的行为代码未改。
- [x] **用户真实复测与边界**：2.6 已在线（5 个 Siri 进程、原 DSH 会话 id 保留）。仍需用户本人：(1) 用自己的嗓音复测唤醒与指令；(2) 在「Siri 设置 → 语音唤醒」按 `inconsistent` 提示清空并重录彼此一致的情景样本（8 条旧特征保留、当前个人门控 inactive，通用 KWS 可用）；新版会在学习时保存原始 `clip.wav` 供复盘。23:51–23:55 的 4 条 The. 原音与 8 条学习原音旧版未保存，无法追回；旧 DSH 会话里的 The. 不自动改写（可新对话）。语音历史只保存成功唤醒后的交互与学习/反例录音，不是 24 小时环境录音；原始录音仅本机 `%APPDATA%\Siri\voice-history`，不上传、不进 Git/DOCK/打包。噪声防护是保守的幻觉拦截，不保证所有噪声/口音；真实拔插麦克风、真人嗓音与另一台 Windows 机台部署尚未实测。部署需 `dist\Siri-win32-x64` 整个目录 + Node.js 24 + DSH 源码/登录态 + `sherpa-onnx-node` + SenseVoice 缓存约 230.2 MB，详见 `siri\docs\DEPLOYMENT.md`。

### Lead 线上验收（Siri 2.0，2026-12-27 17:14–17:17）

- [x] **部署与迁移**：Siri 2.0 打包为 `D:\zjc20\Documents\computer\siri\dist\Siri-win32-x64\Siri.exe`（版本 2.0.0，约 372.7 MB）；运行 `siri\scripts\install.ps1` 创建开始菜单与桌面 **Siri** 快捷方式并注册 `DSH-Siri`（初始 Disabled）。旧「灵犀」快捷方式 2 个、旧任务 `DSH-Lingxi`（Disabled）与 `%APPDATA%\Lingxi` 已删除；原 `lingxi` 项目目录已更名为 `siri`。
- [x] **DOCK 部署**：仅重启 `DSH-Personal-Portal`；`GET /api/health` → `{"ok":true,"app":"dock","version":"2.0.0"}`；`/api/dashboard` → 工具 10 / 服务 10，`DSH-Siri` 存在（registered=true / Disabled）；复跑 DOCK 测试 **29/29 通过**。`siri` 工具状态 `已关闭`、主按钮 `启动 Siri`、自启已注册未启用。
- [x] **启动链路**：登录会话 + `X-Dock-CSRF` 调生产 `/api/actions {action:"siri.launch"}` → `{ok:true,"message":"Siri 已启动，正在屏幕边缘待命。"}`；`Siri.exe` 进程出现（5 个 Electron 进程），`%APPDATA%\Siri\logs\main.log` 出现 `launch flight begins`（delay 420ms, duration 3400ms）→ `launch flight landed`；dashboard `runtime.label=运行中`、`primary.label=唤出 Siri`、`autostartEnabled=false`；审计 `siri.launch / 启动 Siri / ok:true`。
- [x] **唤出链路**：再次 `siri.launch` → `{ok:true,"message":"Siri 已经在运行，正在重新唤出：它会重新浮现，而不是打开第二个实例。"}`；单实例保持 5 个进程，`launch flight landed` 计数 **1 → 2**（完整重新浮现）；审计 `siri.launch / 唤出 Siri / ok:true`。
- [x] **关闭链路**：`power.set {target:"siri",on:false}` → `{"ok":true,"message":"Siri 已关闭，DSH-Siri 登录自启已停用。"}`；`Siri.exe` **5 → 0**，`brain.mjs` / `stt-worker.mjs` 子进程 **0**，`DSH-Siri=Disabled`，dashboard `runtime.label=已关闭`、`primary.label=启动 Siri`；审计 `power.set / 关闭 Siri / ok:true`。
- [x] **开启链路**：`power.set {target:"siri",on:true}` → `{"ok":true,"message":"Siri 已开启并启动，DSH-Siri 登录自启已启用。"}`；任务启用并经任务计划启动，`Siri.exe` 进程出现、任务 State=Running，dashboard `runtime.label=运行中`、`autostartEnabled=true`、详情“登录自启已启用”；日志验证 `--autostart` 为 `hidden:true, launching:false` 静默停靠（没有起飞日志，`silentAutostarts=1`）；随后 `siri.launch` 召回并可见浮现；审计 `power.set / 开启 Siri / ok:true`。
- [x] **Siri 2.0 功能验收（真机 E2E）**：
  - **语音唤醒**：隐藏启动 + Chromium 假麦克风播放「Siri，中国的首都是哪里？」→ 本地 VAD/SenseVoice 转写 `sri中国的首都是哪里？` → 唤醒计数 1 → 主进程 `wakeDetected` 显现并展开（520×700）→ 自动提交 DSH → 「中国的首都是北京。」，0 页面异常；证据 `siri/docs/proofs/e2e-wake-results.json`、`wake-01-wake-expanded.png`、`wake-02-wake-answer.png`。
  - **自动隐藏**：测试时长缩短为 panel 2800ms / orb 3800ms / fade 350ms；实际面板自动收拢 **3368ms**、主进程返回 240×240，随后光珠渐隐隐藏（距收拢 **3436ms**）；再调 `wakeDetected` 唤回 → 520×700 展开、`visual=listening`、命中恢复；0 页面异常。证据 `siri/docs/proofs/e2e-autohide-results.json`。
  - **更慢动效**：日志实测起飞 `delay 420ms + duration 3400ms`（v1 为 40ms + 1750ms）；relaunch `delay 70ms + duration 3200ms`（v1 1750ms）；renderer CSS 心语幕展开 1.02s、收拢 0.58s，灵珠诞生时间常数 ×1.42、环境节奏 ×1/1.3。
  - **技能与电脑操作**：60/60 技能/路由/启动器测试通过；真机用 UI 问「现在几点」→ 311ms 本地即答；「打开记事本」→ 156ms 返回并实际出现可见 Notepad 窗口；「关闭记事本」→ 809ms 返回且进程确认退出；`关闭` 仅白名单四应用；DSH 回退仍正常。证据 `siri/docs/proofs/e2e-skills-results.json`。
  - **DSH 问答 / 语音 / 记忆 / 打包版**：全链路 E2E 77.67s 通过（起飞→展开→本地时间即答→DSH 首问 6.2s→朗读→续问 1.16s→语音问首都→收起→relaunch），0 console/page error；记忆 E2E `ok:true`（relaunch 保留会话、冷重启恢复同一 sessionId 并答出杭州）；打包版 `Siri.exe` E2E `ok:true`（DSH 回答上海、speaking、语音答北京）。证据 `siri/docs/proofs/e2e-*.json`、`real-*.png`、`docs/ARCHITECTURE.md`。
- [x] **前端实测**：Chrome 打生产入口 1440×1000，无 pageerror / console error；「全部工具」第 10 张为 **Siri**（icon `siri` 轨道星点、indigo、描述/标签为 Siri 2.0：语音唤醒 / 自动隐藏 / 可扩展技能），运行后显示 **运行中 / 唤出 Siri** 且开关开；「服务状态」第 10 张为 **Siri** 桌面语音助手，显示“Siri 正在屏幕边缘待命；登录自启已启用。在工具卡再次唤出会重新浮现，不会打开第二个实例。”。截图：`siri/docs/proofs/dock-siri-running.png`、`dock-siri-service.png`。
- [x] **收尾状态与遗留风险**：验收后保留 Siri 运行（可见浮现后位于右上角；空闲约 45s 自动隐藏，但语音唤醒/热键/托盘/DOCK 可随时唤回）且登录自启启用（`DSH-Siri` Enabled）。旧任务/旧快捷方式/旧 `%APPDATA%\Lingxi` 已清理；源码与文档归档到统一仓库 `siri/`，旧 `lingxi/` 删除。已知边界：首次冷启动 DSH 约 10–25s、SenseVoice 约 3–5s；飞行动画（约 3.8s）期间暂停唤醒；朗读期间为防自触发而暂停唤醒，需用热键/点击打断；“微信”等依赖本机 StartApps 登记，若本机没有微信入口则如实回复未找到；Edge TTS 需联网，离线时回退本机语音。
