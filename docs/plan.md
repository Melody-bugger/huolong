# 攉龙出牌 AI 执行方案（Orca 执行侧接力棒）

> 本文件由方案侧（Qwen）产出，执行侧（Orca）按本文逐条落地。分两部分：
> **第一部分（§0–§10）**：V5 单因素消融，状态待执行，优先做，零训练成本。
> **第二部分（§11–§18）**：RL 训练线（纯环境抽取 → V4 蒸馏 → DMC 精化），状态待排期，与第一部分不冲突、可并行准备。
> 开工前必读：`README.md`、`AGENTS.md`、`docs/skills/poker-ai.md`、`docs/skills/dev-workflow.md`、`app/games/huolong/hint-ai.js`。
> 所有行号基于提交 `ab3f5ac`（阶段 63 / V4 已合入，默认版本 `v4`）。执行前若代码有变，以函数名/代码片段定位为准，行号仅作参考。
> 术语：**流星 = 三张**（同花色同点数，`getPlayType` 返回 3），代码与本文统一用「三张」。

---

## 0. 范围与红线

**本轮目标**：在 V4 基础上做 6 个单因素实验（A1/A2/B/C/D/E），每项独立消融，`avgDiff > 0` 才保留，`<= 0` 必须回退；通过项组装为 `v5` 并切换默认版本。

**允许修改的文件（白名单）**：
- `app/games/huolong/hint-ai.js`
- `app/scripts/benchmark-huolong-ai.js`（仅合入阶段改）
- `app/scripts/test-huolong-rules.js`
- `CHANGELOG.md`、`README.md`
- `docs/plan.md`（执行状态回写）

**禁止触碰**：
- `app/public/huolong/game.html`、`app/public/huolong/js/game.js`、`app/scripts/verify-all.js` —— 工作区有负责人未提交的 UX-1/UX-2 改动，本轮一律不碰、不提交、不还原。
- `app/games/huolong/index.js`、`app/games/huolong/bot.js` —— 本轮无需改动（默认版本切换自动覆盖三入口，见 §6）；若发现其中有硬编码 `algoVersion` 覆盖，先报告再动。
- 不执行 `git commit` / `git push`（推送由负责人自行操作）。

**硬约束**：
- 机器人 8ms/10 世界、VIP 提示 18ms/18 世界预算不可突破。
- 严禁读取他人隐藏手牌或未公开底牌；rollout 内 `simBottom` 仅用于模拟。
- 禁止重试已消融否决项（见 §9）。
- 每次代码改动后 `node --check` + `npm run lint` + `npm run test:rules` 自检；合入前全量回归（§7）。

---

## 1. 现状锚点（已核实）

| 位置 | 现状 |
|------|------|
| `hint-ai.js:22` | `const LOOKAHEAD_TRICKS = 3;` |
| `hint-ai.js:522-531` | `resolveAlgoVersion`：白名单 stage58/v1/v2/v3/v4-p0/v4-p1/v4-p2/v4，默认 `'v4'`（:523 与 :530 两处） |
| `hint-ai.js:533-544` | `getAlgoFlags`：useV1/useV2/useV3/useP0/useP1/useP2 |
| `hint-ai.js:669-677` | `solveEndgame` 守卫：`hand.length > 3` 返回 null（:671）；`unknownCards > hand*3+6` 返回 null（:673）；预算 `min(5, max(1, maxThinkMs))`（:677）；flags 在 :675 才解析 |
| `hint-ai.js:612-663` | `enumerateVoidConstrainedWorlds`：内置组合数估算守卫（:619-630），超 90 直接返回 null，无爆炸风险 |
| `hint-ai.js:1870` | `runPimcRollout` 解构 `{ useV1, useV3, useP0, useP1 }` |
| `hint-ai.js:1884` | `const maxTricks = isEndgame ? hand.length : LOOKAHEAD_TRICKS;` |
| `hint-ai.js:1895` | 世界循环超时检查：`if (w > 0 && Date.now() - startMs >= maxThinkMs) break;`（墩内无检查） |
| `hint-ai.js:1939` | `r1Score`（第一墩总分）在 item 循环内声明，截断估值处可用 |
| `hint-ai.js:1996-2005` | 中盘截断估值：`remainMasterBonus` 固定 +6/+3.5/+1.5；`worldValue = myTeamScoreGain*1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2)` |
| `hint-ai.js:2029` | `computeVipHint` 解构 `{ useP1 }` |
| `hint-ai.js:2046` | 残局求解触发：`useP1 && hand<=3 && unknown<=hand*3+6 && evaluated.length>1` |
| `hint-ai.js:2060-2063` | PIMC 入口：`candLimit`（hand<=6 且预算>12 → 8，否则 6）→ `selectRolloutCandidates` → `runPimcRollout` |
| `hint-ai.js:2067` | `rawRolloutWeight`：一致残局 0.65 / 非一致残局 0 / 中盘 0.28 |
| `hint-ai.js:2068` | `worldsUsed < 3` 时权重 ×0.35（保留不动） |
| `hint-ai.js:2085` | `rolloutScale`：一致残局 0.55，否则 0.75（保留不动） |
| `hint-ai.js:2105-2107` | `worldsUsed=0` 时 `simWinPct` 自动回退 `teamWinProb`（E 项无需改 analysis） |
| `benchmark-huolong-ai.js:217-235` | `BENCH_DEALS`（默认 64）、`BENCH_WORLDS`（默认 8）、`BENCH_MAX_MS`（默认 500）、`BENCH_PAIRS="a:b,c:d"` 自定义消融模式（**该模式提前 return，无断言，人工读 avgDiff**） |
| `benchmark-huolong-ai.js:236-273` | 默认 9 组对比 + 线上两档（:258 机器人 10/8、:261 VIP 18/18，均为 v4 vs stage58），全部断言 `avgDiff > 0` |
| `test-huolong-rules.js:1227-1241` | 默认版本一致性测试（当前断言默认 == v4） |
| `test-huolong-rules.js:1350-1414` | solveEndgame 残局穷举测试（<15ms 断言），新测试仿此写法 |

