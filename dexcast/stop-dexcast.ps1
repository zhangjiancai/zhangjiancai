# DexCast 停止脚本：关闭中继、退出 Mate X2 上的 App、断开 Note20 的无线 DeX
# 说明：Mate X2 走局域网直连，数据通道不依赖 adb；这里只在「adb 恰好可用」时顺手退出 App。
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Adb = 'C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe'
$Note20 = '192.168.31.158:38313'
$MateX2Usb = 'HSX0222817001610'
$MateX2Wifi = '192.168.31.226:5555'

function Log([string]$m) { Write-Host ("[{0:HH:mm:ss}] {1}" -f (Get-Date), $m) -ForegroundColor Cyan }

function Device-Alive([string]$Serial) {
    $devices = (& $Adb devices) -join "`n"
    return [bool]($devices -match [regex]::Escape($Serial) + '\s+device')
}

Log '停止 DexCast ...'

# 1) 关闭中继 node 进程
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -match 'server\.mjs' -and $_.CommandLine -match '--source=scrcpy' -and $_.CommandLine -match '--no-adb' } |
    ForEach-Object { Log ("停止中继进程 pid={0}" -f $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# 2) 如果 Mate X2 的 adb 恰好可用，顺手退出 App（没有 adb 也不影响，App 会自己显示 Waiting for PC）
foreach ($serial in @($MateX2Wifi, $MateX2Usb)) {
    if (Device-Alive $serial) {
        try { & $Adb -s $serial shell 'am force-stop com.zjc.dexcast' 2>$null | Out-Null } catch { }
        try { & $Adb -s $serial reverse --remove-all 2>$null | Out-Null } catch { }
        Log ("Mate X2 App 已退出（adb {0}）" -f $serial)
        break
    }
}

# 3) 清掉手机上的 scrcpy-server，关闭 Miracast 接收端让 DeX 退出
try { & $Adb -s $Note20 shell 'pkill -f com.genymobile.scrcpy.Server' 2>$null | Out-Null } catch { }
Get-Process -Name 'Receiver' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Log '无线 DeX 已断开（接收端已关闭）'
Log '完成'
