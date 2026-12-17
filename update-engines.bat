@echo off
setlocal enabledelayedexpansion

cd /d "%~dp0"

echo.
echo ========================================
echo    Smart Engine Update ^& Setup Script
echo ========================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    if exist "C:\Program Files\nodejs\node.exe" (
        set "PATH=C:\Program Files\nodejs;%PATH%"
    ) else (
        echo [ERROR] Node.js not found. Please install Node.js ^>= 22.5
        echo Download: https://nodejs.org/
        if "%~1"=="" pause
        exit /b 1
    )
)

if not exist "node_modules" (
    echo [INFO] Installing npm dependencies ^(first-time setup^)...
    call npm install
    if errorlevel 1 (
        echo [ERROR] npm install failed.
        if "%~1"=="" pause
        exit /b 1
    )
)

if not exist "app\scripts\smart-engine-update.js" (
    echo [ERROR] Script not found: app\scripts\smart-engine-update.js
    if "%~1"=="" pause
    exit /b 1
)

echo [INFO] Checking / installing / updating AI engines (auto-verify ^& cleanup)...
echo.

node app\scripts\smart-engine-update.js %*
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
    echo ========================================
    echo       Update Finished With Warnings
    echo ========================================
) else (
    echo ========================================
    echo          Update Complete
    echo ========================================
)
echo.
echo Logs: logs\engine-update.log
echo Next: Run start.bat
echo.

if "%~1"=="" pause
exit /b %EXIT_CODE%
