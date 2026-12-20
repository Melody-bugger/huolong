# 项目优化更新记录 (CHANGELOG)

每次优化后均通过自动化回归测试（`npm run verify`）验证现有功能未发生变化。

---

## [阶段 1] 建立自动化回归测试基准
- **新增** `app/scripts/verify-all.js`：全项目自动化回归测试套件，覆盖健康检查、账户注册/登录/修改密码/登出、页面访问令牌、静态牌面加载、偏好设置持久化、引擎配置接口，以及**攉龙 / 五子棋 / 中国象棋 / 围棋**四款游戏的 WebSocket 完整联机开局与落子同步流程。
- **更新** `package.json`：新增 `npm run verify` 脚本命令。
- **验证结果**：改造前基准 **63/63 全部通过**。

---

## [阶段 2] 安全鉴权与数据持久化加固
- **`app/shared/index.js`**：
  - 为 `users.json` 增加带 `mtimeMs` 校验的内存缓存，减少重复同步读盘与 JSON 解析；同时保留外部手动编辑 `users.json` 自动生效的能力。
  - `writeUsers` 改为临时文件 + `renameSync` 原子写入（含 Windows 文件占用回退），防止并发写入损坏数据。
  - 修复 `/api/updateUser` 修改密码时未传 `oldPassword` 可绕过原密码校验的安全漏洞，补充新密码长度（≥6 位）与邮箱冲突检查。
- **`app/server.js`**：
  - `/api/reconnectState` 增加登录鉴权（未登录返回 401，查询他人用户名返回 403）。
  - 按路由收紧 `express.json` 请求体上限：仅 `/api/huolong/feedback` 保留 `20mb`（支持截图上传），其余接口统一收紧至 `1mb`。
- **`app/games/go/index.js`、`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`**：
  - 为三大 AI 引擎的配置/模型/状态接口统一补充登录态校验（未登录返回 401）。
- **`app/engines/katago/index.js`**：
  - `setCurrentModel` 增加白名单校验（仅允许 `MODEL_LIST` 内声明的模型），阻止非法路径探测。
- **验证结果**：`npm run verify` **68/68 全部通过**（含新增 5 项安全用例）。

---

## [阶段 3] 静态资源缓存与素材压缩优化
- **牌面素材压缩（保留原图不覆盖）**：
  - 生成 `pokers/dogs/optimized/`（55 张 `256×360`）：总大小由 **39.18 MB 降至 1.98 MB（-94.9%）**。
  - 生成 `pokers/dora2/optimized/`（55 张 `256×360`）：总大小由 **29.53 MB 降至 1.65 MB（-94.4%）**。
  - `app/games/huolong/index.js` 优先挂载 `optimized` 目录，兼容回退原始目录，前端请求路径完全不变。
- **静态资源缓存策略**：
  - `app/shared/index.js` 新增 `createStaticOptions`，HTML 保持 `Cache-Control: no-cache`，JS/CSS 设置 `1h` 缓存，牌面图片设置 `7d` 强缓存与 ETag。
  - `app/server.js` 及四款游戏静态中间件统一接入缓存策略。
- **消除 `/huolong/index.html` 重复同步读盘**：
  - `app/server.js` 对注入 `lobby-bridge.js` 后的 HTML 增加基于 `mtimeMs` 的内存缓存。
- **验证结果**：`npm run verify` **68/68 全部通过**（单张加载体积验证均 < 55KB 且携带 `Cache-Control`）。

---

## [阶段 4] 修复引擎 Bug 与优雅停机清理
- **新增** `app/engines/base-pool.js`：统一封装可执行文件探测（`isExecutable`、`listBinaryCandidates`）与通用进程池 `BaseEnginePool`。
  - 修复原三套引擎池 `finally { this.release(engine) }` 将已异常/被杀死的进程重新放回空闲队列的 Bug。
  - 修复 KataGo 切换模型/二进制时对 `waiting` 回调函数数组误调用 `.kill()` 导致活跃子进程泄漏的 Bug。
  - 跟踪所有已创建实例（空闲 + 运行中），`shutdown()` 时彻底清理全部子进程并拒绝等待队列。
- **`app/engines/katago/index.js`**：修复环境变量名 `KATAFISH_POOL_SIZE` 拼写错误（优先读取 `KATAGO_POOL_SIZE`，兼容旧变量名）；导出 `shutdown()`。
- **`app/engines/rapfi/index.js`**：修复 `updateConfig` 中最小思考时间被误设为 `1ms` 的 Bug（修正为 `1000ms`）；配置变更时主动关闭旧引擎池；导出 `shutdown()`。
- **`app/engines/pikafish/index.js`**：配置变更时主动关闭旧引擎池避免孤儿进程；导出 `shutdown()`。
- **`app/server.js`**：`shutdownServer` 增加对 KataGo / Pikafish / Rapfi 引擎池的统一释放；增强 `uncaughtException` 堆栈日志输出（支持通过 `EXIT_ON_UNCAUGHT=1` 启用异常优雅退出）。
- **验证结果**：`BaseEnginePool` 及三大引擎单元测试全部通过，`npm run verify` **68/68 全部通过**。

---

## [阶段 5] 抽取棋类后端公共模块与并发场景加固
- **新增** `app/games/board-common.js`：统一抽取五子棋、中国象棋、围棋三款棋类后端的公共基础设施：
  - `mountBoardGameStatic`（HTML 访问令牌拦截、静态缓存与 `rules.md` 挂载）。
  - `createBoardRoomInfra`（房间容器、WS 广播、机器人占位管理、30s 心跳、断线宽限期与扣分结算、`checkReconnect`）。
- **`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`、`app/games/go/index.js`**：接入 `board-common.js`，累计消除约 970 行重复代码，协议与行为 100% 保持不变。
- **`app/shared/index.js`**：为 `users.json` 原子写入临时文件名增加自增序号 `_usersWriteSeq`，杜绝高并发同毫秒写入时的文件名碰撞。
- **`app/scripts/verify-all.js`**：新增第 10 组**多人网络并发与竞争场景**回归用例（20 并发偏好写 `users.json`、3 人同时抢 2 人房、多游戏多桌同时开局、对局中强断线与重连恢复、重置会话强制踢出在线 WS）。
- **验证结果**：`npm run verify` **76/76 全部通过**。

---

## [阶段 6] 攉龙核心模块拆分、死代码清理与规则单测
- **新增** `app/games/huolong/rules.js`：抽离纯函数规则模块（牌组生成、升级与过 A 判定、物理座位分队与轮转、主牌与牌力计算、牌型等级判定、扣王与底牌补牌、加权发牌）。
- **新增** `app/games/huolong/bot.js`：抽离机器人/托管自动扣底与自动出牌策略（`getAutoBuryCards`、`getAutoPlayCards`）。
- **精简** `app/games/huolong/index.js`：
  - 接入 `./rules`、`./bot` 及 `../board-common` 断线辅助函数，主文件减少约 310 行。
  - 删除未使用的 `bcryptjs` 引入与废弃 `if (false)` 死代码分支。
  - 修复 `handleLeaveRoom` 异常捕获中误引用未定义变量 `roomId`（应为 `rid`）的隐藏 Bug。
- **新增** `app/scripts/test-huolong-rules.js`：补充 9 项攉龙核心规则与机器人策略单元测试。
- **验证结果**：`test-huolong-rules.js` **9/9 通过**，`npm run verify` **76/76 全部通过**。

---

## [阶段 7] 服务端路由精简与前端样式/脚本去重
- **`app/server.js`**：合并四款游戏重复的登录重定向、大厅入口、WebSocket 升级路由、`/api/lobby/:game/rooms`、`/api/reconnectState`、`/health` 与优雅停机循环，统一通过游戏注册表维护。
- **前端样式去重（消除约 2,620 行重复 CSS）**：
  - `app/public/huolong/css/style.css`（1309 行 → 2 行）：统一 `@import url('/css/style.css')`。
  - `app/public/gomoku/css/style.css`（1332 行 → 15 行）：统一 `@import url('/css/style.css')`，仅保留五子棋专属 `.gomoku-scroll-page` 滚动覆盖规则。
- **前端棋类公共脚本合并（消除约 630 行重复 JS）**：
  - `app/public/js/site-utils.js`：新增 `initBoardGameUtils` 公共棋类工具与 WebSocket 心跳重连底座。
  - `app/public/gomoku/js/utils.js`、`app/public/xiangqi/js/utils.js`、`app/public/go/js/utils.js`：各精简为 2 行配置调用，对外暴露的所有全局函数与 Socket 类名 100% 保持原样。
- **`package.json`**：新增 `npm run test:rules` 脚本命令。
- **验证结果**：
  - 前端三款棋类 `utils.js` VM 沙箱全符号验证 **全部通过**。
  - `npm run test:rules` **9/9 通过**。
  - `npm run verify` **76/76 全部通过**。

---

## [阶段 8] 清理冗余引擎大文件与废弃脚本（释放 155.59 MB）
- **清理 Pikafish 冗余归档（~119 MB）**：删除历史下载安装包 `app/engines/pikafish/皮卡鱼 20260131.zip`（57.76 MB）及重复解压目录 `app/engines/pikafish/pikafish/`（含冗余 CPU 版本可执行文件与重复 `pikafish.nnue`），保留运行所需的 `pikafish.exe` 与 `pikafish.nnue`。
- **清理 KataGo 冗余文件（~36.5 MB）**：删除与 `b10c384h6nbttflrs.bin` 重复的压缩模型 `b10c384h6nbttflrs.bin.gz`（36.47 MB）、空残留目录 `katago-v1.18.1-opencl-windows-x64/`、5 个未引用的 `*_example.cfg` 示例配置与历史旧日志 `gtp_logs/`，保留 `default_gtp.cfg`、`tune_device1.cfg`、`KataGoData` 与双模型文件。
- **清理废弃脚本**：删除一次性历史迁移脚本 `app/scripts/migrate-users.js`（用户字段补全已由 `shared/index.js` 运行时自动处理）。
- **验证结果**：KataGo（双模型）、Pikafish、Rapfi 引擎状态检测全部正常，`npm run verify` **76/76 全部通过**。

---

## [阶段 9] 清理后端死代码与继续抽取棋类公共 WS 处理器
- **`app/games/huolong/index.js`**：
  - 删除零引用的遗留路由 `/api/huolong/resetSession`（已由统一 `/api/resetSession` 替代）、删除未使用的 `express-rate-limit` 引入与重复 `authRateLimiter`。
  - 合并 `/api/huolong/cardStyle` 与 `/api/huolong/theme` 重复代码为 `registerUserPrefRoute`。
- **`app/games/board-common.js`**：新增 `createBoardHandlers`，统一抽取五子棋、中国象棋、围棋三套后端完全一致的 `replyRoomPresence`、`handleLeaveRoom`、`handleAddBotToSeat`、`handleRemoveBot`、`handleReady`、`handleIdentify`。
- **`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`、`app/games/go/index.js`**：接入 `createBoardHandlers`，再消除约 **700 行**重复后端代码。
- **验证结果**：`npm run test:rules` **9/9 通过**，`npm run verify` **76/76 全部通过**。

---

## [阶段 10] 前端棋类大厅/房间脚本合并与冗余样式精简
- **`app/public/js/site-utils.js`**：新增 `initBoardGameHome` 与 `initBoardGameRoom` 两个公共棋类页面底座，统一处理登录态恢复、房间列表渲染、断线 60 秒倒计时、准备/机器人占位与引擎配置弹窗。
- **前端棋类大厅精简**：
  - `app/public/gomoku/js/home.js`（201 行 → 12 行）
  - `app/public/xiangqi/js/home.js`（201 行 → 12 行）
  - `app/public/go/js/home.js`（366 行 → 156 行，仅保留围棋独有的 KataGo 模型/预设/状态轮询逻辑）
- **前端棋类房间精简**：
  - `app/public/gomoku/js/room.js`（250 行 → 17 行）
  - `app/public/xiangqi/js/room.js`（252 行 → 18 行）
  - `app/public/go/js/room.js`（260 行 → 18 行，同时修复原保存配置时误调用不存在函数 `showGoNotification` 的隐藏 Bug）
- **样式精简**：`app/public/go/css/style.css` 与 `app/public/xiangqi/css/style.css` 移除与全局 `/css/style.css` 重复的 `.notification` 基础定位和 `@keyframes slideDown` 动画，仅保留滚动与配色覆盖。
- **验证结果**：
  - `app/` 与 `scripts/` 全部 JS 文件 `node --check` 0 报错。
  - 五子棋 / 象棋 / 围棋前端 `utils.js` + `home.js` + `room.js` VM 沙箱全符号验证 **全部通过**。
  - `npm run test:rules` **9/9 通过**，`npm run verify` **76/76 全部通过**。

---

## [阶段 11] 游戏按需加载开关与 VIP 专属权限体系
- **`app/shared/index.js`**：
  - 新增 `ENABLED_GAMES`（按需启用游戏列表，默认全启用）与 `VIP_ONLY_GAMES`（VIP 专属游戏列表，默认空）环境变量解析。
  - 用户模型新增 `vip`（布尔）与 `allowedGames`（单游戏白名单数组）字段；`publicUserPayload` 同步返回 `vip`、`allowedGames`、`enabledGames`、`vipOnlyGames`、`accessibleGames`。
  - `/api/roomAccess` 接入游戏启用状态与 VIP 权限校验（无权限返回 403）。
- **`app/server.js`**：
  - 仅加载并挂载 `ENABLED_GAMES` 中启用的游戏模块与对应 AI 引擎（例如纯攉龙模式 `ENABLED_GAMES=huolong` 不预热 KataGo，零引擎内存占用）。
  - `/api/lobby/:game/rooms` 接入 VIP 权限校验；`/health` 返回 `enabledGames` 与 `vipOnlyGames`。
- **`app/games/board-common.js`、`go/index.js`、`gomoku/index.js`、`xiangqi/index.js`**：
  - 新增 `requireGameSession`，为棋类 WebSocket `identify` 与三大 AI 引擎配置接口补充 VIP 权限全链路拦截。
- **`app/public/login.html`、`app/public/js/site-utils.js`**：
  - 游戏选择器根据服务端权限动态隐藏未启用游戏、为 VIP 游戏展示「VIP 专属 / VIP 已解锁」角标并拦截无权限点击。
- **验证结果**：默认全量回归 `npm run verify` **76/76 全部通过**；VIP 与 `ENABLED_GAMES` 全链路专项验证（普通用户/VIP/单游戏白名单 + HTTP/WS 拦截）全部通过。

---

## [阶段 12] SQLite 持久化存储、重启免掉线会话、战绩排行榜与手机端登录稳固
- **新增** `app/shared/db.js`：基于 Node.js 原生 `node:sqlite`（WAL 模式、零原生编译依赖），建表 `users`、`sessions`、`match_records`；首次启动自动从旧 `users.json` 无损导入，支持通过 `STORAGE_MODE=json` 回退。
- **`app/shared/index.js`**：
  - 用户读写与积分变更接入 SQLite（`adjustUserScore` 升级为 SQL 原子加减，彻底消除并发结算竞态）。
  - 登录会话双写内存热缓存与 SQLite `sessions` 表，**服务器重启后已登录用户免掉线**。
  - 新增 `GET /api/leaderboard`（积分排行榜）与 `GET /api/records`（个人近期战绩）。
- **`app/games/huolong/index.js`**：完局结算 `endGame` 自动将对局胜负与积分明细写入 `match_records`。
- **`app/server.js`**：`/health` 返回当前 `storage` 类型；优雅停机保留持久化会话（可通过 `CLEAR_SESSIONS_ON_SHUTDOWN=1` 强制清理）并安全关闭数据库连接。
- **`app/public/js/site-utils.js`**：保留多标签 `sessionStorage` 隔离的同时增加 `localStorage` 兜底恢复，解决手机浏览器/微信切后台丢失登录态的问题。
- **新增** `app/scripts/admin-user.js`：命令行用户管理工具（支持 `list`、`set-vip`、`set-games`、`set-bot`、`set-score`）。
- **验证结果**：`npm run verify` **77/77 全部通过**（使用独立临时 DB 隔离测试）；服务器重启会话保持 + `admin-user.js set-vip` 专项验证全部通过。

---

## [阶段 13] 攉龙熟人密码房、一键快速匹配、断线自动托管与公网风控
- **`app/games/huolong/index.js`**：
  - 新增 `POST /api/huolong/rooms/create`（创建 6 位随机房号熟人房，支持可选密码、不展示在公开大厅、全员离开或空置超时自动回收）。
  - 新增 `POST /api/huolong/rooms/join`（按房号校验密码后签发房间令牌）。
  - 新增 `POST /api/huolong/rooms/quickMatch`（一键匹配当前最接近开局的公开桌）。
  - 新增 `FAIR_DEAL_PUBLIC=1` 开关（开启后强制纯随机公平发牌，屏蔽权重加成）。
  - 新增对局中断线 15 秒自动托管代打（重连立即自动解除托管，可通过 `HUOLONG_AUTO_TRUSTEE=0` 关闭）。
- **`app/shared/index.js`、`app/games/board-common.js`**：
  - `/api/roomAccess` 支持攉龙 6 位私人房号（`100000~999999`）。
  - 新增 `checkWsRateLimit`（单连接滑动窗口防刷包限流），统一接入攉龙与三款棋类 WebSocket 入口。
  - 新增 `DISABLE_DIRECT_EMAIL_RESET=1` 开关，公网部署可一键关闭裸邮箱直接重置密码。
- **`app/public/huolong/index.html`、`app/public/huolong/js/home.js`**：大厅新增「快速开始 / 熟人开房 / 房号加入」入口与密码弹窗。
- **验证结果**：`npm run test:rules` **9/9 通过**，`npm run verify` **85/85 全部通过**（含密码房创建/错密拦截/空房自动销毁、快速匹配、WS 高频限流验证）。

---

