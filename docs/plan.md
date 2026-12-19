# 攉龙 AI 出牌优化执行方案（R3：轻量价值网络与 PIMC 叶节点升级）

> 本文档为 Orca 双模型协同开发「出方案」产物，供执行模型按步骤落地实施。  
> **红线提醒**：严禁透视他人隐藏手牌或未公开底牌；严禁引入额外第三方 npm 包（零依赖纯 JS）；任何在四重门禁中出现负收益（`avgDiff <= 0`）的策略**禁止**切换为线上默认版本。

---

## 一、背景与瓶颈分析

1. **已完成基础（V1~V5 + R1 + R2）**：
   - `app/games/huolong/hint-ai.js` 当前默认版本为 `v5`（三层架构：公共记牌断门 + 超几何概率解析 + 约束 PIMC 推演 + `hand<=4 && unknown<=12` 残局确定性求解器）。
   - 阶段 68（R1）已抽离零侵入纯函数环境 `app/games/huolong/env.js`（500 局面暴力对拍 100% 一致）。
   - 阶段 69（R2）已建成留出集（`BENCH_SET=holdout`，`seedOffset=10000`）、离线自我对弈数据采集（`app/scripts/collect-huolong-data.js`）与核心权重参数化搜索（`app/scripts/tune-huolong-weights.js`）。
2. **当前核心瓶颈**：
   - **PIMC 中盘截断叶节点估值过于粗糙**：`hint-ai.js` 中 `runPimcRollout` 在中盘模拟 3 墩（`LOOKAHEAD_TRICKS = 3`）截断后，仅使用简单线性启发式 `myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2)`，完全未感知 **庄闲身份、120 分临界进度、剩余外部分、底牌大王翻倍倍数、主牌厚度、短门/断门结构与下一墩先手归属**。
   - 阶段 67 曾尝试手工设计截断估值（实验 D），在确定性 64 副（`+0.59`）和 VIP 18ms 档（`+1.19`）为正，但在机器人 8ms 档回退（`-1.50`），说明手工拍权重难以拟合真实终局期望分布，需通过**数据驱动的轻量价值网络（MLP）**替代/融合。
3. **顺带发现的已有小缺陷（本轮一并修复）**：
   - `app/games/huolong/hint-ai.js` 第 566 行 `getAlgoFlags` 中 `useC: v === 'v5-c' || v === 'v5'` 遗漏了 `'v5-custom'`，导致 `v5-custom` 即使使用 `DEFAULT_V5_WEIGHTS` 也会缺少 V5 残局 `hand=4` 求解能力。

---

## 二、核心技术方案（分步执行清单）

### Task 0：修复 `getAlgoFlags` 中 `v5-custom` 漏开 `useC` 的缺陷
- **文件**：`app/games/huolong/hint-ai.js`
- **改动**：
  - 在 `getAlgoFlags(algoVersion)` 中将 `useC` 改为与 `isV5Any` 对齐（同时兼容后续 `v6` 系列），确保 `v5-custom` 与 `v5` 默认权重下行为 100% 一致。

