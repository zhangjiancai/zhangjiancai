using System.ComponentModel;
using System.Diagnostics;
using System.Security.Principal;

namespace SupportAssistControl;

public sealed class ServiceSnapshot
{
    public string Name { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string RunState { get; set; } = "unknown";
    public string StartMode { get; set; } = "unknown";
    public int ProcessId { get; set; }
}

public sealed class SessionStatus
{
    public string State { get; set; } = "unknown";
    public string StateLabel { get; set; } = "";
    public ServiceSnapshot[] Services { get; set; } = Array.Empty<ServiceSnapshot>();
    public int[] UiProcessIds { get; set; } = Array.Empty<int>();
    public string[] UpgradeProcesses { get; set; } = Array.Empty<string>();
    public bool IsAdmin { get; set; }
    public string Summary { get; set; } = "";
}

public sealed class OperationResult
{
    public SessionStatus Status { get; set; } = new();
    public List<string> Warnings { get; set; } = new();
    public long CacheBytesFreed { get; set; }
}

public sealed record ServiceDefinition(string Name, string DisplayName);

/// <summary>
/// On-demand lifecycle for Dell SupportAssist:
///   OFF  = four Dell services stopped and disabled.
///   ON   = the three SupportAssist services temporarily Manual + running, UI launched.
/// DellClientManagementService (Dell Update backend) stays disabled because its cold
/// start takes ~85 seconds and the SupportAssist UI + hardware diagnostics work without it.
/// The three active services are forced back to Manual after startup because the Dell
/// agent likes to flip the Remediation service back to Automatic.
/// </summary>
public static class SupportAssistSession
{
    // Display order: core agent first.
    public static readonly ServiceDefinition[] Definitions =
    {
        new("SupportAssistAgent", "SupportAssist 代理"),
        new("DellTechHub", "Dell TechHub"),
        new("DellClientManagementService", "Dell 客户端管理"),
        new("Dell SupportAssist Remediation", "SupportAssist 修复"),
    };

    // Services temporarily activated for an on-demand session. ClientManagement is excluded.
    public static readonly ServiceDefinition[] OnDemandServices =
    {
        Definitions[0], Definitions[1], Definitions[3],
    };

    // Start supporting services first, then the SupportAssist agent.
    private static readonly ServiceDefinition[] StartOrder =
    {
        Definitions[1], Definitions[0], Definitions[3],
    };

    private static readonly string[] UpgradeProcessNames =
    {
        "SupportAssistUpgradeTool", "SupportAssistInstaller", "SupportAssistAppWire",
    };

