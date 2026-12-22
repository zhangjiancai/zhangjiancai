# On-demand control for the WSL RDP keeper (task DSH-RDP-Keeper).
#
# What the keeper is: a headless xfreerdp3 client inside WSL (under Xvfb) that
# logs back into this machine, so the user's RDP session keeps an Active,
# rendering desktop while no real client is connected.
#
# Why you may want it OFF: it re-holds the session ~30s after a disconnect, so
# the physical console never gets it back. The desk clock's
# `tools\rdp-console.ps1` watcher needs the session to stay Disconnected for
# 60s before it hands the session to the console. With the keeper running that
# never happens and the clock never shows on the physical screen.
#
# Usage (admin not required):
#   pwsh -File rdp-keeper-ctl.ps1                 # status
#   pwsh -File rdp-keeper-ctl.ps1 -Off            # stop now + disable autostart
#   pwsh -File rdp-keeper-ctl.ps1 -On             # start now (autostart stays off)
#   pwsh -File rdp-keeper-ctl.ps1 -AutoOn         # re-enable boot/logon autostart
#   pwsh -File rdp-keeper-ctl.ps1 -AutoOff        # disable boot/logon autostart
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param(
  [switch]$On,
  [switch]$Off,
  [switch]$AutoOn,
  [switch]$AutoOff,
  [string]$TaskName = 'DSH-RDP-Keeper',
  [string]$Distro = 'Ubuntu-24.04'
)

$ErrorActionPreference = 'Continue'
$dsh = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$log = Join-Path $dsh 'keeper.out.log'
$vbs = Join-Path $dsh 'run_rdp_keeper_hidden.vbs'

function Show-Status {
  $task = & schtasks /query /tn $TaskName /fo LIST 2>$null
  $exists = $LASTEXITCODE -eq 0
  $disabled = $false
  if ($exists) {
    $xml = & schtasks /query /tn $TaskName /xml 2>$null | Out-String
    $disabled = ($xml -match '<Enabled>false</Enabled>' -or $xml -match '<Enabled>\s*false\s*</Enabled>')
    $stateLine = ($task | Select-String -Pattern 'Status:' | Select-Object -First 1).Line
    Write-Output ("task        : {0} ({1})" -f $TaskName, ($(if ($disabled) { 'disabled - no autostart' } else { 'enabled - starts at boot/logon' })))
    Write-Output ("task status : {0}" -f ($stateLine -replace '\s+', ' ').Trim())
  } else {
    Write-Output ("task        : {0} not registered" -f $TaskName)
  }

  $sup = Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run_rdp_keeper.ps1*' }
  $wslHost = Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*wsl_rdp_keeper.sh*' }
  $wscript = Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run_rdp_keeper_hidden.vbs*' }

  Write-Output ("supervisor  : {0}" -f $(if ($sup) { "running (pid $($sup[0].ProcessId))" } else { 'not running' }))
  Write-Output ("wsl keeper  : {0}" -f $(if ($wslHost) { "running ($($wslHost.Count) host proc)" } else { 'not running' }))
  Write-Output ("launcher    : {0}" -f $(if ($wscript) { "running (pid $($wscript[0].ProcessId))" } else { 'not running' }))

  if (Test-Path $log) {
    Write-Output 'recent log  :'
    Get-Content $log -Tail 4 | ForEach-Object { Write-Output ('  ' + $_) }
  }
}

function Stop-Keeper {
  Write-Output 'stopping keeper...'
  # 1) supervisor first, otherwise it restarts the keeper in 15s
  Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run_rdp_keeper.ps1*' } |
    ForEach-Object { Write-Output "  kill supervisor pid=$($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  Get-CimInstance Win32_Process -Filter "Name='wscript.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run_rdp_keeper_hidden.vbs*' } |
    ForEach-Object { Write-Output "  kill launcher pid=$($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  # 2) the keeper loop + xfreerdp client inside WSL
  $wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
  & $wsl -d $Distro -u root -- pkill -f wsl_rdp_keeper.sh 2>$null
  & $wsl -d $Distro -u root -- pkill -f xfreerdp 2>$null
  start-sleep -Milliseconds 800

  # 3) leftover windows-side wsl host processes for that script
  Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*wsl_rdp_keeper.sh*' } |
    ForEach-Object { Write-Output "  kill wsl host pid=$($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  Write-Output 'keeper stopped'
}

function Start-Keeper {
  if (-not (Test-Path $vbs)) { Write-Output "missing $vbs"; return }
  $running = Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*run_rdp_keeper.ps1*' }
  if ($running) { Write-Output 'keeper already running'; return }
  Write-Output 'starting keeper (autostart stays as configured)...'
  Start-Process -FilePath 'wscript.exe' -ArgumentList ('//nologo "{0}"' -f $vbs) -WindowStyle Hidden
  Start-Sleep -Seconds 3
  Write-Output 'keeper start requested'
}

function Set-Auto([bool]$enable) {
  & schtasks /query /tn $TaskName *> $null
  if ($LASTEXITCODE -ne 0) { Write-Output "task $TaskName not registered"; return }
  if ($enable) { & schtasks /change /tn $TaskName /enable | Out-Null }
  else { & schtasks /change /tn $TaskName /disable | Out-Null }
  Write-Output ("autostart: {0}" -f $(if ($enable) { 'ENABLED (boot + logon)' } else { 'DISABLED' }))
}

$did = $false
if ($AutoOff) { Set-Auto $false; $did = $true }
if ($AutoOn) { Set-Auto $true; $did = $true }
if ($Off) { Stop-Keeper; $did = $true }
if ($On) {
  Write-Output 'note: while the keeper is ON the physical screen cannot show the desk clock'
  Write-Output '      (the keeper re-holds the session Active ~30s after a disconnect)'
  Start-Keeper
  $did = $true
}

if (-not $did) { }
Show-Status
