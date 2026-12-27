# 眠声 · MianSheng

> 本地优先的睡眠声音日记：手机听鼾声、异响与环境，手表看睡眠分期；报告生成后，把状态图和总结发到微信。
> 默认不保存整夜音频；声音模型在本机训练、在本机推理，不是医疗设备。

![眠声首页](shots/new-home.png)

---

## 1. 版本 1.3.0（2026-12-26）

这轮把睡眠窗口自动守夜从“页面里的定时器”改成真正独立的本机后台任务：

1. **后台自动守夜**：Windows 登录自启守护进程 `DSH-MianSheng-BackgroundWatch`。到「通常上床」自动启动独立无头 Chrome 加载眠声并收音，到「通常起床」自动结束、分析并导出报告。**不需要眠声页面保持打开或在前台，也不依赖页面麦克风授权；关页、切后台、锁屏都不影响，到点自动结束。** 30 分钟宽限只用于守护进程/电脑晚起后的补启。
2. **报告自动送达并合并手表**：后台守夜报告与可选片段经本机服务 `logs/background/reports/` 排队，同时归档到 `logs/background/archive/`；眠声页面下次打开（或已开着时每 15 秒）自动导入浏览器 IndexedDB，出现在历史和报告页。**后台结束时不单独发微信**：早间任务等 Mi Fitness 手表睡眠同步后，把声音报告与手表分期/环境融合成一份完整报告，只推送一次（2026-12-27 调整）。
3. **一套作息、无页面依赖**：后台设置是本机权威来源，新设备/新浏览器打开先采用它，避免默认时间反向覆盖；页面设置改动即时同步。手动在页面开始守夜会登记前台 lease，后台自动避让，不重复开录。
4. **界面去掉旧限制**：首页与设置不再要求“保持此页打开、在前台、已授权、起床手动结束”；提示改为“到 01:00 自动开始，到 08:30 自动结束并生成报告”。
5. **1.2.1 已有功能保留**：极简界面、个人声音小模型、可信度四因子、手表融合、极简报告/历史/设置，以及手表+环境早间微信报告。

> 当前这台 Windows 已安装并运行后台守夜守护进程，作息从用户浏览器读到并设为 **01:00 上床、08:30 起床、自动开始开启**。详见 4.1。

---

## 2. 当前能做什么、不能做什么

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| 极简主页 / 报告 / 历史 / 设置 | 已实现并截屏验证 | 桌面 1440、手机 390 均无横向溢出 |
| 打鼾 / 人声 / 体动 / 环境声逐秒分类 | 规则基线可用；个人模型可选 | 规则是合成信号上验证的启发式；个人模型需要自己标样本 |
| 是否打鼾、是否频繁异响、发生在哪些时段 | 已实现 | 详见第 5 节口径 |
| 整夜状态 SVG 图 + 报告页可信度四因子 | 已实现 | 图表来自真实录制的 epoch/事件；示例会明确标“示例” |
| 报告 PNG + 摘要发微信 | 链路与接口已实现，真发送被上下文挡住 | 不是代码没写；是微信桥需要近期用户消息刷新 |
| 手表睡眠分期、心率、血氧融合 | 已接入真实 Mi Fitness 云记录 | 厂商消费级估计，不是 PSG |
| 米家温湿度计、人在传感器光照 | 已接入真实米家云只读 | 2026-12-24 00:23 复查正常 |
| 睡眠窗口到点自动守夜 | 1.3.0 已实现，默认开启 | 登录自启的后台守护进程到上床时间自动开始、到起床时间自动结束并导出报告；不依赖页面打开/前台/锁屏 |
| 手表入睡自动开录 | 已实现轮询条件，默认关闭 | 浏览器前台限制 + 云端通常晨间同步；实际触发尚未在真实睡夜里验证 |
| 小米智能音箱 Pro 的麦克风 | **不能接入** | 公开 MIoT 规格只有麦克风静音（布尔），没有原始音频流/声级/录音接口 |
| 原生后台整夜录音 | Windows 已实现；Android/iOS 未做 | Windows 用独立无头 Chrome + 守护进程；手机页面手动守夜仍受浏览器锁屏/切后台限制 |
| 睡眠呼吸暂停筛查 / 脑电分期 | 不做 | 无 PSG 标签与临床验证；鼾声 ≠ 呼吸暂停 |

---

## 3. 快速开始

```powershell
cd D:\zjc20\Documents\deepseek\sleep-app
.\start-sleep.cmd
# 或只起服务：npm start
# 本机地址：http://127.0.0.1:8778/
  npm test                    # 当前 54 项，约 2 秒
node tools/check-integrations.mjs   # 会真实读取米家和手表云（可能刷新 token）
```

- 本机服务只绑定 `127.0.0.1:8778`，依赖 Node 18+，前端零构建、零 npm 依赖。
- 本机服务还提供 `/api/health`、`/api/integrations`、`/api/mijia/environment`、`/api/watch/sleep`、`/api/watch/latest`、`/api/wechat/status`、`POST /api/wechat/report`，以及后台守夜的 `/api/background/status`、`/settings`、`/reports`、`/report`、`/ack`、`/lease`。
- 2026-12-24 00:30 左右由独立后台 Node 进程启动并监听 `127.0.0.1:8778`；`logs/sleep-server.log` 为日志。
- 本机集成路径复用相邻目录：`..\deskclock\gateway` 的 xgg-cli、`..\deskclock\venv` 的 `mi-fitness`、`..\deskclock\runtime\watch-token.json`；微信桥默认 `%USERPROFILE%\deepseek-harness\wechat-bridge`。可用 `integration.json`（示例见 `integration.example.json`）或环境变量覆盖。

