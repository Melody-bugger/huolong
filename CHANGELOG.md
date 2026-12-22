# 项目优化更新记录 (CHANGELOG)

每次优化后均通过自动化回归测试（`npm run verify`）验证现有功能未发生变化。

> **历史归档**：阶段 1~69 的完整变更记录已移至 [`docs/archive/CHANGELOG-stage1-69.md`](docs/archive/CHANGELOG-stage1-69.md)；本文件仅保留**阶段 70 至今**。

---

## [阶段 70] 约战功能修复：多来源 Token 回退 + 跨账号防护 + Toast 重绘修复
- **问题**：被约战人点击接受显示「未登录」——`extractTokenFromReq` 检测到失效 `Authorization: Bearer` 后不再检查 Cookie，导致合法 Cookie 会话被忽略。
- **修复 1（`app/shared/index.js`）**：`extractTokenFromReq` 重构为 `extractTokensFromReq`，按优先级返回去重候选列表 `[Bearer, URL token, Cookie]`；`getSession` 依次校验每个候选（保留封禁/TTL 检查），返回第一个有效会话，全部无效才返回 `null`。
- **修复 2（`app/public/js/site-utils.js`）**：`getSiteToken` 从 `localStorage` 恢复 token 前解析 `sessionStorage` 与 `localStorage` 用户 JSON 并核对 `username` 一致性（**审查修复**：避免直接比对完整 JSON 字符串导致同账号积分/头像变化时误判跨账号），不一致时拒绝恢复；`respondBattleInvite` 遇 `401` 时给出「登录状态已失效，请重新登录」明确提示。
- **修复 3（`app/public/js/site-utils.js`）**：`showInviteToast` 改为初始化时一次性渲染 HTML 与绑定按钮事件，`setInterval` 每秒仅更新倒计时 `<span>` 的 `textContent`（不再 `innerHTML` 重绘导致按钮丢失点击）。
- **修复 4（`app/server.js`）**：`POST /api/friends/invite/respond` 返回 `401` 时补脱敏诊断日志（仅记录 `hasAuthHeader`/`hasCookie`/`origin`，严禁打印 token 明文）。
- **修复 5（`app/scripts/verify-all.js`）**：新增约战全流程回归用例（**审查修复**：将原错误路径 `/api/friends/invite/send` 与 `if` 静默跳过改为真实 `POST /api/friends/invite` + 目标 WS 在线 + 强断言，完整覆盖失效 Bearer 回退 Cookie 接受与正常拒绝）。
- **改动文件**：`app/shared/index.js`（Token 多来源回退）、`app/public/js/site-utils.js`（跨账号防护 + Toast 修复 + 401 提示）、`app/server.js`（脱敏诊断日志）、`app/scripts/verify-all.js`（+6 项约战全流程回归）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **87/87 通过**、`npm run test:ai-bench` **全链条通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **233/233 全部通过**（含新增约战全流程与 Cookie 回退强断言）、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 71] 攉龙 AI R3：轻量价值网络（Value Net）与训练脚本、v6 融合消融框架
- **背景**：针对 `runPimcRollout` 中盘 3 墩截断叶节点估值过于粗糙的核心瓶颈，引入零依赖纯 JS 轻量价值网络（MLP `16→32→16→1`）做中盘叶节点评估融合，为后续 R3 价值网络与 PIMC 叶节点升级奠定基础设施。
- **Task 0 修复**：`getAlgoFlags` 对 `v5-custom` 漏开 `useC` 的问题已修复，确保 `v5-custom` 与 `v5` 在 hand=4 残局输出一致。
- **Task 1 价值网络**：新增 `app/games/huolong/value-net.js`（230 行），包含：
  - **16 维零透视特征提取**（`extractStateFeatures`）：`isBankerTeam`、`handRatio`、`trumpRatio`、`topTrumpRatio`、`bigJokerNorm`、`smallJokerNorm`、`masterControlNorm`、`pairCountNorm`、`voidSuitRatio`、`idleScoreNorm`、`needFor120Norm`、`outsideScoreNorm`、`canReach120`、`bottomBigJokersNorm`、`knownVoidOppNorm`、`isNextLeaderMyTeam`；严禁读取他人隐藏手牌或未公开底牌。
  - **可配置 MLP 前向推理**（`predictValue`）：支持任意层数与 ReLU 激活（最终层 Linear），推理性能 < 0.05ms/次。
  - **模型加载与安全降级**（`loadValueModel`）：模型文件缺失时返回 `null`，`v6` 下 `computeVipHint` 不抛异常。
- **Task 2 采集脚本升级**：`collect-huolong-data.js` 复用 `value-net.js` 同源特征提取，默认 `start=20000` 严格隔离 Dev/Holdout 种子。
- **Task 3 训练脚本**：新增 `app/scripts/train-huolong-value.js`（456 行），纯 JS 实现 SGD 优化器 + Huber Loss + 按 `seed` 切分验证集早停，产出 `<15KB` 的 `value-model.json`（当前 186 字节）；`package.json` 新增 `npm run ai:train`。
- **Task 4-5 v6 融合框架**：`hint-ai.js` 新增 `v6-*` 多档融合消融入口，按 Dev 64 副 / Holdout 64 副 / 机器人 8ms / VIP 18ms 四重门禁决定是否晋级默认版本。
- **Task 6 单测与回归**：`test-huolong-rules.js` 新增 4 项 R3 单测（16 维特征提取范围校验、前向推理性能与输出范围、模型缺失安全降级、`v5-custom useC` 回归）。
- **附带**：`run.bat` 优化（`save-plan.bat` 辅助脚本）、`orca-stream.js`（Orca 流水线辅助，344 行）。
- **改动文件**：`app/games/huolong/value-net.js`（新增）、`app/games/huolong/value-model.json`（新增，186B）、`app/games/huolong/hint-ai.js`（v6 融合入口 + v5-custom useC 修复）、`app/scripts/train-huolong-value.js`（新增）、`app/scripts/collect-huolong-data.js`（同源特征 + 种子隔离）、`app/scripts/orca-stream.js`（新增）、`app/scripts/benchmark-huolong-ai.js`（小修）、`app/scripts/test-huolong-rules.js`（+4 项 R3 单测）、`package.json`（+`ai:train`）、`run.bat`（优化）、`AGENTS.md`（小修）、`docs/plan.md`（R3 方案）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **91/91 通过**（攉龙 60 + 棋类 14 + SQLite 10 + 安全 7，含 4 项 R3 新增）、`npm run test:mobile` **32/32 通过**、`npm run verify` **233/233 全部通过**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 72] 攉龙 AI R3 收尾修复：backward P0 修复 + Adam 恢复 + 训练收敛 + 四重门禁
- **背景**：阶段 71 训练脚本存在 P0 致命 Bug——`backward()` 中 `delta_out` 标量/数组混用且未按 `[r]` 索引（`localGrad = delta_out`），导致隐藏层梯度变成 `NaN` 并在首 batch 被静默清零；训练更新用手写 SGD 替代了 `applyAdam`；`heInit` 对 ReLU/Linear 层初始化公式写反；特征标准化用全集导致验证集泄漏；15% 保存守卫错用 train MAE；`value-net.js` 推理未做特征标准化、缓存按全局单例锁定。
- **Task A 训练脚本修复**（`app/scripts/train-huolong-value.js`）：
  1. **P0 `backward()` 重写**：改用 `deltaVec` 数组 + 复用 `g.db[r]` 反传，消除重复计算；导出 `backward` 供数值梯度单测。
  2. **P1 恢复 `applyAdam`**：删除手写 SGD 循环，改为真实调用 `applyAdam`；非有限梯度/权重直接抛错退出（禁止静默清零）。
  3. **P1 `heInit()` 修正**：隐藏层（ReLU）用 `sqrt(2/cols)` He 初始化，输出层（Linear）用 `sqrt(1/cols)` Xavier 初始化。
  4. 标准化统一用 `featMeansRounded`/`featStdsRounded`（保留 4 位小数），仅从 `train` 计算；训练端不硬截断 `rawOutput`，仅在评估/推理映射到 `[-110, 110]` 时 clamp 到 `[-1, 1]`。
  5. **P1 保存守卫修正**：用 `valBaselineMAE`（以训练集均值预测验证集）与 `finalValMetrics.mae` 计算**验证集**改善率并执行 ≥15% 守卫。
  6. 超参：`lrStart=1e-3→lrEnd=1e-4`、`Huber δ=0.5`、`weightDecay=1e-4`、`maxEpochs=40`、`patience=6`。
- **Task B 推理模块修复**（`app/games/huolong/value-net.js`）：
  1. `predictValue` 增加 `Number.isFinite(raw)` 兜底防 NaN 透传；直接复用 `normalizeFeatures()` 消除重复逻辑。
  2. `loadValueModel`：`readFileSync` 前加 `fs.statSync` 校验 `isFile() && size <= 1MB`；`featMeans`/`featStds` 必须成对存在；每层 `rows > 0 && cols > 0` 正整数且相邻层维度衔接校验；缓存改为按 `path.resolve` 的有上限 Map（上限 8）。
- **Task C 训练结果**：
  - 45,116 条样本（seed ≥ 20000）→ 训练集 38,356 / 验证集 6,760。
  - **训练收敛**：最优 epoch 11，Train MAE=0.1035（×110=11.39）r=0.7018，Val MAE=0.0915（×110=10.06）RMSE=0.1207 **r=0.7645**。
  - Val 基线 MAE=0.1814，**改善 49.6%**（远超 15% 守卫阈值）。
  - 模型文件 7.9KB（< 15KB ✓），已保存至 `app/games/huolong/value-model.json`（真实 3 层 MLP ~1089 参数 + featMeans/featStds）。
- **Task D 四重门禁消融**：
  | 门禁 | v6-a25 vs v5 | v6-a45 vs v5 | v6-a65 vs v5 | v6-pure vs v5 |
  |------|-------------|-------------|-------------|--------------|
  | Dev 64 副 | **+1.50** (7/54/3) | **+1.69** (9/52/3) | **+2.59** (13/46/5) | **+3.31** (11/49/4) |
  | Holdout 64 副 | -0.16 (5/53/6) | +0.13 (5/52/7) | -0.63 (5/51/8) | +0.44 (10/45/9) |
  | Bot 8ms/10 Dev 32 | +0.25 (2/26/4) | -0.94 (2/26/4) | +1.75 (3/25/4) | +4.75 (6/23/3) |
  | Bot 8ms/10 Holdout 32 | -4.19 (2/25/5) | -4.50 (2/24/6) | -1.50 (4/23/5) | -1.19 (5/20/7) |
  | VIP 18ms/18 Dev 32 | **+0.56** (2/27/3) | -0.31 (3/26/3) | **+1.75** (4/25/3) | -5.44 (0/23/9) |
  | VIP 18ms/18 Holdout 32 | **+0.88** (3/26/3) | **+0.88** (4/24/4) | -1.50 (5/21/6) | **+3.31** (9/19/4) |
  - **结论**：Dev 集全部正收益，但 Holdout 集（尤其 Bot 档）多档为负——价值网络在 Holdout 上**过拟合**，PIMC 融合引入噪声反而降低决策质量。
  - **默认版本决策**：四重门禁未全部 `avgDiff > 0`，**保持 `v5` 为默认版本**。
- **Task E 单测补强**（`app/scripts/test-huolong-rules.js`）：新增 7 项 R3 收尾单测：
  1. `createModel` 3 层结构 + He/Xavier 初始化验证。
  2. **`backward` 数值梯度验证**：3 层 MLP 各层 w[0] 相对误差 < 1e-4。
  3. 短训 5 步 loss 下降 + 权重非全零断言。
  4. `predictValue` 用**内存构造 3 层模型**推理（0 跳过红线）：输出有限 + [-110, 110] + 1000 次性能 < 0.05ms。
  5. `predictValue` 带 `featMeans`/`featStds` 与训练脚本 `forward` 对齐（误差 < 1e-3）。
  6. **真实临时损坏 JSON 文件**降级 + 不存在路径不污染默认缓存。
  7. v6 下 `computeVipHint` 模型缺失安全降级。
  - 消除 `[SKIP]`：原推理性能单测改为内存模型，不再依赖文件存在。
- **改动文件**：`app/scripts/train-huolong-value.js`（backward P0 重写 + Adam 恢复 + heInit 修正 + 守卫修正）、`app/games/huolong/value-net.js`（NaN 兜底 + statSync + 维度衔接校验 + Map 缓存）、`app/games/huolong/value-model.json`（真实 3 层 8,048B）、`app/scripts/test-huolong-rules.js`（+7 项单测，消除 SKIP）、`README.md`（补齐 R3 离线训练与推理工具链说明）、`AGENTS.md`（更新 Orca 8-Bot 分工表、Git 管控铁律与删除 `run.bat` 引用）、删除 `run.bat`。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **96/96 通过**（攉龙 66 + 五子棋 3 + 象棋 6 + 围棋 4 + SQLite 10 + 安全 7，0 失败 0 跳过）、`npm run test:ai-bench` **全链条通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **233/233 全部通过**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 73] 四大厅 P0 分组折叠重构 + 美术视觉升级（`DESIGN.md`）+ 团队规范与 Skill 全量入仓
- **大厅重构 P0（`项目前端`）**：
  - 将 `huolong`/`gomoku`/`xiangqi`/`go` 四个大厅 header 重构为三段式（个人信息 / 核心操作 / `⋯ 更多` 折叠面板），预留显式分组锚点 `#lobbySlotSocial`（好友/精彩对局）与 `#lobbySlotPersonal`（成就/头像）；
  - `site-utils.js` 优先向显式锚点注入，并增加折叠态 `MutationObserver` 红点聚合（签到/好友任一有红点即在 `#lobbyMoreTrigger` 显示 `.has-aggregated-dot`）；
  - 375px 手机竖屏紧凑排版与底部滑出弹层（`100dvh` 适配、零水平溢出、支持遮罩/`Esc` 关闭）。
- **视觉升级与 `DESIGN.md`（`美术`）**：
  - 根目录新增 `DESIGN.md`（参考 `google-labs-code/design.md`：YAML front-matter tokens + 组件准则/Do & Don't，写明禁止 `url(var(...))` 与三套浅色主题独立遮罩/角标对比度红线）；
  - `style.css` / `board-common.css` / `login.html`（仅改 `<style>`）：新增 `blur(14px) saturate(1.25)` 半透明磨砂框体（含 `@supports not` 降级）、4 套主题独立 CSS 变量与 SVG 雕花角标（单角 ≈0.38KB，`pointer-events: none`）、双层细线徽章样式、房间卡片织纹绒布质感及 8 枚 `.hl-ico` mask 图标基类（零大图、零外链、零版权素材）。
- **P0 回归拦截与测试加固（`美术` 发现 → `项目前端` 修复 → `项目测试` 加固）**：
  - 修复重构中 `app/public/go/index.html` 与 `app/public/xiangqi/index.html` 误删 `<main>` 与 `#roomsGrid` 容器的 P0 回归；
  - `app/scripts/test-mobile-ui.js` 新增 **40 项 `#roomsGrid` 硬断言**（确认四厅 `#roomsGrid` 唯一存在且实际渲染房间卡片 `> 0`，杜绝空真通过）。
- **团队规范与文档清理**：
  - `docs/team-skills/` 全量入仓 10 套岗位 `SKILL.md`（换机 `git pull` 免重复）；
  - `AGENTS.md` 固化：技术经理全量文件审查铁律、网络安全负责外挂检测与数据库防护、开发低收益/卡壳主动升级规则、双项目经理共享下属约定、Git 管控铁律与 `.md` 文档分发映射；
  - 删除已完结临时方案文件 `docs/plan.md`；同步更新 `README.md`。
- **改动文件**：`DESIGN.md`（新增）、`docs/team-skills/*/SKILL.md`（新增 10 份）、`AGENTS.md`、`README.md`、`CHANGELOG.md`、`app/public/css/style.css`、`app/public/css/board-common.css`、`app/public/login.html`、`app/public/{huolong,gomoku,xiangqi,go}/index.html`、`app/public/js/site-utils.js`、`app/scripts/test-mobile-ui.js`、删除 `docs/plan.md`。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **96/96 通过**、`npm run test:mobile` **72/72 通过**（含新增 40 项 `#roomsGrid` 硬断言，四厅各渲染 10 张卡片）、`npm run verify` **233/233 全部通过**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 74] 四大厅桌面端顶栏居中磨砂胶囊工具栏优化
- **背景**：负责人反馈桌面宽屏下昵称积分与 `⋯ 更多` 被顶到屏幕最左/最右边缘。根因为 `.lobby-header-row` 使用 `justify-content: space-between` 且无宽限，`.lobby-actions` 使用 `flex: 1 1 auto`。
- **改动**：
  - `app/public/css/style.css` & `app/public/css/board-common.css`：将 `.lobby-header-row` 改为 `width: fit-content` 居中磨砂玻璃胶囊工具栏（含 `@supports not` 降级、4 套主题独立 `--glass-shadow-soft`、`::before` 细竖分隔线，保留 `::after` 给 `.has-aggregated-dot` 红点）；`.lobby-actions` 改为 `flex: 0 1 auto`；`.lobby-personal` 紧凑胶囊化；`<=480px` 手机端自动撤销外层胶囊与分隔线保持 `375px` 零溢出。
  - `DESIGN.md`：同步 §5 布局原则（禁用 `space-between` / `flex: 1 1 auto`）与四主题 `glass-shadow-soft` token。
