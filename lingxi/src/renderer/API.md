# 灵犀 LINGXI · Renderer ↔ Main 契约（v2 · 已与 main.cjs / preload.cjs 对齐）

> 状态：已实现并通过 Mock 全量自测 57/57 + Lead 的 Electron 真机/打包版 E2E。
> Renderer 全部静态、离线、零外部资源、无构建步骤：
> `index.html` · `style.css` · `app.js` · `orb.js` · `voice.js` · `mock.js` · `pcm-worklet.js` · `assets/icon.svg`。
> 设计说明见 [DESIGN.md](./DESIGN.md)；截图见 `lingxi/docs/proofs/`。

## 0. 加载方式（重要）

* 入口 `loadFile('src/renderer/index.html')`，**经典脚本**按序加载：`voice.js → mock.js → orb.js → app.js`，
  每个文件是一个 IIFE，分别挂载 `window.LingxiVoice / LingxiMock / LingxiOrb`，`app.js` 取用后不再暴露。
  **file:// 下不需要 `webSecurity:false`**，也不使用 ES module / `import.meta` / 远程资源。
* CSP（`index.html` meta）：`default-src 'self' file:; img-src 'self' data: file:; style-src 'self' 'unsafe-inline' file:; script-src 'self' file:; media-src 'self' blob: mediastream: file:; connect-src 'self' blob: data: file:; font-src 'self' file:; worker-src 'self' blob: file:`。
  **不含 `unsafe-eval`**（因此自动化脚本里不要用依赖 eval 的 Playwright `waitForFunction`，改用 `page.evaluate` 轮询）。
* 字体只使用系统已装：`Noto Serif SC`（品牌/问候）、`Noto Sans SC`（正文）、`Segoe UI Variable Display`（拉丁小标与字距）。
* 当 `window.lingxi` 不存在时启用内置 Mock（行为与真实 preload 同契约），纯浏览器可直接预览；Mock 的全部演示回答/语音/转写均为本地模拟，不联网。

## 1. Preload 暴露（`src/preload.cjs`）

```js
window.lingxi = {
  onEvent(fn),            // fn(evt)；返回 unsubscribe
  getBootstrap(),         // → Promise<Bootstrap>（invoke 'bootstrap'）
  call(type, payload),    // → Promise<any>（invoke 'lingxi:call'）
  send(type, payload),    // 保留；renderer 不使用
  platform,
}
```

`getBootstrap()` 实际返回（由 main.cjs 提供）：

```ts
interface Bootstrap {
  version: string
  info: {
    app: string; version: string; platform: string
    brain: boolean; stt: boolean
    brainState: 'ready' | 'warming' | 'offline'
    sttState: 'ready' | 'warming' | 'offline'
    expanded: boolean; launching: boolean; hotkeys: string[]
    config: { autoSpeak: boolean; voiceName: string }
    anchor: { x: number; y: number }; dshRepo: string
  }
  launch: boolean
  expanded: boolean
  anchor: { x: number; y: number }
  config: { autoSpeak: boolean; voiceName: string }
  screen: { width: number; height: number; scaleFactor: number; bounds: Rect; workArea: Rect }
  sessionId: string | null
  launchCount: number
  paths: { stateDir: string; logsDir: string; workspaceDir: string }
}
```

Renderer 实际读取：`config.autoSpeak`、`info.brain`、`info.stt`、`expanded`。其余字段被安全忽略。

## 2. Renderer → Main（`window.lingxi.call(type, payload)`）

