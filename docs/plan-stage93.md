# Stage 93 执行计划（紧接 Stage 92 连续执行）：架构瘦身 + 攉龙 AI 独立线程池 + 攉龙复盘 AI 点评 + 资源 WebP 与三棋体验补全

> **衔接执行指令**：本计划**紧接 Stage 92 验收推送后自动连续执行**（不要等老板再次催促）。Stage 93 验收并推送完毕后，**把「Stage 92 回传报告」与「Stage 93 回传报告」合并放在同一条最终回复末尾输出**，方便老板一次复制回传给规划模型。
>
> **核心原则**：**工作一点没少，只是 bot 少了**
> **固定 4 角色分工**：项目经理（攉龙大王，统筹派发与最终合并汇报）｜技术经理（架构把关、代码审计、并发压测与门禁推送）｜开发（后端巨型文件拆分、攉龙 AI 独立线程池、攉龙复盘落库与关键手 AI 点评）｜前端（牌面 WebP 瘦身、前端拆分、攉龙复盘 UI、三棋中文棋型提示与棋谱打印视图）
> **红线提醒**：
> 1. **拆分只搬家、不改逻辑**：拆分巨型单体文件时必须坚持 **“原入口文件做薄门面（Facade）+ 导出签名 100% 向后兼容”**；前端无打包器（纯 `<script>` 引入），新增拆分文件**必须在 HTML 中按依赖顺序在主脚本前引入**，严禁引发全局函数 `ReferenceError`。
> 2. **防作弊与纯引擎铁律**：
>    - 攉龙 AI 线程池与复盘分析在**闲家视角严禁读取真实 `bottomCards`**；`POST /api/huolong/analyze` 仅允许对**已结束的对局复盘**调用，严禁对进行中的真人对局泄露建议。
>    - 围棋/五子棋/象棋中文棋型提示**严禁任何 JS 胜率/目差兜底**，恶手/好手评价必须严格读取 KataGo / Rapfi / Pikafish 的真实胜率差，无引擎结果时只显示纯规则棋型名称，绝不编造数值。
> 3. **线程池并发与防串台红线**：`ai-worker-pool.js` 传递数据必须为纯 JSON 可序列化快照（禁止传 Room/Socket 对象）；回包必须校验 `expectedGameId / expectedTurnSeq` 丢弃过期结果；Worker 异常崩溃自动拉起，队列过载时安全降级，绝不允许拖垮主进程。
> 4. **Git 纪律**：Stage 93 全量门禁通过后直接提交并 `push anti`，合并推送 `main`。

