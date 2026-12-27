# 灵犀 LINGXI · 验收截图与自测证据

全部图片都在本目录。`01`–`09` 由 **renderer 真实页面**（与 Electron 同一份 `index.html` / `orb.js` / `app.js`）在系统 Chrome 中渲染：
窗口层以透明背景逐像素截取，再叠到一份**自绘的示例桌面场景**（星夜渐变墙纸 + 示意任务栏 + 少量桌面图标，纯 CSS/SVG，仅用于展示效果，
不是用户真实桌面、也不参与产品运行）。`real-*.png` 与 `packaged-*.png` 是 Lead 在 **Electron 真机 / 打包版**中的原始截图与结果。

## 关键画面（我负责的视觉与动效）

| 文件 | 画面 | 看点 |
| --- | --- | --- |
| `01-idle.png` | **待机** · 折叠在桌面右上角的活光灵珠（1920×1080） | 深空玻璃珠、青紫花瓣能量丝、暖白星核、月牙高光与镜面光斑、呼吸外晕、外圈微尘与前后穿插的轨道。 |
| `02-listening.png` | **聆听** · 展开态 + 青蓝声纹 | 珠缘 60 根随声量生长的光针与两缕慢转光弧；面板「聆听中」、声纹实时起伏、麦克风亮起并带外圈脉冲。 |
| `03-thinking.png` | **思考** · 紫晶涡环 | 能量丝收成高速双旋臂星环，光珠沿轨道飞驰；「让我想一想」流光指示、声纹细波。 |
| `04-speaking.png` | **说话** · 暖金涟漪 | 金米/蜜桃色声纹环、暖白外晕、星核与花瓣随振幅扩张；回答逐字墨入；面板底部朗读态声纹。 |
| `05-error.png` | **错误** · 琥珀绯红 | 柔和沉静的暖色灵珠，不闪烁、不警报；「有一缕思绪没能接住」+ 温和说明 + 「再试一次」。 |
| `06-expanded-greeting.png` | **展开态** · 初次打开心语幕 | 不对称「丝织薄片」与托住灵珠的凹口、发光描边、灵气丝；宋体「午后好，我在。」与三枚建议词条；无标题栏/无方框感。 |
| `07-conversation.png` | **对话完成态** | 无气泡的自由排版回答、暖白用户折角绢片、当前回答高亮与历史变淡、时间微标。 |

## 动效与状态总览

| 文件 | 内容 |
| --- | --- |
| `08-birth-sequence.png` | **启动诞生 / 飞行拖尾** 10 帧序列（Canvas 实时帧）：0.05s 星火 → 0.15s 绽开 → 0.28s 光环扩散 → 0.44–0.92s 花瓣错峰舒展并回弹 → 1.25–1.65s 生长/左下拖尾 → 2.15s `landed` 落定涟漪 → 2.85s 静候。reduced-motion 直接呈现终态。 |
| `09-orb-states.png` | 灵珠七态放大总览：待机、靠近、聆听、辨认、凝神、低语、微恙（同一颗珠子的连续气质变化）。 |

## Lead 的真机 / 打包版证据（同目录）

* `real-launch-birth.png` · `real-launch-flight.png` · `real-orb-rest.png` · `real-veil-open.png` · `real-listening.png` · `real-voice-answer.png` · `real-conversation-speaking.png` · `real-relaunch-flight.png`
* `real-e2e-results.json`（`ok: true`，含 DSH 真答、本地即答、真实语音、Memory relaunch 保留会话后仍答出「杭州」）
* `packaged-orb.png` · `packaged-veil-speaking.png` · `packaged-veil-voice.png` · `packaged-e2e-results.json`（`ok: true`，包内 DSH 真答 / speaking / 语音问首都得到「北京是中国的首都。」）
* `memory-e2e-results.json`：`ok: true`，再次从开始菜单浮现保留对话，完全退出冷重启恢复同一 DSH 会话并仍答出「杭州」。
* `dock-lingxi-running.png` · `dock-lingxi-service.png` · `dock-live-results.json`：DOCK 1.5.0 上线后第 10 张工具卡/服务卡截图，以及真实启动、再次唤出、总开关 OFF/ON 与审计核对记录。

## 自测记录（Mock + 无头 Chrome，file:// 直接加载 renderer）

* `renderer-selftest-results.json`：**57 / 57 通过**，`pageErrors` / `consoleErrors` 为空。覆盖：启动与就绪、hit regions、hover、点击展开/收起、textarea 聚焦、Enter 发送与 IME 保护、pondering、回答墨入错峰、模拟朗读包络、自动回待机、历史淡出、静音/取消朗读、错误卡片与重试（不重复用户气泡、不打断在途回答）、新对话、提示词、Esc/焦点归还/键盘重开、拖拽形变不误触点击、假麦克风真实采集（AudioContext+Analyser+ScriptProcessor，VAD 约 4.1s 自动收尾 → transcribe → 自动提问 → 回答）、Mock 无麦克风兜底、`relaunch` 保留 turns 并继续追问、reduced-motion 流程。
* `renderer-perf-results.json`：无头 Chrome 中 rAF 间隔实测。240×240@2x 单珠各状态 **60.0 fps**（平均 16.66–16.67ms，p95 ≤17.7ms，max 23ms）；520×700@2x 展开 + 声纹 58.8–60 fps（最重的 thinking 平均 56.4fps，p95 31.5ms，5/189 帧 >34ms）；1.25x DPR 58.2–60fps。头部无 GPU 合成抖动，真机以实际体验为准。
* 语法：`node --check` 通过 `voice.js / mock.js / orb.js / app.js / pcm-worklet.js`。

### 复现（临时预览工具，已 gitignore）

预览与自测脚本位于 `lingxi/src/renderer/.preview/`（`test.mjs`、`proofs.mjs`、`birth.mjs`、`perf.mjs`、`shot.mjs` 等；
使用系统 Chrome + `playwright-core`，不会进入打包产物）：

```powershell
cd lingxi/src/renderer/.preview
node test.mjs        # 57 项交互回归（Mock）
node perf.mjs        # rAF / 帧间隔实测
node birth.mjs; node shot.mjs orb; node proofs.mjs   # 重拍截图
```

直接双击 `lingxi/src/renderer/index.html` 在普通浏览器中也会以 Mock 模式完整预览（演示回答/合成朗读音高/演示转写均本地模拟，不联网）。