    public static bool IsAdministrator()
    {
        try
        {
            using WindowsIdentity identity = WindowsIdentity.GetCurrent();
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch
        {
            return false;
        }
    }

    private static void EnsureAdministrator()
    {
        if (!IsAdministrator())
            throw new InvalidOperationException("需要管理员权限才能控制 Windows 服务。请从桌面快捷方式启动并确认 UAC 提示。");
    }

    private static IDisposable AcquireOperationLock()
    {
        Mutex mutex = new(false, @"Local\SupportAssistControl.Operation");
        try
        {
            if (!mutex.WaitOne(TimeSpan.FromSeconds(15)))
            {
                mutex.Dispose();
                throw new TimeoutException("另一个 SupportAssist 控制操作尚未结束，请稍后重试。");
            }
        }
        catch (AbandonedMutexException)
        {
            // Previous controller died while holding the lock; we now own it.
        }
        return new MutexReleaser(mutex);
    }

    private sealed class MutexReleaser(Mutex mutex) : IDisposable
    {
        public void Dispose()
        {
            try { mutex.ReleaseMutex(); } catch { }
            mutex.Dispose();
        }
    }

    private static string StateName(ServiceRunState state) => state switch
    {
        ServiceRunState.Stopped => "stopped",
        ServiceRunState.Running => "running",
        ServiceRunState.StartPending => "startPending",
        ServiceRunState.StopPending => "stopPending",
        ServiceRunState.ContinuePending => "continuePending",
        ServiceRunState.PausePending => "pausePending",
        ServiceRunState.Paused => "paused",
        _ => "unknown",
    };

    private static string ModeName(ServiceStartMode mode) => mode switch
    {
        ServiceStartMode.Disabled => "disabled",
        ServiceStartMode.Manual => "manual",
        ServiceStartMode.Automatic => "automatic",
        ServiceStartMode.System => "system",
        ServiceStartMode.Boot => "boot",
        _ => "unknown",
    };

    public static int[] GetUiProcessIds()
    {
        try
        {
            Process[] processes = Process.GetProcessesByName("SupportAssistUI");
            int[] ids;
            try { ids = processes.Select(p => p.Id).OrderBy(x => x).ToArray(); }
            finally { foreach (Process p in processes) p.Dispose(); }
            return ids;
        }
        catch
        {
            return Array.Empty<int>();
        }
    }

    public static string[] GetUpgradeProcesses()
    {
        List<string> result = new();
        foreach (string name in UpgradeProcessNames)
        {
            try
            {
                Process[] processes = Process.GetProcessesByName(name);
                try
                {
                    foreach (Process p in processes)
                        result.Add($"{p.ProcessName}({p.Id})");
                }
                finally { foreach (Process p in processes) p.Dispose(); }
            }
            catch { }
        }
        return result.ToArray();
    }

    public static SessionStatus GetStatus()
    {
        List<ServiceSnapshot> services = new();
        foreach (ServiceDefinition def in Definitions)
        {
            ServiceRunState state = ServiceRunState.Unknown;
            uint pid = 0;
            try { state = NativeServices.QueryState(def.Name, out pid); } catch { }
            ServiceStartMode mode = ServiceStartMode.Unknown;
            try { mode = NativeServices.GetStartMode(def.Name); } catch { }
            services.Add(new ServiceSnapshot
            {
                Name = def.Name,
                DisplayName = def.DisplayName,
                RunState = StateName(state),
                StartMode = ModeName(mode),
                ProcessId = checked((int)pid),
            });
        }

        int[] ui = GetUiProcessIds();
        string[] upgrades = GetUpgradeProcesses();
        bool allCoreRunning = OnDemandServices.All(def =>
            services.Any(s => s.Name == def.Name && s.RunState == "running"));
        bool anyRunning = services.Any(s => s.RunState == "running");
        bool anyNotDisabled = services.Any(s => s.StartMode != "disabled");
        bool uiPresent = ui.Length > 0;

        string stateName;
        string stateLabel;
        if (uiPresent)
        {
            if (allCoreRunning) { stateName = "active"; stateLabel = "使用中"; }
            else { stateName = "staleUi"; stateLabel = "界面在运行，但后台服务未就绪"; }
        }
        else if (anyRunning || anyNotDisabled)
        {
            stateName = "servicesOnly"; stateLabel = "后台服务未关闭";
        }
        else
        {
            stateName = "off"; stateLabel = "已关闭";
        }

        string summary;
        if (stateName == "off")
            summary = "后台服务已禁用，SupportAssist 不会自行运行。";
        else if (stateName == "active")
            summary = "SupportAssist 正在运行；界面退出后将自动停用并恢复禁用。";
        else if (stateName == "servicesOnly")
            summary = "存在已开启或未禁用的 Dell 后台服务。";
        else
            summary = "SupportAssistUI 在运行，但 SupportAssist 后台服务没有全部运行。";

        return new SessionStatus
        {
            State = stateName,
            StateLabel = stateLabel,
            Services = services.ToArray(),
            UiProcessIds = ui,
            UpgradeProcesses = upgrades,
            IsAdmin = IsAdministrator(),
            Summary = summary,
        };
    }

    private static string? TryGetPath(Process p)
    {
        try { return p.MainModule?.FileName; }
        catch { return null; }
    }

    private static string[] SensitiveRoots()
    {
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string tmp = Path.GetTempPath();
        List<string> roots = new()
        {
            Path.Combine(pf, "Dell", "SupportAssistAgent") + Path.DirectorySeparatorChar,
            Path.Combine(pf, "Dell", "TechHub") + Path.DirectorySeparatorChar,
            Path.Combine(pf, "Dell", "SARemediation") + Path.DirectorySeparatorChar,
            Path.Combine(pf, "Dell", "DTP") + Path.DirectorySeparatorChar,
            Path.Combine(pf, "Dell", "Plugins") + Path.DirectorySeparatorChar,
            Path.Combine(pf86, "Dell", "UpdateService") + Path.DirectorySeparatorChar,
            Path.Combine(tmp, "SupportAssistAgent") + Path.DirectorySeparatorChar,
            Path.Combine(pf, "WindowsApps", "Dell.SupportAssistforPCs_"),
            Path.Combine(pf, "WindowsApps", "DellInc.DellSupportAssistforPCs_"),
        };
        return roots.Select(Path.GetFullPath).ToArray();
    }

    private static bool IsSupportAssistOwnedProcess(Process p, string? path)
    {
        if (p.Id == Environment.ProcessId) return false;
        if (!string.IsNullOrEmpty(path))
        {
            foreach (string root in SensitiveRoots())
            {
                if (path.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
        }
        // Fallback for an inaccessible path: these process names belong only to SupportAssist.
        return p.ProcessName is "SupportAssistUI" or "SupportAssistUpgradeTool" or "SupportAssistInstaller";
    }

    private static bool SafeHasExited(Process p)
    {
        try { return p.HasExited; } catch { return true; }
    }

    private static void CloseUiProcesses(List<string> warnings)
    {
        Process[] ui = Process.GetProcessesByName("SupportAssistUI");
        if (ui.Length == 0) return;
        try
        {
            foreach (Process p in ui)
            {
                try { p.CloseMainWindow(); } catch { }
            }
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.Elapsed < TimeSpan.FromSeconds(3) && ui.Any(p => !SafeHasExited(p)))
                Thread.Sleep(200);
            foreach (Process p in ui)
            {
                if (SafeHasExited(p)) continue;
                AppLog.Write($"UI PID {p.Id} 未在 3 秒内退出，强制结束进程树。");
                try { p.Kill(entireProcessTree: true); p.WaitForExit(3000); } catch { }
            }
        }
        finally
        {
            foreach (Process p in ui) p.Dispose();
        }
    }

    private static void KillSupportAssistProcesses(List<string> warnings)
    {
        Process[] all = Process.GetProcesses();
        try
        {
            foreach (Process p in all)
            {
                string? path = TryGetPath(p);
                if (!IsSupportAssistOwnedProcess(p, path)) continue;
                if (SafeHasExited(p)) continue;
                AppLog.Write($"结束残留进程 {p.ProcessName} PID {p.Id} path={path ?? "?"}");
                try
                {
                    p.Kill(entireProcessTree: true);
                    if (!p.WaitForExit(3000))
                        warnings.Add($"残留进程 {p.ProcessName}（PID {p.Id}）未能在 3 秒内退出。");
                }
                catch (InvalidOperationException) { }
                catch (Win32Exception ex) { warnings.Add($"结束 {p.ProcessName}（PID {p.Id}）失败：{ex.Message}"); }
            }
        }
        finally
        {
            foreach (Process p in all) p.Dispose();
        }
    }

    public static string UpgradeCacheDirectory =>
        Path.Combine(Path.GetTempPath(), "SupportAssistAgent", "UpgradeTool");

    public static long ClearUpgradeCache()
    {
        string dir = UpgradeCacheDirectory;
        if (!Directory.Exists(dir)) return 0;
        long bytes = new DirectoryInfo(dir).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f =>
        {
            try { return f.Length; } catch { return 0L; }
        });
        Directory.Delete(dir, recursive: true);
        return bytes;
    }

    public sealed class UiPackageInfo
    {
        public string Name { get; set; } = "";
        public string Version { get; set; } = "";
        public string PackageFamilyName { get; set; } = "";
        public string AppUserModelId { get; set; } = "";
        public string LogPath { get; set; } = "";
    }

    /// <summary>
    /// SupportAssist can replace its MSIX package family during an update
    /// (for example Dell.SupportAssistforPCs → DellInc.DellSupportAssistforPCs),
    /// so the AppUserModelId is resolved from the newest installed package every time.
    /// </summary>
    public static UiPackageInfo? FindCurrentUiPackage()
    {
        try
        {
            string apps = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "WindowsApps");
            if (!Directory.Exists(apps)) return null;
            UiPackageInfo? best = null;
            Version? bestVersion = null;
            foreach (string dir in Directory.EnumerateDirectories(apps, "*SupportAssistforPCs*"))
            {
                if (!File.Exists(Path.Combine(dir, "SupportAssistUI.exe"))) continue;
                string leaf = Path.GetFileName(dir);
                string[] parts = leaf.Split('_');
                if (parts.Length < 5 || !Version.TryParse(parts[1], out Version? version)) continue;
                if (bestVersion != null && version <= bestVersion) continue;

                string family = parts[0] + "_" + parts[4];
                string appId = "App";
                try
                {
                    string manifest = Path.Combine(dir, "AppxManifest.xml");
                    if (File.Exists(manifest))
                    {
                        string text = File.ReadAllText(manifest);
                        System.Text.RegularExpressions.Match match = System.Text.RegularExpressions.Regex.Match(
                            text, "<Application\\b[^>]*?\\bId=\"([^\"]+)\"");
                        if (match.Success) appId = match.Groups[1].Value;
                    }
                }
                catch { }

                string localState = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Packages", family, "LocalState");
                bestVersion = version;
                best = new UiPackageInfo
                {
                    Name = parts[0],
                    Version = parts[1],
                    PackageFamilyName = family,
                    AppUserModelId = family + "!" + appId,
                    LogPath = Path.Combine(localState, "WinUI.log"),
                };
            }
            return best;
        }
        catch (Exception ex)
        {
            AppLog.Write("查找当前 SupportAssist UI 包失败：" + ex.Message);
            return null;
        }
    }