- **改动文件**：`app/public/css/style.css`、`app/public/css/board-common.css`、`DESIGN.md`、`CHANGELOG.md`。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:mobile` **72/72 通过**；真实 Chrome 实测攉龙大厅 `1440×900` 左右间隙 `338px / 338px`（偏移 `+1px`）、`1280×800` `255px / 255px`（偏移 `0px`），棋类三厅对称居中，4 套主题与 `375×812` 全通过。

---

## [阶段 75] 攉龙 AI V5-B 保底与保分动态权衡优化
- **背景**：owner 指出当前 V5 AI 在「保分 vs 保底」博弈上缺乏动态权衡能力——死贪分或无望死保底均不可取，需根据局势（闲家是否快破 120、保底概率、底牌大王价值）灵活切换优先级。
- **技术经理方案**：`docs/plan.md` 精确定位 4 处结构性短板（硬阶跃二元切换、保底概率零建模、底牌大王价值未传导中盘、PIMC 截断权重固定），设计零透视 `computeBottomVsScoreTradeoff` 量化建模。
- **改动文件**：
  - `app/games/huolong/hint-ai.js`：新增 `computeBottomVsScoreTradeoff()` 纯函数（`idleReach120Prob` / `keepBottomProb` / `bottomValueFactor` 三维量化）；`DEFAULT_V5_WEIGHTS` 新增 14 个 V5-B 参数；`resolveAlgoVersion` 新增 `v5-b1/b2/b3/b` 消融版本；`getAlgoFlags` 新增 `useBottomVsScore` / `useTrumpProtect` / `usePimcDynamic` 开关；`evaluateCandidateAnalytically` 接入动态 `scoreStakes` 与 `bottomProtectWeight`；`runPimcRollout` 接入 `usePimcDynamic` 缩放 `remainMasterBonus`；跟牌压过分支新增 `useTrumpProtect` 保护唯一绝顶保底主。
  - `app/scripts/test-huolong-rules.js`：新增 4 项 V5-B 专项单测（保不住分转保底 / 保底渺茫转保分 / 高价值底牌护主 / v5 向后兼容零透视）。
- **消融隔离**：`v5` 默认行为零侵入，`v5-b1/b2/b3/b` 独立分支，须经四重门禁全正后才晋级默认。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **100/100 通过**（含 4 项 V5-B 新增）、`npm run test:mobile` **72/72 通过**、`npm run verify` **233/233 通过**。
- **注意**：大规模四重门禁消融测试（Dev 128 / Holdout 128 / 线上机器人 8ms×10 / VIP 18ms×18）待下轮执行，默认版本维持 `v5`，`v5-b1/b2/b3/b` 仅作消融框架入库。

---

## [阶段 76] 攉龙 AI V5-B 缺陷修复与得分/保底四象限期望收益权衡
- **背景**：阶段 75 搭好 V5-B 框架后，技术经理深入代码审查发现 4 处确定性缺陷，直接影响「得分 vs 保底」权衡准确性。
- **修复的 4 处缺陷**（均经技术经理两轮全量文件终验实证）：
  1. **缺陷1 `cardSpendCost` 插值外推失真**（P0）：`hint-ai.js:1411` 插值参数 `t` 未钳位致大王成本外推至 60（超 `highCost=42` 上限），改为 `t = clamp(0, 1, (bpw - min) / (max - min))`。
  2. **缺陷2 情形 B 逻辑错位**（P0）：闲家已过 120 + 保底无望时仍贪分（`stakes=1.65`）。升级为**四象限模型**（`hint-ai.js:502-547`）：新增 `blowoutPossible` 判别 + `scoreTension`/`bottomTension` 连续平滑；象限2（已定局）`dynamicScoreStakes` 降至 `0.40~0.65`，修正 `keepBottomProb` 末期失真（`unknownMainCount===0 → ≥0.90`）。
  3. **缺陷3 `runPimcRollout` 忽略 weights**（P1）：`hint-ai.js:2156` 硬传 `DEFAULT_V5_WEIGHTS`，改为透传 `options.weights`。
  4. **缺陷4 交叉止损死代码 + 空 if 块**（P1）：原 `needKouDiProtect && !scoreLineDecided` 恒为假（永不可达）；改为象限3 触发（`bottomHopeless && !scoreLineDecided && isEndgame && effIsMain`），`+6` 仅作用于出主牌候选真正改变排序；删除空 if 死块与恒真冗余守卫。
- **改动文件**：`app/games/huolong/hint-ai.js`（+78/-16）、`app/scripts/test-huolong-rules.js`（+42，新增 2 条交叉止损回归单测）、`docs/plan.md`（阶段76方案同步）、`CHANGELOG.md`。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **103/103 通过**（攉龙 72〔含 2 条新增交叉止损〕+ 棋类 14 + DB 10 + 安全 7）、`npm run test:mobile` **72/72 通过**、`npm run verify` **233/233 通过**；v5 默认零漂移（向后兼容单测 PASS）。
- **晋级状态**：本轮**未切默认版本**，`v5-b*` 仍为消融框架。Task5 大规模四重门禁（Dev128/Holdout128/机器人 8ms×10/VIP 18ms×18）与 `test:ai-bench` 须在 v5→v5-b 切默认前补跑并贴完整数据，任一 `avgDiff <= 0` 严禁晋级。

---

## [阶段 76.1] V5-B 消融门禁实测与 benchmark 象限诊断层（含已知缺陷，待复核）
- **背景**：为判定 V5-B 是否值得晋级，先给 `benchmark-huolong-ai.js` 增加统计与象限诊断能力，再跑 Dev/Holdout 消融。
- **新增统计能力**（已核验算法正确）：配对差值 `std`/`SE=std/√N`/`t-stat`、符号检验正态近似 p 值、胜率、庄家保底率、闲家抠底率、破 120 率、逐决策象限可达性频次表（含 blowout 阵营×墩数段骨架）、非平局副多标签归因、末盘最后 5 墩象限分桶、稳健统计（中位数/截尾均值/单副最大贡献）。新指标仅在 `BENCH_STATS=1` 或自定义 `BENCH_PAIRS` 模式追加打印，`npm run test:ai-bench` 默认输出格式与断言链**保持向后兼容**。
- **`hint-ai.js` 侧改动**：`computeBottomVsScoreTradeoff` 返回值与 `computeVipHint().analysis` 新增**只读**诊断字段 `quadrantLabel`，受 `useBottomVsScore` 三元门控，不参与任何出牌决策，v5 默认路径零额外开销、零行为变化。
- **消融实测数据**（攉龙大王复跑核验，与开发所报逐项吻合；8 世界/500ms，×2 局交换庄闲，各 128 副）：

  | 变体 | Dev 128 avgDiff | Holdout 128 avgDiff |
  | --- | --- | --- |
  | v5-b1 | -1.56 | +1.00 |
  | v5-b2 | -1.84 | +1.77 |
  | v5-b3 | -2.16 | +2.39 |
  | v5-b | -2.16 | +2.39 |

  - v5-b 总体：Dev `SE=1.673 t=-1.29 符号检验p=0.423 胜率55.4% 中位数0.00 截尾均值-2.23 单副最大贡献48.00`；Holdout `SE=1.662 t=1.44 符号检验p=0.001 胜率70.5% 中位数0.00 截尾均值2.47`。
  - 平局占比极高（Dev 72/128、Holdout 67/128），说明四象限仅在约四成副里真正改变结果。
- **晋级结论**：**未达红线，默认版本保持 `v5`，不晋级**。Dev 集全负即已不满足「四重门禁全 `avgDiff>0`」。合并两集看效应均≈0（b1≈-0.28 / b2≈-0.04 / b3与b≈+0.10），且 |t| 全 < 2，判定为**真实效应≈0 的随机噪声**，非过拟合。
- **⚠️ 已知缺陷与未完成项（刻意保留入库供复核，勿当定稿）**：
  1. **`blowout`（象限 4）benchmark 实战零覆盖——非死代码（并更正本人一次错误的源码推导）**：Dev/Holdout 各 128 副触发次数均为 0，阵营×墩数段表整块空。攉龙大王最初推导「闲家侧数学上几乎不可达、应按死代码删除」，**该推导经技术经理逐行复核后判定有误，本人已独立读码确认**：`buildPublicMemory`（`hint-ai.js:189-248`）的 `seenIds` 只收录**自己手牌、`playedHistory`、当前墩 `roundPlays`、可见底牌**四类，**对家与两名对手的手牌并未被排除**，其分数仍计入 `remainingOutsideScore`；且 `rules.js:97-108` 为**三副牌**、`getCardScore`（第 91-95 行）只认 5/10/K，全场总分恰为 **300**，故第 504 行的 300 并非错误常数。代入恒等式（已结算分 `playedScore = idleScore + bankerScore`）：

     `idleScore + remainingOutsideScore + tableScore ≡ 300 − 自己手分 − 庄家队已得分 − 可见底牌分`

     **`idleScore` 完全抵消**。故闲家侧条件等价于「**庄家队整局一分未得，且己方手牌已无分牌**」——它是一个**零封（blowout）终局检测器**，与设计语义一致，属**结构可达、实战极罕见**（受破 120 率约 82% 压制，且天然只在手牌耗尽的终局成立，故原拟「加 `tricksLeft` 闸门」确无必要，但理由与此前所述不同）。**处置：分支不删**——删除会在真零封终局丢失第 521-525 行 `dynamicScoreStakes=1.55` 与 `bottomProtectWeight` 的设计语义。后续要求：benchmark 把「0 次触发」拆为**结构不可达**与**实战零覆盖**两种语义并打印判定依据（本项属后者）；并以**合成局**强制构造 `bankerScore = 0` 且己方手牌无分的残局，断言 `quadrantLabel === 'blowout'` 且 `dynamicScoreStakes === 1.55` 真能执行，作为分支可达性回归；庄家侧 `idleScore === 0 && tricksLeft <= 12`（第 504-505 行）同理一并合成局验证、不删。若要提高实战覆盖度，属**改可达条件 = 改数值/设计**，须先由项目业务/数值案定版，开发不得私改阈值，定版后同步 `docs/plan.md`、W 权重表说明与本 CHANGELOG，并附合成局断言证明新口径真能触发。
  2. **q1/q2 归因桶零区分力 → 已定稿改用决策级「首个分歧点」归因**：频次表显示 q1、q2 各覆盖 128/128 副，「含象限 X 的非平局副」对两者是同一集合，输出数字必然相同（实测均为 `avgDiff=-4.93 / 56副 / SE=3.811 / t=-1.29 / 31-25` 两侧完全一致，即为证据），无法归因；能对比的仅 `specialGiveUp`（非平局 7 副）与 `q3`（非平局 **1** 副、`SE=0.000`、`avgDiff=+38.00`），属单局噪声，**本轮任何方向判断均不得引用 q3**。上一轮的众数口径吞掉罕见象限、这一轮的重叠口径无法对比，两条路均已实证走不通，故定稿为决策级归因：同一副用**同一 seed** 让 v5-b 与 v5 lockstep 并行推进，仅两者**出牌不同**的那一手记为分歧点，同谱决策记 0 贡献；**主口径 = 首个分歧点归因**（该副 diff 归给首个分歧点当时命中的象限，每副只进一个桶，桶间互斥）；副口径 = 分歧点计数分布，**仅用于看暴露度，禁止据此算效应**。**必须内置 assert 自检（不许只打印）：无分歧副的 diff 恒为 0，否则说明 harness 存在非确定性（seed/浮点/遍历序），当轮数据整批作废。** 报告字段：每桶 n / 非平局副数 / 中位数 / 双侧截尾均值 / SE / t / p / 符号检验；**任一桶非平局副 < 30 一律标注「样本不足，不可归因」并直接扩到 512（必要时 1024），禁止拿 128 副的小桶下结论。**
  3. **`bigJokerAvgDiff` 恒 null**：非发牌 bug——`getAutoBuryCards` 排序把主牌（含大王）排到最后，智能扣底永不埋大王，`bottomBigJokers` 结构性恒 0。**后果是 `bottomValueFactor1/2/3`（1.65/2.20/2.60）与大王抠底翻倍（×2/×3/×4）分支在 benchmark 里零覆盖**，本轮原计划补的「合成强制大王底牌局」**未实现**。
  4. **被 avgDiff 掩盖的正面信号 + 四重门禁统计口径定稿**：Dev 非平局 q1 桶中位数 **+10.00** 而 avgDiff **−4.93**、单副最大贡献 48.00，且两集胜率同向偏正（55.4% / 70.5%，Holdout 符号检验 p=0.001 显著）——现象更像「赢的次数多且普遍小赢，但偶发大输」，而非四象限整体有害。按既有铁律判读：**两集均值符号相反 = 尾部噪声主导、真实效应≈0**；而**中位数与胜率两集同向为正**才是可用信号。故定性为「整体效应接近零到小幅正、风险集中在尾部大输局」，既不足以判死权衡逻辑，也**不足以晋级**。据此把门禁统计口径升级为：主指标 = **中位数 diff + 胜率（符号检验 p）且两集必须同向**；尾部指标 = 双侧 5% 截尾均值、P5/P95、单副最大正/负贡献、**大输局率**（`diff ≤ −40` 的副数占比，阈值先按实测分布定并写死进 `docs/plan.md`）；**avgDiff 降为参考量，不得单独作为晋级依据**。晋级条件改为三条同时成立：**中位数 ≥ 0、胜率显著为正（p<0.05 且两集同向）、大输局率不高于基线**；任一不满足即维持 `v5` 默认。「保留权衡逻辑 + 专门抑制尾部大输局」方向已认可，但**须先拿到决策级归因证据**（大输局的首个分歧点落在哪个象限、当时 `idleReach120Prob` / `keepBottomProb` / `bottomValueFactor` 取值）才允许动权重，否则即照噪声调参。
     **⚠️ 本条「判据升级」表述已于 2026-12-20 经技术经理第三次终审认定错误并撤回（见阶段 76.2）**：期望分均值才是唯一晋级判据，中位数、胜率与尾部指标只能作诊断与否决项。本节保留原文是为如实记录当时的判断过程，**不得据此口径放行晋级**。
  5. **未跑项**：线上机器人 `8ms/10` 与 VIP `18ms/18` 双档门禁、512 副扩样均未执行。
- **验证结果**：`node --check` 通过、`npm run lint` **0 报错**、`npm run test:rules` **103/103**（攉龙 72 + 棋类 14 + DB 10 + 安全 7）、`npm run test:mobile` **72/72**、`npm run verify` **233/233**、`npm run test:ai-bench` 退出码 0（向后兼容）。
- **流程说明**：本改动原计划先经技术经理终审统计口径再提交；owner 决定先行提交、另交更强模型复核，故连同上述缺陷一并入库作为**可审阅基线**，不代表诊断层已定稿或 V5-B 已验收。

---

## [阶段 76.2] 晋级判据口径更正（唯一终裁）、问题登记文件入库、在册安全事件登记
- **背景**：owner 2026-12-20 先下令「所有问题汇总到一个文档、马上停止工作」，同日两次重申全停；随后指令「你们两个都做完手头工作之后，提交一下代码」。**本轮只收口文档，未触碰任何代码。**
- **更正 1｜晋级判据**：阶段 76.1 第 4 项写进的「主指标改为中位数 + 胜率、`avgDiff` 降为参考量」，经技术经理第三次终审**认定错误并主动撤回**（同一 requestId 此前已出过两份相反终审，属第 4 次改判据）。现定稿为：**唯一晋级判据 = 期望分均值 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**；中位数、胜率/符号检验、尾部三件套（截尾均值、P5/P95、单副最大贡献、大输局率）**仅作诊断与否决项**。此举同时让 `docs/plan.md` 与既有规范源（`docs/team-skills/huolong-tech-review/SKILL.md`、`docs/team-skills/huolong-dev-ai/SKILL.md`、`docs/skills/poker-ai.md`、`README.md`）的 `avgDiff > 0` 红线重新一致。
- **更正 2｜接力棒文档**：`docs/plan.md` 整篇改写为阶段 77 版本，含象限 4 的恒等式推导与「结构可达、实战零覆盖、**分支不删**」定案、决策级「首个分歧点」归因口径、合成局可达性回归、执行顺序与验收清单。
- **新增｜唯一问题登记文件**：`docs/questions.md` 入库（owner 指令：文件名固定 `questions.md`、统一放 `docs/`）。含 §0.5/§0.5.1 安全取证、§1 两处相反终审、§5 返工统计 R-1~R-7、§5.1 门禁样本量双源漂移、§6 与 §9.3 的 Q1–Q20 待决清单、§10/§11 停工与复工记录。
- **⚠️ 在册安全事件（仅登记，未处置，待 owner 授权）**：远端 `Melody-bugger/huolong` 实测 `visibility: PUBLIC`；`data/huolong.db` 出现在 **4 个已推送提交**中且与工作区文件同哈希（`35b2c7d5…`），库内 **10 个真实注册账号**（含 `role=superadmin` 的 `gml`）的 `email` 与 `password_hash` 公开可下载，其中 **4 条为无盐 SHA-256**、2 条同哈希且命中公开弱口令字典（兼容路径 `app/shared/index.js:235` / `:291`，属现役弱点而非历史脏数据）；`sessions` 表含 **7 个明文令牌**（`gml` 3 条，`last_seen` 落在 12-18~12-19），`app/shared/db.js:298` 按 `WHERE token = ?` 直查放行。**五步处置（转 private / 吊销令牌 / 重置口令 / 移出库跟踪 / 改写历史）全部未执行**，本轮零 git 历史改写、零线上凭据操作。
- **验证结果**：本轮为纯文档改动，`app/` 下零改动；提交前复跑 `npm run lint` **0 报错**、`npm run test:rules` **103/103**（攉龙 72 + 棋类 14 + DB 10 + 安全 7）、`npm run verify` **233/233 通过、失败 0**；复跑后 `git status` 确认 `data/huolong.db` **未被改动**，未随本次提交入库。
- **晋级状态**：**未变**，默认版本仍 `v5`，`v5-b` 系列不晋级；`d2c5e48` / `c3c37ae` / `8e3e8e3` 不改写。

---

## [运维记录] 库文件出库与历史重写（**未闭环，风险仍在**）

> 记此条是为补一份事实账：该操作此前在 CHANGELOG 里完全没有记录。非功能迭代，不涉及代码逻辑变更。

- **已做**：
  - `155db93`：`git rm --cached data/huolong.db`，`.gitignore` 忽略整个 `data/` 目录 → 当前索引已无库文件（`git ls-files data` 为空）。
  - `git filter-branch --index-filter` 重写 `anti` / `main` 全部提交移除该 blob → 强推两个分支；清理 `refs/original/` 与 Orca checkpoint 备份引用、`reflog expire` + `gc --prune=now` → `git cat-file -e origin/main:data/huolong.db` 报不存在。
- **未做（泄露面依然存在，2026-12-20 复核）**：
  - **远端 `dev` 分支原样带着库文件**：`git cat-file -e origin/dev:data/huolong.db` 成立，blob `42ed183f…`、86016 字节；只读打开同样 `users=10`（含 1 个 `superadmin`）、4 条无盐 SHA-256、`sessions=5`。
  - 仓库仍 **PUBLIC**（`gh repo view` 复验 `visibility: PUBLIC`）→ 换到 `dev` 分支即可下载第二份含真实账号与令牌的库。
  - `sessions` 令牌未吊销、10 个账号口令未重置、`app/shared/index.js:235`/`291-292` 的 legacy 无盐 SHA-256 校验路径未关闭、`app/shared/db.js:16` 默认库路径仍在仓库目录内。
  - GitHub 缓存与 fork 是否仍持有旧 blob 未验证。
- **教训（已固化为验收口径）**：清历史必须以 **全部远端 ref** 为准验收 —— 只看 `origin/main` 会得出假的「已清除」结论。正确做法：先 `git ls-remote --heads origin` 列出所有分支，逐分支 `git cat-file -e <ref>:<path>` 复核，或 `git log --all --oneline -- <path>` 为空才算闭环。
- **处置授权**：见看板待拍板项（删/重写 `dev` 分支、转 private、吊销令牌与重置口令），owner 决定前我不再自行操作 git 历史与线上凭据。

### 执行记录（2026-12-20，owner 就 dev 分支选择「直接删掉 dev 分支」）

**先归档再删**（防误删活代码。删前实测：`git cherry anti origin/dev` 显示 `dbfe487`、`7d9c0df` 两补丁已在 anti 中等价存在；另 3 个提交哈希不同是 filter-branch 改写的正常结果，同信息提交可在 anti 里检索到，如 `5a5c190 feat: 阶段52-53 权限收紧与攉龙VIP超人类军师引擎`）：
- 本地分支 `archive/dev-2026-12-20-local` → 指向 `origin/dev`；
- 仓库外 bundle 备份：`C:\Users\Administrator\.orca\bots\anti\backup\huolong-dev-2026-12-20.bundle`（8,327,625 字节 / 661 对象），可 `git bundle verify` 校验并随时 `git fetch <bundle>` 还原。

**删除与验证**：
- `git push origin --delete dev` → `- [deleted] dev`；`git ls-remote --heads origin` 现只剩 `refs/heads/anti` 与 `refs/heads/main`（同为 `8799da1`）。
- 匿名公网实测（`curl` 未带任何凭据）：
  - `…/huolong/dev/data/huolong.db` → **404**
  - `…/huolong/main/data/huolong.db` → **404**
  - **但四条旧提交哈希直链仍 200**：`7d9c0dfbab8b…`、`c5aa1c8d4b74…`、`631154068c63…`、`407a4f3ba0a5…` 下的 `/data/huolong.db` **依旧可下载**；
  - `…/main/package.json` → 200，佐证仓库仍匿名可读（仍 PUBLIC）。

**结论：删分支只断了「分支名」入口，没断「提交哈希」入口，本轮泄露并未闭环。** GitHub 对不可达提交是延迟回收，且 fork、PR 引用、服务端缓存都可能长期保留该 blob。真正能止血的只剩两条独立动作：
1. **转 private** —— 立即让全部未鉴权直链失效（`gh repo edit --visibility private --accept-visibility-change-consequences`；缺该旗标时 gh 只打 usage 就退出、可见性不变，属"命令没报错但事情没做成"）；
2. **吊销 `sessions` 全部令牌 + 重置 10 个账号口令 + 关闭 `app/shared/index.js:235`/`291-292` 的无盐 SHA-256 兼容校验** —— 即便数据已被下载，凭据也已作废。

必要时另可向 GitHub Support 申请清除 dangling commits 与缓存/fork。

**新增验收教训**：清历史类处置必须包含「**按旧提交 SHA 匿名重试下载**」，只看分支名 404 会误判为已闭环。

### 2026-12-21 复核（`git fetch --prune` 后重测；证据以本节为准）
- `git ls-remote --heads origin` → 只剩 `anti`、`main`（同为 `a220a09`），**`dev` 确已删除**（`git cat-file -e origin/dev:data/huolong.db` 报 `invalid object name 'origin/dev'`）。
- `origin/main` 与 `origin/anti` 两处 `data/huolong.db` 均报不存在 → 现存分支历史已无库文件；`git ls-files data` → **空**，索引已无任何数据文件。
- **但仓库仍是 PUBLIC**：`gh repo view --json isPrivate,visibility` → `isPrivate: false` / `visibility: PUBLIC`；`main/package.json` 匿名 GET 返回 **200**（说明是真实未鉴权可读，不是"curl 空响应"）；旧提交哈希 `7d9c0dfbab8b…` 下的 `/data/huolong.db` 匿名 GET **仍返回 200**。
- **结论不变**：删分支与清历史都**没有**关闭公开下载面。止血仍只剩两条待授权动作（转 private；吊销令牌 + 重置全部账号口令 + 关闭无盐 SHA-256 兼容校验）。
- 本地仍留有两份 dev 历史备份：分支 `archive/dev-2026-12-20-local` 与仓库外 bundle `huolong-dev-2026-12-20.bundle`，**两者都还含库文件**，仅在 owner 确认不再需要回溯后才删除。

---

## [阶段 77] 统一门禁口径 + 决策级首个分歧点 lockstep 归因 + 合成局可达性回归

- **背景与定案**：阶段 76.1 的重叠多标签归因实证失效（q1/q2 各覆盖 128/128 副，两侧数字必然相同）；终裁统一：**唯一晋级判据 = 期望分均值 `avgDiff > 0` 且 Dev 与 Holdout 两集同号重现**（线上机器人 `8ms/10`、VIP `18ms/18` 两档也须为正），中位数/胜率/尾部指标（双侧 5% 截尾均值、P5/P95、单副最大贡献、大输局率 `diff <= -40`）**仅作诊断与否决项**；象限 4（`blowout`）**保留不删、不改 `hint-ai.js:504`**，属结构可达的实战零覆盖而非死分支；小样本熔断统一为**每桶非平局 `< 30` 标注「样本不足，不可归因」**；正式晋级四重门禁样本量统一为 **Dev 128 + Holdout 128 + 机器人 `8ms/10` + VIP `18ms/18`**（日常 `npm run test:ai-bench` 保持轻量默认）。
- **改动文件**：
  - `app/scripts/benchmark-huolong-ai.js`：
    - 抽出状态机内核（`createDealState` / `playFromState` / `finalizeDeal`），`playSingleDeal` 行为保持 100% 等价（默认 `npm run test:ai-bench` 输出格式、断言链与历史结果保持不变）；
    - 新增 `playLockstepComparison(deal, candidateAlgo, baselineAlgo, candidateIsBanker, hintOpts)`：同一副牌同 seed 在候选方决策点 lockstep 并行推进，**固定 `maxThinkMs: Number.MAX_SAFE_INTEGER`（关闭时间截断）与 `worldCount: hintOpts.worldCount ?? 8`**；`cardIds` 排序后比对，首次不同记为 `firstDivergence` 并深拷贝状态分叉出候选线（后续候选方用 candidateAlgo、基线方用 baselineAlgo）与基线线（全基线）打完残局；V5-B 候选出现缺失/非法 `quadrantLabel` 直接 `throw`（`|| 'q1'` 类静默兜底已彻底无存，仅非 V5-B 候选允许 `'none'`）；分歧点同时记录当时 `idleReach120Prob` / `keepBottomProb` / `bottomValueFactor` 等权衡快照；
    - 新增 `runDuplicateMatchupLockstep`：覆盖**庄局 + 闲局**（修复原诊断层只读 `m1`、漏掉 `m2` 半数视角的缺陷）；互斥桶 `q1/q2/q3/specialGiveUp/blowout/none/noDivergence`，每桶输出 `n`（全部单向局）/非平局数/`avgDiff`/中位数/双侧 5% 截尾均值/`SE`/`t`/符号检验 `p`/胜·负/大输局数（`halfDiff <= -40`），非平局 `< 30` 自动标注 `[样本不足(<30), 不可归因]`；**移除失效的 `multiLabelBuckets` 重叠归因与末盘 5 墩分桶**；
    - **硬断言自检（失败即抛错）**：断言 A——无分歧单向局 `halfDiff === 0`，且前 8 副 lockstep 的 `candPayoff` / `basePayoff` 与复式 `diff` 和直接调用 `playSingleDeal(deal, candAlgo, baseAlgo, { maxThinkMs: Number.MAX_SAFE_INTEGER })` 逐项 `assert.strictEqual`；断言 B——`noDivergenceCount + 各桶 n === deals.length * 2`；
    - 新增整体 `P5`/`P95`/大输局数（`diff <= -40`）/大输局率；双侧 5% 截尾均值改为标准头尾各去 `floor(5%·n)`；
    - 新增 **blowout 零覆盖语义拆分**（打印结构可达判定 + 闲家侧近触发 `bankerScore===0 且己方手分===0` 决策数、庄家侧近触发 `idleScore===0 && tricksLeft<=12` 决策数）与**大输局 Top-5 首个分歧点快照**（`dealId/庄闲/pos/trick/象限/idleScore/handLen/idleReach120Prob/keepBottomProb/bottomValueFactor/halfDiff`）；
    - **总 diff 口径说明**：本次实现 `halfDiff = candPayoff - basePayoff`（两分支均从候选阵营视角计分）；对同一副牌的庄局与闲局两条单向局求和，基线线 `basePayoff` 相互抵消，精确等于历史复式 `diff`，即 `diff = halfDiff_banker + halfDiff_idle`（方案文字中写作 `/2` 与「总口径与历史基准 100% 一致」不自洽，按一致性实现并以断言 A 逐副校验）；总 `avgDiff/SE/t/胜率/中位数` 与历史基准逐项一致（Dev128 `-2.16`、Holdout128 `+2.39`）。
  - `app/scripts/test-huolong-quadrant-reachability.js`（新增）+ `package.json`（新增 `"test:quadrant"`，独立运行，不混入 `test:ai-bench` / `test:rules`）：
    - `assertZeroPeekInput(player, gs)` 机检零透视：`gs` 不得含 `hands`/`otherHands`/`deck` 字段；非庄家且 `bottomBigJokers===0` 时 `visibleBottomCards` 必须为 `null` 或空数组；
    - 场景 A（闲家零封终局）：`bankerScore===0`、己方手分 0、场外剩余分补齐至 300 → `quadrantLabel='blowout'`、`dynamicScoreStakes=1.55`、`bottomProtectWeight>=1.35`，`computeVipHint` 的 `analysis.quadrantLabel` 同步命中 `blowout`；
    - 场景 B（庄家零封末盘）：`amBankerTeam=true`、`idleScore=0`、`tricksLeft=8<=12` → `mode='banker_blowout_hunt'`、`quadrantLabel='blowout'`、`dynamicScoreStakes=1.55`；
    - 场景 C（底牌公开含 1/2/3 张大王）：分别实际命中 `bottomValueFactor1/2/3 = 1.65 / 2.20 / 2.60`（q1 分支）；`bottomProtectWeight` 随大王数**单调不减**且 1→2 张严格上升（实测 `1.742 → 1.85 → 1.85`；2→3 受 `clamp` 上限 `1.85` 饱和，现有权重上限下 `bottomProtectWeight` 不可能严格 1<2<3，`bottomValueFactor` 本身严格递增）；
    - 场景 C-2：16 副 `[SYNTHETIC]` 强制把 1/2/3 张大王循环放入 `deal.bottomCards`（手牌 4×39、底牌 6、全牌 162 张唯一，不改生产 `generateDeals`/`getAutoBuryCards`）对比 `v5-b vs v5`：`avgDiff=+58.75`、胜/平/负 `8/8/0`、`bigJokerCount=16`、`bigJokerAvgDiff=58.75`（仅供诊断，不计入晋级）。
  - 规范同步：`docs/team-skills/huolong-tech-review/SKILL.md`、`docs/team-skills/huolong-dev-ai/SKILL.md`、`docs/skills/poker-ai.md`、`README.md` 统一上述 128/128 四重门禁与唯一晋级判据（历史 CHANGELOG 数据未改）；**`app/games/huolong/hint-ai.js` 零改动**（策略/象限阈值/`DEFAULT_V5_WEIGHTS` 全部冻结，默认仍 `v5`）。
- **实测结果（8 世界 / lockstep 确定性 `maxThinkMs=∞`，`v5-b vs v5`，每副 2 局交换庄闲）**：
  - **128 副（正式门禁样本量）整体**：

    | 集合 | avgDiff | SE | t | 符号p | 胜率 | 中位数 | 5%截尾 | P5 | P95 | 大输(<=-40) | 胜/平/负 |
    | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
    | Dev 128 | -2.16 | 1.673 | -1.29 | 0.423 | 55.4% | 0.00 | -2.21 | -38.00 | 28.20 | 5副(3.9%) | 31/72/25 |
    | Holdout 128 | +2.39 | 1.662 | 1.44 | 0.001 | 70.5% | 0.00 | 2.64 | -38.00 | 38.00 | 5副(3.9%) | 43/67/18 |

  - **互斥首分歧桶（128 副；`n`=全部单向局，效应统计基于非平局单向局）**：

    | 集合 | 桶 | n | 非平局 | avgDiff | 中位数 | 5%截尾 | SE | t | 符号p | 胜/负 | 大输(<=-40) | 熔断 |
    | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
    | Dev128 | 无分歧 | 48 | - | 0 | - | - | - | - | - | - | - | - |
    | Dev128 | q1 | 69 | 34 | -10.06 | -10.00 | -10.69 | 4.665 | -2.16 | 0.303 | 14/20 | 4 | 样本足 |
    | Dev128 | q2 | 139 | 57 | +1.16 | 10.00 | 1.06 | 3.664 | 0.32 | 0.145 | 34/23 | 1 | 样本足 |
    | Dev128 | q3 / specialGiveUp / blowout | 0 | 0 | - | - | - | - | - | - | - | - | 样本不足(<30) |
    | Holdout128 | 无分歧 | 48 | - | 0 | - | - | - | - | - | - | - | - |
    | Holdout128 | q1 | 63 | 28 | -2.29 | 10.00 | -2.46 | 4.528 | -0.50 | 0.450 | 16/12 | 3 | **[样本不足(<30), 不可归因]** |
    | Holdout128 | q2 | 145 | 59 | +6.27 | 10.00 | 6.73 | 3.304 | 1.90 | 0.006 | 40/19 | 3 | 样本足 |
    | Holdout128 | q3 / specialGiveUp / blowout | 0 | 0 | - | - | - | - | - | - | - | - | 样本不足(<30) |

  - **扩样至 512 副**（触发：Holdout128 的 q1 非平局 28 < 30）：
    - Dev512 总 `avgDiff=+1.13`（SE=0.775 t=1.45 符号p=0.000 胜率62.3% 中位数0.00 截尾1.05 单副最大48.00 P5=-38.00 P95=38.00 大输9副1.8% 胜/平/负 134/297/81）；首分歧桶 q1 `n=270 非平局=115 avgDiff=+2.00 中位数=10.00 截尾=2.19 SE=2.611 t=0.77 符号p=0.162 胜/负=65/50 大输5`，q2 `n=586 非平局=223 avgDiff=+1.55 中位数=10.00 截尾=1.52 SE=1.766 t=0.88 符号p=0.052 胜/负=126/97 大输7`，无分歧 168；q3/specialGiveUp/blowout 首分歧桶均 0。
    - Holdout512 总 `avgDiff=+1.40`（SE=0.795 t=1.76 符号p=0.000 胜率64.0% 中位数0.00 截尾1.29 单副最大48.00 P5=-38.00 P95=38.00 大输9副1.8% 胜/平/负 151/276/85）；首分歧桶 q1 `n=266 非平局=114 avgDiff=-0.67 中位数=10.00 截尾=-0.73 SE=2.453 t=-0.27 符号p=0.190 胜/负=64/50 大输9`，q2 `n=574 非平局=229 avgDiff=+3.46 中位数=10.00 截尾=3.83 SE=1.774 t=1.95 符号p=0.000 胜/负=144/85 大输12`，无分歧 184；q3/specialGiveUp/blowout 首分歧桶均 0。
    - **判读**：**q1 两集均值反号（Dev +2.00 vs Holdout -0.67），按「Dev 与 Holdout 同号重现」硬条件判为噪声**（其桶中位数两集同为 +10.00、胜/负 65/50 与 64/50 同向偏正但符号检验均不显著，均值受尾部大输拖累）；q2 两集同为正（+1.55 / +3.46）且 512 副样本足够，但 128 副 Dev 符号检验 `p=0.145` 未达显著，且正式门禁 Dev128 总 `avgDiff=-2.16` 为负、线上 `8ms/10` 与 `18ms/18` 两档未测 → **本轮维持 `v5` 默认不动，`v5-b` 不晋级**。
  - **可达性与零覆盖**：可达性频次确认真实样本有大量 `specialGiveUp`（Dev128 91 次/38 副；Dev512 466 次/184 副）与 `q3`（Dev128 47 次/15 副；Dev512 128 次/59 副）决策，但**首分歧桶在 128/512 两集均为 0**（首分歧点从未落在这些象限）；`blowout` 在全部 1024 副实战中 0 次触发，近触发决策数（闲家侧 `bankerScore===0 且己方手分===0`、庄家侧 `idleScore===0 && tricksLeft<=12`）两集均为 0 → 判定「**结构可达·实战零覆盖**」（合成局回归已验证分支可达）。
  - **大输局 Top-5 首分歧快照（`halfDiff <= -40`，128/512 相同）**：
    - Dev：`#12 庄 top trick14 q1 idleScore60 handLen18 0.31/0.80/1.00 -48.00`；`#13 闲 right trick9 q2 idleScore20 handLen27 0.00/0.91/1.00 -48.00`；`#70 庄 top trick13 q1 idleScore95 handLen20 0.53/0.78/1.00 -48.00`；`#108 庄 top trick11 q1 idleScore90 handLen24 0.63/0.95/1.00 -48.00`；`#109 庄 top trick20 q1 idleScore65 handLen15 0.26/0.59/1.00 -48.00`（4 条 q1 / 1 条 q2）。
    - Holdout：`#7 庄 bottom trick4 q1 idleScore0 handLen34 0.17/0.79/1.00 -48.00`；`#62 庄 bottom trick10 q1 idleScore60 handLen22 0.17/0.40/1.00 -48.00`；`#66 闲 left trick23 q2 idleScore55 handLen12 0.00/0.70/1.00 -48.00`；`#72 庄 bottom trick15 q2 idleScore50 handLen18 0.00/0.59/1.00 -48.00`；`#112 庄 bottom trick10 q1 idleScore50 handLen24 0.27/0.41/1.00 -48.00`（3 条 q1 / 2 条 q2）。
    - 注：三元组为 `idleReach120Prob / keepBottomProb / bottomValueFactor`，全部 `bottomValueFactor=1.00`、`halfDiff=-48.00`；完整字段见上方结果表（完整终端原样输出已按阶段 81 文档精简要求压缩为摘要）。
