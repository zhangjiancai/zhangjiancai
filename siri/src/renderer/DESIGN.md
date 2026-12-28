# Siri · 视觉与动效设计基线

> 一句话：**一颗住在屏幕边缘的活光灵珠，和一片从它下面生长出来的心语幕。**
> 它不是聊天框，不是卡通宠物，也不是通用 Siri 波形；它是一件「会在你桌面上呼吸的小东西」。
> 运行时代码：`orb.js`（灵珠引擎）· `voice.js`（采集/朗读/合成包络）· `app.js`（心语幕、墨入、状态机）· `style.css`（材质与排版）· `index.html`（结构）。

## 1. 设计原则

1. **像活物，不像控件** — 没有标题栏、没有矩形窗口壳、没有系统按钮。只有一颗珠子和一片从它下方垂落的深色丝幕；折叠时它只是桌面右上角一点呼吸的光。
2. **克制的高级感** — 深空靛黑、玻璃、细丝与微光。颜色只做三件事：青蓝（聆听/清晰）、紫晶（思考/深邃）、暖白（说话/温度）；错误时才低低地沉入琥珀与绯红。没有高饱和彩虹、没有粗描边、没有 emoji。
3. **状态一眼可辨，过渡永远平滑** — 每个状态是一组连续「气质参数」（16 个浮点）而非硬切主题；所有切换以 ~0.24s 指数缓动互相融合，像情绪慢慢改变而不是换贴图。
4. **每一帧都为「生命」服务** — 呼吸是两个不同频率的正弦叠加；能量丝各自有相位与轻微不规则的转速；微尘有各自的花期；星核会随声量/思绪大小缩放与偏转。
5. **安静地响应你** — 目光（能量流向）会跟随指针微偏；靠近时亮起；按一下会回缩；拖拽时被轻轻拉长、洒出尾迹。存在感来自反馈，不来自打扰。

## 2. 几何与构成

| 部件 | 位置（窗口内 CSS px） | 说明 |
| --- | --- | --- |
| `#orb-stage`（240×240，固定 `right:0; top:0`） | 折叠：中心 (120,120)；展开：中心 (400,120) | **屏幕位置恒定**：折叠窗 240 时圆心在屏幕右缘内 120px，展开 520 时圆心 = 520−120 = 400，屏幕坐标不变。 |
| `#veil`（心语幕） | `left/right:24px; top:176px; bottom:12px` → 展开 472×512 | 位置与尺寸与 API.md hit region 一致；折叠时不可见、`inert`。 |
| `.tether` | viewBox 520×700 的覆盖 SVG | 三缕从珠底流向幕面凹口的灵气丝，展开时描线出现+光点漂浮。 |
| 幕面轮廓 | SVG clipPath（objectBoundingBox 归一化路径）+ 同步描边 SVG | 左上圆润 46px，顶边在 orb 下方形成一个**凹口/托瓣**（x≈340–430 下凹 ~42px），右下 30px、左下近 40px 的不对称有机弧；1.15px 渐变描边（右上受光最亮）。 |
| 材质 | 3 层径向渐变 + 166° 深靛线渐变 + 内高光 + 颗粒 + 极光漂移 | 底色 93–97% 不透明深靛（`#141834→#060814`），`backdrop-filter: blur(26px) saturate(128%)`，噪声用内联 SVG data URI，`soft-light` 低至 22%。 |
| 阴影 | CSS `drop-shadow(0 26px 38px rgba(2,4,14,.46))` + 近影 | 不做大面积实时模糊动画；只在静置材质上生效。 |

幕面内部（`.veil__body`，内边距 25/28/14/30）：
* **头部**（约 58px）：四芒星+轨道小印记 → 宋体「Siri」+ 9px 大写字距 `SIRI` → 状态点 + 「静候 / 聆听中 / 凝神 / 低语 / 气息微沉」 + DSH 连接状态。没有标题栏、没有窗口控制。
* **对话流**（`role=log`，约 300px，上下渐隐遮罩，细滚动条）：空状态为随问候时段变化的宋体大标题「晚上好，我在。」+ 一句说明 + 三枚安静的建议词条（星标 + 左侧 5px 小圆角，悬停右移 4px、星标旋转）；对话态为用户暖白半透明「折角绢片」（右对齐，17/17/6/17 圆角），Siri回答**没有气泡**——只有左侧一枚小星与自由呼吸的排版（当前回答 15px/1.92 行高，历史回答 13.6px、透明度 0.7）。
* **底部**（约 100px）：细分隔线 → 声纹行（96×22 声纹条 + 文字状态）右侧三个幽灵按钮（新对话 / 朗读·开·关 / 收起）→ 不对称圆角「输入带」（25/25/19/25，微光渐变+内高光；`:focus-within` 青蓝描边）。输入带内：麦克风圆钮（聆听时变亮青紫渐变+外圈脉冲，图标变停）/ 原生 textarea（自动增高 38–108px）/ 发光发送圆钮（空文本时 0.26 透明度禁用态）。

## 3. 灵珠引擎：四层结构，十六种气质

单张 `<canvas>`（逻辑 240×240，实际像素 = CSS×DPR，DPR 上限 2.5），Canvas 2D 逐帧实时绘制，**没有任何图片或预渲染帧**。

绘制顺序（由后到前）：
1. **外晕两层** — 大范围径向（半径 119）与贴珠光雾（R×1.9），随呼吸、悬停、声量、落定脉冲变化。
2. **诞生星火/冲击环** — 仅诞生前 1.15s：暖白星芒、四向光芒、两道错时扩散光晕。
3. **后侧轨道 + 微尘** — 3 条不同倾角/扁平率的椭圆轨道，按 sin(角度) 分前后半圈与玻璃珠真实穿插；每条有彗尾光弧（26 段渐隐渐变描段），思考态额外两颗绕行的光珠。
4. **玻璃珠**（圆形 clip）：
   * 深空底：`radial-gradient(#282f62→#14193c→#0a0c1f→#04050e)`；
   * 内部状态光（随目光偏移）；
   * **第一层能量丝：6 片虹膜花瓣** —— 从星核附近向外弯出再回卷的渐变曲线（30 段），每片 3 遍描边：宽 6.1px 光雾（α≈0.07）→ 2.35px 丝身（α≈0.17）→ 1px 亮芯（α≈0.8）；颜色由青蓝→紫晶，瓣尖以暖白/金米收束（说话时更暖更金）；
   * **第二层：3 缕暖白游丝** —— 只在核周围回旋的短弧，更细（0.82px），反方向慢转；
   * **第三层：18 粒珠内微尘**（预渲染 glow sprite，加色混合），各有明灭/速度/轨道；
   * 暗角 + 菲涅尔蓝边；
   * **星核**：小半径（R×0.245）的暖白炽核 + 8 向长短交替星芒（4 主 4 副，随思考高速旋转/随说话收短）+ 细小纯白核心；紫晶思考态会把核色往紫调偏；
   * **玻璃高光**：左上三重渐变月牙（宽 0.06R 光晕 + 0.024R 主弧 + 0.009R 细亮线）、主镜面椭圆光斑、次级小光斑、底部焦散暖弧、左侧极淡反光弧；
   * 外缘 1.15px 受光渐变细描边（左上加白，右下带紫/暖）。
5. **前侧轨道 + 前侧微尘** — 与后半圈同一条椭圆接续，营造「环从珠后绕到珠前」的立体感。
6. **涟漪**（说话/落定/诞生）：从珠缘外扩的暖白→青蓝→淡出的双层圆环（1.35–1.7s 生命）。
7. **声纹环**：
   * 聆听：60 根圆头光针环绕（长度随实时 `micLevel`、局部波形与方位起伏，亮芯 1.35–2.4px、波峰带 5.2px 柔光），外加两缕慢转弧线，避免「均匀齿轮感」；
   * 说话：44 根更粗更短的金米→蜜桃→浅青暖色光针（1.7–2.6px）；
   * 辨认：48 粒明灭星屑的细环。
8. **火花**：诞生/落定/拖拽时喷出（glow sprite + 短拖线），上限约 110–130 颗；诞生时主方向朝左下（对应从开始菜单向右上飞行的反方向），拖拽时朝运动反方向。
9. **诞生前置闪辉**：仅前 0.58s 的暖白爆闪。

### 3.1 状态参数（`PRESETS`）

| 状态 | energy | swirl | spin | violet | warm | crimson | ring | 视觉一句话 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| idle 待机 | .64 | .05 | .42 | .44 | .26 | 0 | .38 | 青紫花瓣慢转、星核轻呼吸、微尘悠闲，目光随你微偏。 |
| hover 靠近 | .86 | .06 | .62 | .44 | .32 | 0 | .54 | 半径 +3.5%、亮度升高、外晕更亮、轨道更清晰。 |
| listening 聆听 | 1.0 | .10 | .95 | .34 | .20 | 0 | .74 | 随声量扩张（+7.2%×level）、青蓝声纹光针由珠缘向外生长，花瓣张得更开。 |
| recognizing 辨认 | .96 | .60 | 1.7 | .72 | .20 | 0 | .90 | 能量丝开始收拢成螺旋、半径收 1.8%、星屑细环明灭。 |
| thinking 凝神 | 1.08 | 1.0 | 2.5 | .90 | .10 | 0 | 1.04 | 花瓣收成双旋臂高速涡环（青蓝→紫晶），轨道加速并出现绕行光珠，星芒快转，微尘被吸近。 |
| answering 落笔 | .95 | .08 | .72 | .38 | .62 | 0 | .58 | 暖起来的绽开预兆（墨入阶段，未开始朗读时）。 |
| speaking 低语 | 1.12 | .05 | .86 | .26 | .95 | 0 | .86 | 暖金/蜜桃色声纹环 + 由振幅驱动的半径/核心/花瓣扩张（+6.2%×amp）+ 每 0.3–0.5s 一圈暖白涟漪，外晕染金。 |
| error 微恙 | .58 | .26 | .22 | .10 | .32 | 1.0 | .24 | 收拢、放慢、沉入琥珀—绯红；核变小变暗，微尘降为琥珀小点；绝不闪烁刺眼。 |

叠加层：`birth`（0→2.95s 时间线，见 §4）、`drag`（沿运动方向 scale 1.055/0.976 + 反向火花）、`press`（半径 −5%、0.045s 快收 / 0.14s 回弹）、`hoverAmt`、`arrival`（`landed()` 后衰减振荡的回弹+涟漪+火花）。全部由指数平滑融合。

### 3.2 调色

`azure #56A6FF` · `cyan #6AE2FF` · `ice #A8ECFF` · `violet #9476FF` · `orchid #C494FF` · `indigo` · `warm #FFE2C2` · `gold #FFBE7E` · `white #F7F9FF` · `rose #FF6C62` · `amber #FF9E60`。  
灵珠与面板各自取色，但共享「青蓝=聆听、紫晶=思绪、暖金=声音、琥珀=微恙」的语言。文字色：`--text #F2F1FF`、`--text-soft .74`、`--text-dim .52`、`--text-faint .34`。面板背景保持足够深，确保任何墙纸下正文对比度良好。

## 4. 动效时间线

