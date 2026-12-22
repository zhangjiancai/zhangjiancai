<#
  cam-send.ps1 — 用彩色摄像头抓一帧，直接推到微信（走 DSH wechat-bridge 的媒体通道）。

  为什么是 .ps1 且必须用 Windows PowerShell 5.1 跑：
    WinRT 的类型投影只有 powershell.exe 5.1 有；pwsh 7 里 [Windows.Media.Capture.MediaCapture, ...] 拿不到。
  为什么全文件只有 ASCII：
    powershell.exe 5.1 读没有 BOM 的文件时按 ANSI 解码，中文注释/字符串会被拆坏、直接语法错误。
  中文请通过参数传进来（-Caption），参数走 UTF-16 命令行，不会被 ANSI 影响。

  用法：
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File cam-send.ps1
    powershell.exe ... -File cam-send.ps1 -Caption "门口的包裹到了"
    powershell.exe ... -File cam-send.ps1 -NoSend            # 只抓拍不发送
    powershell.exe ... -File cam-send.ps1 -Out D:\a.jpg -Burst 20

  退出码：0 成功；2 没找到彩色摄像头；3 抓到的帧全黑（镜头被挡/环境全黑）；4 发送失败。
#>
[CmdletBinding()]
param(
  # 附在图片前面的一句话（单独一条消息，桥接会把 caption 与媒体分开发）
  [string]$Caption = '',
  # 抓拍落盘位置，默认 %TEMP%\dsh-cam\cam-<时间戳>.jpg
  [string]$Out = '',
  # 连拍帧数：驱动不暴露曝光控制，只能靠多拍取最亮帧
  [int]$Burst = 12,
  # 最亮帧的平均亮度低于这个值就当"没进光"
  [double]$MinLuma = 40,
  # 只抓拍，不推微信
  [switch]$NoSend,
  # 桥接目录（send-media.mjs 在这里）
  [string]$BridgeDir = 'C:\Users\zjc20\deepseek-harness\wechat-bridge',
  # 想强制指定设备名片段（默认自动挑非 IR 的那颗）
  [string]$DeviceMatch = ''
)
$ErrorActionPreference = 'Stop'

if ($Burst -lt 1) { throw '-Burst 至少为 1' }
if (-not $Out) {
  $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
  $Out = Join-Path (Join-Path $env:TEMP 'dsh-cam') ('cam-' + $stamp + '.jpg')
}
$outDir = Split-Path -Parent $Out
if ($outDir -and -not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }

