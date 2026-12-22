<#
  把 DeepSeek Harness Web GUI 在本机回环与局域网监听之间切换（重启 DSH-Web-GUI 计划任务）。

  用法（要在 Web GUI 进程树之外的终端里跑；否则会把自己所在的回合一起杀掉）：
    pwsh -File C:\Users\zjc20\.dsh\tools\switch-web-lan.ps1                 # 切到局域网，立刻执行
    pwsh -File C:\Users\zjc20\.dsh\tools\switch-web-lan.ps1 -Off          # 切回 127.0.0.1
    pwsh -File C:\Users\zjc20\.dsh\tools\switch-web-lan.ps1 -Status       # 看当前模式 / 监听地址 / 最新链接
    pwsh -File C:\Users\zjc20\.dsh\tools\switch-web-lan.ps1 -Schedule -AtMinutes 2 -DelaySeconds 60
                                                                          # 只注册一次性计划任务，稍后由任务
                                                                          # 在进程树之外执行切换（agent 自己用）

  局域网模式由本目录的空文件 web-lan.flag 持久化：start-web.ps1 每次启动都读它，
  所以 5 分钟看门狗和下次登录都会继续绑定“当时”的本机 LAN IPv4（每次启动重新解析，DHCP 换租约也能跟上）。
  注意 Web 的 --host 只接受一个具体地址：局域网模式下回环不再监听，本机也要用 http://<lan-ip>:3080/。

  切换会停掉正在跑的 web 进程：在途的 agent 回合会被中断，旧地址上的浏览器页面必须用新链接重开
  （token 每次进程启动都换）。成功后脚本会把新链接写到 <dsh-home>\logs\web-gui-url.txt、
  放到剪贴板，并（除非 -NoNotify）通过微信桥接推一条文字。
  失败兜底：局域网监听 180s 没起来就删掉 flag、按回环模式重启，并把回环链接报出来。
#>
param(
  [int]$Port = 3080,
  [switch]$Off,
  [switch]$Status,
  [int]$DelaySeconds = 0,
  [switch]$NoNotify,
  [switch]$NoRollback,
  [switch]$Schedule,
  [int]$AtMinutes = 2,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$flagFile = Join-Path $root 'web-lan.flag'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$logDir = Join-Path $dshHome 'logs'
$guiLog = Join-Path $logDir 'web-gui.log'
$switchLog = Join-Path $logDir 'web-lan.log'
$urlFile = Join-Path $logDir 'web-gui-url.txt'
$repo = 'C:\Users\zjc20\deepseek-harness'
$TaskName = 'DSH-Web-GUI'
$OneShotTask = 'DSH-Web-GUI-LAN-Switch'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Log([string]$Message) {
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $Message
  Add-Content -LiteralPath $switchLog -Value $line -Encoding utf8 -ErrorAction SilentlyContinue
  Write-Output $line
}

# 本机当前局域网 IPv4：默认路由所在网卡优先（只认 Up 网卡与 Preferred 地址，避开断线网卡上的残留地址）。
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

function Resolve-NodeExe {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    foreach ($candidate in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
      if (Test-Path -LiteralPath $candidate) { $node = $candidate; break }
    }
  }
  return $node
}

# 到 host:port 的真实 TCP 连接；本机的 TCP 连接表在这台机器上看不到监听行（PID 显示 0/查不到），
# 所以一切“在不在听”都靠实际连接判断。
function Test-Tcp([string]$Address, [int]$Port, [int]$TimeoutMs = 900) {
  if (-not $Address -or $Port -le 0) { return $false }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $task = $client.ConnectAsync($Address, $Port)
    if (-not $task.Wait($TimeoutMs)) { return $false }
    if ($task.IsFaulted) { return $false }
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

# 跑本仓库 web 应用的 node 进程（命令行长这样：node.exe ... apps/cli/src/bin.ts web ...）。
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

# start-web.ps1 在 LAN 模式会起一个回环镜像（dsh-bridge 的反向代理要求上游在 127.0.0.1）。
# 它不是 web 进程，但会占着 127.0.0.1:<port>，让 Stop-Web 的「端口空出来」判断永远失败；
# 切换前按 pid 文件把它收掉（正常退出时 start-web.ps1 会自己停；这里是崩溃/手工结束后的兜底）。
function Stop-LoopbackMirror {
  $mirrorPidFile = Join-Path $logDir 'loopback-mirror.pid'
  if (-not (Test-Path -LiteralPath $mirrorPidFile)) { return }
  $mirrorPid = 0
  $text = Get-Content -LiteralPath $mirrorPidFile -Raw -ErrorAction SilentlyContinue
  if ($text -and [int]::TryParse($text.Trim(), [ref]$mirrorPid) -and $mirrorPid -gt 0) {
    $cim = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $mirrorPid) -ErrorAction SilentlyContinue
    if ($cim -and ("$($cim.CommandLine)" -like '*loopback-mirror.mjs*')) {
      & "$env:SystemRoot\System32\taskkill.exe" /PID $mirrorPid /F 2>$null | Out-Null
      Write-Log ("stopped loopback mirror pid=" + $mirrorPid)
    }
  }
  Remove-Item -LiteralPath $mirrorPidFile -Force -ErrorAction SilentlyContinue
}

