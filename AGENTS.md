# 项目开发规范与协作要求（AGENTS.md）

本文件记录项目负责人对 AI 团队的长期要求与架构约定，位于项目根目录（`huolong/AGENTS.md`）；任意设备、任意支持 `AGENTS.md` 的 AI 工具打开本项目都会自动加载并持续生效。

## 一、核心协作与执行原则

1. **基础命令直接执行**：查看目录、检索代码、语法检查、自动化测试等常规命令无需反复确认。
2. **长期记忆机制**：用户明确说「你要记住 xxx」时，必须把约定持久化写入本文件，确保跨会话、跨设备长期有效。
3. **每次改动必须全量同步代码与文档**：改服务端接口、权限或业务逻辑时，必须同步核对全部前端页面与脚本（前后端字段/校验/交互状态一致），并同步更新 `README.md`、`docs/DATABASE.md`、`docs/DEPLOY.md` 及 `deploy/` 下环境与运维模板（`.env.example` / `ecosystem.config.js` / `nginx.conf.example`）；改动历史以 `git log`（规范 commit message）为准。
4. **通用质量要求**：稳定性优先（成熟、低风险方案）；代码精简去重，发现无用代码/废弃脚本/冗余资源主动清理（覆盖根目录及全部子目录）；文档与回复简洁直观、只报事实不夸大。

## 二、目录结构与文件约定

- 根目录仅保留 2 份文档（`README.md`、`AGENTS.md`）、启动/更新脚本（`start.bat`、`update-engines.bat`）、npm/git 必要文件、`app/`、`deploy/`、`docs/` 及本地忽略目录（`data/`、`logs/`、`node_modules/`）。
- `docs/` 下仅保留 `DATABASE.md`、`DEPLOY.md` 与 `team-skills/`（4 套 `SKILL.md`；`docs/team-skills/<skill>/SKILL.md` 为全员 Skill 唯一源，随仓库版本化）；不再保留 `CHANGELOG.md`、`DESIGN.md`、`docs/archive/`（改动历史以 `git log` 为准；视觉规范并入 `huolong-frontend-ui/SKILL.md`）；`docs/plan.md` 为当轮执行方案（如有，执行完即删）。
- AI 生成的报告、分析、计划类文档统一放 `docs/` 或按负责人指定的位置（由负责人按需保留或删除），不堆在根目录。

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
3. **千人在线**：目标约 1,000 人同时在线；首选 `docs/DEPLOY.md` **方案二**（云服务器 + OSS/COS + 国内 CDN 动静分离 `CDN_BASE_URL`）；已完成公开房扩容/回收、大厅广播节流、CDN 动静分离，多进程/Redis 暂不提前引入。
4. **数据存储**：`node:sqlite`（WAL 模式），默认库文件在仓库外 `~/.huolong-data/huolong.db`（可用 `DB_FILE` 覆盖）；`data/huolong.db` 不再入库（`.gitignore` 已忽略 `data/`）。用户管理优先用 `npm run admin` 或网页后台。

## 五、换机 / 新设备快速接手

- **运行环境**：Node.js `>= 22.5`（内置 `node:sqlite`）；Windows PowerShell 5.1 用 `;` 串联命令。
- **3 步接手**：① `git clone git@github.com:Melody-bugger/huolong.git`（已有仓库先 `git pull origin main`）；② `.\update-engines.bat`（依赖与三大 AI 引擎/权重）；③ 用 Antigravity 打开根目录，先读 `README.md`、`git log -n 10 --stat` 与对应角色 `docs/team-skills/<skill>/SKILL.md`。
- **常用命令**：`npm start` / `start.bat`；`.\update-engines.bat`；`npm run lint`；`npm run test:rules`；`npm run test:ai-bench`；`npm run test:mobile`；`npm run verify`；`npm run check:gates`；`npm audit --omit=dev`；`npm run backup`；`npm run admin -- list|set-role|set-vip|set-score`。
- **关键文档**：功能说明 `README.md`；改动历史 `git log`；数据库 `docs/DATABASE.md`；部署 `docs/DEPLOY.md`；全员规矩 `docs/team-skills/huolong-rules/SKILL.md`（视觉规范见 `huolong-frontend-ui/SKILL.md`）。
- **Git 纪律**：仅 **攉龙大王** 可执行 git 写操作（add/commit/push/merge/checkout/reset/stash 等）；所有改动经 **技术经理** 验收通过后由攉龙大王统一提交并 **push 到 `anti`，同时合并 `main` 并 `git push origin main`（无需再询问 owner）**，最后切回 `anti` 并向 owner 汇报。