    private static void LaunchUi(UiPackageInfo package)
    {
        ProcessStartInfo psi = new()
        {
            FileName = "explorer.exe",
            Arguments = "shell:AppsFolder\\" + package.AppUserModelId,
            UseShellExecute = true,
        };
        using Process? p = Process.Start(psi);
        // explorer.exe is only the launcher; the real UI process is SupportAssistUI.exe.
    }

    private static long GetFileLength(string path)
    {
        try
        {
            FileInfo fi = new(path);
            return fi.Exists ? fi.Length : 0;
        }
        catch { return 0; }
    }

    private static string ReadLogDelta(string path, long offset)
    {
        try
        {
            if (!File.Exists(path)) return "";
            using FileStream fs = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (fs.Length < offset) offset = 0;
            fs.Seek(offset, SeekOrigin.Begin);
            using StreamReader reader = new(fs, System.Text.Encoding.UTF8);
            return reader.ReadToEnd();
        }
        catch { return ""; }
    }

    private static bool WaitForUiReady(UiPackageInfo package, IProgress<string>? progress, List<string> warnings)
    {
        Stopwatch overall = Stopwatch.StartNew();
        TimeSpan total = TimeSpan.FromSeconds(240);
        int attempt = 0;
        string lastFailure = "未知";

        while (overall.Elapsed < total)
        {
            attempt++;
            progress?.Report(attempt == 1
                ? "后台已启动，正在等待 SupportAssist 就绪（首次较慢）…"
                : $"后台仍在初始化，重试打开界面（第 {attempt} 次）…");
            AppLog.Write($"UI 启动尝试 #{attempt}（已等待 {overall.Elapsed.TotalSeconds:0.0}s，AppId={package.AppUserModelId}）");

            long offset = GetFileLength(package.LogPath);
            try { LaunchUi(package); }
            catch (Exception ex)
            {
                lastFailure = "无法调用应用启动器：" + ex.Message;
                AppLog.Write("UI launcher 失败：" + ex.Message);
                Thread.Sleep(3000);
                continue;
            }

            // IMPORTANT: the new UI (5.2.5+) actively polls for its service and logs
            // "Service not ready, retrying..." while the agent initializes its pipe
            // and WebSocket server. Do NOT kill it while it is making progress.
            // An earlier 22-second kill rule raced with the agent's WSS startup and
            // could leave the pipe/client half-broken. Wait for the UI's own verdict.
            bool success = false;
            string failure = "";
            bool sawProcess = false;
            DateTime started = DateTime.UtcNow;
            DateTime? firstProcessAt = null;
            DateTime lastLogChange = DateTime.UtcNow;
            int lastDeltaLength = -1;
            DateTime lastProgressAt = DateTime.MinValue;
            while (overall.Elapsed < total)
            {
                Thread.Sleep(300);
                int[] uiIds = GetUiProcessIds();
                if (uiIds.Length > 0)
                {
                    sawProcess = true;
                    firstProcessAt ??= DateTime.UtcNow;
                }

                string delta = ReadLogDelta(package.LogPath, offset);
                if (delta.Length != lastDeltaLength)
                {
                    lastDeltaLength = delta.Length;
                    lastLogChange = DateTime.UtcNow;
                }
                if (delta.Contains("Launch Info is AppIsReady") ||
                    delta.Contains("MessageCallWrapper : Initialization Complete."))
                {
                    success = true;
                    break;
                }
                if (delta.Contains("Launch Info is ServiceUnavailable") ||
                    delta.Contains("Service is not ready after stipulated time"))
                {
                    failure = "SupportAssist 报告后台尚未就绪";
                    break;
                }
                if (sawProcess && uiIds.Length == 0)
                {
                    Thread.Sleep(200);
                    string finalDelta = ReadLogDelta(package.LogPath, offset);
                    if (finalDelta.Contains("Launch Info is AppIsReady") ||
                        finalDelta.Contains("MessageCallWrapper : Initialization Complete."))
                    {
                        success = true;
                        break;
                    }
                    failure = "SupportAssistUI 在报告就绪前退出";
                    break;
                }
                if (!sawProcess && DateTime.UtcNow - started > TimeSpan.FromSeconds(15))
                {
                    failure = "没有等到 SupportAssistUI 进程";
                    break;
                }
                // A live UI normally writes a retry line every ~5 seconds while
                // waiting for its backend. Silence for 45 seconds means it is stuck.
                if (sawProcess && firstProcessAt.HasValue &&
                    DateTime.UtcNow - lastLogChange > TimeSpan.FromSeconds(45) &&
                    DateTime.UtcNow - firstProcessAt.Value > TimeSpan.FromSeconds(45))
                {
                    failure = "SupportAssistUI 超过 45 秒没有任何日志进展";
                    break;
                }
                if ((DateTime.UtcNow - lastProgressAt).TotalSeconds >= 8)
                {
                    lastProgressAt = DateTime.UtcNow;
                    progress?.Report($"正在等待 SupportAssist 就绪（已等待 {Math.Round(overall.Elapsed.TotalSeconds)} 秒）…");
                }
            }

            if (success)
            {
                AppLog.Write($"UI 就绪：第 {attempt} 次尝试成功，总耗时 {overall.Elapsed.TotalSeconds:0.0}s，包 {package.Version}");
                return true;
            }

            lastFailure = string.IsNullOrEmpty(failure)
                ? (sawProcess ? "等待界面就绪超时" : "没有等到 SupportAssistUI 进程")
                : failure;
            AppLog.Write($"UI 尝试 #{attempt} 未就绪：{lastFailure}；清理界面进程后重试。");
            try { CloseUiProcesses(warnings); } catch { }
            if (overall.Elapsed >= total) break;
            Thread.Sleep(3000);
        }

        throw new TimeoutException(
            $"SupportAssist 界面在 {total.TotalSeconds:0} 秒内没有就绪（最后一次：{lastFailure}）。这通常是首次升级/初始化尚未完成，请稍后重试。");
    }

