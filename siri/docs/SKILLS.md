# Siri 技能与自动化层

Siri 2.0 的本地自动化层是一组零外部依赖的 CommonJS 模块：主进程把用户这句话交给 `automation.handle(text)`，命中内置或用户技能就本地即答。**Siri 的能力来源是 DSH**（桌面 agent 预设带 pwsh/文件/联网工具）：本地技能只是低延迟的快速通道；打开类请求一旦目标未知、有歧义、发现/启动失败或超预算，就显式让渡给 DSH 处理，而不是用“没找到/办不成”结束对话。电脑操作（打开应用、打开网址、搜索、锁屏）全部经过可注入、可干跑、可单测的封装，不直接散落 `child_process` 调用。

```text
用户文本 ──► automation.handle(text, extraCtx)
                │
                ├─ registry.list()  优先级降序：system 100 > identity 90 > time 85 > web 80 > app 60
                │      └─ skill.match(text, ctx)        同步、纯函数（内置技能内部先做 commandCandidates 容错扫描）
                ├─ skill.execute(execCtx)              异步，默认 8s 超时，错误隔离
                ├─ { handled:true, answer, speak?, skillId, data?, ms }                         本地即答
                ├─ { handled:false, fallbackToDsh:true, skillId, reason?, data?, ms }           显式让渡 DSH（不朗读、不即答）
                └─ { handled:false, ms } ──► 主进程回退 DSH（无匹配 / 弃权）
```

## 1. 文件与职责

| 文件 | 职责 |
| --- | --- |
| `src/main/automation/index.cjs` | `createAutomation()` 工厂、默认配置、自动预热、对外导出 |
| `src/main/automation/registry.cjs` | `SkillRegistry`：加载 `*.skill.cjs`、校验、坏技能隔离、排序、`reload()` |
| `src/main/automation/router.cjs` | `IntentRouter`：顺序 match→execute、超时、错误隔离、回调与日志 |
| `src/main/automation/launcher.cjs` | `createLauncher()`：`openApp/openUri/closeApp/listApps/discoverStartApps/peekApps/warmup` |
| `src/main/automation/system.cjs` | `createSystem()`：只有 `lock()`（rundll32 LockWorkStation） |
| `src/main/automation/apps.cjs` | 纯数据与纯函数：中文别名、静态 AUMID、关闭白名单、StartApps 匹配与安全过滤 |
| `src/main/automation/proc.cjs` | `spawnDetachedHidden()`：`detached + stdio ignore + unref` 的启动辅助 |
| `src/skills/*.skill.cjs` | 5 个内置技能：`system`、`identity`、`time`、`web`、`app` |
| `src/skills/lib/text.cjs` | 口语预处理 + 噪声容错：`commandCandidates()`（句子/分句扫描、唤醒词/填充语/礼貌前缀/“好吗·谢谢”尾、设备前缀、URL 内 `?` 保护）与 `resolveNow` |
| `tests/skills/*.test.mjs` | `node:test` 单测，全部使用 fake launcher/system 或 dryRun，不真启动应用；`speech-resilience.test.mjs` 专测 ASR 噪声、疑问句不误触发、让渡契约与能力问句 |
| `tests/skills/live-probe.mjs` | 可选只读真机探针（真实 `Get-StartApps` + dry-run 计划），不属于 `*.test.mjs` |

## 2. 主进程接入契约

```js
const { createAutomation } = require('./main/automation')

const automation = createAutomation({
  config: config.automation,          // { maxSkillMs, searchUrlTemplate, dryRun, homeUrl? }
  logger: logSkills,                  // 函数，或 { info, warn, error, debug? }
  userSkillsDir: path.join(stateDir, 'skills'),
  launcher,                           // 可选；测试注入 fake
  system,                             // 可选；测试注入 fake
  now,                                // 可选；Date / 时间戳 / () => Date
  timeoutMs,                          // 可选；否则用 config.maxSkillMs，默认 8000
  warmup,                             // 可选；false 关闭“真实默认 launcher 启动后 600ms 后台预热”
  onResult, onError,                  // 可选回调（见 §5）
  builtinDir,                         // 可选；默认 src/skills，测试可指向临时目录
  env,                                // 可选；默认 process.env
})
```

返回：`{ registry, router, handle(text, extraCtx), reload(), warmup(), config, launcher, system }`。

- `await automation.handle(text, { source: 'desktop' })` → 结果契约（**三种最终形态**）：
  - 本地即答：`{ handled: true, answer: string, speak?: string, skillId: string, data?: any, ms: number }`
  - **显式让渡 DSH**：`{ handled: false, fallbackToDsh: true, skillId: string, reason?: string, data?: any, ms: number }`。没有 `answer`，不朗读、不即答；主进程必须交给 DSH。现有 `main.cjs` 的 `if (local && local.handled && local.answer)` 判断天然会走到 DSH，无需改 main；`fallbackToDsh` 可用于日志/遥测/显式分支。`reason` 取值见 §7.1。
  - 未匹配或全部弃权：`{ handled: false, ms: number }`（没有 `answer`/`skillId`/`fallbackToDsh`）。主进程同样回退 DSH。
  - 命中技能但技能自身抛错/超时/返回非法结构：路由器隔离并返回**口头道歉的本地结果** `{ handled: true, answer: '抱歉，这件事我刚才没办成。…', skillId, data: { error: true, code: 'SKILL_FAILED' }, ms }`。这是针对“技能坏了”的兜底，不同于“打开类不确定情况”的显式让渡；打开/搜索失败由技能自己捕获后返回 `fallbackToDsh:true`，不会走道歉分支。
  - 技能主动弃权（`{ handled: false }`，不带 `fallbackToDsh`）→ 继续尝试下一个命中技能；全部弃权 → `{ handled: false, ms }`。**一旦某技能返回 `{handled:false, fallbackToDsh:true}`，本地链立即结束并返回让渡结果，低优先级技能不再被咨询**（例如 web 打开浏览器失败后，app.skill 不会再把“打开百度”当应用打开一次）。
  - `handled:true` 同时带 `fallbackToDsh:true` 不属于内置技能的契约：若用户技能这么返回，本层按本地即答处理并忽略该标志（`fallbackToDsh` 只在 `handled:false` 时有意义）。