| 场景 | 曲线/时长 | 说明 |
| --- | --- | --- |
| 诞生 birth | 0–0.06s 无；0.06–0.10s 一点星火；0.10–0.55s 爆闪+四向星芒+两道错时冲击环（easeOutCubic，回弹 easeOutBack 1.35）；0.10–1.12s 珠体以 easeOutBack 1.35 从 0→1.12→1；0.24s 起 6 片花瓣每片错后 60ms 以 easeOutBack 1.25 展开（约 1.12s/片）；0.46s 起三缕游丝错峰展开；0.28–1.88s 外圈轨道与微尘向外铺开；0.08–2.0s 拖尾火花（速率从 150/s 衰减）；total 2.95s 后交由状态参数接管；`landed()` 在约 1.75s 到达时加落定回弹+涟漪+22 颗火花。 |
| 展开 veil | `clip-path inset(0 0 100% 0 round 36px)` + translateY(−14px) + scale(.965) → 全开；0.82s `cubic-bezier(.16,1,.3,1)`；内容 opacity/translate 0.5–0.62s 错峰（head 0.2s / thread 0.26s / dock 0.34s）；tether 描线 1s 延迟 0.12–0.30s。 | 从顶部（靠近 orb 的凹口）像丝幕垂下，不是对话框弹出。 |
| 收起 veil | 0.34s 收拢+淡出；0.36s 后主进程缩窗 | 焦点归还灵珠；`inert` 立即生效。 |
| 墨入 ink | 每个词/字为独立 inline-block span：opacity 0 + translateY(.34em) + scale(.985) → 1/none，时长 0.42–0.78s `cubic-bezier(.2,.76,.26,1)`，延迟按字数计算使整段在 0.76–4.3s 内完成；标点后额外停 2.5×（逗号类）/4.4×（句号类）拍；英文/数字按词成组避免断词，标点附着在前一字避免行首孤立。 | 不是匀速打字机；文字一次性写入 DOM，读屏/复制完整。 |
| 思考 pondering | 3 颗星点 1.5s 上下漂浮错峰 0.18s；文字 2.8s 横向流光；省略号 1.25s 三点呼吸；灵珠切换至紫晶涡环 | 「让我想一想」/「正在唤醒远方的思绪」/「光正在聚拢成句子」。 |
| 说话 speaking | 真实 TTS：`AnalyserNode(fftSize 512)` RMS → `speechLevel`（快起 0.55 / 慢落 0.10）；涟漪每 0.30+(1−amp)×0.22s 生成；Mock：按标点/音节合成 1.5–11s 的人声包络。 | 让振幅来自声音本身，而不是随机抖动。 |
| 聆听 listening | `AnalyserNode(fftSize 1024)` 实时 RMS → `micLevel`；声纹光针与珠内扩张同帧响应；VAD 见 API.md §4。 | 静音时也保留极轻的呼吸感。 |
| 状态切换 | 指数平滑 τ≈0.24s；hover τ=.18s；press τ=.045s 按下 / .14s 回弹；drag τ=.15s；视线 τ=.26s | 无硬切。 |
| 按钮/词条 | 悬停背景 0.28–0.36s，按下 scale(.91)(.96)(.985)，focus-visible 2px 青色轮廓 | 点击都有回弹。 |

所有 CSS 动画尊重 `prefers-reduced-motion`；Canvas 引擎在 reduced 模式下低速（约 12fps、时间流速 ×0.18），跳过诞生/火花/涟漪，状态色彩仍保留。

## 5. 排版与文案

* **宋体（Noto Serif SC 300/400）**：品牌「Siri」、空状态大标题（31px/1.32，字距 .035em）、问候语；承担「东方、诗意、安静」。
* **Noto Sans SC 300–450**：正文、按钮、状态；行高 1.72–1.92，字距 .02em，阅读松弛。
* **Segoe UI Variable Display**：`SIRI` 9px 字距 .46em；数字 id 等。
* 文案语气：轻声、自然、有体温，不卖萌、不客服腔。空状态：`此刻 · 12月27日 · 周日` + `午后好，我在。` + `我是Siri。有什么想问的，轻轻说一声就好。`；候选词条如「今晚有什么值得做的小事？」「用三句话讲清一个有趣的知识」「帮我把脑子里的思绪理一理」。状态词：`静候 / 聆听中 / 辨认中 / 凝神 / 落笔 / 低语 / 气息微沉`；声纹词：`声纹静默 / 正在聆听… / 辨认中… / 思绪流转 / 字句成形 / Siri低语 / 气息微沉`。错误卡片标题「有一缕思绪没能接住」，按钮「再试一次」，具体原因取自 main 的温和中文消息。

## 6. 可访问性与性能取舍

* 语义/ARIA/键盘/读屏：见 API.md §5；空状态词条是原生 button；所有图标按钮都有 `aria-label` + `title`；录音中禁用发送、转写中禁用麦克风；Esc/Enter/Space 均可用。
* **无 `unsafe-eval`**；无外部字体、CDN、图片；唯一 data URI 是内联 SVG 颗粒噪声。生产文件不含预览/截图脚本（`.preview/` 已 gitignore）。
* 性能：单画布，每帧约 300–600 次路径操作 + 40–60 次 `drawImage`（预渲染 glow sprite）；按包围盒/前后半圈剔除描段；渐变均为小半径；不在 Canvas 上用 shadowBlur/filter；CSS 只对 veil 做一次性 drop-shadow，内部仅一个慢速极光位移（transform）。无头 Chrome 实测（见 API.md §8）：240×240@2x 各状态 60fps / p95 ≤17.7ms；520×700@2x 展开 + 声纹 58.8–60fps，最高负载的 thinking 平均 56.4fps（p95 31.5ms，CPU 合成下的少量抖动）。DPR 封顶 2.5，避免 4K/高缩放屏过度绘制。
* 低配/削减动画：`prefers-reduced-motion` 同时降低 Canvas 帧率与时间流速；窗口不可见时浏览器自带 rAF 节流；`backgroundThrottling:false` 由 main 设置保证显示时流畅。

## 7. 关键文件

| 文件 | 职责 |
| --- | --- |
| `index.html` | 语义 DOM、内联 SVG 符号/veil 轮廓/tether、CSP、四段脚本加载。 |
| `style.css` | 设计变量、幕面材质与有机轮廓、排版、组件、全部 CSS 动效、reduced-motion 降级。 |
| `orb.js` | `OrbEngine`：Canvas 2D 绘制/状态参数/诞生/拖尾/声纹/引擎循环。 |
| `voice.js` | `VoiceIO`：getUserMedia→AudioWorklet/ScriptProcessor PCM、VAD、16k 重采样、WebAudio 播放+Analyser、Mock 合成包络。 |
| `pcm-worklet.js` | 2048 帧打包的 AudioWorklet tap。 |
| `mock.js` | 仅无 preload 时启用的完整 Mock bridge（对话/定时状态/转写/错误/调试）。 |
| `app.js` | Adapter、状态机、心语幕与墨入、交互/拖拽/快捷键、hit regions、sound、调试钩子。 |
| `API.md` | 与 main/preload 的最终契约、时序与测试数据。 |
| `siri/docs/proofs/` | 最终截图与验证记录（含 Lead 的真机/打包版证据）。 |

---

## 8. Siri 2.2 · 动效节奏（动画速率可调）

**动机**：用户觉得「速度调得还是太快，从开始菜单跳到右上还是太快」。2.2 把整套动效的「时间尺度」交给用户：四档预设，倍率 = 动画时长相对 2.1 的倍数；**只放慢运动，不拖慢回答、聆听、自动隐藏等非动画计时**。

### 8.1 四档手感

| 档位 | key | 倍率 | 手感 | 诞生 | 展开心语幕（clip） | 93 字回答墨入 |
| --- | --- | --- | --- | --- | --- | --- |
| 标准 | `normal` | 1.0× | 2.1 的原始节奏 | 4.19s | 1.02s | 6.38s |
| 舒缓 | `gentle` | 1.4× | 明显更从容 | 5.87s | 1.43s | 8.94s |
| **很慢（默认）** | `slow` | 1.9× | 像慢慢醒来、慢慢落笔 | 7.96s | 1.94s | 12.13s |
| 极慢 | `slowest` | 2.8× | 近似冥想；仍可随时操作/打断 | 11.73s | 2.86s | 17.87s |

默认从 2.1 的一档直接落到 `slow 1.9×`：诞生从 4.19s 变成约 8s，回答逐字墨入的尾部停顿从 1.08s 变成 2.05s，心语幕垂落更缓、灵气丝描线更慢、按钮与状态切换也一起变柔。

### 8.2 控件设计

原生 `<select id="motion-select" aria-label="动画速率">` 收进一枚与幽灵按钮同高的暗色胶囊（`label#motion-control.motion`）：左侧小「节拍表」线性图标（`i-tempo`，与整体细线语言一致），中间是选中档位文字「很慢 1.9×」，右侧极简 chevron。位于 dock 行声纹与「新对话」之间，是唯一的「设置型」控件，却保持同层级的低对比与 27px 高度，不抢主界面的呼吸。

* 选项：`标准 1.0× / 舒缓 1.4× / 很慢 1.9× / 极慢 2.8×`（`color-scheme: dark` 让原生下拉在 Windows 上也是深色）。
* 选完 toast「动画节奏：很慢（1.9×）」，选中保持；主进程驳回则静默回滚并温和提示。
* 为了 520px 宽仍一行放下四个控件：声纹画布 96→64px、bars 30→26、粒宽 1.7→1.5、sonar 文案 10.5→10px、按钮横向内边距 8→6px、图标 13→12px；实测 idle 余量 20.4px，最坏「聆听中·0:59」仍余 6px。

### 8.3 一套 `--m-*` 时间变量

CSS 不依赖 `calc(时间 × var())` 的乘法兼容性：`app.js` 的 `MOTION_CSS_BASE`（64 项、以 2.1 毫秒为基线）在 `applyMotion()` 中乘当前倍率、四舍五入，写入 `document.documentElement.style` 的 `--m-<name>`（毫秒值）与 `--m-scale`。`style.css` 的 `:root` 同时静态写好同公式的 **1.9× 默认值**（如 `--m-veil-open-clip: 1938ms`），所以首帧、甚至 JS 尚未 boot 时也不会跳变；boot 后若 main 给了不同档位（如 normal）再即时改写。

高感知映射一览：

