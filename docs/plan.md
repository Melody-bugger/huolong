# 攉龙 AI V5-B 缺陷修复与得分/保底期望收益权衡（阶段 76）

> **所属项目**：`huolong`（仓库：`F:/huolong/huolong`）  
> **方案制定**：技术经理（Gemini Neon）  
> **红线提醒**：严禁偷看他人隐藏手牌或未公开底牌（零透视）；严禁新增第三方依赖（零依赖纯 JS）；严禁直接修改 `v5` 默认行为，必须通过大规模四重门禁（Dev 128 + Holdout 128 + 线上机器人 8ms + 线上 VIP 18ms）全正验证后方可晋级默认版本。

---

## 一、背景与现状诊断

阶段 75 已完成 V5-B 基础框架（`computeBottomVsScoreTradeoff` 量化建模 + 消融开关 `v5-b1/b2/b3/b`），并通过技术经理全量文件终验。但在代码深入审查中发现 **4 处确定性缺陷**，直接影响「得分 vs 保底」的博弈权衡准确性：

### 缺陷 1：`cardSpendCost` 插值外推失真（P0-1）
- **位置**：`app/games/huolong/hint-ai.js:1392`
- **问题**：当 `bottomProtectWeight` 极高（如 2.20）时，插值参数 `t = clamp(0, 1, (bottomProtectWeight - 0.35) / (1.15 - 0.35))` 计算为 `t = 2.31`，超出 `[0, 1]` 范围。大王消耗成本被外推至 `28 + (42 - 28) * 2.31 = 60`，远超 `highCost=42` 上限，导致 AI 在关键分墩上「过度舍不得出王」，反而丢掉 120 分红线。
- **根因**：插值公式未对 `t` 做 `[0, 1]` 强制钳位。

### 缺陷 2：`dynamicScoreStakes` 情形 B 逻辑错位（P0-2）
- **位置**：`app/games/huolong/hint-ai.js:519-522`
- **问题**：当闲家已过 120 分（`scoreLineDecided=true`）且保底无望（`bottomHopeless=true`）时，代码仍掉进情形 B（`!bottomHopeless` 分支），把 `dynamicScoreStakes` 拉高到 `1.65`。此时闲家应转入「冲抠底/死守底」象限（`dynamicScoreStakes=0.40~0.65`），而非继续无效贪分。
- **根因**：情形 B 的触发条件 `!bottomHopeless` 未排除「已定局 + 保底无望」的特殊场景。

### 缺陷 3：`runPimcRollout` 忽略 `options.weights`（P1-1）
- **位置**：`app/games/huolong/hint-ai.js:2132`
- **问题**：`usePimcDynamic` 分支直接硬传 `DEFAULT_V5_WEIGHTS`，导致后续调参/自定义权重无法传导至 PIMC 叶节点估值，破坏了消融实验的可控性。
- **根因**：未从 `options` 中解析并透传 `weights`。

### 缺陷 4：空 `if` 占位与「零分打通/交叉局」目标缺失（P1-2）
- **位置**：`app/games/huolong/hint-ai.js:1579-1581`
- **问题**：
  1. `if (useBottomVsScore && dynamicTradeoff && dynamicTradeoff.bottomHopeless && isEndgame && needKouDiProtect)` 只有注释没有实际代码。
  2. 在 `evaluateTerminalPayoff` 中存在明确的四档终局收益（零封打通 / 抠底 / 破 120 / 保庄），但缺少「交叉保平局（止损 `±14`）」的明确判定。
  3. 闲家视角：未过 120 分时优先过 120；一旦过了 120 分且无望 300 分打通，分牌边际价值骤降，所有资源转入末墩抢抠底。
  4. 庄家视角：保不住 120 分时不要再乱砸大主死拼小分，改为保住底牌（尤其底有大王时）把损失锁在 `-14` 而不是 `-48 ~ -120`。

---

## 二、零透视量化建模升级（四象限「胜/平/止损」权衡）

在 `computeBottomVsScoreTradeoff` 中新增**四象限判别逻辑**，替代原三情形硬阶跃：

