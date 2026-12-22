# winget 自动更新（DSH-Winget-AutoUpdate）

用 `winget` 定期升级本机已安装的软件，结果写日志并尝试发微信。等价于人工执行：

```powershell
winget upgrade --include-unknown --all --source winget
```

但做了自动化需要的加固：排除名单、逐包超时、整轮时长上限、升级后复查、日志、微信通知。

### 2026-12-22 更新

- 配置里的 `sources` 改为只保留 `winget`。本机 winget v1.30.320 的 `msstore` 源因证书固定校验报 `0x8A15005E`（服务器证书不匹配预期）；脚本仍保留 `msstore` 支持，但默认不再查询它。
- 升级列表解析只接受 winget 表头 + 连字符分隔线之后的真实数据行，不再把 `Failed in attempting to update the source: winget` 误认成名为 `update` 的软件包。
- 源索引刷新只更新 `sources` 里配置的来源，不会再去刷新已停用的 `msstore`。
- 升级时遇到 `0x8A15007D`（管理员上下文不能升级用户范围安装的包）：自动通过 `explorer.exe` 的普通用户令牌重试当前包，适用于 pnpm 这类用户级安装。该回退需要当前交互会话有 `explorer.exe`。

## 文件

| 文件 | 作用 |
| --- | --- |
| `~/.dsh/tools/winget-auto-update.ps1` | 主脚本（列举、排除、升级、复查、通知） |
| `~/.dsh/tools/winget-auto-update-user-helper.ps1` | 普通用户权限重试助手（仅 `0x8A15007D` 时由主脚本调用） |
| `~/.dsh/tools/winget-auto-update.json` | 配置（周期、来源、排除项、超时、通知开关） |
| `~/.dsh/tools/install-winget-update-task.ps1` | 注册 / 改周期 / 查看 / 卸载计划任务 |
| `~/.dsh/tools/run-winget-update-hidden.vbs` | 旧 wscript 隐藏启动器（仅在 `LaunchHidden.exe` 不可用时回退） |
| `~/.dsh/logs/winget-update-*.log` | 每次运行的完整日志 |
| `~/.dsh/logs/winget-update-last.json` | 最近一次运行的结构化结果（`-Status` 读取） |

计划任务名：`DSH-Winget-AutoUpdate`，当前用户、`Interactive`、`Highest`，通过 `LaunchHidden.exe` 隐藏启动，错过触发时间会在下次开机/登录后补跑（`StartWhenAvailable`）。

可用 `pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Status` 查看任务、配置来源和最近一次状态。

## 当前周期

当前配置是 **每周一 09:30**。改周期不用手工动计划任务：

```powershell
# 每天 09:30
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -At 09:30

# 每周一 09:30
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Frequency weekly -DayOfWeek Monday -At 09:30

# 每月 1 日 09:30（日期只支持 1-28，保证每月都有）
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Frequency monthly -DayOfMonth 1 -At 09:30

# 看状态 / 立即触发一次 / 卸载
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Status
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Start
pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1 -Uninstall
```

也可以直接改 `winget-auto-update.json` 的 `schedule`，再运行一次注册脚本（不带参数）让计划任务同步：

```json
"schedule": { "frequency": "daily", "time": "10:00", "daysOfWeek": ["Monday"], "dayOfMonth": 1 }
```

## 排除项

`exclude` 是字符串数组，匹配 **包 Id 或显示名**，支持 `*` / `?` 通配符，不区分大小写：

```json
"exclude": [
  "Microsoft.Edge",
  "*PowerShell*",
  "Audacity*",
  "EpicGames.EpicOnlineServices"
]
```

当前配置为 `["Tencent.WeType"]`（微信输入法只允许厂商自带更新器升级）。改完配置下一次运行生效，不需要重新注册任务。

