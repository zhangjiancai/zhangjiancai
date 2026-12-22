# AutoClick · 抢票助手 v0 原型

这是一个 Android 无障碍自动点击原型，用来验证按指定毫秒时刻点击、定时刷新和按文字智能点击的可行性。

- 原理与设计：[docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md)
- 模拟器实测：[docs/RESULTS.md](docs/RESULTS.md)
- 源码：`android/app/src/com/zjc/autoclick/`；构建脚本：`android/build.ps1`
- 可安装测试包：`dist/AutoClick-v0.2-test.apk`（旧版 v0.1 也在 `dist/`）
- 验证工具：`tools/analyze.mjs`、`tools/verify.ps1`

> 这是验证原型，不是生产级抢票软件；只用于自己的设备和测试页面。截图在 `shots/`，实验输出中的相机选购报告、价格抓取临时文件等不属于本工具，未纳入备份。

备份说明：`android/build/` 中间产物与 `debug.keystore` 未入库；重新构建请按 `android/build.ps1` 和项目说明准备本机 Android SDK。
