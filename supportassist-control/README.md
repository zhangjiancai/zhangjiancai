# SupportAssist 开关

给 Dell SupportAssist 用的按需控制器：**要用时一键打开，不再用时一键关掉并恢复后台禁用**。平时四个 Dell 后台服务全部保持 `Disabled + Stopped`，不占内存、不随 Windows 自启。

<p>
  <img src="docs/control-off.png" alt="已关闭状态" width="330" />
  <img src="docs/control-active.png" alt="使用中状态" width="330" />
</p>

## 怎么用

1. 双击桌面的 **SupportAssist 开关**（开始菜单里也有同名入口）。
2. 在 UAC 提示里点“是”（修改 Windows 服务需要管理员权限）。
3. 点蓝色的 **开启 SupportAssist**。工具会临时启用核心服务并打开 SupportAssist；首次或刚升级后初始化较慢，通常需要 30–60 秒，偶尔到 1–2 分钟。
4. 正常使用 SupportAssist。用完后直接关闭它的窗口即可，控制工具会在约 10 秒后自动停止后台服务、结束所有残留进程并恢复禁用。
5. 也可以随时点橙色的 **立即关闭并禁用** 提前结束。**使用期间请保持控制窗口开着**；若在“使用中”关闭控制窗口，会先弹窗确认并一并关闭 SupportAssist。

> 不要用任务管理器手动结束 `SupportAssistAgent` 来代替关闭，否则 Dell 自己的守护逻辑可能把服务启动类型改回“自动”。用本工具关闭会统一还原。

## 它具体做什么

### 开启时

- 只临时启动 3 个 SupportAssist 核心服务：
  - `DellTechHub`（Dell TechHub）
  - `SupportAssistAgent`（SupportAssist 代理）
  - `Dell SupportAssist Remediation`（SupportAssist 修复）
- 把这三个服务设为 **手动（Manual）** 而不是自动，并逐个启动。
- 动态找到**当前已安装的最新 SupportAssist MSIX 包**及其 AppUserModelId，再启动界面（Dell 升级后包名可能从 `Dell.SupportAssistforPCs` 变成 `DellInc.DellSupportAssistforPCs`，不能写死）。
- Dell 的代理在初始化时可能把 `Dell SupportAssist Remediation` 改回“自动”；工具在界面就绪后会**再把三个服务强制设回手动**。因此即使开着时突然断电重启，它们也不会自动驻留后台（下次打开工具会显示残留状态，可一键清理）。
- 启动界面时读取新版 `%LOCALAPPDATA%\Packages\<PackageFamilyName>\LocalState\WinUI.log`。新版界面的做法是**自己轮询等待服务**（日志每 5 秒写一次 `Service not ready, retrying. Total waited: Ns`），所以工具只启动它一次并耐心等待（最长 240 秒，期间每 8 秒更新进度）；只有看到 `Launch Info is AppIsReady` 或 `Initialization Complete` 才算开启成功。只有在界面明确报 `ServiceUnavailable`、界面进程提前退出、或连续 45 秒没有任何日志进展时，才结束该次界面进程并重开。
- 顺手清理上一次升级中断留下的 `%TEMP%\SupportAssistAgent\UpgradeTool` 缓存（只清这个临时升级目录，不动任何配置、登录数据或日志）。

### 关闭时

1. 友好关闭 `SupportAssistUI` 窗口；3 秒内没退出就结束进程树。
2. 停止三个核心服务，并强制结束仍挂在 Dell 目录下的子进程（`Dell.TechHub.*.SubAgent.exe`、`Dell.Update.SubAgent.exe`、`SupportAssistHardwareDiags.exe` 等）。
3. 把四个 Dell 服务全部恢复为 **禁用 + 已停止**，包括本工具平时不启动的 `DellClientManagementService`。
4. 清理中断的升级缓存。

### 为什么 `DellClientManagementService` 不参与临时开启

`DellClientManagementService` 是 Dell Update/客户端管理后端，不是打开 SupportAssist 界面的必要条件。实测它冷启动需要约 **85 秒**（停在 `StartPending`），停止也可能要 20–30 秒；而只启上面三个核心服务时，SupportAssist 能正常打开、初始化，代理日志里硬件诊断初始化并完成（`Scan completed, reason:Success`）。