---

## 2. 版本开关设计（第一步，先做）

### 2.1 `resolveAlgoVersion`（:522-531）
白名单追加：`'v5'`、`'v5-a1'`、`'v5-a2'`、`'v5-b'`、`'v5-c'`、`'v5-d'`、`'v5-e'`。
**默认值两处（:523、:530）本轮实验阶段保持 `'v4'` 不变**，合入阶段才改 `'v5'`（§6）。
⚠️ 坑：不在白名单里的版本名会被静默回退成默认版本，消融就白跑了。加完白名单先用一条 `BENCH_PAIRS="v5-a1:v4"` 冒烟确认两版本行为有差异。

### 2.2 `getAlgoFlags`（:533-544）
```js
function getAlgoFlags(algoVersion) {
  const v = algoVersion || 'v4';
  const isV5Any = v === 'v5' || v.startsWith('v5-');
  const isV4Any = v === 'v4' || v.startsWith('v4-') || isV5Any;
  return {
    useV1: v !== 'stage58',
    useV2: v === 'v2' || v === 'v3' || isV4Any,
    useV3: v === 'v3' || isV4Any,
    useP0: isV4Any,
    useP1: v === 'v4-p1' || v === 'v4-p2' || v === 'v4' || isV5Any,
    useP2: v === 'v4-p2' || v === 'v4' || isV5Any,
    useA1: v === 'v5-a1' || v === 'v5',
    useA2: v === 'v5-a2' || v === 'v5',
    useB:  v === 'v5-b'  || v === 'v5',
    useC:  v === 'v5-c'  || v === 'v5',
    useD:  v === 'v5-d'  || v === 'v5',
    useE:  v === 'v5-e'  || v === 'v5'
  };
}
```
注意：`useP2` 必须显式带上 `isV5Any`（establish 建门候选是 V4 已验证 +1.53 的保留项，v5 全家族必须继承）。
**合入阶段**：若某单项被回退，从白名单、flags、v5 组装中同步移除该开关，不留死代码。

---

## 3. 六个单因素实验（每项独立实现、独立消融）

### A1（P0）中盘前瞻 3→4 墩，仅 VIP 算力档生效
**位置**：`runPimcRollout` :1870 解构追加 `useA1`；:1884 改为：
```js
const lookaheadTricks = (!isEndgame && useA1 && maxThinkMs > 12) ? LOOKAHEAD_TRICKS + 1 : LOOKAHEAD_TRICKS;
const maxTricks = isEndgame ? (player.hand || []).length : lookaheadTricks;
```
**墩内预算守卫**（防 4 墩超 18ms）：:1955 的 `for (let t = 1; t < maxTricks; t++)` 循环体开头加：
```js
if (useA1 && maxThinkMs > 12 && t > 1 && (Date.now() - startMs) >= maxThinkMs) break;
```
守卫必须带 `maxThinkMs > 12` 条件，保证机器人 8ms 档行为与 v4 逐字节一致（单因素纯度）。
**理由**：establish 建门、清主等多墩战略 3 墩截断看不全收益；`worldsUsed<3` 权重衰减（:2068）是安全网，超时掉世界会自动降权。
**验收**：`v5-a1 vs v4` 64 副 avgDiff > 0；VIP 档（18ms/18）`v5-a1 vs v4` 32 副 avgDiff > 0。

### A2（P0）中盘 PIMC 融合权重 0.28→0.40
**位置**：`computeVipHint` :2029 解构追加 `useA2`；:2067 改为：
```js
const rawRolloutWeight = pimc.worldsUsed > 0
  ? (isConsistentEndgame ? 0.65 : (isEndgame ? (useB ? 0.18 : 0) : (useA2 ? 0.40 : 0.28)))
  : 0;
```
（此行同时承载 B 项开关，A2/B 各自独立消融时互不影响：v5-a2 的 useB=false，v5-b 的 useA2=false。）
**理由**：0.28 权重下解析启发式仍主导，PIMC 信号没吃满；均值中心化+clamp±45（:2092）已防量纲越级，提权重风险可控。
**验收**：`v5-a2 vs v4` 64 副 avgDiff > 0。

