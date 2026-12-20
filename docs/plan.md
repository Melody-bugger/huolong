# 攉龙 AI V5-B 执行方案（阶段 77：统一口径 + 决策级首个分歧点归因 + 合成局可达性回归）

本文档为 Orca 双模型协同开发「出方案」产物，供执行模型按步骤落地实施。

**红线提醒**：
1. 严禁透视他人隐藏手牌或未公开底牌；严禁引入第三方 npm 包（零依赖纯 JS）。
2. **本轮冻结决策逻辑**：禁止改动 `app/games/huolong/hint-ai.js` 的任何出牌策略、象限阈值与 `DEFAULT_V5_WEIGHTS`；默认线上版本维持 `v5`，严禁切换为 `v5-b`。
3. 严禁再出现「静默兜底默认值」（如 `|| 'q1'`）或未引用死变量；`npm run test:ai-bench` 默认输出与退出码必须保持向后兼容。
4. 合成局数据**严禁混入**常规 Dev/Holdout 晋级统计。

---

## 一、背景与外部终裁拍板（终结 `docs/questions.md` 全部争议）

阶段 76 已修完 V5-B 的 4 处确定性缺陷，但阶段 76.1 在归因口径、小样本熔断线与评审结论上反复返工 4 轮，现一次性拍板如下，**后续开发与评审严格按此执行，不再反复**：

1. **唯一晋级判据（定案）**：**期望分均值 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**，且线上机器人 `8ms/10` 与 VIP `18ms/18` 双档均为正。中位数、胜率/符号检验、尾部指标（5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）**仅作诊断与否决项**，不得替代 `avgDiff` 放行晋级。
2. **象限 4（`blowout`）处置（定案）**：**保留不删、不改 `hint-ai.js:504`、严禁把 `remainingOutsideScore` 换成 `remainingTotalScore`**（否则退化为 `bankerScore === 0`，开局庄家必为 0 分会导致早段频繁误触发）。它在 benchmark 中触发 0 次属「**实战零覆盖**」而非死代码，改用合成局做可达性回归。
3. **小样本熔断线（定案）**：统一为 **每桶非平局副数 `< 30` 一律标注「样本不足，不可归因」**（淘汰 `n < 8`，`n=8` 时 SE/t 无统计意义）；诊断归因时若主力桶不足 30 副，直接扩样至 `BENCH_DEALS=512`。
4. **门禁样本量唯一权威源（定案）**：日常快速回归（`npm run test:ai-bench`）保持轻量默认；**正式晋级四重门禁统一以 `Dev 128 + Holdout 128` 为准**（同步更新 `docs/team-skills/` 相关说明，消除 64 vs 128 双源漂移）。
5. **本轮顺带修复的既有代码缺陷**：
   - `app/scripts/benchmark-huolong-ai.js` 第 264–299 行在统计象限时**仅读取了 `m1`（局 1 庄家视角），完全漏掉了 `m2`（交换庄闲后的局 2）**，导致闲家视角象限归因缺失一半；本轮在 lockstep 归因中一并修复，**同时覆盖局 1 与局 2**。
   - `hint-ai.js` 内部无 `Math.random()`，全部随机抽样走 `createSeededRng(hashPublicState(...))`，**唯一非确定性来源是 `Date.now() - startMs >= maxThinkMs`（第 941、2187 行）**。因此 lockstep 确定性归因模式下必须传入 `maxThinkMs: Number.MAX_SAFE_INTEGER`（固定 `worldCount`），彻底消除 CPU 抖动造成的假分歧。

---

## 二、核心技术方案（分步执行清单）

### Task 0：统一规范文档口径（防双源漂移）
- **文件**：`docs/team-skills/huolong-tech-review/SKILL.md`、`docs/team-skills/huolong-dev-ai/SKILL.md`、`docs/skills/poker-ai.md`（若存在对应条目）
- **改动**：
  - 将四重门禁正式晋级样本量统一标注为 **Dev 128 + Holdout 128**（另加线上机器人 `8ms/10`、VIP `18ms/18`），并明确唯一晋级线为 `avgDiff > 0` 且两集同号，中位数/胜率/尾部仅作诊断与否决项。
  - **易错点**：不要改历史 `CHANGELOG.md` 的实测数据，只在规范文件里统一口径。

