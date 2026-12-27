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
// 否则回退 DSH: { handled:false, ms }
```

返回 `{ registry, router, handle, reload, warmup, config, launcher, system }`；同时导出 `SkillRegistry`、`IntentRouter`、`createLauncher`、`createSystem`、`LauncherError`、`SystemError`、`apps`。

要点：

- 技能匹配按 `priority` 降序（内置：`system 100 > identity 90 > time 85 > web 80 > app 60`），`src/skills/*.skill.cjs` 为内置，用户技能放 `userSkillsDir`；坏技能跳过并记入 `registry.stats().errors`；`reload()` 热重载。
- 路由默认 8000ms 超时（`config.maxSkillMs`），技能抛错/超时/非法结果被隔离，全部失败则本地口头道歉（不会把命令当知识问题交给 DSH）；无匹配返回 `{handled:false,ms}`。
- 用户可见的打开动作全部经隐藏的 `explorer.exe`（`shell:AppsFolder\<AppID>` / 协议 / URL）以 `detached + stdio:'ignore' + unref` 启动，explorer 用 `windowsHide:false`（GUI 子系统不产生控制台；传 true 会 SW_HIDE 掉窗口）。PowerShell 发现与 taskkill 仍 `windowsHide:true`。
- `Get-StartApps` 发现带 5 分钟缓存、单飞、失败冷却；`launcher.peekApps()` 是同步热缓存快照。冷缓存时 curated 应用（记事本/计算器/画图/终端/Edge/资源管理器/设置/浏览器）直接走已核对的静态 AUMID/协议；只有微信、任务管理器与未知应用名等待发现，预算 `min(4500ms, ctx.timeoutMs − 1500ms)`，超时回“还在读取开始菜单”。
- `createLauncher({dryRun:true})` 下发现/启动/关闭/锁屏都只返回执行计划、不产生任何 OS 调用；`createAutomation({config:{dryRun:true}})` 的默认实现继承该语义。
- 关闭只有白名单四应用：记事本 `notepad.exe`、计算器 `CalculatorApp.exe`/`Calculator.exe`、画图 `mspaint.exe`、任务管理器 `Taskmgr.exe`；`taskkill /IM`（无 `/F`，留保存提示）且调用方无法伪造进程名。不实现关机/重启/删除/发送消息。
- 测试：在 `D:\zjc20\Documents\computer` 运行 `node --test siri/tests/skills/*.test.mjs`；只读真机探针 `node siri/tests/skills/live-probe.mjs`（真实 `Get-StartApps` + dry-run 计划，不启动应用）。
