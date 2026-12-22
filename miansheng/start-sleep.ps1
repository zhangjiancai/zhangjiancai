$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 8778
$url = "http://127.0.0.1:$port/"

function Test-Port {
  param([int]$p)
  try {
    return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
  } catch {
    return $false
  }
}

if (Test-Port $port) {
  Write-Host "MianSheng is already running: $url"
  Start-Process $url
  exit 0
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Write-Host "Node.js not found. Install Node.js 18+ first." -ForegroundColor Red
  exit 1
}

$out = Join-Path $root 'server.log'
$err = Join-Path $root 'server.err.log'
$p = Start-Process -FilePath $node -ArgumentList @('tools\serve.mjs', "$port") -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Set-Content -Path (Join-Path $root '.server.pid') -Value $p.Id -Encoding ascii

for ($i = 0; $i -lt 24; $i++) {
  Start-Sleep -Milliseconds 250
  if (Test-Port $port) { break }
}

if (Test-Port $port) {
  Write-Host "MianSheng ready: $url"
  Write-Host "Keep this local server running while you sleep."
  Start-Process $url
} else {
  Write-Host "Server did not start. Check server.err.log" -ForegroundColor Red
  Get-Content $err -ErrorAction SilentlyContinue | Select-Object -Last 12
  exit 1
}
