# Siri · DSH 会话大脑桥真机验证结果

> **2.1 更新（2026-12-27 晚，当前有效）**：Siri 的 DSH 会话已从纯 `chat` 问答预设切换为 **`siri` 桌面智能体预设**（`patches/siri-agent.patch.yml`）：人设为 Siri，挂载 `pwsh`、`read`/`write`/`edit`/`apply_patch`/`read_image`、`glob`/`grep`、`job_list`/`job_output`/`job_kill`、`web_search`/`web_fetch` 共 13 个工具；`src/brain.mjs` 以 `DSH_PERMISSION_MODE=danger-full-access` 启动（会话权限 `danger-full-access` + `approval: never`），否则语音助手无人值守时会被审批阻塞。**2.1 实测**：`node tests/brain/brain-smoke.mjs` → **18/18**，`node tests/brain/brain-controls.mjs` → **10/10**，`node tests/brain/agent-tools.mjs` → **ok**：工具目录 13 个、`tool/call pwsh "Start-Process notepad.exe"`、24.5s 后出现可见 Notepad 窗口（见 [evidence/agent-tools.json](evidence/agent-tools.json)）。旧纯 `chat` 会话（无电脑工具）由主进程 `brainGeneration` 在升级后首次启动一次性丢弃。下文 1–8 节保留 2.0 的完整记录，其中已把当前生效的预设/路径/安全口径改为 2.1；标注为 2.0 历史的数字不替代上面的 2.1 结果。

- 2.0 历史结论：**PASS**。最终代码于 **2026-12-27 16:21:52–16:25:14（Asia/Shanghai）** 在本机真实运行两套测试：冒烟 18/18 项、控制路径 10/10 项，全部通过。
- 当前方案：**`profile: 'sdk-preset'` + 启动补丁选择 `siri` 桌面智能体预设 + 「Siri」人设**，真机验证通过；**没有使用** sdk/lean 回退方案。
- 主要交付：`src/brain.mjs`（行分隔 JSON stdio 桥）、`patches/siri-agent.patch.yml`（`siri` 桌面智能体预设与Siri人设）、`tests/brain/`（可复跑脚本与原始证据，含 `agent-tools.mjs`）。
- 真实证据原始文件：[evidence/smoke.json](evidence/smoke.json)、[evidence/controls.json](evidence/controls.json)、[evidence/agent-tools.json](evidence/agent-tools.json)、[evidence/session-busy-probe.txt](evidence/session-busy-probe.txt)。

---

## 1. 运行配置

| 项 | 值 |
|---|---|
| 日期 / 时区 | 2026-12-27，每次 `ask` 显式传 `timeZone: 'Asia/Shanghai'` |
| Node | v24.22.3（系统 `node.exe`，非 Electron ABI） |
| DSH | 0.4.0-alpha.1，源码 `C:\Users\zjc20\deepseek-harness` |
| SDK 入口 | `file:///C:/Users/zjc20/deepseek-harness/packages/sdk/client/lib/index.js`（`DeepSeekHarness`） |
| Profile / 预设 | `sdk-preset` / **`siri`**（启动补丁设置 `agent-preset-registry.config.default: siri` 并 insert `preset-siri`；2.0 历史为 `chat`） |
| Provider / Model | `deepseek-account` / `deepseek-flash`（账号登录态来自 `$DSH_HOME/.credentials.yaml`） |
| 生成参数 | `reasoningEffort: 'low'`、`maxTokens: 2048`（可通过环境变量覆盖） |
| 初始化 / 单问上限 | `initializeTimeoutMs: 180000`；单问从入队到出结果 230000ms（比主进程 240s 看门狗先到） |
| 工作目录 / DSH home | `SIRI_WORKSPACE` 或 `siri/`；`DSH_HOME` 或 `~/.dsh` |
| 人设与工具 | `patches/siri-agent.patch.yml` 的 `preset-siri`：Siri 人设 `complete: true`；13 个工具（`pwsh`/文件/搜索/联网/job）；`DSH_PERMISSION_MODE=danger-full-access` → 会话 `sandbox: danger-full-access`、`approval: never`。人设要求用户明确要求时真正调用工具操作电脑，破坏性操作先复述确认 |