## 六、长期记忆追加区（按主题合并）

> 用户提出「你要记住 xxx」时按日期追加于下方。

- **2026-12-04**：面向用户的所有执行展示统一中文。
- **2026-12-04**：棋类 = 围棋/中国象棋/五子棋；`ai_help` 并入 `vip`，仅 VIP 可用棋类机器人与 AI 提示。
- **2026-12-05 / 12-16**：AI 生成的报告/计划文档统一放项目根目录，按需保留或删除；根目录仅保留 `README.md` 一份最详细功能说明（原 `deploy/FEATURES.md` 已并入删除），功能改动必须同步 `README.md` 与 `CHANGELOG.md`。（阶段 88 更新：`CHANGELOG.md` 已移除，报告/计划放 `docs/`，改动历史以 `git log` 为准）
- **2026-12-11**：任何代码/配置改动必须执行测试验证；技术方案与依赖坚持安全可靠（定期 `npm audit`）；文档与回复简洁直观，改功能同步 `README.md`、`CHANGELOG.md`、`DATABASE.md`、`DEPLOY.md` 与 `deploy/` 模板。（阶段 88 更新：`CHANGELOG.md` 已移除，技术文档路径为 `docs/DATABASE.md` / `docs/DEPLOY.md`）
- **2026-12-12 / 12-16**：改服务端必须同步检查全部前端页面与脚本；所有 AI 成员开工前充分读 `README.md`、`docs/DATABASE.md` 与核心源码，不盲改；每轮完成后由**技术经理**全量文件把关。
- **2026-12-16**：文件写完后默认直接落地并自行完成回归验收；原「信息收集与产品方向研究员」更名「游戏策划」（已于阶段 82 并入现役 4 角色）；设「用户体验官」（尤其 4 套主题适配）（已于阶段 82 并入现役 4 角色）。
- **2026-12-17**：迭代不得有测试未通过（`lint`/`test:rules`/`test:mobile`/`verify`/`npm audit --omit=dev` 全绿）；权限红线（普通管理员仅 VIP，其余归超管）；设「网络安全与反外挂工程师」（已于阶段 82 并入现役 4 角色）；VIP 提示 = `hint-ai.js` 三层军师引擎，严禁偷看隐藏手牌或未公开底牌；收尾/换机前自动同步全量文档与长期记忆、清理临时文件、核对 `git status`。
- **2026-12-18**：AI/出牌策略优化必须做多版本复式发牌对比（`npm run test:ai-bench`）并核查服务端全部机器人/托管/提示入口 100% 接入。
- **2026-12-19**：原 `run.bat` / `save-plan.bat` 已停用移除，统一由 Orca 团队（攉龙大王统筹 → 执行团队 → 技术经理验收 → 攉龙大王同步 Git）推进；复用 `app/scripts/` 等既有工具，禁止未经确认安装外部脚本；Orca 团队 Git 管控（仅攉龙大王可 git 写）；跨设备免重复持久化（规矩固化在 `AGENTS.md` 与 `docs/team-skills/`）；技术经理全量把关不跳文件；双项目经理共享下属 Bot（huolong 自阶段 82 起固定 4 角色：项目经理（攉龙大王）、技术经理=测试+审查+验收、开发=服务端+安全+AI（原「后端」更名）、前端=前端开发+页面设计+美术视觉；工作一点没少，只是 bot 少了；huolong 攉龙大王 / jinyong 金庸大王，严格隔离项目）；疑难或低收益主动请教技术经理，不静默放宽门槛；外挂检测与数据库防护归开发；设计规范见 `docs/team-skills/huolong-frontend-ui/SKILL.md`（原 `DESIGN.md` 已并入）；负责人只对接攉龙大王；大厅重构 P0 + 美术视觉升级优先。
- **2026-12-21**：阶段 80 多 Bot 协作与调度铁律见第七节。
- **2026-12-21**：阶段 82 编制精简为固定 4 角色（工作一点没少，只是 bot 少了）——项目经理（攉龙大王）、技术经理（测试 + 审查 + 验收）、开发（服务端 + 安全 + AI，原「后端」更名）、前端（前端开发 + 页面设计 + 美术视觉）；`docs/team-skills/` 由 10 套精简为 4 套（`huolong-rules`、`huolong-frontend-ui`、`huolong-dev-ai`、`huolong-tech-review`），旧 6 套目录已删除；外部 Skill 仅允许只读发现，严禁 Agent 自动执行安装命令。
- **2026-12-21**：汇报任务进度一律用图表（Orca inline visual HTML 图表），并标注**总进度**（如已完成/返修中/待办的占比与整体百分比），不要只发纯文字。
- **2026-12-21**：登录**只接受 bcrypt 加盐哈希**（`$2a$/$2b$/$2y$`），不恢复 legacy 无盐 SHA-256 兼容分支；旧 SHA-256 账号需重置密码方可登录。
- **2026-12-23**：永久固定 4 角色协作模式（工作一点没少，只是 bot 少了）：**项目经理（攉龙大王）**、**技术经理**（测试+审查+验收）、**开发**（服务端+安全+AI，原「后端」更名）、**前端**（前端开发+页面设计+美术视觉）；所有 `plan`、调度与汇报统一使用该 4 角色称呼。（2026-12-25 更新：原「前端/后端」切分作废，角色调整为 **AI 出牌优化** 与 **代码开发**，见第八节）
- **2026-12-23**：任务调度坚持**并行优先、能并行则并行**。由 **项目经理（攉龙大王）** 先锁定接口契约与独占文件清单，随后同时派发 **开发**、**前端**、**技术经理**（如并行编写单测与审查清单）在各自独立 worktree 推进；严禁无依赖任务串行排队。仅在代码强依赖及最终联调验收/Git 提交处汇合（同时遵守同一 API 配额池最大并发 ≤ 2）。
- **2026-12-23**：精简根目录文档，移除 `CHANGELOG.md`、`docs/archive/` 与独立 `DESIGN.md`（视觉规范并入 `huolong-frontend-ui/SKILL.md`），`DATABASE.md` 与 `DEPLOY.md` 移入 `docs/`；改动历史统一以 `git log` 为准。
- **2026-12-23**：验收通过后攉龙大王直接提交并 push `anti`，同时合并 `main` 并 `git push origin main`（**无需再询问 owner**），最后切回 `anti` 并汇报。
- **2026-12-25**：固定 4 角色分工调整（原「前端/后端」切分作废）：**项目经理（攉龙大王）**（统筹拆波次、盯验收、合并回传报告，不直接改业务代码）、**技术经理**（把关规则/防作弊/引擎红线、消融数据裁决、跑门禁与 Git 推送）、**AI 出牌优化**（独占 `app/games/huolong/ai*`、`hint-ai.js`、`bot.js`、`value-net.js`、`value-model.json`、`benchmark-huolong-ai.js` 及攉龙 AI 专项单测）、**代码开发**（独占 `app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/数据库胶水 `app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js` 由代码开发按契约维护、技术经理复核）。架构定位：**前端主导、轻量 Node/引擎胶水**。保留红线：纯引擎胜率铁律（KataGo/Rafpi/Pikafish）、三引擎坐标系与 `_queue` 串行、过期回包校验、闲家隔离底牌、Git 推送纪律。出 plan / 验收汇报规范：计算与出牌逻辑写透判定条件/边界/权重/易错点，最终按合并模板输出回传报告。

- **2026-12-26（全员满血出牌铁律，永久生效）**：攉龙 AI 底层仅维护一套满血出牌引擎；所有游戏场景（普通 AI 机器人、托管代打、VIP 出牌提示、基准评测）必须统一使用满血 DEFAULT_AI_FLAGS 与同等充裕的思考时间预算（不低于 VIP 档标准），严禁对机器人档单独降级 AI 开关或人为收紧 maxThinkMs 削弱棋力。

## 七、多 Bot 协作与调度铁律（阶段 80 固化）

1. **配额池隔离与并发上限**：`qwen-code` 禁止传 `--model`；同一 API 配额池最大并发 ≤ 2（`opencode` 走 `volcengine/...`，`qwen-code` 走百炼）。遇 `TPM`/`429`/`rate limit` 一律标「设施限流」，退避 60s 重试，严禁计入返工台账。
2. **返工两次停工**：同一任务/同一文件功能块被打回 2 次即停工；同一根因类别 3 天内跨任务 ≥ 2 次同样停工；由项目经理判定，外部回执或负责人书面放行后恢复。
3. **工作区保留**：未验收并确认合入/丢弃前，严禁删除 worker 的 git worktree。
4. **机检闸门**：`npm run check:gates`（`app/scripts/check-quality-gates.js`，支持 `--report-only` 只读）卡 4 项：`resolveAlgoVersion` 必须有 `throw` 且无顶层静默 `return 'v5'`；benchmark 无 `quadrantLabel` 静默兜底且无硬编码 `V5B_QUADRANT_ALGOS`；`app/games/huolong/*.js` 均被 `test-*.js` 引用；eslint 已为 `app/games` 与 `app/scripts` 开启 `no-unused-vars`。新改文件须严格模式通过。
5. **两路写锁隔离（阶段 92 起）**：**AI 出牌优化** 与 **代码开发** 按第八节独占文件清单并行，严禁跨角色改同一文件；需要对方文件时先向项目经理报告并由项目经理改派。出 plan / 验收汇报必须把计算与出牌逻辑的判定条件、边界、权重与易错点写透，最终按合并模板输出回传报告。

## 八、Orca 团队成员与 Skill 映射

> 全员 Skill 源文件版本化保存在 `docs/team-skills/<skill>/SKILL.md`（换机 `git pull` 即恢复；开发流程与 AI 出牌规范并入对应 SKILL）。

> 阶段 82 起编制精简、2026-12-25 起固定 **4 角色协作模式**（**工作一点没少，只是 bot 少了**；原「前端/后端」切分作废）：**项目经理（攉龙大王）**、**技术经理**、**AI 出牌优化**（攉龙 AI 算法/出牌逻辑/基准）、**代码开发**（前端主导 + 工程化/接口胶水 + 复盘/打印/提示组件 + 巨型文件拆分 + 通用测试与构建脚本）；架构定位为「**前端主导、轻量 Node/引擎胶水**」。调度规则见第七节与 `docs/team-skills/huolong-rules/SKILL.md`。Skill 索引共 4 套：

| 角色 | 对应 `docs/team-skills/`（必读） | 必读 `.md`（单一权威源） | 按需参考 |
| --- | --- | --- | --- |
| **项目经理（攉龙大王）** | `huolong-rules` | `AGENTS.md`、`README.md`、`docs/plan.md`（如有） | 全部 `docs/*.md` 与 3 套角色 SKILL |
| **技术经理**（测试 + 审查 + 验收） | `huolong-rules`、`huolong-tech-review` | `AGENTS.md`、`README.md`、`docs/DATABASE.md`、`docs/DEPLOY.md`、`docs/plan.md`（如有） | 四款游戏 `rules.md`、`huolong-dev-ai`、`huolong-frontend-ui` |
| **AI 出牌优化**（攉龙 AI 算法 + 出牌逻辑 + 基准） | `huolong-rules`、`huolong-dev-ai` | `AGENTS.md`、`README.md`、`docs/plan.md`（如有）、`app/games/huolong/rules.md` | `docs/DATABASE.md`、`docs/DEPLOY.md`、三款棋类 `rules.md`、`huolong-tech-review` |
| **代码开发**（前端主导 + 页面设计 + 美术视觉 + 工程化/接口胶水） | `huolong-rules`、`huolong-frontend-ui` | `AGENTS.md`、`README.md`、`docs/DATABASE.md` | 四款游戏 `rules.md`、`docs/DEPLOY.md`、`huolong-dev-ai`、`huolong-tech-review` |

### 团队通用准则（全员适用）

1. **先读后改**：开工前读 `README.md`、本文件与相关源码；涉及数据读 `docs/DATABASE.md`。
2. **文件归属**：每次任务由攉龙大王指定独占文件，只改自己名下文件；改他人文件先报告。
3. **界面与性能**：4 套主题 + 375px 手机竖屏；颜色一律 CSS 变量禁硬编码；单张牌面图 ≤ 15KB；新增页面须在服务端注册路由并补 HTTP 200 测试。
4. **素材版权**：只用项目已有或负责人提供的素材，不自行生成受版权保护的角色形象。
5. **汇报格式**：改动文件清单 → 验证命令与结果 → 未完成项/风险；只报事实、简洁、不夸大。
6. **规范位置**：审查清单、验收格式、安全验收项与全套验证流程见 `docs/team-skills/huolong-tech-review/SKILL.md`；前端开发 + 页面设计 + 美术视觉规范见 `docs/team-skills/huolong-frontend-ui/SKILL.md`；服务端安全红线、攉龙 AI 出牌 4 条核心原则与基准对比规范见 `docs/team-skills/huolong-dev-ai/SKILL.md`。

### 现役固定 4 角色分工（职责速览 · 阶段 82 起固定）

> **工作一点没少，只是 bot 少了。** 原 7 个细分岗位的全部工作一项未删减，合并为固定 4 角色；所有 `plan`、调度与汇报统一使用该 4 角色称呼。

| 角色 | 独占范围（写锁隔离） | 核心职责 |
| --- | --- | --- |
| **项目经理（攉龙大王）** | 全局（不改业务代码） | 唯一对接负责人；统筹拆波次、定契约与独占文件、盯验收、合并回传报告、验收后 push `anti` + 合并 `main` 并 push `origin/main`（无需再询问 owner） |
| **技术经理**（测试 + 审查 + 验收） | 全局所有文件（只读审查；门禁/Git 推送由 PM 执行或授权） | 把关规则/防作弊/引擎红线、消融数据裁决、Code Review、跑门禁与最终技术验收；严禁假通过 |
| **AI 出牌优化**（原算法/AI 侧） | `app/games/huolong/ai*`（含 ai-belief/ai-tactics/ai-pimc/ai-worker/ai-worker-pool/ai-review）、`hint-ai.js`、`bot.js`、`value-net.js`、`value-model.json`、`benchmark-huolong-ai.js`、攉龙 AI 专项单测（`tests/huolong/ai-*.test.js` 等） | 攉龙 AI 核心计算与出牌逻辑、信念状态机/采样、残局与中局 PIMC、价值网训练与推理、基准消融与调参；闲家隔离底牌、零透视、算力/降级阀红线 |
| **代码开发**（原前端 + 工程化/接口胶水侧） | `app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/数据库胶水 `app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js`（按契约维护，技术经理复核） | 前端功能开发 + 页面设计 + 美术视觉 + 工程化与接口胶水（4 主题/375px/XSS/断线重连/牌面 ≤15KB/不破坏 DOM；服务端轻量胶水与通用测试、构建脚本；巨型单体拆分只搬家不改逻辑、导出签名兼容） |

## 九、Orca 双模型协同（沿用）

- **Antigravity（Gemini）**：出方案（`docs/plan.md`）、审查、架构梳理与整体排查；**Qwen**：按方案执行并跑通校验（不再使用 Kimi）。
- 用 Markdown 做接力棒（方案/改动清单/待办写入 `.md`）；改完先校验再交接；任务完成及时清理上下文。
- 快捷口令：「出方案」仅输出方案不写码；「执行」读 `docs/plan.md` 改码并跑 `npm run verify`；「审查」结合 `git diff` 审查并修复（合并主分支由攉龙大王统一执行）。
- 全员开工前必读本文件与对应岗位 Skill，不得跳过。

## 十、外部 Skill 发现参考（阶段 82 新增）

- 需要寻找新的前端/设计类 Skill 时，可**只读**使用 GitHub 开源 `vercel-labs/skills`：`npx skills find <关键词>`（如 `web-design-guidelines`、`ui ux`），官网 `skills.sh`。
- 仅做只读查询与列出候选，经负责人审阅 `SKILL.md` 内容、星标与安全审计后，再决定是否手动安装。
- **严禁 Agent 自动执行安装命令**（如 `npx skills add -y`）或下载执行任何未知脚本。