| type | payload | 返回 / 说明 |
| --- | --- | --- |
| `rendererReady` | — | **必须有**。boot 完成（事件订阅、DOM、Mock/真桥接就绪）后调用；main 收到后发 `ready` 并在首次启动时开始飞行动画。 |
| `expand` | `{reason:'orb'}` | main 变窗口为 520×700 并 emit `expand`；renderer 收到事件才展开 veil（带 480ms 兜底）。 |
| `collapse` | `{reason}` | renderer 先播放约 340ms 收拢动画并**立即**把逻辑 `expanded=false`、上报折叠 hit region；main 延迟 ≥360ms 缩回 240×240。main 对 renderer 发起的 collapse **不回发事件**（与当前 main 一致）。 |
| `ask` | `{text:string}` | `{id}`；随后 main 发 `status` / `answer` / `error`（或 `cancelled`）。 |
| `cancel` | — | **额外使用（main 已支持）**：用户在上一次仍 pondering 时再次提问、或直接开始语音提问时，先取消在途提问。 |
| `retryBrain` | — | **额外使用（main 已支持）**：错误卡片点「再试一次」且错误码匹配 `dsh|brain|ask-failed` 时先请 main 重连大脑，再重发问题。 |
| `newSession` | — | 仅用户点「新对话」时调用（`relaunch` **不会**调用）。 |
| `speak` | `{text, id?}` | `{id, audio: Uint8Array, format:'mp3'\|'wav', engine?, voice?}` 或 `{skipped:true, reason}`。renderer 用 WebAudio `decodeAudioData` + `AudioBufferSourceNode` 播放，并用 `AnalyserNode` 实时驱动说话振幅；main 不播放。`autoSpeak=false` 时 renderer 不会调用。 |
| `stopSpeech` | `{reason:'renderer'}` | 仅本地发声/待合成时调用；main 取消在途合成并回发 `stopSpeech` 事件。 |
| `transcribe` | `{pcm: ArrayBuffer, sampleRate: 16000, language: 'auto'}` | `{text, ms?}`；`pcm` 为 mono PCM16 LE（≤14s）。失败时 reject（中文 Error.message 会温和展示在对话里）。 |
| `setAutoSpeak` | `{enabled:boolean}` | 持久化朗读偏好；main 回发 `config`（可能紧跟 `stopSpeech`）。 |
| `setHitRegions` | `{regions: Region[]}` | 窗口内 CSS px，供 main 做点击穿透。首屏（折叠）、`expand`、`collapse`（立即）、`resize` 时调用。 |
| `dragStart` | — | 灵珠上 pointerdown 后移动 >6px 触发；main 开始拖窗并 emit `drag {active:true}`。 |
| `dragEnd` | — | 松开时调用；main 吸边并 emit `drag {active:false, anchor}`。 |

### Hit regions（renderer 上报的精确值）

* 折叠（240×240）：`[{type:'circle', cx:120, cy:120, r:98}]`
* 展开（520×700）：`[{type:'circle', cx:400, cy:120, r:98}, {type:'rect', x:24, y:176, w:472, h:512}]`
* 圆心 = `window.innerWidth - 120, 120`；矩形 = 展开后的 veil 布局框（`--veil-left/right:24px`、`--veil-top:176px`、`--veil-bottom:12px`）。
* renderer 发起 collapse 后立即只上报灵珠圆（此时窗口还大 340ms 左右，正好让收拢动画不被点到）。
* 当前 main 仅在 `expanded` 时 accept setHitRegions；折叠时用其 `defaultHitRegions()`（与本表一致）。

### `speak` 返回的音频字节

main 返回的 `audio` 是 Node Buffer 转成的 `Uint8Array`，经 contextBridge 结构化克隆到 renderer。renderer 兼容
`Uint8Array / ArrayBuffer / Buffer-like {type:'Buffer',data}` / base64 字符串；`decodeAudioData` 前会复制独立 ArrayBuffer。

## 3. Main → Renderer（`onEvent(evt)`；每个 evt 含 `kind`）

| kind | 载荷 | renderer 行为 |
| --- | --- | --- |
| `ready` | `{info}` | 同步 `brainReady/sttReady` 与连接标签。**不会**因 `status:'ready'` 或此事件清掉进行中的 pondering/墨入。 |
| `status` | `{id?, state:'warming'\|'thinking'\|'answering'\|'done'\|'ready'\|'error', detail?}` | warming/thinking→`thinking` 灵珠 + 「让我想一想」/「正在唤醒远方的思绪」；answering→文字/朗读态；done→若音频仍在播保持 `speaking`，否则回待机；ready→只更新连接；error→进入柔和错误态。 |
| `answer` | `{id, text, sessionId?, ms?, local?}` | 作为当前回答，按字/词带停顿地「墨入」；若 `autoSpeak` 立即 `speak`。`local:true` 在 meta 标「即答」。 |
| `error` | `{id?, message, code?, scope?}` | 温和错误态 + 错误卡片（有 lastQuestion 时带「再试一次」）；不弹系统对话框。 |
| `expand` | `{reason?}` | veil 展开（clip-path+transform+内容错峰入场）、focus textarea、更新 hit regions。 |
| `collapse` | `{reason?}` | 收起 veil、`inert`、焦点归灵珠、更新 hit regions（main 主动收窗，如点击外部、blur、热键）。 |
| `relaunch` | — | **保留 thread/turns 与 DSH sessionId**；只停朗读/录音、取消并清掉 pondering、清临时输入草稿、让未完成墨入立即完成、收拢 veil、~620ms 后重播诞生以衔接 main 的飞行（main 在 emit 后 580ms 启动 1750ms 飞行）。不调用 `newSession`。 |
| `landed` | — | 落定涟漪 + 光环回弹 + 火花（`engine.landed()`）。 |
| `pointer` | `{x,y,inside,overOrb}`（~30Hz，窗口内 CSS px） | 视线/磁吸微偏（`x,y` 驱动，`-999` 视为 outside→目光回中）；`inside && overOrb && !dragging` 时灵珠进入 hover 亮起。展开时也会持续发送。 |
| `drag` | `{active:boolean}` | 进入/退出拖拽形变（沿指针方向略微拉伸 + 反向拖尾火花）与 `.is-dragging`。`active:false` 同时复位按下态。 |
| `config` | `{config:{autoSpeak, voiceName?}}` | 同步「朗读·开/关」按钮；关掉时立刻停本地朗读（不再回调 main）。 |
| `stopSpeech` | `{reason?}` | 立刻停本地音频 / 作废在途 `speak` 请求，回到非说话态。 |
| `brainReady` | `{info?}` | `brainReady=true`、更新连接标签。 |
| `sttReady` | `{info?}` | `sttReady=true`、更新连接标签。 |
| `cancelled` | `{id?}`（main 已有） | 移除 pondering，thinking/warming/answering → done。 |
| 其它未知 kind | — | 安全忽略。 |

