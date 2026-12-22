<#
.SYNOPSIS
    定期用 winget 升级本机软件，并把结果发到微信。

.DESCRIPTION
    对应人工操作的 `winget upgrade --include-unknown --all`，但增加了：
      - 定时（由计划任务触发）、隐藏运行；
      - 排除名单（按包 Id 或显示名，支持 * ? 通配符）；
      - 逐包升级、单包超时、整轮总时长上限，避免一个安装器卡死拖垮整轮；
      - 升级后重新列举复查，结果写日志并发微信（wechat-bridge\send-media.mjs）。
      - 管理员上下文被 0x8A15007D 拒绝时，自动以当前桌面用户普通权限重试用户级包。

.PARAMETER Config
    配置文件，默认同目录的 winget-auto-update.json。

.PARAMETER DryRun
    只列举可更新包和排除结果，不安装；仍会发一条“试运行”微信（除非 -NoNotify）。

.PARAMETER NoNotify
    不发微信，只写日志（排障用）。

.PARAMETER OnlyId
    只处理指定包 Id（测试用），仍受 exclude 约束。

.PARAMETER Scheduled
    兼容隐藏启动器传入的参数，脚本内不使用。

.EXAMPLE
    pwsh -File winget-auto-update.ps1 -DryRun
    pwsh -File winget-auto-update.ps1 -OnlyId EpicGames.EpicOnlineServices
#>
#Requires -Version 7.0

[CmdletBinding()]
param(
    [string]$Config = (Join-Path $PSScriptRoot 'winget-auto-update.json'),
    [switch]$DryRun,
    [switch]$NoNotify,
    [string[]]$OnlyId = @(),
    [switch]$Scheduled
)

$ErrorActionPreference = 'Stop'
try {
    # 子进程（node send-media.mjs）的 stderr 是 UTF-8；不设的话日志里的中文会变乱码。
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch { }

# ---------------------------------------------------------------------------
# 运行期状态
# ---------------------------------------------------------------------------
$script:StartedAt = Get-Date
$script:RunId = $script:StartedAt.ToString('yyyyMMdd-HHmmss')
$script:DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$script:LogDir = Join-Path $script:DshHome 'logs'
$script:LogFile = Join-Path $script:LogDir "winget-update-$($script:RunId).log"
$script:ManualStatePath = Join-Path $script:LogDir 'winget-manual.json'
$script:BridgeDir = 'C:\Users\zjc20\deepseek-harness\wechat-bridge'
$script:Results = [System.Collections.Generic.List[object]]::new()
$script:ListErrors = [System.Collections.Generic.List[string]]::new()
$script:WingetPath = $null
$script:ExitCode = 0
$script:Notified = $false
$script:Sources = @('winget')
$script:IncludeUnknown = $true
$script:DryRun = [bool]$DryRun
$script:SkipNotify = [bool]$NoNotify
$script:NotifyEnabled = $true

New-Item -ItemType Directory -Path $script:LogDir -Force | Out-Null

# 以当前桌面用户（explorer.exe 的中等完整性令牌）启动普通权限子进程。
# 仅用于 0x8A15007D：Highest 任务不能直接升级用户级安装的包（如 pnpm）。
if (-not ('WingetDesktopTokenLauncher' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class WingetDesktopTokenLauncher
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr hProcess, uint desiredAccess, out IntPtr hToken);
    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool DuplicateTokenEx(IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes, int impersonationLevel, int tokenType, out IntPtr phNewToken);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessWithTokenW(IntPtr hToken, uint dwLogonFlags, string lpApplicationName, string lpCommandLine, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    private static string QuoteArgument(string arg)
    {
        if (arg == null) arg = "";
        if (arg.Length > 0 && arg.IndexOfAny(new char[] { ' ', '\t', '"' }) < 0) return arg;
        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        foreach (char c in arg)
        {
            if (c == '\\') { backslashes++; }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
                sb.Append(c);
            }
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }

    private static string BuildCommandLine(string fileName, string[] arguments)
    {
        var sb = new StringBuilder();
        sb.Append(QuoteArgument(fileName));
        if (arguments != null)
        {
            foreach (string arg in arguments)
            {
                sb.Append(' ');
                sb.Append(QuoteArgument(arg));
            }
        }
        return sb.ToString();
    }

    // Returns the child's exit code, or -2 when it had to be terminated on timeout.
    public static int RunAsDesktopUser(int explorerPid, string fileName, string[] arguments, int timeoutMs)
    {
        IntPtr processHandle = IntPtr.Zero;
        IntPtr tokenHandle = IntPtr.Zero;
        IntPtr primaryToken = IntPtr.Zero;
        try
        {
            processHandle = OpenProcess(0x1000, false, explorerPid);
            if (processHandle == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcess");
            if (!OpenProcessToken(processHandle, 0x0002 | 0x0008 | 0x0001, out tokenHandle))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcessToken");
            if (!DuplicateTokenEx(tokenHandle, 0x02000000, IntPtr.Zero, 2, 1, out primaryToken))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "DuplicateTokenEx");

            var startupInfo = new STARTUPINFO();
            startupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            PROCESS_INFORMATION processInfo;
            string commandLine = BuildCommandLine(fileName, arguments);
            if (!CreateProcessWithTokenW(primaryToken, 0, fileName, commandLine, 0x08000000, IntPtr.Zero, null, ref startupInfo, out processInfo))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcessWithTokenW");
            try
            {
                uint wait = WaitForSingleObject(processInfo.hProcess, unchecked((uint)Math.Max(1000, timeoutMs)));
                if (wait == 0xFFFFFFFF) throw new Win32Exception(Marshal.GetLastWin32Error(), "WaitForSingleObject");
                if (wait == 258)
                {
                    TerminateProcess(processInfo.hProcess, 1);
                    WaitForSingleObject(processInfo.hProcess, 5000);
                    return -2;
                }
                uint code;
                if (!GetExitCodeProcess(processInfo.hProcess, out code))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "GetExitCodeProcess");
                return unchecked((int)code);
            }
            finally
            {
                CloseHandle(processInfo.hThread);
                CloseHandle(processInfo.hProcess);
            }
        }
        finally
        {
            if (primaryToken != IntPtr.Zero) CloseHandle(primaryToken);
            if (tokenHandle != IntPtr.Zero) CloseHandle(tokenHandle);
            if (processHandle != IntPtr.Zero) CloseHandle(processHandle);
        }
    }
}
'@
}

# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------
function Write-Log {
    param(
        [string]$Message,
        [ValidateSet('INFO', 'WARN', 'ERROR', 'OK')]
        [string]$Level = 'INFO'
    )
    $line = '[{0}] [{1}] {2}' -f (Get-Date -Format 'HH:mm:ss'), $Level, $Message
    Write-Host $line
    try { Add-Content -LiteralPath $script:LogFile -Value $line -Encoding utf8 } catch { }
}

function Write-RawOutput {
    param([string]$Text, [string]$Title = 'output')
    if ([string]::IsNullOrWhiteSpace($Text)) { return }
    try {
        Add-Content -LiteralPath $script:LogFile -Value "--- $Title ---" -Encoding utf8
        foreach ($line in ($Text -split "`n")) {
            Add-Content -LiteralPath $script:LogFile -Value ('    | ' + $line.TrimEnd()) -Encoding utf8
        }
        Add-Content -LiteralPath $script:LogFile -Value '--- end ---' -Encoding utf8
    } catch { }
}

function Get-ConfigValue {
    param($Object, [string]$Name, $Default)
    if ($null -eq $Object) { return $Default }
    $prop = $Object.PSObject.Properties[$Name]
    if ($null -eq $prop -or $null -eq $prop.Value) { return $Default }
    return $prop.Value
}

function Format-ExitCode {
    param([int]$Code)
    if ($Code -lt 0) {
        $unsigned = [uint32]($Code + 4294967296)
        return '0x' + $unsigned.ToString('X8')
    }
    return [string]$Code
}

function Convert-WingetText {
    param([string]$Text)
    if (-not $Text) { return '' }
    $t = $Text -replace "`e\[[0-9;?]*[ -/]*[@-~]", ''
    $t = $t -replace "`r", ''
    $t = $t -replace "`b", ''
    return $t.Trim()
}

function Get-OutputTail {
    param([string]$Text, [int]$MaxLines = 2, [int]$MaxChars = 200)
    $lines = @(
        $Text -split "`n" |
            ForEach-Object { ($_ -replace '[\x00-\x08\x0B\x0C\x0E-\x1F]', '').Trim() } |
            Where-Object {
                $_ -and (
                    $_ -notmatch '(?i)^Failed in attempting to update the source:' -and
                    $_ -notmatch '(?i)^Failed when opening source\(s\)' -and
                    $_ -notmatch "(?i)^try the 'source reset' command" -and
                    $_ -notmatch '(?i)^An unexpected error occurred while executing' -and
                    $_ -notmatch '(?i)^WinHttpSendRequest:'
                )
            }
    )
    if ($lines.Count -eq 0) { return '无输出' }
    $interesting = @($lines | Where-Object { $_ -match '(?i)failed|error|exit code|not applicable|already installed|no .*found|refused|denied|not permitted|administrator context|user scope|certificate|失败|错误|拒绝|超时' })
    $picked = if ($interesting.Count -gt 0) { $interesting | Select-Object -Last $MaxLines } else { $lines | Select-Object -Last $MaxLines }
    $tail = ($picked -join ' / ')
    if ($tail.Length -gt $MaxChars) { $tail = $tail.Substring(0, $MaxChars) + '…' }
    return $tail
}

function Get-ResultCounts {
    $counts = [ordered]@{
        success = 0
        failed = 0
        timeout = 0
        manual = 0
        knownManual = 0
        noop = 0
        excluded = 0
        available = 0
        deferred = 0
    }
    foreach ($result in $script:Results) {
        $statusKey = if ($result.Status -eq 'known-manual') { 'knownManual' } else { $result.Status }
        if ($counts.Contains($statusKey)) { $counts[$statusKey]++ }
    }
    return $counts
}

function Read-ManualMap {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path -LiteralPath $Path)) { return $map }
    try {
        $doc = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json
        if ($doc) {
            foreach ($prop in $doc.PSObject.Properties) {
                $map[$prop.Name.ToLowerInvariant()] = $prop.Value
            }
        }
    } catch {
        Write-Log ('读取已知需手动清单失败：' + $_.Exception.Message) 'WARN'
    }
    return $map
}

function Save-ManualMap {
    param([hashtable]$Map, [string]$Path)
    try {
        $Map | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Path -Encoding utf8
    } catch {
        Write-Log ('写已知需手动清单失败：' + $_.Exception.Message) 'WARN'
    }
}

function Test-IsCurrentProcessElevated {
    try {
        return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
            [Security.Principal.WindowsBuiltInRole]::Administrator
        )
    } catch { return $false }
}

function Get-DesktopShellProcess {
    try {
        $sessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
        return @(Get-Process -Name explorer -ErrorAction SilentlyContinue |
            Where-Object { $_.SessionId -eq $sessionId } |
            Select-Object -First 1)[0]
    } catch { return $null }
}