### 手机录音与 HTTPS

浏览器只在 HTTPS 或 localhost 下提供麦克风。**截至 2026-12-24 00:23，眠声的 HTTPS 入口（8779/443）并未运行；当前 443 由 DSH Web GUI 使用。** 手机使用时，请给眠声单独安排空闲 HTTPS 入口，例如在空闲端口起反向代理并让手机访问对应地址；不要占用 DSH 正在用的 443。

- `tools/https-proxy.mjs` 仍保留为 Tailscale 证书反向代理脚本，默认目标 `127.0.0.1:8779`，需用参数指向实际服务端口并确认端口空闲。
- 局域网自签名脚本在 `tools/start-lan-https.ps1`，只作为临时录音入口。
- 手机通过 HTTPS 使用时，微信推送请求来自同源页面，然后走本机眠声服务调用微信桥；手机端拿不到 bot token。

---

## 4. 一晚怎么用

### 自动守夜（默认）

1. 在**这台 Windows 电脑**上设好「通常上床 / 通常起床」，打开「到睡眠窗口自动开始」。当前为 01:00 / 08:30。
2. 电脑保持开机并已登录该 Windows 用户、眠声本机服务运行即可；不需要打开眠声页面，也不需要让手机留在守夜页。
3. 01:00 到点，后台自动用电脑默认麦克风开始守夜；08:30 自动结束、分析并导出报告；随后早间任务等手表睡眠同步，把声音报告和手表数据合并成一份完整报告发微信。
4. 早上打开眠声网页（电脑或手机均可），报告会自动进入该浏览器的历史和报告页；片段也会一起导入。

### 手动守夜（页面方式，仍保留）

1. 手机/电脑打开眠声点「开始今晚」→ 允许麦克风 →「开始守夜」。
2. 可点「熄灯」；守夜页右上角全屏（电脑也可按 F）。手机手动守夜时仍建议插电、屏幕常亮。
3. 早上点「结束」，选一个晨起体感，生成报告。
4. 报告页点「发到微信」；如设置里开着自动发，真实报告生成后会自动尝试发送。手动开始会通知后台避让，不会在 01:00 重复开录。

**没有手表/米家也能用**：自动退回纯声音估算与手动环境值；没有手表时不展示深睡/浅睡/REM。

### 4.1 睡眠窗口后台自动守夜（1.3.0，默认开启）

设置 → 作息 → 「到睡眠窗口自动开始」。打开后由 Windows 计划任务 `DSH-MianSheng-BackgroundWatch` 的守护进程负责：

- **到点自动开始**：在「通常上床」时刻自动启动；最多晚 30 分钟仍补启（供电脑刚唤醒/服务刚恢复时使用），超过窗口等下一晚。例如设 23:00，23:00–23:30 内开始，23:30 之后不补录。同一个“日期 + 目标上床时间”只自动开始一次。
- **起床自动结束**：从开始后一直录到「通常起床」时刻，到点自动停止、flush 特征、分析、生成声音报告并归档回传（不单独发微信）；早间任务会等手表睡眠同步后再合并成一份完整报告统一发送。不再需要在守夜页手动点「结束」。
- **不依赖页面**：守护进程通过 `LaunchHidden` 在已登录的 Windows 用户会话内常驻，后台实际录音者是独立 profile 的无头 Chrome（`?worker=1`），使用电脑默认麦克风和自己预授权的权限。因此眠声页面可以关闭、切到后台、电脑锁屏；不会使用手机麦克风，也不需要手机页面保持打开。登录自启 + 每 5 分钟看门狗保持守护进程常驻。
- **报告自动汇入**：后台结束前把报告和可选片段通过本机 `POST /api/background/report` 写入 `logs/background/reports/`，同时归档到 `logs/background/archive/`（前台 ack 后归档仍保留，供早间合并使用）。当前页面每 15 秒检查一次，有新报告就保存进浏览器 IndexedDB 并确认；未开页面时留到下次打开自动导入。若页面先导入了仅声音版，早间任务合并后把新版放回队列，页面会自动用含手表分期的完整版覆盖。
- **前台手动避让**：页面手动开始守夜会向 `/api/background/lease` 发 30 秒心跳（5 分钟过期）；后台此时不自动开始。若两边恰好重叠，后台会先结束并导出部分报告，让前台手动这段继续；不会整晚双录。
- **设置同步**：`logs/background/settings.json`（不入库）是后台作息的权威来源。页面启动先采用它，页面内修改作息/片段/环境/微信自动推送等设置后立即回写；新设备或新浏览器打开不会用本地默认时间覆盖。后台每次开始时重新读取，保证使用最新设置。个人声音模型和样本仍只在原浏览器内，后台默认使用规则基线。
- **微信发送**：后台不再单独推送；由早间任务在手表记录同步后合并声音 + 手表 + 环境，调用 `/api/wechat/report` 只发一份完整报告（`tools/render-report.mjs` 用临时页面 + headless Chrome 画图，确保与页面报告一致）。早间任务失败不影响报告留待页面导入。

