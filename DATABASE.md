# 数据库说明（`data/huolong.db`）

- **引擎**：SQLite 3（Node.js 内置 `node:sqlite`，WAL 模式）
- **源码**：`app/shared/db.js`（环境变量 `DB_FILE` 可指定路径）
- **注意**：运行期同目录的 `-wal` / `-shm` 为正常日志文件，切勿手动删除

---

## 表清单

| 表名 | 主键 | 用途 |
| --- | --- | --- |
| `users` | `username` | 账号、积分、偏好、VIP、封禁状态与管理员权限 |
| `sessions` | `token` | 登录会话持久化（重启免掉线） |
| `match_records` | `id` | 攉龙与棋类完局战绩 |
| `match_players` | `(match_id, username)` | 战绩按玩家查询的索引关联表 |
| `feedbacks` | `id` | 玩家提交的文字与截图反馈 |
| `daily_checkins` | `(username, checkin_date)` | 每日签到记录与连续签到天数（防并发双领） |
| `site_settings` | `key` | 全站动态配置持久化（如全站实时公告） |
| `friends` | `(user_id, friend_id)` | 好友关系与申请记录（含并发限流） |
| `achievements` | `(user_id, achievement_key)` | 玩家成就解锁记录（原子防重复发奖） |

---

## 1. `users`（用户表）

### 账号与积分
| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `username` | `TEXT` 主键 | 登录账号，1–20 位中英文/数字/`_`/`-` |
| `email` | `TEXT` `''` | 绑定邮箱（统一小写，建有索引 `idx_users_email_lower`） |
| `password_hash` | `TEXT` `''` | `bcrypt` 哈希（**禁止直接填明文**） |
| `score` | `INTEGER` `0` | 全站总积分（可为负，建有索引 `idx_users_score`） |
| `created_at` | `TEXT` `''` | 注册时间（ISO UTC） |

### 界面偏好
| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `theme` | `TEXT` `'dark'` | 主题：`dark` / `light` / `eye` / `yellow` |
| `card_style` | `TEXT` `'classic'` | 攉龙牌面：`classic` / `dora` / `dora2` / `dogs` |
| `avatar` | `TEXT` `''` | 预设头像键名（12 生肖 + 8 扑克共 20 款；为空时按用户名哈希稳定映射默认生肖头像） |

### 权限与开关
| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `role` | `TEXT` `'user'` | 角色层级：`superadmin`（超级管理员，拥有全部权限） > `admin`（管理员，仅保留开通/管理 VIP 权限） > `user`（普通） |
| `vip` | `INTEGER` `0` | VIP 权限：`0` 关 / `1` 开（解锁全站机器人——攉龙与棋类、棋类 AI 提示、攉龙记牌器及攉龙 VIP 策略出牌提示） |
| `banned` | `INTEGER` `0` | 封禁状态：`0` 正常 / `1` 已封禁（封禁后立即清空会话强踢 WS、禁止登录与调用鉴权接口、排行榜自动过滤） |
| `deal_weight` | `INTEGER` `1` | 攉龙主牌权重 `>=1`（`FAIR_DEAL_PUBLIC=1` 时强制为 `1`） |
| `extra_json` | `TEXT` `'{}'` | 扩展预留字段（合法 JSON 对象） |

---

## 2. `sessions`（会话表）

索引：`idx_sessions_username(username)`、`idx_sessions_last_seen(last_seen_at)`。默认有效期 7 天（`SESSION_TTL_MS` 可调），WS 心跳自动续期；SQLite 连接启用 `temp_store = MEMORY` 与 `cache_size = -16000` 加速千人并发查询。

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `token` | `TEXT` 主键 | 48 位随机十六进制登录凭证 |
| `username` | `TEXT` | 所属用户名（用于改密/重置会话强踢） |
| `created_at` | `INTEGER` | 创建时间（Unix 毫秒） |
| `last_seen_at` | `INTEGER` | 最近活跃时间（Unix 毫秒，用于过期清理） |

---

## 3. `match_records` & `match_players`（战绩表）

索引：`idx_match_records_ended(ended_at DESC)`、`idx_match_records_game_ended(game, ended_at DESC)`、`idx_match_players_user(username, match_id DESC)`。