> `siri-agent.patch.yml` 用 `insert` 追加 `preset-siri`（不覆盖发行版自带预设），并把 `agent-preset-registry.config.default` 设为 `siri`。它依赖发行版 `sdk-preset` 里已有的工具插件包；升级 DSH 后若插件名/ID 变化，需要对照 `packages/bundle/sdk-preset/presets/standard.patch.yml` 同步并重跑 `tests/brain/agent-tools.mjs`。权限默认值来自 `packages/bundle/base/cordis.patch.yml` 的 `approval` 行读取 `DSH_PERMISSION_MODE`。

人设正文（中文字符串，实际回答已验证为自然口语）：

> 你是「Siri」，住在用户电脑里的桌面助手。你的回答会被朗读出来，所以请说自然、口语化的中文：先直接给出答案，再按需要补充一两句，通常不超过三句话。不要使用 Markdown 标题、表格、代码块、列表或表情符号，也不要寒暄、复述问题或说“好的”。记住对话上下文，顺着用户的话自然衔接。普通知识直接回答；确实需要最新信息时才使用联网工具。除非用户明确要求，否则不要执行电脑操作。

---

## 2. 接口（行分隔 JSON，stdout 只出协议 JSON）

### 2.1 入站请求（stdin 每行一个对象）

| `type` | 字段 | 行为 |
|---|---|---|
| `ask` | `id`（必填）, `text`（必填，非空）, `sessionId`（可选） | 入队；同一时刻只处理一个，其余 FIFO 排队。`sessionId` 省略则沿用当前会话（没有则新建）；显式不同 id 则切换/恢复该会话 |
| `newSession` | `id` | 清空当前会话；若有进行中提问则打断并让排队提问 `cancelled`，内部重启 harness；空闲时不重启（保持热态） |
| `cancel` | `id`（通常为当前提问 id）, `targetId`（可选） | 只撤销匹配的排队提问，或撤销当前进行中的提问；返回 `cancelled`。`cancel.id` 与当前提问 id 不同时，两个 id 各回一条 `cancelled` |
| `ping` | `id` | 立即回 `pong`（不等模型） |

### 2.2 出站消息

| `type` | 形状 / 说明 |
|---|---|
| `ready` | `{type:"ready",detail,profile,preset,provider,model,reasoningEffort,maxTokens,sessionId,warmMs,startupMs,pid,ts}`；首次就绪、内部重启完成各发一次 |
| `status` | `{type:"status",id,state:"warming"|"thinking"|"answering"|"done"|"error",detail,...}`；在入队/恢复会话时可能多次 `warming`，随后 `thinking` → `answering` → `final` → `done`（或 `error`）。启动重试时会有非请求 id=`"startup"`、`state:"warming"` 的诊断状态 |
| `final` | `{type:"final",id,text,sessionId,ms,answerMs,queueMs,finishReason,fallback?,ts}`；`ms` 从收到该提问起算（含排队/恢复/内部重启），`answerMs` 是 `run()` 耗时，`queueMs` 是排队等待；`fallback` 仅在会话降级时出现 |
| `error` | `{type:"error",id,message,code?,ms?,retryable?}`；`id` 可 `null`（坏 JSON/无 id 请求）；`code` 如 `dsh`、`dsh-timeout`、`bad-json`、`bad-request`、`brain-internal` |
| `cancelled` | `{type:"cancelled",id,reason:"cancel"|"newSession"|"shutdown"|"idle",detail?,targetId?}` |
| `newSession` | `{type:"newSession",id,sessionId:null,detail}` — **`main.cjs` 实际消费的类型** |
| `session` | `{type:"session",id,sessionId:null,detail}` — 按 lead 约定同时发的别名；`main.cjs` 可忽略 |
| `pong` | `{type:"pong",id,ok:true,ready,warming,busy,queued,sessionId,profile,preset,provider,model,...}` |

