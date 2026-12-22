# DexCast 一键启动：Note20 Ultra 无线 DeX -> 本机中继 -> Mate X2 全屏显示 + 触控回传
#
# 连接方式：
#   Note20 Ultra : 无线 adb（必须，用来触发 DeX + scrcpy 抓画面/触控注入）
#   Mate X2      : 局域网直连（走 Wi-Fi 直接连电脑 IP 的 27183/27184，不用 adb；
#                  adb 只在手机可用时用于「安装/唤醒/启动 App」的便利操作，可关）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File start-dexcast.ps1            # 启动并前台显示日志；Ctrl+C 停止
#   powershell -ExecutionPolicy Bypass -File start-dexcast.ps1 -NoWait    # 只启动，不占用终端
#   powershell -ExecutionPolicy Bypass -File start-dexcast.ps1 -ShowReceiver  # 调试：显示 Miracast 接收窗口
#   powershell -ExecutionPolicy Bypass -File start-dexcast.ps1 -NoMateX2Adb  # Mate X2 完全不使用 adb（需手动点 App）
#   powershell -ExecutionPolicy Bypass -File start-dexcast.ps1 -UpdateApp    # 强制重装 Mate X2 上的 App
#
# 依赖（本机已就绪）：
#   - Windows 可选功能 "Wireless Display"（App.WirelessDisplay.Connect）已安装
#   - Samsung DeX for PC 已安装（本方案不依赖它，仅建议保留）
#   - adb / scrcpy-server 在下面路径；relay 目录有 node_modules
#
param(
    [switch]$NoWait,
    [switch]$ShowReceiver,
    [switch]$NoMateX2Adb,
    [switch]$UpdateApp
)

$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Adb = 'C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe'
$Note20 = '192.168.31.158:38313'
$MateX2Usb = 'HSX0222817001610'
$MateX2Wifi = '192.168.31.226:5555'
$MateX2 = $null   # 可选：Mate X2 的 adb serial（只用于安装/唤醒/启动 App，数据走局域网）
$PcLanIp = ''     # 中继所在电脑的局域网 IP（自动探测；Mate X2 直连这个地址）
$RelayDir = Join-Path $Root 'relay'
$RelayOut = Join-Path $RelayDir 'dexcast-relay.log'
$RelayErr = Join-Path $RelayDir 'dexcast-relay.err.log'
$ReceiverAumid = 'Microsoft.PPIProjection_cw5n1h2txyewy!Microsoft.PPIProjection'

$script:relayProc = $null
$script:receiverHwnd = [IntPtr]::Zero

function Log([string]$Msg) {
    Write-Host ("[{0:HH:mm:ss}] {1}" -f (Get-Date), $Msg) -ForegroundColor Cyan
}
function Warn([string]$Msg) {
    Write-Host ("[{0:HH:mm:ss}] {1}" -f (Get-Date), $Msg) -ForegroundColor Yellow
}

function Test-Port([int]$Port, [int]$TimeoutMs = 300) {
    # 用 TCP 连接探测端口是否在监听（Windows PowerShell 5.1 的 Get-NetTCPConnection 在本机不可靠）
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { $client.Close(); return $false }
        $client.EndConnect($iar)
        $client.Close()
        return $true
    }
    catch { return $false }
}

function Test-DeviceAlive([string]$Serial) {
    if (-not $Serial) { return $false }
    $devices = (& $Adb devices) -join "`n"
    return ($devices -match [regex]::Escape($Serial) + '\s+device')
}

function Resolve-MateX2 {
    # Mate X2 的 adb 是可选的（仅用于安装/唤醒/启动 App）。数据走局域网直连，不依赖它。
    $out = & $Adb connect $MateX2Wifi 2>&1
    Start-Sleep -Milliseconds 800
    if (Test-DeviceAlive $MateX2Wifi) { Log ("Mate X2 adb（仅便利用途）：{0}" -f $MateX2Wifi); return $MateX2Wifi }
    if (Test-DeviceAlive $MateX2Usb) { Log ("Mate X2 adb（USB，仅便利用途）：{0}" -f $MateX2Usb); return $MateX2Usb }
    Warn ("Mate X2 没有可用的 adb（{0}）。不影响投屏：请在 Mate X2 上手动点开 DexCast App。" -f (($out -join ' ').Trim()))
    return $null
}

