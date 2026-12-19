# 攉龙 AI 优化执行方案（V5-B：保底与保分动态权衡优化）

> **所属项目**：`huolong`（仓库：`F:/huolong/huolong`）  
> **方案制定**：技术经理（Gemini Neon）  
> **红线提醒**：严禁偷看他人隐藏手牌或未公开底牌（零透视）；严禁新增第三方依赖（零依赖纯 JS）；严禁直接修改 `v5` 默认行为，必须通过单因素消融与大规模四重门禁（Dev 128 + Holdout 128 + 线上机器人 8ms + 线上 VIP 18ms）全正验证后方可晋级默认版本。

---

## 一、现状诊断（精确到 `hint-ai.js` 函数与行号）

经逐行核查 `app/games/huolong/hint-ai.js` 与 `app/games/huolong/settlement.js`，当前 V5 算法在「保分 vs 保底/抠底」博弈权衡上存在 **4 处结构性短板**：

### 1. 局势判定为硬阶跃二元切换，缺乏「保分已失守」的前瞻识别
- **位置**：`app/games/huolong/hint-ai.js:329-380`（`analyzeScoreSituation`）
- **现状**：
  - 庄家视角（351–356 行）：只要 `idleScore < 120` 且 `maxPossibleIdleScore >= 120`，一律判为 `banker_defend_120`；**必须等到闲家真实得分 `>= 120` 后**才切到 `banker_protect_bottom`。
  - 闲家视角（365–369 行）：只要 `idleScore < 120` 且 `maxPossibleIdleScore >= 120`，一律判为 `idle_chase_120`。
- **问题机理**：
  - 当闲家已得 `105` 分（`needForBanker = 15`），而场外余分仍有 `140` 分、剩余十余墩时，庄家客观上几乎不可能拦住 120 分。但 AI 仍停留在 `banker_defend_120`（`scoreStakes = 1.55`），继续用大王/主级牌去拼抢眼前的 10~15 分，等闲家破 120 后大主耗尽，被闲家轻松抠底（终局收益从 `-14` 恶化为 `-24`，含大王底牌时恶化至 `-48 / -84 / -110`）。
  - 对偶地，当闲家差 `85` 分而场外只剩 `95` 分（追 120 希望极微）时，闲家 AI 仍按 `idle_chase_120` 乱砸大主追分，结果既未上 120 又丧失末墩抠底阻庄升级的能力。

### 2. 对「保底/抠底成功概率」零建模，希望渺茫时仍盲目死捂主牌
- **位置**：`app/games/huolong/hint-ai.js:1169-1201`（`evaluateCandidateAnalytically` 中的 `needKouDiProtect`、`scoreStakes`、`baseSpendCost`）
- **现状**：`needKouDiProtect` 是静态布尔开关，只要进入 `banker_protect_bottom` / `banker_locked` / `idle_locked_seek_koudi` / `idle_desperate_koudi`，就一律把 `scoreStakes` 压低至 `0.65`、把大主消耗成本（`baseSpendCost`）上调至高档（大王 `42`、小王 `32`、主级牌 `24`）。
- **问题机理**：当己方主牌单薄、无绝顶大主且对手主牌很厚时，己方末墩保底/抠底概率极低（`< 20%`）。此时盲目压低 `scoreStakes` 或死捂零星主牌，会导致“底保不住、分也没抢到”的双输；反之在保底希望大时，若又处于 `banker_defend_120` 临界区，反而没有足够的大主保护权重。

### 3. 底牌大王翻倍价值未传导至中盘决策，且跟牌压过分支缺少绝顶保底主保护
- **位置**：`settlement.js:211-235`、`hint-ai.js:386-409`（`evaluateTerminalPayoff`）、`hint-ai.js:607-619`（`isSoleBossTrumpPlay`）、`hint-ai.js:1280, 1314-1440, 1495`
- **现状**：
  - 按 `settlement.js` 真实计分，**保底/抠底的边际价值随底牌大王数剧烈放大**：
    - `0` 大王：保底 vs 被抠底差 `10` 分（`14` vs `24`），而守住 120 分线差 `38` 分（`-24` vs `+14`）→ 无大王时「保 120」权重显著高于「保底」；
    - `1` 大王：抠底升 3 级，保底/抠底边际价值跃升至 `34` 分（`14` vs `48`）→ 与 120 分线旗鼓相当；
    - `2` 大王：抠底升 6 级，保底/抠底边际价值高达 `70` 分（`14` vs `84`）；
    - `3` 大王：抠底直接打通，保底/抠底边际价值高达 `96` 分（`14` vs `110`）。
  - 但当前 `hint-ai.js` 仅在 `isEndgame && needKouDiProtect && memory.bottomBigJokers > 0` 时给了一个 `+6` 的 `tempoBonus`（第 1320 行），中盘（`hand > 6`）对 `bottomBigJokers` 几乎无感。
  - `isSoleBossTrumpPlay` 在首出分支仅在 `hand <= 2` 触发（1280 行），在压不过分支在 `hand <= 6` 触发（1495 行），而**跟牌压过分支（`iBeat`，1314–1440 行）完全没有对“为了抢一小墩分而交出唯一绝顶保底主牌”的惩罚**。

