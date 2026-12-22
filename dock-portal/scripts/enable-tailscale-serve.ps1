# Optional HTTPS entry for tailnet devices via Tailscale Serve on port 8443.
# Requires Tailscale to be logged in and Serve already permitted on the tailnet.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tailscale = (Get-Command tailscale -ErrorAction SilentlyContinue).Source
if (-not $tailscale) {
  $candidate = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (Test-Path -LiteralPath $candidate) { $tailscale = $candidate } else { throw 'tailscale.exe not found' }
}

$serveOutput = & $tailscale serve --bg --https=8443 http://127.0.0.1:3090 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw "tailscale serve failed: $serveOutput" }

$statusJson = & $tailscale status --json 2>$null | Out-String
$status = $statusJson | ConvertFrom-Json
$dns = [string]$status.Self.DNSName
$dns = $dns.TrimEnd('.')
if (-not $dns) { throw 'could not read this machine DNS name from tailscale status' }
$tailUrl = 'https://' + $dns + ':8443/'

$dataDir = Join-Path $root 'data'
if (-not (Test-Path -LiteralPath $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
$infoFile = Join-Path $dataDir 'access-info.json'
$info = @{}
if (Test-Path -LiteralPath $infoFile) {
  try {
    $raw = Get-Content -LiteralPath $infoFile -Raw | ConvertFrom-Json -AsHashtable
    if ($raw -is [hashtable]) { $info = $raw }
  } catch { }
}
$info['tailscaleUrl'] = $tailUrl
$info['tailscaleConfiguredAt'] = (Get-Date).ToString('o')
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($infoFile, (($info | ConvertTo-Json -Depth 4) + "`r`n"), $utf8)
Write-Output ('tailscale serve 8443 -> http://127.0.0.1:3090')
Write-Output ('HTTPS base: ' + $tailUrl)
Write-Output 'Re-run create-shortcut.ps1 to add the HTTPS link to data\access-links.txt.'
