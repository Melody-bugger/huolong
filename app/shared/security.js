/**
 * 公网上线级网络安全与反外挂核心模块（零第三方依赖）
 * 提供：图片二进制魔数校验、WS Origin 防跨站劫持、单 IP 连接限制、滑动窗口限流、外挂行为风险计分与自动强踢
 */

const VIOLATION_WEIGHTS = {
  huolong_dup_cards: 30,
  huolong_card_not_in_hand: 25,
  huolong_out_of_turn: 15,
  huolong_invalid_bury: 20,
  board_out_of_turn: 15,
  board_illegal_move: 10,
  ws_rate_limit: 10,
  ws_oversize_frame: 40,
  room_pwd_bruteforce: 15,
  invalid_upload_magic: 25,
  ws_origin_blocked: 20,
  ai_hint_spam: 10
};

/**
 * 校验上传图片的二进制魔数头，防止伪造扩展名上传非图片内容
 */
function verifyImageMagicBytes(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
  const e = String(ext || '').trim().toLowerCase();
  if (e === 'png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 &&
      buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A;
  }
  if (e === 'jpg' || e === 'jpeg') {
    return buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
  }
  if (e === 'webp') {
    return buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

/**
 * 校验 WebSocket 握手 Origin，防范跨站 WebSocket 劫持 (CSWSH)
 */
function isAllowedWsOrigin(req) {
  const rawOrigin = req && req.headers ? req.headers.origin : '';
  if (!rawOrigin) return true; // 非浏览器或未带 Origin 的本地客户端放行

  let parsed;
  try {
    parsed = new URL(String(rawOrigin));
  } catch (_) {
    return false;
  }

  const allowEnv = String(process.env.ALLOWED_ORIGINS || '').trim();
  if (allowEnv) {
    const allowList = allowEnv.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (allowList.includes(parsed.origin.toLowerCase())) return true;
  }

  const reqHost = String((req.headers && req.headers.host) || '').trim().toLowerCase();
  if (!reqHost) return false;
  return parsed.host.toLowerCase() === reqHost;
}

function getClientIp(req) {
  if (!req) return 'unknown';
  const trustProxy = process.env.TRUST_PROXY === '1' || process.env.NODE_ENV === 'production';
  if (trustProxy && req.headers && req.headers['x-forwarded-for']) {
    const first = String(req.headers['x-forwarded-for']).split(',')[0].trim();
    if (first) return first;
  }
  return String((req.socket && req.socket.remoteAddress) || 'unknown');
}

/**
 * 单 IP 并发 WebSocket 连接限制器，防单机恶意占满连接池
 */
function createIpConnLimiter(maxPerIp = 30) {
  const limit = Math.max(1, Number(maxPerIp) || 30);
  const counts = new Map();

  return {
    getClientIp,
    tryAcquire(ip) {
      const key = String(ip || 'unknown');
      const cur = counts.get(key) || 0;
      if (cur >= limit) {
        return { ok: false, count: cur, limit };
      }
      const next = cur + 1;
      counts.set(key, next);
      return { ok: true, count: next, limit };
    },
    release(ip) {
      const key = String(ip || 'unknown');
      const cur = counts.get(key) || 0;
      if (cur <= 1) counts.delete(key);
      else counts.set(key, cur - 1);
    },
    getStats() {
      let total = 0;
      counts.forEach(v => { total += v; });
      return { activeIps: counts.size, totalConnections: total, limit };
    }
  };
}

/**
 * 通用滑动窗口频控器
 */
function createSlidingWindowLimiter({ windowMs = 60 * 1000, maxHits = 10 } = {}) {
  const win = Math.max(1000, Number(windowMs) || 60000);
  const max = Math.max(1, Number(maxHits) || 10);
  const hitsMap = new Map();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, arr] of hitsMap.entries()) {
      const valid = arr.filter(ts => now - ts < win);
      if (valid.length === 0) hitsMap.delete(key);
      else hitsMap.set(key, valid);
    }
  }, Math.min(win, 60000));
  timer.unref?.();

  return {
    check(key) {
      const k = String(key || '');
      const now = Date.now();
      const valid = (hitsMap.get(k) || []).filter(ts => now - ts < win);
      if (valid.length >= max) {
        hitsMap.set(k, valid);
        const oldest = valid[0] || now;
        return { ok: false, remaining: 0, retryAfterMs: Math.max(100, win - (now - oldest)) };
      }
      valid.push(now);
      hitsMap.set(k, valid);
      return { ok: true, remaining: Math.max(0, max - valid.length), retryAfterMs: 0 };
    }
  };
}