`final` 是唯一承载回答文本的消息；没有 `delta`（SDK 的 `run()` 只在结束时给出 `finalResponse`），文本一次性到达后由主进程自行做显现。各条消息的附加字段均为兼容性附加信息，主进程只依赖 `id/text/sessionId/ms`（`main.cjs:907-950` 已按此处理）。

### 2.3 与主进程的对应关系

- `main.cjs` 发 `ask` 时总会带 `state.sessionId || undefined`；收到 `final` 后会把 `message.sessionId` 写回 `state.sessionId`（`main.cjs:907-929`）。
- `main.cjs` 的 `cancelActiveAsk()` 发 `{type:'cancel', id: brainActiveId}`；本桥回 `cancelled`（同 id）。**本桥取消不会退出 brain 进程**，只关闭并内部重启 DSH harness，随后再发一次 `ready`；主进程无需等待 brain 退出，下一条 `ask` 可在 `cancelled` 后立即发出（会排在内部重启之后，不会丢）。
- `newSession` 本桥同时回 `{type:'newSession'}`（`main.cjs:951` 消费）和 `{type:'session'}`（lead 约定别名）。

---

## 3. 行为与错误恢复

1. **会话续聊**：同一进程内后续提问自动带当前 `sessionId`，直接 `harness.run(text, {sessionId})`；harness 重启或新 brain 进程收到主进程保存的 `sessionId` 时，先 `await harness.resumeSession(id)`，成功后才 `run`。`rt.liveSessions` 记录当前 harness 已打开的会话，避免对已打开的会话重复 `session/prompt`（会报 already exists）。
2. **取消（SDK 无原生 cancel）**：`handleCancel` 立即回 `cancelled`，随后 `resetRuntime('cancel')`：`epoch++` → 丢弃旧运行结果 → `harness.close()`（SDK 关闭阶梯：协议 shutdown → stdin EOF → 杀进程，只有子进程退出才 resolve）→ 串行等待旧进程退出后自动拉起新 harness 并 `ready`。异步边界（`start`/`resumeSession`/`run` 返回后）都检查 `job.cancelled`/epoch，迟到的回答不会发 `final`。
3. **取消/失败后的会话作废（重要修复）**：真机发现「取消后 resume 同一 DSH 会话，下一条回答会把被取消的问题也补答出来」（DSH 会修复中断轮次，但不会删除那条用户原文）。现在只要用户原文已交给 `run()`（`job.sessionId` 已记录），取消/超时/出错时就把该会话加入 `retiredSessions` 并清空 `currentSessionId`；下一条提问即使主进程仍带旧 `sessionId`，也会忽略旧 id、开新会话，`final` 带回新 id 和 `fallback:"session-retired"`（若已有更新会话则接着新会话，`fallback:"session-replaced"`）。纯排队中取消（尚未交给模型）不会作废会话。**代价：取消/失败的那段上下文主动丢弃**，以避免旧问题污染新回答。
4. **newSession**：清空当前会话并作废旧 id；若有进行中提问，立即 `cancelled`、作废其会话、清空队列、关闭并重启 harness；空闲时不重启（下一条 `ask` 以新会话启动，响应快）。与主进程先 `cancel` 再 `newSession` 的连发兼容（串行合并为一次重启）。
5. **会话恢复失败兜底**：
   - `not found`：不再失败，自动开新会话，`fallback:"session-not-found"`，主进程用 `final.sessionId` 覆盖旧值（真机已验证）。
   - `already owned by an active write handle`（曾偶发）：在 8 秒预算内按约 400ms 起、1.6 倍退避重试 `resumeSession`；仍被占用则降级新会话，`fallback:"session-busy"`，不让用户卡死。可复跑测试稳定覆盖的是 `not found` 分支；`busy` 分支另外用首轮遗留的被锁会话做了手动真机探测（见 4.3），实测重试 6 次后自动降级成功。