| 体验 | CSS 变量（2.1 基线 ms） | 1.9× 默认 |
| --- | --- | --- |
| 心语幕展开 clip / transform / opacity | `--m-veil-open-clip` 1020 / `-transform` 960 / `-opacity` 480 | 1938 / 1824 / 912ms |
| 心语幕收拢 clip / transform / opacity(+delay) | `--m-veil-close-clip/-transform` 580 / `-opacity` 400 / `-opacity-delay` 60 | 1102 / 1102 / 760 / 114ms |
| 收拢后 `visibility` 延迟 | `--m-veil-close-visibility-delay` 640 | 1216ms |
| 头部 / 线程 / dock 错峰入场 | `--m-veil-content-opacity` 720 / `-transform` 900 / `-delay` 320 / `-transform-delay` 280 / `--m-veil-thread-delay` 380 / `--m-veil-dock-delay` 500 | 1368 / 1710 / 608 / 532 / 722 / 950ms |
| 收拢时内容退场 | `--m-veil-content-close-opacity` 340 / `-transform` 400 | 646 / 760ms |
| 灵气丝：整组淡入、描线、线延迟、光点浮动+错峰 | `--m-tether-opacity` 720 (+delay 140)、`--m-tether-line` 1350 (+delay 180/320/400)、`--m-tether-dot` 4800 (+delay2 1200/delay3 2100)、`-opacity` 1150 (+delay 900) | 1368 / 2565 / 9120 / 2185ms 等 |
| 轮次入场（用户/回答/错误） | `--m-turn-in` 820 | 1558ms |
| 空状态入场 | `--m-blank-in` 1050 | 1995ms |
| 思考星点 / 流光 / 省略号 / 麦克风脉冲 / 状态点 / 极光 / 印记公转 | `--m-pond-star` 2250、`--m-shimmer` 3900、`--m-pond-dot` 1800、`--m-mic-pulse` 2500、`--m-dot-breath-*` 2400/1700/1500、`--m-aurora` 22000、`--m-sigil-orbit` 12000 | ×1.9 |
| 按钮 / 词条 / 输入框 / toast / 元信息等微交互 | `--m-ghost-*`、`--m-round-*`、`--m-prompt-*`、`--m-composer-transition`、`--m-retry-*`、`--m-turn-meta-*`、`--m-toast-*` 等 | ×1.9 |

**墨入**是 JS 驱动：`computeInkPlan` 把 2.1 的 `baseTarget = clamp(900+W×39,1020,6200)`、`--d` 每 token 游标、`--ad = clamp(baseStep×5.6+320,560,1120)`、尾部 1080ms 统一乘 `inkScale`，`revealMs = round(target + 1080×inkScale)`；`state.revealing` 与 `revealTimer` 直接用这个缩放后的 revealMs —— 因此自动隐藏与唤醒抑制也自然等墨入真正结束才解除。尾部长停顿在 slow 下是 2.05s、在 slowest 下是 3.02s，让句子像慢慢沉入水面。

### 8.4 灵珠的 tempo

`OrbEngine.motionScale`（app 在首帧即设 1.9；boot 后用 main 配置更新）不改变造型，只改变每帧推进的「剧情时间」：`mdt = dt / motionScale`，环境相 `ts = mdt / 1.3`。于是呼吸/自转、微笑般的按压回弹、hover 磁吸、目光追随、状态参数融合、诞生时间线（`birth.t += mdt/1.42`，总时长 `2.95×1.42×scale` 秒）、拖尾/火花/涟漪发射与衰减、落定回弹，全都以同一个倍率变慢。麦克风与朗读驱动的振幅仍实时跟随，不会因为「很慢」而变得迟钝。

**prefers-reduced-motion 永远优先且不被放大**：reduced 时引擎走原短降级（mdt=dt、环境 ×0.18、诞生直接终态）、`inkScale=1.0`、`--m-*` 回落 1.0× 基线并由既有 `@media` 把 veil/tether/turn/ink 等压到 0.01ms/0.22s。即使先选极慢再打开系统「减少动画」，节奏刻度也不会放大。运行时 `reducedQuery` 变化会重算变量。

### 8.5 节奏不改什么

* 回答/技能/STT 的计算与网络耗时、自动隐藏 12s/45s、唤醒检测/提示音约 490ms 与耳保护、Mock 的思考延时 —— 全是**非动画时长**，不乘倍率。
* 操作的即时性：录音、发送、Esc 收拢、语音打断、点击外部由 main 收窗 —— 仍然立即可用；只是视觉过渡更柔。
* 布局、可读性、字重、按钮尺寸、ARIA/键盘/读屏语义不变；`#motion-select` 是原生控件，可 Tab 聚焦、方向键切换、读屏播报「动画速率」。

### 8.6 2.2 proof 与验证

* `.preview/proofs-2.2/06-expanded-greeting.png`、`07-conversation.png` 等已可见新「很慢 1.9×」胶囊；`08-birth-sequence.png` 依据默认 1.9×（约 8s）重拍，10 帧含新时长下的飞行拖尾与落定涟漪。
* `.preview/motion-test.mjs`：**51/51**；既有 57 项回归在固定 normal 后 **57/57**；无 console/pageerror。详细数值见 `API.md §9.6` 与 `.preview/proofs-2.2/motion-selftest-results.json`。
* 只读诊断 `window.__siriMotionDiag()` 暴露 preset/scale/presets/selectValue/dataset/orbScale/全部 `--m-*` 计算值/lastInk 与固定样例墨入时长，供 Lead 的真机 E2E（`tests/e2e/motion.mjs`）与后续回归使用。

---

## 9. Siri 2.4 · 设置界面：把唤醒校准与朗读驱动交给用户

> **Siri 2.5 说明**：§9.4 的固定读法向导与 §9.9 的旧取舍已被 2.5 的多场景学习界面取代；阅读当前唤醒设计请直接看 §10。朗读驱动（§9.5）、设置壳、焦点与可访问性仍沿用。

**动机**：用户提出两件真实痛点——唤醒还不够贴合自己的发音，需要能「重新读 Siri」；以及朗读声音机械（在线 Edge 失败后回退到本机慧慧），需要能自己选神经音色/本机语音、调语速音调音量。2.4 不重做 Siri 的对话体验，只在心语幕里长出一间安静、清楚、可自助的设置室；同时把结构留好，后面新增设置只需加一个分区。

### 9.1 设计意图

* **「校准」不是黑盒魔法**：后端做的是在本机按能量切出正例/负例语音段，逐组试听不同阈值与发音集，按「命中加分、误唤醒扣分」选最佳并保存 profile。UI 明确写「本机自动逐组试听评估」「不是神经网络在线训练」「录音只在本机处理、不上传、也不保存原音频」。既能说清楚「像奖励评估的自动训练」，也不夸大。
* **两个用户任务，两个分区**：语音唤醒（一次性/偶尔再校准）在前，朗读驱动（常调）在后。两区共用一张滚动面板，不做多层 Tab，不用再开窗口。
* **延续 Siri 的素雅**：深靛玻璃底、发丝般的细边线、浅紫白主按钮、极细的 track 与低对比 hint；动效只用轻的淡入/上浮、旋转星轨与呼吸点，不堆彩色卡片、不抢灵珠。设置层是渲染在所有内容之上的一层雾面玻璃，**灵珠仍在上面安静地亮着**，没有被替换成普通设置窗口。

### 9.2 布局与层级

* 设置层放在 veil 内：`.settings-layer`（`position:absolute; inset:14px 12px 12px 14px; z-index:40`；`inset` 相对 veil 不是整窗）。veil 展开时约 472×512（520×700 窗口、veil top 176/bottom 12/left/right 24），所以面板实测为 `x38..484, y190..676`（446×486），**完全覆盖 veil 原有内容**（thread + dock + 品牌头），又不超出窗口；灵珠的舞台在上方仍露出，不会和设置面板争夺空间。全高是相对 veil 内容区，非整窗无边框。
* 面板 `#settings-panel` 是纵向 flex：固定 `.settings-head`（标题 + 右上角 30px 圆形 ×）+ `.settings-body`（`overflow-y:auto`、细滚动条、`min-height:0`）。body 实际内容高度（唤醒 + 朗读）约 967px，client 高约 408px，靠滚动而非压缩表单。520 宽度下没有横向滚动（实测 `bodySW=bodyCW=444`，`settings-main` 不超）。
* 打开/关闭用 opacity + 轻微 `translateY(9px)`/`scale(.986)` 过渡；关闭后 `inert` + `aria-hidden=true` 并清空 body。`prefers-reduced-motion` 下这些动画与星轨/脉冲/热点动画全部停止。
* 小屏（`@media (max-width:380px)`）：层内缩到 `9px 7px 7px 9px`，面板 `x33..289, y185..621`（256×456 于 320×640），圆角 21px，头部/正文 padding 收紧，wake 指标与 field-row 改为单列（标签在上、控件全宽），结果 grid 2 列。实测 320 宽：整页 `scrollWidth=320`，`settings-body scrollWidth=clientWidth=254`，可见后代元素无任何越出面板左右边界的项；body 从顶部滚到底部（995px）都可滚动且无横向溢出。

### 9.3 入口与底栏

* 齿轮 `#btn-settings` 复用「幽灵按钮」气质：27×27、无边框、低对比，只在 hover 时浮出淡蓝底；图标是自绘的细线齿轮 `symbol#i-gear`（内圆 + 八齿轮廓，线宽 1.3–1.45，和 `i-tempo`/`i-sound` 同一笔触）。`title`/`aria-label` 都写「Siri 设置」，`aria-haspopup="dialog"`、`aria-controls="settings-layer"`，键盘可 Tab 聚焦并打开。
* 位置在「朗读」与「收起」之间：朗读是内容行为、齿轮是全局设置、收起是窗口行为，从内容到设置再到窗口的顺序比把齿轮塞在角落更易理解。520px 下 6 个控件（sonar、motion 胶囊、新对话、朗读、齿轮、收起）仍同一行，间距 ≥1px、行右沿 ≤468.5；既有 `motion-test.mjs` 的布局/最坏录音文案/按钮可用性断言全部继续通过。
* **<380px 的响应式取舍**：320px 的 veil 正文只有约 214–241px，无法再摆下 64px 声纹 + 文案 + 下拉 + 4 个带字按钮。因此在窄屏隐藏装饰性 sonar 条、保留 motion 胶囊并把 4 个操作按钮压成 28×27 的纯图标（`aria-label`/`title` 仍在，朗读的 `aria-pressed` 与图标切换照常）。实测 dock row 241px，控件依次 93/28/28/28/28，间距舒展、全部在 veil 内；这是为第 6 个控件做的有意取舍，不是遗漏。桌面 520px 不缩放不隐藏。
* 点击齿轮打开失败（无设置模块）不会抛错；`aria-expanded` 等原有灵珠语义保持。

### 9.4 语音唤醒：状态卡 + 三步向导

**状态卡**（`#wake-status-card`）把「现在是什么」放在「去改」之前：

1. 顶部左侧是引擎名「专用声学唤醒 · 本地 KWS」与小号等宽模型名；右侧是带呼吸点的「引擎已就绪 / 正在准备 / 暂未就绪」小胶囊。
2. 三格指标：**当前阈值**（等宽数字，0.15 默认）；**关键词**（`18 个发音` + 变体名，如「标准 18 个发音」「18 个发音 + sir 前缀」）；**校准轮次**（`尚未开始` 或 `第 N 轮` + 最近校准时间）。
3. 一行低对比评估记录：已校准时「命中 5/5 · 误唤醒 0 · 评价分 +10.00 · 平均 186 ms」；未校准时是一句引导而非空白表格。
4. 主按钮（`开始校准` / `重新读 Siri`）与旁边的浅灰说明「校准期间会暂时停止声学监听；完成后关闭设置即可用新配置重新聆听。」

**向导**沿用同一 `#calibration-wizard` 节点就地切换，避免弹窗叠弹窗：