### B（P0）非一致残局 PIMC 权重 0→0.18
**位置**：同 A2 的 :2067 一行（`useB ? 0.18 : 0`）；:2029 解构追加 `useB`。
**理由**：残局 `maxTricks = hand.length` 可模拟到底，是 PIMC 最准的区间；未知牌多就彻底弃用推演偏保守。与已回退的 `dynVoids`（rollout 内动态更新断门，-0.75）机制不同，此处只调权重。
**保底**：`worldsUsed<3` ×0.35 衰减与 `rolloutScale 0.75` 均保留不动。
**验收**：`v5-b vs v4` 64 副 avgDiff > 0。

### C（P1）残局精确求解触发放宽：hand=4 且 unknown<=12
**位置**：
1. `solveEndgame`（:669）：把 :675 的 `getAlgoFlags(resolveAlgoVersion(options))` 上移到 hand 取值之后、守卫之前，解构追加 `useC`；守卫改：
```js
const maxHand = useC ? 4 : 3;
if (hand.length === 0 || hand.length > maxHand) return null;
const unknownCap = (useC && hand.length === 4) ? 12 : hand.length * 3 + 6;
if (memory.unknownCards.length > unknownCap) return null;
```
2. `computeVipHint` :2029 解构追加 `useC`；:2046 触发改：
```js
const endgameTrigger = useP1 && evaluated.length > 1 && (
  (hand.length <= 3 && memory.unknownCards.length <= hand.length * 3 + 6) ||
  (useC && hand.length === 4 && memory.unknownCards.length <= 12)
);
const endgameSol = endgameTrigger ? solveEndgame(...) : null;
```
**安全性**：hand=4/unknown=12 时全排列估算 C(12,4)×C(8,4)≈3.5 万 > 90，`enumerateVoidConstrainedWorlds` 的估算守卫（:619-630）自动返回 null，回退到 5ms 预算内 48 世界高密度采样（:684-688），无组合爆炸路径。
**验收**：`v5-c vs v4` 64 副 avgDiff > 0；新增单测 T2（§5）耗时 < 15ms。

### D（P1）中盘截断估值局势感知
**位置**：`runPimcRollout` :1870 解构追加 `useD`；:1996-2005 的 else 分支改：
```js
const tricksLeftNow = (simHands[player.position] || []).length;
const protectPhase = tricksLeftNow <= 6 && (
  (situation.amBankerTeam && simIdleScore < 120) ||
  (!situation.amBankerTeam && bottomBigJokers > 0)
);
const masterScale = (useD && protectPhase) ? 1.5 : 1;
const remainMasterBonus = (simHands[player.position] || []).reduce((s, c) => {
  const p = getCardPower(c, trumpSuit, currentLevel);
  if (p >= 9000) return s + 6;
  if (p >= 7000) return s + 3.5;
  if (p >= 5000) return s + 1.5;
  return s;
}, 0) * masterScale;
const trick1Value = useD
  ? (firstTrickWon ? 4 : -2) * (1 + Math.min(1, r1Score / 40))
  : (firstTrickWon ? 4 : -2);
worldValue = myTeamScoreGain * 1.15 + remainMasterBonus + trick1Value;
```
**理由**：庄家保底期/闲家抠底期（底牌含大王）大主保留价值应更高；高分墩的首墩胜负价值应随 `r1Score` 放大。这是 rollout 估值层，与已回退的 P3 解析层连续梯度（-1.66）机制不同。
**说明**：1.5 / 40 为初始提案值，消融不过即整项回退，**不得自行换参数反复重试**（每项最多一轮消融，失败即弃）。
**验收**：`v5-d vs v4` 64 副 avgDiff > 0。

### E（P2）简单局面跳过 PIMC（性能向，棋力不得下降）
**位置**：`computeVipHint` :2029 解构追加 `useE`；:2060-2063 的 else 分支（PIMC 入口）前加：
```js
const gap = evaluated.length > 1 ? evaluated[0].utility - evaluated[1].utility : Infinity;
const critical = hand.length <= 6 || Math.abs(120 - situation.idleScore) <= 20 || memory.bottomBigJokers > 0;
const skipRollout = useE && !critical && gap > 15;
```
`skipRollout` 为真时：`topForRollout = []; pimc = { worldsUsed: 0, scores: new Map() }; best = evaluated[0];`，跳过 `selectRolloutCandidates`/`runPimcRollout` 与整个权重融合块；否则走原逻辑。
**兼容性**：`analysis.rolloutWorlds=0` 时 `simWinPct` 已有回退（:2105-2107），前端无需改动。
**收益**：几百桌同时请求提示时降低 CPU 峰值（千人在线目标）。
**验收**：`v5-e vs v4` 64 副 avgDiff > 0（红线不放宽，0.00 也算不过）；同时跑 `v4:v4` 自对照记录 elapsedMs 基线，`v5-e:v4` 的 elapsedMs 应明显低于基线，把两组耗时写进 CHANGELOG。

