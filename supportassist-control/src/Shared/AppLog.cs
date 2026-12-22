using System.Text;

namespace SupportAssistControl;

public static class AppLog
{
    private static readonly object Gate = new();

    public static string LogPath
    {
        get
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "SupportAssistControl");
            return Path.Combine(dir, "control.log");
        }
    }

    public static void Write(string message)
    {
        try
        {
            lock (Gate)
            {
                string path = LogPath;
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                FileInfo fi = new(path);
                if (fi.Exists && fi.Length > 2 * 1024 * 1024)
                {
                    string old = path + ".old";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(path, old);
                }
                File.AppendAllText(path,
                    $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}  {message}{Environment.NewLine}",
                    new UTF8Encoding(false));
            }
        }
        catch
        {
            // Logging must never break the control operation.
        }
    }
}
