---
name: huolong-frontend-ui
description: huolong 前端开发规范。涵盖 4 套主题 CSS 变量、375px 移动端适配、XSS 安全转义、前后端契约一致、断线重连体验与静态资源性能规范。
---

# huolong 前端开发规范

## 0. 负责范围（承接原 `frontend-dev`）
- `app/public/` 全部 HTML 与交互 JS（`login.html`、`replay.html`、`huolong/`、`go/`、`xiangqi/`、`gomoku/`、`js/`）及 `CDN_BASE_URL` 动静分离适配。

## 1. 主题与移动端铁律
- **4 套主题必查**：深色 / 浅色 / 护眼 / 淡黄。**颜色一律使用 CSS 变量**，严禁硬编码深底或亮字（防止浅色主题出现白字撞浅底/黑字撞深底）。
- **375px 手机竖屏必查**：无水平滚动溢出、无弹窗/按钮遮挡、无关键文字截断。
- 修改界面后配合验证 `npm run test:mobile`（无头 Chrome 375×812）。

## 2. 安全与前后端契约
- **XSS 防护**：一切用户输入、昵称、公告、反馈、聊天/邀请文案渲染必须经过 `escapeHtml` 转义，避免用 `innerHTML` 拼未转义内容；倒计时等高频刷新仅改 `textContent`，不要重写整块 DOM 导致事件丢失。
- **契约 100% 对齐**：API 字段名、校验规则、错误提示、WS 消息格式、三级角色与 VIP 显示边界必须与后端一致。
- **Token 与跨账号防护**：从存储恢复 token 前核对 `username` 一致性，遇 401 给予明确重登录提示。

## 3. 交互体验与性能
- 重点保障断线重连倒计时/恢复体验、关键按钮防连点冷却。
- 重复逻辑抽入 `app/public/js/site-utils.js` 等公共模块，避免复制粘贴。
- 图片设置明确宽高与 `decoding="async"`，单张牌面图 ≤ 15KB（WebP 缩略图），兼容 `CDN_BASE_URL`。
- 改动后执行 `node --check <改动js>` 与 `npm run lint`。