## [阶段 14] 补齐 Linux 云服务器一键部署套件
- **新增** `ecosystem.config.js`：PM2 生产守护配置（单实例防状态分裂、512M 内存上限自动重启、日志合并与生产环境变量预设）。
- **新增** `.env.example`：全量环境变量说明模板（游戏按需开关、VIP 游戏配置、公平发牌、托管、存储模式、AI 引擎开关）。
- **新增** `deploy/nginx.conf.example`：Nginx HTTPS + WebSocket WSS 反向代理与 Gzip 压缩配置模板。
- **新增** `deploy/DEPLOY.md`：Linux 云服务器部署、免费 SSL 证书、VIP 用户命令行管理与 SQLite 定时备份操作指南。
- **验证结果**：`ecosystem.config.js` 及全量 JS 语法检查 0 报错，`npm run test:rules` **9/9 通过**，`npm run verify` **85/85 全部通过**。

---

## [阶段 15] 千人在线核心优化、方案二部署归整与全目录深度清理（再释放 65.16 MB）
- **千人在线核心优化（1–3 项）**：
  - **动态公开房扩容与回收**：`app/games/huolong/index.js` 保留 1–10 号常驻公开桌，满员时「快速开始」自动动态创建 `11~500` 号公开桌（上限由 `HUOLONG_MAX_PUBLIC_ROOMS` 控制，最高支撑 500 桌 / 2,000 人同时在线），空闲无人后自动回收销毁；`app/shared/index.js` 同步放宽攉龙 `/api/roomAccess` 公开房号上限至 500。
  - **大厅列表广播节流防风暴**：`app/games/huolong/index.js` 与 `app/games/board-common.js` 的 `broadcastRoomList()` 升级为可配置间隔（`LOBBY_BROADCAST_INTERVAL_MS`，默认 400ms）的合并推送 + 单次 JSON 序列化，避免千人进出引发广播风暴。
  - **动静分离 CDN 前缀**：`app/shared/index.js` 新增 `CDN_BASE_URL` 配置与 `GET /api/site-config` 接口并在 `publicUserPayload` 下发；`app/public/huolong/js/utils.js` 合并三套重复牌面/卡背渲染函数并统一接入 `getCdnAssetUrl()`，配置 OSS/CDN 域名后牌面图片直连 CDN，不配置则保持本地加载不变。
- **方案二部署文档与目录归整**：
  - 更新 `deploy/DEPLOY.md` 将「方案二：国内云服务器（企业/个体主体备案）+ OSS/COS + 国内 CDN」设为首选主方案，并补充完整动静分离与上线步骤。
  - 将根目录 `.env.example` 与 `ecosystem.config.js` 统一收纳进 `deploy/` 目录并补充千人在线参数。
- **根目录与全子目录深度清理（再释放 65.16 MB）**：
  - 将 `pokers/dogs/optimized/`、`pokers/dora2/optimized/` 归位合并至 `pokers/dogs/`（1.98 MB）与 `pokers/dora2/`（1.65 MB）并删除 `optimized/` 子目录，直接释放约 **65.1 MB**（现 `pokers/` 全套总计仅 ~6.3 MB，方便直接同步 OSS/CDN）。
  - 删除 `.cursor/`、`.vscode/`、`app/engines/katago/README.txt`、`app/engines/rapfi/.gitignore`、旧冒烟脚本 `app/scripts/smoke-api.js`、历史调参脚本 `app/scripts/simulateDealWeights.js`，并清理旧日志文件。
  - 精简 `package.json` 脚本，保留 `start`、`dev`、`admin`、`test:rules`、`verify`。
- **验证结果**：
  - `app/`、`scripts/`、`deploy/` 全量 JS `node --check` **0 报错**。
  - 攉龙前端 `CDN_BASE_URL` 路径拼接 VM 沙箱验证 **全部通过**。
  - `npm run test:rules` **9/9 通过**，`npm run verify` **86/86 全部通过**。

---

## [阶段 16] 清理已迁移废弃的 `users.json`
- **确认迁移完成**：核验 `data/huolong.db` 已完整保留原 10 个老用户数据，默认 SQLite 模式下不再依赖旧 JSON 文件。
- **清理冗余文件**：删除根目录旧用户数据文件 `users.json`。
- **验证结果**：删除后重新执行 `npm run test:rules`（**9/9 通过**）与 `npm run verify`（**86/86 全部通过**），服务与测试均零异常。

---

## [阶段 17] 新增根目录跨设备协作规范 `AGENTS.md`
- **新增** `AGENTS.md`：汇总沉淀项目负责人对 AI 助手的全部长期要求（基础命令直接执行、长期记忆触发约定、每改必记 `CHANGELOG.md`、稳定性优先、代码精简去重与根目录整洁、每改必测并覆盖多人网络并发场景、公网联机与 VIP 权限方向、方案二千人在线部署选型、SQLite 与 CLI 用户管理及新设备快速接手说明）。
- **跨设备自动生效**：采用 Antigravity 及主流 AI 工具通用的根目录 `AGENTS.md` 标准文件名，项目同步到其他设备后即可自动加载。
- **验证结果**：校验 `AGENTS.md` 大小合规（< 24 KB 规则上限），执行 `npm run test:rules`（**9/9 通过**）与 `npm run verify`（**86/86 全部通过**）。

---

## [阶段 18] 新增数据库表结构与字段说明文档
- **新增** `deploy/DATABASE.md`：完整记录 `data/huolong.db`（SQLite WAL 模式）的 3 张数据表（`users`、`sessions`、`match_records`）、索引及全部字段的类型、默认值、代码属性映射、业务用途与手动改库注意事项（放在 `deploy/` 下既保持根目录整洁又避免被 `.gitignore` 忽略 `data/` 导致无法随代码同步）。
- **更新** `AGENTS.md`：在「关键文档」索引中补充 `deploy/DATABASE.md` 入口。
- **验证结果**：`npm run test:rules` **9/9 通过**，`npm run verify` **86/86 全部通过**。

---

## [阶段 19] 重构 VIP 权限为棋类机器人专属并清理冗余 `allowed_games`
- **移除冗余 `allowed_games` 与游戏入口拦截**：
  - **`app/shared/db.js`**：从 `users` 表结构中移除冗余字段 `allowed_games`，并在启动时对存量数据库（`data/huolong.db`）自动执行 `ALTER TABLE users DROP COLUMN allowed_games` 平滑迁移（存量 10 个用户数据零丢失）。
  - **`app/shared/index.js`、`app/server.js`、`app/scripts/admin-user.js`**：清理 `allowedGames`、`VIP_ONLY_GAMES`、`vipOnlyGames`、`accessibleGames`、`canUserAccessGame` 及 `admin-user.js set-games` 子命令；新增 `userIsVip` 辅助函数；所有已启用游戏（`ENABLED_GAMES`）对全体登录用户开放进入与真人对战。
- **限制中国象棋、围棋、五子棋机器人仅限 VIP 使用**：
  - **`app/games/board-common.js`、`app/games/gomoku/index.js`**：移除棋类大厅/进房 VIP 拦截；在 `handleAddBotToSeat`、`handleRemoveBot` 及五子棋人机再来一局逻辑中增加 `userIsVip` 校验（非 VIP 返回错误提示「仅 VIP 用户可使用棋类机器人」）。
  - **`app/public/js/site-utils.js`、`app/public/login.html`**：移除登录选择页卡片灰显锁与旧角标样式；棋类房间空位仅对 VIP 用户渲染「加机器人 / 移除」按钮（非 VIP 显示「VIP 可加机器人」提示，并在 `syncProfile` 后即时刷新状态）。
- **文档、部署配置与长期记忆同步**：
  - 同步更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md`、`deploy/.env.example`、`deploy/ecosystem.config.js` 与 `AGENTS.md`（含追加「以后的执行逻辑统一使用中文」长期记忆）。
- **测试验证**：
  - **`app/scripts/verify-all.js`**：新增五子棋、中国象棋、围棋三款棋类的非 VIP 机器人拦截验证、CLI 在线开通 VIP 即时生效验证及 VIP 添加/移除机器人全流程回归用例。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **97/97 全部通过**。

---

## [阶段 20] 合并 `ai_help` 至 `vip` 并统一三款棋类 AI 提示权限
- **合并并清理 `ai_help` 字段**：
  - **`app/shared/db.js`、`app/shared/index.js`、`app/scripts/admin-user.js`**：启动时自动将存量数据库 `users.ai_help = 1` 的用户无损合并为 `vip = 1` 并删除冗余列 `ai_help`；同步从用户模型、注册默认值与 CLI 列表中清理 `aiHelp`。
- **统一棋类（围棋、中国象棋、五子棋）AI 提示 VIP 鉴权与代码复用**：
  - **`app/games/go/index.js`、`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`**：三款棋类对局 AI 提示接口统一改为 `userStore.userIsVip(player.name)` 校验，非 VIP 用户请求一律拦截提示「仅 VIP 用户可使用棋类 AI 提示」。
  - **修复隐藏 Bug**（`app/games/xiangqi/index.js`）：新增 `normalizeXiangqiMove` 统一兼容 Pikafish（`{from, to}`）与内置 JS AI（`{fromRow, fromCol, toRow, toCol}`）两种返回格式，修复关闭本地 Pikafish 引擎时象棋机器人走棋与 AI 提示报 `TypeError` 的问题。
  - **`app/public/js/site-utils.js`、`app/public/go/js/game.js`、`app/public/gomoku/js/game.js`、`app/public/xiangqi/game.html`、`app/public/xiangqi/js/game.js`**：提取公共 `refreshBoardVipAccess` 函数（消除重复拉取资料代码），三款棋类统一仅在 VIP 用户且轮到本人行棋时显示「AI 提示」按钮。
- **文档与长期记忆同步**：
  - 同步更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md` 与 `AGENTS.md`（追加记录“棋类以后统一指代围棋、中国象棋、五子棋”）。
- **测试验证**：
  - **`app/scripts/verify-all.js`**：新增非 VIP 请求三款棋类 AI 提示拦截验证，以及 VIP 在三款棋类人机对局中获取 AI 提示的端到端回归测试。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **102/102 全部通过**。

---

## [阶段 21] 新增根目录优化计划文档 `OPTIMIZATION_PLAN.md` 并固化生成物路径约定
- **新增** `OPTIMIZATION_PLAN.md`：在项目根目录统一存放项目优化空间评估报告与分批实施计划，方便随时查阅、按需保留或删除。
- **更新** `AGENTS.md`：在根目录规范、关键文档索引及「用户长期记忆追加区」中固化约定——以后 AI 生成的评估报告、分析、优化计划等文件统一直接放在项目根目录，由项目负责人自行决定保留或删除。
- **验证结果**：`npm run test:rules` **9/9 通过**，`npm run verify` **102/102 全部通过**。

---

## [阶段 22] 完成第一批安全加固与核心性能改造（管理员角色 + 单行读写 + XSS/限流防护）
- **管理员角色与 AI 引擎配置隔离**：
  - **`app/shared/db.js`、`app/shared/index.js`、`app/scripts/admin-user.js`**：`users` 表新增 `role` 字段（默认 `'user'`，管理员为 `'admin'`，存量 `data/huolong.db` 自动平滑迁移新增该列）；`publicUserPayload` 下发 `role` 与 `isAdmin`；CLI 新增 `npm run admin -- set-role <用户名> admin|user`。
  - **`app/games/board-common.js`、`go/index.js`、`gomoku/index.js`、`xiangqi/index.js`**：新增 `requireAdminGameSession`，三大 AI 引擎配置/模型/状态接口统一限制仅管理员访问（普通用户返回 `403`）。
  - **`app/public/js/site-utils.js`、`go/room.html`、`gomoku/room.html`、`xiangqi/room.html`、`go/index.html`、`go/js/home.js`**：三款棋类房间「引擎配置」按钮及围棋大厅 KataGo 面板默认隐藏，仅管理员登录可见。
- **用户读写升级为单行读 + 按列原子更新**：
  - **`app/shared/db.js`、`app/shared/index.js`、`app/games/huolong/index.js`、`app/scripts/admin-user.js`**：新增 `idx_users_email_lower` 索引、`getUserByEmail`、`updateUserFields`；登录、注册、修改资料、修改主题/牌面、CLI 管理命令全部改为单行主键读写与按列 `UPDATE`，彻底消除全表重写瓶颈与跨进程覆盖积分风险。
- **XSS、反馈限流与公网密码重置加固**：
  - **`app/shared/index.js`**：`/api/register` 增加用户名白名单校验（1–20 位中英文、数字、下划线或短横线）。
  - **`app/public/js/site-utils.js`**：新增公共 `escapeHtml`，棋类大厅与房间所有用户名渲染全部转义。
  - **`app/games/huolong/index.js`**：`/api/huolong/feedback` 新增按用户限流（每小时 5 次），图片上限收紧为最多 3 张、单张 base64 ≤ 1.5MB。
  - **`deploy/.env.example`、`deploy/ecosystem.config.js`**：生产环境默认将 `DISABLE_DIRECT_EMAIL_RESET` 设为 `1`（关闭裸邮箱直接重置密码）。
- **文档与测试验证**：
  - 同步更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md` 与 `OPTIMIZATION_PLAN.md`（从待办计划中移除已完成的第一批优化项），并在 `AGENTS.md` 固化「已完成的优化需及时从 `OPTIMIZATION_PLAN.md` 删除」约定。
  - **`app/scripts/verify-all.js`**：新增非法 XSS 用户名注册拦截、非管理员访问三大引擎接口 `403`、CLI 在线设置管理员生效、反馈高频限流 `429` 回归用例。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **106/106 全部通过**。

---

## [阶段 23] 棋类引擎配置统一移至大厅、修复认输与战绩索引、补齐安全头与热备份
- **五子棋与象棋引擎配置统一移至游戏大厅（参考围棋大厅位置，仅管理员可见）**：
  - **`app/public/js/site-utils.js`**：在 `initBoardGameHome` 中抽取公共大厅引擎配置底座（支持强度预设与自定义配置保存，仅管理员加载显示），并清理房间页重复弹窗逻辑。
  - **`app/public/gomoku/index.html`、`gomoku/js/home.js`、`xiangqi/index.html`、`xiangqi/js/home.js`**：在各自大厅页顶部用户信息下方加入 `#adminEnginePanel`（默认隐藏、仅管理员可见）。
  - **`app/public/gomoku/room.html`、`xiangqi/room.html`、`go/room.html` 及对应 `room.js`**：移除房间页重复的「引擎配置」按钮与弹窗，三款棋类统一在大厅管理引擎配置。
- **修复功能缺陷并接入三款棋类战绩**：
  - **`app/games/xiangqi/index.js`**：修复 `handleResign` 误用 `opponent.username` 导致胜者显示 `undefined` 的 Bug，补齐认输 +10/-10 积分结算与战绩写入；同步修复 `scheduleBotMove` 字段误用并精简日志。
  - **`app/games/go/index.js`**：完善 `resign` 认输逻辑，返回真实胜者用户名、结算 +10/-10 积分、保存 `lastFinishedState`、重置准备状态并广播 `readyUpdate`，同步写入战绩。
  - **`app/games/board-common.js`、`gomoku/index.js`**：新增公共 `recordBoardMatch`，三款棋类完局与认输全部自动写入 `match_records`。
- **数据库索引、安全响应头、监控、热备份与废弃代码清理**：
  - **`app/shared/db.js`**：新增排行榜索引 `idx_users_score`、战绩玩家关联表 `match_players` 与索引 `idx_match_players_user`（含存量自动回填），`getRecentRecordsForUser` 改为 `JOIN` 精准查询。
  - **`app/server.js`**：新增基础安全响应头中间件（`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`）；`/health` 新增 `onlineWs`、`memoryMB` 与各游戏 `activeRooms` 监控字段。
  - **`app/scripts/backup-db.js`、`package.json`、`deploy/DEPLOY.md`**：新增 SQLite WAL 原生 `VACUUM INTO` 安全热备份脚本 `npm run backup`（自动清理 14 天前旧备份）；`package.json` 补充 `"engines": { "node": ">=22.5.0" }`。
  - **`app/shared/index.js`、`app/shared/db.js`、`app/public/xiangqi/js/game.js`、`app/scripts/verify-all.js`**：彻底移除废弃的 `users.json` 回退分支与象棋前端 18 处刷屏调试日志（净精简约 140 行冗余代码）。
