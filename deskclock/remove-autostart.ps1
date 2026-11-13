# Remove the logon task and the watchdog created by install-autostart.ps1
# ASCII-only on purpose.

[CmdletBinding()]
param(
  [string]$TaskName = 'DSH-DeskClock',
  [string]$WatchdogName = 'DSH-DeskClock-Watchdog'
)

$removed = 0
foreach ($name in @($TaskName, $WatchdogName)) {
  & schtasks /query /tn $name *> $null
  if ($LASTEXITCODE -ne 0) {
    Write-Output "not registered: $name"
    continue
  }
  & schtasks /delete /tn $name /f | Out-Null
  Write-Output "removed: $name"
  $removed++
}

if ($removed -eq 0) {
  Write-Output 'nothing to remove'
}
