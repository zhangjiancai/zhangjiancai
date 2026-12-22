# Generates a local CA plus a server certificate for the LAN HTTPS entry.
# Files: ca.cer (install this on devices), server.pem + server-key.pem (proxy).
param(
  [string]$Dir = (Join-Path $env:USERPROFILE '.dsh\tools\lan-tls'),
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
if ((Test-Path (Join-Path $Dir 'server.pem')) -and -not $Force) {
  throw "certs already exist in $Dir; rerun with -Force to replace (devices must reinstall the new ca.cer)"
}

$ip = '192.168.31.22'
$X = 'System.Security.Cryptography.X509Certificates'

# --- local CA ---
$caKey = [System.Security.Cryptography.RSA]::Create(3072)
$caReq = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
  'CN=DSH Local CA', $caKey,
  [System.Security.Cryptography.HashAlgorithmName]::SHA256,
  [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$caReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($true, $false, 0, $true))
$caReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
  [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign -bor
  [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::CrlSign, $true))
$caReq.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension]::new($caReq.PublicKey, $false))
$ca = $caReq.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1), [DateTimeOffset]::UtcNow.AddYears(10))

# --- server cert for the LAN IP ---
$key = [System.Security.Cryptography.RSA]::Create(2048)
$req = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
  "CN=$ip", $key,
  [System.Security.Cryptography.HashAlgorithmName]::SHA256,
  [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
$san.AddIpAddress([System.Net.IPAddress]::Parse($ip))
$san.AddIpAddress([System.Net.IPAddress]::Parse('127.0.0.1'))
$san.AddDnsName('localhost')
$san.AddDnsName($env:COMPUTERNAME.ToLower())
$req.CertificateExtensions.Add($san.Build())
$req.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $false))
$oids = [System.Security.Cryptography.OidCollection]::new()
$oids.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1')) | Out-Null
$req.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($oids, $false))
$serial = New-Object byte[] 16
[System.Security.Cryptography.RandomNumberGenerator]::Fill($serial)
$cert = $req.Create($ca, [DateTimeOffset]::UtcNow.AddDays(-1), [DateTimeOffset]::UtcNow.AddYears(2), $serial)

function Write-Pem([string]$Path, [string]$Label, [string]$Body) {
  $clean = (($Body -replace '-----(BEGIN|END)[^-]+-----', '') -replace '\s', '')
  $lines = for ($i = 0; $i -lt $clean.Length; $i += 64) { $clean.Substring($i, [Math]::Min(64, $clean.Length - $i)) }
  $text = "-----BEGIN $Label-----`n" + ($lines -join "`n") + "`n-----END $Label-----`n"
  [System.IO.File]::WriteAllText($Path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

Write-Pem (Join-Path $Dir 'ca.pem') 'CERTIFICATE' ([Convert]::ToBase64String($ca.Export('Cert')))
[System.IO.File]::WriteAllBytes((Join-Path $Dir 'ca.cer'), $ca.Export('Cert'))
Write-Pem (Join-Path $Dir 'server.pem') 'CERTIFICATE' ([Convert]::ToBase64String($cert.Export('Cert')))
Write-Pem (Join-Path $Dir 'server-key.pem') 'PRIVATE KEY' $key.ExportPkcs8PrivateKeyPem()

"server cert: CN=$ip SAN=IP:$ip,IP:127.0.0.1,DNS:localhost,DNS:$($env:COMPUTERNAME.ToLower())"
"valid until: " + $cert.NotAfter.ToString('yyyy-MM-dd')
"ca.cer: " + (Join-Path $Dir 'ca.cer')