- **硬断言结果**：断言 A（无分歧单向局 `halfDiff===0`；前 8 副 `candPayoff`/`basePayoff` 及复式 `diff` 与 `playSingleDeal` 直接复算逐项 `assert.strictEqual`）全部通过；断言 B（`无分歧桶 + 各桶 n === deals*2`：128 副=256 单向局、512 副=1024 单向局）全部通过；断言失败的 0 次。
- **原样输出（Dev 128 / Holdout 128 完整终端文本）**：原始输出与上方两张结果表一致（含均值/SE/t/符号 p/胜率/中位数/5% 截尾/P5/P95/大输与互斥桶明细），阶段 81 文档精简时不再逐字保留；128 副象限可达性频次摘要：Dev `specialGiveUp 38 副 / q3 15 副 / q1 128 副 / q2 128 副`，Holdout `specialGiveUp 38 副 / q3 19 副 / q1 128 副 / q2 128 副`，`blowout` 两集均 0 次决策（结构可达·实战零覆盖）。

- **验证结果**：`node --check`（`hint-ai.js` / `benchmark-huolong-ai.js` / `test-huolong-quadrant-reachability.js`）全部通过；`git diff app/games/huolong/hint-ai.js` 为空；`npm run lint` **0 报错**；`npm run test:rules` **103/103**（攉龙 72 + 棋类 14 + DB 10 + 安全 7，0 跳过）；`npm run test:quadrant` **4/4 通过**（含 16 副 `[SYNTHETIC]` 强制大王底牌局：`avgDiff=+58.75`、`bigJokerCount=16`、`bigJokerAvgDiff=58.75`）；`npm run test:ai-bench` **退出码 0**（64 副默认输出格式与断言链向后兼容）；`npm run test:mobile` **72/72**；`npm run verify` **233/233 通过、失败 0**；`BENCH_LOCKSTEP=1 BENCH_STATS=1` 的 Dev/Holdout 128 及扩样 512 全部退出码 0、硬断言通过。
- **晋级状态**：**未变**，默认版本仍 `v5`，`v5-b` 系列不晋级；本轮未触碰 `app/games/huolong/hint-ai.js`、未调整任何象限阈值与 `DEFAULT_V5_WEIGHTS`。下一轮阶段 78 可依据大输局 Top-5 快照（q1 庄家位 `idleScore=60~95`、`keepBottomProb=0.59~0.95` 及 q2 特定点）出数值案定向收窄权重。

---

## [阶段 79A] ALGO_REGISTRY 单一注册表 + v5-b-late 后盘闸门 + benchmark 修正（未过门禁，结案维持 v5）

