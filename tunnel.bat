@echo off
rem One double-click to put the app on the internet with a Cloudflare quick
rem tunnel and print a link anybody can open from any network.
rem
rem   tunnel.bat            start it and print the public link
rem   tunnel.bat stop       stop the tunnel
rem
rem The server must already be running (start.bat or share.bat) and this PC has
rem to stay awake: the tunnel points at http://127.0.0.1:3000 on this machine.
rem The link is different every time, because a quick tunnel has no account.
setlocal

set "SCRIPT=%~dp0tunnel.ps1"
if not exist "%SCRIPT%" (
  echo tunnel.ps1 was not found next to this file.
  pause
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
set "CODE=%ERRORLEVEL%"

if not "%CODE%"=="0" (
  echo.
  echo tunnel.ps1 exited with %CODE%.
)

echo.
pause
exit /b %CODE%
