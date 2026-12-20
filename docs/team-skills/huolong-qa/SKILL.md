---
name: huolong-qa
description: huolong 测试与质量保障规范。定义全套自动化验证顺序、多人并发/断线重连回归重点、AI 基准对比与 0 失败 0 跳过交付标准。
---

# huolong 测试与质量保障规范

> 本 SKILL 已合并原 `dev-workflow` 的收尾校验流与 AI 基准对比指标（原独立说明文件已删除）。

## 0. 负责范围（承接原 `qa-tester`）
- `app/scripts/verify-all.js` 及全项目规则/DB/安全/AI 基准/移动端测试脚本。
- 新增页面必查 HTTP 200、静态资源体积与缓存头；所有发现须附复现路径与「通过 / 不通过」结论。

## 1. 标准全量验证顺序（Windows PowerShell 用 `;`）
```powershell
npm run lint
npm run test:rules
npm run test:ai-bench   # 改动攉龙 AI / bot / value-net 时必跑
npm run test:mobile     # 改动 UI / 前端 / 路由时必跑
npm run verify
npm audit --omit=dev
```
- 对改动过的 JS 文件补充 `node --check <file>`。
- **交付铁律**：所有适用套件必须 **100% 通过（0 报错、0 失败、0 跳过、0 漏洞）**。

### 收尾校验流（verify-and-commit，原 dev-workflow）
- 每次改完代码后**按顺序**跑 `npm run lint` → `npm run test:rules` → `npm run verify`，全部通过后才可更新文档与提交；**禁止跳过任何一步校验直接提交**。
- 全部通过后：① 更新 `CHANGELOG.md`（改动内容、涉及文件、验证结果）；② 同步 `README.md`（如涉及功能变更）；③ 输出 `git diff --stat` 确认改动范围；④ 按需同步 `DATABASE.md` / `DEPLOY.md` / `deploy/.env.example`。
- **AI 基准对比（ai-bench-compare）**：每次修改 `hint-ai.js` 或 `bot.js` 后必须运行 `npm run test:ai-bench`，固定输出 **胜率**（胜/平/负副数）、**均分**（场均净胜分差）、**平均耗时**（ms），并与上一轮基准对比（`avgDiff > 0` 才算正向提升；`<= 0` 回滚或继续调整、不合入）；同时逐一核查 `executeAutoPlay`、`handleRequestHint`、`getAutoPlayCards` 等全部入口 100% 接入。

## 2. 重点测试维度
- **多人并发与掉线重连**：并发偏好/积分写入、抢房竞争、多桌并行、4 人局单人/多人先后与反复掉线重连、准备阶段断线不丢座、对局中重连完整恢复手牌/棋盘/回合/分数、并发 `/api/reconnectState`。
- **权限与安全攻防**：`superadmin > admin > user` 越权拦截、VIP 统一控制校验、失效 Bearer 回退 Cookie 会话、高频刷包限流、超大帧断连防 OOM、畸形上传拒绝。
- **AI 与数据核验**：检查模型真实字节数与结构、特征标准化对齐、损坏 JSON 降级、Dev/Holdout 四重门禁数据是否如实且未超算力预算。
- **新增功能必补回归**：新页面 HTTP 200、静态资源体积与缓存头、核心逻辑单测。

## 3. 报告格式
- 逐项列明：`命令 | 结果（通过数/总数） | 耗时 | 失败详情与复现步骤`，给出明确的「通过 / 不通过」结论。
- 发现假通过（如静默 `if` 跳过、未断言、误测错路径）必须点名打回。
