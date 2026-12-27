# Siri 2.1 · 验收截图与证据

本目录的 `*-results.json` / `*-evidence.json` 是各测试脚本写出的原始机器结果；透明 Electron 窗口的 PNG 是实际窗口帧合成到深色渐变底以便浏览，没有修改 UI 内容。

## 设计展示（Chrome 中的真实 Renderer + 自绘示例桌面）

`01`–`09` 由 `src/renderer` 同一份页面（Mock 桥）在系统 Chrome 中渲染，透明窗口截图叠到自绘的 1920×1080 示例桌面（非用户真实桌面，不参与产品运行）。2.0 更名与慢动效后用 `proofs.mjs` 重新生成，报告 `ERRORS: (none)`；2.1 未改视觉设计。

- `01-idle.png` 待机灵珠；`02-listening.png` 聆听；`03-thinking.png` 思考；`04-speaking.png` 说话；`05-error.png` 温和错误。
- `06-expanded-greeting.png` 展开的 Siri 心语幕；`07-conversation.png` 对话完成态（README 头图）；`08-birth-sequence.png` 诞生/拖尾/落定；`09-orb-states.png` 七态总览。

## Siri 2.1 Electron 真机 E2E（开发 Electron，隔离 state）

| 证据 | 内容与结果 |
| --- | --- |
| `wake-01/02-wake-*.png`、`e2e-wake-results.json` | 隐藏启动 → 假麦克风「Siri，中国的首都是哪里？」→ 本地转写 `中国的首都是哪里？`（旧版夹带“日本。”的问题不再出现）→ 一次唤醒 → DSH 答「中国的首都是北京。」。chime 490ms、带命令唤醒 `captureStarts=0`、时序归一化为 470/3800/260、89 词/20 问候；`ok:true`，0 页面错误。 |
| `listen-01-wake-listening.png`、`listen-02-active-answer.png`、`active-listen-results.json`、`active-listen-soft-results.json` | 只喊「Siri」→ 轻铃 490ms → 铃后约 206ms 才请求开麦（实际采集再过约 2ms；铃起到开麦 736ms）→ 转写「现在几点了？」**没有句首杂音** → 本地 time 作答。**轻声夹具**命令段 RMS≈0.012（正常 16% 振幅，低于旧主动聆听门限 0.016）仍转写成功并作答。 |
| `wake-launch-results.json`、`wake-launch-main-results.json`、`wake-launch-queued-answer.png` | **主进程全链路**（`tests/e2e/wake-launch-main.mjs`）：正常启动 + 3s 延迟/9s 飞行；假麦克风在飞行中说「Siri，中国的首都是哪里？」→ `wake queued during launch` → 落地（等待 4081ms）自动 `delivering queued wake` → DSH 答「中国的首都是北京。」；面板正确展开，0 页面错误。**renderer 细项**（`tests/voice/wake-launch-e2e.mjs`）：launching 时 wakeDetector 不被抑制；pending 跨过旧 2.6s 保护线直到 6.24s 落地；展开后约 140ms 打开采集，无多余延迟。 |
| `autohide-01..03-*.png`、`e2e-autohide-results.json` | 测试时长 2.8s/3.8s：面板 **3320ms** 自动收拢回 240×240；光珠再 **3463ms** 后渐隐；语音唤醒后重新展开并进入 listening。`ok:true`，0 页面错误。 |
| `real-01..16-*.png`、`e2e-full-results.json` | 全链路 **74.95s**：慢起飞、展开、时间即答、DSH 首问 **6.9s**、续问 **1.29s**、speaking、主动语音答「北京，咱们中国的首都。」、收起、relaunch；0 页面/控制台错误。 |
| `memory-after-relaunch-memory.png`、`memory-cold-resume-memory.png`、`e2e-memory-results.json` | relaunch 保留 2 条 turns 并答出「杭州。」；完全退出后冷重启恢复同一 `sessionId` 并继续答出杭州；`ok:true`，0 页面错误。验证了新桌面智能体预设的会话可以持久恢复。 |
| `agent-veil-agent-answer.png`、`e2e-agent-results.json` | **DSH 真正操作电脑的界面级证据**：Siri 界面输入「帮我打开电脑上的字符映射表」→ 本地 19ms 让渡 `app-not-found` → DSH **13.81s** 答「字符映射表已经帮你打开了。」，消息 meta 没有「即答」；真实出现 **Character Map** 可见窗口（PID 19376，句柄 16057454，标题 Character Map），测试后只关闭自己打开的进程；0 页面错误。 |
| `e2e-skills-results.json` | 本地快速通道真机：时间 400ms；「打开记事本」208ms 后出现可见 Notepad 窗口（标题 `access-key.txt - Notepad`）；「关闭记事本」1502ms 后进程退出；`ok:true`，0 页面错误。 |
| `packaged-orb.png`、`packaged-veil-speaking.png`、`packaged-veil-voice.png`、`e2e-packaged-results.json` | 打包 `Siri.exe` **2.1.0** 真实启动（`isPackaged:true`）：DSH 答上海 **7.15s**「上海是中国最大的经济金融中心，也是海纳百川的国际化大都市。」→ speaking → 假麦克风问首都 → 答「中国的首都是北京。」；0 错误。 |
| `agent-tools-evidence.json`、`brain-smoke.json`、`brain-controls.json` | `siri` 预设暴露 13 个工具（pwsh/read/write/edit/apply_patch/read_image/glob/grep/job_*/web_search/web_fetch）；会话 `sandbox: danger-full-access` + `approval: never`；真实 `tool/call pwsh Start-Process notepad.exe`，24.5s 后出现可见 Notepad 窗口（句柄 68421404，标题 `access-key.txt - Notepad`）；brain 冒烟 18/18、控制路径 10/10。 |
| `dock-siri-running.png`、`dock-siri-service.png`、`dock-live-results.json`、`dock-proof-results.json` | DOCK 2.0.0 线上重启后 Siri 展示为 2.1 口径（DSH 语音桌面入口 / PowerShell / 文件 / 联网真实操作电脑 / 本地快速通道），卡和服务状态均显示**运行中 / 唤出 Siri**，自启已启用。Chrome 打生产入口 0 页面/控制台错误。生产 `power.set {target:"siri",on:true}` → Siri **2.1.0** 进程 5 个、任务 Running、静默 autostart 增量 1、`brain.log` 出现「Siri 桌面智能体（可操作电脑）」就绪；再 `siri.launch` 仍单实例、`launch flight landed` 增量 1。`state.json` 写入 `brainGeneration:"siri-desktop-agent-v1"`，旧 chat `sessionId` 已作废，`wakeEnabled:true`、`autoHideEnabled:true`。 |

## 补充验证（文本证据）

- 技能/自动化 `tests/skills/*.test.mjs`：**71/71**。覆盖真实转写「日本。打开记事本。」→ 打开记事本；口语变体；能力问句给肯定介绍；疑问/陈述守卫；未知/歧义/启动失败/发现超时 → `fallbackToDsh`。
- 唤醒 / VAD 单测：**20/20**（`wake-match`、`wake-vad`、`voice-vad`）。既有语音/TTS 测试：**34/34**。
- DSH 实测：计算器打开 19.943s（含冷启动）；Notepad 24.503s（含冷启动）；agent-action 13.812s（热 DSH）。会话权限事件实际为 `permission/preset danger-full-access`、`sandbox/mode danger-full-access`、`approval/policy never`。
- DOCK 测试 **29/29**；DOCK 版本保持 2.0.0，`DSH-Siri` 经总开关开启并运行。

## 2.0 历史截图

`real-*`、`wake-*`、`autohide-*`、`dock-siri-*` 已在 2.1 验收时重新生成并覆盖；`01`–`09` 设计稿沿用 2.0 更名/慢动效后的版本。更早 2.0 的 `e2e-*-results.json` 已被本轮原始结果覆盖，旧记录见统一仓库历史提交 `d24dccb`。
