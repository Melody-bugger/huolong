@echo off
chcp 65001 >nul

:: 1. 自动调用 Qwen 执行 docs/plan.md 并跑校验
echo [1/2] Qwen 正在按 docs/plan.md 执行开发并校验...
qwen -p "请读取 @docs/plan.md 完成代码修改，并运行 npm run verify 确保通过。"

:: 2. 完成后暂停，方便查看结果或继续切到 Kimi 审查
echo [2/2] 开发与校验已完成，请查看上方输出。
pause
