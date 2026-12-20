# 项目开发规范与协作要求（AGENTS.md）

本文件记录了项目负责人对 AI 助手的所有长期要求与项目架构约定。文件位于项目根目录（`huolong/AGENTS.md`），在任意设备上使用 Antigravity 或其他支持 `AGENTS.md` 的 AI 编程工具打开本项目时，均会自动加载并持续生效。

---

## 一、核心协作与执行原则

1. **基础命令直接执行**
   - 查看目录、检索代码、运行语法检查、执行自动化测试等常规基础命令可直接执行，无需反复确认。
2. **长期记忆触发机制**
   - 凡是用户明确说出 **「你要记住 xxx」** 时，必须将该条约定作为长期记忆持久化追加到本文件（`AGENTS.md`）中，确保跨会话、跨设备长期有效。
3. **每次改动必须全量同步前后端代码与文档，不得遗漏**
   - 无论进行功能迭代、Bug 修复、代码重构还是配置调整，**修改后端接口、权限或业务逻辑时，必须同步检查并核对对应的所有前端页面与脚本**，确保前后端字段、校验逻辑、交互状态完全一致，避免逻辑不对应。
   - 同时检查并同步更新**所有涉及的文档**：
     - 根目录 `README.md`（最外层详细功能说明文档，详尽记录项目的每一个具体功能与细节功能）
     - 根目录 `CHANGELOG.md`（改动内容、涉及文件、测试结果）
     - 根目录 `DATABASE.md`（涉及表结构或字段变化）
     - 根目录 `DEPLOY.md` 与 `deploy/.env.example`、`deploy/ecosystem.config.js`、`deploy/nginx.conf.example`（涉及环境变量、部署方式或运维项变化）

---

## 二、代码质量与目录整理原则

1. **稳定性优先**
   - 优先采用成熟、稳定、低风险的技术方案和改动方式，尽量减少意外 Bug 和隐性副作用。
2. **代码精简与去重**
   - 保持代码简洁清晰；发现无用代码、废弃脚本、冗余资源或重复文件时主动清理。
   - 能够提取、复用的公共逻辑、工具函数、样式与配置尽量提取合并，避免多处复制粘贴。
   - 清理检查时需同时覆盖**项目根目录及所有子目录**。
3. **根目录保持整洁**
   - 项目根目录仅保留所有说明文档、启动/更新脚本、npm/git 必要文件及核心子目录：
     - 说明文档（全部置于根目录方便查看）：`README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`、`AGENTS.md`
     - 启动/更新脚本：`start.bat`、`update-engines.bat`
     - npm / git 必要文件：`package.json`、`package-lock.json`、`.gitignore`
     - 核心子目录：`app/`（含后端、前端、脚本、`app/pokers/` 牌面素材、`app/eslint.config.js`）、`deploy/`（仅保留运维配置模板 `.env.example` / `ecosystem.config.js` / `nginx.conf.example`），以及本地运行期忽略目录 `data/`、`logs/`、`node_modules/`。
   - **AI 生成的报告、分析或计划类文档统一放到项目根目录**（不要藏在工具临时目录中），由项目负责人根据需要自行保留或删除。

---

## 三、测试与回归验证要求

1. **每改必测，确保既有功能不变**
   - 每完成一部分代码修改、重构或文件清理后，必须执行自动化测试验证现有功能未受影响，禁止未验证直接交付。
2. **必须覆盖多人网络并发与复杂掉线重连场景**
   - 测试与设计时不仅考虑单人正常流程，还必须重点覆盖**多人同时在线**与**网络抖动/掉线重连各种情况**：
     - 并发写入、多人抢房竞争、多游戏多桌并行；
     - 4 人局单人断线重连、多人先后/同时断线分批重连、反复抖动连续断线重连；
     - 准备阶段断线重连不丢座/不重复占座、对局中断线重连完整恢复手牌/棋盘并可继续正常同步、并发 `/api/reconnectState` 查询竞争；
     - 高频刷包限流、超大帧断连防 OOM、强制踢线等。
