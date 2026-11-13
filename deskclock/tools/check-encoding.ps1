# Fails if any .ps1 / .vbs in this project contains non-ASCII bytes.
#
# powershell.exe 5.1 and wscript read BOM-less files as ANSI (GBK on a Chinese
# system), which corrupts non-ASCII comments and can break the syntax outright.
# Keep those files pure ASCII, or save them as UTF-8 WITH BOM.
# ASCII-only on purpose.

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)

$bad = @()
Get-ChildItem -Path $root -Recurse -Include *.ps1, *.vbs -File |
  Where-Object { $_.FullName -notmatch '\\(bin|obj|node_modules)\\' } |
  ForEach-Object {
    $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
    $count = 0
    foreach ($b in $bytes) { if ($b -gt 127) { $count++ } }
    if ($count -gt 0) { $bad += [pscustomobject]@{ Bytes = $count; Path = $_.FullName } }
  }

if ($bad.Count -eq 0) {
  Write-Output 'OK: all .ps1/.vbs are pure ASCII'
  exit 0
}

$bad | Format-Table -AutoSize | Out-String | Write-Output
Write-Output 'FAIL: non-ASCII found, powershell.exe 5.1 will misparse these files'
exit 1