- **文档与测试验证**：
  - 更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md`，并从 `OPTIMIZATION_PLAN.md` 删除本次所有已完成优化条目。
  - **`app/scripts/verify-all.js`**：新增安全头与监控字段验证、三款棋类大厅引擎配置面板验证、象棋/围棋认输胜者名与战绩精准查询验证及 SQLite 运行期热备份验证。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **114/114 全部通过**。

---

## [阶段 24] 新增全站「我的战绩 / 积分排行榜」前端弹窗并完成剩余高优优化项
- **全站「我的战绩 / 积分排行榜」前端弹窗**：
  - **`app/public/js/site-utils.js`**：封装全站复用的 `openRecordsModal()` 与 `openLeaderboardModal()`（动态模态框，支持标签切换、一键刷新、胜负/红绿积分变动展示、VIP 标识与本人高亮、全量 `escapeHtml` 转义）。
  - **`app/public/login.html`、`huolong/index.html`、`gomoku/index.html`、`xiangqi/index.html`、`go/index.html`**：在游戏选择页与四大游戏大厅顶部统一挂载「我的战绩」「积分榜」入口。
- **继续推进优化计划**：
  - **去除 URL 中的登录 token**（`app/public/js/site-utils.js`）：`enterGame` 跳转不再拼接 `&st=` 参数，直接依赖同源持久化恢复，杜绝 token 泄露到 Nginx 日志与浏览器历史。
  - **后端轻量日志分级**（新增 `app/shared/logger.js`，接入 `app/games/gomoku/index.js`，同步 `deploy/.env.example` / `deploy/ecosystem.config.js`）：支持 `LOG_LEVEL=debug|info|warn|error`，生产默认 `warn` 消除高频刷屏。
  - **棋类房间动态扩容与空闲回收**（`app/games/board-common.js`、`app/shared/index.js`）：保留 1–10 号常驻房，满房时自动扩容至 `BOARD_MAX_ROOMS`（默认 100 桌），空闲无人后自动回收多余动态房。
  - **启动脚本、环境变量与日志轮转**（`start.bat`、`package.json`、`deploy/DEPLOY.md`）：`start.bat` 不再盲目覆盖 PATH 或强杀 3000 端口任意进程，并自动检测加载 `.env`；`package.json` 新增 `npm run start:env`；`deploy/DEPLOY.md` 补充 `pm2-logrotate` 与 KataGo 日志定期清理方案。
- **文档与测试验证**：
  - 从 `OPTIMIZATION_PLAN.md` 删除本次所有已完成优化项（安全、性能、功能缺陷与运维高优项均已清零，仅余 3 项低优先级可选重构）。
  - **`app/scripts/verify-all.js`**：新增全站战绩/积分榜入口验证、URL 脱敏验证及棋类动态扩容房号令牌签发验证。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **116/116 全部通过**。

---

## [阶段 25] 第三方依赖漏洞清零、WS/HTTP 安全加固、棋类公共样式抽离与引擎日志分级
- **第三方依赖安全清零（`package.json` / `package-lock.json`）**：
  - 执行 `npm audit fix` 升级 `express`、`ws`、`body-parser`、`proxy-addr`、`path-to-regexp` 等安全补丁版本，并在 `package.json` 通过官方 `overrides` 将 `qs` 锁定至 `^6.16.3`，生产依赖由 **7 个漏洞（含 2 个严重、3 个高危）清零至 0 vulnerabilities**。
- **WebSocket 与 HTTP 安全边界加固（`app/server.js`）**：
  - `WebSocket.Server` 统一增加单帧上限 `maxPayload`（默认 `64KB`，可通过 `WS_MAX_PAYLOAD` 调整），阻断恶意超大帧 OOM 攻击。
  - 禁用 `X-Powered-By` 框架指纹头，配置 `headersTimeout`（15s）、`requestTimeout`（30s）、`keepAliveTimeout`（65s）防护慢速 HTTP 连接耗尽。
- **棋类公共样式去重（`app/public/css/board-common.css`）**：
  - 抽离围棋、中国象棋、五子棋大厅与房间的公共布局、选座卡片、引擎配置面板与移动端响应式样式，采用 CSS 变量区分三款棋主题色，精简 6 个 HTML 文件约 **153 行重复内联 CSS**。
- **后端引擎日志分级收口**：
  - **`app/games/go/index.js`、`app/engines/pikafish/index.js`、`app/engines/rapfi/index.js`**：将高频每步落子与思考结果日志接入 `app/shared/logger.js`（`log.debug` / `log.warn`），受 `LOG_LEVEL` 统一控制。
- **长期记忆、文档与测试验证**：
  - **`AGENTS.md`**：追加长期记忆「不管改什么代码或配置，都必须执行测试验证，且采用安全的方法与安全可靠的第三方包」。
  - **`OPTIMIZATION_PLAN.md`**：删除已完成的「棋类页面公共样式去重」条目。
  - **`app/scripts/verify-all.js`**：新增 `X-Powered-By` 隐藏验证、`/css/board-common.css` 加载验证及 WebSocket 超大帧（>64KB）触发 `1009` 断连防 OOM 验证。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm audit --omit=dev` **0 漏洞**，`npm run test:rules` **9/9 通过**，`npm run verify` **118/118 全部通过**。

---

## [阶段 26] 会话续期、攉龙托管修复与防卡桌、棋类局内对齐、管理后台及文档重排
- **会话与反馈升级**：
  - **`app/shared/index.js`、`app/games/board-common.js`、`app/games/huolong/index.js`**：默认会话有效期延至 7 天（`SESSION_TTL_MS` 可调），WS 心跳 `clientPing` 自动续期，解决长对局 30 分钟后被踢回登录页问题。
  - **`app/shared/db.js`、`app/games/huolong/index.js`**：新增 `feedbacks` 表与 `data/feedback_uploads/`，玩家反馈不再写入项目根目录。
- **攉龙 4 人玩法优化**：
  - **`app/games/huolong/index.js`**：修复断线 15 秒自动托管误写 `currentTurnIndex`（应为 `currentTurn`）导致未生效的 Bug；新增公开房每手 30 秒出牌倒计时（`HUOLONG_TURN_TIMEOUT_SEC`），超时自动托管出牌防恶意卡桌（私人房不限时）。
  - **`app/public/huolong/room.html`、`huolong/js/room.js`、`app/public/js/auth.js`**：攉龙房间新增「邀请好友」一键复制邀请链接（`?invite=huolong:<roomId>`），好友点开登录后直达进房。
- **棋类局内功能对齐**：
  - **`app/games/gomoku/index.js`、`gomoku/game.html`、`gomoku/js/game.js`**：补齐五子棋「认输」前后端（含积分与战绩）。
  - **`app/games/board-common.js`、`xiangqi/index.js`、`go/index.js` 及前端 `game.html` / `game.js`**：补齐象棋与围棋「再来一局」前后端，无需退回大厅即可续局。
- **手机端管理后台、战绩胜率与 Nginx 分流**：
  - **`app/shared/index.js`、`app/public/login.html`、`app/public/js/site-utils.js`**：新增仅管理员可用的 `/api/admin/users`、`/api/admin/user`、`/api/admin/feedbacks` 与手机端「管理后台」弹窗；战绩弹窗顶部新增总场次/胜场/胜率/净积分总览。
  - **`deploy/nginx.conf.example`**：补充 `/css/`、`/js/` Nginx 静态直出分流配置。
- **文档与测试验证**：
  - 重排精简 `deploy/DATABASE.md`；新增全项目功能总览 `deploy/FEATURES.md`；更新 `AGENTS.md`（追加简洁不赘述与功能更新必记录长期记忆）。
  - 全量修改 JS 文件 `node --check` **0 报错**，`npm audit --omit=dev` **0 漏洞**，`npm run test:rules` **9/9 通过**，`npm run verify` **124/124 全部通过**。

---

## [阶段 27] 强化多人网络与复杂掉线重连自动化回归测试
- **`AGENTS.md`**：细化测试规范，明确必须覆盖 4 人局单人断线重连、多人并发断线分批重连、连续抖动断线重连、准备/局中不丢座与不重复占座等场景。
- **`app/scripts/verify-all.js`**：在攉龙 4 人对局回归中新增 5 项复杂掉线重连用例（单人掉线通知同桌 3 人并重连恢复、双人并发掉线后并发查 `/api/reconnectState` 并分批重连不误关房、同一玩家连续 2 次网络抖动掉线重连）。
- **验证结果**：`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **129/129 全部通过**。

---

## [阶段 28] 固化“代码与文档全量同步”规范并补齐部署/配置文档遗漏项
- **`AGENTS.md`**：将「每次更新功能，所有涉及的代码和文档都要同步更新，不要遗漏」写入核心协作原则与长期记忆区，明确覆盖 `CHANGELOG.md`、`deploy/FEATURES.md`、`deploy/DATABASE.md`、`deploy/DEPLOY.md`、`deploy/.env.example`、`deploy/ecosystem.config.js`、`OPTIMIZATION_PLAN.md` 等关联文档。
- **`deploy/.env.example`、`deploy/ecosystem.config.js`、`deploy/DEPLOY.md`**：同步补齐近期新增环境变量（`SESSION_TTL_MS`、`HUOLONG_TURN_TIMEOUT_SEC`、`WS_MAX_PAYLOAD`）、网页/手机端管理后台说明及 `npm run start:env` 启动方式，并移除已废弃的 `users.json` 回退注释。
- **验证结果**：`node --check deploy/ecosystem.config.js` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **129/129 全部通过**。

---

## [阶段 29] 统一权限归口至 VIP，移除冗余 `bot_access` 与 `card_counter` 字段
- **数据库与用户层**：
  - **`app/shared/db.js`、`app/shared/index.js`**：移除 `users.bot_access` 与 `users.card_counter` 字段定义及接口读写逻辑，启动时自动 `ALTER TABLE users DROP COLUMN` 清理本地/线上旧表中的冗余列（已验证 `data/huolong.db` 自动完成迁移且 10 个账号数据无损）。
- **游戏权限与管理端**：
  - **`app/games/huolong/index.js`、`app/public/huolong/js/utils.js`、`game.js`、`room.js`**：攉龙添加/移除机器人与记牌器统一改为校验 `vip === true`，非 VIP 一律拦截并隐藏入口。
  - **`app/public/js/site-utils.js`、`app/scripts/admin-user.js`**：手机端管理后台与命令行 CLI 移除独立的攉龙机器人开关（`set-bot`），统一由 VIP 权限控制全站机器人（攉龙 + 棋类）、棋类 AI 提示与攉龙记牌器。
- **回归测试与文档全量同步**：
  - **`app/scripts/verify-all.js`**：补充用户资料移除 `botAccess`/`cardCounter` 断言，以及攉龙非 VIP 拦截与 VIP 添加机器人回归用例。
  - 同步更新 `deploy/DATABASE.md`、`deploy/FEATURES.md`、`deploy/DEPLOY.md`、`deploy/.env.example`、`deploy/ecosystem.config.js`、`AGENTS.md`。
- **验证结果**：全部修改 JS `node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **131/131 全部通过**。

---

## [阶段 30] 重构管理后台（显式保存 + 远程设管理）并挂载到全站游戏大厅
- **`app/public/js/site-utils.js`**：
  - 重构管理后台弹窗：彻底移除已无用的机器人管理列；改为行内编辑 **积分输入框 / VIP 复选开关 / 角色下拉（普通/管理员）** + 显式 **「保存」** 按钮确认提交（有改动时高亮为 `保存*`，未改时置灰，防误触）；当前登录管理员本人禁用角色下拉防止误取消自身权限。
  - 修复手机端表格横向滚动（`.admin-table-wrap`）、深色表单样式、回车搜索与刷新逻辑；全部改用事件委托 + `data-username`，消除内联 `onclick` 拼接风险。
  - 新增 `syncAdminEntryButtons()`，页面加载并拉取 `/api/profile` 后自动显示/隐藏所有大厅的管理员入口按钮。
- **`app/public/huolong/index.html`、`gomoku/index.html`、`xiangqi/index.html`、`go/index.html`、`login.html`、`app/public/css/style.css`**：
  - 在四大游戏大厅及游戏选择页顶部统一挂载仅管理员可见的 **「管理后台」** 入口按钮；并为攉龙大厅 `.player-setup` 补齐桌面端 `flex-wrap: wrap` 与按钮 `white-space: nowrap`，避免窄屏时按钮挤出视图。
- **测试与文档同步**：
  - **`app/scripts/verify-all.js`**：补充四大游戏大厅管理后台入口断言，以及远程修改角色/积分与禁止取消自身管理员的回归用例。
  - 同步更新 `deploy/FEATURES.md`、`deploy/DEPLOY.md`。
- **验证结果**：`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **132/132 全部通过**。

---

## [阶段 31] 修复攉龙规则文档 `/huolong/rules.md` 缺失报错
- **`app/games/huolong/rules.md`**：补齐攉龙规则 Markdown 文档（涵盖 3 副牌 162 张分队、亮王叫主、埋底与大王扣底换牌、主牌大小、跟牌规则、计分升级与托管/逃跑机制），修复点击「游戏规则」触发 `GET /huolong/rules.md` ENOENT 报错的问题。
- **`app/scripts/verify-all.js`**：新增 `GET /huolong/rules.md` 返回 200 及正文有效性的回归断言，防止文档再次遗失。
- **验证结果**：`npm run test:rules` **9/9 通过**，`npm run verify` **133/133 全部通过**。

---

## [阶段 32] 新增三级角色体系（超级管理员 > 管理员 > 普通）与防越权校验
- **后端角色层级与防越权**：
  - **`app/shared/db.js`、`app/shared/index.js`**：扩展 `users.role` 支持 `superadmin` / `admin` / `user`（权重 `2 > 1 > 0`），`publicUserPayload` 增加 `isSuperAdmin`；`POST /api/admin/user` 强制执行层级防越权：禁止低级操作上级、禁止修改自身角色、**平级角色无法调整同级账号的角色**、禁止赋予高于或等于自身级别的角色（即仅 `superadmin` 可在后台任免 `admin`）。
- **管理后台与 CLI 同步**：
  - **`app/public/js/site-utils.js`**：展示 `[超管]` / `[管]` 标识；按当前登录角色层级自动控制行内编辑与角色下拉框权限（仅超管可调整下级角色，普通管理员对上级行只读、对平级禁用角色修改）。
  - **`app/scripts/admin-user.js`**：`set-role` 支持 `superadmin | admin | user`。
  - **数据配置**：已将 `data/huolong.db` 中 `gml` 设为 `superadmin`，其余 9 个账号全部设为 `user`。
- **测试与文档全量同步**：
  - **`app/scripts/verify-all.js`**：新增三级角色权限矩阵、平级提权拦截与下级越权拦截回归用例。
  - 同步更新 `deploy/DATABASE.md`、`deploy/FEATURES.md`、`deploy/DEPLOY.md`、`AGENTS.md`。
- **验证结果**：`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **134/134 全部通过**。

---

## [阶段 33] 细化三级角色权限规则并实时同步管理后台角色状态
- **`app/shared/index.js`、`app/public/js/site-utils.js`**：
  - `GET /api/admin/users` 新增返回 `actorRole`（服务端实时读取当前操作者角色），前端管理后台优先依据 `actorRole` 渲染并同步更新 `sessionStorage`，避免旧会话缓存导致超管身份显示滞后。
  - 精确对齐权限规则：**超级管理员（`superadmin`）拥有全部权限**（可对其他账号在 `普通 / 管理员 / 超级管理员` 间自由切换）；**管理员（`admin`）可将普通账号设为管理员**，但不可将管理员降为普通账号、不可设置超级管理员、不可操作超级管理员账号。
- **测试与文档全量同步**：
  - 同步更新 `app/scripts/verify-all.js`、`deploy/DATABASE.md`、`deploy/FEATURES.md`、`deploy/DEPLOY.md`、`AGENTS.md`（同步固化“每次更新后端代码必须检查对应前端页面与脚本，避免前后端逻辑不对应”的长期记忆）。
- **验证结果**：`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **134/134 全部通过**。

---

## [阶段 34] 收紧普通管理员权限：禁止修改积分，仅超级管理员可改分
- **后端权限校验（`app/shared/index.js`）**：`POST /api/admin/user` 修改积分仅对 `superadmin` 开放，普通 `admin` 提交积分变更一律返回 `403`（`仅超级管理员可修改积分`）；普通管理员权限收敛为设置其他管理员（将普通用户设为管理员）与开关 VIP。
- **前端管理后台同步（`app/public/js/site-utils.js`）**：普通管理员打开管理后台时，积分输入框自动置灰禁用（`disabled`）且保存时不提交 `score` 字段，与后端权限完全对应。
- **测试与文档全量同步**：同步更新 `app/scripts/verify-all.js`、`deploy/DATABASE.md`、`deploy/FEATURES.md`、`deploy/DEPLOY.md`、`AGENTS.md`。
- **验证结果**：`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **134/134 全部通过**。

---

## [阶段 35] 修复 JS 缓存导致超管显示滞后、收拢管理后台入口至大厅并统一配色
- **根因修复（`app/shared/index.js`）**：`createStaticOptions` 对 `.js` / `.css` 改为 `Cache-Control: no-cache`（保留 `ETag` 304 协商缓存），解决此前 `/js/site-utils.js` 被浏览器强缓存 1 小时导致前端仍用旧代码把 `superadmin` 显示成「普通」的问题。
- **强化超管显示与收拢入口（`app/public/js/site-utils.js`、`app/public/login.html`）**：
  - 管理后台顶部新增「当前身份：超级管理员 / 管理员」权限提示横幅，用户列显式展示 `[超级管理员]` / `[管理员]` 标识与 `超级管理员` 角色值。
  - 移除 `login.html`（游戏选择页）的管理后台按钮，仅保留在四大游戏大厅中。
- **统一大厅按钮配色（`huolong/index.html`、`gomoku/index.html`、`xiangqi/index.html`、`go/index.html`）**：移除管理后台按钮内联金色覆盖样式，完全复用各游戏大厅既有按钮类（`.btn-rules` / `.btn-link`）配色与主题联动。
- **文档与测试同步**：同步更新 `deploy/FEATURES.md`、`deploy/DEPLOY.md`；`node --check` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **134/134 全部通过**。

---

## [阶段 36] 完成攉龙前后端大文件模块化拆分与 ESLint 工程化接入（清零优化计划）
- **攉龙后端模块化拆分（`app/games/huolong/`）**：
  - 新增 `routes.js`：独立承载页面访问保护、牌面静态资源、`rules.md`、玩家反馈、主题/牌面偏好及熟人房/快速匹配 HTTP 路由。
  - 新增 `settlement.js`：独立承载每墩结算（`endRound`）与单局终盘结算（`endGame`，含抠底/打通/升级/积分落库与战绩入库）。
  - `index.js` 精简约 550 行，聚焦房间管理、WS 协议分发与出牌状态机（与 `rules.js`、`bot.js` 职责分明）。
- **攉龙前端模块化拆分（`app/public/huolong/js/`）**：
  - 新增 `card-counter.js`：独立承载 VIP 记牌器统计、排序与面板渲染。
  - 新增 `game-panels.js`：独立承载底牌查看弹窗、座位分牌悬浮提示与上一轮出牌回顾（同步补全玩家名 XSS 转义）。
  - `game.js` 精简约 380 行，并在 `app/public/huolong/game.html` 按顺序引入。
- **ESLint 静态代码检查接入**：
  - 安装官方 `eslint`（`devDependencies`，全量 `npm audit` **0 漏洞**），新增根目录 `eslint.config.js`（ESLint 9+ 扁平配置，区分 Node 后端与浏览器前端脚本）与 `npm run lint` 命令。
- **文档与测试同步**：
  - 清空 `OPTIMIZATION_PLAN.md` 已完成待办项；同步更新 `AGENTS.md`、`deploy/FEATURES.md`。
- **验证结果**：`npm audit` **0 漏洞**，`npm run lint` **0 报错**，`npm run test:rules` **9/9 通过**，`npm run verify` **134/134 全部通过**。


---

