using System.Diagnostics;

namespace DeskClockHost;

internal static class Program
{
    private const string MutexName = @"Local\DeskClockHost.SingleInstance";

    [STAThread]
    private static void Main(string[] args)
    {
        using var mutex = new Mutex(true, MutexName, out bool first);
        if (!first)
        {
            // 已经有一个在跑，直接退出
            return;
        }

        ApplicationConfiguration.Initialize();

        string url = "http://127.0.0.1:7781/";
        bool wallpaper = true;

        foreach (var a in args)
        {
            if (a.Equals("--window", StringComparison.OrdinalIgnoreCase) ||
                a.Equals("--mode=window", StringComparison.OrdinalIgnoreCase))
            {
                wallpaper = false;
            }
            else if (a.StartsWith("http", StringComparison.OrdinalIgnoreCase))
            {
                url = a;
            }
        }

        try
        {
            Application.Run(new ClockForm(url, wallpaper));
        }
        catch (Exception ex)
        {
            Trace.WriteLine(ex);
            throw;
        }
    }
}
