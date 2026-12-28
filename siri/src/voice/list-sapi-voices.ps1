# List enabled Windows System.Speech (SAPI) voices as compact JSON.
# ASCII-only; called by SpeechService.listLocalVoices() (Siri 2.4 settings).
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  try {
    $items = @()
    foreach ($voice in $synth.GetInstalledVoices()) {
      if (-not $voice.Enabled) { continue }
      $info = $voice.VoiceInfo
      $items += [pscustomobject]@{
        name = $info.Name
        culture = $info.Culture.Name
        gender = [string]$info.Gender
      }
    }
    ConvertTo-Json -InputObject @($items) -Compress
  } finally {
    $synth.Dispose()
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