3. **标准验证命令**（在项目根目录下执行）
   - 静态代码检查：`npm run lint`
   - 核心规则、数据库与安全单元测试：`npm run test:rules`（含独立 `npm run test:db`、`npm run test:security`）
   - 真实无头 Chrome 375×812 手机端画面测试：`npm run test:mobile`
   - 全项目自动化回归测试（HTTP + WebSocket + 多人并发 + 安全攻防场景）：`npm run verify`
   - 依赖安全审计：`npm audit --omit=dev`
   - 修改 JS 文件后补充 `node --check` 语法校验，**每次迭代交付前必须 100% 通过全部自动化测试套件，严禁存在任何未通过项或跳过项**。

---

## 四、业务方向与技术架构约定

1. **产品定位与权限体系**
   - 业务方向从熟人局演进为**公网多人注册联机平台**，以**攉龙**为核心主推游戏；项目中的**「棋类」统一特指围棋、中国象棋、五子棋三款游戏**。
   - 已启用的游戏模块（`ENABLED_GAMES`）对所有注册用户开放进入与真人对战，不做游戏入口拦截；**VIP 权限（`users.vip`）统一控制全站机器人添加（攉龙 + 棋类）、棋类 AI 提示与攉龙记牌器**（已合并并移除冗余的 `allowed_games`、`ai_help`、`bot_access`、`card_counter` 与 `VIP_ONLY_GAMES`）。
   - 账号角色采用三级权限层级：**`superadmin`（超级管理员） > `admin`（管理员） > `user`（普通用户）**；**超级管理员拥有全部权限（含修改积分、任免角色、封禁账号、发布全站公告、查看运营概览/玩家反馈/安全审计、查看全站棋谱与调整棋类 AI 引擎配置）**；**普通管理员仅保留开通/管理 VIP 权限**（不可修改积分、不可调整角色、不可封禁账号，不可访问运营概览、公告、反馈、安全审计、他人棋谱与引擎配置）；普通用户仅正常使用。
2. **千人在线目标与部署选型**
   - 目标承载规模：约 **1,000 人同时在线**。
   - 当前首选部署方案为 `DEPLOY.md` 中的**方案二**：国内云服务器（企业/个体主体域名备案，建议 4 核 8G 起步）+ OSS/COS 对象存储 + 国内 CDN 动静分离（`CDN_BASE_URL`）。
   - 代码层已完成千人在线优化前 3 项（动态公开房扩容与自动回收、大厅列表广播节流、`CDN_BASE_URL` 动静分离）；第 4 项（如多进程/Redis 横向拆分）暂不提前引入，留待后续实际并发需要时再实施。
3. **数据存储与用户管理**
   - 生产与本地默认使用 Node.js 内置 `node:sqlite` 持久化（`data/huolong.db`，WAL 模式），管理用户、登录会话（重启免掉线）与战绩记录；旧版 `users.json` 已迁移并删除。
   - 修改用户参数（VIP 状态、角色、积分等）优先使用内置 CLI：`npm run admin`（`app/scripts/admin-user.js`）或网页管理后台。

---

## 五、换机 / 新设备快速接手参考

- **运行环境要求**：Node.js `>= 22.5`（需支持内置 `node:sqlite`；Windows PowerShell 5.1 环境注意使用 `;` 而不是 `&&` 串联命令）。
- **新设备 3 步快速接手**：
  1. 拉取仓库：`git clone git@github.com:Melody-bugger/huolong.git`（已有仓库先执行 `git pull origin main`）。
  2. 一键准备依赖与引擎：运行 `.\update-engines.bat`（自动安装/补齐依赖、下载并自检三大 AI 引擎与权重）。
  3. 打开项目继续开发：使用 Antigravity 打开根目录（会自动读取本文件 `AGENTS.md`）；新设备 AI 首次开工前先阅读 `CHANGELOG.md` 最近几个阶段与 `git log -n 5` 即可衔接全部历史进度。Antigravity 客户端按需在 Settings > Models > Orchestrator Settings 配置混合模式（架构师 `Neon`，执行模型 `Hydrogen`）。
