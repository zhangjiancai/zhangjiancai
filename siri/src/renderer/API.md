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

#### 9.8.7 测试入口与实测结果（2026-12-28）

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
