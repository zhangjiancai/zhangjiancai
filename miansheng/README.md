# 眠声 · MianSheng

> 把手机放在床头，用一整晚的声音，估算睡眠时长、夜醒、打鼾和卧室环境。  
> 录音不出本机；默认连整夜音频都不保存。

![眠声首页](shots/integration-home.png)

---

## 1. 这是什么

一个可以装到手机桌面、也可以在本机浏览器里直接用的 **睡眠声音日记 PWA**。

它每 100 ms 读一次麦克风，在音频线程里算响度、频带能量和过零率；每 30 秒汇总成一个「声音片段」（epoch），再用一套可解释的规则推断：

- 大概什么时候睡着、睡了多久、睡眠效率多少
- 夜里持续清醒了几次、入睡后清醒了多久（WASO）
- 打鼾占了睡眠的多大比例、大概有几段
- 呼吸频率（从声音包络的周期估计）
- 环境噪音的均值、峰值、本底和突发声
- 温度、湿度（米家温湿度计自动读），睡前光照（米家人在传感器自动读；没有就退回安卓 Chrome 的环境光传感器或手填），CO₂（手填）
- 室外天气（可选，需要你主动点一下并授权定位）

**现在还能接入 Mi Fitness 手表：手表负责深睡/浅睡/REM/清醒分期、心率和血氧，麦克风负责鼾声、体动和环境噪声，两条时间轴会在报告里对齐。**

**它不是医疗设备。** 手表分期也是消费级算法；声音本身不能独立做 N1/N2/N3/REM 分期，两者都不能诊断睡眠呼吸暂停。报告里会明确写出这一点，并把「声音估算 / 手表分期」和「你的体感」分开呈现。

### 界面

| 首页（米家+手表已连接） | 报告（手表分期 × 声音） | 守夜 |
| --- | --- | --- |
| ![首页](shots/integration-home.png) | ![报告](shots/report-watch-mobile.png) | ![守夜](shots/sleep-screen.png) |

| 历史 | 设置（数据源） |
| --- | --- |
| ![历史](shots/history-watch.png) | ![设置](shots/settings-data-demo.png) |

---

## 2. 快速开始（电脑，1 分钟）

```powershell
cd D:\zjc20\Documents\deepseek\sleep-app
.\start-sleep.cmd
```

脚本会：

1. 启动本地静态服务器（`http://127.0.0.1:8778`）
2. 用默认浏览器打开应用
3. 关掉命令窗口不会停止服务器；要停就运行 `.\stop-sleep.ps1`

也可以手动：

```powershell
npm start          # 只起服务器（同时提供米家/手表只读桥）
# 浏览器打开 http://127.0.0.1:8778/
npm test           # 22 项 Node 单元测试
node tools/check-integrations.mjs   # 检查米家温湿度计 + 人在传感器（光照）+ 手表
```

麦克风在 `localhost` 上被浏览器视为安全上下文，所以电脑上不需要 HTTPS。

---

## 3. 手机怎么用（必须 HTTPS）

手机浏览器只有在 **HTTPS** 或 localhost 下才允许麦克风。直接开电脑的 `http://192.168.x.x:8778` 是拿不到麦克风的（能看界面、不能录音、不能装到桌面）。四种可行方式：

### A. Tailscale 证书 + 本机 HTTPS 代理（推荐，本机现役方案）

```powershell
# 1) 取证书（90 天有效；过期重跑这一条就行）
tailscale cert --cert-file .certs\cert.crt --key-file .certs\cert.key zjc20250914.tail92dd7d.ts.net

# 2) 起反代：https://<Tailscale IP>:443 -> 127.0.0.1:8779
node tools/https-proxy.mjs                # 默认只绑 Tailscale IP，LAN 里的设备连不上
```

手机（在同一 tailnet 里）打开 `https://zjc20250914.tail92dd7d.ts.net/`，就可以录音、安装到桌面。  
流量只在 WireGuard 隧道里，没有公网端口。停掉：`Stop-Process -Id (Get-Content .https.pid)`。

> 为什么不用 `tailscale serve`：它需要管理台额外开启 **Serve** 这个开关（`tailscale serve` 会打印一个只能在网页上点的链接），而 **HTTPS 证书**开关是开着的，所以直接拿证书自己反代更省事。代价是证书到期要手动重取（90 天）。
> 代理默认把流量转给 `127.0.0.1:8779`；如果眠声跑在别的端口：`node tools/https-proxy.mjs --target http://127.0.0.1:8778`。