6. **错误与超时**：任何 `run()` 异常、`finishReason` 为 `error/blocked/interrupted/aborted/forked` 或空回答，都会回 `status:error` + `error`（`code:"dsh"`），随后重置运行时（关闭旧进程后后台预热）。单问 230000ms 上限（含排队/恢复）到点先回 `code:"dsh-timeout"` 的 `error`，再关闭重置，先于主进程 240s 看门狗。会话恢复失败期间的 `resumeSession` 另设 30s 上限。
7. **启动/重试**：`initializeTimeoutMs=180000`；首次启动失败（极少）不会假装就绪，记日志并回一条非终态 `status(id:"startup",state:"warming")`，按 2s/4s/8s/16s/30s 封顶退避重试；成功才发 `ready`。运行中请求前的 `ensureRuntime` 是 single-flight，并且新 harness 一定等旧 `harness.close()` 完成（`retiring` 串行链）后才启动。
8. **回答文本兜底**：模型输出会去掉代码围栏、Markdown 标题/加粗、表格竖线转逗号、去掉行首列表标记；人设本身已要求纯口语。实测 6+ 个回答无 Markdown 表格/代码块。
9. **日志**：stdout 仅协议 JSON；stderr 记带 ISO 时间的单行日志（主进程 `main.cjs` 收集到状态目录 `logs/brain.log`）。设置 `SIRI_BRAIN_LOG=<路径>` 可额外追加到文件（目录须已存在）。未改任何主进程文件。

---

## 4. 真机证据（最终代码）

### 4.1 冒烟：`node siri/tests/brain/brain-smoke.mjs`

运行时间：2026-12-27 16:23:40 起，总 94.4s；证据：[evidence/smoke.json](evidence/smoke.json)（含完整带时间戳的收发 transcript 与 stderr 日志）。**18/18 项通过**。

- 第一次冷启动：握手 `warmMs=18922`，进程起到就绪 `startupMs=18938`（当时本机负载高；更早一轮为 17.6s，首轮探针 14.7s）。
- 第二个 brain 进程（用于重启后恢复）：握手 `warmMs=47930`，`startupMs=47983`（CPU 高负载下冷启动明显变慢，180s 握手超时留足余量）。
- 协议健壮性：ping → pong（ready=true, busy=false）；坏 JSON → `error{id:null}`；空 `ask.text` → `error{id:"bad-empty-ask"}`；均未崩溃。关闭 stdin 两个进程均 `code=0` 退出，stdout 全程无脏数据。

| 轮次 | 提问（原样） | 关键点 | `ms`（总） | `answerMs` | sessionId |
|---|---|---|---|---:|---:|---|
| Q1 | 用一句话介绍杭州。 | 新会话 | 9,933 | 9,932 | `session-7c17e10044e6484784c52f3ad1a4000a` |
| Q2 | 那里适合什么时候去？ | 同进程续问，同 sessionId | 2,269 | 2,269 | 同上 |
| Q3 | 一加一等于几？请只回答数字。 | 同会话新问题 | 1,739 | 1,739 | 同上 |
| Q4 | 我们刚才聊的是哪座城市？ | **newSession 后**，应无上下文 | 1,569 | 1,569 | `session-b141722c219540f2ae002b498cea5f81` |
| Q5 | 请用一句话介绍南京。 | 新会话内续聊，同 Q4 id | 1,413 | 1,413 | 同上 |
| Q6 | 那边秋天有什么值得看的？ | **关闭旧 brain 进程 → 新 brain 进程 → 按磁盘 sessionId resume**，`fallback` 无 | 4,967 | 4,758 | `session-7c17e10044e6484784c52f3ad1a4000a`（与 Q2 相同） |

实际模型回答（原样摘录）：

