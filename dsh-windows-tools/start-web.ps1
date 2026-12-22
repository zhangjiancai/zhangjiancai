# 启动 DeepSeek Harness Web GUI：内存诊断参数 + 内存调优补丁 + agent 优先的进程优先级。
#
# 用法：
#   pwsh -File C:\Users\zjc20\.dsh\tools\start-web.ps1                 # 前台调试（浏览器自动打开）
#   pwsh -File C:\Users\zjc20\.dsh\tools\start-web.ps1 --port 3081 --no-open
#   pwsh -File C:\Users\zjc20\.dsh\tools\start-web.ps1 -Background     # 计划任务/隐藏模式
#
# 和直接 `pnpm dsh web` 的区别：
#   1. NODE_OPTIONS 固定为 --heapsnapshot-near-heap-limit / --report-on-fatalerror：
#      V8 OOM abort 不产生 Windows dump，靠近堆上限时会写 *.heapsnapshot、崩溃时写 report.*.json，
#      下次再 OOM 有据可查（文件写在工作目录，即仓库根）。
#   2. 叠加 %USERPROFILE%\.dsh\profiles\web\memory-tuning.patch.yml：
#      只收紧并行工具调用数与单条命令捕获上限（agent 能力不变），见该文件注释。
#   3. 进程优先级设为 AboveNormal（node 子进程继承）：这台机器以 agent 为主，
#      CPU 争抢时优先保证模型流式与会话响应。想恢复默认就在脚本里删掉那两行。
#
# -Background 是计划任务 DSH-Web-GUI 用的模式（安装脚本：同目录 install-web-task.ps1）：
#   * 隐藏进程没有控制台，输出追加到 %USERPROFILE%\.dsh\logs\web-gui.log（超过 5MB 轮转成 .1）；
#   * 目标端口已在监听时只记一行日志并以 0 退出，5 分钟一次的看门狗不会起第二个实例；
#   * 默认给 web 透传 --no-open（不弹浏览器），-OpenBrowser 可保留弹浏览器行为。
#   想把旧的可见终端立即换成隐藏实例：同目录 switch-web-hidden.ps1。
#
# 局域网访问（-Lan / web-lan.flag）：
#   加 -Lan，或在本目录创建空文件 web-lan.flag（计划任务没有参数，用它持久化开），
#   启动时绑定本机当前局域网 IPv4（--host <ip>）而不是默认的 127.0.0.1。
#   Web 的 --host 只接受一个具体地址，所以开了局域网模式后回环不再监听，
#   本机也要用 http://<lan-ip>:3080/ 访问。DHCP 换 IP 后重启（或看门狗）会重新解析。
#   一键切换 + 防火墙 + 新链接推送：同目录 switch-web-lan.ps1。
#
# -DryRun 只打印最终 node 参数并退出，用来检查参数拼装（不监听端口）。
#
# 注意：用别的命令启动（如 `pnpm dsh web`）时，上面的调优补丁不会生效。
param(
  [switch]$Background,
  [switch]$OpenBrowser,
  [switch]$Lan,
  [switch]$DryRun,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$WebArgs
)

$ErrorActionPreference = 'Stop'
$repo = 'C:\Users\zjc20\deepseek-harness'
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$overlay = Join-Path $dshHome 'profiles\web\memory-tuning.patch.yml'
$logDir = Join-Path $dshHome 'logs'
$logFile = Join-Path $logDir 'web-gui.log'
$defaultPort = 3080
# 局域网模式的持久开关：存在即开；switch-web-lan.ps1 负责创建/删除并重启任务。
$lanFlagFile = Join-Path $PSScriptRoot 'web-lan.flag'
# 回环镜像（127.0.0.1:<port> → LAN IP:<port>，见文件末尾）：pid 文件用于回收上一次启动的实例。
$mirrorPidFile = Join-Path $logDir 'loopback-mirror.pid'

# 隐藏模式下没有控制台可看，所有启动/退出信息进日志；前台模式仍然直接打印。
function Write-RunLog([string]$Message) {
  if ($Background) {
    Add-Content -LiteralPath $logFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $Message) -Encoding utf8
  } else {
    Write-Host $Message
  }
}

# 从透传给 web 的参数里取出端口，供「已有实例则跳过」判断；默认 3080，0 表示让 OS 分配。
function Get-ArgPort([string[]]$Arguments) {
  $port = $defaultPort
  for ($i = 0; $i -lt $Arguments.Count; $i++) {
    $parsed = 0
    if ($Arguments[$i] -eq '--port' -and ($i + 1) -lt $Arguments.Count -and [int]::TryParse($Arguments[$i + 1], [ref]$parsed)) {
      $port = $parsed
    } elseif ($Arguments[$i] -match '^--port=(\d+)$') {
      $port = [int]$Matches[1]
    }
  }
  return $port
}

