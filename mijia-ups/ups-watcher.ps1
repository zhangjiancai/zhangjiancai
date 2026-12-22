[CmdletBinding()]
param(
    [int]$PollSeconds = 2,
    [int]$LowBatteryPercent = 30,
    [string]$LogDir = (Join-Path $PSScriptRoot 'logs'),
    [string]$StateDir = (Join-Path $PSScriptRoot 'state'),
    [string]$XggCli = 'D:\zjc20\Documents\mijia\tools\xgg-latest\node_modules\@eyaeya\xgg-cli\dist\cli.js',
    [string]$NodeExe = 'C:\Program Files\nodejs\node.exe',
    [string]$GatewayDid = '1221196711',
    [int]$GatewaySiid = 4,
    [int]$GatewayAiid = 1,
    [string]$ConfigFile = (Join-Path $PSScriptRoot 'config.json'),
    [switch]$ProbeOnly,
    [switch]$SelfTest,
    [string]$SendTestEvent = ''
)

$ErrorActionPreference = 'Stop'

if (Test-Path -LiteralPath $ConfigFile) {
    try {
        $cfg = Get-Content -Raw -LiteralPath $ConfigFile | ConvertFrom-Json
        $configuredLow = [int]$cfg.lowBatteryPercent
        if ($configuredLow -ge 10 -and $configuredLow -le 90) { $LowBatteryPercent = $configuredLow }
    } catch {
        # Keep the default threshold if the shared config is being rewritten or malformed.
    }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UpsWatcherNative {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);
    public const uint ES_CONTINUOUS = 0x80000000;
    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
}
'@

$script:FullCapacityCache = @{}
$script:FullCapacityCheckedAt = [datetime]::MinValue

function Get-BatterySnapshots {
    $instances = @(Get-CimInstance -Namespace root\wmi -ClassName BatteryStatus -ErrorAction Stop)
    $needLookup = ((Get-Date) - $script:FullCapacityCheckedAt).TotalSeconds -ge 60
    if (-not $needLookup) {
        foreach ($b in $instances) {
            if (-not $script:FullCapacityCache.ContainsKey($b.InstanceName)) { $needLookup = $true; break }
        }
    }
    if ($needLookup) {
        $fresh = @{}
        try {
            Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction SilentlyContinue |
                ForEach-Object { $fresh[$_.InstanceName] = [double]$_.FullChargedCapacity }
        } catch {}
        $script:FullCapacityCache = $fresh
        $script:FullCapacityCheckedAt = Get-Date
    }

    $result = foreach ($b in $instances) {
        $fullCapacity = if ($script:FullCapacityCache.ContainsKey($b.InstanceName)) { [double]$script:FullCapacityCache[$b.InstanceName] } else { 0.0 }
        $remaining = if ($null -ne $b.RemainingCapacity) { [double]$b.RemainingCapacity } else { $null }
        $percent = $null
        if ($fullCapacity -gt 0 -and $null -ne $remaining) {
            $p = [math]::Round(100.0 * $remaining / $fullCapacity, 1)
            if ($p -ge 0 -and $p -le 100) { $percent = $p }
        }
        $isInternal = $b.InstanceName -match '^ACPI\\PNP0C0A'
        [pscustomobject]@{
            InstanceName    = [string]$b.InstanceName
            IsInternal      = [bool]$isInternal
            PowerOnline     = [bool]$b.PowerOnline
            Charging        = [bool]$b.Charging
            Discharging     = [bool]$b.Discharging
            Critical        = [bool]$b.Critical
            Remaining       = $remaining
            FullCapacity    = $fullCapacity
            Percent         = $percent
        }
    }
    return @($result)
}

function Select-UpsBattery {
    param([object[]]$Snapshots)
    $external = @($Snapshots | Where-Object { -not $_.IsInternal })
    if ($external.Count -eq 0) { return $null }
    $ranked = $external | Sort-Object @{ Expression = { if ($_.InstanceName -match 'VID_0463|PID_FFFF|EATON|SANTAK|TG.?BOX|UPS') { 0 } else { 1 } } }, InstanceName
    return $ranked[0]
}

function Get-PowerState {
    param($Battery)
    if ($null -eq $Battery) { return 'absent' }
    if ($Battery.Discharging -or -not $Battery.PowerOnline) { return 'on_battery' }
    return 'online'
}

