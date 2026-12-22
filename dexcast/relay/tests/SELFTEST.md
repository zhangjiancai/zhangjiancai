# DexCast relay 自测记录

- 时间：2026-10-31 00:57 ~ 01:00（Asia/Shanghai）
- 主机：Windows 10.0.26300 / Node v22.23.4
- ffmpeg：`D:\zjc20\Documents\deepseek\dexcast\relay\node_modules\@ffmpeg-installer\win32-x64\ffmpeg.exe`（N-92722-gf22fcd4483，含 libx264/lavfi/gdigrab）
- adb：`C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe`，设备 `HSX0222817001610` 已连接（`adb reverse` 实测 OK）
- 源画面：1920x1080，视频源默认 `ffmpeg`（lavfi testsrc2 30fps → libx264 ultrafast baseline -g 30 6M）

复现方式见文末。

---

## 1. 冒烟测试（默认 ffmpeg 测试图案源）

```powershell
node server.mjs --exit-after-ms=12000 --stats      # 服务端（后台）
node tests/sim-client.mjs --seconds=2              # 模拟 App
```

sim-client 关键输出：

```text
      头: magic="DX2V" version=1 codec=1 reserved=0 1920x1080  收到时间=7ms
PASS  DX2V magic  (DX2V)
PASS  DX2V version=1  (1)
PASS  DX2V codec=1 (H.264 Annex-B)  (1)
PASS  DX2V reserved=0  (0)
PASS  DX2V 宽高与配置一致  (头 1920x1080 vs 期望 1920x1080)
      码流: 3116535 字节, 126 个 TCP 数据块, 持续 1.99s, 约 12.52 Mbps, 最大块间隔 31ms
PASS  收到 H.264 码流（字节数 > 0）  (3116535 bytes)
PASS  码流不是卡死的 0 字节流  (chunks=126)
      NAL 类型统计: 1(non-IDR slice)=968, 5(IDR slice)=32, 7(SPS)=4, 8(PPS)=4
PASS  包含 SPS (NAL type 7)
PASS  包含 PPS (NAL type 8)
PASS  包含 IDR 帧 (NAL type 5)
PASS  包含非 IDR 帧/后续数据 (NAL type 1 或 5)
      SPS: profile_idc=66 level_idc=40 chroma_format_idc=1 实际画面 1920x1080
PASS  SPS 解析出的画面宽高与 DX2V 头一致  (SPS 1920x1080 vs 头 1920x1080)
PASS  编码 profile 为 baseline(66) 兼容性良好  (profile_idc=66)
PASS  数据在采集窗口内持续流入（无 >1.5s 卡死）  (最大块间隔 31ms)
PASS  采集窗口内绝大部分时间都在收数据  (1991ms / 2000ms)
PASS  控制通道连接期间无异常（未崩溃）

---------------- 自测汇总 ----------------
检查项: 17，通过: 17，失败: 0
RESULT: PASS
```

服务端日志关键行（证明头/触控/adb/优雅退出都正常）：

```text
[main] 视频: 127.0.0.1:27183  控制: 127.0.0.1:27184
[main] 源画面: 1920x1080  视频源: ffmpeg
[video] 监听 tcp://127.0.0.1:27183（DX2V 头 1920x1080）
[ctrl] 监听 tcp://127.0.0.1:27184（换行分隔 JSON）
[touch] TouchSink=log：触控事件只打日志，不注入（v1）
[src] ffmpeg 已启动 pid=25572
[adb] reverse tcp:27183 -> tcp:27183 OK
[adb] reverse tcp:27184 -> tcp:27184 OK
[ctrl] 控制客户端已连接 127.0.0.1:9575
[ctrl] hello w=1920 h=1080（源画面 1920x1080）
[ctrl] touch a=down x=100 y=200
[touch] down x=100 y=200
...（5 条 touch 全部有 [ctrl] 与 [touch] 两行日志）...
[video] 客户端已连接 127.0.0.1:9576，发送 DX2V 头 (1920x1080)
[video] 客户端 127.0.0.1:9576 断开，本次发送 3208054 字节，丢帧 0 次
[main] 开始优雅退出：--exit-after-ms
[src] 停止 ffmpeg pid=25572
[main] bye
[src] ffmpeg 已退出 code=null signal=SIGTERM（停止中）
```

