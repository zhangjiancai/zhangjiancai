# Stop the clock window and the keep-awake helper. The server is kept running
# unless -All is passed.
# ASCII-only on purpose (see start-clock.ps1).

[CmdletBinding()]
param([switch]$All)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$profileDir = Join-Path $env:LOCALAPPDATA 'DeskClock\chrome-profile'

Get-Process DeskClockHost -ErrorAction SilentlyContinue | ForEach-Object {
  Write-Output "stopping host pid=$($_.Id)"
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}

$chrome = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$profileDir*" }
foreach ($p in $chrome) {
  Write-Output "stopping chrome pid=$($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

$ka = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like '*keepawake.ps1*' }
foreach ($p in $ka) {
  Write-Output "stopping keepawake pid=$($p.ProcessId)"
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

if ($All) {
  $portFile = Join-Path $root 'runtime-port.txt'
  if (Test-Path $portFile) {
    $port = [int](Get-Content $portFile -Raw).Trim()
    $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    foreach ($c in $conn) {
      Write-Output "stopping server pid=$($c.OwningProcess)"
      Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
    }
  }
}

Write-Output 'stopped'
