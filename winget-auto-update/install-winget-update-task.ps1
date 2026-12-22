<#
.SYNOPSIS
    注册 / 修改 / 查看 / 卸载 winget 自动更新计划任务。

.DESCRIPTION
    默认按 winget-auto-update.json 里的 schedule 注册：
      daily   -> 每天 HH:mm
      weekly  -> 每周 <day> HH:mm
      monthly -> 每月 <n> 日 HH:mm
    任务通过 LaunchHidden.exe 隐藏启动（缺失时才回退 wscript + .vbs），以当前用户 Highest 运行（安装软件需要管理员权限）。

    改时间不用手工编辑计划任务，改配置或直接传参数：
      pwsh -File install-winget-update-task.ps1 -At 09:30
      pwsh -File install-winget-update-task.ps1 -Frequency weekly -DayOfWeek Monday -At 09:30
      pwsh -File install-winget-update-task.ps1 -Frequency monthly -DayOfMonth 1 -At 09:30

.EXAMPLE
    pwsh -File install-winget-update-task.ps1 -Status
    pwsh -File install-winget-update-task.ps1 -DryRun
    pwsh -File install-winget-update-task.ps1 -Start
    pwsh -File install-winget-update-task.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [switch]$Status,
    [switch]$Uninstall,
    [switch]$Start,
    [switch]$RunNow,
    [switch]$DryRun,
    [switch]$NoNotify,
    [ValidateSet('daily', 'weekly', 'monthly')]
    [string]$Frequency,
    [string]$At,
    [ValidateSet('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday')]
    [string]$DayOfWeek,
    [ValidateRange(1, 28)]
    [int]$DayOfMonth
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$taskName = 'DSH-Winget-AutoUpdate'
$configPath = Join-Path $root 'winget-auto-update.json'
$mainScript = Join-Path $root 'winget-auto-update.ps1'
$vbs = Join-Path $root 'run-winget-update-hidden.vbs'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'logs'
$statePath = Join-Path $logDir 'winget-update-last.json'

