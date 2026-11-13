# One-shot health check for the desk clock. Prints a PASS/FAIL table.
#
# Usage:
#   pwsh -File tools\doctor.ps1
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param()

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$results = @()

function Add-Result([string]$name, [bool]$ok, [string]$detail) {
  $script:results += [pscustomobject]@{ Check = $name; Result = $(if ($ok) { 'PASS' } else { 'FAIL' }); Detail = $detail }
}

# ---------------------------------------------------------------- 1. server

$portFile = Join-Path $root 'runtime-port.txt'
$port = 0
if (Test-Path $portFile) {
  $raw = (Get-Content $portFile -Raw).Trim()
  [void][int]::TryParse($raw, [ref]$port)
}

$health = $null
if ($port -gt 0) {
  try { $health = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 4 } catch { $health = $null }
}
Add-Result 'server health' ($null -ne $health) $(if ($health) { "port $port, up $($health.uptimeSec)s" } else { 'not reachable' })

# ---------------------------------------------------------------- 2. host process

$hostProc = Get-Process DeskClockHost -ErrorAction SilentlyContinue | Select-Object -First 1
Add-Result 'host process' ($null -ne $hostProc) $(if ($hostProc) { "pid $($hostProc.Id)" } else { 'not running' })

$hostLog = Join-Path $env:LOCALAPPDATA 'DeskClock\host.log'
$attached = $false
$attachLine = 'no log'
if (Test-Path $hostLog) {
  $lines = Get-Content $hostLog -Tail 60
  $attach = $lines | Where-Object { $_ -match 'WorkerW|Progman' } | Select-Object -Last 1
  if ($attach) {
    $attached = $true
    $attachLine = ($attach -replace '^\[[^\]]+\]\s*', '')
    if ($attachLine.Length -gt 70) { $attachLine = $attachLine.Substring(0, 70) + '...' }
  } else {
    $last = $lines | Select-Object -Last 1
    $attachLine = if ($last) { 'no attach record; last: ' + $last } else { 'log empty' }
  }
}
Add-Result 'wallpaper layer' $attached $attachLine

# ---------------------------------------------------------------- 3. keep awake

$req = (powercfg /requests 2>$null | Out-String)
$awake = $req -match 'DeskClockHost'
Add-Result 'display awake' $awake $(if ($awake) { 'SetThreadExecutionState held by host' } else { 'no DISPLAY request from host' })

# ---------------------------------------------------------------- 4. scheduled tasks

foreach ($name in @('DSH-DeskClock', 'DSH-DeskClock-Watchdog')) {
  $q = & schtasks /query /tn $name /fo LIST 2>$null
  $ok = $LASTEXITCODE -eq 0
  $status = ($q | Select-String 'Status:').Line -replace '\s+', ' '
  Add-Result "task $name" $ok $(if ($ok) { $status.Trim() } else { 'not registered' })
}

# ---------------------------------------------------------------- 5. state

if ($health) {
  try {
    $state = Invoke-RestMethod "http://127.0.0.1:$port/api/state" -TimeoutSec 4
    $idle = if ($state.presence) { "$($state.presence.idleSeconds)s" } else { 'n/a' }
    Add-Result 'clock level' $true ("{0:P0} (idle {1}, color {2})" -f $state.level, $idle, $state.color)
  } catch {
    Add-Result 'clock level' $false 'state endpoint failed'
  }

  try {
    $x = Invoke-RestMethod "http://127.0.0.1:$port/api/xiaomi/status" -TimeoutSec 4
    $okX = $x.ready -eq $true
    Add-Result 'xiaomi bridge' $okX ("phase={0}, ready={1}" -f $x.phase, $x.ready)
  } catch {
    Add-Result 'xiaomi bridge' $false 'status endpoint failed'
  }

  try {
    $w = Invoke-RestMethod "http://127.0.0.1:$port/api/watch/status" -TimeoutSec 4
    Add-Result 'watch bridge' $true ("phase={0}, token={1}" -f $w.phase, $w.hasToken)
  } catch {
    Add-Result 'watch bridge' $false 'status endpoint failed'
  }

  try {
    $st = Invoke-RestMethod "http://127.0.0.1:$port/api/state" -TimeoutSec 4
    $linkOn = if ($st.config -and $st.config.linkage) { [bool]$st.config.linkage.enabled } else { $false }
    if (-not $linkOn) {
      Add-Result 'room linkage' $true 'off (disabled in settings)'
    } else {
      $roomOk = if ($st.room) { $st.room.ok } else { $null }
      $roomVal = if ($st.room) { $st.room.value } else { 'n/a' }
      $occupied = if ($st.room -and $st.room.occupied) { ($st.room.occupied -join ',') } else { '-' }
      Add-Result 'room linkage' ($roomOk -ne $false) ("value={0}, ok={1}, occupied={2}" -f $roomVal, $roomOk, $occupied)
    }
  } catch {
    Add-Result 'room linkage' $false 'state endpoint failed'
  }
}

# ---------------------------------------------------------------- 6. encoding guard

$bad = @()
Get-ChildItem -Path $root -Recurse -Include *.ps1, *.vbs -File |
  Where-Object { $_.FullName -notmatch '\\(bin|obj|node_modules)\\' } |
  ForEach-Object {
    $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
    $n = 0
    foreach ($b in $bytes) { if ($b -gt 127) { $n++ } }
    if ($n -gt 0) { $bad += $_.Name }
  }
Add-Result 'ps1/vbs encoding' ($bad.Count -eq 0) $(if ($bad.Count -eq 0) { 'all pure ASCII' } else { $bad -join ', ' })

# ---------------------------------------------------------------- 7. logic tests

$testFile = Join-Path $root 'tools\test-level.mjs'
if (Test-Path $testFile) {
  $out = & node --test $testFile 2>&1
  $pass = $LASTEXITCODE -eq 0
  $summary = ($out | Select-String -Pattern '^# (pass|fail) ' -AllMatches | ForEach-Object { $_.Line }) -join ' '
  if (-not $summary) {
    $summary = ($out | Select-String -Pattern 'pass \d+|fail \d+' | Select-Object -First 2 | ForEach-Object { $_.Line.Trim() }) -join ' '
  }
  Add-Result 'brightness logic tests' $pass $(if ($pass) { 'node --test tools/test-level.mjs: all pass' } else { 'FAILED - run: node --test tools\test-level.mjs' })

# ---------------------------------------------------------------- 8. rdp console watcher (optional)

$rdpFlag = Join-Path $root 'rdp-console.enabled'
if (Test-Path $rdpFlag) {
  $rdpProc = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*rdp-console.ps1*' } | Select-Object -First 1
  Add-Result 'rdp console watcher' ($null -ne $rdpProc) $(if ($rdpProc) { "pid $($rdpProc.ProcessId), hands RDP back to console when unlocked" } else { 'enabled but not running' })
} else {
  Add-Result 'rdp console watcher' $true 'off (no rdp-console.enabled)'
}
}

# ---------------------------------------------------------------- report

Write-Output ''
Write-Output '=== DeskClock doctor ==='
$results | Format-Table -AutoSize -Wrap | Out-String -Width 160 | Write-Output

$failed = ($results | Where-Object { $_.Result -eq 'FAIL' }).Count
if ($failed -gt 0) {
  Write-Output "$failed check(s) FAILED"
  exit 1
}
Write-Output 'all checks passed'
exit 0