### B. Cloudflare Tunnel（临时公网 HTTPS）

```powershell
cloudflared tunnel --url http://127.0.0.1:8778
```

把输出的 `https://*.trycloudflare.com` 在手机打开。  
音频仍然只在手机里处理，隧道只负责把静态文件送过去；但这是一个公网 URL，用完就关。

### C. 部署到静态托管（会失去米家/手表）

前端本身是纯静态的，没有构建步骤。把 `index.html`、`styles.css`、`src/`、`assets/`、`manifest.webmanifest`、`sw.js` 上传到 Netlify / Vercel / Cloudflare Pages / GitHub Pages 即可。  
但 **米家温湿度计和 Mi Fitness 手表需要本机的 Node 桥 + Python 环境**，纯静态托管拿不到；这时应用会自动退回「只录声音 + 手动填环境」。

注意服务器要正确返回：

- `.js` / `.mjs` → `text/javascript`
- `.webmanifest` → `application/manifest+json`
- `sw.js` 的作用域必须是站点根或应用子目录

### D. 局域网自签名 HTTPS（手机不装 Tailscale 也能录音）

手机和电脑连同一个 Wi-Fi 时，给本机 LAN IP 签一张自签名证书，起一层 443 反代：

```powershell
pwsh -File tools\start-lan-https.ps1
# 自动取 LAN IP -> 没有匹配证书就调 tools\make-lan-cert.ps1 生成 -> 后台起 443 反代
```

手机打开 `https://<LAN IP>/`（例如 `https://192.168.31.217/`），会看到一次「连接不是私密连接」，
点「高级 → 继续前往」即可。之后页面就是安全上下文，麦克风可用。

注意：

- 自签名 = 浏览器不认这张证书，**「添加到桌面」（PWA 安装）会失败**，Service Worker 也可能不注册；适合「临时拿手机当录音机」，长期用还是 A（Tailscale）。
- 换 Wi-Fi 或 DHCP 换了 IP 后重跑一次脚本即可（脚本发现证书 SAN 和当前 IP 不匹配会自动重签）。
- 证书 5 年有效，私钥在 `.certs\lan\`（已 gitignore，别外传）。
- 443 同时只放一个进程：脚本发现已在监听会直接返回。停掉：`Stop-Process -Id (Get-Content .https.pid)`。
- 只想在局域网看界面/报告不录音，直接 `http://<LAN IP>:8778/` 就行，不用起 HTTPS。

### 安装到桌面

- Android Chrome：菜单 →「安装应用」
- iPhone Safari：分享 →「添加到主屏幕」
- 电脑 Chrome/Edge：地址栏右侧安装图标，或设置页的「安装到桌面」

安装后可以全屏打开；首次打开后 Service Worker 会缓存整个壳，之后离线也能看历史报告。

---

## 4. 一晚怎么用

1. **睡前**：手机插电，放在床头，麦克风不要被枕头/被子盖住。
2. 打开眠声，点「开始今晚」。第一次会请求麦克风权限。
3. 如果设置里显示「米家已连接」，温度/湿度/光照会自动用传感器的实时值（光照取关灯后的最低值），并每 5 分钟采样一次；CO₂ 没有传感器就留空，不会瞎编。
4. 点「开始守夜」，再把屏幕调暗，点「熄灯」进入低亮模式。
5. 早上先让 Mi Fitness 同步手表（设备 → 同步），回到眠声点「结束」；选一个晨起感觉，报告会把**手表分期**和**声音事件**对齐。

> 没有米家或手表也完全能用：应用会自动退回纯声音模式，只是把睡眠分期标记为「估算」，环境值用手填。

守夜页会申请 **Screen Wake Lock** 保持屏幕常亮，并显示电量/充电状态。  
如果手机锁屏、系统省电或别的 App 抢麦克风，浏览器可能暂停录音；报告会把这种缺口标成「未记录」并降低置信度。

守夜页右上角有「全屏」按钮（电脑上也可以按 `F`），用来隐藏浏览器地址栏；再按一次或按 `Esc` 退出。浏览器不支持网页全屏时（例如 iPhone Safari），先把应用「添加到主屏幕」，从桌面图标打开即为全屏。

---

## 5. 报告里有什么

### 睡眠

