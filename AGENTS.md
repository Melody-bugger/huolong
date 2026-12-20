# 项目开发规范与协作要求（AGENTS.md）

本文件记录项目负责人对 AI 团队的长期要求与架构约定，位于项目根目录（`huolong/AGENTS.md`）；任意设备、任意支持 `AGENTS.md` 的 AI 工具打开本项目都会自动加载并持续生效。

## 一、核心协作与执行原则

1. **基础命令直接执行**：查看目录、检索代码、语法检查、自动化测试等常规命令无需反复确认。
2. **长期记忆机制**：用户明确说「你要记住 xxx」时，必须把约定持久化写入本文件，确保跨会话、跨设备长期有效。
3. **每次改动必须全量同步代码与文档**：改后端接口、权限或业务逻辑时，必须同步核对全部前端页面与脚本（前后端字段/校验/交互状态一致），并同步更新 `README.md`、`CHANGELOG.md`、`DATABASE.md`、`DEPLOY.md` 及 `deploy/` 下环境与运维模板（`.env.example` / `ecosystem.config.js` / `nginx.conf.example`）。
4. **通用质量要求**：稳定性优先（成熟、低风险方案）；代码精简去重，发现无用代码/废弃脚本/冗余资源主动清理（覆盖根目录及全部子目录）；文档与回复简洁直观、只报事实不夸大。

## 二、目录结构与文件约定

- 根目录仅保留：说明文档（`README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`、`AGENTS.md`、`DESIGN.md`）、启动/更新脚本（`start.bat`、`update-engines.bat`）、npm/git 必要文件、`app/`、`deploy/`、`docs/` 及本地忽略目录（`data/`、`logs/`、`node_modules/`）。
- `docs/team-skills/<skill>/SKILL.md` 为全员 Skill 唯一源（随仓库版本化）；`docs/archive/` 为历史文档归档；`docs/plan.md` 为当轮执行方案（如有）。
- AI 生成的报告、分析、计划类文档统一放在项目根目录（由负责人按需保留或删除）。

## 三、测试与回归验证要求

1. **每改必测**，未验证不得交付；改动 JS 文件需补充 `node --check <file>`。
2. **必须覆盖多人并发与复杂掉线重连**：并发写入、抢房竞争、多游戏多桌并行；4 人局单人/多人先后与反复断线重连；准备阶段断线不丢座、对局中重连完整恢复手牌/棋盘/回合/分数、并发 `/api/reconnectState`；高频刷包限流、超大帧断连防 OOM、强制踢线。
3. **标准验证命令**（根目录执行，PowerShell 5.1 用 `;` 串联）：
   - `npm run lint`（0 报错）
   - `npm run test:rules`（含 `test:db`、`test:security`）
   - `npm run test:mobile`（真实无头 Chrome 375×812）
   - `npm run verify`（HTTP + WS + 并发 + 安全全量回归）
   - `npm run check:gates`（机检闸门，见第七节）
   - `npm audit --omit=dev`
   - 迭代交付前所有适用测试必须 100% 通过（0 失败、0 跳过、0 漏洞）。

## 四、业务方向、技术架构与部署

1. **产品定位**：公网多人注册联机平台，以**攉龙**为核心；**「棋类」统一特指围棋、中国象棋、五子棋**。
2. **权限体系**：已启用游戏对全部注册用户开放；**VIP（`users.vip`）统一控制全站机器人添加、棋类 AI 提示与攉龙记牌器**。角色三级：`superadmin > admin > user`；**超级管理员拥有全部权限**（改积分、任免角色、封禁、公告、运营概览/反馈/安全审计、全站棋谱、棋类引擎配置）；**普通管理员仅保留开通/管理 VIP 权限**；普通用户仅正常使用。
3. **千人在线**：目标约 1,000 人同时在线；首选 `DEPLOY.md` **方案二**（云服务器 + OSS/COS + 国内 CDN 动静分离 `CDN_BASE_URL`）；已完成公开房扩容/回收、大厅广播节流、CDN 动静分离，多进程/Redis 暂不提前引入。
4. **数据存储**：`node:sqlite`（WAL 模式），默认库文件在仓库外 `~/.huolong-data/huolong.db`（可用 `DB_FILE` 覆盖）；`data/huolong.db` 不再入库（`.gitignore` 已忽略 `data/`）。用户管理优先用 `npm run admin` 或网页后台。