## [阶段 37] 攉龙局内体验升级（音效/快捷语/智能出牌提示）、全站视觉美化与文档收拢
- **后端核心功能（`app/games/huolong/index.js`、`app/games/huolong/bot.js`）**：
  - 新增攉龙 2v2 预设白名单快捷短语广播（`quickChat`，10 条预设短语 + 3 秒冷却防刷屏）。
  - 新增攉龙智能出牌提示（`requestHint` / `playHint`），严格校验回合归属与 1 秒防抖、绝不读取他人手牌；普通用户返回基础合法建议（`strategy: 'basic'`），VIP 用户启用顺分/压牌/毙牌进阶策略（`strategy: 'vip'`）。
- **前端核心功能（`app/public/js/sound-fx.js`、`app/public/huolong/`、`go/`、`xiangqi/`、`gomoku/`）**：
  - 新建全站零依赖 `Web Audio API` 合成音效模块 `/js/sound-fx.js`（持久化静音开关，无外部 MP3/CDN 流量），覆盖攉龙出牌/回合/亮主扣王/倒计时最后 5 秒/快捷语/胜负及三款棋类落子与回合音效。
  - 攉龙牌桌集成「💡 提示」「💬 快捷语」面板、四方位防 XSS 聊天气泡与左上角静音开关。
- **全站视觉美化（9 个样式与页面文件）**：
  - 统一升级 `app/public/css/style.css`、`board-common.css`、`login.html`、攉龙三页及三款棋类对局页为东方雅致棋牌视觉体系（深青墨玉绒布牌桌、象牙牌面、毛玻璃弹窗、鎏金微动效、主推「攉龙」尊享入口），完整兼容 4 套主题与移动端。
- **文档收拢与冗余清理**：
  - 根目录新建详细全功能说明文档 `README.md`，删除冗余的 `deploy/FEATURES.md` 与 `OPTIMIZATION_PLAN.md`；同步更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md` 与 `AGENTS.md`（固化 AI 团队配置与协作记忆）。
- **验证结果**：`npm audit` **0 漏洞**，`npm run lint` **0 报错**，`npm run test:rules` **13/13 通过**，`npm run verify` **141/141 通过**（新增 7 项回归断言）。


---

## [阶段 38] 每日签到、积分段位、本周活跃榜与公网运营风控基座
- **数据库与持久化（`app/shared/db.js`）**：
  - `users` 表自动迁移新增 `banned` 列（封禁标记），排行榜查询自动过滤已封禁用户。
  - 新增 `daily_checkins(username, checkin_date)` 联合主键表，配合 `BEGIN IMMEDIATE` 事务实现并发防双领原子签到与连续签到计算。
  - 新增 `site_settings(key PRIMARY KEY)` 表，持久化全站实时公告配置。
  - 新增 `getWeeklyLeaderboard`（近 7 天战绩净增积分与完局数聚合）与 `getAdminDbStats`（总用户/今日注册/今日完局/封禁统计）。
- **后端接口与权限风控（`app/shared/index.js`、`app/server.js`、`app/scripts/admin-user.js`）**：
  - 导出 6 级积分段位计算函数 `getScoreRank(score)`（初出茅庐 → 一代龙王），透传至用户信息、排行榜与后台列表。
  - 新增 `GET /api/checkin/status`、`POST /api/checkin`（7 日循环阶梯奖励 `+5/+8/+10/+12/+15/+20/+30`）；扩展 `GET /api/leaderboard?range=all|week`（周榜带 30s 内存短缓存与主动失效）。
  - 新增公开 `GET /api/announcement` 与管理员 `POST /api/admin/announcement`、`GET /api/admin/stats`（整合 `server.js` 实时 WS 与活跃桌监控）。
  - 扩展 `POST /api/admin/user` 支持 `banned` 封禁/解封（严格遵守 `superadmin > admin > user` 权限与防自封），封禁立即清空持久化会话、强踢在线 WS 并拦截登录/会话；CLI 新增 `npm run admin -- ban/unban`。
- **前端与视觉精修（`app/public/js/site-utils.js`、`app/public/css/style.css`、`login.html`、四大游戏大厅）**：
  - 接入顶部全站公告毛玻璃横幅（可关闭、防 XSS）、大厅与选游页「📅 每日签到」脉冲红点按钮与 7 日领奖弹窗、全站段位金属胶囊徽章、总榜/本周榜双 Tab 切换及 4-Tab 管理后台（用户管理+封禁、运营概览、全站公告、玩家反馈），全面适配 4 套主题与移动端。
- **验证与文档同步**：
  - `app/scripts/verify-all.js` 新增 10 项回归断言（含 6 并发防双领签到、周榜/段位、公告与运营概览鉴权、三级角色封禁与强踢拦截），达 **151/151 通过**；同步更新 `deploy/DATABASE.md`、`deploy/DEPLOY.md`、`README.md`。

---

## [阶段 39] 攉龙高潮动效与手牌滑动连选、三款棋类步时防拖局与局内求和
- **攉龙高潮视觉与操作升级（`app/public/huolong/js/effects.js`、`game.js`、`game.html`、`app/public/js/sound-fx.js`）**：
  - 新增 `effects.js`（`window.HuolongFX`）：在非阻塞透明层纯 CSS GPU 合成演出 **亮主/反亮、大王扣底换牌、单墩 ≥25 分高分揽分、闲家抠底成功、打通/连升 ≥3 级（含 16 枚自动回收彩屑）** 5 大高潮动效，4 套浅/深主题高对比适配并尊重 `prefers-reduced-motion`。
  - `sound-fx.js` 新增 4 种 Web Audio 合成音效：`playCardSelect`、`playScoreBurst`、`playKouDi`、`playBlowout`。
  - 攉龙手牌升级为统一 Pointer Events Smart Toggle 拖拽/滑动连选（兼容鼠标左键与手机单指，支持折返缩窄、埋底自动截断 6 张、出牌阶段非回合预理手牌，杜绝 `pointerup + click` 双重抵消）。
- **棋类步时防拖局与局内求和（`app/games/board-common.js`、`go/`、`xiangqi/`、`gomoku/` 前后端）**：
  - 补齐 `app/games/xiangqi/index.js` 走法压入 `moveHistory` 的历史缺口。
  - 在 `board-common.js` 统一实现双人真人公开局单步倒计时（`GOMOKU_TURN_TIMEOUT_SEC=45` / `XIANGQI_TURN_TIMEOUT_SEC=90` / `GO_TURN_TIMEOUT_SEC=90`，人机局不限时），超时判负（`+10/-10`）同步清理断线宽限期防双扣分，支持断线重连精准续时与最后 5 秒滴答提醒。
  - 统一实现三款棋类局内「🤝 求和」（最小手数 10/20 手、每局限 3 次、30 秒冷却、15 秒自动过期、对手落子隐式拒绝、非阻塞毛玻璃确认条、同意 0 分和棋入库）。
- **验证与文档同步**：
  - `app/scripts/verify-all.js` 再增 7 项回归断言（特效/音效静态资源、五子棋步时下发、求和手数/拒绝/30s冷却/同意和棋全流程），同步更新 `deploy/.env.example`、`deploy/ecosystem.config.js`、`deploy/DEPLOY.md`、`README.md`。
  - **最终全量验收结果**：`npm audit` **0 漏洞**，`npm run lint` **0 报错**，`npm run test:rules` **13/13 通过**，`npm run verify` **158/158 全部通过**。


---

## [阶段 40] 三款棋类棋谱落库与独立高清复盘回放页（`/replay.html`）
- **后端棋谱落库与权限接口（`app/shared/db.js`、`app/shared/index.js`、`app/games/board-common.js`、`go/`、`xiangqi/`、`gomoku/`）**：
  - `match_records` 表自动迁移新增 `moves_json` 列；`addMatchRecord` / `recordBoardMatch` 写入紧凑棋谱并返回 `matchId` 透传至全部 `gameEnd` 广播与 `lastFinishedState`。
  - `GET /api/records` 轻量扩展 `hasReplay` 与 `moveCount`（不膨胀列表）；新增 `GET /api/records/:id/replay`（仅限参战真人本人或 `admin`/`superadmin` 访问，他人返回 `403`）。
- **独立复盘页与双入口（`app/public/replay.html`、`app/public/js/replay.js`、`site-utils.js`、`go/xiangqi/gomoku/js/game.js`）**：
  - 新建高清 Canvas 棋谱复盘页，完整支持五子棋 15×15、围棋 19×19（含完整提子与 Pass 推演）、中国象棋 9×10（含起止点高亮与视角翻转），配备播放/暂停/倍速/滑块/键盘快捷键、落子音效与 4 套主题适配。
  - 「我的战绩」列表与三款棋类终局弹窗均接入「📼 复盘」一键直达入口。
- **验证与文档同步**：同步更新 `app/server.js`（补齐 `/replay.html` 显式路由与 `no-cache` 头）、`deploy/DATABASE.md`、`README.md` 与 `app/scripts/verify-all.js`（新增 6 项棋谱落库、权限越权拦截与复盘页回归断言）。
- **最终全量验收结果**：`npm audit` **0 漏洞**，`npm run lint` **0 报错**，`npm run test:rules` **13/13 通过**，`npm run verify` **164/164 全部通过**。


---

## [阶段 41] 配置用户体验官、全站 4 套主题彻底统一与 P0/P1 体验缺陷清零
- **团队扩编（`AGENTS.md`）**：正式配置第 6 名 AI 员工 **用户体验官（`ux-reviewer`）**，建立「UX 地毯式走查 → 提给策划排期 → 前后端/美术落地 → UX 二轮复查 → QA 回归」质量闭环。
- **全站 4 套主题协议统一（`app/public/js/site-utils.js`、`auth.js`、`replay.js`、`huolong/js/utils.js`、`home.js`、`app/public/css/style.css`、`board-common.css` 及全部 16 个 HTML 页面）**：
  - 统一 `applySiteTheme()` 同步写入 `html[data-theme]` 与 `body[data-theme]` 并在页面加载与 `/api/profile` 自动同步；新增全站公共「🎨 背景设置」预览卡弹窗 `openThemeModal()`，在登录游戏选择页与四大游戏大厅顶部统一挂出入口。
  - 彻底重构 `#siteStatsModalStyle` 与每日签到、我的战绩、排行榜（总榜/周榜）、管理后台 4 Tab、全站公告条与 6 级段位徽章为 100% CSS 变量 + 语义类驱动，彻底清零浅色/护眼/淡黄主题下硬编码深底 `#0d1b2a`、黑字撞深棕底及公告条深色透底问题。
  - 修复围棋/中国象棋/五子棋全部 9 页与 `board-common.css` 主题切换空转（白棋圆框高对比、执子选中态、顶栏/倒计时/求和条/重连与结算弹窗全面适配 4 主题）。
  - 修复 `login.html` 未接主题、`replay.html` 深色大白底与胜方文字硬编码、攉龙浅色主花色白字隐身/分牌浮层与重连遮罩黑字撞黑底/记牌器红牌抹黑/`yellow` 主题漏配，移除粗暴的 `* { color: inherit }` 与 `revert-layer` 补丁。
- **核心交互与移动端 P0/P1 缺陷修复**：
  - `.notification` 层级提升至 `z-index: 20000 !important`（彻底解决被弹窗遮挡），补齐 `showNotification` 防连弹闪退 `clearTimeout` 与象棋 `.notification.warning` 4 主题样式。
  - 修复攉龙结算弹窗 B 队「我方级别」误显示 `?` 的逻辑 Bug；修复攉龙大厅 `logout()` 漏清 `localStorage` Token；补齐围棋/五子棋对局中退出二次确认防手滑逃跑；公共弹窗支持 `Esc` 与遮罩关闭。
  - 修复 375px 移动端多处遮挡与横溢（攉龙机器人面板、结算与上一轮弹窗 `min-width: 0`、托管横幅与记牌器错位、排行榜横向滚动容器、棋类求和条底置避让顶栏）。
- **验证与文档同步**：用户体验官三轮复查确认 100% 放行，同步更新 `README.md`、`AGENTS.md` 与 `CHANGELOG.md`；`npm audit` **0 漏洞**，`npm run lint` **0 报错**，`npm run test:rules` **13/13 通过**，`npm run verify` **164/164 通过**。


---

## [阶段 42] 混合模式团队协同、哆啦牌面清爽去花与公网图片加载提速
- **AI 团队规范优化（`AGENTS.md`）**：清理重复记忆条目，固化团队通用准则（4 主题 + 375px 必查、单张牌面图 ≤ 15KB 性能预算、素材版权约束、事实汇报格式）及混合模式（架构师强思考把关 + 轻量高速执行成员并行）。
- **公网图片与静态资源极速加载（`pokers/*/thumb/`、`app/games/huolong/routes.js`、`app/server.js`）**：
  - 为 `dora` / `dora2` / `dogs` 全部 165 张牌面生成 `112×164`（JPEG Q82）轻量缩略图（单张 4–10KB，整套由 1.65–2.69MB 降至 270–473KB，原图保留且支持 `?orig=1` 访问）。
  - `routes.js` 新增安全防穿越 `serveThumbFirst` 中间件默认优先返回缩略图，并将 `cardImageOpts` 升级为 `30d immutable` 强缓存。
  - `app/server.js` 引入基于 Node 内置 `zlib` 的轻量 Gzip 中间件，对 `>1KB` 文本/JS/CSS/HTML/JSON 响应自动压缩（透传 `304`、流式与二进制资源，零第三方依赖）。
- **哆啦牌面清爽去花与闲时预加载（`app/public/huolong/js/utils.js`、`home.js`、`room.js`、`game.js`、`app/public/css/style.css`、`app/public/huolong/game.html`）**：
  - 为 `dora` / `dora2` / `dogs` 恢复象牙白卡框与左侧叠放分隔投影，对 `dora2` 普通牌外圈繁杂花边适度裁切聚焦中央哆啦主体（大小王加 `.is-joker` 完整保留 `JOKER` 字样），并叠加左上角高对比纯净角标 `.card-img-corner`。
  - 修复 UX 走查发现的 4 项 P0 与 3 项 P1 细节：将级牌「主」标移至左侧可见窄条防右牌遮挡与手机撞车、将分牌橙点拆分至独立 `.card-score-dot` 避免与选中金框争夺 `::after`、消除手机端选牌间距跳动、补齐浅色系主题下图片牌选中态与牌背高对比度。
  - 新增 `preloadCardStyleAssets` 在大厅/房间/重连同步资料后按 4 并发闲时静默预加载当前风格全套牌面（含 `decoding="async"`）。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **13/13 通过**，`npm run verify` **167/167 全部通过**（含新增缩略图 ≤ 15KB、`immutable` 缓存头、`?orig=1` 原图回退与 Gzip 解压校验），`npm audit` **0 漏洞**。


---

## [阶段 43] 整理项目根目录结构并集中文档至根目录
- **文档集中至根目录**：`deploy/DATABASE.md` → `DATABASE.md`、`deploy/DEPLOY.md` → `DEPLOY.md`，根目录集中保留 `README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`、`AGENTS.md` 全部项目文档，方便统一查看；`deploy/` 仅保留运维配置模板（`.env.example`、`ecosystem.config.js`、`nginx.conf.example`）。
- **收拢根目录杂项至 `app/`**：
  - `scripts/smart-engine-update.js` → `app/scripts/smart-engine-update.js`（并移除空 `scripts/` 目录），同步更新内部 `ENGINES_DIR`/`LOGS_DIR` 路径及 `update-engines.bat`。
  - `pokers/` → `app/pokers/`（`app/games/huolong/routes.js` 原生支持 `app/pokers/` 回退查找）。
  - `eslint.config.js` → `app/eslint.config.js`，同步更新 `package.json` `lint` 命令与 `ignores` 路径。
- **全量同步文档**：更新 `AGENTS.md`、`README.md`、`DEPLOY.md`。
- **验证结果**：`npx eslint --config app/eslint.config.js --print-config app/server.js` 规则生效；`node --check app/scripts/smart-engine-update.js`、`npm run lint`（0 报错）、`npm run test:rules`（13/13 通过）、`npm run verify`（167/167 全部通过）。


---

## [阶段 44] 升级 `update-engines.bat` 支持新电脑拉取代码后一键安装与更新三大 AI 引擎
- **入口脚本升级（`update-engines.bat`）**：
  - 增加 Node.js 常见安装路径兜底与 `node_modules` 缺失自动 `npm install`；
  - 透传全部命令行参数（如 `--check`、`--katago` / `--pikafish` / `--rapfi`、`--models`、`--strong-model`、`--no-tune`、`--opencl` / `--cuda` / `--cpu`、`--force`）。
- **安装与更新引擎重构（`app/scripts/smart-engine-update.js`）**：
  - 新增本地三引擎就绪状态体检（可执行文件 + 权重模型 + 配置文件），新机缺失任意组件时自动触发全新安装并平铺部署至 `app/engines/{katago,pikafish,rapfi}/`；
  - 修复 `httpGet` 301/302/307/308 自动跳转（Rapfi 仓库迁移至 `dotb1ue/rapfi`）、下载流等待 `finish` 刷盘、KataGo 版本号 `v` 前缀重复下载及 `runKatagoTuning` 工作目录与模型路径问题；
  - 优先调用 Windows 原生 `tar.exe` 解压 `.zip` / `.7z`（回退 7-Zip / Bandizip / PowerShell），支持 `GITHUB_MIRROR` 自定义镜像与直连失败自动切备用源；
  - 新增 `ensureKatagoModels` 从 `katagotraining.org` 自动下载轻量官方权重（`b10c384`/`b10c512`，原子 `.part` 落盘）并支持 `--strong-model`；
  - 严格落实 `--check` 只读检查，不下载不写盘。
- **动态模型识别（`app/engines/katago/index.js`）**：
  - `getAvailableModels()` 自动扫描目录内已安装的官方 `.bin`/`.bin.gz` 模型并按轻量优先排序；`setCurrentModel()` 增加单层文件名正则白名单与存在性校验，拦截任何路径穿越请求。
- **验证与文档同步**：同步更新 `README.md`、`DEPLOY.md`；`node --check`、`npm run lint`、`npm run test:rules`、`npm run verify` 与 `node app/scripts/smart-engine-update.js --check` 实测全部通过。


---

