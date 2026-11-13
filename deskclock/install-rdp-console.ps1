# Turn ON "hand the RDP session back to the physical console on disconnect".
#
# Effect: when you disconnect RDP, the session moves to the physical console,
# still logged in and unlocked, so the wallpaper clock keeps showing.
# A manual Win+L is never undone - the watcher checks for LogonUI first.
#
# Requires admin (tscon needs it), so the task is registered as HIGHEST.
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param([string]$TaskName = 'DSH-DeskClock-RDPConsole', [switch]$DryRun)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs = Join-Path $root 'run-rdp-console.vbs'
$flag = Join-Path $root 'rdp-console.enabled'
if (-not (Test-Path $vbs)) { throw "missing $vbs" }

if ($DryRun) {
  Write-Output "would create flag: $flag"
  Write-Output "would register task: $TaskName (at logon, HIGHEST)"
  exit 0
}

New-Item -ItemType File -Path $flag -Force | Out-Null
Write-Output "flag created: $flag"

& schtasks /query /tn $TaskName *> $null
if ($LASTEXITCODE -eq 0) { & schtasks /delete /tn $TaskName /f | Out-Null }

$action = 'wscript.exe "{0}"' -f $vbs
$out = & schtasks /create /tn $TaskName /tr $action /sc onstart /ru SYSTEM /rl HIGHEST /f 2>&1
if ($LASTEXITCODE -ne 0) { throw "schtasks create failed: $out" }
Write-Output "registered: $TaskName (at logon, run with highest privileges)"

Write-Output ''
Write-Output 'Start it now without logging off:'
Write-Output "  schtasks /run /tn $TaskName"
Write-Output ''
& schtasks /query /tn $TaskName /v /fo LIST | Select-String -Pattern 'TaskName|Status|Task To Run|Run As User|Run Level'
