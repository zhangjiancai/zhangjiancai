# Siri · Renderer ↔ Main 契约（v2 · 已与 main.cjs / preload.cjs 对齐）

> 状态：已实现并通过 Mock 全量自测 57/57 + Lead 的 Electron 真机/打包版 E2E。
> Renderer 全部静态、离线、零外部资源、无构建步骤：
> `index.html` · `style.css` · `app.js` · `orb.js` · `voice.js` · `mock.js` · `pcm-worklet.js` · `assets/icon.svg`。
> 设计说明见 [DESIGN.md](./DESIGN.md)；截图见 `siri/docs/proofs/`。

## 0. 加载方式（重要）

* 入口 `loadFile('src/renderer/index.html')`，**经典脚本**按序加载：`voice.js → mock.js → orb.js → app.js`，
  每个文件是一个 IIFE，分别挂载 `window.SiriVoice / SiriMock / SiriOrb`，`app.js` 取用后不再暴露。
  **file:// 下不需要 `webSecurity:false`**，也不使用 ES module / `import.meta` / 远程资源。
* CSP（`index.html` meta）：`default-src 'self' file:; img-src 'self' data: file:; style-src 'self' 'unsafe-inline' file:; script-src 'self' file:; media-src 'self' blob: mediastream: file:; connect-src 'self' blob: data: file:; font-src 'self' file:; worker-src 'self' blob: file:`。
  **不含 `unsafe-eval`**（因此自动化脚本里不要用依赖 eval 的 Playwright `waitForFunction`，改用 `page.evaluate` 轮询）。
* 字体只使用系统已装：`Noto Serif SC`（品牌/问候）、`Noto Sans SC`（正文）、`Segoe UI Variable Display`（拉丁小标与字距）。
* 当 `window.siri` 不存在时启用内置 Mock（行为与真实 preload 同契约），纯浏览器可直接预览；Mock 的全部演示回答/语音/转写均为本地模拟，不联网。

## 1. Preload 暴露（`src/preload.cjs`）

```js
window.siri = {
  onEvent(fn),            // fn(evt)；返回 unsubscribe
  getBootstrap(),         // → Promise<Bootstrap>（invoke 'bootstrap'）
  call(type, payload),    // → Promise<any>（invoke 'siri:call'）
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

## 2. Renderer → Main（`window.siri.call(type, payload)`）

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
* veil `role="dialog" aria-label="Siri心语幕"`，折叠时 `inert + aria-hidden="true"`，展开后解除；textarea 为原生 `<textarea>`（`aria-label="对Siri说的话"`，maxlength 4000，自动增高 38–108px）；按钮全部原生 button 且 `aria-label/title`，朗读按钮 `aria-pressed`，麦克风 `aria-pressed`。
* 对话区 `role="log"`，回答通过独立 `#live` `role="status" aria-live="polite" aria-atomic="true"` 完整播报；墨入仅影响视觉透明度，DOM 文本始终完整，可选中复制。
* 输入框聚焦时 composer 有发光边；所有可交互元素有可见 `:focus-visible`。
* `prefers-reduced-motion: reduce`：CSS 动画/过渡大幅降级、墨入变 0.22s 纯淡入、Canvas 引擎降到低速（约 12fps、时间流速 ×0.18）、诞生直接呈现终态、无拖尾火花爆炸；仍保留状态色彩区分与全部功能。`config.reducedMotion` 可在运行时叠加 `.is-reduced-motion`（当前 main 未发，仅保留接口）。

## 6. Mock 与调试接口（仅 `!window.siri` 时存在）

`window.__siriDemo`：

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
2. `preload` 暴露 `onEvent/getBootstrap/call/send`；事件走 `siri:event`。
3. 放行媒体权限（`media/microphone/audioCapture`）与自动播放；允许 `audioWorklet.addModule('pcm-worklet.js')`（失败会自动降级 ScriptProcessor）。
4. `rendererReady` 后发 `ready` 并开始首次飞行；`expand` 先改 bounds 再 emit；renderer 发起的 `collapse` 延迟 ≥360ms 缩窗且不回发事件；`blur`/外部点击发 `collapse`。
5. `pointer` 事件在展开/收起/拖拽全周期 ~28ms 发送；`overOrb` 使用圆心半径 96px 判定；`x,y` 为窗口内 CSS px（不在窗口内时 `inside:false` 即可）。
6. `speak` 返回可被 Chromium WebAudio 解码的 mp3/wav 字节；`autoSpeak` 关闭时 `speak` 可返回 `{skipped:true}`（renderer 本来也不会调用）。
7. `relaunch` 保留 session 与对话（renderer 不再调用 `newSession`）；只有 `newSession` 清空上下文。

## 8. 自测 / 证据

* 交互回归（Mock + 系统 Chrome 无头，file://）：**57/57 通过**，含 hover、展开、焦点、Enter、墨入错峰、说话包络、静音、错误重试、新对话、提示词、Esc/按钮收起、键盘重开、拖拽、假麦克风真实采集（AudioContext+Analyser+ScriptProcessor/AudioWorklet，VAD 4.1s 自动收尾→转写→提问→回答）、Mock 模拟兜底、relaunch 保留会话、reduced-motion；无 console/page error。结果：`siri/docs/proofs/renderer-selftest-results.json`。
* 性能（无头 Chrome，rAF 间隔实测，详见 `siri/docs/proofs/renderer-perf-results.json`）：240×240@2x 单珠各状态 60.0fps（平均 16.66–16.67ms，p95 ≤17.7ms，max 23ms）；520×700@2x 展开 + 声纹：idle/speaking/error/listening 60fps，thinking 平均 56.4fps（p95 31.5ms，5/189 帧 >34ms，无头 CPU 合成的抖动）；1.25x 缩放 58.2–60fps。真机 Electron 由 Lead 验证（`real-e2e-results.json`、`packaged-e2e-results.json` 均 ok）。
* 截图：`siri/docs/proofs/01…09-*.png`（见该目录 README）。

---

## 9. Siri 2.2 新增 · 动效速率（motion pacing）

> 用户反馈「动画速率可以设置吗，速度调得还是太快，从开始菜单跳到右上还是太快」。
> 倍率 = 动画时长相对 2.1 的倍数；速度类动画时长 ÷ scale，非动画等待（自动隐藏 12s/45s、wake/STT、提示音约 490ms 与耳保护）**不缩放**。

### 9.1 四档预设

| key | label | scale | 诞生≈ | veil 展开 clip | turnIn | 墨入尾部 |
| --- | --- | --- | --- | --- | --- | --- |
| `normal` | 标准 | 1.0× | 4.189s | 1020ms | 820ms | 1080ms |
| `gentle` | 舒缓 | 1.4× | 5.865s | 1428ms | 1148ms | 1512ms |
| `slow`（**默认**） | 很慢 | 1.9× | 7.959s | 1938ms | 1558ms | 2052ms |
| `slowest` | 极慢 | 2.8× | 11.729s | 2856ms | 2296ms | 3024ms |

### 9.2 控件（E2E 稳定 selector）

* `#motion-select`：**原生 `<select>`**，`aria-label="动画速率"`，className `motion__select`；包在 `<label id="motion-control" class="motion">` 中，左侧 `i-tempo` 图标、右侧 CSS chevron。位于 `.dock__row > .actions` 第一位（「新对话」之前）。
* options：`normal`→「标准 1.0×」；`gentle`→「舒缓 1.4×」；`slow`→「很慢 1.9×」（默认 `selected`）；`slowest`→「极慢 2.8×」。`<select>` 始终可用（不 disabled），监听 `change`（`page.selectOption` 会触发）。
* 选完立即 toast：`动画节奏：很慢（1.9×）`（2600ms）；保持选中。IPC 失败时回滚到先前已确认的 preset 并 toast「动画速率暂时没能更改，请稍后再试。」。
* 为容纳控件：`.sonar__canvas` 96→64px（JS resizeSonar/drawSonar 同步，bars 26、bw 1.5），sonar/ghost 间距微调；520px 宽下仍有 20.4px 余量（录音计时最坏文案「聆听中·0:59」余 6px），三个原按钮尺寸 27px 高、宽 61.5/72.7/50.4px 不被挤坏。

### 9.3 IPC / 配置

* **renderer→main**：`bridge.call('setMotionPreset', { preset: key })` → main 保存 `state.motionPreset`、`applyMotionPreset(config,key)` 并 `emitConfig()`。renderer 在调用前**乐观本地生效**（diag 立即变、toast、select 保持），随后 main 的 `config` 事件以权威 `motion`/`timing` 覆盖；IPC reject 则回滚。
* **main→renderer**：
  * bootstrap：`bootData.config.motion = { preset, scale, defaultPreset?, presets:[{key,label,scale}] }`，`bootData.config.timing`/`bootData.timing` 为已按倍率缩放的 timing。
  * `config` 事件：`{ kind:'config', config:{...publicConfig} }`；renderer `handleConfig` 合并 `cfg.timing`，并在存在 `cfg.motion` 时 `applyMotion(cfg.motion)`。
* **旧 main 过渡兜底**：bootstrap/config 没有 `motion` 时，renderer 采用 `slow 1.9×` + `FALLBACK_MOTION_TIMING`（与 2.1 基线 ×1.9 一致）：`flightMs 6460 / flightDelayMs 798 / relaunchBirthDelayMs 1710 / relaunchFlightMs 6080 / windowShrinkDelayMs 1292 / orbFadeMs 3420`；`panelAutoHideMs/orbAutoHideMs` 仍 12000/45000。有 `config.motion` 时完全以 main 下发的 timing 为准（例如 `normal` 时 relaunchBirthDelayMs=900、`slowest` 时=2520）。
* **Mock 预览**：无真实 main；`mock.js` 自带同值 presets/基线 timing，`getBootstrap` 返回 `config.motion/timing`（默认 slow），`call('setMotionPreset',{preset})` 校验 key、更新内部 preset 并在 12ms 后 emit `config`（motion+timing）；未知 key reject。`window.__siriDemo.setMotionPreset(key)` 本地即时应用并同步走 mock bridge；`getMotion()` 可读。

### 9.4 应用落点

* `#app.dataset.motion = preset`（HTML 初始 `data-motion="slow"`，首帧前即正确）；`document.documentElement.style` 写入 `--m-scale`（数字）与 64 个 `--m-*`（毫秒字符串）；`<style>` 的 `:root` 静态默认是同一公式的 1.9× 结果，避免首帧跳变（即便 boots 前 JS 还没跑）。
* **`--m-*` 命名**（完整表见 app.js `MOTION_CSS_BASE` 或 `__siriMotionDiag().css.vars`）：
  * 心语幕：`--m-veil-open-clip / -transform / -opacity`；`--m-veil-close-clip / -transform / -opacity / -opacity-delay / -visibility-delay`；`--m-veil-content-opacity / -transform / -delay / -transform-delay`；`--m-veil-thread-delay`；`--m-veil-dock-delay`；`--m-veil-content-close-opacity / -transform`。
  * 灵气丝：`--m-tether-opacity / -opacity-delay`、`--m-tether-line / -line-delay / -line-delay2 / -line-delay3`、`--m-tether-dot`、`--m-tether-dot-delay2 / -delay3`、`--m-tether-dot-opacity / -opacity-delay`。
  * 轮次/空状态/思考/控件：`--m-turn-in`、`--m-blank-in`、`--m-turn-meta-opacity / -delay`、`--m-turn-mark-transition / -opacity`、`--m-ink-ad-fallback`、`--m-star-pulse`、`--m-pond-star / -delay2 / -delay3`、`--m-pond-dot / -delay2 / -delay3`、`--m-shimmer`、`--m-dot-breath-answering / -speaking / -listening`、`--m-mic-pulse`、`--m-aurora`、`--m-sigil-orbit`、`--m-status-transition`、`--m-prompt-transition / -color / -icon-transform`、`--m-ghost-transition / -transform`、`--m-composer-transition`、`--m-round-transform / -transition`、`--m-mic-icon-transform`、`--m-retry-transition / -transform`、`--m-placeholder-transition`、`--m-toast-opacity / -transform`、`--m-orb-focus`。
  * CSS 中 veil 内容 stagger 改为 `--_op-delay / --_mv-delay` 局部变量引用上述 `--m-*`；关闭态 opacity/transform 时长用 `--m-veil-content-close-*`；收拢 `visibility 0s linear var(--m-veil-close-visibility-delay)` 保持与 clip 收拢同步延后（1.9× 时 1216ms）。
* **墨入** `computeInkPlan/buildInk`：`inkScale = reduced ? 1 : state.motion.scale`；
  `baseTarget = clamp(900+W×39, 1020, 6200)`；`target = baseTarget×inkScale`；`step = baseStep×inkScale`；
  每 token `--d = cursor(ms)`、`--ad = round(clamp(baseStep×5.6+320, 560, 1120) × inkScale)`；`revealMs = round(target + 1080×inkScale)`。
  `state.revealing`、`revealTimer`、自动隐藏的 `isBusyForAutoHide` 与唤醒抑制 `isBusyForWake` 都直接跟随缩放后的 revealMs。
  `state.lastInk` 记录最近一次非 instant 墨入的 `baseTargetMs/targetMs/stepMs/adMs/tailMs/revealMs/preset/scale/inkScale/...`。
* **JS 同步等待**（`motionUiScale()`=reduced?1:scale）：`openVeil` 聚焦 480ms×scale、`requestExpand` 兜底 760ms×scale、墨入滚动跟随 230ms×scale、`demo.expand` 至少 1500ms×scale（≥980ms）、`demo.collapse` 700ms×scale。`relaunch` 用 `state.timing.relaunchBirthDelayMs`（main 缩放值或 1.9× 兜底 1710ms）。
* **不缩放**：`panelAutoHideMs/orbAutoHideMs`、全部 wake/STT 时序、`WAKE_CHIME_*`/耳保护、`pendingWake` 守卫、mock 的对话思考延时等。
* **OrbEngine**：新增 `setMotionScale(scale)` 与只读 `motionScale`。`_frame`：非 reduced 时 `mdt = dt/scale`、`ts = mdt/1.3`，`_update(mdt, ts)`；reduced 仍 `mdt=dt`、`ts=dt×0.18`、诞生即时终态。
  被缩放：状态参数/悬停/按压/拖拽平滑、目光、`birth.t += mdt/1.42`（实际诞生 `2.95×1.42×scale` 秒）、arrival 衰减、涟漪 age 与说话涟漪发射节拍、拖尾发射率、火花位置/速度/寿命。麦克风/朗读振幅仍实时响应（不滞后）。
* **reduced-motion**：`applyMotionCss` 在 `reducedQuery.matches` 时用倍率 1.0（2.1 基线）写入 `--m-*`，并保留原 `@media` 的 0.01ms/0.22s 短降级；`inkScale=1.0`；`motionUiScale()=1`；引擎忽略 scale。即使用户选了 slow/slowest，再开启系统 reduced 也不会被放大。运行时 `prefers-reduced-motion` 变化时 `applyMotionCss` 会重算。

