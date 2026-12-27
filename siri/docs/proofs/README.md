# Siri 2.2 · 验收截图与证据

本目录的 `*-results.json` / `*-evidence.json` 是各测试脚本写出的原始机器结果；透明 Electron 窗口的 PNG 是实际窗口帧合成到深色渐变底以便浏览，没有修改 UI 内容。

## Siri 2.2 · 动效速率可调（当前）

- `01`–`09` 已按 2.2 **默认「很慢 1.9×」** 重新渲染：`06-expanded-greeting.png`、`07-conversation.png` 等的底部工具栏可见新的「很慢 1.9×」下拉控件；`08-birth-sequence.png` 按默认约 8s 诞生重拍 10 帧。由系统 Chrome 中的同一份真实 renderer（Mock 桥）叠到自绘示例桌面，`ERRORS: (none)`。
- `e2e-motion-panel-slowest.png`、`e2e-motion-panel-normal.png`、`e2e-motion-results.json`：真实 Electron 2.2 的 `tests/e2e/motion.mjs` 全过。**旧 2.1 state 升级首次启动自动落 slow 1.9×**，`main.log` 的飞行 `delay:798, duration:6460`（合计 7.258s）；打开心语幕，`#motion-select` 有四项（标准 1.0× / 舒缓 1.4× / 很慢 1.9× / 极慢 2.8×），选「极慢」→ `state.json.motionPreset="slowest"`、renderer diag preset/scale/select/dataset/orbScale 全为 2.8；**完全退出重开**后同一 state 仍为极慢，新的飞行 `delay:1176, duration:9520`（合计 10.696s），选择器显示「极慢 2.8×」；选「标准」立即恢复 1.0× / flight 3400ms。0 pageerror / 0 console error。
- `motion-selftest-results.json`（**51/51**）：四档切换即时生效；CSS 实测 veil 展开 clip 1020/1428/1938/2856ms，收拢 580/812/1102/1624ms，tether 1350/1890/2565/3780ms，turnIn 820/1148/1558/2296ms，thread/dock stagger 随倍率；固定样例墨入 reveal 4667/6534/8867/13068ms，真实 93 字回答 reveal normal 6383ms → slow 12128ms（比值 1.9000）、`--d`/`--ad` 比值 1.9002/1.9005；灵珠诞生 4189/5865/7959/11729ms；520px @1.5 DPR 无横向溢出，控件不裁切；reduced-motion 保持 1× 短降级（`--m-*` 基准、ink 0.22s、tether 0.01ms），不会被极慢档放大；0 pageerror。
- `motion-bridge-test-results.json`（**11/11**）：旧 main 无 motion 配置时的 slow 兜底、新 main boot config 覆盖、`setMotionPreset` 载荷与响应、IPC reject 回滚。
- `renderer-regression-results.json`（**57/57**）：旧有交互回归在固定 normal 后全过。
- `motion-perf-results.json`：normal 档固定后 240@2x 六态 60.0fps；520×700@2x 59.4–60fps；1.25x 全 60fps。
- 代码级事实：`tests/motion/config.test.mjs` 6 项通过；四档倍率/默认值与时序换算见项目根 README 的 2.2 表；只有动效缩放，自动隐藏 12s/45s、唤醒/STT、约 0.49s 轻铃与 200ms 耳保护不参与。极慢档下超长回答的墨入最久约 20s，但语音回答/打断不等待墨入；切换只影响后续动画，不会追溯重排已经进行中的墨入或飞行。

## 设计展示（Chrome 中的真实 Renderer + 自绘示例桌面）

`01`–`09` 由 `src/renderer` 同一份页面（Mock 桥）在系统 Chrome 中渲染，透明窗口截图叠到自绘的 1920×1080 示例桌面（非用户真实桌面，不参与产品运行）。2.2 新增底部动效选择控件后于 2026-12-27 晚按默认 1.9× 重拍，报告 `ERRORS: (none)`；脚本输出到 `src/renderer/.preview/proofs-2.2/`，已复制到本目录。

