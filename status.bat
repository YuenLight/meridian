@echo off
rem Double-click for a plain answer: is the server up, is the internet link up,
rem which links are worth sending, and what to double-click if something is not.
setlocal

set "SCRIPT=%~dp0status.ps1"
if not exist "%SCRIPT%" (
  echo status.ps1 was not found next to this file.
  pause
  exit /b 1
)

set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%"

echo.
pause
exit /b 0
