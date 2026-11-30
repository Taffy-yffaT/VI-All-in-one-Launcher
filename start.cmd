@echo off
rem VI All-in-one Launcher - development launcher (Windows)
rem The inherited ELECTRON_RUN_AS_NODE variable makes Electron run as plain Node,
rem which breaks the main process; clear it for this session only.
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
  echo [!] Electron is not installed. Run: npm install
  pause
  exit /b 1
)
"node_modules\electron\dist\electron.exe" .
