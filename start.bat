@echo off
setlocal

cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 (
    if exist "C:\Program Files\nodejs\node.exe" (
        set "PATH=C:\Program Files\nodejs;%PATH%"
    ) else (
        echo [ERROR] Node.js not found. Please install Node.js >= 22.5
        pause
        exit /b 1
    )
)

set "PORT_NUM=%PORT%"
if "%PORT_NUM%"=="" set "PORT_NUM=3000"

netstat -aon | findstr ":%PORT_NUM% " | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [WARN] Port %PORT_NUM% is already in use.
    echo Please close the existing service first, or set PORT=3001 before running start.bat.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo Installing dependencies...
    call npm install
)

echo.
echo Starting game server on port %PORT_NUM%...
echo Open: http://localhost:%PORT_NUM%/login.html
echo Press Ctrl+C to stop
echo.

if exist ".env" (
    node --env-file=.env app\server.js
) else (
    node app\server.js
)
pause