## 五、换机 / 新设备快速接手

- **运行环境**：Node.js `>= 22.5`（内置 `node:sqlite`）；Windows PowerShell 5.1 用 `;` 串联命令。
- **3 步接手**：① `git clone git@github.com:Melody-bugger/huolong.git`（已有仓库先 `git pull origin main`）；② `.\update-engines.bat`（依赖与三大 AI 引擎/权重）；③ 用 Antigravity 打开根目录，先读 `CHANGELOG.md` 最近几个阶段与 `git log -n 5`。
- **常用命令**：`npm start` / `start.bat`；`.\update-engines.bat`；`npm run lint`；`npm run test:rules`；`npm run test:ai-bench`；`npm run test:mobile`；`npm run verify`；`npm run check:gates`；`npm audit --omit=dev`；`npm run backup`；`npm run admin -- list|set-role|set-vip|set-score`。
- **关键文档**：功能说明 `README.md`；历史改动 `CHANGELOG.md`（阶段 1~69 归档于 `docs/archive/CHANGELOG-stage1-69.md`）；数据库 `DATABASE.md`；部署 `DEPLOY.md`；设计 `DESIGN.md`。
- **Git 纪律**：仅 **攉龙大王** 可执行 git 写操作（add/commit/push/merge/checkout/reset/stash 等）；所有改动经 **技术经理** 验收通过后由攉龙大王统一提交并同步 `main`。

## 六、长期记忆追加区（按主题合并）

> 用户提出「你要记住 xxx」时按日期追加于下方。

- **2026-12-04**：面向用户的所有执行展示统一中文。
- **2026-12-04**：棋类 = 围棋/中国象棋/五子棋；`ai_help` 并入 `vip`，仅 VIP 可用棋类机器人与 AI 提示。
- **2026-12-05 / 12-16**：AI 生成的报告/计划文档统一放项目根目录，按需保留或删除；根目录仅保留 `README.md` 一份最详细功能说明（原 `deploy/FEATURES.md` 已并入删除），功能改动必须同步 `README.md` 与 `CHANGELOG.md`。
- **2026-12-11**：任何代码/配置改动必须执行测试验证；技术方案与依赖坚持安全可靠（定期 `npm audit`）；文档与回复简洁直观，改功能同步 `README.md`、`CHANGELOG.md`、`DATABASE.md`、`DEPLOY.md` 与 `deploy/` 模板。
- **2026-12-12 / 12-16**：改后端必须同步检查全部前端页面与脚本；所有 AI 成员开工前充分读 `README.md`、`DATABASE.md` 与核心源码，不盲改；每轮完成后由**技术经理**全量文件把关。
- **2026-12-16**：文件写完后默认直接落地并自行完成回归验收；原「信息收集与产品方向研究员」更名「游戏策划」；设「用户体验官」（尤其 4 套主题适配）。
- **2026-12-17**：迭代不得有测试未通过（`lint`/`test:rules`/`test:mobile`/`verify`/`npm audit --omit=dev` 全绿）；权限红线（普通管理员仅 VIP，其余归超管）；设「网络安全与反外挂工程师」；VIP 提示 = `hint-ai.js` 三层军师引擎，严禁偷看隐藏手牌或未公开底牌；收尾/换机前自动同步全量文档与长期记忆、清理临时文件、核对 `git status`。
- **2026-12-18**：AI/出牌策略优化必须做多版本复式发牌对比（`npm run test:ai-bench`）并核查服务端全部机器人/托管/提示入口 100% 接入。
- **2026-12-19**：原 `run.bat` / `save-plan.bat` 已停用移除，统一由 Orca 团队（攉龙大王统筹 → 执行团队 → 技术经理验收 → 攉龙大王同步 Git）推进；复用 `app/scripts/` 等既有工具，禁止未经确认安装外部脚本；Orca 团队 Git 管控（仅攉龙大王可 git 写）；跨设备免重复持久化（规矩固化在 `AGENTS.md` 与 `docs/team-skills/`）；技术经理全量把关不跳文件；双项目经理共享 7 位下属 Bot（huolong 攉龙大王 / jinyong 金庸大王，严格隔离项目）；疑难或低收益主动请教技术经理，不静默放宽门槛；网络安全负责外挂检测与数据库防护；设计规范参考 `DESIGN.md`；负责人只对接攉龙大王；大厅重构 P0 + 美术视觉升级优先。
- **2026-12-21**：阶段 80 多 Bot 协作与调度铁律见第七节。