### 9.5 只读诊断 `window.__siriMotionDiag()`

返回 JSON 可序列化快照（不修改状态，不含对话内容）：

```
{
  preset, scale, defaultPreset, presets:[{key,label,scale}],
  selectValue, selectOptions:[{value,label}],
  dataset, datasetScale, cssScale, orbScale, engineScale,
  reducedMotion, inkScale,
  timing:{ flightMs, flightDelayMs, relaunchBirthDelayMs, relaunchFlightMs, windowShrinkDelayMs, orbFadeMs, panelAutoHideMs, orbAutoHideMs, ... },
  css:{ scale, veilOpenClip, veilOpenTransform, veilOpenOpacity, veilCloseClip, veilCloseTransform, veilCloseOpacity,
        veilCloseVisibilityDelay, veilContentOpacity, veilContentTransform, veilThreadDelay, veilDockDelay,
        tetherOpacity, tetherLine, tetherDot, turnIn, blankIn, inkFallback, vars:{全部 --m-* 计算值} },
  ink:{ textLength, tokens, totalWeight, preset, scale, inkScale, reducedMotion, baseTargetMs, targetMs, stepMs, adMs,
        tailBaseMs:1080, tailMs, revealMs, at } | null,   // 最近一次非 instant 墨入
  inkSample:{ textLength, tokens, baseTargetMs, targetMs, stepMs, adMs, tailBaseMs, tailMs, revealMs, inkScale }, // 固定样例
  orb:{ motionScale, birthActive, birthStoryT, birthStoryDuration:2.95, birthTimeScale:1.42, birthMs, ambientTempo:1.3, effectiveAmbientDivisor },
}
```

`orbScale` 即 `engine.motionScale`（E2E 断言 slowest→2.8 / normal→1.0）。`css.vars` 可验证所有 `--m-*`；`inkSample` 与 `ink` 可验证墨入时长随倍率；`timing` 可验证 main 缩放后的 flight/relaunch/shrink/fade 与未缩放的 auto-hide。

### 9.6 Siri 2.2 实测记录

* **motion 专项**（`.preview/motion-test.mjs`，Mock + 无头 Chrome，520×700@1.5）：**51/51 PASS**，无 console/pageerror。结果：`.preview/captures/motion-test-results.json`（并复制到 `.preview/proofs-2.2/`）。
* **既有回归**：`test.mjs` 开头把 `__siriDemo.setMotionPreset('normal')` 固定为 2.1 基线（并等诞生完成）后 **57/57 PASS**，无 console/pageerror。
* **四档 diag 实测**（样例文本 57 字 / 51 tokens：`baseTargetMs 3587`）：

| preset | scale | orbScale | veil clip | tether line | turnIn | thread delay | dock delay | visibility delay | ink target / ad / tail / reveal | birthMs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| normal | 1.0 | 1.0 | 1020ms | 1350ms | 820ms | 380ms | 500ms | 640ms | 3587 / 612 / 1080 / 4667ms | 4189 |
| gentle | 1.4 | 1.4 | 1428ms | 1890ms | 1148ms | 532ms | 700ms | 896ms | 5022 / 856 / 1512 / 6534ms | 5865 |
| slow（默认） | 1.9 | 1.9 | 1938ms | 2565ms | 1558ms | 722ms | 950ms | 1216ms | 6815 / 1162 / 2052 / 8867ms | 7959 |
| slowest | 2.8 | 2.8 | 2856ms | 3780ms | 2296ms | 1064ms | 1400ms | 1792ms | 10044 / 1712 / 3024 / 13068ms | 11729 |

* **真实 DOM 墨入**（实际 canned 回答 93 字，baseTarget 5303）：slow → `revealMs 12128ms`、最后 token `--d 9594ms` / `--ad 1108ms`；normal → `6383ms` / `5049ms` / `583ms`；比例 1.9000 / 1.9002 / 1.9005；`state.revealing` 在缩放后的 revealMs 到点才变 false。`OrbEngine` 诞生剧情钟：normal ≈0.708 story/s（理论 1/1.42=0.704），slow ≈0.374 story/s（理论 1/2.698=0.371）。
* **布局**（520×700 CSS px，1.5 DPR）：`docSW=bodySW=520`；dock row 414px：sonar x54..166、motion pill x186.4..279.4（93×27；内部 scrollWidth 91≤clientWidth 91）、新对话 281.4..342.9、朗读 343.9..416.6、收起 417.6..468；间距 20.4/2/1/1px；最坏录音计时文案「聆听中·0:59」仍留 6px；按钮高度均 27px、可用。
* **reduced-motion**：`inkScale=1`、`inkSample.revealMs=4667`（未放大）、`--m-veil-open-clip=1020ms`、CSS 实测 `.ink` 0.22s/0s、`.tether` transition 0.01ms、`class is-reduced-motion` + `engine.reduced`；选 slowest 后 `inkSample` 仍 4667ms、clip 仍 1020ms；reduced 下展开与提问流程正常。
* **设计 proof（2.2）**：`.preview/proofs-2.2/01-idle.png … 09-orb-states.png`（06/07/02/03/04/05 的 dock 已显示「很慢 1.9×」新控件；08 诞生序列按默认 1.9× 重拍含落定涟漪；09 七态重拍）。供 lead 审核后复制到 `docs/proofs/`（本任务未改 docs 顶层）。

### 9.7 Siri 2.3 专用声学唤醒（KWS）契约

默认唤醒是 `src/renderer/services/wake-kws.js` 的 `AcousticWakeDetector`（`window.SiriWakeKws.AcousticWakeDetector`），激活后即 `window.__siriWake`。旧 `services/wake.js` 的 `WakeWordDetector` 仅作为自动兜底或测试强制路径。

**IPC 与数据流**

* `window.siri.call('wakeStart', null)` → `{engine:'sherpa-onnx-kws', model:'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20', threshold:0.15, score:2, keywordsCount:18, chunkMs:80, loadMs, ...}`。等待 KWS worker 就绪后**新建/重置**原生唤醒流；模型缺失或 worker 退出时 reject，渲染层据此回退旧 ASR。
* `window.siri.call('wakeFeed', { pcm, sampleRate: 16000 })` → `{type:'result', keyword, tokens, timestamps, startTime, audioMs, ms}`。`pcm` 是 16 kHz、单声道、PCM16 的 `ArrayBuffer`（帧大小 2048 采样 ≈128 ms，单块上限 4 s）；`keyword` 为空串表示本块未命中，命中时为 `@` 前的 label：`siri / hi_siri / hey_siri / xili / sirui / sili / xirui`。Renderer **严格串行**发送，一次只有一个 `wakeFeed` 在途，本地队列有界（默认 4 帧，满时丢最旧并计 `droppedFrames`）；`wakeStart` 成功前不喂音频、不抢麦克风。音频不会写到日志或离开本机。
* 命中后 `AcousticWakeDetector` 立刻置 `holding=true`、清空队列并使在途结果失效，只发一次 `onWake({command:'', transcript:keyword, matched:keyword, keyword, source:'kws', engine})`；Renderer 通过 `window.siri.call('wakeDetected', {command:'', transcript:keyword, matchedKeyword:keyword})` 通知主进程，然后走既有“展开 → 约 0.49s 轻铃 → 铃后 200ms 耳保护 → VoiceIO 采集 → SenseVoice 转写命令 → 本地快速通道 / DSH”流程。**默认 KWS 不解析同一句里的命令。**
* 主进程返回 `ignored` 或 `wakeDetected` reject 时 Renderer 调 `cancelHold()` 重新开始；返回 `queued:true`（飞行/relaunch 中）时保持 holding，待落地后主进程补发的 `wake` 事件再进入正常流程。**2.3.1 起**：大脑 `warming / thinking`（思考气泡显示中）期间 KWS **保持 listening/feeding**，此时再出现裸唤醒会走正常 `wake` 流程，`startListening()` 负责 `cancel` 上一问并开始新采集（Barge-in）。真正会发声或展示答案的阶段（`revealing / speaking / speakPending`）、正在录音/转写、以及存在 `pendingWake / wakeActionTimer` 时才 `setSuppressed(true)`：停止喂流、清空队列；解除后自动调用 `wakeStart` 新建流（TTS 朗读期间 `wakeFeedCount` 必须冻结，防止自拾取）。托盘关闭“语音唤醒”时 `setEnabled(false)` 释放麦克风并置 `off`；重新开启才重新采集并 `wakeStart`。
* 失败回退：KWS 类缺失/构造抛错、`wakeStart` reject、**连续两次** `wakeFeed` reject（`maxConsecutiveFeedFailures`，单次瞬时失败容忍并清零）、麦克风 track 结束，都会触发 `onError` → `app.js` 安装旧 `WakeWordDetector`、重新套用当前 config / suppression / enabled，并记 `state.wakeFallbackReason`；不弹 toast。仅漏检不会触发回退。

**只读诊断**

* `window.__siriWake.getDiagnostics()`（KWS）：`engine:'sherpa-onnx-kws'`、`model`、`enabled`、`suppressed`、`state`（`off / starting / listening / error`）、`active`、`feeding`、`holding`、`streamReady`、`ctxState`、`inRate`、`framesSeen`、`lastRms`、`lastFrameAt`、`captureOpenedAt`、`queued`、`inFlight`、`peakQueue`、`droppedFrames`、`wakeCount`、`lastKeyword`、`lastTranscript`、`lastError`、`lastKeywordAt`、`lastFeedMs`、`lastFeedAt`、`lastStartAt`、`wakeStartCount`、`wakeFeedCount`、`feedFailures`、`threshold`、`keywordsCount`、`variantSet`、`profileUpdatedAt`、`chunkMs`、`useWorklet`、`queuedLimit`、`maxFeedFailures`。`state` 在 suppressed 时可仍为 `listening`，看 `feeding` / `holding` / `suppressed` 判断是否真的在喂音频。旧 ASR 的 `getDiagnostics()` 字段保持原样（`wakeTiming` 仅旧 ASR 有值）。2.4 新增的 `variantSet` / `profileUpdatedAt` 取自最近一次 `wakeStart` 的返回，用来说明当前声学流实际加载的校准 profile（未校准时 `profileUpdatedAt` 为空串）。
* `window.__siriVoiceDiag()` 新增：`wakeEngineMode`（`kws / legacy / none`）、`wakeFallbackReason`、`wakeFallbackCount`、`wakeForceLegacy`、`wakeAckAt`、`wakeAck`、`wake`（当前 detector 的完整诊断）、`wakeTiming`（仅 legacy 有值，来自旧 detector config）。
* `window.__siriWakeMode`：`kws / legacy-forced / legacy-fallback / legacy`。
* 测试开关：`window.__siriForceLegacyWake = true` **必须在 app 初始化前设置**（Playwright `addInitScript` + reload），强制走旧 ASR；运行时再设不会即时生效。KWS 路径没有旧 ASR 的 `wakeTiming`（470/3800/260、89 词、20 问候只属于兜底）。

**测试入口**

`node --test tests/wake/kws-detector.test.mjs`（7 项纯逻辑）、`node --test tests/kws/kws-worker.test.mjs`（真实 KWS worker，7 项）、`node tests/e2e/wake.mjs`（默认 KWS；`SIRI_WAKE_E2E_MODE=legacy|fallback` 分别测强制旧 ASR 与缺 encoder 的真实故障回退）、`node tests/voice/active-listen-e2e.mjs`（`SIRI_ACTIVE_VARIANT=soft` 轻声命令）、`node tests/voice/wake-launch-e2e.mjs`、`node tests/wake/kws-state-e2e.mjs`（托盘启停 + pending/朗读抑制）、`node tests/wake/kws-bargein-e2e.mjs`（思考中 KWS 持续喂流、裸唤醒打断并取消上一问、TTS 朗读时冻结喂流）。各脚本用独立 `.tmp` 状态目录和 `--user-data-dir`，不会碰生产 Siri。

### 9.8 Siri 2.4 · 设置界面（语音唤醒自动校准 / 朗读驱动）

> **Siri 2.5 状态说明**：本节记录 2.4 的固定读法校准实现作为历史/兼容参考。2.5 已把可见向导替换为「让 Siri 学我的叫法」多场景学习（见 §9.9），旧的 `kwsCalibrate` 后端 IPC 仍保留但 renderer 不再调用，旧的 `btn-calibrate` / `calibration-wizard` / `cal-*` 节点已移除。朗读驱动、设置壳、录音器、`ttsPreview`/`setTtsSettings` 等仍沿用本节契约（2.5 增量见 §9.9）。

入口：心语幕底部工具栏齿轮 `#btn-settings`（`svg use#i-gear`，`title`/`aria-label` =「Siri 设置」，`aria-haspopup="dialog"`）以及主进程事件 `{kind:'openSettings'}`。设置层是 veil 内的模态 overlay，不是新窗口。实现文件：

* `services/mic-recorder.js`：真实麦克风录音器 `MicRecorder`、只给 mock/preview 的 `MockMicRecorder`、PCM 工具。
* `services/settings-ui.js`：`SettingsUI`（可注册 section 的设置壳 + 内置「语音唤醒」「朗读驱动」两区 + 校准向导）。
* `app.js`：模态生命周期、焦点、KWS 抑制/恢复、已保存 TTS 镜像与音量传递、首启读取；`mock.js`：无主进程时的完整设置契约；`style.css` / `index.html`：齿轮、图标、设置层与响应式。

#### 9.8.1 IPC 契约（与主进程 2.4.0 实测一致）

`bridge.call` 沿用 `window.siri.call`：

1. **`getSettings`**（无 payload）→ `{version, wake, tts, defaults:{tts}}`。
   * `wake`：`engine:'sherpa-onnx-kws'`、`model`、`threshold`、`variantSet`、`variantLabel`、`keywordsCount`、`updatedAt`、`rounds`、`stats`（`positivesDetected, positivesTotal, negativesFalse, negativesTotal, reward, avgLatencyMs`）、`defaultThreshold:0.15`、`ready`、`state`、`variantSets:[{id,label,keywordsCount}]`、`history`（最多 5 条摘要，可忽略）。未校准时 `threshold:0.15 / variantSet:'base' / keywordsCount:18 / rounds:0 / stats:null / updatedAt:null`。
   * `tts`：六个已保存标量 `{mode, edgeVoice, localVoice, rate, pitchHz, volume}`，外加 `modes:[{id,label,hint}]` 与 `voices:{edge:[{id,label,locale,gender,hint?}], local:[...]}`。`mode ∈ auto|edge|local`。2.4.0 实测在线列表 **14** 个（晓晓/晓伊/云健/云希/云扬/云夏/晓北/晓妮 + 台湾晓臻/晓雨/云哲 + 粤语晓曼/晓佳/云龙）；本机 SAPI 实测 `Microsoft David Desktop`(en-US 男)、`Microsoft Zira Desktop`(en-US 女)、`Microsoft Huihui Desktop`(zh-CN 女)。**列表一律来自后端动态渲染，不在 renderer 写死。**
   * `defaults.tts`：`{mode:'auto', edgeVoice:'zh-CN-XiaoxiaoNeural', localVoice:'Microsoft Huihui Desktop', rate:0.93, pitchHz:0, volume:1}`。
   * 首次调用要枚举本机 SAPI 语音，可能耗时约 1–3 秒；UI 先显示「正在读取设置…」骨架。`app.js` 在 `rendererReady` 成功后异步调用一次 `refreshInitialSettings()`（只更新普通朗读所需 `state.tts` 与 `state.wakeSettings`；失败仅 `console.warn`，不弹错），所以设置层实际打开时通常是缓存后的快速响应。
