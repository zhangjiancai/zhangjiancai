# Build the GUI and CLI into .\app. Close a running controller first.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'app'
$guiProject = Join-Path $root 'src\Gui\SupportAssistControl.Gui.csproj'
$cliProject = Join-Path $root 'src\Cli\sa-ctl.csproj'

if (Get-Process -Name 'DellSupportAssistControl' -ErrorAction SilentlyContinue) {
    throw 'DellSupportAssistControl.exe is running. Close it before rebuilding.'
}
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw 'dotnet SDK not found. .NET 10 SDK is required to build.'
}
New-Item -ItemType Directory -Force -Path $app | Out-Null

$icon = Join-Path $root 'src\Gui\app.ico'
if (-not (Test-Path -LiteralPath $icon)) {
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools\make-icon.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Icon generation failed.' }
}

function Publish-Project([string]$Project) {
    & dotnet publish $Project -c Release -r win-x64 --self-contained false `
        -p:PublishSingleFile=true -p:DebugType=None -p:DebugSymbols=false `
        -o $app --nologo -v minimal
    if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed for $Project" }
}

Publish-Project $guiProject
Publish-Project $cliProject
Get-ChildItem -LiteralPath $app -File | Sort-Object Name | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
