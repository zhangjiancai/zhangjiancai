# DeskClock launcher: make sure the server is up, keep the display awake,
# then bring up the clock window.
#
#   -Mode wallpaper  (default)  native host reparented into the desktop layer
#   -Mode kiosk                 Chrome fullscreen kiosk
#   -Mode window                native host in a normal window (debug)
#
# NOTE: keep this file ASCII-only. It is launched by powershell.exe 5.1,
# which decodes BOM-less files as ANSI and would corrupt non-ASCII text.

[CmdletBinding()]
param(
  [ValidateSet('wallpaper', 'kiosk', 'window')]
  [string]$Mode = 'wallpaper',
  [switch]$NoChrome,
  [switch]$NoKeepAwake,
  [int]$Width = 1280,
  [int]$Height = 720
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$portFile = Join-Path $root 'runtime-port.txt'
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$log = Join-Path $logDir 'launcher.log'

function Write-Log([string]$msg) {
  $line = ('[{0}] {1}' -f (Get-Date).ToString('s'), $msg)
  Add-Content -Path $log -Value $line -Encoding UTF8
  Write-Output $line
}

function Test-Health([int]$port) {
  try {
    $r = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/api/health" -f $port) -UseBasicParsing -TimeoutSec 2
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

function Get-NodeExe {
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")) {
    if (Test-Path $p) { return $p }
  }
  throw 'node.exe not found'
}

# ---------------------------------------------------------------- 1. server

$port = 0
if (Test-Path $portFile) {
  $parsed = 0
  if ([int]::TryParse((Get-Content $portFile -Raw).Trim(), [ref]$parsed) -and (Test-Health $parsed)) { $port = $parsed }
}

if ($port -eq 0) {
  $node = Get-NodeExe
  Write-Log "starting server with $node"
  Start-Process -FilePath $node -ArgumentList 'server.mjs' -WorkingDirectory $root -WindowStyle Hidden

  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    if (Test-Path $portFile) {
      $parsed = 0
      if ([int]::TryParse((Get-Content $portFile -Raw).Trim(), [ref]$parsed) -and (Test-Health $parsed)) { $port = $parsed; break }
    }
  }
}

if ($port -eq 0) { throw 'deskclock server did not come up' }
Write-Log "server healthy on port $port"

$target = "http://127.0.0.1:$port/"

# ---------------------------------------------------------------- 2. keep awake

# In wallpaper/window mode DeskClockHost holds SetThreadExecutionState itself,
# so no extra process is needed. Only kiosk mode (Chrome) needs the helper.
if (-not $NoKeepAwake -and $Mode -eq 'kiosk') {
  $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*keepawake.ps1*' }
  if (-not $running) {
    Start-Process -FilePath 'wscript.exe' -ArgumentList ('"{0}"' -f (Join-Path $root 'run-keepawake.vbs')) -WindowStyle Hidden
    Write-Log 'keepawake started'
  }
}

if ($NoChrome) { Write-Log 'NoChrome set, exiting'; exit 0 }

# ---------------------------------------------------------------- 3. window

if ($Mode -eq 'kiosk') {
  $chromeCandidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )
  $chrome = $chromeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $chrome) { throw 'chrome.exe not found' }

  $profileDir = Join-Path $env:LOCALAPPDATA 'DeskClock\chrome-profile'
  if (-not (Test-Path $profileDir)) { New-Item -ItemType Directory -Path $profileDir -Force | Out-Null }

  $already = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$profileDir*" }
  if ($already) { Write-Log 'kiosk already open'; exit 0 }

  $arguments = @(
    "--user-data-dir=$profileDir",
    '--no-first-run', '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter', '--disable-sync',
    '--disable-background-networking', '--overscroll-history-navigation=0',
    '--disable-pinch', '--autoplay-policy=no-user-gesture-required',
    '--noerrdialogs', '--hide-crash-restore-bubble', '--disable-session-crashed-bubble',
    '--kiosk', $target, '--start-fullscreen'
  )
  Write-Log "launching chrome kiosk"
  Start-Process -FilePath $chrome -ArgumentList $arguments
  Write-Log 'done'
  exit 0
}

$hostExe = Join-Path $root 'host\bin\Release\net9.0-windows\DeskClockHost.exe'
if (-not (Test-Path $hostExe)) { throw "host not built: $hostExe (run pwsh -File build-host.ps1)" }

if (Get-Process DeskClockHost -ErrorAction SilentlyContinue) {
  Write-Log 'clock host already running'
  exit 0
}

if ($Mode -eq 'window') {
  Write-Log "launching host (window) $target"
  Start-Process -FilePath $hostExe -ArgumentList @($target, '--window')
} else {
  Write-Log "launching host (wallpaper) $target"
  Start-Process -FilePath $hostExe -ArgumentList @($target)
}
Write-Log 'done'