* Step 1 `positive-ready`：标题「先让 Siri 听听你的声音」，正文强调用平常语气读 5 遍、每遍停约 1 秒；三条小提示（约 14 秒最长 15 秒 / 停顿 / 只在本机内存不保存原音频）；主按钮「开始读 Siri」。顶部 `1 读正例 —— 2 读普通的话 —— 3 自动评估` 的细线步骤条，当前步亮、已完成步打勾。有「← 返回设置」。
* 录音态：大标题换成「请自然地说 5 遍「Siri」」；细进度条（紫青渐变，随 fraction 填充）；下方红点 + 「还可以读约 N 秒」+「音量」标签，以及一条紫青渐变的实时能量条（`cal-meter__fill`，静音时半透明降低存在）；一个大号「读完了」按钮（点击提前结束，保留已录部分），没有任何其他按钮可重复提交。负例同理，标题「请说两句普通的话」、约 9 秒、示例「今天天气怎么样？」「打开记事本」。
* Step 2 `negative-ready`：用一句摘要「已录好正例 约 12.5 秒」承接上一步，说明正例已够、接下来要学「什么不是唤醒词」，并提醒尽量不说 Siri；主按钮「开始读普通句子」。正例在进入下一步前不需要保存到别处，只在内存里等负例。
* Step 3 `analyzing`：内容居中，星轨只转不闪，标题「正在本机逐组试听…」；正文解释切段、逐组测试不同阈值与发音集、命中加分/误唤醒扣分、「大概需要 20–40 秒，请稍等，不要着急」；下方 `#cal-analyze-hint` 每 0.5s 更新已用秒数；一排五个呼吸点表示还活着。**没有提交/取消按钮**；关闭按钮仍可用（关闭会取消录音、后台分析自然完成但忽略过期 UI；见 API）。忙碌期间 `state.calibrationActive=true`，与 settingsOpen 一起保证 KWS 不抢麦。
* `result`：先展示后端原文（如「校准完成：命中 5/5，误唤醒 0；已应用阈值 0.15（第 1 轮）」），再用 3 列结果格呈现「新阈值 / 关键词 / 校准轮次 / 命中 / 误唤醒 / 评价分 / 平均响应」。低对比提示「现在可以正常喊 Siri 了。点击「完成」回到设置；关闭设置后会用新配置重新开始聆听。」；「再读一次」（ghost）与「完成」（primary，初始焦点）并列。**完成只回设置主视图并刷新状态卡，不自动关面板**——用户还能接着调朗读驱动；关面板时才恢复监听。
* `error`：不把用户吓到丢设置；`role=alert` 直接显示后端中文原因（如「这次没有识别到「Siri」，旧设置保持不变。请用平时的方式再读一遍。」），副文案明确旧设置未动；只给「再读一次」「返回设置」。旧唤醒卡数字在返回后原样保留。
* 交互细节：录音/分析时 `cal.busy=true` 拒绝重复开始；关闭时 `settingsUI.close()` 取消真实麦克风并清空正负例 PCM；过早关闭后即使后端最终保存成功，过期结果不渲染，但 app 会用 `wakeDetector.reset()` 让下一次流读到新 profile。mock 与真机共享同一状态机；仅 recorder 在 mock/测试中被替换。

### 9.5 朗读驱动：把「声音太拉」变成可理解的选择

朗读区的信息层级是「引擎 → 音色 → 三个旋钮 → 试听/保存/恢复」：

* **朗读方式**（原生 select）：自动 / 仅在线神经 / 本机语音，下方 `#tts-mode-hint` 实时说明差别——「在线神经音色优先；失败时回退本机语音」/「只用在线神经音色；失败不朗读，不会降级成机器人声」/「离线可用；音色取决于 Windows 已安装的语音」。最后一句直接回答了「为什么早上声音变机械」：自动模式在线失败会回退，想要稳定神经音色可选仅在线，想离线明确选本机。
* **音色**（原生 select，label 随模式变「神经音色 / 本机音色」）：只列出当前引擎可用项——在线 14 个带「晓晓 · 温暖自然 / 云希 · 清朗少年 …」描述；本机 3 个直接给 Windows 语音名（实际 2.4.0 为 David/Zira/Huihui），下面 `#tts-voice-hint` 显示名称 · locale · 性别 · 来源。切换 mode 不会丢另一个模式的已选音色（草稿里同时保留 `edgeVoice` 与 `localVoice`）；本机列表为空时 select 禁用并说明。界面只渲染后端给的列表，不猜、不写死音色表。
* **三个滑杆**都是原生 range，保留方向键/Home/End 语义并写 `aria-valuetext`：语速 0.70–1.30× 步进 0.01（显示 `1.08×`）；音调 -20..+20 Hz 步进 1（显示 `+4 Hz`，正数带 +）；音量 50%–150% 步进 5%（显示 `80%`）。每个值用右侧等宽 output 对齐，下方一行低对比说明。`mode=local` 时**音调滑杆禁用**并写「本机语音不支持音调调节（由 Windows 语音决定）」，但它之前的值仍留在草稿中，切回在线会恢复。
* 改任何东西：`已修改未保存` 小胶囊出现在朗读标题右侧；正在播放的试听立刻停掉；inline 旧错误与保存反馈清掉；不自动保存。只有内容与 `savedTts` 不同才显示 dirty，所以把滑杆拖回原值胶囊会消失。
* **试听**是 ghost 次按钮，初始「试听」；点击后先停止普通朗读，再按草稿合成；合成期间禁用并显示「准备试听…」/状态行「正在准备试听…」；出声后变「停止试听」、`aria-pressed=true`、状态行「正在试听当前设置…（点击「停止试听」可结束）」；再点或改任何控件/关闭都会立刻停止。音色选项与音量实时影响结果（真机实测本地试听 236416 bytes、解码 4.9s、GainNode=0.8）。试听不要求先保存，也不受 `autoSpeak` 关闭影响。
* **保存设置**是这组唯一的浅紫主按钮：保存成功显示「已保存」并清 dirty，焦点留在保存按钮上便于键盘用户确认；失败在 `#tts-feedback` 显示中文错误（`is-error`、role=alert），草稿与未保存标记原样保留，已保存状态/普通朗读不变。保存不会自动关闭设置。
* **恢复默认**是文字按钮：只把 `defaults.tts` 回填草稿（自动/晓晓/慧慧/.93×/0Hz/100%），显示「已填入默认值，尚未保存。」并标 dirty；不直接改后端、不偷偷保存。
* 普通朗读（回答）里 app 用已保存的 `state.tts.volume` 传 `voice.playAudio(...,{volume})`；e2e 实测关闭设置后问「现在几点了？」，本地技能回答通过真实本地 TTS 播放（185600 bytes，解码 3.866s，GainNode=0.8），随后 KWS 恢复。

### 9.6 反馈、焦点与可访问性

* 模态：`role="dialog" aria-modal="true"`，标题 `aria-labelledby="settings-title"`；打开时背景的头部/对话/底栏/灵珠全部 `inert`，Tab 只在面板内循环（面板 keydown 处理首尾），Esc 在 window 最前处理且只关设置。焦点依次落在 × → 加载失败的重试 → 向导各步主按钮 → 保存/完成按钮；关闭后回到齿轮。面板外点击关闭（`#settings-layer` 自身为命中目标）。
* 重要细节：灵珠舞台是 240×240 的固定命中区，其下缘会与设置头右上角重叠；若不做处理，× 的点击会被 `#orb-stage` 拦截（预览测试实际抓到过）。2.4 在设置打开时对 `#orb-stage` 设 `inert` 并加 `.app.is-settings-open .orb-stage{pointer-events:none}`，关闭即恢复。
* 状态通知用 `aria-live`/role：加载中 `role=status`、加载失败/校准失败/保存失败 `role=alert`、试听状态与已保存反馈 `role=status`；toast 仍由应用原有 live 区播报。所有按钮可键盘触发；图标按钮有 `aria-label`，`svg` 装饰性 `aria-hidden`。原生 select 保留读屏的选项/当前值语义。
* 文案克制、不用惊叹号轰炸：错误说清「旧设置保持不变」，成功提示「现在可以正常喊 Siri 了」，但不宣称模型被在线训练、不展示未经验证的「AI 评分」。后端错误原样保留可诊断性，cleaner 只去掉 `Error invoking remote method` 前缀。
* `prefers-reduced-motion`：星轨/呼吸点/骨架等高亮不再动画；设置层过渡压到 0.01ms。颜色对比以浅紫白主文字/次要 74%/弱提示 52% 分层，重要数值为纯白粗体，帮助文本从不承载唯一关键信息。

### 9.7 可扩展性：下一项设置怎么加

`SettingsUI` 把「壳」和「分区」分开：壳负责加载/错误/重试、滚动、焦点与 Tab、Esc/遮罩关闭、打开/关闭的 hooks；内置 `wake` 与 `tts` 只是 `registerSection({id,title,order,render})` 注册的两个分区。未来新增设置（例如快捷键、自动化权限）只需：

1. 后端扩展 `getSettings` / 新 IPC（或复用 `setTtsSettings` 风格的小保存接口）。
2. 在 `settings-ui.js`（或新 `services/settings-*.js`）`registerSection({id:'shortcuts', title:'快捷键', order:30, render:() => ...})`，HTML 可复用 `.settings-section / .settings-card / .settings-btn / .field-row / dirty-pill` 与 CSS 变量；自定义按钮用 `data-settings-action` 并在 `_onBodyClick` 添一个 case（或自己委托监听 `#settings-body`）。
3. 需要的话在 `hooks` 里加一个保存回调，由 `app.js` 持有跨模块状态（如 TTS 的 `state.tts`）；模态打开/关闭/KWS 暂停恢复无需再写。

加载态、错误态、焦点、滚动条、响应式断点、`prefers-reduced-motion` 自动继承。麦克风录音是独立的 `window.SiriMicRecorder` 服务，真实/模拟实现同一接口，未来别的录音型功能也能直接用。

### 9.8 Proof 与验证（Siri 2.4 历史记录；现行 2.5 proof 见 §10.8）

