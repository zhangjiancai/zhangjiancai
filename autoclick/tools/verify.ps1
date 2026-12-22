# AutoClick v0 - end-to-end verification harness (Windows / pwsh 7).
#
# Drives the installed test APK on the first adb device, one broadcast per round,
# pulls each round's run.log, then prints a compact summary.
#
# Usage:
#   pwsh -File tools\verify.ps1                 # build + install + 3 rounds/scenario
#   pwsh -File tools\verify.ps1 -Rounds 5 -SkipBuild
#
# English-only on purpose (Windows PowerShell 5.1 mis-decodes BOM-less UTF-8).

param(
    [int]$Rounds = 3,
    [switch]$SkipBuild,
    [switch]$SkipInstall,
    [switch]$KeepWmSize
)

$ErrorActionPreference = "Stop"

$Root    = Split-Path -Parent $PSScriptRoot
$AdbExe  = "C:\Users\zjc20\AppData\Local\Android\Sdk\platform-tools\adb.exe"
$Apk     = Join-Path $Root "android\build\autoclick.apk"
$OutDir  = Join-Path $Root "results"
$Pkg     = "com.zjc.autoclick"
$Svc     = "$Pkg/$Pkg.ClickService"
$LogPath = "/sdcard/Android/data/$Pkg/files/run.log"
$FireIn  = 8000

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

function Say($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }

# ------------------------------------------------------------------ build/deploy
if (-not $SkipBuild) {
    Say "build"
    & pwsh -NoProfile -File (Join-Path $Root "android\build.ps1") | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "build failed" }
}
if (-not (Test-Path $Apk)) { throw "apk missing: $Apk" }

if (-not $SkipInstall) {
    Say "install"
    & $AdbExe install -r -t $Apk | Out-Null
    Start-Sleep -Seconds 1
}

Say "enable accessibility + device prep"
# Re-installing kills the app, and Android does not rebind a service whose
# secure setting value did not change -> toggle it off/on first.
& $AdbExe shell settings put secure enabled_accessibility_services "" | Out-Null
& $AdbExe shell settings put secure accessibility_enabled 0 | Out-Null
Start-Sleep -Milliseconds 800
& $AdbExe shell settings put secure accessibility_enabled 1 | Out-Null
& $AdbExe shell settings put secure enabled_accessibility_services $Svc | Out-Null
& $AdbExe shell settings put global window_animation_scale 0 | Out-Null
& $AdbExe shell settings put global transition_animation_scale 0 | Out-Null
& $AdbExe shell settings put global animator_duration_scale 0 | Out-Null
& $AdbExe shell svc power stayon true | Out-Null

if (-not $KeepWmSize) {
    # 720x1600 @ 280dpi: same layout in dp, ~2.2x fewer pixels to composite.
    # This emulator renders on the CPU, so resolution dominates per-frame cost.
    & $AdbExe shell wm size 720x1600 | Out-Null
    & $AdbExe shell wm density 280 | Out-Null
    Start-Sleep -Seconds 2
}
Write-Host ("wm size: " + ((& $AdbExe shell wm size) | Out-String).Trim())

Say "warm up + wait for the service to bind"
& $AdbExe shell am start -n "$Pkg/.MainActivity" | Out-Null
$bound = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 1
    $dump = & $AdbExe shell dumpsys accessibility 2>&1 | Out-String
    if ($dump -match "Bound services:\{Service\[") { $bound = $true; break }
}
if (-not $bound) { throw "accessibility service did not bind" }
Write-Host "service bound after $($i + 1)s"

# ------------------------------------------------------------------ calibration
Say "calibrate button center (mode 0 is deterministic)"
# calib truncates run.log first, so the BTN line we read belongs to this launch.
& $AdbExe shell am broadcast -n "$Pkg/.CmdReceiver" -a "$Pkg.CMD" --es cmd calib | Out-Null
Start-Sleep -Seconds 4
$calib = (& $AdbExe shell cat $LogPath) | Out-String
$btns = [regex]::Matches($calib, "BTN mode=0 text=\S+ l=(\d+) t=(\d+) r=(\d+) b=(\d+) cx=(\d+) cy=(\d+)")
if ($btns.Count -eq 0) {
    Write-Host $calib
    throw "calibration failed: no BTN line"
}
$last = $btns[$btns.Count - 1]
$TapX = [int]$last.Groups[5].Value
$TapY = [int]$last.Groups[6].Value
Write-Host "button center = ($TapX, $TapY)"
& $AdbExe shell input keyevent KEYCODE_BACK | Out-Null
Start-Sleep -Seconds 1

