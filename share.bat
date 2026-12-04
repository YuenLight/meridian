@echo off
rem One double-click to let other people open the app: starts the server on every
rem interface and prints the addresses to send them.
rem
rem start.bat deliberately stays on loopback (this PC only) - that is the safe
rem default. Use this one when the point is to hand somebody a link.
rem
rem Optional: "share.bat 8080" serves on another port.
setlocal

set "SCRIPT=%~dp0start.ps1"
if not exist "%SCRIPT%" (
  echo start.ps1 was not found next to this file.
  pause
  exit /b 1
)

set "PORT_ARG="
if not "%~1"=="" set "PORT_ARG=-Port %~1"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" -Bind 0.0.0.0 -Background -NoBrowser %PORT_ARG%
set "CODE=%ERRORLEVEL%"

echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$port = if ('%PORT_ARG%' -ne '') { '%PORT_ARG%'.Replace('-Port ','') } else { '3000' }; $addrs = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' }; Write-Host 'Send one of these links (whoever opens it must reach this PC):' -ForegroundColor Cyan; foreach ($a in $addrs) { Write-Host ('  http://' + $a.IPAddress + ':' + $port + '/    ' + $a.InterfaceAlias) }; Write-Host ''; Write-Host 'This PC is the only copy of the data. If this PC sleeps or stops, they lose it.' -ForegroundColor Yellow"

echo.
pause
exit /b %CODE%