连接标签：`DSH 在线 · 语音就绪` / `DSH 在线` / `语音就绪 · DSH 唤醒中` / `正在连接 DSH`。

## 4. 关键时序（与当前 main.cjs 完全一致）

**启动 / 诞生**
1. `index.html` 脚本执行 → `OrbEngine` 创建后立即 `birth()`（内部诞生：0→星火→光环扩散→能量丝如花瓣舒展并回弹→飞行拖尾→~2.95s 落定；拖尾默认指向左下，符合从开始菜单飞向右上的轨迹）。
2. `getBootstrap()` → 读 `config.autoSpeak`、`info`、`expanded` → 渲染首屏（折叠时同时预渲染空状态与声纹）→ `call('rendererReady')`。
3. main 发 `ready` 并 `startFlight(delay 40ms, 1750ms)`；落地发 `landed` → renderer `engine.landed()` 加落定涟漪/回弹/火花（与诞生后半段自然叠加）。
4. `relaunch`：main 发 `collapse` + `relaunch`，580ms 后飞行；renderer 620ms 后 `engine.birth()`，并在 `landed` 再次落定。**对话保留**。

**展开 / 收起**
* 展开：用户点灵珠（非拖动）或灵珠获焦按 Enter/Space，或 `Ctrl/Cmd+Shift+L` → `call('expand',{reason:'orb'})` → main `setBounds(520×700)` + `emit expand` → `openVeil()`：`.app.is-expanded` → veil clip-path 0.82s 从顶向下如丝幕垂落、内容 0.5–0.62s 错峰浮入、tether 光丝描线；textarea 300ms 后聚焦；hit regions 立即 circle+rect。若 main 500ms 内未发 expand，有 480ms 兜底展开。
* 收起：`Esc`、点「收起」、或展开态再点灵珠 → `requestCollapse()`：立即移除 `.is-expanded` 播放 340ms 收拢、`veil.inert=true`、stop 录音、清 forced 态、焦点归 orb、上报折叠 hit regions（逻辑 expanded=false），然后 `call('collapse',{reason})`；main `collapsePanel(reason, notifyRenderer=false)` 发 `stopSpeech`、380ms 后缩窗 → 发 `ready`。**main 不会回发 collapse 事件，renderer 也不依赖它。**
* 用户点击外部 / 窗口失焦：由 main 的 `win.on('blur')` 判断并 `collapsePanel('blur')` → emit `collapse` → renderer `finalizeCollapse()` 收拢（380ms 后 main 缩窗）。

**提问 / 回答 / 朗读**
1. Enter（非组合输入、非 Shift）或发送按钮/候选提示词 → 立即追加用户气泡、显示 pondering（状态 `thinking`）、清空输入并禁用发送 → `call('ask',{text})`。
2. main `status: warming/thinking` → pondering 文案切换；`status: answering` → 文案变「光正在聚拢成句子」；`answer` → 移除 pondering、追加回答、逐字墨入（`ink` spans，CSS 动画，预先写入完整文本保证复制/读屏完整）。
3. `answer` 到达即按 `autoSpeak` 调用 `speak`；main 合成返回后 `voice.playAudio()`：WebAudio 解码、`AnalyserNode.getFloatTimeDomainData` → RMS → `speechLevel` → 灵珠半径/暖白绽放/涟漪；`source.onended` → onSpeechEnd → 若墨入已完成（main `done` 或本地 reveal 完成）回待机。
4. 「朗读」按钮：`setAutoSpeak` 取反 → 关时本地立即 `stopSpeech` 并 `call('stopSpeech')`，main 回 `config`/`stopSpeech` 事件幂等同步。
5. 回答很长的文本会滚动跟随；用户上滚超过 42px 时暂停自动跟随，新提问时恢复。