---

## 4. 消融执行顺序与命令（Windows PowerShell 5.1，用 `;` 不用 `&&`）

**顺序**：§2 开关 → A1 → A2 → B → C → D → E，每实现一项立即消融，过了再做下一项；失败项当场回退代码并在本文 §10 记录数字。

**第一轮：64 副确定性档（8 世界/500ms，脚本默认）**
```powershell
$env:BENCH_PAIRS="v4:v4,v5-a1:v4,v5-a2:v4,v5-b:v4,v5-c:v4,v5-d:v4,v5-e:v4"; npm run test:ai-bench
```
- 自定义模式无断言，逐行读 avgDiff；`v4:v4` 行是耗时基线（avgDiff≈0 属正常）。
- 每项通过标准：avgDiff > 0。胜/平/负副数一并记录。

**第二轮：通过项组装 v5 后，线上算力两档（32 副）**
```powershell
$env:BENCH_PAIRS="v5:v4"; $env:BENCH_DEALS="32"; $env:BENCH_WORLDS="10"; $env:BENCH_MAX_MS="8"; npm run test:ai-bench
$env:BENCH_PAIRS="v5:v4"; $env:BENCH_DEALS="32"; $env:BENCH_WORLDS="18"; $env:BENCH_MAX_MS="18"; npm run test:ai-bench
```
两档均须 avgDiff > 0。任一档 <= 0：定位是哪个通过项在低算力下失效（用 `BENCH_PAIRS="v5-x:v4"` 同档复测），剔除该项后重组 v5 再测；仍不过则本轮放弃切默认，保留 v4，全部实验数字记入 CHANGELOG。

**第三轮：总收益确认（64 副）**
```powershell
$env:BENCH_PAIRS="v5:v4,v5:v3,v5:stage58"; npm run test:ai-bench
```
三组均须 > 0，作为合入依据。

---

## 5. 新增单元测试（`app/scripts/test-huolong-rules.js`）

仿现有写法（:1227 默认版本测试、:1350 solveEndgame 测试）新增：
- **T1**（合入阶段改现有用例）：默认版本一致性，`getHintCards` 不传 algoVersion 的结果 == 显式 `'v5'`（:1227-1241 现断言 v4，合入时同步改）。
- **T2**：`solveEndgame` hand=4 / unknown=12 / 底牌公开 fixture（`algoVersion:'v5-c', maxThinkMs:18`），断言返回有效 best 且全程 < 15ms。
- **T3**：中盘 fixture（hand>6）走 `v5-a1` VIP 档（maxThinkMs:18），断言 cardIds 合法、`analysis.rolloutWorlds > 0`；10 个不同中盘局面单次调用墙钟 < 80ms（防卡死松上限）。
- **T4**：构造解析分差 > 15 的非关键中盘局面（如首出大王对、场外无更大主、其余候选明显劣势），断言 `v5-e` 的 `analysis.rolloutWorlds === 0` 且 `v4` 的 > 0。若 fixture 难以稳定构造，允许在 `module.exports` 追加导出 `evaluateCandidateAnalytically` 供测试直接验证 gap（仅测试用途，不新增对外接口、不泄露隐藏信息）。
- **T5**：`v5-b` 非一致残局 fixture（hand<=6 且 unknown > hand*3+14），断言 `analysis.rolloutWorlds > 0`（v4 同局面权重为 0 但仍会推演，故改为断言 v5-b 与 v4 的 cardIds 在该 fixture 上可区分或 utility 融合生效——以「推演信号实际参与决策」为准，具体断言由执行侧按 fixture 确定，禁止为过测试而放宽）。

每项实验代码落地后先跑 `npm run test:rules` 确认既有用例全绿，再补对应新用例。

---

## 6. 合入与默认切换（全部消融通过后一次性做）

1. `resolveAlgoVersion` 默认值两处（:523、:530）`'v4'` → `'v5'`；白名单只保留通过项 + `v5`，回退项的开关与代码全部清除。
2. **三入口 100% 接入核查**（AGENTS 2026-12-18 红线）：
   - `app/games/huolong/index.js:2477`（机器人/托管 executeAutoPlay，8ms/10 世界）
   - `app/games/huolong/index.js:2644`（handleRequestHint，18ms/18 世界）
   - `app/games/huolong/bot.js:175`（computeVipHint 透传）
   三处均不传 algoVersion → 吃默认值。执行 `grep -n "algoVersion" app/games/huolong/index.js app/games/huolong/bot.js` 确认无硬编码 `'v4'` 覆盖；有则先报告。T1 单测兜底。
3. `benchmark-huolong-ai.js` 默认对比组（:236-246）追加 `['v5','v4']`、`['v5','stage58']`（保留既有 9 组，历史链条断言仍须全过）；线上两档（:258、:261）`'v4'` → `'v5'`，同步改 :271-273 断言文案与成功日志。
4. `test-huolong-rules.js` T1 改默认版本断言。
5. 全量回归（§7）→ 文档同步（§8）→ 本文 §10 回写结果。

