[CmdletBinding()]
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$app = Join-Path $root 'app'
$gui = Join-Path $app 'DellSupportAssistControl.exe'
$shortcutName = 'SupportAssist 开关.lnk'
$desktop = [Environment]::GetFolderPath('Desktop')
$startMenu = [Environment]::GetFolderPath('Programs')
$targets = @(
    (Join-Path $desktop $shortcutName),
    (Join-Path $startMenu $shortcutName)
)

if ($Remove) {
    foreach ($target in $targets) {
        if (Test-Path -LiteralPath $target) {
            Remove-Item -LiteralPath $target -Force
            Write-Host "Removed: $target"
        }
    }
    exit 0
}

if (-not (Test-Path -LiteralPath $gui)) {
    throw "GUI executable not found: $gui  (run build.ps1 first)"
}
$shell = New-Object -ComObject WScript.Shell
foreach ($target in $targets) {
    $lnk = $shell.CreateShortcut($target)
    $lnk.TargetPath = $gui
    $lnk.WorkingDirectory = $app
    $lnk.IconLocation = "$gui,0"
    $lnk.Description = '按需开启 Dell SupportAssist，用完自动停用并恢复后台禁用'
    $lnk.Save()
    if (-not (Test-Path -LiteralPath $target)) { throw "Shortcut was not created: $target" }
    Write-Host "Created: $target"
}
