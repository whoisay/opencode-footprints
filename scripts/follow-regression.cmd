@echo off
rem Run the footprints follow-selection regression check.
rem Prerequisite: npm run build (the script loads ../dist/tui.js).
setlocal
set "BUN=bun"
where bun >nul 2>nul
if errorlevel 1 set "BUN=C:\Users\jiaquanzhang\.bun\bin\bun.exe"
"%BUN%" --conditions=browser run "%~dp0follow-regression.ts"
set "CODE=%ERRORLEVEL%"
echo regression exit code: %CODE%
exit /b %CODE%