function Normalize-Time {
    param([string]$Value)
    $parsed = [datetime]::MinValue
    foreach ($format in @('H:mm', 'HH:mm')) {
        if ([datetime]::TryParseExact($Value.Trim(), $format, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
            return $parsed.ToString('HH:mm')
        }
    }
    throw "时间格式不对：$Value（用 HH:mm，例如 09:30）"
}

function Set-Property {
    param($Object, [string]$Name, $Value)
    if ($Object.PSObject.Properties[$Name]) { $Object.$Name = $Value }
    else { $Object | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}

function Get-ScheduleLabel {
    param($Schedule)
    $frequency = [string]$Schedule.frequency
    $time = [string]$Schedule.time
    if ($frequency -eq 'weekly') {
        $days = @($Schedule.daysOfWeek) -join ', '
        if (-not $days) { $days = 'Monday' }
        return "每周 $days $time"
    }
    if ($frequency -eq 'monthly') {
        return "每月 $($Schedule.dayOfMonth) 日 $time"
    }
    return "每天 $time"
}

function Show-Status {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if (-not $task) {
        Write-Output "task '$taskName' is not registered"
    } else {
        $info = Get-ScheduledTaskInfo -TaskName $taskName
        $code = [int]$info.LastTaskResult
        $hex = if ($code -lt 0) { '0x' + ([uint32]($code + 4294967296)).ToString('X8') } else { '0x' + ([uint32]$code).ToString('X8') }
        Write-Output "task      : $($task.TaskName) [$($task.State)]"
        Write-Output "user      : $($task.Principal.UserId)  logon=$($task.Principal.LogonType)  runLevel=$($task.Principal.RunLevel)"
        Write-Output "last run  : $($info.LastRunTime)  result=$hex"
        Write-Output "next run  : $($info.NextRunTime)"
        Write-Output "action    : $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
    }

    if (Test-Path -LiteralPath $configPath) {
        try {
            $cfg = Get-Content -LiteralPath $configPath -Raw -Encoding utf8 | ConvertFrom-Json
            Write-Output "schedule  : $(Get-ScheduleLabel $cfg.schedule)"
            Write-Output "sources   : $((@($cfg.sources) -join ' + '))"
            Write-Output "exclude   : $(if (@($cfg.exclude).Count -gt 0) { (@($cfg.exclude) -join ', ') } else { '(none)' })"
        } catch {
            Write-Output "config    : cannot parse $configPath ($($_.Exception.Message))"
        }
    } else {
        Write-Output "config    : missing $configPath"
    }

    if (Test-Path -LiteralPath $statePath) {
        try {
            $state = Get-Content -LiteralPath $statePath -Raw -Encoding utf8 | ConvertFrom-Json
            $manual = if ($null -ne $state.counts.manual) { $state.counts.manual } else { 0 }
            $knownManual = if ($null -ne $state.counts.knownManual) { $state.counts.knownManual } else { 0 }
            Write-Output "last state: $($state.runId)  fatal=$($state.fatal)  notified=$($state.notified)"
            Write-Output "counts    : success=$($state.counts.success) failed=$($state.counts.failed) timeout=$($state.counts.timeout) manual=$manual knownManual=$knownManual excluded=$($state.counts.excluded) noop=$($state.counts.noop)"
            Write-Output "log       : $($state.log)"
        } catch { }
    }

    $latest = Get-ChildItem -LiteralPath $logDir -Filter 'winget-update-*.log' -File -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latest) {
        Write-Output "log tail  : $($latest.FullName)"
        Get-Content -LiteralPath $latest.FullName -Tail 6 -Encoding utf8 | ForEach-Object { Write-Output "  $_" }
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

if ($Start) {
    if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
        throw "task '$taskName' is not registered; register it first (run this script with no switch)"
    }
    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 3
    Show-Status
    return
}

# 手动运行主脚本：-DryRun 只检测，-RunNow 真正升级。
if ($DryRun -or $RunNow) {
    $pwshExe = (Get-Command pwsh.exe -ErrorAction Stop).Source
    $runArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $mainScript)
    if ($DryRun) { $runArgs += '-DryRun' }
    if ($NoNotify) { $runArgs += '-NoNotify' }
    & $pwshExe @runArgs
    exit $LASTEXITCODE
}

# ---------------- 注册（可同时改周期） ----------------
if (-not (Test-Path -LiteralPath $mainScript)) { throw "main script not found: $mainScript" }
if (-not (Test-Path -LiteralPath $vbs)) { throw "hidden launcher not found: $vbs" }
if (-not (Test-Path -LiteralPath $configPath)) { throw "config not found: $configPath" }

$cfg = Get-Content -LiteralPath $configPath -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $cfg.PSObject.Properties['schedule']) {
    $cfg | Add-Member -NotePropertyName schedule -NotePropertyValue ([pscustomobject]@{})
}
$schedule = $cfg.schedule
foreach ($name in @('frequency', 'time', 'daysOfWeek', 'dayOfMonth')) {
    if (-not $schedule.PSObject.Properties[$name]) {
        $defaults = @{ frequency = 'daily'; time = '10:00'; daysOfWeek = @('Monday'); dayOfMonth = 1 }
        Set-Property -Object $schedule -Name $name -Value $defaults[$name]
    }
}

$scheduleChanged = $false
if ($Frequency) { Set-Property -Object $schedule -Name 'frequency' -Value $Frequency; $scheduleChanged = $true }
if ($At) { Set-Property -Object $schedule -Name 'time' -Value (Normalize-Time $At); $scheduleChanged = $true }
if ($DayOfWeek) { Set-Property -Object $schedule -Name 'daysOfWeek' -Value @($DayOfWeek); $scheduleChanged = $true }
if ($PSBoundParameters.ContainsKey('DayOfMonth')) { Set-Property -Object $schedule -Name 'dayOfMonth' -Value $DayOfMonth; $scheduleChanged = $true }

$frequency = [string]$schedule.frequency
if ($frequency -notin @('daily', 'weekly', 'monthly')) {
    throw "schedule.frequency 只能是 daily / weekly / monthly，当前：$frequency"
}
$time = Normalize-Time ([string]$schedule.time)
$dow = if ($DayOfWeek) { $DayOfWeek } elseif (@($schedule.daysOfWeek).Count -gt 0) { [string]@($schedule.daysOfWeek)[0] } else { 'Monday' }
$dom = if ($PSBoundParameters.ContainsKey('DayOfMonth')) { $DayOfMonth } elseif ($schedule.dayOfMonth) { [int]$schedule.dayOfMonth } else { 1 }
if ($dom -lt 1 -or $dom -gt 28) { throw "dayOfMonth 只支持 1-28（保证每个月都有这一天）" }