---

## 7. 全量回归（合入前必须 100% 通过，0 失败 0 跳过）

```powershell
node --check app/games/huolong/hint-ai.js
npm run lint
npm run test:rules
npm run test:ai-bench
npm run test:mobile
npm run verify
npm audit --omit=dev
```
任何一项不过：修复后重跑全套，禁止带病交付。`verify`/`test:mobile` 会覆盖工作区未提交的 UX 改动断言，若因 UX 未完成导致失败，如实报告并停在该项，不得修改 UX 三个文件来"凑绿"。

---

## 8. 文档同步（合入后）

- `CHANGELOG.md`：新增阶段记录。**阶段编号先读 CHANGELOG 头部取当前最大阶段号 +1**，勿与未提交的 UX 阶段撞号。内容：各单项消融数字（含回退项与原因）、v5 总收益、线上两档数字、E 项耗时对比、改动文件清单、测试结果。
- `README.md`：AI 引擎描述更新（版本链追加 v5、默认 v5、新机制一句话说明：中盘 4 墩前瞻/权重提升、非一致残局推演、hand=4 残局求解、局势感知截断估值、简单局面跳过推演——以实际保留项为准）。
- `DATABASE.md`、`DEPLOY.md`、`deploy/*`：本轮无表结构/环境变量/部署变更，确认无涉及后不动。
- `AGENTS.md`：不主动改（除非负责人明确说「你要记住」）。
- 收尾核对 `git status`：只含本轮白名单文件 + 既有 UX 未提交改动；不 commit、不 push。

---

## 9. 禁止重试清单（已消融否决，数字为 64 副 avgDiff）

`followSave` -0.13、`dynVoids` -0.75、`trumpPair` -0.75、`duck` 忍让 -2.53、`promote` 逼牌 -2.25、`padEstablish` 0.00、P3 解析层整体 -1.66（连续 scoreStakes -1.34、动态 koudiValue -0.16、对家累计分值信号 0.00）、P4 扣底 mini-PIMC -0.31。
以上方向及其变体本轮一律不做。保留项基线（不得回退）：ruffSave +0.63、endLeadSmall +0.91、idleChaseLead +1.66、P1 残局求解 +0.50、establish 建门 +1.53。

---

## 10. 执行结果回写区（执行侧填写）

| 实验 | 64副 avgDiff | 胜/平/负 | 线上8ms档 | 线上18ms档 | 结论(保留/回退) |
|------|-------------|---------|----------|-----------|----------------|
| A1 | +0.16 | 10/45/9 | 0.00 | -3.63 | 回退（VIP档有害） |
| A2 | +1.94 | 12/43/9 | -5.69 | +2.13 | 回退（机器人档有害） |
| B | 0.00 | 0/64/0 | 0.00 | 0.00 | 回退（无效果） |
| C | +0.63 | 5/58/1 | +0.63 | +0.31 | **保留** |
| D | +0.59 | 3/60/1 | -1.50 | +1.19 | 回退（机器人档有害） |
| E | 0.00 | 0/64/0 | 0.00 | 0.00 | 回退（无效果） |
| v5 组装 | +0.63 (vs v4) | 5/58/1 | +0.63 | +0.31 | 默认切换 v5 |

- v5 总收益：v5 vs v4 +0.63、v5 vs v3 +2.63、v5 vs stage58 +1.88
- 全量回归结果：lint 0 报错、test:rules 79/79、test:ai-bench 全链条通过、test:mobile 32/32、verify 227/227、npm audit 0 漏洞
- 未完成项/风险：无
- 回退项原因：A1（4墩前瞻）在 VIP 18ms 预算下超时导致推演质量下降 -3.63；A2（中盘权重提升）在机器人 8ms 档严重掉分 -5.69；B（非一致残局权重）全档位零效果；D（截断估值局势感知）在机器人档掉分 -1.50；E（跳过 PIMC）全档位零效果（测试局面未触发跳过条件）
- 汇报格式（AGENTS 团队准则）：改动文件清单 → 验证命令与结果 → 未完成项/风险；只报事实，简洁，不夸大。

---
---

# 第二部分：RL 训练线执行方案（纯环境 → V4 蒸馏 → DMC 精化）

> 状态：待排期。本部分是对 DeepSeek「规则引擎 + DMC 自对弈 + 辅助信念建模」路线结合本项目现状的裁剪版。
> 核心结论：项目已有规则引擎、V4 军师、复式基准、终局收益函数，**不从零训练**，走「V4 蒸馏 → DMC 精化」两阶段混合；
> 攉龙是**吃墩抓分型**（升级/80 分家族），不是掼蛋的跑牌型，动作空间小 2~3 个数量级，网络与算力需求远低于掼蛋 RL。
> 外部参考（已核实）：ScrofaZero（拱猪，吃墩型，结构最接近，arXiv:2102.07495）、DanZero/DanZero+（掼蛋 DMC 工程范式，arXiv:2312.02561）、DouZero（斗地主 DMC 训练脚本范式）、DanKS（金山开源掼蛋三代路线，Apache-2.0，可参考工程结构）。

