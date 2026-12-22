using System.Drawing.Drawing2D;

namespace SupportAssistControl.Gui;

internal static class UiGeometry
{
    public static GraphicsPath RoundRect(RectangleF rect, float radius)
    {
        GraphicsPath path = new();
        float d = Math.Max(1f, radius * 2f);
        if (d > rect.Width) d = rect.Width;
        if (d > rect.Height) d = rect.Height;
        path.AddArc(rect.X, rect.Y, d, d, 180, 90);
        path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
        path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
        path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }
}

/// <summary>White rounded card with a faint border, painted without any external library.</summary>
internal sealed class RoundedPanel : Panel
{
    public int CornerRadius { get; set; } = 16;
    public Color FillColor { get; set; } = Color.White;
    public Color BorderColor { get; set; } = Color.FromArgb(228, 234, 242);

    public RoundedPanel()
    {
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.UserPaint | ControlStyles.ResizeRedraw | ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.Transparent;
    }

    protected override void OnPaintBackground(PaintEventArgs e)
    {
        Color canvas = Parent?.BackColor ?? Color.FromArgb(244, 247, 251);
        e.Graphics.Clear(canvas);
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        float scale = DeviceDpi / 96f;
        RectangleF rect = new(0.6f, 0.6f, Width - 1.2f, Height - 1.2f);
        using GraphicsPath path = UiGeometry.RoundRect(rect, CornerRadius * scale);
        using SolidBrush fill = new(FillColor);
        using Pen border = new(BorderColor, 1.1f);
        e.Graphics.FillPath(fill, path);
        e.Graphics.DrawPath(border, path);
    }
}

/// <summary>Flat, rounded primary button with hover / pressed / disabled states.</summary>
internal sealed class RoundedButton : Button
{
    private bool _hover;
    private bool _pressed;
    public int CornerRadius { get; set; } = 13;
    public Color NormalColor { get; set; } = Color.FromArgb(11, 107, 194);
    public Color HoverColor { get; set; } = Color.FromArgb(9, 94, 172);
    public Color PressedColor { get; set; } = Color.FromArgb(8, 78, 143);
    public Color DisabledColor { get; set; } = Color.FromArgb(170, 181, 195);

    public RoundedButton()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.Selectable, true);
        FlatStyle = FlatStyle.Flat;
        FlatAppearance.BorderSize = 0;
        UseVisualStyleBackColor = false;
        Cursor = Cursors.Hand;
        TabStop = true;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        Graphics g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        Color fill = !Enabled ? DisabledColor : _pressed ? PressedColor : _hover ? HoverColor : NormalColor;
        float scale = DeviceDpi / 96f;
        RectangleF rect = new(0.6f, 0.6f, Width - 1.2f, Height - 1.2f);
        using GraphicsPath path = UiGeometry.RoundRect(rect, CornerRadius * scale);
        using SolidBrush brush = new(fill);
        g.FillPath(brush, path);
        TextRenderer.DrawText(g, Text, Font, ClientRectangle,
            Enabled ? ForeColor : Color.White,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine);
        if (Focused && ShowFocusCues)
        {
            Rectangle focus = Rectangle.Inflate(ClientRectangle, -5, -5);
            ControlPaint.DrawFocusRectangle(g, focus, Color.White, fill);
        }
    }

    protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
    protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { _pressed = true; Invalidate(); } base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { _pressed = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }
}
