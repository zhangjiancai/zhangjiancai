param(
  [string]$Bedtime = '',
  [string]$Wake = '',
  [switch]$Status,
  [switch]$Start,
  [switch]$Stop,
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$taskName = 'DSH-MianSheng-BackgroundWatch'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$script = Join-Path $root 'tools\background-watch.mjs'
$config = Join-Path $root 'tools\background-config.mjs'
$launch = Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin\LaunchHidden.exe'

function Get-NodePath {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $common = 'C:\Program Files\nodejs\node.exe'
  if (Test-Path $common) { return $common }
  throw 'Node.js not found.'
}
$node = Get-NodePath
$launchArgs = '--tag=miansheng-background-watch --cwd="' + $root + '" -- "' + $node + '" "' + $script + '"'

if ($Uninstall) {
  $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($existing) {
    if ($existing.State -eq 'Running') { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue }
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed task: $taskName"
  } else {
    Write-Host "Task not found: $taskName"
  }
  exit 0
}

if ($Status) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) { Write-Host "Task not found: $taskName"; exit 1 }
  $info = Get-ScheduledTaskInfo -TaskName $taskName
  $statusFile = Join-Path $root 'logs\background\status.json'
  $settingsFile = Join-Path $root 'logs\background\settings.json'
  [pscustomobject]@{
    TaskName = $task.TaskName
    State = $task.State
    LastRunTime = $info.LastRunTime
    LastTaskResult = $info.LastTaskResult
    NextRunTime = $info.NextRunTime
    Action = $task.Actions[0].Execute + ' ' + $task.Actions[0].Arguments
    BackgroundStatus = if (Test-Path $statusFile) { Get-Content $statusFile -Raw } else { '(none)' }
    BackgroundSettings = if (Test-Path $settingsFile) { Get-Content $settingsFile -Raw } else { '(none)' }
  } | Format-List
  exit 0
}

if ($Stop) {
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($task -and $task.State -eq 'Running') {
    Stop-ScheduledTask -TaskName $taskName
    Write-Host "Stopped task: $taskName"
  } else { Write-Host "Task is not running: $taskName" }
  exit 0
}

if ($Bedtime -or $Wake) {
  if ($Bedtime -and $Bedtime -notmatch '^\d{1,2}:\d{2}$') { throw "Invalid -Bedtime: $Bedtime (expected HH:mm)" }
  if ($Wake -and $Wake -notmatch '^\d{1,2}:\d{2}$') { throw "Invalid -Wake: $Wake (expected HH:mm)" }
  $cfgArgs = @($config)
  if ($Bedtime) { $cfgArgs += @('--bedtime', $Bedtime) }
  if ($Wake) { $cfgArgs += @('--wake', $Wake) }
  & $node @cfgArgs | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed to save background settings" }
}

if (-not (Test-Path $launch)) { throw "LaunchHidden.exe not found: $launch" }
if (-not (Test-Path $script)) { throw "background-watch.mjs not found: $script" }

if ($DryRun) {
  Write-Host "Would register task: $taskName"
  Write-Host "  Trigger : at logon + every 5 minutes watchdog"
  Write-Host "  Execute : $launch"
  Write-Host "  Args    : $launchArgs"
  exit 0
}

$action = New-ScheduledTaskAction -Execute $launch -Argument $launchArgs -WorkingDirectory $root
$userId = if ($env:USERDOMAIN) { "$env:USERDOMAIN\$env:USERNAME" } else { $env:USERNAME }
$logon = New-ScheduledTaskTrigger -AtLogOn -User $userId
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$description = 'MianSheng background night watch: logon autostart + 5 minute watchdog. Starts at bedtime, stops at wake, exports reports to the local service.'
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $logon, $watchdog `
  -Settings $settings -Principal $principal -Description $description -Force | Out-Null
Write-Host "Registered task: $taskName (logon + 5 minute watchdog)"

if ($Start) {
  Start-ScheduledTask -TaskName $taskName
  Write-Host "Started task: $taskName"
}
