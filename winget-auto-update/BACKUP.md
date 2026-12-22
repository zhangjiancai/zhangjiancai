# 备份说明（zhangjiancai/zhangjiancai 的 winget-auto-update 文件夹）

这是 **winget 自动更新**（计划任务 `DSH-Winget-AutoUpdate`）的源码与配置备份，存放在统一仓库 `zhangjiancai/zhangjiancai` 的 `winget-auto-update/` 文件夹。

- 已包含：主脚本 `winget-auto-update.ps1`、普通用户重试助手、`winget-auto-update.json`（当前周期/来源/排除项/超时等）、任务安装脚本 `install-winget-update-task.ps1`、旧版回退用 `run-winget-update-hidden.vbs`、说明文档 `README.md`（来自 `winget-auto-update.md`）。
- 未包含：日志 `~/.dsh/logs/winget-update-*.log`、最近结果 `winget-update-last.json`、`winget-manual.json`、outbox。它们由运行产生，不入库。
- 恢复：把本目录文件复制到 `C:\Users\zjc20\.dsh\tools\`（保持脚本所在目录关系）；确保 `LaunchHidden.exe` 已按 `launchhidden` 仓库恢复；在新机器上以当前用户运行 `pwsh -File C:\Users\zjc20\.dsh\tools\install-winget-update-task.ps1` 重建计划任务。先运行 `winget-auto-update.ps1 -DryRun -NoNotify` 做试运行。
