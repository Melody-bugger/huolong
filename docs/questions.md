# Stage 103 未解决问题登记

- **时间**：2026-12-25
- **仓库**：`F:/huolong/huolong`（分支 `anti`，基线 HEAD `b43dd3d57c0c953bdc30a7cf153c665fcbb17f54`，含 Stage 103 本地未提交改动）
- **本轮已验证完成（`tacticsSafeLead` 默认保持 `false`）**：
  - 新增 `app/games/huolong/ai/safe-lead.js`（7374 字节 <= 15KB）与 `app/scripts/tests/huolong/ai-safe-lead.test.js`（11106 字节 <= 15KB），实现空墩副牌单张/对子门控、零暗牌依赖及三类策略（绝顶兑现/避敌绝门/对家绝门助攻）；`tacticsSafeLead` 默认 `false`，已透传 `card-utils.js`/`hint-ai.js`/`bot.js`/`turn-flow.js`（展开 `DEFAULT_AI_FLAGS`）/`lead-strategy.js`/`benchmark-sim.js`/`tune-huolong-weights.js`。
  - `tune-huolong-weights.js` 新增通用 `--evaluate-flag`（直接 `on vs off`）、10 个关键源文件 SHA-256、逐副 `timingMs`（可独立重算 P99 误差 `0.0000`）、权重快照、`node -v`/平台/`gitHead`、真实墙钟，且移除硬编码 `exitCode: 0`。
  - 验证通过：`node --check`、`ai-safe-lead.test.js`（`8/8`）、`test-huolong-rules.js`（`140/140`）、`npm run lint`（`0`）、`npm run check:gates`（`16/16`、0 DEBT）。

## 1. [P1] Stage 103 `tacticsSafeLead` 新留出未达门槛，默认保持 `false`

- 开发集（`20261224`/`20261225`，各 60 副，workers 8，仅 1 轮、0 次调参）：`overallDelta = +1.7667`（`20261224: +3.6667, p99=5.603ms`；`20261225: -0.1333, p99=5.116ms`），证据 `F:/huolong-review-evidence/stage103/dev-round1.json`。
- 冻结后单次全新留出（`20270103`/`20270104`，各 200 副，workers 8，直接 `on vs off`，`HOLDOUT_EXIT=0`，`wallSec=17.246s`/包装 `17.44s`）：
  - `overallDelta = -0.215`、`SE = 0.8777`、`t = -0.245`（门槛 `>= +0.15` → 未通过）；
  - `20270103`: `delta = -0.36`、`p95 = 3.4324ms`、`p99 = 4.716ms`、`decisions = 24342`（独立重算误差 `0.0000`）；
  - `20270104`: `delta = -0.07`、`p95 = 3.2766ms`、`p99 = 4.469ms`、`decisions = 24066`（独立重算误差 `0.0000`）；
  - `maxTreatP99 = 4.716ms`（`<= 5.5ms` → 通过）、`perSeedPass = true`、`overallPass = false`、`passed = false`。
- 完整原始 JSON：`F:/huolong-review-evidence/stage103/stage103-safe-lead-result.json`（`1123635` 字节，无硬编码 `exitCode`）。
- **证据边界（如实记录，不得假称完整）**：
  - 留出无独立事前冻结文档（仅见执行 transcript 与两份 JSON 对比）；
  - JSON 缺失 `git dirty` 状态字段；
  - JSON 仅记录了运行完成时的关键文件 SHA-256 hash。
- **守卫修复**：`tune-huolong-weights.js` 已将 `20270103`/`20270104` 纳入 `STAGE103_HOLDOUT_SEEDS` / `ALL_RESERVED_HOLDOUT_SEEDS` 训练守卫，通用 `--evaluate-flag` 命中任何已开封/保留种子时强制 `recordOnly: true`（不输出 `passed`/`overallPass`/`perSeedPass`/`p99Pass`/`recommendedDefaultValue` 或晋级 verdict 文案）。
- **结论**：**保持 `DEFAULT_AI_FLAGS.tacticsSafeLead = false`**，禁止在已开封种子 `20270103`/`20270104` 上继续调参。

## 2. [P0] 历史异常提交来源仍未明

- `85e119e`、`6121bdb` 已推送至 `origin/anti` 与 `origin/main`（具体执行会话与操作授权来源仍未明，reflog 未标识 Orca 会话）。

## 3. [P1] `--legacy` 历史对照仍含两项负值（原断言未修改、默认不跑）

- 历史对照 `v3 vs v2`（`-1.73`、`21/98/41`）与 `v4-p0 vs v3`（`-0.68`、`12/128/20`）已移至 `--legacy` 模式（原断言未改，默认 `npm run test:ai-bench` 不跑）。
- Stage 97（`063db58`）`bidRes.action` 停工历史保留；后续同问题仍遵守第二次返工即停上限。

## 4. [P1] `pointDefense` 保持 `false`；旧 Stage 102 JSON 缺陷如实保留

- `DEFAULT_AI_FLAGS.pointDefense` 锁定 `false`，`point-defense.js` 权重未改动。
- 旧文件 `F:/huolong-review-evidence/stage102/stage102-point-defense-result.json`（`overallDelta = -0.385`、`passed = false`）未修改/未伪造，其缺失运行时文件指纹、锁定权重快照、逐副 `timing` 及硬编码 `exitCode: 0` 缺陷如实保留。

## 5. [P1] 动态故障注入与 P2 覆盖边界

- worker 在 `exit` 统一裁决的逻辑仅做静态代码与单测覆盖，**尚未做“message 先到后非零 exit”真实子线程动态故障注入验证**。
- P2 边界：`point-defense.js:41` 以手牌张数近似“末三墩”；`ai-point-defense.test.js` 未覆盖所有成组牌边界与独立 worker 开启端到端场景。