* **预览自测**：`.preview/settings-test.mjs` **31/31**，结果 `.preview/captures/settings-test-results.json`；截图 `settings-520-main.png`、`settings-520-tts.png`、`settings-520-tts-preview.png`（停止试听/保存设置/恢复默认 + 当前试听状态，或 80% 音量首屏）、`settings-520-cal-positive.png`、`settings-520-cal-analyzing.png`、`settings-520-cal-result.png`、`settings-520-cal-result-2.png`、`settings-520-cal-error.png`、`settings-320-main.png`、`settings-320-tts.png`、`settings-320-cal-positive.png`。覆盖打开/加载/Esc/遮罩、dirty/试听/停止/失败/保存/失败/恢复默认、两轮校准/失败重试/再读一次、录音中 Esc、关闭清理、事件打开（展开与折叠两条）、320 布局、0 pageerror/console error。
* **真实录音器**：`.preview/mic-recorder-test.mjs` **8/8**，结果 `.preview/captures/mic-recorder-test-results.json`；Chrome `--use-fake-device-for-media-stream` 下真实 `getUserMedia → AudioContext(16k) → ScriptProcessor` 产出 16k PCM16（1024ms/32768 bytes），自动停、提前 `stop()`、`cancel()` 的 AbortError、权限拒绝中文错误、track 全部结束、`MockMicRecorder` 零 getUserMedia 调用均通过。
* **既有回归**：`test.mjs` **57/57**、`motion-test.mjs` **51/51**、`motion-bridge-test.mjs` **11/11**；说明加齿轮后的 6 控件 520 底栏与两个断点没有破坏 2.0–2.3 的界面/动效契约。另 `wake` 单测 27/27、`kws-state-e2e` 与 `kws-bargein-e2e` 均通过。
* **真实 Electron 联调**：`tests/e2e/settings.mjs` **24/24**，结果/截图保存在 `.preview/captures/electron-settings-e2e-voice-settings/`（原始输出来自 `.tmp/settings-e2e-voice-settings/`）。实测要点：真 KWS 打开设置即 `suppressed=true, feeding=false, holding=true` 且 `wakeFeedCount` 冻结（framesSeen 仍增）；关闭后约 19ms 内重新 feeding、`wakeStartCount` +1；真 SAPI 本地试听 236416 bytes/4942ms、GainNode .8；保存后 UI、`getSettings`、`state.json` 三处一致；关闭后本地时间问答真实朗读（185600 bytes/3866ms、GainNode .8）并恢复 KWS；真实校准 analyzing **32.2s**、总 35.4s、返回 5/5、阈值 .15、base、18 关键词、reward 10、平均 186ms，保存后关闭设置的**新 wakeStart 的 `profileUpdatedAt` 等于后端 `updatedAt`**；全程 0 pageerror/console error。截图 `electron-01-settings-main.png` … `electron-10-after-calibration-resumed.png`（含真机 analyzing/result 和校准后唤醒卡）。
* 真机 E2E 为了不依赖真人和真麦克风，校准用 `window.__siriSettingsTestHooks.createRecorder` 注入由现有 SAPI 夹具拼成的两段 PCM（与后端 `tests/settings/kws-calibrate.test.mjs` 同配方）；真实麦克风由上面的 Chrome fake-mic 套件单独覆盖；真机未实际点击系统 tray 图标，但验证了真实 main→renderer `openSettings` 事件路径与齿轮路径。

### 9.9 已知取舍

* 设置面板是在 veil 里的覆盖层，不新开窗口；Escape 优先关设置，因此不会一次按键同时关掉设置又收起面板。要收起面板，关设置后再 Esc/点收起。这是为了不让用户「按一下 Esc 两件事都发生」的刻意选择。
* 「完成」不自动关设置（便于继续调朗读），KWS 会一直暂停到用户真正关闭设置——状态卡下方与结果页提示都明确说「关闭设置后会恢复声学监听」。若用户以为完成即恢复，可按 ×/Esc，或以后由产品决定改成一键完成并关闭。
* 关闭时若正在 analyzing，后端仍会把校准结果落盘，但 UI 不弹回过期界面；下一次打开设置会从 `getSettings` 看到新的轮次。测试覆盖了这条 stale 路径的 profile 同步；真机 E2E 验证的是正常完成→关闭路径。
* 窄屏隐藏 sonar 与按钮文字、并对本机模式禁用音调滑杆，是为可读/可点做的取舍；所有状态仍通过 aria/读屏和图标保留。桌面 520 不丢失任何信息。
* 真实在线 Edge 试听没有纳入真机 E2E 的硬断言（网络可用性会导致不稳定）；本地 SAPI 试听与普通朗读均已真机验证，在线列表/选择/保存与 mock 的三种 mode 全测，在线合成/回退逻辑由 lead 后端测试覆盖。首次本地 SAPI 合成较慢（约 5–6 秒），期间试听按钮禁用并显示「准备试听…」，不是卡死；本地音色的音调调节不受支持。

---

## 10. Siri 2.5 · 让 Siri 学「我」的叫法，让短语先应声再退下

### 10.1 从「照着稿子读」到「在不同时候自然叫你」

2.4 的固定读法校准虽然能搜阈值，但它要求用户像完成作业一样连读 5 遍 Siri 和两句普通话；用户本轮明确说，**唤醒学习要学他在不同情况下的叫法，不能再用固定脚本训练用户**。2.5 把整个可见向导删掉，改成 9 张贴近真实生活的场景卡：

> 平常叫一声 / 小声叫 / 隔远一点 / 着急时叫 / 慢一点叫 / 刚睡醒叫 / 提高音调 / 有背景声时叫 / 走动着叫

每张卡不是考试步骤，而是一句邀请（如「压低声音，像夜里轻轻叫它一声」）。用户挑最像此刻的那张，按平时的方式叫一声「Siri」，点「说完了」或等最长约 3.5 秒自动结束。没有固定停顿计数、没有倒计时压力、没有「必须读 5 遍」；同一张卡可以反复录。学过的场景卡变成带青绿呼吸点的已学会态，显示「已录 N 句」，按钮从「录这一句」变「再录一句」。

界面把学习讲成一件**逐渐发生**的事：

* 未激活：主标题是「再学一点，让 Siri 记住你的叫法」，状态行「再学一点：已学 0/3 句 · 已覆盖 0/2 种情况」，两条细进度条分别显示样本和场景覆盖；没有空表格式的「评估中」。如果已有 2 句但只有 1 种场景，会像真实后端返回的那样提示「再听 1 句、再覆盖 1 种情况」。门槛数字（3 句、2 种）从 `personal.minPositives/minScenarios` 动态读取。
* 激活：整张卡换成淡青绿色边缘的「正在按你的叫法守听」，标题用暖白偏青的衬线字；状态行「已学 3 句，覆盖 3 种情况」；指标「已学叫法 3 句（反例 0 句）/ 覆盖情况 3 / 9 / 个人门控 已开启」；一行等宽数字「候选阈值 0.10 + 个人相似度 ≥ 0.78」；下面是已学场景的青色标签（平常叫一声 / 小声叫 / 隔远一点）和「继续录更多场景」的说明。基础引擎、基础阈值 .15、18 个发音等退到最下面一行低对比次要信息。
* 真实数据里场景 `daily`（日常继续学）与 `negative` 不在 9 张手工卡内：日常样本会以「日常继续学 +N」小标签显示，反例以「已学反例 N 句」在指标与可选区展示；标签始终按后端 `scenarios` 映射，不写死 id。
* 隐私文案不藏在折叠里：标题下就写「音频不上传、不保存原声；只在本机用特征做比对」。真实后端也只保存 MFCC 模板（`wake-personal-mfcc13-v1`），样本摘要是 `{ms, frames, createdAt, source...}`，没有任何 PCM/特征。场景卡的录音说明再次提醒「只在本机提取声学特征」。文案不宣称在线强化学习；只解释个性化判别是按相似度认「你的叫法」，并由数据决定何时开启。

### 10.2 唤醒区的信息架构与视觉

顺序是：**标题与承诺 → 当前状态卡 → （录音/保存面板）→ 反馈 → 场景网格 → 可选反例 → 日常继续学开关 → 清空**。

* 状态卡复用 2.0 的 `.wake-card` 玻璃底，顶部仍是「个人化声学唤醒 · 本地 KWS」+ 模型小字 + 右侧状态胶囊；激活时胶囊从「引擎已就绪」换成带亮点的「个人门控已开启」。主标题/进度行/说明文字使用衬线标题 + 浅蓝等宽数字，延续 2.4 的安静感。
* 场景卡 `scenario-grid` 默认两列（面板正文宽约 435px 时每张约 213px），窄屏（≤380px）单列；每张卡上方一颗状态点 + 标题 + 小号 hint，下方左侧「已录 N 句 / 还没录过」、右侧幽灵小按钮。卡片用极浅的线性渐变；已学会的卡用青绿色细边和亮点，不堆色块。卡片高度由内容决定，hint 自动换行。
* 录音时，不再让用户猜「现在有没有在录」：在状态卡下方、场景网格上方出现一块 `.learn-recorder` 面板（淡蓝到淡紫的玻璃边）：左侧红点 + 大字「正在听你叫「Siri」 · 平常叫一声」，下面复述该场景的 hint 并说明「说完点「说完了」，或等这一小段自动结束」；细渐变进度条 + 「还可以叫约 2 秒」+ 实时能量条；两个按钮「说完了」（主）与「取消」（幽灵，给不想录这一句的人一个出口）。录音期间所有场景卡按钮禁用并显示「请稍候…」，焦点落到「说完了」，避免重复触发；场景卡本身仍可读但不误导可以重录。
* 采集完成、后端特征提取期间，同一块面板变成 `.learn-recorder--saving`：小旋转星轨 + 「正在记住这句叫法…」+「正在本机提取声学特征，不上传、不保存原音频」；没有按钮，不能重复提交。真实本地提取很快（通常一瞬），mock 让这个状态持续约 300ms 以便截图/断言。失败时面板收起，`#wake-feedback` 以珊瑚色 role=alert 直接显示后端中文原文（如「没有听到可学习的声音，请再录一次。」），场景按钮恢复，焦点回到刚点的那张卡/反例按钮，用户可直接重录；已学样本、TTS、短语都不动。
* 「录一条反例」设计在场景网格之后的虚线框里，标题「可选：教它分辨什么时候**不是**你在叫它」，hint 用更柔和的语气说明可以说普通句子或让别人/别的设备说 Siri，「不录也没关系，不会强迫你」。它是打破「每张卡都必须完成」的作业感的关键：正向样本是主路径，反例是随时可补的增强项。录音面板配色略偏紫，标题改为「正在听你说一句普通的话…」。
* 「日常叫醒时继续学」是一枚 26×15 的自绘开关（原生 checkbox 保留键盘可访问性与 `aria-describedby`，label 含完整说明）：「开启后，每次正常唤醒并接着说指令时，会把那次声音的声学特征留在本机继续积累；只存特征、不存原音频、不上传，可随时清空。个人门控开启后才会生效。」说明不玩「后台悄悄学」：默认开启，但只在个人门控激活后、且真的接着说了指令才保存；关闭时真实 worker 不再附带模板。切换失败时内联提示并以红色 role=alert 显示中文原因，checkbox 与 `personal.autoCollect` 都回滚。
* 「清空已学的声音」是低对比的珊瑚色文字按钮，远离主操作但可发现；点击后原地展开 `#wake-reset-confirm`：「确定清空已学的 5 句正例和 1 句反例吗？清空后 Siri 会回到默认唤醒方式；朗读设置和短语动作不会受影响。」「先不删」「确认清空」并排，默认焦点在确认。没有浏览器 `confirm()`，全在面板内完成，可键盘/读屏操作。清空成功后主按钮变灰（无样本可清），状态卡回未激活，`#wake-feedback` 给「已清空学过的声音。…朗读设置和短语动作没有改动。」；TTS 与短语的保存值实测不变。

### 10.3 学习节奏、反馈与一致性