function Get-StateMachineResult {
    param(
        [string]$PreviousState,
        [string]$CurrentState,
        [bool]$LowSent,
        [bool]$Critical,
        $Percent,
        [int]$LowThreshold
    )
    $events = [System.Collections.Generic.List[string]]::new()
    $nextLowSent = $LowSent

    if ($CurrentState -eq 'on_battery' -and $PreviousState -ne 'on_battery') {
        $events.Add('ups_on_battery')
        $nextLowSent = $false
    } elseif ($CurrentState -eq 'online' -and $PreviousState -eq 'on_battery') {
        $events.Add('ups_on_mains')
        $nextLowSent = $false
    }

    if ($CurrentState -eq 'on_battery' -and -not $nextLowSent) {
        $isLow = $Critical -or ($null -ne $Percent -and $Percent -le $LowThreshold)
        if ($isLow) {
            $events.Add('ups_low_battery')
            $nextLowSent = $true
        }
    }
    if ($CurrentState -ne 'on_battery') { $nextLowSent = $false }

    return [pscustomobject]@{ Events = @($events); LowSent = $nextLowSent }
}

if ($SelfTest) {
    $cases = @(
        @{ prev = 'unknown'; cur = 'online'; low = $false; pct = 100; critical = $false; want = @() },
        @{ prev = 'online'; cur = 'on_battery'; low = $false; pct = 100; critical = $false; want = @('ups_on_battery') },
        @{ prev = 'on_battery'; cur = 'on_battery'; low = $false; pct = 29; critical = $false; want = @('ups_low_battery') },
        @{ prev = 'on_battery'; cur = 'on_battery'; low = $true; pct = 25; critical = $false; want = @() },
        @{ prev = 'on_battery'; cur = 'online'; low = $true; pct = 50; critical = $false; want = @('ups_on_mains') },
        @{ prev = 'online'; cur = 'online'; low = $false; pct = 100; critical = $false; want = @() },
        @{ prev = 'absent'; cur = 'on_battery'; low = $false; pct = 100; critical = $false; want = @('ups_on_battery') },
        @{ prev = 'unknown'; cur = 'on_battery'; low = $false; pct = 20; critical = $false; want = @('ups_on_battery', 'ups_low_battery') },
        @{ prev = 'on_battery'; cur = 'on_battery'; low = $false; pct = $null; critical = $true; want = @('ups_low_battery') }
    )
    $failed = 0
    foreach ($c in $cases) {
        $r = Get-StateMachineResult -PreviousState $c.prev -CurrentState $c.cur -LowSent $c.low -Critical $c.critical -Percent $c.pct -LowThreshold 30
        $got = @($r.Events)
        $same = (($got -join ',') -eq (@($c.want) -join ','))
        if (-not $same) {
            $failed++
            Write-Host "FAIL prev=$($c.prev) cur=$($c.cur) low=$($c.low) pct=$($c.pct) critical=$($c.critical) want=[$(@($c.want) -join ',')] got=[$($got -join ',')]"
        }
    }
    if ($failed -eq 0) { Write-Host "SelfTest passed: $($cases.Count)/$($cases.Count)"; exit 0 }
    exit 1
}

if ($ProbeOnly) {
    $snapshots = @(Get-BatterySnapshots)
    [pscustomobject]@{
        checkedAt = (Get-Date).ToString('o')
        batteries = $snapshots
        selectedUps = (Select-UpsBattery -Snapshots $snapshots)
        state = Get-PowerState -Battery (Select-UpsBattery -Snapshots $snapshots)
    } | ConvertTo-Json -Depth 8
    exit 0
}

New-Item -ItemType Directory -Force -Path $LogDir, $StateDir | Out-Null
$script:LogFile = Join-Path $LogDir 'watcher.log'
$script:StatusFile = Join-Path $StateDir 'status.json'
if ((Test-Path -LiteralPath $script:LogFile) -and ((Get-Item -LiteralPath $script:LogFile).Length -gt 2MB)) {
    Move-Item -LiteralPath $script:LogFile -Destination ($script:LogFile + '.old') -Force
}

function Write-WatcherLog {
    param([string]$Level, [string]$Message)
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'), $Level, $Message
    try { Add-Content -LiteralPath $script:LogFile -Value $line -Encoding utf8 } catch {}
}

