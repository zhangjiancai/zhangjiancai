# DexCast 协议 v1

目标：把 Note20 Ultra 的 Samsung DeX 桌面，通过 PC 中继，全屏显示在 Mate X2 上，并支持在 Mate X2 上触控操作 DeX。

## 总体链路

```
Note20 Ultra (DeX)  --(Wi-Fi 无线 DeX)-->  Windows 接收端
                                                |
                              PC relay (Node.js) 抓 scrcpy H.264
                                                |
                              局域网 TCP（Wi-Fi，Mate X2 直连电脑 IP）
                                                v
                                     Mate X2 上的 DexCast App（H.264 解码 + 触控回传）
```

> 传输方式：**Mate X2 直接连电脑的局域网 IP**（默认 `192.168.31.102`，中继监听 `0.0.0.0`），
> 不需要 `adb reverse`。早期版本用过 `adb reverse`（App 连 `127.0.0.1`），现在只作为可选回退。
> 视频源固定为 1920×1080（scrcpy 抓 DeX 虚拟显示实际尺寸，App 按 DX2V 头自适应）。

## 视频通道（TCP <PC_IP>:27183）

Mate X2 的 App 作为 **TCP 客户端**连接 `<PC_IP>:27183`（PC 中继监听 0.0.0.0:27183；防火墙需放行该端口，`start-dexcast.ps1` 会自动添加规则）。


连接建立后，PC 先发送 16 字节定长头（大端）：

| 偏移 | 长度 | 内容 |
|------|------|------|
| 0    | 4    | ASCII `DX2V` |
| 4    | 1    | 版本 = 1 |
| 5    | 1    | 编码：1 = H.264 Annex-B |
| 6    | 2    | 保留 0 |
| 8    | 4    | 源画面宽（像素，u32 BE） |
| 12   | 4    | 源画面高（像素，u32 BE） |

之后是连续的 **Annex-B H.264 码流**（NAL 单元以 `00 00 00 01` 或 `00 00 01` 起始码分隔），直到连接关闭。App 端应对任意分片（SPS/PPS 与 IDR 帧可能跨 TCP 包）鲁棒地解析。

App 断线后 1 秒重连，重连成功会重新收到头部再开始解码。

## 控制通道（TCP <PC_IP>:27184）

同样是 App 作为 TCP 客户端连接 `<PC_IP>:27184`。双方均使用 **换行分隔的 JSON（UTF-8）**，每个 JSON 占一行。

App → PC：

```json
{"t":"hello","w":1920,"h":1080}
{"t":"touch","a":"down","x":100,"y":200}
{"t":"touch","a":"move","x":110,"y":210}
{"t":"touch","a":"up","x":110,"y":210}
```

- `x`/`y` 是 **源画面像素坐标**（App 负责把屏幕触摸坐标按 letterbox 显示区域换算成源坐标，并 clamp 到 `[0,w-1]/[0,h-1]`）。
- `a` 取值 `down|move|up`（可在 `move` 里带 `"down":1/0` 表示是否有手指按下，v1 先只用 down/move/up）。
- 多指 v1 暂不支持（单指即可控制桌面）。
- `{"t":"key","k":"back"}` 预留（App 返回键映射为 DeX 的 Back）。

PC → App（可选，v1 先不实现也不强求）：

```json
{"t":"hud","text":"connected"}   // 调试用状态文字
```

## App 行为要求

1. 启动即全屏（immersive，隐藏状态栏/导航栏），背景纯黑，屏幕常亮。
2. 视频按源宽高比等比缩放居中显示（letterbox），不拉伸。
3. 触摸事件实时经控制通道上报；单指滑动 = 鼠标拖拽/滚动由服务端语义决定（服务端 v1 按触摸屏注入 DeX）。
4. 视频断开时显示 "Waiting for PC..."，自动重连（视频+控制各 1s 重试）。
5. 单指双击左上角 1/6 宽度区域 = 退出 App（避免无法退出）。
6. 包名 `com.zjc.dexcast`，应用名 `DexCast`。竖屏/横屏都允许，不强锁方向（源是横屏画面时用户横握 Mate X2）。

## 端口/命令约定

- PC 中继监听 `0.0.0.0:27183`（视频）、`0.0.0.0:27184`（控制）；Mate X2 直连 `192.168.31.102:27183/27184`。
- Mate X2 上的 App 默认连接 `192.168.31.102`；可用 `adb shell am start -n com.zjc.dexcast/.MainActivity --es pc_host <IP>` 改地址（会记住）。
- 启动 App：在 Mate X2 上点 DexCast 图标，或（adb 可用时）`adb -s HSX0222817001610 shell am start -n com.zjc.dexcast/.MainActivity`
- 强制停止：`adb -s HSX0222817001610 shell am force-stop com.zjc.dexcast`
- Note20 侧（无线 adb）：`adb -s 192.168.31.158:38313 ...`；scrcpy-server 由中继自动推送到 `/data/local/tmp/scrcpy-server.jar` 并启动。
- 早期回退方式（仅调试）：`adb reverse tcp:27183 tcp:27183` + App 连 `127.0.0.1`。