## [阶段 45] 引擎更新安全测试删旧与自动启停项目全检
- **健康检查增强（`app/server.js`）**：`GET /health` 新增 `engines` 字段（暴露 `katago`、`pikafish`、`rapfi` 就绪状态与当前模型名，不泄露本地绝对路径）。
- **测试无误后自动删旧与自动启停项目验证（`app/scripts/smart-engine-update.js`、`update-engines.bat`）**：
  - 新增三引擎真实进程冒烟测试（`smokeTestKatago` GTP 握手、`smokeTestPikafish` UCI 走子、`smokeTestRapfi` Piskvork 落子）。
  - 更新引擎或模型/权重时先将旧文件隔离至 `_backup_old_*`，新文件经冒烟测试通过后自动删除旧文件/旧同级权重并输出清理清单（若测试失败则自动回滚恢复旧文件）。
  - 流程末尾新增 `verifyProjectBoot()`：自动申请空闲端口与临时 SQLite 库启动 `app/server.js`，校验 `/health` 确认三引擎全部正常后优雅关闭子进程、清理临时库并打印完整汇总报告；新增 `--verify-only` 与 `--no-boot-verify` 参数，同时静默 `pikafish bench` 控制台刷屏。
- **验证与文档同步**：同步更新 `README.md`、`DEPLOY.md`、`CHANGELOG.md`；`node --check`、`npm run lint`、`cmd /c update-engines.bat --check`、`cmd /c update-engines.bat --verify-only`、`npm run test:rules` 与 `npm run verify` 全部通过。


---

## [阶段 46] 修复中国象棋双向飞将规则、全站实用功能优化与测试全面加固
- **修复中国象棋飞将规则 Bug（`app/games/xiangqi/ai.js`）**：
  - 修复 `getPieceMoves` 中将/帅（`case 5`）飞将照面检测始终向 `r--`（上方）扫描且起点受 `row+1` 干扰的缺陷，改为红帅向上（`r--`）扫描黑将、黑将向下（`r++`）扫描红帅，彻底修复红黑双方移开中间阻挡子导致将帅照面未被拦截的规则漏洞。
- **实用功能优化与死代码清理**：
  - **我的战绩按游戏筛选（`app/shared/db.js`、`app/shared/index.js`、`app/public/js/site-utils.js`）**：`GET /api/records` 支持 `?game=huolong|gomoku|xiangqi|go` 白名单筛选（非法值安全降级全量），前端「我的战绩」弹窗新增 5 个筛选标签并随筛选实时计算近期场次/胜率/净积分。
  - **三款棋类大厅「⚡ 快速开始」与「全部/仅看可加入」筛选（`app/public/js/site-utils.js`、`app/public/css/board-common.css`、`app/public/{gomoku,xiangqi,go}/index.html`）**：自动优先匹配 1 人等待桌或空房先手席位（若本人已在房内则直接返回），新增房态筛选工具栏并全面适配 4 套主题与 375px 手机竖屏。
  - **攉龙大厅房态筛选、死代码清理与对局快捷键（`app/public/huolong/index.html`、`js/home.js`、`game.html`、`js/game.js`）**：新增「仅看可加入」筛选按钮；清理已废弃的旧 `#themeOverlay` DOM 与冗余主题保存代码；对局页新增 PC 键盘快捷键（`Enter` / `Space` 出牌与确认扣底、`H` 触发智能提示、`Esc` 关闭浮层或清空已选牌）。
- **测试体系全面扩充与验证**：
  - **攉龙单元测试（`app/scripts/test-huolong-rules.js`）**：由 13 项扩充至 **22 项**，覆盖 `endRound` 赢家判定与 `endGame` 抠底/打通/3大王/机器人不记分等全部结算分支。
  - **棋类单元测试（新增 `app/scripts/test-board-rules.js` 并接入 `npm run test:rules`）**：新增 **14 项**单测覆盖五子棋 5 连/兜底 AI、中国象棋蹩马腿/塞象眼/炮/兵/双向飞将/应将与兜底 AI、围棋气数/提子/禁着点/打劫 Ko/数子。
  - **全站回归测试（`app/scripts/verify-all.js`）**：由 167 项扩充至 **178 项**，新增战绩筛选/参数边界校验、前端死代码与快捷键静态校验、五子棋双人并发抢同一席位防重占验证。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **36/36 通过**（攉龙 22 项 + 棋类 14 项），`npm run verify` **178/178 全部通过（失败 0 项）**，`npm audit --omit=dev` **0 漏洞**；同步更新 `README.md`。


---

## [阶段 47] 核心防作弊与规则漏洞加固、棋类规则弹窗与数据库层单测
- **后端防作弊与规则隐患修复**：
  - **攉龙（`app/games/huolong/index.js`）**：`handlePlayCards` 增加 `Array.isArray` 与重复牌 `cardIds` 拦截，并将 `clearPlayTurnTimer` 延后至全部出牌合法性校验通过后执行（防止非法出牌误取消 30 秒倒计时）；`handleBuryCards` 延后 `hideBottomCards` 至庄家扣底校验成功之后。
  - **五子棋（`app/games/gomoku/index.js`）**：新增 `isBoardFull` 满盘检测，15×15 棋盘落满未分胜负时自动按和棋结算（`reason: 'board_full'`，双方不扣分并保存棋谱）。
  - **围棋 / 中国象棋（`app/games/go/index.js`、`app/games/xiangqi/ai.js`）**：围棋引擎不可用回退内置 AI 时透传 `moveHistory` 与 `koPoint` 防止推荐打劫点；象棋 `searchBestMove` 超时时保底返回首个合法走法而非 `null`。
- **棋类规则文档与全站统一规则弹窗**：
  - 新增 `app/games/gomoku/rules.md`、`app/games/xiangqi/rules.md`、`app/games/go/rules.md`（修复 `/<game>/rules.md` 404）。
  - `app/public/js/site-utils.js` 新增安全 Markdown 渲染与 `openBoardRulesModal`（支持 4 套主题与 `Esc` 关闭），三大棋类大厅顶栏接入「📜 游戏规则」按钮。
- **测试体系再加固**：
  - 新增 `app/scripts/test-db-unit.js`（7 组综合用例覆盖用户原子更新、会话管理、7 日签到事务、战绩筛选、双榜封禁过滤、公告与反馈落库，并在 `package.json` 新增 `npm run test:db` 且串联进 `npm run test:rules`）。
  - `app/scripts/verify-all.js` 扩充至 **185 项**（新增三款棋类 `rules.md` 200、大厅规则弹窗按钮、攉龙重复 `cardIds` 出牌拦截等回归校验）。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **43/43 通过**（攉龙 22 项 + 棋类 14 项 + SQLite 数据库 7 项），`npm run verify` **185/185 全部通过（失败 0 项）**，`npm audit --omit=dev` **0 漏洞**；同步更新 `README.md`。


---

## [阶段 48] 全站 375px 手机端画面优化与真实无头 Chrome 自动化测试
- **全站 375px 手机竖屏布局加固**：
  - `app/public/login.html`：为 `.picker-box` 增加 `max-height: 92dvh; overflow-y: auto` 防止短屏手机裁切，并补充 `@media (max-width: 480px)` 紧凑间距。
  - `app/public/xiangqi/game.html` & `app/public/go/game.html`：改为 `100dvh` 动态视口防手机地址栏遮挡，新增 `@media (max-width: 600px)` 紧凑顶栏与终局弹窗。
  - `app/public/gomoku/game.html` & `app/public/huolong/game.html`：补充手机端紧凑内边距、棋盘防超屏与防水平溢出保护。
  - `app/public/css/board-common.css` & `app/public/js/site-utils.js`：补充 520px 棋类房间紧凑排布与 90dvh 弹窗防截断。
  - **实测发现并修复 `app/public/replay.html` 375px 溢出 8px Bug**：将 `.replay-shell` 由 `width: min(920px, 98vw)` 修正为 `width: 100%; max-width: 920px; box-sizing: border-box;` 并加 `overflow-x: hidden`，消除真实手机下 `scrollWidth=383/375` 溢出。
- **新增零依赖真实无头 Chrome 手机端测试（`app/scripts/test-mobile-ui.js`、`package.json`）**：
  - 通过 Node 内置子进程 + 项目已有 `ws` 直连本地 Chrome CDP，在 `375×812`（`deviceScaleFactor: 2`, `mobile: true`）视口下实测全站 **24 项**（登录、选游、签到、战绩、排行榜、浅色主题切换、四大游戏大厅/规则弹窗/房间/对局、复盘页及 0 JS 异常）。
- **回归测试扩容（`app/scripts/verify-all.js`）**：新增 8 项移动端 viewport、响应式 `@media` 与 `100dvh` 规范断言。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **43/43 通过**，`npm run test:mobile` **24/24 通过**，`npm run verify` **193/193 全部通过（失败 0 项）**，`npm audit --omit=dev` **0 漏洞**；同步更新 `README.md`。


---

## [阶段 49] 公网上线网络安全底座与反外挂检测模块
- **团队与规范升级（`AGENTS.md`）**：新增「网络安全与反外挂工程师（`security-engineer`）」，并固化“每次迭代必须 100% 通过全部测试（0 错误/0 失败/0 漏洞）”长期记忆。
- **核心安全与反外挂模块（`app/shared/security.js`）**：零第三方依赖实现 PNG/JPG/WebP 二进制魔数校验、WebSocket `Origin` 校验（支持 `ALLOWED_ORIGINS` 白名单防 CSWSH 跨站劫持）、单 IP 并发 WS 连接限制（`createIpConnLimiter`）、通用滑动窗口限流（`createSlidingWindowLimiter`）与 10 分钟滑动窗口反外挂风险计分/达阈值自动强踢（`createAntiCheatGuard`）。
- **服务端接入与错误兜底（`app/server.js`、`app/shared/index.js`）**：新增 `Permissions-Policy` 与 `X-DNS-Prefetch-Control` 响应头、`upgrade` 阶段拦截 CSWSH 与单 IP 超限连接、全局 JSON 安全错误兜底中间件（禁止向公网泄露堆栈与路径）；收紧注册/登录密码长度护栏（6–128 位）；新增管理员安全审计接口 `GET /api/admin/security` 与 `stats.securityAlerts10m`。
- **单元测试（`app/scripts/test-security-unit.js`、`package.json`）**：新增 7 项安全与反外挂核心单测，接入 `npm run test:security` 与 `npm run test:rules`。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **50/50 通过**，`npm run test:mobile` **24/24 通过**，`npm run verify` **193/193 通过**，`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 50] 游戏层反外挂堵漏、算力防刷与后台「🛡️ 安全审计」面板
- **攉龙安全与防作弊加固（`app/games/huolong/index.js`、`routes.js`）**：
  - 移除 `jokerClaimDone` 广播中的 `cards` 明牌泄露字段，彻底封堵 WS 抓包透视外挂；
  - 接入 `antiCheat` 上报非当前回合出牌、重复 `cardIds`、不在手牌出牌、非法扣底与 WS 高频刷包；
  - 为 `handleChat` 补充在房校验与 1.5 秒冷却防刷屏；私人房限制上限（`HUOLONG_MAX_PRIVATE_ROOMS` 默认 500）并每分钟清理 5 分钟空置私人房；
  - 反馈图片上传强制校验二进制魔数（拦截伪造图片返回 `rejectedImages`），私人房创建与密码错误接入滑动窗口防暴力破解；移除 `huolong/index.js` 重复的旧 500 错误中间件。
- **三款棋类 AI 算力防刷与风控上报（`app/games/{go,xiangqi,gomoku}/index.js`、`board-common.js`）**：为 AI 提示增加 `_hintInFlight` 并发互斥锁与 3 秒冷却（`AI_HINT_COOLDOWN_MS`），越回合、非法落子/走子与 WS 限流统一上报 `antiCheat`。
- **管理后台「🛡️ 安全审计」面板（`app/public/js/site-utils.js`）**：新增第 5 个标签页实时展示近 10 分钟拦截数、高风险账号排行、自动强踢次数与事件流水（全量 XSS 转义，适配 4 套主题与 375px 手机端）。
- **回归扩容（`app/scripts/verify-all.js`）**：扩充至 **201 项**（新增畸形 JSON 返回 400、短密码 400、伪造 PNG 魔数拦截、CSWSH 403 拦截、`/api/admin/security` 审计校验、棋类 AI 提示冷却防刷与 `jokerClaimDone` 无明牌泄露校验）。
- **验证结果**：`npm run lint` **0 报错**，`npm run test:rules` **50/50 通过**，`npm run test:mobile` **24/24 通过**，`npm run verify` **201/201 全部通过（失败 0 项）**，`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 51] 公网上线运维加固、手机端深测扩充与全文档同步
- **运维配置与检查清单（`deploy/.env.example`、`DEPLOY.md`）**：补充 `ALLOWED_ORIGINS`、`WS_MAX_CONN_PER_IP`、`ANTICHEAT_AUTO_KICK`、`ANTICHEAT_KICK_SCORE`、`HUOLONG_MAX_PRIVATE_ROOMS`、`AI_HINT_COOLDOWN_MS` 生产环境变量说明，并在 `DEPLOY.md` 增补「公网上线前网络安全与反外挂检查清单」。
- **手机端深测扩充（`app/scripts/test-mobile-ui.js`）**：在真实无头 Chrome `375×812` 视口下新增 4 套全站主题切换实测（`light`/`eye`/`yellow`/`dark`）与超级管理员后台全部 5 个标签页（含「🛡️ 安全审计」）实测，**32/32 全部零溢出通过**。
- **全文档同步与最终验收**：同步更新 `README.md` 与 `CHANGELOG.md`；`npm run lint` **0 报错**、`npm run test:rules` **50/50 通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **201/201 通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 52] 权限矩阵收紧：管理员仅保留 VIP 开通权限，其余管理权限收归超级管理员
- **后端收紧（`app/shared/index.js`、`app/games/board-common.js`）**：
  - `app/shared/index.js` 新增 `requireSuperAdminApi`，将 `/api/admin/stats`、`/api/admin/security`、`/api/admin/announcement`、`/api/admin/feedbacks` 以及 `GET /api/records/:id/replay` 的他人棋谱查看权限全部收归 `superadmin`；
  - `POST /api/admin/user` 中 `admin` 仅保留开关 `user` / 平级 VIP 权限，禁止修改积分、调整角色（含升管理员）或封禁/解封任何账号（越权均返回 `403`）；
  - `app/games/board-common.js` 的 `requireAdminGameSession` 改为 `userIsSuperAdmin` 校验，围棋 KataGo、象棋 Pikafish、五子棋 Rapfi 全部引擎配置接口仅超级管理员可访问与修改。
- **前端同步（`app/public/js/site-utils.js`、`app/public/go/js/home.js`）**：
  - 管理后台弹窗仅对超级管理员展示「📊 运营概览」「📢 全站公告」「玩家反馈」「🛡️ 安全审计」4 个标签页，普通管理员仅展示「用户管理」页签并仅可勾选/保存 VIP 开关；
  - 象棋、五子棋、围棋大厅顶部引擎配置面板改为 `getSuperAdminEnabledFromSession()` 控制展示与提交，并移除围棋大厅重复的 `DOMContentLoaded` 403 探测请求。
- **回归测试与文档同步（`app/scripts/verify-all.js`、`AGENTS.md`、`README.md`、`DATABASE.md`、`DEPLOY.md`、`CHANGELOG.md`）**：
  - 更新 `verify-all.js` 三级角色权限、封禁权限矩阵与他人棋谱复盘权限校验（扩充至 **204 项**）；
  - 同步更新全套文档的三级权限层级说明。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **50/50 通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **204/204 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 53] 攉龙 VIP 超人类智能军师引擎上线（公共记牌 + 超几何概率 + 约束前瞻推演）
- **核心算法引擎（`app/games/huolong/hint-ai.js`）**：
  - **第一层（公共记牌与断门推断）**：基于 162 张 3 副牌精确扣除手牌、全历史已出牌（`gs.playedHistory`）、本墩已出牌（`gs.roundPlays`）及合法可见底牌（绝不偷看隐藏手牌与未公开底牌），实时统计场外余分与各座位暴露的断门花色。
  - **第二层（120 分坐庄局势与终局收益函数）**：划分 `banker_blowout_hunt` / `banker_locked` / `banker_defend_120` / `banker_protect_bottom` / `idle_chase_120` / `idle_locked_seek_koudi` / `idle_desperate_koudi` 七种局势，镜像 `settlement.js` 打通（`±100`）、大王翻倍升级与 120 分换庄门槛评估期望净收益。
  - **第三层（超几何精确被压概率）**：严格结合「同牌力先出者胜」，计算后位未出牌对手同门压制概率与断门主牌毙牌概率；识别记牌绝顶牌、高风险拒顺分、尾家 0% 风险稳顺分、牌型保护不拆高价值三张。
  - **第四/五层（约束蒙特卡洛前瞻推演 PIMC）**：在 `18ms` 硬时间预算与确定性种子下进行最多 18 个遵守断门约束的抽样世界多墩推演（残局直达末墩抠底结算），与解析打分动态融合输出最终建议与完整战报分析。
