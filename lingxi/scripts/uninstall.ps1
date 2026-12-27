# Remove Lingxi shortcuts and logon task. User data is kept unless -Purge is passed.
param([switch]$Purge)
$ErrorActionPreference = 'SilentlyContinue'
$lingxiName = -join ([char[]](0x7075, 0x7280))
$targets = @(
  (Join-Path $env:APPDATA ('Microsoft\Windows\Start Menu\Programs\' + $lingxiName + '.lnk')),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) ($lingxiName + '.lnk'))
)
foreach ($target in $targets) {
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force; Write-Host "Removed $target" }
}
Unregister-ScheduledTask -TaskName 'DSH-Lingxi' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='Lingxi.exe'" | ForEach-Object {
  if ($_.ExecutablePath -and $_.ExecutablePath -like '*\lingxi\dist\Lingxi-win32-x64\Lingxi.exe') { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
if ($Purge) {
  $state = Join-Path $env:APPDATA 'Lingxi'
  if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state -Recurse -Force }
  Write-Host 'Removed Lingxi settings and logs.'
}
Write-Host 'Lingxi shortcuts and logon task removed.'