2. **`setTtsSettings`**：payload 为六个标量扁平对象 → `{ok:true, tts}`（`tts` 同 `getSettings.tts`）。成功即持久化 `state.tts`（并同步旧字段 `voiceName=edgeVoice`），并 emit `config`（`config.tts` 同值）与 `ready`。校验失败 reject 中文：`朗读驱动只能是自动、仅在线神经或本机语音。` / `所选在线音色不可用，请重新选择。` / `所选本机语音未安装，请重新选择。` / `语速需要在 0.7× 到 1.3× 之间。` / `音调需要在 -20Hz 到 20Hz 之间。` / `朗读音量需要在 0.5× 到 1.5× 之间。` 范围：`rate 0.70–1.30`（两位小数）、`pitchHz -20..20`（取整）、`volume 0.5–1.5`（两位小数）。renderer 客户端先校验一遍更友好的文案，再以后端 reject 为准。
3. **`ttsPreview`**：`{settings?:六标量草稿, text?:string}` → `{id, audio:Uint8Array, format, engine, voice}`。不保存草稿、不受 `autoSpeak` 影响；`auto` 在线失败才回退本机、`edge` 不回退、`local` 直接 SAPI。默认文本 `'你好，我是 Siri。这是现在的朗读声音。'`。失败 reject（英文原文可能来自在线 TTS）；UI 用 `试听失败：<原因>` 做 inline 状态，并 toast「试听暂时没能响起：<原因>」。
4. **`kwsCalibrate`**：`{positivePcm:ArrayBuffer, negativePcm:ArrayBuffer, sampleRate:16000}` → 成功 `{ok:true, applied:true, profile, message, evaluation}`。`profile` 是 main 归一化并已保存的新 profile（`rounds` 每次 +1，`updatedAt` 为本次时间）；`evaluation` 含 `positives.segments`、`negatives.segments`、`candidates`（实际试过的候选，恰好一个 `selected:true`）、`best`、`testedVariantSets`、`analyzedMs`。实测连续流 5×Siri + 3 句普通句耗时约 22–40 秒；UI 明示「正在本机逐组试听… 可能需要 20–40 秒」并轮询已用秒数。失败 reject 直接显示后端中文文案，例如「没有听到足够的「Siri」语音。…」「没有听到普通句子。…」「读普通句子时也触发了唤醒，旧设置保持不变。…」「这次没有识别到「Siri」，旧设置保持不变。…」。失败不改变旧 profile。PCM 为 16 kHz 单声道 PCM16、偶数长度，每段 0.8–25 秒；向导按正例上限 14 秒、负例上限 9 秒录音。
5. **事件 `{kind:'openSettings'}`**：`onBridgeEvent` 调 `openSettings()`。若面板尚未展开（或自身 `openSettings` 事件早到），app 记 `state.settingsWanted=true` 并 `requestExpand()`；`openVeil()` 消费该标记后再打开设置层。真实 tray 路径由 main 先 `showOrb()/expandPanel('settings')` 再发事件；飞行中由 main 排队落地后补发。mock/测试里直接 `window.__siriDemo.emit({kind:'openSettings'})` 可走同一路径。
6. **`config.tts`**：`handleConfig(evt)` 若 `cfg.tts` 是对象，只同步 `state.tts`（已保存标量）与 `ttsRevision`，不会覆盖 `SettingsUI` 的草稿。普通朗读 `maybeSpeak` 调用 `voice.playAudio(res.audio, {volume: clamp(state.tts.volume, 0.5, 1.5)})`；试听传草稿 `draft.volume`。`VoiceIO.playAudio(bytes, {volume=1})` 已用 WebAudio GainNode（内部限制 0.1–2）。

#### 9.8.2 设置层 DOM 与可访问性

* 壳：`#settings-layer`（`aria-hidden`，关闭时 `inert`）→ `#settings-panel`（`role="dialog" aria-modal="true" aria-labelledby="settings-title" tabindex="-1"`）→ `.settings-head`（`#settings-title`「Siri 设置」、`#settings-close`「关闭 Siri 设置」，title「关闭（Esc）」）→ `#settings-body`（`tabindex="-1"`，纵向滚动）。
* 主视图由 `SettingsUI.renderMain()` 渲染 `#settings-main` 与按 `order` 排序的 `<section class="settings-section" data-section="wake|tts">`。状态：`#settings-loading`（role=status，「正在读取设置…」+ 旋转星轨 + skeleton）、`#settings-load-error`（role=alert + `#settings-retry`）。加载/界面全部文本 `textContent`/`escapeHtml`。
* 语音唤醒区：`#wake-status-card`、`#wake-engine`（「专用声学唤醒 · 本地 KWS」）、`#wake-model`、`#wake-engine-state`、`#wake-threshold`、`#wake-keywords-count`、`#wake-variant-label`、`#wake-rounds`、`#wake-updated`、`#wake-stats`、主按钮 `#btn-calibrate`（未校准「开始校准」，已校准「重新读 Siri」，`data-settings-action="calibrate"`）。文案明确：5 遍 Siri + 两句普通话、本机逐组试听评估、命中加分/误唤醒扣分、**不是神经网络在线训练**、录音只在本机处理/不上传/不保存原音频。
* 向导（同一 `#settings-body` 切视图，根为 `#calibration-wizard[data-cal-step]`）：`positive-ready`（`#btn-cal-pos-start`、`.settings-back`）；`positive-recording` / `negative-recording`（`#cal-progress` role=progressbar、`#cal-progress-fill`、`#cal-timer` role=timer、`#cal-meter`/`#cal-level-fill`、`#btn-cal-pos-stop`/`#btn-cal-neg-stop`「读完了」）；`negative-ready`（`#cal-positive-summary`、`#btn-cal-neg-start`）；`analyzing`（`.settings-orbit.cal-orbit` 旋转星轨 + `.cal-pulse` 五点、`#cal-analyze-hint` role=status）；`result`（`#cal-result-message`、`#cal-result-threshold`、`#cal-result-keywords`、`#cal-result-rounds`、`#cal-result-hits`、`#cal-result-false`、`#cal-result-reward`、`#cal-result-latency`、`#cal-result-note`、`#btn-cal-again`「再读一次」、`#btn-cal-finish`「完成」）；`error`（`#cal-error-message` role=alert、`#btn-cal-again`、`#btn-cal-back`）。
* 朗读区：`#tts-mode`（select）、`#tts-mode-hint`、`#tts-voice`（select，`#tts-voice-hint`）、`#tts-rate`（range `.70–1.30` step `.01`，`#tts-rate-value` e.g. `0.93×`）、`#tts-pitch`（range `-20..20` step 1，`#tts-pitch-value` e.g. `+0 Hz`；`mode=local` 时 `disabled` 且 `#tts-pitch-hint` 说明本机不支持音调）、`#tts-volume`（range `.50–1.50` step `.05`，`#tts-volume-value` e.g. `100%`）、`#tts-dirty`（hidden，`已修改未保存`）、`#btn-tts-preview`（`aria-pressed`；文案 `试听 / 准备试听… / 停止试听`）、`#tts-preview-state`（role=status，试听状态/错误 inline）、`#btn-tts-save`（保存中… / 保存设置）、`#btn-tts-defaults`（恢复默认）、`#tts-feedback`（role=status 或 error 时 alert；`已保存` / 失败原因，`is-ok` / `is-error`）。每个 range 都同步 `aria-valuetext`。
* 焦点与键盘：打开后焦点到 `#settings-close`，加载失败到 `#settings-retry`，向导步骤切换后到主按钮（`focusLater` 30ms）；Tab trap 在 `#settings-panel` 的 keydown 中处理；Esc 在 `window` 的 `onGlobalKeydown` 最前面处理，**优先关闭设置，不会收起心语幕或打断录音之外的聆听**。打开时 `#app`/`#veil` 加 `is-settings-open`，`.veil__head`、`#thread`、`.dock`、`#orb-stage` 置 `inert=true`；关闭恢复。`#orb-stage` 的 240×240 命中区原本会盖到设置头右上角，打开设置时额外 `.app.is-settings-open .orb-stage {pointer-events:none}`。关闭后焦点回 `#btn-settings`。点击 `#settings-layer` 自身（面板外）也请求关闭。

#### 9.8.3 app 状态机与 KWS/校准联动

* `state` 新增：`settingsOpen:false`、`calibrationActive:false`、`settingsWanted:false`、`wakeSettings:null`、`ttsRevision:0`、`tts:{mode:'auto',edgeVoice:'zh-CN-XiaoxiaoNeural',localVoice:'Microsoft Huihui Desktop',rate:0.93,pitchHz:0,volume:1.0}`。`let settingsUI=null`；在 `new VoiceIO(...)` 后以 `SiriSettingsUI.createSettingsUI({bridge, voice, mock: MOCK_MODE, hooks})` 实例化，并挂 `window.__siriSettingsDiag = () => settingsUI.diag()`。缺少 `SiriSettingsUI` 的旧页面不报错（设置文件缺失时齿轮无操作）。
* `openSettings()`：未展开→`settingsWanted=true` + `requestExpand()`；已展开→取消 `cancelListening()`（VoiceIO 若在录），`settingsOpen=true`，加 class + inert，若正在朗读/试听先 `stopSpeaking({notifyMain:true})`，清 `wakeActionTimer` 但**保留 `pendingWake`**，`syncVisual()`（KWS `setSuppressed(true)` 停喂/清队列），再 `settingsUI.open()`。重复点击已打开为 no-op。
* `closeSettings({restoreFocus=true,resumePending=true})`：先 `settingsUI.close()`（取消录音、停试听、清 timer、stale token、清草稿/结果），再清 `settingsOpen/calibrationActive/settingsWanted`、移除 class/inert、`syncVisual()`。`isBusyForWake()` 现在为 `recording|transcribing|speaking|speakPending|revealing|pendingWake|wakeActionTimer|settingsOpen|calibrationActive`（**仍不包含 thinking/warming**，保持 2.3.1 barge-in）。因此设置关闭后的 `setSuppressed(false)` 自动 `_begin()` → **新的 `wakeStart`**；main 每次 `wakeStart` 都会带当前已保存 profile，worker 仅在 threshold/variant 改变时重建 spotter。关闭后若 `pendingWake` 且面板展开，恢复它。`requestCollapse` / `finalizeCollapse` / `handleRelaunch` / `handleHidden` 先关闭设置层（不恢复焦点/不续 pending），防止残留模态或音频。Esc 的全局处理见上。
* 校准向导使用 `bridge.call('kwsCalibrate', ...)`；成功/后端保存后立刻 `_applyWakeProfile(profile)` 更新设置内唤醒数据与 `hooks.onProfileApplied(profile,{stale})`。`stale`（用户在 analyzing 期间关闭了设置或重开新向导）时不渲染旧界面，但仍把 profile 同步到 app；若关闭后晚到 `meta.stale && !settingsOpen && wakeRuntime.mode==='kws' && state.wakeEnabled`，app 调 `wakeDetector.reset?.()`，以早于结果的旧 `wakeStart` 被作废并重建/加载新 profile。正常关闭/完成时不需要 `reset`：释放抑制的那次 `wakeStart` 已加载新 profile。成功「完成」回主视图并刷新唤醒卡，**点「完成」不自动关闭设置**；用户再按 Esc/× 后恢复监听。结果页/关闭后提示「现在可以正常喊 Siri 了」。
* 校准状态：`SettingsUI.cal = {phase,busy,positive,negative,result,error,recorder,...}`；`setCalBusy(true/false)` 通过 hook 同步 `state.calibrationActive`，每次录音/分析用递增 token 防并发和过期回调；`cal.positive/negative` 只保留 PCM 到本次向导结束（关闭即清空），不落盘、不写日志。录音最短 600ms 客户端检查；mock 和真实 Electron 都走同一 `startRecording/stopRecording/runCalibration`。
* TTS 草稿：`SettingsUI.settings`（后端视图）、`savedTts`、`draft` 三者分离；`isTtsDirty()` 比较六个标量；滑杆/select 任何修改立即停掉正在播放的试听、清 `ttsFeedback/previewError`，不自动保存。保存仅 `setTtsSettings(extractTtsScalars(draft))`；成功后 `settings.tts=res.tts`、`savedTts=draft=六个标量`、`ttsFeedback={type:'ok',text:'已保存'}`，`onSavedTts` 同步 app。失败保留草稿与 dirty，中文错误进入 inline（role=alert），saved/app/mock 不变。恢复默认只把 `defaults.tts` 回填草稿并标记 dirty，提示「已填入默认值，尚未保存。」，不自动保存。
* 试听：`startPreview()` 校验草稿→`hooks.stopNarration()`（先停普通朗读）→`ttsPreview({settings:草稿,text})`→`voice.playAudio(res.audio,{volume:draft.volume})`；`previewLoading/previewActive/previewAudioStarting` 驱动按钮/状态。再点按钮/切任何控件/关闭/取消录音都会 `stopSpeech()`；`onSpeechEnd()` 调 `settingsUI.notifySpeechEnd()` 复位。任何失败在 inline 显示「试听失败：…」并 toast；不保存。`onSpeechStart/End` 照旧驱动灵珠 `speaking` 视觉。
* `hooks`：`{onRequestClose, onSavedTts, onSettingsLoaded, onProfileApplied(profile,meta), onCalibrationActiveChange(bool), stopNarration, toast(msg,ms), announce(msg)}`；app 全部接入。`onSettingsLoaded(s)` 同步 `state.tts` 与 `state.wakeSettings`，不改 UI draft。
* 扩展新设置：`settingsUI.registerSection({id, title, order, render})` 注册有序分区；`render()` 返回 HTML，沿用 `.settings-section`/`.settings-card`/`.settings-btn`/`data-settings-action`。内置行为在 `_onBodyClick` 的 `switch (action)` 中分派；新增自定义动作时加一个 `case`（或用 `settingsUI.body.addEventListener` 委托自己的按钮）。壳层（加载/错误/滚动/焦点/Esc/打开关闭/APP hooks）无需重写。