- `registry.list()` 返回按路由顺序排列的技能对象数组（主进程用它取 `id` 做健康检查）；`registry.stats()` 返回 `{ loaded, builtin, user, errors, skills }`；`automation.reload()` 重新扫描并返回 stats。
- `config.maxSkillMs` 是路由默认超时；`config.searchUrlTemplate` 必须含 `{query}`；`config.homeUrl` 是“打开浏览器”的首页（默认 `https://www.bing.com/`）；`config.dryRun` 让默认 launcher/system 全部干跑（见 §4.4）。
- 默认不注入 `launcher`/`system` 时，`createAutomation` 会创建真实实现：Windows `explorer.exe` 启动器 + `rundll32` 锁屏。未注入 launcher、非 dryRun、未传 `warmup:false` 时，创建 600ms 后会在后台调用一次 `launcher.warmup()` 预热开始菜单缓存（timer 已 `unref`，失败只写日志，不影响任何请求）。
- `extraCtx` 是**本次调用**的浅合并覆盖：例如 `{ source: 'desktop' }`、`{ now: new Date(...) }`、`{ config: { homeUrl: '…' } }`（config 为浅合并，不修改基础配置）、或测试用的 `{ launcher, system }`。基础 ctx 始终包含 `config/logger/launcher/system/env/now`；`execute` 时路由器再注入 `text/match/skill/timeoutMs`。
- 语音：`answer` 始终用于显示与默认朗读；可选 `speak` 是给 TTS 的另一种说法（非空字符串才合法）。`data` 只放给 UI/调试的纯数据：内置技能保证其中**不含**可执行路径、AppID、原始错误或堆栈。让渡结果没有 `answer`/`data` 文本，因此不会被朗读；`reason` 是稳定机器码，不进语音。
- “退下/再见”等身份技能返回 `data.action = 'hide'`；当前 `main.cjs` 只取 `answer`，如果希望真的收拢面板，可在本地即答分支读取该字段（可选接线，不影响即答）。

## 3. 内置技能

| 优先级 | id | 示例说法 | 说明 |
| --- | --- | --- | --- |
| 100 | `system` | 锁屏、帮我锁定电脑、把屏幕锁上、日本。锁屏。 | 仅调用注入的 `ctx.system.lock()`。关机/重启/睡眠/注销**不实现、不匹配**，交给 DSH（DSH 桌面 agent 有 pwsh，由它按自身策略处理）。 |
| 90 | `identity` | 你好、嗨Siri、你是谁、你叫什么、你能做什么、你能打开电脑上的程序吗、你可以帮我开程序吗、谢谢、退下、晚安 | 人设始终是 Siri；**能力文案明确“通过 DSH 回答问题和查资料，也能直接帮你…”**，不把 Siri 与 DSH 说成两套割裂能力。`退下` 返回 `data.action='hide'`。能力问句（“能打开电脑上的程序吗/你可以帮我开程序吗/你能不能打开电脑上的程序吗”）得到肯定、真实的能力介绍且**绝不触发执行**；针对具体应用的能力问句（“你能帮我打开记事本吗”）不执行，回退 DSH。 |
| 85 | `time` | 现在几点、几点了、今天几号、今天星期几、今天几号星期几、报时、日本。现在几点。、你好，现在几点 | 固定 `Asia/Shanghai`；支持 `ctx.now` 注入（函数/Date/时间戳）；回答如“下午好，现在是 16 点 51 分。”“今天是 12 月 27 日，星期日。” |
| 80 | `web` | 打开百度、打开B站、打开知乎官网、打开 github.com、百度一下杭州天气、搜索一下 杭州 天气、帮我用百度搜一下今天的新闻、日本。打开百度。 | 站点别名或真实域名/URL 才走 `openUri`；只有明确的搜索动词才走默认浏览器搜索。**“查一下…”“找一下…”不拦截**，留给 DSH。浏览器打开失败 → 显式让渡（`reason:'launch-failed'`）。 |
| 60 | `app` | 打开设置/终端/资源管理器/记事本/记事簿/笔记本/计算器/画图/画图板/浏览器/Edge/微信/WeChat/任务管理器、开微信、打开网易云音乐、关闭记事本、把计算器关了；日本。打开记事本。、嗯，那个，帮我开一下电脑上的记事本、帮我开一下电脑上的计算器吧、把电脑上的记事本关掉 | 中文别名 + 设备前缀（电脑上/里的/中的…）+ `Get-StartApps` 发现 + 静态 AUMID 兜底；关闭仍只白名单四应用。**打开类不确定情况显式让渡 DSH**（见 §7.1），不再回“没找到/没能打开”。 |

约定：所有本地 `answer` 为自然中文短句，无 emoji、无 Markdown、不含内部路径/错误码/旧项目名；单测有 `assertCleanReply` 回归（长度 ≤160 字）。`查一下杭州天气`、`今天杭州天气怎么样`、`帮我写一首诗`、`关机`、`重启电脑`、`怎么锁屏` 等保持 `handled:false` 回退 DSH；打开类让渡结果没有 `answer`。

### 3.1 语音容错：从带噪转写里找意图

SenseVoice 等 ASR 会把唤醒词、口头语、前一句噪声一起转出来（现场真实失败：“打开记事本”被转成“日本。打开记事本。”）。`src/skills/lib/text.cjs` 的 `commandCandidates(rawText, { polite? })` 把一句转写变成**按优先级排列的候选分句**，每个技能对候选逐个用原有锚定规则匹配，命中的第一个生效：

1. **先按句子切分**：`。！？；!?;\n\r`；ASCII `.` 只有后面是空白或中文时才当句界，因此 `打开 github.com`、`打开 https://example.com/a?b=1#top` 的域名/URL **不会被切坏**（URL token 内的 `? ! ;` 还会被临时遮罩保护）。`日本。打开记事本。` → 候选 `日本`、`打开记事本`；`日本. 打开记事本.`、`日本\n打开记事本`、`日本，打开记事本` 同理。
2. **整句候选优先**：每句先清洗后整句匹配，所以“嗯，那个，帮我开一下电脑上的记事本”“Siri，打开一下微信”“请帮我打开一下电脑上的笔记本，谢谢”走整句。
3. **逗号分句仅在没有疑问词时启用**：句子里含 `怎么/如何/为什么/为啥/能否/是不是/可不可以/能不能/吗/呢/什么/哪/谁/几/多少` 等时不拆逗号分句，避免“怎么，打开记事本？”被拆成命令；拆出的纯唤醒词/寒暄/礼貌尾碎片（`Siri / 你好 / 嗨 / 谢谢 / 好吗 / 好的…`）和裸动词碎片（`打开`）会被丢弃，避免更高优先级的 identity 把“Siri，打开一下微信”抢成问候、把“…，谢谢”抢成道谢。
4. **边缘清理**（`prepareText`，最多 6 轮，可处理重复唤醒词）：前导填充语（嗯/呃/额/那个/喂/哎…）、`Siri / 嘿嘿 Siri / 嗨 Siri / Hey Siri…`（重复也剥）、问候+分隔符前缀（`你好，现在几点` → `现在几点`；单独“你好”仍保留为问候）、口头话语前缀（`那就/然后/好了` 仅在紧跟命令/查询短语时剥）、礼貌前缀（请/麻烦/帮我/能不能/可以…，外加 `你帮我打开…/你打开…`）、句尾 `好吗/好不好/谢谢/谢啦/多谢…`。`可以吗/行吗` **故意不剥**——“把记事本关掉可以吗”保持疑问句，交 DSH。
5. **设备/指示词**：`电脑上的/电脑里的/电脑中的/我电脑上的/这台电脑上的/电脑上的那个` 等前缀在 app.skill 的别名查询里剥离（`打开一下电脑里的微信吧` → 微信；`打开电脑上的那个计算器` → 计算器）；“电脑管家/电脑上的程序”这类不会误剥成别的应用（`电脑` 后必须有 上/里/中）。
6. **疑问/知识句不误触发**：app.skill 仍要求命令动词在候选分句句首，且对目标做疑问词/解释性词守卫（`为什么/怎么/如何/怎样/是不是/能不能/可不可以/有没有/是什么/什么意思/什么东西/有什么用/有啥用/干嘛/干什么/怎么回事/怎么办/哪里/多少/吗$/呢$/么$` + `方法/步骤/教程/用法/技巧/区别/原因/原理/就是这样/那样/就可以/就行/即可`）。因此“怎么打开任务管理器？”“如何打开这个文件”“打开是什么意思”“你能打开电脑上的程序吗”“打开记事本有什么用”“打开记事本怎么用”“打开任务管理器的方法”“怎么，打开记事本？”“打开记事本，然后呢？”“把记事本关掉可以吗”“他打开记事本”“我昨天打开记事本”都不会执行；“打开记事本？” 这种纯标点疑问按命令容错处理（ASR 常给命令加问号）。
7. **保持锚定、不做任意子串扫描**：不搜索“文本里任意位置的打开”；只接受清洗后的整句/分句，所以陈述句、解释句、过去时句子里的“打开”不会被执行。这也是“在任意合理位置”与安全的折中。