- **服务端接入（`app/games/huolong/bot.js`、`index.js`）**：`gameState` 新增 `playedHistory` 记录每手公开出牌；`handleRequestHint` 严格隔离私密数据仅构造公开 `hintGs`，返回 `{ cardIds, strategy, analysis }`。
- **前端 VIP 军师战报条（`app/public/huolong/game.html`、`js/game.js`）**：新增 `#vipHintBanner` 展示动作标签、策略理由、被压概率彩色胶囊、本墩分值、推演局数与坐庄局势，适配 4 套主题与 375px 手机端且自动清理过期建议。
- **单测、联机回归与文档（`app/scripts/test-huolong-rules.js`、`verify-all.js`、`README.md`、`CHANGELOG.md`）**：新增 7 项 VIP 超人类军师专项单测与多局对称对抗基准验证，并在 `verify-all.js` 校验 `playHint` 战报字段与普通用户 `analysis === null` 隔离。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **57/57 通过**（攉龙 29 + 棋类 14 + SQLite 7 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **204/204 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 54] 修复新机引擎更新脚本解压、GitHub 限流降级与 KataGo 权重校验
- **问题修复（`app/scripts/smart-engine-update.js`）**：
  - **Windows 解压工具自动发现与参数修复**：新增 `discoverArchiversFromWindowsRegistry()` 从注册表自动发现非默认目录安装的 Bandizip / 7-Zip，支持 `BANDIZIP_PATH` / `SEVENZIP_PATH` 环境变量覆盖，并修正 `bz.exe` 解压参数为 `x -y -aoa -o:<destDir> <archive>`，彻底解决 `.7z` 解压失败问题。
  - **GitHub Release 免 API 网页解析降级**：新增 `fetchGithubLatestRelease()` 与 `httpGetRedirectLocation()`，支持可选 `GITHUB_TOKEN` / `GH_TOKEN` 请求头；当 `api.github.com` 触发 HTTP 403 限流时自动降级为 `releases/latest` 重定向 + `expanded_assets` HTML 解析，保障三大引擎稳定获取下载源。
  - **KataGo 轻量模型筛选与防误删**：修正 `ensureKatagoModels()` 严格按 `b10c384nbt` / `b10c384` / `b10c512` 优先级匹配轻量模型（避免误选 `b11c768` 大模型）；新增 `verifyGzipFile()` 流式校验 `.bin.gz` 完整性；`smokeTestKatago()` 默认超时提升至 `120s` 且首次 OpenCL 编译超时不再误删已通过完整性校验的模型文件。
- **本机验证**：运行 `node app/scripts/smart-engine-update.js --no-tune` 完成 KataGo 轻量模型（`kata1-tf2-b10c384-s2941M-d5872M.bin.gz`）、Pikafish（`Pikafish-2026-09-06`）与 Rapfi（`250615`）下载、Bandizip `.7z` 解压与项目启停健康检查，三引擎全绿就绪。


---

## [阶段 54] 手机端自由放缩、攉龙军师防跑分/对家信号升级与对局投降退出三合一
- **手机端支持双指放缩画面（全站 14 个 HTML + `gomoku/css/style.css` + `huolong/game.html` / `game.js`）**：
  - 全站页面 `viewport` 统一放开 `maximum-scale=5.0, user-scalable=yes`；
  - `gomoku/css/style.css` 与 `huolong/game.html` 的 `touch-action` 放行 `pinch-zoom`；`huolong/js/game.js` 增加 `!e.isPrimary` 拦截，双指缩放手牌区不误选牌。
- **攉龙 VIP 军师防跑分与对家信号升级（`app/games/huolong/hint-ai.js`、`app/scripts/test-huolong-rules.js`）**：
  - 新增 `unknownScoreByBucket` / `unknownScoreCountByBucket` 统计各花色场外剩余分牌，并记录 `partnerNoScoreBuckets`（上一次同门我方领先/首出时对家是否出过分牌）；
  - 最后一人（对手）可能藏分时出大稳控防跑分，第 2 家在场外仍有同门分牌时出大牌为后位对家架桥，若上一次同门对家未出分则不大改出最小压制省牌；新增 3 项专项单测。
- **攉龙对局内「🏳️ 投降 / 退出」三合一（`app/games/huolong/index.js`、`settlement.js`、`game.html`、`game.js`、`verify-all.js`）**：
  - 新增 `requestExitVote` / `respondExitVote` / `forceEscape` 协议与防骚扰机制（每局最多发起 2 次、被拒/超时 60 秒冷却、20 秒非阻塞投票提示条、重连恢复未结束投票）；
  - 支持「本队投降（对家同意，-10/+10）」「协商无损散局（全桌真人同意，0 分）」「强制逃跑（二次点击防误触，-300/+100；纯人机均不扣分）」。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **60/60 通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **208/208 全部通过**、`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 55] 第一轮迭代：攉龙并发竞态与定时器彻底加固
- **`app/games/huolong/index.js`、`settlement.js`**：
  - 新增统一 `clearAllGameTimers(gs, players)` 清理函数，集中清理 `dealTimer`、`declareTimer`、`playTurnTimer`、`activeVote.timer` 与玩家 `_trusteeInterval`，并在全部重置 `room.gameState = null` 路径统一调用；
  - 为 `handlePlayCards`、`executeAutoPlay` 与 `endRound` 的异步 `setTimeout` 回调统一加入 `room.gameState === gs` 代际守卫，杜绝投降/散局/强退后重开新局被旧局延时回调污染。

---

## [阶段 56] 第二轮迭代：千人在线数据库性能与最小权限隐私加固
- **`app/shared/db.js`、`app/shared/index.js`、`DATABASE.md`、`README.md`**：
  - 为 SQLite 连接补充 `PRAGMA temp_store = MEMORY` 与 `cache_size = -16000`，新增 `idx_sessions_last_seen` 与 `idx_match_records_game_ended` 索引；
  - 新增预编译 `searchUsers(keyword, limit)`（SQL 层 `LIKE` + 通配符转义与条数截断），替代全表读入内存过滤，彻底消除高用户量下的 OOM 隐患；
  - `GET /api/admin/users` 对普通管理员（`admin`）仅返回脱敏邮箱（`maskEmail`），仅超级管理员（`superadmin`）可查看完整邮箱。
- **测试扩展（`app/scripts/test-db-unit.js`、`verify-all.js`）**：新增 `searchUsers` 单测与普通管理员邮箱脱敏端到端回归断言。

---

## [阶段 57] 第三轮迭代：4 套主题真实对比度修复、VIP 军师战报升级与规则书同步
- **4 套主题对比度与移动端布局修复（`app/public/huolong/game.html`、`js/game.js`）**：
  - 修复 `.vip-hint-banner` 引用不存在 CSS 变量导致的浅色/护眼/淡黄 3 套主题白字撞白底缺陷，统一切换为 `style.css` 真实语义变量（`--panel-text`、`--panel-border`、`--panel-bg`、`--score-pos`、`--score-neg`），并在 `@media (max-width: 768px)` 下为 `.game-controls` 开启 `flex-wrap: wrap` 防止 5 按钮溢出；
  - VIP 军师战报条新增「对家上次无分·省牌」「末家藏分 %」「对家藏分 %」信号胶囊。
- **玩家端规则书全量对齐（`app/games/huolong/rules.md`）**：补齐 `2` 常主（共 63 张主）、单/对/三张、同牌力先出者胜、120 分换庄、抠底与大王×3 级升级、打通（±100）、局内投降/散局/强制逃跑及 VIP 军师与双指缩放说明。
- **最终验收结果**：`npm run lint` **0 报错**、`npm run test:rules` **61/61 通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **209/209 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。


---

## [阶段 58] 攉龙 AI 实战棋力脱胎换骨升级：机器人/托管接入军师引擎 + 6 项比赛级战术修复
- **根本原因修复（`app/games/huolong/index.js`、`bot.js`）**：
  - 将 `executeAutoPlay`（全站攉龙机器人与断线/手动托管）从只会出最小单张的旧 `getAutoPlayCards` 切换为 `hint-ai` 军师引擎（抽出公共零泄露 `buildPublicHintGs`，8ms/10 局轻量推演预算）；
  - 升级庄家机器人埋底 `getAutoBuryCards`：优先整门清光无分短副牌造绝门，保留完整对子/三张与 `A`。
- **6 项比赛级战术修复（`app/games/huolong/hint-ai.js`）**：
  - 首出禁送非绝顶小副牌对子双倍分；残门（场外剩余 ≤ 10 张）慎领 10 分副牌防毙；
  - 跟牌禁拿无保护 `K`/`10` 硬撞对手 `A`；0 分墩缺门禁浪费常主 `2` 对子等高主超毙；
  - 修正非尾家误标「尾家稳健顺分」文案；升级 PIMC `fastLeadPlay` / `fastFollowPlay` 前瞻质量并支持可配置推演预算。
- **对抗实测与单测扩展（`app/scripts/test-huolong-rules.js`、`README.md`、`CHANGELOG.md`）**：
  - 新增 4 项比赛级 AI 专项单测（智能埋底造断门、禁送小对子、禁拿 `K` 撞 `A`、禁拿 `2+2` 0 分超毙）；4 局完整 39 张真实对抗实测中，新版比赛级 AI 场均抓分 **210 分** vs 旧版基础 AI **90 分**（4 局全胜）。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **65/65 通过**（攉龙 36 + 棋类 14 + SQLite 8 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **209/209 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 59] 攉龙 AI V1 进阶：干净压牌、保大牌清短门与禁无意义压队友
- **`app/games/huolong/hint-ai.js`、`app/scripts/test-huolong-rules.js`**：
  - 支持 `options.algoVersion`（`stage58 | v1 | v2 | v3`，默认 `v3`）；
  - 新增干净压牌候选 `beat_clean_min` 与非绝顶带分压制惩罚（如优先用 `J` 压 `9` 而非用 `10` 送分）；
  - 修复垫牌/补牌中为保低点数小对子而误丢 `A`/小王的缺陷，确立「非主 -> 0 分 -> `<Q` 闲牌 -> 短门单张造断门 -> 不拆对子」顺序；
  - 禁止尾家或对家已稳赢时无意义覆盖队友，中盘 0 分主牌墩保护 `2`/级牌/王牌。

---

## [阶段 60] 攉龙 AI V2 进阶：2v2 角色感知清主、递刀喂对家毙与保绝顶 K
- **`app/games/huolong/hint-ai.js`、`app/games/huolong/bot.js`、`app/games/huolong/index.js`**：
  - 新增 `countOppsWithTrump`：对手全断主时立即停止领出主牌内耗；庄家强主主动清主，闲家避免替庄家清主；
  - 新增「递刀喂对家毙」：对家已知断某副牌且仍有主牌时，主动领出该门 0 分小牌喂对家毙牌；
  - 顺分时若场外 `A` 已出尽，优先保留绝顶 `K` 而先顺 `10`；
  - 全生命周期接管升级：新增 `shouldBotDeclareJoker`（绝不反亮对家）、`getAutoJokerClaimCount`（同步覆盖 `isBot` 与 `autoPlay` 托管玩家），`getAutoBuryCards` 在强主（`>=15` 主且 `>=4` 顶主）时允许埋短门散 `5`/`10`。

---

## [阶段 61] 攉龙 AI V3 进阶：残局末墩绝顶大主锁底、复式发牌基准测试与全量回归
- **`app/games/huolong/hint-ai.js`、`app/scripts/benchmark-huolong-ai.js`、`package.json`、`AGENTS.md`**：
  - V3（全站默认）新增：残局最后 2 墩唯一绝顶大主锁底（先出副牌留大主拿末墩抠底/保底）、垫牌止损严禁误丢唯一绝顶大主、绝顶主牌对子/三张高效率清主、闲家中前盘保留大小王、零毙牌风险绝顶副牌兑现、中前盘非 `A` 领赢时收紧 10 分牌顺分阈值（`> 22%`），以及残局 PIMC 推演世界数翻倍（最高 24 世界）与全版本统一确定性 `cleanBeat` 模拟底座；
  - 新增 `npm run test:ai-bench`（16 副牌 × 2 局交换庄闲复式对比基准）：`v1 vs stage58` **+4.13**（2胜/13平/1负）、`v2 vs v1` **+4.25**（5胜/10平/1负）、`v3 vs v2` **+0.63**（2胜/13平/1负）、`v3 vs stage58` **+4.25**（5胜/9平/2负）、`v3 vs basic` **+43.63**（14胜/1平/1负），全量通过；
  - 写入 `AGENTS.md` 第 5 节命令与第 6 节长期记忆（以后每次 AI 策略优化必须跑复式对比测试并逐一核查服务端全部机器人/托管/提示入口）；
  - `app/scripts/test-huolong-rules.js` 新增 6 项 V1–V3 与全生命周期接管单测（攉龙单测增至 42 项）。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **71/71 通过**（攉龙 42 + 棋类 14 + SQLite 8 + 安全 7）、`npm run test:ai-bench` **5 组复式对比全胜**、`npm run test:mobile` **32/32 通过**、`npm run verify` **209/209 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 62] 攉龙 AI 基准字段修复、64 副牌消融调优与 PIMC / 亮主扣王结构性升级
- **P0 修复复式基准测试字段（`app/scripts/benchmark-huolong-ai.js`）**：
  - 修复原基准漏传 `playedHistory`、`idleScore`、`handCounts`、`leadSuit`/`leadIsMain` 与 `visibleBottomCards` 导致零记牌/零断门推断的 Bug，全面对齐 `index.js` 的 `buildPublicHintGs` 与 `recordPlayedHistory`；
  - 默认样本扩至 **64 副牌**（支持 `BENCH_DEALS` 配置），新增 **32 副牌线上算力对照档位**（机器人 `8ms/10世界`、VIP 提示 `18ms/18世界`）；
  - 修复后旧版基线实测：`v1 vs stage58` `+0.31`、`v2 vs v1` `+0.31`、`v3 vs v2` **`-0.50`**（10/40/14）。
- **64 副牌消融实验与结构性修复（`app/games/huolong/hint-ai.js`）**：
  - 消融验证并调整负收益项：回退 V3 对 `10` 分牌 `> 0.22` 的过严顺分拦截（曾致 `-0.59` 回退），弱化 V2 庄家单张级牌强行清主（`>=11` 绝顶主再清，`+6`）与递刀权重（`+8`），保留闲家单出王限制、主对高效清主与末 2 墩大主锁底等正收益规则；
  - 修复 `splitPenalty` 主副牌误判（主牌 3/4 拆对不再误按 `>= VALUE_RANK.Q` 高阶惩罚）与 `prevWinner.power` 主副牌阈值混淆；
  - 统一 `utility` 与 PIMC `avgRollout` 量纲（均值中心化 + 尺度对齐增量，且仅在 `topForRollout` 内择优消除未推演候选越级 Bug），低算力预算（`<=12ms`）下避免残局候选/世界数膨胀超时，低世界数（`<3`）缩减推演权重；
  - 新增 `selectRolloutCandidates` 首出战术多样性筛选、升级 `fastFollowPlay`/`fastLeadPlay` 感知 `knownVoids`/`120 分红线`/底牌大王，并优化 `sampleWorldHands`（预计算埋底倾向加权、按断门数分桶排序与对家行为信号软加权）。
- **外围决策与入口修复（`app/games/huolong/bot.js`、`index.js`）**：
  - `shouldBotDeclareJoker` 接入 `getSuitForNthJoker` 实际亮出花色长度评估，严禁盲目反亮到短门；`index.js` 改用 `getTeamOfPlayer` 按物理座位分队；
  - `getAutoJokerClaimCount` 区分庄闲身份、2/3 张大王与主牌厚度动态决策，`scheduleBotJokerClaim` 仅传入公开 `amBankerTeam` 与主牌信息；
  - `app/scripts/test-huolong-rules.js` 新增 3 项专项单测（攉龙单测增至 **45 项**）。
- **复式实测对比（修复字段后 64 副牌确定性 + 32 副牌线上算力）**：
  - 64 副牌确定性档位：`v1 vs stage58` **`+3.78`**（18/39/7）、`v2 vs v1` **`+2.88`**（11/51/2）、`v3 vs v2` **`+0.16`**（10/44/10）、`v3 vs stage58` **`+0.19`**（14/40/10）、`v3 vs basic` **`+45.59`**（63/1/0）；
  - 32 副牌线上算力档位：`[机器人 8ms/10世界]` `v3 vs stage58` **`+2.13`**（8/20/4）、`[VIP提示 18ms/18世界]` `v3 vs stage58` **`+2.94`**（8/16/8）。
- **验证结果**：`npm run lint` **0 报错**、`npm run test:rules` **74/74 通过**（攉龙 45 + 棋类 14 + SQLite 8 + 安全 7）、`npm run test:ai-bench` **64 副牌确定性 5 组 + 32 副牌线上 2 档全胜**、`npm run test:mobile` **32/32 通过**、`npm run verify` **209/209 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 63] 攉龙 AI V4 优化：单因素消融调优、残局确定性求解器与建门策略落地
- **改动文件**：`app/games/huolong/hint-ai.js`、`app/scripts/benchmark-huolong-ai.js`、`app/scripts/test-huolong-rules.js`、`README.md`、`CHANGELOG.md`。
- **P0：Rollout 快速推演升级（单因素消融保留 3 项正收益，剔除 3 项负收益）**：
  - 保留合入：`ruffSave`（`+0.63`，0 分墩中前盘避用 `>=5500` 高主超毙并保留保底/抠底期大小王，同时补充队友领先缺门垫牌时的后位毙牌风险检查）、`endLeadSmall`（`+0.91`，残局 `hand<=4` 先出小保大）、`idleChaseLead`（`+1.66`，闲家距 120 差 `<=20` 分领安全有分副牌抢分）；
  - 消融回退：`followSave`（`-0.13`）、`dynVoids`（`-0.75`）、`trumpPair`（`-0.75`）。
- **P1：残局确定性求解器与控场保留（`+0.50`）**：
  - 新增 `countGuaranteedTricks`（统计手中绝顶牌型并在残局给予保留加分）与 `solveEndgame`（`hand<=3` 且 `unknown<=hand*3+6` 时触发；底牌公开且组合空间 `<=90` 时调用 `enumerateVoidConstrainedWorlds` 完全穷举，否则 5ms 硬预算内高密度约束求解）；修复组合数估算中间步先乘后除导致 `90` 误超限的 Bug；
  - `hand<=5` 且 `unknown<=20` 且算力预算 `>12ms` 时，PIMC 世界数上限由 36 提升至 48。
- **P2：候选战略扩展（单因素消融保留正收益，剔除负/零收益项）**：
  - 保留合入：`establish`（`+1.53`，主牌 `>=8` 张且副牌门 `>=5` 张含 `A/K` 时新增首出建门领小候选）；
  - 消融回退：`duck`（`-2.53`）、`promote`（`-2.25`）、`padEstablish`（`+0.00`）。
- **P3 / P4 消融评估与回退**：
  - P3 整体 **`-1.66`**（连续 `scoreStakes` 梯度 `-1.34`、动态 `koudiValue` `-0.16`、增强对家信号 `+0.00`），全部回退；
  - P4 扣底 3 变体 mini-PIMC 在 32 副真实 V4 完整对局下 `avgDiff=-0.31`（3 局变更：0 胜/31 平/1 负），按方案规范跳过不合入。
- **默认版本与复式实测对比（`v4` 默认生效，64 副牌确定性 + 32 副牌线上算力）**：
  - `resolveAlgoVersion` 默认值切换为 `'v4'`（保留 `stage58`/`v1`/`v2`/`v3`/`v4-p0`/`v4-p1`/`v4-p2`/`v4` 全版本可切换）；`benchmark-huolong-ai.js` 支持 `BENCH_PAIRS` 自定义消融并升级为 9 组全链路断言；
  - 64 副牌确定性档位：`v1 vs stage58` **`+3.78`**（18/39/7）、`v2 vs v1` **`+2.88`**（11/51/2）、`v3 vs v2` **`+0.16`**（10/44/10）、`v4-p0 vs v3` **`+1.81`**（8/54/2）、`v4-p1 vs v4-p0` **`+0.50`**（9/52/3）、`v4 vs v4-p1` **`+1.53`**（12/44/8）、`v4 vs v3` **`+2.19`**（21/34/9）、`v4 vs stage58` **`+1.13`**（24/26/14）、`v4 vs basic` **`+46.38`**（**64/0/0**）；
  - 32 副牌线上算力档位：`[机器人 8ms/10世界]` `v4 vs stage58` **`+5.13`**（9/19/4）、`[VIP提示 18ms/18世界]` `v4 vs stage58` **`+2.75`**（9/18/5）。
- **单测与验证结果**：新增 3 项 V4 专项单测（攉龙单测增至 **48 项**）；`npm run lint` **0 报错**、`npm run test:rules` **77/77 通过**（攉龙 48 + 棋类 14 + SQLite 8 + 安全 7）、`npm run test:ai-bench` **9 组确定性 + 2 档线上算力全部通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **209/209 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 64] 攉龙对局体验第一批（UX-1 手牌智能理牌 + UX-2 出牌/墩结算动画）
- **改动文件**：`app/public/huolong/game.html`、`app/public/huolong/js/game.js`、`app/scripts/verify-all.js`、`README.md`、`CHANGELOG.md`。
- **UX-1 手牌智能排序与分组**：
  - 对局控制栏新增「理牌」按钮与 3 模式弹出菜单（点击循环切换，长按 450ms / 右键打开菜单，`Esc` 与点击外部关闭），支持 **按花色分组**（默认）、**按牌力降序**、**按牌型聚拢**（三张及以上 → 对子 → 散牌），偏好持久化至 `localStorage`（`hl_hand_sort_mode`）；
  - `renderHand` 新增 `animate` / `preserveSelected` 参数：切换理牌模式时保留已选牌并播放 0.3s FLIP GPU 位移动画；`handleDealingDone` 发牌完成自动应用当前理牌模式并平滑整理。
- **UX-2 出牌飞入、墩收拢与分牌飘字演出**：
  - 新增四方位出牌飞入动画 `card-fly-in-{top,bottom,left,right}`（0.25s `cubic-bezier(0.22, 1, 0.36, 1)`，重连恢复显式传 `{ animate: false }` 不重播）；
  - `handleRoundEnd` 延迟 550ms 后向赢家方位播放 0.4s 牌组聚拢淡出（`.trick-gathering`）与赢家信息条金色脉冲光圈（`.trick-winner-pulse`）；当 `roundScore > 0` 时从桌心向赢家飘出轻量 `+N 分` 徽章（与 `>=25` 高分横幅互补）；`clearPlayedCards` / `handleGameEnd` 清理待执行定时器防止跨轮残留；
  - 全部新增样式使用 CSS 主题变量适配 4 套主题（深色/浅色/护眼/淡黄），动画层 `pointer-events: none` 并完整尊重 `prefers-reduced-motion`。
- **验证结果**：`verify-all.js` 新增 UX-1 / UX-2 回归断言（**210 项**）；`npm run lint` **0 报错**、`npm run test:mobile` **32/32 通过**、`npm run verify` **210/210 全部通过（失败 0 项）**。

---

## [阶段 65] 全站社交与观战基础设施（NF-1 好友系统 + NF-2 观战系统）
- **改动文件**：`app/shared/db.js`、`app/shared/index.js`、`app/server.js`、`app/games/board-common.js`、`app/games/huolong/index.js`、`app/games/gomoku/index.js`、`app/games/xiangqi/index.js`、`app/games/go/index.js`、`app/public/js/site-utils.js`、`app/public/js/lobby-bridge.js`、`app/public/huolong/js/utils.js`、`app/public/huolong/js/home.js`、`app/public/huolong/js/game.js`、`app/public/gomoku/js/game.js`、`app/public/xiangqi/js/game.js`、`app/public/go/js/game.js`、`app/scripts/test-db-unit.js`、`app/scripts/verify-all.js`、`DATABASE.md`、`README.md`、`CHANGELOG.md`。
- **NF-1 好友系统与实时约战**：
  - 新增 SQLite `friends` 表与索引，支持 `BEGIN IMMEDIATE` 原子操作（发送/反向互加自动通过/同意/拒绝/删除），每日 20 次申请上限（**已修复** `created_at` 采用东八区日期前缀对齐 `LIKE` 限流窗口），公开战绩摘要严禁泄露邮箱/密码哈希；
  - 新增 `/api/friends`、`/api/friends/search`（滑动窗口频控 + LIKE 通配符转义）、`/api/friends/request`、`/api/friends/respond`、`/api/friends/remove`、`/api/friends/:username/summary`（非好友 403）、`/api/friends/invite` 与 `/api/friends/invite/respond`（自动开私密/空房，WS 实时推送 15s 倒计时顶部邀请条，拒绝触发 60s 冷却）；
  - `site-utils.js` 自动在四大游戏大厅注入「👥 好友」按钮（带待处理红点）、3 Tab 好友弹窗与约战邀请条（适配 4 套主题与 375px 手机端）。
- **NF-2 实时观战系统与精彩对局**：
  - 新增 `GET /api/spectate/featured`（返回进行中公开房 Top 5），四大游戏大厅自动注入「🔥 精彩对局」弹窗并在对局中公开房显示「👁️ 观战」按钮及实时观战人数；
  - **攉龙观战（20 人/桌，私密房默认禁观战）**：`SPECTATOR_PUBLIC_TYPES` 白名单广播 + `buildSpectatorGameState` 严禁泄露任何玩家手牌/未公开底牌/扣王补牌；支持只读快捷短语（`[观战]` 前缀）并拦截一切出牌/扣底/托管/退出操作；
  - **棋类观战（50 人/桌）**：统一在 `board-common.js` 封装 `spectateRoom`/`leaveSpectate`、`PRIVATE_BOARD_TYPES` 过滤与断线自动清理，五子棋/象棋/围棋三款前端接入 `?spectate=1` 只读模式与顶部观战条。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **78/78 通过**（攉龙 48 + 棋类 14 + SQLite 9 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **221/221 全部通过（失败 0 项）**。

---

## [阶段 66] 个性化与局内设置（UX-3 头像名片 + UX-5 攉龙局内设置 + NF-3 成就徽章）
- **改动文件**：`app/shared/db.js`、`app/shared/index.js`、`app/server.js`、`app/games/board-common.js`、`app/games/huolong/index.js`、`app/games/huolong/settlement.js`、`app/public/js/site-utils.js`、`app/public/huolong/game.html`、`app/public/huolong/js/game.js`、`app/scripts/test-db-unit.js`、`app/scripts/verify-all.js`、`DATABASE.md`、`README.md`、`CHANGELOG.md`。
- **UX-3 玩家预设头像与 VIP 金框**：
  - `users` 表新增 `avatar TEXT NOT NULL DEFAULT ''` 列（自动迁移），预设 20 款头像（12 生肖 + 8 扑克）；未设置时按用户名哈希稳定映射默认生肖头像；
  - 新增 `POST /api/user/avatar`（登录鉴权 + 白名单校验），`site-utils.js` 自动在四大游戏大厅注入「🎭 头像」选择弹窗并在排行榜（总榜/周榜）、好友列表渲染头像；攉龙对局页 4 方位座位渲染 22px 圆形头像（VIP 鎏金外框）；**审查修复**：补全 `db.js` 本周活跃榜 `avatar` 透传、统一 `/api/leaderboard` 与 `/api/friends/:username/summary` 头像归一化、修复 `renderAvatarHtml` 用 `Array.from(p.icon).length` 避免生肖 Emoji 字号误缩小，以及优化 `mapPlayersForClient` 避免重复查库。
- **UX-5 攉龙局内设置面板**：
  - 攉龙对局页新增 `⚙️ 设置` 按钮与 `#gameSettingsOverlay` 弹窗（支持 `Esc` 关闭），集中管理音效开关、动画速度（`normal` / `fast` / `off`，持久化至 `localStorage.hl_anim_speed` + `body[data-anim-speed]`）、理牌模式（花色 / 牌力 / 牌型）、4 套全站主题（同步 `/api/huolong/theme`）与 4 套牌面风格（同步 `/api/huolong/cardStyle`）。
