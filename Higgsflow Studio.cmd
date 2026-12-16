@echo off
rem Double-click to start the Higgsflow Studio panel on Windows. Close this window to stop it.
cd /d "%~dp0" || (pause & exit /b 1)
if not exist dist (
  call npm run build
  if errorlevel 1 (pause & exit /b 1)
)
node dist\studio.js
pause
