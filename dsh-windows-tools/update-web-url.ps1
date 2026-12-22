<#
  把当前 web 进程的最新 token 链接同步到 ~/.dsh/logs/web-gui-url.txt 和桌面快捷方式
  "DSH Web GUI.url"（必要时同时追加 web-url-history.log / web-url-tracker.log）。

  调用方式：
    -File update-web-url.ps1                 一次性检查（手动排障用）
    -File update-web-url.ps1 -Watch          由 start-web.ps1 在每次 web 进程启动时拉起
                                             （隐藏 wscript 启动器 run-update-url-watch.vbs），
                                             轮询 web-gui.log 直到本次启动的 `dsh web:` 链接出现
                                             且端口可连，写入后立即退出（最多 WatchSeconds 秒）。

  为什么是事件驱动：token 只在 web 进程启动时变一次；start-web.ps1 是所有启动路径（登录自启、
  5 分钟看门狗、切换脚本）的唯一入口，所以在这里挂一个短命的隐藏 watcher 就够，
  不再需要每 2 分钟一次的常驻计划任务（那会反复起进程、并且曾因 pwsh 直跑闪出控制台窗口）。

  远程兜底：链接丢了/过期时，让微信桥接的 agent 读 web-gui-url.txt 发给你。
#>
param(
  [switch]$Watch,
  [int]$WatchSeconds = 150,
  [int]$PollMilliseconds = 2000
)

$ErrorActionPreference = 'Stop'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'logs'
$guiLog = Join-Path $logDir 'web-gui.log'
$urlFile = Join-Path $logDir 'web-gui-url.txt'
$historyFile = Join-Path $logDir 'web-url-history.log'
$trackerLog = Join-Path $logDir 'web-url-tracker.log'
$desktop = [Environment]::GetFolderPath('Desktop')
$shortcut = if ($desktop) { Join-Path $desktop 'DSH Web GUI.url' } else { $null }

# 可信 HTTPS 入口：tailscale serve 把 https://<ts-host>/ 反代到 127.0.0.1:<web 端口>。
# 浏览器只把 https / localhost 当安全上下文，语音输入（getUserMedia）离不开它。
$httpsHost = if ($env:DSH_WEB_HTTPS_HOST) { $env:DSH_WEB_HTTPS_HOST } else { 'zjc20250914.tail92dd7d.ts.net' }

# 由 http 链接推出 https 链接；serve 没配到该端口时返回 $null（宁可用 http，也不给死链）。
function Get-HttpsUrl([string]$Url) {
  if (-not $httpsHost) { return $null }
  try { $uri = [uri]$Url } catch { return $null }
  if ($uri.Scheme -ne 'http' -or -not $uri.Query) { return $null }
  $ts = Get-Command tailscale.exe -ErrorAction SilentlyContinue
  if (-not $ts) { return $null }
  # tailscaled 刚开机/刚重启时 serve status 可能短暂失败，重试几次，别把 https 静默降级成 http
  $needle = [regex]::Escape("http://127.0.0.1:$($uri.Port)")
  for ($attempt = 0; $attempt -lt 3; $attempt++) {
    if ($attempt -gt 0) { Start-Sleep -Seconds 1 }
    try { $status = (& $ts.Source serve status 2>$null | Out-String) } catch { continue }
    if ($status -match $needle) { return "https://$httpsHost$($uri.PathAndQuery)" }
  }
  return $null
}

# web-gui.log 里最后一行启动链接（进程重启会追加新的一行）。
function Get-LatestLogUrl {
  if (-not (Test-Path -LiteralPath $guiLog)) { return $null }
  $line = Get-Content -LiteralPath $guiLog -ErrorAction SilentlyContinue |
    Where-Object { $_ -match 'dsh web:\s+https?://\S+' } |
    Select-Object -Last 1
  if (-not $line) { return $null }
  $match = [regex]::Match($line, 'https?://\S+')
  if ($match.Success) { return $match.Value }
  return $null
}

