/**
 * 攉龙结算模块（endRound/endGame/Stage93 单次写入）单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const { createSettlementHandlers } = require('../../../games/huolong/settlement');

function run(test) {
// ===================== 结算模块与边界补充单元测试 =====================

function createMockSettlementEnv() {
  const broadcasts = [];
  const scoreAdjustments = [];
  const recordedMatches = [];
  let clearedTurnTimerCount = 0;

  const handlers = createSettlementHandlers({
    GAME: 'huolong',
    userStore: {
      adjustUserScore(name, delta) { scoreAdjustments.push({ name, delta }); },
      recordMatch(rec) { recordedMatches.push(rec); }
    },
    broadcastToRoom(roomId, msg) { broadcasts.push({ roomId, msg }); },
    broadcastRoomList() {},
    mapPlayersForClient(room) {
      return room.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot }));
    },
    clearPlayTurnTimer() { clearedTurnTimerCount++; },
    schedulePlayTurnTimer() {},
    executeAutoPlay() {}
  });

  return { handlers, broadcasts, scoreAdjustments, recordedMatches, getClearedTurnTimers: () => clearedTurnTimerCount };
}

function createBaseRoom(opts = {}) {
  return {
    status: 'playing',
    players: [
      { name: 'P_bottom', position: 'bottom', isBot: false, autoPlay: false, hand: opts.hand || [{ id: 'dummy', suit: 'club', value: '4' }] },
      { name: 'P_right', position: 'right', isBot: false, autoPlay: false, hand: [{ id: 'd2', suit: 'club', value: '6' }] },
      { name: 'P_top', position: 'top', isBot: false, autoPlay: false, hand: [{ id: 'd3', suit: 'club', value: '7' }] },
      { name: 'P_left', position: 'left', isBot: true, autoPlay: false, hand: [{ id: 'd4', suit: 'club', value: '8' }] }
    ],
    persistent: {
      scores: [0, 0],
      teamLevels: ['3', '3'],
      bankerIndex: 0,
      isFirstGame: true,
      trumpSuit: 'spade'
    },
    gameState: {
      phase: 'playing',
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerIndex: 0,
      currentTurn: 0,
      idleScore: 0,
      roundPlays: [],
      bottomCards: [
        { id: 'b1', suit: 'club', value: '4', isJoker: false },
        { id: 'b2', suit: 'club', value: '6', isJoker: false },
        { id: 'b3', suit: 'club', value: '7', isJoker: false },
        { id: 'b4', suit: 'club', value: '8', isJoker: false },
        { id: 'b5', suit: 'club', value: '9', isJoker: false },
        { id: 'b6', suit: 'diamond', value: '4', isJoker: false }
      ]
    }
  };
}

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

test('getSuitForNthJoker 与底牌可见性边界', () => {
  const p = {
    hand: [
      { id: 'j1', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
      { id: 'j2', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
      { id: 'h8', suit: 'heart', value: '8', isJoker: false },
      { id: 'j3', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
      { id: 'd9', suit: 'diamond', value: '9', isJoker: false }
    ]
  };
  assert.strictEqual(rules.getSuitForNthJoker(p, 1), 'heart');
  assert.strictEqual(rules.getSuitForNthJoker(p, 2), 'diamond');

  const allJoker = { hand: [{ id: 'j0', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }] };
  assert.strictEqual(rules.getSuitForNthJoker(allJoker, 1), 'spade');

  const gsNoBig = {
    bankerIndex: 1,
    bottomCards: [{ id: 'c4', suit: 'club', value: '4', isJoker: false }]
  };
  assert.strictEqual(rules.bottomCardsClientPayload(gsNoBig, 0).bottomVisible, false);
  assert.strictEqual(rules.bottomCardsClientPayload(gsNoBig, 0).peekBottomCards, null);
  assert.strictEqual(rules.bottomCardsClientPayload(gsNoBig, 1).bottomVisible, true);

  const gsWithBig = {
    bankerIndex: 1,
    bottomCards: [{ id: 'bj', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }]
  };
  assert.strictEqual(rules.bottomCardsClientPayload(gsWithBig, 0).bottomVisible, true);
  assert.strictEqual(rules.bottomCardsClientPayload(gsWithBig, 0).bottomHasBigJoker, true);
});

test('endRound：副牌同花色压制 vs 异花色垫牌不赢 & 分牌累加', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.roundPlays = [
    { playerIndex: 0, playerName: 'P_bottom', position: 'bottom', cards: [{ id: 'h9', suit: 'heart', value: '9' }] },
    { playerIndex: 1, playerName: 'P_right', position: 'right', cards: [{ id: 'cA', suit: 'club', value: 'A' }] },
    { playerIndex: 2, playerName: 'P_top', position: 'top', cards: [{ id: 'h10', suit: 'heart', value: '10' }] },
    { playerIndex: 3, playerName: 'P_left', position: 'left', cards: [{ id: 'dK', suit: 'diamond', value: 'K' }] }
  ];
  runWithMockTimeout(() => {
    env.handlers.endRound(room, 1);
  });
  const roundMsg = env.broadcasts.find(b => b.msg.type === 'roundEnd')?.msg;
  assert.ok(roundMsg);
  assert.strictEqual(roundMsg.winner, 2); // 红桃10赢过红桃9，梅花A/方块K不竞争
  assert.strictEqual(roundMsg.roundScore, 20); // 10 + K = 20分
  assert.strictEqual(roundMsg.idleScore, 0); // P_top(2) 是庄家队友
});

test('endRound：闲家主牌毙牌成功并累计闲家得分', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.roundPlays = [
    { playerIndex: 0, playerName: 'P_bottom', position: 'bottom', cards: [{ id: 'hA', suit: 'heart', value: 'A' }] },
    { playerIndex: 1, playerName: 'P_right', position: 'right', cards: [{ id: 's4', suit: 'spade', value: '4' }] },
    { playerIndex: 2, playerName: 'P_top', position: 'top', cards: [{ id: 'h5', suit: 'heart', value: '5' }] },
    { playerIndex: 3, playerName: 'P_left', position: 'left', cards: [{ id: 's8', suit: 'spade', value: '8' }] }
  ];
  runWithMockTimeout(() => {
    env.handlers.endRound(room, 1);
  });
  const roundMsg = env.broadcasts.find(b => b.msg.type === 'roundEnd')?.msg;
  assert.strictEqual(roundMsg.winner, 3); // 黑桃8主牌大过黑桃4
  assert.strictEqual(roundMsg.roundScore, 5);
  assert.strictEqual(roundMsg.idleScore, 5);
  assert.strictEqual(roundMsg.winnerIsBankerTeam, false);
});

test('endRound：同牌力先出者胜 & 首出对子时混杂两张不赢', () => {
  const env1 = createMockSettlementEnv();
  const room1 = createBaseRoom();
  room1.gameState.roundPlays = [
    { playerIndex: 0, playerName: 'P_bottom', position: 'bottom', cards: [{ id: '0sA', suit: 'spade', value: 'A' }] },
    { playerIndex: 1, playerName: 'P_right', position: 'right', cards: [{ id: '1sA', suit: 'spade', value: 'A' }] },
    { playerIndex: 2, playerName: 'P_top', position: 'top', cards: [{ id: 's4', suit: 'spade', value: '4' }] },
    { playerIndex: 3, playerName: 'P_left', position: 'left', cards: [{ id: 's5', suit: 'spade', value: '5' }] }
  ];
  runWithMockTimeout(() => { env1.handlers.endRound(room1, 1); });
  assert.strictEqual(env1.broadcasts.find(b => b.msg.type === 'roundEnd').msg.winner, 0);

  const env2 = createMockSettlementEnv();
  const room2 = createBaseRoom();
  room2.gameState.roundPlays = [
    { playerIndex: 0, playerName: 'P_bottom', position: 'bottom', cards: [{ id: 'h8a', suit: 'heart', value: '8' }, { id: 'h8b', suit: 'heart', value: '8' }] },
    { playerIndex: 1, playerName: 'P_right', position: 'right', cards: [{ id: 's9', suit: 'spade', value: '9' }, { id: 'sJ', suit: 'spade', value: 'J' }] },
    { playerIndex: 2, playerName: 'P_top', position: 'top', cards: [{ id: 'h4', suit: 'heart', value: '4' }, { id: 'h6', suit: 'heart', value: '6' }] },
    { playerIndex: 3, playerName: 'P_left', position: 'left', cards: [{ id: 's7a', suit: 'spade', value: '7' }, { id: 's7b', suit: 'spade', value: '7' }] }
  ];
  runWithMockTimeout(() => { env2.handlers.endRound(room2, 1); });
  assert.strictEqual(env2.broadcasts.find(b => b.msg.type === 'roundEnd').msg.winner, 3);
});

test('endGame：闲家0分触发庄家打通（含AI补位视为练习局，不调 adjustUserScore）', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.currentTurn = 0; // 庄家保底
  room.gameState.idleScore = 0;
  env.handlers.endGame(room, 2);

  const msg = env.broadcasts.find(b => b.msg.type === 'gameEnd')?.msg;
  assert.ok(msg);
  assert.strictEqual(msg.isBlowout, true);
  assert.strictEqual(msg.result, 'banker');
  assert.strictEqual(msg.levelUp, 0);
  assert.strictEqual(msg.nextBankerIndex, 2);
  assert.deepStrictEqual(room.persistent.scores, [100, -100]);
  assert.strictEqual(env.getClearedTurnTimers(), 1);
  // 3 真人 + 1 机器人 = 练习局：不写库积分，recordMatch 标记 isPractice
  assert.strictEqual(env.scoreAdjustments.length, 0);
  assert.strictEqual(env.recordedMatches.length, 1);
  assert.strictEqual(env.recordedMatches[0].isPractice, true);
});

test('endGame：Stage 93 复盘单次写入 match_records、保留 scoreChanges/isPractice、清理内存且异常不中断结算', () => {
  const replayStore = require('../../../games/huolong/replay-store');

  // 1) 正常单次写入（4 真人局）
  const recorded = [];
  const broadcasts = [];
  const adjustments = [];
  const handlers = createSettlementHandlers({
    GAME: 'huolong',
    replayStore,
    userStore: {
      adjustUserScore(name, delta) { adjustments.push({ name, delta }); },
      recordMatch(rec) { recorded.push(rec); return 9301; },
      addMatchRecord() { throw new Error('不应双写调用 addMatchRecord'); }
    },
    broadcastToRoom(roomId, msg) { broadcasts.push({ roomId, msg }); },
    broadcastRoomList() {},
    mapPlayersForClient(room) {
      return room.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot }));
    },
    clearPlayTurnTimer() {},
    schedulePlayTurnTimer() {},
    executeAutoPlay() {}
  });
  const room = createBaseRoom();
  room.players.forEach(p => { p.isBot = false; });
  room.gameState.currentTurn = 0;
  room.gameState.idleScore = 0;
  const replayRecord = replayStore.createMatchRecord({
    players: room.players.map((p, idx) => ({ seat: idx, name: p.name, isBot: false })),
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '3',
    bottomCards: [{ suit: 'club', value: '4' }],
    initialHands: [[], [], [], []],
    roomId: 93
  });
  replayStore.appendTrick(replayRecord, {
    index: 0,
    leader: 0,
    plays: [{ seat: 0, cards: [{ suit: 'spade', value: 'A' }] }],
    winner: 0,
    trickPoints: 0,
    idleScoreAfter: 0
  });
  room.gameState._replayRecord = replayRecord;

  handlers.endGame(room, 93);
  assert.strictEqual(recorded.length, 1, '同一局攉龙 endGame 只应写入 1 条 match_records');
  assert.strictEqual(recorded[0].isPractice, false, '应保留真实 isPractice');
  assert.strictEqual(recorded[0].scoreChanges.P_bottom, 100, '应保留真实 scoreChanges');
  assert.strictEqual(recorded[0].scoreChanges.P_right, -100, '应保留真实负向 scoreChanges');
  assert.strictEqual(recorded[0].moves && recorded[0].moves.version, 1, 'moves 应为 Stage 93 v1 复盘');
  assert.ok(Array.isArray(recorded[0].moves.tricks) && recorded[0].moves.tricks.length === 1, '应包含 tricks');
  assert.ok(Array.isArray(recorded[0].moves.initialHands) && recorded[0].moves.initialHands.length === 4, '应包含 initialHands');
  assert.ok(Array.isArray(recorded[0].moves.bottomCards), '应包含 bottomCards');
  assert.ok(recorded[0].moves.settlement && recorded[0].moves.settlement.bankerWin === true, '应包含 settlement');
  assert.strictEqual(replayRecord._replayData, undefined, '落库后必须清理 _replayData 防止内存泄漏');
  const endMsg = broadcasts.find(b => b.msg.type === 'gameEnd');
  assert.ok(endMsg && endMsg.msg.replayId === 9301, 'gameEnd.replayId 应为单次写入返回的 matchId');

  // 2) 写入异常时只打日志、不中断结算且依然清理 _replayData
  const errBroadcasts = [];
  const errHandlers = createSettlementHandlers({
    GAME: 'huolong',
    replayStore,
    userStore: {
      adjustUserScore() {},
      recordMatch() { throw new Error('模拟落库故障'); }
    },
    broadcastToRoom(roomId, msg) { errBroadcasts.push({ roomId, msg }); },
    broadcastRoomList() {},
    mapPlayersForClient(r) {
      return r.players.map(p => ({ name: p.name, position: p.position, isBot: !!p.isBot }));
    },
    clearPlayTurnTimer() {},
    schedulePlayTurnTimer() {},
    executeAutoPlay() {}
  });
  const errRoom = createBaseRoom();
  const errRecord = replayStore.createMatchRecord({
    players: errRoom.players.map((p, idx) => ({ seat: idx, name: p.name, isBot: !!p.isBot })),
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '3',
    bottomCards: [],
    initialHands: [[], [], [], []],
    roomId: 94
  });
  errRoom.gameState._replayRecord = errRecord;
  const origErr = console.error;
  console.error = () => {};
  try {
    errHandlers.endGame(errRoom, 94);
  } finally {
    console.error = origErr;
  }
  assert.strictEqual(errRecord._replayData, undefined, '落库异常时也必须清理 _replayData');
  const errEndMsg = errBroadcasts.find(b => b.msg.type === 'gameEnd');
  assert.ok(errEndMsg && errEndMsg.msg.replayId === null, '落库异常时仍应正常广播 gameEnd 且 replayId 为 null');
});

test('endGame：1 真人 + 3 机器人练习局不调 adjustUserScore；4 真人正常计分', () => {
  const envPractice = createMockSettlementEnv();
  const practiceRoom = createBaseRoom();
  practiceRoom.players.forEach((p, idx) => { p.isBot = idx !== 0; });
  practiceRoom.gameState.currentTurn = 0;
  practiceRoom.gameState.idleScore = 0;
  envPractice.handlers.endGame(practiceRoom, 20);
  assert.strictEqual(envPractice.scoreAdjustments.length, 0, '1真人+3机器人结算不得调用 adjustUserScore');
  assert.strictEqual(envPractice.recordedMatches.length, 1);
  assert.strictEqual(envPractice.recordedMatches[0].isPractice, true, '练习局 recordMatch 应附 isPractice=true');

  const envReal = createMockSettlementEnv();
  const realRoom = createBaseRoom();
  realRoom.players.forEach(p => { p.isBot = false; });
  realRoom.gameState.currentTurn = 0;
  realRoom.gameState.idleScore = 0;
  envReal.handlers.endGame(realRoom, 21);
  assert.strictEqual(envReal.scoreAdjustments.length, 4, '4真人结算应正常调用 adjustUserScore');
  assert.strictEqual(envReal.scoreAdjustments.find(x => x.name === 'P_bottom').delta, 100);
  assert.strictEqual(envReal.scoreAdjustments.find(x => x.name === 'P_top').delta, 100);
  assert.strictEqual(envReal.scoreAdjustments.find(x => x.name === 'P_right').delta, -100);
  assert.strictEqual(envReal.scoreAdjustments.find(x => x.name === 'P_left').delta, -100);
  assert.strictEqual(envReal.recordedMatches.length, 1);
  assert.strictEqual(envReal.recordedMatches[0].isPractice, false, '4真人局 recordMatch 应附 isPractice=false');
});

test('endGame：闲家抠底得分翻进总分并含1张大王升3级', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.currentTurn = 1; // 闲家最后一墩胜出，触发抠底
  room.gameState.idleScore = 115;
  room.gameState.bottomCards = [
    { id: 'bj', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: 'c10', suit: 'club', value: '10', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c7', suit: 'club', value: '7', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false }
  ];
  env.handlers.endGame(room, 3);

  const msg = env.broadcasts.find(b => b.msg.type === 'gameEnd')?.msg;
  assert.strictEqual(msg.kouDi, true);
  assert.strictEqual(msg.idleScore, 125);
  assert.strictEqual(msg.result, 'idle');
  assert.strictEqual(msg.levelUp, 3);
  assert.strictEqual(room.persistent.teamLevels[1], '6'); // 3 升 3 级到 6
  assert.deepStrictEqual(room.persistent.scores, [-30, 30]);
});

test('endGame：底牌3大王抠底触发闲家打通', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.currentTurn = 3; // 闲家抠底
  room.gameState.idleScore = 130;
  room.gameState.bottomCards = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '2BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c7', suit: 'club', value: '7', isJoker: false }
  ];
  env.handlers.endGame(room, 4);

  const msg = env.broadcasts.find(b => b.msg.type === 'gameEnd')?.msg;
  assert.strictEqual(msg.isBlowout, true);
  assert.strictEqual(msg.result, 'idle');
  assert.deepStrictEqual(room.persistent.scores, [-100, 100]);
});

test('endGame：闲家>=120未抠底仅换庄不升级、不扣分', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.currentTurn = 2; // 庄家队友保底
  room.gameState.idleScore = 140;
  env.handlers.endGame(room, 5);

  const msg = env.broadcasts.find(b => b.msg.type === 'gameEnd')?.msg;
  assert.strictEqual(msg.kouDi, false);
  assert.strictEqual(msg.result, 'idle');
  assert.strictEqual(msg.levelUp, 0);
  assert.strictEqual(msg.nextBankerIndex, 1); // 换下家坐庄
  assert.strictEqual(env.scoreAdjustments.length, 0);
});

test('endGame：庄家保分<120但被抠底，队友坐庄不升级不扣分', () => {
  const env = createMockSettlementEnv();
  const room = createBaseRoom();
  room.gameState.currentTurn = 1; // 闲家抠底
  room.gameState.idleScore = 80;
  env.handlers.endGame(room, 6);

  const msg = env.broadcasts.find(b => b.msg.type === 'gameEnd')?.msg;
  assert.strictEqual(msg.kouDi, true);
  assert.strictEqual(msg.result, 'banker');
  assert.strictEqual(msg.levelUp, 0);
  assert.strictEqual(msg.nextBankerIndex, 2); // 庄家对家坐庄
  assert.strictEqual(env.scoreAdjustments.length, 0);
});

}

module.exports = { run };