### 1. 新增关键状态信号（零透视，仅用 `player.hand` + `memory`）
- **`blowoutPossible`**：是否还可能零封/打通
  - 庄家视角：`amBankerTeam && idleScore === 0 && tricksLeft <= 12`（闲家零分且剩余墩数不多）
  - 闲家视角：`!amBankerTeam && (idleScore + memory.remainingOutsideScore + memory.tableScore >= 300)`（理论总分可达 300）
- **`scoreLineDecided`**：120 分线是否已大概率定局（保留阶段 75 定义）
- **`bottomHopeless`**：保底/抠底希望渺茫（`keepBottomProb <= 0.22`）

### 2. 四象限权衡（替代原情形 A/B/C）

| 象限 | 触发条件 | 战略决策 | `dynamicScoreStakes` | `bottomProtectWeight` |
| --- | --- | --- | --- | --- |
| **象限 1：双未定 · 焦灼局** | `!scoreLineDecided && !bottomHopeless` | 按期望收益动态平衡：边际分数价值 `scoreValue=28`，边际保底价值 `bottomValue=bottomDelta`，用概率加权比值连续平滑 | `clamp(0.65, 1.65, 0.70 + 0.90 * scoreTension * (28 / Math.max(20, bottomDelta * 0.45 + 18)))`，其中 `scoreTension = 4 * idleReach120Prob * (1 - idleReach120Prob)` | `clamp(0.35, 1.85, (0.55 + 0.75 * keepBottomProb + 0.35 * bottomTension) * bottomValueFactor)`，其中 `bottomTension = 4 * keepBottomProb * (1 - keepBottomProb)` |
| **象限 2：120 分已定局 · 冲抠底/死守底** | `scoreLineDecided && !blowoutPossible` | 不再无意义贪分，全力冲抠底或死守底牌 | `clamp(0.40, 0.65, 0.45 + 0.20 * keepBottomProb)`（彻底修复原闲家已过 120 还给 `1.65` 贪分的 Bug） | `clamp(1.00, 2.00, (1.10 + 0.55 * keepBottomProb) * bottomValueFactor)` |
| **象限 3：保底无望但 120 分未定 · 保交叉止损局** | `!scoreLineDecided && bottomHopeless` | 锁定用 120 分交叉局止损（`-14 / +14`） | `clamp(1.40, 1.70, 1.40 + 0.30 * (1 - Math.abs(idleReach120Prob - 0.5)))` | `0.35`（释放主牌保 120 分） |
| **象限 4：零封/300 打通冲刺局** | `blowoutPossible` | 优先严防放分或全力抓分 | `1.55` | `clamp(1.35, 2.20, bottomValueFactor * (1 + keepBottomProb * 0.5))`（底牌大王数越多护主权重越高） |

### 3. 特殊例外（象限 2 内部）
- 若 `amBankerTeam && idleScore >= 120 && bottomHopeless`（庄家 120 已失守、底牌也基本保不住），不再死护底牌，`bottomProtectWeight = 0.45`，允许及时垫小/抓边角分防被打通。

### 4. 修正 `keepBottomProb` 末期失真（约第 461 行）
- 保留原绝顶主/王/对子/对手断主计算，但在 `unknownMainCount === 0`（场外已无主牌）且 `myMainCount >= 1` 时，直接把 `keepBottomProb` 设为至少 `0.90`。

---

## 三、PIMC 叶节点对齐（`v5-b3` / `v5-b`）

在 `runPimcRollout` 的 `!finishedAll` 分支中，按与 `evaluateCandidateAnalytically` 相同的象限目标缩放 `myTeamScoreGain` 和 `remainMasterBonus`：

