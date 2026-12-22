# AutoClick v0 - Android APK build (no Gradle, no AndroidX).
#
# Pipeline:
#   aapt2 compile -> aapt2 link (+assets) -> javac -> d8
#   -> repack with classes.dex -> zipalign -> apksigner (debug keystore)
#
# Output: android\build\autoclick.apk
# Usage:  pwsh -File build.ps1 [-Install] [-Clean]
#
# English-only on purpose: Windows PowerShell 5.1 mis-decodes BOM-less UTF-8
# scripts, so keep this file ASCII.

param(
    [switch]$Install,
    [switch]$Clean
)

$ErrorActionPreference = "Stop"

# --------------------------------------------------------------------- config
$Root        = $PSScriptRoot
$JdkHome     = "C:\Users\zjc20\.jdks\jdk-17\jdk-17.0.19+10"
$SdkRoot     = "C:\Users\zjc20\AppData\Local\Android\Sdk"
$BuildToolsDir = Join-Path $SdkRoot "build-tools\34.0.0"
$PythonExe   = "C:\Python314\python.exe"

$Aapt2       = Join-Path $BuildToolsDir "aapt2.exe"
$Zipalign    = Join-Path $BuildToolsDir "zipalign.exe"
$D8          = Join-Path $BuildToolsDir "d8.bat"
$ApkSigner   = Join-Path $BuildToolsDir "apksigner.bat"

$AppDir      = Join-Path $Root "app"
$Manifest    = Join-Path $AppDir "AndroidManifest.xml"
$ResDir      = Join-Path $AppDir "res"
$SrcDir      = Join-Path $AppDir "src"
$AssetsDir   = Join-Path $AppDir "assets"
$RepackPy    = Join-Path $AppDir "tools\repack.py"

$BuildDir    = Join-Path $Root "build"
$GenDir      = Join-Path $BuildDir "gen"
$ClassesDir  = Join-Path $BuildDir "classes"
$DexDir      = Join-Path $BuildDir "dex"
$ResZip      = Join-Path $BuildDir "compiled-resources.zip"
$BaseApk     = Join-Path $BuildDir "base-unsigned.apk"
$Keystore    = Join-Path $BuildDir "debug.keystore"
$UnalignedApk = Join-Path $BuildDir "autoclick-unaligned.apk"
$AlignedApk  = Join-Path $BuildDir "autoclick-aligned.apk"
$FinalApk    = Join-Path $BuildDir "autoclick.apk"

$MinSdk      = "26"
$TargetSdk   = "34"
$CompilePlatform = "android-34"
$AndroidJar  = Join-Path $SdkRoot "platforms\$CompilePlatform\android.jar"

# ------------------------------------------------------------------ discovery
if (-not (Test-Path $JdkHome)) {
    $cand = Get-ChildItem "C:\Users\zjc20\.jdks" -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like "jdk-17*" } | Select-Object -First 1
    if ($cand) { $JdkHome = $cand.FullName } else { throw "JDK 17 not found under C:\Users\zjc20\.jdks" }
}
$Javac   = Join-Path $JdkHome "bin\javac.exe"
$Keytool = Join-Path $JdkHome "bin\keytool.exe"

if (-not (Test-Path $PythonExe)) { $PythonExe = "python" }

$env:JAVA_HOME = $JdkHome
$env:PATH = (Join-Path $JdkHome "bin") + ";" + $env:PATH

foreach ($required in @($Javac, $Keytool, $Aapt2, $Zipalign, $D8, $ApkSigner, $AndroidJar, $Manifest)) {
    if (-not (Test-Path $required)) { throw "required tool missing: $required" }
}

# -------------------------------------------------------------------- helpers
function Invoke-Step {
    param([string]$FilePath, [string[]]$Arguments)
    Write-Host ""
    Write-Host "==> $([System.IO.Path]::GetFileName($FilePath)) $($Arguments -join ' ')" -ForegroundColor Cyan
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "step failed (exit $LASTEXITCODE): $FilePath $($Arguments -join ' ')"
    }
}

function Reset-Dir {
    param([string]$Path)
    if (Test-Path $Path) { Remove-Item -Recurse -Force $Path }
    New-Item -ItemType Directory -Force -Path $Path | Out-Null
}