    public static void EnforceTemporaryStartModes()
    {
        foreach (ServiceDefinition def in OnDemandServices)
            NativeServices.SetStartMode(def.Name, ServiceStartMode.Manual);
    }

    public static OperationResult EnableAndLaunch(IProgress<string>? progress = null, bool launchUi = true)
    {
        EnsureAdministrator();
        using IDisposable operationLock = AcquireOperationLock();
        OperationResult result = new();
        List<string> warnings = result.Warnings;
        SessionStatus before = GetStatus();

        if (before.State == "active")
        {
            progress?.Report("SupportAssist 已经处于开启状态。");
            result.Status = before;
            return result;
        }

        if (before.State != "off")
        {
            progress?.Report("先清理上次留下的残留状态…");
            warnings.AddRange(StopAllCore(null, clearCache: false, out _));
        }

        AppLog.Write("---- 开启请求：准备临时启用的 Dell 服务 ----");
        try
        {
            progress?.Report("清理上次中断的升级缓存…");
            try { result.CacheBytesFreed = ClearUpgradeCache(); }
            catch (Exception ex) { warnings.Add("清理升级缓存失败：" + ex.Message); }

            progress?.Report("将核心服务设为临时手动启动…");
            foreach (ServiceDefinition def in OnDemandServices)
                NativeServices.SetStartMode(def.Name, ServiceStartMode.Manual);

            foreach (ServiceDefinition def in StartOrder)
            {
                progress?.Report($"正在启动 {def.DisplayName}…");
                AppLog.Write($"启动服务 {def.Name}");
                NativeServices.Start(def.Name, TimeSpan.FromSeconds(30));
            }

            SessionStatus afterStart = GetStatus();
            ServiceSnapshot[] notRunning = afterStart.Services
                .Where(s => OnDemandServices.Any(d => d.Name == s.Name) && s.RunState != "running")
                .ToArray();
            if (notRunning.Length > 0)
                throw new InvalidOperationException("以下服务未进入运行状态：" +
                    string.Join("、", notRunning.Select(s => $"{s.Name}({s.RunState})")));

            if (launchUi)
            {
                UiPackageInfo package = FindCurrentUiPackage()
                    ?? throw new InvalidOperationException("没有找到当前用户安装的 SupportAssist 界面包。");
                WaitForUiReady(package, progress, warnings);
            }

            // Dell's agent may change Remediation back to Automatic while initializing.
            // Re-assert Manual so a reboot during a session cannot auto-start it.
            EnforceTemporaryStartModes();

            result.Status = GetStatus();
            AppLog.Write($"ON 完成：state={result.Status.State} ui={string.Join(",", result.Status.UiProcessIds)} cacheFreed={result.CacheBytesFreed}");
            return result;
        }
        catch (Exception ex)
        {
            AppLog.Write("ON 失败，开始回滚：" + ex);
            progress?.Report("开启失败，正在回滚并恢复禁用…");
            try { warnings.AddRange(StopAllCore(null, clearCache: true, out _)); } catch { }
            throw new InvalidOperationException("开启 SupportAssist 失败，已尝试停止服务并恢复禁用：" + ex.Message, ex);
        }
    }

