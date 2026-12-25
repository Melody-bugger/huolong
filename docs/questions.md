# Stage 99 问题记录

- 技术经理复验指出 `app/public/js/replay.js` 使用 `eval` 桥接状态，存在维护风险，并可能在禁止 `unsafe-eval` 的 CSP 下失效；待评估替换为显式状态访问器并回归验证。

- AI 复核发现留出集选择偏差及历史基线复现不足，相关结论待技术经理裁决；尚未收到足以独立核实细节的证据。
- `verify-all` 原并发模式重复执行完整套件，466 次并非 233 个不同断言；协调方因此要求返工 1 次，核对后已禁用该模式并恢复默认串行。技术经理另指出禁用后残留函数产生 lint 警告，已再次清理并复测零警告；下一迭代须实现独立分片、核对串并行用例集合与结果数、验证独立端口和 SQLite 正常及失败路径清理与失败退出传播，并复测 20 秒目标。

- `app/scripts/tests/huolong/ai-strategy.test.js`、`ai-stages-early.test.js`、`ai-stages-recent.test.js` 仍超过 35KB；这些文件属于 AI 出牌优化独占范围，其中 `ai-strategy.test.js` 存在本阶段既有改动，待技术经理与 AI 出牌优化确认拆分方案。
- `verify-all` 串行实测 233 断言、0 失败、约 36.98 秒；已禁用的旧版 2 进程并发实测合计 466 次、0 失败、约 37.18 秒，实际重复执行全部用例，未达到 20 秒目标。
- 攉龙 AI 测试并行时 `ai-stages-early.test.js` 的 4 张残局断言存在偶发时序/算力波动；本轮将 `test-huolong-rules.js` 默认设为串行，`--parallel` 保留为显式实验选项，未修改 AI 专属文件。
