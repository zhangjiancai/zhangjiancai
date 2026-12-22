# 备份说明（zhangjiancai/zhangjiancai 的 dexcast 文件夹）

这是 **DexCast**（Note20 无线 DeX → Windows 中继 → Mate X2 显示/触控）的源码与恢复备份，存放在统一仓库 `zhangjiancai/zhangjiancai` 的 `dexcast/` 文件夹。

- 已包含：`README.md`、`docs/`、根目录服务/启停脚本、`portal-settings.json`、`relay/` 中继源码与 package 清单及测试素材、`android/` 接收端源码与 `build.ps1`、`android/build/dexcast.apk`、`tools/dexter-src/`、`tools/porttest.mjs`。
- 未包含（见 `.gitignore`）：`node_modules/`、`relay/node_modules/`、所有日志、`probe/` 与 `.probe/` 实验抓取、大型第三方二进制 `tools/SamsungDeXSetupWin.exe` / `tools/scrcpy/` / `tools/scrcpy-win64-*.zip`、Android/Gradle 构建中间产物和 `local.properties`。
- 恢复：
  1. 在 `relay/` 执行 `npm install`（`package-lock.json` 已保留）。
  2. 按 README「环境（本机）」重新安装第三方组件：scrcpy 3.3.3（仅用 `scrcpy-server` 和 adb）以及 Windows 上的 DeX/无线显示相关组件；原 `tools/` 下的安装包未入库。
  3. 接收端 APK 可直接用 `android/build/dexcast.apk`；重新构建按其 `android/README.md` 与 `android/build.ps1`。
  4. 按 README 运行 `install-dexcast-service.ps1` 或 `start-dexcast.ps1` 重建服务和开机自启。
