using System.Drawing;
using System.Windows.Forms;

namespace SupportAssistControl.Gui;

internal sealed class MainForm : Form
{
    private const string FontFamilyName = "Microsoft YaHei UI";

    private static readonly Color Canvas = Color.FromArgb(244, 247, 251);
    private static readonly Color TextDark = Color.FromArgb(23, 33, 49);
    private static readonly Color TextMuted = Color.FromArgb(92, 107, 126);
    private static readonly Color TextSoft = Color.FromArgb(122, 135, 153);
    private static readonly Color AccentBlue = Color.FromArgb(11, 107, 194);
    private static readonly Color CloseColor = Color.FromArgb(190, 77, 41);
    private static readonly Color Green = Color.FromArgb(18, 132, 88);
    private static readonly Color Amber = Color.FromArgb(204, 124, 8);
    private static readonly Color SoftGray = Color.FromArgb(125, 138, 156);
    private static readonly Color Divider = Color.FromArgb(232, 237, 243);

    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 800 };

    private readonly Label _lblHeading = new();
    private readonly Label _lblTagline = new();
    private readonly Label _lblDot = new();
    private readonly Label _lblStatus = new();
    private readonly Label _lblDesc = new();
    private readonly Label _lblServicesHeading = new();
    private readonly Label _lblFooter = new();
    private readonly LinkLabel _lnkRefresh = new();
    private readonly Label[] _rowNames = new Label[SupportAssistSession.Definitions.Length];
    private readonly Label[] _rowStates = new Label[SupportAssistSession.Definitions.Length];
    private readonly RoundedPanel _statusCard = new();
    private readonly RoundedPanel _servicesCard = new();
    private readonly RoundedButton _btnPrimary = new();

    private SessionStatus _status = new();
    private bool _busy;
    private bool _sawUi;
    private bool _upgradeSeen;
    private DateTime? _upgradeGoneSince;
    private DateTime? _uiAbsentSince;
    private string? _notice;
    private bool _allowClose;

    public MainForm()
    {
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        Text = "SupportAssist 开关";
        ClientSize = new Size(500, 645);
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        MinimizeBox = true;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Canvas;
        Font = new Font(FontFamilyName, 9F);
        DoubleBuffered = true;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        BuildUi();

        Shown += (_, _) =>
        {
            RefreshFromSystem();
            _timer.Start();
        };
        _timer.Tick += OnTimerTick;
        FormClosing += OnFormClosingHandler;
        FormClosed += (_, _) => _timer.Dispose();
    }

    private static Label MakeLabel(string text, float size, FontStyle style, Color color,
        int x, int y, int w, int h, ContentAlignment align = ContentAlignment.TopLeft)
    {
        Label label = new()
        {
            Text = text,
            Font = new Font(FontFamilyName, size, style, GraphicsUnit.Point),
            ForeColor = color,
            BackColor = Color.Transparent,
            Location = new Point(x, y),
            Size = new Size(w, h),
            AutoSize = false,
            UseMnemonic = false,
            TextAlign = align,
        };
        return label;
    }

    private void BuildUi()
    {
        SuspendLayout();

        _lblHeading.Text = "SupportAssist 开关";
        _lblHeading.Font = new Font(FontFamilyName, 20F, FontStyle.Bold, GraphicsUnit.Point);
        _lblHeading.ForeColor = TextDark;
        _lblHeading.BackColor = Color.Transparent;
        _lblHeading.Location = new Point(26, 19);
        _lblHeading.Size = new Size(448, 41);
        _lblHeading.AutoSize = false;
        _lblHeading.UseMnemonic = false;

        _lblTagline.Text = "按需开启 · 用完即停 · 不让它常驻后台";
        _lblTagline.Font = new Font(FontFamilyName, 9.5F, FontStyle.Regular, GraphicsUnit.Point);
        _lblTagline.ForeColor = TextMuted;
        _lblTagline.BackColor = Color.Transparent;
        _lblTagline.Location = new Point(28, 61);
        _lblTagline.Size = new Size(446, 22);
        _lblTagline.AutoSize = false;
        _lblTagline.UseMnemonic = false;

        // ---- status card ----
        _statusCard.Location = new Point(24, 93);
        _statusCard.Size = new Size(452, 179);
        _statusCard.CornerRadius = 16;

        _lblDot.Text = "●";
        _lblDot.Font = new Font(FontFamilyName, 21F, FontStyle.Bold, GraphicsUnit.Point);
        _lblDot.ForeColor = SoftGray;
        _lblDot.BackColor = Color.Transparent;
        _lblDot.Location = new Point(21, 15);
        _lblDot.Size = new Size(34, 40);
        _lblDot.AutoSize = false;
        _lblDot.TextAlign = ContentAlignment.TopCenter;
        _lblDot.UseMnemonic = false;

        _lblStatus.Text = "正在检查状态…";
        _lblStatus.Font = new Font(FontFamilyName, 18.5F, FontStyle.Bold, GraphicsUnit.Point);
        _lblStatus.ForeColor = TextDark;
        _lblStatus.BackColor = Color.Transparent;
        _lblStatus.Location = new Point(56, 17);
        _lblStatus.Size = new Size(378, 38);
        _lblStatus.AutoSize = false;
        _lblStatus.UseMnemonic = false;

        _lblDesc.Text = "";
        _lblDesc.Font = new Font(FontFamilyName, 9.6F, FontStyle.Regular, GraphicsUnit.Point);
        _lblDesc.ForeColor = TextMuted;
        _lblDesc.BackColor = Color.Transparent;
        _lblDesc.Location = new Point(58, 58);
        // The app is DPI-aware and uses point-sized fonts; at 150% scaling this
        // holds up to four wrapped lines so long status messages are never clipped.
        _lblDesc.Size = new Size(370, 102);
        _lblDesc.AutoSize = false;
        _lblDesc.UseMnemonic = false;

        _statusCard.Controls.Add(_lblDot);
        _statusCard.Controls.Add(_lblStatus);
        _statusCard.Controls.Add(_lblDesc);

        // ---- services card ----
        _lblServicesHeading.Text = "后台服务";
        _lblServicesHeading.Font = new Font(FontFamilyName, 9.2F, FontStyle.Bold, GraphicsUnit.Point);
        _lblServicesHeading.ForeColor = TextMuted;
        _lblServicesHeading.BackColor = Color.Transparent;
        _lblServicesHeading.Location = new Point(28, 286);
        _lblServicesHeading.Size = new Size(220, 22);
        _lblServicesHeading.AutoSize = false;
        _lblServicesHeading.UseMnemonic = false;

        _lnkRefresh.Text = "刷新状态";
        _lnkRefresh.Font = new Font(FontFamilyName, 9F, FontStyle.Regular, GraphicsUnit.Point);
        _lnkRefresh.ForeColor = TextMuted;
        _lnkRefresh.LinkColor = TextMuted;
        _lnkRefresh.ActiveLinkColor = AccentBlue;
        _lnkRefresh.VisitedLinkColor = TextMuted;
        _lnkRefresh.LinkBehavior = LinkBehavior.HoverUnderline;
        _lnkRefresh.BackColor = Color.Transparent;
        _lnkRefresh.Location = new Point(382, 285);
        _lnkRefresh.Size = new Size(94, 22);
        _lnkRefresh.TextAlign = ContentAlignment.MiddleRight;
        _lnkRefresh.AutoSize = false;
        _lnkRefresh.TabStop = false;
        _lnkRefresh.LinkClicked += (_, _) => { if (!_busy) RefreshFromSystem(); };

        _servicesCard.Location = new Point(24, 311);
        _servicesCard.Size = new Size(452, 170);
        _servicesCard.CornerRadius = 16;
        for (int i = 0; i < SupportAssistSession.Definitions.Length; i++)
        {
            Label name = MakeLabel(SupportAssistSession.Definitions[i].DisplayName, 10.1F,
                FontStyle.Regular, TextDark, 22, 14 + i * 36, 240, 26,
                ContentAlignment.MiddleLeft);
            Label state = MakeLabel("—", 10F, FontStyle.Bold, SoftGray,
                230, 14 + i * 36, 200, 26, ContentAlignment.MiddleRight);
            _rowNames[i] = name;
            _rowStates[i] = state;
            _servicesCard.Controls.Add(name);
            _servicesCard.Controls.Add(state);
            if (i < SupportAssistSession.Definitions.Length - 1)
            {
                Panel line = new()
                {
                    BackColor = Divider,
                    Location = new Point(22, 44 + i * 36),
                    Size = new Size(408, 1),
                };
                _servicesCard.Controls.Add(line);
            }
        }

        // ---- primary button ----
        _btnPrimary.Location = new Point(24, 499);
        _btnPrimary.Size = new Size(452, 56);
        _btnPrimary.Font = new Font(FontFamilyName, 12.5F, FontStyle.Bold, GraphicsUnit.Point);
        _btnPrimary.ForeColor = Color.White;
        _btnPrimary.Text = "开启 SupportAssist";
        _btnPrimary.AccessibleName = "开启或关闭 SupportAssist";
        _btnPrimary.Click += async (_, _) => await OnPrimaryClickedAsync();

        _lblFooter.Text = "临时启用只启动 3 个核心服务，不随 Windows 自启。\n关闭 SupportAssist 后，自动停用并清理后台。";
        _lblFooter.Font = new Font(FontFamilyName, 8.7F, FontStyle.Regular, GraphicsUnit.Point);
        _lblFooter.ForeColor = TextSoft;
        _lblFooter.BackColor = Color.Transparent;
        _lblFooter.Location = new Point(28, 563);
        _lblFooter.Size = new Size(448, 64);
        _lblFooter.AutoSize = false;
        _lblFooter.UseMnemonic = false;

        Controls.Add(_lblHeading);
        Controls.Add(_lblTagline);
        Controls.Add(_statusCard);
        Controls.Add(_lblServicesHeading);
        Controls.Add(_lnkRefresh);
        Controls.Add(_servicesCard);
        Controls.Add(_btnPrimary);
        Controls.Add(_lblFooter);

        AcceptButton = _btnPrimary;
        ResumeLayout(false);
        PerformLayout();
    }

    private static string RunStateText(string state) => state switch
    {
        "running" => "● 运行中",
        "stopped" => "已停止",
        "startPending" => "启动中…",
        "stopPending" => "停止中…",
        "continuePending" => "继续中…",
        "pausePending" => "暂停中…",
        "paused" => "已暂停",
        _ => "未知",
    };

    private void ApplyStatus()
    {
        if (_busy) return;
        bool upgrading = _upgradeSeen || _status.UpgradeProcesses.Length > 0;
        string title;
        string desc;
        string buttonText;
        Color dot;
        Color normal = AccentBlue;
        Color hover = Color.FromArgb(9, 94, 172);
        Color pressed = Color.FromArgb(8, 78, 143);
        bool buttonEnabled = true;

        switch (_status.State)
        {
            case "active":
                if (upgrading)
                {
                    title = "使用中 · 正在升级";
                    desc = "检测到更新流程，自动停用已暂缓；\n更新结束后可手动关闭。";
                    dot = Amber;
                }
                else
                {
                    title = "使用中";
                    desc = "SupportAssist 正在运行。\n关闭窗口后自动停用并清理后台。";
                    dot = Green;
                }
                buttonText = "立即关闭并禁用";
                normal = CloseColor; hover = Color.FromArgb(166, 64, 32); pressed = Color.FromArgb(139, 51, 24);
                break;

            case "servicesOnly":
                if (upgrading)
                {
                    title = "正在更新 SupportAssist";
                    desc = "界面暂时退出，后台仍在更新。\n自动停用已暂缓，更新完成后请手动关闭。";
                    dot = Amber;
                }
                else
                {
                    title = "后台服务未关闭";
                    desc = "没检测到 SupportAssist 窗口。\n后台服务仍开着，点击下方按钮停用。";
                    dot = Amber;
                }
                buttonText = "关闭并禁用";
                normal = CloseColor; hover = Color.FromArgb(166, 64, 32); pressed = Color.FromArgb(139, 51, 24);
                break;

            case "staleUi":
                title = "检测到残留进程";
                desc = "界面在运行，但后台服务未全部就绪。\n点击下方按钮结束它并清理后台。";
                dot = Amber;
                buttonText = "清理残留进程";
                normal = CloseColor; hover = Color.FromArgb(166, 64, 32); pressed = Color.FromArgb(139, 51, 24);
                break;

            case "off":
                title = "已关闭";
                desc = _notice ?? "后台服务已禁用。\nSupportAssist 不会自行运行。\n需要时再临时开启。";
                dot = SoftGray;
                buttonText = "开启 SupportAssist";
                break;

            default:
                title = "状态未知";
                desc = "暂时无法读取 Dell 服务状态。\n请点击“刷新状态”重试。";
                dot = SoftGray;
                buttonText = "状态未知";
                buttonEnabled = false;
                break;
        }

        _lblDot.ForeColor = dot;
        _lblStatus.Text = title;
        _lblDesc.Text = desc;
        _btnPrimary.Text = buttonText;
        _btnPrimary.AccessibleName = buttonText;
        _btnPrimary.NormalColor = normal;
        _btnPrimary.HoverColor = hover;
        _btnPrimary.PressedColor = pressed;
        _btnPrimary.Enabled = buttonEnabled && !_busy;
        _btnPrimary.Invalidate();

        for (int i = 0; i < _rowNames.Length && i < _status.Services.Length; i++)
        {
            ServiceSnapshot svc = _status.Services[i];
            string text;
            Color stateColor;
            if (svc.RunState == "running")
            {
                text = RunStateText(svc.RunState);
                stateColor = Green;
            }
            else if (svc.RunState is "startPending" or "stopPending" or "continuePending" or "pausePending" or "paused")
            {
                text = RunStateText(svc.RunState);
                stateColor = Amber;
            }
            else if (svc.StartMode == "disabled")
            {
                text = (_status.State == "active" && svc.Name == "DellClientManagementService")
                    ? "保持禁用"
                    : "已禁用";
                stateColor = SoftGray;
            }
            else if (svc.StartMode == "manual")
            {
                text = "已停止 · 手动";
                stateColor = TextSoft;
            }
            else if (svc.StartMode == "automatic")
            {
                text = "未禁用 · 未运行";
                stateColor = Amber;
            }
            else
            {
                text = RunStateText(svc.RunState);
                stateColor = SoftGray;
            }
            _rowNames[i].Text = svc.DisplayName;
            _rowNames[i].ForeColor = svc.RunState == "running" ? TextDark : TextMuted;
            _rowStates[i].Text = text;
            _rowStates[i].ForeColor = stateColor;
        }

        if (_status.State == "active")
            _lblFooter.Text = "使用期间请保持本窗口运行。\n关闭 SupportAssist 后会自动停用并清理后台。";
        else
            _lblFooter.Text = "临时启用只启动 3 个核心服务，不随 Windows 自启。\n关闭 SupportAssist 后，自动停用并清理后台。";
    }

    private void BeginBusy(string title, string detail)
    {
        _busy = true;
        _timer.Stop();
        _btnPrimary.Enabled = false;
        _btnPrimary.AccessibleName = "正在处理，请稍候";
        _btnPrimary.Invalidate();
        _lnkRefresh.Enabled = false;
        _lblDot.ForeColor = Amber;
        _lblStatus.ForeColor = TextDark;
        _lblStatus.Text = title;
        _lblDesc.Text = detail;
    }

    private void EndBusy()
    {
        _busy = false;
        _lnkRefresh.Enabled = true;
        _timer.Start();
    }

    private void OnProgress(string message)
    {
        if (_busy) _lblDesc.Text = message;
    }

    private async Task OnPrimaryClickedAsync()
    {
        if (_busy) return;
        switch (_status.State)
        {
            case "off":
                await StartAsync();
                break;
            case "active":
            case "servicesOnly":
            case "staleUi":
                await StopAsync(auto: false);
                break;
            default:
                RefreshFromSystem();
                break;
        }
    }

    private async Task StartAsync()
    {
        if (_busy) return;
        _notice = null;
        _upgradeSeen = false;
        _upgradeGoneSince = null;
        _uiAbsentSince = null;
        _sawUi = false;
        BeginBusy("正在开启 SupportAssist…", "准备临时启用后台服务…");
        try
        {
            Progress<string> progress = new(OnProgress);
            OperationResult result = await Task.Run(() => SupportAssistSession.EnableAndLaunch(progress, true));
            _status = result.Status;
            _sawUi = result.Status.State == "active";
            EndBusy();
            RefreshFromSystem();
            if (result.Warnings.Count > 0)
            {
                MessageBox.Show(this, "已开启，但有以下提示：\n\n" + string.Join("\n", result.Warnings),
                    "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
        catch (Exception ex)
        {
            AppLog.Write("GUI 开启失败：" + ex);
            EndBusy();
            try { _status = SupportAssistSession.GetStatus(); } catch { }
            ApplyStatus();
            MessageBox.Show(this,
                "开启失败：\n\n" + ex.Message + "\n\n已尝试停止服务并恢复后台禁用。",
                "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private async Task<bool> StopAsync(bool auto)
    {
        if (_busy) return false;
        BeginBusy(auto ? "正在自动停用…" : "正在关闭并恢复禁用…",
            auto ? "SupportAssist 已退出，正在停止后台服务并清理残留进程…" : "正在停止后台服务并清理残留进程…");
        OperationResult? result = null;
        string? error = null;
        try
        {
            Progress<string> progress = new(OnProgress);
            result = await Task.Run(() => SupportAssistSession.DisableAll(progress, true));
        }
        catch (Exception ex)
        {
            error = ex.Message;
            AppLog.Write("GUI 关闭失败：" + ex);
        }
        EndBusy();
        _sawUi = false;
        _upgradeSeen = false;
        _upgradeGoneSince = null;
        _uiAbsentSince = null;

        if (error == null && result != null)
        {
            _status = result.Status;
            if (result.Status.State == "off")
            {
                _notice = auto
                    ? "已自动停用，后台服务已恢复禁用。"
                    : "已关闭，后台服务已恢复禁用。";
            }
            else
            {
                _notice = "清理未完全成功，请重试。";
            }
            ApplyStatus();
            if (result.Warnings.Count > 0)
            {
                MessageBox.Show(this, "关闭操作已完成，但有以下提示：\n\n" + string.Join("\n", result.Warnings),
                    "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            return result.Status.State == "off" && result.Warnings.Count == 0;
        }

        try { _status = SupportAssistSession.GetStatus(); } catch { }
        ApplyStatus();
        MessageBox.Show(this, "关闭时出错：\n\n" + error + "\n\n请点击下方按钮重试。",
            "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Error);
        return false;
    }

    private void RefreshFromSystem()
    {
        if (_busy) return;
        SessionStatus s;
        try
        {
            s = SupportAssistSession.GetStatus();
        }
        catch (Exception ex)
        {
            AppLog.Write("GUI 状态读取失败：" + ex.Message);
            return;
        }

        DateTime now = DateTime.UtcNow;
        if (s.UpgradeProcesses.Length > 0)
        {
            _upgradeSeen = true;
            _upgradeGoneSince = null;
        }
        else if (_upgradeSeen)
        {
            _upgradeGoneSince ??= now;
        }

        if (s.State == "active")
        {
            _sawUi = true;
            _uiAbsentSince = null;
            _notice = null;
            if (_upgradeSeen && _upgradeGoneSince.HasValue &&
                now - _upgradeGoneSince.Value >= TimeSpan.FromSeconds(60))
            {
                _upgradeSeen = false;
                _upgradeGoneSince = null;
            }
        }
        else if (s.State == "off" && s.UiProcessIds.Length == 0)
        {
            _sawUi = false;
            _upgradeSeen = false;
            _upgradeGoneSince = null;
            _uiAbsentSince = null;
        }
        else if (_sawUi && s.UiProcessIds.Length == 0)
        {
            if (_upgradeSeen)
            {
                _uiAbsentSince = null;
            }
            else
            {
                _uiAbsentSince ??= now;
                // Give the Dell agent a moment to relaunch its UI after a silent update.
                if (now - _uiAbsentSince.Value >= TimeSpan.FromSeconds(10))
                {
                    _status = s;
                    _ = StopAsync(auto: true);
                    return;
                }
            }
        }

        _status = s;
        ApplyStatus();
    }

    private void OnTimerTick(object? sender, EventArgs e)
    {
        if (!_busy) RefreshFromSystem();
    }

    private void OnFormClosingHandler(object? sender, FormClosingEventArgs e)
    {
        if (_allowClose) return;
        if (_busy)
        {
            e.Cancel = true;
            return;
        }
        SessionStatus current = _status;
        try { current = SupportAssistSession.GetStatus(); } catch { }
        if (current.State != "off")
        {
            DialogResult answer = MessageBox.Show(this,
                "SupportAssist 仍在运行。\n\n关闭控制窗口会先结束 SupportAssist，停止后台服务并恢复禁用。\n\n确定关闭吗？",
                "SupportAssist 开关", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes)
            {
                e.Cancel = true;
                return;
            }
            _timer.Stop();
            Cursor = Cursors.WaitCursor;
            try
            {
                OperationResult result = SupportAssistSession.DisableAll(null, clearCache: true);
                _status = result.Status;
                if (result.Status.State != "off")
                {
                    e.Cancel = true;
                    string text = "未能完全关闭 SupportAssist：\n" + (result.Warnings.Count > 0 ? string.Join("\n", result.Warnings) : result.Status.Summary);
                    MessageBox.Show(this, text + "\n\n窗口将保持打开，请点击按钮重试。",
                        "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    _timer.Start();
                    return;
                }
                if (result.Warnings.Count > 0)
                {
                    MessageBox.Show(this, "已关闭并恢复禁用，但有以下提示：\n\n" + string.Join("\n", result.Warnings),
                        "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            catch (Exception ex)
            {
                e.Cancel = true;
                _timer.Start();
                MessageBox.Show(this, "关闭失败：\n\n" + ex.Message + "\n\n窗口将保持打开，请重试。",
                    "SupportAssist 开关", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            finally
            {
                Cursor = Cursors.Default;
            }
        }
        _allowClose = true;
        _timer.Stop();
    }
}
