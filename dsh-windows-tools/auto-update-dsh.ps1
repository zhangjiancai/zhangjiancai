<#
  DeepSeek Harness 自动更新器（源码 checkout → 最新 master → 编译 → 重启 Web GUI → 验证 → 微信通知）。

  和仓库根目录的 update-dsh.ps1 的区别：
    * 只做非交互、可无人值守的完整流程，日志写 ~\.dsh\logs\auto-update.log；
    * 更新前用 api.github.com 判重，没有新提交时不 fetch、不编译；
    * 能处理本机的本地 inspector 修复提交（reset 到上游后从 patches\0001-*.patch 重放）；
    * 需要时自动安装满足上游 engines 要求的 Node（官方 MSI）；
    * 更新/编译成功后重启 DSH-Web-GUI 计划任务，并验证：监听端口、新的 dsh web: token 链接、
      base 401 / token 303 / 带 cookie 200（200 才能证明新编译的 apps/web/dist 在服务）；
    * 任何会重启 Web GUI 的动作（装 Node、切到新版本）都会先发微信确认：
      需要你在微信里回复 /approve <确认码>；/deny <确认码> 取消；超时则保持现状不动。
    * 重启验证失败会自动回滚到更新前提交并重新编译、重启；
    * 全部结果通过 wechat-bridge\send-media.mjs 发微信（best-effort，失败不影响主流程）。

  用法（在 Web GUI 进程树之外的 pwsh 里跑；在 Web 里的 agent 用 -Schedule）：
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -Check          # 只检查
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -Status         # 看状态/最近日志
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1                 # 完整更新
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -Schedule -AtMinutes 2
                                                                             # 注册一次性任务，
                                                                             # 由计划任务在进程树外
                                                                             # 执行（agent 专用）
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -NoRestart      # 更新+编译不重启
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -Force          # 即使已最新也重编译+重启
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -NoNodeInstall  # 不自动装 Node
    pwsh -File C:\Users\zjc20\.dsh\tools\auto-update-dsh.ps1 -NoConfirm     # 跳过微信确认（应急）

  其他开关：-NoBuild 只更新源码/依赖；-NoNotify 不发微信；-NoRollback 重启验证失败不回滚；
            -FetchRetries N fetch 重试次数；-BuildTimeoutMinutes N 编译超时。

  退出码：0 成功/无需更新；1 失败。
#>
[CmdletBinding()]
param(
  [switch]$Check,
  [switch]$TestApproval,
  [switch]$SmokeTest,
  [switch]$Status,
  [switch]$Schedule,
  [switch]$Scheduled,
  [int]$AtMinutes = 2,
  [switch]$Force,
  [switch]$NoRestart,
  [switch]$NoBuild,
  [switch]$NoNotify,
  [switch]$NoNodeInstall,
  [switch]$NoRollback,
  [switch]$NoConfirm,
  [int]$ApprovalTimeoutMinutes = 30,
  [int]$FetchRetries = 4,
  [int]$BuildTimeoutMinutes = 120
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------------------
# 常量与基础路径
# ---------------------------------------------------------------------------
$repo = 'C:\Users\zjc20\deepseek-harness'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'logs'
$logFile = Join-Path $logDir 'auto-update.log'
$stateFile = Join-Path $logDir 'auto-update-state.json'
$guiLog = Join-Path $logDir 'web-gui.log'
$urlFile = Join-Path $logDir 'web-gui-url.txt'
$historyFile = Join-Path $logDir 'web-url-history.log'
$patchDir = Join-Path $PSScriptRoot 'patches'
$managedPatch = Join-Path $patchDir '0001-inspector-windows-reserved-ports.patch'
$customizationsPatch = Join-Path $patchDir '0002-local-customizations.patch'
$managedCommitsFile = Join-Path $patchDir 'managed-commits.txt'
$localCommitSubject = 'local: reapply DSH local customizations (auto-update)'
$taskName = 'DSH-Web-GUI'
$bridgeTaskName = 'DSH-WeChat-Bridge'
$oneShotTask = 'DSH-Auto-Update-Once'
# 微信确认：脚本写 pending 文件并轮询 approval log；wechat-bridge 的 /approve 命令写这个 log。
$pendingApprovalFile = Join-Path $logDir 'web-restart-pending.json'
$approvalLogFile = Join-Path $logDir 'web-restart-approval.log'
$port = 3080
$lanFlagFile = Join-Path $PSScriptRoot 'web-lan.flag'
$bridgeDir = Join-Path $repo 'wechat-bridge'
$runLogPrefix = 'auto-update-run'
$runLog = $null
$stage = '初始化'
$proxyUrl = $null
$nodeExe = $null

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
New-Item -ItemType Directory -Force -Path $patchDir | Out-Null
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

# 主日志超过 5MB 轮转一次；每次运行的完整命令输出写到单独的 run 日志，保留 30 天。
if ((Test-Path -LiteralPath $logFile) -and ((Get-Item -LiteralPath $logFile).Length -gt 5MB)) {
  Move-Item -LiteralPath $logFile -Destination "$logFile.1" -Force
}
$runLog = Join-Path $logDir ($runLogPrefix + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
Get-ChildItem -LiteralPath $logDir -Filter "$runLogPrefix-*.log" -ErrorAction SilentlyContinue |
  Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } |
  Remove-Item -Force -ErrorAction SilentlyContinue

function Write-Log {
  param([string]$Message, [string]$Level = 'INFO')
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + " [$Level] " + $Message
  try { Add-Content -LiteralPath $logFile -Value $line -Encoding utf8 -ErrorAction SilentlyContinue } catch { }
  if ($Level -eq 'ERROR') { Write-Host $line -ForegroundColor Red }
  elseif ($Level -eq 'WARN') { Write-Host $line -ForegroundColor Yellow }
  else { Write-Host $line }
}

function Write-RunOutput {
  param([string]$Text)
  if (-not $Text -or -not $runLog) { return }
  try { Add-Content -LiteralPath $runLog -Value $Text -Encoding utf8 -ErrorAction SilentlyContinue } catch { }
}

# ---------------------------------------------------------------------------
# 进程执行（带超时、捕获 stdout/stderr、UTF-8）
# ---------------------------------------------------------------------------
function Invoke-ProcessWithTimeout {
  param(
    [Parameter(Mandatory)][string]$Exe,
    [string[]]$Arguments = @(),
    [string]$WorkingDirectory = $repo,
    [int]$TimeoutSeconds = 600
  )
  $psi = [System.Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $Exe
  foreach ($a in $Arguments) { [void]$psi.ArgumentList.Add([string]$a) }
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.WorkingDirectory = $WorkingDirectory
  $psi.StandardOutputEncoding = New-Object System.Text.UTF8Encoding($false)
  $psi.StandardErrorEncoding = New-Object System.Text.UTF8Encoding($false)
  $process = [System.Diagnostics.Process]::new()
  $process.StartInfo = $psi
  [void]$process.Start()
  $outTask = $process.StandardOutput.ReadToEndAsync()
  $errTask = $process.StandardError.ReadToEndAsync()
  $timedOut = $false
  if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
    $timedOut = $true
    try { $process.Kill($true) } catch { }
    try { [void]$process.WaitForExit(15000) } catch { }
  }
  $stdout = ''
  $stderr = ''
  try { $stdout = $outTask.GetAwaiter().GetResult() } catch { }
  try { $stderr = $errTask.GetAwaiter().GetResult() } catch { }
  $code = $null
  try { $code = $process.ExitCode } catch { }
  $process.Dispose()
  return [pscustomobject]@{ Code = $code; Output = $stdout; Error = $stderr; TimedOut = $timedOut }
}

function Resolve-NodeExe {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    foreach ($candidate in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
      if (Test-Path -LiteralPath $candidate) { $node = $candidate; break }
    }
  }
  return $node
}

# pnpm 是独立 exe（pnpm.cmd 只是壳），直接用 exe 调用可以精确传参。
function Resolve-PnpmExe {
  $cmd = (Get-Command pnpm.cmd -ErrorAction SilentlyContinue).Source
  if ($cmd -and (Test-Path -LiteralPath $cmd)) {
    $cmdDir = Split-Path -Path $cmd -Parent
    $content = Get-Content -LiteralPath $cmd -Raw -ErrorAction SilentlyContinue
    if ($content -match '"([^"]*pnpm\.exe)"') {
      $candidate = $Matches[1] -replace [regex]::Escape('%~dp0'), $cmdDir
      if (Test-Path -LiteralPath $candidate) { return $candidate }
    }
  }
  $found = Get-ChildItem -LiteralPath (Join-Path $env:LOCALAPPDATA 'pnpm\global') -Recurse -Filter 'pnpm.exe' -ErrorAction SilentlyContinue |
    Sort-Object -Property LastWriteTime -Descending | Select-Object -First 1
  if ($found) { return $found.FullName }
  return $null
}

function Invoke-Git {
  param([string[]]$Arguments, [int]$TimeoutSeconds = 120, [switch]$AllowFailure)
  $git = (Get-Command git.exe -ErrorAction SilentlyContinue).Source
  if (-not $git) { $git = (Get-Command git -ErrorAction SilentlyContinue).Source }
  if (-not $git) { throw 'PATH 中找不到 git' }
  $r = Invoke-ProcessWithTimeout -Exe $git -Arguments $Arguments -WorkingDirectory $repo -TimeoutSeconds $TimeoutSeconds
  $text = (($r.Output + "`n" + $r.Error).Trim())
  if (-not $AllowFailure -and $r.Code -ne 0) {
    throw ("git {0} 失败（exit={1}）：{2}" -f ($Arguments -join ' '), $r.Code, $text)
  }
  return [pscustomobject]@{ Code = $r.Code; Text = $text }
}

function Invoke-Native {
  param([string]$Exe, [string[]]$Arguments, [string]$What, [int]$TimeoutSeconds = 600, [string]$WorkingDirectory = $repo)
  Write-Log ("执行：{0} {1}（超时 {2}s）" -f (Split-Path $Exe -Leaf), ($Arguments -join ' '), $TimeoutSeconds)
  $r = Invoke-ProcessWithTimeout -Exe $Exe -Arguments $Arguments -WorkingDirectory $WorkingDirectory -TimeoutSeconds $TimeoutSeconds
  Write-RunOutput ("### " + $What + "`n" + $r.Output + "`n" + $r.Error)
  if ($r.TimedOut) { Write-Log ("{0} 超时（{1}s）" -f $What, $TimeoutSeconds) 'ERROR' }
  Write-Log ("{0} exit={1}" -f $What, $r.Code)
  return $r
}