安装、查看和手动控制：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-background-watch-task.ps1 -Bedtime 01:00 -Wake 08:30 -Start
powershell -ExecutionPolicy Bypass -File tools\install-background-watch-task.ps1 -Status
powershell -ExecutionPolicy Bypass -File tools\install-background-watch-task.ps1 -Stop
powershell -ExecutionPolicy Bypass -File tools\install-background-watch-task.ps1 -Uninstall
node tools\background-config.mjs                       # 看后台持久设置
node tools\background-config.mjs --bedtime 01:00 --wake 08:30 --enabled on
node tools\background-watch.mjs --once --dry-run       # 只打印当前是否该开录，不写状态
```

- 运行态：`logs/background/status.json`（守护进程每 ≤5 秒更新，超过 2 分钟未更新前台显示离线）、`logs/background/watch.log`、`logs/background/reports/`（待导入）、`logs/background/chrome-profile/`（后台专用浏览器与 IndexedDB，均不入库）。
- 守护进程退出时不会主动掐断正在录的后台 Chrome；Windows 计划任务看门狗或下次启动会重新附着/收尾。Chrome 中途崩溃时，后台页面启动先把已保存的 active 快照整理成部分报告并导出，再继续录剩余夜晚。
- 依赖：Windows 当前用户登录会话、Node 18+（实测 24.22）、本机安装 Chrome/Edge、可用默认麦克风、眠声本机服务。电脑睡眠/休眠期间无法录音；这不等同于 Android/iOS 的原生前台服务。
- **实测（2026-12-26）**：隔离测试服务 8791 + `--fake-mic`（虚拟麦克风）设 22:58–23:00；守护进程在 22:58:45 自动开始（`startedBy='schedule'`，`backgroundWatch.key='2026-12-26|22:58'`），23:00:00 自动结束，导出 75 秒/3 epochs 的报告并自动推送；`pendingReports` 为 1。随后用全新临时浏览器打开测试页，自动导入该报告与模拟片段 WAV；生产服务用同样方式核对首页/设置已显示 01:00–08:30 且旧限制文案消失。全部 50 项单测通过。

### 4.2 手表入睡自动记录（默认关闭）

这条是**手表**触发的可选路径，不代表睡眠窗口定时器：

设置 → 数据源 → 「手表入睡后自动记录」。打开后：

- 只在页面处于前台、`useWatchSleep` 与 `autoRecordWithWatch` 都开、浏览器安全上下文可用时检查；约每 90 秒读一次本机手表桥。
- 只有 `findOngoingWatchSleep` 命中才触发：记录已经开始（≤20 分钟）、`wakeUp` 在未来、时长 ≥10 分钟，且此前没处理过同一个 `watchRecordKey`（避免停止后立刻被同一条记录再次拉起）。
- 不满足则不发生任何录音；失败的触发会把该记录记入 handled，避免每分钟重复弹错。
- **必须理解**：Mi Fitness 的记录由手表/手机上传，常见是早上同步；如果云端没有进行中的记录，这个功能不会自动开录。要稳定做到“检测到入睡立即开录”，需要手表或手机提供实时睡眠状态（原生 App/前台服务/厂商实时接口），不是当前只读云桥能解决的。
- 小米音箱（`xiaomi.wifispeaker.oh2p`）没有可读的原始音频流；前台手动守夜用当前页面 `getUserMedia` 的麦克风，后台自动守夜用无头 Chrome 读取电脑默认麦克风，两者都不是音箱。

---

## 5. 算法、口径与可信度

### 5.1 从声音到逐秒特征

```
麦克风 → AudioWorklet（10 Hz）
  ├─ RMS / 峰值 / 削波
  ├─ 40–300 Hz、300–2 kHz、2–7 kHz 双 biquad 带通 RMS
  ├─ 过零率
  └─ 可选 8 kHz PCM 片段（仅保留事件附近，默认关闭）
        ↓
OnlineFeatures（秒级）
  ├─ dbfs、low/mid/high 占比、zcr、clipped
  ├─ 秒内音量波动 dbStd、低频包络起伏 lowModDb
  ├─ SignalClassifier：规则 + 可选个人模型（softmax，见 6 节）
  ├─ BreathEstimator：安静片段 1 Hz 响度包络自相关（只叫“呼吸包络”）
  └─ EventTracker → EpochAggregator（30 秒）
        ↓
