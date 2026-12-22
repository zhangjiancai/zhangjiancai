Option Explicit
' Hidden launcher for winget-auto-update.ps1.
'
' Task Scheduler starts this script through wscript.exe (GUI subsystem), so
' sh.Run(cmd, 0, True) starts pwsh with SW_HIDE from the beginning and no
' console window flashes (Windows 11 would otherwise delegate a pwsh console
' to Windows Terminal).
'
' Usage: wscript.exe //B //nologo run-winget-update-hidden.vbs [-Scheduled]

Dim fso, sh, root, script, pwsh, cmd, i, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "winget-auto-update.ps1")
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

Function QuoteArg(value)
  QuoteArg = """" & Replace(CStr(value), """", """""") & """"
End Function
