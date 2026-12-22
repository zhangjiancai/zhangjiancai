Option Explicit
' Hidden launcher for update-web-url.ps1 -Watch.
'
' start-web.ps1 spawns this vbs (through wscript) every time it actually starts a new web
' process, so the new token link is written to web-gui-url.txt / the desktop shortcut without
' any periodic scheduled task. wscript is a GUI-subsystem host: Run(..., 0, ...) creates pwsh
' with SW_HIDE from the start, so no console window is ever shown (Windows 11 would otherwise
' delegate a pwsh.exe console to Windows Terminal and flash a window).
'
' The watcher is short-lived: it exits as soon as the new link is written, or after
' update-web-url.ps1's own -WatchSeconds timeout.
'
' Usage: wscript.exe //B //nologo run-update-url-watch.vbs

Dim fso, sh, root, script, pwsh, cmd, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "update-web-url.ps1")
If Not fso.FileExists(script) Then WScript.Quit 66

pwsh = sh.ExpandEnvironmentStrings("%ProgramFiles%\PowerShell\7\pwsh.exe")
If Not fso.FileExists(pwsh) Then pwsh = "pwsh.exe"
sh.CurrentDirectory = root
cmd = """" & pwsh & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & script & """ -Watch"

On Error Resume Next
code = sh.Run(cmd, 0, True)
If Err.Number <> 0 Then WScript.Quit 67
WScript.Quit code