#### 9.8.4 录音器 `window.SiriMicRecorder`

导出 `{MicRecorder, MockMicRecorder, RecordingError, RecordingCancelledError, floatToPcm16, resampleLinear}`（经典脚本 + CommonJS，可单测）。

* `new MicRecorder()` → `start({maxMs=14000,onProgress}) → Promise<{pcm:ArrayBuffer,sampleRate:16000,durationMs,wallMs,samples,level}>`；`stop()` 提前结束并 resolve 已录部分；`cancel(reason='录音已取消。')` 清理资源并以 `RecordingCancelledError` reject（`name='AbortError', code='RECORDING_CANCELLED'`）；`recording` getter；并发 `start()` 会先取消旧会话；`maxMs` 夹在 500–20000。使用 `getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false})` → `AudioContext({sampleRate:16000,latencyHint:'interactive'})`（不支持时用默认采样率 + `resampleLinear` 到 16k）→ `createScriptProcessor(4096,1,1)` 累计 Float32 → 每会话关闭时合并、重采样、`floatToPcm16`。错误映射 `RecordingError{code}`：权限/安全 `MIC_UNAVAILABLE`（中文提示到系统隐私设置授权）、无设备 `MIC_UNAVAILABLE`（检查麦克风连接）、占用 `MIC_UNAVAILABLE`、其他 `MIC_UNAVAILABLE`、音频环境失败 `MIC_CONTEXT`、整理失败 `RECORDING_FAILED`。结束/取消/失败统一清理 `onaudioprocess`、节点断开、`stream.getTracks().stop()`、`AudioContext.close()`、timer 与 `visibilitychange`/`pagehide`/`beforeunload` 监听。页面隐藏/离开会自动取消（promise reject），由向导显示错误并可重试。
* `MockMicRecorder` 绝不调用 `getUserMedia`：把虚拟 14s 压成约 0.5–1s 实时（`realMs=clamp(virtualMs/14,480,950)`）但进度用虚拟时长，产生 16k PCM16 正弦数据；支持 `start/stop/cancel/onProgress`，`simulated:true`。
* 测试注入（真实 Electron 校准不用真麦克风）：**在点击「开始读 Siri」之前**设置
  `window.__siriSettingsTestHooks = { createRecorder({mock, kind:'positive'|'negative', maxMs}) => recorder }`。返回对象同 `MicRecorder` 接口即可（最少 `start({maxMs,onProgress})`，返回 `{pcm:ArrayBuffer|..., sampleRate:16000, durationMs>=600}`）。`SettingsUI.createRecorder()` 优先用它；否则 mock 用 `MockMicRecorder`、真实用 `MicRecorder`。不需要 initScript/reload：`createRecorder` 在每次点击开始录音时读取当前 `window`。

#### 9.8.5 mock.js 的 2.4 设置契约

`createMockBridge()` 新增 `getSettings / setTtsSettings / ttsPreview / kwsCalibrate`：

* `getSettings` 延迟 `settingsDelay`（默认 90ms）→ `version:'2.4.0-mock'`、14 个 Edge 音色（`zh-CN-XiaoxiaoNeural` 默认等，含港台）、3 个本机音色（Huihui/Zira/David；Huihui 默认）、三种 `modes` 文案同后端、默认六标量同后端；`wake` 未校准为 `.15/base/18/rounds 0/stats null`，`variantSets` + `history`。
* `setTtsSettings`：同后端客户端校验（中文消息）；保存六标量，约 8ms 后 `emit({kind:'config', config:{tts: ttsView()}})`；返回 `{ok:true, tts}`。
* `ttsPreview`：校验草稿/已保存→延迟 `previewDelay`（默认 55ms）→生成**真实可解码的 16k 单声道 PCM16 WAV**（`buildMockPreviewWav`，默认 1.05s，正弦包络；local 用 245Hz，其它 330Hz）返回 `{id,audio:Uint8Array,format:'wav',engine:'mock-edge-neural'|'mock-sapi',voice}`。mock 的 `voice.playAudio` 走真实 WebAudio 解码链路，因此试听按钮、音量、onSpeechEnd/active 时序与真实环境同构。
* `kwsCalibrate`：校验 PCM 非空/长度≥1600 bytes/sampleRate=16000→延迟 `calibrateDelay`（默认 1400ms）→第 1 轮返回 `{threshold:0.15,variantSet:'base',variantLabel:'标准 18 个发音',keywordsCount:18,rounds:1,stats:{positivesDetected:4,positivesTotal:5,negativesFalse:0,negativesTotal:2,reward:8,avgLatencyMs:62}}`，第 2 轮起返回 `prefix_sir` / `0.12` / `18 个发音 + sir 前缀` / `18` / `rounds+1` / `5/5,0/2,reward:10,58ms`；`updatedAt` 为当前 ISO，`wakeProfile` 更新、`history` 累积；构造 `evaluation`（positives/negatives segments、候选列表含 `selected:true`、best、`testedVariantSets`、`analyzedMs=calibrateDelay`）。**仅示意轮次增长，数值不是真实 backend 评分。**
* mock 失败/时序控制（`bridge.__mock`，2.4 起 app 在 MOCK_MODE 把同一对象挂为 `window.__mock`，也在 `window.__siriDemo.mock`）：`failNext(type, message='模拟失败，请稍后再试。')`（下一次该 type 的 `call` 在 15ms 后 reject 该消息，一次性；也覆盖 `getSettings/setTtsSettings/ttsPreview/kwsCalibrate`）、`setSettingsDelay(ms)`、`setCalibrateDelay(ms)`、`setPreviewDelay(ms)`、`getTtsSettings()`、`getWakeProfile()`。原 `emit/info/setAutoSpeak/...` 保持。

#### 9.8.6 诊断与测试钩子

* `window.__siriSettingsDiag()` 返回：`open, view('idle'|'loading'|'load-error'|'main'|'calibrate'), loading, loadError, savedTts, draft, dirty, ttsSaving, ttsFeedback, wake{engine,model,threshold,variantSet,variantLabel,keywordsCount,updatedAt,rounds,stats,ready,state}, voiceCounts{edge,local}, calibration{phase,busy,positiveMs,negativeMs,rounds,error}, preview{loading,active,starting,error}, activeElement, focusInside`。纯只读，不暴露 PCM/录音内容。
* `window.__siriVoiceDiag()` 末尾新增：`settingsOpen, calibrationActive, settingsWanted, ttsMode, ttsVolume, wakeProfile{threshold,variantSet,variantLabel,keywordsCount,rounds,updatedAt}`。原有字段保持不变。
* `window.__siriWake.getDiagnostics()` 末尾新增：`variantSet, profileUpdatedAt`（见 §9.7）。
* `window.__siriDemo`（仅 mock）新增：`mock`、`settingsUI`、`openSettings()`、`closeSettings(options)`；`snapshot()` 新增 `settingsOpen, calibrationActive, settingsView, settingsWanted, tts:{mode,edgeVoice,localVoice,rate,pitchHz,volume}`。既有字段不变。
* `window.__siriSettingsTestHooks.createRecorder` 见 §9.8.4。

#### 9.8.7 测试入口与实测结果（Siri 2.4 历史记录；对应自测文件现已被 2.5 的 51 项版本替换，见 §9.9.5）

```powershell
# 无头 Chrome + MOCK_MODE（520×700 @1.5 与 320×640 @1.5）
cd siri\src\renderer\.preview
node settings-test.mjs          # 31/31；截图/JSON 写入 captures/
node mic-recorder-test.mjs      # 8/8；Chrome fake mic 真实 getUserMedia 录制 + 取消/权限
node test.mjs                   # 既有 57/57
node motion-test.mjs            # 51/51（gear 加入后仍满足全部布局断言）
node motion-bridge-test.mjs     # 11/11

# 真实 Electron + 真实 main/services/KWS worker（独立 state/userData，不碰生产）
cd siri
$env:SIRI_E2E_TAG='voice-settings'
node tests/e2e/settings.mjs     # 24/24；约 75–95 秒
node --test tests/wake/wake-match.test.mjs tests/wake/wake-vad.test.mjs tests/voice/voice-vad.test.mjs tests/wake/kws-detector.test.mjs   # 27/27
node tests/wake/kws-state-e2e.mjs       # 通过（tray 启停/suppress/resume）
node tests/wake/kws-bargein-e2e.mjs     # 通过（思考中 feed / 打断 / TTS 冻结）
```

结果与截图（供 lead 复制进 docs/proofs）：

* `.preview/captures/settings-test-results.json`：31 项逐项结果 + 错误列表；`captures/settings-520-main.png`、`settings-520-tts.png`、`settings-520-tts-preview.png`（真实 WAV mock 试听 + 音量 80% 状态）、`settings-520-cal-positive.png`、`settings-520-cal-analyzing.png`、`settings-520-cal-result.png`、`settings-520-cal-result-2.png`、`settings-520-cal-error.png`、`settings-320-main.png`、`settings-320-tts.png`、`settings-320-cal-positive.png`。0 pageerror / 0 console error。
* `.preview/captures/mic-recorder-test-results.json`：8 项。真实（Chrome fake mic）录制得到 16 kHz PCM16 ArrayBuffer（1200ms 上限实际 1024ms/32768 bytes，前向进度、自动停、track 结束）；提前 `stop()` 256ms/8192 bytes；`cancel()` 正确 reject `AbortError/RECORDING_CANCELLED` 且 track 结束；权限拒绝映射中文 `RecordingError(MIC_UNAVAILABLE)`；`MockMicRecorder` 的 `getUserMedia` 调用次数为 0。
* `.preview/captures/electron-settings-e2e-voice-settings/`（复制自 `.tmp/settings-e2e-voice-settings/`）：`results.json`（24 项、时间、每个 step/断言详情）、`electron-01-settings-main.png` … `electron-10-after-calibration-resumed.png`。最近一次真机/Electron 实测：齿轮打开 800ms（已缓存 getSettings；设置骨架仍在慢首读时显示）；真实 KWS 打开设置即 `suppressed:true, feeding:false, holding:true`，450ms 内 `wakeFeedCount` 冻结（14→14）而 `framesSeen` 仍增（29→33）；关设置后 19ms 内重新 `feeding:true` 且 `wakeStartCount` 1→2；真实本地 SAPI 慧慧试听耗时 9.5s（含约 5.5s 合成）→ 236416 bytes WAV，解码 4924ms，`GainNode=0.8`；保存后 UI/后端/`state.json` 回读均为 `{mode:'local',edgeVoice:'zh-CN-XiaoxiaoNeural',localVoice:'Microsoft Huihui Desktop',rate:1.08,pitchHz:4,volume:0.8}`；关闭后普通问答「现在几点了？」由真实本地 TTS 朗读（185600 bytes，解码 3866ms，`volume/GainNode=0.8`，视觉 `speaking`），随后 KWS 恢复（`wakeStartCount` 2→3）；真实校准（注入 5×Siri 12.476s + 3 句普通句 10.25s PCM）**analyzing 32.173s / 总 35.375s**，返回 `命中 5/5、误唤醒 0、阈值 0.15、base、18 个关键词、reward 10、平均 186 ms`，`getSettings.wake` 与 `state.json.kwsProfile` 已保存 `rounds:1`，关闭设置后新的 `wakeStart` 返回 `profileUpdatedAt='2026-12-28T05:27:49.345Z'` 与后端 `updatedAt` 完全一致（`wakeStartCount` 3→4），0 pageerror / 0 console error。
* 真机说明：`tests/e2e/settings.mjs` 的 `window.__ttsProbe` 只包装 `SiriVoice.VoiceIO.prototype.playAudio` 记录 `{phase,volume,byteLength,result,gain,durationMs,visualAfter,previewActive}`，不改播放行为；本次运行使用 `--mute-audio` + `--use-fake-device-for-media-stream`（静音 WAV）+ `SIRI_AUTO_HIDE_ENABLED=0`，独立 `.tmp/settings-e2e-*-voice-settings`，只启动 `node_modules/electron`，未启动打包版/生产 Siri。

#### 9.8.8 契约偏差、已知限制与注意事项

* **与最初契约的差异**：实际 `voices.edge` 为 14 个（含台湾 3 + 粤语 3），`voices.local` 实测为 David/Zira/Huihui 三个；UI 完全按 `getSettings.tts.voices` 与 `modes` 动态渲染（mock 用 14+3 对应对照）。2.4.0 实际 `setTtsSettings` 的在线/本机校验文案是「请重新选择」而非最初消息里的「请换一个音色再试」；UI 只把 `Error.message` 去掉 IPC 前缀后显示，所以以后端实际中文为准（mock 用「请换一个音色再试」不参与真实断言）。
* 2.4 新增的 `isBusyForWake()` 只加入 `settingsOpen|calibrationActive`；**不要**把 `brain warming/thinking` 加回（会破坏 2.3.1 barge-in）。设置打开强制 `busy` 的原因是要暂停 KWS，避免向导录音/试听与声学流抢麦克风、自触发。
* `onProfileApplied({stale:true})` 晚到路径在关闭后调用 `wakeDetector.reset()`（仅 KWS 且 `wakeEnabled` 且设置已关时）；若 detector 正 `_startPromise`，`reset()` 通过 epoch 使旧流在结束后自动重建；若当时 holding（刚命中）则待 `cancelHold` 后新流会使用已保存 profile。分析中关闭设置**不会取消后端 kwsCalibrate**（它已在本机跑），只是忽略过期 UI 并最终应用 profile；原 PCM 随 settingsUI.close 清掉。关闭后若要重新校准需打开设置重新走一轮（`rounds` 由后端继续累加）。
* 真实试听：本次真机只跑了本地 SAPI 慧慧（避免网络/服务可用性让 E2E 波动）；在线 Edge 试听走同一 `ttsPreview` 分支（`mode=auto|edge`），由后端/lead 的在线实测与单测覆盖，mock 覆盖所有 mode 的 UI/音量/停止/错误路径。真机首轮本地 SAPI 合成约 5–6 秒，试听期间按钮会停在「准备试听…」并禁用，完成后变「停止试听」；用户若在合成阶段关闭设置，token 使结果丢弃且不会播放。
* `getSettings` 首读慢（本机枚举 SAPI）：renderer 在 `rendererReady` 后异步预读一次，因此设置层首次打开通常会快（实测 0.8s 含转场）；若后台/旧主进程无缓存或失败，仍显示「正在读取设置…」或错误重试。`getSettings` 失败不会阻塞主界面（只 console.warn）。`__siriVoiceDiag()` 的 `ttsMode/ttsVolume` 在预读完成前可能是默认 `auto/1`，打开设置后 `onSettingsLoaded` 会同步。
* mock 的 `kwsCalibrate` 是用于 UI/截图/状态机的示例数据（第 1 轮 4/5、第 2 轮切换 prefix_sir/.12），**不是**真实评分逻辑；真实后端用 fixture 校准可得到 5/5、base/.15、reward 10、平均 186ms（视机器而定），并非固定 mock 数字。测试不要对 mock 延时/轮次结果与真实 backend 数值做同一断言。
* 真实 Electron E2E 不依赖真人/真麦克风：校准用 `window.__siriSettingsTestHooks.createRecorder` 注入由 `tests/wake/fixtures/siri-hi-sapi.wav` 等拼出的 16k PCM（与 `tests/settings/kws-calibrate.test.mjs` 同配方）；真实麦克风录音器用 `.preview/mic-recorder-test.mjs` 的 Chrome fake mic 单独验证。真机未直接点击系统 tray 图标：验证的是真实 main→renderer `webContents.send('siri:event',{kind:'openSettings'})` 事件路径与齿轮路径；tray 菜单构建/`openSettingsFromTray()` 属于 main/lead 范围。
* 320px 是紧凑断点（`@media (max-width:380px)`）：设置面板内缩至 9/7px，wake 指标、field-row 单列；380px 以下工具栏隐藏装饰性 sonar 且按钮只留图标（`aria-label`/`title` 保留，朗读状态图标仍切换），这是为容纳第 6 个齿轮而做的响应式取舍；520px 仍保留 sonar + 文案 + 6 控件一行（既有 layout 断言继续通过）。
* 若以后迁移到其它 TTS 引擎或新增设置区，只需扩展 `getSettings/setTtsSettings`（或新 IPC）与 `SettingsUI.registerSection`；`#settings-main` 的 section 顺序由 `order` 决定，不要把领域逻辑塞进 `app.js` 的模态生命周期之外。

