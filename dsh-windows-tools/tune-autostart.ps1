<#
  tune-autostart.ps1  v2
  Disable / restore auto-start items on this machine, by tier or by explicit item IDs.
  Every change is written to a JSON log and can be reverted.

  Examples:
    pwsh -File tune-autostart.ps1 -DryRun
    pwsh -File tune-autostart.ps1 -Tier Safe
    pwsh -File tune-autostart.ps1 -Items "A01~A04,A14~A16,AT01,AT05,B01,B02"
    pwsh -File tune-autostart.ps1 -RevertLatest
    pwsh -File tune-autostart.ps1 -Revert C:\Users\...\.dsh\logs\autostart-tune-...json

  Item IDs are listed in $catalogue below. Tiers:
    Safe : A* + AT*  (telemetry / vendor support / updater, no feature loss)
    Plus : B* + BT* + BR*  (feature-adjacent, opt-in)
    All  : everything

  ASCII-only on purpose: safe for Windows PowerShell 5.1 without a BOM.
#>
[CmdletBinding()]
param(
    [ValidateSet('Safe', 'Plus', 'All')]
    [string]$Tier = 'Safe',
    [string]$Items = '',
    [switch]$DryRun,
    [string]$Revert,
    [switch]$RevertLatest,
    [string]$LogDir = (Join-Path $env:USERPROFILE '.dsh\logs')
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

# ---------------------------------------------------------------------------
# item catalogue
# ---------------------------------------------------------------------------
$catalogue = @(
    # ---------------- A tier: services ----------------
    @{ Id = 'A01'; Kind = 'service'; Name = 'SystemUsageReportSvc_QUEENCREEK'; Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel System Usage Report telemetry (SurSvc 121MB + steady CPU)' }
    @{ Id = 'A02'; Kind = 'service'; Name = 'ESRV_SVC_QUEENCREEK';             Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel Energy Checker SDK telemetry (esrv_svc 203MB)' }
    @{ Id = 'A03'; Kind = 'service'; Name = 'IntelTelemetryAgent';             Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel telemetry agent' }
    @{ Id = 'A04'; Kind = 'service'; Name = 'IntelCollectorService';           Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel telemetry collector' }
    @{ Id = 'A05'; Kind = 'service'; Name = 'DSAService';                      Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel Driver and Support Assistant (103MB, 58s CPU)' }
    @{ Id = 'A06'; Kind = 'service'; Name = 'DSAUpdateService';                Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel DSA self-updater' }
    @{ Id = 'A07'; Kind = 'service'; Name = 'Dell SupportAssist Remediation';  Type = 'Disabled'; Tier = 'Safe'; Why = 'Dell SupportAssist remediation (114MB)' }
    @{ Id = 'A08'; Kind = 'service'; Name = 'DellClientManagementService';     Type = 'Disabled'; Tier = 'Safe'; Why = 'Dell client management' }
    @{ Id = 'A09'; Kind = 'service'; Name = 'DellTechHub';                     Type = 'Disabled'; Tier = 'Safe'; Why = 'Dell TechHub (already stopped)' }
    @{ Id = 'A10'; Kind = 'service'; Name = 'SupportAssistAgent';              Type = 'Disabled'; Tier = 'Safe'; Why = 'Dell SupportAssist agent (already stopped)' }
    @{ Id = 'A11'; Kind = 'service'; Name = 'AsusCertService';                 Type = 'Disabled'; Tier = 'Safe'; Why = 'ASUS certificate service (no ASUS hardware)' }
    @{ Id = 'A12'; Kind = 'service'; Name = 'ss_conn_service';                 Type = 'Disabled'; Tier = 'Safe'; Why = 'Samsung phone USB driver' }
    @{ Id = 'A13'; Kind = 'service'; Name = 'ss_conn_service2';                Type = 'Disabled'; Tier = 'Safe'; Why = 'Samsung phone USB driver' }
    @{ Id = 'A14'; Kind = 'service'; Name = 'GoogleUpdaterInternalService*';   Type = 'Disabled'; Tier = 'Safe'; Why = 'Google updater (already stopped)' }
    @{ Id = 'A15'; Kind = 'service'; Name = 'GoogleUpdaterService*';           Type = 'Disabled'; Tier = 'Safe'; Why = 'Google updater (already stopped)' }
    @{ Id = 'A16'; Kind = 'service'; Name = 'MapsBroker';                      Type = 'Disabled'; Tier = 'Safe'; Why = 'Offline maps (already stopped)' }
    @{ Id = 'A17'; Kind = 'service'; Name = 'DiagTrack';                       Type = 'Disabled'; Tier = 'Safe'; Why = 'Windows telemetry' }
    @{ Id = 'A18'; Kind = 'service'; Name = 'PcaSvc';                          Type = 'Disabled'; Tier = 'Safe'; Why = 'Program Compatibility Assistant' }
    @{ Id = 'A19'; Kind = 'service'; Name = 'TrkWks';                          Type = 'Disabled'; Tier = 'Safe'; Why = 'Distributed Link Tracking Client' }
    @{ Id = 'A20'; Kind = 'service'; Name = 'PresentMonSharedService';         Type = 'Disabled'; Tier = 'Safe'; Why = 'Intel PresentMon frame metrics' }
    # ---------------- A tier: scheduled tasks ----------------
    @{ Id = 'AT01'; Kind = 'task'; Path = '\';                Name = 'USER_ESRV_SVC_QUEENCREEK';           Tier = 'Safe'; Why = 're-launches Intel SUR at every logon' }
    @{ Id = 'AT02'; Kind = 'task'; Path = '\';                Name = 'Dell SupportAssistAgent AutoUpdate'; Tier = 'Safe'; Why = 'Dell support agent updater' }
    @{ Id = 'AT03'; Kind = 'task'; Path = '\';                Name = 'GPU Tweak III';                      Tier = 'Safe'; Why = 'ASUS GPU Tweak (no ASUS GPU here)' }
    @{ Id = 'AT04'; Kind = 'task'; Path = '\';                Name = 'noUAC.GPUTweakIII';                  Tier = 'Safe'; Why = 'ASUS GPU Tweak elevated copy' }
    @{ Id = 'AT05'; Kind = 'task'; Path = '\GoogleSystem\*';  Name = '*';                                  Tier = 'Safe'; Why = 'Google updater task' }
    @{ Id = 'AT06'; Kind = 'task'; Path = '\GoogleUserPEH\*'; Name = '*';                                  Tier = 'Safe'; Why = 'Chrome Platform Experience Helper' }
    @{ Id = 'AT07'; Kind = 'task'; Path = '\SoftLanding\*';   Name = '*';                                  Tier = 'Safe'; Why = 'Windows Spotlight/ads housekeeping' }
    # ---------------- B tier: services ----------------
    @{ Id = 'B01'; Kind = 'service'; Name = 'NvContainerLocalSystem'; Type = 'Manual';   Tier = 'Plus'; Why = 'NVIDIA container (display driver unaffected)' }
    @{ Id = 'B02'; Kind = 'service'; Name = 'GamingServices';         Type = 'Disabled'; Tier = 'Plus'; Why = 'Xbox / Game Pass store service' }
    @{ Id = 'B03'; Kind = 'service'; Name = 'GamingServicesNet';      Type = 'Disabled'; Tier = 'Plus'; Why = 'Xbox / Game Pass network service' }
    @{ Id = 'B04'; Kind = 'service'; Name = 'GameInputRedistService'; Type = 'Disabled'; Tier = 'Plus'; Why = 'Microsoft GameInput service' }
    @{ Id = 'B05'; Kind = 'service'; Name = 'XboxService';            Type = 'Disabled'; Tier = 'Plus'; Why = 'Xbox service (already stopped)' }
    @{ Id = 'B06'; Kind = 'service'; Name = 'NutstoreDriverSvc';      Type = 'Disabled'; Tier = 'Plus'; Why = 'Nutstore sync minifilter' }
    @{ Id = 'B07'; Kind = 'service'; Name = 'NutstoreUSN';            Type = 'Disabled'; Tier = 'Plus'; Why = 'Nutstore file watcher' }
    @{ Id = 'B08'; Kind = 'service'; Name = 'igccservice';            Type = 'Disabled'; Tier = 'Plus'; Why = 'Intel Graphics Command Center' }
    @{ Id = 'B09'; Kind = 'service'; Name = 'Spooler';                Type = 'Disabled'; Tier = 'Plus'; Why = 'Print spooler (virtual printers only)' }
    @{ Id = 'B10'; Kind = 'service'; Name = 'WSearch';                Type = 'Disabled'; Tier = 'Plus'; Why = 'Windows Search indexer' }
    @{ Id = 'B11'; Kind = 'service'; Name = 'WavesSysSvc';            Type = 'Disabled'; Tier = 'Plus'; Why = 'Waves MaxxAudio effects service' }
    # ---------------- B tier: scheduled tasks ----------------
    @{ Id = 'BT01'; Kind = 'task'; Path = '\'; Name = 'Wps*';      Tier = 'Plus'; Why = 'WPS updater tasks' }
    @{ Id = 'BT02'; Kind = 'task'; Path = '\'; Name = 'OneDrive*'; Tier = 'Plus'; Why = 'OneDrive startup/reporting/update tasks' }
    # ---------------- B tier: Run entries ----------------
    @{ Id = 'BR01'; Kind = 'run'; Key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run';             Name = 'BaiduYunDetect'; Tier = 'Plus'; Why = 'Baidu Netdisk detect helper' }
    @{ Id = 'BR02'; Kind = 'run'; Key = 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run';  Name = 'BetopGame';      Tier = 'Plus'; Why = 'Betop gamepad driver autostart' }
    @{ Id = 'BR03'; Kind = 'run'; Key = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run';              Name = 'WavesSvc';       Tier = 'Plus'; Why = 'Waves MaxxAudio tray helper' }
)

# ---------------------------------------------------------------------------
# logging / revert
# ---------------------------------------------------------------------------
$log = [pscustomobject]@{
    timestamp = (Get-Date).ToString('o')
    computer  = $env:COMPUTERNAME
    user      = "$env:USERDOMAIN\$env:USERNAME"
    tier      = $Tier
    items     = $Items
    actions   = New-Object System.Collections.ArrayList
}

function Add-Action {
    param([string]$ItemId, [string]$Kind, [string]$Name, [string]$Summary, $Restore)
    [void]$log.actions.Add([pscustomobject]@{ itemId = $ItemId; kind = $Kind; name = $Name; summary = $Summary; restore = $Restore })
    $tag = if ($DryRun) { 'DRY-RUN' } else { 'DONE   ' }
    Write-Host ("  {0} [{1,-4}] {2}" -f $tag, $ItemId, $Summary)
}

function Invoke-Revert {
    param([string]$Path)
    if (-not (Test-Path $Path)) { throw "log not found: $Path" }
    $data = Get-Content -Raw -Path $Path | ConvertFrom-Json
    $mode = if ($DryRun) { 'Would revert' } else { 'Reverting' }
    Write-Host ("{0} {1} action(s) from {2}" -f $mode, $data.actions.Count, $Path)
    $map = @{ 'Auto' = 'Automatic'; 'Automatic' = 'Automatic'; 'Manual' = 'Manual'; 'Disabled' = 'Disabled' }
    foreach ($a in $data.actions) {
        switch ($a.kind) {
            'service' {
                if (-not $a.restore.startType) { continue }
                $st = $map[[string]$a.restore.startType]
                if (-not $st) { $st = 'Manual' }
                if (-not $DryRun) {
                    Set-Service -Name $a.name -StartupType $st -ErrorAction SilentlyContinue
                    if ($a.restore.wasRunning) { Start-Service -Name $a.name -ErrorAction SilentlyContinue }
                }
                Write-Host ("  service {0,-42} -> {1}" -f $a.name, $st)
            }
            'task' {
                if (-not $a.restore.taskPath) { continue }
                if (-not $DryRun) { Enable-ScheduledTask -TaskPath $a.restore.taskPath -TaskName $a.restore.taskName -ErrorAction SilentlyContinue | Out-Null }
                Write-Host ("  task    {0}" -f ($a.restore.taskPath + $a.restore.taskName))
            }
            'run' {
                $r = $a.restore
                if (-not $r.key) { continue }
                $pt = if ([string]$r.kindType -eq 'ExpandString') { 'ExpandString' } else { 'String' }
                if (-not $DryRun) { New-ItemProperty -Path $r.key -Name $r.name -Value ([string]$r.value) -PropertyType $pt -Force | Out-Null }
                Write-Host ("  run     {0} :: {1}" -f $r.key, $r.name)
            }
        }
    }
    if ($DryRun) { Write-Host 'Dry run: nothing changed.' } else { Write-Host 'Revert done. A reboot is recommended.' }
}

if ($Revert) { Invoke-Revert -Path $Revert; return }
if ($RevertLatest) {
    $latest = Get-ChildItem -Path $LogDir -Filter 'autostart-tune-*.json' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) { throw "no autostart-tune-*.json found in $LogDir" }
    Invoke-Revert -Path $latest.FullName
    return
}

# ---------------------------------------------------------------------------
# mutation helpers
# ---------------------------------------------------------------------------
function Set-ServiceItem {
    param([string]$ItemId, [string]$Pattern, [string]$StartType, [string]$Why)
    $svcs = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -like $Pattern })
    if ($svcs.Count -eq 0) { Write-Host ("  SKIP  [{0,-4}] service {1,-42} not found ({2})" -f $ItemId, $Pattern, $Why); return }
    foreach ($s in $svcs) {
        $needType = ($s.StartMode -ne $StartType)
        $needStop = ($s.State -eq 'Running')
        if (-not ($needType -or $needStop)) {
            Write-Host ("  KEEP  [{0,-4}] service {1,-42} already start={2},state={3}" -f $ItemId, $s.Name, $s.StartMode, $s.State)
            continue
        }
        if (-not $DryRun) {
            if ($needType) { Set-Service -Name $s.Name -StartupType $StartType -ErrorAction SilentlyContinue }
            if ($needStop) { Stop-Service -Name $s.Name -Force -ErrorAction SilentlyContinue }
        }
        Add-Action $ItemId 'service' $s.Name `
            ("service {0,-42} start={1},state={2} -> start={3},stopped  [{4}]" -f $s.Name, $s.StartMode, $s.State, $StartType, $Why) `
            @{ startType = $s.StartMode; wasRunning = ($s.State -eq 'Running') }
    }
}

function Disable-TaskItem {
    param([string]$ItemId, [string]$PathPattern, [string]$NamePattern, [string]$Why)
    $tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue |
        Where-Object { $_.TaskPath -like $PathPattern -and $_.TaskName -like $NamePattern })
    if ($tasks.Count -eq 0) { Write-Host ("  SKIP  [{0,-4}] task {1}{2} not found" -f $ItemId, $PathPattern, $NamePattern); return }
    foreach ($t in $tasks) {
        $full = $t.TaskPath + $t.TaskName
        if ($t.State -eq 'Disabled') {
            Write-Host ("  KEEP  [{0,-4}] task {1,-64} already disabled" -f $ItemId, $full)
            continue
        }
        if (-not $DryRun) { Disable-ScheduledTask -TaskPath $t.TaskPath -TaskName $t.TaskName -ErrorAction SilentlyContinue | Out-Null }
        Add-Action $ItemId 'task' $full ("task {0,-64} state={1} -> Disabled  [{2}]" -f $full, $t.State, $Why) `
            @{ taskPath = $t.TaskPath; taskName = $t.TaskName }
    }
}

function Remove-RunItem {
    param([string]$ItemId, [string]$Key, [string]$Name, [string]$Why)
    if (-not (Test-Path $Key)) { Write-Host ("  SKIP  [{0,-4}] run {1} (key missing)" -f $ItemId, $Name); return }
    $prop = Get-ItemProperty -Path $Key -Name $Name -ErrorAction SilentlyContinue
    if (-not $prop) { Write-Host ("  SKIP  [{0,-4}] run {1,-42} not found ({2})" -f $ItemId, $Name, $Why); return }
    $value = [string]$prop.$Name
    $kindType = 'String'
    try { $kindType = [string](Get-Item -Path $Key).GetValueKind($Name) } catch { }
    if ($value.Length -gt 90) { $shown = $value.Substring(0, 90) + '...' } else { $shown = $value }
    if (-not $DryRun) { Remove-ItemProperty -Path $Key -Name $Name -ErrorAction SilentlyContinue }
    Add-Action $ItemId 'run' ("$Key::$Name") ("run {0,-42} removed value={1}  [{2}]" -f $Name, $shown, $Why) `
        @{ key = $Key; name = $Name; value = $value; kindType = $kindType }
}

# ---------------------------------------------------------------------------
# selection
# ---------------------------------------------------------------------------
function Expand-ItemSpec([string]$spec) {
    $tokens = $spec -split '[,;\s]+' | Where-Object { $_ }
    $out = New-Object System.Collections.ArrayList
    foreach ($t in $tokens) {
        if ($t -match '^([A-Za-z]+)(\d+)\s*[~\-]\s*([A-Za-z]+)(\d+)$') {
            $p1 = $Matches[1].ToUpper(); $n1 = [int]$Matches[2]
            $p2 = $Matches[3].ToUpper(); $n2 = [int]$Matches[4]
            if ($p1 -eq $p2) {
                for ($i = $n1; $i -le $n2; $i++) { [void]$out.Add(('{0}{1:00}' -f $p1, $i)) }
            } else { [void]$out.Add($t.ToUpper()) }
        } else { [void]$out.Add($t.ToUpper()) }
    }
    return $out
}

$allIds = @($catalogue | ForEach-Object { $_.Id })
$selected = @()
if ($Items) {
    $wanted = @(Expand-ItemSpec $Items)
    $selected = @($catalogue | Where-Object { $wanted -contains $_.Id })
    $unknown = @($wanted | Where-Object { $allIds -notcontains $_ })
    if ($unknown.Count -gt 0) { Write-Host ("WARN unknown item id(s): {0}" -f ($unknown -join ', ')) }
    if ($selected.Count -eq 0) { Write-Host 'ERROR: no item matched, aborting.'; return }
} else {
    switch ($Tier) {
        'Safe' { $selected = @($catalogue | Where-Object { $_.Tier -eq 'Safe' }) }
        'Plus' { $selected = @($catalogue | Where-Object { $_.Tier -eq 'Plus' }) }
        'All'  { $selected = @($catalogue) }
    }
}

# ---------------------------------------------------------------------------
# run
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host ("Tier = {0}   Items = '{1}'   DryRun = {2}   selected = {3}" -f $Tier, $Items, [bool]$DryRun, $selected.Count)
$elevated = $false
try {
    $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
} catch { }
Write-Host ("Elevated = {0}" -f $elevated)
if (-not $elevated -and -not $DryRun) {
    Write-Host 'ERROR: not elevated. Run this from an elevated shell.'
    return
}
$os0 = Get-CimInstance Win32_OperatingSystem
$proc0 = (Get-Process -ErrorAction SilentlyContinue).Count
Write-Host ("Before: RAM free {0:N1} GB | processes {1}" -f ($os0.FreePhysicalMemory / 1MB), $proc0)
Write-Host ''

foreach ($it in $selected) {
    switch ($it.Kind) {
        'service' { Set-ServiceItem -ItemId $it.Id -Pattern $it.Name -StartType $it.Type -Why $it.Why }
        'task'    { Disable-TaskItem -ItemId $it.Id -PathPattern $it.Path -NamePattern $it.Name -Why $it.Why }
        'run'     { Remove-RunItem -ItemId $it.Id -Key $it.Key -Name $it.Name -Why $it.Why }
    }
}

Write-Host ''
if ($DryRun) {
    Write-Host ("Dry run complete: {0} item(s) selected, nothing was written." -f $selected.Count)
    return
}

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
$logPath = Join-Path $LogDir "autostart-tune-$stamp.json"
$log | ConvertTo-Json -Depth 8 | Set-Content -Path $logPath -Encoding UTF8
Write-Host ("Changed {0} action(s) for {1} item(s). Revert log: {2}" -f $log.actions.Count, $selected.Count, $logPath)

Start-Sleep -Seconds 2
$os1 = Get-CimInstance Win32_OperatingSystem
$proc1 = (Get-Process -ErrorAction SilentlyContinue).Count
Write-Host ("After : RAM free {0:N1} GB | processes {1}" -f ($os1.FreePhysicalMemory / 1MB), $proc1)

$still = @()
foreach ($a in $log.actions) {
    if ($a.kind -eq 'service') {
        $s = Get-Service -Name $a.name -ErrorAction SilentlyContinue
        if ($s -and $s.Status -eq 'Running') { $still += $a.name }
    }
}
if ($still.Count -gt 0) { Write-Host ("WARN still running: {0}" -f ($still -join ', ')) }
else { Write-Host 'OK: no targeted service is still running.' }
