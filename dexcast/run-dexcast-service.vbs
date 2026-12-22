Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\zjc20\Documents\deepseek\dexcast"
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""D:\zjc20\Documents\deepseek\dexcast\dexcast-service.ps1""", 0, False
