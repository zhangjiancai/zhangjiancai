# Long-lived read-only host snapshot + limited scheduled-task helper for Dock.
# Reads one JSON command per line on stdin, writes one JSON response per line on stdout.
# Commands: {"cmd":"snapshot"} | {"cmd":"task","name":"LockBright","action":"start|stop|restart|enable|disable"}
# ASCII-only source; Windows PowerShell 5.1 compatible.
$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$taskNames = @(
  'DSH-Personal-Portal',
  'DSH-Web-GUI',
  'DSH-Web-LAN-TLS',
  'DSH-UPS-Watcher',
  'DSH-Lingxi',
  'DSH-WeChat-Bridge',
  'DSH-DeskClock',
  'DSH-DeskClock-Watchdog',
  'LockBright',
  'LockBrightWatchdog',
  'DexCast Service',
  'DSH-MianSheng-MorningReport',
  'DSH-MianSheng-BackgroundWatch',
  'DSH-Winget-AutoUpdate',
  'DSH-Auto-Update',
  'DSH-DeskClock-RDPConsole',
  'DSH-DeskClock-Unlock',
  'DSH-RDP-Keeper',
  'DSH-Prune-WslCrashes',
  'DSH-PC-Hang-Report',
  'DSH-Auto-Update-Once',
  'DSH-Web-GUI-LAN-Switch',
  'Dell-Thermal-Quiet',
  'Dell-Thermal-Ultra',
  'noUAC.GPUTweakIII',
  'noUAC.LenovoOrGLance',
  'noUAC.ThrottleStop',
  'PayGuardKeepAlive'
)

function To-Iso($value) {
  if ($null -eq $value) { return $null }
  try {
    $d = [datetime]$value
    if ($d.Year -lt 2000) { return $null }
    return $d.ToString('o')
  } catch { return $null }
}