# ---------------------------------------------------------------------------
# 状态文件 / 代理 / 网络
# ---------------------------------------------------------------------------
function Read-State {
  $state = @{}
  if (Test-Path -LiteralPath $stateFile) {
    try {
      $loaded = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json -AsHashtable
      if ($loaded -is [hashtable]) { $state = $loaded }
    } catch {
      Write-Log ("状态文件解析失败，按空状态处理：" + $_.Exception.Message) 'WARN'
    }
  }
  if (-not $state.managedCommits -and (Test-Path -LiteralPath $managedCommitsFile)) {
    $state.managedCommits = @(Get-Content -LiteralPath $managedCommitsFile -ErrorAction SilentlyContinue |
      ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') })
  }
  if (-not $state.managedCommits) { $state.managedCommits = @() }
  return $state
}

function Save-State {
  param([hashtable]$State)
  try {
    ($State | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath $stateFile -Encoding utf8
  } catch {
    Write-Log ("保存状态失败：" + $_.Exception.Message) 'WARN'
  }
}

function Test-Tcp {
  param([string]$Address, [int]$PortValue = $port, [int]$TimeoutMs = 900)
  if (-not $Address -or $PortValue -le 0) { return $false }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $task = $client.ConnectAsync($Address, $PortValue)
    if (-not $task.Wait($TimeoutMs)) { return $false }
    if ($task.IsFaulted) { return $false }
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

# 本机当前局域网 IPv4（默认路由所在、Up 的网卡 + Preferred 地址优先）。
function Get-LanIPv4 {
  $routes = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
    Where-Object { $_.NextHop -ne '0.0.0.0' } |
    Sort-Object -Property RouteMetric, InterfaceMetric -ErrorAction SilentlyContinue)
  foreach ($route in $routes) {
    $adapter = Get-NetAdapter -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue
    if (-not $adapter -or $adapter.Status -ne 'Up') { continue }
    $address = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.AddressState -eq 'Preferred' -and $_.IPAddress -notmatch '^(127\.|169\.254\.|0\.)' } |
      Select-Object -First 1
    if ($address) { return $address.IPAddress }
  }
  $fallback = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.AddressState -eq 'Preferred' -and $_.IPAddress -notmatch '^(127\.|169\.254\.|0\.)' -and $_.InterfaceAlias -notmatch 'vEthernet|Loopback' } |
    Sort-Object -Property InterfaceMetric -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($fallback) { return $fallback.IPAddress }
  return $null
}

# 本机 web 实际绑定的地址：有 web-lan.flag 就探 LAN IP，否则 127.0.0.1。
function Get-WebProbeAddress {
  if (Test-Path -LiteralPath $lanFlagFile) {
    $lan = Get-LanIPv4
    if ($lan) { return $lan }
  }
  return '127.0.0.1'
}

# 从注册表（Clash 等系统代理）或环境变量里找可用代理，供 git / npm / curl 使用。
function Get-ProxyUrl {
  $candidates = @()
  $props = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
  if ($props -and [int]$props.ProxyEnable -eq 1 -and $props.ProxyServer) {
    $server = [string]$props.ProxyServer
    $match = [regex]::Match($server, '([A-Za-z0-9\.\-]+):(\d{2,5})')
    if ($match.Success) { $candidates += ('http://' + $match.Value) }
  }
  foreach ($name in @('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy')) {
    $item = Get-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue
    if ($item -and $item.Value) { $candidates += [string]$item.Value }
  }
  foreach ($candidate in $candidates) {
    $url = $candidate.Trim()
    if (-not $url) { continue }
    if ($url -notmatch '^https?://') { $url = 'http://' + $url }
    $match = [regex]::Match($url, '^https?://([^/:]+):(\d+)')
    if (-not $match.Success) { continue }
    $hostName = $match.Groups[1].Value
    $portValue = [int]$match.Groups[2].Value
    if ($hostName -eq '127.0.0.1' -or $hostName -eq 'localhost') {
      if (Test-Tcp -Address $hostName -PortValue $portValue) { return $url }
    }
  }
  return $null
}

function Set-ProxyEnv {
  param([string]$Url)
  if (-not $Url) { return }
  $env:HTTP_PROXY = $Url
  $env:HTTPS_PROXY = $Url
  $env:ALL_PROXY = $Url
  $env:http_proxy = $Url
  $env:https_proxy = $Url
  $env:all_proxy = $Url
  $env:NO_PROXY = 'localhost,127.0.0.1,192.168.31.217'
  $env:no_proxy = $env:NO_PROXY
}

function Get-CurlExe {
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  if (Test-Path -LiteralPath $curl) { return $curl }
  return 'curl.exe'
}

function Get-RemoteMasterSha {
  $url = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/commits/master'
  $attempts = @(
    @{ Name = 'proxy'; Extra = @() },
    @{ Name = 'direct'; Extra = @('--proxy', '') },
    @{ Name = 'proxy'; Extra = @() }
  )
  foreach ($attempt in $attempts) {
    $arguments = @('-s', '-m', '20', '-H', 'Accept: application/vnd.github+json') + $attempt.Extra + @($url)
    $r = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments $arguments -WorkingDirectory $env:TEMP -TimeoutSeconds 35
    if ($r.Code -eq 0 -and $r.Output.Trim()) {
      try {
        $json = $r.Output | ConvertFrom-Json
        if ($json.sha -match '^[0-9a-f]{40}$') { return $json.sha }
      } catch { }
    }
    Write-Log ("api.github.com 查询失败（$($attempt.Name)），稍后重试") 'WARN'
    Start-Sleep -Seconds 2
  }
  return $null
}

# ---------------------------------------------------------------------------
# 计划任务 / Web GUI 进程
# ---------------------------------------------------------------------------
function Get-WebUrlLines {
  if (-not (Test-Path -LiteralPath $guiLog)) { return @() }
  return @(Get-Content -LiteralPath $guiLog -ErrorAction SilentlyContinue | Where-Object { $_ -match 'dsh web:\s+https?://\S+' })
}

function Get-LatestWebUrl {
  $lines = @(Get-WebUrlLines)
  if ($lines.Count -eq 0) { return $null }
  $match = [regex]::Match($lines[-1], 'https?://\S+')
  if ($match.Success) { return $match.Value }
  return $null
}

function Set-UrlAuthority {
  param([string]$Url, [string]$Address)
  if (-not $Url) { return $null }
  if ($Url -match [regex]::Escape(('{0}:{1}' -f $Address, $port))) { return $Url }
  return ($Url -replace '^(https?://)[^/]+', ('${1}' + $Address + ':' + $port))
}

function Test-IsAncestor {
  param([string]$Ancestor, [string]$Descendant)
  if (-not $Ancestor -or -not $Descendant) { return $false }
  $r = Invoke-Git -Arguments @('merge-base', '--is-ancestor', $Ancestor, $Descendant) -AllowFailure
  return ($r.Code -eq 0)
}

function Get-DshWebProcesses {
  $found = @()
  foreach ($cim in @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)) {
    if (-not $cim.CommandLine) { continue }
    if ($cim.CommandLine -match 'apps[\\/]cli[\\/]src[\\/]bin\.ts' -and $cim.CommandLine -match '(\s|")web(\s|"|$)') {
      $found += [pscustomobject]@{ Id = [int]$cim.ProcessId; CommandLine = $cim.CommandLine }
    }
  }
  return $found
}

function Get-LauncherProcesses {
  $found = @()
  foreach ($cim in @(Get-CimInstance Win32_Process -Filter "Name = 'pwsh.exe'" -ErrorAction SilentlyContinue)) {
    if (-not $cim.CommandLine) { continue }
    if ($cim.CommandLine -match 'start-web\.ps1' -and $cim.CommandLine -match '\-Background') {
      $found += [pscustomobject]@{ Id = [int]$cim.ProcessId; CommandLine = $cim.CommandLine }
    }
  }
  return $found
}

# 当前进程是否在 Web GUI 进程树里：完整更新会重启 Web 并结束本会话，必须改用 -Schedule。
function Test-InsideWebTree {
  foreach ($web in @(Get-DshWebProcesses)) {
    $current = $PID
    $seen = @{}
    while ($current -ne 0 -and -not $seen.ContainsKey($current)) {
      $seen[$current] = $true
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction SilentlyContinue
      if (-not $cim) { break }
      if ([int]$cim.ParentProcessId -eq $web.Id) { return $true }
      $current = [int]$cim.ParentProcessId
    }
  }
  return $false
}

function Stop-Web {
  $processes = @(Get-DshWebProcesses)
  foreach ($process in $processes) { Write-Log ("停止 Web 进程 pid=" + $process.Id) }
  try { Stop-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null } catch { Write-Log ('Stop-ScheduledTask: ' + $_.Exception.Message) 'WARN' }
  Start-Sleep -Seconds 2
  for ($attempt = 0; $attempt -lt 15; $attempt++) {
    $launchers = @(Get-LauncherProcesses)
    $webs = @(Get-DshWebProcesses)
    if ($launchers.Count -eq 0 -and $webs.Count -eq 0) { break }
    foreach ($launcher in $launchers) { & "$env:SystemRoot\System32\taskkill.exe" /PID $launcher.Id /T /F 2>$null | Out-Null }
    foreach ($web in $webs) { & "$env:SystemRoot\System32\taskkill.exe" /PID $web.Id /T /F 2>$null | Out-Null }
    Start-Sleep -Seconds 1
  }
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if (-not $task -or $task.State -ne 'Running') { break }
    Start-Sleep -Milliseconds 500
  }
  # 回环镜像（loopback-mirror.mjs）是独立进程，web 停掉后它仍会在 127.0.0.1:<port>
  # 应答，导致下面的「端口已释放」永远等不到而误报失败。先按 pid 文件把它收掉；
  # 重启 web 时 start-web.ps1 会重新拉起镜像。
  $mirrorPidFile = Join-Path $logDir 'loopback-mirror.pid'
  if (Test-Path -LiteralPath $mirrorPidFile) {
    $mirrorPid = 0
    $mirrorText = Get-Content -LiteralPath $mirrorPidFile -Raw -ErrorAction SilentlyContinue
    if ($mirrorText -and [int]::TryParse($mirrorText.Trim(), [ref]$mirrorPid) -and $mirrorPid -gt 0) {
      $mirror = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $mirrorPid) -ErrorAction SilentlyContinue
      if ($mirror -and ("$($mirror.CommandLine)" -like '*loopback-mirror.mjs*')) {
        Write-Log ("停止回环镜像 pid=" + $mirrorPid)
        Stop-Process -Id $mirrorPid -Force -ErrorAction SilentlyContinue
      }
    }
    Remove-Item -LiteralPath $mirrorPidFile -Force -ErrorAction SilentlyContinue
  }
  $addresses = @('127.0.0.1', (Get-LanIPv4)) | Where-Object { $_ } | Select-Object -Unique
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $stillUp = $false
    foreach ($address in $addresses) { if (Test-Tcp -Address $address) { $stillUp = $true } }
    if (-not $stillUp) { return }
    Start-Sleep -Milliseconds 700
  }
  throw "停止 Web 进程 30s 后端口 $port 仍在响应"
}