* 每次录音最多 3500ms，最少 600ms 由 UI 先拦；真实后端再校验约 0.45–8 秒、没有可学习声音等。mock `MockMicRecorder` 把 3.5 秒压缩成约 480ms 的实时，但进度仍按虚拟时长；真实 `MicRecorder` 用 16k PCM16，结束后清理麦克风 tracks 与 AudioContext；测试注入 `createRecorder({kind,scenario,maxMs})` 可以完全替代真麦克风，真实 E2E 即用 SAPI「Siri」+ 天气句子 PCM 驱动**真实** `kwsLearnSample`。
* 成功提示同时出现在 `#wake-feedback` 与 toast，文字用后端 `message` 原文（例：「已记住这句「平常叫一声」。现在有 1 句、1 种情况；再听 2 句、再覆盖 1 种情况，就可以按你的方式认你了。」「已记住这句「隔远一点」。现在学过 3 句、3 种情况，已开启个性化判别：之后会按你的叫法来认「Siri」。」「已记住这条反例。现在有 1 条反例，能更稳地挡住不像你的声音。」）。文案不是 mock 写的，所以真实后端说「再听 2 句」时 UI 就显示「再听 2 句」。
* 学习状态机只有 `idle → recording → saving → idle` 加内联 error；录音/保存期间 `learnBusy` 提到 app 的 `calibrationActive`，与 `settingsOpen` 一起保证真实 KWS 停喂（实测点击场景后 `wakeFeedCount` 不再增长）。取消会递增 token、cancel recorder、清空暂时状态并恢复到 idle，不给残留 timer 落盘机会；关闭面板则直接取消 recorder。保存阶段后端已收下请求时关闭面板，迟到的结果不渲染旧 UI，但 app 会通过 `onWakePersonalChange(...,{stale:true})` 得知并在设置关闭且监听中时 `wakeDetector.reset()`，使新 profile 在下一次流生效。
* 每次结果重新渲染整张主视图会保留滚动位置（`renderMain` 记录/恢复 `scrollTop`），避免刚点完下方场景后视线跳回顶部；学习成功后把焦点送到刚操作的那张场景卡或反例按钮，键盘用户不会丢失位置。

### 10.4 短语动作：把「能做什么」写得克制、把控制权留给用户

* 三张动作卡固定顺序：**退下 · 隐藏助手 → 打开 Siri 设置 → 开始新对话**。每张卡顶部是动作名、功能描述、右上角「恢复默认」文字按钮；一行小字「应答『好的，我先退下。』」明确会先回哪句话（read-only，由动作决定，用户自定义的是短语而不是应答）。这比单纯列三行输入框更容易理解「自定义的是触发词，不是任意命令」。
* 当前短语是一组可换行的圆角 chip（淡蓝玻璃边、10.1px 字），每个 chip 右侧一个 19px 的 ×（hover 偏珊瑚色）；下方一行输入框（`maxlength=24`，placeholder「输入一句新短语（1–24 字）」）+「添加」幽灵小按钮，按 Enter 也可添加。空时显示「还没有短语，在下面输入一句再添加。」（真实后端允许清空一个动作的短语；此时 main 匹配不到该动作，不会报错）。底部小字「已添加 N / 24 条」「默认 M 条 · 中文或英文均可」。
* 本地即时提示用珊瑚色小字并 `aria-invalid`：空值「短语不能为空。」、>24 字「每条短语最多 24 个字。」、同动作重复「这个动作里已经有一句相同的短语了。」、跨动作重复「这句短语已经在「…」里了，请只保留一个。」、合计 >60「全部动作合计最多添加 60 条短语，请先删减一些。」。本地 key 与真实后端一致（小写、去空白/标点/符号，**不**去尾语气词）；尾语气词（吧/啦/呀/啊/嘛/哦/呗）只在整句匹配时忽略，所以「退下」与「退下了」可以同时存在，「退下」与「退下吧」也不会被误判为重复。后端仍是最终裁判，其 error.message 原样展示。
* 草稿不自动保存：添加/删除/恢复默认（每动作或全部）只改 `phrasesDraft`，右上角出现「已修改未保存」胶囊，保存按钮保持可点；输入框里尚未点添加的文字在点保存时会按同规则校验并自动并入（避免用户输了却漏存），校验失败就聚焦该输入并保留原文字。保存时按钮变「保存中…」、其它短语按钮禁用（`_onBodyClick` 也拦住重复保存），请求只发一次。成功清空输入/错误、重置草稿与 dirty、按钮回「保存短语」并显示「已保存」，焦点留在保存按钮；失败在当前 DOM 上显示后端中文错误（role=alert + toast），草稿、chips、输入框与 dirty 全部保留，可复制/修改后重试。
* 顶部的提示文案把边界说清楚：「整句匹配，忽略大小写、空格和标点，也可以带『吧 / 啦 / 呀』这样的语气尾词；**自定义短语会优先于其它本地技能**，请别和常用指令冲突。」底部再次说明只绑定三个安全的固定动作、不支持任意命令；「退下」会先应一声再隐藏，之后叫 Siri、点托盘或渡口 DOCK 都能召回。不提「绑定任意命令」，不给用户它拥有危险能力的错觉。
* 这一分区与朗读驱动的表单风格一致（`.settings-section`、`.settings-card` 式玻璃、`settings-btn` 体系、`dirty-pill`、`tts-feedback` 反馈），但用 chip 编辑更符合短语的离散属性；在 320px 宽度下输入行不折出面板、chips 自动换行、卡片 padding 略收，所有操作可触达。

### 10.5 「退下」的表演：先应一声，再消失

用户要的不是一个隐藏命令，而是一个有礼貌的退场：**先听见 Siri 应答，然后它才退下**。2.5 的 choreography 是：

1. `handleAnswer` 渲染应答「好的，我先退下。」，启动真实本地 TTS（已保存的朗读模式/音色/音量，例如本地慧慧/1.08×/80%，真机实测 2.49 秒音频）。
2. 同时挂上 `pendingDismiss`（`phase=waiting`）并保持 `isBusyForWake/isBusyForAutoHide` 为真：KWS 不会在回复期间重新开流抢麦，空闲自动隐藏也不会抢跑。
3. `maybeSpeak` 只有在真实 `onSpeechEnd`（或 mock 的模拟朗读真正结束）后才结算。它返回 `{status:'played'|'simulated'|'off'|'skipped'|'failed'|...}`；有声音的路径再留 140ms 的尾韵，无声音（autoSpeak 关闭、TTS 跳过/失败）则从结果返回起留 650ms，让用户至少能看见文字应答。
4. 到点且 token 未变、设置没打开 → `dismissAssistant('command')`：本地先应用「整窗隐藏」状态（清墨入/voice、移除 `.is-expanded`、加 `.is-hidden`、`hidden=true`、veil quiet、KWS 恢复监听），同时 `bridge.call('hideOrb',{reason:'command',force:true})`。真实 main 结束展开态、淡出整窗并依次发 `collapse`/`hidden`；两个事件对 renderer 都是幂等的。真实 `getStatus` 很快变为 `hidden:true, expanded:false`，淡出完成后窗口 opacity 到 0。
5. 若 `hideOrb` 返回失败或抛错，且期间没有新的交互/唤醒/设置请求，renderer 回滚显示（移除 `.is-hidden`、恢复原展开态与灵珠/veil 属性、重启 engine、重排 idle timer）并 toast「这次没能顺利退下，我还在。」；不把用户留在「看起来消失但窗口还在拦截点击」的状态。

**信任来自可撤销**：`pendingDismiss` 期间，任何新交互——在输入框打字、点任何地方、按任意键、新语音唤醒、打开设置、新回答或错误事件——都会 `cancelPendingDismiss()`，旧定时器/旧 Promise 结算被 token 丢弃。用户说「退下」后在等待的零点几秒里反悔、继续说话，面板不会过一会儿突然消失；被取消的语音停掉后也不会再补一次隐藏。输入框 `input`、app 捕获阶段 `pointerdown`、全局 keydown 以及 `handleWake/openSettings/handleErrorEvent/submitText/startListening` 等出口都做了取消。

**召回**：`openVeil()` 在收到展开事件时若发现本地仍 hidden，会先恢复 `.is-hidden`、重启/诞生 engine 再展开；`handleWake` 的 fromHidden 路径照旧。因此真正的唤醒事件（main `showOrb→expandPanel→wake`，真机用 `wakeDetected` 实测）能在约 125ms 内恢复可见并继续执行随后的命令（「现在几点了？」→ 本地时间回答）；托盘/DOCK 的 expand/openSettings 同样可用。`openSettings` 事件若在隐藏状态下先到，renderer 记 `settingsWanted` 并请求 expand，展开后消费标志并打开设置。

**「打开设置」不截断应答**：与手动点齿轮不同，短语动作触发的设置打开使用 `openSettings({preserveSpeech:true})`，跳过 `stopSpeaking`，所以设置层淡入时 TTS 仍在后台把「好的，设置打开了。」说完；用户既能马上看到设置，也不会听到半句被掐断的回复。普通打开设置仍会停止朗读，符合用户手动进入设置时的预期。

**「开始新对话」不双重清空**：真实 main 在发 action answer 之前已重置 DSH/取消在途/清 sessionId；renderer 的 `newConversation` 分支只调用 `resetConversationViewForAction()` 清 thread/turns/reveal/对话 UI（不发 `newSession`、不重复 cancel），然后把这条应答作为新会话第一条 assistant turn 展示并正常朗读。真机实测 1 条 `.turn--siri`、0 条 `.turn--user`、无 pondering/error 残影；普通「新对话」按钮仍走原 `newConversation()` 发 `newSession`，互不重复。只读顶层 `evt.action`，嵌套 `data.action` 在预览测试中显式验证无效。

### 10.6 未保存保护与 Esc/焦点

2.4 里 TTS 草稿一关就丢，只靠 dirty 提示；2.5 增加 `SettingsUI.requestClose()`，把 ×、遮罩与 Esc 都汇入这一入口。没有未保存修改时行为不变（直接关、焦点回齿轮、KWS 恢复）；有 TTS 或短语草稿 dirty 且当前没有在录音/保存时，不直接关，而是在面板底部滑入一条暖珊瑚色的 `.settings-leave-guard`：「有修改还没保存 / 现在关闭会丢掉刚才的修改。」+「继续编辑」（主焦点）/「放弃修改并关闭」。继续编辑移除提示并保留所有草稿与 dirty（焦点回 ×）；放弃则调用正常关闭路径并清空；点遮罩/再按 Esc 仍停在守卫而不静默丢稿。录音或保存进行中按 Esc/× 不应被草稿保护卡住：直接关并取消 recorder（或让保存的迟到结果走 stale 同步）。无未保存修改的 Esc 仍优先关设置、不收起心语幕；关闭后焦点回齿轮。守卫是动态追加到 `#settings-panel` 底部的子节点，设置内容滚动区高度自动缩短，不影响 520/320 布局。

### 10.7 兼容、可访问性与结构

