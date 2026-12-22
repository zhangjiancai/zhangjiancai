# DexCast 常驻服务：让 Mate X2「随时打开就连接」Note20 的 DeX
#
# 工作方式（状态机，常驻后台）：
#   IDLE    : 在 27183 端口"守门"等 Mate X2 App 发起 TCP 连接（App 默认连 PC 局域网 IP）
#   WARMING : 被触发后 -> 确认 adb -> 启动 Windows 无线显示接收端 -> 唤醒/解锁 Note20
#             -> 触发无线 DeX -> 启动中继 -> 等就绪
#   ACTIVE  : 中继在跑，Mate X2 已连上看 DeX；监控连接数，App 关掉后空闲一段时间自动收起
#   TEARDOWN: 关中继 -> 关接收端（DeX 断开）-> Note20 恢复普通手机 -> 回到 IDLE 继续守门
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File dexcast-service.ps1                # 前台调试
#   powershell -ExecutionPolicy Bypass -File dexcast-service.ps1 -IdleTeardownSec=90
# 安装为开机自启：install-dexcast-service.ps1
#
# 注意：Mate X2 的 App 用「默认 PC IP」连接；电脑 IP 变了需要更新 App（启动脚本/安装脚本会同步）。

param(
    [switch]$Foreground,
    [int]$IdleTeardownSec = 90,     # App 断开后多少秒收起 DeX（0=永不收起）
    [int]$WarmTimeoutSec = 150,     # WARMING 阶段最长等待
    [string]$LogFile = ''
)

$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
# Portal-managed defaults (only used when a parameter was not passed explicitly).
# The Dock portal writes portal-settings.json next to this script.
$portalSettings = Join-Path $Root 'portal-settings.json'
if (Test-Path -LiteralPath $portalSettings) {
  try {
    $ps = Get-Content -LiteralPath $portalSettings -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $PSBoundParameters.ContainsKey('IdleTeardownSec') -and $null -ne $ps.idleTeardownSec) { $IdleTeardownSec = [int]$ps.idleTeardownSec }
    if (-not $PSBoundParameters.ContainsKey('WarmTimeoutSec') -and $null -ne $ps.warmTimeoutSec) { $WarmTimeoutSec = [int]$ps.warmTimeoutSec }
  } catch { }
}
$Adb = 'C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe'
$Note20 = '192.168.31.158:38313'
$MateX2Wifi = '192.168.31.226:5555'
$MateX2Ip = '192.168.31.226'
$RelayDir = Join-Path $Root 'relay'
$RelayOut = Join-Path $RelayDir 'dexcast-relay.log'
$RelayErr = Join-Path $RelayDir 'dexcast-relay.err.log'
$ReceiverAumid = 'Microsoft.PPIProjection_cw5n1h2txyewy!Microsoft.PPIProjection'
$VideoPort = 27183
$ControlPort = 27184
if (-not $LogFile) { $LogFile = Join-Path $Root 'dexcast-service.log' }

$script:state = 'IDLE'
$script:gatekeeper = $null
$script:relayProc = $null
$script:lastAdbCheck = [datetime]::MinValue
$script:lastDexCheck = [datetime]::MinValue
$script:dexDisplayId = -1
$script:dexMissCount = 0
$script:lastIdleLog = [datetime]::MinValue

function Log([string]$Msg) {
    $line = ("[{0:yyyy-MM-dd HH:mm:ss}] [service:{1}] {2}" -f (Get-Date), $script:state, $Msg)
    if ($Foreground) { Write-Host $line }
    try { Add-Content -Path $LogFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue } catch { }
}

function Test-Port([int]$Port, [int]$TimeoutMs = 300) {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { $client.Close(); return $false }
        $client.EndConnect($iar); $client.Close()
        return $true
    } catch { return $false }
}

# 带超时的 adb 执行器：adb 卡死时不会把整个服务拖住（node adb-run.mjs 实现）
$AdbRun = Join-Path $RelayDir 'adb-run.mjs'
function Adb([string[]]$AdbArgs, [int]$TimeoutMs = 8000) {
    try {
        $argv = @($AdbRun, $Adb, "$TimeoutMs") + $AdbArgs
        $out = & node @argv 2>&1 | Out-String
        return $out
    } catch { return '' }
}

function Test-DeviceAlive([string]$Serial) {
    $devices = Adb @('devices')
    return ($devices -match [regex]::Escape($Serial) + '\s+device')
}