- **改动**：`app/games/huolong/hint-ai.js` 新增并导出 `ALGO_REGISTRY`（12 个版本，含 `v5-b-late`、`novice`）；`resolveAlgoVersion` 仅对 `undefined/null/''` 默认 `v5`，未注册字符串直接 `throw`；`v5-b-late` 后盘闸门（`hand.length > 14` 完全退 `v5`、`q1 && bottomBigJokers === 0` 跳过动态覆盖、护主重惩罚加象限锁、PIMC `masterCoeff` 封顶）；`novice` 弱档跳过 PIMC 与残局求解（`stage58` 启发式 Top-3 + `createSeededRng(hashPublicState)` 权重 `[0.55, 0.30, 0.15]` 伪随机）。`benchmark-huolong-ai.js` 删除 `V5B_QUADRANT_ALGOS` 改读 `ALGO_REGISTRY` 校验 `quadrantLabel`（`BENCH_SET` 未知值直接抛错）；`test-huolong-rules.js` 新增 2 条单测（未注册 algoVersion 抛错 + 空值默认 v5；novice 合法出牌）。
- **四重门禁（`v5-b-late : v5`，`BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_SET=both BENCH_DEALS=512 BENCH_PAIRS=v5-b-late:v5`，exit 0）结果表**：

| 集合 | avgDiff | SE | t | 胜/平/负 | 大输局(<=-40) | 极输(<=-60) |
| --- | --- | --- | --- | --- | --- | --- |
| Dev 512 | -0.12 | 0.532 | -0.23 | 72/385/55 | 6（1.2%） | 0 |
| Holdout 512 | +0.13 | 0.548 | 0.24 | 81/375/56 | 4（0.8%） | 0 |
| 合并 1024 | +0.01 | 0.382 | 0.02 | — | 1.0%（10 副） | 0 |

- **判据与判定**：唯一晋级判据 = Dev 512 与 Holdout 512 两集 `avgDiff > 0` 且合并 1024 副 `t >= 1.96`、合并大输率 `<= 2.0%`、`diff <= -60` 为 0、线上 `8ms/10` 与 `18ms/18` 双档为正。实测 Dev 512 `avgDiff = -0.12 <= 0` 且合并 `t = 0.02 < 1.96` → **未达标，结案 V5-B：默认永久维持 `v5`**；未继续跑线上双档门禁。
- **归因**：首分歧全部落在 `q2` / `specialGiveUp`（`q1` 分歧 0，后盘闸门生效）；Dev q2 `avgDiff = -0.40`、Holdout q2 `avgDiff = +0.36`；无分歧桶 Dev 488 / Holdout 535。大输局 Top-5 快照（`halfDiff` 均 `-48.00`，全在 q2）：Dev `#68 / #90 / #149 / #178 / #231`，Holdout `#8 / #62 / #73 / #151 / #205`。
- **验证**：`npm run lint` 0 报错；`npm run test:rules` 全过（攉龙 74 项，含新增 2 项）；`npm run test:quadrant` 4/4；`npm run test:ai-bench` 退出码 0。

---


## [阶段 79B] 安全代码侧加固 + AI 补位练习局不计分（Task 2）

- **`app/shared/index.js`**：
  - 删除 `isLegacySha256Hash` 及 `verifyUserPassword` 的 legacy 无盐 SHA-256 兼容分支；仅 bcrypt 校验通过才返回 `ok:true`，非 bcrypt 哈希一律返回 `{ ok:false, users, user:null, uname }`。
  - 新增模块级 `AUTH_INSTANCES` 注册每个 `createGameAuth` 实例；导出 `revokeAllSessions()`：先 `sqliteStore.clearAllSessions()`（`DELETE FROM sessions`），再依次清空各实例内存 `SESSIONS` 与 `ROOM_ACCESS_TOKENS`。
- **`app/shared/db.js`**：`DEFAULT_DB_FILE` 迁至 `path.join(os.homedir(), '.huolong-data', 'huolong.db')`（仓库外；保留 `DB_FILE` 覆盖）；移除不再使用的 `ROOT_DIR`。
- **`app/scripts/backup-db.js`**：默认备份目录改为 `path.join(os.homedir(), '.huolong-data', 'backups')`，支持 `BACKUP_DIR` 覆盖（命令行 argv[2] 仍最优先）。
- **`.gitignore`**：补齐 `data/*.db`、`data/*.db-wal`、`data/*.db-shm`、`data/*.sqlite`、`.env.*`、`!.env.example`（保留原有 `data/` 与 `.env`）。
- **`app/games/huolong/settlement.js`**：`endGame` 中 `humanCount = 非机器人玩家数`，`isPracticeMatch = humanCount < 4`；仅 `!isPracticeMatch && (isBlowout || levelUp > 0)` 才调用 `adjustUserScore` 并写 `scoreChanges`；`recordMatch` payload 附带 `isPractice: isPracticeMatch`。
- **新增/更新 3 条单测**：`app/scripts/test-security-unit.js` 新增「64 位 hex 无盐 SHA-256 旧哈希 `verifyUserPassword` 返回 `ok===false`」（使用临时 `DB_FILE`，不触真实库）与「`revokeAllSessions` 清空 SQLite sessions + `SESSIONS` + `ROOM_ACCESS_TOKENS`」；`app/scripts/test-huolong-rules.js` 将原「庄家打通」用例按新语义更新为练习局断言，并新增「1 真人 + 3 机器人不调 `adjustUserScore`；4 真人正常计分」用例。
- **验证结果**：`npm run lint` 0 error（55 条既有 warnings）；`npm run test:rules` 全过 —— 攉龙 75 项 + 棋类 14 项 + SQLite 10 项 + 安全 9 项；`npm run verify` **233 通过 / 0 失败**；`npm run test:mobile` **72/72**。

### 安全止血 owner 手动 4 步（需 owner 本人操作或显式授权）
1. **立即转私有**：`gh repo edit Melody-bugger/huolong --visibility private`（验证匿名访问 `https://github.com/Melody-bugger/huolong` 返回 404）。
2. **重启服务并清空会话**：部署阶段 79B 代码后重启线上服务并调用 `revokeAllSessions()`；用泄露的旧 `gml` token 分别以 `Authorization: Bearer <t>`、`Cookie: session=<t>`、`?token=<t>` 三种方式请求 `/api/me`，确认全部返回 401。
3. **重置 10 账号口令**：优先修改 `gml` 超管口令，其余 9 个账号强制重置为随机 bcrypt 哈希，并私信通知真实活跃用户重新设密。
4. **清理 GitHub 缓存**：向 GitHub Support 提交工单，申请清理 `Melody-bugger/huolong` 的 unreachable commit 缓存（`7d9c0df`、`c5aa1c8`、`6311540`、`407a4f3`）。

---

## [阶段 80] 极简机检闸门 + 多 Bot 协作铁律固化（Task 3）

- **新增 `app/scripts/check-quality-gates.js`**（75 行，零依赖）：支持 `--report-only`（只读打印清单、退出码 0）与默认严格模式（存在 RED 项退出码 1）；只查 4 项：① `hint-ai.js` 的 `resolveAlgoVersion` 必须含 `throw new Error` 且函数顶层无静默 `return 'v5'`；② `benchmark-huolong-ai.js` 无 `quadrantLabel.*||` 静默兜底且无硬编码 `V5B_QUADRANT_ALGOS`；③ 枚举 `app/games/huolong/*.js` 是否均被 `app/scripts/test-*.js` 引用（历史缺口记 DEBT，只提示不阻断）；④ eslint 已为 `app/games` 与 `app/scripts` 开启 `no-unused-vars`。
- **`package.json`**：新增 `"check:gates": "node app/scripts/check-quality-gates.js"`。
- **`app/eslint.config.js`**：为 `app/games/**/*.js` 与 `app/scripts/**/*.js` 开启 `no-unused-vars`（`warn`，下划线前缀忽略）；当前全仓 55 条既有 warnings、0 errors。
- **`AGENTS.md`**：固化「多 Bot 协作与调度铁律」—— `qwen-code` 禁止传 `--model`（假切池无效）；同一 API 配额池最大并发 `<= 2`；含 `TPM` / `429` / `rate limit` 报错一律标为「设施限流」退避 60s 重试，严禁计入员工返工台账；返工两次停工标准（同一任务/同一文件功能块打回 2 次即停，同一根因类别 3 天内跨任务 `>= 2` 次同样停工）；未验收并确认合入/丢弃前严禁删除 worker worktree；新改文件须严格模式通过 `check:gates`。
- **report-only 实测输出（退出码 0）**：

```text
=== check-quality-gates（report-only 只读扫描）===
✔ [RED] hint-ai.resolveAlgoVersion 有 throw 且无顶层静默 return v5 — hasThrow=true topReturnV5=false
✔ [RED] benchmark 无 quadrantLabel 静默兜底且无硬编码 V5B_QUADRANT_ALGOS — fallback=false hardcoded=false
⚠ [DEBT] app/games/huolong/*.js 均被 test-*.js 引用 — 未被引用的历史缺口: index.js, routes.js（6/8 已引用）
✔ [RED] eslint 为 app/games 与 app/scripts 开启 no-unused-vars — ruleOn=true coversGamesScripts=true

[report-only] 共 4 项：通过 3，红项 0，历史缺口 1（只读扫描，退出码 0）
```

---

## [阶段 81] 安全加固 + 反外挂 + AI v5-e5 残局扩深 + 文档归档

- **Session 令牌 SHA-256 哈希入库**（`app/shared/db.js`、`app/shared/index.js`）：`sessions.token` 统一存原始 token 的 SHA-256（64 位 hex），建表后一次性清理历史 48-hex 明文旧会话；查询/续期/删除均按哈希匹配，`getSession` 回填原始明文 token。
- **安全响应头与房票封禁联动**（`app/server.js`、`app/shared/index.js`）：新增 `Referrer-Policy: no-referrer` 与 `Permissions-Policy: geolocation=(), microphone=(), camera=()`；房票记录绑定用户，新增 `revokeUserRoomAccessTokens` 并在登出、改密、重置密码、重置会话时主动吊销，封禁账号持房票访问大厅/房间时直接作废并拒绝。
- **反外挂与过载保护**（`app/games/huolong/index.js`）：禁止局内同账号观战本房间（局外观众正常）；4 真人局强制锁 `dealWeight=1`；同桌同 IP 触发 `huolong_same_ip_table` 告警（不限 4 真人局，2 真人 + 2 机器人同样告警）；新增 AI 事件循环两级降级阀 `aiLoadLevel`，按事件循环延迟自动降低 AI 计算开销。
- **AI 残局扩深**（`app/games/huolong/hint-ai.js`）：新增 `v5-e5` 残局 Alpha-Beta 扩深（`hand<=5` / `unknown<=15`）；门禁 `t=1.17` 未达标，默认维持 `v5`。
- **文档归档与清理**：阶段 1~69 的 CHANGELOG 归档至 `docs/archive/CHANGELOG-stage1-69.md`（根 `CHANGELOG.md` 仅保留阶段 70 起）；`AGENTS.md` 精简；`docs/skills` 合并入 `docs/team-skills`；删除零引用 `app/scripts/orca-stream.js`。
- **改动文件**：`app/shared/index.js`、`app/shared/db.js`、`app/server.js`、`app/games/huolong/index.js`、`app/games/huolong/hint-ai.js`、`app/scripts/test-security-unit.js`、`app/scripts/test-huolong-rules.js`、`CHANGELOG.md`、`AGENTS.md`、`docs/team-skills/**`、`docs/archive/CHANGELOG-stage1-69.md`。
- **验证结果**：`npm run lint` 0 errors（55 既有 warnings）；`npm run test:security` 11/11；`npm run test:rules` 全过（攉龙 79 + 棋类 14 + SQLite 10 + 安全 11）；`npm run verify` 233 通过 / 0 失败。

---

## [阶段 82] 安全回归修复 + 大厅与三棋体验升级 + Skill/文档精简

- **Task 1 安全回归修复（后端）**：`app/shared/index.js` 删除 `isLegacySha256Hash` 函数与 `verifyUserPassword` 的 legacy SHA-256 分支，并移除 `upgradePasswordHashIfNeeded` 死代码（含导出与调用），仅保留 bcrypt 校验；`app/scripts/test-security-unit.js` 用例改回「verifyUserPassword：64 位 hex 无盐 SHA-256 旧哈希必须被拒绝（ok === false）」，断言 `ok===false`、`user===null`、`needsPasswordUpgrade===undefined`。验证：`grep` 0 命中、`npm run lint` 0 errors、`npm run test:security` 11/11、`npm run test:rules` 114 项、`npm run verify` 233/0。
- **Task 2 大厅布局（`app/public/login.html`）**：桌面端 1 张攉龙宽卡 + 下方五子棋/围棋/象棋 3 列等宽（`xiangqi` 移除 `grid-column:1/-1`）；`<=640px` 为 2 列、攉龙占满、三棋单列横条紧凑卡；4 张卡各加内联 SVG 单色角标 `.picker-mark`（opacity `.14` → hover `.24`）；底部 5 按钮内联样式收口为 `.picker-actions` / `.picker-btn-accent`，退出登录用 `.picker-btn-secondary` 次要样式；`id`/`onclick`/表单字段未改。
- **Task 3 新增 `app/public/js/board-visuals.js`**（零依赖，`window.BoardVisuals`）：`boardVisualPrefs` 偏好（`theme` kaya|paper|jade|ink、`showCoords`、`showHover`、`pieceStyle` wood|contrast）及 `getPrefs/savePrefs/resetPrefs`；`THEMES` 4 套色表；`setupHiDpiCanvas`（dpr≤2，`setTransform`）；`drawBoardBackground`；`mountSettingsControl` 浮层（4 主题色块/坐标/悬停/仅象棋双风格，点外部与 Esc 关闭）。
- **Task 4 三棋升级（`gomoku` / `go` / `xiangqi` 的 `game.html` 与 `js/game.js`、`app/public/css/board-common.css`）**：三棋 `game.html` 引入 `/css/board-common.css` 与 `/js/board-visuals.js`；五子棋操作按钮栏移到棋盘上方统一顶栏；三棋 HiDPI（逻辑坐标 `LOGICAL_SIZE 512 / 720 / LOGICAL_W 500×LOGICAL_H 550`）+ 点击反算一律逻辑尺寸/rect；坐标刻度（五子棋 A–O/15–1 默认关、围棋 A–T 跳过 I 默认开、象棋上 1–9 下 九…一）；悬停幽灵子 alpha 0.35；五子棋棋子接触阴影+径向高光+白子细描边；围棋最后一手 ink 主题自适应标记；象棋 4 炮位+10 兵卒位折角花标、木刻（朱砂红 `#b82e24` / 墨 `#1e242b`）与高对比大字双风格、悬停/选中角框；`board-common.css` 追加样式浮层 CSS 适配 4 套全站主题（`<=600px` fixed 顶部居中）。
- **Task 5 Skill 精简与文档**：`docs/team-skills` 由 10 套精简为 4 套（`huolong-rules` / `huolong-frontend-ui` / `huolong-dev-ai` / `huolong-tech-review`），吸收 art-assets、product-ux、security、qa、diagrams 核心条目并删除 6 个旧目录；`AGENTS.md` 更新为 3 角色分工（前端/后端/技术经理，「工作一点没少，只是 bot 少了」）与 4 套 Skill 索引表，并新增「外部 Skill 发现参考」（vercel-labs/skills 只读查询，严禁 Agent 自动安装）。
- **验证结果**：`npm run lint` 0 errors（55 既有 warnings）；`npm run test:mobile` 72/72；`npm run verify` 233/0；`npm run test:security` 11/11；`npm run test:rules` 114 项（最终以技术经理统一验收为准）。

---

## [阶段 83] 棋类三栏对局室（棋钟 + 棋谱 + 聊天）+ 读秒音效 + 棋类聊天公共化与防刷屏

- **Task 1 后端（棋类公共聊天与对局状态补齐）**：
  - `app/games/board-common.js` 新增 `handleBoardChat(ws, msg)`：兼容棋手 `ws.roomId` 与观战者 `ws.spectateRoomId`；文本清洗（`\r\n\t` 转空格、trim、截断 80 字），空文本不广播不入历史；同一连接 `_lastBoardChatAt` 间隔 `< 1000ms` 返回 `chatError: 发言过快，请稍后再试` 且不广播；`room.chatHistory` 上限 30 条（超出 `shift()`），`resetRoomPlayers` 清空；观战白名单放行 `chat`（仍禁落子等对局操作）；`handleBoardSpectate` 快照增量附带 `moveHistory`/`chatHistory`/`elapsedMs`/`turnStartedAt`。
  - `app/games/{go,gomoku,xiangqi}/index.js`：三处 `case 'chat'` 统一改为 `return handleBoardChat(ws, msg)`；`buildPublicGameState` 只做增量追加 `moveHistory`/`elapsedMs`/`turnStartedAt`/`spectatorCount`/`chatHistory`（围棋另补 `captures` 并随提子累加）；go/gomoku `elapsedMs` 用 `{1,2}`、xiangqi 用 `{red,black}`，每次合法落子（围棋含 Pass）切回合前累加当前方耗时（单段封顶 1h），五子棋悔棋不倒扣只刷新 `turnStartedAt`。
  - `app/scripts/test-board-rules.js` 新增 2 条单测：空消息不广播 + 1 秒内连发触发 chatError 限流；观战者 `role === 'spectator'` 发言且 `chatHistory` 截断为 30 条（棋类 14 → 16）。
- **Task 2 前端（`app/public/js/board-panels.js` 新增 + `board-style.css` + `sound-fx.js`）**：
  - 新增零依赖组件 `window.BoardPanels.mount(...)`：左栏对手/己方棋手卡（执色徽章、昵称、AI 徽标、行棋方高亮、本步倒计时 `MM:SS` + 进度条、`总用时 MM:SS` 取自 `elapsedMs` + 当前回合实时增量）+ 局势卡（手数/观战人数/围棋提子/象棋吃子徽章/五子棋子数）+ 移动端迷你条；右栏棋谱流（每两手一行、自动滚屏、悬停/点击 `onPreviewMove` 预览）+ 聊天区（`localStorage.boardChatMuted` 静音开关、4 条礼仪短语、80 字输入、1000ms 防连点、未读红点）；`< 1100px` 抽屉（棋谱/聊天 Tab，关闭与切回宽屏自动归还右栏区段）；全部用户输入仅 `textContent`。
  - 读秒：轮到己方且剩余 `1~10s` 每秒触发一次 `SoundFX.playTick()`；`sound-fx.js` 将 `playTick()` 调为 sine 880Hz / 0.035s / gain 0.045，遵循静音开关。
  - 记谱：围棋 A–T（跳 I）+ 19–1、弃权 Pass；五子棋 A–O + 15–1；象棋标准纵线记谱（红方中文数字、黑方阿拉伯数字，车/炮/兵卒/帅将进/退写步数、平走写目标纵线，马/仕士/相象写目标纵线），异常回退坐标格式。