analyzeNight → 入睡/夜醒/构成/时段/干扰 → fuseWatch → sleepScore → applyConfidence
```

- **dB(A) 是估算**：默认 `dbfs + 95`，既没有 A 计权，也没有麦克风灵敏度/距离校准。只能看自己的趋势，不能当声级计读数，不能拿来对照职业/环境限值。UI 的“估算声压”与建议里已限定措辞；有参考声级计才可在设置里调偏移（70–120 dB）。
- **呼吸包络不是呼吸频率**：取安静片段响度包络的自相关周期；已经修复“非活跃秒仍参与自相关”的问题，但仍会被周期性风扇/音乐/鼾声干扰。报告写作“呼吸包络/响度周期”，不用于呼吸暂停判断。
- **鼾声是疑似声学事件**：规则用高出本底、低频占比、过零率、3 秒稳态与约 6–30 次/分的包络周期；稳态空调不算鼾声。模型启用后可在高概率时改写标签；两者都不是临床确认。
- **体动**由响亮宽带声代理，不是加速度计；安静地醒着可能被当作睡着，所以纯声音的入睡耗时和睡眠效率只是估算。有手表融合时睡眠时长/效率/夜醒以手表为准。

### 5.2 打鼾、异响与时段（应用口径，不是研究阈值）

- 只统计**入睡后到最终醒来前**（有手表融合时改为手表睡眠窗）。
- **打鼾**：type=snore 的秒数累计；≥1 分钟才算“有”。占比 = 窗口内 snore 秒数 ÷ 睡眠秒数（手表融合时分子只在手表窗口内取，避免把睡前/醒后鼾声算进去）。
- **异响**：type=noise（环境声）或 type=voice（人声）的事件；体动和本人鼾声不算。人声事件最短 1 秒、环境声最短 4 秒。
- **频繁异响**：整晚异响 ≥3 次，或累计 ≥10 分钟。两者任一满足即为“频繁”，否则为“偶有/无”。
- **时段**：报告/图片把相邻事件按间隔合并展示；打鼾间隔 ≤60 秒、异响间隔 ≤180 秒。它只用于回看，不改变事件本身的时长/次数。

### 5.3 睡眠参考分（100）

| 块 | 权重 | 规则（简化） |
| --- | --- | --- |
| 时长 | 30 | 约 7.5 小时满分；<6 小时明显扣分；>9 小时轻微扣分 |
| 效率 | 25 | 睡眠 ÷ 卧床，90%+ 满分，60% 以下 0 |
| 连续性 | 20 | WASO >20 分钟起扣；持续清醒 ≥5 分钟的夜醒 >1 起扣 |
| 打鼾 | 15 | 疑似鼾声占比 ≤5% 满分，≥40% 为 0；最长一段 >10 分钟再扣 2 |
| 环境 | 10 | 可用环境项的加权分 ×10%；**完全缺测按 0 并标 null，不白送 6 分** |

- 录音不足 30 分钟 →「记录太短」；≥30 分钟但未检测到睡眠（TST=0）→「未检测到睡眠」，不给分。
- 分数是自定义产品参考，不是医学量表；只用于和自己比较。

### 5.4 可信度：四项证据质量分，不是患病概率

`quality.confidenceDetails` 保存完整因子；每项都可在报告 `!` →「可信度怎么算」里复算：

| 因子 | 权重 | 计算 |
| --- | --- | --- |
| 数据完整度 | 30 | `30 × (0.65 × 覆盖率 + 0.35 × min(时长/5h, 1))` |
| 信号质量 | 15 | 满分起扣：削波 −50%、几乎无声 −65%、环境过吵 −25% |
| 声音识别证据 | 25 | 纯规则固定按 `0.55` 计；启用个人模型时，对模型实际改写的秒用样本外 macro-F1，其余秒仍按 `0.55` 混合 |
| 时序依据 | 30 | 整晚手表：按手表覆盖这次录音的比例；只重合段：按重合录音覆盖率 ×0.65；纯声音：最多 `0.40 × 覆盖率`，因为安静清醒可能误判 |

- 等级：≥80 高，≥60 中，否则低；没有检测到睡眠时时序分压到 ≤0.15，整体一定偏低。
- 权重与基线常数是产品定义，没有临床校准；分数不改变睡眠参考分。它不是准确率、不是置信区间、更不是疾病概率。
- 手表融合后 `fusion.mode='watch'` 需要**录音覆盖手表 ≥80% 且手表覆盖录音 ≥80%**；否则走 overlap，只用重合段并保留 `watchTstMin` 供审计。`fusion.sessionCovered` 是手表覆盖录音的比例，`fusion.watchCovered` 是录音覆盖手表的比例。

---

## 6. 个人声音模型（本地小分类器）

### 6.1 它是什么

零依赖的多项逻辑回归（softmax）：8 个逐秒特征 → 5 个类别。

- 类别：`quiet`（安静/平稳呼吸）、`snore`、`voice`（说话/咳嗽/梦话）、`movement`（体动/被褥）、`noise`（环境声）。
- 特征：`dbfs, lowRatio, midRatio, highRatio, zcr, dbStd, lowModDb, clipped`。`dbfs` 是绝对值，受设备/距离影响；换设备或距离明显变化应重新采样本。
- 模型权重是普通 JSON，存在浏览器 IndexedDB 的 `model` store；样本存在 `samples` store，只存逐秒特征，不存录音。
- 训练/推理在浏览器里完成，无第三方请求；训练使用全批量 Adam + L2。

### 6.2 怎么用

设置 →「个人声音模型」→「开始训练」：

1. 五类各录至少 **3 段**，每段 4 秒；理想是每类 ≥6 段、覆盖多晚/多种距离。录音时按提示发出对应声音（安静呼吸、实际打鼾/回放鼾声、说话咳嗽、翻身摩擦被子、空调/车声等）。
2. 点「训练并保存」。按**整段样本**做分层 K 折（K=min(3, 每类最少样本数)）留出；同一段切出的秒不会跨训练/验证；最终模型再用全部样本拟合。
3. 界面显示样本外 macro-F1、准确率、折数、样本数与每类计数，并明确提示“只描述这几段样本，不代表陌生夜晚或临床准确性”。
4. 只有 `cvMacroF1 ≥ 0.5 且 cvAccuracy ≥ 0.6` 才 `usable=true`；运行时还要 `softmax top ≥ 0.62` 且与规则标签不同才改写该秒标签；否则保留规则结果并记录模型意见。
5. 可以关闭「使用个人模型参与识别」回到纯规则；「清空样本」会同时删模型与样本。

### 6.3 能说什么、不能说什么

- 能说：在当前少量**已标注样本**上，模型是否能把五类分开；样本外分数是否达到启用门槛。
- 不能说：在陌生夜晚、不同设备、伴侣/宠物混入时达到同样准确率。softmax 概率未经外部校准；8 个标量特征与逐秒独立决策只是第一版基线。
- 上线前应有的下一步：按夜/设备分组 CV、更多独立样本、事件级 precision/recall、概率校准（ECE/Brier）与拒答、时序平滑；达到门槛后再考虑 log-mel 或小型 CNN/ONNX。当前没有预训练权重，也没有用合成数据假装真实性能。
- 本机真实可用性验证：在 Headless Chrome 临时 profile 中用合成特征跑通“保存样本 → 训练 → 阈值拒绝/启用 → 推理改写/保留”全流程；另用假麦克风真实录制 4 秒保存样本成功。临时 profile 不影响用户真实浏览器数据。

---

## 7. 米家、手表与数据源

- **米家温湿度计 3**、**人在传感器 Pro** 走相邻 deskclock 的 xgg-cli 云端只读；温湿度、光照、有人无人。读数有缓存和延迟，传感器不在卧室时只代表所在房间。
- **Mi Fitness 手表**：`tools/watch_bridge.py` 调自身睡眠端点 `get_fitness_data_by_time`（`key=sleep`，只读）；`items.state` 2=深睡、3=浅睡、4=REM、5=清醒。token 只在本机文件，不进浏览器。
- 最近真实读取（2026-12-24 00:19–00:23）：卧室温湿度 9.9°C/59%，人在传感器 3 lux，最近手表记录 2026-12-23 02:27–08:45、376 分钟、深 66/浅 205/REM 105/清醒 2。说明“真实接入”不是页面模拟；但只代表当时读数。
- **自动记录边界**见 4.1（睡眠窗口）与 4.2（手表）；**音箱麦克风**见 2 节表与帮助弹窗。
- 手表同步/授权：`cd ..\deskclock; .\venv\Scripts\python.exe tools\watch_login.py` 扫码；更多排障看 `..\deskclock` 原有文档，帮助弹窗里不再直接显示本机命令路径。

---

## 8. 微信报告：PNG + 总结

### 8.1 怎么触发

- 报告页「发到微信」按钮：对真实报告和示例报告都可手动触发；示例的图片与摘要都会标「示例 · 非真实记录」。
- 设置里 `autoPushWechat` 默认开：仅对真实报告在生成后自动推一次；示例不自动推。没有微信桥配置时会弹出明确错误，不反复重试。
- 发送时按钮显示「发送中…」，成功/失败都 toast。
- **每天早间定时报告**（2026-12-26 新增、2026-12-27 改为合并版，见 8.4）：等待当天手表睡眠同步，把后台/前台的声音报告与手表/环境融合成一份完整报告，每天只推一次；没有声音报告时才退化为手表睡眠简报。

### 8.2 数据怎么流动

1. 浏览器用 Canvas 生成 PNG（1080×2204 或 1080×2104，含分贝时间分布，≤5 MB），并生成总结（≤480 字）。`src/report-image.js` 是绘制逻辑，`src/report-summary.js` 是文案。
2. `POST /api/wechat/report` 到本机眠声服务；必须同源（Origin 匹配 Host，无 Origin 的本地调用须带 token）并带 `X-Miansheng-Push` 会话令牌（服务启动时随机生成，从 `/api/wechat/status` 获取；防盲 CSRF，不是强用户认证——服务只监听本机）。只接受 `application/json`，请求体上限约 7 MB，PNG 签名/IHDR/尺寸/大小、摘要长度都校验。
3. 服务把图写到 `logs/wechat-outbox/sleep-<安全sessionId>-<时间>.png`，用 `execFile` 调用固定脚本 `wechat-bridge/send-media.mjs <固定文件> --caption <摘要>`；不接受任何用户提供的路径、收件人或命令。每小时最多 12 次。
4. 微信桥把摘要作为独立文本、PNG 作为媒体发给状态文件里已配对的用户；bot token/收件人不进浏览器。
5. 失败时服务返回净化后的原因；若微信返回 `context_token` 不新鲜，会提示“微信主动推送上下文已过期；请先在微信里给桥接发一条消息（例如 /status），再回来重试”。

### 8.3 真实验证到哪一步

- 已实际生成示例 PNG（`shots/wechat-report-demo.png`），图片标注示例，画出了手表分期、声音状态、分贝时间分布、打鼾/异响时段与可信度四因子。
- 已实际调用本地接口与本机微信桥；**发送被 iLink 拒绝**：`ret=-2 prepare failed`，原因是最近没有用户消息刷新 `context_token`。代码正确返回了可操作提示，没有假装“已发送”。`/api/wechat/status` 显示桥已配置、最近一次失败。
- 解决：在微信里给桥接发 `/status` 或任意消息，再回到报告页重发即可；如果仍失败，检查微信桥进程和配对状态。无需改代码或重启眠声服务。
- 微信发送后的副本在 `logs/wechat-outbox/`，已 gitignore。

### 8.4 每日早间微信报告（定时任务；2026-12-27 改为合并完整报告）

之前的问题：后台守夜在起床时间（08:30）结束时手表记录通常还没同步，于是先推一份“仅声音”完整报告；11:31 手表同步后早间任务又单独推一份手表简报/摘要，用户会先后收到两份拆开的报告。2026-12-27 起改为**等手表睡眠同步后合并成一份完整报告，只发一次**：

- **计划任务**：`DSH-MianSheng-MorningReport`，每天 **09:00** 由 `LaunchHidden.exe` 隐藏启动 `node tools/morning-report.mjs`（登录用户会话内运行，不需要管理员）。注册/修改/查看：

  ```powershell
  powershell -ExecutionPolicy Bypass -File tools\install-morning-report-task.ps1 -At 09:00
  powershell -ExecutionPolicy Bypass -File tools\install-morning-report-task.ps1 -Status
  powershell -ExecutionPolicy Bypass -File tools\install-morning-report-task.ps1 -Start
  powershell -ExecutionPolicy Bypass -File tools\install-morning-report-task.ps1 -Uninstall
  ```

- **声音报告归档**：后台守夜结束时把报告和片段通过 `POST /api/background/report` 入队并**同时归档**到 `logs/background/archive/<id>.json`；前台手动生成/恢复的报告也会 `POST /api/morning/report` 归档（`/api/wechat/report` 发送成功后回写 `wechatSentAt`）。前台页面导入并 ack 只删待导入队列，不删归档。
- **等待手表并合并**：早间任务调 `WatchBridge`（Mi Fitness 云）取最近 3 天记录，只选“起床时间在今天（本地日）、时长 ≥60 分钟”的主睡眠；当天记录未同步时在 `waitMinutes`（默认 180 分钟）内每 `pollSeconds`（默认 120 秒）重试。拿到手表记录且今天的归档声音报告存在时，用 `src/morning-merge.js` 的 `mergeNightReport` 重新 `fuseWatch`（只覆盖与录音重合的手表段；短录音不会吞掉整晚），重算 `sleepScore` / `buildAdvice` / `compareWithSubjective` / `applyConfidence`，清掉“手表未同步”提示，再由 `tools/render-report.mjs` 用临时页面 + headless Chrome 调用 `src/report-image.js` 画出 1080×2204/2104 完整报告 PNG，摘要用 `buildWechatSummary`，经本机微信桥**只发一次**。
- **回退规则**：① 当天完全没有声音报告（后台守夜关闭/失败）→ 发 1080×1400 手表睡眠简报（读米家环境），明确标注“无声音记录 / 不含打鼾、异响与声压分析”；② 有声音报告但到截止时间手表仍未同步 → 发该声音报告（不伪造手表融合）；③ 今天的完整报告已由前台手动发过（归档带今天 `wechatSentAt`）→ 早间任务不重复发；④ 手表已同步但暂时没有声音报告时再等 2 分钟确认，避免和后台报告入队竞争。
- **不再拆开发**：后台 worker 不再在结束时自动推微信；前台手动结束且自动推送开启时，若还没有手表融合并且当前在中午 12 点前，也会先归档、提示“等手表同步后由早间任务合并发送”，不单独推一份仅声音版。合并成功后把新版放回 `/api/background/reports` 队列（保留 clips），页面会覆盖已有的仅声音版报告。
- **去重与失败**：`logs/morning-report-state.json` 记录 `lastSentDay`/`lastMode`（`merged` / `sound-only` / `watch-only` / `foreground`），每天只发一次；`logs/morning-report.log` 记运行日志；PNG 在 `logs/morning-report-<日期>.png` 与 `logs/wechat-outbox/`。如果 iLink 返回 `context_token` 不新鲜，把文字摘要写入 `wechat-bridge/.state/outbox/`，等你下一条微信消息时由桥接补发（iLink 只允许近期有用户入站消息时主动推送）。
- **配置**：可选 `integration.json` 的 `morningReport`：`{ enabled, time, waitMinutes, pollSeconds, minDurationMin }`；`time` 只给安装脚本参考，实际触发时间由计划任务决定，改时间用 `-At "HH:mm"` 重新注册。环境变量 `MIANSHENG_MORNING_WAIT_MINUTES` / `MIANSHENG_MORNING_POLL_SECONDS` 可临时覆盖。`tools/render-report.mjs` 要求眠声本机服务（默认 `http://127.0.0.1:8778`，可用 `MIANSHENG_SLEEP_URL` 覆盖）在运行。
- **手动验证**：

  ```powershell
  node tools\morning-report.mjs --dry-run --no-wait   # 生成 logs/morning-report-preview.png（合并或简报）与摘要，不发送
  node tools\morning-report.mjs --force --no-wait     # 忽略今天已发过去重，立即发一次
  node tools\morning-report.mjs --wait-minutes 30     # 只等 30 分钟手表同步
  ```