## 七、多 Bot 协作与调度铁律（阶段 80 固化）

1. **配额池隔离与并发上限**：`qwen-code` 禁止传 `--model`；同一 API 配额池最大并发 ≤ 2（`opencode` 走 `volcengine/...`，`qwen-code` 走百炼）。遇 `TPM`/`429`/`rate limit` 一律标「设施限流」，退避 60s 重试，严禁计入返工台账。
2. **返工两次停工**：同一任务/同一文件功能块被打回 2 次即停工；同一根因类别 3 天内跨任务 ≥ 2 次同样停工；由项目经理判定，外部回执或负责人书面放行后恢复。
3. **工作区保留**：未验收并确认合入/丢弃前，严禁删除 worker 的 git worktree。
4. **机检闸门**：`npm run check:gates`（`app/scripts/check-quality-gates.js`，支持 `--report-only` 只读）卡 4 项：`resolveAlgoVersion` 必须有 `throw` 且无顶层静默 `return 'v5'`；benchmark 无 `quadrantLabel` 静默兜底且无硬编码 `V5B_QUADRANT_ALGOS`；`app/games/huolong/*.js` 均被 `test-*.js` 引用；eslint 已为 `app/games` 与 `app/scripts` 开启 `no-unused-vars`。新改文件须严格模式通过。

## 八、Orca 团队成员与 Skill 映射

> 全员 Skill 源文件版本化保存在 `docs/team-skills/<skill>/SKILL.md`（换机 `git pull` 即恢复；开发流程与 AI 出牌规范并入对应 SKILL）。