function Invoke-WingetProcessAsDesktopUser {
    param(
        [string[]]$Arguments,
        [int]$TimeoutSeconds = 600,
        [string]$Label = 'winget-user'
    )
    $shell = Get-DesktopShellProcess
    if (-not $shell) { throw '找不到当前会话的 explorer.exe，无法以普通用户权限重试' }
    $helper = Join-Path $PSScriptRoot 'winget-auto-update-user-helper.ps1'
    if (-not (Test-Path -LiteralPath $helper -PathType Leaf)) { throw "缺少普通用户重试助手：$helper" }
    $pwshExe = [Environment]::ProcessPath
    if (-not $pwshExe -or -not (Test-Path -LiteralPath $pwshExe -PathType Leaf)) { throw '找不到当前 PowerShell 可执行文件路径' }

    $token = [guid]::NewGuid().ToString('N')
    $tempDir = [IO.Path]::GetTempPath()
    $requestFile = Join-Path $tempDir "dsh-winget-user-$token.request.json"
    $outputFile = Join-Path $tempDir "dsh-winget-user-$token.output.log"
    $resultFile = Join-Path $tempDir "dsh-winget-user-$token.result.json"
    try {
        $request = [ordered]@{
            winget = $script:WingetPath
            arguments = @($Arguments)
            outputPath = $outputFile
            resultPath = $resultFile
            timeoutSeconds = [int]$TimeoutSeconds
        }
        $request | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $requestFile -Encoding utf8
        $helperArgs = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $helper, '-RequestFile', $requestFile)
        Write-Log ("切换到普通用户权限：winget {0}（{1}，超时 {2}s）" -f ($Arguments -join ' '), $Label, $TimeoutSeconds)
        $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
        $helperTimeoutMs = [int]([Math]::Min(2147480000, ([double]$TimeoutSeconds + 20) * 1000))
        $launcherCode = [WingetDesktopTokenLauncher]::RunAsDesktopUser($shell.Id, $pwshExe, $helperArgs, $helperTimeoutMs)
        $stopwatch.Stop()

        $exitCode = [int]$launcherCode
        $timedOut = ($launcherCode -eq -2)
        if (Test-Path -LiteralPath $resultFile -PathType Leaf) {
            try {
                $helperResult = Get-Content -LiteralPath $resultFile -Raw -Encoding utf8 | ConvertFrom-Json
                $exitCode = [int]$helperResult.exitCode
                $timedOut = [bool]$helperResult.timedOut -or $timedOut
            } catch {
                Write-Log ('读取普通用户重试结果失败：' + $_.Exception.Message) 'WARN'
            }
        }
        $output = ''
        if (Test-Path -LiteralPath $outputFile -PathType Leaf) {
            $output = Get-Content -LiteralPath $outputFile -Raw -Encoding utf8
        }
        if (-not $output -and -not $timedOut -and $launcherCode -ne 0) {
            $output = "普通用户重试助手启动失败（exit $launcherCode）"
        }
        return [pscustomobject]@{
            ExitCode = $exitCode
            TimedOut = $timedOut
            Output = (Convert-WingetText ([string]$output))
            Seconds = [int]$stopwatch.Elapsed.TotalSeconds
        }
    } finally {
        foreach ($tempFile in @($requestFile, $outputFile, $resultFile)) {
            Remove-Item -LiteralPath $tempFile -Force -ErrorAction SilentlyContinue
        }
    }
}

# ---------------------------------------------------------------------------
# winget 调用
# ---------------------------------------------------------------------------
function Invoke-WingetProcess {
    param(
        [string[]]$Arguments,
        [int]$TimeoutSeconds = 600,
        [string]$Label = 'winget'
    )
    if (-not $script:WingetPath) { throw 'winget.exe 路径未初始化' }

    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $script:WingetPath
    foreach ($arg in $Arguments) { [void]$psi.ArgumentList.Add([string]$arg) }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.WorkingDirectory = $env:TEMP
    try { $psi.Environment['NO_COLOR'] = '1' } catch { }
    try { $psi.Environment['TERM'] = 'dumb' } catch { }

    $proc = [System.Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    Write-Log ("执行：winget {0}（{1}，超时 {2}s）" -f ($Arguments -join ' '), $Label, $TimeoutSeconds)
    [void]$proc.Start()
    $stdoutTask = $proc.StandardOutput.ReadToEndAsync()
    $stderrTask = $proc.StandardError.ReadToEndAsync()

    $timedOut = $false
    try {
        $exited = $proc.WaitForExit([int]($TimeoutSeconds * 1000))
    } catch {
        $exited = $false
    }
    if (-not $exited) {
        $timedOut = $true
        Write-Log "winget 超时（${TimeoutSeconds}s），强制结束进程树" 'WARN'
        try { $proc.Kill($true) } catch { }
        try { [void]$proc.WaitForExit(15000) } catch { }
    }

    $outText = ''
    $errText = ''
    try { $outText = $stdoutTask.GetAwaiter().GetResult() } catch { }
    try { $errText = $stderrTask.GetAwaiter().GetResult() } catch { }
    if (-not $timedOut) {
        try { $proc.WaitForExit() } catch { }
    }
    $stopwatch.Stop()

    $exitCode = $null
    if (-not $timedOut) {
        try { $exitCode = $proc.ExitCode } catch { }
    }
    $proc.Dispose()

    $combined = Convert-WingetText (($outText + "`n" + $errText))
    return [pscustomobject]@{
        ExitCode = if ($null -eq $exitCode) { -1 } else { [int]$exitCode }
        TimedOut = $timedOut
        Output = $combined
        Seconds = [int]$stopwatch.Elapsed.TotalSeconds
    }
}

function Parse-UpgradeTable {
    param([string]$Text, [string]$SourceHint)
    $rows = [System.Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrWhiteSpace($Text)) { return $rows }

    $lines = @($Text -split "`n" | ForEach-Object { $_.TrimEnd() })
    # --source <name> 只查单一来源时，winget 会省略最后的 Source 列。
    $headerIndex = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^\s*Name\s+Id\s+Version\s+Available(\s+Source)?\s*$') { $headerIndex = $i; break }
    }
    if ($headerIndex -lt 0) { return $rows }

    # winget 可能在表头之前输出 "Failed in attempting to update the source: winget"
    # 或连接错误。表头之后的第一个非空行必须是连字符分隔线，分隔线之后才接受数据行。
    $separatorIndex = -1
    for ($i = $headerIndex + 1; $i -lt $lines.Count; $i++) {
        if ([string]::IsNullOrWhiteSpace($lines[$i])) { continue }
        if ($lines[$i].Trim() -match '^-{3,}$') { $separatorIndex = $i }
        break
    }
    if ($separatorIndex -lt 0) { return $rows }

    for ($i = $separatorIndex + 1; $i -lt $lines.Count; $i++) {
        $line = $lines[$i].Trim()
        if ([string]::IsNullOrWhiteSpace($line)) { break }
        if ($line -match '^\d+\s+upgrades?\s+available\.?$') { break }
        if ($line -match '^-{3,}$') { continue }

        # 列之间可能只剩 1 个空格（某列正好占满宽度），所以从右往左按空白切：
        # 依次是 Available、Version、Id，剩下前面的全部是 Name。
        $tokens = @($line -split '\s+')
        if ($tokens.Count -lt 4) { continue }

        $source = $SourceHint
        $sourceColumn = 0
        $last = $tokens[$tokens.Count - 1]
        if ($last -in @('winget', 'msstore', 'winget-font')) {
            $source = $last
            $sourceColumn = 1
        }
        if ($tokens.Count -lt (4 + $sourceColumn)) { continue }

        $available = $tokens[$tokens.Count - 1 - $sourceColumn]
        $version = $tokens[$tokens.Count - 2 - $sourceColumn]
        $id = $tokens[$tokens.Count - 3 - $sourceColumn]
        $nameCount = $tokens.Count - 3 - $sourceColumn
        if ($nameCount -lt 1) { continue }
        $name = (@($tokens[0..($nameCount - 1)]) -join ' ').Trim()
        if (-not $id -or $id -eq 'Id') { continue }
        if ($id -notmatch '^[A-Za-z0-9._+~\-]+$') { continue }
        if ($available -match ':$' -or $version -match ':$') { continue }

        $rows.Add([pscustomobject]@{
            Name = $name
            Id = $id
            Version = $version
            Available = $available
            Source = $source
        })
    }
    return $rows
}