function Resolve-PcLanIp {
    # 找电脑的局域网 IPv4（优先 192.168.*、无线网卡），Mate X2 会直连这个地址
    $candidates = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notmatch '^127\.|^169\.254\.|^172\.(1[6-9]|2[0-9]|3[01])\.' -and
            $_.InterfaceAlias -notmatch 'vEthernet|Loopback|Virtual|Tunnel|Bluetooth'
        } |
        Sort-Object @{ Expression = { if ($_.InterfaceAlias -match 'Wi-Fi') { 0 } else { 1 } } }
    foreach ($c in $candidates) {
        if ($c.IPAddress -match '^192\.168\.|^10\.') { return $c.IPAddress }
    }
    if ($candidates -and $candidates.Count -gt 0) { return $candidates[0].IPAddress }
    throw '探测不到电脑的局域网 IP（请确认电脑连着 Wi-Fi）。可以在脚本顶部手动设置 $PcLanIp。'
}

function Ensure-FirewallRule {
    # Mate X2 走局域网直连，需要在 Windows 防火墙放行中继端口（仅局域网/专用网络）
    $name = 'DexCast Relay 27183-27184'
    $has = Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
    if ($has) { return }
    Log ("添加 Windows 防火墙入站规则（{0}）..." -f $name)
    netsh advfirewall firewall add rule name="$name" dir=in action=allow protocol=TCP localport=27183,27184 profile=private,domain 2>&1 | Out-Null
}

function Wait-LanClientConnected([int]$TimeoutSec = 90) {
    # 等 Mate X2 从局域网连上来（relay 日志里出现 非 127.0.0.1 的客户端）
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-Path $RelayOut) {
            $text = Get-Content $RelayOut -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
            if ($text -match '客户端已连接 (?!127\.0\.0\.1)\d+\.\d+\.\d+\.\d+:') { return $true }
        }
        Start-Sleep -Milliseconds 1000
    }
    return $false
}

function Test-PhoneAwakeAndUnlocked([string]$Serial) {
    # 注意：三星的 dumpsys window 会先输出一条 "mCurrentFocus=null"（副显示），不能据此判断锁屏
    $out = (& $Adb -s $Serial shell "dumpsys window 2>/dev/null | grep -m4 mCurrentFocus; dumpsys window policy 2>/dev/null | grep -m1 screenState" 2>&1) -join "`n"
    if ($out -match 'screenState=SCREEN_STATE_OFF') { return $false }
    if ($out -match 'Bouncer|NotificationShade') { return $false }
    return $true
}

function Ensure-PhoneAwake([string]$Serial, [string]$Label) {
    # DeX 启动/无线投屏要求手机处于「解锁 + 亮屏」状态；顺便把锁屏超时拉长
    & $Adb -s $Serial shell 'svc power stayon true; settings put system screen_off_timeout 1800000' 2>&1 | Out-Null
    & $Adb -s $Serial shell 'input keyevent 224; wm dismiss-keyguard' 2>&1 | Out-Null
    $size = (& $Adb -s $Serial shell 'wm size' 2>&1) -join ' '
    $w = 1080; $h = 1920
    if ($size -match '(\d+)x(\d+)') { $w = [int]$Matches[1]; $h = [int]$Matches[2] }
    $x = [int]($w / 2); $y1 = [int]($h * 0.85); $y2 = [int]($h * 0.25)
    $warned = $false
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-PhoneAwakeAndUnlocked $Serial) {
            Log ("{0} 已解锁、亮屏（屏幕超时已设 30 分钟）" -f $Label)
            return
        }
        if (-not $warned) {
            Warn ("{0} 处于锁屏/息屏状态，正在尝试唤醒；如果 60 秒内没自动解锁，请手动解锁 {0}（DeX 必须在解锁状态启动）" -f $Label)
            $warned = $true
        }
        if ($i % 3 -eq 0) {
            & $Adb -s $Serial shell 'input keyevent 224' 2>&1 | Out-Null
            & $Adb -s $Serial shell "input swipe $x $y1 $x $y2 200" 2>&1 | Out-Null
        }
        Start-Sleep -Milliseconds 1000
    }
    throw ("{0} 仍处于锁屏状态。请先解锁 {0}（并保持亮屏）后重新运行。" -f $Label)
}

