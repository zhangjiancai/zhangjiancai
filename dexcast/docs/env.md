# 本机环境速查（2026-10-31 最终版）

## 最终架构（DexCast v2，Mate X2 局域网直连）
```
Note20 Ultra --Wi-Fi 无线 DeX--> Windows 无线显示接收端
                                     |
                             PC 中继（Node.js，监听 0.0.0.0:27183/27184）
                                     |
                    局域网 TCP（Mate X2 直连 192.168.31.102，无需 adb）
                                     v
                             Mate X2 上的 DexCast App
```
- Note20：**无线 adb** `192.168.31.158:38313`（Wi-Fi，必须；用于触发 DeX + scrcpy 抓画面/触控注入）
- Mate X2：**appa 直连 PC IP**，数据通道不用 adb；adb 只在可用时用于安装/唤醒/启动 App（`-NoMateX2Adb` 可关）
- Windows 可选功能 **Wireless Display**（`App.WirelessDisplay.Connect`）已安装并作为 Miracast 接收端
- 防火墙已放行 TCP 27183/27184（规则名 `DexCast Relay 27183-27184`，profile=private,domain）

## 设备
- **Mate X2（接收端）**：Huawei TET-AN50，HarmonyOS 12 / Android 12 (SDK 31)，屏幕物理 2480x2200。USB adb serial = `HSX0222817001610`；Wi-Fi IP = `192.168.31.226`（另有 legacy 无线 adb `192.168.31.226:5555`）。
- **Note20 Ultra（DeX 源）**：Samsung SM-N9860，Android 13 / One UI 5.1，serial `R5CN81APA2X`，无线 adb `192.168.31.158:38313`。
- PC 局域网 IP：`192.168.31.102`（Wi-Fi 2）；另有热点 `192.168.137.1`。
- Windows 代理：`127.0.0.1:7897`。

## 工具
- ADB：`C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe`（不在 PATH）
- Android SDK：`C:\Users\zjc20\AppData\Local\Android\Sdk`
  - build-tools：`34.0.0`、`35.0.0`、`36.1.0`（含 aapt2 / d8 / apksigner / zipalign）
  - platforms：`android-34`、`android-36`（android.jar）
- JDK 17：`C:\Users\zjc20\.jdks\jdk-17\jdk-17.0.19+10`（含 java/javac/keytool；未写入 PATH）
- Node v22.23.4，npm registry 可用（`https://registry.npmjs.org/`）
- Python：`C:\Python314\python.exe`
- scrcpy 3.3.3：`dexcast\tools\scrcpy\`（只用 `scrcpy-server`，中继自己实现协议客户端）
- ffmpeg（备用视频源）：`dexcast\relay\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe`
- 无 gradle / Android Studio（Android App 用 `android\build.ps1` 的 aapt2+javac+d8+apksigner 流程构建）

## 常用命令
```powershell
$adb = "C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe"
& $adb devices -l
& $adb -s 192.168.31.158:38313 shell dumpsys desktopmode   # 看 DeX 状态/display
& $adb -s HSX0222817001610 shell wm size
& $adb -s HSX0222817001610 exec-out screencap -p > shot.png
# 一键启动/停止
cd D:\zjc20\Documents\deepseek\dexcast
powershell -ExecutionPolicy Bypass -File .\start-dexcast.ps1 -NoWait
powershell -ExecutionPolicy Bypass -File .\stop-dexcast.ps1
```

## 注意
- DeX 启动要求 Note20 **解锁亮屏**；Mate X2 锁屏/折叠时 App 拿不到 Surface。
- 无线 DeX 断开后 `mState` 会回到无 WIRELESS_DEX 状态；`mDesktopDisplayId=2` 是 DeX 桌面显示 id。
- NOTE：旧的「adb reverse + 127.0.0.1」方式仍可用（调试回退），但正式链路是 Mate X2 直连 PC 局域网 IP。
