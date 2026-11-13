# Capture the desktop wallpaper layer (where the clock lives) without touching
# the windows on top. Uses PrintWindow with PW_RENDERFULLCONTENT.
# ASCII-only on purpose.

[CmdletBinding()]
param([string]$Out = '')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not $Out) { $Out = Join-Path $root 'shots\wallpaper-layer.png' }

Add-Type -AssemblyName System.Drawing
if (-not ('WallpaperCap' -as [type])) {
  Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class WallpaperCap {
  public delegate bool Proc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(Proc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string cls, string win);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L,T,R,B; }
  public static IntPtr FindByClass(string cls){
    IntPtr found = IntPtr.Zero;
    EnumWindows((h,l)=>{
      var sb=new StringBuilder(256); GetClassName(h,sb,256);
      if (sb.ToString()==cls) { found=h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static List<IntPtr> Children(IntPtr p, string cls){
    var list = new List<IntPtr>();
    IntPtr c = IntPtr.Zero;
    while (true) {
      c = FindWindowEx(p, c, cls, null);
      if (c == IntPtr.Zero) break;
      list.Add(c);
    }
    return list;
  }
}
'@
}

# Must be DPI aware. Otherwise at 200% scaling GetClientRect returns logical
# coordinates and PrintWindow renders a wrongly scaled image (hit on 2026-11-13,
# looked like the clock layout had broken).
[void][WallpaperCap]::SetProcessDPIAware()

$progman = [WallpaperCap]::FindByClass('Progman')
if ($progman -eq [IntPtr]::Zero) { throw 'Progman not found' }

$layer = [IntPtr]::Zero
foreach ($w in [WallpaperCap]::Children($progman, 'WorkerW')) {
  if ([WallpaperCap]::IsWindowVisible($w)) { $layer = $w }
}
if ($layer -eq [IntPtr]::Zero) { throw 'wallpaper WorkerW not found' }

$rect = New-Object WallpaperCap+RECT
[void][WallpaperCap]::GetClientRect($layer, [ref]$rect)
$w = $rect.R - $rect.L
$h = $rect.B - $rect.T

$bmp = New-Object System.Drawing.Bitmap $w, $h
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [WallpaperCap]::PrintWindow($layer, $hdc, 2)
$g.ReleaseHdc($hdc)
$g.Dispose()
$dir = Split-Path -Parent $Out
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

Write-Output ("captured {0}x{1} ok={2} -> {3}" -f $w, $h, $ok, $Out)