已知个例：`EpicGames.EpicOnlineServices`、`Audacity.Audacity`、`Microsoft.Edge`、`Microsoft.PowerShell` 目前都会被 winget 判为
`0x8A15008E`（安装技术不同）或“找不到匹配安装项”，winget 不能原地升级。脚本会标为“需手动重装”而不是“失败”，
并把结果记到 `~/.dsh/logs/winget-manual.json`；同一版本下次不再重复尝试/提示，等可用版本变化时再提示。
想重新提示/重试：删掉这个 json，或把 `suppressKnownManual` 设为 `false`。
2026-12-22 已清理 `winget-manual.json` 中因解析错误产生的 `update` 条目，以及已失效的旧 PowerShell 条目。

## 手动运行

```powershell
# 只检测，不安装（仍会发一条“试运行”微信，除非加 -NoNotify）
pwsh -File C:\Users\zjc20\.dsh\tools\winget-auto-update.ps1 -DryRun

# 真正升级
pwsh -File C:\Users\zjc20\.dsh\tools\winget-auto-update.ps1

# 只处理某个包（测试用）
pwsh -File C:\Users\zjc20\.dsh\tools\winget-auto-update.ps1 -OnlyId VideoLAN.VLC

# 只写日志，不发微信
pwsh -File C:\Users\zjc20\.dsh\tools\winget-auto-update.ps1 -DryRun -NoNotify
```

## 微信通知与 iLink 限制

- 优先调用 `wechat-bridge\send-media.mjs --text` 直发。
- **iLink 机器人只有在用户近期给它发过消息时才接受主动消息**（`context_token` 会过期，过期后返回 `ret=-2 prepare failed`，且没有免 token 的推送端点）。
- 直发失败时，脚本把结果写到 `wechat-bridge/.state/outbox/winget-auto-update.json`；桥接收到你下一条微信消息时，会用新鲜 token 自动补发（同一文件只保留最新一条，避免积压一堆旧结果）。
- 所以：**更新后如果微信没立刻收到，给机器人随便发一句话，积压结果会自动补发。** 想验证链路：先运行一次 `-DryRun`（会排队），然后在微信里给机器人发“测试”。
- 如果需要在长时间不碰微信的情况下也保证即时送达，需要再加一个真正支持主动推送的通道（企业微信群机器人 webhook / Server酱 SendKey 等）；当前没有配置。

## 限制

- 当前只覆盖 `winget` 源里能识别到的软件；不包含 Windows Update、驱动、Steam/Epic 游戏客户端内部更新、便携版软件。`msstore` 仍可通过 `sources` 加入，但会受证书固定校验、登录等限制。
- 个别安装器不支持静默安装或需要交互，会超时/失败并记录；不会自动重启电脑。
- 脚本以 `Highest` 运行，机器级安装不需要 UAC。用户范围安装的包若返回 `0x8A15007D`，会自动通过当前交互用户的 `explorer.exe` 令牌以普通权限重试；如果当前会话没有 `explorer.exe`（例如无人登录），只能记录失败。
- **2026-12-22 实测**：`pnpm.pnpm` 12.26.0 → 12.30.1 先被管理员上下文拒绝（`0x8A15007D`），随后普通用户权限重试成功，复查列表不再出现该项。
  但用户 PATH 更靠前的独立安装 `C:\Users\zjc20\AppData\Local\pnpm\bin\pnpm.cmd` 仍是旧的 12.14.0；winget 更新的是 `%LOCALAPPDATA%\Microsoft\WinGet\Packages\pnpm.pnpm_...\pnpm.exe`（12.30.1），两套 pnpm 需要另行统一 PATH。
- `msstore` 源在 winget v1.30.320 上遇到 `0x8A15005E`（证书固定校验不匹配当前微软证书链）；这是源端/客户端证书固定问题，不是 `winget` 源或本机网络故障。需要商店应用更新时优先用 Microsoft Store 应用。
- 个别安装器仍可能因安装技术不同（`0x8A15008E`）、安装器错误或需要交互而失败；脚本会记录并在下一次继续处理，不会自动重启电脑。
