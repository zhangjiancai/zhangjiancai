# 安装 DexCast 常驻服务：注册「登录时自启」计划任务（隐藏窗口），并立即启动
# 用法：
#   powershell -ExecutionPolicy Bypass -File install-dexcast-service.ps1            # 安装 + 启动
#   powershell -ExecutionPolicy Bypass -File install-dexcast-service.ps1 -NoStart   # 只安装
#   powershell -ExecutionPolicy Bypass -File install-dexcast-service.ps1 -Uninstall # 停止并卸载

param(
    [switch]$Uninstall,
    [switch]$NoStart
)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$TaskName = 'DexCast Service'
$ServicePs1 = Join-Path $Root 'dexcast-service.ps1'
$Vbs = Join-Path $Root 'run-dexcast-service.vbs'

function Log([string]$m) { Write-Host ("[{0:HH:mm:ss}] {1}" -f (Get-Date), $m) -ForegroundColor Cyan }

function Stop-ServiceNow {
    schtasks /end /tn "$TaskName" 2>$null | Out-Null
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'dexcast-service\.ps1' } |
        ForEach-Object { Log ("停止服务进程 pid={0}" -f $_.ProcessId); Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'server\.mjs' -and $_.CommandLine -match '--source=scrcpy' -and $_.CommandLine -match '--no-adb' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Get-Process -Name 'Receiver' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

if ($Uninstall) {
    Log '卸载 DexCast 服务...'
    Stop-ServiceNow
    schtasks /delete /tn "$TaskName" /f 2>$null | Out-Null
    Log '已卸载（计划任务已删除，服务/中继/接收端已停止）'
    return
}

if (-not (Test-Path $ServicePs1)) { throw "找不到 $ServicePs1" }

# 1) 生成隐藏启动器（wscript 启动 -> 无窗口）
$vbsContent = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$Root"
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""$ServicePs1""", 0, False
"@
Set-Content -Path $Vbs -Value $vbsContent -Encoding ASCII

# 2) 注册登录自启任务（最高权限，避免防火墙/接收端权限问题）
Log '注册计划任务「DexCast Service」（登录时自启）...'
schtasks /create /f /tn "$TaskName" /sc onlogon /rl highest /tr "wscript.exe //nologo ""$Vbs""" 2>&1 | ForEach-Object { Log $_ }

# 3) 立即启动
if (-not $NoStart) {
    Start-Sleep -Milliseconds 500
    Log '立即启动服务...'
    schtasks /run /tn "$TaskName" 2>&1 | ForEach-Object { Log $_ }
    Start-Sleep -Seconds 2
    $svc = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -match 'dexcast-service\.ps1' }
    if ($svc) { Log ("服务已启动（pid={0}）" -f ($svc | Select-Object -First 1).ProcessId) }
    else { Log '注意：没检测到服务进程，请查看 dexcast-service.log' }
}

Log ''
Log '完成。Mate X2 上打开 DexCast App 即会自动唤醒 Note20 的 DeX；'
Log '关闭 App 约 90 秒后自动收起。'
Log '日志：dexcast-service.log（服务） / relay\dexcast-relay.log（中继）'
Log '卸载：powershell -ExecutionPolicy Bypass -File install-dexcast-service.ps1 -Uninstall'