- **实测（2026-12-27）**：昨晚后台守夜 01:00–08:30 生成声音报告（`night_my4o0fof_wqwbpq`），11:31 手表主睡眠 02:36–10:42 同步；早间任务合并成功（`fuseWatch` overlap，重合 354 分钟，手表睡眠 354 分钟，声音事件/打鼾/异响/声压都在），生成 1080×2204 PNG（294,569 字节）并只发送这一份合并报告，状态 `lastMode=merged`。2026-12-26 的手表简报回退路径此前也已实测成功；`npm test` 54 项通过（新增合并/归档 4 项）。

---

## 9. 隐私与安全

- 无账号、无第三方后端、无分析 SDK；报告、设置、样本特征、可选短音频在浏览器 IndexedDB。后台守夜的报告/片段在本机 `logs/background/reports/` 暂存，前台确认导入后删除；后台设置、守护状态和专用 Chrome profile 都在本机 `logs/background/`，均不入库、不发往第三方。
- 默认不保存整夜音频；`keepClips` 打开时仅在事件前后保存最多 8 段 8 kHz WAV，可在设置清空；样本只存逐秒特征。
- 外部请求只有：你主动点天气时的 Open-Meteo；本机桥只读小米云；本机微信桥发报告。没有偷偷上传。
- 微信推送接口是本机新增入口：靠同源校验 + 会话令牌 + 固定脚本/固定收件人 + 速率限制 + 输入校验收敛风险；服务保持绑定 `127.0.0.1`，不要把 8778 暴露到公网。
- 清除浏览器站点数据/卸载 PWA 可能丢失报告；重要记录在设置里导出 JSON。微信桥 `.env`、`.state`、token 文件不入库、不发给浏览器。

