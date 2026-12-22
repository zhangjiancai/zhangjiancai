// LaunchHidden - start a program with no visible window, with real logging.
//
// Replaces the wscript + .vbs launchers used by this machine's scheduled tasks:
// Windows logs a "VBScript is scheduled for deprecation" alert every time
// wscript runs a .vbs, and VBScript will eventually be removed from Windows.
//
// Behaviour kept identical to the .vbs launchers:
//   * no window is ever created (WinExe: no console subsystem; child gets CreateNoWindow)
//   * default (--wait): waits for the child and exits with the child's exit code,
//     so Task Scheduler records the real result (the .vbs used sh.Run(cmd,0,True))
//   * --no-wait: returns 0 immediately and the child keeps running detached
//     (what run-clock.vbs did with sh.Run(cmd,0,False)). A --helper copy of this
//     exe owns the child's pipes so the child never writes into a broken pipe.
//
// Logs (so failures stay traceable later):
//   <logdir>\launcher.log    one START / DETACH / EXIT line per run
//   <logdir>\<tag>.out.log   the child's stdout+stderr, bracketed per run
// Default <logdir> = %LOCALAPPDATA%\LaunchHidden (override with --logdir=).
//
// Usage:
//   LaunchHidden.exe --tag=<name> [--cwd=<dir>] [--logdir=<dir>] [--no-wait] [--] <program> [args...]
//
// Exit codes: the child's code, or 64 usage, 66 bad cwd, 70 could not start.

using System.Diagnostics;
using System.Text;

namespace LaunchHidden;

internal static class Program
{
    private const int ExitUsage = 64;
    private const int ExitBadCwd = 66;
    private const int ExitCouldNotStart = 70;
    private const long RotateBytes = 5 * 1024 * 1024;

    private static readonly object Gate = new();
    private static string _launcherLog = "";

    private static int Main(string[] args)
    {
        var tag = "";
        var cwd = "";
        var logDirOpt = "";
        var wait = true;
        var helper = false;
        var i = 0;

        for (; i < args.Length; i++)
        {
            var a = args[i];
            if (a == "--") { i++; break; }
            if (!a.StartsWith("--", StringComparison.Ordinal)) break;

            if (a.StartsWith("--tag=", StringComparison.Ordinal)) tag = a["--tag=".Length..];
            else if (a.StartsWith("--cwd=", StringComparison.Ordinal)) cwd = a["--cwd=".Length..];
            else if (a.StartsWith("--logdir=", StringComparison.Ordinal)) logDirOpt = a["--logdir=".Length..];
            else if (a == "--no-wait") wait = false;
            else if (a == "--wait") wait = true;
            else if (a == "--helper") { helper = true; wait = true; }
            else if (a is "-h" or "--help" or "/?")
            {
                Log("usage: LaunchHidden.exe --tag=<name> [--cwd=<dir>] [--logdir=<dir>] [--no-wait] [--] <program> [args...]");
                return ExitUsage;
            }
            else
            {
                Log($"unknown option: {a}");
                return ExitUsage;
            }
        }

        if (i >= args.Length)
        {
            Log("no program to launch");
            return ExitUsage;
        }

        var exe = args[i];
        var rest = args[(i + 1)..];
        if (tag.Length == 0) tag = Path.GetFileNameWithoutExtension(exe);
        tag = Sanitize(tag);

        var logDir = logDirOpt.Length > 0
            ? Environment.ExpandEnvironmentVariables(logDirOpt)
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "LaunchHidden");
        Directory.CreateDirectory(logDir);
        _launcherLog = Path.Combine(logDir, "launcher.log");

        if (cwd.Length == 0)
        {
            cwd = Path.GetDirectoryName(exe) is { Length: > 0 } d ? d : AppContext.BaseDirectory;
        }
        if (!Directory.Exists(cwd))
        {
            Log($"tag={tag} cwd does not exist: {cwd}");
            return ExitBadCwd;
        }

