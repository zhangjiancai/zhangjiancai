# 灵犀 LINGXI

> 不是另一个聊天窗口。是一颗住在 Windows 屏幕边上的活光灵珠，听得见你，也接得上 DeepSeek Harness。

灵犀是一套 Windows 桌面语音助手：点击开始菜单里的 **灵犀**，一点星火从开始按钮上方亮起，化作一颗流动的玻璃光珠，轻轻飞到屏幕右上角停驻。点它、按热键或点托盘，心语幕便从珠底如丝般展开。这里没有标题栏、任务栏按钮和常规方框——大多数时候，它只是一颗会呼吸、会望向你的光。

![灵犀 · 心语幕对话](docs/proofs/07-conversation.png)

---

## 现在就能用

| 入口 | 说明 |
| --- | --- |
| 开始菜单 → **灵犀** | 完整启动仪式：从开始按钮旁诞生，飞到屏幕右上角 |
| 桌面 **灵犀** 快捷方式 | 同上 |
| 任务栏托盘光珠 | 左键唤出 / 收拢；右键菜单含新对话、自动朗读、从开始菜单重新浮现、退出 |
| `Ctrl + Alt + L` | 全局唤出 / 收拢心语幕 |
| `Ctrl + Alt + Space` | 备用全局热键 |
| 渡口 DOCK → **灵犀** | 唤出 / 状态 / 自启管理，见下文 |

> 若灵犀正在运行，再从开始菜单点一次 **灵犀**（或 DOCK 的「唤醒灵犀」），不会打开第二个窗口，而是重新播放「从开始菜单浮出来」的完整动画。

### 和它相处

- **点一下光珠**：展开「心语幕」。之后可以直接打字，也可以点麦克风说话。
- **麦克风**：点击一次开始聆听；说完停顿约 1 秒会自动收尾，也可以再点一次结束。录音先在本机用 SenseVoice 转成文字，再交给 DSH 回答。
- **朗读**：回答会自动用自然中文神经语音读出，灵珠随真实播放振幅发光、搏动。点「朗读·开/关」可静音；点麦克风或按 `Esc` 可打断朗读。
- **Enter** 发送，**Shift + Enter** 换行，**Esc** 收拢；点到其他窗口时心语幕也会自行退场。
- **拖动光珠**：按住光珠拖动可换位置，松手后贴回安全区域；下次启动记得它。
- **新对话**：心语幕或托盘菜单里的「新对话」会清空当前上下文，并开启一个新的 DSH 会话。
- **自动朗读**：可随时在心语幕或托盘开关，状态会持久化。

---

## 它特别在哪

### 一颗真的在“活”的灵珠

- 高 DPI Canvas 逐帧绘制：深空玻璃珠体、虹彩边缘、三层流动能量丝、星核、镜面高光与微尘。
- 待机时是会呼吸的活物：呼吸节律带轻微自然漂移，能量丝缓缓折叠，偶尔望向鼠标的方向，不机械、不匀速。
- 不同内在状态长出不同动作：**聆听** 时声纹牵动光晕；**思考** 时能量收拢成高速星环；**说话** 时暖白核随语音振幅绽开；**出错** 时收敛成柔和琥珀。
- 诞生：0 → 一点星火 → 花瓣般的能量丝层层舒展 → 带回弹地落定；随后受 `landed` 触发一圈收束涟漪。
- 拖动时会像液态珍珠一样拉长、倾斜，松手回弹；悬停有磁吸与亮起；面板展开 / 收拢是柔软的不对称过场而不是窗口显隐。
- 支持 `prefers-reduced-motion` 降级，同时保留键盘焦点与 aria-live 状态播报。

### 心语幕不是聊天窗口