---

## 10. 已知限制

1. 声音不能可靠独立分期；无手表时不显示深睡/浅睡/REM。
2. 手表分期和心率/血氧是 Mi Fitness 消费级估计，不是 PSG；云端接口可能失效/需重扫码。
3. 安静醒着像睡着；同床者、宠物、风扇、窗外声音会混入；鼾声 ≠ 呼吸暂停。
4. 手机页面手动守夜时浏览器锁屏/后台可能停录（iOS 更严格）；Windows 自动守夜已由独立无头 Chrome + 守护进程完成，但仍要求电脑已登录、系统未休眠且服务在线，不等于手机原生后台录音。
5. dB(A) 与呼吸包络都是未校准估算，不用于声级/呼吸临床判断。
6. Windows 睡眠窗口自动守夜不依赖页面打开/前台/页面授权，并由后台在起床时间自动结束；后台录的是电脑默认麦克风，不是手机麦克风。可选的手表自动记录仍是独立路径，依赖页面前台与云端进行中记录，未在真实睡夜验证；云同步延迟时可手动开始。
7. 微信主动推送需要新鲜的 `context_token`：如果早上定时推送时你很久没给桥接发消息，iLink 会拒绝主动推送；早间报告会把文字摘要放入桥接待发队列，等你下次发消息时补发。给桥接发任意消息即可刷新上下文。
8. 音箱麦克风不可用（无音频流接口）；手机 HTTPS 入口当前未运行；手机使用需另配安全入口。
9. 个人模型每类至少 3 段只是跑通门槛；样本少/单设备/单夜晚时验证分波动大，不能当作真实准确率。
10. 本应用不筛查或诊断呼吸暂停，不替代就医。