- Q1 → 「杭州是浙江省省会，西湖和京杭大运河穿城而过，既有千年宋韵的江南温婉，也是阿里巴巴所在的数字经济之城。」
- Q2 → 「春秋两季最合适，三月到五月看春花、九月到十一月闻桂花，天气舒服人也愿意多走走。夏天闷热，七八月最能感受到火炉的厉害，冬天偏湿冷，但西湖下雪时倒是别有一番味道。」
- Q3 → 「2」
- Q4 → 「抱歉，我这边没有之前的聊天记录，所以不知道刚才聊的是哪座城市。你再说一遍城市的名字或相关细节，我就能接着聊下去。」
- Q5 → 「南京是江苏省会，六朝古都、十朝都会，既有中山陵、明城墙和秦淮河这些历史印记，也有满城梧桐树的现代大学城气息。」
- Q6 → 「满觉陇的桂花是秋天的招牌，九月下旬到十月中旬一路甜香；再往后北山街的梧桐、九溪的枫叶和灵隐的银杏陆续变色，十一月中下旬最好看。要是愿意走远一点，临安青山湖的水上森林红杉也值得专程去一趟。」

问答要点：Q2 的“那里”被正确理解为杭州；Q4 明确不知道刚才聊的城市，证明 `newSession` 换到了新会话 id `…b141…`；Q5 沿用 Q4 新 id；**Q6 在全新的 brain 进程里用主进程保存的 `sessionId` 成功 `resumeSession`，回答仍接住杭州语境，且 `final.sessionId` 与 Q2 完全一致**。正式冒烟前另有一次全部通过的同脚本运行（冷启动 17.6s、总 53.8s）；更早的首轮探针冷启动 14.7s、回答 3.2s。

### 4.2 控制路径：`node siri/tests/brain/brain-controls.mjs`

运行时间：2026-12-27 16:21:52 起，总 72.2s；证据：[evidence/controls.json](evidence/controls.json)。**10/10 项通过**。冷启动 `warmMs=31342`、`startupMs=31374`（高负载）。

| 场景 | 输入 / 动作 | 结果与耗时 |
|---|---|---|
| 串行排队 | 连发 `queue-a`「请用一句话介绍上海。」、`queue-b`「请用一句话介绍成都。」 | A `final` 5,518ms（answerMs 5,517，queueMs 1）；B `final` 6,179ms（**answerMs 663，queueMs 5,516**）；A 的 final 先于 B；两者同一 sessionId `session-9cef915cf478464f8f886c3567b7e26c`，证明同一时刻只跑一问、B 等 A 完成后沿用 A 的会话 |
| cancel 进行中 | 「请用大约五百字，详细讲讲杭州从古至今的历史，分阶段说清楚。」→ 收到 `thinking` 后等 350ms → `cancel{id:"cancel-me"}` | `cancelled` **1ms** 内到；被取消的 id 全程无 `final/error`；约 12.7s 后新 `ready`（`readyAfterCancel.warmMs=12722`）；`cancel` 后**立即**用旧 `sessionId` 发「用一句话说声你好。」→ `final` 16,588ms（含重启等待；answerMs 3,495，queueMs 370），**新 sessionId** `session-58213d206ea54f2780e06c27222708ad`、`fallback:"session-retired"`；回答仅为「你好，今天过得怎么样？有需要的话，随时叫我。」，**没有**补答被取消的杭州历史 |
| newSession 进行中 | 发长提问「请分别详细介绍中国的四大名著，每本至少两百字。」→ `thinking` 后 350ms → 连发 `cancel{id:"ns-interrupt"}` + `newSession{id:"new-session-1"}` | 收到 `cancelled{id:"ns-interrupt",reason:"cancel"}`、`newSession` ack（`sessionId:null`）与 `session` 别名 ack；该提问无 `final/error`；新 `ready`（`warmMs=11730`）；随后「请用一句话介绍南京。」→ `final` 3,497ms，sessionId 变为 `session-5d4c3834230d4ed4943e556ebe4c42ee`（≠ 旧 `session-58213d…`） |
| 不存在的 sessionId | `ask{sessionId:"session-does-not-exist-000000000000000000000000", text:"请用一句话说声早安。"}` | 不报 `error`：状态先 `warming:正在接上之前的对话…` → `warming:找不到之前的对话，已开始新对话…` → `thinking` → `answering` → `done`；`final` 1,065ms，带新 sessionId `session-7a694dbeb30b41e3bb183f8bc08cfd33` 与 `fallback:"session-not-found"`；回答「早安，今天周日，愿你睡到自然醒，再慢慢开始这一天。」 |
| 收尾 | ping，关 stdin | `pong` ready=true/busy=false；退出 `code=0`；stdout 无脏数据、无协议解析错误 |

