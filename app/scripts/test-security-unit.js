/**
 * 网络安全与反外挂核心模块（app/shared/security.js）单元测试
 * 用法：node app/scripts/test-security-unit.js
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  verifyImageMagicBytes,
  isAllowedWsOrigin,
  createIpConnLimiter,
  createSlidingWindowLimiter,
  createAntiCheatGuard
} = require('../shared/security');

// shared/index.js 在模块加载时创建 SQLite store：先指向临时库，避免触碰真实用户库
const tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'huolong-sec-unit-'));
process.env.DB_FILE = path.join(tmpDbDir, 'sec-unit.db');
const shared = require('../shared/index');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== 网络安全与反外挂单元测试 ===');

test('verifyImageMagicBytes：合法 PNG / JPG / WEBP 放行', () => {
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0]);
  const jpg = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);

  assert.strictEqual(verifyImageMagicBytes(png, 'png'), true);
  assert.strictEqual(verifyImageMagicBytes(jpg, 'jpg'), true);
  assert.strictEqual(verifyImageMagicBytes(jpg, 'jpeg'), true);
  assert.strictEqual(verifyImageMagicBytes(webp, 'webp'), true);
});

test('verifyImageMagicBytes：拦截伪造图片魔数的 HTML/脚本内容', () => {
  const fake = Buffer.from('<html><script>alert(1)</script></html>');
  assert.strictEqual(verifyImageMagicBytes(fake, 'png'), false);
  assert.strictEqual(verifyImageMagicBytes(fake, 'jpg'), false);
  assert.strictEqual(verifyImageMagicBytes(fake, 'webp'), false);
  assert.strictEqual(verifyImageMagicBytes(Buffer.from('tiny'), 'png'), false);
});

test('isAllowedWsOrigin：无 Origin、同源放行与跨站 CSWSH 拦截', () => {
  assert.strictEqual(isAllowedWsOrigin({ headers: { host: 'localhost:3000' } }), true);
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com:3000', origin: 'https://example.com:3000' } }),
    true
  );
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com', origin: 'https://evil.attacker.com' } }),
    false
  );
  assert.strictEqual(
    isAllowedWsOrigin({ headers: { host: 'example.com', origin: 'not-a-valid-url' } }),
    false
  );
});

test('isAllowedWsOrigin：支持 ALLOWED_ORIGINS 白名单放行反代域名', () => {
  const prev = process.env.ALLOWED_ORIGINS;
  process.env.ALLOWED_ORIGINS = 'https://play.huolong.cn, https://cdn.huolong.cn';
  try {
    assert.strictEqual(
      isAllowedWsOrigin({ headers: { host: '127.0.0.1:3000', origin: 'https://play.huolong.cn' } }),
      true
    );
    assert.strictEqual(
      isAllowedWsOrigin({ headers: { host: '127.0.0.1:3000', origin: 'https://evil.com' } }),
      false
    );
  } finally {
    if (prev === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = prev;
  }
});

test('createIpConnLimiter：单 IP 并发连接限制与释放回收', () => {
  const lim = createIpConnLimiter(2);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, false);
  assert.strictEqual(lim.tryAcquire('5.6.7.8').ok, true);

  lim.release('1.2.3.4');
  assert.strictEqual(lim.tryAcquire('1.2.3.4').ok, true);
  assert.strictEqual(lim.getStats().totalConnections, 3);
});

test('createSlidingWindowLimiter：滑动窗口频控准确拦截', () => {
  const limiter = createSlidingWindowLimiter({ windowMs: 10000, maxHits: 3 });
  assert.strictEqual(limiter.check('userA').ok, true);
  assert.strictEqual(limiter.check('userA').ok, true);
  assert.strictEqual(limiter.check('userA').ok, true);
  const blocked = limiter.check('userA');
  assert.strictEqual(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.strictEqual(limiter.check('userB').ok, true);
});

test('createAntiCheatGuard：风险分累计、高危名单排序与达阈值自动强踢', () => {
  const kicked = [];
  const guard = createAntiCheatGuard({
    kickThreshold: 80,
    autoKick: true,
    onAutoKick(username, reason) {
      kicked.push({ username, reason });
    }
  });

  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_dup_cards', detail: '第1次' });
  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_dup_cards', detail: '第2次' });
  assert.strictEqual(kicked.length, 0); // 30+30=60 < 80

  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'huolong_card_not_in_hand', detail: '第3次' });
  assert.strictEqual(kicked.length, 1); // 60+25=85 >= 80 触发自动强踢
  assert.strictEqual(kicked[0].username, 'cheater1');

  // 同一用户 60s 内不重复计数强踢
  guard.recordViolation({ username: 'cheater1', game: 'huolong', type: 'ws_oversize_frame', detail: '第4次' });
  assert.strictEqual(kicked.length, 1);

  const snap = guard.getSecuritySnapshot();
  assert.strictEqual(snap.kickedCount, 1);
  assert.strictEqual(snap.totalEvents, 4);
  assert.strictEqual(snap.highRiskUsers[0].username, 'cheater1');
  assert.strictEqual(snap.highRiskUsers[0].score, 125);
  assert.strictEqual(snap.recentEvents.length, 4);
});

test('verifyUserPassword：64 位 hex 无盐 SHA-256 旧哈希兼容校验（登录后升级 bcrypt）', () => {
  const legacySha = crypto.createHash('sha256').update('legacy-pass-123').digest('hex');
  shared.users.saveUser({
    username: 'LegacyShaUser',
    email: 'legacy-sha@example.com',
    passwordHash: legacySha,
    createdAt: new Date().toISOString()
  });
  const good = shared.users.verifyUserPassword('LegacyShaUser', 'legacy-pass-123');
  assert.strictEqual(good.ok, true, '旧 SHA-256 哈希应允许原密码登录');
  assert.strictEqual(good.needsPasswordUpgrade, true);
  const bad = shared.users.verifyUserPassword('LegacyShaUser', 'wrong-pass');
  assert.strictEqual(bad.ok, false, '错误密码仍须拒绝');
});

test('revokeAllSessions：同步清空 SQLite sessions、内存 SESSIONS 与 ROOM_ACCESS_TOKENS', () => {
  assert.strictEqual(typeof shared.revokeAllSessions, 'function', '应导出 revokeAllSessions');
  const auth = shared.createGameAuth({ cookieName: 'session', useSecureCookies: () => false });
  const token = auth.createSession('RevokeUser');
  auth.issueRoomAccessToken({ token }, { roomId: 1, target: 'room', game: 'huolong' });
  assert.strictEqual(auth.SESSIONS.size, 1);
  assert.strictEqual(auth.ROOM_ACCESS_TOKENS.size, 1);
  shared.revokeAllSessions();
  assert.strictEqual(auth.SESSIONS.size, 0, '内存 SESSIONS 应被清空');
  assert.strictEqual(auth.ROOM_ACCESS_TOKENS.size, 0, 'ROOM_ACCESS_TOKENS 应被清空');
  assert.strictEqual(
    auth.getSession({ headers: { authorization: `Bearer ${token}` }, url: '/' }),
    null,
    '旧 token 在 SQLite 与内存均已吊销，不得再通过会话校验'
  );
});

test('session token 哈希入库：SQLite 直查非明文且长度 64，getSession 回填明文 token', () => {
  const { DatabaseSync } = require('node:sqlite');
  const { createSqliteStore } = require('../shared/db');
  const auth = shared.createGameAuth({ cookieName: 'session', useSecureCookies: () => false });
  shared.users.saveUser({
    username: 'HashUser',
    email: 'hash-user@example.com',
    passwordHash: 'x',
    createdAt: new Date().toISOString()
  });
  const rawToken = auth.createSession('HashUser');
  assert.ok(rawToken && rawToken.length === 48, '原始 session token 为 48 hex');
  const rawDb = new DatabaseSync(process.env.DB_FILE);
  try {
    const row = rawDb.prepare('SELECT token FROM sessions WHERE username = ?').get('HashUser');
    assert.ok(row && typeof row.token === 'string', 'sessions 表应有该用户会话');
    assert.notStrictEqual(row.token, rawToken, 'sessions.token 不得为明文');
    assert.strictEqual(row.token.length, 64, 'sessions.token 应为 64 位 SHA-256 hex');
    assert.strictEqual(row.token, crypto.createHash('sha256').update(rawToken).digest('hex'), 'sessions.token 应为 rawToken 的 SHA-256');
    // 历史 48-hex 明文旧会话在建表初始化时被清理
    rawDb.prepare('INSERT INTO sessions (token, username, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
      .run('a'.repeat(48), 'LegacyPlainUser', Date.now(), Date.now());
  } finally {
    rawDb.close();
  }
  const probeStore = createSqliteStore({ dbFile: process.env.DB_FILE });
  try {
    const probeDb = new DatabaseSync(process.env.DB_FILE);
    try {
      const legacy = probeDb.prepare('SELECT token FROM sessions WHERE username = ?').get('LegacyPlainUser');
      assert.strictEqual(legacy, undefined, '非 64 hex 的历史明文会话应在初始化时被删除');
    } finally {
      probeDb.close();
    }
  } finally {
    probeStore.close();
  }
  const loaded = auth.getSession({ headers: { authorization: `Bearer ${rawToken}` }, url: '/' });
  assert.ok(loaded && loaded.username === 'HashUser', '按明文 token 仍能取回会话');
  assert.strictEqual(loaded.token, rawToken, 'getSession 返回对象的 token 应回填明文 rawToken');
});

test('房票联动：封禁后原房票 validateRoomAccess 返 false，revokeUserRoomAccessTokens 可按用户吊销', () => {
  const auth = shared.createGameAuth({ cookieName: 'session', useSecureCookies: () => false });
  shared.users.saveUser({
    username: 'BanRoomUser',
    email: 'ban-room@example.com',
    passwordHash: 'x',
    createdAt: new Date().toISOString()
  });
  const sess = { token: auth.createSession('BanRoomUser'), username: 'BanRoomUser' };
  const roomTok = auth.issueRoomAccessToken(sess, { roomId: 5, target: 'room', game: 'huolong' });
  const homeTok = auth.issueRoomAccessToken(sess, { roomId: null, target: 'home', game: 'huolong' });
  assert.strictEqual(
    auth.validateRoomAccess({ query: { roomId: '5', t: roomTok } }, sess, { htmlName: 'room.html', target: 'room', game: 'huolong' }),
    true,
    '封禁前有效房票应通过校验'
  );
  assert.strictEqual(
    auth.validateRoomAccess({ query: { t: homeTok } }, sess, { htmlName: 'index.html', target: 'home', game: 'huolong' }),
    true,
    '封禁前大厅房票应通过校验'
  );
  shared.users.updateUserFields('BanRoomUser', { banned: true });
  assert.strictEqual(
    auth.validateRoomAccess({ query: { roomId: '5', t: roomTok } }, sess, { htmlName: 'room.html', target: 'room', game: 'huolong' }),
    false,
    '封禁后原房票 validateRoomAccess 必须返回 false'
  );
  assert.strictEqual(auth.ROOM_ACCESS_TOKENS.has(roomTok), false, '封禁校验失败时应删除该房票');
  assert.strictEqual(
    auth.validateRoomAccess({ query: { t: homeTok } }, sess, { htmlName: 'index.html', target: 'home', game: 'huolong' }),
    false,
    '封禁后大厅房票也必须返回 false'
  );

  const sess2 = { token: auth.createSession('BanRoomUser'), username: 'BanRoomUser' };
  const t1 = auth.issueRoomAccessToken(sess2, { roomId: 6, target: 'room', game: 'huolong' });
  const t2 = auth.issueRoomAccessToken(sess2, { roomId: null, target: 'home', game: 'huolong' });
  const removed = auth.revokeUserRoomAccessTokens('BanRoomUser');
  assert.strictEqual(removed, 2, 'revokeUserRoomAccessTokens 应删除该用户全部房票');
  assert.strictEqual(auth.ROOM_ACCESS_TOKENS.has(t1) || auth.ROOM_ACCESS_TOKENS.has(t2), false);
});

try { shared.users.closeStore(); } catch (_) {}
try { fs.rmSync(tmpDbDir, { recursive: true, force: true }); } catch (_) {}

console.log(`\n网络安全与反外挂单元测试完成: 通过 ${passed} 项\n`);
