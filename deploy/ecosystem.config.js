/**
 * PM2 生产环境进程守护配置
 * 启动示例：pm2 start deploy/ecosystem.config.js --env production
 */
module.exports = {
  apps: [
    {
      name: 'huolong-game',
      script: 'app/server.js',
      instances: 1, // 房间状态在单进程内存中，务必保持单实例
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '1G',
      kill_timeout: 5000,
      out_file: 'logs/pm2-out.log',
      error_file: 'logs/pm2-error.log',
      merge_logs: true,
      time: true,
      env: {
        NODE_ENV: 'development',
        PORT: 3000,
        ENABLED_GAMES: 'huolong,gomoku,xiangqi,go'
      },
      env_production: {
        NODE_ENV: 'production',
        PORT: 3000,
        TRUST_PROXY: '1',
        COOKIE_SECURE: '1',
        // 已启用游戏全员可进入联机对战；全站机器人（攉龙+棋类）、棋类 AI 提示与攉龙记牌器仅对 VIP 用户开放
        ENABLED_GAMES: 'huolong,gomoku,xiangqi,go',
        // 登录会话有效期（7天）与 WS 单帧上限（64KB 防 OOM）
        SESSION_TTL_MS: '604800000',
        WS_MAX_PAYLOAD: '65536',
        // 千人在线优化：动态公开房上限（攉龙 500 桌、棋类 100 桌）、大厅广播节流与日志级别
        HUOLONG_MAX_PUBLIC_ROOMS: '500',
        BOARD_MAX_ROOMS: '100',
        LOBBY_BROADCAST_INTERVAL_MS: '500',
        LOG_LEVEL: 'warn',
        // 动静分离：填你的 OSS/COS CDN 域名（留空则走源站）
        CDN_BASE_URL: '',
        // 公开联机开启 100% 公平随机发牌
        FAIR_DEAL_PUBLIC: '1',
        // 攉龙断线 15 秒自动托管 + 公开桌 30 秒出牌超时自动托管
        HUOLONG_AUTO_TRUSTEE: '1',
        HUOLONG_TURN_TIMEOUT_SEC: '30',
        // 棋类真人公开局单步超时判负秒数（0 关闭；人机局不限时）
        GOMOKU_TURN_TIMEOUT_SEC: '45',
        XIANGQI_TURN_TIMEOUT_SEC: '90',
        GO_TURN_TIMEOUT_SEC: '90',
        // 公网默认关闭裸邮箱直接重置密码（1=关闭，0=开启）
        DISABLE_DIRECT_EMAIL_RESET: '1',
        // 线上轻量/无 GPU 服务器关闭本地重型 AI 引擎（自动使用内置轻量 JS AI）
        KATAGO_ENABLED: '0',
        PIKAFISH_ENABLED: '0',
        RAPFI_ENABLED: '0'
      }
    }
  ]
};