function Stop-Web {
  Stop-LoopbackMirror
  $processes = @(Get-DshWebProcesses)
  foreach ($process in $processes) { Write-Log ("stopping web pid=" + $process.Id) }
  try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction Stop | Out-Null } catch { Write-Log ('Stop-ScheduledTask: ' + $_.Exception.Message) }
  Start-Sleep -Seconds 2
  # 任务停了不代表子进程都退：先杀启动器（连带它的 node 子树），再补刀残留 node。
  for ($attempt = 0; $attempt -lt 15; $attempt++) {
    $launchers = @(Get-LauncherProcesses)
    $webs = @(Get-DshWebProcesses)
    if ($launchers.Count -eq 0 -and $webs.Count -eq 0) { break }
    foreach ($launcher in $launchers) { & "$env:SystemRoot\System32\taskkill.exe" /PID $launcher.Id /T /F 2>$null | Out-Null }
    foreach ($web in $webs) { & "$env:SystemRoot\System32\taskkill.exe" /PID $web.Id /T /F 2>$null | Out-Null }
    Start-Sleep -Seconds 1
  }
  # 等计划任务回到可再启动的状态（IgnoreNew 下 Running 状态会让 Start 被忽略）。
  $deadline = (Get-Date).AddSeconds(20)
  while ((Get-Date) -lt $deadline) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task -or $task.State -ne 'Running') { break }
    Start-Sleep -Milliseconds 500
  }
  # 等端口真正空出来（两个候选地址都连不上）。
  $addresses = @('127.0.0.1', (Get-LanIPv4)) | Where-Object { $_ } | Select-Object -Unique
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $stillUp = $false
    foreach ($address in $addresses) { if (Test-Tcp $address $Port) { $stillUp = $true } }
    if (-not $stillUp) { return }
    Start-Sleep -Milliseconds 700
  }
  throw "port $Port is still answering 30s after stopping the web process"
}

function Start-Web {
  Write-Log "starting scheduled task '$TaskName'"
  Start-ScheduledTask -TaskName $TaskName
}

function Wait-ForListener([string]$Address, [int]$TimeoutSeconds) {
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Tcp $Address $Port) { return $true }
    Start-Sleep -Milliseconds 800
  }
  return $false
}

# web-gui.log 里最新一行 `dsh web: <url>`，即本次进程带 token 的启动链接。
function Get-LatestWebUrl {
  $lines = @(Get-Content -LiteralPath $guiLog -ErrorAction SilentlyContinue |
    Where-Object { $_ -match 'dsh web:\s+https?://\S+' })
  if ($lines.Count -eq 0) { return $null }
  $match = [regex]::Match($lines[-1], 'https?://\S+')
  if ($match.Success) { return $match.Value }
  return $null
}

# 只留协议+主机:端口，其余原样（token 在查询串里）。
function Set-UrlAuthority([string]$Url, [string]$Address, [int]$PortValue) {
  if (-not $Url) { return $null }
  if ($Url -match [regex]::Escape(('{0}:{1}' -f $Address, $PortValue))) { return $Url }
  return ($Url -replace '^(https?://)[^/]+', ('${1}' + $Address + ':' + $PortValue))
}

function Get-HttpStatus([string]$Url) {
  if (-not $Url) { return $null }
  $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
  if (-not (Test-Path -LiteralPath $curl)) { return $null }
  try {
    $status = (& $curl -s -o NUL -w '%{http_code}' --noproxy '*' --max-time 10 $Url 2>$null)
    $parsed = 0
    if ([int]::TryParse(([string]$status).Trim(), [ref]$parsed)) { return $parsed }
  } catch { }
  return $null
}

function Send-WeChatText([string]$Text) {
  if ($NoNotify) { Write-Log 'notification skipped (-NoNotify)'; return }
  $sender = Join-Path $repo 'wechat-bridge\send-media.mjs'
  $node = Resolve-NodeExe
  if (-not (Test-Path -LiteralPath $sender) -or -not $node) { Write-Log 'wechat notify unavailable (no sender or node)'; return }
  try {
    $output = & $node $sender --text $Text 2>&1
    Write-Log ('wechat: ' + (($output | Out-String).Trim()))
  } catch {
    Write-Log ('wechat notify failed: ' + $_.Exception.Message)
  }
}

