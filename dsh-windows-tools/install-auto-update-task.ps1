<#
  注册 / 修改 / 查看 / 卸载 DSH 每周自动更新计划任务。

  默认读取同目录 auto-update-dsh.json 的 schedule（默认每周一 10:30），与
  winget 自动更新（每周一 09:30）错峰，统一由渡口 DOCK 的“自动更新”开关管理。
  计划任务以当前用户、Interactive、Highest 经 LaunchHidden 隐藏运行
  auto-update-dsh.ps1 -Scheduled -NoConfirm，不需要微信确认，编译、冒烟测试、
  重启 Web GUI、HTTP 验证和失败回滚全自动完成。

  用法：
    pwsh -File install-auto-update-task.ps1                      # 按配置注册 / 刷新每周任务
    pwsh -File install-auto-update-task.ps1 -At 10:30 -DryRun   # 只预览，不注册
    pwsh -File install-auto-update-task.ps1 -Frequency weekly -DayOfWeek Monday -At 10:30
    pwsh -File install-auto-update-task.ps1 -Status              # 任务、配置、最近日志
    pwsh -File install-auto-update-task.ps1 -Start               # 立刻运行完整更新（会重启 Web GUI）
    pwsh -File install-auto-update-task.ps1 -RunOnce -AtMinutes 2  # 注册进程树外的一次性任务
    pwsh -File install-auto-update-task.ps1 -Uninstall            # 停止并删除每周任务
#>
[CmdletBinding()]
param(
  [switch]$Status,
  [switch]$Uninstall,
  [switch]$Start,
  [switch]$RunOnce,
  [switch]$DryRun,
  [int]$AtMinutes = 2,
  [ValidateSet('daily', 'weekly')]
  [string]$Frequency,
  [string]$At = '',
  [ValidateSet('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday')]
  [string]$DayOfWeek
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$taskName = 'DSH-Auto-Update'
$configPath = Join-Path $root 'auto-update-dsh.json'
$mainScript = Join-Path $root 'auto-update-dsh.ps1'
$vbs = Join-Path $root 'run-auto-update-hidden.vbs'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'logs'
$logFile = Join-Path $logDir 'auto-update.log'
$stateFile = Join-Path $logDir 'auto-update-state.json'

function Normalize-Time {
  param([string]$Value)
  $parsed = [datetime]::MinValue
  foreach ($format in @('H:mm', 'HH:mm')) {
    if ([datetime]::TryParseExact($Value.Trim(), $format, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
      return $parsed.ToString('HH:mm')
    }
  }
  throw "时间格式不对：$Value（用 HH:mm，例如 10:30）"
}

function Set-Property {
  param($Object, [string]$Name, $Value)
  if ($Object.PSObject.Properties[$Name]) { $Object.$Name = $Value }
  else { $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}

function Get-ScheduleLabel {
  param($Schedule)
  $days = @($Schedule.daysOfWeek) -join ', '
  if (-not $days) { $days = 'Monday' }
  if ([string]$Schedule.frequency -eq 'weekly') { return "每周 $days $([string]$Schedule.time)" }
  return "每天 $([string]$Schedule.time)"
}

function Show-Status {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Output "task '$taskName' is not registered"
  } else {
    $info = Get-ScheduledTaskInfo -TaskName $taskName
    Write-Output "task      : $($task.TaskName) [$($task.State)]"
    Write-Output "user      : $($task.Principal.UserId)  logon=$($task.Principal.LogonType)  runLevel=$($task.Principal.RunLevel)"
    Write-Output "last run  : $($info.LastRunTime)  result=$($info.LastTaskResult)"
    Write-Output "next run  : $($info.NextRunTime)"
    Write-Output "action    : $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
    Write-Output "triggers  : $(@($task.Triggers).Count)"
  }
  if (Test-Path -LiteralPath $configPath) {
    try {
      $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding utf8 | ConvertFrom-Json
      Write-Output "schedule  : $(Get-ScheduleLabel $cfg.schedule)"
    } catch { Write-Output "config    : cannot parse $configPath ($($_.Exception.Message))" }
  }
  Write-Output "log       : $logFile"
  if (Test-Path -LiteralPath $stateFile) {
    try {
      $state = Get-Content -LiteralPath $stateFile -Raw -Encoding utf8 | ConvertFrom-Json
      Write-Output "last state: result=$($state.lastResult) successAt=$($state.lastSuccessAt) buildHead=$($state.lastBuildHead)"
    } catch { }
  }
  if (Test-Path -LiteralPath $logFile) {
    Write-Output 'log tail  :'
    Get-Content -LiteralPath $logFile -Tail 8 -Encoding utf8 | ForEach-Object { Write-Output "  $_" }
  }
}

if ($Status) { Show-Status; return }

if ($Uninstall) {
  try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Out-Null } catch { }
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Output "removed scheduled task '$taskName'"
  } else {
    Write-Output "task '$taskName' is not registered"
  }
  return
}

if (-not (Test-Path -LiteralPath $mainScript)) { throw "main script not found: $mainScript" }