# 只接受“本次进程确实在监听”的链接：日志可能比进程慢一拍，或者进程启动失败。
function Test-EndpointAlive([string]$Url) {
  if (-not $Url) { return $false }
  try { $uri = [uri]$Url } catch { return $false }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $task = $client.ConnectAsync($uri.Host, $uri.Port)
    if (-not $task.Wait(1500)) { return $false }
    if ($task.IsFaulted) { return $false }
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Get-ShortcutUrl {
  if (-not $shortcut -or -not (Test-Path -LiteralPath $shortcut)) { return $null }
  $line = Get-Content -LiteralPath $shortcut -ErrorAction SilentlyContinue |
    Where-Object { $_ -match '^URL=' } | Select-Object -First 1
  if (-not $line) { return $null }
  return ($line -replace '^URL=', '')
}

# 写文件 + 快捷方式；已经一致就什么都不做（避免每 2 秒改一次文件时间戳）。
function Update-WebUrl([string]$Url) {
  if (-not $Url) { $Url = Get-LatestLogUrl }
  if (-not $Url) { return 'waiting' }
  if (-not (Test-EndpointAlive $Url)) { return 'waiting' }

  # https 可用就写成首选（安全上下文 → 语音输入可用），原始 http 链接留作兜底。
  $httpsUrl = Get-HttpsUrl $Url
  $primary = if ($httpsUrl) { $httpsUrl } else { $Url }

  $current = (Get-Content -LiteralPath $urlFile -ErrorAction SilentlyContinue |
    Where-Object { $_ -match '^https?://' } | Select-Object -First 1)
  if ($current -eq $primary -and (Get-ShortcutUrl) -eq $primary) { return 'current' }

  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  $uri = [uri]$Url
  $body = @(
    "# DSH Web GUI current link (auto-updated by update-web-url.ps1, do not hand-edit)",
    $primary,
    $(if ($httpsUrl) { $Url })
  )
  $body += @(
    '',
    "updated: $stamp",
    "source: $guiLog (last 'dsh web:' line)",
    "port: $($uri.Port)",
    'token changes when the web process restarts; a signed cookie keeps a browser logged in for 30 days per authority.',
    $(if ($httpsUrl) { "https = tailscale serve → 127.0.0.1:$($uri.Port) (needs Tailscale on the client; that is what makes mic/voice input work)" })
  )
  Set-Content -LiteralPath $urlFile -Value $body -Encoding utf8

  if ($shortcut) {
    try {
      Set-Content -LiteralPath $shortcut -Value @('[InternetShortcut]', "URL=$primary", 'IconIndex=0') -Encoding ascii
    } catch { }
  }

  Add-Content -LiteralPath $historyFile -Value ($stamp + ' ' + $primary) -Encoding utf8
  Add-Content -LiteralPath $trackerLog -Value ($stamp + ' url updated: ' + $primary) -Encoding utf8
  return 'updated'
}

if (-not $Watch) {
  [void](Update-WebUrl)
  exit 0
}

# Watch 模式：先记下当前日志里最后一条链接（通常是上一个 web 进程的），
# 等本次启动打印的新链接出现、端口可连后再写入，然后立即退出。
$previousUrl = Get-LatestLogUrl
$deadline = (Get-Date).AddSeconds([Math]::Max(10, $WatchSeconds))
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds ([Math]::Max(500, $PollMilliseconds))
  $latest = Get-LatestLogUrl
  if (-not $latest -or $latest -eq $previousUrl) { continue }
  if (-not (Test-EndpointAlive $latest)) { continue }
  $result = Update-WebUrl -Url $latest
  # https 是首选；tailscaled 还没就绪时先落 http，但不退出，等 https 出现后改写再走
  if ($result -in @('updated', 'current') -and (-not $httpsHost -or (Get-HttpsUrl $latest))) { exit 0 }
}
exit 0
