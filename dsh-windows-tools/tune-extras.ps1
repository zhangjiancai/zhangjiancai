<#
  tune-extras.ps1
  Applies the "extra" items of the autostart checklist that are not plain
  services/tasks: D1-c, D2, S01, S02, S04, S05, S06.
  Every change is logged to a JSON file and most of it can be reverted.

  Examples:
    pwsh -File tune-extras.ps1 -Items "D1c,D2,S01,S02,S04,S05,S06" -DryRun
    pwsh -File tune-extras.ps1 -Items "D1c,D2,S01,S02,S04,S05,S06"
    pwsh -File tune-extras.ps1 -RevertLatest

  ASCII-only on purpose: safe for Windows PowerShell 5.1 without a BOM.
#>
[CmdletBinding()]
param(
    [string]$Items = 'D1c,D2,S01,S02,S04,S05,S06',
    [switch]$DryRun,
    [string]$Revert,
    [switch]$RevertLatest,
    [string]$LogDir = (Join-Path $env:USERPROFILE '.dsh\logs')
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$log = [pscustomobject]@{
    timestamp = (Get-Date).ToString('o')
    computer  = $env:COMPUTERNAME
    user      = "$env:USERDOMAIN\$env:USERNAME"
    kind      = 'extras'
    actions   = New-Object System.Collections.ArrayList
}

function Add-Action {
    param([string]$ItemId, [string]$Kind, [string]$Name, [string]$Summary, $Restore)
    [void]$log.actions.Add([pscustomobject]@{ itemId = $ItemId; kind = $Kind; name = $Name; summary = $Summary; restore = $Restore })
    $tag = if ($DryRun) { 'DRY-RUN' } else { 'DONE   ' }
    Write-Host ("  {0} [{1,-4}] {2}" -f $tag, $ItemId, $Summary)
}
function Add-Note {
    param([string]$ItemId, [string]$Text)
    Write-Host ("  NOTE  [{0,-4}] {1}" -f $ItemId, $Text)
}

# ---------------------------------------------------------------------------
# revert
# ---------------------------------------------------------------------------
function Invoke-Revert {
    param([string]$Path)
    if (-not (Test-Path $Path)) { throw "log not found: $Path" }
    $data = Get-Content -Raw -Path $Path | ConvertFrom-Json
    $mode = if ($DryRun) { 'Would revert' } else { 'Reverting' }
    Write-Host ("{0} {1} action(s) from {2}" -f $mode, $data.actions.Count, $Path)
    foreach ($a in $data.actions) {
        switch ($a.kind) {
            'pnp-device' {
                if (-not $a.restore.instanceId) { continue }
                if (-not $DryRun) { Enable-PnpDevice -InstanceId $a.restore.instanceId -Confirm:$false -ErrorAction SilentlyContinue }
                Write-Host ("  pnp     {0} -> enabled" -f $a.restore.instanceId)
            }
            'reg-value' {
                $r = $a.restore
                if (-not $r.key) { continue }
                if (-not $DryRun) {
                    if (-not (Test-Path $r.key)) { New-Item -Path $r.key -Force | Out-Null }
                    switch ($r.valueKind) {
                        'absent' { Remove-ItemProperty -Path $r.key -Name $r.name -ErrorAction SilentlyContinue }
                        'dword'  { New-ItemProperty -Path $r.key -Name $r.name -Value ([int]$r.value) -PropertyType DWord -Force | Out-Null }
                        'binary' { New-ItemProperty -Path $r.key -Name $r.name -Value ([Convert]::FromBase64String($r.value)) -PropertyType Binary -Force | Out-Null }
                        default  { New-ItemProperty -Path $r.key -Name $r.name -Value ([string]$r.value) -PropertyType String -Force | Out-Null }
                    }
                }
                Write-Host ("  reg     {0} :: {1} restored" -f $r.key, $r.name)
            }
            'file' {
                $r = $a.restore
                if (-not $r.path) { continue }
                if (-not $DryRun) {
                    if ($r.existed) { Set-Content -Path $r.path -Value $r.content -Encoding utf8 }
                    elseif (Test-Path $r.path) { Remove-Item -Path $r.path -Force }
                }
                Write-Host ("  file    {0} restored" -f $r.path)
            }
            'power-scheme' {
                if (-not $a.restore.schemeGuid) { continue }
                if (-not $DryRun) { powercfg /setactive $a.restore.schemeGuid | Out-Null }
                Write-Host ("  power   active scheme -> {0}" -f $a.restore.schemeGuid)
            }
            'noop' { }
        }
    }
    if ($DryRun) { Write-Host 'Dry run: nothing changed.' } else { Write-Host 'Revert done (a reboot is recommended).' }
}

if ($Revert) { Invoke-Revert -Path $Revert; return }
if ($RevertLatest) {
    $latest = Get-ChildItem -Path $LogDir -Filter 'autostart-extras-*.json' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) { throw "no autostart-extras-*.json found in $LogDir" }
    Invoke-Revert -Path $latest.FullName
    return
}