- 有机轮廓的深色半透明薄幕，不是常规矩形；它通过几缕灵气丝“长”在灵珠下方。
- 没有标题栏、标准按钮、任务栏条目；窗口整体透明、永远置顶，却只在光珠和心语幕实际可见的范围内接收鼠标。
- 其余透明区域全部 **点击穿透**：光珠停在屏幕边缘时，不挡下面的浏览器、桌面或任何软件。
- 文字会像墨落入水中一样逐字显现；底部声纹随聆听实时起伏，播放朗读时灵珠与声纹同步。

### 真的连上了 DSH

- 通过 DeepSeek Harness 官方 SDK 启动独立 `sdk-preset` 运行时，固定使用随发行版交付的 **chat 预设**：只带人设与 `web_search` / `web_fetch`，没有终端、文件、电脑操作工具，不会因为闲聊碰到你的文件。
- 默认 `provider: deepseek-account`、`model: deepseek-flash`，共用你本机 `~/.dsh` 的登录态；无需额外 API Key。
- 启动时预先唤醒 DSH，后续提问直接使用同一运行时；同一 `sessionId` 续聊并持久化，重开灵犀仍记得上一场对话。
- DSH 的会话历史仍写入本机 `~/.dsh/sessions`，与 Web GUI、微信桥接的会话分开，互不干扰。
- 正在思考时改口或取消，旧会话会作废，下一条问题自动开启新会话——这样 DSH 不会把已经取消的长问题补答出来；正常关闭再打开则继续原会话。
- 断网、模型忙、登录失效等错误都会转成柔和的中文提示，不会弹出系统错误框。
- 时间、日期、问候、自我介绍等极少数问题由壳内即时回答（约 0.24 秒），不消耗 DSH；其余全部交给 DSH。

### 语音

- **听**：本机 SenseVoiceSmall（INT8 ONNX）与 Silero VAD，复用 DSH 已缓存的模型和 `sherpa-onnx-node` 原生运行时。音频只在内存中流转，不上传云端。模型加载约 3–4 秒（应用启动后在后台预热），短句识别通常 0.1–0.3 秒。
- **说**：默认 `zh-CN-XiaoxiaoNeural` 自然中文女声（微软 Edge 朗读服务，需要联网；只发送最终要朗读的回答文本）。网络不可用或超时会自动回退到本机 Windows 语音（System.Speech）。可在代码配置中改 `state.json.voiceName`。
- 麦克风权限由 Electron 只授予灵犀自身窗口；若系统麦克风被禁用/被其他独占程序占用，心语幕会温和提示，可继续打字。

> 隐私边界：问题与回答会按你现有 DSH 配置发送给 DeepSeek；只有朗读阶段会把回答文本发送给微软语音服务，关闭「自动朗读」即可完全避免这一步。语音识别始终本地完成。

---

## 架构一眼看懂

```text
开始菜单 / 桌面快捷方式 / DOCK
                │
                ▼
   Lingxi.exe（Electron 透明置顶窗 · src/main.cjs）
   ├─ 窗口飞行、点击穿透、托盘/热键、单实例、配置
   ├─ src/renderer/        ← 活光灵珠 Canvas + 心语幕 + WebAudio
   ├─ src/brain.mjs        ← 普通 Node 子进程，DSH SDK stdio JSON
   │      └─ DeepSeekHarness → dsh --profile sdk-preset（chat 预设）
   └─ src/voice/stt-worker.mjs ← 普通 Node 子进程，SenseVoice ONNX
          └─ src/voice/tts.mjs  被主进程动态加载（Edge TTS + 离线回退）
```

主进程负责“形体与边界”，渲染层负责“生命与表情”，DSH、STT 子进程都走普通 Node（避免 Electron ABI 问题）与行分隔 JSON 协议。

### 目录