    public static OperationResult DisableAll(IProgress<string>? progress = null, bool clearCache = true)
    {
        EnsureAdministrator();
        using IDisposable operationLock = AcquireOperationLock();
        AppLog.Write("---- 关闭请求：停止进程并恢复禁用 ----");
        List<string> warnings = StopAllCore(progress, clearCache, out long freed);
        OperationResult result = new()
        {
            Status = GetStatus(),
            Warnings = warnings,
            CacheBytesFreed = freed,
        };
        AppLog.Write($"OFF 完成：state={result.Status.State} warnings={warnings.Count} cacheFreed={freed}");
        return result;
    }

    private static bool WaitUntilStopped(string name, TimeSpan timeout)
    {
        Stopwatch sw = Stopwatch.StartNew();
        while (true)
        {
            try
            {
                if (NativeServices.QueryState(name, out _) == ServiceRunState.Stopped) return true;
            }
            catch { return true; }
            if (sw.Elapsed >= timeout) return false;
            Thread.Sleep(300);
        }
    }

    private static List<string> StopAllCore(IProgress<string>? progress, bool clearCache, out long freed)
    {
        freed = 0;
        List<string> warnings = new();

        progress?.Report("正在关闭 SupportAssist 界面…");
        CloseUiProcesses(warnings);

        progress?.Report("正在停止后台服务…");
        // Stop the agent first, then its supporting services.
        ServiceDefinition[] stopOrder = { Definitions[0], Definitions[3], Definitions[1], Definitions[2] };
        foreach (ServiceDefinition def in stopOrder)
        {
            // DellClientManagementService can take minutes to stop; don't hold the UI hostage.
            // We let the SCM request run, then end its worker process below if still pending.
            TimeSpan patience = def.Name == "DellClientManagementService"
                ? TimeSpan.FromSeconds(8)
                : TimeSpan.FromSeconds(20);
            try { NativeServices.Stop(def.Name, patience); }
            catch (Exception ex) { AppLog.Write($"停止服务 {def.Name} 未在预期内完成：{ex.Message}"); }
        }

        Thread.Sleep(300);
        progress?.Report("正在结束残留进程…");
        try { KillSupportAssistProcesses(warnings); }
        catch (Exception ex) { warnings.Add("枚举残留进程失败：" + ex.Message); }

        // A service whose worker was killed may need a few seconds to settle to Stopped.
        foreach (ServiceDefinition def in stopOrder)
        {
            try
            {
                ServiceRunState state = NativeServices.QueryState(def.Name, out _);
                if (state == ServiceRunState.Stopped) continue;
                if (state == ServiceRunState.Running)
                    NativeServices.Stop(def.Name, TimeSpan.FromSeconds(5));
                WaitUntilStopped(def.Name, TimeSpan.FromSeconds(15));
            }
            catch { }
        }

        foreach (ServiceDefinition def in stopOrder)
        {
            try
            {
                ServiceRunState state = NativeServices.QueryState(def.Name, out _);
                if (state != ServiceRunState.Stopped)
                    warnings.Add($"服务“{def.Name}”尚未停止（当前：{StateName(state)}）。");
            }
            catch (Exception ex) { warnings.Add($"检查服务“{def.Name}”状态失败：{ex.Message}"); }
        }

        progress?.Report("恢复后台服务为禁用…");
        foreach (ServiceDefinition def in Definitions)
        {
            try { NativeServices.SetStartMode(def.Name, ServiceStartMode.Disabled); }
            catch (Exception ex) { warnings.Add(ex.Message); AppLog.Write("恢复禁用失败：" + ex.Message); }
        }

        if (clearCache)
        {
            try { freed = ClearUpgradeCache(); }
            catch (Exception ex) { warnings.Add("清理中断的升级缓存失败：" + ex.Message); }
        }

        return warnings.Distinct().ToList();
    }

    public static string FormatBytes(long bytes)
    {
        if (bytes >= 1024 * 1024) return $"{bytes / 1024d / 1024d:0.0} MB";
        if (bytes >= 1024) return $"{bytes / 1024d:0.0} KB";
        return $"{bytes} B";
    }
}