### 4. PIMC 中盘 3 墩截断叶节点权重固定，与解析层保底意图冲突
- **位置**：`app/games/huolong/hint-ai.js:2038-2046`（`runPimcRollout` 中 `!finishedAll` 分支）
- **现状**：中盘（`hand > 6`）PIMC 仅前瞻 3 墩后即截断，叶节点估值硬编码为：
  `heurVal = myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2)`
- **问题机理**：即便解析层判断应“放弃小分、留主保底”，PIMC 截断层仍以固定 `1.15` 倍数追捧眼前的 3 墩分差，且 `remainMasterBonus` 不随 `keepBottomProb` 与 `bottomBigJokers` 动态缩放，导致 PIMC 融合时把保底着法重新拉回贪分着法。

---

## 二、零透视量化建模设计（保底概率 × 保分局势 × 底牌价值）

新增纯函数 `computeBottomVsScoreTradeoff(player, gs, memory, situation)`（位于 `app/games/huolong/hint-ai.js`，**100% 零透视**，仅使用己方手牌 `player.hand` 与 `memory` 公开记牌状态，时间复杂度 `O(hand.length)`）：

### 1. 闲家达标 120 分概率 `idleReach120Prob ∈ [0, 1]`
- 若 `situation.idleScore >= 120` → `1.0`；
- 若 `!situation.canReachBanker`（即 `maxPossibleIdleScore < 120`）→ `0.0`；
- 否则记公开剩余总分 `availScore = Math.max(1, memory.remainingOutsideScore + memory.tableScore)`，需求占比 `needRatio = situation.needForBanker / availScore`：
  - 当 `needRatio` 极小（例如闲家只差 15 分，场外还剩 150 分，`needRatio = 0.10`），闲家破 120 几乎已成定局；
  - 当 `needRatio` 极大（例如闲家还差 80 分，场外只剩 100 分，`needRatio = 0.80`），闲家很难凑齐 120；
  - 计算连续估计：`rawProb = clamp(0, 1, 1 - (needRatio - 0.14) / 0.52)`；
  - 残局轮次温和修正：当 `tricksLeft <= 6` 且 `needForBanker > tricksLeft * 10` 时，按余墩承载上限适当下调 `idleReach120Prob`。

### 2. 我方保底/抠底概率 `keepBottomProb ∈ [0.05, 0.95]`（零透视）
仅基于己方手牌与公开记牌 `memory`：
- `myMainCards`：己方手牌中的主牌数组；`myMainCount = myMainCards.length`；
- `unknownMain = memory.unknownByBucket.__main__ || []`；`unknownMainCount = unknownMain.length`；
- `myBossTrumps`：己方主牌中，在 `unknownMain` 里已无更大单牌的**绝顶主牌**张数；
- `myTopTrumps`：己方 `power >= 7000`（王 + 级牌）张数；
- `myTrumpPairs`：己方主牌对子/三张组数（末墩多张主牌具备极强保底/抠底统治力）；
- `oppsVoidMain = 2 - countOppsWithTrump(player, memory)`（已知断主的对手人数，0~2）；
- `myMainRatio = myMainCount / Math.max(1, myMainCount + unknownMainCount / 3)`（己方主牌相对场均厚度）。
- 概率估计：
  - 若 `myMainCount === 0`（己方完全无主）：`keepBottomProb = 0.08 + oppsVoidMain * 0.06`（仅寄希望于对家）；
  - 否则：
    ```js
    keepBottomProb = clamp(0.05, 0.95,
      0.32
      + Math.min(3, myBossTrumps) * 0.20
      + Math.min(3, Math.max(0, myTopTrumps - myBossTrumps)) * 0.07
      + Math.min(2, myTrumpPairs) * 0.08
      + oppsVoidMain * 0.13
      + clamp(-0.16, 0.16, (myMainRatio - 1) * 0.22)
    );
    ```

