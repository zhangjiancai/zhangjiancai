param(
    [ValidateSet('Quiet', 'Ultra', 'Optimized', 'Cool')]
    [string]$Mode,
    [switch]$Status
)

$ErrorActionPreference = 'Stop'
$dir = 'C:\Program Files\Dell\CommandPowerManager'
$log = 'C:\Users\zjc20\.dsh\logs\dell-thermal.log'

function Write-Log([string]$msg) {
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -Path $log -Value ("{0} {1}" -f $ts, $msg) -Encoding UTF8
}

try {
    if (-not ('DellDaCli' -as [type])) {
        Add-Type -ReferencedAssemblies @(
            (Join-Path $dir 'SmbLib.dll'),
            (Join-Path $dir 'Utilities.dll'),
            'System.Management'
        ) -TypeDefinition @'
using System;
using Dell.CommandPowerManager.Wmi;
using Dell.CommandPowerManager.AcpiWmi;
using Dell.CommandPowerManager.Utilities;

public static class DellDaCli
{
    public static string Send(ushort cls, ushort sel, uint arg1, uint arg2, bool parseThermal)
    {
        try
        {
            WmiDescriptor d = new WmiDescriptor();
            d.Initialize();
            if (!d.IsInitialized) return "ERR descriptor not initialized";
            DA_CALL_STANDARD_INTERFACE cmd = new DA_CALL_STANDARD_INTERFACE();
            cmd.Class = cls; cmd.Selector = sel; cmd.cbRes1 = 0xFFFFFFFD; cmd.cbArg1 = arg1; cmd.cbArg2 = arg2;
            byte[] sb = ByteMapper.StructToBytes(cmd);
            byte[] buf = new byte[d.BufferLength];
            Array.Copy(sb, buf, Math.Min(sb.Length, buf.Length));
            bool ok = DAInterface.ExecuteDACommand(d, ref buf);
            DA_CALL_STANDARD_INTERFACE res = ByteMapper.BytesToStruct<DA_CALL_STANDARD_INTERFACE>(buf, 0);
            string extra = "";
            if (parseThermal)
            {
                ThermalTables tt = new ThermalTables(buf);
                extra = string.Format(" err={0} feature={1} cur={2} sup={3}", tt.Error, tt.IsFeatureSupported, tt.CurrentThermalMode, tt.SupportedThermalModes);
            }
            return string.Format("ok={0} res=0x{1:X8}{2}", ok, res.cbRes1, extra);
        }
        catch (Exception ex) { return "EX " + ex.GetType().Name + ": " + ex.Message; }
    }

    public static string Set(uint mode) { return Send(17, 19, 1, mode, false); }
    public static string Get() { return Send(17, 19, 0, 0, true); }
}
'@
    }

    if ($Status) {
        $r = [DellDaCli]::Get()
        Write-Host $r
        exit 0
    }

    if (-not $Mode) { throw 'Specify -Mode or -Status' }
    $code = @{ Optimized = 1; Cool = 2; Quiet = 4; Ultra = 8 }[$Mode]
    $r = [DellDaCli]::Set([uint32]$code)
    Write-Log "set $Mode -> $r"
    if ($r -notmatch 'ok=True') { exit 1 }
    exit 0
}
catch {
    Write-Log "ERROR ${Mode}: $($_.Exception.Message)"
    exit 1
}
