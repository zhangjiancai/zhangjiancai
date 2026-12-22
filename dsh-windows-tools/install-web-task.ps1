<#
  Register / update / remove the DSH-Web-GUI scheduled task: it starts the DeepSeek Harness
  Web GUI in the current user's logon session with NO PowerShell window.

  pwsh -File install-web-task.ps1                 # register (or update) and try to start
  pwsh -File install-web-task.ps1 -NoStart        # register without starting
  pwsh -File install-web-task.ps1 -Status         # task state, listener process, recent log
  pwsh -File install-web-task.ps1 -Log            # tail .dsh\logs\web-gui.log
  pwsh -File install-web-task.ps1 -Start          # start the task without re-registering it
  pwsh -File install-web-task.ps1 -Stop           # stop the task and its web process
  pwsh -File install-web-task.ps1 -Uninstall      # stop and delete the task
  pwsh -File install-web-task.ps1 -OpenBrowser    # hidden task opens the Web UI in a browser
  pwsh -File install-web-task.ps1 -Limited        # run with normal (non-admin) rights
  pwsh -File install-web-task.ps1 -Port 3081      # use another listening port

  Why a scheduled task instead of a Windows service: a service runs in session 0 without the
  interactive user token, so DSH would lose the user profile, browser, camera, and desktop
  integrations it has today, and running it as the user would need a stored password. This
  task starts at logon, runs hidden through wscript, and a 5-minute watchdog restarts it after
  a crash. The task runs elevated by default because the current Web GUI does too; pass
  -Limited to drop the administrator token.

  Hidden autostart chain: wscript -> run-web-hidden.vbs -> start-web.ps1 -Background -> node.
  Log: <dsh-home>\logs\web-gui.log
#>[CmdletBinding()]
param(
  [switch]$Uninstall,
  [switch]$Status,
  [switch]$Log,
  [switch]$Stop,
  [switch]$Start,
  [switch]$NoStart,
  [switch]$OpenBrowser,
  [switch]$Limited,
  [int]$Port = 3080
)

$ErrorActionPreference = 'Stop'
$TaskName = 'DSH-Web-GUI'
$root = $PSScriptRoot
$startScript = Join-Path $root 'start-web.ps1'
$vbs = Join-Path $root 'run-web-hidden.vbs'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logFile = Join-Path (Join-Path $dshHome 'logs') 'web-gui.log'

# One process per listening socket; usually just one socket on 127.0.0.1.
function Get-WebListeners {
  $seen = @{}
  foreach ($connection in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
    $ownerId = [int]$connection.OwningProcess
    if ($seen.ContainsKey($ownerId)) { continue }
    $seen[$ownerId] = $true
    $process = Get-Process -Id $ownerId -ErrorAction SilentlyContinue
    if ($process) { $process }
  }
}

# True only for the node process that runs this checkout's web app, so -Stop/-Uninstall never
# kill an unrelated service that happens to listen on the same port.
function Test-DshWebProcess([int]$ProcessId) {
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
  if (-not $cim -or -not $cim.CommandLine) { return $false }
  return ($cim.CommandLine -match 'apps[\\/]cli[\\/]src[\\/]bin\.ts' -and $cim.CommandLine -match '(\s|")web(\s|"|$)')
}

function Wait-Port([bool]$Listening, [int]$TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $now = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue).Count -gt 0
    if ($now -eq $Listening) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

function Show-TaskStatus {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $task) { Write-Output "task '$TaskName' is not registered"; return }
  $info = Get-ScheduledTaskInfo -TaskName $TaskName
  Write-Output "task      : $($task.TaskName) [$($task.State)]"
  Write-Output "user      : $($task.Principal.UserId)  logon=$($task.Principal.LogonType)  runLevel=$($task.Principal.RunLevel)"
  Write-Output "last run  : $($info.LastRunTime)  result=$($info.LastTaskResult)"
  Write-Output "next run  : $($info.NextRunTime)"
  Write-Output "action    : $($task.Actions[0].Execute) $($task.Actions[0].Arguments)"
  Write-Output "log       : $logFile"
  $listeners = @(Get-WebListeners)
  if ($listeners.Count -eq 0) {
    Write-Output "listener  : (port $Port is not listening)"
  } else {
    foreach ($process in $listeners) {
      $kind = if (Test-DshWebProcess $process.Id) { 'dsh-web' } else { 'NOT dsh web' }
      Write-Output "listener  : port=$Port pid=$($process.Id) name=$($process.ProcessName) ($kind)"
    }
  }
  if (Test-Path -LiteralPath $logFile) {
    $tail = @(Get-Content -LiteralPath $logFile -Tail 3 -ErrorAction SilentlyContinue)
    if ($tail.Count -gt 0) {
      Write-Output 'log tail  :'
      foreach ($line in $tail) { Write-Output "  $line" }
    }
  }
}