### 3. 底牌价值因子 `bottomValueFactor`（严格对齐 `settlement.js`，绝不偷看底牌）
- `knownBJ = memory.bottomBigJokers || 0`（无大王且非庄家时为 `0`，严格遵守零透视）：
  - `knownBJ === 0`：`bottomDelta = 10`，`bottomValueFactor = 1.0`
  - `knownBJ === 1`：`bottomDelta = 34`，`bottomValueFactor = 1.65`
  - `knownBJ === 2`：`bottomDelta = 70`，`bottomValueFactor = 2.20`
  - `knownBJ >= 3`：`bottomDelta = 96`，`bottomValueFactor = 2.60`

### 4. 三种核心情形的统一动态权衡（同时覆盖庄家与闲家对偶视角）

定义以下状态信号与连续权重（全部参数收入 `DEFAULT_V5_WEIGHTS` 可调，默认行为对 `v5` 零侵入）：

- **保分是否失守 / 已锁定**：
  - 庄家视角：`scoreDefenseDoomed = (idleReach120Prob >= 0.84)`（含 `idleScore >= 120`），`scoreLocked = (idleReach120Prob <= 0.12)`；
  - 闲家视角：`scoreChaseHopeless = (idleReach120Prob <= 0.16)`，`scoreLocked = (idleScore >= 120)`；
  - 通用“120 分线已大概率定局”：`scoreLineDecided = amBankerTeam ? (scoreDefenseDoomed || scoreLocked) : (scoreChaseHopeless || scoreLocked)`。
- **保底/抠底是否希望渺茫**：
  - `bottomHopeless = (keepBottomProb <= 0.22)`；
  - `bottomContestible = (keepBottomProb >= 0.30)`。

据此统一推导出两个核心动态倍率 `dynamicScoreStakes` 与 `bottomProtectWeight`：

| 情形 | 触发条件 | 战略决策 | `dynamicScoreStakes`（分牌权重） | `bottomProtectWeight`（保底护主权重） |
| --- | --- | --- | --- | --- |
| **情形 A：保分已失守/已定局 + 保底有戏** | `scoreLineDecided && bottomContestible` | **转入死保底 / 死拼抠底**：不为了眼前 5~15 分拆大主或交出绝顶主 | 平滑降至 `0.55 ~ 0.72`（庄家零封 `banker_blowout_hunt` 除外） | 提升至 `(1.15 + keepBottomProb * 0.55) * bottomValueFactor` |
| **情形 B：保底希望渺茫** | `bottomHopeless`（无论是否在临界线） | **果断放弃保底幻想，优先保分/压分**：能拦 120 拦 120，拦不住也尽量压低对手得分/多抓分 | 抬升/维持至 `1.45 ~ 1.65`（即使已过 120 也不躺平，尽量少给对手冲 300/抢节奏） | 压低至 `0.35`（不死捂零星小主） |
| **情形 C：双方焦灼（保分和保底都有机会）** | `!scoreLineDecided && !bottomHopeless` | **按期望收益动态平衡**：按 `bottomDelta / 38` 与 `keepBottomProb` 动态权衡 | `1.25 ~ 1.55`（随 `idleReach120Prob` 越接近 `0.5` 越高） | `(0.65 + keepBottomProb * 0.45) * bottomValueFactor`（含大王底牌时自动向保底倾斜） |

> **与 `solveEndgame` 的协同**：当 `hand <= 4 && unknown <= 12` 触发残局精确求解器 `solveEndgame` 时，求解器直接基于 `evaluateTerminalPayoff` 精确搜索终局收益，本方案**不干扰**精确求解器，仅在求解器未触发的中盘与前残局（`hand >= 5` 或未知牌较多时）发挥作用。

---

## 三、单因素消融版本设计（严禁直接覆盖 `v5` 默认）

在 `resolveAlgoVersion` / `getAlgoFlags` 中新增 4 个独立实验开关，做严格单因素消融：

1. **`v5-b1`（解析层动态权衡）**：
   - 接入 `computeBottomVsScoreTradeoff`；
   - `evaluateCandidateAnalytically` 中用 `dynamicScoreStakes` 替代硬阶跃 `scoreStakes`，用 `bottomProtectWeight` 动态调节 `baseSpendCost` 中大主消耗系数与 `tempoBonus`（末墩/后盘抢先手控节奏）。
2. **`v5-b2`（跟牌护绝顶保底主 + 控牌窗口扩展）**：
   - 在 `v5-b1` 基础上，在跟牌压过分支（`iBeat`）与首出分支中：
     - 当 `bottomProtectWeight >= 1.1` 且 `hand.length <= 10` 时，若当前候选动作消耗了己方**唯一绝顶大主**（`isSoleBossTrumpPlay(..., 10)`），而本墩桌上分收益 `swingBase * dynamicScoreStakes` 远低于 `bottomProtectWeight * 18`（即“为了区区 0~10 分交出唯一保底大王/绝顶主”），施加动态惩罚 `-bottomProtectWeight * 16`；
     - 若处于情形 B（`bottomHopeless`），关闭不必要的残局留主惩罚，释放主牌用于抢分/毙分。