| 路径 | 内容 |
| --- | --- |
| `src/main.cjs` / `src/preload.cjs` | 桌面壳、窗口几何与起飞、命中图、点击穿透、托盘、热键、IPC、大脑 / 语音调度 |
| `src/renderer/` | `index.html`、`style.css`、`app.js`、`orb.js`、`voice.js`、`mock.js`、`API.md`、`pcm-worklet.js` |
| `src/brain.mjs` | DSH SDK 会话桥：预热、排队、续聊、恢复、取消、超时 |
| `patches/lingxi-chat.patch.yml` | `sdk-preset` 的启动补丁：选 chat 预设并替换为「灵犀」人设 |
| `src/voice/` | `stt-worker.mjs`、`stt.mjs`、`tts.mjs`、`wav.mjs`、`retry.mjs`、`speak-fallback.ps1` |
| `assets/` | 应用与托盘图标（PNG / ICO） |
| `scripts/` | `package.mjs` 打包、`install.ps1` 安装、`uninstall.ps1` 卸载、图标生成 |
| `tests/` | 大脑、语音与联调证据（见各目录 `RESULTS.md`） |
| `docs/proofs/` | 真机与视觉稿截图 |

### 关键几何与行为

- 折叠窗 240×240，光珠中心在屏幕坐标 `anchor`；展开窗 520×700，向上向左延展但光珠中心不动。默认 `anchor = workArea 右上向内 (120,120)`，可拖动并持久化。
- 光标由主进程约 35Hz 轮询，用渲染层上报的命中图（光珠圆 + 心语幕矩形）切换 `setIgnoreMouseEvents`；窗口不在前台时也能保持光珠 click-through 的精确边界。
- 启动时窗口位于开始按钮上方，先由渲染层完成星火诞生，主进程再用 1.75 秒的缓出曲线 + 26px 向上弧线把光珠送到右上角；落定时通知渲染层发出收束涟漪。
- 渲染层先播约 300ms 收拢动画再请求主进程缩窗；主进程等 380ms 才缩，不会把动画腰斩。点到其他窗口时由 `blur` 触发收拢。
- 收起时键盘焦点退出光珠，不抢你正在使用的软件；再次点击光珠或按热键才重新聚焦输入框。

---

## 构建与安装

前置条件（本机已满足）：Windows 10/11 x64、Node.js 24、本机 DSH 源码及 `~/.dsh` 登录态、`~/.dsh/speech-to-text/sensevoice` 已缓存的 SenseVoice 模型。

```powershell
cd D:\zjc20\Documents\computer\lingxi
npm install
node node_modules\electron\install.js      # 仅当 Electron 运行时尚未落盘
npm run package                            # → dist\Lingxi-win32-x64\Lingxi.exe
pwsh -File scripts\install.ps1             # 开始菜单 + 桌面快捷方式；注册 DSH-Lingxi（默认停用）
pwsh -File scripts\install.ps1 -EnableTask -StartNow   # 可选：启用登录静默自启并立刻启动
```