- **NF-3 成就徽章系统**：
  - 新增 SQLite `achievements` 表与 `idx_achievements_user` 索引，联合主键 + `BEGIN IMMEDIATE` + `INSERT OR IGNORE` 原子防并发重复发奖；
  - 内置 18 枚成就（里程碑 5 / 攉龙 5 / 棋类 4 / 社交 4，奖励 `+5 ~ +30` 积分），接入 `POST /api/checkin`、好友互加、攉龙结算与**投降结算**、棋类结算（**回归测试发现并修复** `app/games/huolong/index.js` 本队投降结算漏调 `checkMatchAchievements` 导致 `win_1` 延迟到后续棋类和棋局发放 `+5` 积分的 Bug）；
  - 新增 `GET /api/achievements` 接口，`site-utils.js` 自动在大厅注入「🏅 成就」弹窗（含进度条与 4 分类筛选）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **79/79 通过**（攉龙 48 + 棋类 14 + SQLite 10 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **227/227 全部通过（失败 0 项）**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 67] 攉龙 AI V5：残局精确求解触发放宽（hand=4 / unknown≤12）
- **背景**：在 V4 基础上做 6 个单因素消融实验（A1/A2/B/C/D/E），通过 64 副确定性档 + 线上算力两档（机器人 8ms/10世界、VIP 18ms/18世界）严格验证，仅保留两档均正收益的项。
- **消融结果**：

  | 实验 | 内容 | 64副avgDiff | 机器人8ms | VIP 18ms | 结论 |
  |------|------|------------|----------|---------|------|
  | A1 | 中盘前瞻 3→4 墩 | +0.16 | 0.00 | **-3.63** | ❌ 回退 |
  | A2 | 中盘 PIMC 权重 0.28→0.40 | +1.94 | **-5.69** | +2.13 | ❌ 回退 |
  | B | 非一致残局权重 0→0.18 | 0.00 | 0.00 | 0.00 | ❌ 回退 |
  | **C** | **残局求解 hand=4/unknown≤12** | **+0.63** | **+0.63** | **+0.31** | **✅ 保留** |
  | D | 截断估值局势感知 | +0.59 | **-1.50** | +1.19 | ❌ 回退 |
  | E | 简单局面跳过 PIMC | 0.00 | 0.00 | 0.00 | ❌ 回退 |

- **V5 唯一保留项 C**：`solveEndgame` 残局精确求解器触发条件从 `hand≤3` 放宽至 `hand=4 且 unknownCards≤12`；`enumerateVoidConstrainedWorlds` 内置组合数估算守卫（超 90 世界自动回退 5ms 预算内 48 世界高密度采样），无组合爆炸风险。
- **V5 总收益**：v5 vs v4 +0.63、v5 vs v3 +2.63、v5 vs stage58 +1.88（64 副）；线上机器人档 +0.63、VIP 档 +0.31（32 副）。
- **版本链**：V5 > V4 > V4-p1 > V4-p0 > V3 > V2 > V1 > Stage58 > Basic。
- **改动文件**：`app/games/huolong/hint-ai.js`（`resolveAlgoVersion` 默认 `'v5'`、白名单追加 `v5`/`v5-c`、`getAlgoFlags` 追加 `useC`、`solveEndgame` 守卫放宽、`computeVipHint` 触发条件扩展；**审查修复**：将 `generateCandidates` 与 `evaluateCandidateAnalytically` 默认参数同步由 `'v4'` 切为 `'v5'`）、`app/scripts/benchmark-huolong-ai.js`（默认对比组更新为 v5 链条、线上两档切 v5）、`app/scripts/test-huolong-rules.js`（默认版本断言 v4→v5，并补齐 V5 `hand=4/unknown≤12` 残局求解专项单测）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **80/80 通过**（攉龙 49 + 棋类 14 + SQLite 10 + 安全 7）、`npm run test:ai-bench` **全链条断言通过**、`npm run test:mobile` **32/32 通过**、`npm run verify` **227/227 全部通过**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 68] 攉龙 RL 纯环境抽取（R1：`app/games/huolong/env.js` 与 500 局面暴力对拍）
- **改动文件**：`app/games/huolong/env.js`（新增）、`app/scripts/test-huolong-rules.js`、`CHANGELOG.md`（清理已完成临时方案文件 `docs/plan.md`）。
- **核心能力（零侵入线上模块）**：
  - 新增纯函数式不可变环境 `app/games/huolong/env.js`，复用 `rules.js`、`hint-ai.js`、`bot.js` 同源规则，提供 `reset`、`getView`、`getLegalActions`（含等价类计数去重）、`validatePlay`、`step`、`isTerminal`、`getTerminalPayoff`；
  - `getView` 严格按座位裁剪观测，无大王底牌时非庄家视角隐藏底牌，绝不暴露他人手牌。
- **审查修复与对拍单测**：
  - 清理 `env.js` 未使用导入 `getCardPower` 与 `test-huolong-rules.js` 未使用变量 `trickSteps`/`deal`；
  - 加固 `getLegalActions` 终局态守卫与 `step` 空动作守卫；
  - 补全 `hand.length < 首家张数` 时 `getLegalActions` 空集断言，以及 `getView` 零透视与非法 `step` 拒绝专项单测（攉龙规则单测增至 **53 项**，含 500 随机局面 × 4 座位暴力枚举 100% 一致对拍）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **84/84 通过**（攉龙 53 + 棋类 14 + SQLite 10 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **227/227 全部通过**、`npm audit --omit=dev` **0 漏洞**。

---

## [阶段 69] 攉龙 AI R2：留出集防过拟合 + 离线自我对弈采集 + 核心权重参数化与坐标搜索
- **背景**：阶段 67 证明手工单点调规则已接近天花板，本轮转向工具链建设（留出集 + 数据采集 + 权重搜索），为 R3 价值网络打基础。
- **R2-P0 留出集**：`benchmark-huolong-ai.js` 新增 `BENCH_SET=dev|holdout|both` 环境变量，Holdout 集使用 `seed offset 10000`（与 Dev 集 `0..63` 完全不重叠）；`generateDeals` 支持第二参数 `seedOffset`；自定义对比（`BENCH_PAIRS`）透传 `weights` 选项。
- **R2-P1 离线采集**：新增 `app/scripts/collect-huolong-data.js`，严格通过 `env.getView` 提取特征（零透视），输出 JSONL 到 `logs/huolong-selfplay.jsonl`（已被 `.gitignore` 忽略）。每条样本含 `seed/trickIndex/position/isBankerTeam/handCount/trumpCount/topTrumpCount/idleScore/needFor120/remainingOutsideScore/bottomBigJokers/knownVoidOppCount/target`。支持 `--deals N`（默认 200）、`--explore E`（ε-greedy 探索率）。
- **R2-P2 权重参数化**：`hint-ai.js` 抽取 `DEFAULT_V5_WEIGHTS`（8 维：`scoreStakesChase=1.55`、`scoreStakesKouDi=0.65`、`rolloutWeightMid=0.28`、`rolloutWeightEnd=0.65`、`establishBonus6=8`、`establishBonus5=4`、`endLeadSmallBonus=6`、`ruffSavePenalty=18`），默认值与 V5 硬编码 100% 一致（零行为漂移）；`evaluateCandidateAnalytically` 与 `computeVipHint` 支持 `options.weights` 覆盖。新增 `app/scripts/tune-huolong-weights.js`（(1+4)-ES 坐标搜索 + Dev/Holdout/线上双档四重门禁验证）。
- **R2-P3 脚本与单测**：`package.json` 新增 `npm run ai:collect` 与 `npm run ai:tune`；`test-huolong-rules.js` 新增 3 项 R2 单测（权重对象完整性、默认权重输出稳定性、采集特征零透视与有限数值）。
- **改动文件**：`app/games/huolong/hint-ai.js`（权重抽取 + `v5-custom` 白名单）、`app/scripts/benchmark-huolong-ai.js`（留出集 + 仅对 `v5-custom` 透传 `weights`；**审查修复**：修正此前 `weights` 同时传入对战双方导致 `v5-custom vs v5` 变成自我对打的问题）、`app/scripts/collect-huolong-data.js`（新增，审查清理未使用导入）、`app/scripts/tune-huolong-weights.js`（新增）、`app/scripts/test-huolong-rules.js`（+3 项 R2 单测）、`package.json`（+2 脚本）。
- **验证结果**：`node --check` 全部通过、`npm run lint` **0 报错**、`npm run test:rules` **87/87 通过**（攉龙 56 + 棋类 14 + SQLite 10 + 安全 7）、`npm run test:mobile` **32/32 通过**、`npm run verify` **227/227 全部通过**、`npm audit --omit=dev` **0 漏洞**。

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
    - 注：三元组为 `idleReach120Prob / keepBottomProb / bottomValueFactor`，全部 `bottomValueFactor=1.00`、`halfDiff=-48.00`；完整字段见下方原样输出。
- **硬断言结果**：断言 A（无分歧单向局 `halfDiff===0`；前 8 副 `candPayoff`/`basePayoff` 及复式 `diff` 与 `playSingleDeal` 直接复算逐项 `assert.strictEqual`）全部通过；断言 B（`无分歧桶 + 各桶 n === deals*2`：128 副=256 单向局、512 副=1024 单向局）全部通过；断言失败的 0 次。
- **原样输出（Dev 128）**：