# 本机当前局域网 IPv4：默认路由所在网卡优先（只认 Up 的网卡和 Preferred 地址，避免
# 已断开 Wi-Fi 上残留的 Deprecated 地址），没有默认路由时退回任一 Up 的物理网卡 IPv4。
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

# 端口是否已有实例在听：先问 TCP 表，失败再用一次真实连接兜底。
# LAN 模式下必须探绑定地址（此时 127.0.0.1 不监听），否则看门狗会误判并每 5 分钟起第二个实例。
function Test-PortListening([int]$Port, [string]$Address = '127.0.0.1') {
  if ($Port -le 0) { return $false }
  try {
    # 只认绑定在目标地址上的监听。LAN 模式下 127.0.0.1:<port> 往往被回环镜像
    # （loopback-mirror.mjs，给 dsh-bridge 用）占着，那是转发进程、不是 web 本身；
    # 算进来会让启动器以为实例已在听，永远跳过启动（2026-11-26 自动更新失败的原因）。
    $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop |
      Where-Object { $_.LocalAddress -eq $Address -or $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::' })
    if ($listeners.Count -gt 0) { return $true }
  } catch { }
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $task = $client.ConnectAsync($Address, $Port)
    if (-not $task.Wait(1000)) { return $false }
    if ($task.IsFaulted) { return $false }
    return $client.Connected
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

# 计划任务不继承交互式 shell 的 PATH，node 可能不在 PATH 里；依次退回标准安装目录。
function Resolve-NodeExe {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    foreach ($candidate in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
      if (Test-Path -LiteralPath $candidate) { $node = $candidate; break }
    }
  }
  return $node
}

if ($Background) {
  New-Item -ItemType Directory -Force -Path $logDir | Out-Null
  if ((Test-Path -LiteralPath $logFile) -and ((Get-Item -LiteralPath $logFile).Length -gt 5MB)) {
    Move-Item -LiteralPath $logFile -Destination "$logFile.1" -Force
  }
}

$node = Resolve-NodeExe
if (-not $node) {
  Write-RunLog 'ERROR node.exe not found. Install Node.js 22+ or add it to PATH.'
  exit 1
}

# 子进程输出是 UTF-8；日志重定向时先声明解码方式，否则中文日志会变乱码。
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8

$appArgs = @()
if ($WebArgs) { $appArgs += $WebArgs }
if ($Background -and -not $OpenBrowser) { $appArgs += '--no-open' }

# 局域网模式：-Lan 开关，或同目录 web-lan.flag 存在（计划任务没有参数，用它持久化开）。
# 每次启动重新解析当前网卡地址，DHCP 换租约后重启/看门狗会自动跟上。
$lanMode = $Lan -or (Test-Path -LiteralPath $lanFlagFile)
$explicitHost = $false
foreach ($argument in $appArgs) {
  if ($argument -eq '--host' -or $argument -like '--host=*') { $explicitHost = $true }
}
if ($lanMode -and -not $explicitHost) {
  $lanIp = Get-LanIPv4
  if ($lanIp) {
    $appArgs += @('--host', $lanIp)
    Write-RunLog ('launcher: LAN mode -> --host ' + $lanIp)
  } else {
    Write-RunLog 'WARNING: LAN mode requested but no usable LAN IPv4 was found; falling back to loopback'
  }
} elseif ($lanMode) {
  Write-RunLog 'launcher: LAN mode requested but --host was passed explicitly; keeping it'
}
# 端口探测地址：局域网模式探 LAN IP，否则探回环。
$probeHost = if ($lanMode -and $lanIp) { $lanIp } else { '127.0.0.1' }
$port = Get-ArgPort $appArgs

# 回环模式下，上一个 LAN 实例留下的镜像会占着 127.0.0.1:<port>，让下面的「已有实例在听」
# 判断命中一个并不存在的 web（只有转发进程），于是永远不起 web。先把记录在案的镜像收掉。
if (-not $lanMode -and (Test-Path -LiteralPath $mirrorPidFile)) {
  $staleMirrorPid = 0
  $staleMirrorText = Get-Content -LiteralPath $mirrorPidFile -Raw -ErrorAction SilentlyContinue
  if ($staleMirrorText -and [int]::TryParse($staleMirrorText.Trim(), [ref]$staleMirrorPid) -and $staleMirrorPid -gt 0) {
    $staleMirror = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $staleMirrorPid) -ErrorAction SilentlyContinue
    if ($staleMirror -and ("$($staleMirror.CommandLine)" -like '*loopback-mirror.mjs*')) {
      Stop-Process -Id $staleMirrorPid -Force -ErrorAction SilentlyContinue
      Write-RunLog ('launcher: stopped stale loopback mirror pid=' + $staleMirrorPid + ' (loopback mode)')
    }
  }
  Remove-Item -LiteralPath $mirrorPidFile -Force -ErrorAction SilentlyContinue
}

