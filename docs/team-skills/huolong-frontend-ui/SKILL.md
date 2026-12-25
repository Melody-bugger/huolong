---
name: huolong-frontend-ui
description: huolong 代码开发（前端主导 + 页面设计 + 美术视觉 + 工程化/接口胶水）规范。涵盖 4 套主题 CSS 变量、375px 移动端适配、XSS 安全转义、前后端契约一致、断线重连体验、静态资源性能与素材版权红线。
---

# huolong 代码开发（前端主导 + 页面设计 + 美术视觉）规范

> 本 SKILL 已合并原 `huolong-art-assets` 与 `huolong-product-ux` 的核心条目（原独立说明文件已删除）。
> 岗位定位：**代码开发**（原前端 + 工程化/接口胶水侧；独占 `app/public/`、`app/pokers/`、复盘/打印/提示组件、巨型文件拆分、通用测试与构建脚本；轻量服务端/DB 胶水 `app/server.js`、`app/shared/db.js`、`app/games/huolong/replay-store.js` 按契约维护、技术经理复核；含页面设计与美术视觉）。团队固定 4 角色：项目经理（攉龙大王）、技术经理、AI 出牌优化、代码开发；架构定位「前端主导、轻量 Node/引擎胶水」。

## 0. 负责范围
- `app/public/` 全部 HTML 与交互 JS（`login.html`、`replay.html`、`huolong/`、`go/`、`xiangqi/`、`gomoku/`、`js/`）及 `CDN_BASE_URL` 动静分离适配。
- `app/public/css/` 与各页面 `<style>` 视觉样式体系、色彩光影、牌桌/棋盘质感、弹窗与按钮微动效、4 套主题响应式排版及牌面/图片/动图素材。
- **先摸底后动手**：开工前先读 `README.md`、`git log -n 5` 与现有页面实现，避免重复设计或与既有功能冲突；先读后改，不越界改动服务端文件。

## 1. 主题与移动端铁律
- **4 套主题必查**：深色 / 浅色 / 护眼 / 淡黄。**颜色一律使用 CSS 变量**，严禁硬编码深底或亮字（防止浅色主题出现白字撞浅底/黑字撞深底）；所有配图、动图、图标和装饰在 4 套主题下都不刺眼、不糊边。
- **375px 手机竖屏必查**：无水平滚动溢出、无弹窗/按钮遮挡、无关键文字截断、触控热区足够。
- **体验走查清单**：4 套主题对比度与视觉一致性；375px 遮挡/溢出/截断；操作闭环（登录、匹配、约战、重连、结算、反馈）；加载速度（资源体积、请求数、缓存头）。
- 修改界面后配合验证 `npm run test:mobile`（无头 Chrome 375×812）。

## 2. 安全与前后端契约
- **XSS 防护**：一切用户输入、昵称、公告、反馈、聊天/邀请文案渲染必须经过 `escapeHtml` 转义，避免用 `innerHTML` 拼未转义内容；倒计时等高频刷新仅改 `textContent`，不要重写整块 DOM 导致事件丢失。
- **契约 100% 对齐**：API 字段名、校验规则、错误提示、WS 消息格式、三级角色与 VIP 显示边界必须与代码开发（服务端胶水）/技术经理一致。
- **Token 与跨账号防护**：从存储恢复 token 前核对 `username` 一致性，遇 401 给予明确重登录提示。

## 3. 交互体验与性能
- 重点保障断线重连倒计时/恢复体验、关键按钮防连点冷却。
- 重复逻辑抽入 `app/public/js/site-utils.js` 等公共模块，避免复制粘贴。
- 图片设置明确宽高与 `decoding="async"`，单张牌面图 ≤ 15KB（WebP 缩略图），兼容 `CDN_BASE_URL`；避免阻塞首屏的大体积 GIF/大图，动图/特效优先轻量 WebP/CSS/SVG 方案。
- 改动后执行 `node --check <改动js>` 与 `npm run lint`。

## 4. 页面设计与美术视觉准则（原 `huolong-art-assets`）
- **审美定位**：对标精品棋牌与国风桌游质感（绒布牌桌、暖木棋盘、象牙牌面、鎏金描边、克制微动效），高级不杂乱；优先纯 CSS 渐变、SVG 细纹与 GPU 友好动画，零外部字体/大图阻塞。
- **牌面可读性第一**：以「一眼看清点数花色」为最高目标，小尺寸下减少花哨装饰。
- **不破坏既有逻辑**：仅做视觉与交互样式，绝不破坏既有 DOM `id`、`onclick` 或 JS 逻辑。
- **版权红线**：严禁查找、引用或生成受版权保护的角色形象、水印图或来源不明素材；只用项目已有或负责人提供的素材。
- 交付每批素材时列明：**文件名 / 尺寸 / 体积(KB) / 格式 / 来源或生成方式 / 建议使用位置**，统一提交给攉龙大王验收。

## 5. 视觉设计核心规范（原 DESIGN.md 并入）

> 基调：深青墨玉绒布 + 暖鎏金描边、象牙牌面、克制微动效；牌面可读性优先，中央留白、四周氛围，零版权风险。

### 5.1 4 套主题