- **Task 3 前端（三棋接入三栏壳与悬停高亮）**：`app/public/go/{game.html,js/game.js}`、`app/public/gomoku/{game.html,js/game.js}`、`app/public/xiangqi/{game.html,js/game.js}` 统一为「左 248px 信息与棋钟 + 中棋盘 + 右 276px 棋谱与聊天」三栏壳（1440 三栏 / 375 单栏 + 迷你条 + 抽屉），保留全部原有元素 id；三棋 `onMessage` 接入 `chat` / `chatError` / `spectatorCount`；`drawBoard` 绘制棋谱悬停预览（围棋/五子棋虚线圆环、象棋虚线箭头 + 起终点框）；清理 `xiangqi/game.html` 按钮内联 `style="margin-right:8px;"`。
- **验收返修（审查修复，前端 5 文件）**：修复首轮验收发现的 1 个 P0 + 3 个 P1 + 4 个 P2 + 1 个 P3——三款 `applyState` 删除引用未定义 `msg` 的 `setChatHistory` 行（避免 `ReferenceError` 中断状态渲染）；`elapsedFor` 按游戏映射 `elapsedMs` 键（go/gomoku `black→1 / white→2`、xiangqi `red/black`）并双向兼容；`updateState` 仅在 `gameState` 对象引用变化时回填聊天 + `onMessage` 尾部移除无条件 `refreshBoardPanels()`（实时聊天不再被旧 state 覆盖）；五子棋 `drawPreviewOverlay` 改用 `CELL` 并清除死分支；浅底三主题覆盖 `--bp-accent: var(--panel-title, #0f5c78)`（计算值 `#111111`）；375 迷你条写入双方昵称；抽屉关闭/切 Tab/切宽屏归还右栏两区段（`restoreSections` + `matchMedia('(min-width:1100px)')`）；`spectatorCount` WS 事件实时同步面板；象棋直行 1 步记谱补步数（如 `红车九进一`）并删 `isRed` 死变量。
- **改动文件**：`app/games/board-common.js`、`app/games/go/index.js`、`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`、`app/scripts/test-board-rules.js`、`app/public/js/board-panels.js`（新增）、`app/public/css/board-style.css`、`app/public/js/sound-fx.js`、`app/public/{go,gomoku,xiangqi}/game.html`、`app/public/{go,gomoku,xiangqi}/js/game.js`、`CHANGELOG.md`（共 15 文件：后端 5 + 前端 9 + CHANGELOG）。
- **验证结果**：`node --check`（前端 5 + 后端 4 + test-board-rules，共 10 文件）exit 0；`npm run lint` exit 0（0 errors，55 既有 warnings）；`npm run check:gates` exit 0（`[strict] 全部红项通过`）；`npm run test:rules` exit 0（通过 116 / 失败 0：攉龙 79 + 棋类 16 + SQLite 10 + 安全 11，含新增 2 条聊天单测）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 72 / 失败 0）；`npm run verify` exit 0（通过 233 / 失败 0）；页面级冒烟（真 Chrome headless + 真实 `/api/roomAccess` 房票 + 真实 WS 服务端）通过 73 / 失败 0：三棋真实对局棋谱（`D16/Q4`、`H8/I8`、`红炮八平五/黑炮2平5`）、双方总用时 `00:01 / 00:01`、棋谱悬停画布像素变化、实时聊天不被旧 state 覆盖、`观战 1 人` 实时同步、浅底三主题 `--bp-accent` 对比度 light 16.76 / eye 15.96 / yellow 16.52（≥ 4.5）、375 无横向溢出 + 迷你条昵称 + 抽屉收发/切 Tab/关闭/切 1440 自动关闭并归还右栏、页面未捕获异常 0。

---

## [阶段 84] 复盘页视觉统一与导出棋谱 + 棋类房间自选限时 + 大厅活跃角标 + AI 胜率条 + 全仓 Lint Warnings 清零

- **Task 1 后端（自定义限时 + 大厅汇总 + 引擎胜率解析）**：
  - `app/games/board-common.js`：新增 `BOARD_TURN_TIMEOUT_PRESETS = [30, 60, 120, 0]`；房间初始化 / 动态房 / 回收重置均带 `turnTimeoutSec`（默认取各游戏 `*_TURN_TIMEOUT_SEC`）；`getRoomInfo` / `getAllRooms` 透出 `turnTimeoutSec`；新增 `handleSetTimeControl(ws, msg)`——仅 `room.status === 'waiting'` 且在座真人（非机器人、非观战）可改，白名单 `[30, 60, 120, 0]` + 游戏默认值，非法值（如 999）回 `无效的限时选项`，开局后回 `对局开始后不可修改限时`，成功后广播 `roomUpdate`（含 roomInfo）与 `broadcastRoomList`；`resetRoomPlayers` 恢复默认；`resetTurnTimer` 读取 `room.turnTimeoutSec`，`<= 0` 或非真人局置 `gs.turnTimeoutSec = 0; gs.turnDeadlineAt = null` 且不建定时器；`buildPublicGameState` 透出 `lastEval`。
  - `app/games/{go,gomoku,xiangqi}/index.js`：WS 路由新增 `case 'setTimeControl'`；开局/每次 `startTurnTimer` 使用房间限时并支持 `0` 不限时；新增 `firstSideWinrate(evalWinratePct, sideColor)` 归一化先手方胜率（围棋/五子棋黑方、象棋红方，clamp 0~100 并取整）；AI 提示响应增量附带 `evalWinrate`（无评分/内置回退为 `null`）；机器人走棋或提示产生有效评分时写 `gs.lastEval = { firstSideWinrate, moveCount }` 并在 `buildPublicGameState` / 观战快照透出。
  - `app/server.js`：新增鉴权只读接口 `GET /api/lobby/summary`（`auth.getSession(req)` 未登录 401），按 `gamesMap` 返回每游戏 `{ playingRooms, waitingRooms, onlinePlayers }` 三个聚合数字，不返回房间密码、玩家邮箱或内部 ID。
  - `app/engines/{pikafish,rapfi,katago}/index.js`：pikafish 新增 `parseInfoScore` / `scoreToWinratePct`（`score cp` 用 `Math.round(100 / (1 + Math.exp(-cp / 300)))`，`score mate` 正 99 / 负 1，无信息 null），清理重复 `_handleLine` 死方法；rapfi 新增 `parseRapfiEval` / `scoreToWinratePct`；katago 新增 `extractWinratePct`（支持 0~1 小数与 `%` 百分比，无则 null，不把 `genmove` 改慢速分析）；三引擎无评分安全降级 `null`，引擎缺失时走法回退内置 AI 不阻塞。
  - `app/scripts/test-board-rules.js`：新增 2 条单测（棋类 16 → 18）：`handleSetTimeControl` 合法 30/0 生效、非法 999 被拒、开局后禁止修改；pikafish `score cp 300` 换算在 70~76、`mate 3` 为 99。
- **Task 2 前端（复盘页 BoardVisuals + 导出棋谱）**：
  - `app/public/replay.html`：引入 `/css/board-common.css`、`/css/board-style.css`（`style.css` 之后）与 `/js/board-visuals.js`（`replay.js` 之前）；顶部操作区新增 `#replayBoardStyleHost` 与 `#exportRecordBtn`（默认 `hidden`）；`#replayBoard` 使用 `width/height: auto !important` 适配 HiDPI 画布缩放。
  - `app/public/js/replay.js`：五子棋/围棋/象棋复盘接入 `BoardVisuals.getPrefs / getTheme / setupHiDpiCanvas / drawBoardBackground / mountSettingsControl`（4 套棋盘主题、HiDPI、坐标刻度——围棋跳过 I、象棋炮/兵折角花标与 `wood` / `contrast` 双风格），样式浮层变更实时 `renderCurrentStep(false)` 重绘；删除旧 `drawWoodBg`；新增纯前端导出 `window.ReplayExportUtils`：`buildSgfText`（SGF `(;GM[1]FF[4]SZ[19]PB[]PW[]RE[]DT[];B[pd]...)`，坐标 `0..18 → a..s`、Pass `B[]/W[]`、和棋 `RE[0]`、名称 `]`/`\`/换行转义）、`buildGomokuText`（`1. 黑 H8  2. 白 I8` 可读文本）、`buildXiangqiText`（中文记谱，含吃子标注），Blob 下载 `go-replay-<id>.sgf` / `gomoku-replay-<id>.txt` / `xiangqi-replay-<id>.txt`；攉龙复盘隐藏样式浮层与导出按钮；修复回放数组解析（gomoku/go `[row, col, color]`、go Pass `[-1, -1, color]`、xiangqi `[fromRow, fromCol, toRow, toCol, color]`，与 `board-common.js buildBoardReplayPayload` 100% 对齐）。
- **Task 3 前端（等待页自选限时 + 大厅活跃角标 + 极简胜率条）**：
  - `app/public/{go,gomoku,xiangqi}/{room.html,js/room.js}`：等待页座位区下方新增 `#timeControlBar` 4 档胶囊（快棋 30s / 标准 60s / 慢棋 120s / 不限时），点击发送 WS `setTimeControl`；收到 `roomInfo` / `roomUpdate` 实时高亮同步，当前值为默认 45s/90s 时显示「默认 Ns」态，非 waiting 禁用胶囊；错误消息回退到最近一次 roomInfo。
  - `app/public/login.html` + `app/public/js/auth.js`：4 张 `.picker-card` 新增 `.picker-live-badge` 胶囊；`openGamePicker` 在 `showGamePicker` 后通过 `authFetch('/api/lobby/summary')` 异步拉取（失败静默），按 待开桌数（`N 桌待开`）> 对弈中（`N 桌对弈中`）> 在线人数（`N 人在线`）优先级展示，全 0 隐藏不占位；深色/浅色/护眼/淡黄 4 主题对比度 7.76~10.09:1。
  - `app/public/js/board-panels.js` + `app/public/css/board-style.css`：局势卡底部新增默认 `hidden` 的 `.bp-eval-wrap`（6px 双色胜率条 + `AI 评估 · 黑 58% / 白 42%` / 象棋 `红/黑` 文案）并暴露 `updateEval(firstSideWinrate, visible)`（仅 `visible === true` 且为有限数字时展示，否则隐藏）；`turnTimeoutSec === 0` 时隐藏 `.bp-clock-time` / `.bp-clock-bar`，迷你条显示「不限时」，保留双方总用时。
  - 三款 `app/public/{go,gomoku,xiangqi}/js/game.js`：AI 提示 / 观战 `lastEval` 透传 `boardPanels.updateEval`；玩家落子 / Pass / 走子调用 `clearPlayerHintEval()` 自动隐藏提示胜率条（非观战），真人对局默认不显示、无评分 `null` 不报错；`syncTurnTimer` 在守卫前把 `turnTimeoutSec` / `turnDeadlineAt` 合并回 `gameState` 并 `refreshBoardPanels()`（返修 P2-1：重赛与观战开局首回合即显示所选倒计时，不再误显「不限时」）。
- **Task 4 代码卫生（55 条历史 ESLint Warnings 清零）**：`app/games/go/ai.js`、`app/games/go/index.js`、`app/games/gomoku/index.js`、`app/games/huolong/index.js`、`app/games/huolong/value-net.js`、`app/games/xiangqi/ai.js`、`app/games/xiangqi/index.js`、`app/scripts/collect-huolong-data.js`、`app/scripts/train-huolong-value.js` 清理未使用导入/死函数/死变量，未使用参数改 `_` 前缀；未改 `app/eslint.config.js`、无新增 `eslint-disable`、未改 `package.json` / 零新增依赖。
- **验收返修（审查修复，前端 4 文件）**：P2-1 三款 `game.js` `syncTurnTimer` 状态合并 + `refreshBoardPanels()`；P2-2 `board-style.css` 胜率条删除 `#e5e7eb/#1f2937/#b91c1c` 硬编码，改用主题变量 `--bp-eval-track` / `--bp-eval-red` / `--bp-black` / `--bp-red` + 内描边 `inset 0 0 0 1px var(--bp-border-strong)`（深色 `--bp-eval-track:#5f707d; --bp-eval-red:#ffc2c2`，浅色三主题 `#858585/#661010`），4 主题独立复算对比度：dark 黑白 3.52 / 象棋 3.35、light 黑白 5.12 / 象棋 3.46、eye 3.33、yellow 3.44（轨道 vs 面板 3.33~3.67，均 ≥ 3:1）；胜率条公平性与降级逻辑不变。
- **改动文件**：后端 15（`app/engines/{katago,pikafish,rapfi}/index.js`、`app/games/board-common.js`、`app/games/{go,gomoku,xiangqi}/index.js`、`app/games/go/ai.js`、`app/games/xiangqi/ai.js`、`app/games/huolong/{index,value-net}.js`、`app/server.js`、`app/scripts/{test-board-rules,collect-huolong-data,train-huolong-value}.js`）+ 前端 15（`app/public/replay.html`、`app/public/login.html`、`app/public/js/{replay,auth,board-panels}.js`、`app/public/css/board-style.css`、`app/public/{go,gomoku,xiangqi}/{room.html,js/room.js,js/game.js}`）+ `CHANGELOG.md`，共 31 文件；`docs/plan.md` 为过程文档提交前由 PM 删除。
- **验证结果**：`node --check` 三款 `game.js` exit 0；`npm run lint` exit 0（**0 errors，0 warnings**，55 条历史 warnings 清零）；`npm run check:gates` exit 0（4 红项通过，仅 1 条既有 DEBT `routes.js` 未被 test 引用）；`npm run test:rules` exit 0（通过 116 / 失败 0：攉龙 79 + 棋类 18 + SQLite 10 + 安全 11，含新增 2 条限时与胜率换算单测）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 72 / 失败 0，`/replay.html` 与三棋 room/game 页无溢出，0 未捕获异常）；`npm run verify` exit 0（通过 233 / 失败 0）。技术经理额外独立复核：引擎换算纯函数（rapfi `ev 300`→73 / `+M5`→99 / `-M5`→1、katago `winrate 0.58`→58 / `58.3%`→58.3、pikafish cp300→73 / mate3→99，无评分→null）；回放导出 16 项（SGF `;B[pd];W[dd];B[];W[aa]`、`RE[0]`、名称转义、`ss` 边界、五子棋 `1. 黑 H8  2. 白 I8`、象棋 `1. 红炮八平五   黑馬8进7` / `2. 红俥九进一`）；真实 WS/HTTP e2e（`/api/lobby/summary` 未登录 401、登录恰 3 聚合数字无隐私泄露；`setTimeControl` 30/0 广播双方 roomUpdate、999 回 `无效的限时选项`、开局后回 `对局开始后不可修改限时`；不限时开局 `turnTimeoutSec=0 / turnDeadlineAt=null`；五子棋 1 手认输后回放 `moves=[[7,7,1]]` 且导出 `总手数：1 / 1. 黑 H8`）；胜率条 4 主题对比度独立复算均 ≥3:1。

---

## [阶段 84.1] 棋类机器人异步竞态空指针修复 + 内置 AI 胜率兜底（胜率条真正可见）

- **背景与根因**：五子棋人机局 `scheduleBotMove` 在 `await rapfi.findBestMove(...)` 返回后与 `catch` 分支均未二次判空，机器人思考期间玩家认输/退房导致 `room.gameState = null` 后连续空指针并产生未处理 Promise 拒绝（围棋/象棋存在同款隐患）；同时围棋 KataGo `genmove` 不返回胜率、五子棋 Rapfi / 象棋 Pikafish 未产出 `ev`/`score` 时返回 `null`，前端 `evalWinrate` 始终为 `null` 导致胜率条被隐藏。
- **Task 1 后端（三款棋类异步竞态二次判空）**：
  - `app/games/{gomoku,go,xiangqi}/index.js`：`scheduleBotMove` 的 `setTimeout` 异步 IIFE 内记录 `expectedGs` / `expectedMoves`，`await` 返回后第一行与 `catch` 第一行统一二次守卫（`cur` 存在、`status === 'playing'`、`gameState === expectedGs`、`!winner`、`currentTurnIndex === idx`、`moveHistory.length === expectedMoves`）；三款外层 IIFE 补 `.catch(...)` 防 `UnhandledPromiseRejection`；三款 AI 提示 `await` 返回后补 `room/status/gameState` 守卫；象棋提示 IIFE 补 `.catch(...)`。
- **Task 2 后端（内置 `evaluateBoard` 胜率兜底）**：
  - `app/games/gomoku/ai.js` 补充导出 `evaluateBoard`；三款 `index.js` 统一 `scoreToWinratePct(score, scale)`（非有限值回 50，clamp ±20，结果取整并限制 1~99）。
  - 兜底换算：五子棋 `evaluateBoard(board, 1, false)` / 4000（黑方胜率）、围棋 `evaluateBoard(board, 1)` / 12（黑方胜率）、象棋 `evaluateBoard(board, 1)` / 300（按 `xiangqi/ai.js` `pieceColor` 口径数值 `1` = 红方，红方胜率）；初始盘面实测 五子棋 50% / 围棋 42% / 象棋 49%，均在 40~60。
  - 触发时机：AI 提示外部引擎有有效评分优先用外部引擎，否则用内置兜底并随提示下发、写回 `gs.lastEval`；开局（`startGame`）、每次落子（含围棋 Pass / 象棋走子）与悔棋后调用 `applyEvalFallback`，仅房间含 Bot 或观战者（`roomNeedsEval`）时刷新 `gs.lastEval = { firstSideWinrate, moveCount }`；外部引擎评分通过 `_engineEvalMove` 标记在下一手 `moveCount` 同步后继续生效（提示后落子仍有效）；纯真人无观战不额外计算、不外显。
  - `app/scripts/test-board-rules.js` 新增 2 条单测（棋类 18 → 20）：① 模拟 Rapfi 异步思考期间清空 `room.gameState` 不抛异常、不产生未处理拒绝；② 三款内置 `evaluateBoard` 兜底胜率在空盘/初始盘面为 40~60 的 1~99 整数。
- **Task 3 前端（胜率条渲染链路 + 人机局常驻 + 移动端简显）**：
  - `app/public/js/board-panels.js`：新增 `hintEvalMoveCount` 记录提示所在手数，同手 `updateState` 不再隐藏刚展示的提示胜率条，下一手 `moveCount` 变化后按规则收起；`updateState` 检测 `hasBot`（兼容 `isBot`/`is_bot`），当 `(meta.isSpectator || hasBot)` 且 `state.lastEval.firstSideWinrate` 为有限数字时常驻显示；纯真人局保持未点提示隐藏、点提示当手显示、落子隐藏；移动端迷你条新增 `.bp-mini-eval`（复用 `.bp-mini-info` + 内联 `margin-left:0`，未改 `board-style.css`），显示「AI 评估：黑/红 xx%」。
  - `app/public/{go,gomoku,xiangqi}/js/game.js`：`clearPlayerHintEval` 增加 `!hasBotInGame()`（人机局落子不清常驻评估）；提示文本追加「· AI 评估：黑/红 X%」（提示 toast/通知）；`updateEval` 透传保留。
- **改动文件**：后端 5（`app/games/gomoku/ai.js`、`app/games/{gomoku,go,xiangqi}/index.js`、`app/scripts/test-board-rules.js`）+ 前端 4（`app/public/js/board-panels.js`、`app/public/{go,gomoku,xiangqi}/js/game.js`）+ `CHANGELOG.md`，共 10 文件；`docs/plan.md` 为过程文档提交前由 PM 删除；零新增依赖，未改 `board-style.css`。
- **验证结果**：`node --check`（后端 4 + 前端 4 + test-board-rules，共 9 文件）exit 0；`npm run lint` exit 0（**0 errors，0 warnings**）；`npm run check:gates` exit 0（4 红项通过，1 条既有 DEBT `routes.js` 未变）；`npm run test:rules` exit 0（通过 120 / 失败 0：攉龙 79 + 棋类 20 + SQLite 10 + 安全 11，含新增 2 条 84.1 单测）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 72 / 失败 0，0 未捕获异常）；`npm run verify` exit 0（通过 233 / 失败 0）。技术经理独立复核：① 机器人思考瞬间（mock 150ms）真实 `resign` / `leaveRoom` 消息各 1 次 → 0 报错、0 未处理 Promise 拒绝、房间回 waiting / gameState=null；② 后端提示→落子 `lastEval` 延续（黑提示引擎 60% → 落子后 `moveCount 0→1` 保持 60%、标记清零；纯真人无观战再走一手不额外计算；白方提示引擎 60% → 黑方视角 40%）；③ 真 Chrome headless 1440×900 三棋抽检（五子棋人机初始 50/50、落子+机器人应手后 81/19 且 `lastEval.moveCount === moveCount`；围棋人机 42/58 初始；象棋人机 49/51 初始、提示 51/49；三棋点提示后 `refreshBoardPanels()` 同手刷新均不隐藏；五子棋纯真人未点隐藏→点提示显示→落子收起）；④ 375×812 五子棋人机迷你条显示「AI 评估：黑 50%」、纯真人点提示显示/落子收起，页面与 `.bp-mobile-inner` 均无水平溢出（scrollWidth 375 / 容器 341=341）。