# Windows 的「动态保留端口段」由 Hyper-V/WSL NAT 在重启、服务重启后重新划段，偶尔会把 Web 端口
# 圈进去，node 监听时表现为 `listen EACCES: permission denied <ip>:<port>`（端口本身没被占用，
# 是 Windows 拒绝绑定），看门狗于是每 5 分钟失败一次。这里在启动前自检：端口落在保留段里就
# 加一条持久保留（先停 winnat 释放动态段 → 加保留 → 再起 winnat），Hyper-V 以后不会再抢。
# 只做一次（按本次开机时间戳去重），避免修不好时反复重启 winnat。
function Repair-ReservedPort([int]$Port) {
  if ($Port -le 0) { return }
  $ranges = @()
  foreach ($line in (netsh int ipv4 show excludedportrange protocol=tcp 2>&1)) {
    if (("$line") -match '^\s*(\d+)\s+(\d+)\s*$') { $ranges += ,@([int]$Matches[1], [int]$Matches[2]) }
  }
  $hit = @($ranges | Where-Object { $Port -ge $_[0] -and $Port -le $_[1] })
  if ($hit.Count -eq 0) { return }
  $span = '{0}-{1}' -f $hit[0][0], $hit[0][1]

  $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  $stampFile = Join-Path $logDir 'web-port-repair.stamp'
  $stamp = if (Test-Path -LiteralPath $stampFile) { (Get-Content -LiteralPath $stampFile -Raw).Trim() } else { '' }
  if ($stamp -eq $boot.ToString('o')) {
    Write-RunLog ("WARNING port {0} still inside Windows excluded range {1}; repair already attempted this boot" -f $Port, $span)
    return
  }

  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Write-RunLog ("WARNING port {0} is inside Windows excluded range {1}; needs elevation to repair" -f $Port, $span)
    return
  }

  Write-RunLog ("port {0} inside Windows excluded range {1}; reserving it (stop winnat -> add exclusion -> start winnat)" -f $Port, $span)
  Set-Content -LiteralPath $stampFile -Value $boot.ToString('o') -Encoding utf8
  & net stop winnat *> $null
  Start-Sleep -Seconds 2
  $out = & netsh int ipv4 add excludedportrange protocol=tcp ("startport={0}" -f $Port) 'numberofports=1' 'store=persistent' 2>&1
  Write-RunLog ('launcher: add exclusion -> ' + (($out | ForEach-Object { "$_" }) -join ' | '))
  & net start winnat *> $null
  Start-Sleep -Seconds 2
  $after = @()
  foreach ($line in (netsh int ipv4 show excludedportrange protocol=tcp 2>&1)) {
    if (("$line") -match '^\s*(\d+)\s+(\d+)\s*$') { $after += ,@([int]$Matches[1], [int]$Matches[2]) }
  }
  $still = @($after | Where-Object { $Port -ge $_[0] -and $Port -le $_[1] })
  if ($still.Count -gt 0) {
    Write-RunLog ("WARNING port {0} still inside excluded range {1}-{2} after repair" -f $Port, $still[0][0], $still[0][1])
  } else {
    Write-RunLog ("port {0} is no longer inside any Windows excluded range" -f $Port)
  }
}

# 隐藏实例的令牌级别只在这里能看到：计划任务默认 Highest（与切换到隐藏模式前的可见实例一致），
# 用 install-web-task.ps1 -Limited 注册时这里会变成 admin=False。
if ($Background) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  Write-RunLog ("launcher: pwshPid=$PID user=$env:USERDOMAIN\$env:USERNAME admin=$isAdmin node=$node")
}

if (-not $DryRun -and -not (Test-PortListening $port $probeHost)) {
  Repair-ReservedPort $port
}

if (-not $DryRun -and (Test-PortListening $port $probeHost)) {
  Write-RunLog ("port {0} is already listening; not starting a second instance" -f $port)
  exit 0
}

$env:NODE_OPTIONS = '--heapsnapshot-near-heap-limit=1 --report-on-fatalerror'
Set-Location -LiteralPath $repo

$nodeArgs = @('--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web')
if (Test-Path -LiteralPath $overlay) {
  $nodeArgs += @('--patch', $overlay)
} elseif ($Background) {
  Write-RunLog "WARNING missing memory-tuning overlay: $overlay (starting with profile defaults)"
} else {
  Write-Warning "缺少内存调优补丁，按原配置启动：$overlay"
}
if ($appArgs.Count -gt 0) {
  $nodeArgs += '--'
  $nodeArgs += $appArgs
}

if ($DryRun) {
  Write-RunLog ('dry-run: node args=' + ($nodeArgs -join ' '))
  exit 0
}

