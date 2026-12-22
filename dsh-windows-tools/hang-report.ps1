# hang-report.ps1 - read-only collector for "PC froze / hung / rebooted" investigations.
# Usage: pwsh -NoProfile -File hang-report.ps1 [-Hours 12] [-OutDir <dir>]
# Writes a UTF-8 text report and prints it. Does not change any system state.

param(
  [int]$Hours = 12,
  [string]$OutDir = (Join-Path $env:USERPROFILE '.dsh\logs')
)

$ErrorActionPreference = 'Continue'
$now = Get-Date
$since = $now.AddHours(-$Hours)
$lines = [System.Collections.Generic.List[string]]::new()
function Add([string]$s = '') { $lines.Add($s) }
function Head([string]$s) { Add ''; Add ('===== ' + $s + ' =====') }

Head 'META'
try {
  $os = Get-CimInstance Win32_OperatingSystem
  $cs = Get-CimInstance Win32_ComputerSystem
  $boot = $os.LastBootUpTime
  Add ('report generated : ' + $now.ToString('yyyy-MM-dd HH:mm:ss'))
  Add ('window             : last ' + $Hours + ' h (since ' + $since.ToString('yyyy-MM-dd HH:mm:ss') + ')')
  Add ('computer           : ' + $cs.Manufacturer + ' ' + $cs.Model)
  Add ('os                 : ' + $os.Caption + ' | version ' + $os.Version + ' | build ' + $os.BuildNumber)
  Add ('last boot          : ' + $boot)
  Add ('uptime             : ' + [string]($now - $boot))
  Add ('memory GB          : ' + [math]::Round($cs.TotalPhysicalMemory / 1GB, 1))
} catch { Add ('META failed: ' + $_.Exception.Message) }

Head 'SYSTEM LOG EVENTS (level 1/2/3)'
try {
  $events = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since; Level = 1, 2, 3 } -ErrorAction Stop
  $events = @($events | Sort-Object TimeCreated -Descending)
  Add ('count: ' + $events.Count)
  $n = 0
  foreach ($e in $events) {
    if ($n -ge 250) { Add ('... truncated, ' + ($events.Count - $n) + ' more'); break }
    $msg = ($e.Message -replace '\s+', ' ').Trim()
    if ($msg.Length -gt 220) { $msg = $msg.Substring(0, 220) }
    Add ('[' + $e.TimeCreated.ToString('MM-dd HH:mm:ss') + '] L' + $e.Level + ' id=' + $e.Id + ' ' + $e.ProviderName + ' | ' + $msg)
    $n++
  }
} catch { Add ('no events or query failed: ' + $_.Exception.Message) }

Head 'KEY EVENT IDS (crash / disk / display / hang)'
$keyIds = @(41, 1001, 6008, 6005, 6006, 6013, 1074, 4101, 4104, 7, 11, 51, 153, 129, 1000, 1002, 219, 161, 55)
try {
  $all = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since } -ErrorAction Stop
  $hit = @($all | Where-Object { $keyIds -contains $_.Id } | Sort-Object TimeCreated -Descending)
  Add ('matches: ' + $hit.Count)
  foreach ($e in $hit) {
    $msg = ($e.Message -replace '\s+', ' ').Trim()
    if ($msg.Length -gt 260) { $msg = $msg.Substring(0, 260) }
    Add ('[' + $e.TimeCreated.ToString('MM-dd HH:mm:ss') + '] id=' + $e.Id + ' L' + $e.Level + ' ' + $e.ProviderName + ' | ' + $msg)
  }
} catch { Add ('query failed: ' + $_.Exception.Message) }

Head 'ERROR EVENTS PER HOUR (System, level 1/2)'
try {
  $errs = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since; Level = 1, 2 } -ErrorAction Stop
  $errs | Group-Object { $_.TimeCreated.ToString('MM-dd HH') } | Sort-Object Name |
    ForEach-Object { Add ($_.Name + '  ' + $_.Count) }
} catch { Add ('query failed: ' + $_.Exception.Message) }