---

## 11. 测试与实测

```powershell
npm test
# 2026-12-27：54 项通过（原 50 项 + 早间合并/归档/候选选择 4 项）
```

覆盖：
- 原 DSP/鼾声/体动/稳态低频/评分/融合/米家光照/全屏等 22 项；
- 本地 softmax 训练、样本不足拒绝、schema 校验、门槛与标签改写；
- 可信度四因子、无手表下降、全醒低等级、缺测环境不白送分；
- 频繁异响口径/时段合并、手表短记录 overlap 与鼾声窗、自动记录新鲜度；
- 呼吸包络非活跃秒；手动夜醒不追溯；10 秒 epoch 比例阈值；
- 微信摘要/卡片模型、PNG 校验、本地 API 同源/token/错误输入/固定参数调用（用临时假桥脚本，不真发微信）。
- 睡眠窗口：就寝前/准时/30 分钟宽限/超时/同晚去重/跨午夜/起床边界；后台守护决策在起床点自动 stop 并标记 handled、关闭开关立即 stop；设置/首页不再出现旧的页面/授权/不自动结束限制。
- 后台存储：版本化设置归一化与范围校验、报告与片段持久化/校验/确认、前台 lease 过期、守护状态超时判定、守护 recording 元数据往返；后台报告/片段导入通过新临时浏览器实测。
- 早间报告：只选今天主睡眠（忽略午睡/昨天）、摘要与图片明确“无声音记录”、无环境/无心率降级、SVG 卡片关键内容与兜底色块。
- 早间合并与归档：声音报告 + 后同步手表重新融合并重算分数/建议/可信度、幂等重算、无重合拒绝且不改原报告；候选只选今天非示例报告；后台队列 ack 不删归档、前台归档不进待导入队列。

