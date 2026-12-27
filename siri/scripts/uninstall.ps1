# Remove Siri shortcuts and logon task. User data is kept unless -Purge is passed.
param([switch]$Purge)
$ErrorActionPreference = 'SilentlyContinue'
$siriName = 'Siri'
$targets = @(
  (Join-Path $env:APPDATA ('Microsoft\Windows\Start Menu\Programs\' + $siriName + '.lnk')),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) ($siriName + '.lnk'))
)
foreach ($target in $targets) {
  if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force; Write-Host "Removed $target" }
}
Unregister-ScheduledTask -TaskName 'DSH-Siri' -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='Siri.exe'" | ForEach-Object {
  if ($_.ExecutablePath -and $_.ExecutablePath -like '*\siri\dist\Siri-win32-x64\Siri.exe') { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
if ($Purge) {
  $state = Join-Path $env:APPDATA 'Siri'
  if (Test-Path -LiteralPath $state) { Remove-Item -LiteralPath $state -Recurse -Force }
  Write-Host 'Removed Siri settings and logs.'
}
Write-Host 'Siri shortcuts and logon task removed.'
