---
name: huolong-rules
description: huolong（攉龙游戏中心）全员通用项目规范、红线、权限边界、文档同步与验证标准。在 F:/huolong/huolong 执行任何读取、策划、开发、审查、测试或美化任务前必须遵守。
---

# huolong 项目全员通用规矩

> 完整权威来源：`F:/huolong/huolong/AGENTS.md`（每次大任务开工前先读相关段落）。

## 1. 语言与沟通
- 全程使用**中文**（步骤说明、命令摘要、汇报与文档均用中文），简洁直观，不夸大。
- 汇报固定格式：**改动文件清单 → 验证命令与结果 → 未完成项/风险**（只报事实）。
- 统一向 **攉龙大王**（项目经理 / 总负责人）汇报；重大或疑难技术问题升级给 **技术经理**（Antigravity / Gemini Neon）。
- **固定 4 角色协作模式（2026-12-25 起；原「前端/后端」切分作废）**（工作一点没少，只是 bot 少了）：**项目经理（攉龙大王）**（统筹拆波次、盯验收、合并回传报告，不直接改业务代码）、**技术经理**（把关规则/防作弊/引擎红线、消融数据裁决、跑门禁与 Git 推送）、**AI 出牌优化**（独占 `app/games/huolong/ai*`、`hint-ai.js`、`bot.js`、`value-net.js`、`value-model.json`、`benchmark-huolong-ai.js` 及攉龙 AI 专项单测）、**代码开发**（独占 `app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/DB 胶水 `app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js` 由代码开发按契约维护、技术经理复核）。架构定位：**前端主导、轻量 Node/引擎胶水**。所有 `plan`、调度与汇报统一使用该 4 角色称呼；两路写锁按独占清单隔离，严禁跨角色改同一文件。
- 仓库路径：`F:/huolong/huolong`（开发分支 `anti`：验收通过后 push `anti` 并合并 `main` 同步推送，无需再询问 owner；最后切回 `anti`）。
- **双项目绝对隔离铁律**：**`huolong`（`F:/huolong/huolong`，攉龙大王负责）** 与 **`jinyong`（`F:\dream\jinyong`，金庸大王负责）** 是两个**完全独立**的项目！每次开工前必核对任务头标注的项目名与绝对路径，严禁混用代码、文档、规矩、数据库、分支或把一个项目的需求/修改带入另一个项目。

## 2. 协作与文件归属
- **先读后改**：开工前必读 `AGENTS.md`、`README.md`、`git log -n 10 --stat` 及对应源码；涉及表结构必读 `docs/DATABASE.md`。
- **独占编辑**：严格按任务书指定的文件范围修改，严禁同时改动他人负责或正在被其他 bot 编辑的文件；如需越界修改，先向攉龙大王报告。
- **范围克制**：不夹带未审批的下一阶段功能（例如未经立项不要顺手开发新系统）。
- **根目录整洁**：根目录仅保留 2 份文档（`README.md` / `AGENTS.md`）、脚本（`start.bat` / `update-engines.bat`）、npm/git 必要文件与核心子目录（`app/` / `deploy/` / `docs/`）；技术文档在 `docs/DATABASE.md`、`docs/DEPLOY.md`；不要遗留临时/备份垃圾文件。（原 `run.bat` 已停用删除；`CHANGELOG.md`、`DESIGN.md`、`docs/archive/` 已移除，改动历史以 `git log` 为准。）

## 3. 核心业务与权限红线
- **游戏范围**：「棋类」统一特指**围棋、中国象棋、五子棋**；主推核心游戏为**攉龙**。
- **三级权限层级**：`superadmin`（超级管理员）> `admin`（管理员）> `user`（普通用户）。
  - `superadmin`：全部权限（改分、任免角色、封禁、全站公告、运营概览、反馈、安全审计、全站棋谱、三大棋类 AI 引擎配置）。
  - `admin`：**仅**开通/管理 VIP 权限，禁止越权访问上述其它管理接口。
  - `user`：仅正常使用已启用游戏与个人功能。
- **VIP 统一边界**：`users.vip` 统一控制全站机器人添加（攉龙 + 棋类）、棋类 AI 提示与攉龙记牌器（已移除冗余 `allowed_games`/`ai_help`/`bot_access`/`card_counter`/`VIP_ONLY_GAMES`）。
- **零依赖/安全依赖红线**：优先 Node 内置能力（`node:sqlite` 等，要求 Node `>= 22.5`）与官方维护包；禁止私自安装未知来源依赖或外部脚本。
- **攉龙 AI 零透视红线**：严禁偷看他人隐藏手牌或未公开底牌；无大王底牌仅庄家可见。

## 4. 前后端与文档全量同步
- 改服务端接口/权限/业务逻辑/WS 协议时，**必须同步核对并更新对应前端页面与脚本**，保证字段、校验、状态 100% 一致。
- 每次改动同步检查并更新涉及的文档（改动历史以 `git commit` 规范提交信息为准）：
  - `README.md`（功能细节与脚本说明）
  - `docs/DATABASE.md`（表结构/字段变化）
  - `docs/DEPLOY.md` 与 `deploy/.env.example` / `ecosystem.config.js` / `nginx.conf.example`（环境变量/部署项变化）

## 5. 界面与性能底线
- 涉及前端/UI 必查 **4 套主题（深色/浅色/护眼/淡黄）** + **375px 手机竖屏**；颜色一律使用 CSS 变量，禁止硬编码深底/亮字。
- 所有用户输入与动态文案渲染必须经 `escapeHtml` 等安全转义防 XSS。
- 单张牌面图 ≤ **15KB**（WebP 缩略图），静态资源须带缓存头；新增页面必须在服务端注册路由并补 HTTP 200 校验。

## 6. 环境与标准校验命令
- Windows PowerShell 5.1 环境用 `;` 串联命令，**不要使用 `&&`**。
- 交付前必须 **100% 通过**（0 报错、0 失败、0 跳过、0 漏洞）：
  - 语法检查：`node --check <改动js文件>`
  - 静态检查：`npm run lint`
  - 规则/DB/安全单测：`npm run test:rules`（独立：`npm run test:db`、`npm run test:security`）
  - AI 基准对比（改 AI 必跑）：`npm run test:ai-bench`
  - 手机端画面测试（改 UI/前端必跑）：`npm run test:mobile`
  - 全量回归：`npm run verify`
  - 依赖审计：`npm audit --omit=dev`
- **Git 管控铁律（全员必守）**：**除攉龙大王外，其他所有 bot 严禁执行任何 git 命令写操作（`add`/`commit`/`push`/`merge`/`checkout`/`reset`/`stash` 等）**。正确流程：任务完成且本地自检通过 → **技术经理验收通过** → **由攉龙大王统一执行** `git add` → `git commit` → `git push origin anti` → 合并 `main` 并 `git push origin main`（无需再询问 owner）→ 切回 `anti` → 最后由攉龙大王向 owner 汇报。
- `data/huolong.db` 属私有开发库，正式提交前需确保无未落盘 WAL 增量，不要把 `-wal`/`-shm`/临时日志提交进仓库。
