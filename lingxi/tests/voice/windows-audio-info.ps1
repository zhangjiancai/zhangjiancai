# Ask Windows' own Shell property handlers to describe an audio file.
# Proves the OS recognizes the container/codec (type, duration, bitrate) rather than relying
# only on our own file-signature parser. ASCII-only for Windows PowerShell 5.1.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
try {
  $full = (Resolve-Path -LiteralPath $Path).Path
  $dir = Split-Path -Parent $full
  $leaf = Split-Path -Leaf $full
  $shell = New-Object -ComObject Shell.Application
  $folder = $shell.Namespace($dir)
  if ($null -eq $folder) { throw "Shell could not open directory: $dir" }
  $item = $folder.ParseName($leaf)
  if ($null -eq $item) { throw "Shell could not find file: $leaf" }

  $durationTicks = [double]($item.ExtendedProperty('System.Media.Duration'))
  $result = @{
    ok = $true
    path = $full
    itemType = [string]($item.ExtendedProperty('System.ItemTypeText'))
    durationMs = [math]::Round($durationTicks / 10000, 1)
    encodingBitrate = [int]($item.ExtendedProperty('System.Audio.EncodingBitrate'))
    sampleRate = [int]($item.ExtendedProperty('System.Audio.SampleRate'))
    channels = [int]($item.ExtendedProperty('System.Audio.ChannelCount'))
  }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