```text

=== 攉龙 AI 自定义消融对比（Dev 128 副牌 × 2 局交换庄闲，8 世界/∞ms(lockstep确定性)） ===
  v5-b     vs v5       | 场均净胜分差:  -2.16 | 胜/平/负副数: 31/72/25 | 耗时: 46674ms
    SE=1.673 t=-1.29 符号检验p=0.423 胜率=55.4%
    稳健统计: 中位数=0.00 截尾均值=-2.21 单副最大贡献=48.00 P5=-38.00 P95=28.20 大输局(<=-40)=5副(3.9%)
    庄家保底率=59.4% 闲家抠底率=40.6% 破120率=82.0%
    [象限可达性频次]
      blowout: 0次决策 (0副)
      specialGiveUp: 91次决策 (38副)
      q1: 6667次决策 (128副)
      q2: 9397次决策 (128副)
      q3: 47次决策 (15副)
    [blowout 零覆盖语义拆分]
      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）
      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=0；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=0
      覆盖判定: 结构可达·实战零覆盖（非结构不可达）
    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 256 局)
      无分歧桶: n=48 (halfDiff 恒 0 断言通过)
      q1: n=69 非平局=34 avgDiff=-10.06 中位数=-10.00 截尾=-10.69 SE=4.665 t=-2.16 符号检验p=0.303 胜/负=14/20 大输(<=-40)=4
      q2: n=139 非平局=57 avgDiff=+1.16 中位数=10.00 截尾=1.06 SE=3.664 t=0.32 符号检验p=0.145 胜/负=34/23 大输(<=-40)=1
      q3: n=0 非平局=0 [样本不足(<30), 不可归因]
      specialGiveUp: n=0 非平局=0 [样本不足(<30), 不可归因]
      blowout: n=0 非平局=0 [样本不足(<30), 不可归因]
    [大输局 Top-5 首个分歧点快照 (halfDiff <= -40)]
      1. deal#12 庄局 pos=top trick=14 象限=q1 idleScore=60 handLen=18 idleReach120Prob=0.31 keepBottomProb=0.80 bottomValueFactor=1.00 halfDiff=-48.00
      2. deal#13 闲局 pos=right trick=9 象限=q2 idleScore=20 handLen=27 idleReach120Prob=0.00 keepBottomProb=0.91 bottomValueFactor=1.00 halfDiff=-48.00
      3. deal#70 庄局 pos=top trick=13 象限=q1 idleScore=95 handLen=20 idleReach120Prob=0.53 keepBottomProb=0.78 bottomValueFactor=1.00 halfDiff=-48.00
      4. deal#108 庄局 pos=top trick=11 象限=q1 idleScore=90 handLen=24 idleReach120Prob=0.63 keepBottomProb=0.95 bottomValueFactor=1.00 halfDiff=-48.00
      5. deal#109 庄局 pos=top trick=20 象限=q1 idleScore=65 handLen=15 idleReach120Prob=0.26 keepBottomProb=0.59 bottomValueFactor=1.00 halfDiff=-48.00
```

- **原样输出（Holdout 128）**：

```text

=== 攉龙 AI 自定义消融对比（Holdout 128 副牌 × 2 局交换庄闲，8 世界/∞ms(lockstep确定性)） ===
  v5-b     vs v5       | 场均净胜分差: +  2.39 | 胜/平/负副数: 43/67/18 | 耗时: 46261ms
    SE=1.662 t=1.44 符号检验p=0.001 胜率=70.5%
    稳健统计: 中位数=0.00 截尾均值=2.64 单副最大贡献=48.00 P5=-38.00 P95=38.00 大输局(<=-40)=5副(3.9%)
    庄家保底率=50.0% 闲家抠底率=50.0% 破120率=79.7%
    [象限可达性频次]
      blowout: 0次决策 (0副)
      specialGiveUp: 92次决策 (38副)
      q1: 6576次决策 (128副)
      q2: 9466次决策 (128副)
      q3: 40次决策 (19副)
    [blowout 零覆盖语义拆分]
      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）
      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=0；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=0
      覆盖判定: 结构可达·实战零覆盖（非结构不可达）
    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 256 局)
      无分歧桶: n=48 (halfDiff 恒 0 断言通过)
      q1: n=63 非平局=28 avgDiff=-2.29 中位数=10.00 截尾=-2.46 SE=4.528 t=-0.50 符号检验p=0.450 胜/负=16/12 大输(<=-40)=3 [样本不足(<30), 不可归因]
      q2: n=145 非平局=59 avgDiff=+6.27 中位数=10.00 截尾=6.73 SE=3.304 t=1.90 符号检验p=0.006 胜/负=40/19 大输(<=-40)=3
      q3: n=0 非平局=0 [样本不足(<30), 不可归因]
      specialGiveUp: n=0 非平局=0 [样本不足(<30), 不可归因]
      blowout: n=0 非平局=0 [样本不足(<30), 不可归因]
    [大输局 Top-5 首个分歧点快照 (halfDiff <= -40)]
      1. deal#7 庄局 pos=bottom trick=4 象限=q1 idleScore=0 handLen=34 idleReach120Prob=0.17 keepBottomProb=0.79 bottomValueFactor=1.00 halfDiff=-48.00
      2. deal#62 庄局 pos=bottom trick=10 象限=q1 idleScore=60 handLen=22 idleReach120Prob=0.17 keepBottomProb=0.40 bottomValueFactor=1.00 halfDiff=-48.00
      3. deal#66 闲局 pos=left trick=23 象限=q2 idleScore=55 handLen=12 idleReach120Prob=0.00 keepBottomProb=0.70 bottomValueFactor=1.00 halfDiff=-48.00
      4. deal#72 庄局 pos=bottom trick=15 象限=q2 idleScore=50 handLen=18 idleReach120Prob=0.00 keepBottomProb=0.59 bottomValueFactor=1.00 halfDiff=-48.00
      5. deal#112 庄局 pos=bottom trick=10 象限=q1 idleScore=50 handLen=24 idleReach120Prob=0.27 keepBottomProb=0.41 bottomValueFactor=1.00 halfDiff=-48.00
```

- **验证结果**：`node --check`（`hint-ai.js` / `benchmark-huolong-ai.js` / `test-huolong-quadrant-reachability.js`）全部通过；`git diff app/games/huolong/hint-ai.js` 为空；`npm run lint` **0 报错**；`npm run test:rules` **103/103**（攉龙 72 + 棋类 14 + DB 10 + 安全 7，0 跳过）；`npm run test:quadrant` **4/4 通过**（含 16 副 `[SYNTHETIC]` 强制大王底牌局：`avgDiff=+58.75`、`bigJokerCount=16`、`bigJokerAvgDiff=58.75`）；`npm run test:ai-bench` **退出码 0**（64 副默认输出格式与断言链向后兼容）；`npm run test:mobile` **72/72**；`npm run verify` **233/233 通过、失败 0**；`BENCH_LOCKSTEP=1 BENCH_STATS=1` 的 Dev/Holdout 128 及扩样 512 全部退出码 0、硬断言通过。
- **晋级状态**：**未变**，默认版本仍 `v5`，`v5-b` 系列不晋级；本轮未触碰 `app/games/huolong/hint-ai.js`、未调整任何象限阈值与 `DEFAULT_V5_WEIGHTS`。下一轮阶段 78 可依据大输局 Top-5 快照（q1 庄家位 `idleScore=60~95`、`keepBottomProb=0.59~0.95` 及 q2 特定点）出数值案定向收窄权重。

---

## [阶段 79A] ALGO_REGISTRY 单一注册表 + v5-b-late 后盘闸门 + benchmark 修正（未过门禁，结案维持 v5）

- **`app/games/huolong/hint-ai.js`**：
  - 新增单一事实源 `ALGO_REGISTRY`（22 个版本，含 `v5-b-late`、`novice`）并导出；`resolveAlgoVersion` 仅对 `undefined/null/''` 默认 `v5`，其余未注册字符串直接 `throw`（`Unknown algoVersion: "..."`）；`getAlgoFlags` 返回注册表项。
  - `v5-b-late` 后盘闸门（仅 `lateOnlyMaxHand > 0` 生效，`v5` 与 `v5-b` 零漂移）：`hand.length > 14` 完全退回 `v5`；`q1` 且 `bottomBigJokers === 0` 跳过动态覆盖；护主重惩罚加象限锁（仅 `scoreLineDecided || blowoutPossible || bottomBigJokers > 0` 触发）；PIMC `masterCoeff` 封顶 `clamp(0.65, 1.35)`。
  - `novice` 弱档：跳过 PIMC 与残局求解，`candidates` 按 `stage58` 启发式打分取 Top-3，`createSeededRng(hashPublicState)` 按 `[0.55, 0.30, 0.15]` 权重伪随机选一手合法牌。
- **`app/scripts/benchmark-huolong-ai.js`**：删除 `V5B_QUADRANT_ALGOS`，改为 `require` `ALGO_REGISTRY` 并以 `Boolean(ALGO_REGISTRY[algo]?.useBottomVsScore)` 校验 `quadrantLabel`；`BENCH_SET` 未知值直接抛错；`BENCH_SET=both` + `BENCH_PAIRS` 依次跑 Dev(0)/Holdout(10000) 并打印合并 1024 副 `avgDiff/SE/t/大输率(diff<=-40)/diff<=-60 副数`；分桶与总输出补 `bigLossRate` 与 `extremeLossCount`；lockstep 下 `algoA!==algoB` 且全集 0 分歧时打印红色 `ERROR` 并抛错（`BENCH_ALLOW_IDENTICAL=1` 可放行，实测 `BENCH_PAIRS=v5:v5-custom` 退出码 1）。
- **`app/scripts/test-huolong-rules.js`**：新增「未知 algoVersion 必抛错 + 空值默认 v5」与「novice 合法出牌/确定性/不跑 PIMC-残局」两条单测。
- **四重门禁（`v5-b-late : v5`，`BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_SET=both BENCH_DEALS=512 BENCH_PAIRS=v5-b-late:v5`，exit 0）**：
  - Dev 512 副：`avgDiff=-0.12`（SE=0.532 t=-0.23），胜/平/负 72/385/55，大输局 6 副（1.2%），极输 0 副。
  - Holdout 512 副：`avgDiff=+0.13`（SE=0.548 t=0.24），胜/平/负 81/375/56，大输局 4 副（0.8%），极输 0 副。
  - 合并 1024 副：`avgDiff=+0.01`，`SE=0.382`，`t=0.02`（< 1.96），大输率 1.0%（10 副），`diff<=-60` 0 副。
  - 归因：首分歧全部落在 `q2` / `specialGiveUp`（`q1` 分歧 0，后盘闸门生效），Dev q2 桶 avgDiff=-0.40、Holdout q2 桶 avgDiff=+0.36；无分歧桶 Dev 488 / Holdout 535。
  - **判定：未达标**（Dev 512 <= 0 且合并 t=0.02 < 1.96）→ 按 `docs/plan.md` 1.3 立即结案 V5-B，**默认永久维持 `v5`**；未继续跑线上机器人 8ms/10 与 VIP 18ms/18 双档门禁（仅确定性门禁全过才跑）。
  - 大输局 Top-5 快照（`v5-b-late`，`halfDiff` 均为 `-48.00`）：
    - Dev：deal#68 庄局 top trick=21 q2 idleScore=80 handLen=11；deal#90 闲局 right trick=24 q2 idleScore=70 handLen=9；deal#149 闲局 left trick=20 q2 idleScore=85 handLen=12；deal#178 闲局 left trick=22 q2 idleScore=80 handLen=14；deal#231 闲局 right trick=26 q2 idleScore=80 handLen=7。
    - Holdout：deal#8 庄局 top trick=22 q2 idleScore=65 handLen=14；deal#62 庄局 bottom trick=19 q2 idleScore=90 handLen=10；deal#73 闲局 left trick=26 q2 idleScore=85 handLen=10；deal#151 闲局 left trick=27 q2 idleScore=95 handLen=7；deal#205 庄局 top trick=23 q2 idleScore=60 handLen=14。
- **验证**：`npm run lint` 0 报错；`npm run test:rules` 全过（攉龙 74 项，含新增 2 项）；`npm run test:quadrant` 4/4；`npm run test:ai-bench` 退出码 0。
- **原样输出（512 副 Dev + Holdout + 合并 1024 副）**：

```text

=== 攉龙 AI 自定义消融对比（Dev 512 副牌 × 2 局交换庄闲，8 世界/∞ms(lockstep确定性)） ===
  v5-b-late vs v5       | 场均净胜分差:  -0.12 | 胜/平/负副数: 72/385/55 | 耗时: 157660ms
    SE=0.532 t=-0.23 符号检验p=0.131 胜率=56.7%
    稳健统计: 中位数=0.00 截尾均值=0.37 单副最大贡献=48.00 P5=-10.00 P95=10.00 大输局(<=-40)=6副(1.2%) 极输局(<=-60)=0副
    庄家保底率=51.8% 闲家抠底率=48.2% 破120率=79.3%
    [象限可达性频次]
      blowout: 0次决策 (0副)
      specialGiveUp: 436次决策 (188副)
      q1: 4540次决策 (269副)
      q2: 20721次决策 (512副)
      q3: 155次决策 (64副)
    [blowout 零覆盖语义拆分]
      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）
      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=0；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=0
      覆盖判定: 结构可达·实战零覆盖（非结构不可达）
    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 1024 局)
      无分歧桶: n=488 (halfDiff 恒 0 断言通过)
      q1: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      q2: n=535 非平局=156 avgDiff=-0.40 中位数=10.00 截尾=-0.44 SE=2.069 t=-0.19 符号检验p=0.150 胜/负=87/69 大输(<=-40)=11(7.1%) 极输(<=-60)=0
      q3: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      specialGiveUp: n=1 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=1.000 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      blowout: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
    [大输局 Top-5 首个分歧点快照 (halfDiff <= -40)]
      1. deal#68 庄局 pos=top trick=21 象限=q2 idleScore=80 handLen=11 idleReach120Prob=0.09 keepBottomProb=0.59 bottomValueFactor=1.00 halfDiff=-48.00
      2. deal#90 闲局 pos=right trick=24 象限=q2 idleScore=70 handLen=9 idleReach120Prob=0.00 keepBottomProb=0.55 bottomValueFactor=1.00 halfDiff=-48.00
      3. deal#149 闲局 pos=left trick=20 象限=q2 idleScore=85 handLen=12 idleReach120Prob=0.00 keepBottomProb=0.53 bottomValueFactor=1.00 halfDiff=-48.00
      4. deal#178 闲局 pos=left trick=22 象限=q2 idleScore=80 handLen=14 idleReach120Prob=0.00 keepBottomProb=0.73 bottomValueFactor=1.00 halfDiff=-48.00
      5. deal#231 闲局 pos=right trick=26 象限=q2 idleScore=80 handLen=7 idleReach120Prob=0.00 keepBottomProb=0.51 bottomValueFactor=1.00 halfDiff=-48.00

=== 攉龙 AI 自定义消融对比（Holdout 512 副牌 × 2 局交换庄闲，8 世界/∞ms(lockstep确定性)） ===
  v5-b-late vs v5       | 场均净胜分差: +  0.13 | 胜/平/负副数: 81/375/56 | 耗时: 154135ms
    SE=0.548 t=0.24 符号检验p=0.033 胜率=59.1%
    稳健统计: 中位数=0.00 截尾均值=0.54 单副最大贡献=48.00 P5=-10.00 P95=10.00 大输局(<=-40)=4副(0.8%) 极输局(<=-60)=0副
    庄家保底率=51.0% 闲家抠底率=49.0% 破120率=81.8%
    [象限可达性频次]
      blowout: 0次决策 (0副)
      specialGiveUp: 515次决策 (204副)
      q1: 5260次决策 (281副)
      q2: 19986次决策 (512副)
      q3: 169次决策 (77副)
    [blowout 零覆盖语义拆分]
      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）
      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=0；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=0
      覆盖判定: 结构可达·实战零覆盖（非结构不可达）
    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 1024 局)
      无分歧桶: n=535 (halfDiff 恒 0 断言通过)
      q1: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      q2: n=486 非平局=161 avgDiff=+0.36 中位数=10.00 截尾=0.40 SE=1.892 t=0.19 符号检验p=0.033 胜/负=94/67 大输(<=-40)=8(5.0%) 极输(<=-60)=0
      q3: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      specialGiveUp: n=3 非平局=1 avgDiff=+10.00 中位数=10.00 截尾=10.00 SE=0.000 t=0.00 符号检验p=0.317 胜/负=1/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
      blowout: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=-40)=0(0.0%) 极输(<=-60)=0 [样本不足(<30), 不可归因]
    [大输局 Top-5 首个分歧点快照 (halfDiff <= -40)]
      1. deal#8 庄局 pos=top trick=22 象限=q2 idleScore=65 handLen=14 idleReach120Prob=0.02 keepBottomProb=0.58 bottomValueFactor=1.00 halfDiff=-48.00
      2. deal#62 庄局 pos=bottom trick=19 象限=q2 idleScore=90 handLen=10 idleReach120Prob=0.12 keepBottomProb=0.24 bottomValueFactor=1.00 halfDiff=-48.00
      3. deal#73 闲局 pos=left trick=26 象限=q2 idleScore=85 handLen=10 idleReach120Prob=0.00 keepBottomProb=0.51 bottomValueFactor=1.00 halfDiff=-48.00
      4. deal#151 闲局 pos=left trick=27 象限=q2 idleScore=95 handLen=7 idleReach120Prob=0.00 keepBottomProb=0.43 bottomValueFactor=1.00 halfDiff=-48.00
      5. deal#205 庄局 pos=top trick=23 象限=q2 idleScore=60 handLen=14 idleReach120Prob=0.00 keepBottomProb=0.59 bottomValueFactor=1.00 halfDiff=-48.00

=== 合并统计（1024 副，8 世界/∞ms(lockstep确定性)） ===
  v5-b-late vs v5 | 合并 1024 副 | avgDiff=+0.01 SE=0.382 t=0.02 大输率(diff<=-40)=1.0%(10副) diff<=-60 副数=0
```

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
