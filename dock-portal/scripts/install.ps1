# One-shot installer / upgrader for DOCK on this machine. ASCII-only source.
[CmdletBinding()]
param(
  [switch]$NoShortcuts,
  [switch]$SkipTailscale,
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue).Source
if (-not $pwsh) { $pwsh = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe' }

& $pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'register-task.ps1') -NoStart
if (-not $NoStart) {
  Start-ScheduledTask -TaskName 'DSH-Personal-Portal'
  $ok = $false
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    try {
      $h = Invoke-RestMethod -Uri 'http://127.0.0.1:3090/api/health' -TimeoutSec 2
      if ($h.ok) { $ok = $true; break }
    } catch { }
  }
  if (-not $ok) { throw 'portal did not answer on 127.0.0.1:3090 after 20s; check %LOCALAPPDATA%\LaunchHidden\dock-portal.out.log' }
  Write-Output 'portal health: OK (http://127.0.0.1:3090)'
}

if (-not $SkipTailscale) {
  try {
    & $pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'enable-tailscale-serve.ps1')
  } catch {
    Write-Warning ('Tailscale HTTPS 8443 was not configured: ' + $_.Exception.Message)
  }
}

if (-not $NoShortcuts) {
  & $pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'create-shortcut.ps1')
}

& $pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'register-task.ps1') -Status
