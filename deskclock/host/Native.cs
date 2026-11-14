using System.Runtime.InteropServices;
using System.Text;

namespace DeskClockHost;

/// <summary>桌面壁纸层所需的 Win32 调用。</summary>
internal static class Native
{
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_APPWINDOW = 0x00040000;
    public const int WS_EX_NOACTIVATE = 0x08000000;

    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_FRAMECHANGED = 0x0020;
    public const uint SWP_SHOWWINDOW = 0x0040;

    public const uint SMTO_ABORTIFHUNG = 0x0002;

    /// <summary>让 Progman 生成（或复用）承载壁纸的 WorkerW。</summary>
    public const uint WM_SPAWN_WORKER = 0x052C;

    public static readonly IntPtr HWND_BOTTOM = new(1);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr FindWindow(string? lpClassName, string? lpWindowName);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr FindWindowEx(IntPtr hwndParent, IntPtr hwndChildAfter, string? lpszClass, string? lpszWindow);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetParent(IntPtr hWndChild, IntPtr hWndNewParent);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr GetParent(IntPtr hWnd);

    /// <summary>
    /// 取真实父窗口。注意：GetParent 对非 WS_CHILD 窗口返回的是 owner，
    /// SetParent 之后必须用 GetAncestor(GA_PARENT) 才能看到新的父窗口。
    /// </summary>
    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

    public const uint GA_PARENT = 1;

    public static IntPtr RealParent(IntPtr hwnd) => GetAncestor(hwnd, GA_PARENT);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    // ---- 屏幕常亮：ES_CONTINUOUS 作用于调用线程，线程活着就一直生效 ----
    public const uint ES_CONTINUOUS = 0x80000000;
    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);

    public static void KeepDisplayAwake()
    {
        SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
    }

    public static void ReleaseDisplayAwake()
    {
        SetThreadExecutionState(ES_CONTINUOUS);
    }

    public static string ClassNameOf(IntPtr hwnd)
    {
        var sb = new StringBuilder(256);
        GetClassName(hwnd, sb, sb.Capacity);
        return sb.ToString();
    }

    /// <summary>
    /// 找桌面的「壁纸层」窗口。两种已知结构：
    ///   A. 新版 Win11：Progman 的子窗口 WorkerW（图标 SHELLDLL_DefView 也在 Progman 下，排在它前面）
    ///   B. 经典结构：Progman 之外的独立 WorkerW，紧跟在含 SHELLDLL_DefView 的那个后面
    /// </summary>
    /// <summary>0x052C 只发一次，避免每次找层都让 shell 再建一个 WorkerW。</summary>
    private static bool _spawnWorkerSent;

    public static IntPtr FindDesktopLayer(out string why)
    {
        IntPtr progman = FindWindow("Progman", null);
        if (progman == IntPtr.Zero)
        {
            why = "找不到 Progman";
            return IntPtr.Zero;
        }

        IntPtr layer = ScanWorkerW(progman, out why);
        if (layer != IntPtr.Zero) return layer;

        // 还没有 WorkerW：让 shell 建一个，然后【重新扫描】。
        // 旧代码发完 0x052C 就直接返回 Progman —— 开机自启时 shell 还没把壁纸层建好，
        // 时钟于是挂在 Progman 上，随后建出来的 WorkerW 把它整个盖住，
        // 从外面看就是「壁纸没有变成时钟」。
        bool justSent = false;
        if (!_spawnWorkerSent)
        {
            _spawnWorkerSent = true;
            justSent = true;
            SendMessageTimeout(progman, WM_SPAWN_WORKER, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 500, out _);
        }

        // 刚让 shell 建层：多等几轮再扫；否则只扫一次（调用方会周期性重试）
        int rounds = justSent ? 6 : 1;
        for (int attempt = 0; attempt < rounds; attempt++)
        {
            if (justSent) System.Threading.Thread.Sleep(250);
            layer = ScanWorkerW(progman, out why);
            if (layer != IntPtr.Zero) return layer;
        }

        why = "兜底 Progman";
        return progman;
    }

    /// <summary>只扫描真正的壁纸层（A/B 两种结构），找不到就返回 Zero。</summary>
    private static IntPtr ScanWorkerW(IntPtr progman, out string why)
    {
        // --- A. Progman 下的 WorkerW（取 z 序最后的那个，即最底层）---
        IntPtr found = IntPtr.Zero;
        IntPtr child = IntPtr.Zero;
        while (true)
        {
            child = FindWindowEx(progman, child, "WorkerW", null);
            if (child == IntPtr.Zero) break;
            if (IsWindowVisible(child)) found = child;
        }
        if (found != IntPtr.Zero)
        {
            why = "Progman 下的 WorkerW";
            return found;
        }

        // --- B. 经典结构 ---
        IntPtr workerW = IntPtr.Zero;
        EnumWindows((top, _) =>
        {
            if (FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)
            {
                IntPtr w = FindWindowEx(IntPtr.Zero, top, "WorkerW", null);
                if (w != IntPtr.Zero)
                {
                    workerW = w;
                    return false;
                }
            }
            return true;
        }, IntPtr.Zero);

        if (workerW != IntPtr.Zero)
        {
            why = "经典 WorkerW";
            return workerW;
        }

        why = string.Empty;
        return IntPtr.Zero;
    }

    /// <summary>这个层是不是 Progman 兜底（不是真正的壁纸层）。</summary>
    public static bool IsFallbackLayer(string why)
    {
        return why.StartsWith("兜底", System.StringComparison.Ordinal);
    }

    // ---- 系统空闲时间：判断人还在不在电脑前 ----
    [StructLayout(LayoutKind.Sequential)]
    public struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    /// <summary>返回距最后一次键鼠输入的秒数；拿不到就返回 0（当作在用）。</summary>
    public static int IdleSeconds()
    {
        var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
        if (!GetLastInputInfo(ref info)) return 0;

        uint now = unchecked((uint)Environment.TickCount);
        uint idleMs = unchecked(now - info.dwTime);
        if (idleMs > 0x7FFFFFFF) return 0; // TickCount 回绕，忽略
        return (int)(idleMs / 1000);
    }

    public static bool TryReparent(IntPtr hwnd, IntPtr parent, out string detail)
    {
        IntPtr prev = SetParent(hwnd, parent);
        int err = Marshal.GetLastWin32Error();
        IntPtr now = RealParent(hwnd);

        if (now == parent && parent != IntPtr.Zero)
        {
            detail = $"ok (prev=0x{prev.ToInt64():X})";
            return true;
        }

        detail = $"SetParent 无效 prev=0x{prev.ToInt64():X} now=0x{now.ToInt64():X} err={err}";
        return false;
    }
}
