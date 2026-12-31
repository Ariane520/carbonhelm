@echo off
rem ============================================================
rem  CarbonHelm - compatibility mode
rem
rem  Use this only if the main launcher does not work.
rem  It simply hands index.html to whatever browser owns .html files.
rem  You will get a normal browser tab with an address bar, but the
rem  system itself behaves exactly the same.
rem
rem  Keep this file pure ASCII.
rem ============================================================
title CarbonHelm (compatibility mode)

cd /d "%~dp0"

if not exist "index.html" (
  echo.
  echo   [ERROR] index.html not found in this folder.
  echo.
  pause
  exit /b 1
)

start "" "%~dp0index.html"
exit /b 0
