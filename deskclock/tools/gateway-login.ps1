# Bind to the Mi Home central hub (geek edition) and export the inventory.
#
# In the Mi Home app: Hub device -> "..." -> Geek automation -> a 6-digit code
# is shown on that page. Codes rotate, so use a fresh one.
#
# Usage:
#   pwsh -File tools\gateway-login.ps1                 # interactive code prompt
#   pwsh -File tools\gateway-login.ps1 -Code 123456
#
# ASCII-only on purpose (powershell.exe 5.1 decodes BOM-less files as ANSI).

[CmdletBinding()]
param(
  [string]$BaseUrl = 'http://192.168.31.110/',
  [string]$Code
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$gw = Join-Path $root 'gateway'

if (-not (Test-Path (Join-Path $gw 'node_modules'))) {
  throw "xgg is not installed; run: cd $gw; npm install @eyaeya/xgg-cli"
}

if (-not $Code) {
  $Code = (Read-Host 'Enter the 6-digit code from the Mi Home app').Trim()
}
if ($Code -notmatch '^\d{6}$') {
  throw "code must be 6 digits, got '$Code'"
}

Write-Output "gateway: $BaseUrl"
Push-Location $gw
try {
  Write-Output '--- login ---'
  npx xgg login --base-url $BaseUrl --code $Code
  if ($LASTEXITCODE -ne 0) { throw 'login failed (the code may have expired, get a fresh one)' }

  Write-Output '--- status ---'
  npx xgg status --base-url $BaseUrl

  Write-Output '--- dump inventory ---'
  $inventory = Join-Path $gw 'inventory.json'
  npx xgg dump 2>$null | Out-File -FilePath $inventory -Encoding utf8
  if (Test-Path $inventory) {
    $len = (Get-Item $inventory).Length
    Write-Output ("inventory -> {0} ({1} bytes)" -f $inventory, $len)
  }
} finally {
  Pop-Location
}

Write-Output ''
Write-Output 'done.'