function Ensure-AdbNote20([switch]$Force) {
    if (-not $Force -and ((Get-Date) - $script:lastAdbCheck).TotalSeconds -lt 15) { return (Test-DeviceAlive $Note20) }
    $script:lastAdbCheck = Get-Date
    if (Test-DeviceAlive $Note20) { return $true }
    Log 'Note20 无线 adb 断开，重连中...'
    Adb @('connect', $Note20) | Out-Null
    Start-Sleep -Milliseconds 800
    if (Test-DeviceAlive $Note20) { Log 'Note20 无线 adb 已重连'; return $true }
    # 端口可能因 Note20 重启/重开无线调试而变：用 mDNS 找新地址并自动更新
    try {
        $mdns = Adb @('mdns', 'services')
        $m = [regex]::Match($mdns, '_adb-tls-connect\._tcp\s+(\d+\.\d+\.\d+\.\d+:\d+)')
        if ($m.Success) {
            $addr = $m.Groups[1].Value
            if ($addr -ne $Note20) {
                Log ("mDNS 发现 Note20 新 adb 地址 {0}，自动更新..." -f $addr)
                Adb @('connect', $addr) | Out-Null
                Start-Sleep -Milliseconds 800
                if (Test-DeviceAlive $addr) { $script:Note20 = $addr; Log 'Note20 无线 adb 已重连（新端口）'; return $true }
            }
        }
    } catch { }
    Log 'Note20 无线 adb 仍不可用（检查 Note20 无线调试/同 Wi-Fi）'
    return $false
}

# ---------------------------------------------------------------- Windows 接收端
Add-Type -Namespace DexCast -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
'@ -ErrorAction SilentlyContinue