### 9.9 Siri 2.5 · 个性化唤醒学习、固定短语动作与隐藏动作链路

2.5 的 renderer 把 2.4 的固定读法校准向导替换为多场景学习，并新增第三个设置分区「短语动作」以及 `action` 应答链路。主进程实际版本 `2.5.0`；`kwsCalibrate` IPC 和旧 profile 字段仍在后端保留兼容，但 renderer 不再调用/展示旧向导。

#### 9.9.1 实际后端契约（2.5.0，已真机核对）

`getSettings` 在 §9.8.1 基础上：

* `version:'2.5.0'`。
* `wake` 新增：`effectiveThreshold`（实际生效阈值；个人化激活时常为 `min(profile.threshold, personal.candidateThreshold)`，实测 `0.10`）、`profileThreshold`（保存的基础阈值，实测 `0.15`）；`threshold` 是保存的基础 profile 阈值（实测激活后仍为 `0.15`）。`wake.personal`：
  `active, positives, negatives, coveredCount, scenariosCovered[], samples[{id,kind:'positive'|'negative',scenario,scenarioLabel,createdAt,ms,frames,source:'scene'|'daily'|'negative'}], gateThreshold, candidateThreshold:0.10, minPositives:3, minScenarios:2, maxPositives(后端附加), intraMin, intraMedian, negativeMax, autoCollect:true, updatedAt`。`samples` 只含摘要，**无 PCM、无特征**。`scenarios` 为 9 个手工场景 `{id,label,hint}`：`normal`(平常叫一声)、`soft`(小声叫)、`far`(隔远一点)、`fast`(着急时叫)、`slow`(慢一点叫)、`tired`(刚睡醒叫)、`bright`(提高音调)、`noisy`(有背景声时叫)、`walking`(走动着叫)；`:daily`/`:negative` 是样本的 scenario，不在场景卡列表中。UI 一律按 `wake.scenarios` / `wake.personal` 动态渲染。
* `phrases`：`{values:{hide,openSettings,newConversation}, actions:[{id,label,description,reply,defaults[],phrases[]}]}`；动作固定顺序 hide → openSettings → newConversation。2.5.0 真实默认条数：hide 24 条（含「退下」「你先退下」「没事了」「再见」等）、openSettings 4 条（含「打开设置」「打开 Siri 设置」）、newConversation 5 条（含「新对话」「开始新对话」）。`reply` 固定为「好的，我先退下。」「好的，设置打开了。」「好，我们重新开始。」。**mock 的条数更少（4/2/2，用于预览/测试简化），真实 app 永远使用后端给的内容**。
* `tts`/`defaults` 同 §9.8.1（14 Edge + 3 本机）。

新 IPC：

1. **`kwsLearnSample`**：`{kind:'positive'|'negative', scenario:<id>, pcm:ArrayBuffer, sampleRate:16000}` → `{ok:true, applied:true, sample:{id,kind,scenario,scenarioLabel,createdAt,ms,frames,source}, personal:<public>, message}`。`kwsSvc.extractSample` 在 worker 内用 `wake-personal.cjs` 提取紧凑 MFCC 模板（`encoding:'wake-personal-mfcc13-v1'`），原音频不落盘；真实主进程要求 PCM 偶数长度、0.45–8 秒（`<0.45s` 报「这句太短了。自然叫一声「Siri」，再试一次。」或反例「这条反例太短了，再录一次吧。」，`>8s` 报太长；没提取到报「没有听到可学习的声音，请再录一次。」）。UI 每次最长 **3.5 秒**（`LEARN_RECORD_MAX_MS=3500`），最小 600ms 客户端先拦；`<600ms` 给「录音太短了，再叫一声「Siri」试试。」。`kind:'positive'` 的 scenario 必须是 9 个手工场景之一；`negative` 固定 `scenario:'negative'`、`scenarioLabel:'反例'`。后端在正例 ≥3 且覆盖 ≥2 种手工场景且可算 intraMin 时自动 `active:true`；用同一 Siri 夹具重复三个场景实测得到 `active:true, gateThreshold:0.78, threshold:0.10, profileThreshold:0.15`，每次真实 `ms:640`（自动截取最长语音段），返回的 `message` 由后端生成（例：「已记住这句「平常叫一声」。现在有 1 句、1 种情况；再听 2 句、再覆盖 1 种情况，就可以按你的方式认你了。」「已记住这句「隔远一点」。现在学过 3 句、3 种情况，已开启个性化判别：之后会按你的叫法来认「Siri」。」「已记住这条反例。现在有 1 条反例，能更稳地挡住不像你的声音。」）。
2. **`kwsSetPersonalOptions`**：`{autoCollect:boolean}` → `{ok:true, personal:<public>}`；真实错误如「日常继续学开关只能是开或关。」「保存学习偏好失败，请再试一次。」。保存后 `state.kwsProfile.personal.autoCollect` 持久化；日常唤醒时只有 `active && autoCollect` 才附带给主进程模板。
3. **`kwsResetPersonal`**：`{}` → `{ok:true, applied:true, wake:<完整 wake public>}`；清空正/反例样本与个人门控，保留基础阈值/变体、TTS、短语与 `autoCollect` 偏好；`updatedAt` 更新；main 同时清 `pendingDailyTemplate`。
4. **`setPhraseActions`**：`{values:{hide:[...], openSettings:[...], newConversation:[...]}}`（也接受裸 values/`publicPhraseSettings` 输出）→ `{ok:true, phrases:<public>}`。真实校验：`strict` 下字符串数组、trimmed 非空、每条 `Array.from(value).length` 1–24、每动作 ≤24、**全部动作合计 ≤60**、按 `compactPhrase`（trim→lowercase→去空白/标点/符号，**不**去尾语气词）**全局跨动作查重**；动作数组可显式为空（表示该动作暂无短语，允许保存）；未知动作键报错；类型错误报错。真实中文错误如「短语“…”在“退下 · 隐藏助手”里重复了，请只保留一条。」「短语“…”同时出现在“…”和“…”里，请只保留一个。」「…最多填写 24 条短语。」「全部动作合计最多 60 条短语，请删减一些。」。UI 本地会先拦空值、>24 字、本动作重复、跨动作重复、合计 60，但以后端 reject 为准并原样展示。
5. **`hideOrb(payload)`**：主进程 `hideOrb(reason,{force,instant})`。强制路径 renderer 调 `bridge.call('hideOrb',{reason:'command', force:true})`；真实实现会先（若展开）结束展开态并向 renderer 发 `{kind:'collapse', reason:'command'}`，然后淡出整窗、完成时发 `{kind:'hidden', reason}`、返回 `{ok:true}`（已隐藏/淡出中返回 `{ok:true, already:true}`）；非 force 且展开时返回 `{ok:false, reason:'expanded'}`。`showOrb()`/`expandPanel()` 恢复显示（真实 wakeDetected/openSettings/relaunch 路径会先 showOrb）。
6. **短语动作 answer**：main 的 `handleAsk` 先用 `phrases.matchPhraseAction`（整句匹配，trim/lowercase/去空格与标点/符号；输入可在配置短语后多出 `吧啦呀啊嘛哦呗` 语气尾词；不会去「了/吗/呢」）匹配；命中后 `runPhraseAction(id,hit)` 以 `publishAnswer` 发出 `{kind:'answer', id, text: action.reply, local:true, skillId:'phrases', action: action.id, actionId: action.id}`。**`evt.action` 是唯一触发依据**；`data.action`/嵌套 action 不处理。`newConversation` 时 main 先取消在途 DSH、清 `sessionId`、`brainSvc.newSession()` 等，再发 answer；renderer 只清可见会话 UI 并展示这条应答，**不得**再发 `newSession`/`notice`。`hide` 与 `openSettings` 同理直接发 answer。
7. **`wakeStart`/`wakeFeed` 个人化字段**：`wakeStart` 返回平铺 `threshold`（实际生效，激活后 0.10）、`profileThreshold`（基础 0.15）、`personalActive`、`personalSamples`（正例数）、`personalGateThreshold`（未激活 null）、`personalCandidateThreshold`（0.10 或未激活 null）、`profileUpdatedAt`。`wakeFeed` 命中候选时可能带 `personal:{active:true,evaluated:true,accepted,score,bestScenario,bestScenarioLabel,threshold,candidateMs,latencyMs,fallback?,template?}`；`template` **仅** `active && autoCollect && accepted` 时存在：`{encoding:'wake-personal-mfcc13-v1', frames, dims:13, ms, data:<base64 float32 LE 归一化特征>}`；`accepted:false` 时顶层 `keyword:''`，renderer 忽略。wake-kws `_handleDetection(keyword,result)` 把 `result.personal.template` 挂到 onWake 的 `personalTemplate`；`app.dispatchWakeSignal` 的 KWS `wakeDetected` payload 仅在存在时带 `personalTemplate`（并在 `wakeRuntime.lastPersonalTemplateAt` 记时）；main 将模板置为 `pendingDailyTemplate`，只有随后 30 秒内真的来了 `ask` 才 `addSample(...scenario:'daily', source:'daily')` 保存为日常样本。renderer 不保存模板、不计算特征。

#### 9.9.2 新 UI 结构（DOM 与状态）

* **唤醒区**（`order:10`）：h3 `#settings-wake-title`「让 Siri 学我的叫法」，说明明确「不用固定读法」「音频不上传、不保存原声；只在本机用特征做比对」。状态卡 `#wake-learn-card[data-personal-active]`：`#wake-engine`、`#wake-model`、`#wake-engine-state`（`引擎已就绪`/`个人门控已开启`等）；`#wake-status-title`（未激活「再学一点，让 Siri 记住你的叫法」/已有样本「再学一点，就更懂你的叫法」/激活「正在按你的叫法守听」）；`#wake-learn-progress`（激活「已学 N 句，覆盖 M 种情况」，未激活「再学一点：已学 p/minPos 句 · 已覆盖 c/minSc 种情况」）；`#wake-learn-desc`；未激活时 `.learn-bars` 两条进度（样本/情况）；指标 `#wake-positives`（`N 句` + 反例 small）、`#wake-covered`（`c / 9`）、`#wake-gate-state`（`已开启`/`再学一点`）、`#wake-updated`；`#wake-gate`（激活「候选阈值 0.10 + 个人相似度 ≥ 0.78」；未激活「当前基础阈值 0.15 · 学够 3 句并覆盖 2 种情况后自动改用你的叫法门控」）；`#wake-covered-tags`（已学场景 chip + 可选「日常继续学 +n」）；`#wake-secondary`（引擎/基础阈值/关键词数；若旧 `rounds>0` 仅以小字附「旧版固定读法校准记录：第 N 轮」）。旧 `#btn-calibrate`、`#calibration-wizard`、`#cal-*` 全部消失。
* **场景卡**：`#wake-scenarios` 下 9 张 `.scenario-card`（`id=scenario-card-<id>`、`data-scenario-id`）；每张标题、hint、`#scenario-count-<id>`（`还没录过`/`已录 N 句`）、按钮 `#btn-learn-<id>`（`data-settings-action="learn-positive"`，文案 `录这一句`/`再录一句`，录音或保存中全部 disabled 并显示 `请稍候…`）。已学过的卡片加 `.is-done`。
* **录音/保存面板**：`#learn-recorder[data-phase="recording"|"saving"]`。录音时 `data-kind=positive|negative`、`data-scenario`，`#learn-rec-title`（`正在听你叫「Siri」 · 场景名` 或 `正在听你说一句普通的话…`）、`#learn-rec-hint`、`#learn-progress[role=progressbar]`+`#learn-progress-fill`、`#learn-timer[role=timer]`、`#learn-level-fill`、`#btn-learn-stop`（`说完了`→`正在整理录音…` disabled）、`#btn-learn-cancel`（仅 recording 显示；saving 时无按钮，只显示旋转状态与「正在记住这句叫法…」）。每次最长 3500ms；mock `MockMicRecorder` 压缩约 480ms；真实 `MicRecorder` 走 getUserMedia；`window.__siriSettingsTestHooks.createRecorder({mock,kind,maxMs,scenario})` 可在点击时覆盖（必须返回有 `start({maxMs,onProgress})` 的 recorder；可选 `stop()/cancel()`）。学习结果由后端 `message` 直接显示在 `#wake-feedback[role=status|alert]` 并 toast/announce。
* **可选反例/开关/清空**：`#btn-learn-negative`「录一条反例」、`#wake-negative-count`「已学反例 N 句」；`#wake-auto-collect` checkbox（自绘 `.learn-toggle__track`，label 点击切换，`aria-describedby="wake-auto-collect-hint"`）→ `#wake-options-state`（成功 `已开启：…`/`已关闭：…`；失败 `.is-error` role=alert 并回滚）；`#btn-wake-reset`「清空已学的声音」（无样本时 disabled）→ 二段 inline `#wake-reset-confirm`（说明清空 N 句正例/M 句反例、不影响 TTS/短语；`#btn-wake-reset-cancel`「先不删」/`#btn-wake-reset-confirm`「确认清空」）；成功后回到默认、`#btn-wake-reset` disabled、TTS/短语不动。`#wake-feedback` 留在状态卡与场景区之间，错误保持到下一次操作/重录。
* **短语区**（`order:30`）：h3 `#settings-phrases-title`「短语动作」、`#phrases-dirty`「已修改未保存」、说明（整句匹配、忽略大小写/空格/标点、可带吧/啦/呀等尾词、自定义优先于其它本地技能、别和常用指令冲突）。`#phrases-list` 中每个 `.phrase-card`（`id=phrase-card-<actionId>`）含 `h4` label、`.phrase-card__desc`、`.phrase-reply`（应答文案）、`#phrase-chips-<id>` 内 `.phrase-chip`（文本 + `button.phrase-chip__x[data-settings-action="phrase-remove"][data-action-id][data-index]`，aria-label「删除短语：…」）、`#phrase-input-<id>`（maxlength 24，`data-phrase-input`）、`#btn-phrase-add-<id>`（添加；Enter 也可添加）、`#phrase-error-<id>`（role=alert；本地空值/超长/重复提示）、`#phrase-count-<id>`（`已添加 n / 24 条`）、`#btn-phrase-default-<id>`（每动作恢复默认）。底部 `#btn-phrases-defaults-all`「全部恢复默认」、`#btn-phrases-save`「保存短语/保存中…」、`#phrases-feedback`（`已保存`/error role=alert/neutral 尚未保存）、`.phrases-note`（只绑定三个安全动作，不支持任意命令；退下先应声再隐藏）。草稿 `phrasesDraft` 与保存值 `savedPhrases` 分离；任何增删/恢复默认只改草稿并置 dirty，不自动保存；保存成功用返回的 `phrases` 重置草稿/清 dirty；保存失败保留草稿与输入并显示后端中文原文；保存前输入框里未点添加的非空文本会按同规则校验并自动并入草稿（避免「输入了却漏存」），输入有误则聚焦输入并保留。`#btn-phrase-default-*`/`全部恢复默认` 只回填草稿并显示 neutral 提示，仍需保存。
* **未保存保护**：`SettingsUI.requestClose({force})`。× 与遮罩的 `_requestClose`、以及 app 的 Esc 都经它（`onGlobalKeydown` 调 `settingsUI.requestClose()`）。当 `!learnBusy && (isTtsDirty() || isPhrasesDirty())` 时不直接关闭，而是在面板底部追加 `#settings-leave-guard[role=alert]`（「有修改还没保存」+ `#btn-leave-keep` 继续编辑 / `#btn-leave-discard` 放弃修改并关闭），焦点到「继续编辑」；继续编辑移除守卫并保留草稿/dirty；放弃则 `onRequestClose` 走正常 `closeSettings` 清理；学习录音/保存进行中或没有未保存改动时直接关（录音中 Esc 会取消录音并关闭）。guard 是动态子节点，不写死在 index.html。