真实回答摘录：上海 →「上海是中国最大的经济中心城市，也是地处长江入海口的国际化大都市；黄浦江两岸既有外滩的老建筑，也有陆家嘴的摩天楼，繁华又包容。」；成都 →「成都是四川省会，素有“天府之国”之称；这里生活节奏安逸，茶馆和火锅文化很出名，大熊猫也是这座城市的招牌。」

### 4.3 `session-busy` 手动探测（补充证据）

用首轮 smoke 遗留、持续被写句柄占用的旧会话 `session-9b368168112d4dbfa832c8003bb1f71a` 发一条真实提问「用一句话说声你好。」。输出摘录见 [evidence/session-busy-probe.txt](evidence/session-busy-probe.txt)：

- 冷启动 `warmMs=15469`；`resumeSession` 连续 6 次报 `already owned by an active write handle`，按 400/640/1024/1638/2000ms 退避重试约 7.3s，期间状态为 `warming:之前的对话还在收尾，稍等一下…`。
- 8s 预算用尽后改为新会话：状态 `warming:之前的对话暂时被占用，已开始新对话…` → `thinking` → `answering` → `done`；`final` 总 `ms=11230`、`answerMs=4901`，新 `sessionId=session-d85e8637e2364687a6526e03ecdd15a4`，`fallback:"session-busy"`，回答「你好，我是Siri，很高兴见到你。」。
- 此探测依赖首轮残留的被锁会话，未计入可复跑脚本的 18+10 项断言。

### 4.4 冷启动耗时观察

同机多次真实冷启动（`warmMs`）：14,656ms（首轮探针）、12,853ms、17,634ms、15,701ms、31,342ms、18,922ms、47,930ms。**范围约 13–48 秒，随本机 CPU 负载明显波动**；`initializeTimeoutMs=180000` 足够。热态提问正常 0.6–9.9s（`answerMs` 随问题长度/是否检索而变）。重启 harness 的等待约 12–17s。

---

## 5. 失败、排查与修复记录（如实）

1. **首轮冒烟跨进程 resume 偶发被锁**：第一次跑 smoke 时前 5 问 + `newSession` 全过，但新 brain 进程 `resumeSession(Q1 的会话)` 报 `session "session-9b36…" is already owned by an active write handle (-32603)`。随后直接探测：同一 harness 先关闭再重启的独立 SDK 最小脚本（单会话多轮、两会话各多轮）都能正常 resume；会话 B 可 resume、旧会话 A 持续被占；隔几分钟重跑整份 smoke **6/6 全过**（新会话 id）。根因未完全定论（Windows 命名信号量写租约在进程退出后的占用；未能再稳定复现），因此增加了「8s 重试 + `session-busy` 降级新会话」防御；同时把跨进程 resume 作为 smoke 固定验收项，最终一轮再次通过。**若线上遇到 `session-busy`**：用户不会卡住，回答会成功但上下文丢失，`final.sessionId` 已是新会话，主进程照常覆盖保存即可。
2. **取消后旧问题被补答（已修复）**：修复前 controls 首次运行里，cancel 后立即追问“你好”，`final` 文本先是一句问候，随后整段补答了被取消的杭州历史（因为 resume 同一会话带回了未答的用户原文）。按第 3.3 节加入 `retiredSessions` 机制后，最终 controls 的 `after-cancel` 只回问候且 `fallback:"session-retired"`、换新 id。最终代码的 smoke 也再次 6/6 通过（说明作废逻辑没有破坏正常续聊与跨进程恢复）。
3. **首轮控制测试打印的“含内部重启等待 25.4s 长答”**是修复前的证据，已被最终 `controls.json` 覆盖；本文件所引数据均为最终代码的运行结果。