### Task 1：新增纯 JS 零依赖特征提取与轻量价值网络推理模块
- **新增文件**：`app/games/huolong/value-net.js`
- **设计要求**：
  1. **统一 16 维零透视特征（`FEATURE_NAMES`）**：确保离线采集（基于 `env.getView`）与线上 PIMC 截断叶节点（基于模拟世界中的己方手牌 + 公开状态）**100% 同源调用同一函数**，杜绝训练/推理特征漂移。建议 16 维全部归一化至约 `[0, 1]` 或 `[-1, 1]`：
     1. `isBankerTeam`：是否庄家队（`1` / `0`）
     2. `handRatio`：剩余手牌比例（`hand.length / 39`）
     3. `trumpRatio`：主牌占当前手牌比例（`trumpCount / Math.max(1, hand.length)`）
     4. `topTrumpRatio`：王与级牌占手牌比例（`topTrumpCount / Math.max(1, hand.length)`）
     5. `bigJokerNorm`：手中大王数 / 3
     6. `smallJokerNorm`：手中小王数 / 3
     7. `masterControlNorm`：手中高牌力牌（`power >= 7000` 或副牌 `A`）数量 / 10，截断 `[0, 1]`
     8. `pairCountNorm`：手中对子/三张组数 / 10，截断 `[0, 1]`
     9. `voidSuitRatio`：己方副牌断门花色数 / 4
     10. `idleScoreNorm`：当前闲家已得分 / 200，截断 `[0, 1.5]`
     11. `needFor120Norm`：`Math.max(0, 120 - idleScore) / 120`
     12. `outsideScoreNorm`：剩余场外总分 / 300，截断 `[0, 1]`
     13. `canReach120`：`idleScore + remainingOutsideScore >= 120 ? 1 : 0`
     14. `bottomBigJokersNorm`：已知底牌大王数 / 3（底牌不可见时为 `0`）
     15. `knownVoidOppNorm`：对手已知断门总数 / 8，截断 `[0, 1]`
     16. `isNextLeaderMyTeam`：下一墩首出是否归本队（`1` / `0`；采集时为当前轮到己方且首出=`1`，跟牌时按当前赢家是否本队估算）
  2. **接口定义**：
     - `extractStateFeatures(ctx)`：接收 `{ hand, trumpSuit, currentLevel, isBankerTeam, idleScore, remainingOutsideScore, bottomBigJokers, knownVoidOppCount, isNextLeaderMyTeam }`，返回长度 16 的 `Float64Array`（或定长数字数组），保证所有值有限（`Number.isFinite`）。
     - `predictValue(features, model)`：纯 JS 前向传播，支持配置化 MLP 结构（推荐 `16 -> 32 (ReLU) -> 16 (ReLU) -> 1 (Linear)`，约 1,089 参数），输出缩放回 `evaluateTerminalPayoff` 量纲（`[-110, 110]`，使用 `clamp(-110, 110, raw * 110)`）。单次推理耗时必须 **< 0.01ms**（避免内存分配，复用临时数组或扁平 `Float32Array` 权重）。
     - `loadValueModel(modelPath)`：按需惰性读取并缓存 `app/games/huolong/value-model.json`（校验结构、维度与有限数值）；若文件不存在或损坏，安全返回 `null`，不抛出异常。
     - `clearValueModelCache()`：供单测使用。

### Task 2：升级离线自我对弈数据采集脚本
- **文件**：`app/scripts/collect-huolong-data.js`
- **改动**：
  1. 复用 `value-net.js` 的 `extractStateFeatures` 输出 16 维特征数组 `x` 与终局目标值 `target`（保留原有统计输出）。
  2. **严格隔离种子空间防过拟合**：默认 `--start 20000`（Dev 集占 `0..63`，Holdout 集占 `10000..10063`，训练集从 `20000` 起彻底无交集）。
  3. 仅采样中盘及残局前状态（例如 `handCount >= 2 && handCount <= 36`），支持 `--deals N`（默认 `400`）、`--explore E`（默认 `0.08`，增加状态分布多样性）、`--out <path>`（默认 `logs/huolong-selfplay.jsonl`）。
  4. 采集时确保 `env.getView` 零透视约束不变。

### Task 3：新增纯 JS 价值网络离线训练脚本
- **新增文件**：`app/scripts/train-huolong-value.js`
- **设计要求**：
  1. **零外部依赖**，纯 Node.js 实现：
     - 读取 `logs/huolong-selfplay.jsonl`，按 `seed` 分组后按 **85% 训练 / 15% 验证** 切分（严禁同一副牌样本同时落入训练集与验证集）。
     - 目标值缩放 `y = target / 110`（落入 `[-1, 1]`）。
     - 网络结构：`16 -> 32 (ReLU) -> 16 (ReLU) -> 1 (Linear)`，He 初始化（确定性种子可复现）。
     - 优化器：Mini-batch Adam（`batchSize=128`，初始 `lr=3e-3`，余弦退火至 `3e-4`，`weightDecay=1e-4`），损失函数采用 **Huber Loss（`delta=0.25`）** 抵抗终局大王翻倍极端值噪声。
     - Early Stopping：最多 `40` epoch，连续 `6` epoch 验证集 MAE 无改善则提前终止，保留验证集最优权重。
  2. **评估输出与保存守卫**：
     - 控制台输出：样本数、特征维度、常数均值基线 MAE/RMSE、最优轮次 Train/Val MAE、Val RMSE、Pearson 相关系数 $r$。
     - 仅当验证集 MAE 显著低于基线（至少降低 15%）且全部权重有限无 NaN 时，将模型参数（权重保留 4 位小数，总文件体积控制 `< 15KB`）写入 `app/games/huolong/value-model.json`。
  3. 在 `package.json` 的 `scripts` 中新增：
     - `"ai:train": "node app/scripts/train-huolong-value.js"`

