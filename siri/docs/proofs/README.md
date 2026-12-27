# Siri 2.0 · 验收截图与证据

## 设计展示（Chrome 中的真实 Renderer + 自绘示例桌面）

`01`–`09` 由 `src/renderer` 同一份页面（Mock 桥）在系统 Chrome 中渲染，透明窗口截图叠到自绘的 1920×1080 示例桌面（非用户真实桌面，不参与产品运行）。本轮在 Siri 2.0 更名与慢动效后重新生成，`proofs.mjs` 报告 `ERRORS: (none)`。

| 文件 | 内容 |
| --- | --- |
| `01-idle.png` | 待机灵珠与桌面 |
| `02-listening.png` | 聆听态 + 声纹 |
| `03-thinking.png` | 思考态 + 紫晶星环 |
| `04-speaking.png` | 说话态 + 暖金涟漪 |
| `05-error.png` | 温和错误态 |
| `06-expanded-greeting.png` | 展开的 Siri 心语幕（VOICE DESKTOP） |
| `07-conversation.png` | 对话完成态（README 头图） |
| `08-birth-sequence.png` | 诞生/拖尾/落定系列 |
| `09-orb-states.png` | 七态放大总览 |

## Electron 真机 / 打包版截图

`real-*.png`、`wake-*.png`、`autohide-*.png` 是开发 Electron 实例的实际透明窗口截图（深色渐变底合成以便浏览），来自 2.0 E2E：

- `real-01-birth.png` → `real-16-relaunch-landed.png`：全链路 E2E 的慢起飞、诞生、展开、时间即答、DSH 思考/墨入/朗读、续问、主动语音、收起、relaunch。
- `wake-01-wake-expanded.png`、`wake-02-wake-answer.png`：隐藏启动 → 假麦克风「Siri，中国的首都是哪里？」→ 本地唤醒 → DSH 回答「中国的首都是北京。」。
- `autohide-01-open.png` → `autohide-03-woken-listening.png`：展开 → 面板自动收拢 → 光珠渐隐 → 唤醒后展开并进入聆听。
- `dock-siri-running.png`、`dock-siri-service.png`：生产 DOCK 2.0.0 的 Siri 工具卡与服务卡（运行中 / 唤出 Siri）。

## 机器验收记录

| 文件 | 结果要点 |
| --- | --- |
| `e2e-full-results.json` | 全链路 E2E `ok:true`，77.67s，0 页面/控制台错误；本地时间技能、DSH 首问 6.2s、续问 1.16s、语音答「北京…」 |
| `e2e-wake-results.json` | 语音唤醒 E2E `ok:true`；wakeCount=1，转写 `sri中国的首都是哪里？`，答案「中国的首都是北京。」 |
| `e2e-autohide-results.json` | 自动隐藏 E2E `ok:true`；面板 3368ms 自动收拢，光珠 3436ms 后隐藏，唤醒恢复 listening |
| `e2e-memory-results.json` | 记忆 E2E `ok:true`；relaunch 保留 thread/session；冷重启恢复同一 sessionId 并答出杭州 |
| `e2e-skills-results.json` | 真机技能：时间 311ms，打开 Notepad 156ms（可见窗口），关闭 809ms 并确认退出 |
| `e2e-packaged-results.json` | 打包 `Siri.exe` E2E `ok:true`：DSH 回答上海、speaking、语音答北京 |
| `dock-live-results.json` | DOCK 2.0.0 线上：启动 → 再次唤出（flight 1→2）→ 关闭（proc 5→0、workers=0、任务 Disabled）→ 开启（自启启用、静默 autostart、随后召回可见） |

其它专项测试（60/60 技能、4/4 唤醒匹配、29/29 DOCK、34/34 语音）见 `tests/` 下各 `RESULTS.md` 与 `README.md`。