function Invoke-XggEvent {
    param([string]$EventName)
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $NodeExe
    $psi.WorkingDirectory = Split-Path -Parent $XggCli
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    foreach ($arg in @($XggCli, 'cloud', 'device', 'action', '--did', $GatewayDid, '--siid', [string]$GatewaySiid, '--aiid', [string]$GatewayAiid, '--inputs', ('["' + $EventName + '"]'), '--no-snapshot')) {
        $psi.ArgumentList.Add($arg)
    }
    $psi.Environment['NO_COLOR'] = '1'
    $psi.Environment['XGG_NO_NEXT_HINT'] = '1'
    [void]$psi.Environment.Remove('XGG_AGENT_MODE')

    $proc = [System.Diagnostics.Process]::Start($psi)
    try {
        $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(25000)) {
            try { $proc.Kill($true) } catch {}
            throw 'xgg call timed out after 25s'
        }
        $stdout = $stdoutTask.GetAwaiter().GetResult()
        $stderr = $stderrTask.GetAwaiter().GetResult()
    } finally {
        $proc.Dispose()
    }

    $parsed = $null
    try { $parsed = $stdout | ConvertFrom-Json } catch {}
    if ($null -eq $parsed -or -not $parsed.ok -or $null -eq $parsed.result -or $parsed.result.code -ne 0 -or $parsed.result.confirmed -ne $true) {
        $outBrief = ($stdout -replace '\s+', ' ').Trim()
        $errBrief = ($stderr -replace '\s+', ' ').Trim()
        if ($outBrief.Length -gt 300) { $outBrief = $outBrief.Substring(0, 300) }
        if ($errBrief.Length -gt 300) { $errBrief = $errBrief.Substring(0, 300) }
        throw "xgg event '$EventName' not confirmed. stdout=$outBrief stderr=$errBrief"
    }
    return $parsed.result
}

if ($SendTestEvent) {
    $r = Invoke-XggEvent -EventName $SendTestEvent
    [pscustomobject]@{ ok = $true; event = $SendTestEvent; gatewayResult = $r } | ConvertTo-Json -Depth 5
    exit 0
}

$createdNew = $false
$mutex = [System.Threading.Mutex]::new($false, 'Local\DSH-UPS-Watcher', [ref]$createdNew)
if (-not $createdNew) {
    Write-WatcherLog 'INFO' 'Another watcher instance is already running; exiting.'
    exit 0
}

$pending = [System.Collections.Generic.List[object]]::new()
$lastPowerState = 'unknown'
$lowSent = $false
$awakeHeld = $false
$lastStatusWrite = [datetime]::MinValue
$lastHeartbeat = [datetime]::UtcNow
$lastSnapshot = $null
$lastState = 'unknown'
$lastPercent = $null
$lastProbeError = ''

function Add-PendingEvent {
    param([string]$Name)
    if (@($pending | ForEach-Object { $_.Name }) -contains $Name) { return }
    [void]$pending.Add([pscustomobject]@{
        Name      = $Name
        Attempts  = 0
        NextTry   = [datetime]::UtcNow
        CreatedAt = [datetime]::UtcNow
    })
    Write-WatcherLog 'EVENT' "Queued $Name"
}

function Write-Status {
    param([switch]$Force)
    $now = [datetime]::UtcNow
    if (-not $Force -and ($now - $lastStatusWrite).TotalSeconds -lt 20) { return }
    $body = [ordered]@{
        updatedAt       = (Get-Date).ToString('o')
        watcherRunning  = $true
        upsPresent      = ($null -ne $lastSnapshot)
        upsInstance     = if ($lastSnapshot) { $lastSnapshot.InstanceName } else { $null }
        powerState      = $lastState
        powerOnline     = if ($lastSnapshot) { $lastSnapshot.PowerOnline } else { $null }
        discharging     = if ($lastSnapshot) { $lastSnapshot.Discharging } else { $null }
        charging        = if ($lastSnapshot) { $lastSnapshot.Charging } else { $null }
        critical        = if ($lastSnapshot) { $lastSnapshot.Critical } else { $null }
        percent         = $lastPercent
        lowBatterySent  = $lowSent
        pendingEvents   = @($pending | ForEach-Object { $_.Name })
        probeError      = $lastProbeError
    }
    $tmp = $script:StatusFile + '.tmp'
    try {
        $body | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $tmp -Encoding utf8
        Move-Item -LiteralPath $tmp -Destination $script:StatusFile -Force
        $script:lastStatusWrite = $now
    } catch {}
}

