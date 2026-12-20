---
name: huolong-dev-ai
description: huolong 后端与攉龙 AI 开发规范。包含服务端并发/SQLite/重连稳定性、前后端契约同步、poker-ai 四大核心原则、基准对比与训练/推理一致性守则。
---

# huolong 后端与 AI 开发规范

> 本 SKILL 已合并原 `poker-ai` 与 `dev-workflow` 的核心条目（原独立说明文件已删除）。

## 0. 负责范围（承接原 `backend-dev`）
- `app/server.js`、`app/shared/`（`db.js` / `index.js` / `logger.js`）、`app/games/`（攉龙与围棋/中国象棋/五子棋规则及 AI）、`app/engines/`、`app/scripts/`。
- 新增页面/静态目录时须在服务端注册路由并设置合理缓存头；先读后改，不越界改动前端或 CSS 文件。

## 1. 后端工程准则
- 重点保障多人并发写入、抢房竞争、4 人局单人/多人反复掉线重连、准备阶段断线不丢座、`reconnectState` 竞态、高频刷包限流与防 OOM。
- SQLite（`node:sqlite`，默认库 `~/.huolong-data/huolong.db`）：保持 WAL 模式，并发写入使用 `BEGIN IMMEDIATE` 事务并妥善处理 `busy`。
- 严格执行三级角色权限（`superadmin > admin > user`）与 VIP 边界；日志严禁打印明文密码/Token。
- 改后端接口/WS 协议/字段/表结构时，必须在汇报中列出**「接口/字段变更清单」**以便前端与文档同步。
- **收尾校验流（verify-and-commit）**：改完代码后按顺序运行 `npm run lint` → `npm run test:rules` → `npm run verify`，全部通过后才更新文档（`CHANGELOG.md`、`README.md`，按需 `DATABASE.md` / `DEPLOY.md` / `deploy/` 模板）并输出 `git diff --stat` 确认改动范围；禁止跳过任何一步校验直接提交（Git 提交由攉龙大王统一执行）。

## 2. 攉龙 AI 出牌 4 条核心原则（原 poker-ai，`hint-ai.js` / `bot.js`）
1. **手牌结构与牌力评估**：先按单张/对子/三张/连牌/主牌/副牌分组拆牌型，算控制力、大牌占比与轮次主动权；用特征打分（`getCardPower` / `getPlayType` / `getPlayPower`）替代穷举；对子/三张不轻易拆散，绝顶大主保留到关键轮次，短门副牌优先清光造断门。
2. **记牌器与约束过滤**：`buildPublicMemory` 精确扣除已出牌/手牌/合法可见底牌，维护 `unknownCards` / `unknownByBucket`；用出牌历史推断各家断门（`knownVoids`）剪掉非法分布；追踪对家出分频率（`partnerNoScoreBuckets`）；`sampleWorldHands` 按断门数分桶排序、按庄家埋底倾向与对家行为信号软加权。
3. **IS-MCTS / 蒙特卡洛采样**：在记牌器约束下采样 N 组合理对手手牌；对全部合法候选做前瞻模拟（`runPimcRollout`，用 `fastLeadPlay` / `fastFollowPlay`）；取平均期望收益最高者，并与启发式 utility 均值中心化 + 尺度对齐融合（`computeVipHint`）；严格守算力预算（机器人 `8ms / 10世界`、VIP `18ms / 18世界`；残局 `hand.length <= 6` 可翻倍世界数到最多 36，严禁超时）。
4. **多策略分层 + 自我博弈回归（MCCFR 思路）**：常规轮次（手牌 > 6 张、非关键分差）走轻量启发式（`evaluateCandidateAnalytically`）；残局/关键抢分轮次（手牌 ≤ 6、120 分临界、保底/抠底）走精确 PIMC（翻倍世界数 + 前瞻剩余全部墩次）；后续引入 MCCFR 离线自我对弈迭代权重，以复式发牌对比为验收标准。

## 3. 攉龙 AI 开发红线（`hint-ai.js` / `bot.js` / `value-net.js` / `env.js`）
- **疑难与低收益及时升级**：技术方面若发现**提升很小、指标异常或反复卡壳不好推进**，严禁瞎试硬凑或静默放宽门槛；第一时间向 **技术经理** 请教诊断（`orca orchestration send --to bot:技术经理 --type question` 或上报攉龙大王升级）。
1. **零透视红线**：特征提取、PIMC 推演与数据采集（`env.getView`）严禁读取他人隐藏手牌或未公开底牌。
2. **零依赖红线**：AI 推理与训练脚本一律纯 JS 零新增第三方 npm 包。
3. **训练/推理严格同源**：离线采集与线上 PIMC 截断叶节点必须调用同一 `extractStateFeatures`；若训练时做特征标准化（z-score），只能用训练集 `train` 统计 `mean`/`std`（防验证集泄漏），且必须写入模型文件并在 `predictValue` 严格复用；严禁偷偷退化网络结构或放宽保存守卫。
4. **缓存与降级安全**：模型加载缺失/畸形 JSON 时返回 `null` 安全降级，且自定义路径测试不得污染默认模型缓存。
5. **算力预算**：机器人 `8ms / 10世界`、VIP 提示 `18ms / 18世界`，单次价值网络推理 `< 0.05ms`（目标 `< 0.01ms`）。
6. **全入口核查**：改动策略后逐一确认 `executeAutoPlay`、`handleRequestHint`、`getAutoPlayCards` / `getHintCards` 均走统一入口，无死入口。
7. **基准对比（ai-bench-compare）**：每次修改 `hint-ai.js` 或 `bot.js` 后必须运行 `npm run test:ai-bench`；固定输出 **胜率**（胜/平/负副数）、**均分**（场均净胜分差）、**平均耗时**（ms），并与上一轮基准对比：`avgDiff > 0` 才算正向提升，`avgDiff <= 0` 回滚或继续调整、不合入；日常快速回归保持轻量默认，退出码 0、默认输出向后兼容。
8. **四重门禁晋级**：正式晋级统一以 **Dev 128 副 + Holdout 128 副 + 机器人 `8ms/10` + VIP `18ms/18`** 为准；**唯一晋级判据为 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**（线上两档也须为正）。中位数、胜率/符号检验、尾部指标（双侧 5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）**仅作诊断与否决项**，不得替代 `avgDiff`；任一不满足即保留原默认版本并如实记录实验数据。