其它技能也使用同一候选扫描：`time`（“日本。现在几点。”“你好，现在几点”）、`identity`（“日本。你好。”“嗯，那个，你能做什么？”）、`web`（“日本。打开百度。”“日本，百度一下杭州天气”）、`system`（“日本。锁屏。”）都能容忍前导噪声；`time/identity` 仍接受带问号的正常查询（“现在几点？”“你能做什么？”）。

**增强的别名**（`apps.cjs`）：记事本追加 `笔记本`；画图追加 `画图板`；关闭白名单的记事本别名同步追加 `笔记本`（仍只有四应用）。微信/Weixin/WeChat 仍**只能**由真实 `Get-StartApps` 发现（本机 `Weixin.exe - Shortcut` → `D:\Program Files\Tencent\Weixin\Weixin.exe`），没有把微信安装路径硬编码为必然存在；找不到就是让渡 DSH，而不是本地说“没找到”。

## 4. 应用启动与开始菜单发现

### 4.1 为什么所有应用都经 `explorer.exe`

Node 的 `windowsHide: true` 在 Windows 上对应 libuv 的 `UV_PROCESS_WINDOWS_HIDE`：对控制台程序加 `CREATE_NO_WINDOW`，**同时**对 GUI 程序设置 `STARTF_USESHOWWINDOW / SW_HIDE`。直接 `spawn('notepad.exe', …, { windowsHide: true })` 会得到看不见的窗口；连 `explorer.exe` 在 `windowsHide:true` 下也可能创建不可见的资源管理器窗口（“在资源管理器中显示”类实机问题均因此而起）。

所以：

- 用户可见的打开动作一律由 **explorer.exe 作为 trampoline**（GUI 子系统，本身不会创建控制台窗口）：
  - `openApp({ kind:'appId', target:'<AppID>' })` → `explorer.exe "shell:AppsFolder\<AppID>"`
  - `openApp({ kind:'uri', target:'ms-settings:' | 'ms-settings:display' | 'https://…' })` → `explorer.exe "<target>"`
  - `openUri('https://…')` → `explorer.exe "<url>"`（默认浏览器）
  - 启动 explorer 时用 `detached:true, stdio:'ignore', shell:false, unref()`，**`windowsHide:false`**（让目标窗口可见；explorer 无控制台可弹）。
- 真正需要隐藏的辅助进程仍是 `detached + windowsHide:true + stdio:'ignore' + unref`：`powershell.exe`（发现）、`rundll32.exe`（锁屏）。`taskkill.exe` 用 `windowsHide:true`、带时限、等结果。
- 所有参数都作为 argv 传给 explorer，从不经过 `cmd.exe` / `shell:true`；URL 里的 `&`、`%`、`$()` 等都只是普通字符。`openApp` 不支持 `executable` 描述（有意去除，避免再把 GUI 直接 spawn 成隐形窗口）。锁屏 `createSystem({ dryRun })` 用 `rundll32.exe user32.dll,LockWorkStation`（detached/hidden/unref），`dryRun` 只返回命令计划。

### 4.2 别名 → 启动方式映射

静态兜底均为本机（Windows 11，2026-12-27）真实 `Get-StartApps` 核对过的 AppID / 协议；同时带 `startAppNames` / `startAppIdHints` 的条目会优先使用**热缓存**中的实时发现结果（AppID 可能随安装/版本变化）。

| 说法（别名） | 静态兜底（冷缓存/干跑立即使用） | 实时发现提示 |
| --- | --- | --- |
| 设置、系统设置、windows设置、电脑设置、设置窗口 | `uri: ms-settings:`（不走发现） | — |
| 浏览器、默认浏览器 | `openUri(config.homeUrl)`，默认 `https://www.bing.com/`（不走发现） | — |
| 资源管理器、文件资源管理器、文件管理器、此电脑、我的电脑、explorer | `appId: Microsoft.Windows.Explorer` | 名称 `File Explorer` / `资源管理器` / `文件资源管理器`；AppID 含 `microsoft.windows.explorer` |
| 记事本、记事簿、笔记本、记事本应用、notepad | `appId: Microsoft.WindowsNotepad_8wekyb3d8bbwe!App` | 名称 `Notepad` / `记事本`；AppID 含 `microsoft.windowsnotepad` |
| 计算器、calculator、calc | `appId: Microsoft.WindowsCalculator_8wekyb3d8bbwe!App` | 名称 `Calculator` / `计算器`；AppID 含 `microsoft.windowscalculator` |
| 画图、画图工具、画图板、画板、paint、mspaint | `appId: Microsoft.Paint_8wekyb3d8bbwe!App` | 名称 `Paint` / `画图`；AppID 含 `microsoft.paint` |
| 终端、终端窗口、命令行窗口、命令行、windows terminal、terminal、wt | `appId: Microsoft.WindowsTerminal_8wekyb3d8bbwe!App` | 名称 `Terminal` / `Windows Terminal` / `终端`；AppID 含 `microsoft.windowsterminal` |
| Edge、Microsoft Edge、微软edge、微软浏览器、msedge | `appId: MSEdge` | 名称 `Microsoft Edge` / `Edge` / `微软edge`；AppID 含 `msedge` |
| 任务管理器、任务管理、task manager、taskmgr | 无静态兜底（AppID 是机器相关的 `AutoGenerated.{GUID}`） | 名称 `Task Manager` / `任务管理器`。本机：`Microsoft.AutoGenerated.{923DD477-5846-686B-A659-0FCCD73851A8}` |
| 微信、微信客户端、微信电脑版、WeChat、Weixin | 无静态兜底（安装路径/AppID 因人而异） | 名称 `微信` / `wechat` / `weixin` / `weixin.exe` / `wechat.exe`；AppID/文件名含 `weixin.exe` / `wechat.exe`。本机：`Weixin.exe - Shortcut` → `D:\Program Files\Tencent\Weixin\Weixin.exe` |
| 其他任意应用名（如 网易云音乐、网易云、百度网盘、Visual Studio Code、QQ） | — | 实时发现列表的泛化匹配（见 §4.3） |

