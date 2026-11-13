# Rebuild the native wallpaper host (needs .NET 9 SDK).
# ASCII-only on purpose.

[CmdletBinding()]
param([switch]$Publish)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$proj = Join-Path $root 'host\DeskClockHost.csproj'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'

if ($Publish) {
  dotnet publish $proj -c Release -r win-x64 --self-contained false -o (Join-Path $root 'host\publish') --nologo
  if ($LASTEXITCODE -ne 0) { throw 'publish failed' }
  Write-Output "published to host\publish"
} else {
  dotnet build $proj -c Release --nologo -v q 2>&1 | Select-String -Pattern 'error|Build succeeded'
  if ($LASTEXITCODE -ne 0) { throw 'build failed' }
  Write-Output "built host\bin\Release\net9.0-windows\DeskClockHost.exe"
}
