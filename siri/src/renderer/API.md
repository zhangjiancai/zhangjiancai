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

* `window.__siriWake.getDiagnostics()`（KWS）：`engine:'sherpa-onnx-kws'`、`model`、`enabled`、`suppressed`、`state`（`off / starting / listening / error`）、`active`、`feeding`、`holding`、`streamReady`、`ctxState`、`inRate`、`framesSeen`、`lastRms`、`lastFrameAt`、`captureOpenedAt`、`queued`、`inFlight`、`peakQueue`、`droppedFrames`、`wakeCount`、`lastKeyword`、`lastTranscript`、`lastError`、`lastKeywordAt`、`lastFeedMs`、`lastFeedAt`、`lastStartAt`、`wakeStartCount`、`wakeFeedCount`、`feedFailures`、`threshold`、`keywordsCount`、`chunkMs`、`useWorklet`、`queuedLimit`、`maxFeedFailures`。`state` 在 suppressed 时可仍为 `listening`，看 `feeding` / `holding` / `suppressed` 判断是否真的在喂音频。旧 ASR 的 `getDiagnostics()` 字段保持原样（`wakeTiming` 仅旧 ASR 有值）。
* `window.__siriVoiceDiag()` 新增：`wakeEngineMode`（`kws / legacy / none`）、`wakeFallbackReason`、`wakeFallbackCount`、`wakeForceLegacy`、`wakeAckAt`、`wakeAck`、`wake`（当前 detector 的完整诊断）、`wakeTiming`（仅 legacy 有值，来自旧 detector config）。
* `window.__siriWakeMode`：`kws / legacy-forced / legacy-fallback / legacy`。
* 测试开关：`window.__siriForceLegacyWake = true` **必须在 app 初始化前设置**（Playwright `addInitScript` + reload），强制走旧 ASR；运行时再设不会即时生效。KWS 路径没有旧 ASR 的 `wakeTiming`（470/3800/260、89 词、20 问候只属于兜底）。

**测试入口**

`node --test tests/wake/kws-detector.test.mjs`（7 项纯逻辑）、`node --test tests/kws/kws-worker.test.mjs`（真实 KWS worker，7 项）、`node tests/e2e/wake.mjs`（默认 KWS；`SIRI_WAKE_E2E_MODE=legacy|fallback` 分别测强制旧 ASR 与缺 encoder 的真实故障回退）、`node tests/voice/active-listen-e2e.mjs`（`SIRI_ACTIVE_VARIANT=soft` 轻声命令）、`node tests/voice/wake-launch-e2e.mjs`、`node tests/wake/kws-state-e2e.mjs`（托盘启停 + pending/朗读抑制）、`node tests/wake/kws-bargein-e2e.mjs`（思考中 KWS 持续喂流、裸唤醒打断并取消上一问、TTS 朗读时冻结喂流）。各脚本用独立 `.tmp` 状态目录和 `--user-data-dir`，不会碰生产 Siri。