### Task 4：接入 `hint-ai.js` 的 PIMC 中盘截断叶节点并做多档消融
- **文件**：`app/games/huolong/hint-ai.js`
- **改动**：
  1. **版本控制扩展**：
     - `resolveAlgoVersion` 白名单新增：`'v6-a25'`、`'v6-a45'`、`'v6-a65'`、`'v6-pure'`、`'v6'`（用于控制价值网络与原启发式叶节点的融合权重 $\alpha \in \{0.25, 0.45, 0.65, 1.0\}$）。
     - `getAlgoFlags` 返回 `useValueNet` 与 `valueNetAlpha`。
  2. **PIMC 叶节点融合（`runPimcRollout` 中 `if (!finishedAll)` 分支）**：
     - 当 `useValueNet` 开启且 `loadValueModel()` 返回有效模型时：
       - 仅使用模拟叶节点内 `simHands[player.position]`、当前 `simIdleScore`、剩余场外分（可按已模拟出的分牌从 `memory.remainingOutsideScore` 扣减，严禁读取他人剩余手牌分牌）、`bottomBigJokers`、`knownVoidOppCount`、`isNextLeaderMyTeam`（`curLeader === player.position || isPartnerPos(player.position, curLeader)`）构建 16 维特征。
       - 计算 `nnVal = predictValue(feats, model)`（范围 `[-110, 110]`），与原启发式 `heurVal = myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2)` 做尺度对齐融合：
         `worldValue = heurVal * (1 - alpha) + (nnVal * 0.45 + myTeamScoreGain * 0.65) * alpha`（纯网络档 `v6-pure` 为 `nnVal * 0.5 + myTeamScoreGain * 0.5`；具体系数可在消融中微调）。
       - 若模型未加载（`null`），自动无损降级为 `heurVal`。
  3. **全入口核查**：
     - 核查 `app/games/huolong/index.js` 中 `executeAutoPlay`（`8ms / 10世界`）、`handleRequestHint`（`18ms / 18世界`）和 `app/games/huolong/bot.js` 中 `getHintCards`，确认均通过 `computeVipHint` 统一调用，无绕过新策略的死入口。

### Task 5：离线训练 + 四重门禁消融验证与晋级决策
- **执行步骤**：
  1. 运行数据采集与训练：
     - `node app/scripts/collect-huolong-data.js --deals 400 --explore 0.08 --start 20000`
     - `npm run ai:train`
  2. 运行自定义消融对比，比较 `v6-a25`、`v6-a45`、`v6-a65`、`v6-pure` 相对 `v5` 的表现：
     - **门禁 1（Dev 64 副确定性）**：`BENCH_SET=dev BENCH_DEALS=64 BENCH_PAIRS=v6-a25:v5,v6-a45:v5,v6-a65:v5,v6-pure:v5 node app/scripts/benchmark-huolong-ai.js`
     - **门禁 2（Holdout 64 副确定性）**：`BENCH_SET=holdout BENCH_DEALS=64 BENCH_PAIRS=...`（注意：需确认 `benchmark-huolong-ai.js` 在 `BENCH_PAIRS` 模式下也读取 `BENCH_SET` 以支持在 Holdout 集上跑自定义对比——**需顺手补齐该支持**！）
     - **门禁 3（线上机器人档 `8ms / 10世界`）**：Dev 32 副 + Holdout 32 副均测。
     - **门禁 4（线上 VIP 档 `18ms / 18世界`）**：Dev 32 副 + Holdout 32 副均测。
  3. **严格晋级/保留判定**：
     - **情况 A（最优 $\alpha$ 四重门禁全部 `avgDiff > 0`）**：
       - 将最优 $\alpha$ 固化为 `v6`，把 `resolveAlgoVersion`、`generateCandidates`、`evaluateCandidateAnalytically` 默认版本升级为 `'v6'`；
       - 更新 `app/scripts/benchmark-huolong-ai.js` 默认对比链（追加 `['v6', 'v5']`、`['v6', 'v4']`、`['v6', 'stage58']`、`['v6', 'basic']`，线上两档切为 `v6 vs stage58` 且新增 `v6 vs v5` 线上检验）；
       - 更新 `app/scripts/test-huolong-rules.js` 默认版本断言。
     - **情况 B（四重门禁未能全部 `> 0`）**：
       - **严禁**将 `v6` 设为默认版本，保持默认 `'v5'` 不变；
       - 保留 `value-net.js`、`train-huolong-value.js`、`value-model.json` 与 `v6-*` 可选消融版本，并在 `CHANGELOG.md` 如实记录四重门禁实测数据与结论，供下一轮（R4）继续迭代。

