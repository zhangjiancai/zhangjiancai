# UPS → 米家（已预配置，等 UPS 到货）

这台机器是 UPS 状态的采集器：它读取 Windows 识别到的 UPS HID 电池，再用 xgg 的米家云授权，让中枢网关「产生虚拟事件」。米家 App 里已经建好并启用了三条通知自动化，所以 UPS 到货后只要接好线，不需要再改米家或重装软件。

## 1. 先下单：山特 TG-BOX 850

- 型号：**山特 TG-BOX 850**（850VA / 510W，后备式，5+5 插座，USB 通讯，含 USB 线）。
- 参考价：约 ¥400–510。
- 为什么不是更大的：你出门时关加热器；「米家智能插座3主」轻载实测 65–86 W（30 次，均值 71 W）。加上电脑插座约 25 W、光猫/路由/中枢约 20 W，整套轻载约 110–130 W，TG-BOX 850 的 510 W 余量很足。
- 加热器开着时「3主」实测 300–336 W，整套约 350–410 W，仍在 TG-BOX 850 的 510 W 以内，不会因功率本身过载，但余量较小、停电后的续航会明显比轻载短。若能把加热器单独插到 UPS 右侧非后备插座或墙插，会让 UPS 更凉、更耐用；不要把大功率加热器当常规后备负载。
- 另准备一个质量合格的普通 10A 插排，用来把光猫、路由、中枢的三个小适配器接到 UPS 的左排三孔插座上。

## 2. UPS 到货后的接线顺序

**顺序很重要：墙插 → UPS → 原来的智能插座/低功耗设备。不要把 UPS 的输入插在米家智能插座后面。**

1. 把 UPS 放在干燥通风处。把 **UPS 的输入电源线直接插到墙上插座**，不要经过任何智能插座。按下 UPS 电源键约 1 秒开机，指示灯变绿；然后让它一直插着充电。第一次使用建议先充电 8 小时，但充电期间可以带负载使用。
2. 认准 UPS 的 **左排「不间断电源 + 防雷保护」5 个插座**（只有这一排停电后继续供电）。右排的「防雷保护」插座市电一停就没有电，只接打印机等不需要后备的设备。
3. 把 **米家智能插座3主** 从墙上拔下，插到 UPS 左排；它原来所带的设备继续插在它上面。你出门时加热器是关的，这一路就是 65–86 W 的轻载。
4. 把 **米家智能插座3电脑** 从墙上拔下，也插到 UPS 左排；笔记本电源继续插在这个智能插座上。笔记本电池已经基本失效，而且它负责发米家事件，必须由 UPS 供电。
5. 把普通插排插到 UPS 左排的一个三孔插座上，再把 **光猫、主路由、中枢网关** 的电源适配器插到这个插排上。它们只有约 15–25 W，但只有它们也带电，家里才既有网络又有米家自动化。（左排本身只有两个两脚孔，三个两脚适配器需要这个插排；总负载仍远低于额定值。）
6. 用 UPS 随附的 **USB 通讯线**，从 UPS 的 USB-B 通讯口（不是给手机充电的 USB-A 口）接到这台笔记本的 USB 口。无需装驱动：Windows 会把 UPS 识别成一块额外的电池（不是笔记本内置的 `DELL CYMGM86`）。

接好 USB 后，后台监听会自动识别，不需要重新登录米家、重新扫码或手动添加设备。UPS 本身不是米家设备；米家看到的是这台笔记本通过中枢网关发出的事件。

## 3. 米家里已经创建好的三条自动化

家庭：`文才`（`314001429254`）；触发设备：Xiaomi 中枢网关（DID `1221196711`，SIID `4` / AIID `1`，产生虚拟事件）。

| 自动化名 | 自动化 ID | 虚拟事件名 | 手机通知正文 |
| --- | --- | --- | --- |
| UPS 市电中断 | `2134986778451795971` | `ups_on_battery` | 家里停电了，UPS 已接管供电。路由器、中枢网关和电脑正在由 UPS 供电，请留意剩余电量。 |
| UPS 市电恢复 | `2134986791420575744` | `ups_on_mains` | 市电已经恢复，UPS 已切回市电供电。 |
| UPS 电量低 | `2134986803835707394` | `ups_low_battery` | UPS 电量低，请尽快保存工作并准备关机。 |

三条均已启用。2026-12-21 20:18–20:19 通过 xgg 实发三次事件：网关返回 `code=0, confirmed=true`；米家 App 自动化日志三条均 `completed`、动作 `error=0`。**手机是否收到通知需要你确认**；能收到就说明米家侧完全打通。