---

## [阶段 84.2] 仅保留引擎真实胜率 + AI 提示陈旧结果修复 + KataGo 串行排队与超时 + 胜率条清理

- **背景与根因**：84.1 内置 `evaluateBoard` 胜率估算严重失真（围棋单子 99%、五子棋活二 95%/99%、象棋静态子力看不到杀棋），且与外部引擎口径混用；三款 AI 提示 `await` 后缺少局面未变校验，玩家抢先落子/重开新局后旧引擎结果会推送过时落点并覆盖 `lastEval`；KataGo `bestMove` 并发调用直接覆盖 `this._waiting`，且收到空 `=` 后超时回调因 `responseReceived` 标记失效，队列/请求可能永久挂起；前端同手数 `lastEval` 数字→`null` 时旧胜率条未清空。
- **Task 1 后端（下线内置 JS 胜率兜底 + 陈旧提示丢弃）**：
  - `app/games/{go,gomoku,xiangqi}/index.js`：删除 `scoreToWinratePct`、`computeBuiltinWinrate`、`roomNeedsEval`、`applyEvalFallback` 与 `evaluateBoard` 导入；开局 `lastEval: null`；仅外部引擎返回有限数字 `winratePct` 才写 `lastEval`，否则 `evalWinrate: null` 且不写；落子/弃权/悔棋后 `clearStaleEvalAfterMove` 按 `_engineEvalMove !== len` 清 `lastEval = null`。
  - 三款提示 `handleRequestAiHint` / `handleHint` 在 `await` 前记录 `expectedGs / expectedMoves / expectedColor`，`await` 后首行统一校验 `cur` 状态、`curGs === expectedGs`、手数、当前方、`winner`，陈旧结果直接丢弃（不推送 `aiHint` / `hint`、不覆盖 `lastEval`）；象棋 `expectedColor` 按源码数值 `1/2` 比较；84.1 `scheduleBotMove` 二次判空守卫保留。
  - `app/games/gomoku/ai.js`：`module.exports` 移除 `evaluateBoard` 导出（内部搜索仍保留）。
  - 机器人引擎评分保留：`scheduleBotMove` 将外部引擎 `winratePct` 归一化为 `pendingEval` 传入 `handlePlaceStone` / `handleMove`，落子后由 `applyMoveEvalAfterMove` 以新 `len` 写 `lastEval = { firstSideWinrate, moveCount: newLen }` 并设 `_engineEvalMove = newLen` 再广播；无 `pendingEval` 走 `clearStaleEvalAfterMove`；围棋 PASS 分支同样支持；人类下一手后清空。
- **Task 2 后端（KataGo 串行队列与超时）**：
  - `app/engines/katago/index.js`：`KataGoProcess.bestMove` 用 `this._queue` Promise 串行链（`next.catch(() => {})` 保持队列继续），并发请求不再覆盖 `this._waiting`；`finally` 清理超时定时器并恢复 `origWaiting`；超时回调改为 `!settled` 即 `finish(null)`（移除 `responseReceived` 限制），空 `=` 等待下一行期间超时也会 settle 并放行后续请求；导出 `KataGoProcess` 供单测；清理行尾空白。
- **Task 3 后端（回归单测）**：
  - `app/scripts/test-board-rules.js`：删除旧内置 `evaluateBoard` 兜底测试与本地 `scoreToWinratePct`，保留 `pikafish.scoreToWinratePct` 与 84.1 竞态空指针测试；新增 5 条（棋类 20 → 24）：无引擎不造假（三款开局/落子 `lastEval = null`、提示 `evalWinrate = null`）、陈旧提示丢弃（延迟引擎返回不推送且不覆盖 `lastEval`）、KataGo 并发排队（两次并发各自正确响应）、机器人引擎胜率保留（三款机器人落子广播 `lastEval` 且 `moveCount === 新 len`，人类下一手清空）、KataGo 空 `=` 超时（返回 null，排队第二请求正常完成）。
- **Task 4 前端（null 胜率干净隐藏）**：
  - `app/public/js/board-panels.js`：`hideEvalBar` 清空 `evalText`、`evalFill.width = '0%'`、迷你条文本并隐藏；`updateState` 常驻分支直接 `showEvalBar(lastEval.firstSideWinrate)`（不写 `hintEvalMoveCount`）；`!state || state.winner` 清 `hintEvalMoveCount / hintEvalStateRef` 并隐藏；`updateEval` 提示路径写 `hintEvalMoveCount` + `hintEvalStateRef`，同手刷新保留提示胜率、开局 0 手新局（state 引用变化）收起；`updateEval(null, true)` 不抛错并清空。
- **Task 5 文档与验收**：
  - `AGENTS.md` 长期记忆区追加 owner 确认：登录仅接受 bcrypt 加盐哈希（`$2a$/$2b$/$2y$`），不恢复 legacy 无盐 SHA-256，旧 SHA-256 账号需重置密码。
  - `CHANGELOG.md` 记录阶段 84.2。
- **验收返修（技术经理首轮打回）**：P0-1 机器人引擎评分落子前写入后被自身落子清空 → `pendingEval` + `applyMoveEvalAfterMove` 保留到落子后新 `len`；P0-2 前端 `updateState` 常驻分支误走 `updateEval` 写 `hintEvalMoveCount` 导致同手数 `lastEval` 数字→null 残留 → 常驻直接 `showEvalBar` + `hintEvalStateRef`；P1-1 KataGo 空 `=` 后超时失效队列卡死 → 超时 `!settled` 即 `finish(null)`；P2-1 行尾空白清理。
- **改动文件**：后端 6（`app/games/{go,gomoku,xiangqi}/index.js`、`app/games/gomoku/ai.js`、`app/engines/katago/index.js`、`app/scripts/test-board-rules.js`）+ 前端 1（`app/public/js/board-panels.js`）+ `AGENTS.md` + `CHANGELOG.md`，共 9 文件；`docs/plan.md` 为过程文档提交前由 PM 删除；根目录 `pack_for_ai.bat` 外部未跟踪文件排除；零新增依赖。
- **验证结果**：`node --check` 7 个改动 JS 文件 exit 0；`npm run lint` exit 0（0 errors / 0 warnings）；`npm run check:gates` exit 0（3 红项通过，1 条既有 DEBT `routes.js` 7/8 引用未变）；`npm run test:rules` exit 0（通过 124 / 失败 0：攉龙 79 + 棋类 24 + SQLite 10 + 安全 11，含新增 5 条 84.2 回归）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 72 / 失败 0，0 未捕获异常）；`npm run verify` exit 0（通过 233 / 失败 0）；`npm audit --omit=dev` exit 0（0 漏洞）；`git diff --check` exit 0。技术经理独立复核：① 三款 mock 机器人引擎返回 `winratePct` 80/70/60 → 落子广播 `lastEval` 分别为 20/2、30/2、40/2，人类下一手后 `lastEval = null`；② 三款提示引擎返回 60/65/55、三款陈旧提示丢弃、KataGo 并发排队/抛错后队列继续/空 `=` 超时后队列继续均通过；③ 真 Chrome BoardPanels：`lastEval` 62→null 同手数 hidden / text='' / fill=0% / mini 清空 / 无 % 残留；同手 hint 37% 保护与下一手收起；开局 hint 80% 后新局 0 手收起；人机 `lastEval` 38 与观战 64 常驻；winner 隐藏清空；`updateEval(null, true)` 不抛错。

---

## [阶段 84.3] KataGo 热修：J 列坐标编码修复 + GTP 命令 ID 防串台 + pass 重放/非法坐标兜底 + 无 ID `?` 回包显式失败

- **背景与根因**：实机日志出现 `[KataGo] 结果: D14 (470ms)` 后紧接 `[KataGo] 结果: D14 (34ms)` 的响应串台与 `[KataGo] 结果: ?NaN (0ms)`。根因三点：① `coordToGtp` 第 9 列（内部 `col=8`）判断写成 `col > 8`，被编码成非法 `I` 列（GTP 跳过 I），KataGo 回 `? Could not parse vertex` 后错位回包被 `gtpToCoord` 直接 `charCodeAt/parseInt` 算出 `NaN`；② `gtpToCoord` 无格式/边界校验，`?NaN`/`I10`/越界等非法文本会产出 `NaN` 坐标；③ `genmove` 无命令 ID，`clear_board`/`boardsize`/`play` 的 `=` 历史回包会被误当 `genmove` 结果（0ms/几十 ms 串台），且 `pass` 历史被拼成 `play black ?NaN`；另历史重放阶段无 ID 的 `?` 回包原被静默跳过，棋盘失步被掩盖。
- **修复（`app/engines/katago/index.js`）**：
  - **P0 第 9 列编码**：`coordToGtp` 改为 `const actualCol = col >= 8 ? col + 1 : col;`（0..7→A..H、8..18→J..T；`coordToGtp(0,8)='J19'`、`coordToGtp(9,8)='J10'`、`gtpToCoord('J10')={row:9,col:8}`）；开头校验 `Number.isInteger` 与 0..18 越界，非法/越界返回 `'pass'`（绝不产出 `?NaN`）。
  - **`gtpToCoord` 严格校验**：trim + 大写归一，`PASS/RESIGN` 返回 null，正则 `^[A-HJ-T](1[0-9]|[1-9])$` 拒绝 `I` 列与越界/杂文本，并按 `BOARD_SIZE` 做行列边界校验（`gtpToCoord('?NaN')/('I10')/('A20')/('pass')` 均为 null，`R16` → `{row:3,col:16}`）。
  - **`pass` 重放**：`bestMove` 历史重放、`setupBoard` 与 `movesToGtp` 遇 `m.pass || !Number.isInteger(m.row) || !Number.isInteger(m.col)` 统一发 `play <color> pass`，不再拼 `?NaN`。
  - **GTP 命令 ID 防串台**：构造器新增 `this._cmdSeq = 0`；`genmove` 改为 `${id} genmove ${side}`（递增 ID），回包按 `^([=?])<id>(?:\s+(.*))?$` 对号入座：无 ID 的 `=`/旧 ID 残留回包跳过；`=<id> <coord>` 经严格解析结算；`=<id>` 空体转 `waitingForMove` 读下一行落子；`?<id> ...` 记录错误并 `finish(null)`；结果日志仅在 `result && Number.isInteger(result.row) && Number.isInteger(result.col)` 时打印（非法坐标仅打印「计算失败」）；`finish` 清理定时器并置 `_waiting = null`，`finally` 清理超时定时器并恢复 `origWaiting`；超时 `!settled` 即 `finish(null)` 放行队列。
  - **P2 无 ID `?` 回包**：等待 `genmove` 响应期间收到无 ID 的 `?`（如 `? Could not parse vertex` / `? unknown command`，排除旧 ID `?数字` 历史残留）不再静默跳过，改为 `console.error('[KataGo] 历史重放 GTP 错误: ...')` 并 `finish(null)`，让本次 `bestMove` 返回 null 回退内置 AI，避免棋盘失步被静默掩盖；带旧 ID 的 `?数字` 残留仍按历史回包跳过；`module.exports` 导出 `gtpToCoord` / `coordToGtp` 供单测复用。
- **单测（`app/scripts/test-board-rules.js`，棋类 24 → 26）**：
  - 既有 mock 用例适配带 ID 协议（`1 genmove`、`=1 D4` 等，计数改为 `includes(' genmove ')`）。
  - 新增「KataGo 坐标与 pass 边界」：`gtpToCoord` 非法输入（`?NaN`/`I10`/`A20`/`A0`/`U1`/`pass`/`PASS`/`resign`/空串）全部 null、`R16` 合法；`coordToGtp` 非法/越界返回 `'pass'`；断言 `coordToGtp(0,8)='J19'`、`coordToGtp(9,8)='J10'`、`gtpToCoord('J10')={row:9,col:8}` 与 `H10/K10` 边界；19×19 共 361 交叉点全量 `coordToGtp → gtpToCoord` 往返一致、不含非法 `I` 列、不为 `pass`。
  - 新增「KataGo GTP 命令 ID 防串台」：历史含 `{pass:true}` 与普通落子时发送 `play black pass` / `play white D16` 且无 `?NaN/undefined/NaN`；连发两次 `bestMove` 模拟残留 `=`/`= `/`= D14` 不提前结算，`=1 D15` 精准返回 D15、`=2 E15` 精准返回 E15 不串台；无 ID `? unknown command` 时 `bestMove` 返回 null 且 `_waiting` 归 null。
- **改动文件**：`app/engines/katago/index.js`、`app/scripts/test-board-rules.js`、`CHANGELOG.md`（本条目），共 3 文件；`docs/plan.md` 为过程文档提交前由 PM 删除；根目录 `pack_for_ai.bat` 外部未跟踪文件排除；零新增依赖（`package.json` 未改）。
- **验证结果**：`node --check app/engines/katago/index.js`、`node --check app/scripts/test-board-rules.js`、`git diff --check` 均 exit 0；`npm run lint` exit 0（**0 errors / 0 warnings**，零输出）；`npm run check:gates` exit 0（3 红项通过，仅既有 DEBT `routes.js` 7/8 引用未变）；`npm run test:rules` exit 0（通过 **126** / 失败 0：攉龙 79 + 棋类 **26** + SQLite 10 + 安全 11，含新增 2 条与 361/361 往返）；`npm run verify` exit 0（通过 233 / 失败 0）；`npm audit --omit=dev` exit 0（found 0 vulnerabilities）。**技术经理实机复测（KataGo v1.19.0 `katago.exe` + `b10c384h6nbttflrs.bin`，OpenCL gfx1100 真实 GTP 进程）**：① 引擎直连 17 次 `genmove`（含 J 列/pass 历史重放发出 `play black J10` / `play white J19` / `play black J1` / `play white pass` / `play black D15` 后 `1 genmove white` 正常返回 D4；16 轮循环含 1 次注入 pass 与 1 次 `Promise.all` 连点双请求）共 17 条结果日志，最短 31ms / 最长 701ms，0 条 0ms、0 次 `?NaN`、0 次 `? Could not parse vertex`、0 次 GTP/历史重放错误、0 次「计算失败」；② WS 实机对局（临时 DB + 真实服务器 + 2 个 VIP 账号各开一局围棋人机、双房间机器人并发思考）：A 局 16 手（含 1 次 pass、J 列 J10/J4/J16/J11/J9）与 B 局 10 手（含 4 手 J 列）全部成功同步，服务端 KataGo 结果 14 条（70~730ms），0 次 `?NaN`、0 次 `? Could not parse vertex`、0 次 GTP/历史重放错误、0 次「计算失败」、0 次机器人落子失败/异常、0 条 0ms、0 条非法坐标；连点两次 AI 提示返回 1 次 `aiHint`（`(3,3)`、`source='katago'`）+ 1 次「AI 正在思考中，请稍候」拦截。
- **风险/待办**：无；历史重放阶段无 ID 的 `?` 回包现按失败返回 null 回退内置 AI（不再静默继续），属预期防失步行为；`genmove` 命令 ID 为 KataGo GTP 标准扩展，已实机验证兼容 v1.19.0。

---

## [阶段 85] 仿阿Q围棋核心分析：KataGo 候选点/实时胜率与目差/手数显示/复盘胜率曲线/变化树试下

- **背景**：在阶段 84.3 的 KataGo 命令 ID 同步与严格坐标校验基础上，补齐专业围棋分析能力：KataGo `kata-analyze` Top-K 候选点、胜率与目差展示、全局手数显示模式、复盘 SVG 胜率曲线与支线试下变化树；全程零新增依赖、只展示外部引擎真实 `winrate`/`scoreLead`，引擎不可用/超时返回 `null`/空数组并隐藏对应 UI，严禁 JS 启发式兜底。
- **后端**：
  - **`app/engines/katago/index.js`**：新增纯函数 `parseKataAnalyzeLine(line, maxCandidates=5)`（按 `info move` 多片段解析、`gtpToCoord` 严格过滤非法坐标/pass、winrate 归一 0–100 保留 1 位、scoreLead 保留 1 位、按 `order` 升序/无 `order` 按 `visits` 降序截断、解析 `pv`）；`KataGoProcess.analyzePosition(board, color, moveHistory, options)` 复用 `this._queue` 串行与 `this._cmdSeq` 递增 ID，重放历史后发送 `${id} kata-analyze ${side} 20`，按真机协议处理 `=<id>` 命令确认 ack（不提前结束、不提前中断），收到首条有效 `info move` 或达到 `maxTimeMs` 后发送 `\n` 中断并等待空行/`=<id>` 收尾，中断后残余 `info move` 不覆盖已解析候选，`?` 错误/超时/引擎未就绪返回 `null`，`finally` 清理定时器并恢复 `_waiting`；`EnginePool` 与 `module.exports` 导出 `analyzePosition`/`parseKataAnalyzeLine`；保留 84.2/84.3 的队列、命令 ID、J 列坐标与空 `=` 超时防线。
  - **`app/games/go/index.js`**：`gs.evalHistory` 记录 `{ moveCount, firstSideWinrate, scoreLead }`，`setEvalFromEngine` 收到真实引擎值时按 `moveCount` 去重写入/更新，`scoreLead` 换算为黑方视角；数子/认输路径经 `recordGoMatch`/`buildGoReplayPayload` 把 `evalHistory` 写入 `replay.evalHistory`；新增 WS `requestAnalysis`：仅人机局/观战席/对局结束后允许，纯人人对局进行中返回 `人人对局进行中暂不开放实时候选点分析`，复用 `expectedGs/expectedMoves/expectedColor/expectedWinner` 丢弃过期回包，候选点 `winratePct`/`scoreLead` 统一换算为黑方视角回 `aiAnalysis`，引擎不可用返回 `candidates:[]` 与 `null` 字段、无 JS 兜底；`startGame` 增加进行中守卫。
  - **`app/games/board-common.js`**：观战消息白名单新增 `requestAnalysis`（观战者 `ws.roomId` 已指向房间，直达围棋分析处理器）；新增 `scheduleBoardStart(roomId, room, delay)` 统一 `handleAddBotToSeat`(500ms) 与 `handleReady`(800ms) 的开局定时器（`room._startTimer` 已存在不重复排程、回调二次校验 `status === 'playing' && gameState` 直接返回、`resetRoomPlayers` 清理定时器）；`buildBoardReplayPayload` 的 go 分支合并 `room.gameState.evalHistory`（无/空不新增字段），覆盖超时判负、协商和棋等结束路径。
  - **`app/scripts/test-board-rules.js`**：新增 5 组用例（棋类 26 → 31）：① `parseKataAnalyzeLine` 多候选排序/精度/截断 + mock GTP 串行/中断/超时；② 脏数据与非法坐标过滤（`?NaN`/`Z99`/`I10`/pass）；③ 复盘曲线 `evalHistory` 缺失/null 安全跳过、恶手阈值 `>=10%`、`requestAnalysis` 黑方视角与 `moveCount` 去重；④ KataGo ack 协议（先 `=1` 再 `info move`、残余行不覆盖、后续 genmove 不被旧 ID 残留污染）；⑤ 阶段 85 返修回归（观战 `requestAnalysis` 白名单、超时/和棋 `replay.evalHistory` 全路径落盘、双 `startGame` 去重）。