---

## 6. 已知边界与给主进程 / 调用方的建议

1. **无 token 级流式**：SDK 的 `run()` 只有结束时才给完整 `assistant/message`，所以本桥只有 `status` 阶段 + 一次性 `final`（无 `delta`）。主进程现在自行做显现 / 语音分片，符合预期。
2. **冷启动可能 13–48s**（当前这台机器高负载时）；初始化超时 180s，单问总限 230s（含排队 + 恢复 + 运行），超时先于主进程 240s 看门狗回 `error{code:"dsh-timeout"}` 并重置。初始化失败会退避重试（2–30s 封顶），不会发假 `ready`；期间唯一额外消息是非终态 `status{id:"startup",state:"warming"}`（主进程当前只记日志/转发状态，不受影响）。
3. **取消/失败会主动丢弃该会话**：为避免补答被取消内容，凡已交给模型的提问在取消/超时/出错后，旧会话在 **当前 brain 进程内**作废；下条 `final` 带新 `sessionId`，主进程必须像现在这样每次 `final` 都覆盖 `state.sessionId`。**建议 main.cjs 在 cancel 成功后同时 `state.sessionId = null; saveState()`**：否则用户「取消后立刻退出并重启Siri」时，brain 的作废名单丢失，主进程会拿旧 id 再 resume 到含未答提问的会话，可能补答取消的问题。此建议属于 main 侧改动，本任务未改 main。
4. **跨进程 resume 的前提**：同一 `$DSH_HOME`（默认 `~/.dsh`）与同一工作目录（sessions 按项目目录分桶；本机为 `SIRI_WORKSPACE` 或 `siri/`）。正常关闭（stdin 关闭 / SIGTERM）后重启可恢复（smoke Q6 已验证）；若上次异常退出或旧写者占用，先在 8s 内重试，再降级 `session-busy` 新会话。若改用 node 直接杀进程（非优雅关闭），也可能触发占用；建议主进程退出时像 `main.cjs` 现在这样正常结束子进程或让 brain 处理 stdin EOF。
5. **取消/newSession 不退出 brain 进程**：只内部关闭并重启 DSH harness，完成后重新发 `ready`。主进程 `brainReady` 保持 true；`cancelled` 之后可立即继续 `ask`（排队到新 harness 就绪）。`main.cjs` 的 `cancelActiveAsk()` 里 `brainIntentionalStop = true` 是按「brain 会退出」写的；目前功能正常，但该标志要等进程真正退出才复位，建议不要依赖它、或在收到 `ready` 时一并复位（main 侧可选项）。
6. **账号与网络**：依赖 `deepseek-account` 登录态与网络；账号失效、限额、网络错误时会把 SDK 错误文本作为 `error.message` 交给主进程的 `friendlyBrainError()` 映射；本桥不做账号重新登录。未测网络断开后的自动恢复（错误后会重置 harness，下次提问可重试）。
7. **Profile 回退**：由于 `sdk-preset` 实测可用，没有启用 sdk+lean fallback；若要手动切换，需同时设置 `SIRI_BRAIN_PROFILE` 和对应的 `SIRI_BRAIN_PATCH`（当前随包提供 `patches/siri-agent.patch.yml`）。
8. **打包/路径**：`brain.mjs` 会从 `SIRI_DSH_SDK` / `SIRI_DSH_REPO` / `DSH_REPO_ROOT` / `DSH_REPO` / `DSH_INSTALL_DIR` / `~/deepseek-harness` / 固定路径依次找 SDK，并要求 `patches/siri-agent.patch.yml` 存在。打包成 asar 时请确保这两者可从磁盘读取（或设 `SIRI_DSH_SDK`、`SIRI_BRAIN_PATCH`）；`SIRI_WORKSPACE` 作为会话 cwd，none 时回退 `siri/`。`DSH_HOME` 在桌面启动（无 DSH 环境变量）时默认 `~/.dsh`，账号凭据需在那里。
9. **配置覆盖项**：`SIRI_BRAIN_REASONING`（默认 `low`；`off/low/high/max` 以外值不显式指定）、`SIRI_BRAIN_MAX_TOKENS`（2048）、`SIRI_BRAIN_INIT_TIMEOUT_MS`（180000）、`SIRI_BRAIN_ASK_TIMEOUT_MS`（230000）、`SIRI_BRAIN_RESUME_BUSY_RETRY_MS`（8000）、`SIRI_BRAIN_RESUME_TIMEOUT_MS`（30000）、`SIRI_BRAIN_PROFILE`、`SIRI_BRAIN_PATCH`、`SIRI_BRAIN_PROVIDER`、`SIRI_BRAIN_MODEL`、`SIRI_BRAIN_CWD`、`SIRI_BRAIN_LOG`。
10. **未覆盖/未测**：`session-busy` 的脚本化稳定复现（仅手动探测，见 4.3）；多实例主进程并发（main 单实例）、断网/登出场景、长时间空闲后的内存占用、asar 打包后的路径验证（2.1 由 `tests/e2e/packaged.mjs` 覆盖打包版真实问答/语音）。**2.1 起 `siri` 预设是真实电脑操作权限**：`pwsh`/文件工具可改变本机状态，安全依赖人设与 DSH 规则（破坏性操作须复述确认），不是系统级只读沙箱；能唤醒 Siri 的声音都可能触发请求，请只在可信环境使用或关闭语音唤醒。