结论：**PASS**（17/17）。收流速率按 2s 折算约 12.5Mbps（x264 ABR 在动态测试图案上前 2s 会超目标码率，不影响正确性）。

## 2. 接管测试（只服务最新客户端）

```powershell
node tests/sim-client.mjs --takeover
```

```text
[sim] v1 收到头 1920x1080
PASS  接管: 第一个视频客户端收到 DX2V 头
[sim] v2 收到头 1920x1080
PASS  接管: 第二个视频客户端收到 DX2V 头
PASS  接管: 旧视频客户端被服务端断开
[sim] 控制 c1 已连接
[sim] 控制 c2 已连接
PASS  接管: 旧控制客户端被服务端断开

检查项: 4，通过: 4，失败: 0
RESULT: PASS
```

服务端日志对应：

```text
[video] 新客户端 127.0.0.1:1713 接入，踢掉旧客户端 127.0.0.1:1712（协议：只发最新客户端）
[video] 客户端 127.0.0.1:1712 被新客户端踢掉，本次发送 520002 字节，丢帧 0 次
[ctrl] 控制客户端 127.0.0.1:1714 被新客户端踢掉
```

## 3. 慢客户端测试（背压丢帧 + 超时断开，不阻塞源）

服务端：`node server.mjs --no-adb --slow-client-ms=2500 --exit-after-ms=15000`
客户端：`node tests/slow-client-test.mjs --wait-ms=7000`（连上就 `pause()`，完全不读）

```text
[slow-test] 慢客户端状态: closed=true error=(none)
PASS  服务端断开了慢客户端（背压超时）  (closed=true error=null)
[slow-test] 正常客户端: 头=DX2V 1920x1080 bytes=3156386 chunks=128
PASS  慢客户端之后，新客户端收到 DX2V 头
PASS  慢客户端之后，码流仍持续到达（源未被阻塞）  (bytes=3156386 chunks=128)

检查项: 3，通过: 3，失败: 0
RESULT: PASS
```

服务端日志（关键：背压 → 丢帧 → 2500ms 超时断开 → 源继续跑）：

```text
[video] 客户端已连接 127.0.0.1:2006，发送 DX2V 头 (1920x1080)
WARN [video] 客户端 127.0.0.1:2006 出现背压，暂停发送并丢帧直到 drain
WARN [video] 客户端 127.0.0.1:2006 连续 2500ms 无法接收（慢客户端），断开
[video] 客户端 127.0.0.1:2006 断开，本次发送 245204 字节，丢帧 161 次
[video] 客户端已连接 127.0.0.1:2043，发送 DX2V 头 (1920x1080)
[video] 客户端 127.0.0.1:2043 断开，本次发送 3156386 字节，丢帧 0 次
```

## 4. `--source=screen`（gdigrab 桌面抓取）

服务端：`node server.mjs --source=screen --no-adb --exit-after-ms=7000`
客户端：`node tests/sim-client.mjs --seconds=2 --skip-control`

```text
      头: magic="DX2V" version=1 codec=1 reserved=0 1920x1080
      码流: 810005 字节, 74 个 TCP 数据块, 持续 1.97s, 约 3.30 Mbps, 最大块间隔 167ms
      SPS: profile_idc=66 level_idc=40 chroma_format_idc=1 实际画面 1920x1080
...
检查项: 15，通过: 15，失败: 0
RESULT: PASS
```

实际使用的 ffmpeg 参数：

```text
-f gdigrab -framerate 30 -i desktop
-vf scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black
-c:v libx264 -preset ultrafast -tune zerolatency -profile:v baseline -pix_fmt yuv420p -g 30 -b:v 6M -f h264 -
```

## 5. `--source=pipe`（stdin 直通；将来接 scrcpy）

