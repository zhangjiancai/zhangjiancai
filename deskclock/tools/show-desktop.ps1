# Show the desktop (the Win+D effect) inside the interactive session.
#
# Used by the desk clock: when an RDP client reconnects, windows left open hide
# the wallpaper clock, so we drop to the desktop and the clock is visible.
#
# Shell.Application.MinimizeAll() is the documented equivalent of Win+D (without
# the toggle-back behaviour of ToggleDesktop), so calling it twice is harmless.
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param([switch]$Quiet)

$ErrorActionPreference = 'Stop'
try {
  $shell = New-Object -ComObject Shell.Application
  $shell.MinimizeAll()
  if (-not $Quiet) { Write-Output 'ok' }
  exit 0
} catch {
  if (-not $Quiet) { Write-Output ('error: ' + $_.Exception.Message) }
  exit 1
}