所以这个工具**始终让 `DellClientManagementService` 保持禁用**，这样开启快、关闭干净，也不会把 Dell Update 那套重后端一起拉起来。代价是：SupportAssist 里依赖 Dell Update 的“更新软件/驱动”相关功能没有在这套按需模式下验证，可能不可用。打开界面、硬件扫描、系统诊断不受影响。

## 界面状态说明

| 状态 | 含义 | 主按钮 |
| --- | --- | --- |
| 已关闭 | 四个服务全部禁用且停止，无界面进程 | 开启 SupportAssist |
| 使用中 | 三个核心服务运行中 + SupportAssist 界面在运行 | 立即关闭并禁用 |
| 后台服务未关闭 | 界面不在，但有服务在运行/未禁用（异常退出、手动操作或升级中） | 关闭并禁用 |
| 检测到残留进程 | 界面在但核心服务不全运行 | 清理残留进程 |
| 正在开启 / 正在自动停用 / 正在关闭 | 操作进行中，按钮暂时禁用；请等它完成 | — |

自动停用规则：

- 普通情况：`SupportAssistUI` 消失并持续 10 秒 → 自动清理（给 Dell 自己短暂重启界面留余量）。
- 如果过程中检测到 `SupportAssistUpgradeTool`、`SupportAssistInstaller` 或 `SupportAssistAppWire`（SupportAssist 在自升级），自动停用会暂缓，界面会提示；等升级流程结束、新界面稳定运行 60 秒后自动恢复监控。若升级中断且界面没有回来，可手动点“关闭并禁用”。

## 命令行 `sa-ctl`

图形界面够日常使用；`app\sa-ctl.exe` 是同样的控制核心，方便脚本或从终端排查。

```powershell
$ctl = "$env:USERPROFILE\.dsh\tools\SupportAssistControl\app\sa-ctl.exe"

& $ctl status            # 查看四个服务和 UI 进程
& $ctl status --json     # 机器可读 JSON
& $ctl on                # 临时启用 3 个服务并打开 SupportAssist（约 30–60 秒）
& $ctl on --watch        # 开启后守护；SupportAssist 界面退出后自动停用并退出
& $ctl off               # 立即关闭、清理并恢复四个服务为禁用
& $ctl watch             # 附加到已经开启的会话，界面退出后自动停用
& $ctl help
```

退出码：`0` 成功；`3` 清理完成但有警告（例如某个服务没停干净）；`1` 出错；`64` 未知命令。CLI 清单同样要求管理员权限，非提升终端运行会弹 UAC。

## 日志

- 工具自己的操作日志：`%LOCALAPPDATA%\SupportAssistControl\control.log`
  - 会记录开启/关闭请求、每次界面启动尝试及耗时、结束的残留进程、最终状态。
- SupportAssist 代理日志（新版）：`C:\ProgramData\Dell\SupportAssist\Agent\logs\Application\SupportAssistAgent.log`
- SupportAssist 界面日志（升级后的新包）：`%LOCALAPPDATA%\Packages\DellInc.DellSupportAssistforPCs_htrsf667h5kn2\LocalState\WinUI.log`

## 实机验证记录（2026-12-19）

- 修复前：旧 UI 5.1.1.3567 因四个服务被 11 月 1 日清理脚本禁用，只能停在启动画面并报 `ServiceUnavailable`。
- 首次通过本工具启动时，Agent 自动把旧界面包更新为 `DellInc.DellSupportAssistforPCs 5.2.5.0`；工具动态识别新 AppID `DellInc.DellSupportAssistforPCs_htrsf667h5kn2!App`。旧硬编码 AppID 会在升级后失效，因此已改为动态发现。
- 之后实测（多次）：从 GUI 点“开启 SupportAssist”，约 30–40 秒后 `WinUI.log` 出现 `Service is ready` → `Launch Info is AppIsReady`（稍后 `Initialization Complete`），SupportAssist 窗口显示主界面。代理日志同时显示硬件诊断子代理完成初始化，`Scan completed, reason:Success`。
  - 最终实测（最终二进制）：21:56:17 启动界面，日志显示它自己等待 5s/10s/15s，21:56:44 `Service is ready`，21:56:45 `AppIsReady`，全程 27.7 秒、**首次启动即成功**。
  - 设计迭代记录：早期版本在界面启动 22 秒未就绪时强杀并重开，压测中曾与 Agent 启动 WebSocket 服务抢跑，导致命名管道半断、后续界面卡住。最终版已废弃“短超时强杀”，改为等待界面自己的重试；30+ 秒后 `AppIsReady` 属正常。完整 on→off 集成测试已通过（见下）。