- `01-idle.png` 待机灵珠；`02-listening.png` 聆听；`03-thinking.png` 思考；`04-speaking.png` 说话；`05-error.png` 温和错误。
- `06-expanded-greeting.png` 展开的 Siri 心语幕；`07-conversation.png` 对话完成态（README 头图）；`08-birth-sequence.png` 诞生/拖尾/落定；`09-orb-states.png` 七态总览。

## Siri 2.1 / 2.2 Electron 真机 E2E（数值为 2.2 重跑结果）

| 证据 | 内容与结果 |
| --- | --- |
| `wake-01/02-wake-*.png`、`e2e-wake-results.json` | 2.2 回归：隐藏启动 → 假麦克风「Siri，中国的首都是哪里？」→ 本地转写 `Siri.中国的首都是哪里？`（含命令，无“日本。”）→ 一次唤醒 → `captureStarts=0`，不额外开麦 → DSH 答「北京。它是中国的政治和文化中心。」。chime 490ms、带命令唤醒不开采集、时序归一化为 470/3800/260、89 词/20 问候；`ok:true`，0 页面错误。测试也覆盖 VAD 把裸 `Siri.` 与后半句分为两段时走主动聆听的正常路径（见 `tests/e2e/wake.mjs` 的 `captureMatchesWakeMode`/`noChimeLeakInTranscript`）。 |
| `listen-01-wake-listening.png`、`listen-02-active-answer.png`、`active-listen-results.json`、`active-listen-soft-results.json` | 只喊「Siri」→ 轻铃 490ms → 铃后约 208ms 才请求开麦 → 转写「现在几点了？」**没有句首杂音** → 本地 time 作答（2.2 回归 chimeToStart≈760ms，0 页面错误）。**轻声夹具**命令段 RMS≈0.012（正常 16% 振幅，低于旧主动聆听门限 0.016）也转写成功并作答（voice-dev 2.1/2.2 同代码实测）。 |
| `wake-launch-results.json`、`wake-launch-main-results.json`、`wake-launch-queued-answer.png` | **主进程全链路**（`tests/e2e/wake-launch-main.mjs`）：正常启动 + 3s 延迟/9s 飞行；假麦克风在飞行中说「Siri，中国的首都是哪里？」→ `wake queued during launch`（11:34:06）→ 约 5.7s 后落地自动 `delivering queued wake` → 路由 DSH → 面板展开并答「中国的首都是北京。」，0 页面错误。**renderer 细项**（`tests/voice/wake-launch-e2e.mjs`）：launching 时 wakeDetector 不被抑制；pending 跨过旧 2.6s 保护线直到约 6.24s 落地；展开后约 283ms 打开采集，无多余延迟。 |
| `autohide-01..03-*.png`、`e2e-autohide-results.json` | 测试时长 2.8s/3.8s：面板 **3253ms** 自动收拢回 240×240；光珠再 **3458ms** 后渐隐；语音唤醒后重新展开并进入 listening。`ok:true`，0 页面错误；自动隐藏等待不随动效档位缩放。 |
| `real-01..16-*.png`、`e2e-full-results.json` | 2.2 回归（固定 `motionPreset:"normal"`）：全链路 **65.97s**，DSH 首问 **7.20s**、续问 **1.55s**、speaking、主动语音答「北京。」、收起、relaunch；0 页面/控制台错误。 |
| `memory-after-relaunch-memory.png`、`memory-cold-resume-memory.png`、`e2e-memory-results.json` | relaunch 保留 2 条 turns 并答出「杭州。」；完全退出后冷重启恢复同一 `sessionId` 并继续答出杭州；`ok:true`，0 页面错误。验证了新桌面智能体预设的会话可以持久恢复。 |
| `agent-veil-agent-answer.png`、`e2e-agent-results.json` | **DSH 真正操作电脑的界面级证据**（2.2 回归）：Siri 界面输入「帮我打开电脑上的字符映射表」→ 本地快速通道让渡 `app-not-found` → DSH **10.28s** 答「字符映射表已经打开了，你可以在窗口里挑选并复制需要的字符。」（非「即答」）；真实出现 **Character Map** 可见窗口（PID 3684，句柄 7080516，标题 Character Map），测试后只关闭自己打开的进程；0 页面错误。 |
| `e2e-skills-results.json` | 本地快速通道真机（2.2 系统空闲复跑）：时间 250ms；「打开记事本」303ms 返回后出现可见 Notepad 窗口（标题 `access-key.txt - Notepad`）；「关闭记事本」992ms 后进程退出；`ok:true`，0 页面错误。整套并发时曾遇到 Windows 延迟弹出 Notepad（>6s；测试仍判 ok），随后独立清场复跑通过。 |
| `packaged-orb.png`、`packaged-veil-speaking.png`、`packaged-veil-voice.png`、`e2e-packaged-results.json` | 打包 `Siri.exe` **2.2.0** 真实启动（`isPackaged:true`，约 372.8 MB）：DSH 答上海 **7.264s**「上海是面向世界的国际化大都市，海纳百川、充满活力。」→ speaking → 假麦克风问首都 → 答「中国的首都是北京。」；0 错误。测试 state 固定 `motionPreset:"normal"`；默认慢速由 motion E2E 与线上实测覆盖。 |
| `agent-tools-evidence.json`、`brain-smoke.json`、`brain-controls.json` | `siri` 预设暴露 13 个工具（pwsh/read/write/edit/apply_patch/read_image/glob/grep/job_*/web_search/web_fetch）；会话 `sandbox: danger-full-access` + `approval: never`；真实 `tool/call pwsh Start-Process notepad.exe`，24.5s 后出现可见 Notepad 窗口（句柄 68421404，标题 `access-key.txt - Notepad`）；brain 冒烟 18/18、控制路径 10/10。 |
| `dock-siri-running.png`、`dock-siri-service.png`、`dock-live-results.json`、`dock-proof-results.json` | DOCK 2.0.0 线上重启后 Siri 展示为 2.2 口径（新增四档动画速率/默认很慢 1.9×/面板底部与托盘切换，同时保留 DSH 语音桌面入口 / PowerShell / 文件 / 联网 / 本地快速通道），工具卡显示**运行中 / 唤出 Siri**，服务卡显示登录自启已启用；Chrome 生产入口 0 页面/控制台错误，截图已更新。线上 `power.set {target:"siri",on:true}` 启用 `DSH-Siri`（Running）并静默启动 Siri **2.2.0**（5 进程）；`main.log` 出现 `=== Siri 2.2.0 starting` 与 `motion preset {"preset":"slow","scale":1.9,...}`，`brain.log` 新就绪 10.877s；`state.json` 写入 `motionPreset:"slow"`，保留原会话 sessionId 与语音唤醒/自动隐藏。再 `siri.launch` → 单实例重新浮现，`launch flight begins ... delay:70, duration:6080`，约 6.16s 后 `launch flight landed`，窗口「Siri · 桌面语音助手」可见。 |

## 补充验证（文本证据）

- 技能/自动化 `tests/skills/*.test.mjs`：**71/71**。覆盖真实转写「日本。打开记事本。」→ 打开记事本；口语变体；能力问句给肯定介绍；疑问/陈述守卫；未知/歧义/启动失败/发现超时 → `fallbackToDsh`。
- 唤醒 / VAD 单测：**20/20**（`wake-match`、`wake-vad`、`voice-vad`）。既有语音/TTS 测试：**34/34**。
- DSH 实测：计算器打开 19.943s（含冷启动）；Notepad 24.503s（含冷启动）；agent-action 13.812s（热 DSH）。会话权限事件实际为 `permission/preset danger-full-access`、`sandbox/mode danger-full-access`、`approval/policy never`。
- DOCK 测试 **29/29**；DOCK 版本保持 2.0.0，`DSH-Siri` 经总开关开启并运行。

## 2.0 历史截图

`real-*`、`wake-*`、`autohide-*`、`dock-siri-*` 已在 2.1 验收时重新生成并覆盖；`01`–`09` 设计稿沿用 2.0 更名/慢动效后的版本。更早 2.0 的 `e2e-*-results.json` 已被本轮原始结果覆盖，旧记录见统一仓库历史提交 `d24dccb`。
