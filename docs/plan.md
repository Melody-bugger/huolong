# 阶段 63：攉龙 AI V4 优化方案

## 一、现状诊断

### 当前基准（阶段 62，64 副牌复式）
| 对比 | 场均净胜分差 | 胜/平/负 |
|------|-------------|---------|
| v3 vs stage58 | +0.19 | 14/40/10 |
| v3 vs v2 | +0.16 | 10/44/10 |
| v2 vs v1 | +2.88 | 11/51/2 |
| v1 vs stage58 | +3.78 | 18/39/7 |
| v3 vs basic | +45.59 | 63/1/0 |

**核心瓶颈**：V3 相对 V2 仅 +0.16，几乎持平。V3 新增的 PIMC 多样性筛选、fastLead/fastFollow 升级、绝顶主牌保护等规则收益极微，说明 **PIMC 推演信号质量不足** 是主要瓶颈——rollout 内的快速出牌启发式太粗糙，导致推演结果噪声大、区分度低。

### 代码级问题清单

1. **`fastLeadPlay` / `fastFollowPlay` 过于贪心**（hint-ai.js L1330–1470）
   - 不感知 120 分局势（庄闲身份、距 120 差值）
   - 不保护大主/王用于保底抠底（仅残局 2 张有简单保护）
   - 跟牌时队友领先一律顺分，不考虑后位对手断门毙牌风险
   - 首出时不评估「清主 vs 建门 vs 喂对家」的战略优先级

2. **中盘 PIMC 权重过低**（computeVipHint L1720）
   - 非残局 rolloutWeight = 0.28，且仅前瞻 3 墩
   - 残局非一致态（unknownCards > hand*3+14）直接 rolloutWeight = 0
   - 推演候选仅 6 个（残局 8 个），首出战术多样性筛选后仍可能遗漏关键候选

3. **候选生成缺乏战略纵深**（generateCandidates L490–750）
   - 无「忍让」候选（对手出牌、对家可能有绝顶时故意不压）
   - 无「逼牌」候选（领出中高牌逼出对手大主，提升对家牌力）
   - 无「建门」候选（系统评估最长副牌门的首出清牌价值）
   - 跟牌缺门时仅生成 ruff_min / ruff_top，无「垫牌建门」候选

4. **残局精确度不足**
   - hand <= 6 时 PIMC 可模拟到底，但采样世界数受限（最多 36）
   - 无确定性穷举（hand <= 3 且 unknownCards <= 15 时完全可穷举）
   - `isSoleBossTrumpPlay` 仅处理 2 张和 6 张两种特殊情况

5. **分值战略权重粗糙**（evaluateCandidateAnalytically L830）
   - scoreStakes 仅 4 档（1.55 / 1.45 / 0.65 / 1.0），无连续梯度
   - 距 120 差 5 分与差 50 分使用相同权重
   - 抠底价值未随剩余墩数动态调整

6. **对家信号利用不充分**
   - `partnerNoScoreBuckets` 仅记录「上次同门未出分」的二值信号
   - 未追踪对家各门出分频率/累计分值
   - 未解读对家首出某门 = 暗示该门有控制力

---

## 二、V4 改动计划（按优先级排序，每项可独立消融验证）

### P0：Rollout 快速出牌引擎升级（预期收益最大）

**文件**：`app/games/huolong/hint-ai.js`（`fastLeadPlay`、`fastFollowPlay`）

**改动内容**：
1. `fastFollowPlay` 增加局势感知：
   - 传入 `rolloutCtx` 扩展字段：`amBankerTeam`、`simIdleScore`、`needForBanker`、`tricksLeft`
   - 队友领先时：若后位对手已知断门且有主牌，禁止顺分（改为垫最小非分牌）
   - 对手领先时：若桌面 0 分且手牌 > 6 张，不浪费 >= 5500 主牌去压（保留控场力）
   - 保底/抠底关键期（`simIdleScore >= 120` 或 `bottomBigJokers > 0`）：保留 >= 9000 王到末墩

2. `fastLeadPlay` 增加战略优先级：
   - 庄家队且主牌 >= 10 张且对手未全断主：优先级牌/主牌对子清主（已有，保留）
   - 闲家且 `simIdleScore` 接近 120（差 <= 20）：优先领出有分副牌抢分
   - 对家已知断门某副牌且有主牌：喂 0 分该门副牌（已有，保留）
   - 新增：对手已知断门某副牌时，避免领出该门（除非绝顶）
   - 新增：残局（hand <= 4）按「先出小保大」原则排序，而非贪心出 A/大对