- 使用期间确认三个核心服务启动类型均为“手动”；Agent 期间曾把 Remediation 改成自动，工具在就绪后改回手动。
- 实测手动点“立即关闭并禁用”：约 15–17 秒内结束 `SupportAssistAgent`、`Dell.TechHub.*`、`SupportAssistHardwareDiags` 等全部子进程，四个服务均恢复 `Stopped + Disabled`，无警告。
- 实测 `sa-ctl on --watch` + 用界面关闭按钮退出 SupportAssist：约 10 秒检测到界面退出，自动停用并回到全禁用；GUI 的自动停用路径也同样实测通过。
- 内存参考：开启并加载主界面时 Dell 相关进程的工作集合计约 1.9 GB（含共享页重复计数，仅表示量级）；关闭后这些进程全部退出。
- 自动化测试：`pwsh -NoProfile -File tests\smoke-test.ps1 -Full` 通过 16 项断言（最终耗时 49.6 秒，含真实开启并关闭一轮）；普通模式只做只读检查。

## 已知现象 / 限制

- **不管理 Dell Update 后端**（见上）：`DellClientManagementService` 始终禁用，驱动/软件更新入口可能受限或不可用。
- 新版 Agent 5.2.5.2983 的日志出现 `Agent process signature is not valid for: IBradburyAPIs / IEnhancedDeviceManagerSimple`，但 Windows `Get-AuthenticodeSignature` 对这些 DLL/EXE 显示 `Valid`，界面与硬件诊断仍能正常工作；疑似新版 Agent 自身的签名校验兼容问题，未改动 Dell 文件。若后续某些高级功能报错，先更新到 Dell 最新版再判断。
- UI 顶部提示有 5.3.0.3997 可更新；本工具不会替你点更新或强制升级。若在 SupportAssist 内点更新，关闭/重启可能变慢，工具会检测升级进程并暂缓自动停用。
- 工具不会创建计划任务、不安装常驻服务、不改 SupportAssist 的自动更新任务（AT02 仍是禁用）。
- 文件完整性：`DellSupportAssistControl.exe` 与 `sa-ctl.exe` 是框架依赖单文件，需要本机已装的 .NET 10 Desktop Runtime（本机已有）。

## 项目结构、重建与卸载

```text
SupportAssistControl/
├─ app/
│  ├─ DellSupportAssistControl.exe   GUI（WinForms，单文件，requireAdministrator）
│  └─ sa-ctl.exe                     CLI（单文件，requireAdministrator）
├─ src/
│  ├─ Shared/                       服务/进程/界面包发现/生命周期核心
│  ├─ Gui/                          窗口、自绘卡片与按钮、资源
│  └─ Cli/                          命令行入口
├─ tools\make-icon.ps1              从本机 SupportAssist 图标生成 app.ico
├─ build.ps1                        重新发布两个 exe 到 app\
├─ install.ps1                      创建/删除桌面和开始菜单快捷方式
├─ docs\                            界面截图
├─ tests\smoke-test.ps1             冒烟测试；加 -Full 做一次真实开关并还原
└─ README.md
```

重建（需 .NET 10 SDK；本机已有）：

```powershell
pwsh -NoProfile -File "$env:USERPROFILE\.dsh\tools\SupportAssistControl\build.ps1"
```

安装/重建快捷方式：

```powershell
pwsh -NoProfile -File "$env:USERPROFILE\.dsh\tools\SupportAssistControl\install.ps1"
pwsh -NoProfile -File "$env:USERPROFILE\.dsh\tools\SupportAssistControl\install.ps1" -Remove
```

卸载：先在工具里点“关闭并禁用”（或 `sa-ctl.exe off`），退出 GUI，再用 `install.ps1 -Remove` 删除快捷方式；最后删除整个 `SupportAssistControl` 目录即可。工具没有注册任何服务/任务/开机项，不会留下系统残留。四个 Dell 服务保持禁用，和创建本工具前的基线一致。