# ---------------------------------------------------------------- Win32 助手
Add-Type -Namespace DexCast -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
'@ -ErrorAction SilentlyContinue

function Find-ReceiverWindow {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, 'Wireless Display')
    return $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
}

function Ensure-Receiver {
    $win = Find-ReceiverWindow
    if (-not $win) {
        Log '启动 Windows 无线显示接收端（Miracast sink）...'
        Start-Process 'explorer.exe' -ArgumentList "shell:AppsFolder\$ReceiverAumid"
        for ($i = 0; $i -lt 40 -and -not $win; $i++) {
            Start-Sleep -Milliseconds 500
            $win = Find-ReceiverWindow
        }
        if (-not $win) { throw '无线显示接收端启动失败：未找到 "Wireless Display" 窗口' }
    }
    $hwnd = [IntPtr]$win.Current.NativeWindowHandle
    $script:receiverHwnd = $hwnd
    [DexCast.Win]::ShowWindow($hwnd, 9) | Out-Null  # SW_RESTORE
    if ($ShowReceiver) {
        [DexCast.Win]::SetWindowPos($hwnd, [IntPtr]::Zero, 120, 120, 0, 0, 0x0001 -bor 0x0004) | Out-Null
        Log '接收端窗口显示在屏幕左上角（-ShowReceiver）'
    }
    else {
        # 关键：不能最小化（UWP 最小化后会挂起并断开 Miracast），只能挪到屏幕外
        [DexCast.Win]::SetWindowPos($hwnd, [IntPtr]::Zero, -3000, -2000, 0, 0, 0x0001 -bor 0x0004) | Out-Null
        Log '接收端窗口已移动到屏幕外（保持接收，不占屏幕）'
    }
}

function Get-DesktopDisplayId {
    $out = & $Adb -s $Note20 shell "dumpsys desktopmode 2>/dev/null | grep -E '^ *mState=State|^ *mDesktopDisplayId'" 2>&1
    $text = ($out -join "`n")
    if ($text -match 'WIRELESS_DEX' -and $text -match 'mDesktopDisplayId=(\d+)') { return [int]$Matches[1] }
    return -1
}

function Tap-StartDeXDialog {
    # 手机弹 "Start Samsung DeX on <PC>?" 确认框时，用 uiautomator 找到按钮并点它
    $tmp = Join-Path $env:TEMP 'dexcast_ui.xml'
    & $Adb -s $Note20 shell 'uiautomator dump /sdcard/dexcast_ui.xml' 2>&1 | Out-Null
    & $Adb -s $Note20 pull /sdcard/dexcast_ui.xml $tmp 2>&1 | Out-Null
    if (-not (Test-Path $tmp)) { return $false }
    try { $xml = [xml](Get-Content $tmp -Raw -Encoding UTF8) } catch { return $false }
    $nodes = $xml.SelectNodes("//node[@text='Start now' or @text='Start' or @text='开始' or @text='立即开始']")
    if (-not $nodes -or $nodes.Count -eq 0) {
        $nodes = $xml.SelectNodes("//node[contains(@text,'Start now')]")
    }
    if ($nodes -and $nodes.Count -gt 0) {
        $b = $nodes[0].bounds
        if ($b -match '\[(\d+),(\d+)\]\[(\d+),(\d+)\]') {
            $cx = [int](([int]$Matches[1] + [int]$Matches[3]) / 2)
            $cy = [int](([int]$Matches[2] + [int]$Matches[4]) / 2)
            Log ("点击手机确认框 '{0}' ({1},{2})" -f $nodes[0].text, $cx, $cy)
            & $Adb -s $Note20 shell "input tap $cx $cy" 2>&1 | Out-Null
            return $true
        }
    }
    return $false
}

