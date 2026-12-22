# scheduled-hang-report.ps1 - one-shot 13:00 job: collect hang evidence, summarise, push to WeChat.
# Registered as a Windows scheduled task so it fires even when the agent runtime is idle.
# Fallback: if the iLink send fails (stale context_token), the summary is queued in
# wechat-bridge/.state/outbox and the bridge flushes it on the next inbound WeChat message.

param(
  [switch]$NoSend,
  [int]$Hours = 12
)

$ErrorActionPreference = 'Continue'
$root = 'C:\Users\zjc20'
$tools = Join-Path $root '.dsh\tools'
$logs = Join-Path $root '.dsh\logs'
$bridge = 'C:\Users\zjc20\deepseek-harness\wechat-bridge'
$node = 'C:\Program Files\nodejs\node.exe'
$stateFile = Join-Path $bridge '.state\wechat-bridge.json'
$logFile = Join-Path $logs 'scheduled-hang-report.log'

function Log([string]$m) {
  Add-Content -LiteralPath $logFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding utf8
}

Log '=== start ==='

# 1) full collector (writes ~/.dsh/logs/hang-report-<stamp>.txt)
$reportFile = ''
try {
  $collectorOut = & pwsh -NoProfile -File (Join-Path $tools 'hang-report.ps1') -Hours $Hours 2>&1
  foreach ($line in $collectorOut) {
    if ("$line" -like 'REPORT FILE:*') { $reportFile = ("$line" -replace '^REPORT FILE:\s*', '').Trim() }
  }
  Log ('collector done, file=' + $reportFile)
} catch {
  Log ('collector failed: ' + $_.Exception.Message)
}

# 2) facts for the short message
$now = Get-Date
$since = $now.AddHours(-$Hours)
$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$boot = $os.LastBootUpTime
$uptime = if ($os) { $now - $boot } else { [TimeSpan]::Zero }

$sys = @()
try { $sys = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $since; Level = 1, 2 } -ErrorAction Stop) } catch { }
$e41 = @($sys | Where-Object { $_.Id -eq 41 })
$e6008 = @()
try { $e6008 = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 6008; StartTime = $since } -ErrorAction Stop) } catch { }

$dumpCount = 0
if (Test-Path -LiteralPath 'C:\Windows\Minidump') { $dumpCount += @(Get-ChildItem -LiteralPath 'C:\Windows\Minidump' -File -ErrorAction SilentlyContinue).Count }
if (Test-Path -LiteralPath 'C:\Windows\MEMORY.DMP') { $dumpCount += 1 }

$disks = @(Get-PhysicalDisk -ErrorAction SilentlyContinue)
$badDisks = @($disks | Where-Object { $_.HealthStatus -ne 'Healthy' })

$bugcheck = 'n/a'
if ($e41.Count -gt 0) {
  try { $bugcheck = [string]$e41[0].Properties[0].Value } catch { }
}

# last unexpected shutdown time (from 6008 message or event time)
$lastShutdown = ''
if ($e6008.Count -gt 0) {
  $m = [regex]::Match($e6008[0].Message, '(\d{1,2}:\d{2}:\d{2})')
  if ($m.Success) { $lastShutdown = $m.Groups[1].Value }
}

$topSources = ''
try {
  $topSources = (($sys | Group-Object ProviderName | Sort-Object Count -Descending | Select-Object -First 3 |
    ForEach-Object { $_.Name + '(' + $_.Count + ')' }) -join '、')
} catch { }

# 3) compose the message
$lines = @()
$lines += '电脑异常报告（13:00 自动生成）'
$upText = if ($uptime.TotalHours -ge 1) { [string][int]$uptime.TotalHours + ' 小时' } else { [string][int]$uptime.TotalMinutes + ' 分钟' }
$lines += '最近开机：' + $boot.ToString('MM-dd HH:mm') + '，已运行 ' + $upText

if ($e6008.Count -gt 0) {
  $lines += '非正常关机：' + $e6008.Count + ' 次，最近一次在 ' + $lastShutdown + '（事件 6008）'
} else {
  $lines += '非正常关机：本窗口内没有记录'
}
$bugText = 'Kernel-Power 41：' + $e41.Count + ' 次，BugcheckCode=' + $bugcheck
if ($bugcheck -eq '0') { $bugText += '（0 表示没有蓝屏代码）' }
$lines += $bugText
$lines += '崩溃转储：' + $dumpCount + ' 个（Minidump / MEMORY.DMP）'
if ($badDisks.Count -eq 0) {
  $lines += '磁盘：' + $disks.Count + ' 块，健康状态全部正常'
} else {
  $lines += '磁盘：' + $badDisks.Count + ' 块异常（' + (($badDisks | ForEach-Object { $_.FriendlyName }) -join '、') + '）'
}
$lines += '窗口内错误/严重事件：' + $sys.Count + ' 条，主要来源 ' + $topSources

if ($dumpCount -eq 0 -and ($e6008.Count -gt 0 -or $e41.Count -gt 0)) {
  $lines += '判断：没有蓝屏转储、又有 6008/41，属于硬冻结或直接断电一类，不是驱动蓝屏。下次再卡，先记时间，并确认是不是睡眠/唤醒后发生。'
} elseif ($dumpCount -gt 0) {
  $lines += '判断：存在崩溃转储，说明发生过蓝屏，可以进一步分析 dump 定位驱动。'
}
if ($reportFile) { $lines += '完整日志：' + $reportFile }

$text = ($lines -join "`n")
Log ('message chars: ' + $text.Length)

if ($NoSend) {
  Log 'NoSend: skip push'
  Write-Output $text
  exit 0
}

# 4) push text, then the report file; queue in outbox if text send fails
$textOk = $false
Push-Location $bridge
try {
  $r1 = & $node 'send-media.mjs' --text $text 2>&1
  $textOk = ($LASTEXITCODE -eq 0)
  Log ('text send exit=' + $LASTEXITCODE + ' out=' + (($r1 | Out-String).Trim()))
} catch {
  Log ('text send threw: ' + $_.Exception.Message)
}
if ($textOk -and $reportFile -and (Test-Path -LiteralPath $reportFile)) {
  try {
    $r2 = & $node 'send-media.mjs' $reportFile --caption '完整日志报告' 2>&1
    Log ('file send exit=' + $LASTEXITCODE + ' out=' + (($r2 | Out-String).Trim()))
  } catch {
    Log ('file send threw: ' + $_.Exception.Message)
  }
}
Pop-Location

if (-not $textOk) {
  try {
    $st = Get-Content -LiteralPath $stateFile -Raw -Encoding utf8 | ConvertFrom-Json
    $to = @($st.paired)[0]
    $doc = @{ to = $to; text = $text; createdAt = (Get-Date).ToString('o') } | ConvertTo-Json -Compress
    $outFile = Join-Path $bridge ('.state\outbox\hang-report-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
    Set-Content -LiteralPath $outFile -Value $doc -Encoding utf8
    Log ('queued to outbox: ' + $outFile)
  } catch {
    Log ('outbox queue failed: ' + $_.Exception.Message)
  }
}

Log '=== done ==='
Write-Output $text
