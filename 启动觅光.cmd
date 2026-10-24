@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-local.ps1"
set "launchExitCode=%ERRORLEVEL%"
if not "%launchExitCode%"=="0" pause
exit /b %launchExitCode%
