# Regenerate Lingxi's STT voice test fixtures with Windows System.Speech.
# ASCII-only file; Chinese phrases are UTF-8 base64 so Windows PowerShell 5.1 decodes them safely.
param([string]$OutDir = '')

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $OutDir = Join-Path $PSScriptRoot '..\..\tests\voice\fixtures'
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path $OutDir).Path

function New-SapiFixture {
  param(
    [string]$FileName,
    [string]$TextBase64,
    [string]$Voice,
    [int]$Rate = 0,
    [int]$Volume = 100,
    [int]$SampleRate = 16000
  )
  $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($TextBase64))
  $outPath = Join-Path $OutDir $FileName
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $synth.SelectVoice($Voice)
    $synth.Rate = $Rate
    $synth.Volume = $Volume
    $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
      $SampleRate,
      [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
      [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $synth.SetOutputToWaveFile($outPath, $fmt)
    try { $synth.Speak($text) } finally { $synth.SetOutputToNull() }
    Write-Output ("{0} | {1} bytes" -f $FileName, (Get-Item -LiteralPath $outPath).Length)
  } finally {
    $synth.Dispose()
  }
}

# "How is the weather today?" (normal volume reference fixture)
New-SapiFixture -FileName 'zh-weather-sapi.wav' -TextBase64 '5LuK5aSp5aSp5rCU5oCO5LmI5qC3' -Voice 'Microsoft Huihui Desktop' -Rate -1 -Volume 100
# "Hello" (short utterance; must not be dropped by VAD)
New-SapiFixture -FileName 'zh-short-hi-sapi.wav' -TextBase64 '5L2g5aW9' -Voice 'Microsoft Huihui Desktop' -Rate 0 -Volume 100
# "How is the weather today?" at very low volume (quiet-speech robustness fixture)
New-SapiFixture -FileName 'zh-weather-quiet-sapi.wav' -TextBase64 '5LuK5aSp5aSp5rCU5oCO5LmI5qC3' -Voice 'Microsoft Huihui Desktop' -Rate -1 -Volume 8
# Hello, how are you?
New-SapiFixture -FileName 'en-hello-sapi.wav' -TextBase64 'SGVsbG8sIGhvdyBhcmUgeW91Pw==' -Voice 'Microsoft Zira Desktop' -Rate 0 -Volume 100