```js
if (flags.usePimcDynamic && dynamicTradeoff) {
  const scoreCoeff = clamp(0.45, 1.60, dynamicTradeoff.dynamicScoreStakes);
  const masterCoeff = clamp(0.45, 1.85, dynamicTradeoff.bottomProtectWeight);
  heurVal = myTeamScoreGain * scoreCoeff + remainMasterBonus * masterCoeff + (firstTrickWon ? 4 : -2);
  
  // 中盘交叉局底牌激励项（闲家已过 120 分后，显式奖励手里还留着绝顶大主的模拟分支）
  if (dynamicTradeoff.scoreLineDecided && !amBankerTeam) {
    const myBossTrumps = simHands[player.position].filter(c => getCardPower(c, trumpSuit, currentLevel) >= 10000).length;
    if (myBossTrumps > 0) heurVal += 6;
  }
}
```

**关键修复**：
- 第 2132 行：从 `options` 中解析 `weights`（默认 `DEFAULT_V5_WEIGHTS`），透传给 `computeBottomVsScoreTradeoff`。
- 第 2261-2269 行：移除内层 `algoVersion` 遮蔽，将 `dynamicTradeoff` 计算外提至 `for (let w...)` 循环之外只算一次。

---

## 四、跟牌压过分支护唯一绝顶保底主（`v5-b2` / `v5-b`）

在 `evaluateCandidateAnalytically` 的跟牌压过分支（`iBeat`）中，当 `useTrumpProtect && bottomProtectWeight >= 1.1 && hand.length <= 10` 时：

```js
if (flags.useTrumpProtect && dynamicTradeoff && dynamicTradeoff.bottomProtectWeight >= 1.1 && hand.length <= 10) {
  const isSoleBoss = isSoleBossTrumpPlay(cards, player.hand, memory, trumpSuit, currentLevel, 10);
  if (isSoleBoss) {
    const swingBase = getTeamScoreGain(cards, player, gs);
    const bottomProtectValue = dynamicTradeoff.bottomProtectWeight * 18;
    if (swingBase * dynamicTradeoff.dynamicScoreStakes < bottomProtectValue) {
      utility -= bottomProtectValue - swingBase * dynamicTradeoff.dynamicScoreStakes;
    }
  }
}
```

**关键修复**：
- 第 1569 行：`isSoleBossTrumpPlay` 调用补齐 `memory` 参数（函数签名第 3 参）。
- 第 1565 行：惩罚公式改为 `utility -= bottomProtectValue - swingBase * dynamicScoreStakes`，避免多乘 18 倍。

---

## 五、清理空 `if` 块与补实「交叉止损」逻辑

将第 1579-1581 行的空 `if` 块补实为：

```js
// 交叉止损局（象限3）：保底无望但 120 分未定 + 残局，仅对出主牌候选激励释放主牌保 120 分
if (flags.useBottomVsScore && dynamicTradeoff && dynamicTradeoff.bottomHopeless && !dynamicTradeoff.scoreLineDecided && isEndgame && effIsMain) {
  utility += 6;
}
```

---

## 六、可执行任务拆解（供「项目开发」直接落地）

| 任务 | 涉及文件 | 核心改动 |
| --- | --- | --- |
| **Task 1：修复 4 处确定性缺陷** | `app/games/huolong/hint-ai.js` | 1. 第 1392 行插值参数 `t` 强制 `clamp(0, 1, ...)`；2. 第 2132 行透传 `options.weights`；3. 第 1579-1581 行补实交叉止损逻辑；4. 第 519-522 行情形 B 触发条件排除「已定局 + 保底无望」。 |
| **Task 2：升级 `computeBottomVsScoreTradeoff` 为四象限模型** | `app/games/huolong/hint-ai.js`（约第 401-548 行） | 新增 `blowoutPossible` 判别；替换原情形 A/B/C 为四象限权衡表；修正 `keepBottomProb` 末期失真（`unknownMainCount === 0` 时至少 `0.90`）。 |
| **Task 3：PIMC 叶节点对齐（`v5-b3` / `v5-b`）** | `app/games/huolong/hint-ai.js`（约第 2268-2276 行） | 按象限目标缩放 `scoreCoeff` / `masterCoeff`；新增中盘交叉局底牌激励项（`+6`）；透传 `options.weights`。 |
| **Task 4：跟牌压过分支护唯一绝顶保底主（`v5-b2` / `v5-b`）** | `app/games/huolong/hint-ai.js`（约第 1569 行） | 补齐 `isSoleBossTrumpPlay` 的 `memory` 参数；修正惩罚公式避免多乘 18 倍。 |
| **Task 5：跑通 V5-B 消融与四重门禁** | 命令行实测 | 按第七节命令依次跑完 Dev 128 / Holdout 128 / 机器人 `8ms/10`（64+64）/ VIP `18ms/18`（64+64），根据真实数据剪枝无效因子并形成 `v5-b` 最终结论（达标才切默认，否则保持 `v5`）。 |
| **Task 6：补充最小必要单测与文档同步** | `app/scripts/test-huolong-rules.js`、`CHANGELOG.md` | 针对本次修复的 4 处缺陷补 4 条轻量单测（断言插值不溢出、情形 B 排除已定局、PIMC 透传权重、交叉止损逻辑生效）；`CHANGELOG.md` 追加阶段 76 实测数据与结论。 |