3. **`v5-b3`（PIMC 中盘 3 墩截断叶节点同源对齐）**：
   - 独立检验（或叠加在 `v5-b1`/`v5-b2` 之上）：在 `runPimcRollout` 的 `!finishedAll` 分支中，将固定启发式：
     `heurVal = myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2)`
     升级为动态局势感知叶节点估值：
     - `scoreCoeff = 0.75 + 0.45 * clamp(0.4, 1.6, dynamicScoreStakes)`；
     - `masterCoeff = clamp(0.5, 2.2, bottomProtectWeight)`；
     - `heurVal = myTeamScoreGain * scoreCoeff + remainMasterBonus * masterCoeff + (firstTrickWon ? 4 : -2)`。
4. **`v5-b`（最终候选汇总版）**：
   - **只合入**单因素消融中四重门禁均呈正收益（`avgDiff > 0`）的因子；任一因子在 Holdout 或线上双档为负，必须剔除回退。

---

## 四、大规模测试与统计显著性验证方案

### 1. 扩展 `app/scripts/benchmark-huolong-ai.js` 专项指标
在不破坏原有 `npm run test:ai-bench` 断言与输出格式的前提下，增强 `playSingleDeal` 与 `runDuplicateMatchup` 的统计输出（在 `BENCH_PAIRS` 自定义消融模式或 `BENCH_STATS=1` 时打印）：
- `avgDiff`（场均净胜分差）与 `winDeals / tieDeals / lossDeals`
- **统计显著性**：计算每副牌差值 `diff_i` 的标准差与标准误 `SE = std / sqrt(N)`、`t = avgDiff / SE`（帮助判断收益是否超过随机噪声）
- **保底与保分专项诊断指标**（A 视角 vs B 视角）：
  - `bankerKeepBottomRate`（庄家保底率 %）
  - `idleKouDiRate`（闲家抠底率 %）
  - `idleReach120Rate`（闲家破 120 率 %）
  - `bigJokerAvgDiff`（含大王底牌局 `bottomBigJokers > 0` 的子集净胜分差与副数）

### 2. 大规模四重门禁执行命令（Windows PowerShell 5.1 语法）

1. **门禁 1 — Dev 128 副确定性消融**：
   ```powershell
   $env:BENCH_SET='dev'; $env:BENCH_DEALS='128'; $env:BENCH_PAIRS='v5-b1:v5,v5-b2:v5,v5-b3:v5,v5-b:v5'; node app/scripts/benchmark-huolong-ai.js
   ```
2. **门禁 2 — Holdout 128 副确定性消融（`seedOffset=10000`，彻底防过拟合）**：
   ```powershell
   $env:BENCH_SET='holdout'; $env:BENCH_DEALS='128'; $env:BENCH_PAIRS='v5-b1:v5,v5-b2:v5,v5-b3:v5,v5-b:v5'; node app/scripts/benchmark-huolong-ai.js
   ```
3. **门禁 3 — 线上机器人档 `8ms / 10世界`（Dev 64 副 + Holdout 64 副）**：
   ```powershell
   $env:BENCH_SET='dev'; $env:BENCH_DEALS='64'; $env:BENCH_WORLDS='10'; $env:BENCH_MAX_MS='8'; $env:BENCH_PAIRS='v5-b:v5'; node app/scripts/benchmark-huolong-ai.js; $env:BENCH_SET='holdout'; node app/scripts/benchmark-huolong-ai.js
   ```
4. **门禁 4 — 线上 VIP 档 `18ms / 18世界`（Dev 64 副 + Holdout 64 副）**：
   ```powershell
   $env:BENCH_SET='dev'; $env:BENCH_DEALS='64'; $env:BENCH_WORLDS='18'; $env:BENCH_MAX_MS='18'; $env:BENCH_PAIRS='v5-b:v5'; node app/scripts/benchmark-huolong-ai.js; $env:BENCH_SET='holdout'; node app/scripts/benchmark-huolong-ai.js
   ```

### 3. 严苛晋级红线
- **晋级条件（全部同时满足才可将默认版本由 `v5` 切为 `v5-b` / `v6`）**：
  1. Dev 128 副 `avgDiff > 0`；
  2. Holdout 128 副 `avgDiff > 0`（且 `t >= 1.0` 或胜副数显著大于负副数，排除纯噪声）；
  3. 机器人 `8ms/10` Dev 64 与 Holdout 64 均 `avgDiff > 0`；
  4. VIP `18ms/18` Dev 64 与 Holdout 64 均 `avgDiff > 0`；
  5. 若大王底牌子集 `bigJokerAvgDiff` 显著恶化，严禁晋级。
