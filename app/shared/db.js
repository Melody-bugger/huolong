/**
 * SQLite 持久化存储层（基于 Node.js 内置 node:sqlite，零原生编译依赖）
 * 支持：用户账户、原子积分变更、持久化会话（重启不掉线）、对局战绩与排行榜
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (_) {
  DatabaseSync = null;
}

const ROOT_DIR = path.join(__dirname, '..', '..');
const DEFAULT_DB_FILE = path.join(ROOT_DIR, 'data', 'huolong.db');

function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function createSqliteStore({ dbFile = process.env.DB_FILE || DEFAULT_DB_FILE } = {}) {
  if (!DatabaseSync) {
    throw new Error('当前 Node.js 版本不支持内置 node:sqlite，请升级至 Node.js >= 22.5');
  }

  const dir = path.dirname(dbFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbFile);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;

    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      score INTEGER NOT NULL DEFAULT 0,
      theme TEXT NOT NULL DEFAULT 'dark',
      card_style TEXT NOT NULL DEFAULT 'classic',
      deal_weight INTEGER NOT NULL DEFAULT 1,
      vip INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'user',
      banned INTEGER NOT NULL DEFAULT 0,
      avatar TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));
    CREATE INDEX IF NOT EXISTS idx_users_score ON users(score DESC);

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username);
    CREATE INDEX IF NOT EXISTS idx_sessions_last_seen ON sessions(last_seen_at);

    CREATE TABLE IF NOT EXISTS match_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game TEXT NOT NULL,
      room_id INTEGER,
      winner TEXT,
      players_json TEXT NOT NULL DEFAULT '[]',
      score_changes_json TEXT NOT NULL DEFAULT '{}',
      moves_json TEXT NOT NULL DEFAULT '',
      ended_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_match_records_ended ON match_records(ended_at DESC);
    CREATE INDEX IF NOT EXISTS idx_match_records_game_ended ON match_records(game, ended_at DESC);

    CREATE TABLE IF NOT EXISTS match_players (
      match_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      PRIMARY KEY (match_id, username)
    );
    CREATE INDEX IF NOT EXISTS idx_match_players_user ON match_players(username, match_id DESC);

    CREATE TABLE IF NOT EXISTS feedbacks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      images_json TEXT NOT NULL DEFAULT '[]',
      ua TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_feedbacks_created ON feedbacks(created_at DESC);

    CREATE TABLE IF NOT EXISTS daily_checkins (
      username TEXT NOT NULL,
      checkin_date TEXT NOT NULL,
      streak INTEGER NOT NULL DEFAULT 1,
      bonus INTEGER NOT NULL DEFAULT 5,
      created_at TEXT NOT NULL,
      PRIMARY KEY (username, checkin_date)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_checkins_user ON daily_checkins(username, checkin_date DESC);

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      updated_by TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS friends (
      user_id TEXT NOT NULL,
      friend_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, friend_id)
    );
    CREATE INDEX IF NOT EXISTS idx_friends_friend ON friends(friend_id, status);
    CREATE INDEX IF NOT EXISTS idx_friends_user_created ON friends(user_id, created_at);

    CREATE TABLE IF NOT EXISTS achievements (
      user_id TEXT NOT NULL,
      achievement_key TEXT NOT NULL,
      unlocked_at TEXT NOT NULL,
      PRIMARY KEY (user_id, achievement_key)
    );
    CREATE INDEX IF NOT EXISTS idx_achievements_user ON achievements(user_id, unlocked_at DESC);
  `);

  // 会话令牌统一按 SHA-256（64 hex）哈希存储：建表后一次性作废历史 48-hex 明文旧会话
  try {
    db.exec('DELETE FROM sessions WHERE length(token) != 64');
  } catch (_) {}

  // 自动迁移并清理已废弃列（allowed_games / bot_access / card_counter 直接移除；ai_help 合并入 vip 后移除）
  try {
    const userCols = db.prepare('PRAGMA table_info(users)').all();
    if (userCols.some(c => c.name === 'allowed_games')) {
      db.exec('ALTER TABLE users DROP COLUMN allowed_games');
    }
    if (userCols.some(c => c.name === 'ai_help')) {
      db.exec('UPDATE users SET vip = 1 WHERE ai_help = 1');
      db.exec('ALTER TABLE users DROP COLUMN ai_help');
    }
    if (userCols.some(c => c.name === 'bot_access')) {
      db.exec('ALTER TABLE users DROP COLUMN bot_access');
    }
    if (userCols.some(c => c.name === 'card_counter')) {
      db.exec('ALTER TABLE users DROP COLUMN card_counter');
    }
    if (!userCols.some(c => c.name === 'role')) {
      db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
    }
    if (!userCols.some(c => c.name === 'banned')) {
      db.exec('ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0');
    }
    if (!userCols.some(c => c.name === 'avatar')) {
      db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
    }
    const matchCols = db.prepare('PRAGMA table_info(match_records)').all();
    if (!matchCols.some(c => c.name === 'moves_json')) {
      db.exec("ALTER TABLE match_records ADD COLUMN moves_json TEXT NOT NULL DEFAULT ''");
    }
  } catch (e) {
    console.warn('[DB] 迁移用户表列跳过:', e.message);
  }

  const KNOWN_FIELDS = new Set([
    'username', 'email', 'passwordHash', 'createdAt', 'score', 'theme',
    'cardStyle', 'dealWeight', 'vip', 'role', 'banned', 'avatar'
  ]);

  function normalizeDbRole(r) {
    const v = String(r || '').trim().toLowerCase();
    if (v === 'superadmin') return 'superadmin';
    if (v === 'admin') return 'admin';
    return 'user';
  }

  function rowToUser(row) {
    if (!row) return null;
    let extra = {};
    try { extra = JSON.parse(row.extra_json || '{}') || {}; } catch (_) {}
    delete extra.allowedGames;
    delete extra.aiHelp;
    delete extra.botAccess;
    delete extra.cardCounter;
    return {
      ...extra,
      username: row.username,
      email: row.email || '',
      passwordHash: row.password_hash || '',
      createdAt: row.created_at || '',
      score: Number(row.score) || 0,
      theme: row.theme || 'dark',
      cardStyle: row.card_style || 'classic',
      dealWeight: Number(row.deal_weight) || 1,
      vip: row.vip === 1,
      role: normalizeDbRole(row.role),
      banned: row.banned === 1,
      avatar: row.avatar || ''
    };
  }

  function userToParams(u) {
    const extra = {};
    for (const [k, v] of Object.entries(u || {})) {
      if (!KNOWN_FIELDS.has(k) && k !== 'allowedGames' && k !== 'aiHelp' && k !== 'botAccess' && k !== 'cardCounter' && v !== undefined) {
        extra[k] = v;
      }
    }
    return {
      username: String(u.username || '').trim(),
      email: String(u.email || ''),
      password_hash: String(u.passwordHash || ''),
      created_at: String(u.createdAt || new Date().toISOString()),
      score: Number.isFinite(Number(u.score)) ? Math.trunc(Number(u.score)) : 0,
      theme: String(u.theme || 'dark'),
      card_style: String(u.cardStyle || 'classic'),
      deal_weight: Number.isFinite(Number(u.dealWeight)) ? Math.max(1, Math.floor(Number(u.dealWeight))) : 1,
      vip: (u.vip === true || u.aiHelp === true) ? 1 : 0,
      role: normalizeDbRole(u.role),
      banned: u.banned === true ? 1 : 0,
      avatar: String(u.avatar || ''),
      extra_json: JSON.stringify(extra)
    };
  }

  const stmtSelectAllUsers = db.prepare('SELECT * FROM users ORDER BY rowid ASC');
  const stmtSearchUsersAll = db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ?');
  const stmtSearchUsersLike = db.prepare(
    "SELECT * FROM users WHERE LOWER(username) LIKE ? ESCAPE '\\' OR LOWER(email) LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT ?"
  );
  const stmtSelectUser = db.prepare('SELECT * FROM users WHERE username = ?');
  const stmtSelectUserByEmail = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1');
  const stmtUpsertUser = db.prepare(`
    INSERT INTO users (
      username, email, password_hash, created_at, score, theme, card_style,
      deal_weight, vip, role, banned, avatar, extra_json
    ) VALUES (
      @username, @email, @password_hash, @created_at, @score, @theme, @card_style,
      @deal_weight, @vip, @role, @banned, @avatar, @extra_json
    )
    ON CONFLICT(username) DO UPDATE SET
      email = excluded.email,
      password_hash = excluded.password_hash,
      created_at = excluded.created_at,
      score = excluded.score,
      theme = excluded.theme,
      card_style = excluded.card_style,
      deal_weight = excluded.deal_weight,
      vip = excluded.vip,
      role = excluded.role,
      banned = excluded.banned,
      avatar = excluded.avatar,
      extra_json = excluded.extra_json
  `);

  const PATCH_FIELD_MAP = {
    email: { col: 'email', cast: v => String(v || '') },
    passwordHash: { col: 'password_hash', cast: v => String(v || '') },
    score: { col: 'score', cast: v => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0) },
    theme: { col: 'theme', cast: v => String(v || 'dark') },
    cardStyle: { col: 'card_style', cast: v => String(v || 'classic') },
    dealWeight: { col: 'deal_weight', cast: v => (Number.isFinite(Number(v)) ? Math.max(1, Math.floor(Number(v))) : 1) },
    vip: { col: 'vip', cast: v => (v === true ? 1 : 0) },
    role: { col: 'role', cast: v => normalizeDbRole(v) },
    banned: { col: 'banned', cast: v => (v === true ? 1 : 0) },
    avatar: { col: 'avatar', cast: v => String(v || '') }
  };
  const stmtAdjustScore = db.prepare('UPDATE users SET score = score + ? WHERE username = ?');
  const stmtCountUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users');
  const stmtCountBannedUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE banned = 1');
  const stmtCountUsersCreatedLike = db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE created_at LIKE ?');
  const stmtCountMatchesEndedLike = db.prepare('SELECT COUNT(*) AS cnt FROM match_records WHERE ended_at LIKE ?');
  const stmtLeaderboard = db.prepare('SELECT username, score, vip, avatar FROM users WHERE banned = 0 ORDER BY score DESC, rowid ASC LIMIT ?');
  const stmtSelectActiveUsers = db.prepare('SELECT username, score, vip, avatar FROM users WHERE banned = 0');
  const stmtSelectMatchesSince = db.prepare('SELECT players_json, score_changes_json FROM match_records WHERE ended_at >= ?');

  const stmtSelectCheckin = db.prepare('SELECT streak, bonus, created_at FROM daily_checkins WHERE username = ? AND checkin_date = ?');
  const stmtInsertCheckin = db.prepare(`
    INSERT INTO daily_checkins (username, checkin_date, streak, bonus, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const stmtSelectUserScore = db.prepare('SELECT score FROM users WHERE username = ?');

  const stmtGetSetting = db.prepare('SELECT key, value, updated_at, updated_by FROM site_settings WHERE key = ?');
  const stmtSetSetting = db.prepare(`
    INSERT INTO site_settings (key, value, updated_at, updated_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `);

  const stmtSaveSession = db.prepare(`
    INSERT INTO sessions (token, username, created_at, last_seen_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET username = excluded.username, last_seen_at = excluded.last_seen_at
  `);
  const stmtGetSession = db.prepare('SELECT token, username, created_at, last_seen_at FROM sessions WHERE token = ?');
  const stmtTouchSession = db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token = ?');
  const stmtDeleteSession = db.prepare('DELETE FROM sessions WHERE token = ?');
  const stmtDeleteUserSessions = db.prepare('DELETE FROM sessions WHERE username = ?');
  const stmtClearSessions = db.prepare('DELETE FROM sessions');
  const stmtPruneSessions = db.prepare('DELETE FROM sessions WHERE last_seen_at < ?');

  const stmtAddRecord = db.prepare(`
    INSERT INTO match_records (game, room_id, winner, players_json, score_changes_json, moves_json, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const stmtAddMatchPlayer = db.prepare(`
    INSERT OR IGNORE INTO match_players (match_id, username) VALUES (?, ?)
  `);
  const stmtRecordById = db.prepare('SELECT * FROM match_records WHERE id = ?');
  const stmtRecentRecords = db.prepare('SELECT * FROM match_records ORDER BY id DESC LIMIT ?');
  const stmtRecentRecordsByGame = db.prepare('SELECT * FROM match_records WHERE game = ? ORDER BY id DESC LIMIT ?');
  const stmtRecentRecordsByUser = db.prepare(`
    SELECT m.* FROM match_records m
    INNER JOIN match_players mp ON mp.match_id = m.id
    WHERE mp.username = ?
    ORDER BY m.id DESC
    LIMIT ?
  `);
  const stmtRecentRecordsByUserAndGame = db.prepare(`
    SELECT m.* FROM match_records m
    INNER JOIN match_players mp ON mp.match_id = m.id
    WHERE mp.username = ? AND m.game = ?
    ORDER BY m.id DESC
    LIMIT ?
  `);
  const stmtAddFeedback = db.prepare(`
    INSERT INTO feedbacks (username, email, message, images_json, ua, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const stmtRecentFeedbacks = db.prepare('SELECT * FROM feedbacks ORDER BY id DESC LIMIT ?');

  const stmtFriendGet = db.prepare('SELECT user_id, friend_id, status, created_at, updated_at FROM friends WHERE user_id = ? AND friend_id = ?');
  const stmtFriendInsert = db.prepare(`
    INSERT INTO friends (user_id, friend_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, friend_id) DO UPDATE SET
      status = excluded.status,
      updated_at = excluded.updated_at
  `);
  const stmtFriendDelete = db.prepare('DELETE FROM friends WHERE user_id = ? AND friend_id = ?');
  const stmtFriendCountDaily = db.prepare('SELECT COUNT(*) AS cnt FROM friends WHERE user_id = ? AND created_at LIKE ?');
  const stmtFriendsAccepted = db.prepare(`
    SELECT f.friend_id AS username, f.updated_at, u.score, u.vip, u.banned, u.avatar,
           (SELECT MAX(s.last_seen_at) FROM sessions s WHERE s.username = f.friend_id) AS last_seen_at
    FROM friends f
    INNER JOIN users u ON u.username = f.friend_id
    WHERE f.user_id = ? AND f.status = 'accepted' AND u.banned = 0
    ORDER BY u.score DESC, f.friend_id ASC
  `);
  const stmtFriendsIncoming = db.prepare(`
    SELECT f.user_id AS username, f.created_at, u.score, u.vip
    FROM friends f
    INNER JOIN users u ON u.username = f.user_id
    WHERE f.friend_id = ? AND f.status = 'pending' AND u.banned = 0
    ORDER BY f.created_at DESC
  `);
  const stmtFriendsOutgoing = db.prepare(`
    SELECT f.friend_id AS username, f.created_at, u.score, u.vip
    FROM friends f
    INNER JOIN users u ON u.username = f.friend_id
    WHERE f.user_id = ? AND f.status = 'pending' AND u.banned = 0
    ORDER BY f.created_at DESC
  `);
  const stmtSearchFriendCandidates = db.prepare(`
    SELECT username, score, vip FROM users
    WHERE banned = 0 AND username != ? AND LOWER(username) LIKE ? ESCAPE '\\'
    ORDER BY score DESC, username ASC
    LIMIT ?
  `);
  const stmtUserMatchesSummary = db.prepare(`
    SELECT m.game, m.winner, m.score_changes_json
    FROM match_records m
    INNER JOIN match_players mp ON mp.match_id = m.id
    WHERE mp.username = ?
  `);
  const stmtAchInsert = db.prepare('INSERT OR IGNORE INTO achievements (user_id, achievement_key, unlocked_at) VALUES (?, ?, ?)');
  const stmtAchByUser = db.prepare('SELECT achievement_key, unlocked_at FROM achievements WHERE user_id = ? ORDER BY unlocked_at DESC');

  // 若存量 match_records 尚未写入 match_players，启动时自动回填一次
  try {
    const recCnt = db.prepare('SELECT COUNT(*) AS c FROM match_records').get().c;
    const mpCnt = db.prepare('SELECT COUNT(*) AS c FROM match_players').get().c;
    if (recCnt > 0 && mpCnt === 0) {
      const allRecs = db.prepare('SELECT id, players_json FROM match_records').all();
      db.exec('BEGIN');
      try {
        for (const r of allRecs) {
          let players = [];
          try { players = JSON.parse(r.players_json || '[]'); } catch (_) {}
          for (const p of players) {
            const name = typeof p === 'string' ? p : (p && !p.isBot ? p.name : '');
            if (name) stmtAddMatchPlayer.run(r.id, String(name).trim());
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  } catch (e) {
    console.warn('[DB] 回填 match_players 跳过:', e.message);
  }

  return {
    dbFile,
    getAllUsers() {
      return stmtSelectAllUsers.all().map(rowToUser);
    },
    searchUsers(keyword = '', limit = 100) {
      const lim = Math.max(1, Math.min(200, Number(limit) || 100));
      const q = String(keyword || '').trim().toLowerCase();
      if (!q) {
        return stmtSearchUsersAll.all(lim).map(rowToUser);
      }
      const escaped = q.replace(/[\\%_]/g, ch => `\\${ch}`);
      const pat = `%${escaped}%`;
      return stmtSearchUsersLike.all(pat, pat, lim).map(rowToUser);
    },
    getUserByName(username) {
      const uname = String(username || '').trim();
      if (!uname) return null;
      return rowToUser(stmtSelectUser.get(uname));
    },
    getUserByEmail(email) {
      const mail = String(email || '').trim().toLowerCase();
      if (!mail) return null;
      return rowToUser(stmtSelectUserByEmail.get(mail));
    },
    upsertUser(user) {
      if (!user || !user.username) return false;
      stmtUpsertUser.run(userToParams(user));
      return true;
    },
    updateUserFields(username, patch) {
      const uname = String(username || '').trim();
      if (!uname || !patch || typeof patch !== 'object') return false;
      const sets = [];
      const vals = [];
      for (const [k, v] of Object.entries(patch)) {
        const spec = PATCH_FIELD_MAP[k];
        if (!spec || v === undefined) continue;
        sets.push(`${spec.col} = ?`);
        vals.push(spec.cast(v));
      }
      if (!sets.length) return true;
      vals.push(uname);
      const info = db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE username = ?`).run(...vals);
      return info.changes > 0;
    },
    saveAllUsers(list) {
      const arr = Array.isArray(list) ? list : [];
      db.exec('BEGIN');
      try {
        for (const u of arr) {
          if (u && u.username) stmtUpsertUser.run(userToParams(u));
        }
        db.exec('COMMIT');
        return true;
      } catch (e) {
        db.exec('ROLLBACK');
        console.error('[DB] 批量保存用户失败:', e.message);
        return false;
      }
    },
    adjustScoreAtomic(username, delta) {
      const uname = String(username || '').trim();
      const d = Math.trunc(Number(delta) || 0);
      if (!uname || !d) return;
      stmtAdjustScore.run(d, uname);
    },
    getLeaderboard(limit = 50) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 50));
      return stmtLeaderboard.all(lim).map(r => ({
        username: r.username,
        score: Number(r.score) || 0,
        vip: r.vip === 1,
        avatar: r.avatar || ''
      }));
    },
    getWeeklyLeaderboard(limit = 50, days = 7) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 50));
      const d = Math.max(1, Math.min(90, Number(days) || 7));
      const cutoffIso = new Date(Date.now() - d * 86400 * 1000).toISOString();
      const rows = stmtSelectMatchesSince.all(cutoffIso);

      const activeUsers = new Map();
      for (const u of stmtSelectActiveUsers.all()) {
        activeUsers.set(u.username, {
          username: u.username,
          score: Number(u.score) || 0,
          vip: u.vip === 1,
          avatar: u.avatar || ''
        });
      }

      const agg = new Map();
      for (const r of rows) {
        let players = [];
        let scoreChanges = {};
        try { players = JSON.parse(r.players_json || '[]'); } catch (_) {}
        try { scoreChanges = JSON.parse(r.score_changes_json || '{}'); } catch (_) {}

        const humanSet = new Set();
        for (const p of (Array.isArray(players) ? players : [])) {
          const name = typeof p === 'string' ? p : (p && !p.isBot ? p.name : '');
          const clean = String(name || '').trim();
          if (clean && activeUsers.has(clean)) humanSet.add(clean);
        }
        for (const [uname] of Object.entries(scoreChanges || {})) {
          const clean = String(uname || '').trim();
          if (clean && activeUsers.has(clean)) humanSet.add(clean);
        }

        for (const uname of humanSet) {
          let rec = agg.get(uname);
          if (!rec) {
            const u = activeUsers.get(uname);
            rec = { username: uname, score: u.score, vip: u.vip, avatar: u.avatar, weekScore: 0, matches: 0 };
            agg.set(uname, rec);
          }
          rec.matches += 1;
          const delta = Number(scoreChanges && scoreChanges[uname]);
          if (Number.isFinite(delta)) rec.weekScore += Math.trunc(delta);
        }
      }

      return Array.from(agg.values())
        .sort((a, b) => {
          if (b.weekScore !== a.weekScore) return b.weekScore - a.weekScore;
          if (b.matches !== a.matches) return b.matches - a.matches;
          return b.score - a.score;
        })
        .slice(0, lim);
    },
    getCheckinStatus(username, todayStr, yesterdayStr) {
      const uname = String(username || '').trim();
      if (!uname) return { checkedInToday: false, streak: 0, todayBonus: 0 };
      const todayRow = stmtSelectCheckin.get(uname, todayStr);
      if (todayRow) {
        return {
          checkedInToday: true,
          streak: Number(todayRow.streak) || 1,
          todayBonus: Number(todayRow.bonus) || 0
        };
      }
      const yRow = yesterdayStr ? stmtSelectCheckin.get(uname, yesterdayStr) : null;
      return {
        checkedInToday: false,
        streak: yRow ? (Number(yRow.streak) || 0) : 0,
        todayBonus: 0
      };
    },
    performDailyCheckin(username, todayStr, yesterdayStr, rewards = [5, 8, 10, 12, 15, 20, 30]) {
      const uname = String(username || '').trim();
      const rewardList = Array.isArray(rewards) && rewards.length > 0 ? rewards : [5, 8, 10, 12, 15, 20, 30];
      if (!uname || !todayStr) return { ok: false, message: '参数无效' };

      db.exec('BEGIN IMMEDIATE');
      try {
        const existed = stmtSelectCheckin.get(uname, todayStr);
        if (existed) {
          db.exec('ROLLBACK');
          return { ok: false, alreadyCheckedIn: true };
        }
        const userRow = stmtSelectUserScore.get(uname);
        if (!userRow) {
          db.exec('ROLLBACK');
          return { ok: false, notFound: true };
        }
        const yRow = yesterdayStr ? stmtSelectCheckin.get(uname, yesterdayStr) : null;
        const streak = yRow ? (Number(yRow.streak) || 0) + 1 : 1;
        const bonus = Math.trunc(Number(rewardList[(streak - 1) % rewardList.length]) || 5);
        const nowIso = new Date().toISOString();

        stmtInsertCheckin.run(uname, todayStr, streak, bonus, nowIso);
        stmtAdjustScore.run(bonus, uname);
        const afterRow = stmtSelectUserScore.get(uname);
        const score = afterRow ? Number(afterRow.score) || 0 : (Number(userRow.score) || 0) + bonus;

        db.exec('COMMIT');
        return { ok: true, streak, bonus, score };
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        if (e && /UNIQUE|PRIMARY KEY/i.test(String(e.message || ''))) {
          return { ok: false, alreadyCheckedIn: true };
        }
        throw e;
      }
    },
    getSetting(key) {
      const k = String(key || '').trim();
      if (!k) return null;
      const r = stmtGetSetting.get(k);
      if (!r) return null;
      return {
        key: r.key,
        value: r.value || '',
        updatedAt: r.updated_at || '',
        updatedBy: r.updated_by || ''
      };
    },
    setSetting(key, value, updatedBy = '') {
      const k = String(key || '').trim();
      if (!k) return null;
      const val = String(value ?? '');
      const updatedAt = new Date().toISOString();
      const by = String(updatedBy || '').trim();
      stmtSetSetting.run(k, val, updatedAt, by);
      return { key: k, value: val, updatedAt, updatedBy: by };
    },
    getAdminDbStats(todayPrefix) {
      const prefix = String(todayPrefix || new Date().toISOString().slice(0, 10)).trim();
      const likePat = `${prefix}%`;
      const totalUsers = Number(stmtCountUsers.get().cnt) || 0;
      const bannedUsers = Number(stmtCountBannedUsers.get().cnt) || 0;
      const todayNewUsers = Number(stmtCountUsersCreatedLike.get(likePat).cnt) || 0;
      const todayMatches = Number(stmtCountMatchesEndedLike.get(likePat).cnt) || 0;
      return { totalUsers, todayNewUsers, todayMatches, bannedUsers };
    },
    saveSession(token, username, createdAt, lastSeenAt) {
      stmtSaveSession.run(hashSessionToken(token), username, createdAt, lastSeenAt);
    },
    getSession(token) {
      const r = stmtGetSession.get(hashSessionToken(token));
      if (!r) return null;
      return { token: String(token), username: r.username, createdAt: r.created_at, lastSeenAt: r.last_seen_at };
    },
    touchSession(token, now) {
      stmtTouchSession.run(now, hashSessionToken(token));
    },
    deleteSession(token) {
      stmtDeleteSession.run(hashSessionToken(token));
    },
    deleteSessionsByUsername(username) {
      stmtDeleteUserSessions.run(String(username || '').trim());
    },
    clearAllSessions() {
      stmtClearSessions.run();
    },
    pruneSessions(cutoffMs) {
      stmtPruneSessions.run(cutoffMs);
    },
    addMatchRecord({ game, roomId = null, winner = '', players = [], scoreChanges = {}, moves = null, endedAt = new Date().toISOString() }) {
      const playerArr = Array.isArray(players) ? players : [];
      const movesStr = moves ? JSON.stringify(moves) : '';
      db.exec('BEGIN');
      try {
        const info = stmtAddRecord.run(
          String(game || ''),
          roomId != null ? Number(roomId) : null,
          String(winner || ''),
          JSON.stringify(playerArr),
          JSON.stringify(scoreChanges || {}),
          movesStr,
          endedAt
        );
        const matchId = Number(info.lastInsertRowid);
        for (const p of playerArr) {
          const name = typeof p === 'string' ? p : (p && !p.isBot ? p.name : '');
          if (name) stmtAddMatchPlayer.run(matchId, String(name).trim());
        }
        db.exec('COMMIT');
        return matchId;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    getMatchRecordById(id) {
      const mid = Math.trunc(Number(id));
      if (!Number.isFinite(mid) || mid <= 0) return null;
      const r = stmtRecordById.get(mid);
      if (!r) return null;
      let players = [];
      let scoreChanges = {};
      let replay = null;
      try { players = JSON.parse(r.players_json || '[]'); } catch (_) {}
      try { scoreChanges = JSON.parse(r.score_changes_json || '{}'); } catch (_) {}
      if (r.moves_json) {
        try {
          const parsed = JSON.parse(r.moves_json);
          if (parsed) {
            // 三棋格式：{moves: [...]}
            if (Array.isArray(parsed.moves) && parsed.moves.length > 0) {
              replay = parsed;
            }
            // 攉龙格式：{version: 1, tricks: [...]}
            else if (parsed.version === 1 && Array.isArray(parsed.tricks)) {
              replay = parsed;
            }
          }
        } catch (_) {}
      }
      return {
        id: r.id,
        game: r.game,
        roomId: r.room_id,
        winner: r.winner,
        players,
        scoreChanges,
        endedAt: r.ended_at,
        replay
      };
    },
    getRecentRecordsForUser(username, limit = 30, game = '') {
      const uname = String(username || '').trim();
      const lim = Math.max(1, Math.min(100, Number(limit) || 30));
      const g = String(game || '').trim().toLowerCase();
      const validGame = ['huolong', 'go', 'xiangqi', 'gomoku'].includes(g) ? g : '';
      let rows;
      if (uname) {
        rows = validGame
          ? stmtRecentRecordsByUserAndGame.all(uname, validGame, lim)
          : stmtRecentRecordsByUser.all(uname, lim);
      } else {
        rows = validGame
          ? stmtRecentRecordsByGame.all(validGame, lim)
          : stmtRecentRecords.all(lim);
      }
      return rows.map(r => {
        let players = [];
        let scoreChanges = {};
        let hasReplay = false;
        let moveCount = 0;
        try { players = JSON.parse(r.players_json || '[]'); } catch (_) {}
        try { scoreChanges = JSON.parse(r.score_changes_json || '{}'); } catch (_) {}
        if (r.moves_json) {
          try {
            const parsed = JSON.parse(r.moves_json);
            if (parsed && Array.isArray(parsed.moves) && parsed.moves.length > 0) {
              hasReplay = true;
              moveCount = parsed.moves.length;
            } else if (parsed && parsed.version === 1 && Array.isArray(parsed.tricks)) {
              hasReplay = true;
              moveCount = parsed.tricks.length;
            }
          } catch (_) {}
        }
        return {
          id: r.id,
          game: r.game,
          roomId: r.room_id,
          winner: r.winner,
          players,
          scoreChanges,
          endedAt: r.ended_at,
          hasReplay,
          moveCount
        };
      });
    },
    addFeedback({ username, email = '', message = '', images = [], ua = '', createdAt = new Date().toISOString() }) {
      const info = stmtAddFeedback.run(
        String(username || '').trim(),
        String(email || ''),
        String(message || ''),
        JSON.stringify(Array.isArray(images) ? images : []),
        String(ua || ''),
        createdAt
      );
      return Number(info.lastInsertRowid);
    },
    getRecentFeedbacks(limit = 30) {
      const lim = Math.max(1, Math.min(100, Number(limit) || 30));
      return stmtRecentFeedbacks.all(lim).map(r => {
        let images = [];
        try { images = JSON.parse(r.images_json || '[]'); } catch (_) {}
        return {
          id: r.id,
          username: r.username,
          email: r.email,
          message: r.message,
          images,
          ua: r.ua,
          createdAt: r.created_at
        };
      });
    },
    sendFriendRequest(fromUser, toUser, todayDateStr, dailyLimit = 20) {
      const from = String(fromUser || '').trim();
      const to = String(toUser || '').trim();
      if (!from || !to) return { ok: false, code: 'invalid', message: '用户名不能为空' };
      if (from === to) return { ok: false, code: 'self', message: '不能添加自己为好友' };

      const nowIso = new Date().toISOString();
      const dayStr = String(todayDateStr || nowIso.slice(0, 10)).slice(0, 10);
      const stampIso = `${dayStr}T${nowIso.slice(11)}`;
      const dayIsoPrefix = `${dayStr}%`;
      db.exec('BEGIN IMMEDIATE');
      try {
        const targetRow = stmtSelectUser.get(to);
        if (!targetRow || targetRow.banned === 1) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'not_found', message: '目标玩家不存在或不可添加' };
        }
        const ab = stmtFriendGet.get(from, to);
        const ba = stmtFriendGet.get(to, from);
        if ((ab && ab.status === 'accepted') || (ba && ba.status === 'accepted')) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'already_friends', message: '你们已经是好友了' };
        }
        if (ba && ba.status === 'pending') {
          // 对方已向我发送请求，直接双方互加成为好友
          stmtFriendInsert.run(to, from, 'accepted', ba.created_at || nowIso, nowIso);
          stmtFriendInsert.run(from, to, 'accepted', nowIso, nowIso);
          db.exec('COMMIT');
          return { ok: true, autoAccepted: true, message: `已与 ${to} 互加好友！` };
        }
        if (ab && ab.status === 'pending') {
          db.exec('ROLLBACK');
          return { ok: false, code: 'already_pending', message: '已发送过好友请求，请等待对方确认' };
        }
        const sentToday = stmtFriendCountDaily.get(from, dayIsoPrefix).cnt || 0;
        if (sentToday >= dailyLimit) {
          db.exec('ROLLBACK');
          return { ok: false, code: 'rate_limit', message: `今日发送好友请求已达上限（${dailyLimit} 次）` };
        }
        stmtFriendInsert.run(from, to, 'pending', stampIso, nowIso);
        db.exec('COMMIT');
        return { ok: true, autoAccepted: false, message: `已向 ${to} 发送好友请求` };
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        throw e;
      }
    },
    respondFriendRequest(toUser, fromUser, accept) {
      const to = String(toUser || '').trim();
      const from = String(fromUser || '').trim();
      if (!to || !from) return { ok: false, code: 'invalid', message: '参数无效' };
      const nowIso = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        const reqRow = stmtFriendGet.get(from, to);
        if (!reqRow || reqRow.status !== 'pending') {
          db.exec('ROLLBACK');
          return { ok: false, code: 'not_found', message: '未找到待处理的好友请求' };
        }
        if (accept) {
          stmtFriendInsert.run(from, to, 'accepted', reqRow.created_at || nowIso, nowIso);
          stmtFriendInsert.run(to, from, 'accepted', nowIso, nowIso);
          db.exec('COMMIT');
          return { ok: true, accepted: true, message: `已添加 ${from} 为好友` };
        }
        stmtFriendDelete.run(from, to);
        db.exec('COMMIT');
        return { ok: true, accepted: false, message: `已拒绝 ${from} 的好友请求` };
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        throw e;
      }
    },
    removeFriend(userA, userB) {
      const a = String(userA || '').trim();
      const b = String(userB || '').trim();
      if (!a || !b) return { ok: false };
      db.exec('BEGIN IMMEDIATE');
      try {
        const c1 = stmtFriendDelete.run(a, b).changes || 0;
        const c2 = stmtFriendDelete.run(b, a).changes || 0;
        db.exec('COMMIT');
        return { ok: true, removed: (c1 + c2) > 0 };
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        throw e;
      }
    },
    areFriends(userA, userB) {
      const a = String(userA || '').trim();
      const b = String(userB || '').trim();
      if (!a || !b) return false;
      const row = stmtFriendGet.get(a, b);
      return !!(row && row.status === 'accepted');
    },
    listFriends(username) {
      const uname = String(username || '').trim();
      if (!uname) return { friends: [], incoming: [], outgoing: [] };
      const friends = stmtFriendsAccepted.all(uname).map(r => ({
        username: r.username,
        score: Number(r.score) || 0,
        vip: r.vip === 1,
        avatar: r.avatar || '',
        lastSeenAt: r.last_seen_at ? Number(r.last_seen_at) : null,
        since: r.updated_at || ''
      }));
      const incoming = stmtFriendsIncoming.all(uname).map(r => ({
        username: r.username,
        score: Number(r.score) || 0,
        vip: r.vip === 1,
        createdAt: r.created_at || ''
      }));
      const outgoing = stmtFriendsOutgoing.all(uname).map(r => ({
        username: r.username,
        score: Number(r.score) || 0,
        vip: r.vip === 1,
        createdAt: r.created_at || ''
      }));
      return { friends, incoming, outgoing };
    },
    searchUsersForFriend(currentUser, keyword, limit = 10) {
      const me = String(currentUser || '').trim();
      const kw = String(keyword || '').trim().toLowerCase();
      if (!me || !kw) return [];
      const escaped = kw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
      const lim = Math.max(1, Math.min(20, Number(limit) || 10));
      const rows = stmtSearchFriendCandidates.all(me, `%${escaped}%`, lim);
      return rows.map(r => {
        const ab = stmtFriendGet.get(me, r.username);
        const ba = stmtFriendGet.get(r.username, me);
        let relation = 'none';
        if ((ab && ab.status === 'accepted') || (ba && ba.status === 'accepted')) relation = 'friend';
        else if (ab && ab.status === 'pending') relation = 'outgoing';
        else if (ba && ba.status === 'pending') relation = 'incoming';
        return {
          username: r.username,
          score: Number(r.score) || 0,
          vip: r.vip === 1,
          relation
        };
      });
    },
    getFriendSummary(username) {
      const uname = String(username || '').trim();
      if (!uname) return null;
      const u = stmtSelectUser.get(uname);
      if (!u || u.banned === 1) return null;
      const rows = stmtUserMatchesSummary.all(uname);
      let totalMatches = 0;
      let wins = 0;
      for (const r of rows) {
        totalMatches++;
        let sc = {};
        try { sc = JSON.parse(r.score_changes_json || '{}'); } catch (_) {}
        const delta = Number(sc && sc[uname]);
        if (r.winner === uname || (Number.isFinite(delta) && delta > 0)) {
          wins++;
        }
      }
      const winRate = totalMatches > 0 ? Math.round((wins / totalMatches) * 100) : 0;
      return {
        username: u.username,
        score: Number(u.score) || 0,
        vip: u.vip === 1,
        avatar: u.avatar || '',
        totalMatches,
        wins,
        winRate
      };
    },
    getUserMatchStats(username) {
      const uname = String(username || '').trim();
      if (!uname) return { total: 0, wins: 0, byGame: {} };
      const rows = stmtUserMatchesSummary.all(uname);
      let total = 0;
      let wins = 0;
      const byGame = {};
      for (const r of rows) {
        total++;
        const g = r.game || 'other';
        if (!byGame[g]) byGame[g] = { total: 0, wins: 0 };
        byGame[g].total++;
        let sc = {};
        try { sc = JSON.parse(r.score_changes_json || '{}'); } catch (_) {}
        const delta = Number(sc && sc[uname]);
        if (r.winner === uname || (Number.isFinite(delta) && delta > 0)) {
          wins++;
          byGame[g].wins++;
        }
      }
      return { total, wins, byGame };
    },
    unlockAchievement(username, key, bonusScore = 0) {
      const uname = String(username || '').trim();
      const k = String(key || '').trim();
      const bonus = Math.max(0, Math.trunc(Number(bonusScore) || 0));
      if (!uname || !k) return { unlocked: false };
      const nowIso = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = stmtAchInsert.run(uname, k, nowIso);
        const unlocked = (res.changes || 0) > 0;
        if (unlocked && bonus > 0) {
          stmtAdjustScore.run(bonus, uname);
        }
        db.exec('COMMIT');
        return { unlocked, key: k, bonus: unlocked ? bonus : 0, unlockedAt: nowIso };
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch (_) {}
        throw e;
      }
    },
    getUnlockedAchievements(username) {
      const uname = String(username || '').trim();
      if (!uname) return [];
      return stmtAchByUser.all(uname).map(r => ({ key: r.achievement_key, unlockedAt: r.unlocked_at }));
    },
    close() {
      try { db.close(); } catch (_) {}
    }
  };
}

module.exports = { createSqliteStore, DEFAULT_DB_FILE };