- 卸载：`pwsh -File scripts\uninstall.ps1`（保留设置与日志）；`-Purge` 同时删除 `%APPDATA%\Lingxi`。
- 开发调试：`npm start`（直接跑 Electron 壳）；`npm run test:e2e`、`npm run test:memory`、`npm run test:packaged` 可重跑真机联调（需先完成语音模型/DSH 登录准备；`test:packaged` 需要先打包）。
- 状态与日志：`%APPDATA%\Lingxi\state.json`、`%APPDATA%\Lingxi\logs\`（`main.log`、`brain.log`、`stt.log`、`renderer.log`）。测试可用 `LINGXI_STATE_DIR` 重定向。
- 本机 DSH 路径可用 `LINGXI_DSH_REPO` 覆盖；Node 路径可用 `LINGXI_NODE` 覆盖。语音组件默认读取 `~/.dsh/speech-to-text/sensevoice/models`，可用 `LINGXI_SENSEVOICE_MODEL` 等环境变量覆盖。

### 渡口 DOCK

渡口 DOCK 已接入第 10 件工具 **灵犀**（`id: lingxi`）：工具卡可唤出/查看正在运行状态，服务页显示进程与登录自启状态；电源开关 ON = 启用 `DSH-Lingxi` 并启动，OFF = 停用登录自启并只结束灵犀自己的进程。详细接口与验证见 `D:\zjc20\Documents\deepseek\portal\README.md` 的「灵犀 LINGXI」一节。

![渡口 DOCK 中的灵犀工具卡](docs/proofs/dock-lingxi-running.png)

线上实测（2026-12-27，DOCK 1.5.0）：点 DOCK 的「启动灵犀」→ 4 个 Electron 进程出现且日志完成起飞/落定；再点「唤出灵犀」→ 起飞落定次数 +1（单实例重新浮现）；总开关 OFF → `Lingxi.exe` 与大脑/语音子进程全部退出、任务 Disabled；总开关 ON → `DSH-Lingxi` 启用并经任务静默停靠启动、自启状态启用。所有动作均写入 DOCK 审计，`/api/dashboard` 为 10 工具 / 10 服务，测试 28/28。

---

## 排障

| 现象 | 看这里 |
| --- | --- |
| 光珠在，但状态点一直「正在醒来」或回答报登录失效 | 查看 `logs\brain.log`；确认 DSH Web GUI 可用且账号已登录；在托盘/心语幕点新对话后重试，或重启灵犀 |
| 第一次回答很久 | 冷启动 DSH 需要约 10–20 秒；状态点变亮后再问会快得多。本机负载高时会更慢 |
| 没有听见我说话 | 系统设置 → 隐私 → 麦克风允许桌面应用；确认默认输入设备可用；观察底部声纹是否起伏；`logs\stt.log` 有加载错误时检查模型文件是否完整 |
| 回答有文字但没声音 | 自动朗读是否被静音；联网 Edge TTS 失败会自动退回本机语音，若本机语音也失败会在心语幕显示小声纹提示；详见 `logs\main.log` |
| 光珠挡住鼠标点击 | 命中区仅限光珠周围 98px 半径与展开后的心语幕；若异常，按 `Ctrl+Alt+L` 收起或在托盘退出重启 |
| 从开始菜单再次点没有动画 | 需要现有灵犀进程仍在运行，单实例会把第二次启动变成「重新从开始菜单浮现」；若第一次已经退出，则本来就是完整启动 |
| 拖动范围有限 | 光珠被限制在能容纳整块心语幕的安全区内，避免展开后被屏幕边缘裁切 |

---

## 验证与证据

以下均为 2026-12-27 在本机完成的真实测试；`docs/proofs/` 同时包含设计稿与 Electron 真机透明窗截图。

### 真机全链路（Electron + 真 DSH + 真语音模型）

`node tests/e2e/full.mjs` 一次运行串联了：

1. 启动：窗口从开始按钮上方出现 → 星火诞生 → 1.75s 缓出弧线飞到右上角；
2. DSH 后台预热约 **17.3s**（STT 约 4.5s 就绪，先于人能开口）；
3. 点灵珠展开 520×700 心语幕，界面布局 472×512，上报命中区；
4. 「现在几点」→ 0.24s 本机即答「下午好，现在是 16 点 18 分。」；
5. 「用一句话介绍杭州，不超过三十个字。」→ 真 DSH **5.37s** 回答「杭州是浙江的省会，以西湖美景和千年宋韵闻名，自古就是人间天堂。」；
6. 回答后自动朗读进入 `speaking`，声纹与灵珠随 WebAudio 实时振幅响应；
7. 续问「那里最适合什么时候去？」→ **0.87s**，正确接住「杭州」上下文；
8. Chromium 假麦克风播放中文语音夹具「中国的首都是哪里？」→ 本机采集、VAD 自动收尾（约 2.7s）→ SenseVoice 原文转写「中国的首都是哪里？」→ DSH 回答「中国的首都是北京。」（含转写约 0.67s）；
9. `Esc` 收拢回 240×240；再次 `relaunch` 重新播放开始菜单诞生/飞行；全程 0 页面异常、0 console error。

原始结果：[real-e2e-results.json](docs/proofs/real-e2e-results.json)。

### 记忆连续性

`node tests/e2e/memory.mjs` 真机结果 `ok: true`：

- 先告诉灵犀「我最喜欢的城市是杭州，请记住它。」；
- 从开始菜单角度重新浮现（relaunch）后，心语幕和历史 **2 条 turn 仍在**，追问「我最喜欢的城市是哪里？」回答「你最喜欢的城市是杭州，这是你刚才跟我说的。」；
- 完全退出灵犀并冷启动，使用持久化的同一个 DSH `sessionId` 恢复会话，再问同样问题时回答「是杭州呀，你前面已经跟我说过两次了。」，会话 ID 前后一致。

### 打包版验证

`node tests/e2e/packaged.mjs` 直接启动 `dist\Lingxi-win32-x64\Lingxi.exe`（`isPackaged: true`）并验证：真实 DSH 回答上海简介、自动朗读进入 speaking、假麦克风问首都 → DSH 回答「北京是中国的首都。」，0 页面错误。结果见 [packaged-e2e-results.json](docs/proofs/packaged-e2e-results.json)。

### 大脑 / 语音 / DOCK 专项

| 测试 | 结果 | 证据 |
| --- | --- | --- |
| `tests\brain\brain-smoke.mjs`（真 DSH：问答、续聊、新会话、冷重启恢复） | **18/18** | `tests/brain/RESULTS.md`、`tests/brain/evidence/smoke.json` |
| `tests\brain\brain-controls.mjs`（排队、取消、并发新建、降级） | **10/10** | `tests/brain/evidence/controls.json` |
| `npm run test:voice`（SenseVoice、Edge TTS、离线回退、超时/重试/清理） | **34/34** | `tests/voice/RESULTS.md`、`tests/voice/output/test-report.json` |
| 渡口 DOCK `node --test tests\unit.test.mjs tests\api.test.mjs tests\energy.test.mjs` | **28/28** | DOCK README 第 18 章 |

### 真机截图

| 实际 Electron 窗口（透明底叠在深色桌面效果上） | 说明 |
| --- | --- |
| ![开始菜单起飞](docs/proofs/real-launch-flight.png) | 启动飞行途中的灵珠 |
| ![心语幕展开](docs/proofs/real-veil-open.png) | 展开后的待机态心语幕 |
| ![思考 / 墨入](docs/proofs/real-conversation-speaking.png) | 真 DSH 回答后的低语朗读态，真实声纹与振幅 |
| ![正在聆听](docs/proofs/real-listening.png) | 假麦克风驱动下的聆听态 |
| ![真机语音回答](docs/proofs/real-voice-answer.png) | 真机语音问答：SenseVoice 转写 → DSH 回答；输入框已清空，回答完整墨入 |
| ![设计稿总览](docs/proofs/09-orb-states.png) | 灵珠全套状态设计稿（待机 / 悬停 / 聆听 / 辨认 / 思考 / 说话 / 出错） |

> 说明：`docs/proofs/07-conversation.png` 等以桌面场景呈现的图片是设计稿（Mock 流程渲染），用于表达不同状态与壁纸下的观感；`real-*.png` 与 `packaged-*.png` 是实际 Electron 透明窗口截图叠加在纯色渐变底上的真机画面，回答内容来自真实 DSH / 语音模型。

---

## 备份

源代码、图标、测试与文档归档在统一公开仓库 `https://github.com/zhangjiancai/zhangjiancai` 的 `lingxi/` 文件夹。`dist/`、`node_modules/`、日志、`%APPDATA%\Lingxi` 的运行态与用户会话不入库。恢复时先拉取 `lingxi/`，按「构建与安装」安装依赖并打包即可；DSH 登录态与 SenseVoice 模型属于本机 DSH，另行按 `~/.dsh` 现有备份恢复。
