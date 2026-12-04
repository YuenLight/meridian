@echo off
rem Double-click this to stop the server that start.bat left running in the
rem background. A double-click cannot pass arguments, which is why stopping is
rem a file of its own rather than "start.bat -Stop".
rem
rem Optional: "stop.bat 8080" stops the server on another port.
setlocal

set "SCRIPT=%~dp0start.ps1"
if not exist "%SCRIPT%" (
  echo start.ps1 was not found next to this file.
  pause
  exit /b 1
)

set "PORT_ARG="
if not "%~1"=="" set "PORT_ARG=-Port %~1"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Stop %PORT_ARG%
set "CODE=%ERRORLEVEL%"

if not "%CODE%"=="0" (
  echo.
  echo start.ps1 exited with %CODE%.
)

echo.
pause
exit /b %CODE%