# ------------------------------------------------------------------ round runner
function Run-Round {
    param(
        [string]$Tag,
        [int]$Mode,
        [int]$Method,
        [int]$Lead = 0,
        [int]$Repeats = 1,
        [int]$FireInMs = $FireIn,
        [int]$TapX = -1,
        [int]$TapY = -1,
        [int]$RefreshIn = 0,
        [int]$RefreshEvery = 1000,
        [int]$RefreshTimes = 0,
        [string]$Kw = ""
    )
    $cmd = @("shell", "am", "broadcast", "-n", "$Pkg/.CmdReceiver", "-a", "$Pkg.CMD",
        "--es", "cmd", "run", "--es", "tag", $Tag,
        "--ei", "mode", "$Mode", "--ei", "method", "$Method",
        "--ei", "fire_in", "$FireInMs", "--ei", "lead", "$Lead",
        "--ei", "repeats", "$Repeats", "--ei", "interval", "80", "--ei", "hold", "40",
        "--ei", "smart_timeout", "6000")
    if ($TapX -ge 0) { $cmd += @("--ei", "tap_x", "$TapX", "--ei", "tap_y", "$TapY") }
    if ($RefreshIn -gt 0) {
        $cmd += @("--ei", "refresh_in", "$RefreshIn", "--ei", "refresh_every", "$RefreshEvery",
            "--ei", "refresh_times", "$RefreshTimes")
    }
    if ($Kw -ne "") { $cmd += @("--es", "kw", $Kw) }
    & $AdbExe @cmd | Out-Null

    $wait = [math]::Ceiling($FireInMs / 1000) + 8
    Start-Sleep -Seconds $wait
    $txt = (& $AdbExe shell cat $LogPath) | Out-String
    Set-Content -Path (Join-Path $OutDir "$Tag.log") -Value $txt -Encoding UTF8

    $hits = [regex]::Matches($txt, "kind=(\w+) delta=(-?\d+\.?\d*)")
    $kinds = ($hits | ForEach-Object { "$($_.Groups[1].Value):$([math]::Round([double]$_.Groups[2].Value,1))" }) -join " "
    $deltas = @($hits | ForEach-Object { [double]$_.Groups[2].Value } | Sort-Object)
    $med = $null
    if ($deltas.Count -gt 0) { $med = $deltas[[int][math]::Floor($deltas.Count / 2)] }
    Write-Host ("   {0,-4} mode={1} method={2} lead={3,-4} -> hits={4}  {5}" -f $Tag, $Mode, $Method, $Lead, $deltas.Count, $kinds)
    return $med
}

# ------------------------------------------------------------------ scenarios
Say "A: fixed coord + gesture, no compensation"
$aMed = @()
for ($i = 1; $i -le $Rounds; $i++) {
    $r = Run-Round -Tag "A$i" -Mode 0 -Method 0 -TapX $TapX -TapY $TapY
    if ($null -ne $r) { $aMed += $r }
}
$lead = 0
if ($aMed.Count -gt 0) {
    $sorted = @($aMed | Sort-Object)
    $lead = [int][math]::Round($sorted[[int][math]::Floor($sorted.Count / 2)])
}
Say "median delta without compensation = $lead ms -> reusing it as lead"

Say "B: fixed coord + gesture, compensated"
for ($i = 1; $i -le $Rounds; $i++) {
    Run-Round -Tag "B$i" -Mode 0 -Method 0 -TapX $TapX -TapY $TapY -Lead $lead | Out-Null
}

Say "C: fixed coord but button moved (expect misses)"
for ($i = 1; $i -le 2; $i++) {
    Run-Round -Tag "C$i" -Mode 1 -Method 0 -TapX $TapX -TapY $TapY -Lead $lead | Out-Null
}

Say "D: keyword + node click (performAction)"
for ($i = 1; $i -le $Rounds; $i++) {
    Run-Round -Tag "D$i" -Mode 1 -Method 1 | Out-Null
}

Say "E: keyword + gesture at node center"
for ($i = 1; $i -le $Rounds; $i++) {
    Run-Round -Tag "E$i" -Mode 1 -Method 2 | Out-Null
}

Say "F: H5 (WebView) keyword find"
for ($i = 1; $i -le 2; $i++) {
    Run-Round -Tag "F$i" -Mode 2 -Method 1 | Out-Null
}

Say "G: scheduled pull-to-refresh"
Run-Round -Tag "G1" -Mode 0 -Method 0 -FireInMs 12000 -RefreshIn 4000 -RefreshEvery 800 -RefreshTimes 5 | Out-Null

Say "done: logs in $OutDir"