当前 `homeUrl` 只有显式配置或内置默认；主进程 `config.automation.searchUrlTemplate` 默认 Bing（`https://www.bing.com/search?q={query}`），所以“百度一下杭州天气”也经配置里的搜索引擎——这是按契约使用 `ctx.config.searchUrlTemplate` 的结果；要改百度只需在配置里换模板。

### 4.3 实时发现、耗时预算与 `dryRun`

- `launcher.discoverStartApps()` 在 Windows 上以隐藏的 Windows PowerShell 5.1 运行 `Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress`（`[Console]::OutputEncoding=UTF8`、`$ErrorActionPreference='Stop'`），stdout 按 UTF-8 解析为 `[{ name, appId }]`（兼容单个对象、BOM、空输出、去重排序）。
- 缓存 TTL 5 分钟、单飞（并发调用共享同一子进程）；失败进入 4s 冷却（避免反复起 PowerShell）；有旧缓存时刷新失败继续用 stale 数据并写 warn；无缓存才抛 `ERR_DISCOVERY_FAILED`。`listApps({refresh:true})` 可强制刷新。`clearCache()` 供测试/运维。
- 后台 PowerShell 进程超时默认 **20s**：本机冷启动实测 4.0s、负载高时 9.0s、11.9s，波动明显，所以给后台留足时间。**技能等待上限与它无关**：`app.skill` 只有在没有静态兜底且缓存不热时才等待发现，等待预算为
  `min(4500ms, max(0, 本次技能超时 − 1500ms))`（`ctx.timeoutMs` 由路由器按 `timeoutMs`/`config.maxSkillMs` 注入；默认 8000 → 最多 4.5s；3000 → 最多 1.5s；≤1500 → 0ms）。
  预算耗尽即返回让渡 `{handled:false, fallbackToDsh:true, reason:'discovery-pending'}`（不朗读、不道歉），**不会触发 `SKILL_TIMEOUT`**；后台发现继续跑，完成后写入缓存，下一次请求直接命中。
  - 发现失败（无缓存）→ 让渡 `reason:'discovery-failed'`；发现成功但没有匹配 → 让渡 `reason:'app-not-found'`；多个候选 → 让渡 `reason:'app-ambiguous'`（本地不再问“你要打开哪一个”）；发现到 AppID 但 `openApp` 抛错/返回 not-ok → 让渡 `reason:'launch-failed'`。
- 别名条目的策略：
  1. `launcher.peekApps()` 是同步、无 I/O 的缓存快照（热缓存返回 `[{name, appId}]` 副本，否则 `null`；dryRun 返回 `[]`）。
  2. **有静态兜底的别名**：热缓存时用缓存里发现的 AppID（发现优先）；缓存冷/过期时**立刻用静态 AUMID** 启动并把发现只放在后台预热，绝不等 PowerShell；dryRun 的 `peekApps()=[]` 因此直接走静态兜底。
  3. **无静态兜底的别名**（微信/任务管理器）与**泛化应用名**：热缓存直接匹配 / `listApps()` 命中缓存；冷缓存按上面的预算等待。超时/失败/没有匹配都返回显式让渡（`discovery-pending` / `discovery-failed` / `app-not-found`），由 DSH 桌面 agent 用工具继续处理；本地不输出“没找到/读不到开始菜单”。
- 启动时预热：`createAutomation` 用真实默认 launcher 且非 dryRun 时，创建 600ms 后后台 `warmup()`（`timer.unref()`，失败静默记日志）；`warmup()`/`automation.warmup()` 返回 `{ok, count}` 或 `{ok:false, code}`。测试注入的 fake、`warmup:false`、dryRun 不会自动触发。
- **dryRun 是严格的**：`createLauncher({dryRun:true})` 时 `listApps()` / `discoverStartApps()` / `discoverStartApps({refresh:true})` 不发任何 OS 调用，立即返回 `[]`；`peekApps()` 返回 `[]`；`warmup()` 返回 `{ok:true,count:0,dryRun:true}`。`createAutomation({config:{dryRun:true}})` 的默认真实 launcher/system 都继承 dryRun：`openApp/openUri/closeApp/lock` 只返回执行计划、不 spawn、不写缓存。单次调用传 `{dryRun:false}` 不能关闭全局 dryRun（只允许更严格）。
- 泛化匹配规则（`apps.cjs#matchStartApp`）：先把名称/AppID 规范化（NFKC、小写、去空白/引号），依次尝试“名称等于 / AppID或 exe 基名等于 → 前缀 → 包含”。`QQ` 与 `QQ - Shortcut` 这类同名不同菜单项会自动选短名；`Visual Studio` 同时命中 2022/Code/Installer 时判为歧义并**显式让渡 DSH**（`app-ambiguous`），既不瞎选也不在本地说“找不到”。`打开 QQ` 等命中唯一目标时才本地打开。
- **安全过滤**（`apps.cjs#isDiscoverableApp`，在匹配/别名提示匹配之前执行）：含“卸载/uninstall、重置/reset preferences、内存诊断/memory diagnostic、恢复/recovery、系统还原、清理磁盘/cleanup、关机/重启/注销/睡眠、删除/format”等的条目永不参与匹配；URL/协议快捷方式（`http:`、`mailto:`、`shell:`…）与文档（`.url/.chm/.hlp/.pdf/.txt/.md/.html` 等）不是应用，也被过滤。因此本地永远不会执行“打开卸载网易云音乐”“打开 Windows Memory Diagnostic”“打开 VLC media player - reset preferences…”；它们被当作未知应用让渡 DSH（或超长目标被守卫直接拒绝），不会出现本地“没找到”答复。
- **干跑中的让渡**：`dryRun:true` 时发现恒为 `[]`，因此微信/任务管理器/泛化应用无法本地确认，会返回 `app-not-found` 让渡（主进程按既有逻辑交给 DSH）；有静态兜底的记事本/计算器/设置等仍得到即时的 dry-run 打开计划。
- `Get-StartApps` 的 AppID 因机器/语言/安装而异：本机是英文名 + AUMID 或 exe 路径（如 `网易云音乐 → D:\Program Files\NetEase\CloudMusic\cloudmusic.exe`）。静态 AUMID 仅作已核对过的兜底；热缓存发现的 AppID 优先。