function Publish-Url([string]$Url, [string]$Mode) {
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  if (-not $Url) {
    Write-Log "WARNING: no tokenized URL was found in $guiLog; the GUI may still be starting"
    return
  }
  $body = @(
    "# DSH Web GUI link ($Mode), updated $stamp",
    $Url,
    '',
    "port=$Port",
    "source: $guiLog",
    'The token changes on every web process start; cookies last 30 days per authority.',
    'If this link is lost: pwsh -File "' + (Join-Path $root 'switch-web-lan.ps1') + '" -Status'
  )
  Set-Content -LiteralPath $urlFile -Value $body -Encoding utf8
  Write-Log "URL -> $urlFile : $Url"
  try { Set-Clipboard -Value $Url; Write-Log 'URL copied to clipboard' } catch { Write-Log ('clipboard unavailable: ' + $_.Exception.Message) }
  # 桌面快捷方式，方便在换链接后一键重开（普通的 .url 文本文件，改起来无副作用）。
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    if ($desktop) {
      $shortcut = Join-Path $desktop 'DSH Web GUI.url'
      Set-Content -LiteralPath $shortcut -Value @('[InternetShortcut]', "URL=$Url", "IconIndex=0") -Encoding ascii
      Write-Log "URL -> $shortcut"
    }
  } catch {
    Write-Log ('desktop shortcut unavailable: ' + $_.Exception.Message)
  }
}

function Disable-OneShot {
  try {
    $task = Get-ScheduledTask -TaskName $OneShotTask -ErrorAction SilentlyContinue
    if ($task) {
      Disable-ScheduledTask -TaskName $OneShotTask -ErrorAction Stop | Out-Null
      Write-Log "disabled one-shot task '$OneShotTask'"
    }
  } catch {
    Write-Log ("could not disable '$OneShotTask': " + $_.Exception.Message)
  }
}

function Assert-NotInsideWebTree {
  if ($Force) { return }
  foreach ($web in @(Get-DshWebProcesses)) {
    $current = $PID
    $seen = @{}
    while ($current -ne 0 -and -not $seen.ContainsKey($current)) {
      $seen[$current] = $true
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction SilentlyContinue
      if (-not $cim) { break }
      if ([int]$cim.ParentProcessId -eq $web.Id) { throw "refusing: this shell is inside the Web GUI process tree (pid=$($web.Id)). Run it from a separate terminal or use -Schedule so the task runs outside the tree." }
      $current = [int]$cim.ParentProcessId
    }
  }
}

# 只注册一次性任务：由 Task Scheduler 在进程树之外启动本脚本（agent 自己切自己会连带杀掉回合）。
if ($Schedule) {
  $pwshExe = Join-Path $PSHOME 'pwsh.exe'
  $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -DelaySeconds {1}' -f $PSCommandPath, $DelaySeconds
  $action = New-ScheduledTaskAction -Execute $pwshExe -Argument $arguments -WorkingDirectory $root
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes($AtMinutes)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
  $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
  Register-ScheduledTask -TaskName $OneShotTask -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'One-shot: switch the DSH Web GUI to LAN mode, then disable itself. Logs: .dsh\logs\web-lan.log' -Force | Out-Null
  Write-Output ("registered one-shot task '{0}': starts at {1}, then waits {2}s before switching" -f $OneShotTask, $trigger.StartBoundary, $DelaySeconds)
  return
}

if ($Status) {
  $flag = Test-Path -LiteralPath $flagFile
  $lanIp = Get-LanIPv4
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  $webs = @(Get-DshWebProcesses)
  Write-Output "flag      : $flagFile -> $(if ($flag) { 'present (LAN mode)' } else { 'absent (loopback mode)' })"
  Write-Output "LAN IPv4  : $(if ($lanIp) { $lanIp } else { '(none found)' })"
  Write-Output "task      : $(if ($task) { "$TaskName [$($task.State)]" } else { 'not registered' })"
  if ($webs.Count -eq 0) { Write-Output 'web proc  : (none)' }
  foreach ($web in $webs) { Write-Output "web proc  : pid=$($web.Id)" }
  Write-Output "listener  : 127.0.0.1:$Port=$(Test-Tcp '127.0.0.1' $Port)  ${lanIp}:$Port=$(Test-Tcp $lanIp $Port)"
  $url = Get-LatestWebUrl
  Write-Output "latest URL: $(if ($url) { $url } else { '(none in log)' })"
  Write-Output "url file  : $urlFile"
  Write-Output "one-shot  : $(if (Get-ScheduledTask -TaskName $OneShotTask -ErrorAction SilentlyContinue) { 'registered' } else { 'not registered' })"
  return
}