#### 9.9.3 App 动作/隐藏生命周期（`app.js`）

* state 新增 `pendingDismiss:null`。`maybeSpeak` 现在返回结果对象 `{status:'played'|'simulated'|'off'|'skipped'|'failed'|'stopped'|'cancelled'|'empty'}`：真实音频播放时**等到** `onSpeechEnd`（`speechEndWaiters` 由 `waitForSpeechEnd()` 注册，含超时保护 `max(4000,durationMs)+5000`）；mock 模拟朗读等待 `voice.simulated` 结束（`simMs+4000` 保护）；自动朗读关/无音频/失败立即返回对应状态；被新提问/静音/停止打断时返回 cancelled/stopped。`onSpeechEnd()` 仍设置 `state.speaking=false`、syncVisual、通知预览，然后结算 waiters。现有调用处只看副作用，不依赖返回值；普通回答行为不变。
* `handleAnswer(evt)` 只读顶层 `evt.action`（`hide|openSettings|newConversation`）。先 `cancelPendingDismiss()`、设置 `brain='answering'`、appendAnswerTurn、syncVisual、engine.pulse，然后 `const speechPromise = maybeSpeak(text, evt.id)`：
  * `hide`：`armPendingDismiss(evt, speechPromise)`，不立即隐藏。`state.pendingDismiss={token,actionId,answerId,createdAt,phase:'waiting'|'dwell',timer}`；`speechPromise.then(outcome→ scheduleDismissCheck(token, hadVoice ? 140ms : 650ms))`。即**有真实/模拟语音时等实际播放结束再停 140ms**；`off/skipped/failed` 等没有语音时从结果返回起给 650ms 可感知停留；只有语音被停止且 pending 仍有效（不是新交互取消）才进入 dwell。`scheduleDismissCheck` 到点且 pending token 未变、未打开设置 → `dismissAssistant('command', token)`。`isBusyForWake` 与 `isBusyForAutoHide` 都包含 `state.pendingDismiss`，待隐藏期间 KWS 不再开新流、普通自动隐藏不会抢跑。
  * `openSettings`：`openSettings({preserveSpeech:true})` 立即打开设置层，但**不调用 `stopSpeaking`**（`preserveSpeech` 时跳过），因此真实 TTS 的应答可继续在设置打开后播出（实测打开时 `speaking:false, speakPending:true`，随后 `playAudio` 收到 121756 bytes、播放 2536ms、GainNode 0.8）。普通手动打开设置仍默认停止朗读。`openSettings` 顶部 `cancelPendingDismiss()`。
  * `newConversation`：`resetConversationViewForAction()`——`cancelPendingDismiss`、`stopSpeaking({notifyMain:false})`、取消录音、清 `transcribing`/forcedVisual、`hardResetConversation()`（清 thread/turns/reveal/sessionSeq/brain 并重画空白）、announce「已开始新的对话」；然后正常 append 本条应答并朗读。**不调用 `bridge.call('newSession')`**；实测真实 main 重置后收到的 `.turn--siri` 仅 1 条、`.turn--user` 0 条，无 pending/error 残影。普通用户点「新对话」仍走原 `newConversation()` 发 `newSession`，两者互不重复。
* `dismissAssistant(reason='command', token)`：先清 pendingDismiss；若 `settingsOpen/settingsWanted/hidden` 则返回；记 `wasExpanded`；清 idle/wake pending 定时器、`pendingWake=null`；把当前墨入回合标记完成并清 `revealTimer/revealing`，`brain='idle'`、`speakSeq+=1`、`speakPending=false`、若 `voice.speaking` 调用 `voice.stopSpeech()`、`speaking=false`、取消录音/转写；然后本地应用隐藏/折叠状态：`expanded=false, hidden=true, hidingOrb=false`、`#app` 移除 `is-expanded/is-listening` 并加 `is-hidden`、veil inert/aria-hidden=true、orbStage aria-expanded=false/aria-label 恢复、`updateHitRegions()`、`syncVisual()`（此时 pendingDismiss 已清 → KWS 可重新监听）、`engine.stop()`；随后 `await bridge.call('hideOrb',{reason,force:true})`。main 收到后会再发 `{kind:'collapse'}`（renderer `finalizeCollapse` 幂等）以及淡出完成后的 `{kind:'hidden'}`（`handleHidden` 幂等）。若 `hideOrb` 返回 `{ok:false}` 或抛错，且期间没有新的唤醒/设置请求/交互（`hidden && !pendingDismiss && !settingsOpen && !settingsWanted`），则回滚显示：移除 `is-hidden`、恢复原展开态与 veil/orbStage 属性、重启 engine、syncVisual、若原展开则重排 idle 定时器、toast「这次没能顺利退下，我还在。」。
* 取消 pending：`cancelPendingDismiss()` 在 `handleWake`、`openSettings`、`handleHidden`、`handleRelaunch`、`finalizeCollapse`、`requestCollapse`、`handleErrorEvent`、`handleAnswer`、`setAutoSpeak`、`hardResetConversation`、`newConversation`、`submitText`、`startListening`、`onInputKeydown`、`onGlobalKeydown` 调用；`wireDom` 还监听 `#app` 捕获阶段 `pointerdown` 和输入框 `input`，任何新点击/输入都会丢弃待隐藏。这样「退下」应答后用户立刻继续说话/打字/点设置，不会过一会儿被旧的隐藏定时器藏掉。`openVeil()` 开头若处于 hidden/hidingOrb（托盘/DOCK/settings 召回可能直接发 expand），会清除 hidden、移除 `is-hidden`、重启/诞生 engine 再展开。
* `handleAnswer` 其他清理：`handleErrorEvent`/`handleHidden` 也取消 pending；未知 action 与嵌套 data.action 不会触发任何动作。
* 诊断新增：`__siriVoiceDiag()`：`speaking`、`speakingReal`、`speakPending`、`pendingDismiss:{actionId,phase}|null`、`lastPersonalTemplateAt`、`wakeProfile{threshold,profileThreshold,variantSet,variantLabel,keywordsCount,rounds,updatedAt,personalActive,personalPositives,personalCovered,gateThreshold,candidateThreshold}`；`__siriWake.getDiagnostics()`：`profileThreshold`、`personalActive`、`personalSamples`、`personalGateThreshold`、`personalCandidateThreshold`、`lastDetection.personalTemplatePresent`；`__siriSettingsDiag()`：`wake{threshold,profileThreshold,personal,scenarios,...}`、`learning{phase,kind,scenario,busy,error,message,messageType,stopping,recorderActive,optionsBusy,optionsError,optionsMessage,resetConfirm,resetBusy}`、`phrases{draft,saved,dirty,saving,feedback,errors,inputs}`、`leaveGuard`；`__siriDemo.snapshot()`：`hidden,hidingOrb,pendingDismiss`（以及既有 fields）。

#### 9.9.4 Mock 2.5 行为（与真实后端差异）

* mock `getSettings`：`version:'2.5.0-mock'`，wake 带 `profileThreshold/effectiveThreshold/personal/scenarios`；`phrases` 为 3 动作（hide 默认 4：`退下/没事了/先退下吧/你退下吧`；openSettings 2；newConversation 2；reply 文案与真实相同）；`personal` 默认 inactive、0/0、min 3/2、candidate .10、autoCollect true。**默认文案/条数为演示简化，不影响真实 backend 数据**。
* mock `kwsLearnSample`：校验 PCM/kind/scenario/采样率/时长 450–6000ms，延迟 `learnDelay`（默认 320ms，`__mock.setLearnDelay(ms)`）后追加样本；正例 ≥3 且覆盖 ≥2 个场景自动 `active:true`，`gateThreshold` 固定 0.62，`intraMin .76/intraMedian .84/negativeMax .44`（有反例时）；返回 `{ok,sample,personal,message}`（message 为 mock 自己生成，如「已学会你的叫法：3 句样本，覆盖 3 种情况。…」）。`kwsSetPersonalOptions` 延迟 80ms；`kwsResetPersonal` 延迟 120ms，清样本并保留 autoCollect，返回 `{ok,applied,wake}`。`kwsCalibrate` 旧 mock 保留兼容。
* mock `setPhraseActions`：校验值数组/每动作 ≤24/每条 1–24 字/按 compact 全局查重/合计 ≤60；**2.5 预览测试定稿版与真实后端一样允许空动作数组**（此前草稿 mock 的「至少一条」限制已移除）；返回 `{ok,phrases}`；`__mock.getPhrases()/getPersonal()` 可读当前值。
* mock `ask` 现在优先做固定短语匹配（使用当前 mock `phrases`：忽略大小写/空格/标点及尾语气词 `吧啦呀啊嘛哦呗`，与真实匹配同规则），命中后 300ms 内发 `status:thinking→answering` + `answer{text: action.reply, local:true, skillId:'phrases', action: action.id, actionId: action.id}` 并返回 `{id,local:true,action,skillId}`；未命中继续走 cannedReply。这样 `.preview` 用输入「退下」「打开设置」「开始新对话」即可走完整 app 动作路径。
* mock `hideOrb`：非 force 且展开 → `{ok:false,reason:'expanded'}`；force 或折叠时置 mock `hidden=true, expanded=false` 并返回 `{ok:true}`，`force ? 140ms : 900ms` 后若仍 hidden 则 emit `{kind:'hidden',reason}`；`expand` 会清 hidden。`__mock.hidden`、`__siriDemo.snapshot().hidden` 可读；追加 `__mock.setLearnDelay/setPhraseDelay`。mock `speak` 仍返回 skipped/`mock-simulated`，app 的 `maybeSpeak` 等 `voice.simulateSpeech` 视效结束后才结算（因此「先应声再隐藏」在 mock 也按真实时长顺序验证）。

#### 9.9.5 测试与实测结果（2.5，2026-12-28）

```powershell
cd siri\src\renderer\.preview
node settings-test.mjs          # 51/51
node mic-recorder-test.mjs      # 8/8（Chrome fake mic，录音器未回归）
node test.mjs                   # 57/57
node motion-test.mjs            # 68/68（visual-dev 新增的旋转/动效断言；本轮未改 orb.js）
node motion-bridge-test.mjs     # 11/11

cd siri
$env:SIRI_E2E_TAG='voice-settings-25'
node tests/e2e/settings.mjs     # 24/24（真实 Electron + 2.5.0 backend + KWS worker）
node --test tests/wake/wake-match.test.mjs tests/wake/wake-vad.test.mjs tests/voice/voice-vad.test.mjs tests/wake/kws-detector.test.mjs
node tests/wake/kws-state-e2e.mjs
node tests/wake/kws-bargein-e2e.mjs
```

