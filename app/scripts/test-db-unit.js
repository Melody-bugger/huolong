/**
 * SQLite 存储层（app/shared/db.js）独立单元测试
 * 使用隔离临时数据库，跑完自动关闭并清理 .db / -wal / -shm
 * 用法：node app/scripts/test-db-unit.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createSqliteStore } = require('../shared/db');

const ROOT = path.join(__dirname, '..', '..');
const TMP_DB = path.join(ROOT, 'data', `test-db-unit-${Date.now()}.db`);

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      if (fs.existsSync(dbPath + suffix)) fs.unlinkSync(dbPath + suffix);
    } catch (_) {}
  }
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

const store = createSqliteStore({ dbFile: TMP_DB });

try {
  console.log('\n=== SQLite 数据库层单元测试 ===');

  test('用户写入、精确查询与邮箱大小写归一化查重', () => {
    store.upsertUser({
      username: 'Alice',
      email: 'Alice@Example.COM',
      passwordHash: '$2a$10$hash',
      createdAt: '2026-12-01T00:00:00.000Z',
      score: 100
    });
    const u = store.getUserByName('Alice');
    assert.ok(u && u.username === 'Alice');
    assert.strictEqual(u.email, 'Alice@Example.COM');
    assert.strictEqual(u.score, 100);
    assert.strictEqual(u.role, 'user');
    assert.strictEqual(u.vip, false);

    const byEmail = store.getUserByEmail('ALICE@example.com');
    assert.ok(byEmail && byEmail.username === 'Alice');
  });

  test('updateUserFields 按列原子更新不覆盖并发积分变化', () => {
    store.adjustScoreAtomic('Alice', 25);
    store.updateUserFields('Alice', { theme: 'eye', cardStyle: 'dora2', vip: true, role: 'admin' });
    const u = store.getUserByName('Alice');
    assert.strictEqual(u.score, 125);
    assert.strictEqual(u.theme, 'eye');
    assert.strictEqual(u.cardStyle, 'dora2');
    assert.strictEqual(u.vip, true);
    assert.strictEqual(u.role, 'admin');
  });

  test('会话保存、续期、过期清理与按用户踢线', () => {
    const now = Date.now();
    store.saveSession('tok_a1', 'Alice', now - 10000, now - 5000);
    store.saveSession('tok_a2', 'Alice', now - 2000, now - 1000);
    store.saveSession('tok_old', 'Bob', now - 999999, now - 999999);

    const s1 = store.getSession('tok_a1');
    assert.ok(s1 && s1.username === 'Alice');

    store.touchSession('tok_a1', now);
    assert.strictEqual(store.getSession('tok_a1').lastSeenAt, now);

    store.pruneSessions(now - 500000);
    assert.strictEqual(store.getSession('tok_old'), null);

    store.deleteSessionsByUsername('Alice');
    assert.strictEqual(store.getSession('tok_a1'), null);
    assert.strictEqual(store.getSession('tok_a2'), null);
  });

  test('每日签到：7日循环阶梯奖励、断签重置与同日重复拦截', () => {
    store.upsertUser({ username: 'CheckinUser', email: 'c@test.com', passwordHash: 'x', score: 0 });
    const expected = [5, 8, 10, 12, 15, 20, 30];
    const dates = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'];

    let total = 0;
    for (let i = 0; i < 7; i++) {
      const y = i === 0 ? '' : dates[i - 1];
      const r = store.performDailyCheckin('CheckinUser', dates[i], y);
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.streak, i + 1);
      assert.strictEqual(r.bonus, expected[i]);
      total += expected[i];
      assert.strictEqual(r.score, total);
    }

    // 第 8 天连签应循环回 +5
    const day8 = store.performDailyCheckin('CheckinUser', '2026-12-08', '2026-12-07');
    assert.strictEqual(day8.ok, true);
    assert.strictEqual(day8.streak, 8);
    assert.strictEqual(day8.bonus, 5);

    // 同日重复签到必须拦截
    const dup = store.performDailyCheckin('CheckinUser', '2026-12-08', '2026-12-07');
    assert.strictEqual(dup.ok, false);
    assert.strictEqual(dup.alreadyCheckedIn, true);
    assert.strictEqual(store.getUserByName('CheckinUser').score, total + 5);

    // 断签后（2026-12-10 昨天是 2026-12-09 无记录）重置回 streak=1
    const reset = store.performDailyCheckin('CheckinUser', '2026-12-10', '2026-12-09');
    assert.strictEqual(reset.ok, true);
    assert.strictEqual(reset.streak, 1);
    assert.strictEqual(reset.bonus, 5);
  });

  test('战绩写入、按游戏筛选、非法游戏参数降级与棋谱详情', () => {
    const nowIso = new Date().toISOString();
    const id1 = store.addMatchRecord({
      game: 'gomoku',
      roomId: 1,
      winner: 'Alice',
      players: [{ name: 'Alice', position: 'black', isBot: false }, { name: 'Bob', position: 'white', isBot: false }],
      scoreChanges: { Alice: 10, Bob: -10 },
      moves: { v: 1, boardSize: 15, moves: [[7, 7, 1], [7, 8, 2]] },
      endedAt: nowIso
    });
    store.addMatchRecord({
      game: 'huolong',
      roomId: 2,
      winner: 'banker',
      players: [{ name: 'Alice', position: 'bottom', isBot: false }],
      scoreChanges: { Alice: 20 },
      endedAt: nowIso
    });

    const all = store.getRecentRecordsForUser('Alice', 30);
    assert.strictEqual(all.length, 2);

    const onlyGomoku = store.getRecentRecordsForUser('Alice', 30, 'gomoku');
    assert.strictEqual(onlyGomoku.length, 1);
    assert.strictEqual(onlyGomoku[0].game, 'gomoku');
    assert.strictEqual(onlyGomoku[0].hasReplay, true);
    assert.strictEqual(onlyGomoku[0].moveCount, 2);

    const invalidFallback = store.getRecentRecordsForUser('Alice', 30, 'bad_game');
    assert.strictEqual(invalidFallback.length, 2);

    const detail = store.getMatchRecordById(id1);
    assert.ok(detail && detail.replay && detail.replay.moves.length === 2);

    // Stage 93 攉龙 v1 复盘格式（version=1, tricks, initialHands）
    const hlId = store.addMatchRecord({
      game: 'huolong',
      roomId: 93,
      winner: 'banker',
      players: [
        { name: 'HlRecUser', position: 'bottom', isBot: false },
        { name: 'Bob', position: 'right', isBot: false }
      ],
      scoreChanges: { HlRecUser: 10, Bob: -10 },
      moves: {
        version: 1,
        players: [],
        bankerSeat: 0,
        trumpSuit: 'spade',
        trumpRank: '3',
        bottomCards: [],
        initialHands: [[], [], [], []],
        tricks: [
          { index: 0, leader: 0, plays: [], winner: 0, trickPoints: 0, idleScoreAfter: 0 },
          { index: 1, leader: 0, plays: [], winner: 1, trickPoints: 10, idleScoreAfter: 10 }
        ],
        settlement: { idleScore: 10, bottomPoints: 0, bottomMult: 1, bankerWin: true, levelDelta: 1 }
      },
      endedAt: nowIso
    });
    const hlRecs = store.getRecentRecordsForUser('HlRecUser', 10, 'huolong');
    assert.strictEqual(hlRecs.length, 1);
    assert.strictEqual(hlRecs[0].id, hlId);
    assert.strictEqual(hlRecs[0].hasReplay, true, 'Stage 93 攉龙复盘应返回 hasReplay=true');
    assert.strictEqual(hlRecs[0].moveCount, 2, 'Stage 93 攉龙复盘 moveCount 应等于 tricks.length');
  });

  test('总榜与周榜排序及自动过滤已封禁账号', () => {
    store.upsertUser({ username: 'BannedPro', email: 'ban@test.com', passwordHash: 'x', score: 9999, banned: true });
    store.upsertUser({ username: 'Bob', email: 'bob@test.com', passwordHash: 'x', score: 50 });

    const allBoard = store.getLeaderboard(50);
    assert.ok(!allBoard.some(u => u.username === 'BannedPro'), '总榜必须过滤已封禁用户');
    assert.strictEqual(allBoard[0].username, 'Alice');

    const weekBoard = store.getWeeklyLeaderboard(50, 7);
    assert.ok(!weekBoard.some(u => u.username === 'BannedPro'), '周榜必须过滤已封禁用户');
    assert.ok(weekBoard.some(u => u.username === 'Alice' && u.weekScore === 30));
  });

  test('全站配置 site_settings 与玩家反馈 feedbacks 存取', () => {
    store.setSetting('announcement', JSON.stringify({ enabled: true, text: '测试公告' }), 'Alice');
    const ann = store.getSetting('announcement');
    assert.ok(ann && ann.updatedBy === 'Alice' && ann.value.includes('测试公告'));

    const fid = store.addFeedback({
      username: 'Alice',
      email: 'alice@example.com',
      message: '反馈测试内容',
      images: ['/uploads/a.png'],
      ua: 'UnitTest'
    });
    assert.ok(fid > 0);
    const list = store.getRecentFeedbacks(10);
    assert.ok(list.length === 1 && list[0].message === '反馈测试内容' && list[0].images[0] === '/uploads/a.png');
  });

  test('searchUsers 按 SQL 层过滤、截断及 LIKE 通配符安全转义', () => {
    store.upsertUser({ username: 'Wild_User%1', email: 'wild_1@example.com', passwordHash: 'x' });
    const allLim = store.searchUsers('', 2);
    assert.strictEqual(allLim.length, 2, '空关键词按 limit 截断');

    const byName = store.searchUsers('wild_user%', 10);
    assert.strictEqual(byName.length, 1, '% 与 _ 通配符转义后仅精确匹配目标账号');
    assert.strictEqual(byName[0].username, 'Wild_User%1');

    const byMail = store.searchUsers('alice@', 10);
    assert.ok(byMail.some(u => u.username === 'Alice'));
  });

  test('friends 表：发送/反向互加自动通过/拒绝/删除/每日20次上限与公开战绩摘要', () => {
    store.upsertUser({ username: 'FriA', email: 'fa@example.com', passwordHash: 'x', score: 100 });
    store.upsertUser({ username: 'FriB', email: 'fb@example.com', passwordHash: 'x', score: 80 });
    store.upsertUser({ username: 'FriC', email: 'fc@example.com', passwordHash: 'x', score: 50 });

    const selfReq = store.sendFriendRequest('FriA', 'FriA', '2026-12-19', 20);
    assert.strictEqual(selfReq.ok, false);
    assert.strictEqual(selfReq.code, 'self');

    const r1 = store.sendFriendRequest('FriA', 'FriB', '2026-12-19', 20);
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.autoAccepted, false);

    // 重复发送拦截
    const dup = store.sendFriendRequest('FriA', 'FriB', '2026-12-19', 20);
    assert.strictEqual(dup.ok, false);
    assert.strictEqual(dup.code, 'already_pending');

    // 反向发送自动互加
    const rev = store.sendFriendRequest('FriB', 'FriA', '2026-12-19', 20);
    assert.strictEqual(rev.ok, true);
    assert.strictEqual(rev.autoAccepted, true);
    assert.strictEqual(store.areFriends('FriA', 'FriB'), true);
    assert.strictEqual(store.areFriends('FriB', 'FriA'), true);

    // 拒绝流程
    assert.strictEqual(store.sendFriendRequest('FriA', 'FriC', '2026-12-19', 20).ok, true);
    assert.strictEqual(store.respondFriendRequest('FriC', 'FriA', false).ok, true);
    assert.strictEqual(store.areFriends('FriA', 'FriC'), false);

    // 删除好友
    assert.strictEqual(store.removeFriend('FriA', 'FriB').removed, true);
    assert.strictEqual(store.areFriends('FriA', 'FriB'), false);

    // 搜索通配符转义与公开摘要零隐私泄露
    const found = store.searchUsersForFriend('FriA', 'Fri%', 10);
    assert.strictEqual(found.length, 0);
    const sum = store.getFriendSummary('FriB');
    assert.ok(sum && sum.username === 'FriB' && !('email' in sum) && !('passwordHash' in sum));

    // 每日上限校验（limit=1 测试）
    const dayLimit = store.sendFriendRequest('FriB', 'FriC', '2026-12-20', 1);
    assert.strictEqual(dayLimit.ok, true);
    const over = store.sendFriendRequest('FriB', 'FriA', '2026-12-20', 1);
    assert.strictEqual(over.ok, false);
    assert.strictEqual(over.code, 'rate_limit');
  });

  test('users.avatar 持久化与 achievements 原子解锁防并发双发积分', () => {
    store.upsertUser({ username: 'AchUser', email: 'au@example.com', passwordHash: 'x', score: 0, avatar: 'dragon' });
    const u = store.getUserByName('AchUser');
    assert.strictEqual(u.avatar, 'dragon');
    assert.strictEqual(store.updateUserFields('AchUser', { avatar: 'spade_a' }), true);
    assert.strictEqual(store.getUserByName('AchUser').avatar, 'spade_a');

    const first = store.unlockAchievement('AchUser', 'win_1', 5);
    const second = store.unlockAchievement('AchUser', 'win_1', 5);
    assert.strictEqual(first.unlocked, true);
    assert.strictEqual(first.bonus, 5);
    assert.strictEqual(second.unlocked, false);
    assert.strictEqual(second.bonus, 0);
    assert.strictEqual(store.getUserByName('AchUser').score, 5, '成就奖励积分仅首次解锁时发放 1 次');
    const list = store.getUnlockedAchievements('AchUser');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].key, 'win_1');
    store.addMatchRecord({
      game: 'gomoku',
      roomId: 1,
      winner: 'AchUser',
      players: [{ name: 'AchUser', position: 0 }, { name: 'Bot', position: 1, isBot: true }],
      scoreChanges: { AchUser: 10 }
    });
    const weekBoard = store.getWeeklyLeaderboard(10, 7);
    const achEntry = weekBoard.find(r => r.username === 'AchUser');
    assert.ok(achEntry && achEntry.avatar === 'spade_a', '本周活跃榜应正确透传用户自定义 avatar');
  });

  console.log(`\nSQLite 数据库层单元测试完成: 通过 ${passed} 项\n`);
} finally {
  store.close();
  cleanupDbFiles(TMP_DB);
}
