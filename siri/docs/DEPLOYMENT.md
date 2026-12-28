# Siri 部署与体积说明（2.6）

这份文档回答两个问题：**现在这个项目有多大**，以及**怎样装到另一台 Windows 机台**。数字是 2026-12-29 Siri 2.6.0 打包后在本机实测的（未压缩大小；MiB 按 1024² 计）。

## 一、体积

| 部分 | 大小 | 说明 |
| --- | --- | --- |
| 可运行包 `dist\Siri-win32-x64\` | **约 378.6 MB**（397,007,847 bytes） | 可直接拷到别的机台运行；其中 Electron 运行时/Siri.exe 约 367.8 MB |
| └ 包内 `resources\app\` | **约 10.8 MB**（11,362,830 bytes） | Siri 自己的源码、样式、KWS 模型（5.2 MB）、生产依赖与补丁 |
| 源代码（含测试与 `docs\proofs` 验收截图） | 约 109 MB | `docs\proofs` 约占 92 MB（2.6 新增截图与历史证据）；纯程序/测试/脚本/模型约 17 MB |
| 开发依赖 `node_modules\`（只用于开发和打包，不用拷到新机） | 约 415 MB（415.4 MB） | Electron 44 / @electron/packager / Playwright 等 |
| 开发临时目录 `.tmp\`（测试产物，不用拷） | 约 988 MB | 含本机测试录音与隔离状态；**绝不进仓库** |
| 公开仓库 `siri/`（`github.com/zhangjiancai/zhangjiancai`） | 约 109 MB | 只含源码/测试/文档证据；不含依赖、dist、真实用户录音/特征 |

> 最小的“搬到另一台电脑就能跑”单位是 `dist\Siri-win32-x64` 整个文件夹（**约 378.6 MB**）。它不是单文件绿色 exe：Electron 运行时、`resources\app` 缺一不可。

## 二、别的机台需要什么

Siri 目前是**个人自用、无签名的 Electron 应用**；没有制作安装包/MSI，也还没有把全部外部依赖打进一个目录。因此新机除了拷贝 `dist` 外，还要满足：

1. **Windows 10/11 x64**，且登录后有一个可用的桌面会话（语音唤醒依赖麦克风与系统提示音；Windows 隐私设置里允许桌面应用使用麦克风）。
2. **Node.js 24（x64）** 安装到 `C:\Program Files\nodejs\node.exe`（或 PATH 中；也可用 `SIRI_NODE` 指向 `node.exe`）。Siri.exe 是 Electron，但 KWS、SenseVoice、TTS 的 worker 会用外部 `node.exe` 启动。
3. **DeepSeek Harness（DSH）源码/工作区**，默认找 `C:\Users\<用户>\deepseek-harness`；路径不同时设置环境变量 `SIRI_DSH_REPO`（或 `DSH_REPO_ROOT`）指向它。该工作区要已安装依赖并存在：
   - `packages\sdk\client\lib\index.js`（Siri 大脑通过 DSH SDK 启动 `siri` 桌面智能体预设与工具权限）；
   - `sherpa-onnx-node` 原生模块（本机实测位于 `packages\experimental\speech-to-text-sensevoice\node_modules\sherpa-onnx-node`，版本 1.13.8；也可用 `SIRI_SHERPA_NODE` 指定绝对路径）。KWS 与 SenseVoice 两个 worker 都依赖它；**没有这个模块，声学唤醒会回退且本地转写会失败**。
4. **DSH 登录态**：在目标机安装/登录 DeepSeek 账号，使 `%USERPROFILE%\.dsh` 有该机自己的登录态（不要把本机 `.credentials.yaml` 当公开文件传播；能登录就登录）。Siri 的问答、查资料、操作电脑都由 DSH 完成；没有登录时 Siri 可以启动/听唤醒，但 DSH 大脑会报离线/登录错误。
5. **SenseVoice 本地模型缓存**，默认在 `%USERPROFILE%\.dsh\speech-to-text\sensevoice\models`（本机约 **230.2 MB**）：
   - `sensevoice-onnx\model.int8.onnx`（约 228.15 MB）、`sensevoice-onnx\tokens.txt`、`silero\silero_vad.onnx`（约 1.72 MB）。
   - 可从本机这个目录复制到目标机的相同相对位置（模型大，是 STT 依赖）；或在目标机让 DSH 预热/下载缓存。可用 `SIRI_SENSEVOICE_MODEL`、`SIRI_SENSEVOICE_TOKENS`、`SIRI_SILERO_VAD` 覆盖路径。
   - KWS 自己的模型已随包（`resources\app\models\kws`，约 5.2 MB），不需要另装。
6. **可选：DOCK 渡口**。DOCK 是另一个独立项目（`D:\zjc20\Documents\deepseek\portal`，版本 2.0.0）；本次 Siri 包不包含 DOCK。新机只装 Siri 也能通过开始菜单/桌面快捷方式与托盘使用；若还需要 DOCK 的工具卡启停/唤出，要另行部署 DOCK 及其 `DSH-Siri` 任务。DOCK 不参与唤醒/学习/历史/短语/朗读逻辑，也不读写 Siri 的语音历史。

## 三、部署到新机（推荐步骤）

### A. 拷贝可运行目录

在本机把下面这些放到同一个目标根目录（例如 `D:\Apps\Siri\`），保持相对结构：

```
D:\Apps\Siri\
  assets\icon.ico                 # 可选：只影响快捷方式图标
  scripts\install.ps1
  scripts\uninstall.ps1
  dist\Siri-win32-x64\...          # 整个文件夹（约 378.6 MB）
