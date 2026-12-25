---
name: huolong-dev-ai
description: huolong AI 出牌优化（攉龙 AI 算法、出牌逻辑、基准与调参）与后端安全开发规范。包含服务端并发/SQLite/重连稳定性、零信任入参/bcrypt 唯一哈希/防透视/限流/Session 哈希入库等安全红线、poker-ai 四大核心原则、基准对比与训练/推理一致性守则。
---

# huolong AI 出牌优化与后端安全开发规范

> 本 SKILL 已合并原 `poker-ai`、`dev-workflow` 与 `huolong-security` 的核心条目（原独立说明文件已删除）。
> 岗位定位：**AI 出牌优化**（独占 `app/games/huolong/ai*`、`hint-ai.js`、`bot.js`、`value-net.js`、`value-model.json`、`benchmark-huolong-ai.js` 及攉龙 AI 专项单测；负责攉龙 AI 核心算法、出牌逻辑、信念采样/PIMC、价值网训练与基准调参）；本 SKILL 中的服务端安全红线供 **代码开发** 维护轻量服务端/DB 胶水（`app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js`）时遵守、由 **技术经理** 复核。团队固定 4 角色：项目经理（攉龙大王）、技术经理、AI 出牌优化、代码开发；架构定位「前端主导、轻量 Node/引擎胶水」。

## 0. 负责范围
- `app/server.js`、`app/shared/`（`db.js` / `index.js` / `logger.js` / `security.js`）、`app/games/`（攉龙与围棋/中国象棋/五子棋规则及 AI）、`app/engines/`、`app/scripts/`、`deploy/` 安全配置。
- 新增页面/静态目录时须在服务端注册路由并设置合理缓存头；先读后改，不越界改动前端或 CSS 文件。
- 服务端安全与外挂检测：`security.js` 风险计分引擎与自动强踢、安全中间件与 WS 升级守卫、各游戏服务端防作弊、管理后台安全审计。

## 1. 服务端工程准则
- 重点保障多人并发写入、抢房竞争、4 人局单人/多人反复掉线重连、准备阶段断线不丢座、`reconnectState` 竞态、高频刷包限流与防 OOM。
- SQLite（`node:sqlite`，默认库 `~/.huolong-data/huolong.db`）：保持 WAL 模式，并发写入使用 `BEGIN IMMEDIATE` 事务并妥善处理 `busy`。
- 严格执行三级角色权限（`superadmin > admin > user`）与 VIP 边界；日志严禁打印明文密码/Token。
- 改服务端接口/WS 协议/字段/表结构时，必须在汇报中列出**「接口/字段变更清单」**以便前端与文档同步。
- **收尾校验流（verify-and-commit）**：改完代码后按顺序运行 `npm run lint` → `npm run test:rules` → `npm run verify`，全部通过后才按需更新 `README.md`、`docs/DATABASE.md`、`docs/DEPLOY.md` 及 `deploy/` 模板，改动历史以 `git commit` 规范提交信息为准，并输出 `git diff --stat` 确认改动范围；禁止跳过任何一步校验直接提交（Git 提交由攉龙大王统一执行）。

## 2. 服务端安全开发红线（原 `huolong-security` 吸收）
1. **零信任入参校验**：所有 HTTP 入参、WS 消息一律按白名单校验类型、长度、范围、枚举与归属（只接受自己的手牌/回合/房间），畸形 JSON 与越权字段直接拒绝；SQL 全参数化防注入；上传文件校验魔数与体积上限；严禁静态路由暴露 `data/` 下 `.db` / `-wal` / `-shm` / `backups/`。
2. **bcrypt 唯一哈希**：用户密码只允许 `bcrypt` 哈希存储与 `bcrypt.compareSync` 校验（`isBcryptHash` 判定）；**全站仅允许 bcrypt 校验，严禁保留任何无盐 SHA-256 旧哈希兼容登录分支**；日志与响应严禁出现明文密码/Token。
3. **Session 哈希入库**：`sessions.token` 只存原始 token 的 SHA-256 哈希（`hashSessionToken`），禁止明文 token 落库；Token 回退链（Bearer → URL token → Cookie）每个候选都必须校验存在性、TTL 与封禁状态；封禁用户时同步作废会话并吊销房票（`revokeUserRoomAccessTokens`）。
4. **防透视与防作弊**：客户端视图与所有响应/广播只下发当前玩家可见信息，他人隐藏手牌与未公开底牌（仅庄家可见）绝不外泄；严防伪造牌型/重复牌/非手牌出牌、越回合操作、刷 AI 算力接口；外挂行为风险计分与自动强踢阈值不得误伤正常玩家。
5. **限流与防 DoS**：登录/注册/反馈等 HTTP 接口走 `express-rate-limit`；WS 高频刷包限流、超大帧断连防 OOM；单 IP 连接数限制；WS 升级校验 Origin 防跨站劫持（CSWSH）。
6. **文件与敏感信息**：`loadValueModel` 等读盘逻辑核查路径边界、畸形 JSON 异常兜底、数值有限性（防 `NaN`/`Infinity`）与体积上限；错误响应不泄露堆栈与内部路径。
7. **依赖安全**：严禁未经批准新增第三方包；定期只读 `npm audit --omit=dev` 保持 0 漏洞。