| 指标 | 怎么来的 | 备注 |
| --- | --- | --- |
| 卧床时间 | 开始到结束 | 真实墙钟时间 |
| 入睡耗时 | 开始 → 首个连续 10 分钟稳定非清醒窗口 | 安静躺着玩手机可能被误判为睡着 |
| 估算睡眠时长（TST） | 卧床 − 入睡耗时 − WASO − 早上赖床 | 不是脑电 TST |
| 睡眠效率（SE） | TST ÷ 卧床时间 | 参考 AASM 的 SE 定义，但分子是声音估算 |
| WASO | 入睡后、最终醒来前的清醒时间 | 不含最后一段赖床 |
| 持续夜醒 | 连续清醒 ≥ 5 分钟的次数 | 短暂翻身不算 |
| 打鼾占比 | 打鼾时间 ÷ 估算睡眠时间 | 不是「打鼾次数」 |
| 呼吸频率 | 1 秒响度包络的自相关周期 | 说话、风扇、宠物会干扰 |

时间线用 1 分钟一格，颜色表示「安静睡眠 / 打鼾 / 体动 / 环境声 / 清醒」。  
**没有「深睡比例」**，因为麦克风不知道脑电。

### 环境

| 指标 | 报告里的呈现 | 参考区间 |
| --- | --- | --- |
| 夜间环境噪音 | 平均 Leq、P95、峰值、本底；整夜曲线；突发声次数 | ≤ 30 dB(A)；峰值尽量 ≤ 45 dB(A) |
| 温度 | 你填写的室温 | 16–19 °C |
| 湿度 | 你填写的相对湿度 | 40–60%（常见建议 30–50%，本应用两端放宽） |
| CO₂ | 你填写的 ppm | < 1000 ppm；< 800 更好 |
| 睡前光照 | 米家人在传感器自动读（取守夜期间最低值）；没有就手填或安卓浏览器自动读 | < 5 lux |
| 室外天气 | 你主动获取的 Open-Meteo 数据 | 只作背景参考，不进环境分 |

**环境噪音会排除本人的鼾声和体动**，取安静/环境声片段；鼾声在睡眠分里单独计算。否则「打鼾越响，房间越吵」会得出荒谬结论。

### 5.1 米家：温湿度计 + 人在传感器（光照）

本地桥复用 `deskclock/gateway` 里已扫码登录的 `@eyaeya/xgg-cli`，用**云端只读**方式读两台设备：

**温湿度计**（自动发现 `miaomiaoce.sensor_ht.*`，这台是「米家智能温湿度计3」）：

- 读 `siid 3 / piid 1001` 温度、`1002` 湿度、`siid 2 / piid 1003` 电量
- 缓存 60 秒；睡前、整夜每 5 分钟采样，报告显示 min/max/avg 和传感器所在房间
- 如果温湿度计在客厅而不是卧室，报告会提醒；设置里可以关掉「米家」开关，改用手填卧室值

**人在传感器**（自动发现 `xiaomi.sensor_occupy.*` / spec 里的 `occupancy-sensor`，这台是「小米人在传感器Pro」）：

- 读 `siid 2 / piid 5` 光照（lux，0–1000）、`siid 2 / piid 1` 有人无人
- 属性必须用 `siid.piid` 而不是名字：`occupancy-status` 在这个 spec 里出现在十几个服务下，xgg-cli 会报 `CONFIG: Cloud property is ambiguous`（2026-11-15 实测）
- **睡前光照自动填入**：开始守夜时取一次，之后每 5 分钟采样并取**最低值**——先开灯躺下、再关灯，记到的才是关灯后的暗环境
- 只在能拿到光照时接管；拿不到（没人在传感器、授权过期）就退回手机环境光传感器（支持的安卓 Chrome）或手填
- 报告里会写明「睡前光照来自哪台设备、在哪个房间」；不在卧室时同样会提醒
- 设备列表（含**房间名**）缓存 10 分钟：在米家里改了房间名/设备名，最多 10 分钟自动跟上，不用重启本地服务（2026-11-15 踩过：改完房间名，服务端一直显示旧房间，因为发现结果被永久缓存了）

两台设备互不牵连：温湿度计读失败就整条失败，人在传感器读失败只让光照退回手填（`lightError` 可在 `/api/integrations` 里看到）。

**本机依赖**（都在相邻的 `deskclock` 目录里，默认自动找）：