### 4.4 Launcher API 速查

```js
const { createLauncher } = require('./main/automation/launcher.cjs')
const launcher = createLauncher({ dryRun:false, platform:'win32', env:process.env, logger })
```

| 方法 | 说明 |
| --- | --- |
| `openApp(descriptor, {dryRun?})` | `descriptor.kind` 只允许 `'appId'`（→ `shell:AppsFolder\<target>`）或 `'uri'`（`http/https/ms-settings:`）；`id/name` 仅回显。成功返回 `{ok:true, dryRun, action:'openApp', kind, id, name, target, command:{file,args}}` |
| `openUri(url, {dryRun?})` | 仅 `http:` / `https:`，拒绝 userinfo(`user:pass@`)、`file:`、`javascript:`、`cmd:`、`ms-settings:`（请用 openApp）等；返回同形状 `action:'openUri'` |
| `closeApp(target, {dryRun?})` | 仅白名单四应用（id/别名/显示名/`{id}`）；返回 `{ok:true, action:'closeApp', id, name, processNames, closed, attempted, ...}`；未运行/超时为 `closed:false`，不抛；非白名单抛 `ERR_CLOSE_NOT_ALLOWED`；任务无法启动抛 `ERR_CLOSE_FAILED` |
| `listApps({refresh?})` | 实时发现 `[{name, appId}]`（dryRun → 立即 `[]`，不 spawn） |
| `discoverStartApps({refresh?})` | 同 `listApps` |
| `peekApps()` | 同步热缓存快照；无 I/O；dryRun → `[]`；冷/过期 → `null` |
| `clearCache()` / `warmup()` | 清空缓存 / 后台预热（永不 throw；dryRun → `{ok:true,count:0,dryRun:true}`） |
| 只读属性 | `launcher.dryRun`、`launcher.platform` |

错误类 `LauncherError`（带 `.code`）：`ERR_INVALID_DESCRIPTOR`、`ERR_UNSAFE_URI`、`ERR_SPAWN_FAILED`、`ERR_CLOSE_NOT_ALLOWED`、`ERR_CLOSE_FAILED`、`ERR_DISCOVERY_FAILED`、`ERR_DISCOVERY_PARSE`、`ERR_UNSUPPORTED_PLATFORM`（非 Windows）。可注入项（供测试）：`spawn / execFile / platform / env / now / logger / dryRun / cacheTtlMs / discoverTimeoutMs / closeTimeoutMs / failureCooldownMs / explorerPath / powershellPath / taskkillPath / maxBuffer`。`spawn` 只用于 explorer 与 rundll32 的自分离启动；`execFile` 用于发现与 taskkill；两者都可以被 fake 替代以断言**执行计划**（参数、`detached`、`windowsHide`、`stdio`、`shell:false`、`unref()` 等）。

## 5. 安全关闭白名单

| id | 显示名 | 仅允许的进程映像名（大小写不敏感） |
| --- | --- | --- |
| `notepad` | 记事本 | `notepad.exe` |
| `calculator` | 计算器 | `CalculatorApp.exe`、`Calculator.exe`（Win11 先试第一个） |
| `paint` | 画图 | `mspaint.exe` |
| `taskmgr` | 任务管理器 | `Taskmgr.exe` |

- `closeApp(target)` 经 `findCloseEntry` 解析；传入 `{ id:'notepad', processNames:['cmd.exe'] }` 时**只取白名单自己的 processNames**，调用方给的进程名被忽略。非白名单（微信、Edge、设置、终端、资源管理器、`所有应用` 等）一律拒绝。
- 执行：`taskkill.exe /IM <whitelistName>`（**不带 `/F`**，尽量走正常关闭/保存提示），`windowsHide:true`、`shell:false`、等待结果、单次 2500ms 超时。某个映像名不存在（数值非零退出）就试下一个；超时立即停止（可能停在保存提示上，不能拖垮路由）；`closed:true` 仅在 taskkill 成功退出时返回。
- 语音回复：成功“好的，已经帮你关掉记事本了。”；未关闭“记事本现在好像没有打开，或者我没能关掉它。”；拒绝“为了安全，我只会关闭记事本、计算器、画图和任务管理器。其他应用请你手动关一下。”。
- 注意：优雅关闭对未保存的记事本/画图会弹出保存确认；用户取消或确认前进程仍在，`taskkill` 已返回成功也不代表窗口已消失。真实体验需要真机验证（§9）。

## 6. 写一个用户技能

用户技能放在 `%APPDATA%\Siri\skills\`（主进程传入 `path.join(stateDir, 'skills')`；`createAutomation` 的默认值为 `env.SIRI_STATE_DIR/skills`，否则 `%APPDATA%/Siri/skills`，再否则 `~/.siri/skills`）。目录可不存在（视为无技能）。**只有以 `.skill.cjs` 结尾的普通文件会被加载**；辅助模块（如 `lib/foo.cjs`）不当作技能。

```js
// %APPDATA%\Siri\skills\ping.skill.cjs
'use strict'