浏览器/CDP 实测：
- 1440×1000 首页、示例报告、设置；390×844 首页、报告、设置：截图在 `shots/new-*.png`，无横向溢出、无 JS 异常。
- 假麦克风真实采集 4 秒并保存个人模型样本：成功，4 个有效秒。
- 在浏览器中用合成特征保存 30 段样本 → 训练 → 启用（3 折，样本外 macro-F1=1）→ 界面显示指标：成功；该结果只验证流程，不代表真实声音性能。
- `?e2e=1&epoch=5` 假麦克风录音 14 秒后结束：生成并保存报告、写入可信度（低/53 分）、页面渲染正常；时长 <30 分钟所以无参考分，示例/真实判断符合预期。
- 真实集成读取见第 7 节；真实微信发送受阻见第 8 节，未伪造成功。
- 1.3.0 后台守夜：独立测试服务 8791 + 守护进程 `--fake-mic` + 22:58–23:00 测试窗口。22:58:45 自动开始，`startedBy='schedule'`、`backgroundWatch.key='2026-12-26|22:58'`；23:00:00 自动结束（75 秒、3 epochs、记录太短），报告入队并经微信通道推送；全新临时浏览器打开页面自动导入报告和片段 WAV（`store.listClips` 得到 `audio/wav`，54 字节模拟片段）。后台全程没有前台眠声页面参与开始/结束。
- 生产服务 8778 实测：读取到版本 3 设置「01:00–08:30，自动开始开，keepClips 开」，全新临时浏览器首页/设置显示新后台文案、无旧限制；新浏览器没有覆盖后台设置。截图：`shots/new-bg-home.png`、`shots/new-bg-settings.png`。
- 实际生成的示例微信长图：`shots/wechat-report-demo.png`（标注“示例 · 非真实记录”）。

---

## 12. 目录

```
sleep-app/
├─ index.html / simple.css / styles.css / sw.js / manifest.webmanifest
├─ src/
│  ├─ app.js  views.js  charts.js  icons.js       # 壳、页面、SVG、图标
│  ├─ audio-engine.js  audio-worklet.js  features.js  dsp.js  wav.js
│  ├─ sound-model.js                              # 本地 softmax 训练/验证/推理
│  ├─ analysis.js  disturbance.js  fusion.js      # 夜晚推断、口径、手表融合
│  ├─ confidence.js                               # 四因子证据质量分
│  ├─ scoring.js  weather.js  storage.js  demo.js  selftest.js
│  ├─ schedule.js                                  # 睡眠窗口/后台开始结束纯决策
│  ├─ background.js                                # 后台设置/状态/报告/lease 同源客户端
│  ├─ report-image.js  report-summary.js  wechat.js  # PNG、摘要、推送客户端
│  ├─ morning-report.js                          # 早间手表睡眠报告模型、摘要与 SVG
│  ├─ morning-merge.js                           # 声音报告 + 手表记录合并/重算/候选选择
├─ tools/
│  ├─ serve.mjs  wechat.mjs  mijia.mjs  watch.mjs  watch_bridge.py
│  ├─ background-watch.mjs  background-store.mjs  background-config.mjs
│  ├─ install-background-watch-task.ps1            # 后台守夜登录自启+5分钟看门狗
│  ├─ morning-report.mjs  install-morning-report-task.ps1  # 每日早间报告与定时任务
│  ├─ render-report.mjs                            # Node 侧用临时页面+headless Chrome 画完整报告 PNG
│  ├─ check-integrations.mjs  cdp.mjs  make-fixture.mjs  make-icons.mjs
│  ├─ https-proxy.mjs  start-lan-https.ps1  make-lan-cert.ps1
├─ tests/
│  ├─ core.test.mjs  fusion.test.mjs  mijia.test.mjs  light-report.test.mjs  ui.test.mjs
│  ├─ algorithm.test.mjs  wechat.test.mjs  schedule.test.mjs  background.test.mjs
├─ shots/（新界面与示例微信报告图等）
├─ logs/（运行日志、微信出站副本、background/ 后台设置状态报告与专用浏览器 profile；gitignore）
├─ integration.example.json  start-sleep.cmd/ps1  stop-sleep.ps1
└─ README.md  BACKUP.md
```

---

## 13. 依据与后续

参考：AASM Sleep Scoring Manual（30 秒 epoch、WASO 等术语）；WHO 环境噪音指南（未校准手机麦克风不能直接对照其限值）；End-to-End Sleep Staging Using Nocturnal Sounds from Microphone Chips（2022，只说明声音含睡眠信息，不代表本应用已临床验证）；Mi Fitness 自身睡眠端点参考实现（未公开接口，可能失效）。

后续优先级：
1. 首次真实后台守夜后，核对 01:00–08:30 的报告、片段（若需）、手表/米家融合和微信推送；检查 `logs/background/watch.log`；
2. 真实手机 HTTPS 入口 + 用真实鼾声/环境声每类采 6 段以上，观察样本外指标；必要时增加多设备/多夜分组与校准；
3. 如需手机原生后台录音或“手表一判睡立即开录”，做 Android 前台服务/接入实时睡眠状态，而不是依赖电脑后台或晨间云同步；
4. 如要更复杂的声音模型，先积累多夜标注与事件级指标，再考虑 log-mel/小 CNN/ONNX；不先把模型做得更大。

*眠声 1.3.0 · 本地优先。夜晚是你的，数据也是。*
