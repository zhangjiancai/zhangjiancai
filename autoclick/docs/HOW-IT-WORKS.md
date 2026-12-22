# 抢票助手 v0 —— 验证原型说明

这是一个**可运行、可量测**的安卓原型，用来回答四个问题：

1. 无障碍服务能不能按"指定毫秒时刻"点下去？偏差多大？
2. 定时下拉刷新能不能做到？
3. "看见按钮文字再点"（智能点击）能不能落地？命中率如何？
4. 屏幕常亮/目标应用跑到后台能不能守住？

---

## 一、四个能力分别怎么实现

| 能力 | 实现方式 | 代码位置 |
| --- | --- | --- |
| 固定屏幕 | ①本应用窗口 `FLAG_KEEP_SCREEN_ON`；②服务持有 `SCREEN_DIM_WAKE_LOCK`；③监听 `TYPE_WINDOW_STATE_CHANGED`，目标包名被顶掉时记 `FOREGROUND_LOST`；④控制台"屏幕常亮"把系统屏幕超时改成 1 小时 | `TargetActivity` / `ClickService.keepScreenAwake` / `ClickService.onAccessibilityEvent` |
| 定时点击 | 单调时钟 + 粗睡到最后 8ms 自旋对齐（`PreciseTimer`），到点后用 `dispatchGesture` 注入单击；支持 `leadMs` 提前补偿 | `PreciseTimer.fireAt` / `ClickService.armClick` / `tapAt` |
| 定时刷新 | 同一套点火器排 N 次，每次注入 `Path` 从屏幕 40% 高度滑到 86%（下拉刷新手势，280ms） | `ClickService.armRefresh` / `swipeRefresh` |
| 智能点击 | 遍历 `getRootInActiveWindow()` 节点树，对 `text` / `contentDescription` 跑正则；命中后沿父链找可点击祖先 `performAction(ACTION_CLICK)`，不可点则退化为"点节点中心坐标" | `ClickService.findByKeywords` / `clickNode` / `doSmart` |

**为什么"提前补偿"是核心**：从服务发起 `dispatchGesture` 到目标应用真正收到点击并触发 `onClick`，中间要经过
无障碍服务 → system_server → InputDispatcher → 目标进程主线程，实测在模拟器上是 **几百毫秒**。
所以"10:00:00.000 才发注入"必然迟到；正确做法是 `注入时刻 = 开抢时刻 - 链路延迟`，链路延迟必须**自己量**（不同机型差很多）。

---

## 二、代码结构

```
android/
  build.ps1                     # 免 Gradle 构建：aapt2 -> javac -> d8 -> repack -> zipalign -> apksigner
  app/
    AndroidManifest.xml
    res/xml/accessibility_service_config.xml   # canPerformGestures / canRetrieveWindowContent
    assets/web/test.html                       # 靶子里 H5 那一半
    src/com/zjc/autoclick/
      MainActivity.java         # 控制台：状态、参数、手动开跑
      TargetActivity.java       # 靶子页：倒计时 + 随机四角按钮 + 下拉识别 + H5 WebView
      ClickService.java         # 无障碍服务：点火 / 注入 / 找节点 / 守护
      PreciseTimer.java         # 自旋点火的定时器
      Runner.java               # 一轮编排：等服务 -> 拉靶子页 -> 到点开火
      CmdReceiver.java          # adb 指令入口，方便自动化（v0 简化，安全上不可直接上线）
      U.java                    # 单调高精度时钟 + 统一日志
  tools/repack.py               # resources.arsc 必须 STORED，Android 11+ 才装得上
tools/
  verify.ps1                    # 批量验证：装包 -> 开无障碍 -> 校准 -> 跑 A~G 场景 -> 拉日志
  analyze.mjs                   # 解析日志，输出每轮明细与聚合统计
results/                        # 每轮一个 .log
```

所有时间戳都用**同一进程内的单调时钟**（`U.nowMs()` = 启动时墙钟 + 单调纳秒），
所以服务端"点火时刻"和靶子页"收到点击时刻"可以直接相减，不与系统改时间互相干扰。

---

## 三、构建与运行

```powershell
# 构建（需要 JDK 17 + Android SDK build-tools）
pwsh -File android\build.ps1 -Install

# 开无障碍（真机也可以手点：设置 -> 无障碍 -> 抢票助手自动点击）
adb shell settings put secure accessibility_enabled 1
adb shell settings put secure enabled_accessibility_services com.zjc.autoclick/com.zjc.autoclick.ClickService

# 一轮：8 秒后点 (539,1141)，点 3 次，每次间隔 80ms
adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
  --es cmd run --es tag T1 --ei mode 0 --ei method 0 \
  --ei tap_x 539 --ei tap_y 1141 --ei fire_in 8000 --ei repeats 3

# 智能点击：按钮文字正则匹配，找到节点的可点击祖先就点
adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
  --es cmd run --es tag T2 --ei mode 1 --ei method 1 --ei fire_in 8000 \
  --es kw "立即抢票|立即预订|立即购买|马上抢购"

# 定时刷新：启动后 2 秒开始，每 800ms 下拉一次，共 5 次
adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
  --es cmd run --es tag T3 --ei mode 0 --ei fire_in 30000 \
  --ei refresh_in 2000 --ei refresh_every 800 --ei refresh_times 5

# 看日志
adb shell cat /sdcard/Android/data/com.zjc.autoclick/files/run.log
```

参数速查：