function Get-UpgradeRows {
    param([string[]]$SourceList, [bool]$IncludeUnknown)
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($source in $SourceList) {
        $arguments = @(
            'upgrade',
            '--source', $source,
            '--accept-source-agreements',
            '--disable-interactivity'
        )
        if ($IncludeUnknown) { $arguments += '--include-unknown' }

        $run = Invoke-WingetProcess -Arguments $arguments -TimeoutSeconds 300 -Label "list-$source"
        if ($run.TimedOut) {
            $script:ListErrors.Add("$source 列表查询超时")
            continue
        }
        Write-RawOutput -Text $run.Output -Title "winget upgrade --source $source"
        if ($run.ExitCode -ne 0) {
            $hex = Format-ExitCode $run.ExitCode
            $script:ListErrors.Add("$source 列表查询返回 $hex")
            Write-Log "列表查询返回 $hex（$source），继续尝试解析已有输出" 'WARN'
        }
        if ($run.Output -match '(?im)^\s*Failed in attempting to update the source:') {
            Write-Log "$source 源索引自动刷新失败，仅使用现有索引（已忽略该提示行）" 'WARN'
        }
        $parsed = Parse-UpgradeTable -Text $run.Output -SourceHint $source
        Write-Log "$source：$($parsed.Count) 个可更新包（耗时 $($run.Seconds)s）"
        foreach ($row in $parsed) { $rows.Add($row) }
    }
    return $rows
}

function Test-Excluded {
    param($Package, [string[]]$Patterns)
    foreach ($pattern in $Patterns) {
        if ([string]::IsNullOrWhiteSpace($pattern)) { continue }
        $p = $pattern.Trim()
        if ($Package.Id -like $p -or $Package.Name -like $p) { return $p }
    }
    return $null
}

function Get-PackageUpgradeArguments {
    param($Package, [bool]$IncludeUnknown, [bool]$Silent)
    $arguments = @(
        'upgrade',
        '--id', $Package.Id,
        '--exact',
        '--source', $Package.Source,
        '--accept-source-agreements',
        '--accept-package-agreements',
        '--disable-interactivity'
    )
    if ($IncludeUnknown) { $arguments += '--include-unknown' }
    if ($Silent -and $Package.Source -eq 'winget') { $arguments += '--silent' }
    return $arguments
}

function Invoke-PackageUpgrade {
    param($Package, [int]$TimeoutSeconds, [bool]$IncludeUnknown, [bool]$Silent)
    $arguments = @(Get-PackageUpgradeArguments -Package $Package -IncludeUnknown $IncludeUnknown -Silent $Silent)
    return Invoke-WingetProcess -Arguments $arguments -TimeoutSeconds $TimeoutSeconds -Label ("upgrade:" + $Package.Id)
}

# ---------------------------------------------------------------------------
# 结果通知
# ---------------------------------------------------------------------------
function Add-ResultLine {
    param($Lines, $Result)
    $name = [string]$Result.Name
    if ($name.Length -gt 60) { $name = $name.Substring(0, 57) + '...' }
    switch ($Result.Status) {
        'success' { $Lines.Add("✅ $name  $($Result.Version) → $($Result.Available)") }
        'failed' { $Lines.Add("❌ $name：$($Result.Detail)") }
        'manual' { $Lines.Add("⚠ $name：需手动重装（$($Result.Detail)）") }
        'timeout' { $Lines.Add("⏱ $name：$($Result.Detail)") }
        'noop' { $Lines.Add("ℹ $name：$($Result.Detail)") }
        'excluded' { $Lines.Add("⏭ $name：命中排除规则 $($Result.Detail)") }
        'available' { $Lines.Add("🔎 $name  $($Result.Version) → $($Result.Available)") }
        'deferred' { $Lines.Add("⏸ $name：$($Result.Detail)") }
    }
}