# UWP 的窗口用 UIA 有时找不到（ApplicationFrameWindow 挂在 ApplicationFrameHost 下），用 EnumWindows 最稳
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DexCastWinFind {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
    public static IntPtr FindWindowByTitle(string title) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(h, sb, 512);
            if (sb.ToString() == title) {
                StringBuilder cb = new StringBuilder(256);
                GetClassName(h, cb, 256);
                if (cb.ToString() == "ApplicationFrameWindow") { found = h; return false; }
                if (found == IntPtr.Zero) { found = h; }
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
'@ -ErrorAction SilentlyContinue

function Find-ReceiverWindow {
    try { return [DexCastWinFind]::FindWindowByTitle('Wireless Display') } catch { return [IntPtr]::Zero }
}

function Ensure-Receiver {
    $hwnd = Find-ReceiverWindow
    if ($hwnd -eq [IntPtr]::Zero) {
        # 进程残留但窗口没了（DeX 断开后 UWP 可能把窗口关掉）→ 先杀掉重新拉起
        $proc = Get-Process -Name 'Receiver' -ErrorAction SilentlyContinue
        if ($proc) {
            Log '接收端进程残留但窗口不见了，重启接收端...'
            $proc | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 800
        }
        Log '启动 Windows 无线显示接收端...'
        Start-Process 'explorer.exe' -ArgumentList "shell:AppsFolder\$ReceiverAumid"
        for ($i = 0; $i -lt 60 -and $hwnd -eq [IntPtr]::Zero; $i++) {
            Start-Sleep -Milliseconds 500
            $hwnd = Find-ReceiverWindow
        }
    }
    if ($hwnd -eq [IntPtr]::Zero) { Log '无线显示接收端启动失败'; return $false }
    [DexCast.Win]::ShowWindow($hwnd, 9) | Out-Null
    [DexCast.Win]::SetWindowPos($hwnd, [IntPtr]::Zero, -3000, -2000, 0, 0, 0x0001 -bor 0x0004) | Out-Null
    return $true
}

function Close-Receiver {
    Get-Process -Name 'Receiver' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- Note20 唤醒 / DeX
function Test-Note20AwakeAndUnlocked {
    $policy = Adb @('-s', $Note20, 'shell', 'dumpsys', 'window', 'policy') 6000
    if ($policy -match 'screenState=SCREEN_STATE_OFF') { return $false }
    # 只看 mCurrentFocus 行（完整 dumpsys window 里永远有 NotificationShade 窗口，不能整段匹配）
    $win = Adb @('-s', $Note20, 'shell', 'dumpsys', 'window') 6000
    $focusLines = (($win -split "`n") | Where-Object { $_ -match 'mCurrentFocus' }) -join "`n"
    if ($focusLines -match 'Bouncer|NotificationShade') { return $false }
    return $true
}

function Ensure-Note20Awake([int]$TimeoutSec = 60) {
    Adb @('-s', $Note20, 'shell', 'svc', 'power', 'stayon', 'true') 5000 | Out-Null
    Adb @('-s', $Note20, 'shell', 'settings', 'put', 'system', 'screen_off_timeout', '1800000') 5000 | Out-Null
    $size = Adb @('-s', $Note20, 'shell', 'wm', 'size') 6000
    $w = 1440; $h = 3088
    if ($size -match '(\d+)x(\d+)') { $w = [int]$Matches[1]; $h = [int]$Matches[2] }
    $x = [int]($w / 2); $y1 = [int]($h * 0.85); $y2 = [int]($h * 0.25)
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $warned = $false
    while ((Get-Date) -lt $deadline) {
        if (Test-Note20AwakeAndUnlocked) { Log 'Note20 已解锁亮屏'; return $true }
        if (-not $warned) { Log 'Note20 处于锁屏/息屏，正在唤醒解锁...'; $warned = $true }
        Adb @('-s', $Note20, 'shell', 'input', 'keyevent', '224') 5000 | Out-Null
        Adb @('-s', $Note20, 'shell', 'wm', 'dismiss-keyguard') 5000 | Out-Null
        Adb @('-s', $Note20, 'shell', 'input', 'swipe', "$x", "$y1", "$x", "$y2", '200') 5000 | Out-Null
        Start-Sleep -Milliseconds 1500
    }
    Log ("Note20 在 {0}s 内没能解锁（可能需要人工解锁一次）" -f $TimeoutSec)
    return $false
}

function Get-DesktopDisplayId {
    $out = Adb @('-s', $Note20, 'shell', 'dumpsys', 'desktopmode') 7000
    if ($out -match 'WIRELESS_DEX') {
        $m = [regex]::Match($out, '(?m)^\s*mDesktopDisplayId=(-?\d+)')
        if ($m.Success -and [int]$m.Groups[1].Value -ge 0) { return [int]$m.Groups[1].Value }
    }
    return -1
}

function Tap-StartDeXDialog {
    $tmp = Join-Path $env:TEMP 'dexcast_svc_ui.xml'
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    Adb @('-s', $Note20, 'shell', 'uiautomator', 'dump', '/sdcard/dexcast_ui.xml') 8000 | Out-Null
    Adb @('-s', $Note20, 'pull', '/sdcard/dexcast_ui.xml', $tmp) 8000 | Out-Null
    if (-not (Test-Path $tmp)) { return $false }
    try { $xml = [xml](Get-Content $tmp -Raw -Encoding UTF8) } catch { return $false }
    $nodes = $xml.SelectNodes("//node[@text='Start now' or @text='Start' or @text='开始' or @text='立即开始']")
    if (-not $nodes -or $nodes.Count -eq 0) { $nodes = $xml.SelectNodes("//node[contains(@text,'Start now')]") }
    if ($nodes -and $nodes.Count -gt 0) {
        if ($nodes[0].bounds -match '\[(\d+),(\d+)\]\[(\d+),(\d+)\]') {
            $cx = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
            $cy = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
            Log ("点击手机 DeX 确认框 ({0},{1})" -f $cx, $cy)
            Adb @('-s', $Note20, 'shell', 'input', 'tap', "$cx", "$cy") 5000 | Out-Null
            return $true
        }
    }
    return $false
}

function Ensure-DeX([int]$TimeoutSec = 90) {
    $id = Get-DesktopDisplayId
    if ($id -ge 0) { Log ("无线 DeX 已在运行（display {0}）" -f $id); return $id }
    Log '触发 Note20 无线 DeX...'
    Adb @('-s', $Note20, 'shell', 'cmd', 'statusbar', 'add-tile', 'com.sec.android.desktopmode.uiservice/.DesktopModeTile') 6000 | Out-Null
    Adb @('-s', $Note20, 'shell', 'cmd', 'statusbar', 'click-tile', 'com.sec.android.desktopmode.uiservice/.DesktopModeTile') 6000 | Out-Null
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $lastTap = [datetime]::MinValue
    while ((Get-Date) -lt $deadline) {
        $id = Get-DesktopDisplayId
        if ($id -ge 0) { Log ("无线 DeX 已连接（display {0}）" -f $id); return $id }
        if (((Get-Date) - $lastTap).TotalSeconds -ge 1.5) {
            Tap-StartDeXDialog | Out-Null
            $lastTap = Get-Date
        }
        Start-Sleep -Milliseconds 700
    }
    Log '触发 DeX 失败/超时'
    return -1
}

# ---------------------------------------------------------------- 中继
function Stop-Relay {
    if ($script:relayProc -and -not $script:relayProc.HasExited) {
        try { Stop-Process -Id $script:relayProc.Id -Force -ErrorAction SilentlyContinue } catch { }
    }
    $script:relayProc = $null
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        # Only stop this service's own relay. A bare 'server.mjs' match also kills other Node apps (portal, etc.).
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'server\.mjs' -and $_.CommandLine -match '--source=scrcpy' -and $_.CommandLine -match '--no-adb' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Adb @('-s', $Note20, 'shell', 'pkill', '-f', 'com.genymobile.scrcpy.Server') 5000 | Out-Null
}

function Start-Relay([int]$DisplayId) {
    if (-not (Test-Path (Join-Path $RelayDir 'server.mjs'))) { Log 'relay/server.mjs 不存在'; return $false }
    Stop-Relay
    Start-Sleep -Milliseconds 400
    Remove-Item $RelayOut, $RelayErr -ErrorAction SilentlyContinue
    $node = (Get-Command node).Source
    $args = @('server.mjs', '--source=scrcpy', "--serial=$Note20", "--display-id=$DisplayId",
        '--touch=scrcpy', '--host=0.0.0.0', '--no-adb')
    Log ("启动中继：node server.mjs --source=scrcpy --display-id={0}" -f $DisplayId)
    $script:relayProc = Start-Process -FilePath $node -ArgumentList $args -WorkingDirectory $RelayDir `
        -RedirectStandardOutput $RelayOut -RedirectStandardError $RelayErr -PassThru -WindowStyle Hidden
    for ($i = 0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 400
        if (-not $script:relayProc -or $script:relayProc.HasExited) { Log '中继进程退出'; return $false }
        if (Test-Port $VideoPort) { Log '中继就绪（0.0.0.0:27183/27184）'; return $true }
        if (Test-Path $RelayOut) {
            $t = Get-Content $RelayOut -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
            if ($t -and $t -match 'FATAL|启动失败') { Log '中继启动失败（日志）'; return $false }
        }
    }
    Log '中继启动超时'
    return $false
}

function Count-AppConnections {
    # 统计 Mate X2 到本机中继端口的 ESTABLISHED 连接数
    $lines = netstat -ano 2>$null | Select-String -Pattern 'ESTABLISHED' | ForEach-Object { $_.Line }
    $n = 0
    foreach ($l in $lines) {
        if ($l -match [regex]::Escape($MateX2Ip) + ':\d+\s') {
            if ($l -match ':(27183|27184)\s') { $n++ }
        }
    }
    return $n
}

function Stop-DeX {
    Stop-Relay
    Close-Receiver
    Log '已收起：中继已关、DeX 已断开（Note20 恢复普通手机）'
}

# ---------------------------------------------------------------- 守门（IDLE 阶段）
function Open-Gatekeeper {
    if ($script:gatekeeper) { return }
    $triedCleanup = $false
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $VideoPort)
            $listener.Start()
            $script:gatekeeper = $listener
            Log '守门中：等待 Mate X2 App 连接 27183...'
            return
        } catch {
            if (-not $triedCleanup) {
                # 可能是残余中继占着 27183，清一次再重试
                Log '27183 暂时不可监听，清理残留中继后重试...'
                Stop-Relay
                $triedCleanup = $true
            }
            Start-Sleep -Milliseconds 500
        }
    }
    Log '无法监听 27183（可能被占用）'
}

function Close-Gatekeeper {
    if ($script:gatekeeper) {
        try { $script:gatekeeper.Stop() } catch { }
        $script:gatekeeper = $null
    }
}

function Test-GatekeeperHit {
    if (-not $script:gatekeeper) { return $false }
    try {
        if ($script:gatekeeper.Pending()) {
            $client = $script:gatekeeper.AcceptTcpClient()
            $client.Close()
            return $true
        }
    } catch { }
    return $false
}

# ---------------------------------------------------------------- 状态机
function Enter-Warming {
    $script:state = 'WARMING'
    Close-Gatekeeper   # 必须先释放 27183，后面中继要用
    Stop-Relay         # 清掉可能残留/异常的中继（否则 27183 被占）
    Log '收到 Mate X2 连接请求，开始唤醒/启动 DeX...'
    $deadline = (Get-Date).AddSeconds($WarmTimeoutSec)
    if (-not (Ensure-AdbNote20 -Force)) {
        if (-not (Ensure-AdbNote20 -Force)) { Log 'Note20 不可达，回到守门'; Stop-DeX; Enter-Idle; return }
    }
    if (-not (Ensure-Receiver)) { Stop-DeX; Enter-Idle; return }
    if (-not (Ensure-Note20Awake -TimeoutSec 60)) { Stop-DeX; Enter-Idle; return }
    if ((Get-Date) -gt $deadline) { Log 'WARMING 超时'; Stop-DeX; Enter-Idle; return }
    $id = Ensure-DeX -TimeoutSec 90
    if ($id -lt 0) { Stop-DeX; Enter-Idle; return }
    $script:dexDisplayId = $id
    if (-not (Start-Relay -DisplayId $id)) { Stop-DeX; Enter-Idle; return }
    $script:state = 'ACTIVE'
    $script:lastDexCheck = Get-Date
    $script:dexMissCount = 0
    Log '已就绪：Mate X2 应已能看到 DeX（App 会自动重连上来）'
}

function Enter-Idle {
    $script:state = 'IDLE'
    Open-Gatekeeper
}

function Enter-Teardown {
    $script:state = 'TEARDOWN'
    Close-Gatekeeper
    Stop-DeX
    Start-Sleep -Milliseconds 800
    Enter-Idle
}

# ---------------------------------------------------------------- 启动
$mutex = New-Object System.Threading.Mutex($false, 'Local\DexCastService')
if (-not $mutex.WaitOne(0)) {
    Write-Host 'DexCast 服务已在运行，退出。'
    exit 0
}

Log ('================ DexCast 常驻服务启动（IdleTeardownSec={0}）================' -f $IdleTeardownSec)
# 清理上次残留
Stop-Relay
Close-Receiver
Enter-Idle

$idleSince = [datetime]::MinValue
while ($true) {
    try {
        switch ($script:state) {
            'IDLE' {
                if (Test-GatekeeperHit) {
                    Enter-Warming
                    continue
                }
                if (((Get-Date) - $script:lastAdbCheck).TotalSeconds -gt 30) { Ensure-AdbNote20 | Out-Null }
                if (((Get-Date) - $script:lastIdleLog).TotalSeconds -gt 60) {
                    $script:lastIdleLog = Get-Date
                    Log 'IDLE：守门中（等待 Mate X2 App 连接）'
                }
                Start-Sleep -Milliseconds 200
            }
            'ACTIVE' {
                if (-not $script:relayProc -or $script:relayProc.HasExited) {
                    Log '中继意外退出，尝试重启...'
                    $script:state = 'WARMING'
                    if (-not (Start-Relay -DisplayId $script:dexDisplayId)) { Stop-DeX; Enter-Idle }
                    else { $script:state = 'ACTIVE' }
                    continue
                }
                if (((Get-Date) - $script:lastDexCheck).TotalSeconds -gt 5) {
                    $script:lastDexCheck = Get-Date
                    $liveId = Get-DesktopDisplayId
                    if ($liveId -lt 0) {
                        # 连续两次查不到才算真的断开，避免 dumpsys 抖动误判
                        $script:dexMissCount = [int]$script:dexMissCount + 1
                        if ($script:dexMissCount -ge 2) {
                            Log 'DeX 断开了，重新拉起...'
                            Enter-Warming
                            continue
                        }
                    }
                    else {
                        $script:dexMissCount = 0
                        $script:dexDisplayId = $liveId
                    }
                }
                $n = Count-AppConnections
                if ($n -gt 0) {
                    $idleSince = [datetime]::MinValue
                }
                else {
                    if ($idleSince -eq [datetime]::MinValue) { $idleSince = Get-Date }
                    if ($IdleTeardownSec -gt 0 -and ((Get-Date) - $idleSince).TotalSeconds -ge $IdleTeardownSec) {
                        Log ("Mate X2 已断开超过 {0}s，收起 DeX" -f $IdleTeardownSec)
                        Enter-Teardown
                        $idleSince = [datetime]::MinValue
                        continue
                    }
                }
                Start-Sleep -Milliseconds 1000
            }
            'WARMING' {
                Start-Sleep -Milliseconds 500
            }
            'TEARDOWN' {
                Start-Sleep -Milliseconds 500
            }
            default {
                Enter-Idle
            }
        }
    }
    catch {
        Log ('主循环异常（已自动恢复）：' + $_.Exception.Message)
        Start-Sleep -Seconds 2
    }
}
