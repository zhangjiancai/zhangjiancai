@echo off
chcp 65001 >nul
cd /d "%~dp0"
title FFT 实时频谱仪

where node >nul 2>nul
if errorlevel 1 goto :nofile

echo 正在启动本地服务器（麦克风权限在 localhost 上最稳）...
start "FFT 频谱仪 服务器" /min cmd /c node "%~dp0tools\serve.js" 8777
timeout /t 2 >nul
start "" "http://127.0.0.1:8777/index.html"
exit /b 0

:nofile
echo 未找到 Node.js，直接用浏览器打开页面...
start "" "%~dp0index.html"
exit /b 0
