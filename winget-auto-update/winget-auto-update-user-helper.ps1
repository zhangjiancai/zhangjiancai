#Requires -Version 7.0
<#
.SYNOPSIS
    Run one winget command as the logged-in desktop user (medium integrity).

.DESCRIPTION
    Called by winget-auto-update.ps1 when an elevated winget rejects a user-scope
    package upgrade with 0x8A15007D. The parent writes a JSON request and launches
    this helper through the explorer.exe token. The helper runs winget, saves its
    combined output, and writes a small JSON result so the parent can report the
    real exit code and whether it timed out.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$RequestFile
)

$ErrorActionPreference = 'Stop'
$result = [ordered]@{
    exitCode = -1
    timedOut = $false
    error = ''
}
$request = $null
$outputPath = $null
$resultPath = $null
$outputText = ''

try {
    $request = Get-Content -LiteralPath $RequestFile -Raw -Encoding utf8 | ConvertFrom-Json
    $outputPath = [string]$request.outputPath
    $resultPath = [string]$request.resultPath
    $timeoutSeconds = [Math]::Max(1, [int]$request.timeoutSeconds)

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = [string]$request.winget
    foreach ($arg in @($request.arguments)) {
        [void]$psi.ArgumentList.Add([string]$arg)
    }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.WorkingDirectory = [IO.Path]::GetTempPath()
    $psi.Environment['NO_COLOR'] = '1'
    $psi.Environment['TERM'] = 'dumb'

    $proc = [System.Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()

    $exited = $false
    try {
        $exited = $proc.WaitForExit($timeoutSeconds * 1000)
    } catch { }
    if (-not $exited) {
        $result.timedOut = $true
        try { $proc.Kill($true) } catch { }
        try { [void]$proc.WaitForExit(15000) } catch { }
    } else {
        try {
            $proc.WaitForExit()
            $result.exitCode = [int]$proc.ExitCode
        } catch {
            $result.error = $_.Exception.Message
        }
    }

    try { $outputText = $stdoutTask.GetAwaiter().GetResult() } catch { }
    try { $outputText += "`n" + $stderrTask.GetAwaiter().GetResult() } catch { }
    $proc.Dispose()
} catch {
    $result.error = $_.Exception.Message
    if (-not $outputText) { $outputText = '用户级重试助手失败：' + $result.error }
}

try {
    if ($outputPath) {
        [IO.File]::WriteAllText($outputPath, $outputText, [System.Text.UTF8Encoding]::new($false))
    }
} catch { }

if ($resultPath) {
    try {
        $result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultPath -Encoding utf8
    } catch { }
}

# The parent reads the JSON result; a zero helper exit code just means the helper finished.
exit 0
