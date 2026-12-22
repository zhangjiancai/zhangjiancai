namespace SupportAssistControl.Gui;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        try { Application.SetDefaultFont(new Font("Microsoft YaHei UI", 9F)); } catch { }

        using Mutex mutex = new(true, @"Local\SupportAssistControl.Gui", out bool isFirstInstance);
        if (!isFirstInstance)
        {
            MessageBox.Show(
                "SupportAssist 开关已经在运行。\n请在任务栏或 Alt+Tab 中切换到已打开的窗口。",
                "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        Application.Run(new MainForm());
        GC.KeepAlive(mutex);
    }
}