* `.preview/settings-test.mjs` **51/51**，结果 `.preview/captures/settings-test-results.json`，0 pageerror/console error；截图 `settings-520-main.png`、`settings-520-learn-recording.png`、`settings-520-learn-active.png`、`settings-520-tts.png`、`settings-520-tts-preview.png`、`settings-520-phrases.png`、`settings-320-main.png`、`settings-320-phrases.png`、`settings-320-learn.png`。覆盖：新学习初始 9 卡、无旧向导文案；正例 3 句（normal/soft/far）→ active、门控文案/标签；重复场景再录；反例；失败（backenderror 原文 inline）后重试；取消录音后 800ms 无残留提交；autoCollect off→失败回滚→on；清空二段确认/取消/确认后 TTS 与短语不变；短语默认/添加/空值/重复/超长/跨动作/删除/恢复默认/保存/后端错误保留草稿；未保存守卫（继续编辑/放弃关闭/reopen 读回）；三类 mock action（退下 autoSpeak 关 650ms 停留、开则等模拟语音结束；新交互取消 pending；打开设置同时继续朗读；新对话只余应答且无额外 newSession 调用；嵌套 data.action 无效）；320 无横向溢出并完成 1 次学习录音。
* 真实 Electron `tests/e2e/settings.mjs` **24/24**；结果/截图 `.tmp/settings-e2e25-voice-settings-25/results.json`（并复制至 `.preview/captures/electron-settings-e2e-25-voice-settings/`）。关键实测：真实 getSettings 2.5.0（14 Edge + 3 本机、9 场景、3 短语动作，真实默认条数 24/4/5）；齿轮打开后真实 KWS `suppressed=true, feeding=false, holding=true`、`wakeFeedCount` 冻结；TTS 保存 local/Huihui/1.08/+4/0.8 回读一致；真实本地 Huihui 试听（236416 bytes，解码约 4.9s，GainNode 0.8）；关闭后真实本地时间问答（约 192KB/解码 4s，GainNode 0.8）；真实 `kwsLearnSample` 三次（SAPI Siri PCM 1495ms，实测每句模板取 640ms/64 帧）后 personal 激活：`active:true, gateThreshold:0.78, candidateThreshold:0.10`，`state.kwsProfile.personal.active:true`；反例 1 条成功；`autoCollect` 真机 off→on 往返持久化；关闭后真实 KWS `wakeStart` 返回并载入：`personalActive:true, personalSamples:3, personalGateThreshold:0.78, personalCandidateThreshold:0.10, threshold:0.10, profileThreshold:0.15, profileUpdatedAt == backend wake.updatedAt`，`feeding:true`（恢复监听约 3.8s，包含 worker 切换 personal spotter 重建）。真实短语动作：「打开设置」→ answer `action:'openSettings'`，应答「好的，设置打开了。」，设置打开且真实 SAPI 音频在其后播放（121756 bytes/2536ms，GainNode 0.8）；「开始新对话」→ answer `action:'newConversation'`，可见对话清成唯一 assistant 回复「好，我们重新开始。」，无 user turn/残留；「退下」→ answer `action:'hide'`，应答「好的，我先退下。」真实朗读（2491ms，GainNode 0.8），播放期间 `visual=speaking`、`pendingDismiss:{actionId:'hide',phase:'waiting'}`、未隐藏；语音结束后才 `hidden`（实测 speaking 观察起点后约 2.6s、`speaking=false` 的首个 hidden 样本；main `getStatus` hidden=true/expanded=false、renderer `.is-hidden`、veil inert），随后 `window.siri.call('wakeDetected',{command:'现在几点了？'})` 走真实 main `showOrb→expandPanel→wake` 召回（约 125ms 恢复可见/展开）并正确作答本地时间（如「晚上好，现在是 22 点 46 分。」）。全程 0 pageerror/console error。
* 真实 E2E 未直接用真人/真麦克风：用 `window.__siriSettingsTestHooks.createRecorder` 注入 `tests/wake/fixtures/siri-hi-sapi.wav`（重采样 16k，1.495s）和 `tests/voice/fixtures/zh-weather-sapi.wav`（2.737s）走完整 UI → 真实 `kwsLearnSample` → 真实 worker；真实麦克风录音器由 `.preview/mic-recorder-test.mjs`（Chrome fake mic）单独验证。真机 `wakeFeed.personal.template` 的日常学习链路未在本次 E2E 中通过声学命中触发：renderer 已实现只透传 `result.personal.template` 到 `wakeDetected.personalTemplate`（仅存在时），main 端待后续真实唤醒/单测覆盖。真机仍只跑本地 SAPI 音色，不依赖外网 Edge；tray 图标点击未模拟，验证的是真实 main→renderer `openSettings` 事件路径与齿轮/输入动作路径。

#### 9.9.6 2.5 已知取舍与注意事项

* 真实 `phrases` 默认比 mock 多很多（hide 24 条）；预显示截图若用 mock 只展示 4 条 hide 默认。UI 不写死条数/标签；`PHRASE_ACTION_IDS` 固定 3 个动作与顺序仍保留作为规范兜底。后端允许动作短语清空；mock 定稿版也允许；若某动作清空，真实 main 匹配不到该动作（不是 UI 报错）。
* 本地短语重复校验按真实后端的 compact key（不剥尾语气词）并额外查跨动作与合计 60；尾语气词（仅 `吧啦呀啊嘛哦呗`）只影响匹配，不视为重复；`了/吗/呢` 不忽略，故「退下」与「退下了」是不同存储短语。真实后端错误原文直接展示；mock 的校验中文不用逐字对齐。
* 学习 UI 的进度/门控文案完全由 `wake.personal` 与后端 `message` 驱动；mock 的 `.62` 门控/告警数值只用于演示。真实门控随样本相似度变化（同夹具三次实测 0.78）。`getSettings.wake.threshold` 是保存的基础阈值（.15），`effectiveThreshold` 才是实际生效值（.10）；`wakeStart` 返回的 `threshold` 是实际生效值。我们的 `SettingsUI._applyLearnPersonal` 只更新 `effectiveThreshold`，不篡改 `threshold`，以保与真机一致。
* 学习录音中按 Esc/×：`requestClose` 检测到 `learnBusy`（recording 或 saving）会跳过未保存守卫直接关闭并取消真实 recorder；若在 `saving` 阶段关闭，后端可能已保存样本，`startLearnRecording` 的 stale 分支会调用 `onWakePersonalChange({personal}, {stale:true})`，app 在设置已关且 KWS 已监听时 `wakeDetector.reset()` 让新 profile 在下一次流生效（同旧 stale 机制）。正常完成路径由关闭设置后的 `wakeStart` 加载。
* 「退下」在待隐藏期间任何新交互（输入、点击、按键、语音唤醒、打开设置、错误事件、新的回答）都会取消 pending；若用户只是等待，语音播放完 +140ms 后必隐藏；无语音路径 +650ms 隐藏（没有过早的固定短 delay）。若 main `hideOrb(force)` 失败/返回 ok:false，renderer 回滚显示并 toast。SVG/灵珠/动效代码（`orb.js`）本轮未改；`motion-test.mjs` 已由 visual-dev 更新为 68 项并通过。
* 测试结果目录（2.5）：`.preview/captures/electron-settings-e2e-25-voice-settings/` 为真机截图+results.json；旧 2.4 proofs 不再列为本轮依据。

### 9.10 Siri 2.6 · 本机语音历史、个性化质量提示与唤醒麦克风生命周期

2.6 不改语音交互的主流程，而是修三件被真实使用暴露的问题，并把「原始录音留在本机」做成用户可控的第四分区。真实 main 已升到 `2.6.0`，以下字段/行为均为落盘后真机核对结果。

#### 9.10.1 主进程增量契约（2.6.0）

* `getSettings.version === '2.6.0'`；新增 `voiceHistory`：
  `{ enabled:true, dir:'C:\\Users\\…\\AppData\\Roaming\\Siri\\voice-history', interactions:0, learning:0, entries:0, bytes:0, maxInteractions:200, maxLearning:100 }`。
  `interactions` 是「成功唤醒 + 指令」的交互目录数，`learning` 是学习/反例录音目录数，`entries = interactions + learning`，`bytes` 是整棵历史目录的真实字节数。
* 新 IPC：
  * `setVoiceHistoryEnabled({enabled:boolean}) → {ok:true,voiceHistory}`；非 boolean reject 中文错误。只保存开关并确保目录存在；不会删除已有文件。
  * `clearVoiceHistory({}) → {ok:true,voiceHistory}`；删除 `interactions/` 与 `learning/`，重新建空目录并返回信息（开关保持原值）。不清学习声学特征、TTS、短语。
  * `openVoiceHistoryFolder({}) → {ok:true,dir}`；main 调 `shell.openPath`；失败 reject 中文「没能打开语音历史文件夹：…」。
  * `transcribe` 对 `payload.source === 'command'` 的请求，成功后会按 payload PCM + 结果落一条语音历史；无 source 的 legacy 唤醒词识别不落历史。VoiceIO 的 `finishListening`（含手动麦克风按钮）是唯一传 `source:'command'` 的转写调用。
  * `wakeStart` 的返回字段不变；main 按 history 开关给 worker 传 `{history}`。`wakeFeed` 返回的 `wakeAudio` 由 main 直接截取并转成待拼接的唤醒录音，随后从返回对象里删掉，**renderer 永远收不到 wakeAudio**；`wakeFeed.personal.template` 的 `personalTemplate` 透传保持。
  * `wakeDetected` 现在接受可选 legacy `wakeAudioBase64`（16 kHz 单声道 PCM16 base64，最大 500000 字符）；main 验证并暂存为 pendingWakeCapture（mode:`legacy`，120s 有效）。不合法/过大/没有时只是没有 wake.wav，不影响 wake。
  * 成功交互的 `answer` 由 main 在回答发布时补进 `meta.json`；renderer 不读/写历史文件。
* `wake.personal` 新增 `quality:'active'|'inconsistent'|'insufficient'` 与 `minIntra:0.60`。真实规则：样本≥3 且覆盖≥2 种：
  * `active`：正例 intraMin ≥ 安全线且成功激活，`gateThreshold` 有限、`active:true`，仍按个人门控守听；
  * `inconsistent`：数量够但彼此相似度低（真实事故的 8 句样本 intraMin 0.512 / median 0.534），**不激活个人门控**，保留全部样本，`active:false, gateThreshold:null`，继续用通用 KWS；`intraMin/intraMedian` 仍返回；
  * `insufficient`：数量或场景覆盖未够，沿用 2.5 的进度/再学一点。

#### 9.10.2 唤醒引擎：抑制即释放，恢复即新流

**事故链**：2.5 中 KWS 的 `setSuppressed(true)` 只停喂帧并 `_holding=true`，既不释放 KWS 麦克风，也不释放 legacy 的 MediaStream。用户打开设置/第一次 MicRecorder 录音时，第二个 `getUserMedia` 与它们争同一 Remote Audio 设备；系统结束旧 track 后 KWS 的 `onended` 仍按致命错误处理 → 永久回退 legacy；legacy 又不释放麦，VoiceIO 只录到极短噪声，SenseVoice fallback 解出 `The.` 被当指令送进 DSH。

2.6 的真实行为（renderer 独占范围）：

* **KWS（`services/wake-kws.js`）**
  * `setSuppressed(true)`：`suppressed=true`、`_holding=true`、`epoch++`、清队列/streamReady，**立即 `_releaseCapture()`**（关闭 AudioContext、停全部 track），状态置 `paused`；`setSuppressed(false)` 时 `_holding=false` 并 `_begin()`：重新 `wakeStart`（新 native stream）并 **新建 capture**，绝不复用已释放的 capture。`setEnabled(false)`/`_fail` 也释放。
  * `_createBrowserCapture` 的 `track.onended` 只在 `!closed && capture===this.capture && enabled && !suppressed` 时 `_fail('麦克风连接中断了。')`；主动关闭先 `closed=true` 并清 `this.capture`，抑制期间任何迟到 ended/回调都被忽略。`_fail` 对 `suppressed` 也直接 return，绝不触发误回退。
  * diag 新增 `captureOpenedCount`（成功绑定到 this.capture 的次数）、`captureReleasedCount`（真正释放的次数）、`captureReleased`。抑制期间 `active:false, ctxState:'none', feeding:false, holding:true, state:'paused'`，`framesSeen/wakeFeedCount` 冻结；恢复后计数增加、`streamReady/feeding` 恢复，`wakeStartCount` 每次恢复 +1。`cancelHold()`/`reset()` 语义保持（fresh `_begin`）。
* **legacy（`services/wake.js`）**
  * `setSuppressed(true)`：`suppressed=true`，**`_release()` 停 track（先摘 `onended`）/关 AudioContext/清 VAD/busy 保护**，状态 `paused`（未启用时 `off`）；`setSuppressed(false)` 且 enabled 时重新 `start()` 获取新流（旧流不可复用）。`setEnabled(false)`/`stop()`/`_fail` 同样释放。迟到的旧 track callback 因 `this.ctx` 已换/空且 handler 被摘除而不会报错；真正 listening 时意外 ended 仍 `_fail` → onError。
  * `_finishSegment` 命中唤醒后给 `onWake(evt)` 附 `wakeAudioBase64`（从本次 16k PCM16 段用 `pcm16ToBase64` 生成，接受 ArrayBuffer/TypedArray view，不改变 pcm 原字节；任何编码错误不阻塞唤醒）。导出 `floatToPcm16`、`pcm16ToBase64` 供单测。
* **App（`app.js`）**
  * `dispatchWakeSignal`：KWS payload 保持 `{command:'', transcript, matchedKeyword, personalTemplate?}`，**不传 wakeAudioBase64**；legacy payload 在 `evt.wakeAudioBase64` 存在时原样加入，并置 `lastLegacyWakeAudioAt`（`wakeLastLegacyAudioAt` diag）。
  * 打开设置/开始录音/指令采集/TTS 等使 `isBusyForWake()` 为 true 时，`updateWakeSuppression()` 现在真的释放两套引擎的麦；VoiceIO 可独占麦克风。关闭设置/录音/TTS 后重新 acquiring，并重新 `wakeStart`（KWS 因此在关闭设置后才加载新个性化 profile）。
* **临时麦克风故障的 KWS 自动恢复**
  * 任何 KWS `onError` 都先停止旧 KWS、装回 legacy（立即响应、不丢唤醒能力）；`isTransientWakeError(message)` 只对包含麦克风/麦克风设备/track ended/NotReadable/NotAllowed/device/音频上下文/权限类原因认定可恢复；缺模型、缺 encoder/decoder/joiner、组件启动失败、初始化失败等为永久失败，保持 legacy，不调度重试（`fallback` E2E 稳定）。
  * 可恢复时按 `[2000, 5000, 15000]` ms 退避、单次 episode 最多 3 次自动重试。重试前先 `legacy.setEnabled(false)` 停 legacy 并释放，再 `new AcousticWakeDetector`；成功则替换 `wakeDetector`/`window.__siriWake`，`wakeEngineMode='kws'`、`window.__siriWakeMode='kws'`，清 `wakeFallbackReason`，重设 config/suppression/enabled；失败则恢复原 legacy 并继续下一次退避。恢复后的新 KWS 若 8s 内保持健康，`recoveryAttempts` 归零（下一次中断视为新 episode）；否则沿用剩余预算。
  * 手动恢复机会：`handleConfig` 捕获 wakeEnabled off→on 时以 `applyWakeEnabled({userToggle:true})` 立即尝试；`closeSettings()` 后也调用 `maybeRecoverKwsWake({manual:true})`。强制 `__siriForceLegacyWake` 或非临时错误永不重试；wake off 时自动定时器清除。
  * `wakeRuntime`/diag 新增：`wakeRecoveryAttempts, wakeLastRecoveryAt, wakeNextRecoveryAt, wakeRecoveryResult('retrying'|'recovered'|'stable'|'scheduled'|'exhausted'|'unavailable'|'failed'), wakeRecoveryError, wakeRecoverable`。`window.__siriWakeRecoveryDebug.isTransientWakeError` 可测分类。

#### 9.10.3 「The.」噪声幻觉防护（`app.js`）