## 11. 范围与红线（第二部分）

**允许新增/修改**：
- 新目录 `training/`（Python 训练侧 + Node 纯环境桥，全部新增，不动线上代码）
- `app/games/huolong/env.js`（新文件：从 rules.js / index.js 校验逻辑抽出的无 IO 纯环境，只新增不改动既有文件）
- `app/scripts/test-huolong-rules.js`（追加 env 对拍单测）
- `package.json`（如需追加 `test:env-parity` 脚本）
- `CHANGELOG.md`、`README.md`（阶段记录）

**禁止触碰**：
- 第一部分白名单外的线上文件：`hint-ai.js`、`bot.js`、`index.js` 既有逻辑一律不改（env.js 是抽取副本，不是重构线上代码）。
- UX 三个在途文件（同第一部分 §0）。
- 不 commit / 不 push。

**硬约束**：
- 训练/推理严禁使用他人隐藏手牌或未公开底牌作为特征（全知信息只允许出现在训练标签侧，见 §14 辅助头）。
- env 合法动作集必须与服务端校验 100% 对拍一致，否则整条 RL 线作废重来。
- 任何 RL 模型上线前必须过第一部分同款门禁：复式基准 avgDiff > 0、8ms/18ms 预算、全量回归全绿；默认版本在门禁通过前保持 v4/v5 不变。
- 新增第三方依赖（PyTorch、onnxruntime 等）先报告用途/来源/收益，经负责人确认后才安装（AGENTS 2026-12-19 Skill 规范）。

## 12. 可复用资产锚点（已核实）

| 资产 | 位置 | RL 线角色 |
|------|------|----------|
| 规则内核 | `rules.js:97-109` createDeck（3 副 162 张）、`:179-191` getPlayType（单张/对子/三张=流星）、getCardPower/isMainCard | env.js 直接 require 复用 |
| 出牌合法性校验 | `index.js:2489-2498`（首出多张同花色同点数、最多 3 张）、`:2501-2527`（跟牌张数锁定、有同门必须先出同门、不足先出完再补） | 抽成无 IO 纯函数进 env.js |
| 发牌/底牌 | `index.js:1423`（底牌 6 张 slice(156,162)）、`:1435`（156 张每人 39）、`:2096`（庄家取底）、`:2206`（扣底）、`:1628-1629`（亮主 10 秒底牌展示窗口） | env 的 reset/阶段状态机 |
| 底牌可见性 | `benchmark-huolong-ai.js:101-102`（含大王全员可见，无大王仅庄家可见，对齐 bottomCardsClientPayload） | 视角化观测的唯一口径 |
| 终局收益 | `hint-ai.js:364` evaluateTerminalPayoff（0 分/300 分打通 ±110、抠底、3 大王翻倍） | **直接当 DMC 终局奖励，不重新设计** |
| 公共记牌/断门/局势 | `hint-ai.js:152` buildPublicMemory、`:307` analyzeScoreSituation、`:32` groupIdenticalCards（等价类去重） | 特征工程与辅助头标签 |
| 信念采样底座 | `hint-ai.js:1531` sampleWorldHands、`:612` enumerateVoidConstrainedWorlds | P4 信念建模增强复用 |
| 复式基准 | `benchmark-huolong-ai.js` generateDeals/playSingleDeal/runDuplicateMatchup | RL 评估闭环直接复用，不新造尺子 |
| 老师/对手池 | V4 getHintCards（三入口同第一部分 §6） | 蒸馏标签 + 对手池主力 + 验收基线 |

## 13. 分阶段任务（每阶段独立验收，不过就停在当前最优版本）

### R1 纯环境抽取（P1，可与第一部分并行）
1. 新建 `app/games/huolong/env.js`：无 IO、无 ws、无数据库，接口：
   - `reset(seed, options)` → 初始 state（发牌用均匀随机，对齐 benchmark generateDeals 口径；亮主/定主按现行规则简化为确定性流程，第一版不做亮主博弈）
   - `getView(state, position)` → 该座位视角观测（严格按 §14 可见性裁剪）
   - `getLegalActions(state, position)` → 合法动作列表（计数向量表示，等价类去重）
   - `step(state, position, action)` → 新 state + 墩结算 + 终局时返回 evaluateTerminalPayoff 双方回报
   - `isTerminal(state)` / `getTerminalPayoff(state)`
2. 合法性规则逐条对照 index.js:2489-2527 抽取，**不发明新规则**；跟牌「同门不足先出完再补」的混合组合枚举是最易写错处，重点测试。
3. 对拍单测（追加进 test-huolong-rules.js）：随机 500 个局面 × 4 座位，env 合法动作集与服务端校验逻辑一致率 100%；非法动作 step 必须拒绝。
4. `training/env_bridge/env_server.js`：批量局面 step 服务（JSON 子进程协议，多核 worker），供 Python 训练侧调用。
**验收**：对拍单测全绿；`npm run lint`、`npm run test:rules` 全过；env_server 吞吐实测记录（局/秒）。