## 本轮 PM 派单（仓库 F:/huolong/huolong，分支 anti，Stage 92 推送后立即启动）
> **2026-12-25 新分工映射**（原「前端/后端」切分作废）：**AI 出牌优化** = 攉龙大王开发（独占 `app/games/huolong/ai*`、`hint-ai.js`、`bot.js`、`value-net.js`、`value-model.json`、`benchmark-huolong-ai.js`、攉龙 AI 专项单测）；**代码开发** = 项目前端（独占 `app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/DB 胶水 `app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js` 按契约维护，技术经理复核）；**技术经理** 把关红线/消融裁决/门禁/验收；**项目经理（攉龙大王）** 统筹与合并回传报告。
> 按新分工的 Wave 1 文件归属：任务 1 中 `hint-ai.js`/`ai/*`/`ai-worker*.js`/`bot.js` → AI 出牌优化；`index.js`/`turn-flow.js`/`test-huolong-rules.js`/`tests/huolong/*` 通用拆分 → 代码开发（AI 专项单测 ai-*.test.js 由 AI 出牌优化提供）。任务 2：`ai-review.js` → AI 出牌优化；`replay-store.js`/`app/shared/db.js`/`app/server.js` → 代码开发。任务 3/4 前端部分 → 代码开发；任务 4 压测/单测按上述归属。任务 5 → 技术经理。
- **Wave 1（三路并行，独占文件）**：
  - **开发-通道 1**：任务 1（`hint-ai.js` 拆分到 `ai/*`、`ai-worker.js`/`ai-worker-pool.js` 新建、`index.js` 拆分 `turn-flow.js`、`bot.js` 改线程池、`test-huolong-rules.js` 拆分到 `app/scripts/tests/huolong/*`）。
  - **开发-通道 2**：任务 2（`replay-store.js` 新建、`ai-review.js` 新建、`app/shared/db.js`、`app/server.js` 新增 `POST /api/huolong/analyze`）。
  - **前端**：任务 3（`convert-pokers-webp.js` 新建、`app/pokers/**`、`huolong/js/{utils,game,game-render}.js`、`huolong/game.html`、`site-utils.js` 拆分、`board-hints-cn.js`/`board-print.js` 新建、`board-style.css`、三棋 `game.html`/`js/game.js`）。
- **Wave 2**：任务 4（前端 `replay.html`/`replay.js`/`replay-huolong.js` 攉龙复盘 UI；开发 `app/scripts/tests/huolong/*` 压测/回归单测 + `app/scripts/test-board-rules.js` 2 组单测）。
- **Wave 3**：技术经理 任务 5（Code Review + 全量门禁 + push anti + 合并 push main + 合并回传报告）。
- 全员：严禁 git 写；只在各自 Home Chat 主窗口直接做，不要 worker-start / 新开窗口；同任务返工 2 次即停并写 `docs/trouble-plan.md`；回报写明改动文件、命令原文 + 退出码 + 关键数字、未穷尽项。根目录外部未跟踪 `pack_for_ai.bat` 不要动、不要提交。
- 文件独占：Wave 1 任务 1 与任务 2 均属开发，但文件不重叠（1: hint-ai.js/ai/*/ai-worker*.js/bot.js/index.js/turn-flow.js/test-huolong-rules.js/tests/huolong/*；2: replay-store.js/ai-review.js/shared/db.js/server.js）；Wave 2 开发补单测再碰 tests/* 与 test-board-rules.js；前端独占 app/public 与 app/pokers。

---

## 一、背景与瓶颈分析
1. **超百 KB 巨型单体文件泛滥（最大工程债）**：`hint-ai.js` (165KB)、`site-utils.js` (163KB)、`test-huolong-rules.js` (162KB)、`huolong/index.js` (109KB)、`replay.js` (99KB)、`huolong/js/game.js` (92KB)。
2. **多桌并发下攉龙 AI “降智”隐患**：攉龙 PIMC 仍跑在 Node.js 主线程靠事件循环降级阀兜底；多桌同时残局时主线程延迟上涨触发降级退化回基础启发式。
3. **攉龙缺少复盘与 AI 关键手点评**：三棋已打通胜率曲线/候选点/PV/复盘页，攉龙无法复盘或查看“哪手漏了主毙 / 哪手保底失误 / 哪手同点浪大牌”。
4. **静态牌面体积重 + 三棋历史小待办未收口**：`app/pokers/` 未压缩 PNG 约 8MB+；三棋轻量中文棋型/招法提示与棋谱打印视图尚未落地。

---

## 二、核心技术方案（并行波次 + 分步执行清单）

### 并行调度波次表（Wave）
| Wave | 并行任务 | 负责角色 | 独占文件（严禁写冲突） | 依赖 |
| :--- | :--- | :--- | :--- | :--- |
| **Wave 1** | **任务 1**：后端巨型文件拆分 + 攉龙 AI `worker_threads` 独立线程池 | 开发（通道 1） | `app/games/huolong/hint-ai.js`<br>`app/games/huolong/ai/*`（新建）<br>`app/games/huolong/ai-worker-pool.js`（新建）<br>`app/games/huolong/ai-worker.js`（新建）<br>`app/games/huolong/bot.js`<br>`app/games/huolong/index.js`<br>`app/games/huolong/turn-flow.js`（新建）<br>`app/scripts/test-huolong-rules.js`<br>`app/scripts/tests/huolong/*`（新建） | 无，Stage 92 推送后立即启动 |
| **Wave 1** | **任务 2**：攉龙复盘落库 + `POST /api/huolong/analyze` 关键手 AI 点评后端 | 开发（通道 2） | `app/games/huolong/replay-store.js`（新建）<br>`app/games/huolong/ai-review.js`（新建）<br>`app/shared/db.js`<br>`app/server.js` | 与任务 1 锁定钩子契约后并行 |
| **Wave 1** | **任务 3**：牌面 WebP 瘦身 + 前端巨型文件拆分 + 三棋中文棋型提示 & 棋谱打印视图 | 前端 | `app/scripts/convert-pokers-webp.js`（新建）<br>`app/pokers/**/*`<br>`app/public/huolong/js/utils.js`<br>`app/public/huolong/js/game.js`<br>`app/public/huolong/js/game-render.js`（新建）<br>`app/public/huolong/game.html`<br>`app/public/js/site-utils.js` + `site-utils-*.js`（按需拆出独立大块）<br>`app/public/js/board-hints-cn.js`（新建）<br>`app/public/js/board-print.js`（新建）<br>`app/public/css/board-style.css`<br>`app/public/{go,gomoku,xiangqi}/game.html`<br>`app/public/{go,gomoku,xiangqi}/js/game.js` | 无，与任务 1、2 并行 |
| **Wave 2** | **任务 4**：`replay.html` 接入攉龙复盘与 AI 关键手点评 UI + 多桌并发不降智压测 + 回归单测 | 前端 + 开发 | `app/public/replay.html`<br>`app/public/js/replay.js`<br>`app/public/js/replay-huolong.js`（新建）<br>`app/scripts/tests/huolong/*`<br>`app/scripts/test-board-rules.js` | 依赖 Wave 1 全部完成 |
| **Wave 3** | **任务 5**：全量 Code Review、门禁、推送与 **Stage 92+93 合并回传报告** | 技术经理 | 全仓只读审查 + 执行门禁与压测 | 依赖 Wave 2 完成 |

> **Wave 1 共享契约（任务 1 / 2 必须严格对齐）**：
> - `replay-store.js` 导出 3 个轻量接口供 `huolong/index.js` 调用：`createMatchRecord(meta)`、`appendTrick(record, trickSnapshot)`、`finalizeAndSaveMatch(db, record, settlement)`；任何落库异常仅打日志绝不中断正常对局。
> - `ai-worker-pool.js` 导出 `requestAiDecision(payload, { timeoutMs = 1500 })`，供 `bot.js`（实战机器人）和 `ai-review.js`（复盘点评）共同复用。

---

### 任务 1（开发）：后端巨型文件拆分 + 攉龙 AI 独立线程池

#### 1.1 安全拆分 3 个超百 KB 后端单体（目标：核心文件单文件 <= 55KB，外部调用零改动）
1. **拆分 `app/games/huolong/hint-ai.js`（165KB → 薄门面 <= 20KB）**：
   - 新建 `app/games/huolong/ai/` 目录，按职责搬移内部函数（不改算法逻辑）：`ai/card-utils.js`（牌力、花色归类、对子/拖拉机识别、合法跟牌生成）、`ai/lead-strategy.js`（主动领出评分与甩牌决策）、`ai/follow-strategy.js`（跟牌、压制、断门主毙、给分/垫牌策略）、`ai/legacy-endgame.js`（保留旧版残局降级路径）。
   - `hint-ai.js` 保留原有全部 `module.exports` 签名，作为统一入口编排上述子模块 + `ai-belief / ai-tactics / ai-pimc`。
2. **拆分 `app/games/huolong/index.js`（109KB → 主文件 <= 65KB）**：
   - 将回合流转、自动托管/超时出牌、Bot 调度与过期校验抽离至 `app/games/huolong/turn-flow.js`；
   - 接入 `replay-store.js` 的 3 个记录钩子（发牌定庄后创建记录、每墩结算追加墩快照、终局落库返回 `replayId` 下发给前端结算弹窗）。
3. **拆分 `app/scripts/test-huolong-rules.js`（162KB → 总入口 + 按主题分文件）**：
   - 新建 `app/scripts/tests/huolong/`：`rules.test.js`、`settlement.test.js`、`ai-tactics.test.js`、`ai-pimc.test.js`、`anti-cheat.test.js`、`worker-pool.test.js`；
   - `app/scripts/test-huolong-rules.js` 保留统一执行入口（依次跑完所有子套件并打印总通过数，兼容现有门禁脚本与 CI）。

#### 1.2 攉龙 AI 独立 `worker_threads` 线程池（彻底解决多桌并发降智）
1. **新建 `app/games/huolong/ai-worker.js`（Worker 常驻脚本）**：
   - 启动时一次性加载 `hint-ai.js`、`rules.js`、`settlement.js`、`value-net.js`（避免每次请求冷启动加载 JSON）。
   - 接收 `{ taskId, type: 'play' | 'bottom' | 'bid' | 'review', payload }`，**严格强制脱敏**：若 `payload.mySeat !== payload.bankerSeat`，强制置 `payload.bottomCards = null`。
   - 执行计算并返回 `{ taskId, ok: true, result, elapsedMs }`；捕获所有异常返回 `{ taskId, ok: false, error }` 绝不让未捕获异常冲垮主进程。
2. **新建 `app/games/huolong/ai-worker-pool.js`（线程池调度器）**：
   - 线程数：`const POOL_SIZE = Math.max(2, Math.min(Number(process.env.HUOLONG_AI_WORKERS) || (os.cpus().length - 1), 4))`（单测支持传入 `poolSize`）。
   - 队列与熔断保护：维护 `idleWorkers` 与 FIFO `taskQueue`（最大排队数 `MAX_QUEUE = 64`）；单任务硬超时 `timeoutMs = 1500ms`：超时后 `reject` 并销毁重建卡死的 Worker；Worker 意外退出（`exit` 非 0）时自动补起新 Worker；队列满时返回降级标识，由调用方在主线程执行 **1ms 纯启发式（`endgamePimc: false, midPimc: false`）** 兜底。
   - 导出 `shutdownPool()` 供 `server.js` 优雅退出与单测清理句柄（防单测进程挂起不退出！）。
3. **改造 `app/games/huolong/bot.js`**：
   - Bot 同步调 `hint-ai.js` 改为异步 `await aiWorkerPool.requestAiDecision(...)`；
   - 并发防串台铁律：发起前记录 `expectedGameId = room.gameId`、`expectedTurnSeq = room.turnSeq`、`expectedSeat = seat`；回包后逐一校验，局次或回合已变化（房间解散、玩家接管、超时已代打）→ 立即丢弃过期结果；
   - Worker 内传入 `eventLoopLagMs = 0`（不受主线程 IO 抖动影响）。

### 任务 2（开发）：攉龙复盘落库 + 关键手 AI 点评后端
1. **复用统一复盘库表（`app/games/huolong/replay-store.js` + `app/shared/db.js`）**：
   - 先核对 `app/shared/db.js` 与 `app/server.js` 现有三棋复盘表结构与 `/api/replays` 接口，复用同一张复盘表（`game_type = 'huolong'`）。
   - `replay_data`（JSON 紧凑存储，单局 < 15KB）：`{ version:1, players:[{seat,name,isBot}], bankerSeat, trumpSuit, trumpRank, bottomCards:[...], initialHands:[[...]x4], tricks:[{index, leader, plays:[{seat,cards}], winner, trickPoints, idleScoreAfter}], settlement:{idleScore, bottomPoints, bottomMult, bankerWin, levelDelta} }`。
2. **新建 `app/games/huolong/ai-review.js`（关键手 AI 点评引擎）**：
   - 分析模式：① 单步分析（`trickIndex` + `playIndex`）；② 整局关键手扫描（指定 `seat`，扫描整局全部出牌，返回分差最大 Top 5）。
   - 严密防作弊视角重建：`playedHistory = tricks.slice(0, trickIndex)`、`currentTrick = tricks[trickIndex].plays.slice(0, playIndex)`、`myHand` = 初始手牌扣前序已出牌、`idleScore` = 上一墩 `idleScoreAfter`；**仅 `seat === bankerSeat` 传 `bottomCards`，其余强制 `null`**。
   - 手数评价分差：通过 `ai-worker-pool` 取 AI 最优 `bestPlay`/`bestScore` 与玩家实际 `actualPlay` 同等口径 `actualScore`（统一等效桌面分量纲）：Δ = bestScore − actualScore；4 档：`Δ <= 3` → good（最优/好手）；`3 < Δ <= 12` → inaccuracy（可优化）；`12 < Δ <= 25` → mistake（失误）；`Δ > 25` → blunder（大漏/恶手）。
   - 确定性中文战术原因标签（按优先级命中）：
     1. 同点浪大牌：非领出跟同花色，actualPlay 含 A 或对 A 且无法严格压制本墩最大牌，bestPlay 出更小同花色牌 → `同点先出为大，浪费顶张大牌`；
     2. 漏主毙掩护跑分：上家领副牌、对家断门且尚未出牌、我方长主(>=4) 且 bestPlay 为小主毙牌而 actualPlay 垫副牌 → `对家该门断门，宜用小主毙掉让对家跑分`；
     3. 保底失误：残局 hand<=6 非最后一手，actualPlay 提前交出唯一绝对顶张主（isMasterCard）而 bestPlay 保留 → `残局提前交出唯一顶张主，影响最后一手保底`；
     4. 高风险盲目甩牌：actualPlay 多组件甩牌且 evaluateThrowRisk 判 failProb > 0.25 而 bestPlay 稳健单牌型 → `外面仍有更大牌，甩牌失败风险过高`；
     5. 白送分给敌方：无法赢墩时 actualPlay 比 bestPlay 多送 >=5 分（5/10/K）给敌方 → `本墩无法赢下，宜少送分牌`；
     6. 兜底：`推荐改出 [bestPlay牌面]，预计多赚约 ${Math.round(delta)} 等效分`。
3. **新增接口 `POST /api/huolong/analyze`（`app/server.js`）**：
   - 请求：`{ replayId, mode:'step'|'summary', seat, trickIndex?, playIndex? }`。
   - 安全限流：校验登录态 + 仅允许分析数据库内已存在的**已完结 huolong 复盘** + 复用现有分析接口频率限制。
   - 返回：step → `{ ok:true, grade, delta, bestCards, actualCards, tag, reason }`；summary → `{ ok:true, seat, totalMoves, blunders, mistakes, keyMoments:[{trickIndex, playIndex, grade, delta, actualCards, bestCards, tag, reason}] }`（按 delta 降序 Top5；总扫描走 ai-worker-pool 限流并行，单局耗时 < 800ms）。

### 任务 3（前端）：牌面 WebP 瘦身 + 前端拆分 + 三棋中文棋型提示 & 棋谱打印视图
1. **牌面资产 WebP 瘦身与按需加载**：
   - 新建 `app/scripts/convert-pokers-webp.js`：按顺序探测 `sharp` → `cwebp` → `ffmpeg` → Python `Pillow`；批量将 `app/pokers/**/*.png` 转为同名 `.webp`（质量 82，保留透明通道），输出前后体积对比；**验证所有 .webp 完整生成且非空后清理冗余原 .png**（环境缺少转换工具时允许临时 `npx`/提示安装 `sharp` 作为 devDependency，严禁静默跳过）。
   - 更新 `app/public/huolong/js/utils.js` 中所有 `/pokers/.../*.png` 为 `.webp`；牌面 `<img>` 加 `decoding="async"`，非当前手牌/弹窗图加 `loading="lazy"`；仅预加载当前启用牌背与已发手牌。
   - 脚本附带零 404 静态校验：扫描全仓代码，确认不再残留指向已删除 `/pokers/*.png` 的死链。
2. **前端巨型文件安全瘦身（纯 `<script>` 零破坏）**：
   - `huolong/js/game.js`（92KB → <= 55KB）：纯渲染函数抽离至 `huolong/js/game-render.js`，`huolong/game.html` 中**先于 game.js** 引入。
   - `site-utils.js`（163KB → 拆分独立功能块）：统计内部最大函数/模块，抽 1~2 个高内聚块成 `site-utils-ui.js` / `site-utils-extra.js`，并在所有引用 `site-utils.js` 的 HTML 中按依赖顺序成对引入（用节点脚本检查全仓 HTML `<script>` 顺序，确保零漏引）。
3. **三棋轻量中文棋型/招法提示（`app/public/js/board-hints-cn.js`）**：
   - 纯规则 + 纯引擎真实胜率差驱动（严禁 JS 编造胜率）：导出 `describeMoveHint({ gameType, boardBefore, boardAfter, move, prevEval, currEval, pv })` → `{ label, detail, severity }`：
     - 围棋：`天元/星位/小目/占角/提子(吃X子)/打吃/弃手(Pass)`；KataGo 真实 prevEval/currEval 均非 null 时叠加 `胜率差 <= -15%` → 恶手（胜率跌 X%）、`<= -7%` → 疑问手。
     - 五子棋：`成五连胜/活四/冲四/双活三/冲四活三/活三/阻塞对手冲四·活三`；叠加 Rapfi 真实 ev 剧变提示。
     - 象棋：`将军/绝杀/吃子(吃车/马/炮)/中炮/屏风马/飞相/挺兵`；叠加 Pikafish 真实评分剧变提示。
   - 在 replay.html 与三棋对局页（仅人机/观战/复盘模式，严禁人人对局泄露）的落子记录栏/提示条展示精简中文标签。
4. **三棋棋谱打印视图（`app/public/js/board-print.js` + `app/public/css/board-style.css`）**：
   - replay.html 工具栏新增「打印棋谱」按钮（围棋/五子棋/象棋）。
   - 点击后动态生成干净白底黑字打印容器（复用 Canvas 导出带全手数高清棋盘快照 + 头部元信息：棋种/黑白或红黑双方/日期/结果 + 双栏招法列表），`@media print` 隐藏网页侧栏与按钮并触发 `window.print()`，打印后清理临时容器。

### 任务 4（Wave 2：前端 + 开发）：`replay.html` 接入攉龙复盘 UI + 压测与回归单测
1. **攉龙复盘页与关键手 AI 点评 UI（`app/public/js/replay-huolong.js` + `replay.html` + `replay.js`）**：
   - `replay.js` 保持瘦身（攉龙复盘独立写 replay-huolong.js，不让 replay.js 突破 100KB）。
   - replay.html 识别 `gameType === 'huolong'` 切换攉龙 4 人桌面复盘视图：上方/四方手牌区（上帝视角 vs 单人视角切换）；中央出牌与进度条（第 X/25 墩、主花色/级牌、闲家得分 XX/120、本墩赢家与得分；上一墩/下一墩/上一手/下一手/自动播放）；右侧「AI 关键手点评」栏（「扫描本局关键手」调 `POST /api/huolong/analyze mode='summary'` 列出最多 5 个失误/转折手带评级徽章/中文标签/推荐 vs 实际，点击跳转对应墩+手；「分析当前手」调 `mode='step'`）。
   - 攉龙结算弹窗（huolong/js/game.js / game-render.js）增加「本局复盘」跳转按钮（`/replay.html?id=<replayId>`）。
2. **确定性单测与多桌并发压测**：
   - `app/scripts/tests/huolong/worker-pool.test.js`（由 test-huolong-rules.js 自动运行）新增：
     1. `test_worker_pool_multi_table_no_degrade`：并发 16 个 6 手残局请求到 ai-worker-pool，断言全部成功、**主线程事件循环最大卡顿 < 25ms**，关闭线程池后进程正常退出；
     2. `test_worker_pool_stale_and_isolation`：闲家请求传 bottomCards 在 Worker 内被强制清除；超时/错误回包不崩主线程；
     3. `test_huolong_replay_and_review_tags`：完整攉龙对局快照入库读取，调 ai-review 验证「同点浪大牌(A 跟 A)」「残局保底失误」「漏主毙跑分」命中正确中文标签且 delta > 0。
   - `app/scripts/test-board-rules.js` 新增 2 组单测：`test_board_hints_cn_no_fake_eval`（三棋中文棋型准确，prevEval/currEval 为 null 时绝不输出编造胜率）；`test_pokers_webp_zero_broken_refs`（app/public/ 牌面引用均为 .webp 且文件存在于 app/pokers/）。

### 任务 5（Wave 3：技术经理）：总验收、门禁、推送与合并回传报告
1. Code Review 重点：拆分后无导出丢失、HTML `<script>` 依赖顺序全仓无遗漏；ai-worker-pool 无内存泄漏、闲家零泄底牌、过时回包严格拦截；`POST /api/huolong/analyze` 严禁对进行中真人对局开放；三棋中文棋型提示纯引擎胜率铁律。
2. 全量门禁：`npm run lint`（0 warnings/0 errors）；`node app/scripts/test-huolong-rules.js`；`node app/scripts/test-board-rules.js`；`node app/scripts/test-db-unit.js` & `node app/scripts/test-security-unit.js`；`node app/scripts/check-quality-gates.js`；建议 `npm run verify`、`npm run test:mobile`。
3. 推送与最终合并汇报：验收通过后直接提交并 `push anti`，合并推送 `main`。**【必须执行】最终回复末尾把「Stage 92 回传报告」与下方「Stage 93 回传报告」合并输出**：

```text
=== Stage 92 + Stage 93 联合回传报告（直接复制给规划模型）===
【一、Stage 92 报告】
（原样保留完整的 Stage 92 回传报告：Commit/门禁、Bug审计、5组消融矩阵表、锁定 DEFAULT_AI_FLAGS、双种子 400 副 800 局最终验证数据）

【二、Stage 93 报告】
1. Commit & 门禁：commit=<hash> | lint=0w/0e | huolongTest=<通过/总数> | boardTest=<通过/总数> | dbSecTest=<PASS/FAIL> | qualityGates=<PASS/FAIL>
2. 巨型单体瘦身前后体积对比（KB）：
   - hint-ai.js: 165KB -> <>KB（拆出 <> 个子模块）
   - huolong/index.js: 109KB -> <>KB
   - test-huolong-rules.js: 162KB -> <>KB（拆出 <> 个测试文件）
   - huolong/js/game.js: 92KB -> <>KB
   - site-utils.js: 163KB -> <>KB
   - replay.js: 99KB -> <>KB（攉龙复盘独立至 replay-huolong.js <>KB）
3. 攉龙 AI 独立线程池并发压测（16 桌残局并发）：
   - poolSize=<> | 成功率=<16/16> | 主线程最大事件循环卡顿=<>ms | 平均单请求耗时=<>ms | 降智降级次数=<>
4. 攉龙复盘 & AI 点评验收：
   - 落库与复盘页回放=<PASS/FAIL> | /api/huolong/analyze 整局扫描耗时=<>ms | 关键手中文标签单测=<PASS/FAIL>
5. WebP 资源瘦身 & 三棋补全验收：
   - app/pokers/ 总体积: <>MB -> <>MB（压缩率 <>%，零 404 检查=<PASS/FAIL>）
   - 三棋中文棋型提示（零假胜率）=<PASS/FAIL> | 棋谱打印视图=<PASS/FAIL>
=== 报告结束 ===
```

---

## 三、涉及文件清单
见 Wave 表（任务 1：hint-ai.js、ai/*、ai-worker*.js、bot.js、index.js、turn-flow.js、test-huolong-rules.js、tests/huolong/*；任务 2：replay-store.js、ai-review.js、shared/db.js、server.js；任务 3：convert-pokers-webp.js、app/pokers/**、huolong/js/{utils,game,game-render}.js、huolong/game.html、site-utils*.js、board-hints-cn.js、board-print.js、board-style.css、三棋 game.html/js；任务 4：replay.html、replay.js、replay-huolong.js、tests/*、test-board-rules.js）。

## 四、验收标准（精简聚焦）
1. 拆分只搬家不改逻辑：薄门面导出签名 100% 向后兼容；前端 HTML 引入顺序全仓无遗漏（无 ReferenceError）。
2. 线程池：16 桌并发全成功、主线程最大卡顿 < 25ms、无降智降级、过期回包丢弃、闲家零泄底牌、超时/崩溃自动恢复、shutdownPool 清理句柄。
3. 攉龙复盘：落库 + 复盘页回放 + `/api/huolong/analyze` 仅已完结复盘可调用、整局扫描 < 800ms、关键手中文标签单测通过。
4. WebP 瘦身完成且零 404；三棋中文棋型提示零假胜率；棋谱打印视图可用。
5. 门禁全绿；验收通过后直接 push anti + 合并推送 main；输出合并回传报告。
