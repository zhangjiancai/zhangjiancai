# DSH Windows 运维脚本备份

这是本机 DeepSeek Harness（DSH）周边运维脚本的备份，位于统一仓库 `zhangjiancai/zhangjiancai` 的 `dsh-windows-tools/` 文件夹。原始位置在 `%USERPROFILE%\.dsh\tools\`；大部分脚本默认以该目录为 `$PSScriptRoot` 查找同目录文件或 `LaunchHidden.exe`。

## 文件与用途

| 文件 | 用途 |
| --- | --- |
| `start-web.ps1`、`install-web-task.ps1`、`switch-web-hidden.ps1`、`switch-web-lan.ps1`、`update-web-url.ps1`、`loopback-mirror.mjs`、`web-secure-context-probe.mjs`、`run-web-hidden.vbs` 等 | DSH Web GUI 本地启动（内存诊断/调优参数）、计划任务注册、隐藏实例切换、局域网开关、URL/token 追踪、回环镜像与安全上下文探测。 |
| `auto-update-dsh.ps1`、`install-auto-update-task.ps1`、`auto-update-dsh.json`、`run-auto-update-hidden.vbs`、`run-update-url-*.vbs` | DSH 自动更新与 URL watcher 启动包装。默认配置为每周一 10:30 无人值守（`-Scheduled -NoConfirm`）：检查上游 `master`、重放本地补丁、安装依赖、编译、冒烟测试、自动重启 Web GUI 并验证；重启失败回滚并微信通知。与 `DSH-Winget-AutoUpdate`（周一 09:30）统一归渡口 DOCK“自动更新”工具的总开关管理。 |
| `lan-tls/gen-certs.ps1`、`lan-tls/proxy.mjs` | 局域网 HTTPS 入口：生成自签 CA/服务器证书、Node 反代（3443 → 3080）。生成的 `*.pem/*.cer` 与私钥不入库，需在本机重新生成。 |
| `cam-send.ps1` | 摄像头连拍取最亮帧并经微信桥接发送；参数 `-NoSend`、`-Burst`、`-Out`、`-MinLuma`、`-DeviceMatch`，退出码 2/3/4 分别表示无彩色摄像头/全黑/发送失败。 |
| `dell-thermal.ps1` | Dell 散热/电源模式切换（计划任务 `Dell-Thermal-Quiet` / `Dell-Thermal-Ultra`）。 |
| `hang-report.ps1`、`scheduled-hang-report.ps1` | 只读收集死机/重启证据并生成报告；后者供一次性计划任务 `DSH-PC-Hang-Report` 使用。 |
| `rdp-keeper-ctl.ps1` | WSL RDP keeper（旧 `DSH-RDP-Keeper`，已停用）的按需控制。 |
| `tune-autostart.ps1`、`tune-extras.ps1` | 本机开机自启/后台服务调优；内嵌本机服务清单，运行前先阅读脚本说明。 |
| `patches/` | `0001-inspector-windows-reserved-ports.patch`（Windows 保留端口 EACCES 时 inspector 继续试下一个端口）；`0002-local-customizations.patch`（CUA `autoApprove` 无人值守批准并跳过新版首次提示、子智能体模型全选/取消全选及测试文档）；`managed-commits.txt` 为旧登记清单。`0002` 缺失或冲突时更新器会恢复旧 HEAD 并在编译前失败，不会丢弃本机定制。 |

## 未包含 / 同仓库的其他文件夹

- `winget-auto-update*` 在同仓库 `winget-auto-update/`；`LaunchHidden` 在 `launchhidden/`；`SupportAssistControl` 在 `supportassist-control/`；微信桥接在 `wechat-bridge/`；UPS 监听在 `mijia-ups/`。
- 不包含：DSH 本体源码与登录凭据（`%USERPROFILE%\.dsh\.credentials.yaml`）、DSH 运行日志、`*.bak-*`、`web-lan.flag` 等运行态文件、已生成的 TLS 私钥/证书，以及 DSH 自身 `node_modules`。

## 恢复提示

1. 在新机器安装 DSH（`C:\Users\zjc20\deepseek-harness` 或对应目录）、PowerShell 7、Node.js、.NET 10 SDK（CUA 需要）等本体依赖。
2. 将本仓库脚本复制到 `%USERPROFILE%\.dsh\tools\`；`lan-tls\gen-certs.ps1` 按需运行重新生成本机证书并安装 CA。
3. 从同仓库的 `launchhidden/` 文件夹恢复 `LaunchHidden` 并编译到 `~\.dsh\tools\LaunchHidden\bin\LaunchHidden.exe`，再运行 `install-web-task.ps1` 或 `install-auto-update-task.ps1` 等注册任务。计划任务的动作里可能写有原用户名路径，换用户名/路径后需用安装脚本重建。
4. `patches\` 必须与脚本一起恢复（尤其 `0002-local-customizations.patch`）；DSH 仓库正由脚本更新时不要把补丁移到别处。运行 `pwsh -File install-auto-update-task.ps1 -DryRun` 可预览下一次时间，`-Status` 查看注册结果；不要随意 `-Start`，它会真正更新并重启 DSH。上游改动碰到本地补丁时应重放并重新导出补丁（DOCK README“自动更新与每周 DSH 更新”节）。
5. 这些工具的操作入口、状态口径与开关以渡口 DOCK 的 README 为准；修改脚本后请同步本备份。

## 0.4.0-alpha.1 迁移备注（2026-12-25）

- `~/.dsh/profiles/web/cordis.patch.yml` 里的 `cot-translation.config.provider` 原本是 `deepseek-account`，新版按 `auxiliary-models` 升级指南改为 `llm`；更早的 profile 备份在 `~/.dsh/backup/pre-weekly-update-20261225-0025/`。此变更只影响可选“思考过程翻译”插件；新版临时实例在 3199 端口已实测无告警并可正常返回首页。以后从旧版回滚到 0.3.0-rc.2 时如继续使用翻译，需要把这一项改回 `deepseek-account`。
- **正式升级已成功（2026-12-25 20:46:52）**：`DSH-Auto-Update` 手动提前执行，17 分钟完成 0.3.0-rc.2 → 0.4.0-alpha.1，9/9 build gate 通过；新本地补丁提交 `bcbdde98fc`。重启后 CUA/子智能体/inspector 相关 Vitest 209 项和 DOCK 26 项通过，CUA 在当前新版实机可枚举应用。预重启冒烟时旧 `dsh-cua-windows.exe` 占用 native 文件会让冒烟临时实例报 cua-windows 未激活，重启后正式实例正常；不要为此手工杀正在服务的 CUA 进程。详见 DOCK README 第 16 节。
