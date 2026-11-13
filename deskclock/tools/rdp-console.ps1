# Hand a disconnected RDP session back to the physical console.
#
# Why: while the user is connected over RDP the physical screen sits on the logon
# UI. When RDP disconnects the session goes to "Disc" and the console keeps
# showing the logon screen, so the wallpaper clock is invisible.
# `tscon <id> /dest:console` moves that session back to the console, still
# logged in and (if it was unlocked) unlocked, so the clock shows again.
#
# Session state comes from the WTS API (in-process), NOT from `qwinsta`: spawning
# a console program from a disconnected session is what silently stalled the
# previous version (91s of disconnection produced zero log lines).
#
# Every cycle writes a heartbeat file, so a stalled loop is visible even when the
# decision never changes.
#
# Safety rule: a session that was locked before the disconnect is left alone.
#
# ASCII-only on purpose (powershell.exe 5.1 + BOM-less files).

[CmdletBinding()]
param(
  [switch]$Status,
  [switch]$DryRun,
  [switch]$Watch,
  [int]$IntervalSeconds = 3,
  [int]$GraceSeconds = 0
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
$logFile = Join-Path $logDir 'rdp-console.log'
$hbFile = Join-Path $logDir 'rdp-console-state.json'
$flagFile = Join-Path $root 'rdp-console.enabled'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class WtsSessions
{
    [StructLayout(LayoutKind.Sequential)]
    private struct WTS_SESSION_INFO
    {
        public int SessionId;
        public IntPtr pWinStationName;
        public int State;
    }

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern int WTSEnumerateSessions(IntPtr hServer, int reserved, int version, out IntPtr ppSessionInfo, out int pCount);

    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(IntPtr p);

    [DllImport("wtsapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool WTSQuerySessionInformation(IntPtr hServer, int sessionId, int infoClass, out IntPtr ppBuffer, out int pBytesReturned);

    private const int WTSUserName = 5;

    // WTS_CONNECTSTATE_CLASS
    private static readonly string[] StateNames = { "Active", "Conn", "ConnectQuery", "Shadow", "Disc", "Idle", "Listen", "Reset", "Down", "Init" };

    private static string QueryUser(int sessionId)
    {
        IntPtr buf;
        int bytes;
        if (!WTSQuerySessionInformation(IntPtr.Zero, sessionId, WTSUserName, out buf, out bytes)) return "";
        try { return buf == IntPtr.Zero ? "" : (Marshal.PtrToStringUni(buf) ?? ""); }
        finally { if (buf != IntPtr.Zero) WTSFreeMemory(buf); }
    }

    public static string[][] List()
    {
        var outList = new List<string[]>();
        IntPtr buf;
        int count;
        if (WTSEnumerateSessions(IntPtr.Zero, 0, 1, out buf, out count) == 0) return outList.ToArray();

        try
        {
            int size = Marshal.SizeOf(typeof(WTS_SESSION_INFO));
            for (int i = 0; i < count; i++)
            {
                IntPtr p = new IntPtr(buf.ToInt64() + i * size);
                var info = (WTS_SESSION_INFO)Marshal.PtrToStructure(p, typeof(WTS_SESSION_INFO));
                string state = info.State >= 0 && info.State < StateNames.Length ? StateNames[info.State] : info.State.ToString();
                outList.Add(new[]
                {
                    info.SessionId.ToString(),
                    (info.pWinStationName == IntPtr.Zero ? "" : (Marshal.PtrToStringUni(info.pWinStationName) ?? "")),
                    state,
                    QueryUser(info.SessionId)
                });
            }
        }
        finally { WTSFreeMemory(buf); }
        return outList.ToArray();
    }
}
'@

function Write-Log([string]$msg) {
  $line = ('[{0}] {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg)
  Add-Content -Path $logFile -Value $line -Encoding UTF8
  Write-Host $line
}

function Get-Sessions {
  $out = @()
  foreach ($row in [WtsSessions]::List()) {
    $out += [pscustomobject]@{
      Id    = [int]$row[0]
      Name  = $row[1]
      State = $row[2]
      User  = $row[3]
    }
  }
  return $out
}

function Get-MySessionId { return (Get-Process -Id $PID).SessionId }

function Get-LogonUiSessions {
  return @(Get-Process -Name LogonUI -ErrorAction SilentlyContinue | ForEach-Object { $_.SessionId })
}

function Get-ServerPort {
  try {
    $f = Join-Path $root 'runtime-port.txt'
    if (Test-Path $f) {
      $n = [int]((Get-Content $f -Raw).Trim())
      if ($n -gt 0) { return $n }
    }
  } catch { }
  return 7781
}

# Win+D effect: minimize everything so the wallpaper clock is visible.
# Runs through the desk clock server, which lives in the user session (COM
# objects cannot cross sessions).
function Show-Desktop {
  Start-Sleep -Seconds 3
  $port = Get-ServerPort
  try {
    $r = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/api/desktop/show" -f $port) -Method Post -TimeoutSec 20
    Write-Log ('show desktop after console handoff ({0})' -f $(if ($r.ok) { 'ok' } else { 'failed' }))
  } catch {
    Write-Log ('show-desktop after console handoff failed: ' + $_.Exception.Message)
  }
}

function Save-Heartbeat([int]$cycle, [string]$decision) {
  try {
    $payload = [pscustomobject]@{
      at       = (Get-Date).ToString('s')
      cycle    = $cycle
      decision = $decision
      myId     = (Get-MySessionId)
      logonUi  = (Get-LogonUiSessions)
      sessions = (Get-Sessions)
    }
    ($payload | ConvertTo-Json -Depth 5 -Compress) | Set-Content -Path $hbFile -Encoding UTF8
  } catch {
    # heartbeat must never break the loop
  }
}

function Invoke-Check {
  if (-not $Status -and -not (Test-Path $flagFile) -and -not $DryRun) { return 'disabled' }

  $myId = Get-MySessionId
  $sessions = Get-Sessions
  $logonUi = Get-LogonUiSessions

  # IMPORTANT: a process inside a session sees its own session as "Active" even
  # while it is disconnected, so this watcher must run outside the user session
  # (session 0 / SYSTEM). If we are still inside the user session, say so.
  $rdpRow = $sessions | Where-Object { $_.Name -like 'rdp-tcp#*' } | Select-Object -First 1

  # Remember which session is the RDP one while it is still connected: the
  # winstation name is not a reliable anchor once the session disconnects.
  if ($rdpRow -and $rdpRow.State -ne 'Disc') {
    $script:rdpId = $rdpRow.Id
    $script:lockedBefore = ($logonUi -contains $rdpRow.Id)
  }

  $cand = $null
  if ($script:rdpId) {
    $cand = $sessions | Where-Object { $_.Id -eq $script:rdpId -and $_.State -eq 'Disc' } | Select-Object -First 1
  }
  if (-not $cand) {
    $cand = $sessions | Where-Object { $_.Name -like 'rdp-tcp#*' -and $_.State -eq 'Disc' } | Select-Object -First 1
  }

  if (-not $cand) {
    $script:discSince = $null
    $script:lockedBefore = $false
    $rows = ($sessions | ForEach-Object { '{0}={1}/{2}/{3}' -f $_.Id, $_.State, $(if ($_.User) { $_.User } else { '-' }), $_.Name }) -join ' '
    return ('connected(rows={0} [{1}] myid={2} rdpId={3})' -f $sessions.Count, $rows, $myId, $script:rdpId)
  }

  if ($script:lockedBefore) {
    $script:discSince = $null
    return ('locked-before-disconnect(id={0}, logonui={1})' -f $cand.Id, ($logonUi -join ','))
  }

  Start-Sleep -Milliseconds 600
  $again = Get-Sessions | Where-Object { $_.Id -eq $cand.Id -and $_.State -eq 'Disc' } | Select-Object -First 1
  if (-not $again) { return 'state-changed-during-recheck' }

  if ($GraceSeconds -gt 0) {
    if (-not $script:discSince) {
      $script:discSince = Get-Date
      Write-Log ('disconnected (id={0}, user={1}), waiting {2}s before handing back' -f $cand.Id, $cand.User, $GraceSeconds)
      return 'grace-started'
    }
    $waited = ((Get-Date) - $script:discSince).TotalSeconds
    if ($waited -lt $GraceSeconds) { return ('waiting({0:N0}/{1}s)' -f $waited, $GraceSeconds) }
  } elseif (-not $script:discSince) {
    $script:discSince = Get-Date
    Write-Log ('disconnected (id={0}, user={1}), handing back immediately' -f $cand.Id, $cand.User)
  }

  if ($DryRun) {
    Write-Log ('DRYRUN would run: tscon {0} /dest:console' -f $cand.Id)
    return 'dryrun'
  }

  Write-Log ('RDP session {0} disconnected and not locked -> tscon {0} /dest:console' -f $cand.Id)

  $errFile = Join-Path $logDir 'rdp-console-tscon.err'
  $code = -1
  $outText = ''
  try {
    $proc = Start-Process -FilePath 'tscon.exe' -ArgumentList @("$($cand.Id)", '/dest:console') `
      -NoNewWindow -PassThru -RedirectStandardError $errFile -RedirectStandardOutput "$errFile.out"
    if ($proc.WaitForExit(10000)) {
      # parameterless WaitForExit flushes the redirected streams and populates ExitCode
      try { $proc.WaitForExit() } catch { }
      $code = $proc.ExitCode
      if (Test-Path $errFile) { $outText = ((Get-Content $errFile -Raw) + ' ' + (Get-Content "$errFile.out" -Raw)) -replace '\s+', ' ' }
    } else {
      Write-Log 'tscon did not exit within 10s, killing it'
      try { $proc.Kill() } catch { }
      $code = -2
    }
  } catch {
    $outText = $_.Exception.Message
  }

  # The exit code is not trustworthy on its own (redirected Start-Process can
  # report an empty code); verify what actually happened to the session.
  Start-Sleep -Milliseconds 700
  $after = Get-Sessions | Where-Object { $_.Id -eq $cand.Id } | Select-Object -First 1
  $moved = ($null -ne $after) -and ($after.State -ne 'Disc')
  $nowAt = if ($after) { '{0}/{1}' -f $after.State, $after.Name } else { 'gone' }

  $script:discSince = $null
  $script:lockedBefore = $false
  if ($moved -or $code -eq 0) {
    Write-Log ('tscon ok (exit={0}) - session {1} is now {2}' -f $code, $cand.Id, $nowAt)
    # The physical screen now shows the session again, with whatever windows were
    # left open on top of the wallpaper clock. Drop to the desktop straight away.
    Show-Desktop
    return 'done'
  }
  Write-Log ('tscon failed (exit={0}, session {1} still {2}): {3}' -f $code, $cand.Id, $nowAt, $outText.Trim())
  return 'failed'
}

function Invoke-Watch {
  Write-Log ('watcher started (pid={0}, my session={1}, every {2}s, grace {3}s)' -f $PID, (Get-MySessionId), $IntervalSeconds, $GraceSeconds)
  $last = ''
  $cycle = 0
  while ($true) {
    $cycle++
    $reason = 'error'
    try { $reason = Invoke-Check } catch { $reason = 'exception: ' + $_.Exception.Message }
    Save-Heartbeat $cycle $reason
    if ($reason -ne $last) {
      Write-Log ('state -> {0}' -f $reason)
      $last = $reason
    } elseif ($cycle % 20 -eq 0) {
      # a heartbeat every ~minute proves the loop itself is alive
      Write-Log ('hb cycle={0} {1}' -f $cycle, $reason)
    }
    Start-Sleep -Seconds $IntervalSeconds
  }
}

if ($Status) {
  Write-Output ('my session   : {0}' -f (Get-MySessionId))
  Write-Output ('logonui      : {0}' -f ((Get-LogonUiSessions) -join ','))
  Get-Sessions | Select-Object Id, Name, User, State | Format-Table -AutoSize | Out-String | Write-Output
  Write-Output ('decision     : {0}' -f (Invoke-Check))
  exit 0
}

if ($Watch) {
  if (-not (Test-Path $flagFile)) {
    Write-Log 'rdp-console.enabled not present, watcher exits'
    exit 0
  }
  Invoke-Watch
} else {
  $r = Invoke-Check
  Write-Host "decision: $r"
}
