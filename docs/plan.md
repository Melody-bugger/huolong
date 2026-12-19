# 攉龙 AI V5 优化执行方案（单因素消融 · Orca 执行侧接力棒）

> 状态：待执行。本文件由方案侧（Qwen）产出，执行侧（Orca）按本文逐条落地。
> 开工前必读：`README.md`、`AGENTS.md`、`docs/skills/poker-ai.md`、`docs/skills/dev-workflow.md`、`app/games/huolong/hint-ai.js`。
> 所有行号基于提交 `ab3f5ac`（阶段 63 / V4 已合入，默认版本 `v4`）。执行前若代码有变，以函数名/代码片段定位为准，行号仅作参考。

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
| A1 | | | | | |
| A2 | | | | | |
| B | | | | | |
| C | | | | | |
| D | | | | | |
| E | | | | | |
| v5 组装 | | | | | |

- 全量回归结果：
- 未完成项/风险：
- 汇报格式（AGENTS 团队准则）：改动文件清单 → 验证命令与结果 → 未完成项/风险；只报事实，简洁，不夸大。