# ---------- WinRT 异步等待 ----------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
$asTaskOp = ($ext | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$asTaskAct = ($ext | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
if (-not $asTaskOp -or -not $asTaskAct) { throw 'AsTask 反射失败：这台机器的 .NET 与预期不符' }

function Await-Op([object]$op, [Type]$type, [int]$ms = 25000) {
  $t = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $t.Wait($ms)) { throw "异步操作超时（$ms ms）" }
  $t.Result
}
function Await-Act([object]$act, [int]$ms = 25000) {
  $t = $asTaskAct.Invoke($null, @($act))
  if (-not $t.Wait($ms)) { throw "异步操作超时（$ms ms）" }
}

[Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime] | Out-Null
[Windows.Devices.Enumeration.DeviceClass, Windows.Devices.Enumeration, ContentType = WindowsRuntime] | Out-Null
[Windows.Devices.Enumeration.DeviceInformationCollection, Windows.Devices.Enumeration, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Capture.MediaCapture, Windows.Media, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Capture.MediaCaptureInitializationSettings, Windows.Media, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Capture.StreamingCaptureMode, Windows.Media, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.MediaProperties.ImageEncodingProperties, Windows.Media, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

function Get-MeanLuma([byte[]]$bytes) {
  $ms = New-Object System.IO.MemoryStream(, $bytes)
  $bmp = New-Object System.Drawing.Bitmap($ms)
  $sum = 0.0; $n = 0
  for ($y = 0; $y -lt $bmp.Height; $y += 24) {
    for ($x = 0; $x -lt $bmp.Width; $x += 24) {
      $c = $bmp.GetPixel($x, $y)
      $sum += (0.299 * $c.R + 0.587 * $c.G + 0.114 * $c.B); $n++
    }
  }
  $bmp.Dispose(); $ms.Dispose()
  if ($n -eq 0) { return 0 }
  [math]::Round($sum / $n, 1)
}

# ---------- 1. 挑彩色摄像头（排除 IR）----------
$devs = Await-Op ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync(
    [Windows.Devices.Enumeration.DeviceClass]::VideoCapture)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
$pick = $null
foreach ($d in $devs) {
  $isIR = ($d.Name -match 'IR|Infrared|Hello')
  Write-Verbose ("device: {0} (IR={1}, enabled={2})" -f $d.Name, $isIR, $d.IsEnabled)
  if ($isIR -or -not $d.IsEnabled) { continue }
  if ($DeviceMatch) { if ($d.Name -match [regex]::Escape($DeviceMatch)) { $pick = $d; break } }
  elseif (-not $pick) { $pick = $d }
}
if (-not $pick) {
  Write-Host ('没有可用的彩色摄像头。枚举到 ' + $devs.Count + ' 个：' + (($devs | ForEach-Object { $_.Name }) -join ', '))
  exit 2
}
Write-Host ('彩色摄像头：' + $pick.Name)

# ---------- 2. 连拍取最亮帧 ----------
$mc = New-Object Windows.Media.Capture.MediaCapture
$settings = New-Object Windows.Media.Capture.MediaCaptureInitializationSettings
$settings.VideoDeviceId = $pick.Id
$settings.StreamingCaptureMode = [Windows.Media.Capture.StreamingCaptureMode]::Video
$settings.MediaCategory = [Windows.Media.Capture.MediaCategory]::Media
try {
  Await-Act ($mc.InitializeAsync($settings))
  $props = [Windows.Media.MediaProperties.ImageEncodingProperties]::CreateJpeg()

  $best = $null; $bestLuma = -1.0; $bestIdx = 0
  foreach ($i in 1..$Burst) {
    $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    Await-Act ($mc.CapturePhotoToStreamAsync($props, $stream))
    $size = $stream.Size
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    Await-Op ($reader.LoadAsync([uint32]$size)) ([uint32]) | Out-Null
    $bytes = New-Object 'byte[]' $size
    $reader.ReadBytes($bytes)
    $reader.Dispose(); $stream.Dispose()
    $luma = Get-MeanLuma $bytes
    Write-Verbose ("try {0,2}: {1} bytes, luma {2}" -f $i, $bytes.Length, $luma)
    if ($luma -gt $bestLuma) { $bestLuma = $luma; $best = $bytes; $bestIdx = $i }
    if ($luma -ge 60) { break }
    Start-Sleep -Milliseconds 300
  }
} finally {
  try { $mc.Dispose() } catch { }
}

if (-not $best) { Write-Host '一帧都没抓到'; exit 3 }
[System.IO.File]::WriteAllBytes($Out, $best)
Write-Host ('抓拍：第 ' + $bestIdx + ' 帧，平均亮度 ' + $bestLuma + ' → ' + $Out)
if ($bestLuma -lt $MinLuma) {
  Write-Host ('亮度低于 ' + $MinLuma + '：镜头大概被挡（隐私拨片/合盖）或环境全黑。照片仍然发，但里面很可能只有噪点。')
}

# ---------- 3. 推到微信 ----------
if ($NoSend) { Write-Host '（-NoSend：只抓拍，没有发送）'; exit 0 }

$node = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
if (-not (Test-Path $node)) { Write-Host ('找不到 node：' + $node); exit 4 }
$sender = Join-Path $BridgeDir 'send-media.mjs'
if (-not (Test-Path $sender)) { Write-Host ('找不到发送脚本：' + $sender); exit 4 }

$sendArgs = @($sender, $Out)
if ($Caption) { $sendArgs += @('--caption', $Caption) }
$result = & $node @sendArgs 2>&1
$result | ForEach-Object { Write-Host ("[send-media] " + $_) }
if ($LASTEXITCODE -ne 0) { Write-Host ('发送失败，退出码 ' + $LASTEXITCODE); exit 4 }
Write-Host '已发到微信。'