### Task 1：重构 `benchmark-huolong-ai.js` 决策级「首个分歧点」lockstep 归因
- **文件**：`app/scripts/benchmark-huolong-ai.js`
- **设计要求（重点写清，避免再次返工）**：
  1. **新增确定性 lockstep 单局对比函数 `playLockstepComparison(deal, candidateAlgo, baselineAlgo, candidateIsBanker, hintOpts)`**：
     - 同一副 `deal`，在 `candidateIsBanker = true`（对应原 `m1`：候选坐庄、基线坐闲）和 `candidateIsBanker = false`（对应原 `m2`：基线坐庄、候选坐闲）两种角色下各跑一次。
     - 维护一套共享的当前局状态（`hands`、`playedHistory`、`idleScore`、`leaderIdx`、`roundPlays`），逐墩逐手推进：
       - 当轮到 **对手阵营（基线阵营）** 出牌时：直接调用 `baselineAlgo` 推进。
       - 当轮到 **候选阵营** 出牌时：在**完全相同的 `(player, gs)` 快照**上，分别调用 `candidateAlgo` 和 `baselineAlgo`（注意：必须传入 `maxThinkMs: Number.MAX_SAFE_INTEGER` 以关闭时间截断，固定 `worldCount: hintOpts.worldCount ?? 8`）。
       - 比较两者返回的 `cardIds`（先按字符串排序后比对，避免同牌不同序造成误判）：
         - **若出牌相同**：记为同谱决策（0 贡献），共享状态直接向前推进。
         - **若出牌首次不同（首个分歧点）**：
           1. 记录 `firstDivergence = { trick, pos, isBankerTeam, quadrantLabel, candCardIds, baseCardIds, idleScore, handLen }`。
           2. **严禁使用 `|| 'q1'` 静默兜底**：若 `candidateAlgo` 开启了 V5-B 但 `res.analysis?.quadrantLabel` 为空或非法，直接 `throw new Error(...)` 暴露问题（仅当 `candidateAlgo` 本身非 V5-B 时允许标签为 `'none'`）。
           3. **从该分歧点分叉出两条独立分支**（深拷贝 `hands`、`playedHistory`、`roundPlays`）：
              - **分支 A（候选线）**：采用 `candidateAlgo` 的这一手，后续所有候选阵营决策继续用 `candidateAlgo` 打完残局，得到 `candPayoff`。
              - **分支 B（基线线）**：采用 `baselineAlgo` 的这一手，后续所有候选阵营决策改为 `baselineAlgo` 打完残局，得到 `basePayoff`。
           4. 返回该单局的分差 `halfDiff = candPayoff - basePayoff` 以及 `firstDivergence`。
         - **若整局直到终局都未发生任何分歧**：`firstDivergence = null`，两条线完全重合，`halfDiff = 0`。
     - **合并同一副牌的局 1（庄）与局 2（闲）**：
       - 为保持桶间严格互斥，归因粒度定为 **「单向局（half-deal，每副 2 局：庄局 + 闲局）」**：
         - 每局独立归入其 `firstDivergence.quadrantLabel` 对应的互斥桶（无分歧局归入 `noDivergence` 桶，**绝不混入任何象限桶**）。
         - 同时保留原复式副级总 `diff = (halfDiff_banker + halfDiff_idle) / 2` 用于总指标（`avgDiff`、`SE`、`t`、胜率、中位数、截尾均值、P5/P95、大输局率 `diff <= -40`），确保总口径与历史基准 100% 一致。
  2. **内置 2 条硬断言自检（不许只打印，失败必须抛错终止）**：
     - **断言 A（确定性校验）**：凡是 `firstDivergence === null` 的单向局，用常规 `playSingleDeal` 各自独立重跑一遍或直接核验时，必须满足 `assert.strictEqual(Math.abs(halfDiff) < 1e-9, true)`；同时在 `BENCH_LOCKSTEP=1` 模式下抽检前 8 副，确认 lockstep 算出的 `candPayoff` / `basePayoff` 与直接调用 `playSingleDeal(deal, cand, base, { maxThinkMs: Number.MAX_SAFE_INTEGER })` 的结果逐副完全相等（`assert.strictEqual`）。
     - **断言 B（互斥覆盖校验）**：`noDivergenceCount + sum(各象限桶单向局数) === deals.length * 2`。
  3. **统计与输出升级（仅在 `BENCH_STATS=1` 或 `BENCH_LOCKSTEP=1` 或自定义 `BENCH_PAIRS` 时打印）**：
     - **移除原失效的 `multiLabelBuckets` 重叠归因**（避免再输出误导性的重复数字）。
     - 每个互斥象限桶输出：`n`（单向局数）、非平局数、`avgDiff`、中位数、双侧 5% 截尾均值、`SE`、`t`、`p`（符号检验）、胜/负局数、大输局数（`halfDiff <= -40`）。
     - **小样本熔断标注**：任一桶非平局数 `< 30`，自动在行尾标注 `[样本不足(<30), 不可归因]`。
     - **零覆盖语义拆分**：当某象限触发 0 次时，打印判定依据——针对 `blowout`，额外统计并打印：`全集出现 bankerScore===0 且己方手分为0 的决策数` 与 `出现 idleScore===0 && tricksLeft<=12 的决策数`，明确区分「结构可达·实战零覆盖」与「结构不可达」。
     - **大输局 Top-5 分歧点快照**：打印 `halfDiff <= -40` 最严重的最多 5 局的 `dealId / 庄闲 / trick / quadrantLabel / idleScore / halfDiff`，为下一轮定向调参提供直接证据。

