using System.Diagnostics;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DeskClockHost;

/// <summary>
/// 承载时钟页面的原生窗口。
/// wallpaper 模式：窗口被塞进桌面的壁纸层（WorkerW），效果等同于动态壁纸，图标仍在它上面。
/// window 模式：普通窗口，用来调试。
/// </summary>
public sealed class ClockForm : Form
{
    private readonly WebView2 _web = new();
    private readonly string _url;
    private readonly bool _wallpaper;
    private readonly System.Windows.Forms.Timer _watchdog = new() { Interval = 5000 };
    private readonly System.Windows.Forms.Timer _retry = new() { Interval = 2500 };
    private readonly System.Windows.Forms.Timer _power = new() { Interval = 20000 };
    private readonly System.Windows.Forms.Timer _presenceTimer = new() { Interval = 15000 };
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(6) };
    private readonly NotifyIcon _tray = new();

    private IntPtr _desktopLayer = IntPtr.Zero;
    private bool _webReady;
    private int _retries;
    private int _attachFailures;
    private bool _isFallbackLayer;
    private int _upgradeAttempts;
    private bool _exiting;
    private readonly DateTime _startedAt = DateTime.UtcNow;

    public ClockForm(string url, bool wallpaper)
    {
        _url = url;
        _wallpaper = wallpaper;

        Text = "DeskClock";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.Black;
        ShowInTaskbar = false;
        MinimizeBox = false;
        MaximizeBox = false;

        var screen = Screen.PrimaryScreen ?? Screen.AllScreens[0];
        if (wallpaper)
        {
            // 先在屏幕外，挂到壁纸层之后再挪进来，避免启动瞬间闪一下
            Bounds = new Rectangle(-20000, -20000, screen.Bounds.Width, screen.Bounds.Height);
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            ShowInTaskbar = true;
            Bounds = new Rectangle(80, 80, 1280, 720);
        }

        _web.Dock = DockStyle.Fill;
        _web.DefaultBackgroundColor = Color.Black;
        Controls.Add(_web);

        _watchdog.Tick += (_, _) => EnsureAttached();
        _retry.Tick += async (_, _) =>
        {
            _retry.Stop();
            if (_webReady) await NavigateAsync();
        };

        SetupTray();

        // 桌面时钟必须一直亮着：由宿主自己持有「显示常亮」请求，
        // 比额外起一个 powershell 守护进程可靠（进程死了请求自然释放）。
        Native.KeepDisplayAwake();
        _power.Tick += (_, _) => Native.KeepDisplayAwake();
        _power.Start();

        // 把系统空闲时间上报给本地服务，供「人还在就保持亮度」使用
        _presenceTimer.Tick += (_, _) => ReportPresence();
        _presenceTimer.Start();
        ReportPresence();
    }

    private string BaseUrl()
    {
        var b = _url.EndsWith('/') ? _url : _url + "/";
        return b;
    }

    private async void ReportPresence()
    {
        try
        {
            int idle = Native.IdleSeconds();
            var json = JsonSerializer.Serialize(new { idleSeconds = idle });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await Http.PostAsync(BaseUrl() + "api/presence", content);
            _presenceFails = resp.IsSuccessStatusCode ? 0 : _presenceFails + 1;
        }
        catch
        {
            // 服务还没起来（或正在重启）时忽略，下一轮再试
            if (++_presenceFails == 5) Log("空闲上报连续失败，忽略");
        }
    }

    private int _presenceFails;

    /// <summary>壁纸模式下没有键盘焦点，托盘菜单是唯一的入口。</summary>
    private void SetupTray()
    {
        var menu = new ContextMenuStrip();

        var bright = new ToolStripMenuItem("亮度");
        void AddLevel(string text, double level)
        {
            var item = new ToolStripMenuItem(text);
            item.Click += async (_, _) => await PostOverrideAsync(level, 120);
            bright.DropDownItems.Add(item);
        }
        AddLevel("100%  白天", 1.0);
        AddLevel("60%   傍晚", 0.6);
        AddLevel("30%   夜里看", 0.3);
        AddLevel("10%   很暗", 0.1);
        AddLevel("3%    睡眠", 0.03);
        bright.DropDownItems.Add(new ToolStripSeparator());
        var auto = new ToolStripMenuItem("恢复自动（按时间表）");
        auto.Click += async (_, _) => await ClearOverrideAsync();
        bright.DropDownItems.Add(auto);

        menu.Items.Add(bright);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("打开设置…", null, (_, _) => OpenPage("config"));
        menu.Items.Add("所有页面…", null, (_, _) => OpenPage("links"));
        menu.Items.Add("连接米家…", null, (_, _) => OpenPage("mijia"));
        menu.Items.Add("手表数据…", null, (_, _) => OpenPage("watch"));
        menu.Items.Add("手机遥控页", null, (_, _) => OpenPage("remote"));
        menu.Items.Add("在浏览器里打开时钟", null, (_, _) => OpenPage(""));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, (_, _) =>
        {
            _exiting = true;
            _tray.Visible = false;
            Application.Exit();
        });

        _tray.Icon = SystemIcons.Application;
        _tray.Text = "桌面时钟";
        _tray.ContextMenuStrip = menu;
        _tray.Visible = true;
        _tray.DoubleClick += (_, _) => OpenPage("config");
    }

    /// <summary>临时亮度：minutes 到点后自动回到时间表。</summary>
    private async Task PostOverrideAsync(double level, int minutes)
    {
        try
        {
            var json = JsonSerializer.Serialize(new { level, minutes });
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            using var resp = await Http.PostAsync(BaseUrl() + "api/override", content);
            Log($"托盘设亮度 {level:P0} / {minutes} 分钟 -> {resp.StatusCode}");
        }
        catch (Exception ex)
        {
            Log("设置亮度失败: " + ex.Message);
        }
    }

    private async Task ClearOverrideAsync()
    {
        try
        {
            using var content = new StringContent("{\"clear\":true}", Encoding.UTF8, "application/json");
            using var resp = await Http.PostAsync(BaseUrl() + "api/override", content);
            Log($"恢复自动 -> {resp.StatusCode}");
        }
        catch (Exception ex)
        {
            Log("恢复自动失败: " + ex.Message);
        }
    }

    private void OpenPage(string suffix)
    {
        try
        {
            var baseUrl = _url.EndsWith('/') ? _url : _url + "/";
            Process.Start(new ProcessStartInfo(baseUrl + suffix) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            Log("打开页面失败: " + ex.Message);
        }
    }

    protected override bool ShowWithoutActivation => true;

    /// <summary>
    /// 壁纸层被 explorer 重建（RDP 重连、注销重登）时，父窗口销毁会把我们的窗口一起销毁，
    /// 进程随后退出。这里主动拉起一个替代进程，把「黑屏等看门狗」从 5 分钟缩到几秒。
    /// </summary>
    protected override void OnHandleDestroyed(EventArgs e)
    {
        base.OnHandleDestroyed(e);

        if (!_wallpaper || _exiting) return;
        if (DateTime.UtcNow - _startedAt < TimeSpan.FromSeconds(60)) return; // 启动阶段忽略

        _exiting = true;
        Log("窗口被销毁（壁纸层重建？），4 秒后拉起替代进程");

        try
        {
            var exe = Environment.ProcessPath;
            if (string.IsNullOrEmpty(exe)) return;
            // 用 cmd 延迟，等本进程退出、单实例互斥量释放后再启动
            var args = "/c timeout /t 4 /nobreak >nul & start \"\" \"" + exe + "\" \"" + _url + "\"";
            Process.Start(new ProcessStartInfo("cmd.exe", args)
            {
                CreateNoWindow = true,
                UseShellExecute = false,
            });
        }
        catch (Exception ex)
        {
            Log("拉起替代进程失败: " + ex.Message);
        }
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            if (_wallpaper)
            {
                cp.ExStyle |= Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE;
                cp.ExStyle &= ~Native.WS_EX_APPWINDOW;
            }
            return cp;
        }
    }

    protected override async void OnLoad(EventArgs e)
    {
        base.OnLoad(e);

        try
        {
            await InitWebViewAsync();
            _webReady = true;
            await NavigateAsync();
        }
        catch (Exception ex)
        {
            Log("WebView2 初始化失败: " + ex.Message);
            _retry.Start();
        }
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (!_wallpaper) return;

        // 等窗体的显示流程彻底走完再改父窗口，否则 WinForms 会把它改回去
        BeginInvoke(new Action(() =>
        {
            Attach();
            _watchdog.Start();
        }));
    }

    private async Task InitWebViewAsync()
    {
        var userData = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "DeskClock", "webview2");
        Directory.CreateDirectory(userData);

        var options = new CoreWebView2EnvironmentOptions
        {
            // 关键：壁纸层窗口在 Windows 眼里是「被遮挡的」，默认会被降频甚至停止渲染
            AdditionalBrowserArguments = string.Join(' ',
                "--disable-background-timer-throttling",
                "--disable-renderer-backgrounding",
                "--disable-backgrounding-occluded-windows",
                "--disable-features=CalculateNativeWinOcclusion,msWebOOUI,msPdfOOUI",
                "--autoplay-policy=no-user-gesture-required",
                "--disable-pinch"),
        };

        var env = await CoreWebView2Environment.CreateAsync(null, userData, options);
        await _web.EnsureCoreWebView2Async(env);

        var core = _web.CoreWebView2;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.AreDevToolsEnabled = true;

        // 渲染进程崩了就重载；浏览器进程整条挂了就没救了，
        // 主动退出宿主，交给 5 分钟一次的看门狗计划任务重新拉起。
        core.ProcessFailed += (_, e) =>
        {
            Log("WebView2 进程异常: " + e.ProcessFailedKind);
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited ||
                e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
            {
                BeginInvoke(new Action(() =>
                {
                    try
                    {
                        _web.Reload();
                    }
                    catch (Exception ex)
                    {
                        Log("重载失败: " + ex.Message);
                    }
                }));
            }
            else
            {
                BeginInvoke(new Action(() =>
                {
                    _exiting = true;
                    _tray.Visible = false;
                    Application.Exit();
                }));
            }
        };
        core.NavigationCompleted += async (_, args) =>
        {
            if (!args.IsSuccess)
            {
                Log($"导航失败: {args.WebErrorStatus}");
                _retry.Start();
            }
            else
            {
                _retries = 0;
                Log("页面已加载");
                await LogPageMetricsAsync();
            }
        };
    }

    /// <summary>把页面的真实视口/DPI 记下来，排查高 DPI 下的布局问题。</summary>
    private async Task LogPageMetricsAsync()
    {
        try
        {
            if (_web.CoreWebView2 is null) return;
            await Task.Delay(1200);
            var json = await _web.CoreWebView2.ExecuteScriptAsync(
                "JSON.stringify({metrics: window.__clock?.debug?.()," +
                " screen: [screen.width, screen.height, window.devicePixelRatio]})");
            Log("页面视口: " + json);
        }
        catch (Exception ex)
        {
            Log("读取页面视口失败: " + ex.Message);
        }
    }

    private Task NavigateAsync()
    {
        if (_web.CoreWebView2 is null) return Task.CompletedTask;
        _retries++;
        if (_retries > 200) return Task.CompletedTask;
        try
        {
            _web.CoreWebView2.Navigate(_url);
        }
        catch (Exception ex)
        {
            Log("导航异常: " + ex.Message);
            _retry.Start();
        }
        return Task.CompletedTask;
    }

    // ------------------------------------------------------------ 壁纸层

    private void Attach()
    {
        var layer = Native.FindDesktopLayer(out var why);
        if (layer == IntPtr.Zero)
        {
            Log("找不到桌面层：" + why);
            return;
        }

        if (!Native.TryReparent(Handle, layer, out var detail))
        {
            _attachFailures++;
            Log($"挂载失败（{why} 0x{layer.ToInt64():X}）：{detail}");
            if (_attachFailures >= 3)
            {
                Log("连续失败，停止尝试；退回普通窗口");
                _watchdog.Stop();
                FallToNormalWindow();
            }
            return;
        }

        _desktopLayer = layer;
        _attachFailures = 0;
        _isFallbackLayer = Native.IsFallbackLayer(why);
        if (!_isFallbackLayer) _upgradeAttempts = 0;

        // 尺寸跟着壁纸层走（父窗口的客户区），而不是跟着 Screen，避免多屏/DPI 算错
        if (!Native.GetClientRect(layer, out var rect) || rect.Right <= 0 || rect.Bottom <= 0)
        {
            var screen = Screen.PrimaryScreen ?? Screen.AllScreens[0];
            rect = new Native.RECT
            {
                Left = 0,
                Top = 0,
                Right = screen.Bounds.Width,
                Bottom = screen.Bounds.Height,
            };
        }

        Native.SetWindowPos(
            Handle,
            Native.HWND_BOTTOM,
            0,
            0,
            rect.Right - rect.Left,
            rect.Bottom - rect.Top,
            Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);

        Log($"已挂到壁纸层 {Native.ClassNameOf(layer)} 0x{layer.ToInt64():X}（{why}），尺寸 {rect.Right - rect.Left}x{rect.Bottom - rect.Top}");
    }

    private void FallToNormalWindow()
    {
        Native.SetParent(Handle, IntPtr.Zero);
        FormBorderStyle = FormBorderStyle.Sizable;
        ShowInTaskbar = true;
        var screen = Screen.PrimaryScreen ?? Screen.AllScreens[0];
        Bounds = new Rectangle(
            screen.Bounds.X + 60,
            screen.Bounds.Y + 60,
            Math.Max(640, screen.Bounds.Width - 200),
            Math.Max(400, screen.Bounds.Height - 200));
        Show();
    }

    /// <summary>explorer 重启 / 分辨率变化后父窗口会失效，需要重新挂一次。</summary>
    private void EnsureAttached()
    {
        if (!_wallpaper) return;

        // 当初只找到 Progman 兜底：真正的壁纸层随时可能被 shell 建出来，
        // 一旦出现就升级过去，否则时钟会被 WorkerW 盖住（壁纸上什么都看不到）。
        if (_isFallbackLayer)
        {
            if (_upgradeAttempts < 60)
            {
                _upgradeAttempts++;
                var better = Native.FindDesktopLayer(out var betterWhy);
                if (better != IntPtr.Zero && !Native.IsFallbackLayer(betterWhy))
                {
                    Log($"发现真正的壁纸层（{betterWhy} 0x{better.ToInt64():X}），重新挂载");
                    Attach();
                    return;
                }
            }
            else if (_upgradeAttempts == 60)
            {
                _upgradeAttempts++;
                Log("等待真正的壁纸层超时，保持 Progman 兜底（时钟可能不可见）");
            }
        }

        var parent = Native.RealParent(Handle);
        if (parent == _desktopLayer && Native.IsWindow(parent))
        {
            if (Native.GetClientRect(parent, out var rect) && rect.Right > 0 && rect.Bottom > 0)
            {
                if (Width != rect.Right || Height != rect.Bottom)
                {
                    Native.SetWindowPos(Handle, Native.HWND_BOTTOM, 0, 0, rect.Right, rect.Bottom,
                        Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);
                }
            }
            return;
        }

        Log("壁纸层失效，重新挂载");
        Attach();
    }

    private static void Log(string message)
    {
        try
        {
            var dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DeskClock");
            Directory.CreateDirectory(dir);
            File.AppendAllText(
                Path.Combine(dir, "host.log"),
                $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {message}{Environment.NewLine}");
        }
        catch
        {
            // 日志失败不影响主流程
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _watchdog.Dispose();
            _retry.Dispose();
            _power.Stop();
            _power.Dispose();
            _presenceTimer.Stop();
            _presenceTimer.Dispose();
            Native.ReleaseDisplayAwake();
            _tray.Visible = false;
            _tray.Dispose();
        }
        base.Dispose(disposing);
    }
}
