# 攉龙 AI 出牌优化规范（poker-ai）

> 后续所有 AI 出牌算法迭代（`app/games/huolong/hint-ai.js` / `app/games/huolong/bot.js`）必须遵循以下 4 条核心原则。

---

## 1. 手牌结构与牌力评估（Hand Evaluator / 特征抽象）

- **先拆牌型**：将手牌按单张、对子、三张、连牌、主牌/副牌分组，计算各组的控制力、大牌占比与轮次主动权。
- **特征打分替代穷举**：不在每一步穷举原始牌面，而是通过特征打分/牌力归类（如 `getCardPower`、`getPlayType`、`getPlayPower`）降低搜索复杂度。
- **牌型保护意识**：对子/三张不轻易拆散；绝顶大主（场外无更大）保留到关键轮次；短门副牌优先清光造断门以便主牌毙牌。

---

## 2. 记牌器与约束过滤（Constraint Pruning）

- **实时维护未知牌池**：基于 `buildPublicMemory` 精确扣除已出牌、手牌与合法可见底牌，维护 `unknownCards` / `unknownByBucket`。
- **断门推断**：通过出牌历史推断各家断门花色（`knownVoids`），在采样前剪掉违背已知事实的非法分布。
- **对家信号利用**：追踪对家各门出分频率（`partnerNoScoreBuckets`），辅助判断对家控制力与喂牌时机。
- **采样质量优先**：在 `sampleWorldHands` 中按断门数分桶排序、按庄家埋底倾向加权、按对家行为信号软加权，提升每个模拟世界的合理性。

---

## 3. IS-MCTS / 蒙特卡洛采样（在线实时决策）

- **约束采样**：基于记牌器约束（`knownVoids` + 埋底倾向 + 行为信号），随机采样 N 组合理的对手剩余手牌（`sampleWorldHands`）。
- **蒙特卡洛模拟（Rollout）**：对当前所有合法出牌候选执行前瞻模拟（`runPimcRollout`），使用 `fastLeadPlay` / `fastFollowPlay` 快速出牌引擎模拟后续墩次。
- **期望收益排序**：取平均期望收益（`totalValue / count`）最高的动作，结合启发式 utility 加权融合（`computeVipHint` 中均值中心化 + 尺度对齐）。
- **算力预算约束**：
  - 机器人（`bot.js`）：`maxThinkMs = 8ms`，`worldCount = 10`
  - VIP 提示（`hint-ai.js`）：`maxThinkMs = 18ms`，`worldCount = 18`
  - 残局（`hand.length <= 6`）：可翻倍世界数（最多 36），但严禁超时

---

## 4. 多策略分层 + 自我博弈回归（MCCFR 思路）

- **决策分层**：
  - **常规轮次**（手牌 > 6 张、非关键分差）：走轻量启发式出牌（`evaluateCandidateAnalytically`），快速响应。
  - **残局/关键抢分轮次**（手牌 ≤ 6 张、120 分临界、保底/抠底）：走精确 PIMC 搜索（翻倍世界数 + 前瞻全部剩余墩次）。
- **后续冲刺方向（MCCFR）**：
  - 引入蒙特卡洛反事实遗憾最小化（MCCFR）思路，通过离线自我对弈迭代策略权重。
  - 以复式发牌对比为验收标准：日常快速回归 `npm run test:ai-bench` 保持轻量默认；**正式晋级四重门禁统一为 Dev 128 副 + Holdout 128 副 + 机器人 `8ms/10` + VIP `18ms/18`**，确保每次迭代有可量化的净胜分提升。
  - 任何消融实验 **期望分均值 `avgDiff <= 0` 或 Dev/Holdout 两集不同号** 的改动必须回滚，不允许「总体正收益但某项负收益」合入；中位数、胜率/符号检验、尾部指标（双侧 5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）仅作诊断与否决项，不得替代 `avgDiff` 放行晋级。

---

## 验收红线

- 正式晋级四重门禁统一以 **Dev 128 副 + Holdout 128 副 + 机器人 `8ms/10` + VIP `18ms/18`** 为准：**唯一晋级判据为 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**（线上两档亦须为正）；中位数、胜率/符号检验、尾部指标仅作诊断与否决项
- `npm run test:ai-bench` 日常快速回归保持轻量默认，全部版本对比 `avgDiff > 0`、退出码 0、默认输出向后兼容
- `npm run lint` 0 报错
- `npm run test:rules` 全部通过（含新增 AI 单测）
- `npm run verify` 全部通过
- 逐一核查服务端所有机器人/托管/提示入口，确保新策略 100% 接入生效