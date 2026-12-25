/**
 * 攉龙防作弊单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');

function runWithMockTimeout(fn) {
  const origSetTimeout = global.setTimeout;
  const timers = [];
  global.setTimeout = (cb, ms) => {
    timers.push({ cb, ms });
    return timers.length;
  };
  try {
    fn(timers);
  } finally {
    global.setTimeout = origSetTimeout;
  }
}

function run(test) {
// ===================== 阶段 81 Task 2：防作弊（禁局内观战 / 正式局锁权重 / 同 IP 告警） =====================

const huolongIndex = require('../../../games/huolong/index');

function createHuolongIndexHarness() {
  const violations = [];
  const userMap = new Map();
  const app = { use() {}, get() {}, post() {} };
  const userStore = {
    normalizeDealWeight: (w) => Math.max(1, Math.floor(Number(w) || 1)),
    normalizeTheme: (t) => t || 'dark',
    normalizeCardStyle: (s) => s || 'classic',
    normalizeAvatar: () => 'spade_a',
    ensureUserPrefs: () => {},
    readUsers: () => [...userMap.values()],
    writeUsers: () => {},
    findUserByName: (name) => {
      const key = String(name || '').trim();
      return { users: null, user: userMap.get(key) || null, uname: key };
    },
    adjustUserScore: () => {},
    recordMatch: () => {},
    checkMatchAchievements: () => {},
    userIsVip: () => true
  };
  const security = { antiCheat: { recordViolation: (v) => violations.push(v) } };
  const auth = {
    requireWsSession: (ws) => (ws && ws._testSess) || null,
    touchWsSession: () => true
  };
  const instance = huolongIndex.attach(app, null, { auth, users: userStore, security });
  return { instance, userMap, violations };
}

function createFakeHuolongWs(instance, username, clientIp) {
  const sent = [];
  const handlers = new Map();
  const ws = {
    readyState: 1,
    _testSess: { username, token: `tok_${username}` },
    sent,
    on(event, cb) { handlers.set(event, cb); },
    emit(event, ...args) { const cb = handlers.get(event); if (cb) return cb(...args); },
    send(text) { try { sent.push(JSON.parse(text)); } catch (_) { sent.push(text); } },
    ping() {},
    terminate() {},
    close() {}
  };
  const req = { headers: {}, socket: { remoteAddress: clientIp || '198.51.100.10' }, url: '/ws/huolong' };
  instance.wss.emit('connection', ws, req);
  return ws;
}

test('防作弊：局内玩家同号观战本房间被拒，局外观众正常可观战', () => {
  const { instance } = createHuolongIndexHarness();
  try {
    const room = instance.rooms[1];
    room.status = 'playing';
    room.isPrivate = false;
    room.allowSpectate = true;
    const inRoomWs = createFakeHuolongWs(instance, 'SpecPlayer', '203.0.113.5');
    room.players = [
      { name: 'SpecPlayer', position: 'bottom', isBot: false, ws: inRoomWs, hand: [], ready: false, playerId: 'sp1' },
      { name: 'Other1', position: 'right', isBot: false, ws: null, hand: [], ready: false },
      { name: 'Other2', position: 'top', isBot: false, ws: null, hand: [], ready: false },
      { name: 'Bot1', position: 'left', isBot: true, ws: null, hand: [], ready: true }
    ];
    room.gameState = {
      phase: 'playing', bankerIndex: -1, currentTurn: 0, trumpSuit: 'spade',
      currentLevel: '3', idleScore: 0, bottomCards: [], roundPlays: []
    };

    inRoomWs.emit('message', JSON.stringify({ type: 'spectateRoom', roomId: 1 }));
    const errMsg = inRoomWs.sent.find(m => m && m.type === 'error');
    assert.ok(errMsg && String(errMsg.message).includes('对局中的玩家不可观战'), '局内玩家同号观战应收到拒绝提示');
    assert.ok(!inRoomWs.isSpectator, '局内玩家不应被标记为观战者');
    assert.ok(!(room.spectators || []).some(s => s && s.name === 'SpecPlayer'), '局内玩家不应进入观战席');

    const outsiderWs = createFakeHuolongWs(instance, 'Outsider', '203.0.113.9');
    outsiderWs.emit('message', JSON.stringify({ type: 'spectateRoom', roomId: 1 }));
    assert.ok(outsiderWs.sent.some(m => m && m.type === 'spectating'), '局外观众应正常收到 spectating');
    assert.ok(Array.isArray(room.spectators) && room.spectators.some(s => s && s.name === 'Outsider'), '局外观众应进入观战席');
  } finally {
    try { instance.wss.close(); } catch (_) {}
  }
});

test('防作弊：4 真人局发牌权重强制锁 1，同 IP 同桌触发 huolong_same_ip_table 告警', () => {
  const { instance, userMap, violations } = createHuolongIndexHarness();
  const names = ['FourA', 'FourB', 'FourC', 'FourD'];
  names.forEach(n => userMap.set(n, { username: n, dealWeight: 7, score: 100 }));
  const room = instance.rooms[2];
  const sockets = names.map((n, i) => {
    const ip = i < 2 ? '203.0.113.77' : `203.0.113.${100 + i}`;
    return createFakeHuolongWs(instance, n, ip);
  });
  room.players = names.map((n, i) => ({
    name: n,
    position: ['bottom', 'right', 'top', 'left'][i],
    isBot: false,
    ws: sockets[i],
    hand: [],
    ready: false,
    autoPlay: false,
    playerId: `fp${i + 1}`
  }));
  sockets.forEach((ws, i) => {
    ws.playerId = `fp${i + 1}`;
    ws.roomId = 2;
    ws.playerName = names[i];
  });
  try {
    runWithMockTimeout((timers) => {
      sockets.forEach(ws => ws.emit('message', JSON.stringify({ type: 'ready' })));
      const startTimer = timers.find(t => t.ms === 1000);
      assert.ok(startTimer, '4 人全员准备后应调度 startGame');
      startTimer.cb();
    });
    assert.strictEqual(room.status, 'playing', '4 真人全员准备后应正常开局');
    room.players.forEach(p => assert.strictEqual(p.dealWeight, 1, '4 真人正式局发牌权重必须锁 1'));
    assert.strictEqual(userMap.get('FourA').dealWeight, 7, '用户持久化 dealWeight 不应被本局锁权重改动');
    const alert = violations.find(v => v && v.type === 'huolong_same_ip_table');
    assert.ok(alert, '同 IP 同桌应触发告警');
    assert.strictEqual(alert.game, 'huolong');
    assert.strictEqual(alert.detail, '房间 2 存在同 IP 多人同桌');
    assert.strictEqual(alert.username.split(',').sort().join(','), 'FourA,FourB');
  } finally {
    if (room.gameState && room.gameState.dealTimer) clearInterval(room.gameState.dealTimer);
    try { instance.wss.close(); } catch (_) {}
  }
});

test('防作弊：2 真人 + 2 机器人同 IP 同桌也触发 huolong_same_ip_table，且练习局不锁 dealWeight=1', () => {
  const { instance, userMap, violations } = createHuolongIndexHarness();
  const names = ['TwoA', 'TwoB'];
  names.forEach(n => userMap.set(n, { username: n, dealWeight: 7, score: 100 }));
  const room = instance.rooms[3];
  const sockets = names.map(n => createFakeHuolongWs(instance, n, '203.0.113.88'));
  room.players = [
    { name: 'TwoA', position: 'bottom', isBot: false, ws: sockets[0], hand: [], ready: false, autoPlay: false, playerId: 'tp1' },
    { name: 'TwoB', position: 'right', isBot: false, ws: sockets[1], hand: [], ready: false, autoPlay: false, playerId: 'tp2' },
    { name: 'BotX', position: 'top', isBot: true, ws: null, hand: [], ready: true, autoPlay: true, playerId: 'bot_x' },
    { name: 'BotY', position: 'left', isBot: true, ws: null, hand: [], ready: true, autoPlay: true, playerId: 'bot_y' }
  ];
  sockets.forEach((ws, i) => {
    ws.playerId = `tp${i + 1}`;
    ws.roomId = 3;
    ws.playerName = names[i];
  });
  try {
    runWithMockTimeout((timers) => {
      sockets.forEach(ws => ws.emit('message', JSON.stringify({ type: 'ready' })));
      const startTimer = timers.find(t => t.ms === 1000);
      assert.ok(startTimer, '2 真人 + 2 机器人全员准备后应调度 startGame');
      startTimer.cb();
    });
    assert.strictEqual(room.status, 'playing', '2 真人 + 2 机器人全员准备后应正常开局');
    const alert = violations.find(v => v && v.type === 'huolong_same_ip_table');
    assert.ok(alert, '2 真人 + 2 机器人同桌同 IP 也应触发 huolong_same_ip_table 告警');
    assert.strictEqual(alert.game, 'huolong');
    assert.strictEqual(alert.detail, '房间 3 存在同 IP 多人同桌');
    assert.strictEqual(alert.username.split(',').sort().join(','), 'TwoA,TwoB');
    assert.strictEqual(room.players[0].dealWeight, 7, '练习局不强制锁 dealWeight=1');
    assert.strictEqual(room.players[1].dealWeight, 7, '练习局不强制锁 dealWeight=1');
  } finally {
    if (room.gameState && room.gameState.dealTimer) clearInterval(room.gameState.dealTimer);
    try { instance.wss.close(); } catch (_) {}
  }
});

}

module.exports = { run };