* 旧 `wake.rounds/stats/history` 字段仍在，但只在 `rounds>0` 时于次要信息行显示「旧版固定读法校准记录：第 N 轮」；不再渲染旧向导文案/按钮/ID，也不调用 `kwsCalibrate`。后端旧 profile 仍可归一化加载。旧 `.wizard`/`.cal-*` 样式在 CSS 中保留供可能的兼容页面使用，但 2.5 DOM 不使用。
* `SettingsUI.registerSection` 结构未变；新增「短语动作」只是第三个分区。学习与短语状态独立于 TTS 草稿（三者互不覆盖）；`renderMain` 只重建 DOM，保留各草稿/输入/反馈与滚动位置。新增 `learning/phrases` 字段进入 `diag()`，`leaveGuard` 可观测。
* 无障碍：每张场景卡按钮有包含动作与场景名的 `aria-label`；进度条 role=progressbar + aria-valuenow、计时 role=timer、保存/错误用 role=status/alert、`aria-live` 提示；自绘开关保留原生 checkbox 与 `aria-describedby`、键盘 Space 可切；短语 chip 的 × 有「删除短语：…」可读标签，输入有 label、`aria-invalid` 与关联错误说明；清空二段确认 role=alert 且焦点移到确认；录音/保存时通过 disabled 属性和 token 防止重复；Esc、Tab trap、focus-visible 沿用 2.4。新增加载/录音面板不依赖颜色唯一传达（文字 + 形状 + 状态）。
* 响应式：≥520 与 320 都无横向溢出。320 下场景卡单列、卡片宽约 226px、输入框与按钮可在一行内触达；场景说明、长短语与后端错误可换行（`overflow-wrap:anywhere`）。预览实测 320 主界面与底部未在任何可见后代上越出面板。`prefers-reduced-motion` 下新面板复用既有 `.settings-orbit/.cal-*` 动画禁用规则。

### 10.8 2.5 Proof 与验证

* `.preview/settings-test.mjs` **51/51**（0 pageerror/console error）：`.preview/captures/settings-test-results.json`。新截图：`settings-520-main.png`（未激活学习主界面）、`settings-520-learn-recording.png`（录音面板 + 进度/能量条 + 禁用场景按钮）、`settings-520-learn-active.png`（激活后「正在按你的叫法守听」+ 门控 0.10 / ≥0.62 + 标签）、`settings-520-phrases.png`（自定义短语已保存、dirty 清除）、`settings-520-tts.png`、`settings-520-tts-preview.png`、`settings-320-main.png`、`settings-320-learn.png`（320 宽度完成 1 次学习）、`settings-320-phrases.png`。
* `.preview/mic-recorder-test.mjs` **8/8**（真实 Chrome fake-mic 录音器未受 2.5 影响）；既有 `test.mjs` **57/57**、`motion-test.mjs` **68/68**（visual-dev 新增旋转/动效断言，本轮未改 `orb.js`）、`motion-bridge-test.mjs` **11/11**。
* 真实 Electron `tests/e2e/settings.mjs` **24/24**（真实 main/services/KWS worker + 真实 `kwsLearnSample` + 真实短语匹配 + 本地 SAPI TTS，独立 `.tmp` state/userData，约 75–100 秒）：结果/截图 `.preview/captures/electron-settings-e2e-25-voice-settings/`（原始 `.tmp/settings-e2e25-voice-settings-25/`）。真机关键数据：真实 KWS 设置打开即 `suppressed=true, feeding=false, holding=true`、`wakeFeedCount` 冻结；本地 TTS 试听 236416 bytes / 解码约 4.9s / GainNode 0.8；普通时间问答约 192KB / 解码 4s / GainNode 0.8；三个场景学习（SAPI Siri 1495ms，每次模板 640ms/64 帧）激活 personal `{active:true, positives:3, coveredCount:3, gateThreshold:0.78, candidateThreshold:0.10}`；反例 1 条成功；`autoCollect` off→on 真机持久化；关闭设置后真实 `wakeStart` 载入 `{personalActive:true, personalSamples:3, personalGateThreshold:0.78, personalCandidateThreshold:0.10, threshold:0.10, profileThreshold:0.15, profileUpdatedAt==backend.updatedAt}` 并恢复 `feeding`（含重建 spotter，约 3.8s）；「打开设置」应答 121756 bytes/2536ms 在设置打开后继续播完；「开始新对话」只留一条 assistant 回复、无 user/临影；「退下」应答 2491ms、播放期间 `visual=speaking / pendingDismiss=hide/waiting / hidden=false`，播放结束后首个 hidden 样本 `speaking=false`，随后 main `hidden=true/expanded=false`，`wakeDetected` 召回约 125ms 恢复并正确回答时间；全程 0 pageerror/console error。
* 真机学习使用 `window.__siriSettingsTestHooks.createRecorder` 注入 SAPI Siri/天气 PCM（无需真人/麦克风），走真实 UI 录音/保存状态机与真实后端模板提取；真实麦克风仍由 `.preview/mic-recorder-test.mjs` 覆盖。真机在线 Edge 试听不在硬断言内（同 2.4，本地 SAPI 足够验证 UI/音量/播放生命周期）；`wakeFeed.personal.template → wakeDetected.personalTemplate → main pendingDailyTemplate → 下一条 ask 才落盘 daily` 的 renderer 透传部分已实现并留 `lastPersonalTemplateAt / lastDetection.personalTemplatePresent` 诊断，但真机 E2E 没有通过声学真实唤醒触发一次日常样本落盘（需要真实/合成门控命中与后续指令，留待主进程/整体 E2E 验证）。

### 10.9 2.5 的取舍与未竟

* mock 是 Preview 的「可控小世界」：hide 默认只放 4 条演示短语、门控固定 0.62、学习消息自行生成；真实 2.5.0 的 hide 默认 24 条、门控由样本相似度计算（同夹具三次为 0.78）、消息由后端生成。真实 app 永远渲染后端内容；截图/自测里的数字不是对真实引擎的宣称。
* 「退下」的隐藏由 main 的窗口层真正完成（force+淡出）；renderer 先本地切到隐藏态以即时反馈，并处理 main 的 `collapse/hidden` 幂等事件与失败回滚。尚未在真机上验证 `hideOrb(force)` 失败路径（例如窗口销毁/权限异常），预览用 mock 成功路径；回滚逻辑已写但仅靠代码审查。
* 旧 `kwsCalibrate` 后端保留兼容但没有从 UI 移除入口到不可恢复——它只是没有调用者；旧状态 `wake.rounds` 仍会在小字提醒老用户它存在过。是否彻底删除旧 IPC 由 lead/后端决定，不在 renderer 范围。
* 学习录音/说明面板在窄屏占不少纵向空间；320px 需要滚动才能看到全部 9 张场景卡，这是让文字可读的取舍。核心录音可在 320 宽度一次完成；520×700 同样需要滚动（设置正文约 2747px，全部三个分区加在一起），符合「内容多可滚动」的约定。
* 未在本轮重跑 full/autohide/memory/packaged 等整套 Electron E2E，也未打包或重启生产 Siri/DOCK；生产仍在运行，手工验收请以独立 state/userData 或发布后真实环境为准。

---

## 11. Siri 2.6 · 把「刚才听到的」留下来，把麦克风还给正在说话的人

2.5 的学习与短语动作让 Siri 更像用户自己的助手，但真实使用暴露出一条很不体面的链路：用户认真录了 8 句叫法，设置里的录音一开，KWS 的麦克风被系统判为「中断」，Siri 悄悄退回旧 ASR 并一直留在那里；随后用户说的指令只录到极短噪声，SenseVoice 的 fallback 硬解出一个 `The.`，DSH 还顺着它去查麦克风设备。2.6 的第一优先级不是再添功能，而是**让麦克风同一时刻只属于一个采集者，让「听到什么」可复盘，并让失败后能回来**。

### 11.1 事故链与设计责任

* 2.5 的 KWS `setSuppressed(true)` 只做了逻辑抑制：`_holding=true`、不再 `wakeFeed`，但 MediaStream 和 AudioContext 一直开着；legacy 同理由只设 `suppressed` 不释放。打开设置学习录音、TTS 试听或 VoiceIO 采集都会另开 `getUserMedia`。同一 Remote Audio 上出现第二路采集时，旧 track 可能被系统 ended。KWS 的 `track.onended` 没有区分「是我主动释放」与「真的意外中断」，一律 `_fail('麦克风连接中断了。')` → app 永久装 legacy。
* 之后 legacy 与 VoiceIO 继续抢麦；VoiceIO 只拿到极短/残响 PCM。STT 的 VAD 无声但非近静音时会 fallback 解码，输出 `The.`/`The。`；renderer 又完全不检查转写质量，直接提交 DSH。于是「设备/生命周期 bug」被翻译成了「用户在问 The.」。
* 因此 2.6 的修复分为三层，彼此独立有效：**资源层**（两边 suppression 都真正释放、恢复必建新流，主动关闭不报故障）、**恢复层**（意外中断后回 legacy，但临时麦克风错误按退避重建 KWS；模型错误不重试）、**内容层**（`The.` 等噪声不送 DSH，另用本机 WAV 历史留下真实证据供下一轮改进）。只修 STT 关键词或只加一个重试定时器都不够。

### 11.2 资源所有权：抑制不是「暂停喂」，而是「放手」

* KWS 与 legacy 都遵守一条简单规则：**只要 app 处于忙态（设置打开、学习录音、VoiceIO 采集、TTS 在播、等待应答…），唤醒引擎不持有麦克风；结束忙态后重新拿一个新流。**
  * KWS：`setSuppressed(true)` 立即 `_releaseCapture()`；`setSuppressed(false)` 必走 `_begin()` → 新 `wakeStart` + 新 capture。旧 capture 的 worklet/ended 回调在 `closed` 或 `capture!==this.capture` 时直接返回；`_fail` 对 `suppressed` 也防御性 return。状态在暂停时为 `paused`，不再出现「其实没有采集却声称 listening」。
  * legacy：`setSuppressed(true)` 复用既有 `_release()`（停 track 前摘 `onended`、disconnect、关 ctx、清 VAD），状态 `paused`；`setSuppressed(false)` 时仅在 enabled 且不在转写中才 `start()`；若在 `busy` 期间恢复，转写的 `finally` 会补开新流。`_fail` 也释放，避免错误态留活麦。
* **代价**是每次关闭设置/结束 TTS 后 KWS 都要重新 `wakeStart`，页面恢复监听会多几百毫秒（worker 已有模型时）到几秒（重建 personal spotter）。我们接受这个成本：2.5 的「复用旧 capture」在逻辑上省一次启动，但真实世界里省掉的是麦克风所有权边界，代价是整条指令链路。测试中设置关闭后的 `kwsResumeAfterLearningMs` 约 4.8s，与 2.5 的 3.8–4.0s 同一量级；正常听写不增延迟（TTS/采集中本来就是忙态）。
* 2.3.1 的 barge-in 保持不变：`thinking/warming/answering` 不算 `isBusyForWake`，KWS 在凝神时仍 listening，可以 bare wake 打断；只有真正占用麦克风/播放的时段才释放。`kws-bargein-e2e` 证明 thinking 中 wake 仍能取消 pending ask，而 TTS 阶段 `active=false, holding=true, feedCount` 冻结，结束后 fresh `wakeStart` 恢复。
* **主动释放不是故障**：KWS `track.onended` 只在未 suppression、capture 仍 current 且未 closed 时触发 `_fail`；legacy 释放时直接摘 `onended`，并保留 `this.ctx===ctx` 身份检查，旧回调即便被手动调用也不会打到新状态。单测用 fake track 明确验证了「释放后调用旧 handler 零 onError，新流真正 ended 仍触发一次 onError」。

### 11.3 恢复：可以回退，但不能回不来

