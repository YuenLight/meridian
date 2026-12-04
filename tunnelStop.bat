@echo off
rem Double-click to stop the internet link - the Cloudflare tunnel - without
rem touching the server. stop.bat stops the server; status.bat shows both.
rem
rem This file exists because "tunnel.bat stop" is the right command and a
rem double-click cannot pass an argument, so the argument got its own file.
setlocal

set "SCRIPT=%~dp0tunnel.ps1"
if not exist "%SCRIPT%" (
  echo tunnel.ps1 was not found next to this file.
  pause
  exit /b 1
)

rem Call PowerShell by full path: a machine whose PATH has been trimmed is not
rem going to be told apart from one that has no PowerShell at all otherwise.
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Stop
set "CODE=%ERRORLEVEL%"

echo.
tasklist /fi "imagename eq cloudflared.exe" 2>nul | findstr /i cloudflared >nul
if errorlevel 1 (
  echo cloudflared is gone: the public link no longer works.
  echo The server is untouched - localhost and the same-network links still work.
) else (
  echo cloudflared is STILL running - tell me and I will look at it.
)

echo.
pause
exit /b %CODE%
