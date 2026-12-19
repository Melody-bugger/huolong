---
version: alpha
name: 攉龙游戏中心 (Huolong Game Center)
description: 国风棋牌桌游视觉规范 — 深青墨玉绒布 + 暖鎏金描边；4 套主题 dark/light/eye/yellow；375px 手机竖屏零水平溢出
source: 规范格式参考 google-labs-code/design.md（YAML tokens + Markdown 准则）；本项目数值取自 app/public/css/style.css 与 app/public/css/board-common.css 实测值

colors:
  dark:
    bg-deep: "#071923"
    bg-dark: "#0b2433"
    bg-mid: "#123648"
    bg-light: "#1a485e"
    gold: "#cfa94e"
    gold-light: "#f0d47e"
    gold-dark: "#9a7426"
    text-white: "#efe8da"
    text-gold: "#e3c165"
    text-dim: "#93a8b8"
    accent-strong: "#ffe28a"
    score-pos: "#52d17c"
    score-neg: "#ff7676"
    suit-red: "#ff5555"

  light:
    bg-deep: "#f6f1e6"
    text-white: "#111111"
    text-gold: "#111111"
    gold-light: "#111111"
    accent-strong: "#8a5a00"
    score-pos: "#157a3c"
    score-neg: "#c62828"
    suit-red: "#c62828"

  eye:
    bg-deep: "#dff1dc"
    text-white: "#111111"
    text-gold: "#111111"
    gold-light: "#111111"
    accent-strong: "#5c4600"
    score-pos: "#157a3c"
    score-neg: "#c62828"
    suit-red: "#c62828"

  yellow:
    bg-deep: "#f6f0d8"
    text-white: "#111111"
    text-gold: "#111111"
    gold-light: "#111111"
    accent-strong: "#7a4f00"
    score-pos: "#157a3c"
    score-neg: "#c62828"
    suit-red: "#c62828"

# 磨砂玻璃框体 tokens（4 套主题各自独立，禁止跨主题共用对比度数值）
glass:
  dark:
    glass-bg: "rgba(12,34,49,0.72)"
    glass-bg-fallback: "rgba(12,34,49,0.95)"
    glass-blur: 14px
    glass-saturate: 1.25
    glass-border: "rgba(207,169,78,0.55)"
    glass-edge-top: "rgba(255,240,192,0.22)"
    glass-edge-bottom: "rgba(207,169,78,0.14)"
    glass-shadow-soft: "0 6px 20px rgba(0,0,0,0.24)"
  light:
    glass-bg: "rgba(255,253,247,0.78)"
    glass-border: "rgba(154,122,48,0.34)"
    glass-shadow: "0 18px 44px rgba(90,70,30,0.14), 0 0 24px rgba(154,122,48,0.06)"
    glass-shadow-soft: "0 4px 14px rgba(90,70,30,0.10)"
  eye:
    glass-bg: "rgba(246,253,245,0.78)"
    glass-border: "rgba(45,108,58,0.32)"
    glass-shadow: "0 18px 44px rgba(30,70,40,0.13), 0 0 24px rgba(45,108,58,0.06)"
    glass-shadow-soft: "0 4px 14px rgba(30,70,40,0.10)"
  yellow:
    glass-bg: "rgba(255,251,236,0.78)"
    glass-border: "rgba(146,112,32,0.36)"
    glass-shadow: "0 18px 44px rgba(110,84,30,0.14), 0 0 24px rgba(146,112,32,0.06)"
    glass-shadow-soft: "0 4px 14px rgba(110,84,30,0.10)"

# SVG 雕花角标（mask 上色，颜色随主题变量切换）
corner:
  viewBox: "0 0 48 48"
  shape: "圆角 L 形细线支架 + 对角菱形 + 两枚端点圆点"
  color:
    dark: "#cfa94e"
    light: "#8a6a1f"
    eye: "#2f5d38"
    yellow: "#7a5a14"
    board: "var(--board-accent)"
  opacity:
    dark: 0.8
    light: 0.6
    eye: 0.58
    yellow: 0.62
    board: 0.72
  size:
    desktop: 40px
    mobile: 26px
    seatBox: 20px
  inset:
    desktop: 6px
    mobile: 4px
  budget: "单个角标 data-URI ≤ 2KB，四角合计 ≤ 8KB"