if ($RunOnce) {
  & $mainScript -Schedule -AtMinutes $AtMinutes
  return
}

if ($Start) {
  if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
    throw "task '$taskName' is not registered; run this script without -Start first"
  }
  Start-ScheduledTask -TaskName $taskName
  Start-Sleep -Seconds 3
  Show-Status
  return
}

# ---------------- 计算并更新配置 ----------------
if (Test-Path -LiteralPath $configPath) {
  $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding utf8 | ConvertFrom-Json
} else {
  $cfg = [pscustomobject]@{ schedule = [pscustomobject]@{} }
}
if (-not $cfg.PSObject.Properties['schedule']) {
  $cfg | Add-Member -NotePropertyName schedule -NotePropertyValue ([pscustomobject]@{})
}
$schedule = $cfg.schedule
foreach ($name in @('frequency', 'time', 'daysOfWeek')) {
  if (-not $schedule.PSObject.Properties[$name]) {
    $defaults = @{ frequency = 'weekly'; time = '10:30'; daysOfWeek = @('Monday') }
    Set-Property -Object $schedule -Name $name -Value $defaults[$name]
  }
}

$scheduleChanged = $false
if ($Frequency) { Set-Property -Object $schedule -Name 'frequency' -Value $Frequency; $scheduleChanged = $true }
if ($At) { Set-Property -Object $schedule -Name 'time' -Value (Normalize-Time $At); $scheduleChanged = $true }
if ($DayOfWeek) { Set-Property -Object $schedule -Name 'daysOfWeek' -Value @($DayOfWeek); $scheduleChanged = $true }

$frequency = [string]$schedule.frequency
if ($frequency -notin @('daily', 'weekly')) { throw "schedule.frequency 只能是 daily / weekly，当前：$frequency" }
$time = Normalize-Time ([string]$schedule.time)
$dow = if ($DayOfWeek) { $DayOfWeek } elseif (@($schedule.daysOfWeek).Count -gt 0) { [string]@($schedule.daysOfWeek)[0] } else { 'Monday' }
$timeOfDay = [datetime]::ParseExact($time, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
$next = (Get-Date).Date.Add($timeOfDay.TimeOfDay)
if ($next -le (Get-Date)) { $next = $next.AddDays(1) }
if ($frequency -eq 'weekly') {
  $target = [Enum]::Parse([DayOfWeek], $dow, $true)
  while ($next.DayOfWeek -ne $target) { $next = $next.AddDays(1) }
}

if ($DryRun) {
  Write-Output "dry run    : no task/config changes written"
  Write-Output "task       : $taskName"
  Write-Output "schedule   : $frequency $time$([string]$(if ($frequency -eq 'weekly') { " ($dow)" })) (next: $($next.ToString('yyyy-MM-dd HH:mm')))"
  Write-Output "unattended : -Scheduled -NoConfirm (full update, restart and verification; no WeChat approval)"
  return
}

if ($scheduleChanged -or -not (Test-Path -LiteralPath $configPath)) {
  ($cfg | ConvertTo-Json -Depth 10) | Set-Content -LiteralPath $configPath -Encoding utf8
  Write-Output "updated config schedule: $(Get-ScheduleLabel $schedule)"
}

# ---------------- 注册计划任务 ----------------
$launchHidden = Join-Path (Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin') 'LaunchHidden.exe'
$pwsh7 = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
$useHidden = (Test-Path -LiteralPath $launchHidden) -and (Test-Path -LiteralPath $pwsh7)
if ($useHidden) {
  $actionArg = '--tag=auto-update --cwd="' + $root + '" -- "' + $pwsh7 + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $mainScript + '" -Scheduled -NoConfirm'
  $action = New-ScheduledTaskAction -Execute $launchHidden -Argument $actionArg -WorkingDirectory $root
} else {
  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  if (-not (Test-Path -LiteralPath $vbs)) { throw "hidden launcher not found: neither $launchHidden nor $vbs" }
  $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //nologo "{0}" -Scheduled -NoConfirm' -f $vbs) -WorkingDirectory $root
}
$trigger = if ($frequency -eq 'daily') {
  New-ScheduledTaskTrigger -Daily -At $next
} else {
  New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dow -At $next
}
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::FromHours(5))
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
$description = 'DSH weekly unattended auto update: fetch + local patches + build + smoke + restart Web GUI + verify, rollback on failure. Config: auto-update-dsh.json'
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger) -Settings $settings -Principal $principal `
  -Description $description -Force | Out-Null

Write-Output "registered scheduled task '$taskName' for $env:USERDOMAIN\$env:USERNAME (hidden via $(if ($useHidden) { 'LaunchHidden' } else { 'wscript' }), runLevel=Highest)"
Write-Output "schedule  : $frequency $time (next: $($next.ToString('yyyy-MM-dd HH:mm')))"
Write-Output 'mode      : unattended (-Scheduled -NoConfirm)'
Write-Output "config    : $configPath"
Write-Output "log dir   : $logDir"
Write-Output ''
Show-Status
