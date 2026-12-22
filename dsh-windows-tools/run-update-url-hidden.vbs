Option Explicit
' Hidden launcher for the DSH-Web-GUI-URL-Tracker scheduled task.
'
' Windows 11 delegates console windows to Windows Terminal, and "pwsh -WindowStyle Hidden"
' cannot hide that delegated window: a task that runs pwsh.exe directly flashes a console
' window every time it fires (this task runs every 2 minutes). wscript is a GUI-subsystem
' host, so Run(..., 0, ...) starts the launcher with SW_HIDE from the very beginning and no
' window is ever shown — the same pattern as run-web-hidden.vbs / run_prune_hidden.vbs.
'
' The pwsh exit code is passed through, so Task Scheduler still records a failure code.
'
' Usage: wscript.exe //B //nologo run-update-url-hidden.vbs

Dim fso, sh, root, script, pwsh, cmd, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "update-web-url.ps1")
If Not fso.FileExists(script) Then WScript.Quit 66

pwsh = sh.ExpandEnvironmentStrings("%ProgramFiles%\PowerShell\7\pwsh.exe")
If Not fso.FileExists(pwsh) Then pwsh = "pwsh.exe"
sh.CurrentDirectory = root
cmd = """" & pwsh & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & script & """"

On Error Resume Next
code = sh.Run(cmd, 0, True)
If Err.Number <> 0 Then WScript.Quit 67
WScript.Quit code
