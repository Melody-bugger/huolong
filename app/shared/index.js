/**
 * 共享模块：用户数据、会话认证、站点 API 路由
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { createSqliteStore } = require('./db');

// ---- 用户数据（SQLite 持久化） ----

const BCRYPT_ROUNDS = 10;
const sqliteStore = createSqliteStore();
console.log(`[存储] 已启用 SQLite 持久化 (${sqliteStore.dbFile})`);

function readUsers() {
  try {
    return sqliteStore.getAllUsers();
  } catch (e) {
    console.error('SQLite 读取用户失败', { error: e.message });
    return [];
  }
}

function writeUsers(users) {
  return sqliteStore.saveAllUsers(users);
}

function searchUsers(keyword = '', limit = 100) {
  try {
    return sqliteStore.searchUsers(keyword, limit);
  } catch (e) {
    console.error('SQLite 搜索用户列表失败', { error: e.message });
    return [];
  }
}

const ALL_GAMES = ['huolong', 'gomoku', 'xiangqi', 'go'];

function parseGameListEnv(raw, fallback) {
  if (raw == null || String(raw).trim() === '') return [...fallback];
  const out = [];
  String(raw).split(',').forEach(part => {
    const g = part.trim().toLowerCase();
    if (ALL_GAMES.includes(g) && !out.includes(g)) out.push(g);
  });
  return out;
}

function getEnabledGames() {
  const list = parseGameListEnv(process.env.ENABLED_GAMES, ALL_GAMES);
  return list.length ? list : ['huolong'];
}

function getCdnBaseUrl() {
  const raw = String(process.env.CDN_BASE_URL || '').trim();
  return raw ? raw.replace(/\/+$/, '') : '';
}

function normalizeVip(value) {
  return value === true;
}

const ROLE_LEVEL = Object.freeze({ user: 0, admin: 1, superadmin: 2 });

function normalizeRole(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'superadmin') return 'superadmin';
  if (v === 'admin') return 'admin';
  return 'user';
}

function getRoleLevel(role) {
  return ROLE_LEVEL[normalizeRole(role)] ?? 0;
}

function userIsVip(username) {
  const { user } = findUserByName(username);
  return !!(user && normalizeVip(user.vip));
}

function userIsSuperAdmin(username) {
  const { user } = findUserByName(username);
  return !!(user && normalizeRole(user.role) === 'superadmin');
}

function userIsAdmin(username) {
  const { user } = findUserByName(username);
  return !!(user && getRoleLevel(user.role) >= ROLE_LEVEL.admin);
}

const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5-]{1,20}$/;

function isValidUsername(username) {
  return USERNAME_RE.test(String(username || '').trim());
}

const ZODIAC_AVATARS = ['rat', 'ox', 'tiger', 'rabbit', 'dragon', 'snake', 'horse', 'goat', 'monkey', 'rooster', 'dog', 'pig'];
const CARD_AVATARS = ['spade_a', 'heart_k', 'diamond_q', 'club_j', 'big_joker', 'small_joker', 'spade_k', 'heart_a'];
const AVATAR_PRESET_KEYS = [...ZODIAC_AVATARS, ...CARD_AVATARS];

function getDefaultAvatarForUser(username) {
  const s = String(username || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return ZODIAC_AVATARS[h % ZODIAC_AVATARS.length];
}

function normalizeAvatar(val, username) {
  const k = String(val || '').trim().toLowerCase();
  if (AVATAR_PRESET_KEYS.includes(k)) return k;
  return username ? getDefaultAvatarForUser(username) : ZODIAC_AVATARS[0];
}

const ACHIEVEMENTS = [
  { key: 'win_1',       cat: 'milestone', icon: '🥉', title: '初战告捷',   desc: '累计赢得 1 局对局',      bonus: 5 },
  { key: 'play_10',     cat: 'milestone', icon: '🎮', title: '初露锋芒',   desc: '累计完成 10 局对局',     bonus: 5 },
  { key: 'win_10',      cat: 'milestone', icon: '🥈', title: '十战十捷',   desc: '累计赢得 10 局对局',     bonus: 10 },
  { key: 'win_50',      cat: 'milestone', icon: '🥇', title: '百炼成钢',   desc: '累计赢得 50 局对局',     bonus: 20 },
  { key: 'win_100',     cat: 'milestone', icon: '👑', title: '常胜将军',   desc: '累计赢得 100 局对局',    bonus: 30 },
  { key: 'hl_koudi_1',  cat: 'huolong',   icon: '💥', title: '妙手抠底',   desc: '攉龙首次成功抠底',       bonus: 10 },
  { key: 'hl_blowout_1',cat: 'huolong',   icon: '⚡', title: '一举打通',   desc: '攉龙首次打出打通局',     bonus: 20 },
  { key: 'hl_idle_200', cat: 'huolong',   icon: '🔥', title: '大杀四方',   desc: '攉龙闲家单局抓分 ≥200',  bonus: 15 },
  { key: 'hl_levelup_3',cat: 'huolong',   icon: '🚀', title: '连升三级',   desc: '攉龙单局连升 ≥3 级',     bonus: 15 },
  { key: 'hl_shutout',  cat: 'huolong',   icon: '🛡️', title: '铜墙铁壁',   desc: '庄家队零封闲家（0 分）', bonus: 25 },
  { key: 'go_win_1',    cat: 'board',     icon: '⚫', title: '落子有声',   desc: '围棋赢得首场胜利',       bonus: 10 },
  { key: 'xq_win_1',    cat: 'board',     icon: '♟️', title: '将帅风采',   desc: '中国象棋赢得首场胜利',   bonus: 10 },
  { key: 'gm_win_1',    cat: 'board',     icon: '⭕', title: '五子连珠',   desc: '五子棋赢得首场胜利',     bonus: 10 },
  { key: 'gm_win_10',   cat: 'board',     icon: '🌟', title: '棋坛高手',   desc: '五子棋累计赢得 10 局',   bonus: 20 },
  { key: 'social_friend_1', cat: 'social', icon: '🤝', title: '以牌会友', desc: '成功添加 1 位好友',      bonus: 5 },
  { key: 'checkin_3',   cat: 'social',    icon: '📅', title: '坚持不懈',   desc: '连续签到 3 天',          bonus: 5 },
  { key: 'checkin_7',   cat: 'social',    icon: '🎁', title: '满签达人',   desc: '连续签到 7 天',          bonus: 15 },
  { key: 'checkin_30',  cat: 'social',    icon: '💎', title: '铁粉传奇',   desc: '连续签到 30 天',         bonus: 30 }
];
const ACHIEVEMENT_MAP = new Map(ACHIEVEMENTS.map(a => [a.key, a]));

function tryUnlock(username, key) {
  const def = ACHIEVEMENT_MAP.get(key);
  if (!def || !sqliteStore) return null;
  try {
    const r = sqliteStore.unlockAchievement(username, key, def.bonus);
    return r && r.unlocked ? { ...def, unlockedAt: r.unlockedAt } : null;
  } catch (_) {
    return null;
  }
}

function getAchievementsForUser(username) {
  const uname = String(username || '').trim();
  const unlockedList = sqliteStore ? sqliteStore.getUnlockedAchievements(uname) : [];
  const unlockedMap = new Map(unlockedList.map(r => [r.key, r.unlockedAt]));
  const items = ACHIEVEMENTS.map(a => ({
    ...a,
    unlocked: unlockedMap.has(a.key),
    unlockedAt: unlockedMap.get(a.key) || null
  }));
  return {
    total: ACHIEVEMENTS.length,
    unlockedCount: unlockedMap.size,
    items
  };
}

function checkCheckinAchievements(username, streak) {
  const unlocked = [];
  const s = Number(streak) || 0;
  if (s >= 3) { const a = tryUnlock(username, 'checkin_3'); if (a) unlocked.push(a); }
  if (s >= 7) { const a = tryUnlock(username, 'checkin_7'); if (a) unlocked.push(a); }
  if (s >= 30) { const a = tryUnlock(username, 'checkin_30'); if (a) unlocked.push(a); }
  return unlocked;
}

function checkSocialAchievements(username) {
  const a = tryUnlock(username, 'social_friend_1');
  return a ? [a] : [];
}

function checkMatchAchievements(username, ctx = {}) {
  if (!username || !sqliteStore) return [];
  const unlocked = [];
  const addIf = (cond, key) => {
    if (!cond) return;
    const a = tryUnlock(username, key);
    if (a) unlocked.push(a);
  };
  try {
    const stats = sqliteStore.getUserMatchStats(username);
    addIf(stats.total >= 10, 'play_10');
    addIf(stats.wins >= 1, 'win_1');
    addIf(stats.wins >= 10, 'win_10');
    addIf(stats.wins >= 50, 'win_50');
    addIf(stats.wins >= 100, 'win_100');
    const goWins = (stats.byGame.go && stats.byGame.go.wins) || 0;
    const xqWins = (stats.byGame.xiangqi && stats.byGame.xiangqi.wins) || 0;
    const gmWins = (stats.byGame.gomoku && stats.byGame.gomoku.wins) || 0;
    addIf(goWins >= 1, 'go_win_1');
    addIf(xqWins >= 1, 'xq_win_1');
    addIf(gmWins >= 1, 'gm_win_1');
    addIf(gmWins >= 10, 'gm_win_10');
  } catch (_) {}

  if (ctx.game === 'huolong') {
    addIf(ctx.kouDi && ctx.won, 'hl_koudi_1');
    addIf(ctx.isBlowout && ctx.won, 'hl_blowout_1');
    addIf(ctx.idleScore >= 200 && ctx.isIdleTeam, 'hl_idle_200');
    addIf((Number(ctx.levelUp) || 0) >= 3 && ctx.won, 'hl_levelup_3');
    addIf(ctx.idleScore === 0 && !ctx.isIdleTeam, 'hl_shutout');
  }
  return unlocked;
}

function normalizeTheme(mode) {
  const m = String(mode || '').trim().toLowerCase();
  return ['light', 'dark', 'eye', 'yellow'].includes(m) ? m : 'dark';
}

function normalizeCardStyle(mode) {
  const m = String(mode || '').trim().toLowerCase();
  return ['dora', 'classic', 'dogs', 'dora2'].includes(m) ? m : 'classic';
}

function normalizeDealWeight(weight) {
  const n = Number(weight);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.floor(n));
}

function hashPassword(pwd) {
  return bcrypt.hashSync(String(pwd), BCRYPT_ROUNDS);
}

function isBcryptHash(hash) {
  return typeof hash === 'string' && /^\$2[aby]\$/.test(hash);
}

function isLegacySha256Hash(hash) {
  return typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash);
}

function findUserByName(username) {
  const uname = String(username || '').trim();
  try {
    return { users: null, user: sqliteStore.getUserByName(uname), uname };
  } catch (e) {
    console.error('SQLite 查询用户失败', { error: e.message });
    return { users: null, user: null, uname };
  }
}

function findUserByEmail(email) {
  const mail = String(email || '').trim().toLowerCase();
  if (!mail) return null;
  try {
    return sqliteStore.getUserByEmail(mail);
  } catch (e) {
    console.error('SQLite 按邮箱查询用户失败', { error: e.message });
    return null;
  }
}

function saveUser(user) {
  if (!user || !user.username) return false;
  try {
    return sqliteStore.upsertUser(user);
  } catch (e) {
    console.error('SQLite 保存单个用户失败', { error: e.message });
    return false;
  }
}

function updateUserFields(username, patch) {
  const uname = String(username || '').trim();
  if (!uname || !patch || typeof patch !== 'object') return false;
  try {
    return sqliteStore.updateUserFields(uname, patch);
  } catch (e) {
    console.error('SQLite 更新用户字段失败', { error: e.message });
    return false;
  }
}

function verifyUserPassword(username, password) {
  const { users, user, uname } = findUserByName(username);
  if (!user) return { ok: false, users, user: null, uname };
  const pwd = String(password);
  if (isBcryptHash(user.passwordHash)) {
    if (!bcrypt.compareSync(pwd, user.passwordHash)) {
      return { ok: false, users, user: null, uname };
    }
    return { ok: true, users, user, uname };
  }
  if (isLegacySha256Hash(user.passwordHash)) {
    const legacy = crypto.createHash('sha256').update(pwd).digest('hex');
    if (legacy !== user.passwordHash) return { ok: false, users, user: null, uname };
    return { ok: true, users, user, uname, needsPasswordUpgrade: true };
  }
  return { ok: false, users, user: null, uname };
}

function upgradePasswordHashIfNeeded(vr, password) {
  if (!vr || !vr.ok || !vr.needsPasswordUpgrade || !vr.user) return;
  try {
    vr.user.passwordHash = hashPassword(password);
    updateUserFields(vr.user.username, { passwordHash: vr.user.passwordHash });
  } catch (e) {
    console.error('密码哈希升级失败', { error: e.message });
  }
}

function ensureUserPrefs(user) {
  if (!user) return;
  const patch = {};
  if (!user.theme) { user.theme = 'dark'; patch.theme = 'dark'; }
  if (!user.cardStyle) { user.cardStyle = 'classic'; patch.cardStyle = 'classic'; }
  if (!Number.isFinite(Number(user.dealWeight)) || Number(user.dealWeight) < 1) {
    user.dealWeight = 1;
    patch.dealWeight = 1;
  } else {
    const w = normalizeDealWeight(user.dealWeight);
    if (w !== user.dealWeight) { user.dealWeight = w; patch.dealWeight = w; }
  }
  if (Object.keys(patch).length > 0) {
    updateUserFields(user.username, patch);
  }
}

function adjustUserScore(username, delta) {
  try {
    sqliteStore.adjustScoreAtomic(username, delta);
  } catch (e) {
    console.error('调整用户积分失败', { error: e.message });
  }
}

function recordMatch(rec) {
  try {
    const matchId = sqliteStore.addMatchRecord(rec);
    _weeklyLbCache.ts = 0;
    return matchId;
  } catch (e) {
    console.error('写入战绩记录失败', { error: e.message });
    return null;
  }
}

function getMatchRecordById(id) {
  try {
    return sqliteStore.getMatchRecordById(id);
  } catch (e) {
    console.error('读取单局战绩失败', { error: e.message });
    return null;
  }
}

function getRecentRecords(username, limit = 30, game = '') {
  try {
    return sqliteStore.getRecentRecordsForUser(username, limit, game);
  } catch (e) {
    console.error('读取战绩记录失败', { error: e.message });
    return [];
  }
}

const CHECKIN_REWARDS = [5, 8, 10, 12, 15, 20, 30];

function getScoreRank(score) {
  const s = Number(score) || 0;
  if (s >= 2000) return { name: '一代龙王', tier: 6, icon: '🐉', color: '#ff5b5b' };
  if (s >= 1000) return { name: '牌坛宗师', tier: 5, icon: '🔥', color: '#ff8a4c' };
  if (s >= 500) return { name: '攉龙大师', tier: 4, icon: '🏆', color: '#e6b84c' };
  if (s >= 200) return { name: '升级能手', tier: 3, icon: '⚔️', color: '#a57cff' };
  if (s >= 50) return { name: '牌桌新秀', tier: 2, icon: '🎴', color: '#58b4e6' };
  return { name: '初出茅庐', tier: 1, icon: '🌱', color: '#8ab4a6' };
}

function getLocalDateStrings(nowMs = Date.now()) {
  const cnOffsetMs = 8 * 60 * 60 * 1000;
  const today = new Date(nowMs + cnOffsetMs).toISOString().slice(0, 10);
  const yesterday = new Date(nowMs + cnOffsetMs - 86400 * 1000).toISOString().slice(0, 10);
  return { today, yesterday };
}

function getCheckinStatus(username) {
  const { today, yesterday } = getLocalDateStrings();
  try {
    return sqliteStore.getCheckinStatus(username, today, yesterday);
  } catch (e) {
    console.error('查询签到状态失败', { error: e.message });
    return { checkedInToday: false, streak: 0, todayBonus: 0 };
  }
}

function sendFriendRequest(fromUser, toUser) {
  const { today } = getLocalDateStrings();
  try {
    return sqliteStore.sendFriendRequest(fromUser, toUser, today, 20);
  } catch (e) {
    console.error('发送好友请求失败', { error: e.message });
    return { ok: false, code: 'error', message: '发送好友请求失败，请稍后重试' };
  }
}

function respondFriendRequest(toUser, fromUser, accept) {
  try {
    return sqliteStore.respondFriendRequest(toUser, fromUser, !!accept);
  } catch (e) {
    console.error('处理好友请求失败', { error: e.message });
    return { ok: false, code: 'error', message: '操作失败，请稍后重试' };
  }
}

function removeFriend(userA, userB) {
  try {
    return sqliteStore.removeFriend(userA, userB);
  } catch (e) {
    console.error('删除好友失败', { error: e.message });
    return { ok: false, message: '删除失败，请稍后重试' };
  }
}

function areFriends(userA, userB) {
  try {
    return sqliteStore.areFriends(userA, userB);
  } catch (_) {
    return false;
  }
}

function listFriends(username) {
  try {
    return sqliteStore.listFriends(username);
  } catch (e) {
    console.error('获取好友列表失败', { error: e.message });
    return { friends: [], incoming: [], outgoing: [] };
  }
}

function searchUsersForFriend(currentUser, keyword, limit = 10) {
  try {
    return sqliteStore.searchUsersForFriend(currentUser, keyword, limit);
  } catch (e) {
    console.error('搜索好友候选失败', { error: e.message });
    return [];
  }
}

function getFriendSummary(username) {
  try {
    const s = sqliteStore.getFriendSummary(username);
    if (!s) return null;
    return { ...s, rank: getScoreRank(s.score) };
  } catch (e) {
    console.error('获取好友战绩摘要失败', { error: e.message });
    return null;
  }
}

function performDailyCheckin(username) {
  const { today, yesterday } = getLocalDateStrings();
  try {
    return sqliteStore.performDailyCheckin(username, today, yesterday, CHECKIN_REWARDS);
  } catch (e) {
    console.error('执行每日签到失败', { error: e.message });
    return { ok: false, message: '签到失败，请稍后重试' };
  }
}

const WEEKLY_LB_CACHE_TTL_MS = 30 * 1000;
const _weeklyLbCache = { ts: 0, days: 7, data: [] };

function invalidateWeeklyLeaderboardCache() {
  _weeklyLbCache.ts = 0;
}

function getLeaderboard(limit = 50) {
  try {
    return sqliteStore.getLeaderboard(limit);
  } catch (_) {
    return [];
  }
}

function getWeeklyLeaderboard(limit = 50, days = 7) {
  const lim = Math.max(1, Math.min(100, Number(limit) || 50));
  const d = Math.max(1, Math.min(90, Number(days) || 7));
  const now = Date.now();
  if (_weeklyLbCache.ts > 0 && _weeklyLbCache.days === d && (now - _weeklyLbCache.ts) < WEEKLY_LB_CACHE_TTL_MS) {
    return _weeklyLbCache.data.slice(0, lim);
  }
  try {
    const list = sqliteStore.getWeeklyLeaderboard(100, d);
    _weeklyLbCache.ts = now;
    _weeklyLbCache.days = d;
    _weeklyLbCache.data = list;
    return list.slice(0, lim);
  } catch (e) {
    console.error('读取周榜失败', { error: e.message });
    return [];
  }
}

let _announcementCache = null;

function parseAnnouncementRow(row) {
  if (!row || !row.value) {
    return { enabled: false, text: '', updatedAt: '', updatedBy: '' };
  }
  try {
    const parsed = JSON.parse(row.value);
    return {
      enabled: !!parsed.enabled,
      text: String(parsed.text || ''),
      updatedAt: row.updatedAt || '',
      updatedBy: row.updatedBy || ''
    };
  } catch (_) {
    return {
      enabled: !!row.value,
      text: String(row.value || ''),
      updatedAt: row.updatedAt || '',
      updatedBy: row.updatedBy || ''
    };
  }
}

function getAnnouncement() {
  if (_announcementCache) return _announcementCache;
  try {
    const row = sqliteStore.getSetting('announcement');
    _announcementCache = parseAnnouncementRow(row);
  } catch (e) {
    console.error('读取全站公告失败', { error: e.message });
    _announcementCache = { enabled: false, text: '', updatedAt: '', updatedBy: '' };
  }
  return _announcementCache;
}

function setAnnouncement({ enabled, text }, updatedBy = '') {
  const clean = {
    enabled: !!enabled,
    text: String(text || '').trim()
  };
  const row = sqliteStore.setSetting('announcement', JSON.stringify(clean), updatedBy);
  _announcementCache = {
    enabled: clean.enabled,
    text: clean.text,
    updatedAt: row ? row.updatedAt : new Date().toISOString(),
    updatedBy: row ? row.updatedBy : String(updatedBy || '')
  };
  return _announcementCache;
}

function getAdminDbStats(todayPrefix) {
  try {
    return sqliteStore.getAdminDbStats(todayPrefix);
  } catch (e) {
    console.error('读取管理统计失败', { error: e.message });
    return { totalUsers: 0, todayNewUsers: 0, todayMatches: 0, bannedUsers: 0 };
  }
}

function deleteSessionsByUsernameDirect(username) {
  try {
    sqliteStore.deleteSessionsByUsername(username);
  } catch (_) {}
}

function addFeedback(entry) {
  try {
    return sqliteStore.addFeedback(entry);
  } catch (e) {
    console.error('写入反馈失败', { error: e.message });
    return 0;
  }
}

function getRecentFeedbacks(limit = 30) {
  try {
    return sqliteStore.getRecentFeedbacks(limit);
  } catch (e) {
    console.error('读取反馈失败', { error: e.message });
    return [];
  }
}

function closeStore() {
  sqliteStore.close();
}

function publicUserPayload(user) {
  const score = Number(user.score) || 0;
  return {
    username: user.username,
    email: user.email,
    score,
    rank: getScoreRank(score),
    theme: normalizeTheme(user.theme),
    cardStyle: normalizeCardStyle(user.cardStyle),
    avatar: normalizeAvatar(user.avatar, user.username),
    dealWeight: normalizeDealWeight(user.dealWeight),
    vip: normalizeVip(user.vip),
    role: normalizeRole(user.role),
    banned: !!user.banned,
    isAdmin: getRoleLevel(user.role) >= ROLE_LEVEL.admin,
    isSuperAdmin: normalizeRole(user.role) === 'superadmin',
    enabledGames: getEnabledGames(),
    cdnBaseUrl: getCdnBaseUrl()
  };
}

const users = {
  ALL_GAMES,
  CHECKIN_REWARDS,
  getScoreRank,
  getEnabledGames,
  getCdnBaseUrl,
  readUsers,
  searchUsers,
  writeUsers,
  findUserByName,
  findUserByEmail,
  saveUser,
  updateUserFields,
  isValidUsername,
  verifyUserPassword,
  upgradePasswordHashIfNeeded,
  ensureUserPrefs,
  hashPassword,
  adjustUserScore,
  recordMatch,
  addMatchRecord: recordMatch,
  getMatchRecordById,
  getRecentRecords,
  getLeaderboard,
  getWeeklyLeaderboard,
  invalidateWeeklyLeaderboardCache,
  getCheckinStatus,
  performDailyCheckin,
  getAnnouncement,
  setAnnouncement,
  getAdminDbStats,
  deleteSessionsByUsername: deleteSessionsByUsernameDirect,
  addFeedback,
  getRecentFeedbacks,
  sendFriendRequest,
  respondFriendRequest,
  removeFriend,
  areFriends,
  listFriends,
  searchUsersForFriend,
  getFriendSummary,
  AVATAR_PRESET_KEYS,
  normalizeAvatar,
  getAchievementsForUser,
  checkCheckinAchievements,
  checkSocialAchievements,
  checkMatchAchievements,
  closeStore,
  storageType: sqliteStore ? 'sqlite' : 'json',
  normalizeTheme,
  normalizeCardStyle,
  normalizeDealWeight,
  normalizeVip,
  normalizeRole,
  getRoleLevel,
  ROLE_LEVEL,
  userIsVip,
  userIsAdmin,
  userIsSuperAdmin,
  publicUserPayload
};

// ---- 会话认证 ----

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(part => {
    const s = part.trim();
    if (!s) return;
    const idx = s.indexOf('=');
    if (idx === -1) return;
    const k = s.slice(0, idx).trim();
    out[k] = decodeURIComponent(s.slice(idx + 1).trim());
  });
  return out;
}

const AUTH_INSTANCES = new Set();

function createGameAuth(options) {
  const defaultSessionTtl = Math.max(30 * 60 * 1000, Number(process.env.SESSION_TTL_MS) || 7 * 24 * 60 * 60 * 1000);
  const {
    cookieName,
    sessionTtlMs = defaultSessionTtl,
    roomAccessTtlMs = 15 * 1000,
    homeAccessTtlMs = 30 * 60 * 1000,
    useSecureCookies
  } = options;

  const SESSIONS = new Map();
  const ROOM_ACCESS_TOKENS = new Map();

  function createSession(username) {
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    SESSIONS.set(token, { username, createdAt: now, lastSeenAt: now });
    if (sqliteStore) {
      try { sqliteStore.saveSession(token, username, now, now); } catch (_) {}
    }
    return token;
  }

  function extractTokensFromReq(req) {
    if (!req) return [];
    const tokens = [];
    const seen = new Set();
    const add = (t) => { if (t && !seen.has(t)) { seen.add(t); tokens.push(t); } };
    const authHeader = req.headers.authorization || req.headers.Authorization;
    if (authHeader && /^Bearer\s+/i.test(String(authHeader))) {
      add(String(authHeader).replace(/^Bearer\s+/i, '').trim());
    }
    try {
      const rawUrl = req.url || '';
      const q = rawUrl.indexOf('?');
      if (q >= 0) {
        const params = new URLSearchParams(rawUrl.slice(q + 1));
        add(params.get('token') || params.get('accessToken'));
      }
    } catch (_) {}
    const cookies = parseCookies(req);
    if (cookies[cookieName]) add(cookies[cookieName]);
    return tokens;
  }

  function getSession(req) {
    const tokens = extractTokensFromReq(req);
    if (tokens.length === 0) return null;
    for (const token of tokens) {
      let sess = SESSIONS.get(token);
      if (!sess && sqliteStore) {
        try {
          const persisted = sqliteStore.getSession(token);
          if (persisted) {
            sess = { username: persisted.username, createdAt: persisted.createdAt, lastSeenAt: persisted.lastSeenAt };
            SESSIONS.set(token, sess);
          }
        } catch (_) {}
      }
      if (!sess) continue;
      try {
        const u = sqliteStore.getUserByName(sess.username);
        if (u && u.banned) {
          clearSessionsByUsername(sess.username);
          revokeUserRoomAccessTokens(sess.username);
          continue;
        }
      } catch (_) {}
      const now = Date.now();
      if (now - (sess.lastSeenAt || sess.createdAt) > sessionTtlMs) {
        SESSIONS.delete(token);
        if (sqliteStore) { try { sqliteStore.deleteSession(token); } catch (_) {} }
        continue;
      }
      const prevSeen = sess.lastSeenAt || 0;
      sess.lastSeenAt = now;
      if (sqliteStore && now - prevSeen > 60 * 1000) {
        try { sqliteStore.touchSession(token, now); } catch (_) {}
      }
      return { token, ...sess };
    }
    return null;
  }

  function clearSessionByToken(token) {
    if (!token) return;
    SESSIONS.delete(token);
    if (sqliteStore) { try { sqliteStore.deleteSession(token); } catch (_) {} }
  }

  function clearSessionsByUsername(username) {
    const uname = String(username || '').trim();
    if (!uname) return;
    for (const [token, sess] of SESSIONS.entries()) {
      if (sess && sess.username === uname) SESSIONS.delete(token);
    }
    if (sqliteStore) { try { sqliteStore.deleteSessionsByUsername(uname); } catch (_) {} }
  }

  function revokeUserRoomAccessTokens(username) {
    const uname = String(username || '').trim();
    if (!uname) return 0;
    let removed = 0;
    for (const [token, rec] of ROOM_ACCESS_TOKENS.entries()) {
      if (rec && rec.username === uname) {
        ROOM_ACCESS_TOKENS.delete(token);
        removed++;
      }
    }
    return removed;
  }

  function sessionCookieSuffix() {
    return useSecureCookies() ? '; Secure' : '';
  }

  function setSessionCookie(res, token) {
    res.setHeader('Set-Cookie', [
      `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${sessionCookieSuffix()}`
    ]);
  }

  function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', [
      `${cookieName}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${sessionCookieSuffix()}`
    ]);
  }

  function getSessionFromWs(ws) {
    if (!ws || !ws._req) return null;
    return getSession(ws._req);
  }

  function requireWsSession(ws) {
    const sess = getSessionFromWs(ws);
    if (!sess || !sess.username) return null;
    return sess;
  }

  function touchWsSession(ws) {
    if (!ws || !ws._req) return false;
    return !!getSession(ws._req);
  }

  function issueRoomAccessToken(sess, { roomId, target, game }) {
    const token = crypto.randomBytes(16).toString('hex');
    ROOM_ACCESS_TOKENS.set(token, {
      ownerToken: sess.token,
      username: sess.username,
      roomId: roomId ?? null,
      target,
      game: game || null,
      expiresAt: Date.now() + (target === 'home' ? homeAccessTtlMs : roomAccessTtlMs)
    });
    return token;
  }

  function isRoomTokenOwnerBanned(rec) {
    if (!rec || !rec.username || !sqliteStore) return false;
    try {
      const u = sqliteStore.getUserByName(rec.username);
      return !!(u && u.banned);
    } catch (_) {
      return false;
    }
  }

  function validateRoomAccess(req, sess, { htmlName, target, game }) {
    if (htmlName === 'index.html') {
      const t = req.query && (req.query.t || req.query.token || req.query.accessToken);
      const rec = t ? ROOM_ACCESS_TOKENS.get(String(t)) : null;
      
      // 移除详细日志，只在验证失败时打印
      
      if (!rec || rec.target !== 'home' || rec.game !== game || Date.now() > rec.expiresAt) {
        console.warn('[validateRoomAccess] 大厅访问验证失败 - token 无效或过期');
        return false;
      }
      if (isRoomTokenOwnerBanned(rec)) {
        ROOM_ACCESS_TOKENS.delete(String(t));
        console.warn('[validateRoomAccess] 大厅访问验证失败 - 账号已封禁，房票作废');
        return false;
      }
      // 手机端兼容：如果有有效 token 就允许访问（不强制要求 session 匹配）
      // 因为手机浏览器跨页面跳转时 Cookie 可能丢失
      return true;
    }
    if (htmlName === 'room.html' || htmlName === 'game.html') {
      const ridRaw = req.query && (req.query.roomId || req.query.roomid || req.query.rid);
      const rid = parseInt(ridRaw, 10);
      const t = req.query && (req.query.t || req.query.token || req.query.accessToken);
      const rec = t ? ROOM_ACCESS_TOKENS.get(String(t)) : null;
      
      // 移除详细日志
      
      if (!Number.isFinite(rid) || !rec || rec.target !== target || rec.game !== game ||
          Date.now() > rec.expiresAt || rec.roomId !== rid) {
        console.warn('[validateRoomAccess] 房间访问验证失败 - token 无效或过期');
        return false;
      }
      if (isRoomTokenOwnerBanned(rec)) {
        ROOM_ACCESS_TOKENS.delete(String(t));
        console.warn('[validateRoomAccess] 房间访问验证失败 - 账号已封禁，房票作废');
        return false;
      }
      // 同样放宽房间访问的验证（手机端兼容）
      return true;
    }
    return true;
  }

  function clearAllSessions() {
    SESSIONS.clear();
    if (sqliteStore) { try { sqliteStore.clearAllSessions(); } catch (_) {} }
  }

  function clearAllRoomAccessTokens() {
    ROOM_ACCESS_TOKENS.clear();
  }

  setInterval(() => {
    const now = Date.now();
    for (const [token, sess] of SESSIONS.entries()) {
      const t = sess.lastSeenAt || sess.createdAt || 0;
      if (now - t > sessionTtlMs) SESSIONS.delete(token);
    }
    if (sqliteStore) {
      try { sqliteStore.pruneSessions(now - sessionTtlMs); } catch (_) {}
    }
    for (const [token, rec] of ROOM_ACCESS_TOKENS.entries()) {
      if (now > rec.expiresAt) ROOM_ACCESS_TOKENS.delete(token);
    }
  }, 60 * 1000).unref?.();

  const authInstance = {
    SESSIONS,
    ROOM_ACCESS_TOKENS,
    createSession,
    getSession,
    clearSessionByToken,
    clearSessionsByUsername,
    revokeUserRoomAccessTokens,
    clearAllSessions,
    clearAllRoomAccessTokens,
    setSessionCookie,
    clearSessionCookie,
    getSessionFromWs,
    requireWsSession,
    touchWsSession,
    issueRoomAccessToken,
    validateRoomAccess
  };
  AUTH_INSTANCES.add(authInstance);
  return authInstance;
}

function revokeAllSessions() {
  if (sqliteStore) {
    try { sqliteStore.clearAllSessions(); } catch (e) { console.error('清空持久化会话失败', { error: e.message }); }
  }
  for (const authInstance of AUTH_INSTANCES) {
    try {
      if (authInstance && authInstance.SESSIONS) authInstance.SESSIONS.clear();
      if (authInstance && authInstance.ROOM_ACCESS_TOKENS) authInstance.ROOM_ACCESS_TOKENS.clear();
    } catch (_) {}
  }
}

// ---- 站点 API 路由 ----

function maskEmail(email) {
  const mail = String(email || '').trim();
  const at = mail.indexOf('@');
  if (at <= 0) return '***';
  const name = mail.slice(0, at);
  const domain = mail.slice(at + 1);
  const maskedName = name.length <= 1 ? '*' : `${name[0]}***`;
  const dot = domain.indexOf('.');
  const maskedDomain = dot > 0 ? `***${domain.slice(dot)}` : '***';
  return `${maskedName}@${maskedDomain}`;
}

function registerSiteRoutes(app, auth, hooks = {}) {
  const authRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({ ok: false, message: '请求过于频繁，请稍后再试' });
    }
  });

  app.post('/api/register', authRateLimiter, (req, res) => {
    const { username, password, email } = req.body || {};
    if (!username || !password || !email) {
      return res.status(400).json({ ok: false, message: '用户名、密码、邮箱均不能为空' });
    }
    const uname = String(username).trim();
    if (!users.isValidUsername(uname)) {
      return res.status(400).json({ ok: false, message: '用户名仅支持 1-20 位中英文、数字、下划线或短横线' });
    }
    const pwdStr = String(password);
    if (pwdStr.length < 6 || pwdStr.length > 128) {
      return res.status(400).json({ ok: false, message: '密码长度需为 6-128 位' });
    }
    const mail = String(email).trim().toLowerCase();
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(mail)) {
      return res.status(400).json({ ok: false, message: '邮箱格式不正确' });
    }
    if (users.findUserByName(uname).user) {
      return res.status(409).json({ ok: false, message: '用户名已存在' });
    }
    if (users.findUserByEmail(mail)) {
      return res.status(409).json({ ok: false, message: '邮箱已被注册' });
    }
    const user = {
      username: uname,
      email: mail,
      passwordHash: users.hashPassword(password),
      createdAt: new Date().toISOString(),
      score: 0,
      theme: 'dark',
      cardStyle: 'classic',
      dealWeight: 1,
      vip: false,
      role: 'user'
    };
    if (!users.saveUser(user)) {
      return res.status(500).json({ ok: false, message: '服务器保存用户失败' });
    }
    res.json({ ok: true, message: '注册成功', user: users.publicUserPayload(user) });
  });

  app.post('/api/login', authRateLimiter, (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ ok: false, message: '请输入用户名和密码' });
    }
    if (String(password).length > 128) {
      return res.status(400).json({ ok: false, message: '密码格式无效' });
    }
    const vr = users.verifyUserPassword(username, password);
    if (!vr.ok || !vr.user) {
      return res.status(401).json({ ok: false, message: '用户名或密码错误' });
    }
    if (vr.user.banned) {
      return res.status(403).json({ ok: false, message: '该账号已被封禁，请联系管理员' });
    }
    users.upgradePasswordHashIfNeeded(vr, password);
    users.ensureUserPrefs(vr.user, vr.users);
    const token = auth.createSession(vr.user.username);
    // 多标签多账号：登录态以响应体 token + 各标签页 sessionStorage 为准，不写共享 Cookie
    res.json({
      ok: true,
      message: '登录成功',
      user: users.publicUserPayload(vr.user),
      token
    });
  });

  app.post('/api/logout', (req, res) => {
    const sess = auth.getSession(req);
    if (sess) {
      auth.clearSessionByToken(sess.token);
      auth.revokeUserRoomAccessTokens(sess.username);
    }
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/session', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const { user } = users.findUserByName(sess.username);
    if (!user) return res.status(404).json({ ok: false, message: '用户不存在' });
    res.json({
      ok: true,
      user: users.publicUserPayload(user),
      token: sess.token
    });
  });

  app.get('/api/profile', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const q = String(req.query.username || '').trim();
    if (q && q !== sess.username) {
      return res.status(403).json({ ok: false, message: '无权查看他人资料' });
    }
    const { user } = users.findUserByName(sess.username);
    if (!user) return res.status(404).json({ ok: false, message: '用户不存在' });
    res.json({ ok: true, user: users.publicUserPayload(user) });
  });

  app.post('/api/roomAccess', (req, res) => {
    const sess = auth.getSession(req);
    // 移除详细日志，认证成功是常规操作
    
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });

    const { roomId, target, game } = req.body || {};
    const g = String(game || '');
    const t = String(target || '');

    if (!ALL_GAMES.includes(g)) {
      return res.status(400).json({ ok: false, message: '请指定游戏类型' });
    }
    if (!getEnabledGames().includes(g)) {
      return res.status(403).json({ ok: false, message: '该游戏暂未开放' });
    }

    let rid = null;
    if (t === 'room' || t === 'game') {
      rid = parseInt(roomId, 10);
      const maxBoardPub = Math.max(10, Math.min(200, Number(process.env.BOARD_MAX_ROOMS) || 100));
      const maxPub = g === 'huolong' ? 500 : maxBoardPub;
      const isPublicRoom = Number.isFinite(rid) && rid >= 1 && rid <= maxPub;
      const isPrivateRoom = g === 'huolong' && Number.isFinite(rid) && rid >= 100000 && rid <= 999999;
      if (!isPublicRoom && !isPrivateRoom) {
        return res.status(400).json({ ok: false, message: '房间参数不正确' });
      }
    } else if (t !== 'home') {
      return res.status(400).json({ ok: false, message: '目标页面参数不正确' });
    }

    const token = auth.issueRoomAccessToken(sess, { roomId: rid, target: t, game: g });
    // 移除成功日志，只在失败时打印
    res.json({ ok: true, token });
  });

  app.post('/api/updateUser', authRateLimiter, (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const { email, password, oldPassword } = req.body || {};
    const found = users.findUserByName(sess.username);
    if (!found.user) return res.status(404).json({ ok: false, message: '用户不存在' });
    if (password && !oldPassword) {
      return res.status(400).json({ ok: false, message: '修改密码必须验证原密码' });
    }
    if (oldPassword) {
      const vr = users.verifyUserPassword(sess.username, oldPassword);
      if (!vr.ok) return res.status(401).json({ ok: false, message: '原密码错误' });
    }
    const patch = {};
    if (email) {
      const mail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
        return res.status(400).json({ ok: false, message: '邮箱格式不正确' });
      }
      const existingByMail = users.findUserByEmail(mail);
      if (existingByMail && existingByMail.username !== sess.username) {
        return res.status(409).json({ ok: false, message: '邮箱已被其他账号使用' });
      }
      found.user.email = mail;
      patch.email = mail;
    }
    if (password) {
      if (String(password).length < 6) {
        return res.status(400).json({ ok: false, message: '新密码至少 6 位' });
      }
      found.user.passwordHash = users.hashPassword(password);
      patch.passwordHash = found.user.passwordHash;
    }
    users.updateUserFields(sess.username, patch);
    if (password) auth.revokeUserRoomAccessTokens(sess.username);
    res.json({ ok: true, user: users.publicUserPayload(found.user) });
  });

  app.post('/api/updateUserByPassword', authRateLimiter, (req, res) => {
    const { username, oldPassword, email, password } = req.body || {};
    const uname = String(username || '').trim();
    if (!uname || !oldPassword) {
      return res.status(400).json({ ok: false, message: '请输入用户名和原密码' });
    }
    const vr = users.verifyUserPassword(uname, oldPassword);
    if (!vr.ok || !vr.user) {
      return res.status(401).json({ ok: false, message: '用户名或原密码错误' });
    }
    users.upgradePasswordHashIfNeeded(vr, oldPassword);
    const patch = {};
    if (email) {
      const mail = String(email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
        return res.status(400).json({ ok: false, message: '邮箱格式不正确' });
      }
      const existingByMail = users.findUserByEmail(mail);
      if (existingByMail && existingByMail.username !== uname) {
        return res.status(409).json({ ok: false, message: '邮箱已被其他账号使用' });
      }
      vr.user.email = mail;
      patch.email = mail;
    }
    if (password) {
      if (String(password).length < 6) {
        return res.status(400).json({ ok: false, message: '新密码至少 6 位' });
      }
      vr.user.passwordHash = users.hashPassword(password);
      patch.passwordHash = vr.user.passwordHash;
    }
    users.updateUserFields(uname, patch);
    if (password) auth.revokeUserRoomAccessTokens(uname);
    res.json({ ok: true, message: '资料已更新', user: users.publicUserPayload(vr.user) });
  });

  app.post('/api/forgotPasswordLookup', authRateLimiter, (req, res) => {
    if (process.env.DISABLE_DIRECT_EMAIL_RESET === '1') {
      return res.status(403).json({ ok: false, message: '当前已关闭自助邮箱找回，请联系管理员重置密码' });
    }
    const uname = String((req.body && req.body.username) || '').trim();
    if (!uname) return res.status(400).json({ ok: false, message: '请输入用户名' });
    const { user } = users.findUserByName(uname);
    if (!user) return res.status(404).json({ ok: false, message: '用户不存在' });
    if (!user.email) return res.status(400).json({ ok: false, message: '该账号未绑定邮箱，请联系管理员' });
    res.json({ ok: true, maskedEmail: maskEmail(user.email) });
  });

  app.post('/api/resetPassword', authRateLimiter, (req, res) => {
    if (process.env.DISABLE_DIRECT_EMAIL_RESET === '1') {
      return res.status(403).json({ ok: false, message: '当前已关闭自助邮箱重置，请联系管理员重置密码' });
    }
    const { username, email, password } = req.body || {};
    const uname = String(username || '').trim();
    const mail = String(email || '').trim().toLowerCase();
    const pwd = String(password || '');
    if (!uname || !mail || !pwd) {
      return res.status(400).json({ ok: false, message: '请填写用户名、注册邮箱和新密码' });
    }
    if (pwd.length < 6) {
      return res.status(400).json({ ok: false, message: '新密码至少 6 位' });
    }
    const found = users.findUserByName(uname);
    if (!found.user) return res.status(404).json({ ok: false, message: '用户不存在' });
    if ((found.user.email || '').toLowerCase() !== mail) {
      return res.status(401).json({ ok: false, message: '邮箱与注册信息不匹配' });
    }
    found.user.passwordHash = users.hashPassword(pwd);
    users.updateUserFields(uname, { passwordHash: found.user.passwordHash });
    auth.clearSessionsByUsername(uname);
    auth.revokeUserRoomAccessTokens(uname);
    if (hooks.onResetSession) hooks.onResetSession(uname);
    res.json({ ok: true, message: '密码已重置，请使用新密码登录' });
  });

  app.post('/api/resetSession', authRateLimiter, (req, res) => {
    const { username, password } = req.body || {};
    const vr = users.verifyUserPassword(username, password);
    if (!vr.ok || !vr.user) {
      return res.status(401).json({ ok: false, message: '用户名或密码错误' });
    }
    if (vr.user.banned) {
      return res.status(403).json({ ok: false, message: '该账号已被封禁，请联系管理员' });
    }
    users.upgradePasswordHashIfNeeded(vr, password);
    auth.clearSessionsByUsername(vr.user.username);
    auth.revokeUserRoomAccessTokens(vr.user.username);
    if (hooks.onResetSession) hooks.onResetSession(vr.user.username);
    res.json({ ok: true, message: '已重置登录状态，其它设备上的会话已下线' });
  });

  app.get('/api/site-config', (req, res) => {
    res.json({
      ok: true,
      cdnBaseUrl: getCdnBaseUrl(),
      enabledGames: getEnabledGames()
    });
  });

  app.get('/api/announcement', (req, res) => {
    res.json({
      ok: true,
      announcement: users.getAnnouncement()
    });
  });

  app.get('/api/checkin/status', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const { user } = users.findUserByName(sess.username);
    if (!user) return res.status(404).json({ ok: false, message: '用户不存在' });
    const st = users.getCheckinStatus(sess.username);
    const nextBonus = CHECKIN_REWARDS[st.streak % CHECKIN_REWARDS.length];
    const score = Number(user.score) || 0;
    res.json({
      ok: true,
      checkedInToday: st.checkedInToday,
      streak: st.streak,
      nextBonus,
      todayBonus: st.todayBonus,
      rewards: CHECKIN_REWARDS,
      score,
      rank: getScoreRank(score)
    });
  });

  app.post('/api/checkin', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const result = users.performDailyCheckin(sess.username);
    if (result.alreadyCheckedIn) {
      return res.status(409).json({
        ok: false,
        alreadyCheckedIn: true,
        message: '今日已签到，明天再来吧'
      });
    }
    if (result.notFound) {
      return res.status(404).json({ ok: false, message: '用户不存在' });
    }
    if (!result.ok) {
      return res.status(500).json({ ok: false, message: result.message || '签到失败' });
    }
    const newAchievements = checkCheckinAchievements(sess.username, result.streak);
    const latest = users.findUserByName(sess.username).user;
    const score = latest ? (Number(latest.score) || 0) : (Number(result.score) || 0);
    res.json({
      ok: true,
      bonus: result.bonus,
      streak: result.streak,
      score,
      rank: getScoreRank(score),
      checkedInToday: true,
      newAchievements,
      message: `签到成功！连续签到 ${result.streak} 天，获得 +${result.bonus} 积分`
    });
  });

  app.post('/api/user/avatar', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const raw = String((req.body && req.body.avatar) || '').trim().toLowerCase();
    if (!AVATAR_PRESET_KEYS.includes(raw)) {
      return res.status(400).json({ ok: false, message: '不支持的头像预设' });
    }
    if (!users.updateUserFields(sess.username, { avatar: raw })) {
      return res.status(500).json({ ok: false, message: '保存头像失败' });
    }
    res.json({ ok: true, avatar: raw });
  });

  app.get('/api/achievements', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    res.json({ ok: true, ...getAchievementsForUser(sess.username) });
  });

  app.get('/api/leaderboard', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const limit = parseInt(req.query.limit, 10) || 50;
    const range = String(req.query.range || 'all').trim().toLowerCase();
    if (range === 'week') {
      const list = users.getWeeklyLeaderboard(limit, 7).map(item => ({
        ...item,
        avatar: normalizeAvatar(item.avatar, item.username),
        rank: getScoreRank(item.score)
      }));
      return res.json({ ok: true, range: 'week', leaderboard: list });
    }
    const list = users.getLeaderboard(limit).map(item => ({
      ...item,
      avatar: normalizeAvatar(item.avatar, item.username),
      rank: getScoreRank(item.score)
    }));
    res.json({ ok: true, range: 'all', leaderboard: list });
  });

  app.get('/api/records', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const limit = parseInt(req.query.limit, 10) || 30;
    const rawGame = String(req.query.game || '').trim().toLowerCase();
    const gameFilter = ['huolong', 'go', 'xiangqi', 'gomoku'].includes(rawGame) ? rawGame : '';
    res.json({
      ok: true,
      game: gameFilter || 'all',
      records: users.getRecentRecords(sess.username, limit, gameFilter)
    });
  });

  app.get('/api/records/:id/replay', (req, res) => {
    const sess = auth.getSession(req);
    if (!sess) return res.status(401).json({ ok: false, message: '未登录' });
    const rawId = String(req.params.id || '').trim();
    if (!/^\d+$/.test(rawId)) {
      return res.status(400).json({ ok: false, message: '无效的对局 ID' });
    }
    const id = parseInt(rawId, 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, message: '无效的对局 ID' });
    }
    const match = users.getMatchRecordById(id);
    if (!match) {
      return res.status(404).json({ ok: false, message: '对局记录不存在' });
    }
    const isParticipant = (Array.isArray(match.players) ? match.players : []).some(p => {
      if (typeof p === 'string') return p === sess.username;
      return !!(p && !p.isBot && p.name === sess.username);
    });
    if (!isParticipant && !users.userIsSuperAdmin(sess.username)) {
      return res.status(403).json({ ok: false, message: '无权查看该局棋谱' });
    }
    if (!match.replay || !Array.isArray(match.replay.moves) || match.replay.moves.length === 0) {
      return res.status(404).json({ ok: false, message: '该局暂无棋谱数据' });
    }
    res.json({ ok: true, match });
  });

  // ---- 管理员轻量后台接口（admin 仅保留 VIP 管理；其余管理接口仅 superadmin 可用） ----
  function requireAdminApi(req, res) {
    const sess = auth.getSession(req);
    if (!sess) {
      res.status(401).json({ ok: false, message: '未登录' });
      return null;
    }
    if (!users.userIsAdmin(sess.username)) {
      res.status(403).json({ ok: false, message: '仅管理员可访问' });
      return null;
    }
    return sess;
  }

  function requireSuperAdminApi(req, res) {
    const sess = auth.getSession(req);
    if (!sess) {
      res.status(401).json({ ok: false, message: '未登录' });
      return null;
    }
    if (!users.userIsSuperAdmin(sess.username)) {
      res.status(403).json({ ok: false, message: '仅超级管理员可访问' });
      return null;
    }
    return sess;
  }

  app.get('/api/admin/stats', (req, res) => {
    if (!requireSuperAdminApi(req, res)) return;
    const runtime = typeof hooks.getStats === 'function' ? (hooks.getStats() || {}) : {};
    const dbStats = users.getAdminDbStats(new Date().toISOString().slice(0, 10));
    const secSnap = typeof hooks.getSecuritySnapshot === 'function' ? hooks.getSecuritySnapshot() : null;
    res.json({
      ok: true,
      stats: {
        onlineWs: Number(runtime.onlineWs) || 0,
        totalUsers: dbStats.totalUsers,
        todayNewUsers: dbStats.todayNewUsers,
        todayMatches: dbStats.todayMatches,
        bannedUsers: dbStats.bannedUsers,
        uptimeSec: Number.isFinite(Number(runtime.uptimeSec)) ? Number(runtime.uptimeSec) : Math.floor(process.uptime()),
        memoryMb: Number.isFinite(Number(runtime.memoryMb)) ? Number(runtime.memoryMb) : Math.round(process.memoryUsage().rss / 1024 / 1024),
        securityAlerts10m: secSnap ? Number(secSnap.recentAlerts10m) || 0 : 0,
        games: runtime.games || {}
      }
    });
  });

  app.get('/api/admin/security', (req, res) => {
    if (!requireSuperAdminApi(req, res)) return;
    const security = typeof hooks.getSecuritySnapshot === 'function' ? hooks.getSecuritySnapshot() : null;
    res.json({ ok: true, security });
  });

  app.post('/api/admin/announcement', (req, res) => {
    const sess = requireSuperAdminApi(req, res);
    if (!sess) return;
    const { enabled, text } = req.body || {};
    const cleanText = String(text || '').trim();
    if (cleanText.length > 300) {
      return res.status(400).json({ ok: false, message: '公告内容不能超过 300 字' });
    }
    try {
      const announcement = users.setAnnouncement({ enabled: !!enabled, text: cleanText }, sess.username);
      res.json({ ok: true, announcement });
    } catch (e) {
      console.error('更新全站公告失败', { error: e.message });
      res.status(500).json({ ok: false, message: '保存公告失败' });
    }
  });

  app.get('/api/admin/users', (req, res) => {
    const sess = requireAdminApi(req, res);
    if (!sess) return;
    const actor = users.findUserByName(sess.username).user;
    const actorRole = users.normalizeRole(actor && actor.role);
    const isSuper = actorRole === 'superadmin';
    const q = String(req.query.q || '').trim().toLowerCase();
    const list = users.searchUsers(q, 100)
      .map(u => {
        const score = Number(u.score) || 0;
        const rawEmail = u.email || '';
        return {
          username: u.username,
          email: isSuper ? rawEmail : (rawEmail ? maskEmail(rawEmail) : ''),
          role: users.normalizeRole(u.role),
          vip: users.normalizeVip(u.vip),
          banned: !!u.banned,
          score,
          rank: getScoreRank(score),
          createdAt: u.createdAt || ''
        };
      });
    res.json({ ok: true, actorRole, users: list });
  });

  app.post('/api/admin/user', (req, res) => {
    const sess = requireAdminApi(req, res);
    if (!sess) return;
    const { username, vip, score, role, banned } = req.body || {};
    const uname = String(username || '').trim();
    if (!uname) return res.status(400).json({ ok: false, message: '缺少用户名' });
    const found = users.findUserByName(uname);
    if (!found.user) return res.status(404).json({ ok: false, message: '用户不存在' });

    const actor = users.findUserByName(sess.username).user;
    const actorRole = users.normalizeRole(actor && actor.role);
    const actorLevel = users.getRoleLevel(actorRole);
    const targetRole = users.normalizeRole(found.user.role);
    const targetLevel = users.getRoleLevel(targetRole);

    if (targetLevel > actorLevel) {
      return res.status(403).json({ ok: false, message: '无权操作更高级别角色的账号' });
    }

    const patch = {};
    if (typeof vip === 'boolean') patch.vip = vip;
    if (typeof banned === 'boolean' && banned !== !!found.user.banned) {
      if (actorRole !== 'superadmin') {
        return res.status(403).json({ ok: false, message: '仅超级管理员可封禁或解封账号' });
      }
      if (uname === sess.username) {
        return res.status(400).json({ ok: false, message: '不能封禁当前登录账号' });
      }
      if (targetRole === 'superadmin') {
        return res.status(403).json({ ok: false, message: '不能封禁超级管理员账号' });
      }
      patch.banned = banned;
    }
    if (score !== undefined) {
      const n = parseInt(score, 10);
      if (!Number.isFinite(n)) return res.status(400).json({ ok: false, message: '无效积分' });
      const curScore = Number(found.user.score) || 0;
      if (n !== curScore) {
        if (actorRole !== 'superadmin') {
          return res.status(403).json({ ok: false, message: '仅超级管理员可修改积分' });
        }
        patch.score = n;
      }
    }
    if (role !== undefined && role !== null && role !== '') {
      const rawRole = String(role).trim().toLowerCase();
      if (!['user', 'admin', 'superadmin'].includes(rawRole)) {
        return res.status(400).json({ ok: false, message: '无效角色' });
      }
      if (rawRole !== targetRole) {
        if (actorRole !== 'superadmin') {
          return res.status(403).json({ ok: false, message: '仅超级管理员可调整账号角色' });
        }
        if (uname === sess.username) {
          return res.status(400).json({ ok: false, message: '不能修改当前登录账号的角色' });
        }
        patch.role = rawRole;
      }
    }
    if (!users.updateUserFields(uname, patch)) {
      return res.status(500).json({ ok: false, message: '更新失败' });
    }
    if (patch.banned !== undefined) {
      users.invalidateWeeklyLeaderboardCache();
    }
    if (patch.banned === true) {
      auth.clearSessionsByUsername(uname);
      auth.revokeUserRoomAccessTokens(uname);
      if (hooks.onResetSession) hooks.onResetSession(uname);
    }
    const latest = users.findUserByName(uname).user;
    res.json({ ok: true, user: users.publicUserPayload(latest) });
  });

  app.get('/api/admin/feedbacks', (req, res) => {
    if (!requireSuperAdminApi(req, res)) return;
    const limit = parseInt(req.query.limit, 10) || 30;
    res.json({ ok: true, feedbacks: users.getRecentFeedbacks(limit) });
  });
}

function createStaticOptions(maxAge = '1h') {
  return {
    maxAge,
    etag: true,
    lastModified: true,
    setHeaders(res, filePath) {
      const low = filePath.toLowerCase();
      if (low.endsWith('.html') || low.endsWith('.js') || low.endsWith('.css')) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    }
  };
}

function checkWsRateLimit(ws, { maxPerWindow = 40, windowMs = 2000 } = {}) {
  if (!ws) return true;
  const now = Date.now();
  if (!ws._rlWindowStart || now - ws._rlWindowStart >= windowMs) {
    ws._rlWindowStart = now;
    ws._rlCount = 1;
    return true;
  }
  ws._rlCount = (ws._rlCount || 0) + 1;
  return ws._rlCount <= maxPerWindow;
}

module.exports = {
  users,
  getScoreRank,
  createGameAuth,
  revokeAllSessions,
  parseCookies,
  registerSiteRoutes,
  createStaticOptions,
  checkWsRateLimit
};