```

也可以直接把 `dist\Siri-win32-x64` 复制过去后双击其中的 `Siri.exe` 临时运行；想要快捷方式/登录自启再用 `install.ps1`。

### B. 给新机装好外部依赖

按上面“二”的 2–5 项装好 Node.js 24、DSH（含登录态、依赖、`sherpa-onnx-node`）和 SenseVoice 模型缓存。若 DSH 不在默认路径，设置**用户环境变量** `SIRI_DSH_REPO`（只想临时试可当前 PowerShell `$env:SIRI_DSH_REPO='D:\path\to\deepseek-harness'` 后启动）。如果 `node.exe` 不在默认位置，设置 `SIRI_NODE`。

### C. 注册快捷方式 / 登录自启

```powershell
cd D:\Apps\Siri
pwsh -File scripts\install.ps1                          # 开始菜单 + 桌面快捷方式；注册 DSH-Siri（默认停用）
pwsh -File scripts\install.ps1 -EnableTask -StartNow     # 可选：启用登录 8 秒后静默自启并立即启动
```

`install.ps1` 要求当前用户能注册计划任务 `DSH-Siri`（普通登录用户即可；任务用当前用户 Interactive）。如果想直接运行：执行 `dist\Siri-win32-x64\Siri.exe`。

### D. 首次启动检查

1. 允许 Windows 麦克风权限；确认托盘有 Siri 图标。
2. 打开 Siri 设置：选合适朗读驱动（新机可能没有 `Microsoft Huihui Desktop`；本机语音列表是实机枚举的，可改选已安装的本机音色或「仅在线神经」/自动）。
3. 在设置里先试「让 Siri 学我的叫法」（至少 3 句、2 种情况；样本太杂时会显示“差异较大”而不启用个人门控，继续用通用唤醒）。**语音历史默认开**，数据在目标机 `%APPDATA%\Siri\voice-history`，只在本机；可在设置或托盘打开/关闭/清空（详见主 README 2.6 章节）。
4. 确认日志 `%APPDATA%\Siri\logs\kws.log` 有 `KWS ready`；`main.log` 有 `Siri 2.6.0 starting`；`~\.dsh` 登录有效后 `brain.log` 有“Siri大脑已就绪”。

### E. 可选：迁移个人数据

Siri 的设置/个人声学特征/日志都在 `%APPDATA%\Siri`。如果希望新机沿用同机主设置，可在关闭 Siri 后复制 `state.json`（或整个 `%APPDATA%\Siri`）；其中 `kwsProfile.personal` 是声学特征（不是原始录音），`voice-history` 是**原始唤醒词与指令 WAV**，只适合在本人可信设备间迁移，**不要上传公开仓库/发给别人**。历史文件同样在 `%APPDATA%\Siri\voice-history`，不需要时可不带。

## 四、开发机重建（可选）

如果新机有源码并想自己打包：

```powershell
cd D:\path\to\siri
npm install
node node_modules\electron\install.js        # 仅当缓存中没有 Electron 44.11.5 runtime zip
npm run package                               # 需要 npm 生产依赖树；产出 dist\Siri-win32-x64\Siri.exe
npm run test:settings                         # 可选自检
```

打包不会重新下载 Electron：它从本机 `node_modules` 与 Electron 下载缓存组装运行时；`resources\app` 内只放生产依赖。

## 五、已知限制与排查

- **没有正式安装器**：目前是“拷贝目录 + 脚本注册快捷方式/任务”。新机路径与账号不同时，必须保证 `SIRI_DSH_REPO`/`SIRI_NODE`/DSH 登录/模型缓存正确，否则会出现“能打开但大脑离线”或“唤醒回退旧 ASR/转写失败”。
- **远程桌面（RDP）**：若使用 Remote Audio，只有远程会话开启音频重定向时才有可用音频端点；麦克风/扬声器可能在设备切换时短暂中断。请在本机或稳定音频端点上验证。
- **Edge TTS** 需联网；离线用本机 SAPI。若目标机缺少中文语音，请挑一个已安装的音色或只选在线神经（但断网不朗读）。
- **DSH 权限**：Siri 的 `siri` 预设会以全权限运行 PowerShell/文件等工具（见 README 隐私边界）；只部署在自己的可信机台，不要把 DSH 登录态或 `.dsh` 目录分享给他人。
- 任何时刻都不应把 `%APPDATA%\Siri\voice-history`、`state.json`、`.tmp`、`.dsh` 凭据、`portal\data\access-key.txt` 提交/上传。