$selected = @($Items -split '[,;\s]+' | Where-Object { $_ })
Write-Host ''
Write-Host ("Extras DryRun={0} selected: {1}" -f [bool]$DryRun, ($selected -join ', '))
$elevated = $false
try {
    $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { }
Write-Host ("Elevated = {0}" -f $elevated)
if (-not $elevated -and -not $DryRun) { Write-Host 'ERROR: not elevated.'; return }
$os0 = Get-CimInstance Win32_OperatingSystem
$proc0 = (Get-Process -ErrorAction SilentlyContinue).Count
Write-Host ("Before: RAM free {0:N1} GB | processes {1}" -f ($os0.FreePhysicalMemory / 1MB), $proc0)

# ---------------------------------------------------------------------------
# D1c: kill the WeType updater process tree (temporary, not persistent)
# ---------------------------------------------------------------------------
if ($selected -contains 'D1c') {
    Write-Host ''
    Write-Host '--- D1c: kill WeType updater tree ---'
    $all = @{}
    Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
    function Get-Descendants([int]$root) {
        $children = @($all.Values | Where-Object { [int]$_.ParentProcessId -eq $root })
        $res = @()
        foreach ($c in $children) { $res += [int]$c.ProcessId; $res += Get-Descendants ([int]$c.ProcessId) }
        return $res
    }
    $upd = @($all.Values | Where-Object { $_.Name -eq 'wetype_update.exe' })
    if ($upd.Count -eq 0) {
        Add-Note 'D1c' 'wetype_update.exe is not running, nothing to kill'
    } else {
        foreach ($u in $upd) {
            $rootPid = [int]$u.ProcessId
            $kids = @(Get-Descendants $rootPid)
            $pids = @($rootPid) + $kids
            $procs = @(Get-Process -Id $pids -ErrorAction SilentlyContinue)
            $mb = [math]::Round((($procs | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
            Add-Note 'D1c' ("killing wetype_update pid=$rootPid + {0} child process(es), {1} MB" -f $kids.Count, $mb)
            if (-not $DryRun) {
                $procs | Sort-Object { $_.Id -ne $rootPid } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
            }
            Add-Action 'D1c' 'noop' "wetype_update tree pid=$rootPid" ("killed tree ({0} procs, {1} MB)" -f $pids.Count, $mb) @{}
        }
        if (-not $DryRun) {
            Start-Sleep -Seconds 12
            $again = @(Get-Process -Name 'wetype_update' -ErrorAction SilentlyContinue)
            if ($again.Count -gt 0) {
                Add-Note 'D1c' ("WARNING: wetype_update respawned after 12s (pid={0}) - only temporary relief" -f ($again | ForEach-Object { $_.Id } -join ','))
            } else {
                Add-Note 'D1c' 'wetype_update did not respawn within 12s'
            }
        }
    }
}

# ---------------------------------------------------------------------------
# D2: Phone Link / Cross Device
# ---------------------------------------------------------------------------
if ($selected -contains 'D2') {
    Write-Host ''
    Write-Host '--- D2: Phone Link / Cross Device ---'
    $states = @{}
    $base = 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\SystemAppData'
    foreach ($pk in @('Microsoft.YourPhone_8wekyb3d8bbwe\YourPhone.Start', 'MicrosoftWindows.CrossDevice_cw5n1h2txyewy\CrossDevice.Start')) {
        $k = Join-Path $base $pk
        $v = (Get-ItemProperty -Path $k -Name State -ErrorAction SilentlyContinue).State
        $states[$pk] = $v
        Add-Note 'D2' ("startup task {0} State={1} (1=DisabledByUser, 2=Enabled)" -f $pk, $v)
    }
    $targets = @(Get-Process | Where-Object { $_.ProcessName -in @('PhoneExperienceHost', 'CrossDeviceService', 'CrossDeviceResume') })
    if ($targets.Count -gt 0) {
        $mb = [math]::Round((($targets | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
        Add-Note 'D2' ("stopping {0} process(es), {1} MB" -f $targets.Count, $mb)
        if (-not $DryRun) { $targets | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } }
        Add-Action 'D2' 'noop' 'Phone Link processes' ("stopped {0} proc, {1} MB (no revert needed)" -f $targets.Count, $mb) @{}
    } else {
        Add-Note 'D2' 'Phone Link processes are not running'
    }
    if (-not $DryRun) {
        Start-Sleep -Seconds 10
        $again = @(Get-Process | Where-Object { $_.ProcessName -in @('PhoneExperienceHost', 'CrossDeviceService') })
        Add-Note 'D2' ("post-check: {0} process(es) running" -f $again.Count)
    }
}

# ---------------------------------------------------------------------------
# S01: high performance on AC, keep battery conservative on DC
# ---------------------------------------------------------------------------
if ($selected -contains 'S01') {
    Write-Host ''
    Write-Host '--- S01: power plan ---'
    $oldScheme = ([string](powercfg /getactivescheme)) -replace '.*GUID: ([0-9a-f\-]+).*', '$1'
    $oldScheme = $oldScheme.Trim()
    $highPerf = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
    Add-Note 'S01' ("current active scheme GUID = {0}" -f $oldScheme)
    $exists = Test-Path ('HKLM:\SYSTEM\CurrentControlSet\Control\Power\User\PowerSchemes\' + $highPerf)
    Add-Note 'S01' ("high performance scheme present = {0}" -f $exists)
    if ($exists) {
        if (-not $DryRun) {
            powercfg /setactive $highPerf | Out-Null
            Start-Sleep -Milliseconds 400
            powercfg /setdcvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 5 | Out-Null
            powercfg /setactive SCHEME_CURRENT | Out-Null
        }
        Add-Action 'S01' 'power-scheme' 'active scheme' ("switched to High performance (8c5e7fda); DC min processor state set to 5%") @{ schemeGuid = $oldScheme }
    } else {
        if (-not $DryRun) { powercfg /setacvalueindex SCHEME_CURRENT SUB_PROCESSOR PROCTHROTTLEMIN 100 | Out-Null; powercfg /setactive SCHEME_CURRENT | Out-Null }
        Add-Note 'S01' 'high performance scheme missing, set AC min processor state to 100% on current scheme instead'
    }
}

# ---------------------------------------------------------------------------
# S02: .wslconfig autoMemoryReclaim
# ---------------------------------------------------------------------------
if ($selected -contains 'S02') {
    Write-Host ''
    Write-Host '--- S02: .wslconfig ---'
    $wslPath = Join-Path $env:USERPROFILE '.wslconfig'
    $existed = Test-Path $wslPath
    $oldContent = if ($existed) { Get-Content -Raw -Path $wslPath } else { $null }
    $oldLines = if ($existed) { @(Get-Content -Path $wslPath) } else { @() }
    if ($oldContent -and $oldContent -match 'autoMemoryReclaim') {
        Add-Note 'S02' 'autoMemoryReclaim already configured, skip'
    } else {
        $newLines = New-Object System.Collections.ArrayList
        $inserted = $false
        foreach ($ln in $oldLines) {
            [void]$newLines.Add($ln)
            if (-not $inserted -and $ln.Trim() -eq '[wsl2]') { [void]$newLines.Add('autoMemoryReclaim=gradual'); $inserted = $true }
        }
        if (-not $inserted) {
            if ($newLines.Count -gt 0) { [void]$newLines.Add('') }
            [void]$newLines.Add('[wsl2]')
            [void]$newLines.Add('autoMemoryReclaim=gradual')
        }
        if (-not $DryRun) { Set-Content -Path $wslPath -Value $newLines -Encoding utf8 }
        Add-Action 'S02' 'file' $wslPath ("added autoMemoryReclaim=gradual under [wsl2] (file existed={0})" -f $existed) @{ path = $wslPath; existed = $existed; content = $oldContent }
    }
}

# ---------------------------------------------------------------------------
# S04: disable background apps (global UWP background toggle)
# ---------------------------------------------------------------------------
if ($selected -contains 'S04') {
    Write-Host ''
    Write-Host '--- S04: background apps ---'
    $bgKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\BackgroundAccessApplications'
    if (-not (Test-Path $bgKey)) { if (-not $DryRun) { New-Item -Path $bgKey -Force | Out-Null } }
    $oldVal = $null
    if (Test-Path $bgKey) { $oldVal = (Get-ItemProperty -Path $bgKey -Name 'GlobalUserDisabled' -ErrorAction SilentlyContinue).GlobalUserDisabled }
    Add-Note 'S04' ("GlobalUserDisabled old value = {0}" -f $(if ($oldVal -eq $null) { '(absent)' } else { $oldVal }))
    if (-not $DryRun) { New-ItemProperty -Path $bgKey -Name 'GlobalUserDisabled' -Value 1 -PropertyType DWord -Force | Out-Null }
    $restore = if ($oldVal -eq $null) { @{ key = $bgKey; name = 'GlobalUserDisabled'; valueKind = 'absent' } } else { @{ key = $bgKey; name = 'GlobalUserDisabled'; valueKind = 'dword'; value = $oldVal } }
    Add-Action 'S04' 'reg-value' 'GlobalUserDisabled' 'background apps (UWP) globally disabled' $restore
}

# ---------------------------------------------------------------------------
# S05: disable unused virtual display adapters
# ---------------------------------------------------------------------------
if ($selected -contains 'S05') {
    Write-Host ''
    Write-Host '--- S05: virtual display adapters ---'
    $devs = @(Get-PnpDevice -Class Display -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'Oray|Parsec' })
    if ($devs.Count -eq 0) {
        Add-Note 'S05' 'no Oray/Parsec display device found'
    } else {
        foreach ($d in $devs) {
            Add-Note 'S05' ("device {0} [{1}] status={2}" -f $d.FriendlyName, $d.InstanceId, $d.Status)
            if (-not $DryRun) { Disable-PnpDevice -InstanceId $d.InstanceId -Confirm:$false -ErrorAction SilentlyContinue }
            Add-Action 'S05' 'pnp-device' $d.FriendlyName ("disabled virtual display {0}" -f $d.InstanceId) @{ instanceId = $d.InstanceId }
        }
    }
}

# ---------------------------------------------------------------------------
# S06: clean stale StartupApproved records (no matching Run entry / file)
# ---------------------------------------------------------------------------
if ($selected -contains 'S06') {
    Write-Host ''
    Write-Host '--- S06: stale StartupApproved records ---'
    $scopes = @(
        @{ Appr = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'; Run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'; Folder = $null },
        @{ Appr = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'; Run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'; Folder = $null },
        @{ Appr = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'; Run = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; Folder = $null },
        @{ Appr = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'; Run = $null; Folder = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup') },
        @{ Appr = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder'; Run = $null; Folder = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\Startup') }
    )
    foreach ($sc in $scopes) {
        if (-not (Test-Path $sc.Appr)) { continue }
        $existing = @()
        if ($sc.Run -and (Test-Path $sc.Run)) { $existing += @((Get-Item $sc.Run).Property) }
        if ($sc.Folder -and (Test-Path $sc.Folder)) { $existing += @(Get-ChildItem $sc.Folder -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) }
        foreach ($n in @((Get-Item $sc.Appr).Property)) {
            if ($existing -contains $n) { continue }
            $kind = 'String'; $raw = $null
            try { $kind = [string](Get-Item $sc.Appr).GetValueKind($n); $raw = (Get-ItemProperty -Path $sc.Appr -Name $n).$n } catch { }
            $restore = @{ key = $sc.Appr; name = $n }
            switch ($kind) {
                'Binary'       { $restore.valueKind = 'binary'; $restore.value = [Convert]::ToBase64String([byte[]]$raw) }
                'DWord'        { $restore.valueKind = 'dword'; $restore.value = [int]$raw }
                default        { $restore.valueKind = 'string'; $restore.value = [string]$raw }
            }
            Add-Note 'S06' ("stale record {0} :: {1} (kind={2})" -f $sc.Appr, $n, $kind)
            if (-not $DryRun) { Remove-ItemProperty -Path $sc.Appr -Name $n -ErrorAction SilentlyContinue }
            Add-Action 'S06' 'reg-value' $n ("removed stale StartupApproved record {0}" -f $n) $restore
        }
    }
}

# ---------------------------------------------------------------------------
# finish
# ---------------------------------------------------------------------------
Write-Host ''
if ($DryRun) {
    Write-Host ("Dry run complete: {0} action(s) would be applied, nothing was written." -f $log.actions.Count)
    return
}
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$logPath = Join-Path $LogDir "autostart-extras-$stamp.json"
$log | ConvertTo-Json -Depth 8 | Set-Content -Path $logPath -Encoding UTF8
Write-Host ("Extras done: {0} action(s). Revert log: {1}" -f $log.actions.Count, $logPath)

Start-Sleep -Seconds 2
$os1 = Get-CimInstance Win32_OperatingSystem
$proc1 = (Get-Process -ErrorAction SilentlyContinue).Count
Write-Host ("After : RAM free {0:N1} GB | processes {1}" -f ($os1.FreePhysicalMemory / 1MB), $proc1)

