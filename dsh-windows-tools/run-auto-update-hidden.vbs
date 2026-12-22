Option Explicit
' Hidden launcher for auto-update-dsh.ps1.
'
' Task Scheduler (DSH-Auto-Update / DSH-Auto-Update-Once) starts this vbs through
' wscript.exe. wscript is a GUI-subsystem host, so Run(cmd, 0, True) starts pwsh with
' SW_HIDE from the very beginning and no console window is ever shown (Windows 11 would
' otherwise delegate a pwsh.exe console to Windows Terminal and flash a window).
'
' Arguments are forwarded to auto-update-dsh.ps1, so the task action can pass -Scheduled.
'
' Usage: wscript.exe //B //nologo run-auto-update-hidden.vbs [-Scheduled]

Dim fso, sh, root, script, pwsh, cmd, i, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "auto-update-dsh.ps1")
If Not fso.FileExists(script) Then WScript.Quit 66

pwsh = sh.ExpandEnvironmentStrings("%ProgramFiles%\PowerShell\7\pwsh.exe")
If Not fso.FileExists(pwsh) Then pwsh = "pwsh.exe"
sh.CurrentDirectory = root
cmd = """" & pwsh & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & script & """"
For i = 0 To WScript.Arguments.Count - 1
  cmd = cmd & " " & QuoteArg(WScript.Arguments(i))
Next

On Error Resume Next
code = sh.Run(cmd, 0, True)
If Err.Number <> 0 Then WScript.Quit 67
On Error GoTo 0
WScript.Quit code

' Always quote an argument; our options contain no double quotes, but escaping keeps it correct.
Function QuoteArg(value)
  QuoteArg = """" & Replace(CStr(value), """", """""") & """"
End Function
