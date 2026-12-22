<#
  Hand the running DeepSeek Harness Web GUI over from its visible PowerShell terminal to the
  hidden DSH-Web-GUI scheduled task.

  Run it from a SEPARATE terminal while no agent turn is running:
    pwsh -File C:\Users\zjc20\.dsh\tools\switch-web-hidden.ps1

  The browser page disconnects when the old server stops; reload it afterwards. The script
  refuses to run when it is itself inside the Web GUI process tree (for example the Agent's own
  shell), because killing that tree would abort the turn and this script.

  Prerequisite: the task is registered, see install-web-task.ps1.
#>[CmdletBinding()]
param(
  [int]$Port = 3080,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$TaskName = 'DSH-Web-GUI'
$root = $PSScriptRoot

function Get-PortListener {
  foreach ($connection in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
    $process = Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
    if ($process) { return $process }
  }
}

function Test-PortListening {
  try {
    return @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop).Count -gt 0
  } catch {
    $client = [System.Net.Sockets.TcpClient]::new()
    try { $client.Connect('127.0.0.1', $Port); return $true } catch { return $false } finally { $client.Dispose() }
  }
}

function Wait-Port([bool]$Listening, [int]$TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if ((Test-PortListening) -eq $Listening) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

function Test-DshWebProcess([int]$ProcessId) {
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
  if (-not $cim -or -not $cim.CommandLine) { return $false }
  return ($cim.CommandLine -match 'apps[\\/]cli[\\/]src[\\/]bin\.ts' -and $cim.CommandLine -match '(\s|")web(\s|"|$)')
}

function Get-AncestorProcessIds([int]$StartProcessId) {
  $ids = @()
  $seen = @{}
  $current = $StartProcessId
  while ($true) {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction SilentlyContinue
    if (-not $cim) { break }
    $parentId = [int]$cim.ParentProcessId
    if ($parentId -eq 0 -or $seen.ContainsKey($parentId)) { break }
    $seen[$parentId] = $true
    $ids += $parentId
    $current = $parentId
  }
  return $ids
}

# True when the listener was launched by the hidden task (its ancestors are the wscript launcher
# and pwsh -File start-web.ps1 -Background), so there is nothing to switch.
function Test-HiddenInstance([int]$ProcessId) {
  $seen = @{}
  $current = $ProcessId
  while ($true) {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction SilentlyContinue
    if (-not $cim) { break }
    if ($cim.CommandLine -match 'run-web-hidden\.vbs' -or $cim.CommandLine -match 'start-web\.ps1"?\s+-Background') {
      return $true
    }
    $parentId = [int]$cim.ParentProcessId
    if ($parentId -eq 0 -or $seen.ContainsKey($parentId)) { break }
    $seen[$parentId] = $true
    $current = $parentId
  }
  return $false
}

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $task) {
  throw "scheduled task '$TaskName' is not registered; run pwsh -File `"$root\install-web-task.ps1`" first"
}

$listener = Get-PortListener
if (-not $listener) {
  Write-Output "port $Port is not listening; starting the hidden task"
  Start-ScheduledTask -TaskName $TaskName
  if (Wait-Port $true 120) {
    Write-Output "done: hidden Web GUI is listening on http://127.0.0.1:$Port/"
    exit 0
  }
  throw "hidden task did not listen on port $Port within 120s; check -Status and -Log of install-web-task.ps1"
}

if (-not (Test-DshWebProcess $listener.Id)) {
  throw "port $Port is held by pid=$($listener.Id) $($listener.ProcessName), which is not a dsh web process; refusing to kill it"
}

if (Test-HiddenInstance $listener.Id) {
  Write-Output "already served by the hidden task (pid=$($listener.Id)); nothing to do: http://127.0.0.1:$Port/"
  exit 0
}

$ancestors = @(Get-AncestorProcessIds $PID)
if ($ancestors -contains $listener.Id) {
  throw "refusing: this script runs inside the Web GUI process tree (pid=$($listener.Id)). Run it from a separate terminal while no agent turn is running."
}

if (-not $Force) {
  Write-Output "This stops the current visible Web GUI (pid=$($listener.Id), port $Port) and starts the hidden DSH-Web-GUI task."
  Write-Output 'The browser page will disconnect; reload it afterwards.'
  $answer = Read-Host 'Continue? [y/N]'
  if ($answer -notmatch '^(?i)y(es)?$') { Write-Output 'cancelled'; exit 1 }
}

Write-Output "stopping visible Web GUI pid=$($listener.Id)"
& "$env:SystemRoot\System32\taskkill.exe" /PID $listener.Id /T /F 2>$null | Out-Null
if (-not (Wait-Port $false 20)) {
  throw "port $Port is still listening 20s after killing pid=$($listener.Id); stop it manually, then Start-ScheduledTask $TaskName"
}

Write-Output 'starting hidden task...'
Start-ScheduledTask -TaskName $TaskName
if (-not (Wait-Port $true 120)) {
  throw "hidden task did not listen on port $Port within 120s; check -Status and -Log of install-web-task.ps1"
}

Write-Output ''
Write-Output "done: hidden Web GUI is listening on http://127.0.0.1:$Port/"
Write-Output 'You can close this window; reload the browser tab to reconnect.'