- **收工 / 换机前必做规范**：
  - 每次大迭代完成或准备换机前，必须执行 `git add -A` → `git commit` → `git push origin main` 推送最新代码与文档。
  - 开发阶段私有仓库仅跟踪 `data/huolong.db` 主库（`.gitignore` 已忽略 `-wal` / `-shm` / `backups/` / `feedback_uploads/`）；提交前务必停止本地服务确保 WAL 落盘，并严格遵守「A 机 `push` → B 机 `pull` 再启动」避免二进制冲突。**正式公网上线前必须改回 `data/` 忽略并将 `data/huolong.db` 从 Git 跟踪中移出**。
- **常用命令**：
  - 启动服务：`start.bat` 或 `npm start`
  - 下载/更新引擎：`.\update-engines.bat`
  - 静态检查：`npm run lint`
  - 规则与单元单测：`npm run test:rules`（含独立 `npm run test:db`、`npm run test:security`）
  - 攉龙 AI 复式对比测试：`npm run test:ai-bench`
  - 手机端画面测试：`npm run test:mobile`
  - 全量回归：`npm run verify`
  - 依赖安全审计：`npm audit --omit=dev`
  - 数据库备份：`npm run backup`
  - 用户管理：`npm run admin -- list` / `set-role` / `set-vip` / `set-score`
- **关键文档**：
  - 项目详细功能说明：`README.md`
  - 历史改动全记录：`CHANGELOG.md`
  - 数据库表结构与字段说明：`DATABASE.md`
  - 云服务器上线与运维指南：`DEPLOY.md`

---

## 六、用户长期记忆追加区

> 当用户明确提出 **「你要记住 xxx」** 时，按日期追加记录于下方：