function Start-Web {
  Write-Log ("启动计划任务 '$taskName'")
  Start-ScheduledTask -TaskName $taskName
}

function Wait-ForListener {
  param([string]$Address, [int]$TimeoutSeconds)
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Tcp -Address $Address) { return $true }
    Start-Sleep -Milliseconds 800
  }
  return $false
}

function Get-HttpStatus {
  param([string]$Url)
  if (-not $Url) { return '000' }
  $r = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments @('-s', '-o', 'NUL', '-w', '%{http_code}', '--noproxy', '*', '--max-time', '12', $Url) -WorkingDirectory $env:TEMP -TimeoutSeconds 25
  $code = ([string]$r.Output).Trim()
  if ($code -match '^\d{3}$') { return $code }
  return '000'
}

# 验证：base 无凭据应 401；token 链接应 303 并种 cookie；带 cookie 取首页应 200。
function Test-WebHttp {
  param([string]$TokenUrl)
  $curl = Get-CurlExe
  $probe = Get-WebProbeAddress
  $baseUrl = "http://${probe}:$port/"
  $statusBase = Get-HttpStatus $baseUrl
  $statusToken = '000'
  $statusHome = '000'
  $bodyLength = 0
  if ($TokenUrl) {
    $jar = Join-Path $env:TEMP ('dsh-auth-' + [guid]::NewGuid().ToString('N') + '.txt')
    $bodyFile = Join-Path $env:TEMP ('dsh-home-' + [guid]::NewGuid().ToString('N') + '.html')
    try {
      $r1 = Invoke-ProcessWithTimeout -Exe $curl -Arguments @('-s', '-o', 'NUL', '-w', '%{http_code}', '--noproxy', '*', '--max-time', '12', '-c', $jar, $TokenUrl) -WorkingDirectory $env:TEMP -TimeoutSeconds 25
      $statusToken = ([string]$r1.Output).Trim()
      if ($statusToken -match '^\d{3}$') { } else { $statusToken = '000' }
      $r2 = Invoke-ProcessWithTimeout -Exe $curl -Arguments @('-s', '-o', $bodyFile, '-w', '%{http_code}', '--noproxy', '*', '--max-time', '12', '-b', $jar, $baseUrl) -WorkingDirectory $env:TEMP -TimeoutSeconds 25
      $statusHome = ([string]$r2.Output).Trim()
      if ($statusHome -match '^\d{3}$') { } else { $statusHome = '000' }
      if (Test-Path -LiteralPath $bodyFile) { $bodyLength = (Get-Item -LiteralPath $bodyFile).Length }
    } finally {
      Remove-Item -LiteralPath $jar, $bodyFile -Force -ErrorAction SilentlyContinue
    }
  }
  $ok = ($statusBase -eq '401') -and ($statusToken -eq '303') -and ($statusHome -eq '200') -and ($bodyLength -gt 1000)
  return [pscustomobject]@{
    Ok = $ok
    BaseStatus = $statusBase
    TokenStatus = $statusToken
    HomeStatus = $statusHome
    BodyLength = $bodyLength
  }
}

function Publish-Url {
  param([string]$Url, [string]$Mode)  if (-not $Url) { return }
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  $body = @(
    "# DSH Web GUI link ($Mode, updated $stamp by auto-update-dsh.ps1)",
    $Url,
    '',
    "port=$port",
    "source: $guiLog",
    'The token changes on every web process start; a signed cookie keeps a browser logged in for 30 days per authority.'
  )
  Set-Content -LiteralPath $urlFile -Value $body -Encoding utf8
  Add-Content -LiteralPath $historyFile -Value ($stamp + ' ' + $Mode + ' ' + $Url) -Encoding utf8 -ErrorAction SilentlyContinue
  try { Set-Clipboard -Value $Url } catch { }
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop) {
      Set-Content -LiteralPath (Join-Path $desktop 'DSH Web GUI.url') -Value @('[InternetShortcut]', "URL=$Url", 'IconIndex=0') -Encoding ascii
    }
  } catch { }
  Write-Log ("新链接已写入 $urlFile：" + $Url)
}

function Send-WeChatText {
  param([string]$Text)
  if ($NoNotify) { Write-Log '已指定 -NoNotify，不发送微信'; return $false }
  $sender = Join-Path $bridgeDir 'send-media.mjs'
  $node = Resolve-NodeExe
  if (-not $node -or -not (Test-Path -LiteralPath $sender)) {
    Write-Log '微信通知不可用（缺少 node 或 send-media.mjs）' 'WARN'
    return $false
  }
  $r = Invoke-ProcessWithTimeout -Exe $node -Arguments @($sender, '--text', $Text) -WorkingDirectory $bridgeDir -TimeoutSeconds 90
  $out = (($r.Output + "`n" + $r.Error).Trim())
  Write-RunOutput ('wechat: ' + $out)
  if ($r.Code -eq 0) { Write-Log '微信通知已发送'; return $true }
  Write-Log ("微信通知失败（exit=$($r.Code)）：" + $out) 'WARN'
  return $false
}

function Notify {
  param([string]$Text)
  try { return (Send-WeChatText $Text) } catch { Write-Log ('微信通知异常：' + $_.Exception.Message) 'WARN'; return $false }
}

# 微信确认门：写 pending 文件 → 发微信（发送失败会重试，刷新 iLink 会话后再发）→ 轮询
# wechat-bridge 的 /approve|/deny 写下的 approval log。返回 approved / denied / timeout。
function Wait-RestartApproval {
  param([string]$Purpose, [string]$Message)
  if ($NoConfirm) {
    Write-Log '已指定 -NoConfirm，跳过微信确认'
    return 'approved'
  }
  $code = [guid]::NewGuid().ToString('N').Substring(0, 8)
  $deadline = (Get-Date).AddMinutes([Math]::Max(1, $ApprovalTimeoutMinutes))
  $expiresAt = ([DateTimeOffset]$deadline).ToUnixTimeMilliseconds()
  $pending = [ordered]@{
    code = $code
    purpose = $Purpose
    createdAt = (Get-Date).ToString('o')
    expiresAt = $expiresAt
    pid = $PID
  }
  try {
    ($pending | ConvertTo-Json) | Set-Content -LiteralPath $pendingApprovalFile -Encoding utf8
  } catch {
    Write-Log ('写确认请求失败：' + $_.Exception.Message) 'ERROR'
    return 'timeout'
  }
  $prompt = $Message + "`n`n请回复微信命令确认：/approve $code`n要取消请回复：/deny $code`n$ApprovalTimeoutMinutes 分钟内有效（截止 $($deadline.ToString('HH:mm:ss'))）。"
  Write-Log ("等待微信确认（$Purpose，code=$code）：$Message")
  $sent = Notify $prompt
  $nextResend = (Get-Date).AddSeconds(75)
  $result = 'timeout'
  try {
    while ((Get-Date) -lt $deadline) {
      if (Test-Path -LiteralPath $approvalLogFile) {
        foreach ($line in @(Get-Content -LiteralPath $approvalLogFile -Tail 50 -ErrorAction SilentlyContinue)) {
          $parts = @($line -split "`t")
          if ($parts.Count -ge 3 -and ($parts[1] -eq 'approve' -or $parts[1] -eq 'deny') -and $parts[2] -eq $code) {
            if ($parts[1] -eq 'approve') { $result = 'approved' } else { $result = 'denied' }
            break
          }
        }
      }
      if ($result -ne 'timeout') { break }
      if (-not $sent -and (Get-Date) -ge $nextResend) {
        Write-Log '微信确认请求可能没送达（iLink 会话不新鲜），重发一次'
        $sent = Notify $prompt
        $nextResend = (Get-Date).AddSeconds(75)
      }
      Start-Sleep -Seconds 3
    }
  } finally {
    Remove-Item -LiteralPath $pendingApprovalFile -Force -ErrorAction SilentlyContinue
  }
  if ($result -eq 'approved') {
    Write-Log ("已收到微信确认（$Purpose，code=$code）")
    [void](Notify ("DSH 自动更新：已收到微信确认（$code），继续执行。"))
    Start-Sleep -Seconds 2
  } elseif ($result -eq 'denied') {
    Write-Log ("已收到微信拒绝（$Purpose，code=$code）")
  } else {
    Write-Log ("等待微信确认超时（$Purpose，code=$code）") 'WARN'
  }
  return $result
}

# 重启 Web GUI 并验证；返回 { Ok, Url, Message }。
function Restart-WebAndVerify {
  param([string]$Label)
  $oldUrl = Get-LatestWebUrl
  $oldCount = @(Get-WebUrlLines).Count
  $probe = Get-WebProbeAddress
  Write-Log ("重启 Web GUI（$Label）：旧链接=$oldUrl，探测地址=$probe`:$port")
  try { Stop-Web } catch {
    Write-Log ('Stop-Web 失败：' + $_.Exception.Message) 'WARN'
  }
  $started = $false
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    Start-Web
    if (Wait-ForListener -Address $probe -TimeoutSeconds 90) { $started = $true; break }
    Write-Log ("启动尝试 $attempt/3：90s 内端口未监听") 'WARN'
  }
  if (-not $started) {
    return [pscustomobject]@{ Ok = $false; Url = $null; Message = '端口 180s 内未监听' }
  }
  $newUrl = $null
  $deadline = (Get-Date).AddSeconds(120)
  while ((Get-Date) -lt $deadline) {
    $lines = @(Get-WebUrlLines)
    if ($lines.Count -gt $oldCount) {
      $match = [regex]::Match($lines[-1], 'https?://\S+')
      if ($match.Success) {
        $candidate = Set-UrlAuthority -Url $match.Value -Address $probe
        if ($candidate -ne $oldUrl) { $newUrl = $candidate; break }
      }
    }
    Start-Sleep -Milliseconds 800
  }
  if (-not $newUrl) {
    return [pscustomobject]@{ Ok = $false; Url = $null; Message = '已监听但 120s 内没有新的 dsh web: 链接' }
  }
  $verify = Test-WebHttp -TokenUrl $newUrl
  Write-Log ("验证结果：base=$($verify.BaseStatus) token=$($verify.TokenStatus) cookieHome=$($verify.HomeStatus) body=$($verify.BodyLength) url=$newUrl")
  if (-not $verify.Ok) {
    $tail = ''
    try { $tail = (@(Get-Content -LiteralPath $guiLog -Tail 12) -join ' | ') } catch { }
    return [pscustomobject]@{ Ok = $false; Url = $newUrl; Message = ("HTTP 验证失败 base={0} token={1} cookieHome={2}；日志尾部：{3}" -f $verify.BaseStatus, $verify.TokenStatus, $verify.HomeStatus, $tail) }
  }
  Publish-Url -Url $newUrl -Mode $Label
  return [pscustomobject]@{ Ok = $true; Url = $newUrl; Message = '' }
}