function Stop-WebTask {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 2
  $killed = 0
  foreach ($process in @(Get-WebListeners)) {
    if (Test-DshWebProcess $process.Id) {
      Write-Output "stopping pid=$($process.Id) node (port $Port)"
      & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F 2>$null | Out-Null
      $killed++
    } else {
      Write-Warning "port $Port is held by pid=$($process.Id) $($process.ProcessName), which is not a dsh web process; left it alone"
    }
  }
  if ($killed -gt 0) { [void](Wait-Port $false 10) }
  Write-Output "stopped scheduled task '$TaskName' ($killed web process tree(s) killed)"
}

if ($Status) { Show-TaskStatus; return }

if ($Log) {
  if (Test-Path -LiteralPath $logFile) {
    Get-Content -LiteralPath $logFile -Tail 40
  } else {
    Write-Output "no log yet: $logFile"
  }
  return
}

if ($Start) {
  if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) {
    throw "task '$TaskName' is not registered; run this script without -Start first"
  }
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 5
  Show-TaskStatus
  return
}

if ($Stop) { Stop-WebTask; return }

if ($Uninstall) {
  Stop-WebTask
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "removed scheduled task '$TaskName'"
  }
  return
}

if (-not (Test-Path -LiteralPath $startScript)) { throw "start script not found: $startScript" }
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

$runLevel = if ($Limited) { 'Limited' } else { 'Highest' }
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $Limited -and -not $isAdmin) {
  throw 'registering an elevated task needs an administrator PowerShell; rerun elevated or pass -Limited'
}

$userId = "$env:USERDOMAIN\$env:USERNAME"
if ($useHidden) {
  $scriptArgs = '-Background'
  if ($OpenBrowser) { $scriptArgs += ' -OpenBrowser' }
  if ($Port -ne 3080) { $scriptArgs += (' --port {0}' -f $Port) }
  $actionArgument = '--tag=web-gui --cwd="' + $root + '" -- "' + $pwsh7 + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $startScript + '" ' + $scriptArgs
  $action = New-ScheduledTaskAction -Execute $launchHidden -Argument $actionArgument -WorkingDirectory $root
} else {
  $actionArgument = '//B //nologo "{0}"' -f $vbs
  if ($OpenBrowser) { $actionArgument += ' -OpenBrowser' }
  if ($Port -ne 3080) { $actionArgument += (' --port {0}' -f $Port) }
  $action = New-ScheduledTaskAction -Execute $wscript -Argument $actionArgument -WorkingDirectory $root
}

$logon = New-ScheduledTaskTrigger -AtLogOn -User $userId
$logon.Delay = 'PT15S'
# Watchdog: ask again every 5 minutes; MultipleInstances=IgnoreNew keeps it single while the
# hidden server is alive, and restarts it within 5 minutes if it crashed without a failure code.
$watchdog = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel $runLevel

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $logon, $watchdog -Settings $settings -Principal $principal `
  -Description 'DeepSeek Harness Web GUI hidden autostart. Logs: .dsh\logs\web-gui.log' -Force | Out-Null
Write-Output "registered scheduled task '$TaskName' for $userId (at logon, hidden via $(if ($useHidden) { 'LaunchHidden' } else { 'wscript' }), runLevel=$runLevel, port=$Port)"
if ($OpenBrowser) { Write-Output 'browser: the hidden task opens the Web UI at logon' }

if (-not $NoStart) {
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 5
}
Show-TaskStatus

$existing = @(Get-WebListeners)
if ($existing.Count -gt 0) {
  $owner = $existing[0]
  Write-Output ''
  Write-Output "note: port $Port is already served by pid=$($owner.Id) $($owner.ProcessName) (likely the visible terminal)."
  Write-Output '      The hidden task will take over after the next logon, after that process exits, or when the 5-minute watchdog fires.'
  Write-Output '      To switch right now, run this from a separate terminal while no agent turn is running:'
  Write-Output "        pwsh -File `"$root\switch-web-hidden.ps1`""
}