- **前端**：
  - **`app/public/js/board-visuals.js`**：`DEFAULT_PREFS` 新增 `moveNumberMode: 'none'`（`none|last1|last10|all`），读写归一化与 `savePrefs` 支持；样式浮层新增「手数显示」分段按钮（不显示/仅最后/近10手/全部），点击写 `localStorage` 并触发 `onChange`；导出 `normalizeMoveNumberMode`/`shouldShowMoveNumber`/`drawMoveNumber`（黑子白字、白子黑字）。
  - **`app/public/go/js/game.js`**：新增 `aiCandidates`/`showAiOverlay`/`lastScoreLead`/手数缓存；动态注入 `#aiOverlayBtn`（隐藏/显示 AI 点位，不改胜率条）与 `#aiAnalysisBtn`（发送 `requestAnalysis`）；`drawAiCandidates` 首选翠绿、次选蓝/橙/灰圆圈并显示胜率与目差文字；`.bp-eval-wrap` 内新增 `#goScoreLead` 目差标签；WS 处理 `aiAnalysis`、错误重置按钮；落子/Pass/新局清空候选与提示标记；手数按全局模式绘制并与最后一手标记互斥。
  - **`app/public/replay.html` & `app/public/js/replay.js`**：新增 `window.ReplayEvalUtils`（`BAD_MOVE_THRESHOLD=10`、`normalizeEvalHistory`、`buildEvalPoints`、`findBadMoves`、`isBadMove`、`stepFromChartClick`，兼容 Node `require`/`module.exports` 与浏览器 `window`，无 DOM 时无副作用）；复盘页新增 `#replayEvalWrap`/`#replayEvalChart`（640×160 SVG 折线，仅围棋且有效点 `>=2` 显示；50% 虚线、当前手竖线、`|Δ|>=10%` 红点、点击按比例 `goToStep` 跳转）与 `#replayTrialTree` + 试下模式/撤销一手/回到主线按钮；试下模式用独立 `trialBoard/trialBranch` 复制快照落子（基础提子、禁自杀、防重复占点），不改主谱，变化树缩进列出主线根与支线节点、可点击回跳，回到主线恢复主谱原步骤；手数模式复用 `BoardVisuals` 并在复盘页工具栏/浮层双向同步。
- **验收返修（技术经理首轮打回 → 后端返修）**：
  - **P0**：`analyzePosition` 原先将真机 `kata-analyze` 的 `=<id>` 命令确认误判为终态回包导致真实引擎永远返回 `null` 且不中断分析、残留 `info move` 污染后续请求 → 改为 ack 阶段忽略 `=<id>`、仅 `interruptSent` 后按空行/`=<id>` 收尾，并补 ack 协议单测。
  - **P1**：`board-common.js` 观战消息白名单缺少 `requestAnalysis`，观战点击候选点被拦截 → 白名单加入 `requestAnalysis`。
  - **P2-1**：超时判负/协商和棋走 `recordBoardMatch` 未写 `evalHistory` → `buildBoardReplayPayload` go 分支合并 `gameState.evalHistory`。
  - **P2-2**：添加机器人 500ms 与准备 800ms 两个定时器重复触发 `startGame` 导致双 `gameStarted` 与在途分析被过时守卫丢弃 → 统一 `scheduleBoardStart` 去重 + `go startGame` 进行中守卫 + 单测。
- **改动文件**：后端 4（`app/engines/katago/index.js`、`app/games/board-common.js`、`app/games/go/index.js`、`app/scripts/test-board-rules.js`）+ 前端 4（`app/public/js/board-visuals.js`、`app/public/go/js/game.js`、`app/public/replay.html`、`app/public/js/replay.js`）+ `CHANGELOG.md`，共 9 文件；`docs/plan.md` 为过程文档提交前由 PM 删除；根目录 `pack_for_ai.bat` 外部未跟踪文件排除；零新增依赖（`package.json` 未改）。
- **验证结果**：`node --check` 7 个改动 JS 文件 exit 0；`git diff --check` exit 0；`npm run lint` exit 0（**0 errors / 0 warnings**）；`npm run check:gates` exit 0（3 红项通过，仅既有 DEBT `routes.js` 7/8 引用未变）；`npm run test:rules` exit 0（通过 **131** / 失败 0：攉龙 79 + 棋类 **31** + SQLite 10 + 安全 11）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 **72 / 失败 0**）；`npm run verify` exit 0（通过 **233 / 失败 0**）。**技术经理实机复测（KataGo v1.19.0 `katago.exe` + `b10c384h6nbttflrs.bin`，OpenCL gfx1100）**：① 引擎直连 9 次 `analyzePosition`：首次含启动 3263ms 返回 5 候选（黑空盘 R16 36.3% / -0.9），后续 220–255ms 返回 5/3 候选无残留（D16 后白方首选 Q4 63.4% / +0.8）；`maxTimeMs=1` 超时返回 `null`，随后 249ms 正常返回 3 候选；`Promise.all` 并发 analyze+genmove 排队互不污染，genmove 462ms/290ms 正常；② 真实服务器 WS 冒烟 17/17 通过（临时 DB）：人机局快速添加机器人+准备仅 1 次 `gameStarted`；第 0 手 `requestAnalysis` 513ms 返回 5 候选（黑 36.3% / -0.9），重复请求去重更新，D16+机器人应手后第 2 手 237ms 返回 5 候选（36.4% / -0.8），观战席返回 5 候选（36.4% / -0.8）；认输后 `/api/records/:id/replay` 的 `evalHistory` 为 2 条 `{moveCount:0/2}` 且 `moves=[[3,3,1],[15,3,2]]`；纯人人局进行中玩家被拦截提示且 0 泄露，观战席分析返回 5 候选并按黑方视角换算（moveCount 1，36.3% / -0.8），随后认输 `evalHistory` 落盘 1 条；未请求分析的对局 replay 不含 `evalHistory` 字段；③ 真 Chrome 端到端 11/11 通过：真实页面对人机局点击「分析候选点」5 候选（R16 36.5% / -0.9）＋胜率条 `黑 37% / 白 63%`＋目差 `白 +0.9 目`；点「隐藏 AI 点位」画布回到基线且胜率条/目差保留；落子 D16 机器人应手 Q4 后再次分析 5 候选（Q16 36.3% / -0.8）；认输点击复盘进入 `/replay.html?id=1`，SVG 曲线 2 点渲染且信息 `第 2 手 · 黑方胜率 36% · 白 +0.8 目`，0 未捕获异常；④ 前端独立 UI 冒烟 26/26 通过（种子 `evalHistory` 曲线/恶手红点坐标/点击跳步/试下 4 手→撤销→另下新分支→回到主线画布与主谱完全一致/手数四档同步与刷新保留/375px 曲线+变化树展开无溢出/合成 5 候选圆圈与空结果隐藏无假胜率）。
- **风险/待办**：无阻断项；试下模式仅实现基础提子与防重复占点（未实现打劫/超级劫），胜率曲线第二纵轴目差折线未绘制（目差在曲线 info/title 与对局页目差标签展示）；零手认输对局不生成棋谱为既有行为；`docs/plan.md` 由 PM 提交前删除，验收通过后仅 push `anti` 不合并 `main`。

---

## [阶段 86] 持续 AI 候选点分析、去重按钮、PV 悬停变化图与复盘联动

- **背景**：阶段 85 的「分析候选点」每次落子即清空且与「AI 点位」显隐开关功能重叠；本阶段重构为单一持续「AI 分析」开关，补充悬停候选点 1–6 手 PV 变化虚影、复盘/试下模式持续分析（`POST /api/go/analyze`）与「上一恶手 / 下一恶手」跳转。全程零新增依赖、仅展示 KataGo 返回的真实 `winratePct` / `scoreLead` / `candidates`，引擎不可用/异常返回 `null`/空数组并静默隐藏，严禁 JS 启发式兜底。
- **后端**：
  - **`app/engines/katago/index.js`**：新增纯函数 `validateGoAnalyzeRequest(body)` 并导出：最大 500 手、`currentColor` 与每手 `color` 仅 1|2、`row`/`col` 为 0..18 整数（复用 `BOARD_SIZE`）、`pass` 仅布尔值且 `pass:true` 时忽略坐标并规范化为 `row:null,col:null`；`analyzePosition(null, color, moveHistory, {maxCandidates:5,maxTimeMs:800})` 沿用 `clear_board` / `boardsize` / 逐手 `play` 重放（pass 发 `play <color> pass`）、`this._queue` 串行与 `this._cmdSeq` 递增 ID，不改 `analyzePosition` 既有实现。
  - **`app/server.js`**：新增 `POST /api/go/analyze`：未登录 401 `{ok:false,message}`；非法入参 400；按用户名 500ms 节流，命中返回 429 `{ok:false,message}`（`Map` 超 500 条清理过期槽）；调用 `analyzePosition(null, currentColor, moves, {maxCandidates:5,maxTimeMs:800})`；候选与 `evalWinrate`/`scoreLead` 统一换算为黑方视角（`currentColor===2` 时 `100-v` / `-v`），保留 1 位小数并归一 `-0`；引擎不可用或异常返回 200 `{ok:true,evalWinrate:null,scoreLead:null,candidates:[],source:null}`，不伪造任何胜率。
  - **`app/scripts/test-board-rules.js`**：新增 2 条用例（棋类 31→33）：① `gtpToCoord` 跳过 I 列（`J4→col=8`、`H4→col=7`、`I4→null`、`coordToGtp(15,8)='J4'`）与 `board-visuals.js` 的 `truncatePv` 6 手上限边界（空/null/5/6/8 手）；② `validateGoAnalyzeRequest` 合法请求（含空盘、500 手边界、pass 无坐标）与 22 例非法入参（非法 color/currentColor/坐标越界/小数/字符串/NaN/pass 非布尔/501 手/非对象等）逐项拒绝。
- **前端**：
  - **`app/public/js/board-visuals.js`**：新增 `MAX_PV_MOVES=6`、`parseGtpCoord`（A–T 跳过 I、GTP 行号转内部 row、非法坐标返回 null）、`truncatePv`、`parsePvMoves`、`drawPvVariation(ctx, pvMoves, startColor, cellToPixel, radius, boardState)`：按落子方交替黑/白、`globalAlpha=0.72`、序号 1..6（黑子白字/白子黑字）、已占点跳过；导出到 `window.BoardVisuals` 并补 CommonJS `module.exports` 兼容（不改变浏览器全局用法）。
  - **`app/public/go/js/game.js`**：移除 `showAiOverlay` / `#aiOverlayBtn` / `updateOverlayButton`，仅注入单一 `#aiAnalysisBtn` 持续开关（`开启 AI 分析` / `关闭 AI 分析` / `AI 分析中...`，`aria-pressed`/`active` 同步；`game.html` 未改）；状态机维护 `aiAnalysisEnabled`、`aiCandidates`、`analysisInFlightMoveCount`、`analysisTimer`、`analysisRequestedMoveCount`、`analysisResultMoveCount`、`hoveredCandidate`；开启立即 `scheduleAutoAnalysis`；`applyState` 手数变化时清旧候选/悬停/分数条，人机局仅人类回合 120ms 防抖、观战 150ms 防抖并同手去重，Bot 回合不请求；终局清空、新局/`gameStarted` 重置关闭；`handleAnalysisError` 匹配人人对局/未进入房间/房间不存在/对局未进行中等错误时回弹关闭并清候选提示；关闭清定时器/候选/悬停/分数条并 `drawBoard`，延迟 `aiAnalysis` 回包检测 `!aiAnalysisEnabled` 丢弃；`mousemove` 命中候选点设置 `hoveredCandidate` 并在 `drawBoard` 叠加 `BoardVisuals.drawPvVariation`，移出恢复；移动端不修改点击逻辑。
  - **`app/public/replay.html`**：新增仅围棋复盘显示的 `#btnAiAnalysis`（`aria-pressed` 初始 false）与胜率曲线头部 `#btnPrevBlunder` / `#btnNextBlunder`（默认 hidden，有 `>=10%` 恶手时显示），新增 `.replay-eval-nav` / `.replay-btn-sm` 轻量样式（无新增硬编码主题色）。
  - **`app/public/js/replay.js`**：复盘/试下持续分析：`currentStep` 变化、试下落子/撤销/切分支深度 200ms 防抖调用 `POST /api/go/analyze`；`buildGoAnalyzePayload` 合并主线截至当前手（含 pass `[-1,-1,color]` 规范化）+ 试下支线，`currentColor` 按合并手数奇偶 1|2，颜色取真实步/支线轮转；递增 `analysisSeq` 丢弃过期响应、`AbortController` 取消在途请求、`lastAnalysisKey` 去重、关闭清圆圈/停请求/中止；HTTP/网络失败与空结果静默隐藏无假胜率；候选圆圈 + PV 悬停复用 `BoardVisuals.drawPvVariation`（试下按 `trialNextColor`）；`updateBlunderButtons` / `jumpBlunder` 基于既有 `evalPointsCache`（`bad` 即 `|Δ|>=10%`）驱动上一/下一恶手跳转；`showError` 隐藏 AI/恶手按钮并清空状态。
- **改动文件**：后端 3（`app/engines/katago/index.js`、`app/server.js`、`app/scripts/test-board-rules.js`）+ 前端 4（`app/public/js/board-visuals.js`、`app/public/go/js/game.js`、`app/public/replay.html`、`app/public/js/replay.js`）+ `CHANGELOG.md`（本条目），共 8 文件；`app/public/go/game.html` 未改（按钮由 `game.js` 注入，DOM 核验 `#aiOverlayBtn=0` / `#aiAnalysisBtn=1` / 页面无「AI 点位」文案，全仓无 `showAiOverlay`/`aiOverlayBtn` 残留）；`docs/plan.md` 为过程文档提交前由 PM 删除；根目录 `pack_for_ai.bat` 外部未跟踪文件排除；零新增依赖（`package.json` 未改）。
- **验证结果**：`node --check` 6 个改动 JS 文件 exit 0；`git diff --check` exit 0；`npm run lint` exit 0（**0 errors / 0 warnings**，零输出）；`npm run check:gates` exit 0（3 红项通过，仅既有 DEBT `routes.js` 7/8 引用未变）；`npm run test:rules` exit 0（通过 **133** / 失败 0：攉龙 79 + 棋类 **33** + SQLite 10 + 安全 11，含新增 2 条且棋盘坐标/PV 截断走真实 `board-visuals.js` 导出断言）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 **72 / 失败 0**，0 未捕获 JS 异常）；`npm run verify` exit 0（通过 **233 / 失败 0**）；`npm audit --omit=dev` exit 0（found 0 vulnerabilities）。**技术经理真机验收（KataGo v1.19.0 `katago.exe` + `b10c384h6nbttflrs.bin`，OpenCL gfx1100）**：① 真实服务器 HTTP 冒烟 **17/17**（临时 DB）：未登录 401；8 类非法入参均 400；空盘 200 返回 5 候选（`evalWinrate≈36.x` / `scoreLead=-0.9`，首调含预热 6511ms）；黑 D16 后白方行棋 200 返回 `evalWinrate=36.5` / `scoreLead=-0.8`（与直连引擎原始白方视角 `63.5 / +0.8` 严格互逆，确认黑方视角换算正确）；pass 历史重放 200 返回 5 候选；同用户并发请求 200 + 429 `{ok:false,message:'分析过于频繁，请稍后再试'}`，650ms 后恢复 200；双用户并发各自 200（36.7 / 36.6）互不干扰；`KATAGO_ENABLED=0` 关闭引擎时返回 200 `{ok:true,evalWinrate:null,scoreLead:null,candidates:[],source:null}`。② 引擎直连 `_queue` 串行冒烟：`analyzePosition(null,1,[])` + `findBestMove` + `analyzePosition(null,2,D16后)` 三并发全部有效（genmove 返回 R16 512ms；两分析分别 36.5/-0.9 与 63.5/+0.8，无串台残留）。③ 真 Chrome 1280×900 端到端 **35/35**（0 未捕获 JS 异常）：对局页工具栏无「AI 点位」且仅 1 个 `#aiAnalysisBtn`；开启后立即 5 候选（黑方视角 36.1% / -0.9），候选圆圈绘制（绿像素 259），同手仅请求 1 次；悬停候选叠加 PV（`drawPvVariation` 调用 1 次，pv 3 手，`startColor=1`，画布 hash 变化），移出画布 hash 精确还原且不再叠加；人类 pass 后 Bot 应手 474ms 期间 0 次 `requestAnalysis`，人类回合 123ms 后自动刷新 moveCount=2 的 5 候选；二次落子 Bot 回合仍 0 请求、人类回合自动刷新 moveCount=4；手动关闭候选绿像素归 0、按钮回「开启 AI 分析」；重开后在请求发出即关闭，延迟 `aiAnalysis(moveCount=2)` 回包被丢弃（绿像素 0、PV 不增、按钮保持关闭）；认输棋谱 `moves=4`、`evalHistory=[{0:36.1/-0.9},{2:0.4/-14.6},{4:0.3/-16.6}]`、恶手 `[2]`；复盘页仅围棋显示 AI 开关/恶手按钮及胜率曲线，「下一恶手」`0→2`、「上一恶手」`4→2` 准确；复盘第 2 手开启分析真机 200 返回 5 候选（0.4 / -14.7，候选 PV 5 手），请求 `moves=[pass黑, 白(row15,col2)]`、`currentColor=1` 黑白交替正确；悬停候选 PV `startColor=1` 且移出恢复；试下支线点击 `(9,10)` 黑后合并请求 `moves=3`、`currentColor=2`，真机 200 返回 5 候选（0.3 / -16.5），悬停 `startColor=2`；复盘关闭后候选绿像素 0 且切步不再发请求；纯人人对局进行中开启被服务端「人人对局进行中暂不开放实时候选点分析」拦截，按钮回弹 false、通知提示、0 候选泄露。④ 启发式兜底 grep：`app/server.js`/`app/engines/katago/index.js`/`game.js`/`replay.js`/`board-visuals.js` 无任何硬编码/随机/启发式胜率命中，仅透传引擎真实字段。
- **风险/待办**：无 P0/P1 阻断项。P2 建议（不影响本阶段验收）：① `app/public/js/replay.js` 在 `currentStep`/试下局面变化时未即时清空上一局面 `aiCandidates`，旧候选会在 200ms 防抖 + 引擎返回前短暂叠加在新棋盘上（建议按分析 key 清空或仅绘制与当前 key 匹配的结果）；② `app/public/go/js/game.js` 持续分析请求无独立超时看门狗（阶段 85 的 8s 重置已随状态机移除），当前服务端所有分支均会回包 `aiAnalysis`/`error`，若未来出现静默丢包会停留「AI 分析中...」直至手动关闭或手数变化（可选加 ~10s 超时复位）；试下模式仍沿用阶段 85 既有基础提子实现（未实现打劫/超级劫）；`docs/plan.md` 由 PM 提交前删除，验收通过后仅 push `anti` 不合并 `main`。

---

## [阶段 87] 五子棋（Rapfi）与象棋（Pikafish）持续 AI 分析、候选可视化、PV 悬停与复盘联动

