#Requires -Version 7.0
<#
Register (or inspect / remove) the UPS watcher scheduled task.
Usage:
  pwsh -NoProfile -File register-task.ps1
  pwsh -NoProfile -File register-task.ps1 -Status
  pwsh -NoProfile -File register-task.ps1 -Uninstall
#>
[CmdletBinding()]
param(
    [switch]$Status,
    [switch]$Uninstall,
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$taskName = 'DSH-UPS-Watcher'
$upsDir = $PSScriptRoot
$watcher = Join-Path $upsDir 'ups-watcher.ps1'
$launcher = Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin\LaunchHidden.exe'
$pwshExe = (Get-Process -Id $PID).Path

function Get-WatcherProcesses {
    @(Get-CimInstance Win32_Process -Filter "Name='pwsh.exe' OR Name='powershell.exe'" |
        Where-Object { $_.CommandLine -match 'ups-watcher\.ps1' })
}

if ($Status) {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    $procs = Get-WatcherProcesses
    if (-not $task) {
        Write-Host "Task ${taskName}: NOT REGISTERED"
    } else {
        $info = Get-ScheduledTaskInfo -TaskName $taskName
        Write-Host "Task ${taskName}: $($task.State) (enabled=$($task.Settings.Enabled))"
        Write-Host "LastRun=$($info.LastRunTime) LastResult=$($info.LastTaskResult) NextRun=$($info.NextRunTime)"
    }
    Write-Host "Watcher processes: $($procs.Count)"
    $procs | ForEach-Object { Write-Host "  pid=$($_.ProcessId)" }
    exit 0
}

if ($Uninstall) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    foreach ($proc in Get-WatcherProcesses) {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed ${taskName} and stopped its watcher process(es)."
    exit 0
}

if (-not (Test-Path -LiteralPath $launcher)) { throw "LaunchHidden not found: $launcher" }
if (-not (Test-Path -LiteralPath $watcher)) { throw "Watcher script not found: $watcher" }

$arguments = "--tag=ups-watcher --cwd=`"$upsDir`" -- `"$pwshExe`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$watcher`""
$action = New-ScheduledTaskAction -Execute $launcher -Argument $arguments
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$logonTrigger.Delay = 'PT20S'
$watchTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logonTrigger, $watchTrigger) -Principal $principal -Settings $settings -Description 'UPS HID watcher: sends power events to Mi Home through the Xiaomi central hub.' -Force | Out-Null
Write-Host "Registered ${taskName} (logon +20s, watchdog every 5 min)."

if (-not $NoStart) {
    Start-ScheduledTask -TaskName $taskName
    $deadline = (Get-Date).AddSeconds(20)
    while ((Get-Date) -lt $deadline -and @(Get-WatcherProcesses).Count -eq 0) {
        Start-Sleep -Milliseconds 500
    }
    if (@(Get-WatcherProcesses).Count -eq 0) {
        throw "Task was registered but the watcher process did not appear within 20s. Check %LOCALAPPDATA%\\LaunchHidden\\ups-watcher.out.log."
    }
    Write-Host 'Watcher process is running.'
}