* `finishListening` 的 VoiceIO transcribe 现在固定带 `source:'command'`（预览 sim 也一样）；legacy `installLegacyWake` 里的唤醒词 transcribe **绝不带** source。带 source 的转写由 main 存历史，即使随后被 guard 拦下也已留在本机供复盘。
* 纯函数 `isLikelyNoiseTranscript(text, meta)` 挂到 `window.__siriNoiseGuard`（含 `compactNoiseTranscript`, `NOISE_TRANSCRIPT_NOTE`）：
  1. NFKC + trim；空/全标点 → true。
  2. compact（小写、去空白/标点/符号后）是 `the`（The./The。/T.H.E. 等任意大小写标点空白）或保守单字幻觉集合 `a, an, uh, um, hmm, mm, you` → true。
  3. `meta.silence === true` → true（STT 明确表示无语音）。
  4. `meta.fallbackUsed && compact.length <= 4` 且不是明显中文、不是短命令白名单（`stop/hide/open/close/quit/exit/play/pause/mute/help/time/date/next/back/home/new/yes/no/ok/okay/bye` 与所有中文）→ true。
  正常中文短命令（停/退下/打开…）、正常句子、长英文句、`time` 等 short command 永不被拦。
* 命中后：`noiseGuardCount++`；不调用 `submitText`、不新增 user/assistant turn；清空输入与 autosize/updateSendState；`appendNote('刚才只录到一点杂音，没听清。等轻音结束后再说一遍，好吗？')` + 短暂 toast「刚才只录到一点杂音，没听清。」+ announce；`syncVisual()` 恢复可继续聆听/输入且 0 pageerror。不会删除 main 已保存的历史。
* diag 新增 `noiseGuardCount`。

#### 9.10.4 第四分区「语音历史」（`services/settings-ui.js` + `style.css`）

* `registerSection({id:'voiceHistory', order:40, title:'语音历史'})`；缺失 `getSettings.voiceHistory` 时 `normalizeVoiceHistory` 返回 `available:false` 的零值安全对象，设置仍进入 main 视图，该卡片显示「这一版后端还没有提供语音历史…」且无开关/打开/清空按钮；其它分区可照常用，不抛异常。
* 说明文字固定包含：「每次成功唤醒（从唤醒词开始）、你说出的指令，以及情景学习/反例的原始录音，会以 WAV 存到本机，并记录转写/回答/时间…只在本机，不上传、不进仓库。」；开关「保存本机语音历史」（默认开）；统计 `#voice-history-stats` 精确格式 `已保存 N 次语音交互 · M 条学习录音 · X MB`（0→`0 MB`，非零 <0.01MB→`< 0.01 MB`，否则 2 位或 ≥10MB 时 1 位小数）；`#voice-history-path` 的完整 dir 只放 `title`，正文 `white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; max-width:100%`，不撑破面板。
* 操作（全部可 `failNext` 测错；全部保存即时、不属于 TTS/短语 dirty，不触发未保存守卫）：
  * 开关 `#voice-history-enabled` change → `setVoiceHistoryEnabled({enabled})`；乐观更新 + saving 时禁用开关与两按钮；成功后用返回 `voiceHistory` 归一化，反馈「已开启…／已关闭…已经保存的文件还保留着…」；失败回滚到保存前，内联 `role=alert` 中文 + toast，焦点回到开关。
  * 「打开历史文件夹」`#btn-history-open` → `openVoiceHistoryFolder({})`；opening 时按钮「正在打开…」并禁用；成功反馈「已打开语音历史文件夹。」；失败内联 alert + toast，计数/开关/dir 不变，焦点回按钮。
  * 「清空历史」`#btn-history-clear` 打开 `#history-clear-confirm` 二段确认（显示当前交互/学习数量、不可恢复、开关/声学特征不变，焦点确认）；取消 `#btn-history-clear-cancel` 返回按钮；确认 `#btn-history-clear-confirm` 调 `clearVoiceHistory({})`，期间所有相关按钮禁用、确认文字「正在清空…」；失败保留确认 + 内联 alert + toast 并重试；成功 counts=0、bytes=0、clear 按钮禁用（无内容可清）、保持 saved 开关（以后端显式 enabled 为准，否则沿用旧值），反馈说明「保存开关保持开启/关闭；学过的声音特征和朗读、短语设置没有改动。」，焦点移到打开按钮。统计为 0 时清空按钮禁用。
  * 无历史时仍可切开关、打开文件夹；清空不调用 reset personal，不删学习特征。
* diag 新增 `voiceHistory`（完整 normalized 对象含 `available`）与 `history{saving,clearing,opening,clearConfirm,error,message,messageType}`。CSS 新增 `.history-*`；`@media(max-width:380px)` 下卡片 padding 收紧、两个按钮各占可换行整行（`flex:1 1 150px`）、确认区 compact，`overflow-wrap:anywhere`；520/320 无横向溢出，面板保持纵向滚动。
* 文案同步：2.5 的「不保存原声」已不准确——封面说明改为「音频不上传、不进仓库；特征只在本机用来辨认你的叫法。若开启了『语音历史』，学习录音也会在本机留一份原声 WAV，可在下面随时关闭或清空」；保存中提示「若开启了『语音历史』，这段录音也会在本机另存一份原声」；`autoCollect` 提示说明开启历史后唤醒词/指令原声按下方设置另存。此改动是 2.6 隐私披露的硬要求。

#### 9.10.5 `quality:'inconsistent'` 界面

* `normalizePersonal` 新增 `quality`（有效值 `active/inconsistent/insufficient`，active 强制 active；旧后端无 quality 时按 active/数量推导）与 `minIntra`；`FALLBACK_PERSONAL` 同步。
* `renderWakeSection` 在 `!active && quality==='inconsistent'`：
  * 卡片加 `.is-inconsistent`、`data-personal-quality="inconsistent"`；标题「这些叫法还没法稳定认出你」；进度 `已学 8 句，覆盖 8 种情况 · 样本都保留着`；说明「先不用继续硬加样本。可以清空后按情景卡重录，或暂时继续用通用唤醒…」；
  * 显示 `#wake-quality-warning`（`role=status`，琥珀淡提示，不是错误红）：标题「样本差异有点大，暂时没启用个人门控」+ 主文案「这些叫法样本彼此差异有点大，还没法稳定认出你。现在仍用通用唤醒（阈值 0.15）。建议清空已学的声音，再按情景卡重录：每次只叫一声 Siri，尽量在同一安静环境；暂时也可以继续用通用唤醒。」+ 注记「已学的 8 句和覆盖的 8 种情况都保留着，没有丢；只是它们彼此不够像，不会用来自动拦截你的呼唤。」阈值由 `wake.profileThreshold ?? wake.threshold` 动态格式化；
  * 不再画会误导成"100% 已完成"的 `.learn-bars`；指标仍显示 `8 句`/`8 / 9`；门控状态和 `#wake-gate` 明确「仍用通用唤醒 / 个人门控未开启」；`#btn-wake-reset` 保持可用；engine 状态胶囊「仍用通用唤醒」。`insufficient` 与 `active` 的 2.5 结构与文案保持（仅隐私说明更新）。320px 提示在面板内换行、约 10px 字号，可滚动完整阅读（有截图）。

#### 9.10.6 Mock 2.6 行为（与真实差异）

* `getSettings.version='2.6.0-mock'`，含 `voiceHistory`：默认假计数 `interactions:3, learning:2, entries:5, bytes:1887436`（显示 1.80 MB）、dir 为示例 `C:\\Users\\zjc20\\AppData\\Roaming\\Siri\\voice-history`、max 200/100、enabled true。`setVoiceHistoryEnabled`、`clearVoiceHistory`、`openVoiceHistoryFolder` 都按契约返回整对象；`failNext` 对三者与 `getSettings` 有效。
* `__mock` 新 helper：`setHistoryDelay(ms)`, `getVoiceHistory()`, `setVoiceHistory(patch)`, `setVoiceHistoryMissing(bool)`, `setPersonalInconsistent(bool)`；`setNextTranscript(text, meta?)` 可带 `{fallbackUsed,silence,...}`，`getLastTranscribePayload()` 可验证 `source:'command'`。`personalView()` 加 `quality`、`minIntra:0.60`；`setPersonalInconsistent(true)` 后数量够时 active=false、quality=inconsistent、gate=null、intraMin .512/.534 但保留样本；`kwsLearnSample` 返回不一致说明；`kwsResetPersonal` 同时清 helper 标记恢复 insufficient。默认（未设标记）仍按 2.5 到达阈值即 active，保证既有 mock 学习回归不变。
* 这只是可测状态机/文案，不是对真实模型的数值声明；真实 gate/intra 由后端算。

#### 9.10.7 测试入口与 2.6 实测结果（2026-12-29）

```powershell
cd siri
node src/renderer/.preview/settings-test.mjs        # 68/68（mock；含语音历史/The. guard/inconsistent/320）
node src/renderer/.preview/wake-lifecycle-test.mjs  # 8/8（legacy 释放/重建 + wakeAudioBase64 精确字节）
node src/renderer/.preview/wake-recovery-test.mjs   # 10/10（真实 Electron 意外 track ended → legacy → 2s 后 KWS 恢复；麦克风 active 永远 1）
node --test tests/wake/kws-detector.test.mjs        # 8/8（含 browser capture 释放 + suppressed ended 忽略）
$env:SIRI_E2E_TAG='voice-26'
node tests/e2e/wake.mjs                             # 默认 kws；$env:SIRI_WAKE_E2E_MODE='legacy' / 'fallback' 各跑一次
node tests/e2e/settings.mjs                         # 24/24（真机 2.6.0）
node tests/e2e/voice-history.mjs                    # 12/12（主进程真实历史，lead 提供）
node tests/wake/kws-state-e2e.mjs
node tests/wake/kws-bargein-e2e.mjs
node tests/voice/active-listen-e2e.mjs              # 默认与 $env:SIRI_ACTIVE_VARIANT='soft'
```

* 预览 **68/68**，`.preview/captures/settings-test-results.json`；新增检查：The. 纯谓词、真实 renderer mic→mock transcribe 的 The. 拦截与「停」放行、语音历史默认/切换保存与失败回滚/打开失败与成功/二段清空前后的失败与成功/长路径省略/缺字段降级/恢复、`inconsistent` 在 3 句、8 句时提示与重置可用、320 溢出与可读性。旧 57/57、68/68(motion)、11/11(bridge)、mic-recorder 8/8 复跑通过。
* 真实 `settings.mjs` **24/24**（2.6.0，独立 `.tmp` state/userData）：新增 section 为 `wake,tts,phrases,voiceHistory`、语音历史开关/0 计数；打开设置时真实 KWS `active:false, ctxState:'none', captureOpenedCount` 不变、`captureReleasedCount` 增加、`framesSeen/wakeFeedCount/wakeStartCount` 450ms 冻结；关闭设置后真实新 capture（captureOpenedCount 增长）、`wakeStartCount` 增长并 loading personal 生效；其它 TTS/学习/短语动作断言保持通过。
* 真实 `wake.mjs` 三模式都通过：KWS 路径 `captureOpenToKeywordMs≈7142ms`（命令优先夹具；Siri 说完后约 404ms 检测）、VoiceIO 用户转录「现在几点了？」、time answer；legacy 和 model-missing fallback 都输出同一正确问答，fallback 保持 legacy 且 `wakeRecoveryAttempts===0, wakeRecoverable:false`（永久模型错误不自动重试）。`active-listen-e2e` normal 与 soft 通过（soft 转录仍正确），`kws-bargein-e2e` 通过（thinking 期继续听，TTS 期释放并冻结）（实际复跑数字见交付消息）。
* `wake-lifecycle-test.mjs` **8/8**：legacy suppression 停 track/关 ctx、迟到 ended 不报错、恢复新流/新 ctx、真正 ended 仍 onError、wakeAudioBase64 解码字节与 transcribe PCM 完全一致。`kws-detector.test.mjs` **8/8** 包含同样的 KWS 浏览器 capture 路径（释放、忽略迟到 ended、fresh capture、真实 ended fallback）。
* 真实 `wake-recovery-test.mjs` **10/10**：用真实 `track.onended` 触发，基线 1 路麦克风；fallback legacy 无重叠（opened 2/stopped 1/active 1/maxActive 1）；约 1.8s 后自动恢复，新 KWS 对象持有新 capture（opened 3/stopped 2/active 1/maxActive 1）并继续 feeding；recovery result=recovered、attempts=1，8s 后稳定转 stable/attempts=0（测试接受二者）。证据可复制至 `.preview/captures/`（results.json + kws-recovered.png）。
* 真实 `voice-history.mjs` **12/12**：真实 worker 命中、main 截获 wakeAudio 且 renderer 看不到、真实 transcribe/source command 保存 `wake.wav+command.wav+meta.json`、回答补写、学习原声保存、关闭开关不再保存/开启恢复、清空两目录；证实后端 2.6.0 与 renderer 的 `source:'command'`/历史设置契约对齐。
* **2.6 E2E 夹具注意**：Chromium `--use-file-for-fake-audio-capture` 对每个新 `getUserMedia` 都从文件头开始。2.6 释放旧麦后，VoiceIO 新流不会再像 2.5 那样续读旧流的文件位置，所以旧「先 Siri、后指令」循环夹具会让 VoiceIO 再次录到开头的 Siri.。真实物理麦克风不存在该重置。已在 `tests/wake/fixtures/` 新增 `active-listen-cmd-first-loop.wav` / `-soft-loop.wav` / `-legacy-loop.wav`（生成脚本 `tests/wake/make-command-first-fixtures.mjs`，从旧夹具无损取现有命令/唤醒片段重新排序为「先指令、末 Siri」）；`tests/e2e/wake.mjs` 与 `tests/voice/active-listen-e2e.mjs` 改用命令优先夹具并更新唤醒延迟上限/预期 Siri 结束点（正常 6738ms、legacy 10738ms）。旧 wake-first 夹具保留给 `wake-vad.test.mjs`、`kws-detector.test.mjs`、KWS worker 单测，未改其内容。`packaged-kws.mjs` 属于打包后旧构建验证，未在本轮重打包。

#### 9.10.8 已知边界

* 真机 E2E 不点击 tray 图标；验证的是真实 main→renderer `setWakeEnabled`/`openSettings` 与齿轮/输入路径。`wake-recovery-test.mjs` 手动调用真实 track 的 `onended`（等同设备结束事件）触发故障，不拔真实 USB 麦克风。自动恢复已真机验证；off→on 与关闭设置的手动恢复入口已实现并共用同一 `attemptKwsRecovery` 路径，未各自单独真机计时。
* 真机 VoiceIO 仍只跑本地 SAPI/本地时间技能，不依赖在线 Edge；真实 Edge 合成/TTS 归 lead 后端。历史 UI 的真机点击/清空由 lead 的最终验证/真实历史 E2E 覆盖（主进程历史契约已由 `voice-history.mjs` 真机验证，renderer 历史分区由 68 项 mock + settings 真机初值/状态覆盖）。
* 未改 `src/main/**`、`src/voice/**`、`src/skills/**`、`orb.js`、`package.json`、docs 顶层、DOCK；未重启生产或打包。`src/renderer/.preview/captures/` 存本轮预览截图与结果；真实 E2E 结果在 `.tmp/` 下对应 tag 目录（交付时复制关键 proof）。