- `deskclock/gateway/node_modules/@eyaeya/xgg-cli`（米家云登录态）
- `deskclock/venv` 里的 `mi-fitness` Python SDK
- `deskclock/runtime/watch-token.json`（Mi Fitness 扫码后的 token）

如果目录不同，复制 `integration.example.json` 为 `integration.json` 改路径；`start-sleep.cmd` 启动时会打印「米家 已配置 / 手表 已配置」。设备 DID 也可以钉死：`mijia.sensorDid`（温湿度计）/ `mijia.lightDid`（人在传感器），或环境变量 `MIJIA_SENSOR_DID` / `MIJIA_LIGHT_DID`。

米家云授权过期时（设置页会显示错误）：

```powershell
cd D:\zjc20\Documents\deepseek\deskclock\gateway
npx xgg cloud login
```

用米家 App 扫码；这次只刷新云授权，不需要网关 6 位码。

### 5.2 Mi Fitness 手表

米家 App 的设备列表里看不到手表的睡眠数据——它在 **Mi Fitness（小米运动健康）云**里，中枢网关也没有健康数据节点。公开的 `mi-fitness` SDK 只提供「亲友」接口，读自己的 UID 会报 `FamilyMemberNotFound`。这里改为直接调用 Mi Fitness App 使用的自身数据端点：

```text
POST https://hlth.io.mi.com/app/v1/data/get_fitness_data_by_time
{ "start_time": ..., "end_time": ..., "key": "sleep" }
```

只读，返回的 `items` 状态映射经实测校准为：**2=深睡，3=浅睡，4=REM，5=清醒**。  
token 来自已有的扫码登录文件 `deskclock/runtime/watch-token.json`；Node 只把归一化后的记录给前端，token 不进入浏览器。

重新授权（token 过期时）：

```powershell
cd D:\zjc20\Documents\deepseek\deskclock
.\venv\Scripts\python.exe tools\watch_login.py
```

用米家/小米账号扫码，二维码写到 `runtime\watch-qr.png`，token 写到 `runtime\watch-token.json`。

本机实测：米家温湿度计 3 能读到温度/湿度/电量；小米人在传感器Pro 能读到光照（lux）和有人无人；Mi Fitness 能返回最近一周 8 条睡眠记录（含分段）。最近一条记录已成功用于融合测试。

**融合规则**：

- 手表记录与录音至少重合 **3 小时**，且覆盖录音 ≥50%，才会进入报告
- 手表覆盖整段睡眠 ≥80% 时，用整条手表记录（睡眠时长/效率/夜醒/分期）
- 否则只用重合段，避免把没录到的睡眠算进来
- 打鼾分钟数仍来自麦克风；`打鼾占比 = 声音鼾声分钟 / 手表睡眠时长`
- 报告会画出两条对齐的条：上排手表分期，下排声音事件

> 目前手表记录来自你这台机器的 Mi Fitness token；token 过期时在设置页点「手表授权 / 同步说明」，按命令重新扫码。手表不会实时上传，早上先在 Mi Fitness 里同步一次。

---

## 6. 评分模型

睡眠参考分 100 分，五块相加：

| 分块 | 权重 | 规则（简化） |
| --- | --- | --- |
| 时长 | 30 | 7.5 小时左右满分；< 6 小时明显扣分；长期 > 9 小时轻微扣分 |
| 睡眠效率 | 25 | 90% 以上满分，60% 以下 0 分，中间线性 |
| 连续性 | 20 | WASO > 20 分钟开始扣，夜醒 > 1 次开始扣 |
| 打鼾 | 15 | 打鼾占比 ≤ 5% 满分，≥ 40% 为 0；连续 > 10 分钟额外扣 2 |
| 环境 | 10 | 环境分 × 10% |

等级：90+ 睡得很好 / 80+ 整体不错 / 70+ 还算平稳 / 55+ 有些吃力 / 其余需要照顾。  
分数用来和自己比，不用来和别人比。

**置信度**：

- `high`：≥5 小时、覆盖率 ≥85%、削波 <0.2%
- `medium`：3–5 小时，或偶有缺口
- `low`：<3 小时、明显缺段、麦克风几乎无声
- 记录 <30 分钟不给分

---

## 7. 声音处理链路