# 新版本冒烟测试：用新编译产物在备用端口起一个临时实例（复用同一 profile + 调优补丁），
# 确认能监听、能发 token（303）、首页有前端（base 401），然后杀掉。这样在动线上 Web 之前
# 就能发现“新代码起不来 / profile patch 不兼容 / dist 缺失”等问题。
function Test-NewBuildSmoke {
  $overlay = Join-Path $dshHome 'profiles\web\memory-tuning.patch.yml'
  $smokePort = 0
  foreach ($candidate in 3199..3210) {
    if (-not (Test-Tcp -Address '127.0.0.1' -PortValue $candidate)) { $smokePort = $candidate; break }
  }
  if ($smokePort -eq 0) { return [pscustomobject]@{ Ok = $false; Message = '找不到空闲的冒烟测试端口（3199-3210 都被占用）' } }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $smokeLog = Join-Path $logDir "smoke-$stamp.log"
  $smokeErr = Join-Path $logDir "smoke-$stamp.err.log"
  $node = Resolve-NodeExe
  $nodeDir = Split-Path -Path $node -Parent
  $arguments = @('--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web')
  if (Test-Path -LiteralPath $overlay) { $arguments += @('--patch', $overlay) }
  $arguments += @('--', '--no-open', '--port', "$smokePort")
  $oldNodeOptions = $env:NODE_OPTIONS
  $oldPath = $env:Path
  $smokeProcess = $null
  try {
    $env:NODE_OPTIONS = '--heapsnapshot-near-heap-limit=1 --report-on-fatalerror'
    $env:Path = $nodeDir + ';' + $oldPath
    Write-Log ("冒烟测试：在 127.0.0.1:$smokePort 启动新构建（日志 $smokeLog）")
    $smokeProcess = Start-Process -FilePath $node -ArgumentList $arguments -WorkingDirectory $repo `
      -RedirectStandardOutput $smokeLog -RedirectStandardError $smokeErr -PassThru -NoNewWindow
    $smokeUrl = $null
    $deadline = (Get-Date).AddSeconds(150)
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 2
      if ($smokeProcess.HasExited) { break }
      $smokeText = ''
      try { $smokeText = Get-Content -LiteralPath $smokeLog -Raw -ErrorAction SilentlyContinue } catch { }
      if ($smokeText -match 'dsh web:\s+https?://\S+') {
        $match = [regex]::Match($smokeText, 'dsh web:\s+(https?://\S+)')
        if ($match.Success) { $smokeUrl = $match.Groups[1].Value; break }
      }
    }
    if (-not $smokeUrl) {
      $errTail = ''
      try { $errTail = (@(Get-Content -LiteralPath $smokeErr -Tail 20 -ErrorAction SilentlyContinue) -join ' | ') } catch { }
      if ($smokeProcess.HasExited) {
        return [pscustomobject]@{ Ok = $false; Message = ("冒烟实例提前退出（exit=$($smokeProcess.ExitCode)）：" + $errTail) }
      }
      return [pscustomobject]@{ Ok = $false; Message = ("150s 内没有等到 dsh web: 链接：" + $errTail) }
    }
    $baseUrl = "http://127.0.0.1:$smokePort/"
    $statusBase = Get-HttpStatus $baseUrl
    $statusToken = Get-HttpStatus $smokeUrl
    Write-Log ("冒烟测试结果：base=$statusBase token=$statusToken url=$smokeUrl")
    if ($statusToken -ne '303' -or $statusBase -ne '401') {
      return [pscustomobject]@{ Ok = $false; Message = ("HTTP 检查失败 base={0} token={1}（期望 401/303）" -f $statusBase, $statusToken) }
    }
    return [pscustomobject]@{ Ok = $true; Message = '' }
  } finally {
    if ($smokeProcess) {
      try { if (-not $smokeProcess.HasExited) { & "$env:SystemRoot\System32\taskkill.exe" /PID $smokeProcess.Id /T /F 2>$null | Out-Null } } catch { }
      try { [void]$smokeProcess.WaitForExit(10000) } catch { }
    }
    $env:NODE_OPTIONS = $oldNodeOptions
    $env:Path = $oldPath
  }
}
# 失败路径的保险：确保两个计划任务处于启用状态，并在 Web 掉线时把它拉回来。
function Ensure-TasksEnabled {
  foreach ($name in @($taskName, $bridgeTaskName)) {
    try {
      $task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
      if ($task -and $task.State -eq 'Disabled') {
        Enable-ScheduledTask -TaskName $name | Out-Null
        Write-Log ("已重新启用计划任务 '$name'")
      }
    } catch {
      Write-Log ("启用计划任务 '$name' 失败：" + $_.Exception.Message) 'WARN'
    }
  }
}

function Ensure-WebRunning {
  $probe = Get-WebProbeAddress
  if (Test-Tcp -Address $probe) { return $true }
  Write-Log '检测到 Web GUI 未在监听，尝试恢复...' 'WARN'
  Ensure-TasksEnabled
  $oldCount = @(Get-WebUrlLines).Count
  try { Start-Web } catch { Write-Log ('启动 Web GUI 任务失败：' + $_.Exception.Message) 'ERROR' }
  if (-not (Wait-ForListener -Address $probe -TimeoutSeconds 180)) {
    Write-Log '恢复 Web GUI 失败：180s 内端口未监听' 'ERROR'
    return $false
  }
  $deadline = (Get-Date).AddSeconds(120)
  while ((Get-Date) -lt $deadline) {
    $lines = @(Get-WebUrlLines)
    if ($lines.Count -gt $oldCount) {
      $url = Get-LatestWebUrl
      if ($url) {
        $url = Set-UrlAuthority -Url $url -Address $probe
        Publish-Url -Url $url -Mode 'restored'
        Write-Log ('Web GUI 已恢复：' + $url)
        return $true
      }
    }
    Start-Sleep -Milliseconds 800
  }
  Write-Log 'Web GUI 端口已恢复，但没等到新的 dsh web: 链接' 'WARN'
  return $true
}
# ---------------------------------------------------------------------------
# Node 版本要求与自动安装（官方 MSI）
# ---------------------------------------------------------------------------
function Compare-SemVer {
  param([string]$A, [string]$B)
  $pa = @($A.TrimStart('v').Split('.'))
  $pb = @($B.TrimStart('v').Split('.'))
  for ($i = 0; $i -lt 3; $i++) {
    $va = 0; $vb = 0
    if ($i -lt $pa.Count) { [void][int]::TryParse($pa[$i], [ref]$va) }
    if ($i -lt $pb.Count) { [void][int]::TryParse($pb[$i], [ref]$vb) }
    if ($va -lt $vb) { return -1 }
    if ($va -gt $vb) { return 1 }
  }
  return 0
}

function Test-NodeSatisfies {
  param([string]$Version, [string]$Range)
  if (-not $Range) { return $true }
  $clean = $Version.TrimStart('v')
  foreach ($part in ($Range -split '\|\|')) {
    $p = $part.Trim()
    if (-not $p) { continue }
    $m = [regex]::Match($p, '^(>=|<=|>|<|=|\^|~)?\s*v?(\d+)\.(\d+)\.(\d+)$')
    if (-not $m.Success) { continue }
    $op = $m.Groups[1].Value
    $base = "$($m.Groups[2].Value).$($m.Groups[3].Value).$($m.Groups[4].Value)"
    $cmp = Compare-SemVer $clean $base
    $major = [int]($clean.Split('.')[0])
    $minor = [int]($clean.Split('.')[1])
    switch ($op) {
      '>=' { if ($cmp -ge 0) { return $true } }
      '>' { if ($cmp -gt 0) { return $true } }
      '<=' { if ($cmp -le 0) { return $true } }
      '<' { if ($cmp -lt 0) { return $true } }
      '^' { if ($cmp -ge 0 -and $major -eq [int]$m.Groups[2].Value) { return $true } }
      '~' { if ($cmp -ge 0 -and $major -eq [int]$m.Groups[2].Value -and $minor -eq [int]$m.Groups[3].Value) { return $true } }
      default { if ($cmp -eq 0) { return $true } }
    }
  }
  return $false
}

function Get-MinMajorFromRange {
  param([string]$Range)
  if (-not $Range) { return 0 }
  $m = [regex]::Match($Range, '(\d+)\.\d+\.\d+')
  if ($m.Success) { return [int]$m.Groups[1].Value }
  return 0
}

# 选版本：优先与 engines 里最小 major 同主版本的最新版（例如 >=24.9.0 就选最新 24.x LTS）。
function Get-TargetNodeVersion {
  param([string]$Range)
  $url = 'https://nodejs.org/dist/index.json'
  $r = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments @('-s', '-m', '30', $url) -WorkingDirectory $env:TEMP -TimeoutSeconds 60
  if ($r.Code -ne 0 -or -not $r.Output.Trim()) {
    Write-Log '经代理获取 nodejs.org 版本列表失败，改走直连重试' 'WARN'
    $r = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments @('-s', '-m', '30', '--proxy', '', $url) -WorkingDirectory $env:TEMP -TimeoutSeconds 60
  }
  if ($r.Code -ne 0 -or -not $r.Output.Trim()) {
    Write-Log '无法获取 nodejs.org 版本列表，尝试使用本地缓存的安装包' 'WARN'
    return (Get-CachedNodeVersion -Range $Range)
  }
  $list = $null
  try { $list = $r.Output | ConvertFrom-Json } catch { Write-Log '解析 nodejs.org 版本列表失败' 'WARN'; return (Get-CachedNodeVersion -Range $Range) }
  $candidates = @($list | Where-Object { Test-NodeSatisfies -Version ($_.version.TrimStart('v')) -Range $Range })
  if ($candidates.Count -eq 0) { return $null }
  $minMajor = Get-MinMajorFromRange $Range
  if ($minMajor -gt 0) {
    $sameMajor = @($candidates | Where-Object { $_.version -like ("v$minMajor.*") })
    if ($sameMajor.Count -gt 0) { return $sameMajor[0].version }
  }
  $lts = @($candidates | Where-Object { $_.lts -ne $false })
  if ($lts.Count -gt 0) { return $lts[0].version }
  return $candidates[0].version
}

# 网络取不到版本列表时的兜底：用 %USERPROFILE%\.dsh\cache 里现成的官方 MSI。
function Get-CachedNodeVersion {
  param([string]$Range)
  $cache = Join-Path $dshHome 'cache'
  if (-not (Test-Path -LiteralPath $cache)) { return $null }
  $files = @(Get-ChildItem -LiteralPath $cache -Filter 'node-v*-x64.msi' -File -ErrorAction SilentlyContinue |
    Sort-Object -Property LastWriteTime -Descending)
  foreach ($file in $files) {
    $m = [regex]::Match($file.Name, '^node-(v\d+\.\d+\.\d+)-x64\.msi$')
    if (-not $m.Success) { continue }
    if (Test-NodeSatisfies -Version $m.Groups[1].Value -Range $Range) {
      Write-Log ('使用本地缓存的 Node 安装包：' + $file.FullName)
      return $m.Groups[1].Value
    }
  }
  Write-Log '本地缓存里也没有满足要求的 Node 安装包' 'ERROR'
  return $null
}
function Get-NodeMsi {
  param([string]$VersionTag)
  $cache = Join-Path $dshHome 'cache'
  New-Item -ItemType Directory -Force -Path $cache | Out-Null
  $msi = Join-Path $cache ("node-$VersionTag-x64.msi")
  $needDownload = $true
  if ((Test-Path -LiteralPath $msi) -and ((Get-Item -LiteralPath $msi).Length -gt 20MB)) { $needDownload = $false }
  if ($needDownload) {
    Write-Log ("下载 Node {0} 官方 MSI..." -f $VersionTag)
    $url = "https://nodejs.org/dist/$VersionTag/node-$VersionTag-x64.msi"
    $r = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments @('-s', '-L', '-m', '900', '-o', $msi, $url) -WorkingDirectory $cache -TimeoutSeconds 960
    if ($r.Code -ne 0 -or -not (Test-Path -LiteralPath $msi) -or (Get-Item -LiteralPath $msi).Length -lt 20MB) {
      Write-Log ("下载 Node MSI 失败（exit=$($r.Code)）") 'ERROR'
      return $null
    }
  }
  $shaR = Invoke-ProcessWithTimeout -Exe (Get-CurlExe) -Arguments @('-s', '-m', '40', "https://nodejs.org/dist/$VersionTag/SHASUMS256.txt") -WorkingDirectory $env:TEMP -TimeoutSeconds 80
  $expected = ''
  if ($shaR.Code -eq 0) {
    $line = @(($shaR.Output -split "`n") | Where-Object { $_ -match ([regex]::Escape("node-$VersionTag-x64.msi") + '\s*$') } | Select-Object -First 1)
    if ($line.Count -gt 0) { $expected = ($line[0] -split '\s+')[0].ToLower() }
  }
  if (-not $expected) { Write-Log '无法取得 Node MSI 的 SHA256，跳过校验继续' 'WARN' }
  else {
    $actual = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLower()
    if ($actual -ne $expected) {
      Write-Log ("Node MSI SHA256 不匹配（期望 $expected，实际 $actual）") 'ERROR'
      Remove-Item -LiteralPath $msi -Force -ErrorAction SilentlyContinue
      return $null
    }
    Write-Log 'Node MSI SHA256 校验通过'
  }
  return $msi
}

