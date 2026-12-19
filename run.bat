@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

set "PLAN_FILE=docs\plan.md"
set "REQ=%~1"
for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "RUN_TS=%%T"
if not exist "logs" mkdir "logs"
set "LOG_FILE=logs\orca-!RUN_TS!.log"

echo ==================================================
echo   Orca 双模型自动化流水线 (Antigravity + Qwen)
echo   实时日志已开启（每 15 秒无输出自动打印存活心跳）
echo   日志文件：!LOG_FILE!
echo ==================================================

:: 1. 检查是否存在 docs/plan.md，若不存在则由 Antigravity 出方案
if exist "%PLAN_FILE%" (
    for %%A in ("%PLAN_FILE%") do set "PLAN_SIZE=%%~zA"
) else (
    set "PLAN_SIZE=0"
)

if !PLAN_SIZE! GTR 0 (
    echo [1/3] 检测到已有 %PLAN_FILE% ^(!PLAN_SIZE! 字节^)，跳过方案规划，直接进入执行阶段。
) else (
    echo [1/3] 未检测到 %PLAN_FILE%，准备由 Antigravity 生成执行方案...
    if "!REQ!"=="" (
        set /p "REQ=请输入本次需求说明（直接回车则由 Antigravity 根据项目进度自动规划下一步）："
    )
    if "!REQ!"=="" (
        set "ORCA_PROMPT=请阅读 AGENTS.md、README.md 与 CHANGELOG.md 最近几个阶段，规划下一步最有价值的迭代任务，输出详细执行方案、涉及文件清单与验收标准并写入 docs/plan.md，不要直接修改业务代码。"
    ) else (
        set "ORCA_PROMPT=请阅读 AGENTS.md 与相关源码，针对以下需求输出详细执行方案、涉及文件清单与验收标准并写入 docs/plan.md，不要直接修改业务代码。需求：!REQ!"
    )
    node app\scripts\orca-stream.js --tool agy --label "1/3 Antigravity 出方案" --log "!LOG_FILE!" --heartbeat 15
    if errorlevel 1 (
        echo [错误] Antigravity 生成方案失败，流程已中止。完整日志：!LOG_FILE!
        pause
        exit /b 1
    )
    if not exist "%PLAN_FILE%" (
        echo [错误] 未生成 %PLAN_FILE%，流程已中止。完整日志：!LOG_FILE!
        pause
        exit /b 1
    )
    echo [1/3] 方案已生成：%PLAN_FILE%
)

:: 2. 由 Qwen 按 AGENTS.md 规范与 docs/plan.md 执行开发与校验
echo.
echo [2/3] Qwen 正在按 AGENTS.md 规范与 %PLAN_FILE% 执行开发并运行校验...
set "ORCA_PROMPT=请先阅读 AGENTS.md 并严格遵守全部项目规范与对应岗位准则（含前后端一致性、权限与安全边界、4套主题CSS变量与375px移动端适配、代码精简与文档同步），再按 docs/plan.md 完成代码修改与相关文档同步，并运行 npm run lint、npm run test:rules 与 npm run verify 确保全部通过。"
node app\scripts\orca-stream.js --tool qwen --label "2/3 Qwen 执行开发与校验" --log "!LOG_FILE!" --heartbeat 15
if errorlevel 1 (
    echo [错误] Qwen 执行开发或校验失败，流程已中止。完整日志：!LOG_FILE!
    pause
    exit /b 1
)

:: 3. 由 Antigravity 进行审查、修复、全量验证并提交代码
echo.
echo [3/3] Antigravity 正在执行代码审查、全量验证并提交代码...
set "ORCA_PROMPT=审查：请严格依据 AGENTS.md 规范，结合 git diff 与 docs/plan.md 进行全面代码审查（核对前后端契约、权限与安全边界、并发容错、4套主题与375px移动端适配、文档同步），修复所有发现的问题，确保 npm run lint、npm run test:rules、npm run test:mobile、npm run verify 与 npm audit --omit=dev 全部100%%通过，最后自动执行 git add -A、git commit、git push 当前分支、合并到 main 主分支并 git push origin main，完成后切回原开发分支。"
node app\scripts\orca-stream.js --tool agy --label "3/3 Antigravity 审查与提交" --log "!LOG_FILE!" --heartbeat 15
if errorlevel 1 (
    echo [错误] Antigravity 审查或提交失败，请检查上方日志。完整日志：!LOG_FILE!
    pause
    exit /b 1
)

echo.
echo ==================================================
echo   全流程完成：方案 -^> Qwen执行 -^> Antigravity审查并提交
echo   完整日志：!LOG_FILE!
echo ==================================================
pause
endlocal