| extra | 含义 |
| --- | --- |
| `mode` | 靶子页模式：0=按钮居中固定，1=按钮随机四角+轮换文案，2=H5(WebView) |
| `method` | 0=按坐标注入手势，1=按文字找节点直接 `performAction`，2=按文字找节点后对该节点中心注入手势 |
| `fire_in` | 相对"现在"多少毫秒后开抢 |
| `lead` | 提前补偿：实际注入时刻 = 开抢时刻 - lead |
| `kw` | 智能点击的正则 |
| `refresh_in/every/times` | 定时刷新的首次延后/间隔/次数 |

---

## 四、已知限制（v0）

- **模拟器不是真机**：本机是无 GPU 加速的 headless x86_64 模拟器，注入延迟与抖动远大于真机；
  真机数字必须实测（`tools/verify.ps1` 换到真机可直接跑）。
- **H5 / WebView 页面**：节点树里能不能拿到文字取决于 WebView 自身是否开启无障碍桥；
  纯 H5 的抢购页常常拿不到可点节点，这时只能退回"坐标 + 定时 + 多轮刷新"。
- **时钟源**：本原型用手机本地时钟。真实抢票要和**票务服务器时钟**对齐（手机时间可能偏几十毫秒到几秒）。
- **"固定屏幕"只能守不能强制**：无障碍服务无法阻止别的应用抢前台，也不能在用户手机上锁屏状态下点击。
- **合规**：多数票务平台的用户协议明确禁止自动化刷票，12306 这类还有专门的风控；账号可能被封。
  本原型只做技术验证，不建议用于真实抢票。

---

## 五、v0.2：怎么"真的"操作别的 App

### 1. 先给控件定一个"选择器"

| 选择器 | 怎么拿 | 适用 |
| --- | --- | --- |
| `viewId` | 学习模式自动抓，或 `uiautomator dump` | 同一版本 App 最稳 |
| 文字正则 | 学习模式抓 `text`，或自己写 | 文案稳定 / 要匹配多个候选（"立即抢票\|马上抢购"） |
| 坐标 | 校准后手填 | 前面都没有时的兜底 |

**学习**：填好目标包名 → 点「学习：点一下它」→ 在目标 App 里点一下要点的按钮 →
`run.log` 出现
`LEARN_CTL pkg=... cls=... text=... viewId=... bounds=... sel=text=立即抢票`
界面也会显示"已学：..."。优先级 `viewId > text > contentDescription > 坐标`。

### 2. 只在该 App 前台时才动手

服务用 `TYPE_WINDOW_STATE_CHANGED` 维护当前前台包名，每次开火前校验；
不是目标包就记 `ABORT_WRONG_APP` 并放弃这一发（v0 实测过：按 HOME 后盲点会点到桌面上）。

### 3. 自动测"注入 → 真正响应"的延迟

1. 注入前记 `SystemClock.uptimeMillis()`；
2. 目标应用真正 `onClick` 时系统发 `TYPE_VIEW_CLICKED`，其 `eventTime` 就是那一刻；
3. `eventTime - 注入时刻` 即端到端延迟，滚动 30 个样本取中位数；
4. 勾选「自动补偿」后，`lead` 就用这个中位数，注入时刻 = 目标时刻 - lead。

不需要被测应用配合，也不需要人工填数字。连点时用"在途队列"按时间先后认领回音，
避免上一发的回音被算到下一发头上。

### 4. 自定义倒数

输入框支持三种写法：

```
20:00:00.000   今天/明天最近的 20:00:00.000
+6             6 秒后
6000           6000 毫秒后
```

界面每 200ms 刷新一次倒计时，到点由服务按绝对时刻点火。

### 5. 窗口内随机间隔连点

勾「随机窗口连点」后不再是固定节奏：

- 窗口 = `[开拍 + 起点, 开拍 + 终点]`
- 次数、最小/最大间隔可调
- 算法：从随机起点开始，每次加一个随机间隔，直到跳出窗口；窗口太窄放不下就退化成均匀分布
- 每次点击都独立注入、独立算延迟，成功一次就够了

这样即使按钮晚出现几十毫秒，或者第一发被弹窗吃掉，后面几发还有机会。

### 6. adb 编排新参数

| extra | 含义 |
| --- | --- |
| `target_pkg` | 目标应用包名；留空 = 本 App 靶子页 |
| `selector` / `kw` | 文字正则 |
| `view_id` | viewId 精确匹配 |
| `method` | 0=坐标手势 1=节点直点 2=节点+手势 |
| `countdown` | 倒数写法（见上） |
| `auto_lead` | `--ez auto_lead true` 用实测中位数补偿 |
| `burst_count/burst_start/burst_end/burst_min/burst_max` | 随机窗口连点 |

示例（在系统设置里点 Storage）：

```
adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
  --es cmd run --es tag S1 --es target_pkg com.android.settings \
  --es selector Storage --ei method 1 --es countdown +5
```

自测校准（在靶子页点 6 次，自动算 lead）：

```
adb shell am broadcast -n com.zjc.autoclick/.CmdReceiver -a com.zjc.autoclick.CMD \
  --es cmd calibrate
```

### 7. 两个必须知道的系统限制

1. **后台启动 Activity 会被拦**：从广播/服务里 `startActivity` 可能静默失败（没有异常、没有日志）。
   所以自动化编排走"前台 Activity 接 autorun 指令"，并且等窗口可见（~800ms）再启动下一页。
2. **ViewGroup 不消费 `ACTION_DOWN` 就收不到 `ACTION_UP`**：自绘的可滚动/刷新容器一定要在
   `onTouchEvent` 里对 DOWN 返回 true，否则下拉手势永远识别不到。

