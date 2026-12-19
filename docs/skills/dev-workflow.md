# 日常开发与审查流（dev-workflow）

> 适用于攉龙游戏中心（huolong）项目全员，每次改动必须遵循。

---

## 1. verify-and-commit（收尾校验流）

每次改完代码后，**按顺序**运行以下校验，全部通过后才可更新文档与提交：

```bash
npm run lint
npm run test:rules
npm run verify
```

全部通过后：
1. 更新 `CHANGELOG.md`（改动内容、涉及文件、验证结果）
2. 同步更新 `README.md`（如涉及功能变更）
3. 输出 `git diff --stat` 确认改动范围
4. 按需同步 `DATABASE.md` / `DEPLOY.md` / `deploy/.env.example`

**禁止跳过任何一步校验直接提交。**

---

## 2. code-review-checklist（双模型审查清单）

由 **Qwen 新会话（`/clear` 后）或 Antigravity** 收到「审查」口令时执行，只核对以下高风险点：

| # | 检查项 | 关注点 |
|---|--------|--------|
| 1 | **WebSocket 并发竞态与断线重连** | 多玩家同时操作是否安全；断线重连后状态（手牌/棋盘/回合/分数）是否完整恢复；`reconnectState` 接口并发竞争 |
| 2 | **SQLite 锁冲突** | WAL 模式是否启用；`BEGIN IMMEDIATE` 事务是否覆盖并发写入；`busy` 回调处理是否正常 |
| 3 | **移动端 375px 布局适配** | 新增/修改页面在 375px 手机竖屏下无水平溢出、无遮挡、无文字截断；4 套主题（深色/浅色/护眼/淡黄）配色一致 |
| 4 | **XSS、DOM 注入与输入校验** | 所有用户输入是否经 `escapeHtml` 转义；服务端接口是否校验入参类型与长度；WebSocket 消息是否白名单校验 |
| 5 | **敏感信息泄露** | 是否暴露其他玩家手牌/底牌/隐藏棋盘状态；错误响应是否隐藏堆栈与路径；日志是否脱敏 |

审查完成后输出：
- 通过/不通过结论
- 发现的问题清单（按严重程度排序）
- 修复建议与涉及文件

---

## 3. ai-bench-compare（AI 迭代基准对比）

每次修改 `app/games/huolong/hint-ai.js` 或 `app/games/huolong/bot.js` 后，**必须**运行：

```bash
npm run test:ai-bench
```

固定输出以下指标：
- **胜率**（胜/平/负副数）
- **均分**（场均净胜分差）
- **平均耗时**（ms）

**必须与上一轮基准对比**：
- 若新版 `avgDiff > 0`（正向提升）→ 合入
- 若新版 `avgDiff <= 0`（无提升或回退）→ **回滚或继续调整**，不合入

同时需逐一核查服务端所有机器人/托管/提示入口（`executeAutoPlay`、`handleRequestHint`、`getAutoPlayCards`），确保新策略 100% 接入生效。