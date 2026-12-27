# 备份说明

这是 **眠声（MianSheng）1.3.0** 的源码备份，位于统一仓库 `zhangjiancai/zhangjiancai` 的 `miansheng/` 文件夹：PWA 前端（含极简 `simple.css`）、`src/`（含后台自动守夜、本地声音模型、可信度、异响汇总、微信 PNG 与摘要、每日早间手表睡眠报告、声音报告与手表记录合并）、测试、工具脚本、截图、演示音频与启动/HTTPS 脚本。

未入库（见 `.gitignore`）：`node_modules/`、`logs/`（含微信出站副本、早间报告状态/日志/PNG，以及 `background/` 下的作息设置、守护状态、待导入报告/片段、只增不随 ack 删除的归档 `archive/`、日志和专用 Chrome profile）、`*.log`、`*.pid`、`.certs/`（证书与私钥）、`integration.json`（本机集成路径）、临时文件。真实用户数据、模型样本、微信桥 `.state`/token 与未配对信息保存在浏览器或本机，不在 Git 仓库。

恢复：按 [README.md](README.md) 的快速开始运行 `start-sleep.cmd`；手表/米家/微信桥分别依赖相邻的 `deskclock` 与本机已登录的 `wechat-bridge`；按需重新生成本机证书并填写 `integration.json`（微信桥路径也可用 `WECHAT_BRIDGE_DIR` 指定）。早间报告计划任务可用 `powershell -File tools\install-morning-report-task.ps1 -At 09:00` 重建（需要本机存在 `~\.dsh\tools\LaunchHidden\bin\LaunchHidden.exe`，脚本可改路径）。

后台守夜任务用 `powershell -File tools\install-background-watch-task.ps1 -Bedtime 01:00 -Wake 08:30 -Start` 重建（登录自启 + 每 5 分钟看门狗，Interactive 当前用户，不需要管理员）。它依赖本机 Node、Chrome/Edge、默认麦克风和眠声 8778 服务，并随渡口 DOCK 启动的眠声服务一起可用；详见 README 4.1。恢复后如浏览器里已有作息，打开眠声页面会自动同步到 `logs\background\settings.json`，也可用 `node tools\background-config.mjs --bedtime HH:mm --wake HH:mm --enabled on` 直接设置。