        // ---- detached mode: hand the job to a --helper copy and return at once ----
        if (!wait && !helper)
        {
            var self = Environment.ProcessPath;
            if (string.IsNullOrEmpty(self))
            {
                Log($"tag={tag} DETACH FAILED: no process path");
                return ExitCouldNotStart;
            }

            var helperArgs = new List<string> { "--helper", $"--tag={tag}", $"--cwd={cwd}" };
            if (logDirOpt.Length > 0) helperArgs.Add($"--logdir={logDirOpt}");
            helperArgs.Add("--");
            helperArgs.Add(exe);
            helperArgs.AddRange(rest);

            var hpsi = new ProcessStartInfo
            {
                FileName = self,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            foreach (var a in helperArgs) hpsi.ArgumentList.Add(a);

            try
            {
                var hp = Process.Start(hpsi);
                Log($"DETACH tag={tag} helper={hp?.Id.ToString() ?? "?"} exe=\"{exe}\" args=\"{string.Join(' ', rest)}\"");
                return 0;
            }
            catch (Exception ex)
            {
                Log($"tag={tag} DETACH FAILED: {ex.Message}");
                return ExitCouldNotStart;
            }
        }

        // ---- run (and, for --helper / --wait, wait) ----
        var outLog = Path.Combine(logDir, tag + ".out.log");
        RotateIfLarge(outLog);

        var psi = new ProcessStartInfo
        {
            FileName = exe,
            WorkingDirectory = cwd,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var a in rest) psi.ArgumentList.Add(a);

        var started = DateTimeOffset.Now;
        var sw = Stopwatch.StartNew();
        Process child;
        try
        {
            child = Process.Start(psi) ?? throw new InvalidOperationException("Process.Start returned null");
        }
        catch (Exception ex)
        {
            Log($"tag={tag} START FAILED exe=\"{exe}\" args=\"{string.Join(' ', rest)}\" error={ex.Message}");
            return ExitCouldNotStart;
        }

        try { child.StandardInput.Close(); } catch { /* child may have already exited */ }

        var mode = helper ? "helper" : "wait";
        AppendOut(outLog, $"===== start {started:yyyy-MM-ddTHH:mm:ss.fffzzz} tag={tag} pid={child.Id} mode={mode} exe=\"{exe}\" args=\"{string.Join(' ', rest)}\" ====={NewLine}");
        Log($"START tag={tag} pid={child.Id} mode={mode} exe=\"{exe}\" args=\"{string.Join(' ', rest)}\" cwd=\"{cwd}\"");

        var pumpOut = PumpAsync(child.StandardOutput.BaseStream, outLog);
        var pumpErr = PumpAsync(child.StandardError.BaseStream, outLog);

        child.WaitForExit();
        try { Task.WaitAll([pumpOut, pumpErr], TimeSpan.FromSeconds(5)); } catch { }
        sw.Stop();

        var code = child.ExitCode;
        var dur = sw.Elapsed.TotalSeconds.ToString("F1");
        AppendOut(outLog, $"===== exit  {DateTimeOffset.Now:yyyy-MM-ddTHH:mm:ss.fffzzz} tag={tag} pid={child.Id} code={code} dur={dur}s ====={NewLine}");
        Log($"EXIT  tag={tag} pid={child.Id} code={code} dur={dur}s");
        return code;
    }

    private static async Task PumpAsync(Stream source, string outLog)
    {
        var buffer = new byte[8192];
        try
        {
            while (true)
            {
                var n = await source.ReadAsync(buffer).ConfigureAwait(false);
                if (n <= 0) break;
                AppendOutRaw(outLog, buffer, n);
            }
        }
        catch
        {
            // a broken pipe while the child exits is normal
        }
    }

    private static void AppendOut(string outLog, string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        AppendOutRaw(outLog, bytes, bytes.Length);
    }

    private static void AppendOutRaw(string outLog, byte[] bytes, int count)
    {
        lock (Gate)
        {
            try
            {
                using var fs = new FileStream(outLog, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
                fs.Write(bytes, 0, count);
                fs.Flush();
            }
            catch
            {
                // logging must never break the launch
            }
        }
    }

    private static void RotateIfLarge(string path)
    {
        try
        {
            var fi = new FileInfo(path);
            if (fi.Exists && fi.Length > RotateBytes)
            {
                var old = path + ".1";
                if (File.Exists(old)) File.Delete(old);
                File.Move(path, old);
            }
        }
        catch
        {
            // ignore
        }
    }

    private static void Log(string message)
    {
        var line = $"{DateTimeOffset.Now:yyyy-MM-ddTHH:mm:ss.fffzzz} {message}{NewLine}";
        lock (Gate)
        {
            try
            {
                if (_launcherLog.Length > 0) RotateIfLarge(_launcherLog);
                File.AppendAllText(_launcherLog, line, Encoding.UTF8);
            }
            catch
            {
                // nothing else we can do without a console
            }
        }
    }

    private static string Sanitize(string name)
    {
        var sb = new StringBuilder(name.Length);
        foreach (var c in name)
        {
            sb.Append(char.IsLetterOrDigit(c) || c is '-' or '_' or '.' ? c : '_');
        }
        return sb.Length == 0 ? "launch" : sb.ToString();
    }

    private static string NewLine => Environment.NewLine;
}