Write-WatcherLog 'INFO' "UPS watcher started. pid=$PID poll=${PollSeconds}s low=${LowBatteryPercent}%"
try {
    while ($true) {
        $now = [datetime]::UtcNow
        $snapshots = @()
        $lastProbeError = ''
        try {
            $snapshots = @(Get-BatterySnapshots)
            $ups = Select-UpsBattery -Snapshots $snapshots
            $state = Get-PowerState -Battery $ups
        } catch {
            $lastProbeError = $_.Exception.Message
            $ups = $null
            $state = 'probe_error'
        }

        if ($state -ne 'probe_error') {
            $oldStateForLog = $lastState
            $oldInstance = if ($lastSnapshot) { $lastSnapshot.InstanceName } else { '' }
            $newInstance = if ($ups) { $ups.InstanceName } else { '' }
            if ($newInstance -ne $oldInstance) {
                if ($ups) { Write-WatcherLog 'INFO' "UPS battery detected: $newInstance (PowerOnline=$($ups.PowerOnline) Discharging=$($ups.Discharging) Charging=$($ups.Charging) Percent=$($ups.Percent))" }
                elseif ($oldInstance) { Write-WatcherLog 'WARN' "UPS battery disappeared: $oldInstance" }
                elseif ($oldStateForLog -eq 'unknown') { Write-WatcherLog 'INFO' 'No external UPS battery present yet; waiting.' }
            }
            if ($state -ne $lastPowerState) {
                Write-WatcherLog 'STATE' "Power state: $lastPowerState -> $state"
            }

            $percent = if ($ups) { $ups.Percent } else { $null }
            $critical = if ($ups) { [bool]$ups.Critical } else { $false }
            $r = Get-StateMachineResult -PreviousState $lastPowerState -CurrentState $state -LowSent $lowSent -Critical $critical -Percent $percent -LowThreshold $LowBatteryPercent
            $lastPowerState = $state
            $lowSent = [bool]$r.LowSent
            foreach ($ev in @($r.Events)) { Add-PendingEvent -Name $ev }

            $lastSnapshot = $ups
            $lastState = $state
            $lastPercent = $percent

            if ($state -eq 'on_battery' -and -not $awakeHeld) {
                [void][UpsWatcherNative]::SetThreadExecutionState([UpsWatcherNative]::ES_CONTINUOUS -bor [UpsWatcherNative]::ES_SYSTEM_REQUIRED)
                $awakeHeld = $true
                Write-WatcherLog 'INFO' 'Requested no idle sleep while UPS is on battery.'
            } elseif ($state -ne 'on_battery' -and $awakeHeld) {
                [void][UpsWatcherNative]::SetThreadExecutionState([UpsWatcherNative]::ES_CONTINUOUS)
                $awakeHeld = $false
                Write-WatcherLog 'INFO' 'Released no-idle-sleep request.'
            }
        } else {
            $lastState = 'probe_error'
            $lastSnapshot = $null
            $lastPercent = $null
        }

        if ($pending.Count -gt 0) {
            $head = $pending[0]
            $expired = ($now - $head.CreatedAt).TotalSeconds -gt 900
            if ($expired) {
                Write-WatcherLog 'WARN' "Dropping expired event $($head.Name) after $([int]($now - $head.CreatedAt).TotalSeconds)s"
                $pending.RemoveAt(0)
            } elseif ($now -ge $head.NextTry) {
                try {
                    [void](Invoke-XggEvent -EventName $head.Name)
                    Write-WatcherLog 'SENT' "$($head.Name) confirmed via xgg cloud action."
                    $pending.RemoveAt(0)
                } catch {
                    $head.Attempts++
                    $delay = [math]::Min(30, [math]::Pow(2, [math]::Min($head.Attempts, 5)))
                    $head.NextTry = [datetime]::UtcNow.AddSeconds($delay)
                    Write-WatcherLog 'WARN' "Failed to send $($head.Name) (attempt $($head.Attempts)): $($_.Exception.Message); retry in ${delay}s"
                }
            }
        }

        Write-Status
        if (($now - $lastHeartbeat).TotalSeconds -ge 300) {
            Write-WatcherLog 'INFO' "Heartbeat: state=$lastState present=$($null -ne $lastSnapshot) percent=$lastPercent pending=$($pending.Count)"
            $lastHeartbeat = $now
        }
        $sleepMs = if ($lastState -eq 'absent' -or $lastState -eq 'unknown' -or $lastState -eq 'probe_error') {
            [math]::Max(5000, $PollSeconds * 1000)
        } elseif ($pending.Count -gt 0) {
            1000
        } else {
            [math]::Max(500, $PollSeconds * 1000)
        }
        Start-Sleep -Milliseconds $sleepMs
    }
} catch {
    Write-WatcherLog 'ERROR' "Watcher stopped unexpectedly: $($_.Exception.Message)"
    throw
} finally {
    if ($awakeHeld) { [void][UpsWatcherNative]::SetThreadExecutionState([UpsWatcherNative]::ES_CONTINUOUS) }
    Write-Status -Force
    Write-WatcherLog 'INFO' 'UPS watcher stopped.'
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
