@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"

echo.
echo ========================================
echo    Smart Engine Update Script
echo ========================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found
    echo Download: https://nodejs.org/
    pause
    exit /b 1
)

if not exist "app\scripts\smart-engine-update.js" (
    echo [ERROR] Script not found
    pause
    exit /b 1
)

echo [INFO] Checking engine updates...
echo.

node app\scripts\smart-engine-update.js

echo.
echo ========================================
echo          Update Complete
echo ========================================
echo.
echo Logs: logs\engine-update.log
echo Next: Run start.bat
echo.
pause