# Lingxi offline TTS fallback: System.Speech (Windows SAPI) -> 24 kHz 16-bit mono WAV.
# ASCII-only on purpose: Windows PowerShell 5.1 mis-decodes non-BOM scripts.
# Chinese text arrives in a UTF-8 file, never on the command line.
param(
  [Parameter(Mandatory = $true)][string]$TextFile,
  [Parameter(Mandatory = $true)][string]$OutPath,
  [Parameter(Mandatory = $true)][string]$MetaPath,
  [string]$Voice = '',
  [int]$Rate = -1,
  [int]$Volume = 100
)

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  if ($Rate -lt -10) { $Rate = -10 }
  if ($Rate -gt 10) { $Rate = 10 }
  if ($Volume -lt 0) { $Volume = 0 }
  if ($Volume -gt 100) { $Volume = 100 }

  $text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8)
  if ([string]::IsNullOrWhiteSpace($text)) { throw 'Text is empty.' }

  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
    $chosen = $null

    if (-not [string]::IsNullOrWhiteSpace($Voice)) {
      $match = $voices | Where-Object { $_.VoiceInfo.Name -eq $Voice } | Select-Object -First 1
      if ($match) { $chosen = $match.VoiceInfo.Name }
    }

    # Gentle Chinese female voices first, then any installed Chinese voice, then the default.
    if (-not $chosen) {
      foreach ($candidate in @('Microsoft Huihui Desktop', 'Microsoft Huihui', 'Microsoft Yaoyao')) {
        $match = $voices | Where-Object { $_.VoiceInfo.Name -eq $candidate } | Select-Object -First 1
        if ($match) { $chosen = $match.VoiceInfo.Name; break }
      }
    }
    if (-not $chosen) {
      $match = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' -and $_.VoiceInfo.Gender -eq 'Female' } | Select-Object -First 1
      if ($match) { $chosen = $match.VoiceInfo.Name }
    }
    if (-not $chosen) {
      $match = $voices | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1
      if ($match) { $chosen = $match.VoiceInfo.Name }
    }
    if (-not $chosen) {
      $chosen = $synth.Voice.Name
      if ([string]::IsNullOrWhiteSpace($chosen)) { throw 'No enabled speech synthesis voice is installed.' }
    }

    $synth.SelectVoice($chosen)
    $synth.Rate = $Rate
    $synth.Volume = $Volume

    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
      24000,
      [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
      [System.Speech.AudioFormat.AudioChannel]::Mono
    )
    $synth.SetOutputToWaveFile($OutPath, $format)
    try {
      $synth.Speak($text)
    } finally {
      $synth.SetOutputToNull()
    }

    if (-not (Test-Path -LiteralPath $OutPath)) { throw 'System.Speech did not produce an output file.' }
    $bytes = (Get-Item -LiteralPath $OutPath).Length
    if ($bytes -le 44) { throw 'System.Speech produced an empty WAV file.' }

    $meta = @{ ok = $true; voice = $chosen; format = 'wav'; sampleRate = 24000; bits = 16; channels = 1; bytes = $bytes } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($MetaPath, $meta, (New-Object System.Text.UTF8Encoding($false)))
  } finally {
    $synth.Dispose()
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