```
麦克风
  └─ AudioWorklet（音频线程，10 Hz）
       ├─ RMS / 峰值 / 削波
       ├─ 40–300 Hz、300–2 kHz、2–7 kHz 三段带通能量（两级 biquad）
       ├─ 过零率
       └─ 可选：8 kHz / 16-bit PCM 小块（用于事件片段）
            ↓
主线程 OnlineFeatures
  ├─ 1 秒聚合：dBFS、dB(A)、频带占比、ZCR、稳态检测
  ├─ 逐秒分类：安静 / 打鼾 / 体动 / 环境声
  ├─ BreathEstimator：60 秒包络自相关 → 呼吸周期
  ├─ EventTracker：连续 ≥4 秒鼾声 / ≥1 秒体动 / ≥4 秒环境声
  └─ EpochAggregator：30 秒汇总（AASM 风格窗口）
       ↓
analyzeNight()
  ├─ 5-epoch 平滑、入睡窗口、WASO、夜醒、最终醒来
  ├─ 环境声学统计（排除鼾声/体动）
  └─ 时间线 / 构成 / 噪声序列 / 呼吸序列
       ↓
scoring.js → 睡眠分 + 环境分 + 建议
```

### 打鼾与「空调低频」怎么区分

只看低频能量会把空调、冰箱、风扇全判成鼾声。这里加了两道约束：

1. **呼吸周期**：鼾声包络以 6–30 次/分起伏；稳态低频没有。
2. **稳态检测**：最近 3 秒的 dB 标准差 < 0.8，且低频占比高，就按环境声处理，不判鼾声。

合成信号测试里，纯 100 Hz 稳态低频只在前 2 秒过渡期被误判，之后正确归为环境声。

### 手机麦克风的局限

手机麦克风不是声级计。默认把 `dBFS + 95` 当作估算 dB(A)，实际灵敏度因机型、保护壳、距离而变。  
设置里有「声压校准偏移」，如果你有参考声级计，可以把读数对齐；没有就只看趋势，不要拿绝对值做工程判断。

---

## 8. 隐私与数据

- 没有账号、没有第三方后端、没有分析 SDK。
- 音频特征、报告、设置存在浏览器 **IndexedDB**（数据库名 `miansheng-db`）。
- 默认不保存整夜音频，连片段都不存。
- 打开「保留声音片段」后，只保存事件附近几秒的 **8 kHz / 16-bit WAV**，最多 8 段，仍然只在本机。
- 外部请求只有两类：
  1. 你主动点「室外天气」并允许定位时，把经纬度发给 **Open-Meteo**；
  2. 本地 Node 桥只读米家云（温湿度计）和 Mi Fitness 云（手表睡眠）。
- 小米 token 存在本机文件（`watch-token.json` / xgg 会话），不进入浏览器、不经过任何第三方服务器。
- 导出 JSON 由你决定存到哪里；清空全部会删除报告、片段和未完成记录，保留设置与授权文件。

> 提醒：清除浏览器站点数据、卸载 PWA、换手机都可能让 IndexedDB 消失。重要记录请导出 JSON。
> 手机通过 Tailscale/HTTPS 访问时，拿到链接的设备也能读这些记录；不要把带 token 的链接外传。

> 提醒：清除浏览器站点数据、卸载 PWA、换手机都可能让 IndexedDB 消失。重要记录请导出 JSON。

---

## 9. 已知限制（请先读）

1. **没有手表时不能做睡眠分期。** 没有 EEG/EOG/EMG，声音无法独立区分 N1/N2/N3/REM；报告只给「估算」，不展示假的「深睡比例」。
2. **手表分期是消费级算法。** 它比声音靠谱得多，但仍不是 PSG；不同固件/算法的深浅睡定义会有差异。
3. **安静地醒着 ≠ 睡着。** 如果你躺着不动、不发出声音，声音无法知道你是醒是睡；没有手表时入睡潜伏期可能偏短。
4. **打鼾 ≠ 呼吸暂停。** 本应用不检测呼吸暂停/低通气，不能筛查 OSA。打鼾伴憋气、憋醒、晨起头痛或白天嗜睡，请就医。
5. **同床者会混入。** 伴侣的鼾声、宠物、窗外人声都可能被算进你的记录。
6. **锁屏/后台可能停。** 浏览器不是原生录音机；请插电、保持屏幕常亮。iOS 限制通常比 Android 严格。
7. **声压绝对值不保证。** 未经声级计校准的 dB(A) 只能看趋势。
8. **CO₂ 仍要手动填。** 温度、湿度、睡前光照可以由米家设备自动来（温湿度计 + 人在传感器）；CO₂ 没有对应设备时不会瞎编，报告显示「未记录」。
9. **手表依赖云和 token。** Mi Fitness 的自身数据接口是未公开接口，App 更新、token 过期或账号地区变化都可能失效；失效时只影响手表融合，声音功能照常。
10. **片段不是证据。** 8 kHz 只够听清鼾声/环境声，不适合做司法或临床录音。

