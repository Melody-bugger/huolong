# 云服务器部署方案与流程（千人在线攉龙 + VIP 棋类）

## 一、服务器方案选型（推荐方案二）

### 方案二（首选）：国内云服务器（企业/个体主体备案）+ OSS/COS + 国内 CDN
适合面向国内玩家公开注册、目标 **1,000 人同时在线（约 250 桌）**，追求大陆全网 10–30 ms 低延迟与微信内顺滑体验：
- **前置条件**：具备企业或个体工商户营业执照，在所选云厂商（阿里云 / 腾讯云）完成域名 ICP 企业备案。
- **推荐配置**：
  - **计算节点**：国内 **4 核 8G** Linux 云服务器（Ubuntu 22.04 / 24.04），**5–10 Mbps** 固定带宽（纯 WebSocket JSON 通信足够支撑 1,000+ 人同时在线）。
  - **静动态分离（关键省带宽）**：将 `app/pokers/` 牌面图片上传至阿里云 OSS / 腾讯云 COS 并绑定国内 CDN 加速域名，在环境变量配置 `CDN_BASE_URL=https://cdn.your-domain.com`，牌面下载完全不消耗游戏服务器带宽。
  - **运行环境**：Node.js **v22.5+ / v24+ / v25+**（内置 `node:sqlite`，零编译依赖）。

### 方案一（备选/免备案）：中国香港轻量服务器 + CDN
若暂未办理企业主体备案，可选阿里云/腾讯云 **中国香港轻量应用服务器（2 核 4G 或 4 核 8G，30M 峰值带宽）**，免备案当天上线，大陆直连延迟约 30–60 ms；可搭配对象存储 + CDN 或 Cloudflare 缓存静态素材。

---

## 二、部署上线流程

### 1. 服务器初始化
```bash
# 安装 Node.js 22+（推荐使用 nvm 或 NodeSource）、PM2 与 Nginx
npm install -g pm2
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx

# 创建项目目录并安装生产依赖
cd /srv/huolong
npm ci --omit=dev
```

> **精简上传建议**：若线上关闭本地重型 AI 引擎（`KATAGO_ENABLED=0` 等），上传代码时可跳过 `app/engines/*/*.exe`、`*.bin*`、`*.nnue`、`*.dll`，整包仅约 **10 MB**。

### 2. 配置静态资源 CDN（方案二动静分离）
1. 在阿里云 OSS / 腾讯云 COS 创建公开读 Bucket，上传本地 `app/pokers/` 目录至 Bucket 下的 `/huolong/` 路径（保持 `/huolong/dogs/...`、`/huolong/dora2/...`、`/huolong/dora/184x272/...` 结构一致）。
2. 为 Bucket 绑定已备案子域名（如 `cdn.your-domain.com`）并开启 HTTPS 与 7 天缓存。
3. 在 `deploy/ecosystem.config.js` 的 `env_production` 中填入 `CDN_BASE_URL: 'https://cdn.your-domain.com'`（留空则自动回退走源站服务器）。

### 3. 启动服务（PM2 守护）
按需调整 `deploy/ecosystem.config.js` 中的环境变量（常用项：`ENABLED_GAMES`、`CDN_BASE_URL`、`HUOLONG_MAX_PUBLIC_ROOMS`、`BOARD_MAX_ROOMS`、`SESSION_TTL_MS`、`HUOLONG_TURN_TIMEOUT_SEC`、`GOMOKU_TURN_TIMEOUT_SEC`、`XIANGQI_TURN_TIMEOUT_SEC`、`GO_TURN_TIMEOUT_SEC`、`WS_MAX_PAYLOAD`、`LOG_LEVEL`，完整说明见 `deploy/.env.example`）：
```bash
pm2 start deploy/ecosystem.config.js --env production
pm2 save
pm2 startup
```
> 本地或不用 PM2 时，可复制 `deploy/.env.example` 为根目录 `.env` 并执行 `npm run start:env` 启动。

检查运行与健康接口：
```bash
pm2 status
curl http://127.0.0.1:3000/health
```

### 4. 配置 Nginx 反向代理与免费 HTTPS 证书
```bash
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/huolong.conf
# 将 your-domain.com 替换为你的实际域名
sudo ln -s /etc/nginx/sites-available/huolong.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

# 一键签发并自动续期免费 HTTPS 证书（强烈建议开启，避免微信/浏览器拦截 ws://）
sudo certbot --nginx -d your-domain.com
```

---

## 三、日常运维与 VIP 管理