if ($scheduleChanged) {
    $cfg | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $configPath -Encoding utf8
    Write-Output "updated config schedule: $(Get-ScheduleLabel $schedule)"
}

$timeOfDay = [datetime]::ParseExact($time, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
$next = (Get-Date).Date.Add($timeOfDay.TimeOfDay)
if ($next -le (Get-Date)) { $next = $next.AddDays(1) }
if ($frequency -eq 'weekly') {
    $target = [Enum]::Parse([DayOfWeek], $dow, $true)
    while ($next.DayOfWeek -ne $target) { $next = $next.AddDays(1) }
} elseif ($frequency -eq 'monthly') {
    while ($next.Day -ne $dom) { $next = $next.AddDays(1) }
}

$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
# LaunchHidden.exe (WinExe: never creates a console, logs every run) replaces the
# wscript + .vbs launcher; the .vbs stays only as a fallback for machines without it.
$launchHidden = Join-Path (Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin') 'LaunchHidden.exe'
$pwsh7 = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
$wingetScript = Join-Path $root 'winget-auto-update.ps1'
$useHidden = (Test-Path -LiteralPath $launchHidden) -and (Test-Path -LiteralPath $pwsh7) -and (Test-Path -LiteralPath $wingetScript)
if ($useHidden) {
    $cmdExe = $launchHidden
    $cmdArgs = '--tag=winget-update --cwd="' + $root + '" -- "' + $pwsh7 + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $wingetScript + '" -Scheduled'
} else {
    $cmdExe = $wscript
    $cmdArgs = '//B //nologo "' + $vbs + '" -Scheduled'
}
$description = 'DSH winget auto update: upgrade installed packages, save log, notify WeChat. Config: winget-auto-update.json'

if ($frequency -eq 'monthly') {
    # PowerShell 7 的 New-ScheduledTaskTrigger 没有 -Monthly；用任务 XML 注册最可靠，
    # 同时能把 StartWhenAvailable / 电池 / 3 小时上限这些设置一次写全。
    $sid = ([Security.Principal.WindowsIdentity]::GetCurrent()).User.Value
    $xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>$description</Description>
    <Author>$env:USERDOMAIN\$env:USERNAME</Author>
  </RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <UserId>$sid</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT3H</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>$($next.ToString('yyyy-MM-ddTHH:mm:ss'))</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByMonth>
        <DaysOfMonth><Day>$dom</Day></DaysOfMonth>
        <Months>
          <January /><February /><March /><April /><May /><June />
          <July /><August /><September /><October /><November /><December />
        </Months>
      </ScheduleByMonth>
    </CalendarTrigger>
  </Triggers>
  <Actions Context="Author">
    <Exec>
      <Command>$cmdExe</Command>
      <Arguments>$cmdArgs</Arguments>
      <WorkingDirectory>$root</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
    Register-ScheduledTask -TaskName $taskName -Xml $xml -Force | Out-Null
} else {
    $trigger = if ($frequency -eq 'daily') {
        New-ScheduledTaskTrigger -Daily -At $next
    } else {
        New-ScheduledTaskTrigger -Weekly -DaysOfWeek $dow -At $next
    }
    $action = New-ScheduledTaskAction -Execute $cmdExe -Argument $cmdArgs -WorkingDirectory $root
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
        -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::FromHours(3))
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger) -Settings $settings -Principal $principal -Force `
        -Description $description | Out-Null
}

Write-Output "registered scheduled task '$taskName' for $env:USERDOMAIN\$env:USERNAME (hidden via $(if ($useHidden) { 'LaunchHidden' } else { 'wscript' }), runLevel=Highest)"
Write-Output "schedule  : $frequency $time (next: $($next.ToString('yyyy-MM-dd HH:mm')))"
Write-Output "config    : $configPath"
Write-Output "log dir   : $logDir"
Write-Output ''
Show-Status