function New-ResultMessage {
    param([bool]$FatalRun, [string]$FatalMessage)
    $counts = Get-ResultCounts
    $lines = [System.Collections.Generic.List[string]]::new()
    $lines.Add('【DSH 自动更新】' + (Get-Date -Format 'yyyy-MM-dd HH:mm'))
    if ($script:DryRun) { $lines.Add('模式：只检测，未安装（试运行）') }
    $scope = ($script:Sources -join ' + ')
    if ($script:IncludeUnknown) { $scope += '（含未知版本）' }
    $lines.Add("范围：$scope")

    if ($FatalRun) {
        $lines.Add('状态：运行失败')
        if ($FatalMessage) { $lines.Add('原因：' + $FatalMessage) }
    } else {
        $summary = "结果：成功 $($counts.success) · 失败 $($counts.failed) · 超时 $($counts.timeout)"
        if ($script:DryRun) {
            $summary += " · 可更新 $($counts.available)"
        } else {
            $summary += " · 无需更新 $($counts.noop)"
        }
        if ($counts.manual -gt 0) { $summary += " · 需手动 $($counts.manual)" }
        if ($counts.knownManual -gt 0) { $summary += " · 已静音 $($counts.knownManual)" }
        if ($counts.excluded -gt 0) { $summary += " · 排除 $($counts.excluded)" }
        if ($counts.deferred -gt 0) { $summary += " · 未执行 $($counts.deferred)" }
        $lines.Add($summary)
    }

    $knownManualCount = $counts.knownManual
    $visibleResults = @($script:Results | Where-Object { $_.Status -ne 'known-manual' })
    $rank = @{ failed = 0; timeout = 1; manual = 2; success = 3; available = 4; noop = 5; excluded = 6; deferred = 7 }
    $ordered = @($visibleResults | Sort-Object @{ Expression = { if ($rank.ContainsKey($_.Status)) { $rank[$_.Status] } else { 9 } } }, Name)
    if ($ordered.Count -eq 0) {
        if ($knownManualCount -gt 0) {
            $lines.Add('本次没有新的可自动升级项。')
        } else {
            $lines.Add('本次没有检测到可更新的软件。')
        }
    } else {
        $shown = @($ordered | Select-Object -First 25)
        foreach ($result in $shown) { Add-ResultLine -Lines $lines -Result $result }
        if ($ordered.Count -gt $shown.Count) {
            $lines.Add("…另有 $($ordered.Count - $shown.Count) 项，见日志")
        }
    }
    if ($knownManualCount -gt 0) {
        $knownItems = @($script:Results | Where-Object { $_.Status -eq 'known-manual' })
        $knownText = (@(
            $knownItems | Select-Object -First 8 | ForEach-Object {
                "$($_.Name) $($_.Version)→$($_.Available)"
            }
        ) -join '；')
        if ($knownItems.Count -gt 8) { $knownText += '；…' }
        $lines.Add("🔇 仍需手动 $($knownManualCount) 个（版本未变）：$knownText")
    }

    if ($script:ListErrors.Count -gt 0) {
        $lines.Add('⚠ 列举异常：' + (($script:ListErrors | Select-Object -First 2) -join '；'))
    }
    $lines.Add("日志：$($script:LogFile)")

    $message = ($lines -join "`n")
    if ($message.Length -gt 1800) {
        $message = $message.Substring(0, 1750).TrimEnd() + "`n…（已截断，完整内容见日志）"
    }
    return $message
}

function Get-BridgeState {
    $statePath = Join-Path $script:BridgeDir '.state\wechat-bridge.json'
    if (-not (Test-Path -LiteralPath $statePath)) { return $null }
    try { return (Get-Content -LiteralPath $statePath -Raw -Encoding utf8 | ConvertFrom-Json) } catch { return $null }
}

function Get-WeChatRecipient {
    $state = Get-BridgeState
    if (-not $state) { return '' }
    $paired = @($state.paired | Where-Object { $_ })
    if ($paired.Count -gt 0) { return [string]$paired[0] }
    if ($state.account -and $state.account.userId) { return [string]$state.account.userId }
    return ''
}

function Remove-PendingWeChat {
    $pending = Join-Path $script:BridgeDir '.state\outbox\winget-auto-update.json'
    if (Test-Path -LiteralPath $pending) {
        Remove-Item -LiteralPath $pending -Force -ErrorAction SilentlyContinue
        Write-Log '已清除旧的待发微信通知'
    }
}

function Queue-WeChatMessage {
    param([string]$Text)
    try {
        $to = Get-WeChatRecipient
        if (-not $to) {
            Write-Log '无法排队微信通知：桥接状态里没有已配对用户' 'WARN'
            return $false
        }
        $outbox = Join-Path $script:BridgeDir '.state\outbox'
        New-Item -ItemType Directory -Path $outbox -Force | Out-Null
        $state = Get-BridgeState
        $staleToken = ''
        if ($state -and $state.contextTokens) {
            $prop = $state.contextTokens.PSObject.Properties[$to]
            if ($prop) { $staleToken = [string]$prop.Value }
        }
        $doc = [ordered]@{
            to = $to
            text = $Text
            createdAt = (Get-Date).ToString('o')
            source = 'winget-auto-update'
            runId = $script:RunId
            staleContextToken = $staleToken
        }
        $file = Join-Path $outbox 'winget-auto-update.json'
        $doc | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $file -Encoding utf8
        Write-Log "微信直发失败，已写入待发队列：$file（下次收到微信消息时由桥接自动补发）" 'WARN'
        return $true
    } catch {
        Write-Log ('写微信待发队列失败：' + $_.Exception.Message) 'WARN'
        return $false
    }
}

function Send-WeChatText {
    param([string]$Text, [bool]$Enabled)
    if (-not $Enabled) { Write-Log '配置关闭了微信通知，跳过'; return $false }
    if ($script:SkipNotify) { Write-Log '已指定 -NoNotify，跳过微信通知'; return $false }

    $sender = Join-Path $script:BridgeDir 'send-media.mjs'
    if (-not (Test-Path -LiteralPath $sender)) {
        Write-Log "微信通知不可用：找不到 $sender" 'WARN'
        [void](Queue-WeChatMessage -Text $Text)
        return $false
    }

    $nodePath = $null
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCmd) { $nodePath = $nodeCmd.Source }
    if (-not $nodePath) {
        foreach ($candidate in @((Join-Path $env:ProgramFiles 'nodejs\node.exe'), 'C:\Program Files\nodejs\node.exe')) {
            if (Test-Path -LiteralPath $candidate) { $nodePath = $candidate; break }
        }
    }
    if (-not $nodePath) {
        Write-Log '微信通知不可用：找不到 node.exe' 'WARN'
        [void](Queue-WeChatMessage -Text $Text)
        return $false
    }

    for ($attempt = 1; $attempt -le 2; $attempt++) {
        try {
            $output = & $nodePath $sender --text $Text 2>&1
            $code = $LASTEXITCODE
            $plain = ($output | Out-String).Trim()
            if ($code -eq 0) {
                Write-Log '微信通知已发送'
                if ($plain) { Write-Log ("发送返回：" + $plain) }
                Remove-PendingWeChat
                return $true
            }
            Write-Log ("微信通知失败（第 $attempt/2 次，exit=$code）：" + $plain) 'WARN'
        } catch {
            Write-Log ("微信通知异常（第 $attempt/2 次）：" + $_.Exception.Message) 'WARN'
        }
        if ($attempt -lt 2) { Start-Sleep -Seconds 5 }
    }

    [void](Queue-WeChatMessage -Text $Text)
    return $false
}