- 主题为 `dark`（深色默认）/ `light`（亮色）/ `eye`（护眼）/ `yellow`（暖黄），每套主题的配色与玻璃/角标/徽章参数各自独立成套。
- 颜色一律使用 CSS 变量；严禁硬编码深底亮字，浅底三主题主文字、`--text-gold`、`--gold-light` 统一重映射为 `#111111`，并关闭大标题鎏金外发光。
- 磨砂底色/描边/阴影、角标颜色与透明度在 4 套主题各自独立，严禁跨主题共用对比度数值。
- 棋类大厅使用 `--board-accent` 系列（围棋墨绿 / 象棋红木 / 五子棋青蓝），角标与徽章取 `var(--board-accent)`，不套用攉龙金色。
- 字体全站仅微软雅黑系，禁外部字体；标题正字间距 2–20px，正文 ≥11px，375px 下标题缩 20%、正文缩 10%。

### 5.2 磨砂玻璃框体
- 适用范围：登录框、选游框、通用弹窗、规则/卡牌弹窗、`⋯ 更多` 面板、棋类引擎面板、席位卡。
- 统一消费 `--glass-bg`、`--glass-border`、`--glass-shadow`、`--glass-edge-top/bottom`，`backdrop-filter: blur(...) saturate(...)`。
- 必须提供 `@supports not (backdrop-filter...)` 降级到 `--glass-bg-fallback`，避免文字糊在透底上。
- 容器需 `position: relative` 才可承载角标层；深色与浅底三主题各自完整配齐 `--glass-*`。

### 5.3 SVG 雕花角标
- 单个伪元素承载四角，`mask-image/position/size/repeat` 摆位，`background-color: var(--corner-color)` + `var(--corner-opacity)` 随主题切换。
- 造型：48×48 viewBox，圆角 L 形细线支架 + 对角菱形 + 两枚端点圆点。
- 必须包在 `@supports (mask-image: ...)` 内，必须 `pointer-events: none`。
- 尺寸：桌面 40px / 移动 26px / 席位卡 20px，inset 6px / 4px；单角 data-URI ≤2KB、四角合计 ≤8KB。
- 480px 底部滑出面板仅保留上方两角；与徽章/状态点抢位时降至 `z-index: 1`。

### 5.4 细线圆形图标徽章
- 同色系双层细线环：描边 1.5px、填充透明，外 border + inset box-shadow。
- 变量：`--badge-ring` / `--badge-ring-strong` / `--badge-hairline` / `--badge-shadow` / `--badge-glow`。
- 面板条目左侧竖向细线作徽章槽，hover 呼吸由 13px 加长至 19px。
- 图标走 `currentColor` + mask 的 `.hl-ico-*`（`checkin/records/trophy/rules/settings/quick/lock/filter`），单个 ≤1KB、零额外请求。

### 5.5 1+3 房间卡片
- 1 套绒布基础卡片：双层 `repeating-linear-gradient` 交叉织纹 + 顶部微高光，hover 叠金晕与内环。
- 状态色：满房 `opacity: 0.72` + 暗金边；对局中红边 `rgba(210,72,72,0.75)` + 红光晕。
- 3 套浅底主题（light / eye / yellow）各自用 `--felt-1/2` 覆写 `background-image`，勿用 `background` 简写 `!important` 清掉纹理。
- 房间网格桌面 5 列、`max-width: 920px` 居中、间距 18px；375px 降 2 列、间距 10px。
- 桌面大厅顶栏为居中磨砂胶囊（`fit-content`、`margin: 8px auto 0`），勿用 `space-between`；375px 撤销外层胶囊与分隔线、改纵向堆叠，弹窗改底部滑入。

### 5.6 375px 手机竖屏与性能
- 375×812 零水平溢出（`overflow-x: hidden`、无固定超宽元素）；`100dvh` 并提供 `100vh` 降级；选游弹窗 `max-height: 92dvh`。
- 断点 480 / 520 / 600 / 768px：大厅 header 紧凑、副标题隐藏、首屏直露房间列表、棋类席位卡与操作区紧凑化。
- 动效时长 0.16–0.3s、位移 ≤4px，必须尊重 `prefers-reduced-motion`。
- 体积预算：单张牌面图 ≤15KB（WebP）、角标 ≤2KB/个、图标 ≤1KB/个、PC 背景图 ≤200KB、移动背景图 ≤150KB、Logo SVG ≤5KB。
- 背景图加载失败降级 `var(--bg-deep)`；新增静态资源配缓存头，背景图变量直接赋值 `background-image: var(--skin-bg-url)`。

### 5.7 核心 Do / Don't
- **Do**：颜色走 CSS 变量，主题差异靠覆盖变量而非堆选择器；装饰层 `pointer-events: none` + `content: ''`；动态文案经 `escapeHtml`；改 UI 必查 4 套主题 + 375px 并跑 `npm run test:mobile`。
- **Don't**：禁止 `url(var(--...))` 嵌套、硬编码深底亮字、三套浅色主题共用角标/遮罩对比度数值。
- **Don't**：禁止破坏既有 DOM `id`、`onclick`、`data-*` 及 `MutationObserver` 依赖类名（`#lobbySlotSocial`、`#lobbySlotPersonal`、`#lobbyMoreTrigger`、`.has-red-dot`、`.has-aggregated-dot`、`adminEnginePanel`）。
- **Don't**：禁止外部字体、外链脚本、阻塞首屏的大图、单张牌面图 >15KB、无 `@supports` 保护的 `mask-image` 装饰层；只用原创或负责人提供的素材。
