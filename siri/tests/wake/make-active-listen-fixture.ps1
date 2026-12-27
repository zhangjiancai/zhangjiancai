# Synthesizes the command-only clip used by the active-listening E2E fixture.
# ASCII-only on purpose for Windows PowerShell 5.1; the Chinese phrase is UTF-8 base64:
# 现在几点了？ ("What time is it now?") -- answered by the local time skill, no network.
param([Parameter(Mandatory = $true)][string]$OutPath)

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('546w5Zyo5Yeg54K55LqG77yf'))
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $synth.SelectVoice('Microsoft Huihui Desktop')
    $synth.Rate = 0
    $synth.Volume = 100
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
      22050,
      [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
      [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $synth.SetOutputToWaveFile($OutPath, $format)
    try { $synth.Speak($text) } finally { $synth.SetOutputToNull() }
  } finally {
    $synth.Dispose()
  }
  if (-not (Test-Path -LiteralPath $OutPath)) { throw 'System.Speech produced no output.' }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