### Task 6：补齐单元测试与文档同步
- **单元测试（`app/scripts/test-huolong-rules.js`）**：新增至少 4 项专项单测：
  1. `value-net.js` 16 维特征提取：返回值长度 16、全部有限且在合理范围，不依赖任何隐藏手牌字段；
  2. `value-net.js` 前向推理：输出有限且在 `[-110, 110]`，连续 1,000 次前向推理平均单次耗时 `< 0.05ms`（远低于预算）；
  3. 模型缺失/异常安全降级：`loadValueModel('non-existent.json')` 返回 `null`，且 `computeVipHint` 在 `v6` 下不抛异常、正常返回合法牌；
  4. `v5-custom` 使用 `DEFAULT_V5_WEIGHTS` 与 `v5` 在 `hand=4 && unknown<=12` 局面下输出 100% 一致（回归验证 `useC` 修复）。
- **文档同步**：
  - `CHANGELOG.md`：记录本阶段改动内容、涉及文件、训练指标、四重门禁对比数据与全套测试结果；
  - `README.md`：如 `v6` 晋级默认，同步更新攉龙 AI 智能出牌引擎说明与 `npm run ai:train` 脚本说明；若未晋级，补充 R3 离线训练与推理工具链说明。

---

## 三、涉及文件清单

| 文件路径 | 操作 | 说明 |
|---------|------|------|
| `app/games/huolong/value-net.js` | 新增 | 16 维零透视特征提取、纯 JS MLP 推理、安全模型加载与降级 |
| `app/games/huolong/value-model.json` | 新增 | 离线训练生成的轻量 MLP 权重文件（`< 15KB`，保留 4 位小数） |
| `app/scripts/train-huolong-value.js` | 新增 | 纯 JS 零依赖价值网络离线训练脚本（Adam + Huber Loss + Early Stopping） |
| `app/scripts/collect-huolong-data.js` | 修改 | 复用 `extractStateFeatures` 输出 16 维特征，默认 `start=20000` 隔离种子 |
| `app/games/huolong/hint-ai.js` | 修改 | 修复 `v5-custom` 的 `useC` 缺陷；接入 `v6-*` PIMC 叶节点价值网络评估与降级 |
| `app/scripts/benchmark-huolong-ai.js` | 修改 | 修复 `BENCH_PAIRS` 模式下读取 `BENCH_SET`（支持 Holdout 自定义消融）；按门禁结果决定是否将默认链晋级至 `v6` |
| `app/scripts/test-huolong-rules.js` | 修改 | 新增 4 项 R3 价值网络与 `useC` 回归单测 |
| `package.json` | 修改 | 新增 `"ai:train": "node app/scripts/train-huolong-value.js"` |
| `README.md`、`CHANGELOG.md` | 修改 | 同步功能/工具链说明与阶段实验/验证记录 |

---

## 四、验收标准（全部 100% 达标）

1. **零透视与零依赖红线**：
   - `value-net.js`、`collect-huolong-data.js`、`hint-ai.js` 严禁读取他人隐藏手牌或未公开底牌；
   - 不新增任何第三方 npm 依赖，`npm audit --omit=dev` 保持 **0 漏洞**。
2. **性能与安全性**：
   - 单次 MLP 推理耗时 `< 0.05ms`（目标 `< 0.01ms`），线上机器人 `8ms` 与 VIP `18ms` 档位无超时退化；
   - `value-model.json` 体积 `< 15KB`；文件缺失或格式异常时自动无损降级回原启发式，零异常。
3. **四重门禁对比验收**：
   - 完整输出 Dev 64 副、Holdout 64 副、机器人 `8ms/10世界`、VIP `18ms/18世界` 的胜/平/负副数与 `avgDiff`；
   - 仅当四重门禁全部 `avgDiff > 0` 时才可将 `v6` 设为线上默认版本，否则保留 `v5` 默认值并如实记录实验结果。
4. **全量自动化校验 100% 通过**：
   - `node --check` 校验全部新增/修改 JS 文件 0 语法错误；
   - `npm run lint` **0 报错**；
   - `npm run test:rules` **全部通过**（含新增 4 项 R3 单测）；
   - `npm run test:ai-bench` **全部通过**；
   - `npm run test:mobile` **全部通过**；
   - `npm run verify` **全部通过（0 失败）**；
   - `npm audit --omit=dev` **0 漏洞**。
5. **全入口接入核查**：
   - 确认 `app/games/huolong/index.js` 中 `executeAutoPlay`、`handleRequestHint` 及 `bot.js` 中 `getHintCards` 均走统一 `computeVipHint` 入口，不存在策略未生效的遗漏路径。