3. 两个函数共享 `rolloutCtx` 中的 `knownVoids` 更新：每墩结束后根据实际出牌更新断门信息（当前 rollout 内 knownVoids 是静态的）

**验收**：V4 vs V3 复式 64 副牌净胜分差 > +1.0

---

### P1：残局确定性求解器

**文件**：`app/games/huolong/hint-ai.js`（新增 `solveEndgame` 函数，`computeVipHint` 调用）

**改动内容**：
1. 当 `hand.length <= 3` 且 `unknownCards.length <= hand.length * 3 + 6`（即其余 3 家 + 底牌总共 <= 15 张）时，启用确定性穷举：
   - 枚举所有合法出牌候选
   - 对每个候选，枚举剩余牌的所有合法分配（约束 knownVoids）
   - 用 `evaluateTerminalPayoff` 精确计算每种分配的终局收益
   - 取期望收益最高的候选（无需采样）
2. 当 `hand.length <= 5` 且 `unknownCards.length <= 20` 时，增加 PIMC 世界数上限至 48（当前最多 36）
3. 新增 `countGuaranteedTricks`：统计手中绝顶牌（场外无更大同牌型）数量，作为残局 utility  bonus

**验收**：残局（hand <= 5）场景 V4 vs V3 净胜分差 > +0.5；穷举路径耗时 < 5ms

---

### P2：候选战略多样性扩展

**文件**：`app/games/huolong/hint-ai.js`（`generateCandidates`、`evaluateCandidateAnalytically`）

**改动内容**：
1. 跟牌新增「忍让」候选（`duck`）：
   - 条件：对手领先、对家尚未出牌、对家在该门有绝顶概率 > 0.3
   - 出最小非分同门牌（不压），让对家赢墩
   - utility 评估：若对家绝顶概率高，给予 +12 bonus；否则 -8

2. 首出新增「逼牌」候选（`promote`）：
   - 条件：手中某门有 K/Q 但无 A，且场外 A 未出
   - 领出该门 K/Q，逼出对手 A，提升对家该门剩余牌力
   - utility 评估：若对家该门有 J/10 且对手 A 概率高，给予 +6 bonus

3. 首出新增「建门」候选（`establish`）：
   - 条件：某副牌门 >= 5 张且含 A/K，主牌 >= 8 张
   - 领出该门最小牌，计划清光后造断门用主牌毙
   - utility 评估：门长度 >= 6 时 +8，>= 5 时 +4

4. 跟牌缺门新增「垫牌建门」候选（`pad_establish`）：
   - 条件：缺门但手中另一副牌门 <= 2 张且主牌 >= 8
   - 垫该短门牌（而非主牌毙），加速造断门
   - 仅在桌面 0 分或队友领先时生成

**验收**：V4 vs V3 复式净胜分差 > +0.5；新增候选在对应场景被选中率 > 5%

---

### P3：分值战略连续梯度

**文件**：`app/games/huolong/hint-ai.js`（`analyzeScoreSituation`、`evaluateCandidateAnalytically`）

**改动内容**：
1. `scoreStakes` 改为连续函数：
   ```
   distance = |idleScore - 120|
   scoreStakes = 1.0 + 0.6 * exp(-distance / 25)
   ```
   - 距 120 越近权重越高（最高 1.6），远离时趋近 1.0
   - 庄家零封冲打通（idleScore === 0 && tricksLeft <= 12）额外 +0.3

2. 抠底动态价值：
   - `koudiValue = bottomScore * (1 + 0.5 * (tricksLeft <= 4))`
   - 残局（tricksLeft <= 4）抠底价值翻倍，影响留主决策

3. 对家信号增强：
   - `partnerScoreByBucket`：记录对家各门累计出分值（替代二值 `partnerNoScoreBuckets`）
   - 对家某门累计 >= 20 分 → 该门「有分信号」，跟牌时优先顺分
   - 对家某门连续 2 次 0 分 → 该门「缺分信号」，省牌压制

**验收**：V4 vs V3 复式净胜分差 > +0.3；120 分临界场景决策正确率提升

---

### P4：扣底策略 PIMC 评估（低优先级，可选）

**文件**：`app/games/huolong/bot.js`（`getAutoBuryCards`）

