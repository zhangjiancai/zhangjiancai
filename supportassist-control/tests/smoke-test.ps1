# Smoke tests for the SupportAssist control tool.
# Basic mode is read-only. -Full runs a real on/off cycle and always restores "off".
[CmdletBinding()]
param([switch]$Full)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$app = Join-Path $root 'app'
$gui = Join-Path $app 'DellSupportAssistControl.exe'
$ctl = Join-Path $app 'sa-ctl.exe'

function Assert-True($condition, [string]$message) {
    if (-not $condition) { throw "ASSERT FAILED: $message" }
    Write-Host "PASS: $message"
}
function Get-Status {
    $raw = & $ctl status --json
    if ($LASTEXITCODE -ne 0) { throw "sa-ctl status failed ($LASTEXITCODE): $raw" }
    return ($raw | ConvertFrom-Json)
}

Assert-True (Test-Path -LiteralPath $gui) 'GUI executable exists'
Assert-True (Test-Path -LiteralPath $ctl) 'CLI executable exists'
$help = & $ctl help
Assert-True ($LASTEXITCODE -eq 0 -and ($help -join "`n") -match 'sa-ctl') 'CLI help works'
$s = Get-Status
Assert-True ($s.state -in @('off', 'active', 'servicesOnly', 'staleUi')) "status returns a known state: $($s.state)"
Assert-True (@($s.services).Count -eq 4) 'status reports all four Dell services'
$coreNames = @('SupportAssistAgent', 'DellTechHub', 'Dell SupportAssist Remediation')
if (-not $Full) {
    Write-Host "State: $($s.state)  UI PIDs: $($s.uiProcessIds -join ',')"
    exit 0
}

if ($s.state -ne 'off') {
    $off = & $ctl off --json | ConvertFrom-Json
    Assert-True ($LASTEXITCODE -eq 0 -and $off.status.state -eq 'off') 'pre-test off normalizes state'
}

try {
    $onRaw = & $ctl on --json
    $onCode = $LASTEXITCODE
    $on = $onRaw | ConvertFrom-Json
    Assert-True ($onCode -eq 0 -and $on.status.state -eq 'active') 'on reaches active state with UI process'
    Assert-True (@($on.status.services | Where-Object { $_.name -eq 'DellClientManagementService' -and $_.startMode -eq 'disabled' }).Count -eq 1) 'ClientManagement stays disabled'
    foreach ($name in $coreNames) {
        $svc = $on.status.services | Where-Object { $_.name -eq $name }
        Assert-True ($svc.runState -eq 'running' -and $svc.startMode -eq 'manual') "$name is running in manual mode"
    }
    Assert-True (@($on.status.uiProcessIds).Count -ge 1) 'SupportAssistUI is running'
}
finally {
    $offRaw = & $ctl off --json
    $offCode = $LASTEXITCODE
    $off = $offRaw | ConvertFrom-Json
    Assert-True ($offCode -eq 0 -and $off.status.state -eq 'off' -and @($off.status.uiProcessIds).Count -eq 0) 'off restores off state with no UI processes'
    foreach ($svc in $off.status.services) {
        Assert-True ($svc.startMode -eq 'disabled' -and $svc.runState -eq 'stopped') "$($svc.name) is stopped and disabled"
    }
}
Write-Host 'ALL TESTS PASSED'