**语音聆听**
1. 点麦克风 → 若上一问仍在 pondering，先 `cancel`；若在朗读，先静音停止 → `voice.startCapture({allowSimulation: MOCK_MODE})`：`getUserMedia({audio:{channelCount:1,echoCancellation,noiseSuppression,autoGainControl}})` → `AudioContext({sampleRate:16000})` → source→Analyser(fftSize 1024)→ **AudioWorklet `pcm-worklet.js`（每 2048 帧打包）** → zeroGain→destination；`audioWorklet.addModule` 失败（如 file:// 的 CORS）自动退回 ScriptProcessor(4096)；如 context 采样率不是 16k 则线性插值重采样到 16k、量化 Int16。
2. 聆听中：状态 `listening`；灵珠随 `micLevel` 扩张、青蓝声纹光针；面板声纹条用实时时域波形；输入条 placeholder 变「正在聆听，说完轻轻停一下…」；麦克风按钮变停止图标并带外圈脉冲；声纹文字显示 `聆听中 · 0:0X`。
3. 端点检测（renderer 内自适应 VAD）：噪声底缓慢跟踪，阈值 `max(0.016, noiseFloor*3.2)`；有声 >70ms 视为开讲；开讲后静音 **1.25s** 自动收尾；最长 **14s**；6.8s 无声自动取消（提示「没听到声音…」）；`<420ms` 提示「太轻了」；也可再点麦克风或 `Esc` 手动收尾。
4. 收尾后若未模拟 → 状态 `recognizing` → `call('transcribe',{pcm, sampleRate:16000, language:'auto'})`；成功且非空 → 文本暂写进输入框后 `submitText(text,{fromPrompt:true})`，**回答流程接管后立即清空输入框**（保留 Lead 的修复：语音问题只留在气泡里）；空/失败 → 温和 note，不抛系统错误；`sessionSeq` 防止新对话后迟到的转写污染。
5. Mock 预览无麦克风/被拒时：「假想聆听」约 2.9s（合成电平+波形）→ mock `transcribe` 返回演示问题；真实 Electron 不会模拟，权限失败会以温和 note+toast 提示。
6. 采集参数：PCM 上限 14s → 448,000 bytes，远小于 main 的 16s 校验上限。

**拖拽**
* orb 上 pointerdown → 记录起点 + `setPointerCapture`，`engine.setPress(true)` 产生按压回缩；移动 >6px → `dragStart`，main 拖窗 + `drag {active:true}`；拖拽中轨迹方向由 `pointer` 坐标变化近似，灵珠沿运动方向微微拉伸、向反方向喷出火花拖尾；松开 → `dragEnd`，main 吸边 + `drag {active:false}`，renderer 复位形变；位移 <6px 才算点击（展开/收起）。

## 5. 快捷键 / 可访问性

* `Enter` 发送（IME 组合中的 Enter 不触发）；`Shift+Enter` 换行；`Esc`：录音中→结束聆听，否则展开中→收拢；`Ctrl/Cmd+Shift+L` 切换展开/收拢。
* 灵珠 `role="button" tabindex="0" aria-expanded aria-controls="veil"`，Enter/Space 切换；`:focus-visible` 显示环形焦点光。
* veil `role="dialog" aria-label="灵犀心语幕"`，折叠时 `inert + aria-hidden="true"`，展开后解除；textarea 为原生 `<textarea>`（`aria-label="对灵犀说的话"`，maxlength 4000，自动增高 38–108px）；按钮全部原生 button 且 `aria-label/title`，朗读按钮 `aria-pressed`，麦克风 `aria-pressed`。
* 对话区 `role="log"`，回答通过独立 `#live` `role="status" aria-live="polite" aria-atomic="true"` 完整播报；墨入仅影响视觉透明度，DOM 文本始终完整，可选中复制。
* 输入框聚焦时 composer 有发光边；所有可交互元素有可见 `:focus-visible`。
* `prefers-reduced-motion: reduce`：CSS 动画/过渡大幅降级、墨入变 0.22s 纯淡入、Canvas 引擎降到低速（约 12fps、时间流速 ×0.18）、诞生直接呈现终态、无拖尾火花爆炸；仍保留状态色彩区分与全部功能。`config.reducedMotion` 可在运行时叠加 `.is-reduced-motion`（当前 main 未发，仅保留接口）。