# 快照全部 node 进程，并找出属于 DSH（Web 进程树 / 桥接进程树）的 PID 集合；
# 不在集合里的才是需要“杀掉再恢复”的外部 node 进程（例如用户的 adb relay）。
function Get-NodeSnapshot {
  $snapshot = @()
  foreach ($cim in @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)) {
    if (-not $cim.CommandLine) { continue }
    $snapshot += [pscustomobject]@{
      Id = [int]$cim.ProcessId
      ParentId = [int]$cim.ParentProcessId
      CommandLine = [string]$cim.CommandLine
    }
  }
  return $snapshot
}

function Get-ExternalNodeProcesses {
  param([object[]]$Snapshot)
  $dshIds = @{}
  foreach ($proc in $Snapshot) {
    if ($proc.CommandLine -match 'apps[\\/]cli[\\/]src[\\/]bin\.ts' -and $proc.CommandLine -match '(\s|")web(\s|"|$)') { $dshIds[$proc.Id] = $true }
    if ($proc.CommandLine -match 'bridge\.mjs') { $dshIds[$proc.Id] = $true }
  }
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($proc in $Snapshot) {
      if ($dshIds.ContainsKey($proc.Id)) { continue }
      if ($proc.ParentId -and $dshIds.ContainsKey($proc.ParentId)) { $dshIds[$proc.Id] = $true; $changed = $true }
    }
  }
  $external = @()
  foreach ($proc in $Snapshot) {
    if ($dshIds.ContainsKey($proc.Id)) { continue }
    $wd = $env:USERPROFILE
    $m = [regex]::Match($proc.CommandLine, '"([^"]+\.(?:mjs|js|cjs))"')
    if (-not $m.Success) { $m = [regex]::Match($proc.CommandLine, '(\S+\.(?:mjs|js|cjs))') }
    if ($m.Success -and (Test-Path -LiteralPath $m.Groups[1].Value)) { $wd = Split-Path -Path $m.Groups[1].Value -Parent }
    $external += [pscustomobject]@{ Id = $proc.Id; CommandLine = $proc.CommandLine; WorkingDirectory = $wd }
  }
  return $external
}

function Restore-ExternalNodeProcesses {
  param([object[]]$Processes, [string]$NodePath)
  foreach ($proc in $Processes) {
    try {
      $cmd = $proc.CommandLine
      if ($cmd -match '^"([^"]+)"\s*(.*)$') { $argText = $Matches[2] }
      elseif ($cmd -match '^\S+\s+(.*)$') { $argText = $Matches[1] }
      else { $argText = '' }
      Start-Process -FilePath $NodePath -ArgumentList $argText -WorkingDirectory $proc.WorkingDirectory -WindowStyle Hidden -ErrorAction Stop | Out-Null
      Write-Log ("已恢复外部 node 进程（工作目录 $($proc.WorkingDirectory)）：$cmd")
    } catch {
      Write-Log ("恢复外部 node 进程失败：" + $_.Exception.Message) 'WARN'
    }
  }
}

function Install-NodeForRequirement {
  param([string]$Range, [string]$CurrentVersion)
  if (Test-NodeSatisfies -Version $CurrentVersion -Range $Range) { return 'ok' }
  Write-Log ("Node 版本不满足上游要求（当前 $CurrentVersion，要求 $Range）") 'WARN'
  if ($NoNodeInstall) {
    Write-Log '指定了 -NoNodeInstall，放弃本次更新' 'ERROR'
    return 'failed'
  }
  $targetVersion = Get-TargetNodeVersion -Range $Range
  if (-not $targetVersion) {
    Write-Log '找不到满足要求的 Node 版本，放弃本次更新' 'ERROR'
    return 'failed'
  }
  Write-Log ("准备安装 Node {0}（当前 {1}）" -f $targetVersion, $CurrentVersion)
  $msi = Get-NodeMsi -VersionTag $targetVersion
  if (-not $msi) { return 'failed' }

  $approval = Wait-RestartApproval -Purpose 'install-node' -Message ("DSH 自动更新：需要安装 Node $targetVersion（当前 v$CurrentVersion）并重启 Web GUI（仍是旧版本，页面会断开约 1-2 分钟）。安装后继续更新源码和编译，编译完会再次请你确认是否重启到新版本。")
  if ($approval -ne 'approved') {
    Write-Log ("Node 安装/重启未获微信确认（$approval），本次不做任何改动")
    [void](Notify ("DSH 自动更新：未获确认（$approval），已取消本次更新；系统未做任何改动，Web GUI 保持原样。"))
    return 'declined'
  }

  # 先记录外部 node 进程，再停 Web / 桥接（会连带结束本 agent 会话，属预期）。
  # 安装期间禁用 DSH-Web-GUI 计划任务，避免 5 分钟看门狗在 Node 安装过程中拉起旧 node。
  $snapshot = @(Get-NodeSnapshot)
  $externals = @(Get-ExternalNodeProcesses -Snapshot $snapshot)
  foreach ($proc in $externals) { Write-Log ("将临时停止后恢复外部 node 进程 pid=$($proc.Id)：$($proc.CommandLine)") }
  $webTaskDisabled = $false
  try { Disable-ScheduledTask -TaskName $taskName -ErrorAction Stop | Out-Null; $webTaskDisabled = $true; Write-Log '已临时禁用 DSH-Web-GUI 任务（避免看门狗在安装 Node 时拉起旧版本）' } catch { Write-Log ('禁用 DSH-Web-GUI 任务失败：' + $_.Exception.Message) 'WARN' }
  $bridgeTaskDisabled = $false
  try { Disable-ScheduledTask -TaskName $bridgeTaskName -ErrorAction Stop | Out-Null; $bridgeTaskDisabled = $true } catch { }
  try { Stop-Web } catch { Write-Log ('Stop-Web 失败：' + $_.Exception.Message) 'WARN' }
  try { Stop-ScheduledTask -TaskName $bridgeTaskName -ErrorAction SilentlyContinue | Out-Null } catch { }
  foreach ($proc in $snapshot) {
    if ($proc.CommandLine -match 'bridge\.mjs') {
      & "$env:SystemRoot\System32\taskkill.exe" /PID $proc.Id /T /F 2>$null | Out-Null
    }
  }
  # 确保 node.exe 没有被占用的最后一道保险：杀掉剩余所有 node 进程（只恢复上面记录的外部进程）。
  foreach ($cim in @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue)) {
    & "$env:SystemRoot\System32\taskkill.exe" /PID $cim.ProcessId /T /F 2>$null | Out-Null
  }
  Start-Sleep -Seconds 3

  $msiLog = Join-Path $logDir ('node-msi-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
  try {
    Write-Log ("运行 msiexec 安装 Node：$msi")
    $install = Invoke-ProcessWithTimeout -Exe 'msiexec.exe' -Arguments @('/i', $msi, '/qn', '/norestart', '/l*v', $msiLog) -WorkingDirectory $env:TEMP -TimeoutSeconds 900
    Write-RunOutput ("### msiexec`n" + $install.Output + "`n" + $install.Error)
    Write-Log ("msiexec exit=$($install.Code)")
  } finally {
    if ($webTaskDisabled) {
      try { Enable-ScheduledTask -TaskName $taskName | Out-Null; Write-Log '已重新启用 DSH-Web-GUI 任务' } catch { Write-Log ('重新启用 DSH-Web-GUI 任务失败：' + $_.Exception.Message) 'WARN' }
    }
    if ($bridgeTaskDisabled) {
      try { Enable-ScheduledTask -TaskName $bridgeTaskName | Out-Null } catch { }
    }
  }

  $installedNode = "$env:ProgramFiles\nodejs\node.exe"
  $installedVersion = ''
  try { $installedVersion = (& $installedNode --version).TrimStart('v') } catch { }
  Write-Log ("安装后 node 版本：$installedVersion")

  # 无论安装成功与否，都先恢复外部 node、桥接与 Web，避免留下半残环境。
  Restore-ExternalNodeProcesses -Processes $externals -NodePath $installedNode
  try { Start-ScheduledTask -TaskName $bridgeTaskName | Out-Null; Write-Log '已重启微信桥接计划任务' } catch { Write-Log ('重启微信桥接失败：' + $_.Exception.Message) 'WARN' }

  if (-not (Test-NodeSatisfies -Version $installedVersion -Range $Range)) {
    Write-Log 'Node 升级未生效（可能需要重启电脑），本次不继续更新' 'ERROR'
    try { Start-Web } catch { }
    [void](Notify ("DSH 自动更新：Node 安装后版本仍为 v$installedVersion（要求 $Range），可能需要重启电脑。本次更新已停止，Web GUI 已尝试恢复。"))
    return 'failed'
  }
  [void](Notify ("DSH 自动更新：Node 已升级到 v$installedVersion。继续更新源码并编译。"))
  $restart = Restart-WebAndVerify -Label 'Node 升级后'
  if (-not $restart.Ok) {
    Write-Log ('Node 升级后 Web 重启验证失败：' + $restart.Message) 'ERROR'
    [void](Notify ("DSH 自动更新：Node 升级后 Web GUI 验证失败（" + $restart.Message + "），已停止。请查看 " + $logFile))
    return 'failed'
  }
  return 'ok'
}