用 `tests/sample.h264`（1s 1920x1080 baseline 样片，由 `tests/feed-h264.mjs` 按实时节奏循环回放）：

```powershell
node tests/feed-h264.mjs tests\sample.h264 --seconds=1 --fps=30 |
  node server.mjs --source=pipe --no-adb --exit-after-ms=8000
```

```text
（服务端日志：[src] 从 stdin 读取 H.264 Annex-B 字节流；客户端用 tests/sim-client.mjs --seconds=2）
      头: magic="DX2V" version=1 codec=1 reserved=0 1920x1080
      码流: 1265122 字节, 45 个 TCP 数据块, 持续 1.97s, 约 5.14 Mbps, 最大块间隔 55ms
      NAL 类型统计: 1=319, 5=16, 6(SEI)=2, 7(SPS)=2, 8(PPS)=2
PASS  包含 SPS / PPS / IDR
PASS  SPS 解析出的画面宽高与 DX2V 头一致
...
检查项: 17，通过: 17，失败: 0
RESULT: PASS
[feed] 循环播放，第 2 遍 ... 第 7 遍
```

服务端日志：`[src] 从 stdin 读取 H.264 Annex-B 字节流` → 正常推送；server 退出后 feed 进程因 EPIPE 自行结束。

## 6. TouchSink stub 状态

`node server.mjs --touch=adb --no-adb --exit-after-ms=5000` + sim-client：

```text
WARN [touch] TouchSink=adb：STUB 未实现，触控事件只记录、不注入。待实现: adb shell input tap/swipe（serial=HSX0222817001610）
[ctrl] touch a=down x=100 y=200
[touch] (stub adb) 将注入 down (100,200) —— 实际未执行
...（move/up 同理）
```

`--touch=win-input` 行为相同（提示待实现 PowerShell + C# SendInput 助手）。

## 7. 错误路径

```text
# 未知视频源
node server.mjs --source=nope
→ 未知视频源 --source=nope；可用: pipe, ffmpeg, screen, dex-window   (exit code 2)

# 端口被占用（已有 relay 在跑）
node server.mjs --no-adb
→ ERROR [main] 监听失败: listen EADDRINUSE: address already in use 127.0.0.1:27183（端口被占用？）   (exit code 1)
```

## 8. 进程清理检查

每次优雅退出后：`Get-Process ffmpeg` 为 **0 个**，无孤儿进程；`--exit-after-ms` 退出码 0。

---

## 复现步骤（一条命令跑全部）

```powershell
cd D:\zjc20\Documents\deepseek\dexcast\relay

# 冒烟 + 接管（复用同一个服务端，12s 后自动退出）
$log="tests\selftest-server.log"; $node=(Get-Command node).Source
$p = Start-Process -FilePath $node -ArgumentList @('server.mjs','--exit-after-ms=13000','--stats') `
  -WorkingDirectory $PWD -RedirectStandardOutput $log -RedirectStandardError "tests\selftest-server.err" -PassThru -NoNewWindow
Start-Sleep -Milliseconds 1800
node tests/sim-client.mjs --seconds=2
node tests/sim-client.mjs --takeover
Wait-Process -Id $p.Id -Timeout 30
Get-Content $log | Select-String "adb|touch|踢掉|优雅退出"

# 慢客户端
$p = Start-Process -FilePath $node -ArgumentList @('server.mjs','--no-adb','--slow-client-ms=2500','--exit-after-ms=15000') `
  -WorkingDirectory $PWD -RedirectStandardOutput "tests\selftest-slow.log" -RedirectStandardError "tests\selftest-slow.err" -PassThru -NoNewWindow
Start-Sleep -Milliseconds 2000
node tests/slow-client-test.mjs --wait-ms=7000
Wait-Process -Id $p.Id -Timeout 20

# screen 源 / pipe 源
node server.mjs --source=screen --no-adb --exit-after-ms=7000 &
node tests/sim-client.mjs --seconds=2 --skip-control
```

> 注：上面 `&` 仅为示意后台；PowerShell 里请用 `Start-Process`（见冒烟那段），否则会阻塞。