**改动内容**：
1. 生成 top-3 扣底方案（当前启发式 + 2 个变体：多造断门 vs 多保主牌）
2. 对每个方案用 mini-PIMC（4 世界 × 3 墩前瞻）评估前 3 墩期望收益
3. 选期望收益最高的方案

**验收**：扣底后前 3 墩庄家队净胜分提升 > 0.5；耗时 < 10ms

---

## 三、改动文件清单

| 文件 | 改动类型 | 涉及内容 |
|------|---------|---------|
| `app/games/huolong/hint-ai.js` | 修改 | P0 rollout 升级、P1 残局求解、P2 候选扩展、P3 分值梯度 |
| `app/games/huolong/bot.js` | 修改 | P4 扣底 PIMC（可选） |
| `app/scripts/benchmark-huolong-ai.js` | 修改 | 新增 v4 版本对比组、消融实验开关 |
| `app/scripts/test-huolong-rules.js` | 修改 | 新增 V4 专项单测（残局求解、忍让/逼牌/建门候选、分值梯度） |
| `CHANGELOG.md` | 修改 | 阶段 63 记录 |
| `README.md` | 修改 | AI 引擎描述更新 |
| `AGENTS.md` | 修改 | 长期记忆追加（如有新规范） |

**不改动的文件**：`index.js`（服务端入口不变，V4 通过 `algoVersion: 'v4'` 切换）、`rules.js`（纯规则不变）、前端页面（无接口变更）

---

## 四、版本策略与消融验证

### 版本命名
- `v4`：完整 V4（P0 + P1 + P2 + P3）
- `v4-p0`：仅 P0（rollout 升级）
- `v4-p1`：P0 + P1（+ 残局求解）
- `v4-p2`：P0 + P1 + P2（+ 候选扩展）
- `v3`：当前版本（对照基线）

### 消融实验矩阵（64 副牌复式）
| 对比 | 目的 |
|------|------|
| v4-p0 vs v3 | 验证 rollout 升级独立收益 |
| v4-p1 vs v4-p0 | 验证残局求解增量收益 |
| v4-p2 vs v4-p1 | 验证候选扩展增量收益 |
| v4 vs v4-p2 | 验证分值梯度增量收益 |
| v4 vs v3 | 总收益（目标 > +2.0） |
| v4 vs stage58 | 总代际提升 |

### 线上算力档位验证（32 副牌）
- 机器人 8ms/10 世界：v4 vs v3 > 0
- VIP 提示 18ms/18 世界：v4 vs v3 > 0

### 通过标准
- 所有消融对比 avgDiff > 0（不允许负收益项合入）
- 若某项消融为负收益，回退该项并记录原因
- `npm run lint` 0 报错
- `npm run test:rules` 全部通过（含新增 V4 单测）
- `npm run test:ai-bench` 全部通过
- `npm run verify` 全部通过
- `npm audit --omit=dev` 0 漏洞

---

## 五、执行顺序

1. **P0 先行**：升级 fastLeadPlay / fastFollowPlay → 跑 v4-p0 vs v3 消融 → 确认正收益
2. **P1 叠加**：新增残局求解器 → 跑 v4-p1 vs v4-p0 消融 → 确认正收益
3. **P2 叠加**：扩展候选 → 跑 v4-p2 vs v4-p1 消融 → 确认正收益
4. **P3 叠加**：分值梯度 → 跑 v4 vs v4-p2 消融 → 确认正收益
5. **全量回归**：lint + test:rules + test:ai-bench + verify + audit
6. **文档同步**：CHANGELOG / README / AGENTS.md
7. **P4 可选**：扣底 PIMC 单独消融，正收益则合入，否则跳过

---

## 六、风险与约束

- **性能预算**：机器人 8ms、VIP 18ms 硬约束不可突破；残局穷举仅在 unknownCards <= 15 时启用，耗时 < 5ms
- **信息安全**：严禁读取他人隐藏手牌或未公开底牌；rollout 内 simBottom 仅用于模拟，不泄露给客户端
- **向后兼容**：`algoVersion` 默认值改为 `v4`，但保留 v1/v2/v3/stage58 全部可切换；服务端 `executeAutoPlay` 和 `handleRequestHint` 无需改动（通过 options 传入版本）
- **负收益回退**：任何消融项 avgDiff <= 0 必须回退，不允许「总体正收益但某项负收益」的情况合入