# ---------------------------------------------------------------------------
# 依赖安装 / 清理 / 编译
# ---------------------------------------------------------------------------
function Invoke-Pnpm {
  param([string[]]$Arguments, [int]$TimeoutSeconds, [string]$What)
  $pnpmExe = Resolve-PnpmExe
  if (-not $pnpmExe) { throw '找不到 pnpm.exe' }
  $nodeDir = Split-Path -Path (Resolve-NodeExe) -Parent
  $pnpmCmd = (Get-Command pnpm.cmd -ErrorAction SilentlyContinue).Source
  $pnpmBin = if ($pnpmCmd) { Split-Path -Path $pnpmCmd -Parent } else { '' }
  $oldPath = $env:Path
  $env:Path = (@($nodeDir, $pnpmBin, $oldPath) | Where-Object { $_ }) -join ';'
  try {
    $r = Invoke-Native -Exe $pnpmExe -Arguments $Arguments -What $What -TimeoutSeconds $TimeoutSeconds -WorkingDirectory $repo
  } finally {
    $env:Path = $oldPath
  }
  return $r
}

function Invoke-BuildPipeline {
  $install = Invoke-Pnpm -Arguments @('install', '--frozen-lockfile') -TimeoutSeconds 1500 -What 'pnpm install --frozen-lockfile'
  if ($install.Code -ne 0) {
    Write-Log 'frozen-lockfile 安装失败，改用普通 pnpm install 重试一次' 'WARN'
    $install = Invoke-Pnpm -Arguments @('install', '--no-frozen-lockfile') -TimeoutSeconds 1500 -What 'pnpm install --no-frozen-lockfile'
    if ($install.Code -ne 0) { return $false }
  }
  $clean = Invoke-Pnpm -Arguments @('run', 'clean') -TimeoutSeconds 1200 -What 'pnpm run clean'
  if ($clean.Code -ne 0) { return $false }
  $build = Invoke-Pnpm -Arguments @('run', 'build:artifacts') -TimeoutSeconds ($BuildTimeoutMinutes * 60) -What 'pnpm run build:artifacts'
  return ($build.Code -eq 0)
}

# ---------------------------------------------------------------------------
# fetch
# ---------------------------------------------------------------------------
function Invoke-GitFetch {
  $git = (Get-Command git.exe -ErrorAction SilentlyContinue).Source
  $proxyEnvNames = @('HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy')
  for ($attempt = 1; $attempt -le $FetchRetries; $attempt++) {
    $useDirect = ($attempt % 2 -eq 0)
    $savedEnv = @{}
    if ($useDirect) {
      Write-Log ("git fetch 第 $attempt/$FetchRetries 次尝试（直连，绕开代理）")
      foreach ($name in $proxyEnvNames) {
        $item = Get-Item -Path ("Env:" + $name) -ErrorAction SilentlyContinue
        if ($item) { $savedEnv[$name] = $item.Value; Remove-Item -Path ("Env:" + $name) -Force -ErrorAction SilentlyContinue }
      }
    } else {
      Write-Log ("git fetch 第 $attempt/$FetchRetries 次尝试")
    }
    try {
      $r = Invoke-ProcessWithTimeout -Exe $git -Arguments @(
        '-c', 'http.lowSpeedLimit=1000',
        '-c', 'http.lowSpeedTime=180',
        '-c', 'http.version=HTTP/1.1',
        'fetch', '--no-tags', '--no-progress', '--force', 'origin', 'master'
      ) -WorkingDirectory $repo -TimeoutSeconds 2400
    } finally {
      foreach ($name in $savedEnv.Keys) { Set-Item -Path ("Env:" + $name) -Value $savedEnv[$name] -ErrorAction SilentlyContinue }
    }
    Write-RunOutput ("### git fetch attempt $attempt`n" + $r.Output + "`n" + $r.Error)
    if ($r.Code -eq 0) {
      Write-Log 'git fetch 成功'
      return $true
    }
    Write-Log ("git fetch 失败（exit=$($r.Code)，超时=$($r.TimedOut)）：" + ($r.Error.Trim() -split "`n" | Select-Object -Last 3)) 'WARN'
    if ($attempt -lt $FetchRetries) { Start-Sleep -Seconds 10 }
  }
  return $false
}

# ---------------------------------------------------------------------------
# 一次性计划任务（agent 在 Web 进程树内时用）
# ---------------------------------------------------------------------------
# 更新源码前备份 DSH 配置（只拷 yml/json，不拷 profiles 里的 node_modules / 会话数据）。
function Backup-DshConfig {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $dir = Join-Path $dshHome ("backup\auto-update-$stamp")
  try {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $settings = Join-Path $dshHome 'settings.yaml'
    if (Test-Path -LiteralPath $settings) { Copy-Item -LiteralPath $settings -Destination (Join-Path $dir 'settings.yaml') -Force }
    $webProfile = Join-Path $dshHome 'profiles\web'
    if (Test-Path -LiteralPath $webProfile) {
      foreach ($pattern in @('*.yml', '*.yaml', '*.json')) {
        Get-ChildItem -LiteralPath $webProfile -Filter $pattern -File -ErrorAction SilentlyContinue |
          ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $dir $_.Name) -Force }
      }
    }
    Get-ChildItem -LiteralPath (Join-Path $dshHome 'backup') -Directory -Filter 'auto-update-*' -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -Skip 10 |
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log ("已备份 DSH 配置到 " + $dir)
  } catch {
    Write-Log ('备份 DSH 配置失败（继续更新）：' + $_.Exception.Message) 'WARN'
  }
}
function Register-OneShotTask {
  $vbs = Join-Path $PSScriptRoot 'run-auto-update-hidden.vbs'
  $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
  # LaunchHidden.exe (WinExe) replaces the wscript + .vbs launcher; .vbs stays as a fallback.
  $launchHidden = Join-Path (Join-Path $env:USERPROFILE '.dsh\tools\LaunchHidden\bin') 'LaunchHidden.exe'
  $pwsh7 = Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'
  $selfScript = Join-Path $PSScriptRoot 'auto-update-dsh.ps1'
  $useHidden = (Test-Path -LiteralPath $launchHidden) -and (Test-Path -LiteralPath $pwsh7) -and (Test-Path -LiteralPath $selfScript)
  if ($useHidden) {
    $actionArg = '--tag=auto-update --cwd="' + $PSScriptRoot + '" -- "' + $pwsh7 + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $selfScript + '" -Scheduled'
    $action = New-ScheduledTaskAction -Execute $launchHidden -Argument $actionArg -WorkingDirectory $PSScriptRoot
  } else {
    if (-not (Test-Path -LiteralPath $vbs)) { throw "缺少隐藏启动器：$vbs" }
    $action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //nologo "{0}" -Scheduled' -f $vbs) -WorkingDirectory $PSScriptRoot
  }
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes($AtMinutes)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::FromHours(4))
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName $oneShotTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'One-shot: run auto-update-dsh.ps1 outside the Web GUI process tree. Log: .dsh\logs\auto-update.log' -Force | Out-Null
  Write-Log ("已注册一次性任务 '{0}'：{1} 触发完整更新（日志 {2}）" -f $oneShotTask, $trigger.StartBoundary, $logFile)
  Write-Output ("registered one-shot task '{0}', starts at {1}" -f $oneShotTask, $trigger.StartBoundary)
}

