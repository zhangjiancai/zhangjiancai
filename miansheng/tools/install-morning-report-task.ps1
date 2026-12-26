param(
  [string]$At = '09:00',
  [switch]$Status,
  [switch]$Start,
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$taskName = 'DSH-MianSheng-MorningReport'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$script = Join-Path $root 'tools\morning-report.mjs'
$launch = Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin\LaunchHidden.exe'

function Get-NodePath {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $common = 'C:\Program Files\nodejs\node.exe'
  if (Test-Path $common) { return $common }
  throw 'Node.js not found.'
}

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed task: $taskName"
  } else {
    Write-Host "Task not found: $taskName"
  }
  exit 0
}

if ($Status) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) {
    Write-Host "Task not found: $taskName"
    exit 1
  }
  $info = Get-ScheduledTaskInfo -TaskName $taskName
  [pscustomobject]@{
    TaskName = $task.TaskName
    State = $task.State
    Schedule = $task.Triggers[0].StartBoundary
    LastRunTime = $info.LastRunTime
    LastTaskResult = $info.LastTaskResult
    NextRunTime = $info.NextRunTime
    Action = $task.Actions[0].Execute + ' ' + $task.Actions[0].Arguments
  } | Format-List
  exit 0
}

$node = Get-NodePath
if (-not (Test-Path $launch)) { throw "LaunchHidden.exe not found: $launch" }
if (-not (Test-Path $script)) { throw "morning-report.mjs not found: $script" }
if ($At -notmatch '^\d{1,2}:\d{2}$') { throw "Invalid -At time: $At (expected HH:mm)" }

$arguments = '--tag=miansheng-morning-report --cwd="' + $root + '" -- "' + $node + '" "' + $script + '"'
if ($DryRun) {
  Write-Host "Would register task: $taskName"
  Write-Host "  Daily at: $At"
  Write-Host "  Execute : $launch"
  Write-Host "  Arguments: $arguments"
  exit 0
}

$action = New-ScheduledTaskAction -Execute $launch -Argument $arguments -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Hours 5)
$userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "Registered task: $taskName (daily at $At)"

if ($Start) {
  Start-ScheduledTask -TaskName $taskName
  Write-Host "Started task: $taskName"
}