---

## 七、大规模测试与统计显著性验证方案

### 1. 扩展 `app/scripts/benchmark-huolong-ai.js` 专项指标
在不破坏原有 `npm run test:ai-bench` 断言与输出格式的前提下，增强 `playSingleDeal` 与 `runDuplicateMatchup` 的统计输出（在 `BENCH_PAIRS` 自定义消融模式或 `BENCH_STATS=1` 时打印）：
- `avgDiff`（场均净胜分差）与 `winDeals / tieDeals / lossDeals`
- **统计显著性**：计算每副牌差值 `diff_i` 的标准差与标准误 `SE = std / sqrt(N)`、`t = avgDiff / SE`
- **保底与保分专项诊断指标**：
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

## 八、交付与验收红线

1. 全部校验 100% 通过（0 报错、0 失败、0 跳过、0 漏洞）：
   - `node --check app/games/huolong/hint-ai.js`
   - `npm run lint`（0 报错）
   - `npm run test:rules`（含新增 4 条保底/保分动态权衡专项单测）
   - `npm run test:ai-bench`
   - `npm run verify`（233/233 通过）
   - `npm audit --omit=dev`（0 漏洞）
2. **严禁非攉龙大王执行任何 Git 写操作**；完成后交「项目测试」与「技术经理」全量文件验收，通过后由攉龙大王统一提交并同步 `anti` / `main`。

---

## 九、涉及文件清单

| 文件路径 | 操作 | 说明 |
| --- | --- | --- |
| `app/games/huolong/hint-ai.js` | 修改 | 修复 4 处缺陷；升级 `computeBottomVsScoreTradeoff` 四象限逻辑；PIMC 叶节点对齐；跟牌压过分支护绝顶保底主；清理空 `if` 块。 |
| `app/scripts/test-huolong-rules.js` | 修改 | 新增 4 条针对本次 Bug 修复的回归断言（若晋级则同步更新默认版本断言）。 |
| `app/scripts/benchmark-huolong-ai.js` | 按需修改 | 仅在情况 A 晋级默认版本时更新默认对比链；扩展专项指标输出。 |
| `CHANGELOG.md` | 修改 | 记录阶段 76 改动、消融四重门禁数据与结论。 |

---

## 十、验收标准（精简聚焦，避免过度校验）

1. **红线**：`computeBottomVsScoreTradeoff` 与 PIMC 叶节点零透视，不引入任何新依赖。
2. **核心门禁**：完整贴出 `v5-b1/b2/b3/b vs v5` 在 Dev 128 副、Holdout 128 副，以及最优变体在线上 `8ms/10世界`、`18ms/18世界` 的 `avgDiff` 与胜/平/负副数；严格按 `avgDiff > 0` 决策是否切换默认版本。
3. **必要校验**（不重复堆砌无相关测试）：
   - `node --check app/games/huolong/hint-ai.js`
   - `npm run lint`（0 报错）
   - `npm run test:rules`（全部通过，含新增 4 条断言）