# Build app.ico from the locally installed SupportAssist app logo.
# ASCII only; run with Windows PowerShell 5.1 (System.Drawing).
param(
    [string]$Source = 'C:\Program Files\WindowsApps\Dell.SupportAssistforPCs_5.1.1.3567_x64__18ctm2993j0dg\Assets\SAAppIcon_400x400.png',
    [string]$Output = (Join-Path $PSScriptRoot '..\src\Gui\app.ico')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$code = @'
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Collections.Generic;
public static class IconMaker {
  public static void Build(string src, string outPath) {
    int[] sizes = {16,24,32,48,64,128,256};
    var pngs = new List<byte[]>();
    using (var source = new Bitmap(src)) {
      foreach (int s in sizes) {
        using (var bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb)) {
          using (var g = Graphics.FromImage(bmp)) {
            g.Clear(Color.Transparent);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.DrawImage(source, new Rectangle(0, 0, s, s));
          }
          using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); pngs.Add(ms.ToArray()); }
        }
      }
    }
    using (var fs = File.Create(outPath)) using (var w = new BinaryWriter(fs)) {
      w.Write((ushort)0); w.Write((ushort)1); w.Write((ushort)sizes.Length);
      int offset = 6 + 16 * sizes.Length;
      for (int i = 0; i < sizes.Length; i++) {
        w.Write((byte)(sizes[i] == 256 ? 0 : sizes[i]));
        w.Write((byte)(sizes[i] == 256 ? 0 : sizes[i]));
        w.Write((byte)0); w.Write((byte)0);
        w.Write((ushort)1); w.Write((ushort)32);
        w.Write((uint)pngs[i].Length); w.Write((uint)offset);
        offset += pngs[i].Length;
      }
      foreach (var p in pngs) w.Write(p);
    }
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing
$resolved = [IO.Path]::GetFullPath($Output)
[IconMaker]::Build($Source, $resolved)
$ico = New-Object System.Drawing.Icon($resolved, 32, 32)
Write-Host ("ICO written: {0} ({1} bytes, {2}x{3})" -f $resolved, (Get-Item $resolved).Length, $ico.Width, $ico.Height)