function Write-JsonLine($object) {
  $text = $object | ConvertTo-Json -Depth 7 -Compress
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

$service = $null
function Get-TaskFolder {
  if ($null -eq $script:service) {
    $script:service = New-Object -ComObject Schedule.Service
    $script:service.Connect()
  }
  return $script:service.GetFolder('\')
}

function Get-Snapshot {
  $result = [ordered]@{
    ok = $true
    type = 'snapshot'
    capturedAt = (Get-Date).ToString('o')
    tasks = @()
    processes = @()
    battery = $null
    os = $null
    errors = @()
  }

  try {
    $cv = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
    $result.os = [ordered]@{
      caption = [string]$cv.ProductName
      version = [string]$cv.CurrentBuild
      displayVersion = [string]$cv.DisplayVersion
    }
  } catch { $result.errors += ('os: ' + $_.Exception.Message) }

  try {
    $bat = @(Get-CimInstance Win32_Battery)
    if ($bat.Count -gt 0) {
      $b = $bat[0]
      $result.battery = [ordered]@{
        present = $true
        percent = if ($null -ne $b.EstimatedChargeRemaining) { [int]$b.EstimatedChargeRemaining } else { $null }
        charging = ($b.BatteryStatus -eq 2 -or $b.BatteryStatus -eq 6 -or $b.BatteryStatus -eq 7 -or $b.BatteryStatus -eq 8 -or $b.BatteryStatus -eq 9)
        status = if ($null -ne $b.BatteryStatus) { [int]$b.BatteryStatus } else { $null }
      }
    }
  } catch { $result.errors += ('battery: ' + $_.Exception.Message) }

  try {
    # Only process families that the portal's service detection or cleanup logic
    # actually needs. Enumerating ~280 unrelated processes every refresh was pure
    # overhead (and made the JSON payload much larger than necessary).
    $wanted = @('node.exe', 'pythonw.exe', 'python.exe', 'powershell.exe', 'pwsh.exe', 'DeskClockHost.exe', 'LaunchHidden.exe', 'Receiver.exe', 'GPU Tweak III.exe', 'LenovoOrGLance.exe', 'ThrottleStop.exe', 'PayGuard.exe', 'wscript.exe', 'Lingxi.exe', 'electron.exe')
    $procFilter = ($wanted | ForEach-Object { "Name='$_'" }) -join ' OR '
    $result.processes = @(Get-CimInstance Win32_Process -Filter $procFilter | ForEach-Object {
      [ordered]@{
        id = [int]$_.ProcessId
        parent = [int]$_.ParentProcessId
        name = [string]$_.Name
        cmd = if ($_.CommandLine) { [string]$_.CommandLine } else { '' }
        started = To-Iso $_.CreationDate
      }
    })
  } catch { $result.errors += ('processes: ' + $_.Exception.Message) }

  try {
    $folder = Get-TaskFolder
    $rows = @()
    foreach ($name in $taskNames) {
      try {
        $t = $folder.GetTask($name)
        $state = switch ([int]$t.State) {
          1 { 'Disabled' }
          2 { 'Queued' }
          3 { 'Ready' }
          4 { 'Running' }
          default { 'Unknown' }
        }
        $res = [int64]$t.LastTaskResult
        if ($res -lt 0) { $res += 4294967296 }
        $rows += [ordered]@{
          name = [string]$t.Name
          registered = $true
          enabled = [bool]$t.Enabled
          state = $state
          lastRun = To-Iso $t.LastRunTime
          nextRun = To-Iso $t.NextRunTime
          lastResult = $res
        }
      } catch {
        $rows += [ordered]@{ name = $name; registered = $false; enabled = $false; state = 'Missing'; error = [string]$_.Exception.Message }
      }
    }
    $result.tasks = $rows
  } catch { $result.errors += ('tasks: ' + $_.Exception.Message) }

  return $result
}

function ConvertTo-ServiceRecord($svc) {
  $delayed = $false
  if ([string]$svc.StartMode -eq 'Auto') {
    try {
      $delayed = [bool]$svc.DelayedAutoStart
    } catch { $delayed = $false }
  }
  $pidValue = $null
  if ($null -ne $svc.ProcessId -and [int]$svc.ProcessId -gt 0) { $pidValue = [int]$svc.ProcessId }
  return [ordered]@{
    name = [string]$svc.Name
    displayName = [string]$svc.DisplayName
    description = if ($svc.Description) { [string]$svc.Description } else { '' }
    state = [string]$svc.State
    startMode = [string]$svc.StartMode
    delayedAutoStart = [bool]$delayed
    startName = if ($svc.StartName) { [string]$svc.StartName } else { '' }
    processId = $pidValue
    acceptStop = [bool]$svc.AcceptStop
  }
}

function Get-WinService([string]$name) {
  if ($name -notmatch '^[A-Za-z0-9_. -]{1,200}$') { throw 'invalid service name' }
  $escaped = $name.Replace("'", "''")
  return Get-CimInstance Win32_Service -Filter ("Name='" + $escaped + "'") | Select-Object -First 1
}

function Get-WinServices {
  $rows = @(Get-CimInstance Win32_Service | Sort-Object DisplayName | ForEach-Object {
    ConvertTo-ServiceRecord $_
  })
  return [ordered]@{ ok = $true; type = 'winservices'; id = ''; services = $rows }
}

function Wait-WinService([string]$name, [string]$wantedState, [int]$timeoutSec = 15) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  $svc = Get-WinService $name
  while ($svc -and [string]$svc.State -ne $wantedState -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 450
    $svc = Get-WinService $name
  }
  return $svc
}

function Invoke-WinServiceAction($req) {
  $name = [string]$req.name
  $action = [string]$req.action
  $res = [ordered]@{ ok = $false; type = 'winserviceResult'; id = [string]$req.id; name = $name; action = $action }
  try {
    $svc = Get-WinService $name
    if (-not $svc) { throw ('service not found: ' + $name) }
    $allowed = @('start', 'stop', 'restart', 'setstartmode')
    if ($allowed -notcontains $action) { throw 'action not allowed' }
    if ($action -eq 'start') {
      if ([string]$svc.State -ne 'Running') {
        $r = Invoke-CimMethod -InputObject $svc -MethodName StartService
        if ([int]$r.ReturnValue -ne 0 -and [int]$r.ReturnValue -ne 10) { throw ('StartService failed (Win32 ' + [int]$r.ReturnValue + ')') }
        $svc = Wait-WinService $name 'Running' 18
        if ([string]$svc.State -ne 'Running') { throw 'service did not reach Running state in time' }
      }
    } elseif ($action -eq 'stop') {
      if ([string]$svc.State -ne 'Stopped') {
        $r = Invoke-CimMethod -InputObject $svc -MethodName StopService
        if ([int]$r.ReturnValue -ne 0) { throw ('StopService failed (Win32 ' + [int]$r.ReturnValue + ')') }
        $svc = Wait-WinService $name 'Stopped' 22
        if ([string]$svc.State -ne 'Stopped') { throw 'service did not reach Stopped state in time' }
      }
    } elseif ($action -eq 'restart') {
      if ([string]$svc.State -eq 'Running') {
        $r = Invoke-CimMethod -InputObject $svc -MethodName StopService
        if ([int]$r.ReturnValue -ne 0) { throw ('StopService failed (Win32 ' + [int]$r.ReturnValue + ')') }
        $svc = Wait-WinService $name 'Stopped' 22
        if ([string]$svc.State -ne 'Stopped') { throw 'service did not stop for restart in time' }
      }
      $r = Invoke-CimMethod -InputObject $svc -MethodName StartService
      if ([int]$r.ReturnValue -ne 0 -and [int]$r.ReturnValue -ne 10) { throw ('StartService failed (Win32 ' + [int]$r.ReturnValue + ')') }
      $svc = Wait-WinService $name 'Running' 18
      if ([string]$svc.State -ne 'Running') { throw 'service did not restart in time' }
    } elseif ($action -eq 'setstartmode') {
      $mode = [string]$req.startMode
      $regPath = 'HKLM:\SYSTEM\CurrentControlSet\Services\' + $name
      switch ($mode) {
        'auto' {
          Set-Service -Name $name -StartupType Automatic -ErrorAction Stop
          Remove-ItemProperty -Path $regPath -Name DelayedAutostart -ErrorAction SilentlyContinue
        }
        'delayed' {
          Set-Service -Name $name -StartupType Automatic -ErrorAction Stop
          New-ItemProperty -Path $regPath -Name DelayedAutostart -PropertyType DWord -Value 1 -Force | Out-Null
        }
        'manual' {
          Set-Service -Name $name -StartupType Manual -ErrorAction Stop
          Remove-ItemProperty -Path $regPath -Name DelayedAutostart -ErrorAction SilentlyContinue
        }
        'disabled' {
          Set-Service -Name $name -StartupType Disabled -ErrorAction Stop
          Remove-ItemProperty -Path $regPath -Name DelayedAutostart -ErrorAction SilentlyContinue
        }
        default { throw 'invalid start mode' }
      }
      $svc = Get-WinService $name
    }
    $res.ok = $true
    $res.service = ConvertTo-ServiceRecord $svc
  } catch {
    $res.error = [string]$_.Exception.Message
  }
  return $res
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if (-not $line) { continue }
  $req = $null
  try { $req = $line | ConvertFrom-Json } catch { Write-JsonLine @{ ok = $false; type = 'error'; error = 'bad json' }; continue }
  if ($req.cmd -eq 'snapshot') {
    try { Write-JsonLine (Get-Snapshot) } catch { Write-JsonLine @{ ok = $false; type = 'snapshot'; error = [string]$_.Exception.Message } }
    continue
  }
  if ($req.cmd -eq 'task') {
    $res = [ordered]@{ ok = $false; type = 'taskResult'; id = [string]$req.id; name = [string]$req.name; action = [string]$req.action }
    try {
      $allowed = @('start', 'stop', 'restart', 'enable', 'disable')
      if ($allowed -notcontains [string]$req.action) { throw 'action not allowed' }
      if ($taskNames -notcontains [string]$req.name) { throw 'task not allowed' }
      $t = (Get-TaskFolder).GetTask([string]$req.name)
      switch ([string]$req.action) {
        'enable' { $t.Enabled = $true }
        'disable' { $t.Enabled = $false }
        'start' { $t.Run($null) | Out-Null }
        'stop' { $t.Stop(0) | Out-Null }
        'restart' {
          $t.Stop(0) | Out-Null
          Start-Sleep -Milliseconds 800
          $t.Run($null) | Out-Null
        }
      }
      $res.ok = $true
    } catch {
      $res.error = [string]$_.Exception.Message
    }
    Write-JsonLine $res
    continue
  }
  if ($req.cmd -eq 'winservices') {
    try {
      $payload = Get-WinServices
      $payload.id = [string]$req.id
      Write-JsonLine $payload
    } catch {
      Write-JsonLine @{ ok = $false; type = 'winservices'; id = [string]$req.id; error = [string]$_.Exception.Message }
    }
    continue
  }
  if ($req.cmd -eq 'winservice') {
    Write-JsonLine (Invoke-WinServiceAction $req)
    continue
  }
  if ($req.cmd -eq 'ping') {
    Write-JsonLine @{ ok = $true; type = 'pong'; pid = $PID }
    continue
  }
  Write-JsonLine @{ ok = $false; type = 'error'; error = 'unknown command' }
}
