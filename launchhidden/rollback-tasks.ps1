# Restore the scheduled-task actions saved by migrate-tasks.ps1.
#
# Reads task-actions-backup.json (written before the migration) and puts each
# task's previous action back with Set-ScheduledTask, which keeps triggers,
# settings and the run-as principal untouched.
#
# Usage:
#   pwsh -File rollback-tasks.ps1              # restore everything in the backup
#   pwsh -File rollback-tasks.ps1 -Only X,Y    # restore selected tasks
#   pwsh -File rollback-tasks.ps1 -Status      # show what the backup holds
#
# ASCII-only on purpose.

[CmdletBinding()]
param(
  [string[]]$Only = @(),
  [switch]$Status,
  [string]$BackupFile = ''
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($BackupFile -eq '') {
  # prefer the hand-verified pre-migration snapshot; fall back to the automatic one
  $orig = Join-Path $here 'task-actions-original.json'
  $auto = Join-Path $here 'task-actions-backup.json'
  $BackupFile = if (Test-Path $orig) { $orig } else { $auto }
}
if (-not (Test-Path $BackupFile)) { throw "no backup file: $BackupFile" }

$backup = Get-Content -LiteralPath $BackupFile -Raw | ConvertFrom-Json

if ($Status) {
  Write-Output ("backup taken at {0}" -f $backup.takenAt)
  foreach ($e in $backup.tasks) {
    if ($Only.Count -gt 0 -and -not ($Only -contains $e.Name)) { continue }
    Write-Output ("{0,-26} {1} {2}" -f $e.Name, $e.Action.Execute, $e.Action.Arguments)
  }
  exit 0
}

$restored = 0
foreach ($e in $backup.tasks) {
  if ($Only.Count -gt 0 -and -not ($Only -contains $e.Name)) { continue }
  if (-not (Get-ScheduledTask -TaskName $e.Name -ErrorAction SilentlyContinue)) {
    Write-Warning "task not found: $($e.Name)"
    continue
  }
  $action = New-ScheduledTaskAction -Execute $e.Action.Execute `
    -Argument $e.Action.Arguments -WorkingDirectory $e.Action.WorkingDirectory
  Set-ScheduledTask -TaskName $e.Name -Action $action | Out-Null

  $a = (Get-ScheduledTask -TaskName $e.Name).Actions | Select-Object -First 1
  if ($a.Execute -eq $e.Action.Execute) {
    Write-Output ("restored {0}  ->  {1}" -f $e.Name, $a.Execute)
    $restored++
  } else {
    Write-Output ("FAILED   {0}" -f $e.Name)
  }
}
Write-Output ""
Write-Output ("restored {0} task(s)" -f $restored)
