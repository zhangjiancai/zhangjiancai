# 为本机局域网 IP 生成一张自签名 HTTPS 证书（给手机录音用）。
# 用法：
#   pwsh -File tools\make-lan-cert.ps1                 # 默认取本机 LAN IP
#   pwsh -File tools\make-lan-cert.ps1 -Ip 192.168.31.217
# 产物：.certs\lan\cert.crt + cert.key（PEM，node https 直接读）
# 证书装进 CurrentUser\My 后立刻删掉，只留 PEM 文件。
param(
  [string]$Ip = '',
  [string]$OutDir = ''
)

$ErrorActionPreference = 'Stop'

if (-not $Ip) {
  $Ip = (Get-NetIPConfiguration | Where-Object {
      $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceAlias -notmatch 'Tailscale|Loopback'
    } | Select-Object -First 1).IPv4Address.IPAddress
}
if (-not $Ip) { throw 'No LAN IPv4 found; pass -Ip explicitly.' }

if (-not $OutDir) { $OutDir = Join-Path $PSScriptRoot '..\.certs\lan' }
$OutDir = [IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

Write-Host "LAN IP: $Ip"
Write-Host "OutDir: $OutDir"

$cert = New-SelfSignedCertificate `
  -Subject "CN=$Ip" `
  -CertStoreLocation 'Cert:\CurrentUser\My' `
  -NotAfter (Get-Date).AddYears(5) `
  -KeyAlgorithm RSA `
  -KeyLength 2048 `
  -KeyExportPolicy Exportable `
  -KeyUsage DigitalSignature, KeyEncipherment `
  -TextExtension @(
    "2.5.29.17={text}IPAddress=$Ip",
    "2.5.29.37={text}1.3.6.1.5.5.7.3.1",
    "2.5.29.19={text}CA=false"
  )

$item = Get-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)"
$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($item)
if (-not $rsa) { throw 'Private key not accessible.' }

$certPem = "-----BEGIN CERTIFICATE-----`r`n" + [Convert]::ToBase64String($item.RawData, 'InsertLineBreaks') + "`r`n-----END CERTIFICATE-----`r`n"
$keyPem = "-----BEGIN PRIVATE KEY-----`r`n" + [Convert]::ToBase64String($rsa.ExportPkcs8PrivateKey(), 'InsertLineBreaks') + "`r`n-----END PRIVATE KEY-----`r`n"

[IO.File]::WriteAllText((Join-Path $OutDir 'cert.crt'), $certPem)
[IO.File]::WriteAllText((Join-Path $OutDir 'cert.key'), $keyPem)

Write-Host "Thumbprint: $($cert.Thumbprint)"
Write-Host "NotAfter:   $($cert.NotAfter)"

# 只保留 PEM 文件，别在用户证书库里留私钥
Remove-Item "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force

Write-Host "Wrote: $OutDir\cert.crt"
Write-Host "Wrote: $OutDir\cert.key"
