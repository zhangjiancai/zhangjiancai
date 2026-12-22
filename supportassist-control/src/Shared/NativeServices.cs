using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace SupportAssistControl;

public enum ServiceRunState : uint
{
    Unknown = 0,
    Stopped = 1,
    StartPending = 2,
    StopPending = 3,
    Running = 4,
    ContinuePending = 5,
    PausePending = 6,
    Paused = 7,
}

public enum ServiceStartMode
{
    Boot = 0,
    System = 1,
    Automatic = 2,
    Manual = 3,
    Disabled = 4,
    Unknown = -1,
}

/// <summary>Small advapi32 wrapper so the tool has no PowerShell or extra NuGet dependency.</summary>
public static class NativeServices
{
    private const uint SC_MANAGER_CONNECT = 0x0001;
    private const uint SERVICE_QUERY_STATUS = 0x0004;
    private const uint SERVICE_START = 0x0010;
    private const uint SERVICE_STOP = 0x0020;
    private const uint SERVICE_CHANGE_CONFIG = 0x0002;
    private const uint SERVICE_CONTROL_STOP = 0x00000001;
    private const uint SERVICE_NO_CHANGE = 0xFFFFFFFF;
    private const int ERROR_SERVICE_ALREADY_RUNNING = 1056;
    private const int ERROR_SERVICE_NOT_ACTIVE = 1062;
    private const int ERROR_SERVICE_CANNOT_ACCEPT_CTRL = 1061;

    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_STATUS
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SERVICE_STATUS_PROCESS
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
        public uint dwProcessId;
        public uint dwServiceFlags;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "OpenSCManagerW")]
    private static extern IntPtr OpenSCManager(string? machineName, string? databaseName, uint access);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "OpenServiceW")]
    private static extern IntPtr OpenService(IntPtr scManager, string serviceName, uint access);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "ChangeServiceConfigW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ChangeServiceConfig(
        IntPtr service, uint serviceType, uint startType, uint errorControl,
        string? binaryPathName, string? loadOrderGroup, IntPtr tagId, string? dependencies,
        string? serviceStartName, string? password, string? displayName);

    [DllImport("advapi32.dll", SetLastError = true, EntryPoint = "StartServiceW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool StartService(IntPtr service, int numServiceArgs, IntPtr serviceArgVectors);

    [DllImport("advapi32.dll", SetLastError = true, EntryPoint = "ControlService")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ControlService(IntPtr service, uint control, out SERVICE_STATUS status);

    [DllImport("advapi32.dll", SetLastError = true, EntryPoint = "QueryServiceStatusEx")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryServiceStatusEx(
        IntPtr service, int infoLevel, out SERVICE_STATUS_PROCESS buffer, int bufferSize, out int bytesNeeded);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseServiceHandle(IntPtr handle);

    private static IntPtr OpenServiceHandle(string name, uint access)
    {
        IntPtr scm = OpenSCManager(null, null, SC_MANAGER_CONNECT);
        if (scm == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "无法连接 Windows 服务控制管理器");
        try
        {
            IntPtr svc = OpenService(scm, name, access);
            if (svc == IntPtr.Zero)
            {
                int err = Marshal.GetLastWin32Error();
                throw new Win32Exception(err, $"无法打开服务“{name}”：{new Win32Exception(err).Message}");
            }
            return svc;
        }
        finally
        {
            CloseServiceHandle(scm);
        }
    }

    private static SERVICE_STATUS_PROCESS QueryStatus(IntPtr service)
    {
        int size = Marshal.SizeOf<SERVICE_STATUS_PROCESS>();
        if (!QueryServiceStatusEx(service, 0, out SERVICE_STATUS_PROCESS status, size, out _))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return status;
    }

    public static ServiceRunState QueryState(string name, out uint processId)
    {
        IntPtr svc = OpenServiceHandle(name, SERVICE_QUERY_STATUS);
        try
        {
            SERVICE_STATUS_PROCESS s = QueryStatus(svc);
            processId = s.dwProcessId;
            return Enum.IsDefined(typeof(ServiceRunState), s.dwCurrentState)
                ? (ServiceRunState)s.dwCurrentState
                : ServiceRunState.Unknown;
        }
        finally
        {
            CloseServiceHandle(svc);
        }
    }

    public static ServiceStartMode GetStartMode(string name)
    {
        using RegistryKey? key = Registry.LocalMachine.OpenSubKey($@"SYSTEM\CurrentControlSet\Services\{name}");
        object? value = key?.GetValue("Start");
        if (value is int i)
            return Enum.IsDefined(typeof(ServiceStartMode), i) ? (ServiceStartMode)i : ServiceStartMode.Unknown;
        return ServiceStartMode.Unknown;
    }

    public static void SetStartMode(string name, ServiceStartMode mode)
    {
        if (mode == ServiceStartMode.Unknown)
            throw new ArgumentOutOfRangeException(nameof(mode));
        IntPtr svc = OpenServiceHandle(name, SERVICE_CHANGE_CONFIG);
        try
        {
            if (!ChangeServiceConfig(svc, SERVICE_NO_CHANGE, (uint)mode, SERVICE_NO_CHANGE,
                    null, null, IntPtr.Zero, null, null, null, null))
            {
                int err = Marshal.GetLastWin32Error();
                throw new Win32Exception(err, $"修改服务“{name}”的启动类型失败：{new Win32Exception(err).Message}");
            }
        }
        finally
        {
            CloseServiceHandle(svc);
        }
    }

    private static bool WaitForState(IntPtr service, ServiceRunState desired, TimeSpan timeout, out ServiceRunState last)
    {
        Stopwatch sw = Stopwatch.StartNew();
        last = ServiceRunState.Unknown;
        while (true)
        {
            SERVICE_STATUS_PROCESS s = QueryStatus(service);
            last = Enum.IsDefined(typeof(ServiceRunState), s.dwCurrentState)
                ? (ServiceRunState)s.dwCurrentState
                : ServiceRunState.Unknown;
            if (last == desired) return true;
            if (sw.Elapsed >= timeout) return false;
            Thread.Sleep(250);
        }
    }

    public static void Start(string name, TimeSpan timeout)
    {
        IntPtr svc = OpenServiceHandle(name, SERVICE_START | SERVICE_QUERY_STATUS);
        try
        {
            SERVICE_STATUS_PROCESS before = QueryStatus(svc);
            if (before.dwCurrentState == (uint)ServiceRunState.Running) return;
            bool started = StartService(svc, 0, IntPtr.Zero);
            int err = started ? 0 : Marshal.GetLastWin32Error();
            if (!started && err == ERROR_SERVICE_ALREADY_RUNNING) return;
            if (WaitForState(svc, ServiceRunState.Running, timeout, out ServiceRunState last))
                return;
            if (!started)
            {
                Win32Exception inner = new(err);
                throw new Win32Exception(err, $"启动服务“{name}”失败：{inner.Message}");
            }
            throw new TimeoutException($"等待服务“{name}”运行超时（当前状态：{last}）");
        }
        finally
        {
            CloseServiceHandle(svc);
        }
    }

    public static void Stop(string name, TimeSpan timeout)
    {
        IntPtr svc = OpenServiceHandle(name, SERVICE_STOP | SERVICE_QUERY_STATUS);
        try
        {
            SERVICE_STATUS_PROCESS before = QueryStatus(svc);
            if (before.dwCurrentState == (uint)ServiceRunState.Stopped) return;
            bool controlled = ControlService(svc, SERVICE_CONTROL_STOP, out SERVICE_STATUS _);
            int err = controlled ? 0 : Marshal.GetLastWin32Error();
            if (!controlled && err != ERROR_SERVICE_NOT_ACTIVE && err != ERROR_SERVICE_CANNOT_ACCEPT_CTRL)
            {
                Win32Exception inner = new(err);
                throw new Win32Exception(err, $"停止服务“{name}”失败：{inner.Message}");
            }
            if (WaitForState(svc, ServiceRunState.Stopped, timeout, out ServiceRunState last))
                return;
            if (err == ERROR_SERVICE_NOT_ACTIVE) return;
            throw new TimeoutException($"等待服务“{name}”停止超时（当前状态：{last}）");
        }
        finally
        {
            CloseServiceHandle(svc);
        }
    }
}