# 统一细线圆形图标徽章
badge:
  ring: "rgba(207,169,78,0.42)"
  ring-strong: "rgba(240,212,126,0.78)"
  hairline: "rgba(255,245,210,0.10)"
  fill: "rgba(207,169,78,0.10)"
  glow: "rgba(207,169,78,0.26)"
  style: "同色系细线圆形徽章，描边 1.5px，填充透明，双层环（外 border + inset box-shadow）"

typography:
  fontFamily: "'微软雅黑', 'Microsoft YaHei', STXihei, sans-serif"
  game-title: { fontSize: 52px, fontWeight: bold, letterSpacing: 20px }
  lobby-game-title: { fontSize: 36px, fontWeight: bold, letterSpacing: 12px }
  room-number-big: { fontSize: 48px, fontWeight: bold }
  auth-title: { fontSize: 26px, fontWeight: bold, letterSpacing: 8px }
  section-title: { fontSize: 15px, fontWeight: 600, letterSpacing: 6px }
  body: { fontSize: 14px }
  subtitle: { fontSize: 13px, letterSpacing: 5px }
  label: { fontSize: 12px, letterSpacing: 0.5px }
  caption: { fontSize: 11px }

rounded:
  none: 0px
  sm: 8px
  md: 14px
  lg: 18px
  pill: 999px

spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 20px
  xl: 24px
  xxl: 32px

performance:
  cardImage: "≤ 15KB (WebP 缩略图)"
  cornerSvg: "≤ 2KB/个"
  iconBadge: "≤ 1KB/个"
  bgImageDesktop: "≤ 200KB (WebP)"
  bgImageMobile: "≤ 150KB (WebP)"
  logoSvg: "≤ 5KB"
  animationDuration: "0.16s–0.3s，必须尊重 prefers-reduced-motion"

responsive:
  mobileViewport: "375×812"
  mobileBreakpoints: [480px, 520px, 600px, 768px]
  rules:
    - "零水平溢出（overflow-x: hidden + 无固定超宽元素）"
    - "视口高度用 100dvh，并提供 100vh 降级"
    - "选游弹窗 max-height: 92dvh 防截断"
    - "大厅 header 紧凑，首屏直露房间列表"
    - "房间网格 5 列 → 2 列"
    - "角标尺寸 40px → 26px（席位卡 20px）"
---

# 攉龙游戏中心视觉设计规范

## 1. 视觉主题与氛围

对标精品棋牌与国风桌游质感：**深青墨玉绒布牌桌、暖鎏金描边、象牙牌面、克制微动效**。高级不杂乱，牌面可读性永远第一。

四条不可动摇的基调：

- **牌面可读性优先**：小尺寸下一眼看清点数花色，装饰让位于辨识。
- **中央留白、四周氛围**：背景元素只在画面四周铺陈，主体内容区必须干净、文字高对比。
- **克制动效**：0.16–0.3s，位移 ≤4px，一律尊重 `prefers-reduced-motion`。
- **零版权风险**：只用项目已有或负责人提供的素材，严禁受版权保护的角色形象。

## 2. 调色板与角色

| 角色 | 深色 | 浅色 | 护眼 | 淡黄 |
|------|------|------|------|------|
| 页面底色 | `#071923` | `#f6f1e6` | `#dff1dc` | `#f6f0d8` |
| 主文字 | `#efe8da` | `#111111` | `#111111` | `#111111` |
| 强调金 | `#cfa94e` | `#8a5a00` | `#5c4600` | `#7a4f00` |
| 得分正 | `#52d17c` | `#157a3c` | `#157a3c` | `#157a3c` |
| 得分负 | `#ff7676` | `#c62828` | `#c62828` | `#c62828` |
| 花色红 | `#ff5555` | `#c62828` | `#c62828` | `#c62828` |

> 浅色 / 护眼 / 淡黄三套主题下，页面字体全部走黑色，`--text-gold` 与 `--gold-light` 一并重映射为 `#111111`，避免金色在浅底上对比不足。