- **不达标处理**：如任一门禁 `avgDiff <= 0`，**严禁覆盖 `v5` 默认值**，保留最佳消融开关与增强后的基准脚本统计能力，将完整实验表与根因分析写入 `CHANGELOG.md` 并升级技术经理评估下一轮调优方向。

---

## 五、可执行任务拆解（供「项目开发」直接落地）

| 任务 | 涉及文件 | 核心改动 |
| --- | --- | --- |
| **Task 1：量化建模与消融开关** | `app/games/huolong/hint-ai.js` | 新增 `computeBottomVsScoreTradeoff`（导出供单测）；`resolveAlgoVersion` & `getAlgoFlags` 新增 `v5-b1`/`v5-b2`/`v5-b3`/`v5-b` 开关；`DEFAULT_V5_WEIGHTS` 保持 `v5` 零行为漂移。 |
| **Task 2：接入解析层与 PIMC 叶节点** | `app/games/huolong/hint-ai.js` | 按开关分别接入 `v5-b1`（动态 `scoreStakes` 与 `cardSpendCost`）、`v5-b2`（跟牌/首出护唯一绝顶保底主 + 情形 B 释放小主）、`v5-b3`（PIMC `!finishedAll` 叶节点动态 `scoreCoeff`/`masterCoeff`）。 |
| **Task 3：基准脚本扩展专项指标** | `app/scripts/benchmark-huolong-ai.js` | 补充标准误 `SE`、`t-stat`、庄家保底率、闲家抠底率、破 120 率及含大王底牌局 `bigJokerAvgDiff` 输出（保持默认 `npm run test:ai-bench` 断言 100% 向后兼容）。 |
| **Task 4：运行大规模消融与四重门禁** | （命令行实测） | 按第四节命令依次跑完 Dev 128 / Holdout 128 / 机器人 `8ms/10`（64+64）/ VIP `18ms/18`（64+64），根据真实数据剪枝无效因子并形成 `v5-b` 最终结论（达标才切默认，否则保持 `v5`）。 |
| **Task 5：补齐专项单测** | `app/scripts/test-huolong-rules.js` | 新增至少 **4 项**专项单测：<br>1. **场景 1（保不住分转保底）**：庄家视角闲家 105 分且场外余分 ≥ 120 分、庄家手握大王 + 小牌 → `computeBottomVsScoreTradeoff` 判定 `scoreDefenseDoomed=true`、`bottomProtectWeight > 1.2`，跟牌压一小墩 5 分时不交大王；<br>2. **场景 2（保底渺茫转保分）**：己方 0 张大主/主牌极少、对手未断主 → 判定 `bottomHopeless=true`、`dynamicScoreStakes >= 1.4`、`bottomProtectWeight <= 0.4`，优先保分/抢分；<br>3. **场景 3（高价值底牌大王护主）**：底牌含 2 张大王可见时，`bottomProtectWeight` 显著高于 0 大王底牌，保底控主权重生效；<br>4. **零透视与向后兼容**：`computeBottomVsScoreTradeoff` 不读取隐藏底牌/他人手牌；`v5` 默认输出与改动前 100% 一致。 |
| **Task 6：全入口核查与文档同步** | `app/games/huolong/index.js`、`bot.js`、`CHANGELOG.md`、`README.md` | 核查 `executeAutoPlay`（8ms/10）、`handleRequestHint`（18ms/18）与 `getHintCards` 全量统一走 `computeVipHint` 无绕过路径；如实将消融数据、保底率/抠底率与全量校验结果写入 `CHANGELOG.md`（若晋级默认则同步 `README.md`）。 |

---

## 六、交付与验收红线

1. 全部校验 100% 通过（0 报错、0 失败、0 跳过、0 漏洞）：
   - `node --check app/games/huolong/hint-ai.js`、`node --check app/scripts/benchmark-huolong-ai.js`、`node --check app/scripts/test-huolong-rules.js`
   - `npm run lint`
   - `npm run test:rules`（含新增 4 项保底/保分动态权衡专项单测）
   - `npm run test:ai-bench`
   - `npm run verify`
   - `npm audit --omit=dev`
2. **严禁非攉龙大王执行任何 Git 写操作**；完成后交「项目测试」与「技术经理」全量文件验收，通过后由攉龙大王统一提交并同步 `anti` / `main`。
