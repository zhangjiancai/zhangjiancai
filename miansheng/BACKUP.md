# 备份说明

这是 **眠声（MianSheng）1.2.1** 的源码备份，位于统一仓库 `zhangjiancai/zhangjiancai` 的 `miansheng/` 文件夹：PWA 前端（含极简 `simple.css`）、`src/`（含睡眠窗口到点自动开始、本地声音模型、可信度、异响汇总、微信 PNG 与摘要、每日早间手表睡眠报告）、测试、工具脚本、截图、演示音频与启动/HTTPS 脚本。

未入库（见 `.gitignore`）：`node_modules/`、`logs/`（含微信出站副本与早间报告状态/日志/PNG）、`*.log`、`*.pid`、`.certs/`（证书与私钥）、`integration.json`（本机集成路径）、临时文件。真实用户数据、模型样本、微信桥 `.state`/token 与未配对信息保存在浏览器或本机，不在 Git 仓库。恢复：按 [README.md](README.md) 的快速开始运行 `start-sleep.cmd`；手表/米家/微信桥分别依赖相邻的 `deskclock` 与本机已登录的 `wechat-bridge`；按需重新生成本机证书并填写 `integration.json`（微信桥路径也可用 `WECHAT_BRIDGE_DIR` 指定）。早间报告计划任务可用 `powershell -File tools\install-morning-report-task.ps1 -At 09:00` 重建（需要本机存在 `~\.dsh\tools\LaunchHidden\bin\LaunchHidden.exe`，脚本可改路径）。