## 6. Mock 与调试接口（仅 `!window.lingxi` 时存在）

`window.__lingxiDemo`：

* `expand() / collapse()`：走真实请求链路并等待动画。
* `ask(text) / askAndWait(text) / setInput(text) / clickSend()`。
* `seed(turns)`：用 `[{role:'user'|'assistant', text}]` 即刻渲染历史（无墨入延迟），不触发 mock 计时器；`lastQuestion` 设为最后一个用户问题（供错误重试）。
* `forceVisual(state|null)`：临时把灵珠与面板状态锁到 `listening/recognizing/thinking/speaking/error/...`（截图/自测用；内置合成电平与波形；不会进入真实录音或朗读）。
* `emit(evt) / status(kind, detail) / injectError(message, code) / answerInject(text, id)`：注入主进程事件。
* `setAutoSpeak(enabled) / mute(on)`、`snapshot()`、`engine / voice / bridge / state`、`wait(ms)`。
* `bridge.__mock`：`emit / setExpanded / setAutoSpeak / interruptAsk / emitError / injectAnswer / injectStatus / setNextTranscript / closing`。

Mock 语义要点：`ask` 90ms 后发 thinking，约 1.05–1.7s 后发 answering+answer（内置中文演示回答），2.2s 后发 done；`speak` 返回 `{skipped:true, reason:'mock-simulated'}`，renderer 仅 Mock 下改用 `voice.simulateSpeech()`（按标点/音节生成 1.5–11s 的合成振幅包络，只驱动视觉与声纹，不发声）；`transcribe` 560ms 后返回演示问题；`collapse` 380ms 后发 `ready`（与 main 相同，不回发 collapse）；`expand` 16ms 后发 expand；`__mock.emit({kind:'relaunch'})` 可模拟重播。

## 7. 对 main 的最小要求（均已满足）

1. `loadFile` 加载 `src/renderer/index.html`；`transparent:true`,`frame:false`,`backgroundColor:'#00000000'`，窗口尺寸 240×240 ↔ 520×700（左上角不动）。
2. `preload` 暴露 `onEvent/getBootstrap/call/send`；事件走 `lingxi:event`。
3. 放行媒体权限（`media/microphone/audioCapture`）与自动播放；允许 `audioWorklet.addModule('pcm-worklet.js')`（失败会自动降级 ScriptProcessor）。
4. `rendererReady` 后发 `ready` 并开始首次飞行；`expand` 先改 bounds 再 emit；renderer 发起的 `collapse` 延迟 ≥360ms 缩窗且不回发事件；`blur`/外部点击发 `collapse`。
5. `pointer` 事件在展开/收起/拖拽全周期 ~28ms 发送；`overOrb` 使用圆心半径 96px 判定；`x,y` 为窗口内 CSS px（不在窗口内时 `inside:false` 即可）。
6. `speak` 返回可被 Chromium WebAudio 解码的 mp3/wav 字节；`autoSpeak` 关闭时 `speak` 可返回 `{skipped:true}`（renderer 本来也不会调用）。
7. `relaunch` 保留 session 与对话（renderer 不再调用 `newSession`）；只有 `newSession` 清空上下文。

## 8. 自测 / 证据

* 交互回归（Mock + 系统 Chrome 无头，file://）：**57/57 通过**，含 hover、展开、焦点、Enter、墨入错峰、说话包络、静音、错误重试、新对话、提示词、Esc/按钮收起、键盘重开、拖拽、假麦克风真实采集（AudioContext+Analyser+ScriptProcessor/AudioWorklet，VAD 4.1s 自动收尾→转写→提问→回答）、Mock 模拟兜底、relaunch 保留会话、reduced-motion；无 console/page error。结果：`lingxi/docs/proofs/renderer-selftest-results.json`。
* 性能（无头 Chrome，rAF 间隔实测，详见 `lingxi/docs/proofs/renderer-perf-results.json`）：240×240@2x 单珠各状态 60.0fps（平均 16.66–16.67ms，p95 ≤17.7ms，max 23ms）；520×700@2x 展开 + 声纹：idle/speaking/error/listening 60fps，thinking 平均 56.4fps（p95 31.5ms，5/189 帧 >34ms，无头 CPU 合成的抖动）；1.25x 缩放 58.2–60fps。真机 Electron 由 Lead 验证（`real-e2e-results.json`、`packaged-e2e-results.json` 均 ok）。
* 截图：`lingxi/docs/proofs/01…09-*.png`（见该目录 README）。
