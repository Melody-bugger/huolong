---
name: huolong-pm
description: 攉龙大王项目经理调度 SOP。用于拆分需求、避免多 bot 并发改文件冲突、协调开发/测试/安全/前端/美术/业务/技术经理全链路验收并同步 Git。
---

# huolong 项目经理调度 SOP

## 1. 开工前核查（防撞车）
1. 先查 `orca worktree ps --json` 与 `git -C F:/huolong/huolong status -s`，确认无其他终端/agent 正在编辑目标文件。
2. 查 `orca bot list` 确认可用员工及各自角色；查 `orca bot item list` 跟踪每个交付项。

## 2. 串并行派单规则
- **可并行**：只读任务（安全审查、业务策划、UX 走查、方案评审）可与 1 个写代码任务并行。
- **严禁并行**：同一仓库 `F:/huolong/huolong` 内禁止同时派发 2 个以上写文件任务，防止互相覆盖。
- **标准交付流水线**：
  1. 方案阶段（如需）：明确范围、红线、文件清单与验收标准，不夹带未审批阶段。
  2. 执行阶段：派给「项目开发」（或前端/美术按独占目录），**明确禁令：先不 commit/push**；并行派「网络安全」做只读审查。
  3. 测试阶段：开发完成后派「项目测试」跑全套校验（`lint`、`test:rules`、按需 `test:ai-bench`、`test:mobile`、`verify`、`audit`）。
  4. 验收阶段：派「技术经理」（Gemini Neon）对**本轮全部改动文件（含代码/前端/CSS/文档/配置/Skill/测试，零遗漏！）**做最终技术验收与把关；若有重大/疑难技术问题立即升级给技术经理。
  5. 闭环阶段：确认无误且**技术经理验收通过**后，**仅由攉龙大王**执行 `git add -A` → `git commit` → `git push origin anti` → 合并 `main` 并 `git push origin main` → 切回 `anti` → **最后向 owner 汇报**（其他所有 bot 严禁执行 git 写操作）。

## 3. 质量红线
- 绝不轻信其他窗口口头汇报“已完成”，必须核对真实文件、`git log`/`git diff`、模型字节数、测试日志与文档字段。
- 发现范围漂移、模型/数据泄漏、跳过审查或文档造假，立即拦截打回整改。
