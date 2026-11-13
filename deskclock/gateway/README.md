# 米家联动（中枢网关极客版）

这里放的是「时钟 ↔ 米家」的本地联动脚手架，走小米中枢网关的极客版协议，
**不经过公网、不需要米家云账号**。协议实现用的是
[`@eyaeya/xgg-cli`](https://www.npmjs.com/package/@eyaeya/xgg-cli)（WebSocket 加密二进制）。

> 现状：工具链已装好、网关已定位，**卡在 6 位动态码**这一步（只能由你在米家 App 里看）。
> 拿到码、跑通 `dump` 之后，下面第 3 步的联动才能真正落地。

---

## 1. 定位网关

你这台机器上实测到的地址是 **`http://192.168.31.110/`**（米家自动化极客版的登录页）。

如果哪天换了 IP，两个办法找：

```powershell
# a) 从浏览器最近访问记录里找（只筛极客版/米家相关）
python tools\find-gateway-url.py

# b) 直接在米家 App：中枢网关 -> 右上角 ... -> 自动化极客版，页面上会显示地址和登录码
```

## 2. 扫码登录（推荐：用向导页）

托盘图标 →「连接米家…」，或直接打开 **`http://127.0.0.1:7781/mijia`**。

三步：手机米家 App 扫码 → 列出家里设备 → 选一台绑定中枢网关。
页面会自动轮询、二维码过期自动换新，还会通过云端**自动取 6 位码**，不用你手抄。

命令行等价方案（二维码/验证码要自己在终端里看）：

```powershell
pwsh -File tools\gateway-login.ps1 -Code 123456
```

脚本做三件事：`xgg login` 建会话（存在 `~/.xgg/session.json`）→ `xgg status` 探活
→ `xgg dump` 把设备/规则/变量导出到 `gateway/inventory.json`。

## 3. 联动怎么接（已落地）

**✅ 已接通「房间有人 → 时钟亮度」**：用 `小米人在传感器 Pro`（did `931183684`，siid 2 / piid 1）
只读轮询，驱动时钟亮度下限。配置在时钟设置页「房间联动（米家）」里改，见
[主 README 的房间联动一节](../README.md#房间联动米家人在传感器)。

家里这台网关下共 31 台设备，可用的信号源：

| 设备 | model | 可读信号 |
| --- | --- | --- |
| 小米人在传感器Pro | `xiaomi.sensor_occupy.p1` | 有人/无人、光照度(lux)、分区(A-1..B-16) |
| 门窗传感器 ×3 / 门 | `isa.magnet.dw2hl` | 开/关 |
| 米家台灯1S / 灯泡 ×2 | `yeelink.light.lamp27` / `mbulb3` | 开关、亮度、色温 |
| 智能插座 ×4 | `cuco.plug.v3` | 开关、功率 |
| 温湿度计3 | `miaomiaoce.sensor_ht.t9` | 温度、湿度 |

> 读设备用 `xgg cloud device get --did <did> --siid <n> --piid <n>`（只读）。
> 如果要**写**设备（比如时钟进入睡眠亮度时把台灯调暗），那是改你的设备状态，需要你点头再做。

### 为什么不用「极客版规则 + 变量」

`xgg` 不提供通用的设备属性实时流，官方推荐的观察路径是「在极客版里建一条规则把设备值写进变量，
再 `xgg variable watch --follow`」。那样延迟更低（本地、事件驱动）、不依赖米家云，`--interval-ms` 也能省掉。
但它要往你的网关里写规则，所以默认没做。要切过去随时可以。

## 4. 为什么手表还没接上

Redmi Watch 的睡眠/心率数据在**小米运动健康云**里，中枢网关完全看不到，
极客版也没有读健康数据的节点。要让时钟「按你真实入睡时间变暗」，只能走米家云 API
（`mijiaAPI` / `mi-fitness`，扫码登录一次）。

两条路不冲突：网关负责人和灯，云负责人和手表。

## 常用命令

```powershell
cd gateway

npx xgg status                 # 会话是否还活着
npx xgg dump                   # 重新导出清单
npx xgg rule list --pretty     # 看极客版里已有的自动化
npx xgg api /api/getDevList --pretty   # 原始 JSON-RPC，排障用
npx xgg logout                 # 断开并删除会话
```

> 动态码只能用一次；会话过期（或网关重启）后重新拿码跑一次 `gateway-login.ps1`。
