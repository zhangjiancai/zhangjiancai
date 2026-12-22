@echo off
chcp 65001 >nul
cd /d "%~dp0"
title MianSheng Sleep
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install Node.js 18+ first: https://nodejs.org/
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-sleep.ps1"
if errorlevel 1 pause
