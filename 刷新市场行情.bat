@echo off
rem ============================================================
rem  CarbonHelm - refresh market snapshot
rem    Fetches EUA carbon price + bunker prices (VLSFO/HSFO/MGO)
rem    from public pages and rewrites src\live-market.js
rem
rem  Needs internet. Safe to run any time.
rem  Pass "nopause" to skip the pause (for automated checks).
rem  Pass "probe"   to only probe the sources (does not write).
rem ============================================================
title CarbonHelm - Market Data Refresh
chcp 65001 >nul
cd /d "%~dp0"

if /i "%~1"=="nopause" goto run_quiet
if /i "%~1"=="probe" goto run_probe

echo.
py -3.12 tools\fetch-market.py
echo.
pause
goto :eof

:run_probe
echo.
py -3.12 tools\fetch-market.py --probe
echo.
pause
goto :eof

:run_quiet
py -3.12 tools\fetch-market.py
goto :eof
