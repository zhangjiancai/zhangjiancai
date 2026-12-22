# 起一个局域网 HTTPS 入口（自签名证书），让手机不装 Tailscale 也能录音。
# 用法：
#   pwsh -File tools\start-lan-https.ps1
# 它做三件事：
#   1) 找到本机 LAN IPv4
#   2) 没有对应 IP 的证书（或 30 天内过期）就调用 make-lan-cert.ps1 生成
#   3) 后台起 tools\https-proxy.mjs，绑 <LAN IP>:443 -> http://127.0.0.1:8778
$ErrorActionPreference = 'Stop'

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$appRoot = Split-Path -Parent $toolsDir
$port = 443

function Get-LanIp {
  $cfg = Get-NetIPConfiguration | Where-Object {
    $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceAlias -notmatch 'Tailscale|Loopback'
  } | Select-Object -First 1
  if ($cfg) { return $cfg.IPv4Address.IPAddress }
  return ''
}

$ip = Get-LanIp
if (-not $ip) { throw 'No LAN IPv4 found (no default gateway?). Connect to the LAN first.' }

$certDir = Join-Path $appRoot '.certs\lan'
$crt = Join-Path $certDir 'cert.crt'
$key = Join-Path $certDir 'cert.key'

$needCert = $true
if ((Test-Path $crt) -and (Test-Path $key)) {
  try {
    $c = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 $crt
    $san = $c.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } | ForEach-Object { $_.Format($false) }
    if ($c.NotAfter -gt (Get-Date).AddDays(30) -and ($san -join ' ') -match [regex]::Escape($ip)) {
      $needCert = $false
    }
  } catch {
    $needCert = $true
  }
}

if ($needCert) {
  Write-Host "Certificate for $ip missing/stale, generating..."
  & pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $toolsDir 'make-lan-cert.ps1') -Ip $ip
}

$already = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalAddress -eq $ip }
if ($already) {
  Write-Host "LAN HTTPS already running: https://$ip/"
  exit 0
}

if (-not (Get-NetTCPConnection -LocalPort 8778 -State Listen -ErrorAction SilentlyContinue)) {
  Write-Host 'Local server 8778 is not running. Start it first: .\start-sleep.cmd' -ForegroundColor Yellow
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'node not found in PATH.' }

$out = Join-Path $appRoot 'https-lan.log'
$err = Join-Path $appRoot 'https-lan.err.log'
$p = Start-Process -FilePath $node `
  -ArgumentList @('tools\https-proxy.mjs', '--target', 'http://127.0.0.1:8778', '--cert', $certDir, '--bind', $ip, '--port', "$port") `
  -WorkingDirectory $appRoot -WindowStyle Hidden `
  -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Set-Content -Path (Join-Path $appRoot '.https.pid') -Value $p.Id -Encoding ascii

for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 250
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq $ip }) { break }
}

if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -eq $ip }) {
  Write-Host "LAN HTTPS ready: https://$ip/  (self-signed: phone shows a warning once)"
} else {
  Write-Host 'LAN HTTPS did not start. Check https-lan.err.log' -ForegroundColor Red
  Get-Content $err -ErrorAction SilentlyContinue | Select-Object -Last 10
  exit 1
}
