' Starts keepawake.ps1 with a hidden window.
' Keep this file ASCII-only: wscript reads BOM-less .vbs as ANSI.
Option Explicit
Dim fso, sh, dir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\keepawake.ps1"""
sh.Run cmd, 0, False
