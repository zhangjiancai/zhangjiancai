# Lingxi LINGXI - install Start-menu / desktop shortcuts and optional logon task.
# ASCII only, so it runs cleanly in both Windows PowerShell 5.1 and PowerShell 7.
param(
  [switch]$NoShortcuts,
  [switch]$NoDesktop,
  [switch]$NoTask,
  [switch]$EnableTask,
  [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$appDir = Join-Path $root 'dist\Lingxi-win32-x64'
$exe = Join-Path $appDir 'Lingxi.exe'
if (-not (Test-Path -LiteralPath $exe)) {
  throw "Lingxi.exe was not found at $exe. Run 'npm run package' first."
}

$lingxiName = -join ([char[]](0x7075, 0x7280))
$icon = Join-Path $root 'assets\icon.ico'
$shell = New-Object -ComObject WScript.Shell

function New-LingxiShortcut([string]$Folder) {
  if (-not (Test-Path -LiteralPath $Folder)) { New-Item -ItemType Directory -Path $Folder -Force | Out-Null }
  $path = Join-Path $Folder ($lingxiName + '.lnk')
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = $appDir
  $shortcut.Description = 'Lingxi LINGXI - a living desk companion connected to DSH'
  $shortcut.WindowStyle = 1
  if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon + ',0' } else { $shortcut.IconLocation = $exe + ',0' }
  $shortcut.Save()
  Write-Host "Shortcut: $path"
}

if (-not $NoShortcuts) {
  $programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
  New-LingxiShortcut $programs
  if (-not $NoDesktop) {
    $desktop = [Environment]::GetFolderPath('Desktop')
    New-LingxiShortcut $desktop
  }
}

if (-not $NoTask) {
  $taskName = 'DSH-Lingxi'
  $action = New-ScheduledTaskAction -Execute $exe -Argument '--autostart' -WorkingDirectory $appDir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $trigger.Delay = 'PT8S'
  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Lingxi LINGXI - quiet logon start at the screen edge.' -Force | Out-Null
  if ($EnableTask) {
    Enable-ScheduledTask -TaskName $taskName | Out-Null
    Write-Host "Logon task DSH-Lingxi: enabled (starts quietly after sign-in)"
  } else {
    Disable-ScheduledTask -TaskName $taskName | Out-Null
    Write-Host "Logon task DSH-Lingxi: registered but disabled (enable it from DOCK)"
  }
}

if ($StartNow) {
  Start-Process -FilePath $exe -WorkingDirectory $appDir
  Write-Host 'Lingxi is emerging from the Start corner...'
} else {
  Write-Host 'Open the Start menu and choose Lingxi (the orb icon), or run the desktop shortcut.'
}
