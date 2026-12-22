Option Explicit
' Hidden launcher for the DSH-Web-GUI scheduled task.
'
' Windows 11 delegates console windows to Windows Terminal, and "pwsh -WindowStyle Hidden"
' cannot hide that delegated window; wscript is a GUI-subsystem host, so Run(..., 0, ...)
' starts start-web.ps1 with SW_HIDE from the very beginning and no window is ever shown.
'
' Arguments are forwarded to start-web.ps1 after -Background, so the scheduled task action
' can select -OpenBrowser or another --port without editing this file.
'
' Every outcome is appended to <dsh-home>\logs\web-gui.log, so a scheduled-task failure stays
' traceable even when no other component ran. Messages are ASCII on purpose: the shared log is
' written as UTF-8 by PowerShell and Node, and only ASCII bytes are identical in both encodings.
'
' Usage: wscript.exe //B //nologo run-web-hidden.vbs [-OpenBrowser] [--port N ...]

Dim fso, sh, root, script, logPath, pwsh, cmd, i, code
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

root = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(root, "start-web.ps1")
logPath = ResolveLog(root)

If Not fso.FileExists(script) Then
  WriteLog "launcher: ERROR start-web.ps1 not found under " & root
  WScript.Quit 66
End If

pwsh = sh.ExpandEnvironmentStrings("%ProgramFiles%\PowerShell\7\pwsh.exe")
If Not fso.FileExists(pwsh) Then pwsh = "pwsh.exe"
sh.CurrentDirectory = root
cmd = """" & pwsh & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & script & """ -Background"
For i = 0 To WScript.Arguments.Count - 1
  cmd = cmd & " " & QuoteArg(WScript.Arguments(i))
Next

WriteLog "launcher: wscript start (args=" & WScript.Arguments.Count & ")"
On Error Resume Next
code = sh.Run(cmd, 0, True)
If Err.Number <> 0 Then
  WriteLog "launcher: ERROR pwsh could not start: 0x" & Hex(Err.Number) & " " & Err.Description
  WScript.Quit 67
End If
On Error GoTo 0

WriteLog "launcher: start-web.ps1 exited rc=" & code
WScript.Quit code

' Returns <dsh-home>\logs\web-gui.log, creating the logs folder when needed; "" when unusable.
' The tools folder is <dsh-home>\tools, so its parent is the dsh home.
Function ResolveLog(toolsDir)
  Dim home, logDir
  On Error Resume Next
  ResolveLog = ""
  If toolsDir = "" Then Exit Function
  home = fso.GetParentFolderName(toolsDir)
  If home = "" Then Exit Function
  logDir = fso.BuildPath(home, "logs")
  If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
  If fso.FolderExists(logDir) Then ResolveLog = fso.BuildPath(logDir, "web-gui.log")
  On Error GoTo 0
End Function

' Always quote an argument; our options contain no double quotes, but escaping keeps it correct.
Function QuoteArg(value)
  QuoteArg = """" & Replace(CStr(value), """", """""") & """"
End Function

' Appends one timestamped line. Names avoid VBScript's built-ins and this file's own
' procedures: a clash compiles away silently and the line never reaches the log.
Sub WriteLog(message)
  Dim handle, record
  On Error Resume Next
  If logPath = "" Then Exit Sub
  record = TimeStamp() & " " & message
  Set handle = fso.OpenTextFile(logPath, 8, True)
  If Err.Number <> 0 Then
    Err.Clear
    Exit Sub
  End If
  handle.WriteLine record
  handle.Close
  Err.Clear
  On Error GoTo 0
End Sub

Function TimeStamp()
  Dim d
  d = Now
  TimeStamp = Year(d) & "-" & Pad2(Month(d)) & "-" & Pad2(Day(d)) & " " & Pad2(Hour(d)) & ":" & Pad2(Minute(d)) & ":" & Pad2(Second(d))
End Function

Function Pad2(value)
  Pad2 = Right("0" & CStr(value), 2)
End Function
