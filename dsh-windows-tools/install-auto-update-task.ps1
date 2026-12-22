<#
  注册 / 查看 / 移除 DSH 自动更新计划任务（默认不设触发器，只手动触发）。

  任务本身用 wscript 隐藏启动 auto-update-dsh.ps1 -Scheduled（不会闪控制台窗口），
  完整更新流程见 auto-update-dsh.ps1 的注释。

  用法：
    pwsh -File install-auto-update-task.ps1                 # 注册任务（默认无触发器 = 不自动跑）
    pwsh -File install-auto-update-task.ps1 -At 04:30      # 另外加一个每天 04:30 的触发器
    pwsh -File install-auto-update-task.ps1 -Start         # 立刻运行一次已注册的任务
    pwsh -File install-auto-update-task.ps1 -RunOnce -AtMinutes 2
                                                           # 注册一次性任务，2 分钟后跑完整更新
    pwsh -File install-auto-update-task.ps1 -Status        # 任务状态 + 最近日志
    pwsh -File install-auto-update-task.ps1 -Uninstall     # 停止并删除任务

  备注：任务以当前用户、Interactive、Highest 运行（安装 Node MSI 需要管理员权限）。
#>
[CmdletBinding()]
param(
  [switch]$Status,
  [switch]$Uninstall,
  [switch]$Start,
  [switch]$RunOnce,
  [int]$AtMinutes = 2,
  [string]$At = ''
)

$ErrorActionPreference = 'Stop'
$TaskName = 'DSH-Auto-Update'
$root = $PSScriptRoot
$vbs = Join-Path $root 'run-auto-update-hidden.vbs'
$mainScript = Join-Path $root 'auto-update-dsh.ps1'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logFile = Join-Path (Join-Path $dshHome 'logs') 'auto-update.log'
$stateFile = Join-Path (Join-Path $dshHome 'logs') 'auto-update-state.json'

function Show-Status {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Output "task '$TaskName' is not registered"
  } else {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName
    Write-Output "task      : $($task.TaskName) [$($task.State)]"
    Write-Output "user      : $($task.Principal.UserId)  logon=$($task.Principal.LogonType)  runLevel=$($task.Principal.RunLevel)"
    Write-Output "last run  : $($info.LastRunTime)  result=$($info.LastTaskResult)"
    Write-Output "next run  : $($info.NextRunTime)"
    Write-Output "action    : $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
    Write-Output "triggers  : $(@($task.Triggers).Count)"
  }
  Write-Output "log       : $logFile"
  if (Test-Path -LiteralPath $logFile) {
    Write-Output 'log tail  :'
    Get-Content -LiteralPath $logFile -Tail 8 | ForEach-Object { Write-Output "  $_" }
  }
  if (Test-Path -LiteralPath $stateFile) {
    Write-Output 'state     :'
    (Get-Content -LiteralPath $stateFile -Raw) -split "`n" | Select-Object -First 20 | ForEach-Object { Write-Output "  $_" }
  }
}

if ($Status) { Show-Status; return }

if ($Uninstall) {
  try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null } catch { }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "removed scheduled task '$TaskName'"
  } else {
    Write-Output "task '$TaskName' is not registered"
  }
  return
}

if ($RunOnce) {
  if (-not (Test-Path -LiteralPath $mainScript)) { throw "main script not found: $mainScript" }
  & $mainScript -Schedule -AtMinutes $AtMinutes
  return
}

if ($Start) {
  if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    throw "task '$TaskName' is not registered; run this script without -Start first"
  }
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 3
  Show-Status
  return
}

# ---- register ----
if (-not (Test-Path -LiteralPath $mainScript)) { throw "main script not found: $mainScript" }
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
# LaunchHidden.exe (WinExe: never creates a console, logs every run) replaces the
# wscript + .vbs launcher; the .vbs stays only as a fallback for machines without it.
$launchHidden = Join-Path (Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin') 'LaunchHidden.exe'
$pwsh7 = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
$useHidden = (Test-Path -LiteralPath $launchHidden) -and (Test-Path -LiteralPath $pwsh7)
if (-not $useHidden) {
  if (-not (Test-Path -LiteralPath $vbs)) { throw "hidden launcher not found: neither $launchHidden nor $vbs" }
  if (-not (Test-Path -LiteralPath $wscript)) { throw "wscript.exe not found: $wscript" }
}
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Output 'WARNING: registering an elevated (Highest) task normally needs an elevated PowerShell.'
}

if ($useHidden) {
  $actionArgument = '--tag=auto-update --cwd="' + $root + '" -- "' + $pwsh7 + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $mainScript + '" -Scheduled'
  $action = New-ScheduledTaskAction -Execute $launchHidden -Argument $actionArgument -WorkingDirectory $root
} else {
  $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //nologo "{0}" -Scheduled' -f $vbs) -WorkingDirectory $root
}
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::FromHours(4))
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
$parameters = @{
  TaskName = $TaskName
  Action = $action
  Settings = $settings
  Principal = $principal
  Description = 'DeepSeek Harness auto update: fetch + build + restart Web GUI + verify. Logs: .dsh\logs\auto-update.log'
  Force = $true
}
if ($At) {
  $trigger = New-ScheduledTaskTrigger -Daily -At $At
  $parameters.Trigger = @($trigger)
  Write-Output "daily trigger: $At"
} else {
  Write-Output 'no trigger (manual start only)'
}
Register-ScheduledTask @parameters | Out-Null
Write-Output "registered scheduled task '$TaskName' for $env:USERDOMAIN\$env:USERNAME (hidden via $(if ($useHidden) { 'LaunchHidden' } else { 'wscript' }), runLevel=Highest)"
Write-Output ''
Write-Output 'manual trigger:'
Write-Output "  Start-ScheduledTask -TaskName $TaskName"
Write-Output "  pwsh -File `"$mainScript`" -Schedule -AtMinutes 2"
Show-Status