# ---------------------------------------------------------------------------
# -Check / -Status
# ---------------------------------------------------------------------------
function Show-Check {
  $head = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
  $headShort = (Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')).Text
  $upstream = (Invoke-Git -Arguments @('rev-parse', 'origin/master')).Text
  $upstreamShort = (Invoke-Git -Arguments @('rev-parse', '--short', 'origin/master')).Text
  $remote = Get-RemoteMasterSha
  $nodeVersion = (& $nodeExe --version).TrimStart('v')
  $range = $null
  try { $range = ((Invoke-Git -Arguments @('show', 'origin/master:package.json')).Text | ConvertFrom-Json).engines.node } catch { }
  $behind = 0
  try { $behind = [int]((Invoke-Git -Arguments @('rev-list', '--count', "HEAD..origin/master")).Text) } catch { }
  Write-Log ("检查：HEAD=$headShort origin/master=$upstreamShort 远端=$($remote) 落后提交数=$behind Node=$nodeVersion 要求=$range")
  if ($range -and -not (Test-NodeSatisfies -Version $nodeVersion -Range $range)) {
    $targetNode = Get-TargetNodeVersion -Range $range
    if ($targetNode) { Write-Log ("Node v$nodeVersion 不满足要求；完整运行时会自动安装 Node $targetNode") 'WARN' }
    else { Write-Log 'Node 版本不满足要求，且暂时查不到可安装的目标版本' 'WARN' }
  }
  if (-not $remote) { Write-Log '无法访问 api.github.com，无法确认远端最新提交' 'WARN' }
  elseif ($remote -ne $upstream) { Write-Log '本地 origin/master 落后于远端（运行完整脚本会先 fetch）' }
  elseif ($upstream -eq $head) { Write-Log '已是最新版本' }
  else { Write-Log '有可用更新' }
}

function Show-Status {
  $head = ''
  try { $head = (Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')).Text } catch { }
  $nodeVersion = ''
  try { $nodeVersion = (& $nodeExe --version).TrimStart('v') } catch { }
  $probe = Get-WebProbeAddress
  Write-Log ("状态：HEAD=$head Node=$nodeVersion 监听={0}:{1}->{2}" -f $probe, $port, (Test-Tcp -Address $probe))
  $task = Get-ScheduledTask -TaskName 'DSH-Auto-Update' -ErrorAction SilentlyContinue
  if ($task) {
    $info = Get-ScheduledTaskInfo -TaskName 'DSH-Auto-Update'
    Write-Log ("自动更新任务：{0} 上次={1} 结果={2} 下次={3}" -f $task.State, $info.LastRunTime, $info.LastTaskResult, $info.NextRunTime)
  } else {
    Write-Log '自动更新任务 DSH-Auto-Update 尚未注册'
  }
  if (Test-Path -LiteralPath $stateFile) { Write-Log ('状态文件：' + (Get-Content -LiteralPath $stateFile -Raw).Trim()) }
  if (Test-Path -LiteralPath $logFile) { Get-Content -LiteralPath $logFile -Tail 8 | ForEach-Object { Write-Output $_ } }
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
$mutex = $null
$haveLock = $false
try {
  $mutex = New-Object System.Threading.Mutex($false, 'Global\DSH-Auto-Update')
  $haveLock = $mutex.WaitOne(0)
} catch {
  $haveLock = $true
}
if (-not $haveLock) {
  Write-Log '另一个自动更新进程正在运行，本次退出'
  exit 0
}

try {
  if ($Schedule) {
    Register-OneShotTask
    exit 0
  }
  if (-not (Test-Path -LiteralPath (Join-Path $repo 'package.json'))) { throw "找不到仓库：$repo" }
  $nodeExe = Resolve-NodeExe
  if (-not $nodeExe) { throw '找不到 node.exe' }
  $proxyUrl = Get-ProxyUrl
  if ($proxyUrl) { Set-ProxyEnv -Url $proxyUrl; Write-Log ("使用代理：" + $proxyUrl) }

  if ($Status) { Show-Status; exit 0 }

  $state = Read-State
  $startTime = Get-Date
  $branch = (Invoke-Git -Arguments @('rev-parse', '--abbrev-ref', 'HEAD')).Text
  if ($branch -ne 'master') { throw "当前分支是 '$branch'，自动更新只跟踪 master" }
  $nodeVersion = (& $nodeExe --version).TrimStart('v')
  Write-Log ("========== 开始（Node $nodeVersion）==========")
  Write-Log ("仓库：$repo  代理：$(if ($proxyUrl) { $proxyUrl } else { '无' })")

  if ($Check) { Show-Check; exit 0 }

  if ($SmokeTest) {
    $smoke = Test-NewBuildSmoke
    if ($smoke.Ok) { Write-Log '冒烟测试自检：通过'; exit 0 }
    Write-Log ('冒烟测试自检：失败 - ' + $smoke.Message) 'ERROR'
    exit 1
  }

  if ($TestApproval) {
    $result = Wait-RestartApproval -Purpose 'test' -Message 'DSH 自动更新：微信确认通道自检（不会重启任何东西）。'
    Write-Log ("微信确认通道自检结果：" + $result)
    if ($result -eq 'approved') { exit 0 }
    exit 1
  }

  if (Test-InsideWebTree) {
    Write-Log '当前进程在 Web GUI 进程树内：完整更新会重启 Web 并结束本会话。' 'ERROR'
    Write-Log '请在 Web GUI 之外的终端运行，或在 Web 内的 agent 里使用：auto-update-dsh.ps1 -Schedule -AtMinutes 2' 'ERROR'
    exit 2
  }

  # 1) 用 api.github.com 判断远端是否有新提交（失败时退回直接 fetch）。
  $head = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
  $remote = Get-RemoteMasterSha
  $upstream = (Invoke-Git -Arguments @('rev-parse', 'origin/master')).Text
  $upstreamShort = (Invoke-Git -Arguments @('rev-parse', '--short', 'origin/master')).Text
  $needFetch = $true
  if ($remote -and $remote -eq $upstream) {
    $needFetch = $false
    Write-Log ("本地 origin/master 已是远端最新 " + $upstreamShort)
  } elseif ($remote) {
    Write-Log ("远端有新提交：" + $upstreamShort + " -> " + $remote.Substring(0, 12))
  } else {
    Write-Log '无法确认远端最新提交，直接尝试 fetch' 'WARN'
  }
  if ($needFetch) {
    $stage = '拉取上游代码'
    if (-not (Invoke-GitFetch)) {
      throw "git fetch 连续 $FetchRetries 次失败（网络/代理问题）。旧版本仍在运行，未做任何破坏性改动。"
    }
  }

  $target = (Invoke-Git -Arguments @('rev-parse', 'origin/master')).Text
  $targetShort = (Invoke-Git -Arguments @('rev-parse', '--short', 'origin/master')).Text
  $head = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
  $headShort = (Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')).Text
  $containsTarget = Test-IsAncestor -Ancestor $target -Descendant $head
  $needSourceUpdate = -not $containsTarget
  $needBuild = $needSourceUpdate -or ($state.lastBuildHead -ne $head) -or $Force
  $pendingRestartFlag = ($state.pendingRestart -eq $true)
  $incoming = 0
  try { $incoming = [int]((Invoke-Git -Arguments @('rev-list', '--count', "HEAD..$target")).Text) } catch { }

  if (-not $needBuild -and -not $pendingRestartFlag) {
    Write-Log ("已是最新（$headShort）且编译记录一致，无需更新")
    $state.lastCheckAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    Save-State $state
    exit 0
  }

  if (-not $needBuild) {
    # 上次已经编译并通过冒烟测试，只是没等到微信确认；这次跳过下载/编译，直接再问一次。
    Write-Log ("新版本已在 $headShort 编译完成但尚未重启（上次未确认），跳过更新与编译")
    $targetShort = $headShort
    $incoming = 0
  } else {
    # 2) 读目标版本的 Node 要求并必要时升级（先于源码变更，失败时不影响现有运行环境）。
    $stage = '检查/安装 Node'
    $nodeRange = $null
    try {
      $targetPkg = (Invoke-Git -Arguments @('show', "${target}:package.json")).Text | ConvertFrom-Json
      $nodeRange = $targetPkg.engines.node
    } catch {
      Write-Log ('读取目标 package.json 失败，跳过 Node 版本检查：' + $_.Exception.Message) 'WARN'
    }
    if ($nodeRange) {
      $nodeVersion = (& $nodeExe --version).TrimStart('v')
      if (-not (Test-NodeSatisfies -Version $nodeVersion -Range $nodeRange)) {
        $nodeResult = Install-NodeForRequirement -Range $nodeRange -CurrentVersion $nodeVersion
        if (@($nodeResult) -contains 'declined') {
          Write-Log 'Node 安装/重启未获微信确认，本次结束（未做任何改动）'
          exit 0
        }
        if (@($nodeResult) -notcontains 'ok') {
          throw "Node 不满足要求（需要 $nodeRange），自动安装失败，已停止更新"
        }
        $nodeVersion = (& $nodeExe --version).TrimStart('v')
      } else {
        Write-Log ("Node v$nodeVersion 满足 $nodeRange")
      }
    }

    if ($needSourceUpdate) {
      # 3) 工作区检查：只允许 package.json / pnpm-lock.yaml 这类本机 pnpm 迁移残留；其它未提交改动一律不动。
      $stage = '检查工作区'
      $dirtyLines = @((Invoke-Git -Arguments @('status', '--porcelain', '--untracked-files=no')).Text -split "`n" | Where-Object { $_.Trim() })
      $allowed = @('package.json', 'pnpm-lock.yaml')
      $badDirty = @()
      foreach ($line in $dirtyLines) {
        # 注意：Invoke-Git 的 Text 会 Trim 掉首行前导空格，不能盲信 3 字符状态前缀。
        $p = $line.Trim()
        $p = $p -replace '^[ MADRCU?!]{1,2}\s+', ''
        if ($p -match ' -> ') { $p = ($p -split ' -> ')[-1] }
        $p = $p.Trim('"')
        if ($allowed -notcontains $p) { $badDirty += $line.Trim() }
      }
      if ($badDirty.Count -gt 0) {
        throw ("工作区有未提交改动，自动更新已跳过（请先提交或还原）：`n" + ($badDirty -join "`n"))
      }
      # 4) 本地提交：只允许已知的 inspector 修复（旧 sha 记录在状态里，新的是脚本自己提交的）。
      $stage = '检查本地提交'
      $localShas = @((Invoke-Git -Arguments @('rev-list', "$target..HEAD")).Text -split "`n" | Where-Object { $_.Trim() })
      $unknown = @()
      foreach ($sha in $localShas) {
        if ($state.managedCommits -contains $sha) { continue }
        $subject = (Invoke-Git -Arguments @('log', '-1', '--format=%s', $sha)).Text
        if ($subject -like 'local:*auto-update*') { continue }
        $unknown += ("{0} {1}" -f $sha.Substring(0, 7), $subject)
      }
      if ($unknown.Count -gt 0) {
        throw ("本地有自动更新无法安全处理的提交（请先手动 rebase 到 origin/master）：`n" + ($unknown -join "`n"))
      }
      # 5) 备份 + 暂存本机 pnpm 迁移产生的脏文件。
      $stage = '备份并更新源码'
      Backup-DshConfig
      $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
      try {
        Invoke-Git -Arguments @('update-ref', "refs/dsh-auto-update/backup-$stamp", $head) | Out-Null
        Write-Log ("已备份旧 HEAD 到 refs/dsh-auto-update/backup-$stamp（$headShort）")
      } catch { Write-Log ('备份旧 HEAD 失败：' + $_.Exception.Message) 'WARN' }
      if ($dirtyLines.Count -gt 0) {
        $stash = Invoke-Git -Arguments @('stash', 'push', '-m', "auto-update backup $stamp", '--', 'package.json', 'pnpm-lock.yaml') -AllowFailure
        Write-Log ("已暂存本机 package.json/pnpm-lock.yaml 改动（stash）：" + $stash.Code)
      }
      # 6) 快进/重置到上游，并重放本机补丁。
      # 0001 是可选的 inspector Windows 保留端口修复；0002 保存本机必需的 CUA 无人值守批准和子智能体批量选择，缺失或冲突时绝不静默丢弃。
      Write-Log ("更新源码：$headShort -> $targetShort（$incoming 个新提交）")
      Invoke-Git -Arguments @('reset', '--hard', $target) | Out-Null
      $patchApplied = $false
      $customizationsApplied = $false
      if (Test-Path -LiteralPath $managedPatch) {
        $applyCheck = Invoke-Git -Arguments @('apply', '--check', $managedPatch) -AllowFailure
        if ($applyCheck.Code -eq 0) {
          Invoke-Git -Arguments @('apply', $managedPatch) | Out-Null
          $patchApplied = $true
        } else {
          $apply3 = Invoke-Git -Arguments @('apply', '--3way', $managedPatch) -AllowFailure
          $unmerged = @((Invoke-Git -Arguments @('diff', '--name-only', '--diff-filter=U') -AllowFailure).Text -split "`n" | Where-Object { $_.Trim() })
          if ($apply3.Code -eq 0 -and $unmerged.Count -eq 0) {
            $patchApplied = $true
            Write-Log '本机 inspector 补丁已用三方合并应用到新上游'
          } else {
            Invoke-Git -Arguments @('reset', '--hard', $target) | Out-Null
            Write-Log ('本机 inspector 补丁无法应用到新上游，已跳过（可能上游已修复）：' + $applyCheck.Text) 'WARN'
          }
        }
      }
      if (-not (Test-Path -LiteralPath $customizationsPatch)) {
        Invoke-Git -Arguments @('reset', '--hard', $head) | Out-Null
        throw "缺少本机定制补丁：$customizationsPatch；已恢复旧版本源码，未编译。"
      }
      $customCheck = Invoke-Git -Arguments @('apply', '--check', $customizationsPatch) -AllowFailure
      if ($customCheck.Code -eq 0) {
        Invoke-Git -Arguments @('apply', $customizationsPatch) | Out-Null
        $customizationsApplied = $true
      } else {
        Write-Log '本机定制补丁的上下文与上游不同，尝试三方合并'
        $apply3 = Invoke-Git -Arguments @('apply', '--3way', $customizationsPatch) -AllowFailure
        $unmerged = @((Invoke-Git -Arguments @('diff', '--name-only', '--diff-filter=U') -AllowFailure).Text -split "`n" | Where-Object { $_.Trim() })
        if ($apply3.Code -eq 0 -and $unmerged.Count -eq 0) {
          $customizationsApplied = $true
          Write-Log '本机定制补丁已用三方合并应用到新上游'
        } else {
          Invoke-Git -Arguments @('reset', '--hard', $head) | Out-Null
          throw ("本机定制补丁无法干净应用到 $targetShort，已恢复旧版本源码且未编译。冲突文件：$($unmerged -join '、')。请更新 $customizationsPatch 后重试。详情：" + $apply3.Text)
        }
      }
      if ($patchApplied -or $customizationsApplied) {
        try {
          Invoke-Git -Arguments @('add', '-u') | Out-Null
          Invoke-Git -Arguments @('commit', '--no-verify', '-m', $localCommitSubject) | Out-Null
          $newHead = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
          $known = @(@($state.managedCommits) + @($newHead) + @($head) | Where-Object { $_ } | Select-Object -Unique)
          $state.managedCommits = $known
          Write-Log ("本机定制补丁已重放为本地提交 " + $newHead.Substring(0, 7))
        } catch {
          Write-Log ('提交重放的定制补丁失败（继续更新）：' + $_.Exception.Message) 'WARN'
        }
      }
      $state.lastRemoteSha = $target
      $state.lastSourceHead = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
      Save-State $state
    } else {
      Write-Log "源码已包含 $targetShort，按需要重新编译（上次编译未完成或 -Force）"
    }

    if ($NoBuild) {
      $state.lastSourceHead = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
      $state.pendingRestart = $false
      Save-State $state
      Write-Log '指定了 -NoBuild，跳过编译与重启'
      Notify ("DSH 自动更新：源码已更新到 " + $targetShort + "，按 -NoBuild 跳过编译。")
      exit 0
    }

    # 7) 依赖 + 清理 + 编译。
    $stage = '安装依赖/清理/编译'
    $restartNotice = if ($NoConfirm) { '编译和冒烟测试通过后会自动重启 Web GUI' } else { '编译完成后会在微信里请你确认是否重启' }
    Notify ("DSH 自动更新：开始更新到 $targetShort（$incoming 个新提交），编译通常需要 10~40 分钟；$restartNotice。")
    if (-not (Invoke-BuildPipeline)) {
      throw "依赖安装或编译失败（详见 $logFile 和 $runLog）。Web GUI 未重启，旧进程仍在运行。"
    }
    $headAfter = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text

    # 7.5) 冒烟测试：先不动线上 Web，用备用端口验证新构建能起、profile patch 兼容、dist 正常。
    $stage = '新版本冒烟测试'
    $smoke = Test-NewBuildSmoke
    if (-not $smoke.Ok) { throw ("新版本冒烟测试失败：" + $smoke.Message) }
    Write-Log '新版本冒烟启动测试通过'

    $state.lastBuildHead = $headAfter
    $state.lastBuildAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    $state.pendingRestart = $true
    Save-State $state
    Write-Log ("编译完成：HEAD=" + $headAfter.Substring(0, 7))
  }

  if ($NoRestart) {
    Write-Log '指定了 -NoRestart，跳过重启确认与重启'
    Notify ("DSH 自动更新：已编译完成（$targetShort），按 -NoRestart 未重启 Web GUI。下次运行会先询问是否重启。")
    exit 0
  }

  # 8) 重启前必须得到微信确认（装 Node / 切新版本这两次重启都有各自的确认）。
  $stage = '等待重启确认'
  $approvalMessage = if ($needBuild) {
    ("DSH 自动更新：新版本 $targetShort 已完成更新、编译和冒烟测试。现在可以重启 Web GUI 到新版本吗？（重启约 30 秒，页面会短暂断开，刷新即可继续。）")
  } else {
    ("DSH 自动更新：新版本 $targetShort 之前已编译完成（上次未确认重启）。现在可以重启 Web GUI 到新版本吗？（重启约 30 秒，页面会短暂断开，刷新即可继续。）")
  }
  $approval = Wait-RestartApproval -Purpose 'restart-new-version' -Message $approvalMessage
  if ($approval -ne 'approved') {
    $state.pendingRestart = $true
    Save-State $state
    Write-Log ("未获得重启确认（$approval），保持旧版本运行")
    Notify ("DSH 自动更新：未获得重启确认（$approval），Web GUI 保持当前版本继续运行；新版本已编译好，下次运行自动更新会再次询问。")
    exit 0
  }

  # 9) 重启 + 验证；失败自动回滚。
  $stage = '重启 Web GUI 并验证'
  if ($NoConfirm) {
    Write-Log '无人值守模式：跳过确认，准备重启 Web GUI'
    Notify ("DSH 自动更新：正在重启 Web GUI 到新版本（约 30 秒），页面断开后刷新即可。")
  } else {
    Write-Log '已获得微信确认，准备重启 Web GUI'
    Notify ("DSH 自动更新：已确认，正在重启 Web GUI（约 30 秒），页面断开后刷新即可。")
  }
  $restart = Restart-WebAndVerify -Label '更新后'
  $elapsed = [int]((Get-Date) - $startTime).TotalMinutes
  if ($restart.Ok) {
    $state.lastSuccessAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    $state.lastResult = 'success'
    $state.lastError = $null
    $state.pendingRestart = $false
    Save-State $state
    Write-Log ("更新成功：$headShort -> " + (Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')).Text + "，耗时约 $elapsed 分钟")
    Notify ("✅ DSH 自动更新完成`n$headShort → " + (Invoke-Git -Arguments @('rev-parse', '--short', 'HEAD')).Text + "（$incoming 个新提交）`nNode v$nodeVersion，编译完成，Web GUI 已重启并验证可用`n耗时约 $elapsed 分钟`n链接：" + $restart.Url)
    exit 0
  }

  Write-Log ('重启验证失败：' + $restart.Message) 'ERROR'
  Notify ("DSH 自动更新：新版启动验证失败（" + $restart.Message + "）。开始自动回滚到旧版本，请稍候。")
  if ($NoRollback) { throw ("新版启动验证失败，且指定了 -NoRollback：" + $restart.Message) }
  $stage = '回滚旧版本'
  try {
    Invoke-Git -Arguments @('reset', '--hard', $head) | Out-Null
    if (-not (Invoke-BuildPipeline)) { throw '回滚时编译失败' }
    $rollback = Restart-WebAndVerify -Label '回滚后'
    if ($rollback.Ok) {
      $state.lastResult = 'rolled-back'
      $state.lastError = $restart.Message
      $state.lastRemoteSha = $null
      $state.lastBuildHead = (Invoke-Git -Arguments @('rev-parse', 'HEAD')).Text
      $state.pendingRestart = $false
      Save-State $state
      Write-Log '已回滚并验证旧版本可用'
      Notify ("⚠️ DSH 新版启动验证失败，已自动回滚到旧版本（$headShort），Web GUI 可用。详情：" + $logFile)
      exit 1
    }
    throw ("回滚后 Web GUI 仍不可用：" + $rollback.Message)
  } catch {
    Write-Log ('回滚失败：' + $_.Exception.Message) 'ERROR'
    try { Ensure-TasksEnabled } catch { }
    try { [void](Ensure-WebRunning) } catch { }
    $state.lastResult = 'failed'
    $state.lastError = ($restart.Message + ' / rollback: ' + $_.Exception.Message)
    $state.pendingRestart = $true
    Save-State $state
    Notify ("❌ DSH 自动更新失败且回滚也失败：" + $_.Exception.Message + "`n请手动运行 install-web-task.ps1 或 start-web.ps1，日志：" + $logFile)
    exit 1
  }
} catch {
  $message = $_.Exception.Message
  Write-Log ("失败（$stage）：$message") 'ERROR'
  Write-Log ("失败位置：" + ($_.ScriptStackTrace -replace "`r?`n", ' < ')) 'ERROR'
  # 失败兜底：恢复被临时禁用的任务、把 Web GUI 拉回来，再发通知。
  try { Ensure-TasksEnabled } catch { }
  try { [void](Ensure-WebRunning) } catch { Write-Log ('恢复 Web GUI 异常：' + $_.Exception.Message) 'WARN' }
  try { Start-ScheduledTask -TaskName $bridgeTaskName -ErrorAction SilentlyContinue | Out-Null } catch { }
  try {
    $state = Read-State
    $state.lastResult = 'failure'
    $state.lastError = ("${stage}: $message")
    $state.lastAttemptAt = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
    Save-State $state
  } catch { }
  Notify ("❌ DSH 自动更新失败（$stage）：`n$message`n日志：" + $logFile)
  exit 1
} finally {
  if ($mutex) {
    try { $mutex.ReleaseMutex() } catch { }
    $mutex.Dispose()
  }
}










