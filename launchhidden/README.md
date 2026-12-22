# LaunchHidden

用 **LaunchHidden.exe** 取代 `wscript + .vbs` 来启动「隐藏窗口的计划任务」。

## 为什么

从 2026-11 起，Windows 每次用 `wscript` 跑 VBScript 都会往应用日志写一条
`VBScriptDeprecationAlert`（事件 ID 4096，Level=3）：

```
VBScript is scheduled for deprecation. Our telemetry indicates that your
system is currently utilizing VBScript. We strongly recommend identifying
and migrating away from any VBScript dependencies at the earliest.
```

实测这台机器上每小时 4–5 条，来源交替是 `run-clock.vbs`（时钟看门狗，每 5 分钟）和
`run_prune_hidden.vbs`（WSL 清理，每 10 分钟）。VBScript 最终会从 Windows 移除，
届时所有 `wscript xxx.vbs` 的任务会**静默失效**。

`LaunchHidden.exe` 是 **WinExe（GUI 子系统）**，进程本身没有控制台，子进程用
`CreateNoWindow` 启动 —— 所以「不闪窗」由进程类型保证，不依赖任何脚本宿主。

## 用法

```
LaunchHidden.exe --tag=<名字> [--cwd=<目录>] [--logdir=<目录>] [--no-wait] [--] <程序> [参数...]
```

| 选项 | 说明 |
|---|---|
| `--tag=<名字>` | 日志标识，输出写到 `<logdir>\<名字>.out.log`；默认取程序名 |
| `--cwd=<目录>` | 子进程工作目录；默认取程序所在目录 |
| `--logdir=<目录>` | 日志目录；默认 `%LOCALAPPDATA%\LaunchHidden` |
| `--no-wait` | 立刻返回 0，子进程分离运行（`run-clock.vbs` 那种 `sh.Run(...,False)`） |
| 不给 `--no-wait` | **等子进程结束并回传它的退出码**（`sh.Run(...,True)`） |

退出码：子进程的退出码；64 用法错误、66 工作目录不存在、70 启动失败。

## 日志（排查用）

| 文件 | 内容 |
|---|---|
| `<logdir>\launcher.log` | 每次运行一行 `START` / `DETACH` / `EXIT`，含 tag、pid、完整命令行、cwd、退出码、耗时 |
| `<logdir>\<tag>.out.log` | 子进程的 stdout+stderr，每次运行用 `===== start ... =====` / `===== exit ... code=N =====` 包起来 |
| `<logdir>\*.log.1` | 超过 5 MB 自动轮转一份 |

