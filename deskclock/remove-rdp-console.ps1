# Turn OFF the RDP->console handoff and remove its task.
# ASCII-only on purpose.

[CmdletBinding()]
param([string]$TaskName = 'DSH-DeskClock-RDPConsole')

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$flag = Join-Path $root 'rdp-console.enabled'

# 1) remove the flag so a running watcher exits on its own
if (Test-Path $flag) {
  Remove-Item $flag -Force
  Write-Output "flag removed: $flag"
} else {
  Write-Output 'flag already absent'
}

# 2) kill any running watcher
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like '*rdp-console.ps1*' } |
  ForEach-Object {
    Write-Output "stopping watcher pid=$($_.ProcessId)"
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }

# 3) remove the task
& schtasks /query /tn $TaskName *> $null
if ($LASTEXITCODE -eq 0) {
  & schtasks /delete /tn $TaskName /f | Out-Null
  Write-Output "removed task: $TaskName"
} else {
  Write-Output "task not registered: $TaskName"
}

Write-Output 'done'