- **2026-12-04**：以后的执行逻辑统一使用中文（包括任务步骤清单 `update_steps`、实时执行状态 `update_focus`、命令摘要与过程说明等所有面向用户的执行展示均使用中文）。
- **2026-12-04**：在项目沟通与文档中，“棋类”以后统一指代 **围棋、中国象棋、五子棋**；`ai_help` 已与 `vip` 合并，仅 VIP 用户可使用棋类机器人与棋类 AI 提示。
- **2026-12-05**：以后 AI 生成的报告、分析、优化计划等文件统一直接放在项目根目录（由项目负责人按需保留或删除）。（2026-12-16 更新：负责人已不再需要 `OPTIMIZATION_PLAN.md`，已删除，历史记录统一归档在 `CHANGELOG.md`。）
- **2026-12-11**：不管改什么代码或配置，都必须执行测试验证；所有技术方案与依赖选型必须坚持使用安全的方法和安全可靠的第三方包（定期检查 `npm audit`，杜绝不安全包与隐患写法）。
- **2026-12-11**：文档与回复保持简洁直观，不要赘述；每次更新功能性问题或调整玩法功能，必须同步记录到 `README.md`（原 `deploy/FEATURES.md` 已并入）与 `CHANGELOG.md`。
- **2026-12-11**：每次更新功能，所有涉及的代码和文档（`README.md`、`CHANGELOG.md`、`DATABASE.md`、`DEPLOY.md`、`deploy/.env.example`、`deploy/ecosystem.config.js`、`deploy/nginx.conf.example` 等）都要同步更新，不要遗漏。
- **2026-12-12**：每次更新后台（后端）代码的时候，必须同步检查对应的所有前端页面与脚本，确保前后端字段、权限与交互逻辑完全一致，避免逻辑不对应。
- **2026-12-16**：项目结构必须保持整洁，冗余文件直接删除；最外层（项目根目录）保留一份详细的说明文档 `README.md`，专门写清本项目的每一个具体功能与细节功能（原 `deploy/FEATURES.md` 并入并删除，避免重复），每次功能改动必须同步更新 `README.md`。
- **2026-12-16**：文件写完后默认直接落地并由团队自行完成回归验收，不要求项目负责人逐一核对或手动确认。
- **2026-12-16**：原「信息收集与产品方向研究员」正式更名为「游戏策划（`game-planner`）」；凡发现市面同类成熟游戏中的优秀功能，主动规划并直接驱动团队持续迭代落地，保持全员高效运转。
- **2026-12-16**：所有 AI 成员开工前必须充分理解项目全貌（`README.md`、`DATABASE.md` 与对应核心源码），绝不盲改；每轮全员完成后，必须由**系统架构师亲自做最终代码与架构把关**（核对前后端契约、权限与安全边界、并发容错、视觉一致性、测试覆盖与全量文档同步），拿出顶尖工程品质。
- **2026-12-16**：新增「用户体验官（`ux-reviewer`）」，负责及时发现页面不合适之处（尤其 4 套主题适配），提给策划纳入下一步计划并推动修复。
- **2026-12-17**：混合模式协作分工：日常小问题使用轻量高速模型处理；涉及修改项目的任务，架构师只负责拆解、指挥和验收抽查，具体开发/美化/测试交付执行成员并行完成。
- **2026-12-17**：以后每次迭代都不可以有测试未通过的情况（`npm run lint`、`npm run test:rules`、`npm run test:mobile`、`npm run verify`、`npm audit --omit=dev` 必须全部 100% 通过，0 错误、0 失败、0 漏洞）。
- **2026-12-17**：新增「网络安全与反外挂工程师（`security-engineer`）」，负责公网上线级网络安全防护（XSS/CSWSH/限流/上传魔数/越权/防 DoS）与全站外挂行为检测及安全审计。
- **2026-12-17**：权限红线定版：普通管理员（`admin`）仅保留开通/管理 VIP 权限，其余所有管理权限（改分、任免角色、封禁、运营概览、全站公告、玩家反馈、安全审计、他人棋谱复盘与三大棋类 AI 引擎配置）仅归超级管理员（`superadmin`）；普通用户仅正常使用。
- **2026-12-17**：攉龙 VIP 智能出牌提示已升级为 `app/games/huolong/hint-ai.js` 三层超人类军师引擎（公共记牌断门 + 超几何被压概率 + 120 分坐庄/抠底局势 + 18ms 约束 PIMC 推演），后续维护严禁偷看他人隐藏手牌或未公开底牌。
- **2026-12-17**：每次开发收尾或准备换机时，AI 必须主动完成全套防坑与交接准备，无需负责人提醒：自动核对并同步全部文档与长期记忆（`AGENTS.md`/`README.md`/`CHANGELOG.md`/`DATABASE.md`/`DEPLOY.md`）、清理遗留临时/备份目录并检查 `.gitignore`、对 `data/huolong.db` 执行 SQLite WAL 落盘检查点（确保 `busy: 0` 且无未落盘增量）、核对 `git status` 干干净净只保留应提交文件（Git 推送由负责人自行操作或按明确指示执行）。
- **2026-12-18**：每次对游戏 AI 或出牌策略进行优化时，必须至少推进多版本对照并执行复式发牌（Duplicate Deal）对比测试（`npm run test:ai-bench`）验证新版显著优于旧版，且必须逐一核查服务端所有机器人/托管/提示入口，确保新策略 100% 接入生效，严禁出现改了策略但未实际调用的情况。
- 2026-12-19：原 `run.bat` / `save-plan.bat` 旧流水线已停用移除（`run.bat` 已按负责人指示删除），现统一由 Orca 正式团队（攉龙大王统筹 → 执行团队 → 技术经理验收 → 攉龙大王同步 Git）协作推进。
- **2026-12-19**：Skill 与工具使用规范：① 遇到高频或复杂任务时，优先复用项目内已有的脚本与规范（如 `app/scripts/`、`docs/ai-standards/`）；② 若发现确实能显著提效的外部 Skill / 插件 / 脚本，允许主动检索并提出使用建议（说明用途、来源与收益），但**禁止未经负责人确认自动安装或执行未知来源的外部脚本**。
- **2026-12-19**：每次收到「审查」并完成审查修复、全部测试通过后，必须自动执行完整闭环：**`git add -A` → `git commit` → `git push` 推送当前分支 → 切换 `main` 合并当前分支并 `git push origin main` → 切回原开发分支**。
- **2026-12-19**：**Orca 团队 Git 管控铁律**：除 **攉龙大王** 外，其他所有 bot 均严禁使用 git 写操作（`add`/`commit`/`push`/`merge`/`checkout`/`reset`/`stash` 等）；所有改动确认无误并经 **技术经理** 验收通过后，由 **攉龙大王** 统一同步 git、合并 `main` 并向负责人汇报。
- **2026-12-19**：**跨设备免重复持久化铁律**：负责人提出的所有长期规矩、团队分工、岗位 Skill、文档分发映射与外部设计规范参考，一律同步固化在仓库内的 `AGENTS.md` 与 `docs/team-skills/` 中；换电脑 `git pull` 后直接按本文件恢复全队规则与 Skill，无需负责人重复口述。
- **2026-12-19**：**技术经理全量文件把关铁律**：技术经理必须负责审查每一轮涉及的**所有文件**（代码、前端、样式、SVG/资源、测试、配置、`AGENTS.md`/`README.md`/`CHANGELOG.md`/`DATABASE.md`/`DEPLOY.md`、`docs/` 与 Skill），严禁以“只是文档/样式/小改动”为由跳过检验。
- **2026-12-19**：**双项目经理共享下属约定**：`huolong` 由 **攉龙大王** 负责；另有一位 **金庸大王** 负责金庸项目，两位项目经理共享 7 位下属 Bot（技术经理/项目开发/项目测试/项目前端/美术/项目业务/网络安全）。各任务派单须明确标注项目名称与仓库绝对路径，严格隔离两项目规矩、分支与文档；派单前核查目标 Bot 是否忙碌防撞车。
- **2026-12-19**：**开发疑难与低收益升级规则**：开发人员在技术方案提升很小、指标异常或反复卡壳不好推进时，严禁瞎调或静默放宽门槛，须主动请教 **技术经理**（Gemini Neon）诊断决策。
- **2026-12-19**：**网络安全专项强化**：除常规安全审查外，明确负责全站 **外挂检测**（透视/改包伪造牌型/越回合/刷 AI 算力/风险计分自动强踢）与 **数据库防护**（SQL 参数化防注入、WAL + `BEGIN IMMEDIATE` 原子并发、防暴露 `.db`/备份安全、上线前移出 Git 跟踪）。
- **2026-12-19**：**设计规范与图表参考**：美术参考 GitHub `google-labs-code/design.md` 与 `VoltAgent/awesome-design-md` 沉淀项目 `DESIGN.md`（仅借鉴规范格式，禁装外部脚本与搬运版权素材）；技术经理与项目业务配备 `huolong-diagrams`（源自 `cathrynlavery/diagram-design`，纯单文件 HTML + 内联 SVG 排版）。
- **2026-12-19**：**唯一对接人与近期路线定版**：负责人后续只对接 **攉龙大王** 要结果；R3 收尾后优先推进 **大厅重构 P0（分组折叠 + 锚点/红点聚合 + 375px 适配）+ 美术视觉升级（磨砂框体 + SVG 雕花角标 + 统一 SVG 图标，零大图）**。