棋类大厅额外使用 `--board-accent` 系列变量，三款游戏各自成套：围棋墨绿、象棋红木、五子棋青蓝。**角标与徽章在棋类页一律取 `var(--board-accent)`，不套用攉龙的金色。**

## 3. 字体规则

全站单一字体族（微软雅黑系），不引入任何外部字体。

- 大标题（`game-title`）带鎏金外发光 `text-shadow`；**浅色 / 护眼 / 淡黄下必须关闭该阴影**以提升清晰度。
- 标题一律使用正字间距（`letter-spacing` 2–20px）营造牌匾感，中文标题内用全角空格断字（如「攉　龙」）。
- 正文最小不低于 11px；375px 下标题缩 20%、正文缩 10%。

## 4. 组件样式

### 4.1 磨砂玻璃框体

适用：登录框 `.auth-box`、选游框 `.picker-box`、通用弹窗 `.modal-box`、规则/卡牌弹窗 `.rules-box`、`⋯ 更多` 面板 `.lobby-more-panel`、棋类引擎面板 `.engine-config`、席位卡 `.seat-box`。

```css
.panel {
  background: var(--glass-bg);
  border: 1px solid var(--glass-border);
  box-shadow:
    var(--glass-shadow),
    inset 0 1px 0 var(--glass-edge-top),
    inset 0 -1px 0 var(--glass-edge-bottom);
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
}

/* 不支持 backdrop-filter 时必须退回纯半透底色，否则文字会糊在透底上 */
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .panel { background: var(--glass-bg-fallback); }
}
```

要点：
- 四套主题各自配齐 `--glass-*`，**严禁硬编码深底 + 亮字**。
- 面板若自身是滚动容器（如 `.picker-box`），装饰层会随内容滚动，属已知可接受行为。
- 面板需 `position: relative` 才能承载角标层。

### 4.2 SVG 雕花角标

一个伪元素承载四角，用 `mask` 上色，颜色跟随 `--corner-color` 随主题自动切换。

```css
.panel::before {
  content: '';
  position: absolute;
  inset: var(--corner-inset);
  pointer-events: none;
  background-color: var(--corner-color);
  opacity: var(--corner-opacity);
  mask-image: var(--corner-tl), var(--corner-tr), var(--corner-bl), var(--corner-br);
  mask-position: left top, right top, left bottom, right bottom;
  mask-size: var(--corner-size) var(--corner-size);
  mask-repeat: no-repeat;
}
```

要点：
- **必须包在 `@supports (mask-image: ...)` 内**。不支持 mask 时整层会渲染成一块纯色矩形直接盖住内容。
- **必须 `pointer-events: none`**，绝不遮挡文字与点击区。
- 移动端底部滑出面板（`.lobby-more-panel` @480px）只保留上方两角。
- 与既有元素抢位时降 `z-index`：`.player-card-box`、`.picker-card.huolong` 的角标压到 `z-index: 1`，避让「主推」徽章与状态点。

### 4.3 统一细线圆形图标徽章

大厅核心操作与 `⋯ 更多` 面板条目统一为同色系双层细线环：

```css
.btn-rules, .btn-back, .btn-action, .board-quick-btn, .btn-link {
  border-color: var(--badge-ring);
  box-shadow: inset 0 0 0 1px var(--badge-hairline), 0 2px 8px var(--badge-shadow);
}
.btn-rules:hover {
  border-color: var(--badge-ring-strong);
  box-shadow: inset 0 0 0 1px var(--badge-hairline), 0 4px 14px var(--badge-glow);
}
```

面板条目用左侧竖向细线作徽章槽，hover 呼吸加长（13px → 19px）。

图标本体走 `currentColor` + mask，零额外请求：

```html
<span class="hl-ico hl-ico-lock"></span>
```

可用图标：`hl-ico-checkin` / `records` / `trophy` / `rules` / `settings` / `quick` / `lock` / `filter`。

> 现状：大厅按钮文案里的 emoji 属于文本节点，替换为 `.hl-ico` 需要改 HTML 文本内容，**不在本次美术独占范围内**。样式层已备好，待攉龙大王批准 HTML 改动后可直接替换。

### 4.4 房间卡片

