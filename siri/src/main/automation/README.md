# automation

Siri 2.0 的本地自动化层（CommonJS，零第三方依赖）。完整说明见仓库根目录的 [docs/SKILLS.md](../../../docs/SKILLS.md)。

```js
const { createAutomation } = require('./automation')

const automation = createAutomation({
  config: config.automation,                     // { maxSkillMs, searchUrlTemplate, dryRun, homeUrl? }
  logger: logSkills,                             // 函数或 { info, warn, error }
  userSkillsDir: path.join(stateDir, 'skills'),  // %APPDATA%\Siri\skills
  // launcher / system / now 可注入；默认自动创建真实 Windows 实现
})

const result = await automation.handle(text, { source: 'desktop' })
// 本地即答: { handled:true, answer, speak?, skillId, data?, ms }
// 显式让渡 DSH: { handled:false, fallbackToDsh:true, skillId, reason?, data?, ms }（没有 answer）
// 普通回退 DSH: { handled:false, ms }
// main.cjs 现有 `if (local && local.handled && local.answer)` 判断即可：只有本地即答才朗读/显示，其余交 DSH。
```

返回 `{ registry, router, handle, reload, warmup, config, launcher, system }`；同时导出 `SkillRegistry`、`IntentRouter`、`createLauncher`、`createSystem`、`LauncherError`、`SystemError`、`apps`。

要点：

- 技能匹配按 `priority` 降序（内置：`system 100 > identity 90 > time 85 > web 80 > app 60`），`src/skills/*.skill.cjs` 为内置，用户技能放 `userSkillsDir`；坏技能跳过并记入 `registry.stats().errors`；`reload()` 热重载。
- 路由默认 8000ms 超时（`config.maxSkillMs`），技能抛错/超时/非法结果被隔离，全部失败则本地口头道歉；无匹配返回 `{handled:false,ms}`。
- **语音容错**：`src/skills/lib/text.cjs#commandCandidates()` 按句子/（无疑问词时的）逗号分句扫描，剥离开头噪声（如“日本。打开记事本。”）、重复唤醒词、礼貌/填充语、句尾“好吗/谢谢”、设备前缀（“电脑上的…”）；疑问/解释/陈述句（“怎么打开任务管理器？”“打开是什么意思”“你能帮我打开记事本吗”）不执行。内置 `time/identity/web/system/app` 都遍历候选分句。
- **本地只是快速通道，让渡 DSH**：打开类遇到未知应用（`app-not-found`）、歧义（`app-ambiguous`）、发现失败/等待预算耗尽（`discovery-failed`/`discovery-pending`）、launcher 失败（`launch-failed`）时返回 `{handled:false, fallbackToDsh:true, skillId, reason}`（没有 answer），显式让渡即终止本地链、不触发 `onError`；main 直接交 DSH 桌面 agent（有 pwsh/文件/联网工具）。打开类不再本地说“没找到/没能打开/读不到开始菜单”。关闭白名单的安全拒绝/未运行友好提示保留本地；打开缺目标（“打开”“打开应用”）与搜索无关键词仍本地澄清。身份技能的能力问句（“你能打开电脑上的程序吗/你可以帮我开程序吗”）给肯定、真实的 Siri+DSH 能力介绍，不执行。
- 用户可见的打开动作全部经隐藏的 `explorer.exe`（`shell:AppsFolder\<AppID>` / 协议 / URL）以 `detached + stdio:'ignore' + unref` 启动，explorer 用 `windowsHide:false`（GUI 子系统不产生控制台；传 true 会 SW_HIDE 掉窗口）。PowerShell 发现与 taskkill 仍 `windowsHide:true`。
- `Get-StartApps` 发现带 5 分钟缓存、单飞、失败冷却；`launcher.peekApps()` 是同步热缓存快照。冷缓存时 curated 应用（记事本/记事簿/笔记本/计算器/画图/画图板/终端/Edge/资源管理器/设置/浏览器）直接走已核对的静态 AUMID/协议；只有微信、任务管理器与未知应用名等待发现，预算 `min(4500ms, ctx.timeoutMs − 1500ms)`，超时即 `discovery-pending` 让渡 DSH（不再本地回“还在读取开始菜单”）。
- `createLauncher({dryRun:true})` 下发现/启动/关闭/锁屏都只返回执行计划、不产生任何 OS 调用；`createAutomation({config:{dryRun:true}})` 的默认实现继承该语义。
- 关闭只有白名单四应用：记事本 `notepad.exe`、计算器 `CalculatorApp.exe`/`Calculator.exe`、画图 `mspaint.exe`、任务管理器 `Taskmgr.exe`；`taskkill /IM`（无 `/F`，留保存提示）且调用方无法伪造进程名。不实现关机/重启/删除/发送消息。
- 测试：在 `D:\zjc20\Documents\computer` 运行 `node --test siri/tests/skills/*.test.mjs`；只读真机探针 `node siri/tests/skills/live-probe.mjs`（真实 `Get-StartApps` + dry-run 计划，不启动应用）。