---

## 七、Orca 团队成员与职责配置（由攉龙大王统筹）

> 原旧版 7 个子角色（`backend-dev` / `frontend-dev` / `ui-artist` / `qa-tester` / `game-planner` / `ux-reviewer` / `security-engineer`）已全部整合迁入当前 Orca 正式 Bot 团队，并同步沉淀至各自 `skills/` 目录。你可以直接修改下方负责目录或工作准则。

### 各角色 Skill 与 `.md` 文档分发映射（换机 `git pull` 后直接按此恢复）

> 全员 Skill 源文件已完整随仓库版本化保存在 `docs/team-skills/<skill>/SKILL.md`（新电脑只需拷入对应 Orca bot 的 `skills/` 目录或直接读取）。

| Bot 名称 | 对应 `docs/team-skills/` | 必读 `.md`（单一权威源） | 按需参考 `.md` |
| --- | --- | --- | --- |
| **攉龙大王** | `huolong-rules`、`huolong-pm`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`CHANGELOG.md` | 全部 `.md` |
| **技术经理** | `huolong-rules`、`huolong-tech-review`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`、`docs/skills/dev-workflow.md`、`docs/skills/poker-ai.md`、`docs/plan.md`（如有） | 四款游戏 `rules.md` |
| **项目开发** | `huolong-rules`、`huolong-dev-ai` | `AGENTS.md`、`README.md`、`DATABASE.md`、`docs/skills/dev-workflow.md`、`docs/skills/poker-ai.md`、`docs/plan.md`（如有）、`app/games/huolong/rules.md` | `CHANGELOG.md`、`DEPLOY.md`、三款棋类 `rules.md` |
| **项目前端** | `huolong-rules`、`huolong-frontend-ui` | `AGENTS.md`、`README.md`、`docs/skills/dev-workflow.md` | 四款游戏 `rules.md`、`CHANGELOG.md`、`DATABASE.md` |
| **美术** | `huolong-rules`、`huolong-art-assets` | `AGENTS.md`、`README.md` | `docs/skills/dev-workflow.md`、`app/games/huolong/rules.md`、`CHANGELOG.md` |
| **项目测试** | `huolong-rules`、`huolong-qa` | `AGENTS.md`、`README.md`、`docs/skills/dev-workflow.md`、`docs/skills/poker-ai.md`、`docs/plan.md`（如有）、四款游戏 `rules.md` | `DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md` |
| **项目业务** | `huolong-rules`、`huolong-product-ux`、`huolong-diagrams` | `AGENTS.md`、`README.md`、`CHANGELOG.md`、`DATABASE.md` | 四款游戏 `rules.md`、`docs/plan.md`、`DEPLOY.md` |
| **网络安全** | `huolong-rules`、`huolong-security` | `AGENTS.md`、`DATABASE.md`、`DEPLOY.md`、`docs/skills/dev-workflow.md` | `README.md`、`docs/skills/poker-ai.md`、`app/games/huolong/rules.md`、`CHANGELOG.md` |

### 团队通用准则（全员适用）
1. **先读后改**：开工前读 `README.md`、本文件与相关源码；涉及数据读 `DATABASE.md`。
2. **文件归属**：每次任务由攉龙大王指定独占文件，只改自己名下的文件，避免并行冲突；需要改别人的文件时先报告。
3. **界面改动必查**：4 套主题（深色/浅色/护眼/淡黄）+ 375px 手机竖屏；颜色一律用 CSS 变量，禁止硬编码深底/亮字。
4. **性能预算**：单张牌面图 ≤ 15KB（WebP 缩略图），新增静态资源需有缓存策略；新增页面必须在服务端注册路由并补 HTTP 200 测试。
5. **素材版权**：只使用项目已有或负责人提供的图片素材，不自行生成或绘制受版权保护的角色形象。
6. **汇报格式**：改动文件清单 → 验证命令与结果 → 未完成项/风险；只报事实，简洁，不夸大。
7. **规范文件**：日常开发校验流、审查清单与 AI 基准对比见 `docs/skills/dev-workflow.md`；攉龙 AI 出牌迭代 4 条核心原则见 `docs/skills/poker-ai.md`。

### 现役 Bot 分工表

| Bot 名称 | 模型 | 权限 | 负责目录 / 范围 | 核心职责（承接原架构师与 7 角色） |
| --- | --- | --- | --- | --- |
| **攉龙大王**（项目经理 / 总负责人） | Antigravity | 统筹 + 验收 + Git 闭环 | 全局进度与任务调度 | 唯一对接负责人；拆解需求、定前后端契约与独占文件、协调多 Bot 串并行流水线、验收交付并同步 Git（`anti` → `main`） |
| **技术经理** | Antigravity（Gemini Neon） | 全量审查 + 架构决策 | **全局所有文件**（代码/前端/样式/测试/配置/文档/Skill） | 承接原「系统架构师」技术把关职能：**对所有文件逐一负责检验（严禁跳过任何文件）**；审查 5 大高风险清单 + AI 四重门禁/标准化一致性、最终技术验收、解答重大/疑难技术问题 |
| **项目开发** | Qwen Code | 读写 + 执行命令 | `app/server.js`、`app/shared/`（`db.js`/`index.js`/`logger.js`）、`app/games/`（含攉龙 AI）、`app/engines/`、`app/scripts/` | 承接原 `backend-dev`：后端逻辑、AI 算法、并发/抢房/掉线重连/SQLite WAL 事务、限流防 OOM；改接口/字段/表结构必出变更清单；改动后跑 `node --check` 与单测 |
| **项目前端** | Qwen Code | 读写 + 执行命令 | `app/public/` 全部 HTML 与交互 JS（`login.html`、`replay.html`、`huolong/`、`go/`、`xiangqi/`、`gomoku/`、`js/`）、`CDN_BASE_URL` 适配 | 承接原 `frontend-dev`：前后端契约 100% 对齐、断线恢复/防连点、XSS `escapeHtml` 转义、4 套主题 CSS 变量与 375px 适配、公共函数复用与图片预加载 |
| **美术** | Qwen Code | 读写 + 执行命令 | `app/public/css/`、各页 `<style>` 视觉样式与牌面/图片/动图素材 | 承接原 `ui-artist`：精品国风桌游质感、牌面清晰度（≤15KB WebP）、4 套主题与响应式排版、纯 CSS/SVG GPU 友好动画，绝不破坏 DOM `id`/`onclick`/JS；零版权风险 |
| **项目测试** | Qwen Code | 读写 + 执行命令 | `app/scripts/verify-all.js` 与全部测试/基准脚本 | 承接原 `qa-tester`：执行 `lint`/`test:rules`/`test:ai-bench`/`test:mobile`/`verify`/`npm audit`，覆盖并发/抢房/反复掉线重连/越权/防 OOM 与新页面 HTTP 200；严禁假通过或跳过 |
| **项目业务** | Qwen Code | 只读代码 + 联网调研 | 全局产品规划与体验走查（**不修改代码**） | 合并原 `game-planner` + `ux-reviewer`：先摸底 `README.md`/`CHANGELOG.md` 不重复策划，输出 P0/P1/P2 需求案；苛刻走查 4 套主题对比度、375px 排版、操作闭环与加载速度 |
| **网络安全** | Qwen Code | 只读审查或指定范围读写 | `app/shared/security.js`、`app/shared/db.js`（安全审计）、`app/server.js` 安全中间件/WS 守卫、服务端防作弊与**外挂检测**、`deploy/` 安全配置 | 承接原 `security-engineer`：零信任入参校验、三级角色与 VIP 边界、**外挂检测**（透视/改包伪造牌型/越回合/刷 AI 算力/异常行为风控与自动强踢）、**数据库防护**（参数化防注入/WAL 与事务防竞态防双领/防暴露 `.db` 与备份安全/上线前移出 Git 跟踪）、密码暴破/CSWSH/魔数校验/防 DoS、安全审计与 `npm audit` |

---

## 八、Orca 双模型协同开发规范

> 本项目采用双模型协同开发模式（代号 Orca），按强项分工，避免同题重复消耗额度。

### 1. 按强项分工
- **全员守规铁律**：无论由哪一模型或执行者（Antigravity、Qwen 等）出方案、写代码或审查，开工前均须先阅读并严格遵守本文件（`AGENTS.md`）全部规范及第七节对应岗位准则，不得跳过。
- **Antigravity（Gemini）**：负责「出方案」（输出 `docs/plan.md`）、「审查并提交代码」（结合 `git diff` 与 `docs/plan.md` 审查逻辑/UI/安全、修复问题、全量验证、同步文档并执行 `git commit`）及跨模块架构梳理与整体排查。
- **Qwen**：负责「执行」（先阅读 `AGENTS.md` 规范，再按 `docs/plan.md` 编写核心代码、测试并跑通校验）。不再使用 Kimi。

### 2. 用 Markdown 做"接力棒"
- 不跨终端复制长对话；上一模型需将「方案 / 改动清单 / 待办事项」写入临时 `.md` 文件（如 `docs/plan.md`），下一模型直接读取该文件接力执行。

### 3. 改完先校验再交接
- 每次修改完成后，必须先自行跑通校验命令（`npm run lint`、`npm run test:rules`、`npm run verify` 等），确认无报错后再交给下一个模型继续。

### 4. 及时清理上下文
- 单个任务完成并提交后，及时开新会话或执行 `/clear` 清空历史上下文，节省额度并避免旧逻辑干扰新任务。

### 5. 快捷口令约定
- 收到 **「出方案」**：仅输出执行方案、改动文件清单与验收标准，写入 `docs/plan.md`，不直接改代码。（Antigravity 主导）
- 收到 **「执行」**：读取 `docs/plan.md` 并完成代码修改，完成后自动运行 `npm run verify` 校验。（Qwen 主导）
- 收到 **「审查」**：结合 `git diff` 与 `docs/plan.md` 审查逻辑、UI 细节与安全边界，修复问题、跑通全套校验并同步相关文档，**审查通过后自动执行 `git commit`、`git push`、合并至 `main` 主分支并推送 `origin main`（完成后切回原开发分支）**。（Antigravity 主导）
- 协同方式：已停用原 `run.bat` 与 `save-plan.bat`；统一由 **攉龙大王** 通过 Orca 派单给对应岗位 Bot 执行，经测试/安全核验与 **技术经理** 验收通过后，由攉龙大王统一提交并同步 `main`。

## 九、多 Bot 协作与调度铁律（阶段 80 固化，2026-12-21）

1. **配额池隔离与并发上限**：`qwen-code` agent 不支持切模型，**禁止对其传 `--model`**（假切池无效）；**同一 API 配额池最大并发硬限 `<= 2`**（`opencode` 走 `volcengine/...`，`qwen-code` 走百炼，各自独立池）。遇到含 `TPM` / `429` / `rate limit` 的报错一律标为「设施限流」，退避 60s 后重试，**严禁记入员工返工台账**。
2. **返工两次停工标准**：计次单位 = 同一任务 / 同一文件功能块，**被打回 2 次即停**并写入 `docs/questions.md`；附加防漏网条款：**同一根因类别 3 天内跨任务出现 `>= 2` 次同样触发停工**。由项目经理判定，**外部方案回执或 owner 书面放行后**方可恢复。
3. **工作区保留铁律**：**未验收并确认合入/丢弃前，严禁删除 worker 的 git worktree 目录**。
4. **机检闸门**：`npm run check:gates`（= `node app/scripts/check-quality-gates.js`，支持 `--report-only` 只读扫描退出码 0）卡 4 项：`resolveAlgoVersion` 必须有 `throw` 且无顶层静默 `return 'v5'`；benchmark 无 `quadrantLabel` 静默兜底且无硬编码 `V5B_QUADRANT_ALGOS`；`app/games/huolong/*.js` 均被 `test-*.js` 引用（历史缺口只提示不阻断）；eslint 已为 `app/games` 与 `app/scripts` 开启 `no-unused-vars`。新改文件须严格模式通过。