### Task 2：新增独立合成局可达性回归测试（象限 4 + 大王底牌 1/2/3 张）
- **新增文件**：`app/scripts/test-huolong-quadrant-reachability.js`
- **并在 `package.json` 的 `scripts` 中增加**（或接入 `npm run test:rules` 末尾，**严禁混入 `test:ai-bench`**）：
  - `"test:quadrant": "node app/scripts/test-huolong-quadrant-reachability.js"`
- **设计要求（3 条硬不变量）**：
  1. **隔离原则**：直接构造符合 `hint-ai.js` 公开接口的 `player` 与 `gs` 对象（或调用独立的合成 `deal` 构造器），**不修改生产发牌器 `generateDeals` 与扣底函数 `getAutoBuryCards`，不污染常规 Dev/Holdout 统计**。
  2. **零透视可机检断言**：写一个辅助校验函数 `assertZeroPeekInput(player, gs)`，在喂给 `computeVipHint` / `computeBottomVsScoreTradeoff` 前强制断言：
     - `gs` 不含任何他人手牌字段（无 `hands`、`otherHands`、`deck`）；
     - 若 `player.position !== gs.bankerPosition && (gs.bottomBigJokers || 0) === 0`，则 `gs.visibleBottomCards` 必须为 `null` 或空数组。
  3. **覆盖 3 组核心场景（必须逐条 `assert`）**：
     - **场景 A（象限 4 · 闲家零封终局）**：构造 `bankerScore === 0`（即 `playedHistory` 已出分全归 `idleScore`）、己方手牌不含 5/10/K、场外剩余分补齐至 300 的局面，断言 `tradeoff.quadrantLabel === 'blowout'`、`tradeoff.dynamicScoreStakes === 1.55`、`tradeoff.bottomProtectWeight >= 1.35`。
     - **场景 B（象限 4 · 庄家零封末盘）**：构造 `amBankerTeam === true`、`idleScore === 0`、`tricksLeft <= 12` 的局面，断言 `tradeoff.quadrantLabel === 'blowout'`、`tradeoff.dynamicScoreStakes === 1.55`。
     - **场景 C（底牌含 1 / 2 / 3 张大王）**：分别构造 `bottomBigJokers = 1, 2, 3` 且底牌公开可见的局面，断言：
       - `computeBottomVsScoreTradeoff` 实际走到 `bottomValueFactor1/2/3`（1.65 / 2.20 / 2.60）对应分支，且 `bottomProtectWeight` 随大王数单调递增；
       - 跑一小批（如 16 副）**带 `[SYNTHETIC]` 标记**的强制大王底牌局对比 `v5-b` vs `v5`（强制将 1~3 张大王放入 `deal.bottomCards` 并保持手牌总数 39 张合法），确认 `bigJokerCount === 16`、`bigJokerAvgDiff !== null` 且无异常报错，输出仅供诊断不计入晋级。