---

## 10. 测试与验证

### Node 单元测试（22 项）

```powershell
npm test
```

覆盖：分帧与频带、15 次/分呼吸估计、鼾声识别、体动、稳态低频误判、整晚聚合、睡眠/清醒推断、评分区分度、环境阈值、WAV 头、PCM 裁剪、**手表匹配/分期映射/融合**，以及顶栏与守夜页的全屏入口。

最近一次结果：**22/22 通过**（含人在传感器的光照/有人无人解析、报告里的光照来源）。

### 浏览器内自检（9 项）

打开：

```
http://127.0.0.1:8778/?selftest=1
```

页面会跑合成信号并显示 PASS/FAIL，结果同时挂在 `window.__selftestResult`。  
最近一次：**9/9 通过**（稳态低频误判 2 秒，在容忍范围内）。

离线壳也验证过：Service Worker 缓存完成后断网，首页和示例报告仍能正常打开。

### 米家 / 手表联通性

```powershell
node tools/check-integrations.mjs
```

它会真实读取一次温湿度计、人在传感器（光照）和最近 7 天手表睡眠，输出：

```json
{
  "ok": true,
  "mijia": { "temperatureC": 15.7, "humidity": 72, "battery": 100 },
  "light": { "name": "小米人在传感器Pro", "room": "Living room", "lux": 32, "occupied": false },
  "watch": { "day": "2026-11-15", "durationMin": 359, "stages": { "deep": 74, "light": 179, "rem": 106, "awake": 3 } }
}
```

实测成功：米家温湿度计 3 返回温度/湿度/电量，小米人在传感器Pro 返回光照 32 lux + 无人；Mi Fitness 返回最近一周的睡眠记录，`items` 状态与汇总字段一一对应。

### 假麦克风端到端

Chrome 可以拿一个 WAV 当麦克风输入：

```powershell
# 生成 95 秒测试音频：安静→鼾声→翻身→安静→鼾声→低频
node tools/make-fixture.mjs

$env:CDP_FLAGS='--use-fake-device-for-media-stream|--use-fake-ui-for-media-stream|--use-file-for-fake-audio-capture=D:\zjc20\Documents\deepseek\sleep-app\tests\fixtures\night-demo.wav'
node tools/cdp.mjs "http://127.0.0.1:8778/?e2e=1&epoch=5" "JSON.stringify(window.__miansheng.state.session)" "shots/e2e.png" 390 844 50000
```

实测 47 秒：

- `mode: worklet`，473 帧，9 个 5 秒 epoch
- 鼾声事件 `14–45 s`，峰值 75 dB(A)，持续 31 秒
- 45 秒后进入体动，实时状态切到「翻身 / 体动」
- 结束后可以正常生成报告

> 说明：`?e2e=1&epoch=5` 是为了测试把 epoch 从 30 秒缩短到 5 秒；正常使用不要带这个参数。

---

## 11. 目录结构