/**
 * 外挂与异常作弊行为风控引擎（滑动窗口累计风险分 + 环形日志 + 达阈值自动强踢）
 */
function createAntiCheatGuard({
  windowMs = 10 * 60 * 1000,
  kickThreshold = Number(process.env.ANTICHEAT_KICK_SCORE) || 100,
  autoKick = process.env.ANTICHEAT_AUTO_KICK !== '0',
  onAutoKick = null
} = {}) {
  const win = Math.max(60 * 1000, Number(windowMs) || 600000);
  const threshold = Math.max(20, Number(kickThreshold) || 100);
  const userBuckets = new Map(); // username -> [{ ts, weight, type }]
  const lastKickAt = new Map();
  const recentBuffer = [];
  let seqId = 1;
  let totalEvents = 0;
  let kickedCount = 0;

  function pruneUserEvents(uname, now) {
    const arr = (userBuckets.get(uname) || []).filter(e => now - e.ts < win);
    if (arr.length === 0) userBuckets.delete(uname);
    else userBuckets.set(uname, arr);
    return arr;
  }

  function recordViolation({ username = '', ip = '', game = 'site', type = 'unknown', detail = '', weight = null } = {}) {
    const now = Date.now();
    const uname = String(username || '').trim();
    const w = Number.isFinite(Number(weight)) && Number(weight) > 0
      ? Math.trunc(Number(weight))
      : (VIOLATION_WEIGHTS[type] || 10);

    totalEvents++;
    let totalScore = w;
    if (uname) {
      const list = pruneUserEvents(uname, now);
      list.push({ ts: now, weight: w, type: String(type || 'unknown') });
      userBuckets.set(uname, list);
      totalScore = list.reduce((sum, item) => sum + item.weight, 0);
    }

    const evt = {
      id: seqId++,
      ts: new Date(now).toISOString(),
      tsMs: now,
      username: uname || '-',
      ip: String(ip || ''),
      game: String(game || 'site'),
      type: String(type || 'unknown'),
      weight: w,
      detail: String(detail || '').slice(0, 160),
      totalScore
    };

    recentBuffer.push(evt);
    if (recentBuffer.length > 200) recentBuffer.shift();

    if (autoKick && uname && totalScore >= threshold && typeof onAutoKick === 'function') {
      const prevKick = lastKickAt.get(uname) || 0;
      if (now - prevKick >= 60 * 1000) {
        lastKickAt.set(uname, now);
        kickedCount++;
        try {
          onAutoKick(uname, `检测到异常高频或作弊行为（风险分 ${totalScore}）`);
        } catch (_) {}
      }
    }

    return evt;
  }

  function getSecuritySnapshot() {
    const now = Date.now();
    const highRiskUsers = [];
    for (const uname of Array.from(userBuckets.keys())) {
      const arr = pruneUserEvents(uname, now);
      const score = arr.reduce((sum, item) => sum + item.weight, 0);
      if (score >= 20) {
        const last = arr[arr.length - 1];
        highRiskUsers.push({
          username: uname,
          score,
          hits: arr.length,
          lastType: last ? last.type : '',
          lastAt: last ? new Date(last.ts).toISOString() : ''
        });
      }
    }
    highRiskUsers.sort((a, b) => b.score - a.score);

    const recentAlerts10m = recentBuffer.filter(e => now - e.tsMs < win).length;
    const recentEvents = recentBuffer.slice(-50).reverse().map(({ tsMs: _ignored, ...rest }) => rest);

    return {
      windowMinutes: Math.round(win / 60000),
      kickThreshold: threshold,
      autoKick: !!autoKick,
      totalEvents,
      recentAlerts10m,
      kickedCount,
      highRiskUsers: highRiskUsers.slice(0, 20),
      recentEvents
    };
  }

  return {
    VIOLATION_WEIGHTS,
    recordViolation,
    getSecuritySnapshot
  };
}

module.exports = {
  VIOLATION_WEIGHTS,
  verifyImageMagicBytes,
  isAllowedWsOrigin,
  getClientIp,
  createIpConnLimiter,
  createSlidingWindowLimiter,
  createAntiCheatGuard
};
