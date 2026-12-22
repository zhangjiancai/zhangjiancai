$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$pidFile = Join-Path $root '.server.pid'
$port = 8778
$stopped = $false
$denied = $false

# 1) Trust the port first: `npm start` (documented in README) and a manual
#    `node tools/serve.mjs` never write .server.pid, so the pid file goes stale
#    and the old version of this script reported "could not stop" while the
#    server kept running (2026-11-15: pid file said 11852, listener was 23076).
$conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($conn) {
  try {
    Stop-Process -Id $conn.OwningProcess -Force -ErrorAction Stop
    Write-Host "Stopped server PID $($conn.OwningProcess) (port $port)."
    $stopped = $true
  } catch {
    $denied = $true
    Write-Host "Access denied for PID $($conn.OwningProcess) (port $port): $($_.Exception.Message)"
    Write-Host "  That server was started with higher privileges (e.g. by the DSH Web GUI agent)."
    Write-Host "  Stop it from an elevated PowerShell window, or end 'node' in Task Manager."
  }
}

# 2) Fall back to the pid file for a server that is still starting up.
if (-not $stopped -and -not $denied -and (Test-Path $pidFile)) {
  $serverPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($serverPid) {
    try {
      Stop-Process -Id ([int]$serverPid) -Force -ErrorAction Stop
      Write-Host "Stopped server PID $serverPid."
      $stopped = $true
    } catch {
      Write-Host "PID $serverPid is not running (stale .server.pid)."
    }
  }
}

if ($denied) {
  # Keep a truthful pid file so an elevated run can stop the server later.
  if ($conn) { Set-Content -Path $pidFile -Value $conn.OwningProcess -Encoding ascii }
  exit 1
}

Remove-Item $pidFile -ErrorAction SilentlyContinue
if (-not $stopped) { Write-Host "No MianSheng server was listening on port $port." }