function Ensure-DeviceConnected([string]$Serial, [string]$Label) {
    $devices = (& $Adb devices) -join "`n"
    if ($devices -notmatch [regex]::Escape($Serial) + '\s+device') {
        if ($Serial -match ':\d+$') {
            Log ("连接 {0}（无线 adb {1}）..." -f $Label, $Serial)
            & $Adb connect $Serial 2>&1 | Out-Null
            Start-Sleep -Seconds 1
            $devices = (& $Adb devices) -join "`n"
        }
    }
    if ($devices -notmatch [regex]::Escape($Serial) + '\s+device') {
        throw ("找不到 {0}（{1}）。请确认：Note20 与本机同 Wi-Fi 且无线调试开启；Mate X2 用 USB 连着。" -f $Label, $Serial)
    }
}

function Ensure-DeX {
    $id = Get-DesktopDisplayId
    if ($id -ge 0) {
        Log ("Note20 的无线 DeX 已在运行（桌面 display id={0}）" -f $id)
        return $id
    }
    Log '触发 Note20 的无线 DeX（点 DeX 快捷开关）...'
    & $Adb -s $Note20 shell 'cmd statusbar add-tile com.sec.android.desktopmode.uiservice/.DesktopModeTile; cmd statusbar click-tile com.sec.android.desktopmode.uiservice/.DesktopModeTile' 2>&1 | Out-Null
    $deadline = (Get-Date).AddSeconds(90)
    $lastTap = [datetime]::MinValue
    while ((Get-Date) -lt $deadline) {
        $id = Get-DesktopDisplayId
        if ($id -ge 0) {
            Log ("无线 DeX 已连接（桌面 display id={0}）" -f $id)
            return $id
        }
        if (((Get-Date) - $lastTap).TotalSeconds -ge 1.5) {
            Tap-StartDeXDialog | Out-Null
            $lastTap = Get-Date
        }
        Start-Sleep -Milliseconds 700
    }
    throw '90 秒内无线 DeX 没有连上。检查：Mate X2 对应 PC 的无线显示接收端是否在运行、Note20 是否和 PC 同一 Wi-Fi。'
}

function Get-DisplayName() {
    # 从 dumpsys display 里提取显示设备名（PC 名，仅用于日志）
    $cmd = 'dumpsys display 2>/dev/null | grep -m3 DisplayDeviceInfo | head -3'
    $out = & $Adb -s $Note20 shell $cmd 2>&1
    $text = ($out -join ' ')
    $names = [regex]::Matches($text, 'DisplayDeviceInfo\{"([^"]*)"') | ForEach-Object { $_.Groups[1].Value }
    return ($names -join ', ')
}

function Stop-DexCast {
    Log '正在停止 DexCast ...'
    if ($script:relayProc -and -not $script:relayProc.HasExited) {
        try { Stop-Process -Id $script:relayProc.Id -Force -ErrorAction SilentlyContinue } catch { }
        $script:relayProc = $null
    }
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'server\.mjs' -and $_.CommandLine -match '--source=scrcpy' -and $_.CommandLine -match '--no-adb' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    if ($MateX2) {
        try { & $Adb -s $MateX2 shell 'am force-stop com.zjc.dexcast' 2>&1 | Out-Null } catch { }
    }
    try { & $Adb -s $Note20 shell 'pkill -f com.genymobile.scrcpy.Server' 2>&1 | Out-Null } catch { }
    # 关闭 Miracast 接收端 -> Note20 的无线 DeX 会随之退出
    Get-Process -Name 'Receiver' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Log '已停止（DeX 已断开、App 已退出、中继已关闭）'
}

# ================================================================ 主流程
Log '================ DexCast 启动 ================'
Log ("Note20 = {0}（无线 adb）" -f $Note20)

$PcLanIp = Resolve-PcLanIp
Log ("本机局域网 IP = {0}（Mate X2 直连这个地址）" -f $PcLanIp)
Ensure-FirewallRule

Ensure-DeviceConnected -Serial $Note20 -Label 'Note20 Ultra'
Log 'Note20 就绪（无线 adb）'

# Mate X2 的 adb 是可选的：只用于安装/唤醒/启动 App；投屏数据走局域网直连
if (-not $NoMateX2Adb) { $MateX2 = Resolve-MateX2 }

Ensure-PhoneAwake -Serial $Note20 -Label 'Note20'
if ($MateX2) { Ensure-PhoneAwake -Serial $MateX2 -Label 'Mate X2' }