定义源文件在 `ups/automations/*.json`，由 xgg 3.6.2 创建（隔离安装在 `tools/xgg-latest/`，没有改动渡口 DOCK 原用的 xgg）。

## 4. 这台笔记本上已经装好的监听

- 脚本：`D:\zjc20\Documents\mijia\ups\ups-watcher.ps1`
- 计划任务：**`DSH-UPS-Watcher`**，当前已运行。登录后 20 秒自动启动，之后每 5 分钟有一次看门狗触发；脚本有单实例互斥，不会重复运行。任务通过 `LaunchHidden.exe --tag=ups-watcher` 隐藏运行。
- 行为：每 2 秒读一次 `root\wmi\BatteryStatus`（没有外接 UPS 时每 5 秒读一次）。只选非 ACPI 内置电池的外部 UPS；状态从市电变为放电时发 `ups_on_battery`，从放电回到市电时发 `ups_on_mains`；放电且电量 ≤ 阈值（默认 30%，或 UPS 报 Critical）时发一次 `ups_low_battery`。阈值保存在 `config.json`，启动时读取。事件用本机已登录的 xgg 米家云授权调用网关动作，`--no-snapshot` 不产生快照文件。
- 发送失败会在最多 15 分钟内按退避间隔重试；防抖：每个掉电周期只发一次低电量事件。
- 在 UPS 放电期间，脚本会调用 `SetThreadExecutionState` 阻止系统因空闲而睡眠（Windows 在 UPS 接管时可能按「电池供电」处理）。合盖动作和 Windows 的「关键电池操作」没有改；到货后做一次真实测试再决定是否要进一步调整电源计划或添加低电量自动关机。
- 当前状态：任务在运行，但 UPS 还没接入，所以 `status.json` 显示 `powerState: "absent"`，属正常。
- 日志：`ups\logs\watcher.log`；实时状态：`ups\state\status.json`。

没有设置自动关机。UPS 电量低时只发米家通知；是否需要「低电量后自动休眠/关机」等真实测试过电量读数再决定。

### 在渡口 DOCK 里看状态、启停和改阈值

这个工具已经接入渡口 DOCK v1.3.0：左侧「全部工具 / 服务状态」里会出现 **UPS 守护**。