默认目录：
- 普通用户任务 → `C:\Users\zjc20\AppData\Local\LaunchHidden\`
- SYSTEM 任务（`DSH-DeskClock-RDPConsole`）→ `C:\ProgramData\LaunchHidden\`

示例：

```
2026-11-19T00:04:01.464+08:00 START tag=deskclock pid=20384 mode=helper exe="C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe" args="-NoProfile -ExecutionPolicy Bypass -File D:\zjc20\Documents\deepseek\deskclock\start-clock.ps1" cwd="D:\zjc20\Documents\deepseek\deskclock"
2026-11-19T00:04:04.623+08:00 EXIT  tag=deskclock pid=20384 code=0 dur=3.1s
```

`--no-wait` 的实现：父进程立刻退出，另起一个 `--helper` 副本持有子进程的管道并等待。
如果父进程自己拿着管道退出，子进程会往断掉的管道写，PowerShell 可能因此抛异常。

## 任务迁移

| 命令 | 作用 |
|---|---|
| `pwsh -File migrate-tasks.ps1 -Status` | 看每个任务当前用 LaunchHidden 还是 wscript |
| `pwsh -File migrate-tasks.ps1 -DryRun` | 只打印将要改成的动作 |
| `pwsh -File migrate-tasks.ps1` | 全部迁移（会先写备份） |
| `pwsh -File migrate-tasks.ps1 -Only A,B` | 只迁移指定任务 |
| `pwsh -File rollback-tasks.ps1 -Status` | 看备份里记录的原动作 |
| `pwsh -File rollback-tasks.ps1` | 回滚（优先用 `task-actions-original.json`） |

备份文件：
- `task-actions-original.json` —— **权威的人工核对过的迁移前快照**，回滚默认用它
- `task-actions-backup-<时间戳>.json` —— 每次 migrate 前自动写的现场快照

迁移用 `Set-ScheduledTask -Action`，**只改动作，不动触发器/运行身份/设置**。

## 迁移前后的任务（2026-11-19）

| 任务 | 现在跑的 | 等待 |
|---|---|---|
| DSH-DeskClock | `powershell.exe -File deskclock\start-clock.ps1` | 否 |
| DSH-DeskClock-Watchdog | 同上 | 否 |
| DSH-DeskClock-RDPConsole | `powershell.exe -File deskclock\tools\rdp-console.ps1 -Watch`（SYSTEM） | 否 |
| DSH-Web-GUI | `pwsh -File .dsh\tools\start-web.ps1 -Background` | 是 |
| DSH-WeChat-Bridge | `pwsh -File wechat-bridge\run-bridge.ps1` | 是 |
| DSH-Prune-WslCrashes | `pwsh -File .dsh\prune-wsl-crashes.ps1` | 是 |
| DSH-Winget-AutoUpdate | `pwsh -File .dsh\tools\winget-auto-update.ps1 -Scheduled` | 是 |
| DSH-Auto-Update / -Once | `pwsh -File .dsh\tools\auto-update-dsh.ps1 -Scheduled` | 是 |
| DexCast Service | `powershell.exe -File dexcast\dexcast-service.ps1` | 否 |
| **DSH-RDP-Keeper** | **仍是 `wscript run_rdp_keeper_hidden.vbs`** | — |

`DSH-RDP-Keeper` 的 `LogonType=Password`（存了密码），`Set-ScheduledTask` / `schtasks /change`
都会要求重新输入密码，所以没迁移。它是 **Disabled**，不运行就不产生告警；
哪天真要用它，先手工换成 LaunchHidden 再启用。

## 安装脚本也已改（2026-11-19）

下面这些脚本原来会把任务动作注册成 `wscript xxx.vbs`，**重跑就会把迁移结果改回去**，
现在都改成「优先 LaunchHidden.exe，装了才用；没有才退回 wscript」：

| 文件 | 改的位置 |
|---|---|
| `install-web-task.ps1` | `DSH-Web-GUI` 的动作（`-OpenBrowser` / `--port` 照样拼在脚本参数后面） |
| `install-auto-update-task.ps1` | `DSH-Auto-Update` 的动作 |
| `install-winget-update-task.ps1` | `DSH-Winget-AutoUpdate` 的动作，含 monthly 用的任务 XML 分支 |
| `auto-update-dsh.ps1` | `Register-OneShotTask`（`-Schedule` 用的一次性任务） |

改动方式：先解析 `$useHidden`，再分别在 `if ($useHidden)` / `else` 里构造动作；
注册提示会打印 `hidden via LaunchHidden` 或 `hidden via wscript`，一眼能看出走的哪条路。

验证（都是真实注册，不是空跑）：

| 脚本 | 验证方式 | 结果 |
|---|---|---|
| `install-auto-update-task.ps1` | 直接重跑（该任务本就没有触发器） | 动作 = LaunchHidden，参数逐字匹配，未新增触发器 |
| `install-winget-update-task.ps1` | 重跑，保持 `-Frequency weekly -DayOfWeek Monday -At 09:30` | 动作 = LaunchHidden，排期原样（下次 11-23 09:30） |
| `install-web-task.ps1` | 复制脚本、任务名改成 `DSH-Web-GUI-SelfTest`、`-NoStart` 跑一遍后删除 | 动作逐字匹配、2 个触发器（登录 + 5 分钟看门狗）、现网任务未动 |
| `auto-update-dsh.ps1` | `-Schedule -AtMinutes 600` 注册后校验，再按备份 XML 还原 | 动作 = LaunchHidden；原定义已还原 |

> 注意 `install-web-task.ps1` 不要对**正在运行的** `DSH-Web-GUI` 直接重跑：`Register-ScheduledTask -Force`
> 有风险打断跑着的实例（那会把 agent 会话一起掐掉）。用上面的「临时任务名」办法验证。
## 验证记录（2026-11-19）

| 项 | 结果 |
|---|---|
| 等待模式退出码回传 | `cmd /c exit 5` → `EXIT code=5` |
| 不等待模式 | 父进程 0.13s 返回，helper 接管，子进程输出照样落盘 |
| 是否产生控制台窗口 | 枚举窗口类 `ConsoleWindowClass`/`CASCADIA`，**没有一个是子进程或 helper** |
| DSH-DeskClock-Watchdog | `LastTaskResult=0`，日志两条（DETACH+START/EXIT），时钟宿主与服务均在 |
| DSH-Prune-WslCrashes | `LastTaskResult=0`，`EXIT code=0 dur=0.6s` |
| DSH-DeskClock-RDPConsole | `LastTaskResult=0`，新看护 pid 在 session 0，心跳正常 |
| Web GUI 启动路径 | 启动器把 pwsh 正确拉起并回传退出码；`start-web.ps1` 因日志被运行中实例锁定而 exit 1（**迁移前就有的行为**，只影响重复启动） |
| VBScript 弃用告警 | 迁移后 0 条（迁移前每小时 4–5 条） |

## 构建

```powershell
cd ~\.dsh\tools\LaunchHidden
dotnet publish -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -p:DebugType=None -o bin
```

`global.json` 钉住 SDK 9.0.321（机器上还装了一个缺运行时的 .NET 10 RC SDK，不钉会失败）；
`NuGet.config` 指向华为云镜像（直连 nuget.org 会 TLS 中断）。
