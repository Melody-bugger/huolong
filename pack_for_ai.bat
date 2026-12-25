@echo off
chcp 65001 >nul
setlocal EnableExtensions

rem Usage: put in project root and double-click, OR drag a project folder onto this file
set "PROJ_DIR=%~dp0"
if not "%~1"=="" set "PROJ_DIR=%~f1"

rem Strip trailing backslash so tar -C does not escape the closing quote
if "%PROJ_DIR:~-1%"=="\" set "PROJ_DIR=%PROJ_DIR:~0,-1%"
if not exist "%PROJ_DIR%\" (
  echo [ERROR] Folder not found: "%PROJ_DIR%"
  pause
  exit /b 1
)

for %%I in ("%PROJ_DIR%") do (
  set "PROJ_NAME=%%~nxI"
  set "PARENT_DIR=%%~dpI"
)

rem Handle drive root parent path (e.g. F:\ -> F:\.)
set "TAR_PARENT=%PARENT_DIR%"
if "%TAR_PARENT:~-1%"=="\" set "TAR_PARENT=%TAR_PARENT:~0,-1%"
if "%TAR_PARENT:~-1%"==":" set "TAR_PARENT=%TAR_PARENT%\."

set "OUT_ZIP=%PARENT_DIR%%PROJ_NAME%-snapshot.zip"
set "OUT_INFO=%PARENT_DIR%%PROJ_NAME%-context.txt"

echo [INFO] Project: "%PROJ_DIR%"
echo [INFO] Zip:     "%OUT_ZIP%"
echo [INFO] Info:    "%OUT_INFO%"
echo.

rem 1. Export git status and recent 20 commits (with stats)
> "%OUT_INFO%" echo === PROJECT: %PROJ_NAME% ===
>> "%OUT_INFO%" echo === TIME: %date% %time% ===
>> "%OUT_INFO%" echo.
>> "%OUT_INFO%" echo --- [1] Git Status and Recent 20 Commits ---

where git >nul 2>&1
if errorlevel 1 (
  >> "%OUT_INFO%" echo [SKIP] git not found
) else (
  git -C "%PROJ_DIR%" rev-parse --is-inside-work-tree >nul 2>&1
  if errorlevel 1 (
    >> "%OUT_INFO%" echo [SKIP] not a git repository
  ) else (
    >> "%OUT_INFO%" echo [Branch]
    git -c core.quotepath=false -C "%PROJ_DIR%" branch -vv >> "%OUT_INFO%" 2>&1
    >> "%OUT_INFO%" echo.
    >> "%OUT_INFO%" echo [Status]
    git -c core.quotepath=false -C "%PROJ_DIR%" status -sb >> "%OUT_INFO%" 2>&1
    >> "%OUT_INFO%" echo.
    >> "%OUT_INFO%" echo [Recent Commits]
    git -c core.quotepath=false -C "%PROJ_DIR%" log -n 20 --oneline --stat >> "%OUT_INFO%" 2>&1
  )
)

rem 2. Pack ultra-slim source-only zip (excludes .git, node_modules, pokers images, engine binaries/weights, db, secrets)
if exist "%OUT_ZIP%" del /f /q "%OUT_ZIP%"

tar -a -cf "%OUT_ZIP%" --exclude=".git" --exclude="node_modules" --exclude="data" --exclude="logs" --exclude="backups" --exclude="runtime" --exclude="%PROJ_NAME%/app/pokers" --exclude="*.db" --exclude="*.db-wal" --exclude="*.db-shm" --exclude="*.sqlite" --exclude="*.sqlite3" --exclude=".env" --exclude=".env.local" --exclude=".env.production" --exclude="*.exe" --exclude="*.dll" --exclude="*.so" --exclude="*.dylib" --exclude="*.bin" --exclude="*.gz" --exclude="*.lz4" --exclude="*.nnue" --exclude="*.model" --exclude="*.zip" --exclude="*.png" --exclude="*.jpg" --exclude="*.jpeg" --exclude="*.webp" --exclude="*.mp3" --exclude="*.ogg" --exclude="*.wav" -C "%TAR_PARENT%" "%PROJ_NAME%"

if errorlevel 1 (
  echo.
  echo [ERROR] Failed to create snapshot zip.
  pause
  exit /b 1
)

for %%F in ("%OUT_ZIP%") do set "ZIP_SIZE=%%~zF"
for %%F in ("%OUT_INFO%") do set "INFO_SIZE=%%~zF"
echo.
echo [DONE] Zip:  "%OUT_ZIP%" (%ZIP_SIZE% bytes)
echo [DONE] Info: "%OUT_INFO%" (%INFO_SIZE% bytes)
echo [TIP]  Source-only slim snapshot. Upload both files.
echo.
pause
endlocal
