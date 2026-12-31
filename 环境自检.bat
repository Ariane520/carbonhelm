@echo off
rem ============================================================
rem  Environment check
rem
rem  This script only PRINTS what it found.
rem  It does NOT launch anything, so it is safe to run any time.
rem  Use it when the launcher seems to do nothing.
rem ============================================================
title CarbonHelm - Environment Check
setlocal enabledelayedexpansion

echo.
echo  ============================================================
echo   CarbonHelm environment check
echo  ============================================================
echo.

cd /d "%~dp0"
echo  [1] Folder
echo      %~dp0
echo.

if exist "index.html" (
  echo  [2] index.html          FOUND
) else (
  echo  [2] index.html          MISSING  ^<-- launcher will fail
)
if exist "ui\ai-config.js" (
  echo  [3] ui\ai-config.js     FOUND  ^(AI assistant ready^)
) else (
  echo  [3] ui\ai-config.js     MISSING  ^(AI needs manual key^)
)
if exist "assets\geo\ne_50m_land.js" (
  echo  [4] world map basemap   FOUND
) else (
  echo  [4] world map basemap   MISSING  ^(map page will be blank^)
)
echo.

set "HERE=%~dp0"
set "HERE=%HERE:\=/%"
set "TARGET=file:///%HERE%index.html"
echo  [5] URL the launcher would open:
echo      %TARGET%
echo.

echo  [6] Browsers detected:
set "FOUND=0"
if exist "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" (
  echo      Edge    C:\Program Files ^(x86^)\Microsoft\Edge\Application\msedge.exe
  set "FOUND=1"
)
if exist "C:\Program Files\Microsoft\Edge\Application\msedge.exe" (
  echo      Edge    C:\Program Files\Microsoft\Edge\Application\msedge.exe
  set "FOUND=1"
)
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
  echo      Chrome  C:\Program Files\Google\Chrome\Application\chrome.exe
  set "FOUND=1"
)
if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" (
  echo      Chrome  C:\Program Files ^(x86^)\Google\Chrome\Application\chrome.exe
  set "FOUND=1"
)
if "!FOUND!"=="0" (
  echo      none of Edge / Chrome found
  echo      the launcher will fall back to the default .html handler
)
echo.

echo  ============================================================
echo   If everything above says FOUND, just double-click:
echo       start-carbonhelm.bat   ^(or the Chinese-named launcher^)
echo  ============================================================
echo.
rem Allow automated checks to skip the pause:  env-check.bat nopause
if /i not "%~1"=="nopause" pause