```
sleep-app/
├─ index.html               # 应用壳
├─ styles.css               # 视觉系统
├─ manifest.webmanifest     # PWA
├─ sw.js                    # 离线缓存
├─ src/
│  ├─ app.js                # 路由、录音会话、弹窗
│  ├─ views.js              # 首页/报告/历史/设置渲染
│  ├─ audio-engine.js       # getUserMedia + AudioWorklet（含 fallback）
│  ├─ audio-worklet.js      # 音频线程特征提取
│  ├─ features.js           # 秒级聚合、分类、事件
│  ├─ dsp.js                # biquad、分帧、呼吸自相关
│  ├─ analysis.js           # 入睡/夜醒/时间线/环境统计
│  ├─ scoring.js            # 睡眠分、环境分、建议
│  ├─ fusion.js             # 手表分期 × 声音事件对齐
│  ├─ integrations.js       # 本地桥 HTTP 客户端
│  ├─ storage.js            # IndexedDB
│  ├─ weather.js            # Open-Meteo
│  ├─ demo.js               # 示例报告（含示例手表数据）
│  ├─ charts.js             # SVG 图表
│  ├─ icons.js              # 内联图标
│  ├─ wav.js                # WAV 编码/裁剪
│  └─ selftest.js           # 浏览器内自检
├─ tools/
│  ├─ serve.mjs             # 静态服务器 + /api 数据桥
│  ├─ https-proxy.mjs       # Tailscale 证书 + 本机 HTTPS 反代（手机录音用）
│  ├─ mijia.mjs             # 米家云只读桥（温湿度 + 人在传感器光照）
│  ├─ watch.mjs             # Mi Fitness 睡眠桥（Node 侧）
│  ├─ watch_bridge.py       # 自身睡眠端点 + 归一化
│  ├─ check-integrations.mjs # 一键联通检查
│  ├─ cdp.mjs               # CDP 截图/求值
│  ├─ make-icons.mjs        # 生成 PNG 图标
│  └─ make-fixture.mjs      # 生成假麦克风 WAV
├─ tests/
│  ├─ core.test.mjs         # 声音/评分/分析
│  ├─ fusion.test.mjs       # 手表匹配/分期/融合
│  └─ mijia.test.mjs        # 人在传感器读数解析
├─ integration.example.json # 可选：自定义桥路径
├─ assets/                  # 图标
├─ shots/                   # 截图
├─ start-sleep.cmd / .ps1
└─ stop-sleep.ps1
```

---

## 12. 参考与依据

这些不是「本应用经过临床验证」的意思，而是评分/阈值/术语的公开依据：

- **AASM Sleep Scoring Manual** — 30 秒 epoch、WASO、觉醒/睡眠效率等术语  
  <https://aasm.org/clinical-resources/scoring-manual/>
- **WHO Environmental Noise Guidelines for the European Region (2018)**  
  <https://www.who.int/europe/publications/i/item/9789289053563>
- **WHO Community Noise Guidelines (1999)** — 卧室 LAeq 30 dB / LAmax 45 dB  
  <https://www.who.int/docstore/peh/noise/guidelines2.html>
- **Sleep Foundation — Best Temperature for Sleep**  
  <https://www.sleepfoundation.org/bedroom-environment/bedroom-temperature>
- **Sleep Foundation — Humidity and Sleep**  
  <https://www.sleepfoundation.org/bedroom-environment/humidity-and-sleep>
- **Sleep efficiency 定义（NCBI Bookshelf）**  
  <https://www.ncbi.nlm.nih.gov/books/NBK615171/table/table16/>
- **End-to-End Sleep Staging Using Nocturnal Sounds from Microphone Chips for Mobile Devices**  
  *Nature and Science of Sleep*, 2022  
  <https://www.tandfonline.com/doi/full/10.2147/NSS.S361270>
- **Definition of the snoring episode index…** *Scientific Reports*, 2022  
  <https://www.nature.com/articles/s41598-022-10934-1>
- **Open-Meteo**（天气，无 API key）  
  <https://open-meteo.com/>
- **MDN: AmbientLightSensor**（部分安卓浏览器可用）  
  <https://developer.mozilla.org/en-US/docs/Web/API/AmbientLightSensor>
- **MDN: Screen Wake Lock API**  
  <https://developer.mozilla.org/en-US/docs/Web/API/Screen_Wake_Lock_API>
- **Mi Fitness 自身睡眠端点（非官方逆向，参考实现）**  
  <https://github.com/binglua/mi-fitness-mcp-cn>
  > 这是未公开接口。只用于读取自己账号的数据；小米 App/服务更新可能让它失效。
- **小米运动健康开放平台（官方，需注册开发者应用）**  
  <https://dev.mi.com/xiaomihyperos/documentation/detail?pId=2333>

---

## 13. 后续可以加什么

- 原生 Android/iOS 壳（解决锁屏/后台录音限制）
- 米家 CO₂ 传感器自动填入（温湿度、光照已由温湿度计和人在传感器覆盖）
- Health Connect / Apple Health 作为手表的备用数据源
- 连续多晚的趋势归因（咖啡因、酒精、运动、月经周期）
- 打鼾片段的人工标注，回灌校准分类器
- 伴侣/宠物声源分离
- 呼吸暂停的探索性指标（必须明确标注非诊断，且需要专业验证）

---

*眠声 1.1 · 本地优先。夜晚是你的，数据也是。*