绒布质感由两层 `repeating-linear-gradient` 交叉织纹 + 顶部微高光构成，hover 时叠加金晕与内环：

```css
.room-card {
  background-image:
    repeating-linear-gradient(45deg, var(--felt-1) 0, var(--felt-1) 1px, transparent 1px, transparent 5px),
    repeating-linear-gradient(-45deg, var(--felt-2) 0, var(--felt-2) 1px, transparent 1px, transparent 5px),
    radial-gradient(ellipse at 50% 0%, rgba(255,255,255,0.06) 0%, transparent 62%),
    linear-gradient(145deg, rgba(18,49,68,0.92), rgba(10,29,43,0.96));
}
```

浅底三主题原有的 `background: ... !important` 简写会清掉纹理层，因此各自补了一条 `background-image ... !important` 覆写，织纹色由 `--felt-1/2` 按主题切换。

状态色不变：满房 `opacity: 0.72` + 暗金边；对局中红边 `rgba(210,72,72,0.75)` + 红光晕。

## 5. 布局原则

- 房间网格桌面 5 列、`max-width: 920px` 居中，间距 18px；375px 降为 2 列、间距 10px。
- **桌面端大厅顶栏为居中磨砂胶囊工具栏**（阶段 74 定版，四大厅统一）：`.lobby-header-row` 取 `width: fit-content; max-width: min(100%, 1040px); margin: 8px auto 0; justify-content: center; gap: 14px;`，套用 `--glass-bg` / `--glass-border` / `backdrop-filter` 胶囊底座。**严禁再用 `justify-content: space-between` 或让 `.lobby-actions` 取 `flex: 1 1 auto`** —— 那样会把昵称/积分与 `⋯ 更多` 顶到屏幕左右边缘，宽屏下中间大面积空旷。
- 胶囊内三区（个人信息 / 核心操作 / `⋯ 更多`）之间用 1×18px 细竖线分隔，走 `::before` 绝对定位在 `left: -8px`（落在 14px gap 正中，不额外占宽），颜色取 `--panel-divider`（棋类取 `--board-border`），并 `pointer-events: none`。
- `.lobby-personal` 收成 `padding: 3px 12px; border-radius: 999px; background: var(--surface-subtle)` 的紧凑胶囊，避免昵称积分裸文字飘着。
- 375px 下必须**撤销外层胶囊**（`width: auto; padding: 0; background: none; border: none; border-radius: 0; backdrop-filter: none`）并隐藏分隔线，改回 `flex-direction: column; align-items: stretch`，否则内边距会吃掉可用宽度导致溢出。
- 弹窗桌面居中（`max-width: 560px`、`max-height: 85vh`）；移动端改底部滑入（`border-radius: 16px 16px 0 0`）。
- 呼吸感优先于信息密度：分组标题与条目间距不得为省高度而压缩。

> **已知且保留的高度差**：棋类大厅 `.lobby-actions` 实测高 37px、`⋯ 更多` 33px，差值来自「全部房间 / 仅看可加入」分段控件自带的 3px 内衬。这是既有结构，靠 `align-items: center` 居中对齐后视觉正常；**不要为追求数值等高而压缩分段控件**，那会让筛选按钮难以点按。攉龙大厅实测两区同为 33px。

## 6. 深度与高度

| 层级 | 投影 |
|------|------|
| 卡片静止 | `0 8px 20px rgba(0,0,0,0.36)` + `inset 0 0 0 1px var(--card-inner-ring)` |
| 卡片悬停 | `0 12px 28px rgba(0,0,0,0.48)` + `0 0 18px var(--card-sheen)` |
| 玻璃面板 | `0 24px 64px rgba(0,0,0,0.62)` + `0 0 40px rgba(207,169,78,0.12)` |
| 按钮静止 | `inset 0 0 0 1px var(--badge-hairline)` + `0 2px 8px var(--badge-shadow)` |

浅色主题的 `--glass-shadow` 已整体降到低不透明度彩色影，不再使用深黑大投影。

## 7. Do's and Don'ts

### ✅ Do