| Bot 名称 | 对应 `docs/team-skills/`（必读） | 必读 `.md`（单一权威源） | 按需参考 |
| --- | --- | --- | --- |
| **攉龙大王** | `huolong-rules`、`huolong-pm`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`CHANGELOG.md`、`DESIGN.md` | 全部 `.md` |
| **技术经理** | `huolong-rules`、`huolong-tech-review`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`、`docs/plan.md`（如有） | 四款游戏 `rules.md`、`docs/team-skills/huolong-dev-ai/SKILL.md` |
| **项目开发** | `huolong-rules`、`huolong-dev-ai`、`huolong-qa` | `AGENTS.md`、`README.md`、`DATABASE.md`、`docs/plan.md`（如有）、`app/games/huolong/rules.md` | `CHANGELOG.md`、`DEPLOY.md`、三款棋类 `rules.md` |
| **项目前端** | `huolong-rules`、`huolong-frontend-ui`、`huolong-qa` | `AGENTS.md`、`README.md` | 四款游戏 `rules.md`、`CHANGELOG.md`、`DATABASE.md` |
| **美术** | `huolong-rules`、`huolong-art-assets` | `AGENTS.md`、`README.md` | `app/games/huolong/rules.md`、`CHANGELOG.md`、`huolong-qa` |
| **项目测试** | `huolong-rules`、`huolong-qa`、`huolong-dev-ai` | `AGENTS.md`、`README.md`、四款游戏 `rules.md`、`docs/plan.md`（如有） | `DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md` |
| **项目业务** | `huolong-rules`、`huolong-product-ux`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`CHANGELOG.md`、`DATABASE.md` | 四款游戏 `rules.md`、`docs/plan.md`、`DEPLOY.md` |
| **网络安全** | `huolong-rules`、`huolong-security`、`huolong-qa` | `AGENTS.md`、`DATABASE.md`、`DEPLOY.md` | `README.md`、`app/games/huolong/rules.md`、`CHANGELOG.md` |

### 团队通用准则（全员适用）

1. **先读后改**：开工前读 `README.md`、本文件与相关源码；涉及数据读 `DATABASE.md`。
2. **文件归属**：每次任务由攉龙大王指定独占文件，只改自己名下文件；改他人文件先报告。
3. **界面与性能**：4 套主题 + 375px 手机竖屏；颜色一律 CSS 变量禁硬编码；单张牌面图 ≤ 15KB；新增页面须在服务端注册路由并补 HTTP 200 测试。
4. **素材版权**：只用项目已有或负责人提供的素材，不自行生成受版权保护的角色形象。
5. **汇报格式**：改动文件清单 → 验证命令与结果 → 未完成项/风险；只报事实、简洁、不夸大。
6. **规范位置**：审查清单与验收格式见 `docs/team-skills/huolong-tech-review/SKILL.md`；全套验证流程见 `docs/team-skills/huolong-qa/SKILL.md`；攉龙 AI 出牌 4 条核心原则与基准对比规范见 `docs/team-skills/huolong-dev-ai/SKILL.md`。

### 现役 Bot 分工（职责速览）

| Bot | 模型 | 负责范围 | 核心职责 |
| --- | --- | --- | --- |
| **攉龙大王** | Antigravity | 全局 | 唯一对接负责人；拆解需求、定契约与独占文件、调度流水线、验收并同步 Git（`anti` → `main`） |
| **技术经理** | Antigravity（Gemini Neon） | 全局所有文件 | 全量文件审查（严禁跳过）、架构决策、最终技术验收、疑难解答 |
| **项目开发** | Qwen Code | `app/server.js`、`app/shared/`、`app/games/`（含 AI）、`app/engines/`、`app/scripts/` | 后端逻辑、AI 算法、并发/重连/SQLite 事务、限流防 OOM |
| **项目前端** | Qwen Code | `app/public/` 全部 HTML 与交互 JS、`CDN_BASE_URL` 适配 | 前后端契约对齐、断线恢复/防连点、XSS 转义、4 套主题与 375px 适配、预加载 |
| **美术** | Qwen Code | `app/public/css/`、各页 `<style>`、牌面/图片/动图 | 国风桌游质感、牌面 ≤15KB WebP、4 套主题、纯 CSS/SVG 动画、不破坏 DOM/JS |
| **项目测试** | Qwen Code | `app/scripts/verify-all.js` 与全部测试/基准脚本 | 全量验证、并发/重连/越权/防 OOM 回归、新页面 HTTP 200；严禁假通过 |
| **项目业务** | Qwen Code | 全局产品与体验（只读代码） | 需求策划（P0/P1/P2）、主题对比度/375px/操作闭环走查 |
| **网络安全** | Qwen Code | 安全模块、安全中间件/WS 守卫、反外挂检测、`deploy/` 安全配置 | 零信任入参校验、权限边界、外挂检测、数据库防护、`npm audit` |

## 九、Orca 双模型协同（沿用）

- **Antigravity（Gemini）**：出方案（`docs/plan.md`）、审查、架构梳理与整体排查；**Qwen**：按方案执行并跑通校验（不再使用 Kimi）。
- 用 Markdown 做接力棒（方案/改动清单/待办写入 `.md`）；改完先校验再交接；任务完成及时清理上下文。
- 快捷口令：「出方案」仅输出方案不写码；「执行」读 `docs/plan.md` 改码并跑 `npm run verify`；「审查」结合 `git diff` 审查并修复（合并主分支由攉龙大王统一执行）。
- 全员开工前必读本文件与对应岗位 Skill，不得跳过。
