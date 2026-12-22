# Switch the scheduled tasks from "wscript + .vbs" to "LaunchHidden.exe + ps1".
#
# Why: Windows logs a VBScript deprecation alert every time wscript runs a .vbs,
# and VBScript will eventually be removed. LaunchHidden.exe is a WinExe (never
# creates a console) that starts the same PowerShell command, waits for it, and
# passes the exit code back, so Task Scheduler still records the real result.
# Every launch is logged (see LaunchHidden\launcher.log + <tag>.out.log).
#
# Usage:
#   pwsh -File migrate-tasks.ps1 -Status        # show current actions
#   pwsh -File migrate-tasks.ps1 -DryRun        # show what would change
#   pwsh -File migrate-tasks.ps1                # migrate everything
#   pwsh -File migrate-tasks.ps1 -Only DSH-DeskClock,DSH-DeskClock-Watchdog
#   pwsh -File rollback-tasks.ps1               # restore the previous actions
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param(
  [string[]]$Only = @(),
  [switch]$DryRun,
  [switch]$Status
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$lh = Join-Path $here 'bin\LaunchHidden.exe'
$ps5 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$ps7 = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
$backupFile = Join-Path $here 'task-actions-backup.json'

if (-not (Test-Path $lh)) { throw "missing launcher: $lh" }
if (-not (Test-Path $ps5)) { throw "missing powershell 5.1: $ps5" }
if (-not (Test-Path $ps7)) { throw "missing pwsh 7: $ps7" }

$dc = 'D:\zjc20\Documents\deepseek\deskclock'
$dex = 'D:\zjc20\Documents\deepseek\dexcast'
$dsh = 'C:\Users\zjc20\.dsh'
$tools = Join-Path $dsh 'tools'
$bridge = 'C:\Users\zjc20\deepseek-harness\wechat-bridge'

# task name -> [launcher args, task working directory, note]
$map = [ordered]@{
  'DSH-DeskClock' = @{
    Args = "--tag=deskclock --cwd=`"$dc`" --no-wait -- `"$ps5`" -NoProfile -ExecutionPolicy Bypass -File `"$dc\start-clock.ps1`""
    Work = $dc
    Note = 'was: wscript run-clock.vbs (no wait)'
  }
  'DSH-DeskClock-Watchdog' = @{
    Args = "--tag=deskclock --cwd=`"$dc`" --no-wait -- `"$ps5`" -NoProfile -ExecutionPolicy Bypass -File `"$dc\start-clock.ps1`""
    Work = $dc
    Note = 'was: wscript run-clock.vbs (no wait)'
  }
  'DSH-DeskClock-RDPConsole' = @{
    Args = "--tag=deskclock-rdpconsole --logdir=`"C:\ProgramData\LaunchHidden`" --cwd=`"$dc`" --no-wait -- `"$ps5`" -NoProfile -ExecutionPolicy Bypass -File `"$dc\tools\rdp-console.ps1`" -Watch"
    Work = $dc
    Note = 'was: wscript run-rdp-console.vbs (no wait, runs as SYSTEM)'
  }
  'DSH-Web-GUI' = @{
    Args = "--tag=web-gui --cwd=`"$tools`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$tools\start-web.ps1`" -Background"
    Work = $tools
    Note = 'was: wscript run-web-hidden.vbs (waits)'
  }
  'DSH-WeChat-Bridge' = @{
    Args = "--tag=wechat-bridge --cwd=`"$bridge`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$bridge\run-bridge.ps1`""
    Work = $bridge
    Note = 'was: wscript run-bridge-hidden.vbs (waits)'
  }
  'DSH-Prune-WslCrashes' = @{
    Args = "--tag=prune-wsl --cwd=`"$dsh`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$dsh\prune-wsl-crashes.ps1`""
    Work = $dsh
    Note = 'was: wscript run_prune_hidden.vbs (waits)'
  }
  'DSH-RDP-Keeper' = @{
    Args = "--tag=rdp-keeper --cwd=`"$dsh`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$dsh\run_rdp_keeper.ps1`""
    Work = $dsh
    Note = 'was: wscript run_rdp_keeper_hidden.vbs (waits; task is Disabled)'
  }
  'DSH-Winget-AutoUpdate' = @{
    Args = "--tag=winget-update --cwd=`"$tools`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$tools\winget-auto-update.ps1`" -Scheduled"
    Work = $tools
    Note = 'was: wscript run-winget-update-hidden.vbs -Scheduled (waits)'
  }
  'DSH-Auto-Update' = @{
    Args = "--tag=auto-update --cwd=`"$tools`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$tools\auto-update-dsh.ps1`" -Scheduled"
    Work = $tools
    Note = 'was: wscript run-auto-update-hidden.vbs -Scheduled (waits)'
  }
  'DSH-Auto-Update-Once' = @{
    Args = "--tag=auto-update --cwd=`"$tools`" -- `"$ps7`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$tools\auto-update-dsh.ps1`" -Scheduled"
    Work = $tools
    Note = 'was: wscript run-auto-update-hidden.vbs -Scheduled (waits)'
  }
  'DexCast Service' = @{
    Args = "--tag=dexcast --cwd=`"$dex`" --no-wait -- `"$ps5`" -NoProfile -ExecutionPolicy Bypass -File `"$dex\dexcast-service.ps1`""
    Work = $dex
    Note = 'was: wscript run-dexcast-service.vbs (no wait)'
  }
}

$names = @($map.Keys)
if ($Only.Count -gt 0) {
  $names = $names | Where-Object { $Only -contains $_ }
  if ($names.Count -eq 0) { throw "none of -Only matched a known task" }
}

function Get-ActionSummary($task) {
  $a = $task.Actions | Select-Object -First 1
  return [pscustomobject]@{
    Execute = $a.Execute
    Arguments = $a.Arguments
    WorkingDirectory = $a.WorkingDirectory
  }
}

if ($Status) {
  foreach ($n in $names) {
    $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
    if (-not $t) { Write-Output ("{0,-26} MISSING" -f $n); continue }
    $a = Get-ActionSummary $t
    $kind = if ($a.Execute -like '*LaunchHidden*') { 'LaunchHidden' } elseif ($a.Execute -like '*wscript*') { 'wscript(.vbs)' } else { $a.Execute }
    Write-Output ("{0,-26} {1,-16} {2}" -f $n, $kind, $t.State)
  }
  exit 0
}

# ---- backup every action we are about to touch ----
$backup = [ordered]@{ takenAt = (Get-Date).ToString('s'); tasks = @() }
foreach ($n in $names) {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if (-not $t) { Write-Warning "task not found: $n"; continue }
  $backup.tasks += [pscustomobject]@{
    Name = $n
    Action = Get-ActionSummary $t
  }
}
if (-not $DryRun -and $backup.tasks.Count -gt 0) {
  $json = $backup | ConvertTo-Json -Depth 6
  # keep the newest as the canonical rollback source, plus a timestamped copy
  Set-Content -LiteralPath $backupFile -Value $json -Encoding UTF8
  $stamp = Join-Path $here ('task-actions-backup-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '.json')
  Set-Content -LiteralPath $stamp -Value $json -Encoding UTF8
  Write-Output "backup written: $backupFile"
}

# ---- apply ----
$changed = 0
foreach ($n in $names) {
  if (-not ($map[$n])) { continue }
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if (-not $t) { Write-Warning "task not found: $n"; continue }

  $old = Get-ActionSummary $t
  $newArgs = $map[$n].Args
  $newWork = $map[$n].Work

  if ($DryRun) {
    Write-Output "--- $n (dry run) ---"
    Write-Output ("  old: {0} {1}" -f $old.Execute, $old.Arguments)
    Write-Output ("  new: {0} {1}" -f $lh, $newArgs)
    continue
  }

  $action = New-ScheduledTaskAction -Execute $lh -Argument $newArgs -WorkingDirectory $newWork
  try {
    Set-ScheduledTask -TaskName $n -Action $action | Out-Null
  } catch {
    # Tasks registered with LogonType=Password need the stored password to be
    # re-applied; Set-ScheduledTask cannot do that, so fall back to schtasks
    # /change, which only rewrites the action.
    $out = & schtasks /change /tn $n /tr "`"$lh`" $newArgs" 2>&1
    if ($LASTEXITCODE -ne 0) {
      Write-Output ("SKIP    {0}: {1}" -f $n, ($_.Exception.Message -split "`n")[0])
      Write-Output ("        schtasks fallback: {0}" -f (($out -join ' ').Trim()))
      continue
    }
  }

  # verify by reading back
  $after = Get-ScheduledTask -TaskName $n
  $a = Get-ActionSummary $after
  if ($a.Execute -ne $lh) {
    Write-Output ("FAILED  {0}: readback mismatch" -f $n)
    Write-Output ("   execute={0}" -f $a.Execute)
    continue
  }
  $changed++
  Write-Output ("OK      {0}  ({1})" -f $n, $map[$n].Note)
}

if (-not $DryRun) {
  Write-Output ""
  Write-Output ("migrated {0} task(s); backup: {1}" -f $changed, $backupFile)
  Write-Output "rollback:  pwsh -File rollback-tasks.ps1"
}