| 表 / 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `match_records.id` | `INTEGER` 自增 | 战绩 ID |
| `match_records.game` | `TEXT` | 游戏：`huolong` / `go` / `xiangqi` / `gomoku` |
| `match_records.room_id` | `INTEGER` | 房号（公开房或 6 位私人房） |
| `match_records.winner` | `TEXT` | 胜方（攉龙 `banker`/`idle`，棋类为用户名或 `draw`） |
| `match_records.players_json` | `TEXT` `'[]'` | 参战玩家列表 JSON |
| `match_records.score_changes_json` | `TEXT` `'{}'` | 各真人积分增减 JSON（如 `{"a":10,"b":-10}`） |
| `match_records.moves_json` | `TEXT` `''` | 棋类紧凑棋谱 JSON（`{ v, boardSize, komi, reason, moves }`，供 `/replay.html` 逐手复盘） |
| `match_records.ended_at` | `TEXT` | 完局时间（ISO UTC） |
| `match_players.(match_id, username)` | 联合主键 | 关联玩家与战绩，加速 `GET /api/records` |

---

## 4. `feedbacks`（玩家反馈表）

索引：`idx_feedbacks_created(created_at DESC)`。

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `id` | `INTEGER` 自增 | 反馈 ID |
| `username` | `TEXT` | 提交用户 |
| `email` | `TEXT` `''` | 用户邮箱 |
| `message` | `TEXT` | 反馈正文（≤2000 字） |
| `images_json` | `TEXT` `'[]'` | 截图路径数组（存于 `data/feedback_uploads/`） |
| `ua` | `TEXT` `''` | 客户端 User-Agent |
| `created_at` | `TEXT` | 提交时间（ISO UTC） |

---

## 5. `daily_checkins`（每日签到表）

索引：`idx_daily_checkins_user(username, checkin_date DESC)`。联合主键 `(username, checkin_date)` 配合 `BEGIN IMMEDIATE` 事务保证并发点击不重复领奖。

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `username` | `TEXT` 联合主键 | 签到用户名 |
| `checkin_date` | `TEXT` 联合主键 | 自然日（`YYYY-MM-DD`，东八区） |
| `streak` | `INTEGER` `1` | 连续签到天数（7 日循环阶梯奖励 `+5/+8/+10/+12/+15/+20/+30`） |
| `bonus` | `INTEGER` `5` | 当日发放的签到积分 |
| `created_at` | `TEXT` | 签到时间（ISO UTC） |

---

## 6. `site_settings`（全站动态配置表）

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `key` | `TEXT` 主键 | 配置键名（如 `announcement` 存储全站公告 JSON） |
| `value` | `TEXT` `''` | 配置值字符串 / JSON |
| `updated_at` | `TEXT` `''` | 最近更新时间（ISO UTC） |
| `updated_by` | `TEXT` `''` | 操作管理员用户名 |

---

## 7. `friends`（好友关系与申请表）

索引：`idx_friends_friend(friend_id, status)`、`idx_friends_user_created(user_id, created_at)`。联合主键 `(user_id, friend_id)` 配合 `BEGIN IMMEDIATE` 事务保障并发互加、防重复与每日 20 次申请限额（东八区日期前缀）。

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `user_id` | `TEXT` 联合主键 | 发起方/关系拥有者用户名 |
| `friend_id` | `TEXT` 联合主键 | 目标方用户名（互为好友时双向均存 `accepted`） |
| `status` | `TEXT` `'pending'` | `pending`（待确认）/ `accepted`（已成好友） |
| `created_at` | `TEXT` | 创建时间（以东八区 `YYYY-MM-DD` 为前缀便于按日限流） |
| `updated_at` | `TEXT` | 最近更新时间（ISO UTC） |

---

## 8. `achievements`（成就解锁表）

索引：`idx_achievements_user(user_id, unlocked_at DESC)`。联合主键 `(user_id, achievement_key)` 配合 `BEGIN IMMEDIATE` + `INSERT OR IGNORE` 事务保障并发触发仅首次解锁并原子发放对应积分奖励。

| 字段 | 类型 / 默认 | 作用与取值 |
| --- | --- | --- |
| `user_id` | `TEXT` 联合主键 | 用户名 |
| `achievement_key` | `TEXT` 联合主键 | 成就键名（共 18 枚，覆盖里程碑 / 攉龙 / 棋类 / 社交四大类） |
| `unlocked_at` | `TEXT` | 解锁时间（ISO UTC） |

---

## 常用维护命令

```powershell
npm run admin -- list                          # 查看所有用户（含角色/VIP/封禁状态）
npm run admin -- set-role <用户名> superadmin|admin|user  # 设置角色层级
npm run admin -- set-vip <用户名> on|off        # 开关 VIP（全站机器人、棋类 AI 提示、攉龙记牌器与 VIP 出牌提示策略）
npm run admin -- set-score <用户名> <分数>      # 修改积分
npm run admin -- ban <用户名>                   # 封禁账号并清理在线会话
npm run admin -- unban <用户名>                 # 解除账号封禁
npm run backup                                 # WAL 安全热备份
```