module.exports = {
  id: 'ping',                 // 必填：小写 [a-z0-9][a-z0-9._-]{0,63}
  name: '连接测试',            // 必填：非空，≤80 字
  priority: 50,               // 必填：有限数字，越大越先尝试；同分按 id 升序
  description: '示例：测试本地技能。', // 可选
  // timeoutMs: 3000,         // 可选：1..60000，不写则用 router timeoutMs（默认 8000）

  // 同步、快速、无副作用；返回 null/undefined/false 表示不匹配。
  // 抛错会被记录并跳过，不会影响其他技能。
  match(text, ctx) {
    return /^测试一下连接$/.test(text) ? { matched: true } : null
  },

  // 可以是 async；三种返回：
  //   1) { answer, speak?, data? }                             本地即答
  //   2) { handled:false }                                     弃权，继续尝试下一个命中技能
  //   3) { handled:false, fallbackToDsh:true, reason? }        显式让渡 DSH，立即终止本地链
  // 抛错/超时/返回非法结构会被路由器隔离：先尝试下一个命中技能，
  // 都不行则本地道歉（handled:true）；打开类不确定情况应自己返回第 3 种。
  async execute(ctx) {
    return {
      answer: '连接正常。',
      data: { at: ctx.now().toISOString(), timeoutMs: ctx.timeoutMs },
    }
  },
}
```

- 校验规则：`module.exports` 必须是普通对象；`id` 不能与已加载技能重复（**内置技能永远优先**，用户技能不能覆盖内置 id，重复会被跳过并记入 `stats().errors`）；`name` 非空字符串；`priority` 有限数字；`match`/`execute` 必须是函数；`description` 若有必须是字符串；`timeoutMs` 若在必须为 1..60000。
- 坏技能（语法错误、加载时抛错、缺字段、类型错误、重复 id）会被跳过并 `logger.warn`，不会让 `SkillRegistry` 构造失败；`automation.reload()` 重新读取，`stats().errors` 列出原因（含文件路径，只进内部日志/stats，不进入语音回复）。`reload()` 会清掉技能文件自身的 `require.cache`，但技能 require 的辅助模块仍在缓存里，需要重启或自行清缓存。
- 文件按名字排序加载：内置目录先于用户目录；最终路由顺序 = `priority` 降序、同分 `id` 升序。

### `ctx` 速查

| 字段 | 说明 |
| --- | --- |
| `ctx.text` | 本次去掉首尾空白后的用户文本（仅 execute 注入；match 的第二个参数是基础 ctx，没有 text/match） |
| `ctx.match` | `match()` 返回的匹配描述（仅 execute） |
| `ctx.skill` | `{ id, name, priority }`（仅 execute） |
| `ctx.timeoutMs` | 本次技能的有效超时毫秒数（仅 execute 注入；可选工作如发现等待应按它预算） |
| `ctx.config` | `{ maxSkillMs, searchUrlTemplate, homeUrl, dryRun, ...extra }` |
| `ctx.logger` | `{ info, warn, error, debug }`，永不 throw |
| `ctx.launcher` | `openApp(descriptor)` / `openUri(url)` / `closeApp(target)` / `listApps()`，以及可选的 `peekApps()/warmup()` |
| `ctx.system` | `lock()`（唯一系统动作） |
| `ctx.now()` | 返回 Date（可注入 Date/时间戳/函数；无效值回退当前时间） |
| `ctx.env` | 进程环境对象（测试可注入，仅用于读取） |
| 其他 | `extraCtx` 的所有字段（如 `ctx.source`） |

### 技能编写约定

- **匹配要克制**：疑问句（为什么/怎么/是什么/吗/？）不要抢；知识问题留给 DSH。`web` 只认确切的站点别名/域名与明确搜索动词，不认“查一下…”。`app` 对“打开…”先排除疑问词，裸“开”只对已知别名生效（“开个玩笑/开灯”回退 DSH）。
- **先容错再锚定**：新技能若要接受语音输入，建议用 `commandCandidates(rawText)` 遍历候选（或用 `prepareText` 清洗单句），不要把 `^` 锚点直接写死在未清洗的整段转写上；同时保留疑问/解释性词守卫，不要扫描任意子串。逗号分句已经会自动丢弃纯寒暄/礼貌尾/裸命令碎片。
- **本地只是快速通道**：只要目标是猜的、发现的、可能失败的外部动作（打开类），不确定就返回 `{handled:false, fallbackToDsh:true, reason}`，不要在本地说“没找到/办不成”。结果不确定时宁可让 DSH 桌面 agent 用真工具完成。不要把“失败”改成本地道歉（那是路由器对坏技能的兜底）。
- **execute 只做匹配描述里的事**，不要让 `match` 做 I/O、启动、锁屏或抛异常；不要从外部拼 `processNames` 或绕过白名单。
- 回复要**能朗读**：自然中文短句、无 emoji、无 Markdown 标记（`**`、反引号、标题、链接语法）、不泄漏本地路径/AppID/错误码/堆栈，统一称“Siri”。必要时把细节放 `data`（同样不要放路径/错误原文）。单测的 `assertCleanReply` 可直接复用（`tests/skills/_helpers.mjs`）。能力/介绍类文案要说明 **Siri 通过 DSH 回答问题、查资料**，同时列出本地直接能力（打开或关闭电脑上的应用、查时间、打开网站、搜索、锁屏、处理电脑上的事情），不要写成两套互不相干的产品。
- 需要电脑能力时只用 `ctx.launcher` / `ctx.system`，不要自行 `child_process`/`powershell`——否则绕过 dryRun、白名单与可测试性。若确有新能力，先在 `automation/` 里补安全封装。
- 不实现危险动作：不关机、不重启、不删除文件、不发送消息、不结束白名单之外的进程、不打开 `file:`/`javascript:` 等 URI。DSH 桌面 agent 预设已具备 pwsh/文件/联网工具（由 lead 配置），让渡后由 DSH 按自身工具与安全策略处理；这不是本层去执行危险动作的理由。

## 7. 路由器契约细节（给技能作者与集成者）

- `match(text, ctx)` 按 `registry.list()` 顺序逐个调用（优先级降序）。同步抛错会被隔离并记 `onError({phase:'match', skillId, code, message, ms})` + `logger.warn`，其他技能继续。
- 每个命中技能依次尝试，有效超时 = 技能自身 `timeoutMs`（若有）否则路由器 `timeoutMs`（由 `config.maxSkillMs`/创建选项决定，默认 8000，硬上限 60000）。`execute` 收到 `execCtx`：基础 ctx + `text/match/skill/timeoutMs`。
- 合法结果：普通对象。
  - 本地即答：`handled` 缺省或 `true` 时 `answer` 必须是非空字符串；`speak` 若提供必须是非空字符串；`data` 任意。
  - 显式让渡：`{handled:false, fallbackToDsh:true, reason?, data?}`；`fallbackToDsh` 若提供必须是布尔值。让渡为 `true` 时路由器**立即**返回 `{handled:false, fallbackToDsh:true, skillId, reason?, data?, ms}`，不再尝试后续候选技能，也不调用 `onError`/不视为错误。`reason` 为非空字符串时保留，否则省略；`data` 仅在提供时保留。
  - 普通弃权：`{handled:false}`（无 `fallbackToDsh` 或为 `false`）→ 继续尝试下一个命中技能；全部弃权 → `{handled:false, ms}`。
  - 裸字符串/空对象/空 answer/非布尔 `handled`/非布尔 `fallbackToDsh` 都是非法结果 → 隔离并尝试下一个。
  - `handled:true` 与 `fallbackToDsh:true` 同时出现时按本地即答处理，返回结果中不带 `fallbackToDsh`（内置技能从不组合使用；若要表达让渡请用 `handled:false`）。
- 超时或抛错：`onError` + `logger.warn`；尝试下一个命中技能；全失败则返回固定口头道歉并带 `data:{error:true, code:'SKILL_FAILED'}`。这是“技能自身失败”的兜底；内置 app/web 的打开失败都在技能内被捕获并转成显式让渡，因此不会走到道歉。`execute` 在超时后被放弃的 Promise 如果之后 reject，路由器仍挂着处理函数（测试覆盖无 `unhandledRejection`），不会冒泡。
- `onResult(result)` 对每次最终结果调用（包括无匹配、让渡和道歉），回调抛错只记日志不影响返回；`onError(info)` 每次隔离失败调用（让渡不算失败，不触发），info 为 `{phase, skillId, code, message, ms}`（`phase` ∈ `match/execute/timeout/result`），抛错同样被隔离。路由器日志只包含技能 id/阶段/错误消息/耗时，不记录用户原文；让渡记 `deferred to DSH by <skillId>: <reason> in <ms>ms`。
- 无匹配或全部弃权：`{ handled:false, ms }`（只有这两个键）。空文本不探测技能，直接 `handled:false`。
- 超时计时器在成功/失败时都会清理；路由本身不取消底层工作（例如已启动的发现会继续填缓存）。

### 7.1 `fallbackToDsh` 判定矩阵（内置技能）

| 场景 | 结果 | `reason` |
| --- | --- | --- |
| 本地已知且明确可执行（curated 别名 / 热缓存发现的唯一 AppID / 静态兜底），launcher 调用成功 | 本地即答 `{handled:true, answer:'好的，正在打开…', skillId:'app'}` | — |
| 打开目标不在别名表、发现列表也没有（`app.skill`） | `{handled:false, fallbackToDsh:true, skillId:'app'}` | `app-not-found` |
| 发现命中多个候选（如 `Visual Studio`） | 同上；不再本地反问“哪一个” | `app-ambiguous` |
| `listApps()` 报错且没有可用静态兜底（微信/任务管理器/泛化名） | 同上 | `discovery-failed` |
| 需要发现但等待预算耗尽（默认最多 4.5s；3s 预算最多 1.5s；≤1.5s 为 0） | 同上 | `discovery-pending` |
| 发现到 AppID 但 `openApp` 抛错或返回 `ok:false`（含 `打开浏览器` 的 openUri 失败） | 同上 | `launch-failed` |
| web 打开站点/搜索时 `openUri` 抛错或返回 `ok:false` | `{handled:false, fallbackToDsh:true, skillId:'web'}` | `launch-failed` |
| 打开缺目标（“打开”“打开应用”）、搜索无关键词（“搜一下”） | 本地澄清 `{handled:true, answer:'你想打开哪个应用？'/'你想搜索什么？'}`，不调用 launcher | — |
| 关闭：非白名单（微信/Edge/设置/终端/所有应用…）、未运行、无法关闭、close 抛错 | 本地安全拒绝/友好提示 `{handled:true}`，**保留、不让渡** | — |
| 疑问/知识/解释/陈述句（“怎么打开任务管理器？”“打开是什么意思”“他打开记事本”“怎么，打开记事本？”） | 技能 match 返回 null → 通常 `{handled:false, ms}`（没有任何技能的候选） | — |
| 能力问句（“你能打开电脑上的程序吗”“你可以帮我开程序吗”“你能不能打开电脑上的程序吗”） | 本地 `{handled:true, skillId:'identity', answer: 肯定介绍}`，**不执行、不让渡** | — |
| 命中技能但技能抛错/超时/返回非法结构 | 路由器隔离；全部失败 → 本地道歉 `{handled:true, answer:'抱歉，这件事我刚才没办成。…', data:{error:true, code:'SKILL_FAILED'}}` | — |

- 让渡是**正常结果**：`onError` 不触发、不朗读、不显示 `answer`；`onResult` 会收到；`logger.info` 记录原因。
- 主进程判断应保持：`const isLocal = !!(local && local.handled && local.answer)`；`false` 就交给 DSH（`fallbackToDsh:true` 与普通无匹配都适用）。如需可观测性/分支，读 `local.fallbackToDsh === true` 与 `local.reason`；**不要**对让渡结果做 TTS，也不要展示“没找到/抱歉”。
- 本地打开类已不再返回“没找到/没能打开/暂时读不到开始菜单”的语音回复；这些文案从技能中移除。关闭类的安全拒绝与“现在好像没有打开”保留。

## 8. 测试与只读真机探针

在 `D:\zjc20\Documents\computer` 下：

```powershell
node --test siri/tests/skills/*.test.mjs
# 或在 siri 目录：node --test tests/skills/*.test.mjs
```

当前基线（2026-12-27，Siri 2.1 容错/让渡更新后）：**71 项全部通过**，约 2–5s（含预算等待/晚到 rejection 的定时用例）。测试清单：

- `speech-resilience.test.mjs`（新增，9 项）：**真实失败句“日本。打开记事本。”**及“日本，/日本. /换行”变体、“嗯，那个，帮我开一下电脑上的记事本”“请帮我打开一下电脑上的笔记本，谢谢”“帮我开一下电脑上的计算器吧”“把笔记本关掉/关一下记事本/把电脑上的记事本关掉/请帮我关掉电脑上的计算器，谢谢”、重复唤醒词/问候前缀/设备短语下的微信（真实发现）、`日本。现在几点。`/`你好，现在几点`/`日本。打开百度。`/`日本。锁屏。`等其它技能容错、**23 个疑问/解释/陈述句不执行**、能力问句给肯定介绍且不执行、未知/歧义/启动失败/发现失败/预算耗尽 → `fallbackToDsh:true`（含 main 兼容判断）、URL 中 `?` 不被当句界。
- `identity.test.mjs`：新增能力问句正例（“你能打开电脑上的程序吗/你可以帮我开程序吗/能不能打开电脑上的程序吗”等）与 Siri+DSH 文案断言；`你是谁/你能做什么` 断言含 DSH、回答问题和查资料、打开或关闭电脑上的应用、查时间、打开网站、搜索、锁屏、处理电脑上的事情。
- `app.test.mjs`：未知/歧义/发现失败/超预算/启动失败改为让渡断言；安全过滤项（卸载/内存诊断/reset preferences/文档 URL）仍断言零启动，其中超长目标经守卫直接回退、其余为 `app-not-found`；关闭白名单/拒绝/未运行原文案保留。
- `web.test.mjs`：站点/域名/URL 正常打开；浏览器启动失败改为 `{handled:false, fallbackToDsh:true, skillId:'web', reason:'launch-failed'}`。
- `automation.test.mjs`：主进程契约（`registry.list()`、`config.automation` 形状、`extraCtx`）、用户技能热重载、`config.maxSkillMs` 超时、真实默认 launcher 的 dryRun 对“打开记事本/打开计算器/打开设置”的即时覆盖（微信等 discover-only 在 dryRun 为 `app-not-found` 让渡）、全技能语料（含噪声句与能力问句）与回退/让渡语料。
- `identity/time/web/system/app` 其余原有正负例、`registry.test.mjs`、`router.test.mjs`（新增让渡契约：显式让渡立即终止本地链、不咨询低优先级技能、不触发 onError、纯弃权继续、非布尔 `fallbackToDsh` 判非法、`handled:true+flag` 仍按本地即答）、`launcher.test.mjs` 均保留通过。

测试用 fake（`tests/skills/_helpers.mjs`）：`createFakeLauncher` 记录每次调用并模拟热/冷缓存（`peekApps()` + 可配置延迟/失败）、`createFakeSystem` 记录 `lock()`；launcher 单测用 fake `spawn` / `execFile` 只断言执行计划与 `unref()` 被调用，**不启动任何真实应用、不打开浏览器、不锁屏**。唯一会真实执行 OS 读取的是可选手动探针（不属于 `*.test.mjs` 通配）：

```powershell
node siri/tests/skills/live-probe.mjs
# 只读：真实 Get-StartApps（隐藏 PowerShell）+ dryRun launcher 打印每个别名/泛化匹配/关闭计划
```

探针 2026-12-27 结果：真实发现 219 个开始菜单条目，冷启动耗时随系统负载 3.8s / 9.1s（同一命令在纯 Node 直跑时 4.0s；负载下 11.9s），二次读缓存 0ms；设置、浏览器、资源管理器、记事本、计算器、画图、任务管理器、终端、Edge、微信均有正确计划；`打开卸载网易云音乐`、`打开 Windows Memory Diagnostic` 无匹配；`Visual Studio` 判为歧义。

## 9. 需要 Lead 真机验证的边界

自动化单测/干跑不启动真实应用，以下必须在打包后的 Siri 里实际确认：

1. **窗口可见性（最重要）**：真实启动“打开记事本 / 打开计算器 / 打开画图 / 打开终端 / 打开资源管理器 / 打开 Edge / 打开微信 / 打开任务管理器”，确认窗口可见、无控制台闪烁。当前 launcher 经 explorer.exe 且 explorer 用 `windowsHide:false`（原因见 §4.1）；如果这里仍看不到窗口，请记录 explorer 参数与系统版本再定备用 trampoline。
2. **打开网址/搜索**：`打开百度`、`打开 github.com`、`百度一下杭州天气` 在默认浏览器中打开正确 URL（当前主配置模板为 Bing）；`打开浏览器` 打开 `config.homeUrl`（默认 Bing 首页）。
3. **冷启动发现耗时与让渡**：机器负载下真实 `Get-StartApps` 冷启动 4–12s。`createAutomation` 默认真实 launcher 在 600ms 后后台预热（`warmup:false` 可关）；若用户在缓存就绪前说“打开微信/某个非常用应用”，本地最多等预算 `min(4500ms, 超时−1500ms)`，超时即返回 `{handled:false, fallbackToDsh:true, reason:'discovery-pending'}` 交 DSH（不会触发 `SKILL_TIMEOUT`、不会说“办不成”）；后台发现完成后再说一次即可本地即答（热缓存 0ms）。`打开记事本/计算器/画图/终端/Edge/资源管理器/设置/浏览器` 不受冷缓存影响。需要确认实际开机路径中 `main.cjs` 调用 `createAutomation` 后预热照常发生、`skills.log` 无反复 `Get-StartApps failed`。
4. **微信/任务管理器**：AppID 依赖本机开始菜单（本机微信是 `Weixin.exe - Shortcut` → `D:\Program Files\Tencent\Weixin\Weixin.exe`；任务管理器是 `AutoGenerated.{GUID}`）。若用户未在开始菜单登记/重装改名，或发现失败/歧义，本地会返回 `app-not-found / app-ambiguous / discovery-failed` 让渡，由 DSH 桌面 agent 用自己的工具继续；请真机确认 DSH 预设确实能完成这些让渡请求（例如用 pwsh/开始菜单/路径打开对应程序），而不是只回复“不能”。需要按实际机器调整 `apps.cjs` 的提示或确认过滤。
5. **安全关闭**：白名单四应用真实运行时关闭是否成功（Win11 `CalculatorApp.exe`、新版记事本 `Notepad.exe`、画图 `mspaint.exe`、`Taskmgr.exe`）；未保存的记事本/画图是否弹出保存提示、取消后回复是否为“没能关掉/没打开”；是否有 UWP 进程权限问题。
6. **锁屏**：`锁屏/锁定电脑` 通过 `ctx.system.lock()` → `rundll32.exe user32.dll,LockWorkStation`；真机确认能锁屏、解锁后 Siri 仍可用。锁屏发生在本轮 `answer` 返回前，TTS 播报“好的，正在锁屏。”可能被锁屏打断——这是可接受的已知点；如果要在锁屏前多播一句，需要主进程/TTS 层协调，纯技能层不改。
7. **退下**：identity 返回 `data.action='hide'`；当前 `main.cjs` 未消费（只显示/朗读回答）。若要真正收起面板，需要主进程在 `result.handled` 分支识别该字段。
8. **裸开机/冷启动用户即时说话**：预热 600ms 才开始、PowerShell 冷启 4–12s，极端“启动后 1 秒内说打开微信”会触发一次 `discovery-pending` 让渡（DSH 接手）；可接受，或由主进程在 `automationService.start()` 后主动 `automation.warmup()` 提前。
9. **禁用项**：本地自动化层的关机/重启/删除/发送消息**没有实现**，测试确认不会触发 OS 动作；但 DSH 桌面 agent 预设已有 pwsh/文件/联网工具，让渡后它是否能完成某个操作取决于 DSH 的工具权限与提示词/安全策略（如“打开卸载…”会被本地过滤并让渡，DSH 侧应拒绝执行卸载类危险动作——需要 lead 在 DSH 侧同样守卫）。
10. **让渡接线（main.cjs）**：必须在真实 Siri 里确认 `automation.handle` 返回 `{handled:false, fallbackToDsh:true, skillId, reason, ms}` 时进入 DSH 分支、**不播放 TTS、不展示“抱歉/没找到”**；`handled:false` 的普通无匹配也继续照旧进 DSH。可记录 `fallbackToDsh`/`reason` 做观测。另请验证身份技能的能力问句（“你能打开电脑上的程序吗/你可以帮我开程序吗”）得到肯定介绍且没有被 DSH“不能打开”回复；真实说一次“日本。打开记事本。”看是否经本地即答直接打开（依赖 ASR 输出）。

## 10. 依赖与运行时

- CommonJS + Node 内置模块（`fs/path/child_process/util/url/os`），不依赖 Electron API，因此 `node --test` 直接加载 `src/main/automation/index.cjs` 即可；Electron 主进程 `require('./main/automation')` 零额外构建。
- Windows 专属：所有真实应用发现/启动/关闭/锁屏都是 Windows 11 行为；非 `win32` 的 `createLauncher`/`createSystem` 明确抛 `ERR_UNSUPPORTED_PLATFORM`，测试覆盖。
- 日志：`logger` 可为函数或对象；router 记录 `handled by <skillId> in <ms>ms`、错误 `[router] phase failed for skillId: CODE message`；launcher 记录发现数量/失败与 stale 警告；技能只在失败时 warn（不打印用户原文）。`stats().errors` 中的 `file` 是内部绝对路径，仅用于 `skills.log`/健康接口，不进入任何 `answer`。