### Task 3：执行消融归因实测与诊断收口
- **执行命令**：
  1. 跑合成局可达性回归：
     `npm run test:quadrant`
  2. 跑 128 副 lockstep 归因验证（Dev + Holdout）：
     `BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_SET=dev BENCH_DEALS=128 BENCH_PAIRS=v5-b:v5 node app/scripts/benchmark-huolong-ai.js`
     `BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_SET=holdout BENCH_DEALS=128 BENCH_PAIRS=v5-b:v5 node app/scripts/benchmark-huolong-ai.js`
  3. **扩样判定**：若上述 128 副中主要分歧象限（如 `q1` 或 `q2`）的非平局单向局数 `< 30`，或两集大输局原因尚不明朗，则补跑 `BENCH_DEALS=512`（只跑 `v5-b:v5` 一对控制耗时）。
- **结论输出与晋级决策**：
  - **情况 A（本轮预期）**：拿到清晰的「首个分歧点」互斥桶数据 + 大输局 Top-5 快照，定位导致尾部大输（`halfDiff <= -40`）的具体象限与参数（例如 `q1` 或 `q2` 在何种 `idleScore` / `keepBottomProb` 下出错）。**本轮维持 `v5` 默认不动**，将原样输出写入 `CHANGELOG.md` 阶段 77 条目，供下一轮定向收窄权重/修复尾部。
  - **情况 B（若某硬断言失败）**：立刻停手排查确定性或字段缺失问题，严禁绕过断言或手动改数字。

---

## 三、涉及文件清单

| 文件路径 | 操作 | 说明 |
| --- | --- | --- |
| `docs/team-skills/huolong-tech-review/SKILL.md` | 修改 | 统一四重门禁样本量（128/128）与唯一晋级判据（期望分均值） |
| `docs/team-skills/huolong-dev-ai/SKILL.md` | 修改 | 同上，消除 64 vs 128 与主指标双源漂移 |
| `app/scripts/benchmark-huolong-ai.js` | 修改 | 新增确定性 lockstep 首个分歧点归因（覆盖 `m1`+`m2`）、硬断言自检、小样本 `<30` 熔断标注、零覆盖语义拆分、大输局 Top-5 快照；移除失效的重叠多标签桶 |
| `app/scripts/test-huolong-quadrant-reachability.js` | 新增 | 象限 4（庄/闲）与底牌 1/2/3 张大王合成局可达性回归 + 零透视机检断言 |
| `package.json` | 修改 | 新增 `"test:quadrant"` 脚本 |
| `CHANGELOG.md` | 修改 | 追加阶段 77 实测归因数据与诊断结论 |
| `app/games/huolong/hint-ai.js` | **不修改** | 本轮冻结决策逻辑与权重，默认保持 `v5` |

---

## 四、验收标准（精简聚焦，避免过度校验）

1. **红线与零侵入**：
   - `git diff app/games/huolong/hint-ai.js` 为空；默认算法版本仍为 `v5`。
   - `assertZeroPeekInput` 在合成局测试中全部通过；合成局未进入 `npm run test:ai-bench`。
2. **确定性与归因硬断言**：
   - `BENCH_LOCKSTEP=1` 实跑下，无分歧单向局 `halfDiff === 0` 断言、前 8 副与 `playSingleDeal` 一致性断言、桶计数总和 `=== deals * 2` 断言全部通过。
   - 代码中不存在 `|| 'q1'` 类静默兜底默认值，不存在未引用死变量。
3. **必跑验证项（贴原始终端摘要）**：
   - `npm run lint`（0 报错）
   - `npm run test:rules`（保持 103/103 全过）
   - `npm run test:quadrant`（象限 4 双侧 + 大王底牌 1/2/3 张全部通过，且 `bigJokerAvgDiff !== null`）
   - `npm run test:ai-bench`（退出码 0，默认格式向后兼容）
   - `BENCH_LOCKSTEP=1 BENCH_STATS=1` 的 Dev & Holdout 实跑原样输出（含互斥桶、零覆盖语义拆分、大输局 Top-5 快照）。等你团队按这份方案跑出 lockstep 首个分歧点 + 大输局 Top-5 快照 后，把那段输出贴给我，我直接帮你定下一轮（阶段 78）的精准权重收敛方案。
