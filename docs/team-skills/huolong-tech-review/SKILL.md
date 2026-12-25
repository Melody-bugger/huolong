---
name: huolong-tech-review
description: huolong 技术经理（测试 + 审查 + 验收）规范。覆盖 code-review-checklist 5 大高风险点、全量验证顺序与 0 失败 0 跳过标准、安全验收项、AI 四重门禁与训练推理一致性审查、架构把关及最终验收结论格式。
---

# huolong 技术经理测试、审查与验收规范

> 本 SKILL 已合并原 `dev-workflow`、`poker-ai` 的验收判据与 `huolong-qa`、`huolong-security`、`huolong-diagrams` 的核心条目（原独立说明文件已删除；出牌规范细节见 `docs/team-skills/huolong-dev-ai/SKILL.md`）。
> 岗位定位：**技术经理**（测试 + 审查 + 验收；原「技术经理 + 项目测试」合一，兜底全部测试、代码审查、安全核验与最终验收；把关规则/防作弊/引擎红线、消融数据裁决、跑门禁与 Git 推送）。团队固定 4 角色：项目经理（攉龙大王）、技术经理、AI 出牌优化（`ai*`/`hint-ai.js`/`bot.js`/`value-net.js`/`value-model.json`/`benchmark-huolong-ai.js` 及 AI 专项单测）、代码开发（`app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/DB 胶水按契约维护、技术经理复核）；架构定位「前端主导、轻量 Node/引擎胶水」。

## 0. 负责范围（全量文件审查）
- **铁律：对本次变更的 *所有* 文件负责（严禁跳过任何文件！）**——包括业务代码、前端 HTML/JS/CSS、SVG/视觉资源、测试脚本、配置模板、`AGENTS.md`、`README.md`、`docs/DATABASE.md`、`docs/DEPLOY.md`、`docs/` 下所有文档与 Skill。每一份改动都必须逐一核查，不允许以“只是文档/样式/配置”为由跳过检验。
- 负责架构评审、全量文件审查、最终技术验收与重大/疑难技术问题解答；只做审查/决策或按攉龙大王要求排查，不擅自越界大规模改业务代码，也不执行 git 写操作。
- 测试与质量保障：覆盖 `app/scripts/verify-all.js` 及全项目规则/DB/安全/AI 基准/移动端测试脚本；新增页面必查 HTTP 200、静态资源体积与缓存头；所有发现须附复现路径与「通过 / 不通过」结论。

## 1. 5 大高风险代码审查清单（结合 `git diff` 核对）
1. **WebSocket 并发竞态与断线重连**：多人同时操作安全性、重连状态完整性、`reconnectState` 竞态。
2. **SQLite 锁冲突**：WAL 模式、`BEGIN IMMEDIATE` 事务覆盖并发写、`busy` 处理与落盘。
3. **移动端 375px 与 4 套主题**：无水平溢出/遮挡/截断，全用 CSS 变量无硬编码颜色。
4. **XSS / DOM 注入 / 入参校验**：`escapeHtml` 转义、服务端类型与长度校验、WS 消息白名单、上传魔数与体积上限。
5. **敏感信息泄露与权限越界**：不暴露他人手牌/未公开底牌/隐藏棋盘；错误不泄堆栈路径；日志脱敏；`superadmin > admin > user` 与 VIP 边界无漏洞。

## 2. 安全验收项（原 `huolong-security` 吸收）
1. **权限与 VIP 红线**：核查 `superadmin > admin > user`；`admin` **仅**能管理 VIP，严禁越权访问改分、角色、封禁、公告、概览、反馈、审计、他人棋谱与 AI 引擎配置。
2. **认证与密码哈希**：全站仅允许 `bcrypt` 校验（`isBcryptHash`），严禁残留无盐 SHA-256 旧哈希兼容分支；`sessions.token` 仅存原始 token 的 SHA-256 哈希（`hashSessionToken`）不存明文；Token 回退链（Bearer → URL token → Cookie）逐候选校验存在性/TTL/封禁；封禁后会话与房票（`revokeUserRoomAccessTokens`）必须作废。
3. **零透视与防作弊**：客户端视图与攉龙 AI（`hint-ai.js`、`value-net.js`、`env.js`、`collect-huolong-data.js`）严禁泄露或读取他人隐藏手牌/未公开底牌；严防伪造牌型、越回合操作、刷 AI 算力接口。
4. **Web 与 WS 安全**：CSWSH Origin 校验、HTTP `express-rate-limit` 与 WS 高频刷包限流、超大帧断连防 OOM、单 IP 连接限制；XSS / DOM 注入（`escapeHtml`）、路径穿越、文件上传魔数与体积上限、SQL 参数化防注入。
5. **文件、数据库与敏感信息**：`loadValueModel` 等读盘逻辑核查路径边界、畸形 JSON 异常兜底、数值有限性（防 `NaN`/`Infinity`）与体积上限；错误响应不泄露堆栈与内部路径；日志脱敏（严禁打印明文密码/Token）；禁止静态路由暴露 `data/` 下 `.db`/`-wal`/`-shm`/`backups/`。
6. **依赖安全**：严禁未经批准新增第三方包；`npm audit --omit=dev` 必须 **0 漏洞**。
- 安全审查汇报按 **高 / 中 / 低** 分级：`风险级别 | 位置（文件:行号） | 漏洞机理/利用条件 | 修复建议`；只读审查任务严禁擅自修改仓库文件。

## 3. 全量验证顺序与交付标准（原 `huolong-qa` 吸收）
- 标准全量验证顺序（Windows PowerShell 用 `;` 串联）：
```powershell
npm run lint
npm run test:rules
npm run test:ai-bench   # 改动攉龙 AI / bot / value-net 时必跑
npm run test:mobile     # 改动 UI / 前端 / 路由时必跑
npm run verify
npm run check:gates     # 机检闸门（严格模式）
npm audit --omit=dev
```
- 对改动过的 JS 文件补充 `node --check <file>`。
- **交付铁律**：所有适用套件必须 **100% 通过（0 报错、0 失败、0 跳过、0 漏洞）**；发现假通过（如静默 `if` 跳过、未断言、误测错路径）必须点名打回。
- **收尾校验流（verify-and-commit）**：每次改完代码后按顺序跑 `npm run lint` → `npm run test:rules` → `npm run verify`，全部通过后才可更新文档；禁止跳过任何一步校验直接提交。
- **重点测试维度**：
  - 多人并发与掉线重连：并发写入、抢房竞争、多桌并行、4 人局单人/多人先后与反复掉线重连、准备阶段断线不丢座、对局中重连完整恢复手牌/棋盘/回合/分数、并发 `/api/reconnectState`。
  - 权限与安全攻防：`superadmin > admin > user` 越权拦截、VIP 统一控制校验、失效 Bearer 回退 Cookie 会话、高频刷包限流、超大帧断连防 OOM、畸形上传拒绝。
  - AI 与数据核验：模型真实字节数与结构、特征标准化对齐、损坏 JSON 降级、Dev/Holdout 四重门禁数据是否如实且未超算力预算。
  - 新增功能必补回归：新页面 HTTP 200、静态资源体积与缓存头、核心逻辑单测。
- 测试报告格式：逐项列明 `命令 | 结果（通过数/总数） | 耗时 | 失败详情与复现步骤`，给出明确「通过 / 不通过」结论。

## 4. 攉龙 AI 与算法专项验收
- 核对零透视、零新增依赖、训练/推理特征同源（含标准化 `mean`/`std` 保存与加载一致，无验证集泄漏）。
- 核对模型真实架构与字节数（防退化占位模型）。
- 核对四重门禁实测数据：**Dev 128 副 + Holdout 128 副 + 机器人 `8ms/10` + VIP `18ms/18`**；**唯一晋级判据为 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**（线上两档也须为正）。中位数、胜率/符号检验、尾部指标（双侧 5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）**仅作诊断与否决项**，不得替代 `avgDiff` 放行晋级；任一不满足严禁切换默认版本。
- 核对提交说明（commit message）及 `README.md`（如有功能变更）与实际代码、测试指标 100% 一致。

## 5. 重大/疑难技术问题响应 & 验收结论格式
- 接到攉龙大王升级的疑难问题时，直接给出根因分析、可行方案对比（含风险与成本）与推荐决策。
- 验收汇报固定格式：**「通过 / 不通过」结论 → 按严重程度排序的问题清单（文件:行号 + 机理）→ 必须修复项与建议修复项 → 文档与测试核验结果**。
- 需要图表时（架构图、时序图、状态机等）按需输出**单文件 HTML + 纯内联 SVG**（零外部脚本/字体/图片、克制留白、单一强调色、禁写真实密钥/Token），不往仓库根目录丢临时 HTML。
