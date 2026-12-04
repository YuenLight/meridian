@echo off
rem One-click entry point for start.ps1, for when a double-click is easier than
rem a terminal. Double-clicking a .ps1 does not run it - it opens the editor -
rem and the default execution policy refuses it anyway, so this calls
rem PowerShell with the policy bypassed for this one invocation.
rem
rem With no arguments it starts the server detached (-Background), so closing
rem this window does not stop the server: that is the failure start.ps1 exists
rem to prevent. Arguments you do pass are handed to start.ps1 as they are, so
rem "start.bat -Stop" and "start.bat -Port 8080" both do what they read like.
rem
rem There is deliberately no check for node here. start.ps1 fetches a portable
rem copy when the machine has none, and an earlier version of this file refused to
rem run in exactly that case - the one situation the fetch exists for.
setlocal

set "SCRIPT=%~dp0start.ps1"
if not exist "%SCRIPT%" (
  echo start.ps1 was not found next to this file.
  pause
  exit /b 1
)

set "ARGS=%*"
if "%ARGS%"=="" set "ARGS=-Background"

rem Call PowerShell by full path: a machine whose PATH has been trimmed is not
rem going to be told apart from one that has no PowerShell at all otherwise.
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=powershell.exe"

rem Clear yesterday's log, so "the log exists" afterwards means this run wrote it.
if exist "%~dp0logs\start-log.txt" del "%~dp0logs\start-log.txt" >nul 2>nul

"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %ARGS%
set "CODE=%ERRORLEVEL%"

echo.
if not "%CODE%"=="0" (
  echo ---------------------------------------------------------------
  echo  It did not start. The reason is printed above this line.
  if exist "%~dp0logs\start-log.txt" echo  The whole run is saved in:  logs\start-log.txt
  if not exist "%~dp0logs\start-log.txt" echo  No log was written, so PowerShell itself refused to run it.
  if not exist "%~dp0logs\start-log.txt" echo  That is usually a policy set by whoever manages this PC:
  if not exist "%~dp0logs\start-log.txt" echo  send me a photo of this window.
  echo ---------------------------------------------------------------
) else (
  echo Done. Press any key to close this window - the server keeps
  echo running either way, and stop.bat stops it.
)

pause
exit /b %CODE%