* KWS 发生错误时仍**立即**装回 legacy：用户正在等回应，不能让他为了等模型重试而听不到。恢复是后台的，不阻塞当下唤醒。
* 只有短暂设备/系统错误才值得重试：`isTransientWakeError` 看真实消息里的麦克风、track ended、NotReadable、NotAllowed、device、音频上下文、权限、连接中断等词；一旦带模型/encoder/decoder/joiner/组件/初始化语义且没有麦克风词，就归类为永久失败。这个保守分类让「模型文件缺失」的 fallback E2E 确定地停在 legacy，而不是每几秒在 kws↔legacy 间闪烁。真实 worker 的缺 encoder 日志也因此在启动时短暂失败后稳定为 legacy（`wakeRecoveryAttempts:0, wakeRecoverable:false, result:'unavailable'`）。
* 退避 2s→5s→15s，单次 episode 最多 3 次。每次重试都必须先停 legacy：`attemptKwsRecovery()` 把 `wakeDetector=null`（旧回调失效）并 `legacy.setEnabled(false)`，再创建新 `AcousticWakeDetector`；新 detector 成功才替换 `window.__siriWake`、清 fallback reason、重设 suppression 并按 `state.wakeEnabled` 启动。若构建失败或新 KWS 的 `wakeStart` 又抛错，恢复原 legacy 并继续下一个退避。新 KWS 连续健康 8s 才把 `recoveryAttempts` 归零，这样「一恢复就坏」不会每次都拿 2s 新预算无限循环。
* 除了自动定时器，还留两个**用户意图**入口：wakeEnabled off→on（`applyWakeEnabled({userToggle:true})`）与 `closeSettings()` 后，若当前是 legacy + 可恢复错误，就立即尝试一次；即使自动预算耗尽，手动入口也重置预算再试。`__siriForceLegacyWake`（legacy E2E）永不重试。wake off 时清掉定时器，避免在用户明确关掉唤醒后后台抢麦。
* 诊断是给测试/支持看的，不暴露音频：`wakeRecoveryAttempts/lastRecoveryAt/nextRecoveryAt/result/error/recoverable`。真实 `wake-recovery-test.mjs` 用 Chromium 的 `getUserMedia` 包装器计数：基线 active 1、max 1；意外 `track.onended` 后 legacy 接上仍是 1；重试时先降到 0 再升到 1，全程 maxActive=1，最终新 KWS feeding 继续。这把「不泄漏、不同时持麦」变成了可重复的断言，而不是仅靠读代码。

### 11.4 噪声防护：保守地拦截「明显不是话」的转写

* VoiceIO 的每条指令现在都带 `source:'command'`，main 因此能在转写成功时保存历史；legacy 唤醒词的转写不带 source，避免把唤醒词本身当用户指令历史。`finishListening` 读到 `res` 后先用纯函数 `isLikelyNoiseTranscript(text,res)` 判断：
  * 明确幻觉单字集合（含 `the` 的任意大小写/标点/空白变体）不论 meta 都拦；
  * 后端明确 `silence:true` 的任何文本都拦；
  * `fallbackUsed` 且 compact ≤4 的纯拉丁短串，若不是白名单短命令就拦；
  * **中文永远不因短而被拦**，`停/退下/打开/现在几点了` 等正常短命令、正常英文句、`time/open` 等短命令都放行。
* 这是有意保守的非对称：宁可漏掉极少数极短英文语气词，也不能拦住用户的短命令，更不能把 `the` 当正常词。被拦时 `The.` 不会进 DSH，但 main 已经把它保存在本机历史里（若记录开启）——这恰好是用户想要「下次迭代有真实数据」的价值：错误被挡在对话之外，证据仍留在磁盘上。
* 反馈不做成错误弹窗：线程里一条 `.turn--note`「刚才只录到一点杂音，没听清。等轻音结束后再说一遍，好吗？」 + 短 toast「刚才只录到一点杂音，没听清。」，同时清空输入区、恢复 listening 可继续，aria-live 会读出来。`noiseGuardCount` 只做诊断。真正的根因（麦克风争用）在资源层已修；噪声防护是第二道保险，不试图用文本规则替代 VAD/设备修复。

### 11.5 语音历史：把原始声音当作用户的、可撤回的资产

* 新信息架构：设置第四个分区，独立于 TTS/短语的草稿与保存语义。**即改即存**，开关不属于「未保存修改」，不会触发离开守卫；同时不会因为切换开关去改动 TTS 或短语草稿。
* 文案先说清三件事：保存什么（成功唤醒的唤醒词开始、指令、学习/反例原始录音 WAV；转写/回答/时间）、存哪（本机，明确路径）、不做什么（不上传、不进仓库；待机不录）。不把「本机」说成「无痕」：2.5 的「不保存原声」在学习功能上不再成立，所以学习封面、保存面板、autoCollect hint 都同步改为「特征用于比对；若开语音历史，原声另存本机，可在下方切换/清空」。**隐私说明不能比行为落后**。
* 统计行用用户语言 `已保存 3 次语音交互 · 2 条学习录音 · 1.80 MB`，不是 `entries` 这种后端字段；0 时明确 `0 MB`。`dir` 可能很长（含用户目录/中文/自定义 state），所以界面在 `title` 里保留完整路径，行内由 CSS 单行省略；320 也不撑开面板。路径是辅助信息，打开按钮才是主要动作。
* 开关、打开文件夹、清空都是**原语操作**，不做整页重载。忙碌时对应控件禁用并给出进行中文案（`保存` 无文字但开关禁用；打开显示「正在打开…」；清空确认显示「正在清空…」），失败回滚到操作前的可见值，保留草稿，在就近位置显示后端中文原文 + toast，焦点回到触发控件；成功给出结果反馈（清空时特别说明保存开关和声学特征未动、朗读/短语未动）。清空用二段 inline confirm，不调用浏览器 `confirm`，不把清空动作藏进菜单。
* 「清空历史」在计数 0 时禁用；它与「清空已学的声音」完全独立：前者删 WAV/转写历史，后者删个人声学特征并重置 personal。用户可能想保留学过的声音只删录音，或反过来，设计上不允许一个按钮顺手做两件事。
* 旧后端安全降级：`voiceHistory` 缺失 → 显示说明卡而非报错/空白开关/禁用整页；其余三个分区照常。新后端恢复后重新打开即出现真实控件。所有 fields 经 normalize（兼容缺省、负数、超大值），不会因未知字段抛异常。

### 11.6 不一致的样本：少一点「你学不会」，多一点可行动的下一步

* 真实事故里 8 个样本 intraMin 0.512/median 0.534，旧门限夹到 .56，理论上会拒绝用户自己；后端改为足够样本但 intraMin 低于 .60 时**不激活**并返回 `quality:'inconsistent'`，保留样本。这不是失败丢弃：这些样本对后端以后调参仍有价值，用户也不需要重新学习所有内容。
* UI 不显示错误红、不指责用户；用低饱和琥珀提示卡（圆角与学习卡一致，标题 10.8px、正文 10.1px、备注 9.1px；底边不抢占情绪）。标题说「样本差异有点大，暂时没启用个人门控」，主文案直接说明「现在仍用通用唤醒（阈值 0.15）」，并给具体动作：清空 → 按情景卡重录 → 每次只叫一声 Siri → 尽量同一安静环境；同时允许「暂时继续用通用唤醒」。备注明确「8 句和 8 种情况都保留着，没有丢」，并说明不会被用来自动拦截呼唤，减少「为什么没学会/是不是白录了」的疑惑。
* 计数与状态必须自洽：标题不再是「正在按你的叫法守听」；状态胶囊/门控指标是「仍用通用唤醒」；`#wake-gate` 写「个人门控未开启」；原先会在样本/覆盖达到 100% 的两条进度条隐藏——否则会出现「进度满了却说没启用」的矛盾。指标仍保留 `已学叫法 8 句`、`覆盖情况 8 / 9`、`个人门控 仍用通用唤醒`，已学标签也保留。`清空已学的声音` 仍可用（这正是建议动作），二段确认里数量正确。
* `insufficient` 与 `active` 的 2.5 呈现不变：未够数量继续学习进度、激活 `active` 才显示「正在按你的叫法守听」与相似度门限。`quality` 只由后端可信字段/计数推导，mock 的 `.512` 等仅演示。320px 下提示卡在面板内换行，字号约 10.1px，整页可滚动阅读；520 下也需滚动一点才能看到首屏卡后的完整提示，这是信息密度与安静版式的取舍。

### 11.7 测试夹具、可验证性与 2.6 验收

* 预览 `settings-test.mjs` 从 51 项扩到 **68/68**：新增真实 mock 录音 UI 的 The. 拦截（`source:'command'`、不产生 user turn、note/toast/输入清空）、正常短命令「停」不被拦、语音历史的默认值/假计数/长 dir/开关保存与失败回滚/打开失败与成功/清空确认取消失败成功/旧后端缺字段/恢复、inconsistent 在 3 句与 8 句的状态和清空可用、320px 真实测量无横向溢出。模拟麦克风路径稳定（当前测试 window mocking 由 `navigator.mediaDevices` 自然拒绝回退 sim；没有真实设备依赖）。新增 `wake-lifecycle-test.mjs`（8/8）与真实 Electron `wake-recovery-test.mjs`（10/10）；真实 `settings.mjs`、`wake.mjs` 三模式、`voice-history.mjs`、`kws-state-e2e`、`kws-bargein-e2e`、`active-listen-e2e` normal/soft 均按各自入口复跑（详见 API §9.10）。
* 2.6 公开了一个现实：**Chromium fake-audio 的每个新 getUserMedia 都从文件头开始**。2.5 因为旧 capture 一直开着，VoiceIO 的第二条流像是“接着后面读到指令”；2.6 正确释放后，新流会重新听到 Siri.，原有命令优先失败。这不是生产回归，而是旧夹具暗含了错误的所有权假设。我们没有修改旧 wake-first 夹具（它仍服务 VAD/KWS 单测），另外生成 `active-listen-cmd-first-*.wav`：先指令后 Siri.；KWS/legacy 在文件末检测唤醒，VoiceIO 的新流从文件头先听到「现在几点了？」。`wake.mjs` 与 `active-listen-e2e` 更新了唤醒延迟上限和预期 Siri 结束点（6738/10738ms）。这样 E2E 既验证了真实释放→新流，又验证了指令/时间回答，不靠恢复旧行为偷渡通过。
* 仍需保留在边界里的：未用真人/真实拔插 USB 麦克风；用真实 `track.onended` 调用模拟设备中断，并以 fake getUserMedia 计数验证单路。自动 KWS 恢复已真机验证；off→on 与关闭设置的手动恢复共用同一 `attemptKwsRecovery` 核心，但未各自单独计时。`packaged-kws` 是打包旧构建的验证，不在本轮重打包范围；在线 Edge TTS 未纳入本轮硬断言；未跑 full/autohide/memory 整套；生产 Siri/DOCK 未重启、未打包。真实语音历史主进程契约已由 lead 的 `voice-history.mjs`（12/12）验证并包含 renderer 看不到 wakeAudio 的断言；设置页的每个历史按钮交互主要在 68 项预览中验证，真机设置流程只验证初始按键/统计字段与与其它分区的共存（lead 要做最终真机验收）。