# ---------------------------------------------------------------------- clean
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null
Reset-Dir $GenDir
Reset-Dir $ClassesDir
Reset-Dir $DexDir
foreach ($f in @($ResZip, $BaseApk, $UnalignedApk, $AlignedApk, $FinalApk)) {
    if (Test-Path $f) { Remove-Item -Force $f }
}
if ($Clean -and (Test-Path $Keystore)) { Remove-Item -Force $Keystore }

# ------------------------------------------------------------------- keystore
if (-not (Test-Path $Keystore)) {
    Invoke-Step $Keytool @(
        "-genkeypair",
        "-keystore", $Keystore,
        "-storepass", "android",
        "-keypass", "android",
        "-alias", "androiddebugkey",
        "-keyalg", "RSA",
        "-keysize", "2048",
        "-validity", "10000",
        "-dname", "CN=Android Debug,O=Android,C=US"
    )
}

# -------------------------------------------------------------- aapt2 compile
Invoke-Step $Aapt2 @("compile", "--dir", $ResDir, "-o", $ResZip)

# ----------------------------------------------------------------- aapt2 link
$linkArgs = @(
    "link",
    "-o", $BaseApk,
    "-I", $AndroidJar,
    "--manifest", $Manifest,
    "--java", $GenDir,
    "--min-sdk-version", $MinSdk,
    "--target-sdk-version", $TargetSdk,
    "--version-code", "1",
    "--version-name", "0.1"
)
if (Test-Path $AssetsDir) { $linkArgs += @("-A", $AssetsDir) }
$linkArgs += $ResZip
Invoke-Step $Aapt2 $linkArgs

# --------------------------------------------------------------------- javac
$javaFiles = @()
$javaFiles += Get-ChildItem -Path $SrcDir -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$javaFiles += Get-ChildItem -Path $GenDir -Recurse -Filter *.java | ForEach-Object { $_.FullName }
if ($javaFiles.Count -eq 0) { throw "no Java sources found under $SrcDir" }
Write-Host ""
Write-Host "==> javac ($($javaFiles.Count) files)" -ForegroundColor Cyan
& $Javac -source 8 -target 8 -encoding UTF-8 -Xlint:-options -classpath $AndroidJar -d $ClassesDir $javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed (exit $LASTEXITCODE)" }

# ------------------------------------------------------------------------ d8
$classFiles = @(Get-ChildItem -Path $ClassesDir -Recurse -Filter *.class | ForEach-Object { $_.FullName })
if ($classFiles.Count -eq 0) { throw "no .class files produced" }
$d8Args = @("--min-api", $MinSdk, "--lib", $AndroidJar, "--output", $DexDir) + $classFiles
Invoke-Step $D8 $d8Args
$DexFile = Join-Path $DexDir "classes.dex"
if (-not (Test-Path $DexFile)) { throw "d8 did not produce $DexFile" }

# ------------------------------------------------- repack (resources.arsc STORED)
Write-Host ""
Write-Host "==> repack base APK + classes.dex" -ForegroundColor Cyan
& $PythonExe $RepackPy $BaseApk $DexFile $UnalignedApk
if ($LASTEXITCODE -ne 0) { throw "repack failed (exit $LASTEXITCODE)" }

# ------------------------------------------------------------- zipalign/sign
Invoke-Step $Zipalign @("-f", "-p", "4", $UnalignedApk, $AlignedApk)
Invoke-Step $ApkSigner @(
    "sign",
    "--ks", $Keystore,
    "--ks-pass", "pass:android",
    "--key-pass", "pass:android",
    "--ks-key-alias", "androiddebugkey",
    "--out", $FinalApk,
    $AlignedApk
)

Write-Host ""
Write-Host "==> apksigner verify" -ForegroundColor Cyan
& $ApkSigner verify --verbose $FinalApk | Select-Object -First 6
if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed" }

$size = (Get-Item $FinalApk).Length
Write-Host ""
Write-Host "BUILD OK: $FinalApk ($([math]::Round($size / 1024.0, 1)) KiB)" -ForegroundColor Green

# --------------------------------------------------------------------- install
if ($Install) {
    $adb = Join-Path $SdkRoot "platform-tools\adb.exe"
    Invoke-Step $adb @("install", "-r", "-t", $FinalApk)
    Write-Host "INSTALLED on default device" -ForegroundColor Green
}
