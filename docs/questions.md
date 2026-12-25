# Stage 97 问题登记（返工满 2 次停止，待 owner 拍板）

- **时间**：2026-12-25
- **仓库**：`F:/huolong/huolong`（分支 `anti`，基线 `9e5fbf4`）
- **状态**：Stage 97 Wave 3 第 2 次验收触发返工上限，已按规矩停止自动返工并上报。

## 已通过项
- 4 个既有 P1 全部修复并通过技术经理复验：
  - `card-utils.js:472-474`：`resolveStage90Flags({}, {})` 与 `DEFAULT_AI_FLAGS` 逐项一致；
  - `bot.js:408-427`：降级白名单补齐 `tacticsSmartLead` / `tacticsEndgameHeur`（默认 `false`，PIMC 强制 `false`）；
  - `turn-flow.js:1492-1511`：`buildPublicHintGs` 透传独立副本 `aiFlags: { ...DEFAULT_AI_FLAGS }`；
  - `benchmark-huolong-ai.js:1213`：改用 `legDeal.bottomCards`，45 张牌池分支可达；
  - `ai-flags.test.js:57`：新增默认一致性与显式覆盖回归。
- 5 项复跑门禁全绿：`lint` 0/0、`test-huolong-rules.js` 115/115、`check-quality-gates.js` 16/16（0 DEBT）、`test-board-rules.js` 40/40、`verify` 233/0。
- `pack_for_ai.bat` 排除 `*.lz4`（快照 37.73MB → 0.99MB，-97.4%），`experimental/` 归档与 `ai-stages.test.js` 拆分完成。

## 唯一剩余 P1 阻断（1 行修复）
- **位置**：`app/scripts/benchmark-huolong-ai.js:1217`
- **问题**：只判断 `bidRes.suit`，未判断 `bidRes.action`。`ai-tactics.js:585` 在暂不亮主时仍返回 `{ action: 'hold', suit, ... }`，导致 `hold` 被基准误当成亮主并覆盖 `trumpSuit`。
- **确定性复现**：45 张合法边界夹具，原主 `heart`，`evaluateBidOrCounter` 返回 `action='hold', suit='spade'`，但 `playDuplexLeg` 首个决策的 `gs.trumpSuit` 被错改成了 `'spade'`。
- **建议修复**：
  1. 在 `benchmark-huolong-ai.js:1217` 加 `action` 白名单校验（`hold` / `none` 保持原 `trumpSuit`）；
  2. 补 `hold/none` 不改主、合法 `bid` 改主的回归断言；
  3. 用修复后的基准补验 3 种子 600 副数据。

## 待 owner 拍板选项
1. 放行 **AI 出牌优化** 做这 1 处最小修复 + 补回归，再交 **技术经理** 复验 PASS 后提交并走 SSH 443 推送 `origin/anti` + `origin/main`。
2. 暂缓提交 `benchmark` 的叫主回写改动，先只收口其余已验证项并提交。