- **看状态**：工具卡片/服务卡片显示「监听中 / UPS 在线 / 电池供电 / 已关闭」等；详情里能看到电量、UPS 是否接入和最近日志。数据源是 `ups\state\status.json` + 监听进程快照。
- **总开关**：关闭时停用 `DSH-UPS-Watcher` 的登录自启与看门狗并结束监听进程；开启时恢复任务并拉起监听。关掉只是不再发米家通知，UPS 本身仍然供电。
- **低电量阈值**：在 UPS 守护的齿轮设置里修改（10–90 的整数百分比，默认 30），保存会写入 `mijia\ups\config.json`；如果监听正在运行，DOCK 会自动重启它以立即生效。
- **接口**（在「渡口 DOCK」README 的 UPS 守护一节也有）：`GET /api/dashboard` 读取 `ups` 工具/服务和 `DSH-UPS-Watcher` 任务；`POST /api/actions` 的 `power.set {target:"ups", on:true|false}` 控制开关，`tool.saveSettings {tool:"ups", settings:{lowBatteryPercent:30}}` 修改阈值。全部要 DOCK 登录会话与 `X-Dock-CSRF`。
- **GitHub 备份**：所有自建工具统一放在公开仓库 [zhangjiancai/zhangjiancai](https://github.com/zhangjiancai/zhangjiancai)，一个工具一个文件夹；本工具在 `mijia-ups/` 文件夹。只含脚本、配置默认值、米家自动化定义、任务注册脚本和本说明；`logs/`、`state/` 已在 `.gitignore` 中排除。恢复步骤见第 7 节。

## 5. 到货后怎么验证（10 分钟内完成）

1. 确认后台任务还在跑：

   ```powershell
   Get-ScheduledTask -TaskName DSH-UPS-Watcher | Select-Object TaskName,State
   Get-Content D:\zjc20\Documents\mijia\ups\logs\watcher.log -Tail 10
   (Get-Content -Raw D:\zjc20\Documents\mijia\ups\state\status.json | ConvertFrom-Json) |
     Select-Object updatedAt,upsPresent,upsInstance,powerState,percent
   ```

   插上 UPS 的 USB 通讯线后，应看到 `upsPresent: true`、`powerState: "online"`；日志出现 `UPS battery detected`。没有再运行 `pwsh -File D:\zjc20\Documents\mijia\ups\ups-watcher.ps1 -ProbeOnly`，看 Windows 到底把 UPS 暴露成了哪块电池。

2. 在加热器关闭、没有重要写盘任务时做断电演练：
   - 确认笔记本、手机在线，米家 App 通知权限正常。只拔掉 **UPS 的输入电源线**（拔墙插端），不要把主机、路由的插头全拔了。
   - 预期：UPS 蜂鸣并切到电池，笔记本、路由、光猫、中枢都不断电；约几秒内手机收到「智能通知：家里停电了，UPS 已接管供电……」；`status.json` 变为 `powerState: "on_battery"`、`discharging: true`、`powerOnline: false`。
   - 等 15–30 秒，把 UPS 输入插头插回；应听到 UPS 切回市电，随后手机收到「市电已经恢复……」，状态回到 `online`。
   - 如果米家通知没来，检查 `watcher.log` 是否出现 `SENT ups_on_battery confirmed via xgg cloud action`，并确认手机上的米家通知是否收到。
   - 低电量通知不需要主动放空电池来测；三条事件链路已实发测试。到货后先看 `percent` 是否随放电合理下降，再决定阈值。

3. 把加热器打开（人在家时）再看 `status.json` 的读数是否只是数值升高、UPS 是否报警。若 UPS 在加热器启动瞬间报过载，应把加热器移到非后备插座；不要为了给加热器续命而让整套设备失去后备。

## 6. 注意

- 米家通知走米家云。UPS 要同时带光猫和路由，停电但外网还通时通知才发得出去；如果外网也断了，米家云通知发不出去，这是云路线的固有边界。
- 手动关机、注销或关闭笔记本后，监听也会停止；它和 DSH 一样依赖这台笔记本常开且已登录。
- 系统重启/重新登录后任务自动启动；若改了脚本，需要重启一次任务：`Stop-ScheduledTask DSH-UPS-Watcher` 不会杀掉已启动的 `pwsh` 子进程，先查 PID 再停，或让任务退出后重新启动。日常无需操作。

## 7. 系统死机／重装后的恢复

1. 新系统装好 Node.js 20+、PowerShell 7；克隆统一备份仓库 `git clone https://github.com/zhangjiancai/zhangjiancai.git D:\zjc20\Documents\github-backups\zhangjiancai`，再把其中的 `mijia-ups\` 文件夹复制到 `D:\zjc20\Documents\mijia\ups`。
2. 恢复 xgg 3.6.2（不随本仓库存 `node_modules`）：在 `D:\zjc20\Documents\mijia\tools\xgg-latest` 执行 `npm install @eyaeya/xgg-cli@3.6.2`；再用 `node ...\xgg-cli\dist\cli.js cloud login` 走一次米家扫码授权。监听脚本默认调用这条 xgg 路径（见脚本参数 `$XggCli`）。
3. 在新系统重新注册监听任务：`pwsh -NoProfile -File D:\zjc20\Documents\mijia\ups\register-task.ps1`。`-Status` 看状态，`-Uninstall` 卸载；它使用当前用户的 `LaunchHidden.exe`（来自 DSH 安装，路径 `~\.dsh\tools\LaunchHidden\bin\LaunchHidden.exe`）。
4. 恢复渡口 DOCK：把统一备份仓库的 `dock-portal\` 文件夹复制到 `D:\zjc20\Documents\deepseek\portal`，按它的 README 运行 `scripts\install.ps1`（会重建 DOCK 自己的任务、口令和入口）。DOCK 默认从相对路径 `..\..\mijia\ups` 读取本工具；如果新目录不同，可用环境变量 `DOCK_MIJIA_DIR` 指向新的 `mijia` 目录。
5. 米家账号里的自动化在云端，不会随电脑死机丢失；只要小米账号和设备还在，三条「UPS 市电中断／恢复／电量低」仍存在。若也要重建，定义在 `automations/*.json`，可用 DOCK 记录里的 xgg 自动化接口重新创建；事件名和中枢 DID 见第 3、4 节。
6. 接线按第 2 节，接上 UPS 的 USB 通讯口；浏览器打开 DOCK 的「UPS 守护」观察 `upsPresent/powerState/percent`，再做第 5 节的 30 秒断电演练。

> 备份范围：所有自建工具都在 GitHub 公开仓库 `zhangjiancai/zhangjiancai` 的各自文件夹里；UPS 守护是 `mijia-ups/`，DOCK 门户是 `dock-portal/`。全量恢复顺序见 DOCK README 第 11 节。