- 颜色一律走 CSS 变量；主题差异靠覆盖变量，不靠新增选择器堆 `!important`。
- 背景图变量**必须**直接赋值给属性：`background-image: var(--skin-bg-url);`
- 装饰层一律 `pointer-events: none` + `content: ''`。
- 新增静态资源配缓存头；新增页面在服务端注册路由并补 HTTP 200 校验。
- 所有动态文案经 `escapeHtml` 转义。
- 改 UI 必查 4 套主题 + 375px，并跑 `npm run test:mobile`。

### ❌ Don't

- **禁止 `url(var(--skin-bg-url))` 嵌套写法** —— 浏览器视整条声明无效，背景直接丢失。
- 禁止硬编码深底 + 亮字（浅底主题会直接糊边）。
- 禁止三套浅色主题共用同一组遮罩 / 角标对比度数值。
- 禁止破坏既有 DOM `id`、`onclick`、`data-*` 与 `MutationObserver` 依赖的类名（`#lobbySlotSocial`、`#lobbySlotPersonal`、`#lobbyMoreTrigger`、`.has-red-dot`、`.has-aggregated-dot`、`adminEnginePanel`）。
- 禁止使用受版权保护的角色形象、水印图或来源不明素材。
- 禁止外部字体、外链脚本或阻塞首屏的大图。
- 禁止单张牌面图超过 15KB。
- 禁止在无 `@supports` 保护的情况下裸用 `mask-image` 做装饰层。

## 8. 响应式行为

| 断点 | 行为 |
|------|------|
| ≤768px | 棋类 header 缩排、房间网格 2 列、引擎配置单列 |
| ≤520px | 棋类席位卡与操作区紧凑化 |
| ≤480px | 大厅 header 紧凑、副标题隐藏、`⋯ 更多` 转底部滑入、角标降至 26px、`100dvh` |
| ≤600px | 牌桌左右玩家区压缩、手牌缩小、房间 1–2 列 |

背景图裁剪：PC `background-position: center`；竖屏 `center top` 或 `center bottom` 优先保留核心元素；中央遮罩 PC `ellipse 55% 70%`、竖屏 `ellipse 70% 80%`；加载失败降级为 `var(--bg-deep)` 纯色。

## 9. 氛围皮肤包（预留）

目录结构：

```
app/public/skins/<name>/
├── bg.webp            # ≤200KB，1920×1080
├── bg-mobile.webp     # ≤150KB，750×1334
├── corner-*.svg       # 4 个，各 ≤2KB
└── theme.css          # 仅覆盖 --skin-* 与 --glass-* / --corner-*
```

内置原创风格方向（零版权）：苍龙云海、水墨竹影、暖木棋院、星夜治愈、春日樱庭、赤焰战场。

接入方式：皮肤 `theme.css` 只覆盖 CSS 变量，与现有 4 套基础主题及 `classic`/`dora`/`dora2`/`dogs` 牌面机制正交共存。切换接口 `/api/huolong/skin` 与选择 UI 需「项目前端」实现。

## 10. Agent Prompt Guide

给 AI 助手下视觉任务时的硬性交代：

1. 先读 `AGENTS.md`、`README.md`、`CHANGELOG.md` 最近阶段与目标源码，**先读后改**。
2. 只改任务书指定的独占文件，越界先报告。
3. 界面改动必查 4 套主题 + 375px 手机竖屏，零水平溢出。
4. 颜色只用 CSS 变量；背景图变量直接赋值，禁止 `url(var(...))`。
5. 装饰层 `pointer-events: none`，且 `mask` 类装饰必须包 `@supports`。
6. 绝不动 `<script>`、`id`、`onclick`、`data-*` 与红点聚合相关类名。
7. 性能预算：牌面 ≤15KB、角标 ≤2KB、图标 ≤1KB、背景图 ≤200KB。
8. 只用原创或负责人提供的素材，零版权风险。
9. 交付前 `npm run lint`、`npm run test:rules`、`npm run test:mobile`、`npm run verify`、`npm audit --omit=dev` 必须 100% 通过。
10. **严禁任何 git 写操作**；完成后交项目测试 → 技术经理验收 → 攉龙大王统一同步 git。

汇报格式固定：改动文件清单 → 验证命令与结果 → 未完成项 / 风险。只报事实。
