# Keeps the display awake (the desk clock must always be visible).
# Uses SetThreadExecutionState, which behaves like "video is playing" and does
# NOT change the system power plan. Must be called by a live thread, hence the
# loop.
#
# NOTE: only used in kiosk mode. DeskClockHost holds the same request itself.
# Keep this file ASCII-only (powershell.exe 5.1 reads BOM-less files as ANSI).

$ErrorActionPreference = 'Stop'

Add-Type -Namespace DeskClock -Name NativePower -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern uint SetThreadExecutionState(uint esFlags);
'@

$ES_CONTINUOUS       = [uint32]0x80000000
$ES_SYSTEM_REQUIRED  = [uint32]0x00000001
$ES_DISPLAY_REQUIRED = [uint32]0x00000002
$flags = $ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED -bor $ES_DISPLAY_REQUIRED

Write-Output "keepawake started pid=$PID"
while ($true) {
  [void][DeskClock.NativePower]::SetThreadExecutionState($flags)
  Start-Sleep -Seconds 25
}
