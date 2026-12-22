# Register / control the DSH-Personal-Portal scheduled task (Windows, current user).
# ASCII-only source so Windows PowerShell 5.1 can run it as well as pwsh 7.
[CmdletBinding()]
param(
  [switch]$NoStart,
  [switch]$Status,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$TaskName = 'DSH-Personal-Portal'
$root = Split-Path -Parent $PSScriptRoot
$server = Join-Path $root 'server.mjs'
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$launchHidden = Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin\LaunchHidden.exe'

if ($Status) {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $task) { Write-Output "task '$TaskName' is not registered"; exit 1 }
  Write-Output "task      : $($task.TaskName) [$($task.State)]"
  Write-Output "action    : $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
  try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3090/api/health' -TimeoutSec 3
    Write-Output "portal    : ok=$($health.ok) version=$($health.version)"
  } catch {
    Write-Output "portal    : NOT RESPONDING on 127.0.0.1:3090"
  }
  exit 0
}

if ($Uninstall) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "removed scheduled task '$TaskName' (portal files and data were kept)"
  } else {
    Write-Output "task '$TaskName' was not registered"
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $server)) { throw "server not found: $server" }
if (-not (Test-Path -LiteralPath $node)) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { throw 'node.exe not found' }
  $node = $cmd.Source
}
if (-not (Test-Path -LiteralPath $launchHidden)) { throw "LaunchHidden.exe not found: $launchHidden" }

$userId = "$env:USERDOMAIN\$env:USERNAME"
$actionArgs = '--tag=dock-portal --cwd="' + $root + '" -- "' + $node + '" "' + $server + '"'
$action = New-ScheduledTaskAction -Execute $launchHidden -Argument $actionArgs -WorkingDirectory $root
$logon = New-ScheduledTaskTrigger -AtLogOn -User $userId
$logon.Delay = 'PT12S'
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Highest
$description = 'Dock personal toolbox portal. Hidden logon autostart + 5 minute watchdog. Port 3090. Logs: %LOCALAPPDATA%\LaunchHidden\dock-portal.out.log'

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $logon, $watchdog -Settings $settings -Principal $principal -Description $description -Force | Out-Null
Write-Output "registered scheduled task '$TaskName' for $userId (logon + 5 minute watchdog, hidden via LaunchHidden, Highest)"

if (-not $NoStart) {
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 3
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Write-Output "task state: $($task.State)"
}