[System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = [System.Diagnostics.ProcessPriorityClass]::AboveNormal

# 局域网模式下 DSH 只监听 LAN IP（--host <ip>），回环没有监听；而 dsh-bridge 等插件
# 把上游写死成 127.0.0.1:<port>。启动一个隐藏的 TCP 镜像补上回环，插件代理（3082）才能到达 DSH。
$mirror = $null
if ($lanMode -and $lanIp -and $port -gt 0) {
  $mirrorScript = Join-Path $PSScriptRoot 'loopback-mirror.mjs'
  if (Test-Path -LiteralPath $mirrorScript) {
    # 上次启动留下的镜像（web 崩溃 / 任务被结束）可能还占着回环端口：先按 pid 文件收掉。
    if (Test-Path -LiteralPath $mirrorPidFile) {
      $stalePid = 0
      $staleText = Get-Content -LiteralPath $mirrorPidFile -Raw -ErrorAction SilentlyContinue
      if ($staleText -and [int]::TryParse($staleText.Trim(), [ref]$stalePid) -and $stalePid -gt 0) {
        $staleProc = Get-CimInstance Win32_Process -Filter ("ProcessId={0}" -f $stalePid) -ErrorAction SilentlyContinue
        if ($staleProc -and ("$($staleProc.CommandLine)" -like '*loopback-mirror.mjs*')) {
          Stop-Process -Id $stalePid -Force -ErrorAction SilentlyContinue
        }
      }
      Remove-Item -LiteralPath $mirrorPidFile -Force -ErrorAction SilentlyContinue
    }
    try {
      $mirror = Start-Process -FilePath $node -ArgumentList @(
        $mirrorScript, '--listen-port', "$port", '--target-host', $lanIp, '--target-port', "$port", '--pid-file', $mirrorPidFile
      ) -WindowStyle Hidden -PassThru
      Write-RunLog ('launcher: loopback mirror 127.0.0.1:' + $port + ' -> ' + $lanIp + ':' + $port + ' (pid ' + $mirror.Id + ')')
    } catch {
      Write-RunLog ('WARNING could not start loopback mirror: ' + $_.Exception.Message)
    }
  }
}

if (-not $Background) {
  & $node @nodeArgs
  $code = $LASTEXITCODE
  if ($mirror -and -not $mirror.HasExited) { Stop-Process -Id $mirror.Id -Force -ErrorAction SilentlyContinue }
  exit $code
}

$portText = if ($port -gt 0) { " port=$port" } else { ' port=0 (OS-assigned)' }
Write-RunLog '===== start ====='
Write-RunLog ("launcher: node=" + $node + ' version=' + (& $node --version) + ' pwshPid=' + $PID + $portText)
Write-RunLog ('launcher: node args=' + ($nodeArgs -join ' '))

# 本次启动会换新 token：拉一个短命的隐藏 watcher，等新链接写进日志后更新
# ~/.dsh/logs/web-gui-url.txt + 桌面快捷方式，然后自己退出（不再用每 2 分钟的计划任务）。
# 走 wscript 启动器（GUI 子系统 + SW_HIDE），不会闪控制台窗口；失败也不影响 web 启动。
$watchScript = Join-Path $PSScriptRoot 'update-web-url.ps1'
$launchHidden = Join-Path $PSScriptRoot 'LaunchHidden\bin\LaunchHidden.exe'
$watchVbs = Join-Path $PSScriptRoot 'run-update-url-watch.vbs'
try {
  if ((Test-Path -LiteralPath $launchHidden) -and (Test-Path -LiteralPath $watchScript)) {
    # LaunchHidden.exe is a WinExe: no console is ever created, no VBScript involved.
    $argLine = '--tag=web-url-watch --cwd="' + $PSScriptRoot + '" --no-wait -- "' + (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe') +
      '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $watchScript + '" -Watch'
    Start-Process -FilePath $launchHidden -ArgumentList $argLine -WindowStyle Hidden | Out-Null
  } elseif (Test-Path -LiteralPath $watchVbs) {
    # fallback for a machine without LaunchHidden yet
    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\wscript.exe') `
      -ArgumentList ('//B //nologo "{0}"' -f $watchVbs) -WindowStyle Hidden | Out-Null
  }
} catch {
  Write-RunLog ('WARNING could not start URL watcher: ' + $_.Exception.Message)
}

try {
  & $node @nodeArgs *>> $logFile
  $code = $LASTEXITCODE
} catch {
  Write-RunLog ('ERROR ' + $_.Exception.GetType().Name + ': ' + $_.Exception.Message)
  exit 1
}
if ($mirror -and -not $mirror.HasExited) { Stop-Process -Id $mirror.Id -Force -ErrorAction SilentlyContinue }
Write-RunLog ('===== exit ' + $code + ' at ' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' =====')
exit $code