### R2 V4 蒸馏（行为克隆，P2）
1. `training/huolong_rl/features.py`：按 §14 编码，与 JS 侧 buildPublicMemory 对拍（test_feature_parity）。
2. 数据生成：generateDeals 造 10 万副（⚠️估算，先 1 万副跑通管线再扩），每副 ~150 决策点，V4 出牌当标签；Node 侧多核批量标注。
3. `model.py`：计数特征 MLP ~1M 参数 + **逐候选打分头**（合法动作集小，pointwise 打分天然免掩码）+ 辅助手牌预测头。
4. `bc_pretrain.py`：训练至动作一致率 > 85%。
5. 评估：导出 ONNX，Node 侧 onnxruntime-node 推理接入 benchmark（新 algoVersion `v6-nn`，走 resolveAlgoVersion 白名单追加，默认不切），复式 64 副 vs V4。
**验收**：一致率 > 85%；vs V4 avgDiff ∈ [-1, +1]（蒸馏期允许略负，目标是「毫秒级 V4 近似」）；推理 P99 < 8ms（含特征构建）。**此阶段即使不超 V4 也已赚回推理成本，可独立交付。**

### R3 DMC 自对弈精化（P3）
1. `dmc_train.py`：DouZero/DanZero 式 actor-learner；对手池 = random / basic / stage58 / V4 / 历史自身快照，课程式逐步升档。
2. 奖励：evaluateTerminalPayoff 终局回报，**队伍两人共享**；不加每墩收分中间 shaping（V4 消融已证明局部贪分信号有害：duck -2.53、promote -2.25）。
3. 辅助头：预测其他三家各 (suit,value) 剩余张数；训练标签用全知视角，**推理只用公开信息**（防透视泄漏）。
4. 评估门禁：每 500 万局面跑一次复式 64 副 vs V4 + 线上两档 32 副；avgDiff > 0 才继续投入。
5. **止损点：累计 5000 万局面仍无正收益 → 暂停 RL 线，回第一部分消融迭代**，全部数字记入 CHANGELOG，不陷入沉没成本。
**验收（上线门禁）**：vs V4 复式 avgDiff > 0；线上 8ms/10 与 18ms/18 两档均 > 0；对 basic/stage58 胜率单调不降；P99 延迟达标；全量回归全绿。过了才把默认版本切到 `v6-nn`（或 v5+nn 混合），三入口接入核查同第一部分 §6。

### R4 信念建模增强（P4，可选）
- 把 knownVoids 约束采样升级为学习式信念分布（ScrofaZero 思路）；扣底决策纳入策略网络（第一版固定用 getAutoBuryCards 启发式）；残局浅搜索兜底（网络出牌 + V4 式 PIMC 校验）。
- 每项独立消融，门禁同 R3。

## 14. 状态编码与动作空间（R1/R2 实现规格）

### 特征（每座位视角，全部公开信息或自己私有信息）
```
A. 手牌计数向量      54 维 (suit,value)→count∈{0..3} + 大王/小王各 1 维 count∈{0..3}
                     ★ 三副牌重复张数必须计数编码，不能只用集合
B. 已出牌计数向量    同维度（buildPublicMemory 口径）
C. 剩余未知计数      162 - 手牌 - 已出 - 可见底牌（推导）
D. 断门矩阵          4 座位 × 5 门（4 副牌花色 + 主）0/1（knownVoids）
E. 当前墩            首家 (suit,value,n) + 已跟牌计数 + 当前赢家 one-hot
F. 局势标量          idleScore、距 120 差值、剩余墩数、庄闲身份、
                     底牌大王数/底牌分（仅可见时）、末墩抠底可能性
G. 级牌/主牌         currentLevel one-hot(13)、trumpSuit one-hot(4+无主)
                     ★ 一切「大小」特征必须经 getCardPower 按当前级动态计算，禁止硬编码 A>K>Q
H. 私有信息标记      我是否庄家、我是否见过原始底牌（亮主展示窗口）、扣底是否我做的
I. 历史序列(可选)    最近 K 墩 (leader,suit,n,winner,score)，第一版不做
```

### 底牌可见性（视角裁剪唯一口径，对齐 benchmark:101-102）
- 底牌含大王 → 全员可见；无大王 → 仅庄家可见。
- 亮主 10 秒展示窗口见过原始底牌的人：H 标记 + 记忆计数（见过但被扣换的牌差）。
- 庄家扣底方案：庄家私有计数向量；非庄家只有「扣底后底牌未知」标记。
- **训练特征严禁全知底牌泄漏**；加特征可见性单测（非庄家视角断言拿不到隐藏底牌）。