- **背景**：阶段 85–86 已在围棋上跑通「单一持续 AI 分析开关 + Top-K 候选 + PV 悬停变化图 + 复盘曲线/恶手跳转/试下分析」；五子棋与象棋对局页仍只有一次性「AI 提示」按钮，且 `PikafishProcess`/`RapfiProcess` 缺少串行队列，直接引入实时分析会与 `bestMove` 竞态。本阶段为 Rapfi/Pikafish 补齐 `_queue` 串行锁、MultiPV/MESSAGE 解析与 `analyzePosition`，打通五子棋/象棋对局页与复盘页；全程零新增依赖、仅展示真实引擎输出，引擎不可用/超时/未返回分值时返回 `null`/`[]` 并隐藏数值，严禁 JS 启发式兜底。
- **后端**：
  - **`app/engines/pikafish/index.js`**：新增 `parseUciMove`（4/5 字符 UCI → `{from,to,uci}`，`row=9-rank`，`parseBestMove` 复用）、`parseUciInfoLine`（仅 `info ` 行且含 `score`/`pv`，跳过 `upperbound`/`lowerbound`；`multipv`/`depth`/`score`/`winratePct`/最多 6 步 `pv`，首步非法返回 `null`）、`validateXiangqiAnalyzeRequest`（10×9、`0..14` 整数、`currentColor` 1|2）；`PikafishProcess` 增加 `_enqueue` 串行队列，`bestMove` 入队且开始前显式 `setoption name MultiPV value 1`；新增 `analyzePosition(board,color,{maxCandidates:1..5,maxTimeMs:200..2000})`：`MultiPV=maxCandidates` → `go movetime`，`_onInfo` 按 `multipv` 收集 `pvMap`，超时 `maxTimeMs+1200ms` 发 `stop` 并最多等 300ms 收尾，`finally` 清定时器/恢复 `_onInfo`/`_waiting` 并 `MultiPV 1`；`EnginePool` 与模块导出 `analyzePosition`/`parseUciInfoLine`/`parseUciMove`/`validateXiangqiAnalyzeRequest`。
  - **`app/engines/rapfi/index.js`**：新增 `parseGomokuAlgebraic`（`a..o` **不跳过 I 列**，`row = invertRow ? size-num : num-1`）、`parseRapfiMessage`（`MESSAGE` 行兼容 `ev`/`eval`/`ev +M5` 与真实 Rapfi normal 输出 `MESSAGE Depth 15-26 | Eval -434 | Time 472ms | H7`，`pv` 取最多 6 个合法坐标）、`validateGomokuAnalyzeRequest`（`moves ≤ 225`、`row/col 0..14` 整数、`color` 1|2、`currentColor` 1|2）；`RapfiProcess` 增加 `_enqueue`，`bestMove`/`analyzePosition` 均入队；`analyzePosition(moveHistory,{maxCandidates:1..5,maxTimeMs:200..1500})` 保持 Piskvork 标准协议（`INFO timeout_turn` → `BOARD ... DONE`），收集 `MESSAGE` 并按最终坐标自动对齐 `invertRow`，按根落点去重、最终落子置顶、其余按胜率降序截断，`finally` 恢复 `INFO timeout_turn`；导出 `analyzePosition`/`parseRapfiMessage`/`parseGomokuAlgebraic`/`validateGomokuAnalyzeRequest`。
  - **`app/games/gomoku/index.js` & `app/games/xiangqi/index.js`**：新增并导出 `toFirstSideScore(score, sideColor)`（后手 `cp`/`mate` 同步取反，空值返回 `null`）；`gs` 初始化 `evalHistory: []`，`setEvalFromEngine(gs, evalWinrate, score)` 按 `moveCount` 去重写入 `{moveCount, firstSideWinrate, score}`（非有限数忽略）；`recordGomokuMatch`/`recordXiangqiMatch` 在 `evalHistory` 非空时把 `evalHistory` 写入 `replay`（五子连线/满盘/认输、象棋将死/困毙/认输）；WS 新增 `requestAnalysis`：仅人机局/观战席/对局结束后允许，纯人人对局进行中返回 `error: 人人对局进行中暂不开放持续 AI 分析`；`ws._analysisInFlight` 防重入，`expectedGs/expectedMoves/expectedColor/expectedStatus/expectedWinner` 二次核对丢弃过期回包；统一返回 `aiAnalysis{moveCount,evalWinrate,score,candidates,source}`（五子候选含 `row,col,winratePct,score,pv`，象棋候选含 `from,to,uci,winratePct,score,pv`；均换算为先手视角；引擎不可用返回 `null` 字段与 `candidates: []`、`source: null`）。
  - **`app/games/board-common.js`**：新增 `appendBoardEvalHistory(payload, room)`，`buildBoardReplayPayload` 的 gomoku/xiangqi 分支合并非空 `evalHistory`（无/空不新增字段），覆盖超时判负、协商和棋等走 `recordBoardMatch` 的结束路径；go 分支不变。
  - **`app/server.js`**：新增 `POST /api/gomoku/analyze` 与 `POST /api/xiangqi/analyze`（挂载方式与 `/api/go/analyze` 一致）：未登录 401、入参非法 400、按用户名 500ms 节流 429（`createAnalyzeSlotTaker` 超 500 条清理过期槽）；调用 `rapfi.analyzePosition(moves,{3,500})` / `pikafish.analyzePosition(board,currentColor,{3,600})`，统一换算黑方/红方（先手）视角返回 `{ok:true,evalWinrate,score,candidates,source}`，引擎不可用或异常返回 200 `{ok:true,evalWinrate:null,score:null,candidates:[],source:null}`。
  - **`app/scripts/test-board-rules.js`**：新增 4 条用例（棋类 33 → **37**）：① Pikafish UCI 解析（`parseUciInfoLine`/`parseUciMove`，含缺 `pv`/越界 `z9a0`/`upperbound` 拒绝）；② Rapfi MESSAGE 解析与 I 列校验（`i9`→`col=8`、`invertRow`、`p16` 越界、无 score 返回 null、真实 normal 格式 `MESSAGE Depth 15-26 | Eval -434 | Time 472ms | H7`）；③ `toFirstSideScore` 先手视角翻转；④ 复盘分析接口入参校验（五子越界/超 225 手/非法 color/currentColor、象棋行数/列数/棋子值 99/非法 currentColor）；另补 `gomoku timeout`/`xiangqi draw_agreed` 的 `replay.evalHistory` 合并与无 `evalHistory` 不新增字段断言。
- **前端**：
  - **`app/public/js/board-visuals.js`**：新增 `formatEngineScore(score, firstSideLabel, secondSideLabel)`（`mate` → `X 杀N`、`cp` → `X +1.0`）、`drawXiangqiArrow(ctx, fromPt, toPt, {color,lineWidth,alpha,badgeText,headLen})`（终点回缩 8px、半透明箭杆 + 三角箭头、圆角深底白字胶囊 badge）、`drawGomokuPv(ctx, pvMoves, startColor, cellToPixel, radius)`（最多 6 手、`globalAlpha=0.72`、交替黑白子 + 1..6 序号）；统一导出到 `window.BoardVisuals` 并保持 Node 兼容。
  - **`app/public/gomoku/game.html` & `js/game.js`**：工具栏新增唯一 `#aiAnalysisToggleBtn`（默认「开启 AI 分析」，开启 `.active` +「关闭 AI 分析」，请求中「AI 分析中...」，`aria-pressed` 同步；四套主题 `.active` 样式用 CSS 变量/主题覆盖，无硬编码深底）；状态机 `aiAnalysisEnabled/aiCandidates/hoveredCandidateIdx/lastEngineScore/analysisTimer/analysisRequestedMoveCount/analysisInFlightMoveCount/analysisResultMoveCount/lastBoardMoveCount`；人机局仅人类回合防抖 120ms、观战 150ms、同手去重、Bot 回合不请求；`applyState` 手数变化清旧候选/悬停/分值；`handleAnalysisError` 匹配人人对局等错误自动回弹关闭态并清候选；关闭清定时器/候选/悬停/分值并 `drawBoard`，延迟回包因 `!aiAnalysisEnabled` 丢弃；`drawAiCandidates`（翠绿/亮蓝/橙三色，半径 `CELL*0.44`，上行胜率、下行 `+X.X`/`杀N`）、`drawHoveredPvVariation`（`BoardVisuals.drawGomokuPv`，起始色 `gameState.currentColor`）、`drawGomokuMoveNumbers`（复用 `BoardVisuals.shouldShowMoveNumber/drawMoveNumber` 与 `moveNumberMode` 偏好）；`mousemove` 悬停候选圆圈显示 1–6 手 PV 虚影、移开复原；胜率条旁 `#engineScoreText` 显示 `formatEngineScore(score,'黑','白')`（`null` 隐藏）。
  - **`app/public/xiangqi/game.html` & `js/game.js`**：`.top-bar` 新增唯一 `#aiAnalysisToggleBtn` 同款状态机/防抖/回弹/清空逻辑；`drawAiCandidates` 以 `BoardVisuals.drawXiangqiArrow` 绘 Top-3 箭头（`#22c55e lw7` / `#3b82f6 lw5` / `#f97316 lw4.5`，badge 为 `杀N`/胜率/分值）；悬停候选**起点或终点格**（`< CELL_SIZE*0.45`）时隐藏 Top-3，改绘该候选 1–6 步编号箭头（先手红 `#ef4444`、后手青蓝 `#38bdf8`，`alpha 0.72`，badge `1..6`），移开恢复；`#engineScoreText` 显示 `formatEngineScore(score,'红','黑')`。
  - **`app/public/replay.html` & `app/public/js/replay.js`**：`CHART_GAMES`/`TRIAL_GAMES` 放开 `gomoku`/`xiangqi`；`normalizeEvalHistory` 保留 `score`，`buildEvalPoints` 输出 `score`；`renderEvalChart` 标题/提示按棋类切换（`黑方胜率`/`红方胜率`，围棋保持 `黑方胜率曲线`），`formatReplayPointScore` 用 `BoardVisuals.formatEngineScore`；`updateBlunderButtons`/`btnPrevBlunder`/`btnNextBlunder` 与 SVG 曲线点击跳步对三棋放开；`buildReplayAnalyzePayload` 按 `gameType` 路由 `/api/go/analyze`、`/api/gomoku/analyze`（主线截至当前手 + 试下支线合并 `moves`）、`/api/xiangqi/analyze`（当前复盘/试下快照 `board` 与 `currentColor`），沿用 `analysisSeq`/`AbortController`/`lastAnalysisKey`；`normalizeReplayCandidates` 适配三棋候选，五子候选圆圈 + 悬停 `drawGomokuPv`，象棋候选箭头 + 悬停 PV 编号箭头；试下模式扩展五子（独立 `trialState` 空位交替落子、撤销保留支线节点、回到主线）与象棋（选中本方棋子 → 基础走法校验 `isValidXiangqiTrialMove`（车/马/象/士/将/炮/兵 + 飞将，未做被将军/应将/自陷王检查，与计划一致）→ 走子，独立 `trialBoard` 不污染主谱），走子/撤销 200ms 防抖刷新分析；象棋快照补 `moveCount` 供视角与手数计算。
- **改动文件**：后端 7（`app/engines/pikafish/index.js`、`app/engines/rapfi/index.js`、`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`、`app/games/board-common.js`、`app/server.js`、`app/scripts/test-board-rules.js`）+ 前端 7（`app/public/js/board-visuals.js`、`app/public/gomoku/game.html`、`app/public/gomoku/js/game.js`、`app/public/xiangqi/game.html`、`app/public/xiangqi/js/game.js`、`app/public/replay.html`、`app/public/js/replay.js`）+ `CHANGELOG.md`（本条目），共 15 文件；`docs/plan.md` 为过程文档提交前由 PM 删除；根目录 `pack_for_ai.bat` 外部未跟踪文件排除；零新增依赖（`package.json` 未改）。
- **验证结果**：`npm run lint` exit 0（**0 errors / 0 warnings**，零输出）；`npm run check:gates` exit 0（3 红项通过，仅既有 DEBT `routes.js` 7/8 引用未变）；`npm run test:rules` exit 0（通过 **137** / 失败 0：攉龙 79 + 棋类 **37** + SQLite 10 + 安全 11，含新增 4 条）；`npm run test:mobile` exit 0（真 Chrome 375×812 通过 **72 / 失败 0**，0 未捕获 JS 异常）；`npm run verify` exit 0（通过 **233 / 失败 0**）；`npm audit --omit=dev` exit 0（found 0 vulnerabilities）；`git diff --check` exit 0。**技术经理真机双引擎验收（Rapfi `pbrain-rapfi-windows-avx2.exe` + `mix9svq`，Pikafish `pikafish.exe` + `pikafish.nnue`）**：
  - **引擎直连**：Rapfi 开局（黑 (7,7)、白 (8,8)）`analyzePosition` 928ms 返回 3 候选（首选 `(6,9)` `J7` cp490 胜率 84，含 PV）；真实 normal 输出 `MESSAGE Depth 2-3 | Eval 599 | Time 0ms | J9 J8` 可被 `parseRapfiMessage` 解析；2 次 `analyzePosition` + 1 次 `findBestMove` 并发 `Promise.all` 156ms 全部返回真实落点 `(10,3)` 无串台。Pikafish 初始局面红方行棋 931ms 返回 3 候选（`g3g4 cp32 53%`、`c3c4 cp31`、`b2e2 cp29`，均含 6 步 PV，`uci` 与 `from/to` 坐标 100% 对齐且起点均为红方棋子）；自定义残局（红车 (9,0) 可吃黑车 (5,0)）首选 `a0d0 mate 2`、`multipv 2` 为 `a0a4`（`from(9,0)→to(5,0)` 坐标一致）；`bestMove`→`analyzePosition` 顺序 501ms 正常；并发 analyze(红) 428ms 3 候选 / analyze(黑) 799ms 3 候选 / `findBestMove` 10428ms（默认 10s `movetime`）无串台；视角校验：红多一车时红行棋原始 `cp681/91%`、黑行棋原始 `cp-620/11%` → 翻转红方视角 `cp620/89%`；非法棋局（多子怪盘）`analyzePosition` 2239ms 返回 `[]`，随后正常局面 731ms 恢复 3 候选（池未卡死）。
  - **HTTP/WS 冒烟 39/39（临时 DB + 真实服务器）**：`/api/gomoku/analyze`、`/api/xiangqi/analyze` 未登录 401；五子越界/非法 currentColor、象棋 1 行棋盘/棋子值 99 均 400；五子普通开局 200 `source=rapfi` 2 候选 `evalWinrate=83`（首选 `(8,9)` cp486 pv `J9`）；白方优势+白方行棋 200 `evalWinrate=1`、首选 `(10,3)` `mate -3`（先手视角翻转正确）；白方活四必杀局面 200 真实最佳点 `(10,8)`、`mate -2`、`evalWinrate=1`；象棋初始局面 200 `source=pikafish` 3 候选 `evalWinrate=53`；红多一车+黑方行棋 200 `evalWinrate=88`、`score=cp610`；同用户并发两次 200 + 429；`RAPFI_ENABLED=0`/`PIKAFISH_ENABLED=0` 两接口均 200 `{ok:true,evalWinrate:null,score:null,candidates:[],source:null}`；纯人人对局五子/象棋 `requestAnalysis` 均返回 `error: 人人对局进行中暂不开放持续 AI 分析`；真实人机五子局 m0 返回 1 候选（空盘无 ev 时 `score=null` 不伪造）、m2 `evalWinrate=84` `cp506`、m4 `evalWinrate=79`，认输后 `replay.evalHistory` 落盘 2 条 `[{moveCount:2,84,cp506},{moveCount:4,79,cp390}]`；真实人机象棋局 m0 `evalWinrate=52` `cp29` 3 候选 pv6、m2 `evalWinrate=51` `cp7`，`replay.evalHistory` 2 条 `[{0,52,cp29},{2,51,cp7}]`。
  - **真 Chrome 1280×900 端到端 45/45（0 未捕获 JS 异常）**：五子人机页唯一 `#aiAnalysisToggleBtn` 且无「AI 点位」文案；空盘开启 1 候选（`score=null` 隐藏数值）、关闭立即清空；人类落子 (7,7)+机器人应手后自动分析 2–3 候选（`黑 +4.6`/`黑 +5.1` 文案）、首选含 1–6 手 PV、悬停候选画布叠加 PV 虚影、移开精确复原、关闭画布清叠加层、关闭后延迟回包被丢弃；手数模式 `none→all` 画布绘制手数且刷新后保持 `all`；认输落盘真实对局 matchId。纯人人对局点击开启被拦截（`enabled=false`、按钮回弹「开启 AI 分析」、0 候选、通知提示）。象棋人机页唯一按钮、红方 Top-3 候选（`红 +0.3`，3 候选均 6 步 PV）、画布箭头绘制、悬停起点命中并切换 PV 编号箭头、移开复原、连续走子（马 (9,1)→(7,2) + 机器人应手）后自动刷新 m2 3 候选 `红 +0.1`、关闭立即清空候选/分值并回弹；认输落盘真实对局 matchId。五子复盘：`黑方胜率` SVG 曲线 14 元素、`下一恶手` 0→1→2、`上一恶手` 2→1、点击曲线跳步、试下独立支线落子主谱仍 6 手、撤销回支线第 0 手（保留节点，沿用阶段 85）、回主线树隐藏；AI 分析走 `/api/gomoku/analyze` 返回 3 候选 `evalWinrate=81`、画布绘制候选、悬停 PV 预览画布变化、移开复原。象棋复盘：`红方胜率` SVG 曲线 13 元素、恶手 0→1→2→1、点击跳步、试下走子（红傌八进九吃卒）主谱仍 4 步、撤销/回主线正常；AI 分析走 `/api/xiangqi/analyze` 返回 3 候选 `evalWinrate=53`、候选箭头绘制、悬停 PV 编号箭头、移开复原。
  - **无 JS 启发式兜底 grep**：`gomoku/index.js`/`xiangqi/index.js` 的 `handleRequestAnalysis`、`server.js` 两分析路由与 `replay.js`/对局页候选/胜率渲染均只透传引擎 `analyzePosition` 输出（`findBestMove` 仅用于原有机器人落子与一次性提示路径，不参与持续分析），无随机/硬编码胜率。
- **风险/待办**：无 P0/P1 阻断项。P2 观察（不影响本阶段验收）：① Rapfi 真实 normal 输出在速胜/必杀局面（如活四、空盘首手）可能不输出 `MESSAGE ev` 行，`analyzePosition` 仅返回最终落点（`score=null`、`winratePct=null`、`pv=[]`），HTTP/WS 返回 `evalWinrate=null`、`score=null` 与 1 个无分值候选，前端按红线隐藏数值（不伪造）；若要求此情形严格返回 `candidates: []` 可后续调整。② Rapfi 同根候选被最后一条单步 `MESSAGE Depth X | Eval ... | <root>` 覆盖，首候选 PV 常仅 1 手（非首候选多为 6 手），仍满足「1–6 手 PV」；建议后续同根合并保留最长 PV。③ Pikafish MultiPV 在低深度切换时偶发 `multipv 2/3` 根着法相同（真实引擎输出，不同深度），前端可能绘制重叠箭头，可在返回前按 `uci` 去重补足。④ 引擎在非法棋盘下会超时（`maxTimeMs+1500ms` 内返回 `[]`，池自动恢复），`validateXiangqiAnalyzeRequest` 仅校验格式不校验棋局合法性（与计划一致）。`docs/plan.md` 由 PM 提交前删除，验收通过后仅 push `anti` 不合并 `main`。
