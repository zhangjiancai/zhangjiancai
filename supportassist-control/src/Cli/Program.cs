using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using SupportAssistControl;

internal sealed class InlineProgress(Action<string> report) : IProgress<string>
{
    public void Report(string value) => report(value);
}

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private static int Main(string[] args)
    {
        try { Console.OutputEncoding = new UTF8Encoding(false); } catch { }
        string command = args.Length == 0 ? "status" : args[0].ToLowerInvariant();
        bool json = args.Skip(1).Any(a => a.Equals("--json", StringComparison.OrdinalIgnoreCase));
        bool noLaunch = args.Skip(1).Any(a => a.Equals("--no-launch", StringComparison.OrdinalIgnoreCase));
        bool watch = args.Skip(1).Any(a => a.Equals("--watch", StringComparison.OrdinalIgnoreCase));

        if (command is "help" or "-h" or "--help" or "/?")
        {
            PrintHelp();
            return 0;
        }

        try
        {
            switch (command)
            {
                case "status":
                    PrintStatus(SupportAssistSession.GetStatus(), json);
                    return 0;
                case "on":
                case "enable":
                    return RunOn(json, noLaunch, watch);
                case "off":
                case "disable":
                    return RunOff(json);
                case "watch":
                    return WatchForExit(json);
                default:
                    Console.Error.WriteLine("未知命令：" + command);
                    PrintHelp();
                    return 64;
            }
        }
        catch (Exception ex)
        {
            AppLog.Write("CLI 失败：" + ex);
            if (json)
                Console.WriteLine(JsonSerializer.Serialize(new { error = ex.Message }, JsonOptions));
            else
                Console.Error.WriteLine("错误：" + ex.Message);
            return 1;
        }
    }

    private static void PrintHelp()
    {
        Console.WriteLine("sa-ctl — Dell SupportAssist 按需控制 CLI");
        Console.WriteLine();
        Console.WriteLine("用法:");
        Console.WriteLine("  sa-ctl status [--json]             查看服务、UI 进程和当前状态");
        Console.WriteLine("  sa-ctl on [--no-launch] [--watch]  临时启用服务并打开 SupportAssist");
        Console.WriteLine("                                     --watch: 界面退出后自动停用并恢复禁用");
        Console.WriteLine("  sa-ctl off                         关闭界面、停止所有相关进程并恢复禁用");
        Console.WriteLine("  sa-ctl watch                       附加到当前使用会话，界面退出后自动停用");
        Console.WriteLine("  sa-ctl help                        显示本帮助");
        Console.WriteLine();
        Console.WriteLine("快捷方式通常无需 CLI；桌面“SupportAssist 开关”提供同样功能的窗口。");
    }

    private static string StartModeChinese(string mode) => mode switch
    {
        "disabled" => "已禁用",
        "manual" => "手动",
        "automatic" => "自动",
        _ => "未知",
    };

    private static string RunStateChinese(string state) => state switch
    {
        "stopped" => "已停止",
        "running" => "运行中",
        "startPending" => "启动中",
        "stopPending" => "停止中",
        _ => state,
    };

    private static void PrintStatus(SessionStatus s, bool json)
    {
        if (json)
        {
            Console.WriteLine(JsonSerializer.Serialize(s, JsonOptions));
            return;
        }
        Console.WriteLine($"SupportAssist：{s.StateLabel}  [{s.State}]");
        Console.WriteLine("  " + s.Summary);
        Console.WriteLine("  服务：");
        foreach (ServiceSnapshot svc in s.Services)
            Console.WriteLine($"    {svc.Name,-34} {StartModeChinese(svc.StartMode),-5} {RunStateChinese(svc.RunState)}");
        Console.WriteLine("  SupportAssistUI 进程：" + (s.UiProcessIds.Length == 0 ? "无" : string.Join(", ", s.UiProcessIds)));
        if (s.UpgradeProcesses.Length > 0)
            Console.WriteLine("  升级流程进程：" + string.Join(", ", s.UpgradeProcesses));
    }

    private static void PrintWarnings(List<string> warnings)
    {
        foreach (string warning in warnings)
            Console.Error.WriteLine("警告：" + warning);
    }

    private static int RunOn(bool json, bool noLaunch, bool watch)
    {
        IProgress<string> progress = json
            ? new InlineProgress(_ => { })
            : new InlineProgress(message => Console.WriteLine("… " + message));

        OperationResult result = SupportAssistSession.EnableAndLaunch(progress, launchUi: !noLaunch);
        if (json)
            Console.WriteLine(JsonSerializer.Serialize(result, JsonOptions));
        else
        {
            Console.WriteLine();
            PrintStatus(result.Status, false);
            if (result.CacheBytesFreed > 0)
                Console.WriteLine("  已清理上次中断的升级缓存：" + SupportAssistSession.FormatBytes(result.CacheBytesFreed));
            PrintWarnings(result.Warnings);
        }

        if (watch)
        {
            if (result.Status.State != "active")
            {
                if (!json) Console.Error.WriteLine("没有正在运行的 SupportAssist 界面，--watch 无事可做。");
                return 3;
            }
            return WatchForExit(json);
        }
        return result.Warnings.Count == 0 ? 0 : 3;
    }

    private static int RunOff(bool json)
    {
        IProgress<string> progress = json
            ? new InlineProgress(_ => { })
            : new InlineProgress(message => Console.WriteLine("… " + message));
        OperationResult result = SupportAssistSession.DisableAll(progress);
        if (json)
            Console.WriteLine(JsonSerializer.Serialize(result, JsonOptions));
        else
        {
            Console.WriteLine();
            PrintStatus(result.Status, false);
            if (result.CacheBytesFreed > 0)
                Console.WriteLine("  已清理中断的升级缓存：" + SupportAssistSession.FormatBytes(result.CacheBytesFreed));
            PrintWarnings(result.Warnings);
        }
        return result.Warnings.Count == 0 && result.Status.State == "off" ? 0 : 3;
    }

    private static int WatchForExit(bool json)
    {
        SessionStatus initial = SupportAssistSession.GetStatus();
        if (initial.State == "off")
        {
            Console.Error.WriteLine("SupportAssist 当前已关闭，无需守护。");
            return 0;
        }
        if (initial.UiProcessIds.Length == 0 && initial.Services.All(s => s.RunState != "running"))
        {
            Console.Error.WriteLine("没有正在运行的 SupportAssist 使用会话。");
            return 3;
        }

        if (!json) Console.WriteLine("守护中：关闭 SupportAssist 窗口后将自动停用并恢复禁用（Ctrl+C 可退出守护，但不改变当前状态）。");
        bool sawUi = initial.UiProcessIds.Length > 0;
        bool upgradeSeen = initial.UpgradeProcesses.Length > 0;
        bool upgradeNoticePrinted = false;
        DateTime? absentSince = null;
        DateTime? upgradeGoneSince = null;
        DateTime started = DateTime.UtcNow;

        while (true)
        {
            Thread.Sleep(500);
            SessionStatus s = SupportAssistSession.GetStatus();
            bool upgradeNow = s.UpgradeProcesses.Length > 0;
            if (upgradeNow)
            {
                upgradeSeen = true;
                upgradeGoneSince = null;
                if (!upgradeNoticePrinted && !json)
                {
                    Console.WriteLine("检测到 SupportAssist 正在升级，暂缓自动停用。");
                    upgradeNoticePrinted = true;
                }
            }
            if (s.UiProcessIds.Length > 0)
            {
                if (!sawUi && !json) Console.WriteLine("SupportAssist 界面已打开。");
                sawUi = true;
                absentSince = null;
                if (upgradeSeen && !upgradeNow)
                {
                    upgradeSeen = false;
                    upgradeNoticePrinted = false;
                }
            }
            else if (sawUi)
            {
                if (upgradeSeen)
                {
                    if (!upgradeNow)
                    {
                        upgradeGoneSince ??= DateTime.UtcNow;
                        // msiexec may be installing after the bootstrapper exits. Give the
                        // update ample time to relaunch the UI before giving up.
                        if (DateTime.UtcNow - upgradeGoneSince.Value > TimeSpan.FromSeconds(60))
                        {
                            if (!json) Console.WriteLine("升级流程已结束但界面未重新出现，执行停用清理。");
                            break;
                        }
                    }
                }
                else
                {
                    absentSince ??= DateTime.UtcNow;
                    if (DateTime.UtcNow - absentSince.Value >= TimeSpan.FromSeconds(10))
                    {
                        if (!json) Console.WriteLine("检测到 SupportAssist 界面已退出。");
                        break;
                    }
                }
            }
            else if (!sawUi && DateTime.UtcNow - started > TimeSpan.FromSeconds(15))
            {
                if (!json) Console.WriteLine("界面没有启动，执行停用清理。");
                break;
            }
        }

        IProgress<string> progress = json
            ? new InlineProgress(_ => { })
            : new InlineProgress(message => Console.WriteLine("… " + message));
        OperationResult result = SupportAssistSession.DisableAll(progress);
        if (json)
            Console.WriteLine(JsonSerializer.Serialize(result, JsonOptions));
        else
        {
            Console.WriteLine("已自动停用并恢复后台禁用。");
            PrintStatus(result.Status, false);
            PrintWarnings(result.Warnings);
        }
        return result.Warnings.Count == 0 && result.Status.State == "off" ? 0 : 3;
    }
}
