# Register the desk clock autostart.
#
#   DSH-DeskClock            at logon (+20s)          -> start the clock
#   DSH-DeskClock-Watchdog   every 5 minutes          -> restart it if the
#                                                        host process died
#
# start-clock.ps1 is idempotent: it exits immediately when the server is healthy
# and the host is already running, so the watchdog costs almost nothing.
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param(
  [string]$TaskName = 'DSH-DeskClock',
  [string]$WatchdogName = 'DSH-DeskClock-Watchdog',
  [int]$DelaySeconds = 20,
  [switch]$NoWatchdog
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $root 'run-clock.vbs'
if (-not (Test-Path $vbs)) { throw "missing $vbs" }

$action = 'wscript.exe "{0}"' -f $vbs

function Remove-Task([string]$name) {
  & schtasks /query /tn $name *> $null
  if ($LASTEXITCODE -eq 0) { & schtasks /delete /tn $name /f | Out-Null }
}

Remove-Task $TaskName
$delay = '0000:{0:00}' -f $DelaySeconds
$out = & schtasks /create /tn $TaskName /tr $action /sc onlogon /delay $delay /f /rl LIMITED 2>&1
if ($LASTEXITCODE -ne 0) { throw "schtasks create failed: $out" }
Write-Output "registered: $TaskName (at logon, +$DelaySeconds s)"

if (-not $NoWatchdog) {
  Remove-Task $WatchdogName
  $out2 = & schtasks /create /tn $WatchdogName /tr $action /sc minute /mo 5 /f /rl LIMITED 2>&1
  if ($LASTEXITCODE -ne 0) { throw "watchdog create failed: $out2" }
  Write-Output "registered: $WatchdogName (every 5 min, self-healing)"
}

Write-Output ''
& schtasks /query /tn $TaskName /v /fo LIST | Select-String -Pattern 'TaskName|Status|Task To Run|Schedule Type'
if (-not $NoWatchdog) {
  & schtasks /query /tn $WatchdogName /v /fo LIST | Select-String -Pattern 'TaskName|Status|Task To Run|Schedule Type'
}