function Remove-OldLogs {
    param([int]$RetentionDays)
    try {
        $cutoff = (Get-Date).AddDays(-1 * [Math]::Max(7, $RetentionDays))
        Get-ChildItem -LiteralPath $script:LogDir -Filter 'winget-update-*.log' -File -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -lt $cutoff } |
            Remove-Item -Force -ErrorAction SilentlyContinue
    } catch {
        Write-Log ('清理旧日志失败：' + $_.Exception.Message) 'WARN'
    }
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
$mutex = $null
$haveMutex = $false
try {
    $mutex = [System.Threading.Mutex]::new($false, 'Global\DSH-WinGet-AutoUpdate')
    try {
        $haveMutex = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
        $haveMutex = $true
    }
} catch {
    Write-Log ('创建互斥量失败，继续执行：' + $_.Exception.Message) 'WARN'
    $haveMutex = $true
}

$fatal = $null
$fatalMessage = ''
$message = ''
$notifyWhenNoUpdates = $true
$logRetentionDays = 60

if (-not $haveMutex) {
    Write-Log '已有另一个 winget 自动更新实例在运行，本次退出' 'WARN'
    $script:ExitCode = 0
} else {
    try {
        Write-Log "===== winget 自动更新开始（run $($script:RunId)）====="
        if ($script:DryRun) { Write-Log '模式：DryRun（只检测，不安装）' }

        foreach ($candidate in @('winget.exe', 'winget')) {
            $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
            if ($cmd) {
                $script:WingetPath = if ($cmd.Path) { $cmd.Path } else { $cmd.Source }
                if ($script:WingetPath) { break }
            }
        }
        if (-not $script:WingetPath) { throw '找不到 winget.exe，请确认已安装 App Installer' }
        Write-Log ("winget 路径：$($script:WingetPath)")

        if (-not (Test-Path -LiteralPath $Config)) { throw "配置文件不存在：$Config" }
        $Config = (Resolve-Path -LiteralPath $Config).Path
        $cfg = Get-Content -LiteralPath $Config -Raw -Encoding utf8 | ConvertFrom-Json
        Write-Log ("配置文件：$Config")

        $script:Sources = @(
            @(Get-ConfigValue $cfg 'sources' @('winget')) |
                Where-Object { $_ -in @('winget', 'msstore') } |
                Select-Object -Unique
        )
        if ($script:Sources.Count -eq 0) { throw '配置 sources 里没有有效来源（winget / msstore）' }
        $script:IncludeUnknown = [bool](Get-ConfigValue $cfg 'includeUnknown' $true)
        $silent = [bool](Get-ConfigValue $cfg 'silent' $true)
        $refreshSources = [bool](Get-ConfigValue $cfg 'refreshSources' $true)
        $perPackageTimeoutMinutes = [int](Get-ConfigValue $cfg 'perPackageTimeoutMinutes' 30)
        $maxRuntimeMinutes = [int](Get-ConfigValue $cfg 'maxRuntimeMinutes' 120)
        $logRetentionDays = [int](Get-ConfigValue $cfg 'logRetentionDays' 60)
        $exclude = @(Get-ConfigValue $cfg 'exclude' @())
        $script:NotifyEnabled = [bool](Get-ConfigValue $cfg 'notify' $true)
        $notifyWhenNoUpdates = [bool](Get-ConfigValue $cfg 'notifyWhenNoUpdates' $true)
        $suppressKnownManual = [bool](Get-ConfigValue $cfg 'suppressKnownManual' $true)
        $manualMap = Read-ManualMap -Path $script:ManualStatePath

        if ($perPackageTimeoutMinutes -lt 1) { $perPackageTimeoutMinutes = 1 }
        if ($maxRuntimeMinutes -lt 5) { $maxRuntimeMinutes = 5 }
        Write-Log ("来源：$($script:Sources -join ', ')；includeUnknown=$($script:IncludeUnknown)；silent=$silent；排除规则 $($exclude.Count) 条")

        if ($refreshSources) {
            # 只更新配置里启用的来源，避免去碰已弃用的 msstore（证书固定校验可能失败）。
            foreach ($source in $script:Sources) {
                Write-Log "刷新 winget 源索引（$source）…"
                $refresh = Invoke-WingetProcess -Arguments @('source', 'update', '--name', $source, '--disable-interactivity') -TimeoutSeconds 180 -Label "source-update:$source"
                Write-RawOutput -Text $refresh.Output -Title "winget source update $source"
                if ($refresh.TimedOut -or $refresh.ExitCode -ne 0) {
                    $reason = if ($refresh.TimedOut) { '超时' } else { Format-ExitCode $refresh.ExitCode }
                    Write-Log "源索引刷新失败（$source，$reason），用现有索引继续" 'WARN'
                }
            }
        }

        Write-Log '列举可更新包…'
        $rows = Get-UpgradeRows -SourceList $script:Sources -IncludeUnknown $script:IncludeUnknown

        # 同一包在多个来源出现时只保留第一个（sources 顺序优先 winget）。
        $seen = @{}
        $unique = [System.Collections.Generic.List[object]]::new()
        foreach ($row in $rows) {
            $key = $row.Id.ToLowerInvariant()
            if ($seen.ContainsKey($key)) { continue }
            $seen[$key] = $true
            $unique.Add($row)
        }
        $rows = $unique
        Write-Log "去重后共 $($rows.Count) 个可更新包"

        $onlySet = @{}
        foreach ($id in $OnlyId) {
            if (-not [string]::IsNullOrWhiteSpace($id)) { $onlySet[$id.Trim().ToLowerInvariant()] = $true }
        }

        $targets = [System.Collections.Generic.List[object]]::new()
        foreach ($row in $rows) {
            if ($onlySet.Count -gt 0 -and -not $onlySet.ContainsKey($row.Id.ToLowerInvariant())) { continue }
            $matched = Test-Excluded -Package $row -Patterns $exclude
            if ($matched) {
                Write-Log "排除：$($row.Name)（$($row.Id)）命中规则 $matched"
                $script:Results.Add([pscustomobject]@{
                    Name = $row.Name
                    Id = $row.Id
                    Version = $row.Version
                    Available = $row.Available
                    Source = $row.Source
                    Status = 'excluded'
                    Detail = "「$matched」"
                    ExitCode = $null
                    DurationSeconds = 0
                })
                continue
            }

            $key = $row.Id.ToLowerInvariant()
            $known = $manualMap[$key]
            if ($suppressKnownManual -and $known -and ([string]$known.available -eq [string]$row.Available)) {
                Write-Log "静音：$($row.Name)（$($row.Id)）上次已确认需手动重装，版本未变"
                $script:Results.Add([pscustomobject]@{
                    Name = $row.Name
                    Id = $row.Id
                    Version = $row.Version
                    Available = $row.Available
                    Source = $row.Source
                    Status = 'known-manual'
                    Detail = '版本未变，上次已提示'
                    ExitCode = $null
                    DurationSeconds = 0
                })
                continue
            }
            if ($known) { [void]$manualMap.Remove($key) }
            $targets.Add($row)
        }
        Write-Log "本次待处理 $($targets.Count) 个（排除 $((Get-ResultCounts).excluded) 个，静音 $((Get-ResultCounts).knownManual) 个）"

        if ($script:DryRun) {
            foreach ($pkg in $targets) {
                $script:Results.Add([pscustomobject]@{
                    Name = $pkg.Name
                    Id = $pkg.Id
                    Version = $pkg.Version
                    Available = $pkg.Available
                    Source = $pkg.Source
                    Status = 'available'
                    Detail = ''
                    ExitCode = $null
                    DurationSeconds = 0
                })
            }
        } else {
            $deadline = $script:StartedAt.AddMinutes($maxRuntimeMinutes)
            $index = 0
            foreach ($pkg in $targets) {
                $index++
                $now = Get-Date
                if ($now -ge $deadline) {
                    Write-Log "已达到本轮总时长上限（${maxRuntimeMinutes} 分钟），剩余包不再执行" 'WARN'
                    $script:Results.Add([pscustomobject]@{
                        Name = $pkg.Name
                        Id = $pkg.Id
                        Version = $pkg.Version
                        Available = $pkg.Available
                        Source = $pkg.Source
                        Status = 'deferred'
                        Detail = "超出本轮 ${maxRuntimeMinutes} 分钟上限，未执行"
                        ExitCode = $null
                        DurationSeconds = 0
                    })
                    continue
                }

                $remainingSeconds = [int]($deadline - $now).TotalSeconds
                $timeoutSeconds = [int][Math]::Min(
                    [Math]::Max(60, $remainingSeconds),
                    [Math]::Max(60, $perPackageTimeoutMinutes * 60)
                )
                Write-Log "[$index/$($targets.Count)] $($pkg.Name)（$($pkg.Id)）$($pkg.Version) → $($pkg.Available)"

                $run = Invoke-PackageUpgrade -Package $pkg -TimeoutSeconds $timeoutSeconds -IncludeUnknown $script:IncludeUnknown -Silent $silent
                Write-RawOutput -Text $run.Output -Title "upgrade $($pkg.Id)"
                $fallbackNote = ''
                $usedDesktopUser = $false

                if (-not $run.TimedOut -and $run.ExitCode -ne 0 -and (Test-IsCurrentProcessElevated) -and
                    ((Format-ExitCode $run.ExitCode) -eq '0x8A15007D' -or $run.Output -match '(?i)administrator context on packages installed within the user scope')) {
                    Write-Log '  管理员上下文不能升级用户级包，改用普通用户权限重试（0x8A15007D）' 'WARN'
                    try {
                        $userArguments = @(Get-PackageUpgradeArguments -Package $pkg -IncludeUnknown $script:IncludeUnknown -Silent $silent)
                        $userRun = Invoke-WingetProcessAsDesktopUser -Arguments $userArguments -TimeoutSeconds $timeoutSeconds -Label ("upgrade-user:" + $pkg.Id)
                        Write-RawOutput -Text $userRun.Output -Title "upgrade（普通用户）$($pkg.Id)"
                        $run = $userRun
                        $usedDesktopUser = $true
                    } catch {
                        $fallbackNote = '；普通用户权限重试启动失败：' + $_.Exception.Message
                        Write-Log ('  普通用户权限重试启动失败：' + $_.Exception.Message) 'WARN'
                    }
                }

                $status = 'failed'
                $detail = ''
                if ($run.TimedOut) {
                    $status = 'timeout'
                    $detail = "超过 $([Math]::Round($run.Seconds / 60, 1)) 分钟未结束，已强制结束"
                } elseif ($run.ExitCode -eq 0) {
                    if ($run.Output -match '(?i)no applicable upgrade|no newer package|already installed|已是最新') {
                        $status = 'noop'
                        $detail = '已是最新（无可应用更新）'
                    } else {
                        $status = 'success'
                        if ($usedDesktopUser) { $detail = '已用普通用户权限完成升级' }
                    }
                } elseif ($run.ExitCode -eq -1978335189) {
                    $status = 'noop'
                    $detail = '已是最新（无适用更新）'
                } elseif ((Format-ExitCode $run.ExitCode) -eq '0x8A15008E') {
                    # 新旧版本安装技术不同（例如 MSI → MSIX），winget 不能原地升级。
                    $status = 'manual'
                    $detail = '安装技术不同，需卸载旧版后重装（下次版本变化前不再重复提示）'
                } elseif ($run.Output -match 'No installed package found matching input criteria') {
                    # 列表里能看到，但 --id --exact 找不到匹配项；常见于安装技术与源清单不一致。
                    $status = 'manual'
                    $detail = 'winget 无匹配安装项，需手动重装（下次版本变化前不再重复提示）'
                } else {
                    $status = 'failed'
                    $detail = "exit $(Format-ExitCode $run.ExitCode)：$(Get-OutputTail $run.Output)$fallbackNote"
                }

                $script:Results.Add([pscustomobject]@{
                    Name = $pkg.Name
                    Id = $pkg.Id
                    Version = $pkg.Version
                    Available = $pkg.Available
                    Source = $pkg.Source
                    Status = $status
                    Detail = $detail
                    ExitCode = $run.ExitCode
                    DurationSeconds = $run.Seconds
                })

                $resultKey = $pkg.Id.ToLowerInvariant()
                if ($status -eq 'manual') {
                    $manualMap[$resultKey] = [pscustomobject]@{
                        name = $pkg.Name
                        available = $pkg.Available
                        reason = $detail
                        lastSeen = (Get-Date).ToString('o')
                    }
                } elseif ($status -in @('success', 'noop')) {
                    [void]$manualMap.Remove($resultKey)
                }

                switch ($status) {
                    'success' { Write-Log "  成功（$($run.Seconds)s）" 'OK' }
                    'noop' { Write-Log "  无需更新（$($run.Seconds)s）" }
                    'manual' { Write-Log "  需手动重装：$detail" 'WARN' }
                    'timeout' { Write-Log "  超时：$detail" 'WARN' }
                    default { Write-Log "  失败：$detail" 'ERROR' }
                }
            }

            if ($targets.Count -gt 0) {
                Write-Log '复查剩余可更新包，确认是否真的升上去了…'
                $afterRows = Get-UpgradeRows -SourceList $script:Sources -IncludeUnknown $script:IncludeUnknown
                $afterMap = @{}
                foreach ($row in $afterRows) { $afterMap[$row.Id.ToLowerInvariant()] = $row }
                foreach ($result in $script:Results) {
                    if ($result.Status -ne 'success') { continue }
                    $key = $result.Id.ToLowerInvariant()
                    if ($afterMap.ContainsKey($key)) {
                        $result.Status = 'failed'
                        $result.Detail = "命令返回成功，但复查仍有可用更新（$($afterMap[$key].Available)）"
                        Write-Log "  复查异常：$($result.Name) 仍有可用更新" 'WARN'
                    }
                }
            }

            # 只保留仍然出现在「可更新列表」里的手动项；已手动升级/卸载的自动清掉。
            $listedIds = @{}
            foreach ($row in $rows) { $listedIds[$row.Id.ToLowerInvariant()] = $true }
            foreach ($key in @($manualMap.Keys)) {
                if (-not $listedIds.ContainsKey($key)) { [void]$manualMap.Remove($key) }
            }
            Save-ManualMap -Map $manualMap -Path $script:ManualStatePath
        }
    } catch {
        $fatal = $_
        $fatalMessage = $_.Exception.Message
        Write-Log ('运行失败：' + $fatalMessage) 'ERROR'
        Write-Log ($_.ScriptStackTrace) 'ERROR'
        $script:ExitCode = 1
    }

    $counts = Get-ResultCounts
    if ($counts.failed -gt 0 -or $counts.timeout -gt 0) { $script:ExitCode = 1 }
    if ($fatal) { $script:ExitCode = 1 }

    Write-Log ("汇总：成功 $($counts.success)，失败 $($counts.failed)，超时 $($counts.timeout)，需手动 $($counts.manual)，静音 $($counts.knownManual)，无需更新 $($counts.noop)，排除 $($counts.excluded)" + $(if ($script:DryRun) { "，可更新 $($counts.available)" } else { '' }))

    $shouldNotify = $script:NotifyEnabled -and ([bool]$fatal -or $script:Results.Count -gt 0 -or $notifyWhenNoUpdates)
    $message = New-ResultMessage -FatalRun ([bool]$fatal) -FatalMessage $fatalMessage
    Write-RawOutput -Text $message -Title '微信消息内容'

    if ($shouldNotify) {
        $script:Notified = Send-WeChatText -Text $message -Enabled $script:NotifyEnabled
    } else {
        Write-Log '本次没有可更新项且 notifyWhenNoUpdates=false，不发送微信'
    }

    try {
        $summary = [ordered]@{
            runId = $script:RunId
            startedAt = $script:StartedAt.ToString('o')
            finishedAt = (Get-Date).ToString('o')
            dryRun = [bool]$script:DryRun
            fatal = ([bool]$fatal)
            fatalMessage = $fatalMessage
            counts = Get-ResultCounts
            notified = $script:Notified
            log = $script:LogFile
            results = @($script:Results | ForEach-Object {
                [ordered]@{
                    name = $_.Name
                    id = $_.Id
                    version = $_.Version
                    available = $_.Available
                    source = $_.Source
                    status = $_.Status
                    detail = $_.Detail
                }
            })
        }
        $summary | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $script:LogDir 'winget-update-last.json') -Encoding utf8
    } catch {
        Write-Log ('写状态文件失败：' + $_.Exception.Message) 'WARN'
    }

    Remove-OldLogs -RetentionDays $logRetentionDays
    Write-Log "===== 结束（exit $($script:ExitCode)，用时 $([Math]::Round(((Get-Date) - $script:StartedAt).TotalMinutes, 1)) 分钟）====="
}

if ($mutex) {
    if ($haveMutex) {
        try { $mutex.ReleaseMutex() } catch { }
    }
    try { $mutex.Dispose() } catch { }
}

exit $script:ExitCode
