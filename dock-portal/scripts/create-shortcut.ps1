# Create user-facing DOCK shortcuts and data\access-links.txt. ASCII-only source.
[CmdletBinding()]
param(
  [switch]$NoDesktop,
  [switch]$NoStartMenu
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dataDir = Join-Path $root 'data'
$keyFile = Join-Path $dataDir 'access-key.txt'
if (-not (Test-Path -LiteralPath $keyFile)) { throw "missing access key: $keyFile (start the portal once first)" }
$key = (Get-Content -LiteralPath $keyFile -Raw -ErrorAction Stop).Trim()
if (-not $key) { throw 'access key is empty' }

$lanIp = '127.0.0.1'
$urlFile = Join-Path $env:USERPROFILE '.dsh\logs\web-gui-url.txt'
if (Test-Path -LiteralPath $urlFile) {
  foreach ($line in @(Get-Content -LiteralPath $urlFile -ErrorAction SilentlyContinue)) {
    $t = $line.Trim()
    if ($t -match '^http://') {
      try { $lanIp = ([uri]$t).Host; break } catch { }
    }
  }
}

$lanBase = 'http://' + $lanIp + ':3090/'
$lanHttpsBase = 'https://' + $lanIp + ':3444/'
$localBase = 'http://127.0.0.1:3090/'
$tailBase = ''
$infoFile = Join-Path $dataDir 'access-info.json'
if (Test-Path -LiteralPath $infoFile) {
  try {
    $info = Get-Content -LiteralPath $infoFile -Raw | ConvertFrom-Json
    if ($info.tailscaleUrl -match '^https://') { $tailBase = ([string]$info.tailscaleUrl).TrimEnd('/') + '/' }
  } catch { }
}

$lanLink = $lanBase + '#key=' + $key
$lanHttpsLink = $lanHttpsBase + '#key=' + $key
$localLink = $localBase + '#key=' + $key
$tailLink = if ($tailBase) { $tailBase + '#key=' + $key } else { '' }

$links = @(
  'DOCK access links (local only; contains your access key; do not share)',
  ('LAN        : ' + $lanLink),
  ('LAN HTTPS  : ' + $lanHttpsLink + '  (self-signed CA; microphone works; needs DSH-Web-LAN-TLS)'),
  ('Local      : ' + $localLink),
  ('Tailscale  : ' + $(if ($tailLink) { $tailLink } else { '(not configured)' })),
  ('Bare LAN   : ' + $lanBase + '  (asks for the access key stored in data\access-key.txt)'),
  ('Bare HTTPS : ' + $lanHttpsBase + '  (asks for the access key; trust ca.cer or continue past the warning)')
)
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $dataDir 'access-links.txt'), (($links -join "`r`n") + "`r`n"), $utf8)

$icon = Join-Path $root 'public\favicon.ico'
$urlContent = "[InternetShortcut]`r`nURL=$lanLink`r`nIconFile=$icon`r`nIconIndex=0`r`n"
$dockName = ([string][char]0x6E21) + ([string][char]0x53E3) + ' DOCK'
$shortcutName = $dockName + '.url'
$written = @()

function Write-UrlShortcut([string]$dir) {
  if (-not $dir) { return }
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  $path = Join-Path $dir $shortcutName
  [System.IO.File]::WriteAllText($path, $urlContent, $utf8)
  $script:written += $path
}

if (-not $NoDesktop) { Write-UrlShortcut ([Environment]::GetFolderPath('Desktop')) }
if (-not $NoStartMenu) {
  $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
  Write-UrlShortcut $programs
}

Write-Output ('lan entry : ' + $lanBase + '  (access key is embedded in shortcut; not printed here)')
Write-Output ('lan https : ' + $lanHttpsBase + '  (link with key is in data\access-links.txt)')
if ($tailLink) { Write-Output ('tail entry: ' + $tailBase) }
Write-Output ('links file: ' + (Join-Path $dataDir 'access-links.txt'))
foreach ($p in $written) { Write-Output ('shortcut  : ' + $p) }
