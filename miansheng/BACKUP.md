# 备份说明

这是 **眠声（MianSheng）** 的源码备份，位于统一仓库 `zhangjiancai/zhangjiancai` 的 `miansheng/` 文件夹：PWA 前端、`src/`、测试、工具脚本、截图、演示音频与启动/HTTPS 脚本。

未入库（见 `.gitignore`）：`node_modules/`、`logs/`、`*.log`、`*.pid`、`.certs/`（证书与私钥）、`integration.json`（本机集成路径）、临时文件。真实用户数据保存在浏览器/本机，不在 Git 仓库。恢复：按 [README.md](README.md) 的快速开始运行 `start-sleep.cmd`，按需重新生成本机证书并填写 `integration.json`。