# -Off 就是删掉持久 flag 再重启；切换本身走同一段重启逻辑。
if ($DelaySeconds -gt 0) {
  Write-Log "delaying $DelaySeconds s before switching (lets any in-flight agent turn finish)"
  Start-Sleep -Seconds $DelaySeconds
}

Assert-NotInsideWebTree

$target = 'lan'
if ($Off) {
  Remove-Item -LiteralPath $flagFile -Force -ErrorAction SilentlyContinue
  $target = 'loopback'
  Write-Log 'LAN mode disabled (web-lan.flag removed)'
} else {
  $lanIp = Get-LanIPv4
  if (-not $lanIp) { throw 'no usable LAN IPv4 was found; refusing to switch (run -Status to inspect adapters)' }
  New-Item -ItemType File -Path $flagFile -Force | Out-Null
  Write-Log "LAN mode enabled: flag=$flagFile target=${lanIp}:$Port"
}

$bindHost = if ($target -eq 'lan') { Get-LanIPv4 } else { '127.0.0.1' }
if (-not $bindHost) { $bindHost = '127.0.0.1' }

$baseUrl = "http://${bindHost}:$Port/"
$switchOk = $false
$firstError = $null
$finalUrl = $null

try {
  Stop-Web
  # 启动可能被看门狗实例的 IgnoreNew 顶掉：分三次等，每次没起来就再叫一次 Start。
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    Start-Web
    if (Wait-ForListener $bindHost 60) { break }
    Write-Log ("listener attempt $attempt/3: ${bindHost}:$Port not up after 60s")
  }
  if (Wait-ForListener $bindHost 5) {
    # 等启动链接写进日志（进程 ready 后才打印，最长再等 30s）。
    $url = $null
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
      $url = Get-LatestWebUrl
      if ($url) { break }
      Start-Sleep -Milliseconds 800
    }
    $finalUrl = Set-UrlAuthority $url $bindHost $Port
    if (-not $finalUrl) {
      $finalUrl = $baseUrl
      Write-Log 'WARNING: tokenized startup URL not found in the log; publishing the bare base URL'
    }
    $baseStatus = Get-HttpStatus $baseUrl
    $tokenStatus = if ($finalUrl -match 'token=') { Get-HttpStatus $finalUrl } else { $null }
    Write-Log ("verification: bind=${bindHost}:$Port baseHTTP=$baseStatus tokenHTTP=$tokenStatus url=$finalUrl")
    if ($null -ne $baseStatus -and $baseStatus -ne 0) {
      try { Publish-Url $finalUrl $target } catch { Write-Log ('publish failed: ' + $_.Exception.Message) }
      $switchOk = $true
    } else {
      $firstError = 'listener came up but HTTP did not answer'
    }
  } else {
    $firstError = "no listener on ${bindHost}:$Port within 180s"
  }
} catch {
  $firstError = $_.Exception.Message
}

if ($switchOk) {
  Write-Log "switch to $target OK: $baseUrl"
  $notifyUrl = if ($finalUrl -match 'token=') { $finalUrl } else { $finalUrl + ' （token 链接见 ' + $guiLog + ' 里的 dsh web: 行）' }
  Send-WeChatText ("DSH Web GUI 已切到局域网（本机回环链接已失效），新地址： " + $notifyUrl)
  Disable-OneShot
  exit 0
}

Write-Log "switch to $target FAILED: $firstError"
if ($target -eq 'loopback' -or $NoRollback) {
  Send-WeChatText ("DSH Web GUI 切换失败（" + $firstError + "），请检查 " + $switchLog)
  Disable-OneShot
  exit 1
}

# 兜底：删 flag，按回环模式重启，把能用的回环链接报出去。
Write-Log 'rolling back to loopback mode'
Remove-Item -LiteralPath $flagFile -Force -ErrorAction SilentlyContinue
try {
  Stop-Web
  Start-Web
  if (-not (Wait-ForListener '127.0.0.1' 180)) { throw 'loopback listener did not come up either' }
  $url = $null
  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    $url = Get-LatestWebUrl
    if ($url) { break }
    Start-Sleep -Milliseconds 800
  }
  $url = Set-UrlAuthority $url '127.0.0.1' $Port
  Publish-Url $url 'loopback (rollback)'
  Send-WeChatText ("DSH Web GUI 切局域网失败（" + $firstError + "），已回退本机模式，链接： " + $url)
  Disable-OneShot
  exit 1
} catch {
  Write-Log ('rollback failed: ' + $_.Exception.Message)
  Send-WeChatText ("DSH Web GUI 切换失败且回退也失败：" + $_.Exception.Message + "；请手工运行 install-web-task.ps1 或 start-web.ps1")
  Disable-OneShot
  exit 1
}
