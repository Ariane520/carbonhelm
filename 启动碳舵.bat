@echo off
rem ============================================================
rem  CarbonHelm launcher
rem
rem  This is only a thin wrapper. The real work is in launch.ps1,
rem  because the folder path contains Chinese characters and a pure
rem  batch file cannot percent-encode them for the file:// URL.
rem  (Raw Chinese inside a file:// URL makes Edge drop the --app flag
rem   and fall back to the new-tab page -- that was the "I only see my
rem   browser home page" bug.)
rem
rem  If PowerShell fails for any reason we fall back to just opening
rem  index.html with whatever browser is registered for .html.
rem
rem  Keep this file pure ASCII: cmd.exe reads .bat using the system
rem  ANSI code page.
rem ============================================================
title CarbonHelm
setlocal

cd /d "%~dp0"

if not exist "index.html" goto :noindex
if not exist "launch.ps1" goto :fallback

powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "launch.ps1"
if not errorlevel 1 exit /b 0

rem PowerShell reported failure -> plain open
goto :fallback

:fallback
start "" "%~dp0index.html"
exit /b 0

:noindex
echo.
echo   [ERROR] index.html not found in this folder.
echo.
echo   Keep this launcher in the SAME folder as index.html.
echo.
pause
exit /b 1