### 1. 用户、VIP 与反馈管理
- **网页/手机端管理后台（推荐）**：管理员账号（`superadmin` / `admin`）登录后，在任意游戏大厅（攉龙/五子棋/象棋/围棋）顶部点击 **「管理后台」** 即可使用 4 大模块：用户管理（搜索、编辑角色/VIP/封禁与超管改分，行末点击「保存」生效，封禁即强踢 WS）、运营概览（实时在线 WS、各游戏活跃房数、今日注册/完局、内存与运行时长）、全站实时公告（开关与发布，免重启生效）与玩家反馈；棋类大厅顶部可直接调整 AI 引擎配置。
- **命令行 CLI（适合服务器终端）**：
```bash
# 查看用户列表与权限
npm run admin -- list

# 设置角色层级（superadmin > admin > user；平级无法在后台调整同级角色）
npm run admin -- set-role 用户名 superadmin
npm run admin -- set-role 用户名 admin
npm run admin -- set-role 用户名 user

# 开通 / 关闭 VIP（解锁攉龙与棋类机器人、棋类 AI 提示、攉龙记牌器及攉龙 VIP 策略出牌提示）
npm run admin -- set-vip 用户名 on
npm run admin -- set-vip 用户名 off

# 调整用户积分
npm run admin -- set-score 用户名 100

# 封禁 / 解封用户（封禁立即清理会话并禁止登录）
npm run admin -- ban 用户名
npm run admin -- unban 用户名
```

### 2. SQLite 数据库定时安全热备份（WAL 一致性快照）
```bash
# 手动执行一次热备份（使用 SQLite 原生 VACUUM INTO，默认存至 data/backups/ 并保留 14 天）
npm run backup

crontab -e
# 每天凌晨 4 点执行安全热备份到 /srv/backups 并保留最近 14 天
0 4 * * * cd /srv/huolong && node app/scripts/backup-db.js /srv/backups 14
```

### 3. 日志轮转与定期清理（PM2 + KataGo）
```bash
# 安装 PM2 日志轮转插件（单文件 10MB、最多保留 14 份并自动压缩）
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 14
pm2 set pm2-logrotate:compress true

# 定期清理 14 天前的 KataGo 日志（可加入 crontab）
0 5 * * * find /srv/huolong/logs/katago -name "*.log" -mtime +14 -delete
```

### 4. 版本更新与发版前检查
```bash
# 本地或测试环境跑通规则单测与全量回归
npm run test:rules
npm run verify

# 线上平滑重启（SQLite 会话持久化，已登录玩家无需重新登录）
pm2 reload deploy/ecosystem.config.js --env production
```

### 5. 新电脑快速拉起与一键下载本地 AI 引擎（Windows）
从 Git 拉取仓库后（仓库默认不包含大型 `.exe`/权重文件），直接运行根目录 `update-engines.bat` 即可一键完成依赖安装、显卡识别、三大引擎与权重下载平铺部署、真实进程测试（更新时测试无误后自动删除旧文件，失败自动回滚）以及自动临时启动项目校验三引擎正常后关闭汇报：
```powershell
# 一键安装依赖 + 下载/更新全部缺失引擎与权重 + 启动项目验证后关闭（推荐新机首次执行）
.\update-engines.bat

# 常用可选参数：
.\update-engines.bat --check           # 只读检查本地引擎就绪状态与远端最新版本
.\update-engines.bat --verify-only     # 不下载，仅执行三引擎冒烟测试并临时启停项目校验
.\update-engines.bat --no-boot-verify  # 跳过末尾自动启停项目校验
.\update-engines.bat --no-tune         # 跳过耗时的 KataGo OpenCL 调优
.\update-engines.bat --strong-model    # 额外下载 KataGo 最强棋力大模型 (~200MB)
```

### 6. 公网上线前网络安全与反外挂检查清单
- **反代与 HTTPS**：Nginx 开启 HTTPS 并配置 `proxy_set_header X-Forwarded-For` / `Upgrade`；`.env` 设置 `NODE_ENV=production`、`TRUST_PROXY=1`、`COOKIE_SECURE=1`。
- **防跨站 WS 劫持（CSWSH）**：在 `.env` 配置 `ALLOWED_ORIGINS=https://你的域名`，避免伪造 `Origin` 恶意连入游戏 WebSocket。
- **防刷与反外挂阈值**：确认 `WS_MAX_CONN_PER_IP`（默认 `30`）、`ANTICHEAT_AUTO_KICK=1`、`ANTICHEAT_KICK_SCORE=100` 与 `AI_HINT_COOLDOWN_MS=3000`；上线后可在管理后台「🛡️ 安全审计」实时巡检高风险账号与拦截流水。
- **账号与数据库安全**：保持 `DISABLE_DIRECT_EMAIL_RESET=1`；定期运行 `npm run backup`（或配置 `crontab`）生成 SQLite WAL 快照，发版前执行 `npm audit --omit=dev` 保持 0 漏洞。