Head 'CRASH DUMPS'
foreach ($p in @("$env:SystemRoot\Minidump", "$env:SystemRoot\LiveKernelReports", "$env:SystemRoot\MEMORY.DMP")) {
  try {
    if (Test-Path -LiteralPath $p) {
      $item = Get-Item -LiteralPath $p -ErrorAction Stop
      if ($item.PSIsContainer) {
        $files = @(Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue)
        Add ($p + ' : ' + $files.Count + ' file(s)')
        foreach ($f in ($files | Sort-Object LastWriteTime -Descending | Select-Object -First 20)) {
          Add ('  ' + $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm') + '  ' + [math]::Round($f.Length / 1MB, 1) + ' MB  ' + $f.FullName)
        }
      } else {
        Add ($p + ' : ' + [math]::Round($item.Length / 1MB, 1) + ' MB  ' + $item.LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
      }
    } else {
      Add ($p + ' : not present')
    }
  } catch { Add ($p + ' : failed ' + $_.Exception.Message) }
}

Head 'RELIABILITY RECORDS (since window)'
try {
  $rel = @(Get-CimInstance Win32_ReliabilityRecords -ErrorAction Stop | Where-Object { $_.TimeGenerated -ge $since })
  Add ('count: ' + $rel.Count)
  foreach ($r in ($rel | Sort-Object TimeGenerated -Descending | Select-Object -First 60)) {
    $m = ($r.Message -replace '\s+', ' ').Trim()
    if ($m.Length -gt 200) { $m = $m.Substring(0, 200) }
    Add ('[' + $r.TimeGenerated.ToString('MM-dd HH:mm') + '] source=' + $r.SourceName + ' event=' + $r.EventIdentifier + ' | ' + $m)
  }
} catch { Add ('query failed: ' + $_.Exception.Message) }

Head 'DISK / STORAGE HEALTH'
try {
  Get-PhysicalDisk | ForEach-Object {
    Add ('disk: ' + $_.FriendlyName + ' | media=' + $_.MediaType + ' | bus=' + $_.BusType + ' | health=' + $_.HealthStatus + ' | op=' + $_.OperationalStatus)
    try {
      $c = $_ | Get-StorageReliabilityCounter -ErrorAction Stop
      Add ('  reliability: temp=' + $c.Temperature + 'C wear=' + $c.Wear + ' readErr=' + $c.ReadErrorsTotal + ' writeErr=' + $c.WriteErrorsTotal + ' powerOnHrs=' + $c.PowerOnHours)
    } catch { Add ('  reliability: n/a') }
  }
  Get-Disk | ForEach-Object { Add ('volume-disk: ' + $_.Number + ' ' + $_.FriendlyName + ' health=' + $_.HealthStatus + ' sizeGB=' + [math]::Round($_.Size / 1GB, 1)) }
} catch { Add ('storage query failed: ' + $_.Exception.Message) }

Head 'WER REPORTS (recent)'
try {
  $werRoot = Join-Path $env:ProgramData 'Microsoft\Windows\WER'
  foreach ($sub in @('ReportArchive', 'ReportQueue')) {
    $d = Join-Path $werRoot $sub
    if (-not (Test-Path -LiteralPath $d)) { Add ($sub + ': missing'); continue }
    $items = @(Get-ChildItem -LiteralPath $d -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.LastWriteTime -ge $since } | Sort-Object LastWriteTime -Descending | Select-Object -First 15)
    Add ($sub + ': ' + $items.Count + ' recent')
    foreach ($i in $items) { Add ('  ' + $i.LastWriteTime.ToString('MM-dd HH:mm') + '  ' + $i.Name) }
  }
} catch { Add ('WER scan failed: ' + $_.Exception.Message) }

Head 'TOP PROCESSES (current snapshot)'
try {
  Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 |
    ForEach-Object { Add ($_.ProcessName + ' pid=' + $_.Id + ' memMB=' + [math]::Round($_.WorkingSet64 / 1MB, 0)) }
} catch { Add ('process snapshot failed: ' + $_.Exception.Message) }

if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }
$outFile = Join-Path $OutDir ('hang-report-' + $now.ToString('yyyyMMdd-HHmm') + '.txt')
$text = $lines -join "`r`n"
Set-Content -LiteralPath $outFile -Value $text -Encoding utf8
Write-Output ('REPORT FILE: ' + $outFile)
Write-Output $text