## 3. 攉龙 AI 出牌 4 条核心原则（原 poker-ai，`hint-ai.js` / `bot.js`）
1. **手牌结构与牌力评估**：先按单张/对子/三张/连牌/主牌/副牌分组拆牌型，算控制力、大牌占比与轮次主动权；用特征打分（`getCardPower` / `getPlayType` / `getPlayPower`）替代穷举；对子/三张不轻易拆散，绝顶大主保留到关键轮次，短门副牌优先清光造断门。
2. **记牌器与约束过滤**：`buildPublicMemory` 精确扣除已出牌/手牌/合法可见底牌，维护 `unknownCards` / `unknownByBucket`；用出牌历史推断各家断门（`knownVoids`）剪掉非法分布；追踪对家出分频率（`partnerNoScoreBuckets`）；`sampleWorldHands` 按断门数分桶排序、按庄家埋底倾向与对家行为信号软加权。
3. **IS-MCTS / 蒙特卡洛采样**：在记牌器约束下采样 N 组合理对手手牌；对全部合法候选做前瞻模拟（`runPimcRollout`，用 `fastLeadPlay` / `fastFollowPlay`）；取平均期望收益最高者，并与启发式 utility 均值中心化 + 尺度对齐融合（`computeVipHint`）；严格守算力预算（机器人 `8ms / 10世界`、VIP `18ms / 18世界`；残局 `hand.length <= 6` 可翻倍世界数到最多 36，严禁超时）。
4. **多策略分层 + 自我博弈回归（MCCFR 思路）**：常规轮次（手牌 > 6 张、非关键分差）走轻量启发式（`evaluateCandidateAnalytically`）；残局/关键抢分轮次（手牌 ≤ 6、120 分临界、保底/抠底）走精确 PIMC（翻倍世界数 + 前瞻剩余全部墩次）；后续引入 MCCFR 离线自我对弈迭代权重，以复式发牌对比为验收标准。

## 4. 攉龙 AI 开发红线（`hint-ai.js` / `bot.js` / `value-net.js` / `env.js`）
- **疑难与低收益及时升级**：技术方面若发现**提升很小、指标异常或反复卡壳不好推进**，严禁瞎试硬凑或静默放宽门槛；第一时间向 **技术经理** 请教诊断（`orca orchestration send --to bot:技术经理 --type question` 或上报攉龙大王升级）。
1. **零透视红线**：特征提取、PIMC 推演与数据采集（`env.getView`）严禁读取他人隐藏手牌或未公开底牌。
2. **零依赖红线**：AI 推理与训练脚本一律纯 JS 零新增第三方 npm 包。
3. **训练/推理严格同源**：离线采集与线上 PIMC 截断叶节点必须调用同一 `extractStateFeatures`；若训练时做特征标准化（z-score），只能用训练集 `train` 统计 `mean`/`std`（防验证集泄漏），且必须写入模型文件并在 `predictValue` 严格复用；严禁偷偷退化网络结构或放宽保存守卫。
4. **缓存与降级安全**：模型加载缺失/畸形 JSON 时返回 `null` 安全降级，且自定义路径测试不得污染默认模型缓存。
5. **算力预算**：机器人 `8ms / 10世界`、VIP 提示 `18ms / 18世界`，单次价值网络推理 `< 0.05ms`（目标 `< 0.01ms`）。
6. **全入口核查**：改动策略后逐一确认 `executeAutoPlay`、`handleRequestHint`、`getAutoPlayCards` / `getHintCards` 均走统一入口，无死入口。
7. **基准对比（ai-bench-compare）**：每次修改 `hint-ai.js` 或 `bot.js` 后必须运行 `npm run test:ai-bench`；固定输出 **胜率**（胜/平/负副数）、**均分**（场均净胜分差）、**平均耗时**（ms），并与上一轮基准对比：`avgDiff > 0` 才算正向提升，`avgDiff <= 0` 回滚或继续调整、不合入；日常快速回归保持轻量默认，退出码 0、默认输出向后兼容。
8. **四重门禁晋级**：正式晋级统一以 **Dev 128 副 + Holdout 128 副 + 机器人 `8ms/10` + VIP `18ms/18`** 为准；**唯一晋级判据为 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**（线上两档也须为正）。中位数、胜率/符号检验、尾部指标（双侧 5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）**仅作诊断与否决项**，不得替代 `avgDiff`；任一不满足即保留原默认版本并如实记录实验数据。