Ensure-Receiver

$displayId = Ensure-DeX
Log ("DeX 显示: {0}" -f (Get-DisplayName))

# 启动中继：监听 0.0.0.0（Mate X2 局域网直连），不做 Mate X2 的 adb reverse
if (-not (Test-Path (Join-Path $RelayDir 'server.mjs'))) { throw 'relay/server.mjs 不存在' }
Log '启动 PC 中继（scrcpy 协议源，监听局域网）...'
Remove-Item $RelayOut, $RelayErr -ErrorAction SilentlyContinue
$node = (Get-Command node).Source
$relayArgs = @('server.mjs', '--source=scrcpy', "--serial=$Note20", "--display-id=$displayId", '--touch=scrcpy', '--host=0.0.0.0', '--no-adb')
$script:relayProc = Start-Process -FilePath $node -ArgumentList $relayArgs -WorkingDirectory $RelayDir `
    -RedirectStandardOutput $RelayOut -RedirectStandardError $RelayErr -PassThru -WindowStyle Hidden

$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 400
    if ($script:relayProc.HasExited) { break }
    if (Test-Port 27183) { $ready = $true; break }
    if (Test-Path $RelayOut) {
        $logText = Get-Content $RelayOut -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
        if ($logText -and $logText -match '启动失败|FATAL') { break }
    }
}
if (-not $ready) {
    Stop-DexCast
    $err = if (Test-Path $RelayErr) { Get-Content $RelayErr -Raw -Encoding UTF8 -ErrorAction SilentlyContinue } else { '' }
    throw ("中继启动失败。日志：`n" + (Get-Content $RelayOut -Raw -Encoding UTF8 -ErrorAction SilentlyContinue) + "`n" + $err)
}
Log ("中继就绪（监听 0.0.0.0:27183/27184，Mate X2 直连 {0}:27183）" -f $PcLanIp)

# 拉起 Mate X2 上的接收 App（有 adb 就自动装/唤醒/启动并把当前 PC IP 写进 App；
# 没有 adb 就去手机上手动点 DexCast 图标，App 默认连 192.168.31.102）
if ($MateX2) {
    try {
        $apk = Join-Path $Root 'android\build\dexcast.apk'
        $installed = (& $Adb -s $MateX2 shell 'pm list packages com.zjc.dexcast') -join ''
        if ($UpdateApp -or $installed -notmatch 'com\.zjc\.dexcast') {
            Log '安装/更新 DexCast App 到 Mate X2 ...'
            & $Adb -s $MateX2 install -r -t $apk 2>&1 | ForEach-Object { Log $_ }
        }
        & $Adb -s $MateX2 shell "input keyevent 224; cmd statusbar collapse; am start -n com.zjc.dexcast/.MainActivity --es pc_host $PcLanIp" 2>&1 | Out-Null
        Log ("已在 Mate X2 上启动 DexCast（App 连接目标 = {0}），正在等待它连上来..." -f $PcLanIp)
    }
    catch {
        Warn ("启动 Mate X2 App 失败：" + $_.Exception.Message + " —— 请手动在 Mate X2 上点开 DexCast。")
    }
}
else {
    Log ("请现在到 Mate X2 上点开 DexCast App（它会连 {0}:27183）..." -f $PcLanIp)
}

$lanConnected = Wait-LanClientConnected -TimeoutSec 90
if ($lanConnected) {
    Log 'Mate X2 已通过局域网连上中继（无需 adb reverse）'
}
else {
    Warn ("90 秒内没等到 Mate X2 连上来：请确认 Mate X2 与电脑同一 Wi-Fi、已点开 DexCast App；PC IP 是否变了（当前 {0}）。" -f $PcLanIp)
}

Log ''
Log '================ 已就绪 ================'
Log 'Mate X2 现在显示 Note20 的 DeX 桌面；在 Mate X2 上操作会实时回传到 DeX。'
Log '停止：按 Ctrl+C，或另开窗口运行 stop-dexcast.ps1'
Log ''

if ($NoWait) { return }

try {
    Get-Content $RelayOut -Wait -Tail 8 -Encoding UTF8 | ForEach-Object { Write-Host $_ }
}
finally {
    Stop-DexCast
}