### 动作空间
- 动作 = (type∈{single,pair,triple}, suit, value, count)；跟牌补牌/毙牌 = 多门混合计数向量，用候选列表表示。
- 首出：每个 (suit,value) 的 1..min(3,count) 张，去重后通常 60~120 个候选。
- 跟牌：n 锁定为首家张数；同门 ≥n → 同门 n 张组合；不足 → 先出完同门再补；全缺 → 可毙可垫。
- 组合爆炸防护：补牌最坏 C(30,3)≈4060，按等价类去重（groupIdenticalCards 逻辑）+ 候选召回截断（可复用 generateCandidates 战术分类）。
- 逐候选打分头天然免合法掩码；若改固定动作头，非法 logit 置 -inf。

### 奖励
- 终局：evaluateTerminalPayoff（现成，±110 打通/±100/抠底分档连续值，方差天然小），队伍共享。
- 第一版按单局 episodic（固定级牌），**跨局升级链不进奖励**（meta-game 后续再议）。
- 不加每墩收分 shaping；可选仅对打通/抠底成功给终局 bonus。

## 15. 训练侧目录结构（全部新增）

```
training/
  env_bridge/
    env_server.js            # 批量 step 服务（复用 app/games/huolong/env.js）
  huolong_rl/
    features.py              # §14 编码 + 与 JS 对拍
    legal_actions.py         # 与 env 对拍
    model.py                 # ~1M MLP + 逐候选打分头 + 辅助手牌预测头
    bc_pretrain.py           # R2 蒸馏
    dmc_train.py             # R3 自对弈（actor-learner + 对手池）
    evaluate.py              # 调 Node 复式基准，读结果
  configs/v0_bc.yaml / v0_dmc.yaml
  tests/test_env_parity.py / test_feature_parity.py
```
语言分工：环境留 Node（规则零重写、与线上同源），训练 Python/PyTorch；桥接开销用批量并行 step 摊薄。**第一版不重写 Python 规则引擎**（双引擎漂移风险 > 桥接开销）。

## 16. 评估指标与门禁（复用现成基准）

| 指标 | 工具 | 门禁 |
|------|------|------|
| 复式净胜分差 vs V4（64 副交换庄闲） | runDuplicateMatchup | R2 ∈[-1,+1]；R3 >0 |
| 线上两档 vs V4（32 副，10/8 与 18/18） | 同上 | R3 上线前均 >0 |
| 对 basic/stage58 胜率 | 同上 | 单调不降（防灾难性遗忘） |
| env vs 服务端合法动作一致率 | 对拍单测 | 100% |
| 蒸馏动作一致率 vs V4 | bc 评估集 | >85% |
| 推理延迟 P99（含特征构建） | env_bridge 计时 | 机器人档 <8ms、VIP 档 <18ms |
| 辅助头预测误差 | 训练日志 | 单调下降，不设硬门禁 |

算力预算（⚠️估算，需实测）：蒸馏 10 万副 ≈1500 万样本，消费级 CPU 数小时；R3 第一版目标 1~5 亿局面（不是掼蛋的 211 亿），单 GPU + 16 核 actor 数天量级。止损见 R3。

## 17. 坑清单（实现时逐条自查）

1. **等价类去重**：同 (suit,value) 3 张完全等价，动作枚举/采样/特征都按计数处理，否则动作空间虚增 3 倍（groupIdenticalCards 现成）。
2. **流星=三张已支持**，但跟牌「同门不足先出完再补」的混合组合是合法动作生成最易写错处（index.js:2518-2526），对拍重点覆盖。
3. **级牌动态牌力**：换级后牌力排序变，硬编码牌力表会让网络系统性出错。
4. **底牌视角泄漏**：含大王全员可见/无大王仅庄家；亮主展示窗口是第二私有信息源；训练特征按座位裁剪 + 可见性单测。
5. **扣底是庄家第二次私有决策**：第一版固定 getAutoBuryCards，特征显式编码扣底结果；R4 再纳入策略。
6. **2v2 信用分配**：共享终局奖励易学「甩锅」，辅助手牌预测头迫使建模队友（V4 partnerNoScoreBuckets 可当辅助标签）。
7. **长局稀疏奖励**：39 墩 ≈150 步，蒸馏起点 + 对手池课程 + 分档连续终局回报降方差。
8. **环境漂移**：线上 rules.js 任何改动必须同步 env.js 并过对拍；对拍单测挂进 npm run test:rules。
9. **发牌分布对齐**：服务端有 dealWeight 加权发牌（index.js:88/1669），训练用均匀发牌（benchmark 口径）；上线前确认线上 FAIR_DEAL_PUBLIC 配置与训练分布一致。
10. **8ms 推理硬墙**：PyTorch → ONNX → onnxruntime-node（或独立推理微服务），R2 就测 P99，别等训完才发现超时。

## 18. 第二部分结果回写区（执行侧填写）

| 阶段 | 关键指标 | 实测值 | 门禁结论 |
|------|---------|--------|---------|
| R1 对拍一致率 / env 吞吐 | | | |
| R2 一致率 / vs V4 avgDiff / P99 | | | |
| R3 局面数 / vs V4 avgDiff / 线上两档 | | | |
| R4（如做） | | | |

- 止损触发记录（如触发）：
- 未完成项/风险：
- 汇报格式同第一部分 §10。