---

## 7. 如何重跑

前置：本机 DSH 0.4.0-alpha.1 已构建、DeepSeek 账号可登录、有网络。测试会真实调用模型（产生账号额度消耗，每个脚本约 1–2 分钟）。

```powershell
cd D:\zjc20\Documents\computer\siri
npm run test:brain                              # = node tests/brain/brain-smoke.mjs
node tests/brain/brain-controls.mjs             # 控制路径测试
```

每次运行会覆盖：

- `tests/brain/evidence/smoke.json`（含全部收发 transcript、状态变化、耗时、stderr 日志）
- `tests/brain/evidence/controls.json`

测试进程会把 brain 作为系统 Node 子进程启动，和主进程接入方式一致（`src/brain.mjs` 走 stdin/stdout 行协议）。

---

## 8. 文件清单（本次 task-1 写入范围）

| 文件 | 说明 |
|---|---|
| `src/brain.mjs` | DSH 会话大脑桥（单文件、零 npm 依赖，仅 Node 内置模块 + 动态 import 本机 SDK） |
| `patches/siri-agent.patch.yml` | 启动补丁：新增并默认选择 `siri` 桌面智能体预设、Siri 人设、13 个电脑操作/文件/联网工具 |
| `tests/brain/lib.mjs` | 测试用最小协议客户端（带时间戳 transcript、waitFor、优雅退出） |
| `tests/brain/brain-smoke.mjs` | 真实冒烟：冷启动/ping/坏输入/6 个真实问题/上下文/newSession/跨进程 resume（18 项断言） |
| `tests/brain/brain-controls.mjs` | 真实控制路径：排队、cancel、newSession 进行中、not-found 降级（10 项断言） |
| `tests/brain/evidence/smoke.json` | 最终冒烟原始证据（transcript/timings/stderr） |
| `tests/brain/evidence/controls.json` | 最终控制路径原始证据（transcript/timings/stderr） |
| `tests/brain/agent-tools.mjs` / `evidence/agent-tools.json` | 2.1 真机实操：工具目录、权限、`pwsh` 打开可见 Notepad 窗口与清理 |
| `tests/brain/evidence/session-busy-probe.txt` | `session-busy` 重试后降级新会话的手动探测输出摘录 |
| `tests/brain/RESULTS.md` | 本文件 |

没有修改 `src/main.cjs`、`src/preload.cjs`、`package.json` 或主进程/其他成员的文件；DSH 运行态会话文件写在 `$DSH_HOME/sessions/` 下属于 SDK 正常持久化。
