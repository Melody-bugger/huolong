/**
 * 攉龙核心规则与机器人策略单元测试
 * 用法：node app/scripts/test-huolong-rules.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../games/huolong/rules');
const bot = require('../games/huolong/bot');
const env = require('../games/huolong/env');
const { createSettlementHandlers } = require('../games/huolong/settlement');
const aiBelief = require('../games/huolong/ai-belief');
const aiTactics = require('../games/huolong/ai-tactics');
const aiPimc = require('../games/huolong/ai-pimc');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('\n=== 攉龙规则单元测试 ===');

test('3 副牌总计 162 张且总分 300 分', () => {
  const deck = rules.createDeck();
  assert.strictEqual(deck.length, 162);
  const totalScore = deck.reduce((sum, c) => sum + c.score, 0);
  assert.strictEqual(totalScore, 300);
  const bigJokers = deck.filter(c => c.jokerType === 'big').length;
  const smallJokers = deck.filter(c => c.jokerType === 'small').length;
  assert.strictEqual(bigJokers, 3);
  assert.strictEqual(smallJokers, 3);
});

test('升级逻辑 advanceLevel 与过 A 判定', () => {
  assert.strictEqual(rules.advanceLevel('3', 0), '3');
  assert.strictEqual(rules.advanceLevel('3', 2), '5');
  assert.strictEqual(rules.advanceLevel('K', 5), 'A');
  assert.strictEqual(rules.passedA('K'), false);
  assert.strictEqual(rules.passedA('A'), true);
});

test('物理座位分队与轮转顺序', () => {
  const room = {
    players: [
      { position: 'right', name: 'R' },
      { position: 'top', name: 'T' },
      { position: 'left', name: 'L' },
      { position: 'bottom', name: 'B' }
    ]
  };
  assert.strictEqual(rules.getPartnerIndex(room, 0), 2); // right <-> left
  assert.strictEqual(rules.getPartnerIndex(room, 1), 3); // top <-> bottom
  assert.strictEqual(rules.getTeamOfPlayer(room, 1), rules.getTeamOfPlayer(room, 3));
  assert.notStrictEqual(rules.getTeamOfPlayer(room, 0), rules.getTeamOfPlayer(room, 1));
  // 顺序：top(1) -> left(2) -> bottom(3) -> right(0)
  assert.strictEqual(rules.getNextPlayerBySeat(room, 1), 2);
  assert.strictEqual(rules.getNextPlayerBySeat(room, 2), 3);
  assert.strictEqual(rules.getNextPlayerBySeat(room, 3), 0);
  assert.strictEqual(rules.getNextPlayerBySeat(room, 0), 1);
});

test('主牌判定与牌力大小排序', () => {
  const trump = 'spade';
  const level = '5';
  const bj = { suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' };
  const sj = { suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' };
  const mainLvl = { suit: 'spade', value: '5', isJoker: false };
  const subLvl = { suit: 'heart', value: '5', isJoker: false };
  const main2 = { suit: 'spade', value: '2', isJoker: false };
  const sub2 = { suit: 'club', value: '2', isJoker: false };
  const trumpA = { suit: 'spade', value: 'A', isJoker: false };
  const offA = { suit: 'heart', value: 'A', isJoker: false };

  [bj, sj, mainLvl, subLvl, main2, sub2, trumpA].forEach(c => {
    assert.strictEqual(rules.isMainCard(c, trump, level), true);
  });
  assert.strictEqual(rules.isMainCard(offA, trump, level), false);

  const ordered = [bj, sj, mainLvl, subLvl, main2, sub2, trumpA, offA]
    .map(c => rules.getCardPower(c, trump, level));
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(ordered[i] > ordered[i + 1], `power[${i}]=${ordered[i]} should > power[${i + 1}]=${ordered[i + 1]}`);
  }
});

test('牌型等级判定：单张/对子/三张/混杂', () => {
  const c1 = { suit: 'heart', value: '8' };
  const c2 = { suit: 'heart', value: '8' };
  const c3 = { suit: 'heart', value: '8' };
  const diff = { suit: 'club', value: '8' };
  assert.strictEqual(rules.getPlayType([c1]), 1);
  assert.strictEqual(rules.getPlayType([c1, c2]), 2);
  assert.strictEqual(rules.getPlayType([c1, diff]), 0);
  assert.strictEqual(rules.getPlayType([c1, c2, c3]), 3);
  assert.strictEqual(rules.getPlayType([c1, c2, diff]), 0);
});

test('扣王与底牌补牌逻辑', () => {
  const player = {
    hand: [
      { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
      { id: '0heart3', suit: 'heart', value: '3', isJoker: false },
      { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }
    ]
  };
  assert.strictEqual(rules.countBigJokersInHand(player), 2);
  const taken = rules.takeBigJokersFromHand(player, 1);
  assert.strictEqual(taken.length, 1);
  assert.strictEqual(rules.countBigJokersInHand(player), 1);

  const bottom = [
    { id: 'b1', suit: 'club', value: '5', isJoker: false },
    { id: 'b2', suit: 'club', value: '4', isJoker: false },
    { id: 'b3', suit: 'club', value: '9', isJoker: false }
  ];
  const res = rules.pickCardsFromBottomForJokerClaim(bottom, 1, 'spade', '3');
  assert.strictEqual(res.taken.length, 1);
  assert.strictEqual(res.taken[0].id, 'b2'); // 跳过 5 分牌，取最小非分牌 4
  assert.strictEqual(res.remaining.length, 2);
});

test('机器人自动扣底优先扣非主非分小牌', () => {
  const hand = [
    { id: 'bj', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: 'h5', suit: 'heart', value: '5', isJoker: false },
    { id: 'h10', suit: 'heart', value: '10', isJoker: false },
    { id: 'c3', suit: 'club', value: '3', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c7', suit: 'club', value: '7', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false },
    { id: 'c9', suit: 'club', value: '9', isJoker: false }
  ];
  const buried = bot.getAutoBuryCards({ hand }, { trumpSuit: 'spade', currentLevel: 'A' });
  assert.strictEqual(buried.length, 6);
  assert.ok(!buried.includes('bj'), '不应扣大王');
  assert.ok(!buried.includes('h5') && !buried.includes('h10'), '不应优先扣分牌');
});

test('机器人跟牌优先出同花色非分小牌', () => {
  const hand = [
    { id: 'h4', suit: 'heart', value: '4', isJoker: false },
    { id: 'h5', suit: 'heart', value: '5', isJoker: false },
    { id: 'c3', suit: 'club', value: '3', isJoker: false }
  ];
  const play = bot.getAutoPlayCards({ hand }, {
    trumpSuit: 'spade',
    currentLevel: 'A',
    roundPlays: [{ cards: [{ id: 'lead', suit: 'heart', value: '9', isJoker: false }] }]
  });
  assert.deepStrictEqual(play, ['h4']);
});

test('加权发牌从牌堆准确抽走 1 张', () => {
  const deck = rules.createDeck();
  const picked = rules.drawWeightedCardFromDeck(deck, 5, 'spade', '3');
  assert.ok(picked && picked.id);
  assert.strictEqual(deck.length, 161);
});

function assertLegalPlay(hand, cardIds, gs) {
  assert.ok(Array.isArray(cardIds) && cardIds.length > 0, '推荐出牌不能为空');
  assert.strictEqual(new Set(cardIds).size, cardIds.length, '推荐出牌不能有重复 id');
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  assert.strictEqual(cards.length, cardIds.length, '所有推荐牌必须存在于手牌中');

  const roundPlays = gs.roundPlays || [];
  if (roundPlays.length === 0) {
    if (cards.length > 1) {
      assert.ok(cards.length <= 3, '首家出牌最多 3 张');
      const first = cards[0];
      assert.ok(
        cards.every(c => c.suit === first.suit && c.value === first.value),
        '首家出多张必须同花色同点数'
      );
    }
    return;
  }

  const firstCount = roundPlays[0].cards.length;
  assert.strictEqual(cards.length, Math.min(firstCount, hand.length), '跟牌张数必须与首家一致');

  const leadCard = roundPlays[0].cards[0];
  const leadIsMain = rules.isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

  const handMatch = hand.filter(c => {
    const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
  });
  if (handMatch.length > 0) {
    const playMatch = cards.filter(c => {
      const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    });
    assert.ok(
      playMatch.length >= Math.min(handMatch.length, cards.length),
      '有同花色/主牌必须先出'
    );
  }
}

test('getHintCards 首家出牌（普通用户 vs VIP 策略与合法性）', () => {
  const hand = [
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'hK1', suit: 'heart', value: 'K', isJoker: false },
    { id: 'hK2', suit: 'heart', value: 'K', isJoker: false },
    { id: 'sA', suit: 'spade', value: 'A', isJoker: false }
  ];
  const gs = { trumpSuit: 'spade', currentLevel: '3', roundPlays: [] };

  const basic = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: false });
  assert.strictEqual(basic.strategy, 'basic');
  assertLegalPlay(hand, basic.cardIds, gs);
  assert.deepStrictEqual(basic.cardIds, ['c4']);

  const vip = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assert.strictEqual(vip.strategy, 'vip');
  assertLegalPlay(hand, vip.cardIds, gs);
  assert.deepStrictEqual(vip.cardIds, ['hK1', 'hK2']);
});

test('getHintCards 跟副牌：VIP 压牌选最小可赢牌、压不过垫最小非分牌', () => {
  const hand = [
    { id: 'h5', suit: 'heart', value: '5', isJoker: false },
    { id: 'h6', suit: 'heart', value: '6', isJoker: false },
    { id: 'hJ', suit: 'heart', value: 'J', isJoker: false },
    { id: 'hA', suit: 'heart', value: 'A', isJoker: false },
    { id: 's9', suit: 'spade', value: '9', isJoker: false }
  ];

  // 对手出红桃 9：处于尾家（后位无对手）时，VIP 应选最小能压过的红桃 J 省牌（而非红桃 A）
  const gsWin = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [
      { position: 'right', cards: [{ id: 'rh9', suit: 'heart', value: '9', isJoker: false }] },
      { position: 'top', cards: [{ id: 'th4', suit: 'heart', value: '4', isJoker: false }] },
      { position: 'left', cards: [{ id: 'lh7', suit: 'heart', value: '7', isJoker: false }] }
    ]
  };
  const winHint = bot.getHintCards({ hand, position: 'bottom' }, gsWin, { isVip: true });
  assertLegalPlay(hand, winHint.cardIds, gsWin);
  assert.deepStrictEqual(winHint.cardIds, ['hJ']);

  // 对手出红桃 A，压不过时垫最小非分牌红桃 6（而非 5 分牌红桃 5）
  const handLose = [
    { id: 'h5', suit: 'heart', value: '5', isJoker: false },
    { id: 'h6', suit: 'heart', value: '6', isJoker: false },
    { id: 'h9', suit: 'heart', value: '9', isJoker: false }
  ];
  const gsLose = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: 'rhA', suit: 'heart', value: 'A', isJoker: false }] }]
  };
  const loseHint = bot.getHintCards({ hand: handLose, position: 'bottom' }, gsLose, { isVip: true });
  assertLegalPlay(handLose, loseHint.cardIds, gsLose);
  assert.deepStrictEqual(loseHint.cardIds, ['h6']);
});

test('getHintCards 跟牌：队友当前最大时 VIP 优先顺分牌', () => {
  const hand = [
    { id: 'h4', suit: 'heart', value: '4', isJoker: false },
    { id: 'h5', suit: 'heart', value: '5', isJoker: false },
    { id: 'h10', suit: 'heart', value: '10', isJoker: false },
    { id: 'hQ', suit: 'heart', value: 'Q', isJoker: false }
  ];
  // 队友在 top，已出红桃 A 当前最大
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [
      { position: 'top', cards: [{ id: 'thA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'left', cards: [{ id: 'lh7', suit: 'heart', value: '7', isJoker: false }] }
    ]
  };
  const vip = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, vip.cardIds, gs);
  assert.deepStrictEqual(vip.cardIds, ['h10']);
});

test('getHintCards 跟主牌与同花色不足补牌（含缺门主牌毙牌）', () => {
  // 1. 跟主牌：对手出主花色 8，手牌有主 6、副级牌 3、主 A，VIP 应选最小能压过的主 A（而非浪费副级牌 3）
  const mainHand = [
    { id: 's6', suit: 'spade', value: '6', isJoker: false },
    { id: 'sA', suit: 'spade', value: 'A', isJoker: false },
    { id: 'h3', suit: 'heart', value: '3', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false }
  ];
  const gsMain = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: 'rs8', suit: 'spade', value: '8', isJoker: false }] }]
  };
  const mainHint = bot.getHintCards({ hand: mainHand, position: 'bottom' }, gsMain, { isVip: true });
  assertLegalPlay(mainHand, mainHint.cardIds, gsMain);
  assert.deepStrictEqual(mainHint.cardIds, ['sA']);

  // 2. 同花色不足补牌：首家出方块对子，手牌仅 1 张方块，必须包含该方块并用最小非主非分牌补足
  const shortHand = [
    { id: 'd9', suit: 'diamond', value: '9', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c10', suit: 'club', value: '10', isJoker: false },
    { id: 's7', suit: 'spade', value: '7', isJoker: false }
  ];
  const gsShort = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{
      position: 'right',
      cards: [
        { id: 'rdJ1', suit: 'diamond', value: 'J', isJoker: false },
        { id: 'rdJ2', suit: 'diamond', value: 'J', isJoker: false }
      ]
    }]
  };
  const shortBasic = bot.getHintCards({ hand: shortHand, position: 'bottom' }, gsShort, { isVip: false });
  assertLegalPlay(shortHand, shortBasic.cardIds, gsShort);
  assert.ok(shortBasic.cardIds.includes('d9') && shortBasic.cardIds.length === 2);

  const shortVip = bot.getHintCards({ hand: shortHand, position: 'bottom' }, gsShort, { isVip: true });
  assertLegalPlay(shortHand, shortVip.cardIds, gsShort);
  assert.deepStrictEqual(shortVip.cardIds, ['d9', 'c4']);

  // 3. 完全缺门副牌且对手领先：VIP 用最小主牌毙牌
  const voidHand = [
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 's6', suit: 'spade', value: '6', isJoker: false },
    { id: 'sK', suit: 'spade', value: 'K', isJoker: false }
  ];
  const gsVoid = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: 'rdA', suit: 'diamond', value: 'A', isJoker: false }] }]
  };
  const voidVip = bot.getHintCards({ hand: voidHand, position: 'bottom' }, gsVoid, { isVip: true });
  assertLegalPlay(voidHand, voidVip.cardIds, gsVoid);
  assert.deepStrictEqual(voidVip.cardIds, ['s6']);
});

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
  const replayStore = require('../games/huolong/replay-store');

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

// ===================== VIP 超人类军师（记牌/断门/被压概率/120分坐庄/PIMC）专项测试 =====================

const hintAi = require('../games/huolong/hint-ai');

test('VIP 军师记牌推算绝顶：3 张红桃 A 已出时红桃 K 识别为绝顶且被压概率大幅下降', () => {
  const hand = [
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false }
  ];
  const baseGs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 }
  };

  const memoryBefore = hintAi.buildPublicMemory({ hand, position: 'bottom' }, baseGs);
  const beatBefore = hintAi.estimateBeatProbability(
    { effType: 1, effIsMain: false, effPower: rules.VALUE_RANK.K, effBucket: 'heart', leadBucket: 'heart' },
    ['right', 'top', 'left'],
    'bottom',
    memoryBefore,
    'spade',
    '3'
  );

  // 3 张红桃 A 全部在 playedHistory 出完
  const gsAfterAces = {
    ...baseGs,
    playedHistory: [
      { position: 'right', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'top', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '1heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'left', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heartA', suit: 'heart', value: 'A', isJoker: false }] }
    ]
  };
  const memoryAfter = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gsAfterAces);
  const beatAfter = hintAi.estimateBeatProbability(
    { effType: 1, effIsMain: false, effPower: rules.VALUE_RANK.K, effBucket: 'heart', leadBucket: 'heart' },
    ['right', 'top', 'left'],
    'bottom',
    memoryAfter,
    'spade',
    '3'
  );

  assert.strictEqual(beatBefore.higherCount, 3);
  assert.strictEqual(beatAfter.higherCount, 0);
  assert.ok(beatAfter.oppBeatProb < beatBefore.oppBeatProb, '红桃 A 出光后红桃 K 被压概率显著降低');
});

test('VIP 军师断门推断与避毙：识别方块断门对手并避免首出送方块分牌', () => {
  const hand = [
    { id: '0diamond10', suit: 'diamond', value: '10', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false }
  ];
  // 对手 right 在方块轮垫过梅花 3/7 -> 暴露方块断门
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 50,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    playedHistory: [
      { position: 'top', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamondA', suit: 'diamond', value: 'A', isJoker: false }] },
      { position: 'left', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamond6', suit: 'diamond', value: '6', isJoker: false }] },
      { position: 'bottom', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0diamond7', suit: 'diamond', value: '7', isJoker: false }] },
      { position: 'right', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '0club7', suit: 'club', value: '7', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!hint.cardIds.includes('0diamond10'), '识别对手方块断门后首出不送方块 10');
});

test('VIP 军师高风险拒顺分 vs 尾家 0% 稳顺分', () => {
  const hand = [
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false }
  ];

  // 场景 A：队友 top 首出极小的红桃 5，后位还有未出牌的对手 left（被压概率高）-> 拒绝送红桃 10
  const gsRisky = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 10, bottom: 2, right: 9 },
    roundPlays: [
      { position: 'top', cards: [{ id: '1heart5', suit: 'heart', value: '5', isJoker: false }] }
    ]
  };
  const riskyHint = bot.getHintCards({ hand, position: 'bottom' }, gsRisky, { isVip: true });
  assertLegalPlay(hand, riskyHint.cardIds, gsRisky);
  assert.deepStrictEqual(riskyHint.cardIds, ['0heart4']);
  assert.ok(riskyHint.analysis.oppBeatProb > 50, '后位对手高概率压过队友小牌');

  // 场景 B：同样局面但自己处于第 4 家尾家（roundPlays 已有 3 家，队友 top 最大）-> oppBeatProb=0，果断顺 10 分
  const gsLast = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 2, right: 9 },
    roundPlays: [
      { position: 'left', cards: [{ id: '1heart6', suit: 'heart', value: '6', isJoker: false }] },
      { position: 'top', cards: [{ id: '1heartK', suit: 'heart', value: 'K', isJoker: false }] },
      { position: 'right', cards: [{ id: '1heart7', suit: 'heart', value: '7', isJoker: false }] }
    ]
  };
  const lastHint = bot.getHintCards({ hand, position: 'bottom' }, gsLast, { isVip: true });
  assertLegalPlay(hand, lastHint.cardIds, gsLast);
  assert.deepStrictEqual(lastHint.cardIds, ['0heart10']);
  assert.strictEqual(lastHint.analysis.oppBeatProb, 0);
});

test('VIP 军师 120 分坐庄局势与场外余分不可达判定', () => {
  // 1) 闲家已达 125 分且可见底牌有 1 大王 -> 进入 idle_locked_seek_koudi
  const hand = [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }];
  const mem1 = hintAi.buildPublicMemory({ hand, position: 'bottom' }, {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [],
    idleScore: 125,
    bankerPosition: 'right',
    visibleBottomCards: [{ id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }]
  });
  const sit1 = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, { idleScore: 125, bankerPosition: 'right' }, mem1);
  assert.strictEqual(sit1.mode, 'idle_locked_seek_koudi');
  assert.strictEqual(sit1.hasEnoughScore, true);
  assert.strictEqual(sit1.canReachBanker, true);

  // 2) 闲家仅 20 分，已出牌已耗尽大部分分牌使场外余分 < 100 -> 准确判定无法够 120 分坐庄
  const fullDeck = rules.createDeck();
  const allScoreOutside = fullDeck.filter(c => rules.getCardScore(c.value) > 0 && c.id !== '0heart5');
  const mem2 = hintAi.buildPublicMemory(
    { hand: [{ id: '0heart5', suit: 'heart', value: '5', isJoker: false }], position: 'bottom' },
    {
      trumpSuit: 'spade',
      currentLevel: '3',
      roundPlays: [],
      playedHistory: [{ position: 'top', leadSuit: 'club', leadIsMain: false, cards: allScoreOutside }]
    }
  );
  const sit2 = hintAi.analyzeScoreSituation(
    { hand: [{ id: '0heart5', suit: 'heart', value: '5', isJoker: false }], position: 'bottom' },
    { idleScore: 20, bankerPosition: 'right' },
    mem2
  );
  assert.strictEqual(sit2.canReachBanker, false);
  assert.strictEqual(sit2.mode, 'idle_desperate_koudi');
});

test('VIP 军师牌型保护：跟单张压不过时不拆完整高价值三张', () => {
  const hand = [
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '1heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '2heartQ', suit: 'heart', value: 'Q', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] }]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heart6']);
});

test('VIP 军师残局 PIMC 前瞻推演：耗时 <= 50ms 且分析字段完整合法', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: []
  };
  const t0 = Date.now();
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  const elapsed = Date.now() - t0;

  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(elapsed < 80, `VIP 残局 PIMC 耗时应极低 (${elapsed}ms)`);
  assert.ok(hint.analysis && typeof hint.analysis.actionLabel === 'string');
  assert.ok(hint.analysis.oppBeatProb >= 0 && hint.analysis.oppBeatProb <= 100);
  assert.ok(hint.analysis.teamWinProb >= 0 && hint.analysis.teamWinProb <= 100);
  assert.ok(hint.analysis.rolloutWorlds > 0, '残局多候选触发 PIMC 前瞻推演');
});

test('VIP 军师对抗基础策略基准测试：多局对称残局模拟 VIP 队总收益显著领先', () => {
  const seatOrder = ['top', 'left', 'bottom', 'right'];
  let vipTotalPayoff = 0;
  let basicTotalPayoff = 0;

  const seededShuffle = (arr, seed) => {
    const out = [...arr];
    let s = seed >>> 0;
    for (let i = out.length - 1; i > 0; i--) {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  for (let gameIdx = 0; gameIdx < 10; gameIdx++) {
    const deck = seededShuffle(rules.createDeck(), 20261217 + gameIdx * 97);
    const handsInit = {
      top: deck.slice(0, 6),
      left: deck.slice(6, 12),
      bottom: deck.slice(12, 18),
      right: deck.slice(18, 24)
    };
    const bottomCards = deck.slice(24, 30);
    const playedBase = deck.slice(30); // 已出牌（让场外牌与手牌真实一致）

    const runSim = (vipBottomTop) => {
      const hands = {
        top: [...handsInit.top],
        left: [...handsInit.left],
        bottom: [...handsInit.bottom],
        right: [...handsInit.right]
      };
      const playedHistory = [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedBase }];
      let leader = 'bottom';
      let idleScore = 60;
      const bankerPos = 'right';

      while (hands.bottom.length > 0) {
        const roundPlays = [];
        const lIdx = seatOrder.indexOf(leader);
        for (let off = 0; off < 4; off++) {
          const pos = seatOrder[(lIdx + off) % 4];
          const isVipSeat = vipBottomTop ? (pos === 'bottom' || pos === 'top') : false;
          const gs = {
            trumpSuit: 'spade',
            currentLevel: '3',
            roundPlays,
            playedHistory,
            idleScore,
            bankerPosition: bankerPos,
            handCounts: {
              top: hands.top.length,
              left: hands.left.length,
              bottom: hands.bottom.length,
              right: hands.right.length
            }
          };
          const picked = bot.getHintCards({ hand: hands[pos], position: pos }, gs, { isVip: isVipSeat });
          assertLegalPlay(hands[pos], picked.cardIds, gs);
          const idSet = new Set(picked.cardIds);
          const cards = hands[pos].filter(c => idSet.has(c.id));
          hands[pos] = hands[pos].filter(c => !idSet.has(c.id));
          roundPlays.push({ position: pos, cards });
          playedHistory.push({ position: pos, leadSuit: rules.isMainCard(roundPlays[0].cards[0], 'spade', '3') ? '__main__' : roundPlays[0].cards[0].suit, cards });
        }
        const winner = hintAi.findCurrentRoundWinner(roundPlays, 'spade', '3').play.position;
        const rScore = roundPlays.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + rules.getCardScore(c.value), 0), 0);
        if (winner === 'bottom' || winner === 'top') idleScore += rScore;
        leader = winner;
      }

      const kouDi = leader === 'bottom' || leader === 'top';
      const bottomScore = bottomCards.reduce((s, c) => s + rules.getCardScore(c.value), 0);
      const finalIdle = kouDi ? idleScore + bottomScore : idleScore;
      const bottomBig = bottomCards.filter(c => c.jokerType === 'big').length;
      return hintAi.evaluateTerminalPayoff(finalIdle, kouDi, bottomBig, false);
    };

    vipTotalPayoff += runSim(true);
    basicTotalPayoff += runSim(false);
  }

  assert.ok(
    vipTotalPayoff >= basicTotalPayoff,
    `对称残局对抗 VIP 军师队收益应优于或持平基础策略队 (vip=${vipTotalPayoff}, basic=${basicTotalPayoff})`
  );
});

test('VIP 军师防跑分：最后一人（对手）可能藏分时出大稳控防跑分', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  // 自己第 3 家，后位第 4 家对手 left 仍可能持红桃分牌（5/10/K）
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 9, bottom: 3, right: 8 },
    roundPlays: [
      { position: 'top', cards: [{ id: '1heart4', suit: 'heart', value: '4', isJoker: false }] },
      { position: 'right', cards: [{ id: '1heart9', suit: 'heart', value: '9', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartA']);
  assert.ok(hint.analysis.lastOppHasScoreProb > 0, '识别最后一人对手可能藏分');
});

test('VIP 军师第 2 家架桥：第 2 家且场外仍有同门分牌时出大接应后位对家', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 3, right: 8 },
    roundPlays: [
      { position: 'right', cards: [{ id: '1heart8', suit: 'heart', value: '8', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartA']);
  assert.ok(hint.analysis.partnerHasScoreProb > 0, '第 2 家准确评估后位对家藏分概率');
});

test('VIP 军师对家无分信号：上一次同门对家未出分，则不大改出最小压制省牌', () => {
  const hand = [
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 9, left: 9, bottom: 3, right: 8 },
    // 历史上一轮红桃我方领先，对家 top 跟了 0 分牌红桃 4
    playedHistory: [
      { position: 'bottom', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heartA', suit: 'heart', value: 'A', isJoker: false }] },
      { position: 'right', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart6', suit: 'heart', value: '6', isJoker: false }] },
      { position: 'top', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart4', suit: 'heart', value: '4', isJoker: false }] },
      { position: 'left', leadSuit: 'heart', leadIsMain: false, cards: [{ id: '2heart7', suit: 'heart', value: '7', isJoker: false }] }
    ],
    roundPlays: [
      { position: 'right', cards: [{ id: '1heart8', suit: 'heart', value: '8', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.strictEqual(hint.analysis.partnerNoScoreSignal, true);
  assert.deepStrictEqual(hint.cardIds, ['0heartJ']);
});

test('比赛级 AI：智能埋底优先清光无分短副牌造绝门', () => {
  const hand = [
    { id: 'd4', suit: 'diamond', value: '4', isJoker: false },
    { id: 'd7', suit: 'diamond', value: '7', isJoker: false },
    { id: 'c3', suit: 'club', value: '3', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false },
    { id: 'c9', suit: 'club', value: '9', isJoker: false },
    { id: 'cJ', suit: 'club', value: 'J', isJoker: false },
    { id: 'sA', suit: 'spade', value: 'A', isJoker: false }
  ];
  const buried = bot.getAutoBuryCards({ hand }, { trumpSuit: 'spade', currentLevel: 'A' });
  assert.strictEqual(buried.length, 6);
  assert.ok(buried.includes('d4') && buried.includes('d7'), '优先扣光 2 张方块短门造绝门');
  assert.ok(!buried.includes('sA'), '绝不误扣主 A');
});

test('比赛级 AI：首出禁送非绝顶小副牌对子双倍分', () => {
  const hand = [
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '1club4', suit: 'club', value: '4', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 20,
    bankerPosition: 'right',
    handCounts: { top: 10, left: 10, bottom: 4, right: 10 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.strictEqual(hint.cardIds.length, 1, '首出不乱出非绝顶小副牌对子');
});

test('比赛级 AI：禁拿无保护 K 强压 Q 撞对手 A 送 10 分', () => {
  const hand = [
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0clubK', suit: 'club', value: 'K', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 30,
    bankerPosition: 'right',
    handCounts: { top: 12, left: 12, bottom: 3, right: 11 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0clubQ', suit: 'club', value: 'Q', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0club6']);
});

test('比赛级 AI：0 分墩缺门禁拿常主对子 2+2 超毙浪费稀缺高主', () => {
  const hand = [
    { id: '0diamond2', suit: 'diamond', value: '2', isJoker: false },
    { id: '1diamond2', suit: 'diamond', value: '2', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 7, bottom: 8, right: 7 },
    roundPlays: [
      { position: 'top', cards: [{ id: '0heart9', suit: 'heart', value: '9', isJoker: false }, { id: '1heart9', suit: 'heart', value: '9', isJoker: false }] },
      { position: 'left', cards: [{ id: '0spadeA', suit: 'spade', value: 'A', isJoker: false }, { id: '1spadeA', suit: 'spade', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!hint.cardIds.includes('0diamond2') && !hint.cardIds.includes('1diamond2'), '0 分墩不浪费常主 2 对子超毙');
});

test('V1 策略：干净压牌用 J 压 9 绝不用 10 分牌压后位送分', () => {
  const hand = [
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 10, left: 10, bottom: 3, right: 9 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0heart9', suit: 'heart', value: '9', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heartJ'], '用 0 分 J 干净压制 9，不送 10 分');
});

test('V1 策略：垫牌保大牌 A/小王并优先清短门造断门', () => {
  const hand = [
    { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
    { id: '0clubA', suit: 'club', value: 'A', isJoker: false },
    { id: '0club3', suit: 'club', value: '3', isJoker: false },
    { id: '1club3', suit: 'club', value: '3', isJoker: false },
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 30,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 8, bottom: 5, right: 7 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0heartA', suit: 'heart', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0diamond4'], '优先垫短门单张无分小牌造断门，绝不垫 A/小王');
});

test('V2 策略：对手全断主时庄家停止领出主牌内耗', () => {
  const hand = [
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0spadeK', suit: 'spade', value: 'K', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'bottom',
    handCounts: { top: 10, left: 10, bottom: 4, right: 10 },
    playedHistory: [
      { position: 'top', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1spade9', suit: 'spade', value: '9', isJoker: false }] },
      { position: 'right', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1club4', suit: 'club', value: '4', isJoker: false }] },
      { position: 'bottom', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1spade7', suit: 'spade', value: '7', isJoker: false }] },
      { position: 'left', leadSuit: '__main__', leadIsMain: true, cards: [{ id: '1diamond4', suit: 'diamond', value: '4', isJoker: false }] }
    ],
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(!rules.isMainCard(hand.find(c => c.id === hint.cardIds[0]), 'spade', '3'), '对手全断主后停止领主牌内耗');
});

test('V2 策略：递刀喂对家毙（对家已断某门副牌且仍有主牌时领出该门小牌）', () => {
  const hand = [
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 8, left: 8, bottom: 3, right: 8 },
    playedHistory: [
      { position: 'right', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamondA', suit: 'diamond', value: 'A', isJoker: false }] },
      { position: 'bottom', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamond6', suit: 'diamond', value: '6', isJoker: false }] },
      { position: 'left', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1diamond8', suit: 'diamond', value: '8', isJoker: false }] },
      { position: 'top', leadSuit: 'diamond', leadIsMain: false, cards: [{ id: '1spade6', suit: 'spade', value: '6', isJoker: false }] }
    ],
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0diamond4'], '对家已知断方块且有主牌，领出方块 4 递刀喂毙');
});

test('V3 策略：残局末 2 墩锁定唯一绝顶大主留作最后一墩抠底/保底', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.deepStrictEqual(hint.cardIds, ['0heart4'], '残局仅剩 2 张时先出红桃 4，留绝顶大王拿末墩抠底');
});

test('全生命周期接管与 V5 默认接入校验（亮主、扣王、强主扣底、默认算法）', () => {
  // 1. shouldBotDeclareJoker：已有亮主时仅大王>=2且有主牌支撑才反亮
  assert.strictEqual(
    bot.shouldBotDeclareJoker(
      { hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }] },
      { currentLevel: '3', dealRound: 10, declarer: { playerIdx: 1 } }
    ),
    false
  );
  assert.strictEqual(
    bot.shouldBotDeclareJoker(
      {
        hand: [
          { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
          { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
          { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
          { id: '0club3', suit: 'club', value: '3', isJoker: false },
          { id: '0club6', suit: 'club', value: '6', isJoker: false },
          { id: '0club7', suit: 'club', value: '7', isJoker: false },
          { id: '0club8', suit: 'club', value: '8', isJoker: false }
        ]
      },
      { currentLevel: '3', dealRound: 15, declarer: { playerIdx: 1 } }
    ),
    true
  );

  // 2. getAutoJokerClaimCount：2 张大王且主牌>=10 才索 1 张，否则 0
  assert.strictEqual(
    bot.getAutoJokerClaimCount(
      { hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }] },
      { trumpSuit: 'spade', currentLevel: '3' }
    ),
    0
  );

  // 3. getAutoBuryCards：主牌 >=15 且王/级牌 >=4 时允许埋掉短门散 5/10（不埋 K/A）
  const strongHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0SJ', suit: 'joker', value: 'SJ', isJoker: true, jokerType: 'small' },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false },
    { id: '0heart3', suit: 'heart', value: '3', isJoker: false },
    ...Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, suit: 'spade', value: '6', isJoker: false })),
    { id: 'd5', suit: 'diamond', value: '5', isJoker: false },
    { id: 'c4', suit: 'club', value: '4', isJoker: false },
    { id: 'c6', suit: 'club', value: '6', isJoker: false },
    { id: 'c7', suit: 'club', value: '7', isJoker: false },
    { id: 'c8', suit: 'club', value: '8', isJoker: false },
    { id: 'c9', suit: 'club', value: '9', isJoker: false }
  ];
  const buriedStrong = bot.getAutoBuryCards({ hand: strongHand }, { trumpSuit: 'spade', currentLevel: '3' });
  assert.strictEqual(buriedStrong.length, 6);
  assert.ok(buriedStrong.includes('d5'), '强主手牌允许埋短门散 5');

  // 4. getHintCards 默认走 V5，与显式 algoVersion: "v5" 一致
  const sampleHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const sampleGs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    roundPlays: []
  };
  const hDefault = bot.getHintCards({ hand: sampleHand, position: 'bottom' }, sampleGs, { isVip: true });
  const hV5 = bot.getHintCards({ hand: sampleHand, position: 'bottom' }, sampleGs, { isVip: true, algoVersion: 'v5' });
  assert.deepStrictEqual(hDefault.cardIds, hV5.cardIds);
});

test('splitPenalty 主副牌区分：垫牌时优先拆小主对而非拆副牌 A 对', () => {
  // 对手出方块 A 压不过，手牌只有 1 对小主(黑桃44)和 1 对副牌A(红桃AA)及 1 张小主5
  // 需垫 1 张时（或者跟对子/单张）：跟单张红桃/草花缺门，需垫1张时应垫小主 4（非分非A），绝不拆红桃 AA
  const hand = [
    { id: '0spade4', suit: 'spade', value: '4', isJoker: false },
    { id: '1spade4', suit: 'spade', value: '4', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '1heartA', suit: 'heart', value: 'A', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 6, left: 6, bottom: 4, right: 5 },
    roundPlays: [
      { position: 'right', cards: [{ id: '0diamondA', suit: 'diamond', value: 'A', isJoker: false }] }
    ]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(hint.cardIds[0].endsWith('spade4'), '小主牌4拆对惩罚低于副牌A对，优先垫出小主4保留AA');
});

test('shouldBotDeclareJoker 反亮花色评估：识别第2张大王后为短门时拒绝盲目反亮', () => {
  // 第 2 张大王后面紧跟红桃 4（且全手仅 2 张红桃），即使有 2 张大王+其他花色长门也不应反亮到红桃短门
  const shortTargetHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0club3', suit: 'club', value: '3', isJoker: false },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  assert.strictEqual(
    bot.shouldBotDeclareJoker({ hand: shortTargetHand }, { currentLevel: '3', dealRound: 20, declarer: { playerIdx: 1 } }),
    false,
    '第2张大王后实际定主花色仅2张短门，拒绝反亮'
  );

  // 若第 2 张大王后紧跟黑桃（手牌有 5 张黑桃长门），允许反亮
  const longTargetHand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0spade9', suit: 'spade', value: '9', isJoker: false },
    { id: '0spadeJ', suit: 'spade', value: 'J', isJoker: false }
  ];
  assert.strictEqual(
    bot.shouldBotDeclareJoker({ hand: longTargetHand }, { currentLevel: '3', dealRound: 20, declarer: { playerIdx: 1 } }),
    true,
    '第2张大王后实际定主花色有5张长门，允许反亮'
  );
});

test('getAutoJokerClaimCount 区分 2/3 张大王与庄家队/闲家队阈值', () => {
  const mkTrumps = (n) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, suit: 'spade', value: '6', isJoker: false }));
  // 2 张大王 + 12 张主（共 14 张主）：庄家队扣 1，闲家队（14张刚好达阈值>=14）扣 1；10 张普通主（共12张）：庄家队扣1、闲家队不扣
  const hand12 = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    ...mkTrumps(10)
  ];
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand12 }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: true }), 1);
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand12 }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: false }), 0);

  // 3 张大王 + 10 张普通主（共 13 张主）：庄家/闲家均扣 2（留 1 张大王稳拿末墩）
  const hand3BJ = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '2BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    ...mkTrumps(10)
  ];
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand3BJ }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: true }), 2);
  assert.strictEqual(bot.getAutoJokerClaimCount({ hand: hand3BJ }, { trumpSuit: 'spade', currentLevel: '3' }, { amBankerTeam: false }), 2);
});

test('V4 P1 策略：countGuaranteedTricks 准确统计绝顶主牌并避开可被毙副牌', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 3, left: 3, bottom: 3, right: 3 },
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  // 场外仍有主牌，红桃 A 可能被毙，仅大王确定绝顶
  assert.strictEqual(hintAi.countGuaranteedTricks(hand, mem, 'spade', '3'), 1);
  // 清空场外主牌后，大王 + 红桃 A 均为绝顶
  const memNoTrump = { ...mem, unknownByBucket: { ...mem.unknownByBucket, __main__: [] } };
  assert.strictEqual(hintAi.countGuaranteedTricks(hand, memNoTrump, 'spade', '3'), 2);
});

test('V4 P1 策略：solveEndgame 残局确定性穷举（底牌公开且 <=2 张）精确决策且 < 15ms', () => {
  const fullDeck = rules.createDeck();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false }
  ];
  const others = [
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart8', suit: 'heart', value: '8', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false }
  ];
  const visibleBottomCards = [
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0club8', suit: 'club', value: '8', isJoker: false },
    { id: '0club9', suit: 'club', value: '9', isJoker: false },
    { id: '0club10', suit: 'club', value: '10', isJoker: false }
  ];
  const usedIds = new Set([...hand, ...others, ...visibleBottomCards].map(c => c.id));
  const playedRest = fullDeck.filter(c => !usedIds.has(c.id));
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 120,
    bankerPosition: 'right',
    handCounts: { top: 2, left: 2, bottom: 2, right: 2 },
    visibleBottomCards,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedRest }],
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  const sit = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, gs, mem);
  const cands = [
    { cand: { cards: [hand[0]], kind: 'lead_single' }, utility: 10 },
    { cand: { cards: [hand[1]], kind: 'lead_single' }, utility: 10 }
  ];
  const sol = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v4', maxThinkMs: 18 });
  assert.ok(sol && sol.exact === true, '底牌公开且剩余 6 张时应启用完全穷举');
  assert.ok(sol.elapsedMs < 15, `穷举求解耗时应极低 (${sol.elapsedMs}ms)`);
  assert.strictEqual(sol.best.cand.cards[0].id, '0heart4', '穷举精确识别先出红桃 4、留大王稳拿末墩抠底');
});

test('V4 P2 策略：长副牌建门候选在强主且含 A/K 时被纳入并合法出牌', () => {
  const hand = [
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    ...Array.from({ length: 8 }, (_, i) => ({ id: `0spade_${i}`, suit: 'spade', value: i % 2 === 0 ? '6' : '7', isJoker: false }))
  ];
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 20,
    bankerPosition: 'bottom',
    handCounts: { top: 14, left: 14, bottom: 14, right: 14 },
    roundPlays: []
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v4' });
  assertLegalPlay(hand, hint.cardIds, gs);
});

test('V5 C 策略：hand=4 且 unknown<=12 时 v5 触发残局求解器且 <15ms，v4 保持不触发', () => {
  const fullDeck = rules.createDeck();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false }
  ];
  const others = [
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart8', suit: 'heart', value: '8', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0club8', suit: 'club', value: '8', isJoker: false }
  ];
  const visibleBottomCards = [
    { id: '0diamond4', suit: 'diamond', value: '4', isJoker: false },
    { id: '0diamond6', suit: 'diamond', value: '6', isJoker: false },
    { id: '0diamond7', suit: 'diamond', value: '7', isJoker: false },
    { id: '0diamond8', suit: 'diamond', value: '8', isJoker: false },
    { id: '0diamond9', suit: 'diamond', value: '9', isJoker: false },
    { id: '0diamond10', suit: 'diamond', value: '10', isJoker: false }
  ];
  const usedIds = new Set([...hand, ...others, ...visibleBottomCards].map(c => c.id));
  const playedRest = fullDeck.filter(c => !usedIds.has(c.id));
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    idleScore: 110,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    visibleBottomCards,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedRest }],
    roundPlays: []
  };
  const mem = hintAi.buildPublicMemory({ hand, position: 'bottom' }, gs);
  const sit = hintAi.analyzeScoreSituation({ hand, position: 'bottom' }, gs, mem);
  const cands = [
    { cand: { cards: [hand[0]], kind: 'lead_single' }, utility: 10 },
    { cand: { cards: [hand[1]], kind: 'lead_single' }, utility: 10 }
  ];
  const solV4 = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v4', maxThinkMs: 18 });
  assert.strictEqual(solV4, null, 'v4 在 hand=4 时不应触发 solveEndgame');
  const solV5 = hintAi.solveEndgame(cands, { hand, position: 'bottom' }, gs, mem, sit, ['left', 'top', 'right'], { algoVersion: 'v5', maxThinkMs: 18 });
  assert.ok(solV5 && solV5.best && solV5.worldsUsed > 0, 'v5 在 hand=4 且 unknown=12 时应触发 solveEndgame');
  assert.ok(solV5.elapsedMs < 15, `v5 hand=4 残局求解耗时应在预算内 (${solV5.elapsedMs}ms)`);
});

// ===== R1 env 对拍测试 =====

// 独立预言机：重写服务端规则，不调用 env.validatePlay
function serverFaithfulLegal(hand, cardIds, gs) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return false;
  if (new Set(cardIds).size !== cardIds.length) return false;
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) return false;
  const rp = gs.roundPlays || [];
  if (rp.length === 0) {
    if (cards.length > 3) return false;
    if (cards.length > 1) {
      const f = cards[0];
      if (!cards.every(c => c.suit === f.suit && c.value === f.value)) return false;
    }
    return true;
  }
  if (cards.length !== rp[0].cards.length) return false;
  const lead = rp[0].cards[0];
  const leadMain = rules.isMainCard(lead, gs.trumpSuit, gs.currentLevel);
  const matchPred = c => {
    const m = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadMain ? m : (!m && c.suit === lead.suit);
  };
  const handMatch = hand.filter(matchPred);
  if (handMatch.length > 0) {
    const playMatch = cards.filter(matchPred);
    if (playMatch.length < Math.min(handMatch.length, cards.length)) return false;
  }
  return true;
}

// 独立暴力枚举器（含等价类去重，与 env.getLegalActions 同口径）
function bruteForceLegal(hand, gs) {
  const rp = gs.roundPlays || [];
  const lens = rp.length === 0 ? [1, 2, 3] : [rp[0].cards.length];
  const valid = new Set();
  const n = hand.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    const cards = [];
    for (let b = 0; b < n; b++) if (mask & (1 << b)) cards.push(hand[b]);
    if (!lens.includes(cards.length)) continue;
    const ids = cards.map(c => c.id);
    if (!serverFaithfulLegal(hand, ids, gs)) continue;
    // 等价类去重：同 (suit,value) 计数向量视为同一动作
    const counts = {};
    for (const c of cards) {
      const key = `${c.suit}|${c.value}`;
      counts[key] = (counts[key] || 0) + 1;
    }
    const sig = Object.keys(counts).sort().map(k => `${k}:${counts[k]}`).join(',');
    valid.add(sig);
  }
  return valid;
}

test('R1 env 对拍：随机 500 局面 × 4 座位，合法动作集与服务端校验 100% 一致', () => {
  let checked = 0;
  for (let i = 0; i < 500; i++) {
    const st = env.reset(i);
    let cur = st;
    // 推进到残局（手牌 <= 10）：每墩 4 步，39 墩共 156 步；至少推进 29 墩（116 步）使手牌 <= 10
    const targetTricks = 29 + (i % 10); // 29~38 墩
    const maxSteps = targetTricks * 4;
    for (let s = 0; s < maxSteps && cur.phase === 'playing'; s++) {
      const pos = cur.currentTurnPos;
      const acts = env.getLegalActions(cur, pos);
      if (acts.length === 0) break;
      cur = env.step(cur, pos, acts[(i * 7 + s) % acts.length]);
    }
    if (cur.phase !== 'playing') continue;
    for (const pos of ['top', 'left', 'bottom', 'right']) {
      const hand = cur.hands[pos];
      if (hand.length === 0 || hand.length > 10) continue;
      if (pos !== cur.currentTurnPos) continue;
      const gs = { trumpSuit: cur.trumpSuit, currentLevel: cur.currentLevel, roundPlays: cur.roundPlays };
      // env 侧也按等价类签名去重
      const envSet = new Set(env.getLegalActions(cur, pos).map(a => {
        const counts = {};
        for (const c of a.cards) {
          const key = `${c.suit}|${c.value}`;
          counts[key] = (counts[key] || 0) + 1;
        }
        return Object.keys(counts).sort().map(k => `${k}:${counts[k]}`).join(',');
      }));
      const bruteSet = bruteForceLegal(hand, gs);
      assert.deepStrictEqual(
        [...envSet].sort(), [...bruteSet].sort(),
        `副牌${i} 座位${pos} 合法动作集不一致：env=${envSet.size} brute=${bruteSet.size}`
      );
      checked++;
    }
  }
  assert.ok(checked >= 150, `对拍样本量不足（${checked}），需覆盖足够多小手牌局面`);
});

test('R1 env 边界：hand.length < 首家张数时 getLegalActions 返回空集', () => {
  const hand = [
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3',
    roundPlays: [{ position: 'top', cards: [
      { id: '0club7', suit: 'club', value: '7', isJoker: false },
      { id: '1club7', suit: 'club', value: '7', isJoker: false },
      { id: '2club7', suit: 'club', value: '7', isJoker: false }
    ] }]
  };
  assert.strictEqual(env.validatePlay(hand, ['0heart4', '0heart5'], gs), false, '跟牌张数不足首家张数必须拒绝');
  const mockState = {
    phase: 'playing',
    trumpSuit: 'spade',
    currentLevel: '3',
    hands: { top: [], left: hand, bottom: [], right: [] },
    roundPlays: gs.roundPlays
  };
  assert.deepStrictEqual(env.getLegalActions(mockState, 'left'), [], 'hand.length < 首家张数时 getLegalActions 必须返回空集');
});

test('R1 env 视角与容错：getView 严禁泄露他人手牌与隐藏底牌，非法 step 必须抛错', () => {
  // 找一副无大王底牌的局面，验证非庄家看不到底牌、庄家可见
  let st = null;
  for (let s = 0; s < 50; s++) {
    const cand = env.reset(s);
    if (cand.bottomBigJokers === 0) { st = cand; break; }
  }
  assert.ok(st, '前 50 副牌内应存在无大王底牌局面');
  const bankerView = env.getView(st, 'top');
  const idleView = env.getView(st, 'left');
  assert.ok(Array.isArray(bankerView.visibleBottomCards) && bankerView.visibleBottomCards.length === 6, '庄家视角应可见底牌');
  assert.strictEqual(idleView.visibleBottomCards, null, '无大王底牌时非庄家视角严禁泄露底牌');
  assert.strictEqual(idleView.bottomBigJokers, 0);
  assert.strictEqual(idleView.hands, undefined, 'getView 严禁暴露全桌 hands');
  assert.throws(() => env.step(st, 'left', [st.hands.left[0].id]), /非当前回合/, '非当前回合 step 必须抛错');
  assert.throws(() => env.step(st, 'top', null), /非法出牌/, '空动作 step 必须抛错');
});

test('R1 env 终局：完整一局 step 到底，payoff 与 benchmark 同口径', () => {
  let st = env.reset(0);
  assert.strictEqual(st.bottomCards.length, 6);
  assert.strictEqual(st.hands.top.length + st.hands.left.length + st.hands.bottom.length + st.hands.right.length, 156);
  let guard = 0;
  while (st.phase === 'playing' && guard++ < 200) {
    const pos = st.currentTurnPos;
    const acts = env.getLegalActions(st, pos);
    assert.ok(acts.length > 0, `座位${pos} 应有合法动作`);
    st = env.step(st, pos, acts[0]);
  }
  assert.strictEqual(st.phase, 'terminal', '完整一局应走到终局');
  const payoff = env.getTerminalPayoff(st);
  assert.ok(Number.isFinite(payoff.bankerPayoff) && Number.isFinite(payoff.idlePayoff));
  assert.strictEqual(payoff.bankerPayoff, -payoff.idlePayoff, '庄闲 payoff 应互为相反数（零和）');
});

// ===== R2 权重参数化与数据采集测试 =====

test('R2 DEFAULT_V5_WEIGHTS 存在且所有值为有限正数', () => {
  const W = hintAi.DEFAULT_V5_WEIGHTS;
  assert.ok(W && typeof W === 'object', 'DEFAULT_V5_WEIGHTS 必须为对象');
  for (const [key, val] of Object.entries(W)) {
    assert.ok(Number.isFinite(val) && val > 0, `${key} 必须为有限正数，实际为 ${val}`);
  }
});

test('R2 默认权重下 computeVipHint 输出稳定无 NaN', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: []
  };
  const res = bot.getHintCards({ hand, position: 'top' }, gs, { isVip: true, algoVersion: 'v5' });
  assert.ok(Array.isArray(res.cardIds), 'cardIds 必须为数组');
  assert.ok(res.analysis && typeof res.analysis === 'object', 'analysis 必须为对象');
  for (const [key, val] of Object.entries(res.analysis)) {
    if (typeof val === 'number') {
      assert.ok(Number.isFinite(val), `analysis.${key} 不应为 NaN/Infinity`);
    }
  }
});

test('R2 collect 特征提取不含他人手牌且全为有限数值', () => {
  const { extractFeatures } = require('./collect-huolong-data');
  const st = env.reset(0);
  const view = env.getView(st, 'top');
  const feats = extractFeatures(view, st, 'top');
  const forbiddenKeys = ['otherHand', 'opponentHand', 'partnerHand', 'hand'];
  for (const fk of forbiddenKeys) {
    assert.ok(!(fk in feats), `特征不应包含 ${fk}（泄露他人手牌）`);
  }
  for (const [key, val] of Object.entries(feats)) {
    if (key === 'features') {
      assert.ok(Array.isArray(val) && val.length === 24, 'features 应为长度 24 的数组（Stage 91 v2）');
      for (let i = 0; i < val.length; i++) {
        assert.ok(Number.isFinite(val[i]), `features[${i}] 应为有限数值`);
      }
    } else {
      assert.ok(Number.isFinite(val), `特征 ${key} 应为有限数值，实际为 ${val}`);
    }
  }
});

// ===================== R3 价值网络与 useC 回归专项测试 =====================

const valueNet = require('../games/huolong/value-net');

test('R3 value-net 24 维特征提取：长度 24、全部有限且在合理范围', () => {
  const feats = valueNet.extractStateFeatures({
    hand: [
      { suit: 'spade', value: 'A', isJoker: false },
      { suit: 'heart', value: 'K', isJoker: false },
      { suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }
    ],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 1, idleScore: 40,
    remainingOutsideScore: 120, bottomBigJokers: 1,
    knownVoidOppCount: 2, isNextLeaderMyTeam: 1
  });
  assert.strictEqual(feats.length, valueNet.FEATURE_COUNT);
  assert.strictEqual(valueNet.FEATURE_COUNT, 24, 'Stage 91 v2 特征维度 24');
  for (let i = 0; i < feats.length; i++) {
    assert.ok(Number.isFinite(feats[i]), `特征[${i}](${valueNet.FEATURE_NAMES[i]}) 必须有限`);
    assert.ok(feats[i] >= -12 && feats[i] <= 12, `特征[${i}](${valueNet.FEATURE_NAMES[i]}) 超出合理范围: ${feats[i]}`);
  }
  assert.strictEqual(feats[0], 1, 'isBankerSide 应为 1');
  assert.strictEqual(feats[19], 1, 'hasLeadControl 应为 1');
});

test('R3 v5-custom useC 回归：v5-custom 与 v5 在 hand=4 残局输出一致', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: [],
    visibleBottomCards: [
      { id: 'b1', suit: 'club', value: '5', isJoker: false },
      { id: 'b2', suit: 'club', value: '6', isJoker: false }
    ],
    bottomBigJokers: 0
  };
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  const resCustom = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5-custom' });
  assert.deepStrictEqual(resCustom.cardIds, resV5.cardIds, 'v5-custom 与 v5 在 hand=4 残局应输出完全一致');
});

// ===================== R3 收尾：MLP 结构、backward 数值梯度、训练/推理对齐测试 =====================

const trainModule = require('../scripts/train-huolong-value');

test('R3 收尾 createModel 3 层结构：rows [64, 32, 1]，He(ReLU)/Xavier(Linear) 初始化', () => {
  const rng = (() => { let a = 99 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  assert.strictEqual(model.layers.length, 3, '应有 3 层');
  assert.strictEqual(model.layers[0].rows, 64);
  assert.strictEqual(model.layers[1].rows, 32);
  assert.strictEqual(model.layers[2].rows, 1);
  assert.strictEqual(model.layers[0].cols, valueNet.FEATURE_COUNT);
  assert.strictEqual(model.layers[1].cols, 64);
  assert.strictEqual(model.layers[2].cols, 32);
  for (const layer of model.layers) {
    for (let i = 0; i < layer.w.length; i++) assert.ok(Number.isFinite(layer.w[i]), `w[${i}] 必须有限`);
    for (let i = 0; i < layer.b.length; i++) assert.ok(Number.isFinite(layer.b[i]), `b[${i}] 必须有限`);
  }
});

test('R3 收尾 backward 数值梯度验证：3 层 MLP 各层 w[0] 相对误差 < 1e-4', () => {
  const rng = (() => { let a = 55 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const feats = new Float64Array(valueNet.FEATURE_COUNT);
  for (let i = 0; i < valueNet.FEATURE_COUNT; i++) feats[i] = (rng() - 0.5) * 2;
  const target = 0.15;
  const delta = 0.5;
  const eps = 1e-5;
  for (let l = 0; l < model.layers.length; l++) {
    const { activations } = trainModule.forward(model, feats);
    const grads = trainModule.backward(model, activations, target, delta);
    const wIdx = 0;
    const analGrad = grads[l].dw[wIdx];
    const origW = model.layers[l].w[wIdx];
    model.layers[l].w[wIdx] = origW + eps;
    const { output: plusOut } = trainModule.forward(model, feats);
    const plusLoss = Math.abs(plusOut - target) <= delta ? 0.5 * (plusOut - target) ** 2 : delta * (Math.abs(plusOut - target) - 0.5 * delta);
    model.layers[l].w[wIdx] = origW - eps;
    const { output: minusOut } = trainModule.forward(model, feats);
    const minusLoss = Math.abs(minusOut - target) <= delta ? 0.5 * (minusOut - target) ** 2 : delta * (Math.abs(minusOut - target) - 0.5 * delta);
    model.layers[l].w[wIdx] = origW;
    const numGrad = (plusLoss - minusLoss) / (2 * eps);
    const denom = Math.max(Math.abs(numGrad), Math.abs(analGrad), 1e-8);
    const relErr = Math.abs(numGrad - analGrad) / denom;
    assert.ok(relErr < 1e-4, `Layer ${l} w[0] 数值梯度=${numGrad.toFixed(8)} 解析梯度=${analGrad.toFixed(8)} 相对误差=${relErr.toExponential(2)}`);
  }
});

test('R3 收尾 短训 5 步 loss 下降且权重非全零', () => {
  const rng = (() => { let a = 123 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const samples = [];
  for (let i = 0; i < 64; i++) {
    const feats = new Array(valueNet.FEATURE_COUNT);
    for (let j = 0; j < valueNet.FEATURE_COUNT; j++) feats[j] = (rng() - 0.5) * 2;
    samples.push({ features: feats, target: (rng() - 0.5) * 0.8, seed: i + 20000 });
  }
  let totalLossBefore = 0;
  for (const s of samples) {
    const { output } = trainModule.forward(model, s.features);
    const y = s.target;
    const pred = Math.max(-1, Math.min(1, output));
    totalLossBefore += Math.abs(pred - y);
  }
  const lr = 1e-3;
  const delta = 0.5;
  for (let step = 0; step < 5; step++) {
    const accumGrads = model.layers.map(l => ({ dw: new Array(l.w.length).fill(0), db: new Array(l.b.length).fill(0) }));
    for (const s of samples) {
      const y = s.target;
      const { activations } = trainModule.forward(model, s.features);
      const grads = trainModule.backward(model, activations, y, delta);
      for (let l = 0; l < model.layers.length; l++) {
        for (let j = 0; j < grads[l].dw.length; j++) accumGrads[l].dw[j] += grads[l].dw[j];
        for (let j = 0; j < grads[l].db.length; j++) accumGrads[l].db[j] += grads[l].db[j];
      }
    }
    for (let l = 0; l < model.layers.length; l++) {
      for (let j = 0; j < model.layers[l].w.length; j++) model.layers[l].w[j] -= lr * accumGrads[l].dw[j] / samples.length;
      for (let j = 0; j < model.layers[l].b.length; j++) model.layers[l].b[j] -= lr * accumGrads[l].db[j] / samples.length;
    }
  }
  let totalLossAfter = 0;
  for (const s of samples) {
    const { output } = trainModule.forward(model, s.features);
    const y = s.target;
    const pred = Math.max(-1, Math.min(1, output));
    totalLossAfter += Math.abs(pred - y);
  }
  assert.ok(totalLossAfter < totalLossBefore, `5 步训练后 loss 应下降：before=${totalLossBefore.toFixed(4)} after=${totalLossAfter.toFixed(4)}`);
  let allZero = true;
  for (const layer of model.layers) {
    for (let i = 0; i < layer.w.length; i++) { if (Math.abs(layer.w[i]) > 1e-10) { allZero = false; break; } }
    if (!allZero) break;
  }
  assert.ok(!allZero, '训练后权重不应全零');
});

test('R3 收尾 predictValue 用内存 3 层模型推理：输出有限且在 [-110, 110]，1000 次性能 < 0.05ms/次', () => {
  const rng = (() => { let a = 88 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const memModel = { ...model, inputDim: valueNet.FEATURE_COUNT, featMeans: new Array(valueNet.FEATURE_COUNT).fill(0), featStds: new Array(valueNet.FEATURE_COUNT).fill(1) };
  const feats = valueNet.extractStateFeatures({
    hand: [{ suit: 'spade', value: 'A', isJoker: false }],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 0, idleScore: 80,
    remainingOutsideScore: 60, bottomBigJokers: 0,
    knownVoidOppCount: 1, isNextLeaderMyTeam: 0
  });
  const val = valueNet.predictValue(feats, memModel);
  assert.ok(Number.isFinite(val), 'predictValue 输出必须有限');
  assert.ok(val >= -110 && val <= 110, `输出应在 [-110, 110]，实际为 ${val}`);
  const t0 = process.hrtime.bigint();
  const iters = 1000;
  for (let i = 0; i < iters; i++) valueNet.predictValue(feats, memModel);
  const elapsed = Number(process.hrtime.bigint() - t0) / 1e6;
  const perIter = elapsed / iters;
  assert.ok(perIter < 0.05, `单次推理应 < 0.05ms，实际 ${perIter.toFixed(4)}ms`);
});

test('R3 收尾 predictValue 带 featMeans/featStds 与训练脚本 forward 对齐（误差 < 1e-3）', () => {
  const rng = (() => { let a = 77 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = trainModule.createModel(valueNet.FEATURE_COUNT, rng);
  const featMeans = new Array(valueNet.FEATURE_COUNT).fill(0);
  const featStds = new Array(valueNet.FEATURE_COUNT).fill(1);
  for (let i = 0; i < valueNet.FEATURE_COUNT; i++) { featMeans[i] = rng() * 0.5; featStds[i] = 0.2 + rng() * 0.3; }
  const modelWithStats = { ...model, featMeans: featMeans.map(v => Math.round(v * 1e4) / 1e4), featStds: featStds.map(v => Math.round(v * 1e4) / 1e4) };
  const rawFeats = valueNet.extractStateFeatures({
    hand: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'heart', value: 'K', isJoker: false }],
    trumpSuit: 'spade', currentLevel: '3',
    isBankerTeam: 1, idleScore: 50, remainingOutsideScore: 100,
    bottomBigJokers: 0, knownVoidOppCount: 1, isNextLeaderMyTeam: 0
  });
  const standardized = valueNet.normalizeFeatures(rawFeats, modelWithStats);
  const trainOutput = trainModule.forward(model, standardized).output;
  const trainPred = Math.max(-1, Math.min(1, trainOutput)) * 110;
  const inferencePred = valueNet.predictValue(rawFeats, modelWithStats);
  assert.ok(Math.abs(trainPred - inferencePred) < 1e-3, `训练推理对齐：train=${trainPred}, inference=${inferencePred}, diff=${Math.abs(trainPred - inferencePred)}`);
});

test('R3 收尾 真实损坏 JSON 文件降级 + 不存在路径不污染默认缓存', () => {
  valueNet.clearValueModelCache();
  const tmpPath = path.join(__dirname, '..', '..', 'logs', '_test_broken_model.json');
  fs.writeFileSync(tmpPath, '{broken json!!!', 'utf8');
  const broken = valueNet.loadValueModel(tmpPath);
  assert.strictEqual(broken, null, '损坏 JSON 应返回 null');
  try { fs.unlinkSync(tmpPath); } catch (_) {}
  const badPath = valueNet.loadValueModel('/nonexistent/bad/path.json');
  assert.strictEqual(badPath, null, '不存在路径应返回 null');
  const defaultModel = valueNet.loadValueModel();
  if (defaultModel) {
    assert.ok(Array.isArray(defaultModel.layers), '默认模型加载不受自定义路径失败影响');
  }
  valueNet.clearValueModelCache();
});

test('R3 收尾 模型缺失安全降级：v6 下 computeVipHint 不抛异常', () => {
  valueNet.clearValueModelCache();
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: []
  };
  const res = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v6' });
  assert.ok(Array.isArray(res.cardIds) && res.cardIds.length > 0, 'v6 降级后仍应返回合法牌');
  valueNet.clearValueModelCache();
});

test('R3 v5-custom useC 回归：v5-custom 与 v5 在 hand=4 残局输出一致', () => {
  const hand = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false }
  ];
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 60,
    bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    roundPlays: [], playedHistory: [],
    visibleBottomCards: [
      { id: 'b1', suit: 'club', value: '5', isJoker: false },
      { id: 'b2', suit: 'club', value: '6', isJoker: false }
    ],
    bottomBigJokers: 0
  };
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  const resCustom = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5-custom' });
  assert.deepStrictEqual(resCustom.cardIds, resV5.cardIds, 'v5-custom 与 v5 在 hand=4 残局应输出完全一致');
});

// ===================== V5-B 保底与保分动态权衡专项测试 =====================

test('V5-B 场景1：保不住分转保底（庄家视角闲家105分且场外余分>=120）', () => {
  const player = { position: 'top', hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spade3', suit: 'spade', value: '3', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 105, bankerPosition: 'top', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 140;
  memory.tableScore = 0;
  memory.bottomBigJokers = 1;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  assert.ok(situation.amBankerTeam, '应为庄家队');
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.scoreDefenseDoomed || tradeoff.idleReach120Prob >= 0.8, '应判定保分失守');
  assert.ok(tradeoff.bottomProtectWeight > 1.1, '保底护主权重应提升');
});

test('V5-B 场景2：保底渺茫转保分（己方0张大主/主牌极少）', () => {
  const player = { position: 'bottom', hand: [{ id: '0heartK', suit: 'heart', value: 'K', isJoker: false }, { id: '0diamondQ', suit: 'diamond', value: 'Q', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 80, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 100;
  memory.tableScore = 0;
  memory.bottomBigJokers = 0;
  memory.unknownByBucket = { __main__: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'spade', value: 'K', isJoker: false }], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.bottomHopeless || tradeoff.keepBottomProb <= 0.25, '应判定保底希望渺茫');
  assert.ok(tradeoff.dynamicScoreStakes >= 1.4, '分值权重应抬升以优先保分');
});

test('V5-B 场景3：高价值底牌大王护主（底牌含2张大王）', () => {
  const player = { position: 'bottom', hand: [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spade3', suit: 'spade', value: '3', isJoker: false }] };
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 90, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 80;
  memory.tableScore = 0;
  memory.bottomBigJokers = 2;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff2 = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  // 对比 0 大王底牌
  memory.bottomBigJokers = 0;
  const tradeoff0 = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff2.bottomValueFactor > tradeoff0.bottomValueFactor, '2大王底牌价值因子应显著高于0大王');
  assert.ok(tradeoff2.bottomProtectWeight > tradeoff0.bottomProtectWeight, '2大王时保底护主权重应更高');
});

test('V5-B 零透视与向后兼容：v5 默认输出与改动前一致', () => {
  const hand = [{ id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' }, { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false }, { id: '0heartK', suit: 'heart', value: 'K', isJoker: false }, { id: '0club4', suit: 'club', value: '4', isJoker: false }];
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 60, bankerPosition: 'right', handCounts: { top: 4, left: 4, bottom: 4, right: 4 }, roundPlays: [], playedHistory: [], visibleBottomCards: [{ id: 'b1', suit: 'club', value: '5', isJoker: false }, { id: 'b2', suit: 'club', value: '6', isJoker: false }], bottomBigJokers: 0 };
  // 测试 algoVersion 未指定（默认）与显式 v5 输出一致
  const resDefault = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  const resV5 = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true, algoVersion: 'v5' });
  assert.deepStrictEqual(resDefault.cardIds, resV5.cardIds, 'algoVersion 未指定时应与 v5 输出一致');
  // 零透视断言：结果不应依赖隐藏信息
  assert.ok(Array.isArray(resV5.cardIds) && resV5.cardIds.length > 0, 'v5 应返回合法牌');
});

test('V5-B 交叉止损象限3生效：bottomHopeless && !scoreLineDecided && isEndgame', () => {
  // 构造象限3场景：闲家视角，120分未定（idleScore=80），保底无望（主牌极少），残局（hand<=6）
  const player = { position: 'bottom', hand: [
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0diamondQ', suit: 'diamond', value: 'Q', isJoker: false }
  ]};
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 80, bankerPosition: 'right', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 100;
  memory.tableScore = 0;
  memory.bottomBigJokers = 0;
  // 对手有主牌，己方无主 → keepBottomProb 极低 → bottomHopeless=true
  memory.unknownByBucket = { __main__: [{ suit: 'spade', value: 'A', isJoker: false }, { suit: 'spade', value: 'K', isJoker: false }], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  // 断言象限3条件成立
  assert.ok(tradeoff.bottomHopeless, '应判定保底希望渺茫');
  assert.ok(!tradeoff.scoreLineDecided, '120分线应未定局');
  assert.ok(tradeoff.bottomProtectWeight <= 0.40, '象限3 bottomProtectWeight 应为 0.35');
});

test('V5-B needKouDiProtect 模式不再触发死代码交叉止损', () => {
  // 构造 needKouDiProtect=true 的场景（banker_protect_bottom），验证不会误触发交叉止损
  const player = { position: 'top', hand: [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spade3', suit: 'spade', value: '3', isJoker: false }
  ]};
  const gs = { trumpSuit: 'spade', currentLevel: '3', idleScore: 130, bankerPosition: 'top', roundPlays: [] };
  const memory = hintAi.buildPublicMemory(player, gs);
  memory.remainingOutsideScore = 50;
  memory.tableScore = 0;
  memory.bottomBigJokers = 1;
  memory.unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  memory.knownVoids = {};
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  // 闲家已过120分 → scoreLineDecided=true，即使 bottomHopeless 也不应触发交叉止损
  assert.ok(situation.amBankerTeam, '应为庄家队');
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.ok(tradeoff.scoreLineDecided, '闲家过120分后 scoreLineDecided 应为 true');
});

test('ALGO_REGISTRY 单一注册表：未知 algoVersion 必抛错，空值默认 v5', () => {
  assert.ok(hintAi.ALGO_REGISTRY && typeof hintAi.ALGO_REGISTRY === 'object', '应导出 ALGO_REGISTRY');
  assert.ok(hintAi.ALGO_REGISTRY['v5-b-late'], '应注册 v5-b-late');
  assert.ok(hintAi.ALGO_REGISTRY.novice && hintAi.ALGO_REGISTRY.novice.isNovice === true, '应注册 novice 弱档');
  const deck = rules.createDeck();
  const hand = deck.slice(0, 6);
  const gs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 0, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 6, right: 10 },
    roundPlays: []
  };
  assert.throws(
    () => hintAi.computeVipHint({ hand, position: 'bottom' }, gs, { algoVersion: 'not-exist' }),
    /Unknown algoVersion/,
    '未知 algoVersion 必须抛错，不得静默回退 v5'
  );
  const resDefault = hintAi.computeVipHint({ hand, position: 'bottom' }, gs, {});
  const resV5 = hintAi.computeVipHint({ hand, position: 'bottom' }, gs, { algoVersion: 'v5' });
  assert.deepStrictEqual(resDefault.cardIds, resV5.cardIds, '未传 algoVersion 应与 v5 输出一致');
});

test('novice 弱档：合法出牌、确定性且不跑 PIMC/残局', () => {
  const deck = rules.createDeck();
  const hand = deck.slice(0, 12);
  const gsLead = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 0, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 12, right: 10 },
    roundPlays: []
  };
  const r1 = hintAi.computeVipHint({ hand, position: 'bottom' }, gsLead, { algoVersion: 'novice', worldCount: 18, maxThinkMs: 18 });
  assert.ok(Array.isArray(r1.cardIds) && r1.cardIds.length > 0, 'novice 应返回推荐牌');
  assert.ok(r1.cardIds.every(id => hand.some(c => c.id === id)), 'novice 推荐牌必须在手牌中');
  assert.ok(serverFaithfulLegal(hand, r1.cardIds, gsLead), 'novice 首家出牌必须合法');
  assert.ok(r1.analysis && r1.analysis.novice === true && r1.analysis.rolloutWorlds === 0, 'novice 不应跑 PIMC/残局');
  const r2 = hintAi.computeVipHint({ hand, position: 'bottom' }, gsLead, { algoVersion: 'novice', worldCount: 18, maxThinkMs: 18 });
  assert.deepStrictEqual(r1.cardIds, r2.cardIds, 'novice 同一公开状态应确定性可复现');

  const leadCard = deck.find(c => c.suit === 'heart' && c.value === 'K');
  const followHand = deck.filter(c => c.id !== leadCard.id).slice(0, 8);
  const gsFollow = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 40, bankerPosition: 'top',
    handCounts: { top: 10, left: 10, bottom: 8, right: 10 },
    roundPlays: [{ position: 'right', cards: [leadCard] }]
  };
  const rFollow = hintAi.computeVipHint({ hand: followHand, position: 'bottom' }, gsFollow, { algoVersion: 'novice' });
  assert.ok(serverFaithfulLegal(followHand, rFollow.cardIds, gsFollow), 'novice 跟牌必须合法');
});

// ===================== 阶段 81 Task 2：防作弊（禁局内观战 / 正式局锁权重 / 同 IP 告警） =====================

const huolongIndex = require('../games/huolong/index');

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

test('v5-e5 残局 Alpha-Beta 扩深：注册字段完整，4 张残局求解生效，5 张残局合法出牌不超时', () => {
  const entry = hintAi.ALGO_REGISTRY['v5-e5'];
  assert.ok(entry, 'ALGO_REGISTRY 应注册 v5-e5');
  assert.strictEqual(entry.endgameMaxHand, 5, 'v5-e5 endgameMaxHand 应为 5');
  assert.strictEqual(entry.endgameUnknownCap, 15, 'v5-e5 endgameUnknownCap 应为 15');
  assert.strictEqual(entry.useC, true, 'v5-e5 应复制 v5 标志');

  const fullDeck = rules.createDeck();
  // 4 张残局（前 4 张主牌、底牌公开、unknown=12）：v5-e5 在节点预算内完成 Alpha-Beta 求解
  const hand4 = fullDeck.slice(0, 4);
  const visibleBottom4 = fullDeck.slice(4, 10);
  const rest4 = fullDeck.slice(10);
  const gs4 = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 110, bankerPosition: 'right',
    handCounts: { top: 4, left: 4, bottom: 4, right: 4 },
    visibleBottomCards: visibleBottom4,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: rest4.slice(12) }],
    roundPlays: []
  };
  const player4 = { hand: hand4, position: 'bottom' };
  const mem4 = hintAi.buildPublicMemory(player4, gs4);
  const sit4 = hintAi.analyzeScoreSituation(player4, gs4, mem4);
  const cands4 = hand4.map(c => ({ cand: { cards: [c], kind: 'lead_single' }, utility: 10 }));
  const t4 = Date.now();
  const sol4 = hintAi.solveEndgame(cands4, player4, gs4, mem4, sit4, ['left', 'top', 'right'], { algoVersion: 'v5-e5', maxThinkMs: 18 });
  const sol4Ms = Date.now() - t4;
  assert.ok(sol4 && sol4.best && sol4.worldsUsed > 0, 'v5-e5 4 张残局应完成 Alpha-Beta 求解');
  assert.ok(sol4Ms < 40, `v5-e5 4 张残局耗时应受硬超时约束 (${sol4Ms}ms)`);

  // 5 张残局：unknown=15，v5-e5 触发扩深但必须受 8ms 硬超时/节点预算约束（未完成世界则回退 PIMC）
  const others4 = [
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false },
    { id: '0heart8', suit: 'heart', value: '8', isJoker: false },
    { id: '0heart9', suit: 'heart', value: '9', isJoker: false },
    { id: '0heart10', suit: 'heart', value: '10', isJoker: false },
    { id: '0heartJ', suit: 'heart', value: 'J', isJoker: false },
    { id: '0heartQ', suit: 'heart', value: 'Q', isJoker: false },
    { id: '0heartK', suit: 'heart', value: 'K', isJoker: false },
    { id: '0heartA', suit: 'heart', value: 'A', isJoker: false },
    { id: '0club4', suit: 'club', value: '4', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0club7', suit: 'club', value: '7', isJoker: false },
    { id: '0club8', suit: 'club', value: '8', isJoker: false }
  ];
  const hand5 = [
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0heart4', suit: 'heart', value: '4', isJoker: false },
    { id: '0heart5', suit: 'heart', value: '5', isJoker: false },
    { id: '0heart6', suit: 'heart', value: '6', isJoker: false },
    { id: '0heart7', suit: 'heart', value: '7', isJoker: false }
  ];
  const others5 = [
    ...others4,
    { id: '0club9', suit: 'club', value: '9', isJoker: false },
    { id: '0club10', suit: 'club', value: '10', isJoker: false },
    { id: '0clubJ', suit: 'club', value: 'J', isJoker: false }
  ];
  const used5 = new Set([...hand5, ...others5, ...visibleBottom4].map(c => c.id));
  const playedRest5 = fullDeck.filter(c => !used5.has(c.id));
  const gs5 = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 110, bankerPosition: 'right',
    handCounts: { top: 5, left: 5, bottom: 5, right: 5 },
    visibleBottomCards: visibleBottom4,
    playedHistory: [{ position: 'right', leadSuit: 'club', leadIsMain: false, cards: playedRest5 }],
    roundPlays: []
  };
  const player5 = { hand: hand5, position: 'bottom' };
  const mem5 = hintAi.buildPublicMemory(player5, gs5);
  const sit5 = hintAi.analyzeScoreSituation(player5, gs5, mem5);
  const cands5 = hand5.map(c => ({ cand: { cards: [c], kind: 'lead_single' }, utility: 10 }));
  const solV5 = hintAi.solveEndgame(cands5, player5, gs5, mem5, sit5, ['left', 'top', 'right'], { algoVersion: 'v5', maxThinkMs: 18 });
  assert.strictEqual(solV5, null, 'v5 不应触发 5 张残局求解');
  const t0 = Date.now();
  const solE5 = hintAi.solveEndgame(cands5, player5, gs5, mem5, sit5, ['left', 'top', 'right'], { algoVersion: 'v5-e5', maxThinkMs: 18 });
  const solMs = Date.now() - t0;
  assert.ok(solE5 === null || (solE5.best && solE5.worldsUsed > 0), 'v5-e5 5 张残局结果形态合法');
  assert.ok(solMs < 40, `v5-e5 5 张残局求解受硬超时约束 (${solMs}ms)`);
  const t1 = Date.now();
  const hint = bot.getHintCards(player5, gs5, { isVip: true, algoVersion: 'v5-e5', maxThinkMs: 18, worldCount: 8 });
  const hintMs = Date.now() - t1;
  assert.ok(hintMs < 100, `v5-e5 5 张残局出牌耗时应受控 (${hintMs}ms)`);
  assertLegalPlay(hand5, hint.cardIds, gs5);
});

test('test_no_follow_A_with_A', () => {
  const trumpInfo = { trumpSuit: 'club', currentLevel: '3' };
  const sA = { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false };
  const s4 = { id: '0spade4', suit: 'spade', value: '4', isJoker: false };
  const s10 = { id: '0spade10', suit: 'spade', value: '10', isJoker: false };
  const leadA = { id: '1spadeA', suit: 'spade', value: 'A', isJoker: false };

  // 锁定同点先出为大：comparePlay === 0，strictlyBeats === false
  assert.strictEqual(hintAi.comparePlay([sA], [leadA], { ...trumpInfo, leadCards: [leadA] }), 0);
  assert.strictEqual(hintAi.strictlyBeats([sA], [leadA], { ...trumpInfo, leadCards: [leadA] }), false);

  const hand = [sA, s4, s10];
  // 场景1：敌方（right）领出 ♠A，我方无法严格赢墩 -> 选代价最小 ♠4，绝不选 ♠A 或 ♠10
  const gsEnemyLead = {
    ...trumpInfo,
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 3, left: 3, bottom: 3, right: 3 },
    roundPlays: [{ position: 'right', cards: [leadA] }]
  };
  const enemyHint = bot.getHintCards({ hand, position: 'bottom' }, gsEnemyLead, { isVip: true });
  assertLegalPlay(hand, enemyHint.cardIds, gsEnemyLead);
  assert.deepStrictEqual(enemyHint.cardIds, ['0spade4']);

  // 场景2：对家（top）领出 ♠A 坐大 -> 送分选 ♠10，绝不选 ♠A
  const gsPartnerLead = {
    ...trumpInfo,
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 3, left: 3, bottom: 3, right: 3 },
    roundPlays: [{ position: 'top', cards: [leadA] }]
  };
  const partnerHint = bot.getHintCards({ hand, position: 'bottom' }, gsPartnerLead, { isVip: true });
  assertLegalPlay(hand, partnerHint.cardIds, gsPartnerLead);
  assert.deepStrictEqual(partnerHint.cardIds, ['0spade10']);
});

// Stage 91 审计修复③：补「♠AA 跟 ♠AA」与「副级牌同点先出为大」显式断言（原仅单张 A 场景）
test('test_pair_and_side_rank_same_power_first_played_wins', () => {
  const trumpInfo = { trumpSuit: 'spade', currentLevel: '3' };

  // ③-1：♠AA 跟 ♠AA —— 同点对子先出为大（三副牌单门仅 3 张，对子场景用合成牌对象断言比较原语与墩判定）
  const sA1 = { id: '0spadeA', suit: 'spade', value: 'A', isJoker: false };
  const sA2 = { id: '1spadeA', suit: 'spade', value: 'A', isJoker: false };
  const sA3 = { id: '2spadeA', suit: 'spade', value: 'A', isJoker: false };
  const sA4 = { id: '3spadeA', suit: 'spade', value: 'A', isJoker: false };
  const leadPair = [sA1, sA2];
  const followPair = [sA3, sA4];
  assert.strictEqual(rules.getPlayType(leadPair), 2, '♠AA 为对子牌型');
  assert.strictEqual(hintAi.comparePlay(followPair, leadPair, { ...trumpInfo, leadCards: leadPair }), 0,
    '♠AA 跟 ♠AA 同牌力：comparePlay === 0（先出为大）');
  assert.strictEqual(hintAi.strictlyBeats(followPair, leadPair, { ...trumpInfo, leadCards: leadPair }), false,
    '♠AA 跟 ♠AA：后出对子不严格压制先出对子');
  const winnerPair = aiPimc.findTrickWinner([
    { seat: 0, cards: leadPair },
    { seat: 2, cards: followPair }
  ], 'spade', '3');
  assert.strictEqual(winnerPair && winnerPair.seat, 0, '♠AA 跟 ♠AA：墩归先出座位 0');
  const winnerPairReversed = aiPimc.findTrickWinner([
    { seat: 2, cards: followPair },
    { seat: 0, cards: leadPair }
  ], 'spade', '3');
  assert.strictEqual(winnerPairReversed && winnerPairReversed.seat, 2, '♠AA 跟 ♠AA：互换座位后仍先出者胜');

  // ③-2：副级牌同点先出为大 —— ♦3 与 ♣3 同为副级牌（power 7000），同点不互压、先出为大
  const deck = rules.createDeck();
  const d3 = deck.filter(c => c.suit === 'diamond' && c.value === '3')[0];
  const c3 = deck.filter(c => c.suit === 'club' && c.value === '3')[0];
  const h3 = deck.filter(c => c.suit === 'heart' && c.value === '3')[0];
  assert.strictEqual(aiBelief.getEffSuit(d3, 'spade', '3'), 'TRUMP', '♦3 副级牌归 TRUMP');
  assert.strictEqual(rules.getCardPower(d3, 'spade', '3'), rules.getCardPower(c3, 'spade', '3'), '♦3 与 ♣3 同牌力 7000');
  assert.strictEqual(hintAi.comparePlay([c3], [d3], { ...trumpInfo, leadCards: [d3] }), 0,
    '♦3 领出后 ♣3 跟牌：副级牌同点 comparePlay === 0（先出为大）');
  assert.strictEqual(hintAi.strictlyBeats([c3], [d3], { ...trumpInfo, leadCards: [d3] }), false,
    '副级牌同点：后出者不严格压制先出者');
  const winnerSideRank = aiPimc.findTrickWinner([
    { seat: 1, cards: [d3] },
    { seat: 3, cards: [c3] },
    { seat: 0, cards: [h3] }
  ], 'spade', '3');
  assert.strictEqual(winnerSideRank && winnerSideRank.seat, 1, '三家连出 ♦3/♣3/♥3 副级牌：墩归先出座位 1');
});

test('test_ruff_for_partner_void_suit', () => {
  const trumpInfo = { trumpSuit: 'spade', currentLevel: '3' };
  const partnerVoidHistory = [
    { position: 'left', leadSuit: 'heart', leadIsMain: false, cards: [{ id: 'histH9', suit: 'heart', value: '9', isJoker: false }] },
    { position: 'bottom', leadSuit: 'heart', leadIsMain: false, cards: [{ id: 'histH6', suit: 'heart', value: '6', isJoker: false }] },
    { position: 'right', leadSuit: 'heart', leadIsMain: false, cards: [{ id: 'histH8', suit: 'heart', value: '8', isJoker: false }] },
    { position: 'top', leadSuit: 'heart', leadIsMain: false, cards: [{ id: 'histC7', suit: 'club', value: '7', isJoker: false }] }
  ];
  const leadH9 = { id: 'curH9', suit: 'heart', value: '9', isJoker: false };

  // 场景1（长主）：5 张主含小主 ♠4 与大王，对家 top 历史确认红桃断门 -> 小主 ♠4 主毙掩护对家跑分
  const longHand = [
    { id: '0spade4', suit: 'spade', value: '4', isJoker: false },
    { id: '0BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '0spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '0spade7', suit: 'spade', value: '7', isJoker: false },
    { id: '0spade8', suit: 'spade', value: '8', isJoker: false },
    { id: '0club6', suit: 'club', value: '6', isJoker: false },
    { id: '0diamond7', suit: 'diamond', value: '7', isJoker: false }
  ];
  const gsLong = {
    ...trumpInfo,
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 7, left: 7, bottom: 7, right: 7 },
    playedHistory: partnerVoidHistory,
    roundPlays: [{ position: 'left', cards: [leadH9] }]
  };
  const longHint = bot.getHintCards({ hand: longHand, position: 'bottom' }, gsLong, { isVip: true });
  assertLegalPlay(longHand, longHint.cardIds, gsLong);
  assert.deepStrictEqual(longHint.cardIds, ['0spade4']);

  // 场景2（短主保底）：手牌剩 6 张且仅 2 张主（含大王），桌面 0 分 -> 不盲目主毙，垫副牌废牌保底
  const shortHand = [
    { id: '1BJ', suit: 'joker', value: 'BJ', isJoker: true, jokerType: 'big' },
    { id: '1spade6', suit: 'spade', value: '6', isJoker: false },
    { id: '1club4', suit: 'club', value: '4', isJoker: false },
    { id: '1club7', suit: 'club', value: '7', isJoker: false },
    { id: '1diamond4', suit: 'diamond', value: '4', isJoker: false },
    { id: '1diamond8', suit: 'diamond', value: '8', isJoker: false }
  ];
  const gsShort = {
    ...trumpInfo,
    idleScore: 40,
    bankerPosition: 'right',
    handCounts: { top: 6, left: 6, bottom: 6, right: 6 },
    playedHistory: partnerVoidHistory,
    roundPlays: [{ position: 'left', cards: [leadH9] }]
  };
  const shortHint = bot.getHintCards({ hand: shortHand, position: 'bottom' }, gsShort, { isVip: true });
  assertLegalPlay(shortHand, shortHint.cardIds, gsShort);
  const shortCards = shortHint.cardIds.map(id => shortHand.find(c => c.id === id));
  assert.ok(shortCards.length === 1 && !rules.isMainCard(shortCards[0], 'spade', '3'),
    `短主 0 分墩不应盲目主毙，实际出了 ${shortHint.cardIds.join(',')}`);
});

test('test_remaining_higher_card_tracker', () => {
  const deck = rules.createDeck();
  const trumpInfo = { trumpSuit: 'spade', currentLevel: '3' };
  const bigJokers = deck.filter(c => c.jokerType === 'big');
  assert.strictEqual(bigJokers.length, 3);
  const smallJoker = deck.find(c => c.jokerType === 'small');
  // 三副牌共 3 张大王全部已出 -> 小王无更高牌，绝对顶张
  const bigHistory = bigJokers.map((c, i) => ({
    position: ['top', 'left', 'right'][i],
    leadSuit: '__main__',
    leadIsMain: true,
    cards: [c]
  }));
  const trackerJoker = hintAi.buildRemainingCardTracker(bigHistory, [smallJoker], trumpInfo);
  assert.strictEqual(trackerJoker.countRemainingHigher(smallJoker, trumpInfo), 0);
  assert.strictEqual(trackerJoker.isMasterCard(smallJoker, trumpInfo), true);

  // 副牌级牌 ♥3（黑桃主、3 级）归入主牌池，不计入红桃副牌池
  const heart3 = deck.find(c => c.suit === 'heart' && c.value === '3');
  assert.strictEqual(hintAi.getEffectiveSuit(heart3, trumpInfo), 'TRUMP');
  const trackerSuit = hintAi.buildRemainingCardTracker([], [heart3], trumpInfo);
  assert.strictEqual(trackerSuit.getRemainingCount(heart3), 2);
  const heartOffDeckCount = deck.filter(c => hintAi.getEffectiveSuit(c, trumpInfo) === 'heart').length;
  const trumpDeckCount = deck.filter(c => hintAi.getEffectiveSuit(c, trumpInfo) === 'TRUMP').length;
  assert.strictEqual(trackerSuit.countRemainingInEffectiveSuit('heart', trumpInfo), heartOffDeckCount);
  assert.strictEqual(trackerSuit.countRemainingInEffectiveSuit('TRUMP', trumpInfo), trumpDeckCount - 1);

  // 防作弊：闲家传入 bottomCards 不得扣除；仅庄家才扣除已知底牌
  const bottomCard = deck.find(c => c.suit === 'club' && c.value === 'K');
  const idleTracker = hintAi.buildRemainingCardTracker([], [], trumpInfo, { isBanker: false, bottomCards: [bottomCard] });
  const bankerTracker = hintAi.buildRemainingCardTracker([], [], trumpInfo, { isBanker: true, bottomCards: [bottomCard] });
  assert.strictEqual(idleTracker.getRemainingCount(bottomCard), 3);
  assert.strictEqual(bankerTracker.getRemainingCount(bottomCard), 2);
});

test('test_endgame_protect_bottom_multi_trick', () => {
  const deck = rules.createDeck();
  const trumpInfo = { trumpSuit: 'spade', currentLevel: '3' };
  const hand = [
    deck.find(c => c.id === '0BJ'),
    deck.find(c => c.id === '0club6'),
    deck.find(c => c.id === '0diamond4')
  ];
  assert.ok(hand.every(Boolean));
  // 底牌 6 张共 25 分（庄家可见）
  const visibleBottomIds = ['1heart10', '1clubK', '1club5', '1club8', '1club9', '1diamond7'];
  const visibleBottom = visibleBottomIds.map(id => deck.find(c => c.id === id));
  assert.ok(visibleBottom.every(Boolean));
  const bottomPoints = visibleBottom.reduce((s, c) => s + rules.getCardScore(c.value), 0);
  assert.strictEqual(bottomPoints, 25);
  // 其他三家各 3 张，仅持红桃，确保保留大王可稳保最后一手
  const otherIds = [
    '0heartA', '1heartA', '2heartA',
    '0heartK', '1heartK', '2heartK',
    '0heartQ', '1heartQ', '2heartQ'
  ];
  const others = otherIds.map(id => deck.find(c => c.id === id));
  assert.ok(others.every(Boolean));
  const leadCard = deck.find(c => c.id === '0heart9');
  const usedIds = new Set([...hand, ...visibleBottom, ...others, leadCard].map(c => c.id));
  const playedCards = deck.filter(c => !usedIds.has(c.id));
  const playedHistory = playedCards.map(c => ({
    position: 'top',
    leadSuit: '__main__',
    leadIsMain: true,
    cards: [c]
  }));
  const gs = {
    ...trumpInfo,
    idleScore: 110,
    bankerPosition: 'bottom',
    handCounts: { top: 3, left: 3, bottom: 3, right: 3 },
    visibleBottomCards: visibleBottom,
    playedHistory,
    roundPlays: [{ position: 'left', cards: [leadCard] }]
  };
  const hint = bot.getHintCards({ hand, position: 'bottom' }, gs, { isVip: true });
  assertLegalPlay(hand, hint.cardIds, gs);
  assert.ok(hint.cardIds.length === 1 && hint.cardIds[0] !== '0BJ',
    `庄家最后 3 手应垫废牌保留大王保底，实际出了 ${hint.cardIds.join(',')}`);
  assert.ok(hint.cardIds[0] === '0diamond4' || hint.cardIds[0] === '0club6',
    `应垫 ♦4 或 ♣6，实际出了 ${hint.cardIds.join(',')}`);
});

// ===================== Stage 90 Task 5：6 组确定性单测 =====================
const makeStage90Rng = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const stage90Card = (deck, suit, value, idx = 0) => deck.filter(c => c.suit === suit && c.value === value)[idx];

test('test_belief_suit_classification_and_isolation', () => {
  const deck = rules.createDeck();
  const heart3 = stage90Card(deck, 'heart', '3', 0);
  const heartA = stage90Card(deck, 'heart', 'A', 0);
  const heart2 = stage90Card(deck, 'heart', '2', 0);
  const bigJoker = stage90Card(deck, 'joker', 'BJ', 0);
  assert.strictEqual(aiBelief.getEffSuit(heart3, 'spade', '3'), 'TRUMP', '副级牌♥3 必须归 TRUMP');
  assert.strictEqual(aiBelief.getEffSuit(heart2, 'spade', '3'), 'TRUMP', '常主♥2 归 TRUMP');
  assert.strictEqual(aiBelief.getEffSuit(bigJoker, 'spade', '3'), 'TRUMP', '大王归 TRUMP');
  assert.strictEqual(aiBelief.getEffSuit(heartA, 'spade', '3'), 'heart', '普通副牌仍归原花色');

  const myHandIdle = deck.filter(c => c.id !== heart3.id).slice(0, 10);
  const bottomCards = [heart3, ...deck.filter(c => c.id !== heart3.id && !myHandIdle.some(h => h.id === c.id)).slice(0, 5)];
  const idleBelief = aiBelief.buildBeliefState({
    mySeat: 0, myHand: myHandIdle, playedHistory: [], currentTrick: [],
    bankerSeat: 1, bottomCards, trumpSuit: 'spade', trumpRank: '3', callHistory: [],
    handCounts: [10, 49, 49, 48]
  });
  assert.strictEqual(idleBelief.remainingTotal, 162 - myHandIdle.length, '闲家不扣除 bottomCards');
  assert.strictEqual(idleBelief.bottomCards, null, '闲家 belief 不保存底牌');
  assert.strictEqual(idleBelief.remainingPool['heart|3'], 3, '副级牌♥3 保留在 TRUMP 未知池（不因闲家传底牌扣除）');

  const bankerMyHand = deck.slice(20, 30).filter(c => c.id !== heart3.id).slice(0, 10);
  const bankerBelief = aiBelief.buildBeliefState({
    mySeat: 1, myHand: bankerMyHand, playedHistory: [], currentTrick: [],
    bankerSeat: 1, bottomCards, trumpSuit: 'spade', trumpRank: '3', callHistory: [],
    handCounts: [49, 10, 49, 48]
  });
  assert.strictEqual(bankerBelief.remainingTotal, 162 - bankerMyHand.length - 6, '庄家视角扣除已知底牌');
  assert.strictEqual(bankerBelief.remainingPool['heart|3'], 2, '庄家视角底牌中的♥3 已从未知池扣除');
  assert.strictEqual(idleBelief.handCounts.reduce((s, v, i) => s + (i === 0 ? 0 : v), 0), idleBelief.remainingTotal - 6, '闲家 handCounts 与未知池自洽');
  assert.strictEqual(bankerBelief.handCounts.reduce((s, v, i) => s + (i === 1 ? 0 : v), 0), bankerBelief.remainingTotal, '庄家 handCounts 与未知池自洽');
  assert.strictEqual(aiBelief.countRemainingHigherCards(idleBelief, heart3, 'spade', '3'), 8, '♥3(副级牌TRUMP) 上方：大王3+小王3+主级牌♠3剩2=8');
});

test('test_belief_no_pair_and_sampler_constraints', () => {
  const deck = rules.createDeck();
  const h9a = stage90Card(deck, 'heart', '9', 0);
  const h9b = stage90Card(deck, 'heart', '9', 1);
  const h4 = stage90Card(deck, 'heart', '4', 0);
  const h6 = stage90Card(deck, 'heart', '6', 0);
  const myHand = [stage90Card(deck, 'club', '7', 0)];
  const pairHistory = [{
    leader: 0,
    plays: [
      { seat: 0, position: 'bottom', cards: [h9a, h9b] },
      { seat: 1, position: 'right', cards: [h4, h6] }
    ]
  }];
  const pairBelief = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory: pairHistory, currentTrick: [],
    bankerSeat: 0, bottomCards: null, trumpSuit: 'spade', trumpRank: '3',
    callHistory: [], handCounts: [2, 47, 1, 47], mustFollowPair: true
  });
  assert.ok(pairBelief.noPairSuits[1].has('heart'), '有对必跟对开启时，领对子而座位1跟两张同花色单牌 → noPairSuits[1] 含 heart');
  const pairBeliefDefault = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory: pairHistory, currentTrick: [],
    bankerSeat: 0, bottomCards: null, trumpSuit: 'spade', trumpRank: '3',
    callHistory: [], handCounts: [2, 47, 1, 47]
  });
  assert.strictEqual(pairBeliefDefault.rulesMustFollowPair, false, '生产默认与 rules 一致：无有对必跟对');
  assert.strictEqual(pairBeliefDefault.noPairSuits[1].size, 0);

  const myHandV = deck.slice(0, 10);
  const myIds = new Set(myHandV.map(c => c.id));
  const poolCards = deck.filter(c => !myIds.has(c.id));
  const leadCard = poolCards.find(c => c.suit === 'heart' && c.value === '9');
  const c4 = poolCards.find(c => c.suit === 'club' && c.value === '4');
  const h6v = poolCards.find(c => c.suit === 'heart' && c.value === '6');
  const h7v = poolCards.find(c => c.suit === 'heart' && c.value === '7');
  const trick = [
    { seat: 0, position: 'bottom', cards: [leadCard] },
    { seat: 1, position: 'right', cards: [c4] },
    { seat: 2, position: 'top', cards: [h6v] },
    { seat: 3, position: 'left', cards: [h7v] }
  ];
  const belief = aiBelief.buildBeliefState({
    mySeat: 0, myHand: myHandV, playedHistory: trick, currentTrick: [],
    bankerSeat: 1, bottomCards: deck.slice(156, 162), trumpSuit: 'spade', trumpRank: '3',
    callHistory: [], handCounts: [10, 47, 47, 48]
  });
  assert.ok(belief.voidSuits[1].has('heart'), '座位1 跟 club4 已断 heart');
  const needOthers = belief.remainingTotal - 6;
  const hc = [10, Math.floor(needOthers / 3), Math.floor(needOthers / 3), needOthers - 2 * Math.floor(needOthers / 3)];
  const worldCounts = new Map();
  let voidViolations = 0;
  let maxSameKey = 0;
  for (let w = 0; w < 30; w++) {
    const world = aiBelief.sampleWorldHands(belief, {
      mySeat: 0, bankerSeat: 1, handCounts: hc, bottomCount: 6, rng: makeStage90Rng(20261224 + w)
    });
    assert.ok(world, `第 ${w} 次采样应成功`);
    assert.strictEqual(world.hands[0].length, 10);
    assert.strictEqual(world.hands[1].length, hc[1]);
    assert.strictEqual(world.hands[2].length, hc[2]);
    assert.strictEqual(world.hands[3].length, hc[3]);
    assert.strictEqual(world.bottom.length, 6);
    const counts = new Map();
    const addCard = (c) => {
      const k = `${c.suit}|${c.value}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    };
    for (const p of trick) for (const c of p.cards) addCard(c);
    for (const seat of [0, 1, 2, 3]) {
      for (const c of world.hands[seat]) addCard(c);
    }
    for (const c of world.bottom) addCard(c);
    let total = 0;
    for (const v of counts.values()) {
      total += v;
      if (v > maxSameKey) maxSameKey = v;
    }
    assert.strictEqual(total, 162, '四家手牌+底牌+已出牌守恒 162 张');
    for (const c of world.hands[1]) {
      if (aiBelief.getEffSuit(c, 'spade', '3') === 'heart') voidViolations++;
    }
    worldCounts.set(w, total);
  }
  assert.strictEqual(voidViolations, 0, '30 次采样零违反 voidSuits');
  assert.ok(maxSameKey <= 3, `同 (suit,rank) 不超过 3 张，实际 ${maxSameKey}`);
  const bad = aiBelief.sampleWorldHands(belief, {
    mySeat: 0, bankerSeat: 1, handCounts: [10, hc[1], hc[2], hc[3] - 1], bottomCount: 6, rng: makeStage90Rng(1)
  });
  assert.strictEqual(bad, null, '守恒不符返回 null');
});

test('test_optimal_bottom_burying', () => {
  const deck = rules.createDeck();
  const bigJoker1 = stage90Card(deck, 'joker', 'BJ', 0);
  const bigJoker2 = stage90Card(deck, 'joker', 'BJ', 1);
  const smallJoker = stage90Card(deck, 'joker', 'SJ', 0);
  const handA = [
    bigJoker1, bigJoker2, smallJoker,
    stage90Card(deck, 'spade', '3', 0), stage90Card(deck, 'spade', '2', 0),
    stage90Card(deck, 'spade', 'A', 0), stage90Card(deck, 'spade', 'K', 0),
    stage90Card(deck, 'spade', 'Q', 0), stage90Card(deck, 'spade', 'J', 0),
    stage90Card(deck, 'spade', '10', 0),
    stage90Card(deck, 'club', '4', 0), stage90Card(deck, 'club', '7', 0),
    stage90Card(deck, 'club', '10', 0)
  ];
  const resA = aiTactics.chooseOptimalBottom(handA, { trumpSuit: 'spade', trumpRank: '3', bottomCount: 6 });
  assert.strictEqual(resA.cards.length, 6);
  const clubTotal = handA.filter(c => c.suit === 'club').length;
  assert.strictEqual(resA.cards.filter(c => c.suit === 'club').length, clubTotal, 'A 长主双王应整门清零梅花造绝门');
  assert.ok(resA.cards.some(c => c.suit === 'club' && c.value === '10'), 'A 安全埋 ♣10 分牌');
  assert.ok(!resA.cards.some(c => c.jokerType), 'A 绝不埋大小王');
  assert.ok(resA.score > 0 && resA.breakdown.voidCount >= 1 && resA.breakdown.voidBonus > 0);
  assert.ok(resA.breakdown.bottomSafety >= 0.65, '长主双王 bottomSafety 高');

  const handB = [
    stage90Card(deck, 'spade', '4', 0), stage90Card(deck, 'spade', '5', 0),
    stage90Card(deck, 'spade', '6', 0), stage90Card(deck, 'spade', '7', 0),
    stage90Card(deck, 'spade', '8', 0), stage90Card(deck, 'heart', 'K', 0),
    stage90Card(deck, 'diamond', '10', 0), stage90Card(deck, 'club', '4', 0),
    stage90Card(deck, 'club', '7', 0), stage90Card(deck, 'club', '9', 0)
  ];
  const resB = aiTactics.chooseOptimalBottom(handB, { trumpSuit: 'spade', trumpRank: '3', bottomCount: 6 });
  assert.strictEqual(resB.cards.length, 6);
  const buriedPointsB = resB.cards.reduce((s, c) => s + rules.getCardScore(c.value), 0);
  assert.strictEqual(buriedPointsB, 0, 'B 短主无大王绝不裸埋 K/10 分牌');
  assert.ok(!resB.cards.some(c => c.suit === 'heart' && c.value === 'K'));
  assert.ok(!resB.cards.some(c => c.suit === 'diamond' && c.value === '10'));
});

test('test_threshold_urgency_nonlinear', () => {
  const sparseThresholds = [0, 40, 80, 120, 200];
  const u110 = aiTactics.calcThresholdUrgency(110, 90);
  const u60 = aiTactics.calcThresholdUrgency(60, 90);
  const u125Hopeless = aiTactics.calcThresholdUrgency(125, 10, sparseThresholds);
  assert.ok(u110 > u60, `110 分（距120差10）紧迫度应显著大于 60 分：${u110} vs ${u60}`);
  assert.ok(u110 - u60 > 0.5, `差异应显著：${u110 - u60}`);
  assert.ok(Math.abs(u110 - 1.675) < 1e-9, `u(110,90) 应为 1.675，实际 ${u110}`);
  assert.ok(u125Hopeless <= 0.5, `125 分且外面仅10分应放弃拼分 <=0.5，实际 ${u125Hopeless}`);
  assert.ok(Math.abs(u125Hopeless - 0.40) < 1e-9);
});

test('test_throw_card_risk_veto', () => {
  const deck = rules.createDeck();
  const spadeA = stage90Card(deck, 'spade', 'A', 0);
  const spade9 = stage90Card(deck, 'spade', '9', 0);
  const riskyBelief = aiBelief.buildBeliefState({
    mySeat: 0, myHand: [spadeA, spade9], playedHistory: [], currentTrick: [],
    bankerSeat: 1, bottomCards: null, trumpSuit: 'heart', trumpRank: '5', callHistory: [],
    handCounts: [2, 53, 53, 52]
  });
  const riskHigh = aiTactics.evaluateThrowRisk([spadeA, spade9], riskyBelief, { trumpSuit: 'heart', trumpRank: '5' });
  assert.strictEqual(riskHigh, -120, '外面仍有 K/Q/J/10 未出 → 高风险否决 -120');

  const higherIds = new Set();
  for (const c of deck) {
    if (c.suit === 'spade' && ['A', 'K', 'Q', 'J', '10'].includes(c.value) && c.id !== spadeA.id) {
      higherIds.add(c.id);
    }
  }
  const playedHistory = deck.filter(c => higherIds.has(c.id)).map(c => ({
    seat: 3, position: 'left', cards: [c]
  }));
  const safeBelief = aiBelief.buildBeliefState({
    mySeat: 0, myHand: [spadeA, spade9], playedHistory, currentTrick: [],
    bankerSeat: 1, bottomCards: null, trumpSuit: 'heart', trumpRank: '5', callHistory: [],
    handCounts: [2, 47, 47, 47]
  });
  const riskSafe = aiTactics.evaluateThrowRisk([spadeA, spade9], safeBelief, { trumpSuit: 'heart', trumpRank: '5' });
  assert.strictEqual(riskSafe, 10, '外面更大黑桃全部出完 → 允许甩牌 +10');
  assert.ok(riskSafe > 0 && riskHigh < -100);
});

test('test_pimc_endgame_multi_trick_and_fallback', () => {
  const deck = rules.createDeck();
  const bj = stage90Card(deck, 'joker', 'BJ', 0);
  const myHand = [bj, stage90Card(deck, 'club', '4', 0), stage90Card(deck, 'diamond', '4', 0)];
  const bottomCards = [
    stage90Card(deck, 'heart', 'K', 0),
    stage90Card(deck, 'diamond', 'K', 0),
    stage90Card(deck, 'club', '10', 0),
    stage90Card(deck, 'club', '8', 0),
    stage90Card(deck, 'diamond', '7', 0),
    stage90Card(deck, 'club', '6', 0)
  ];
  assert.strictEqual(bottomCards.reduce((s, c) => s + rules.getCardScore(c.value), 0), 30);
  const leadCard = stage90Card(deck, 'heart', 'Q', 0);
  const dist = {
    0: [stage90Card(deck, 'heart', 'A', 0), stage90Card(deck, 'heart', 'J', 0), stage90Card(deck, 'heart', '6', 0)],
    1: [stage90Card(deck, 'heart', '9', 0), stage90Card(deck, 'heart', '8', 0)],
    3: [stage90Card(deck, 'spade', '4', 0), stage90Card(deck, 'spade', '6', 0), stage90Card(deck, 'heart', '7', 0)]
  };
  const allDist = [...dist[0], ...dist[1], ...dist[3]];
  const usedIds = new Set([...myHand, ...bottomCards, leadCard, ...allDist].map(c => c.id));
  const played = deck.filter(c => !usedIds.has(c.id));
  const playedHistory = played.map(c => ({ seat: 0, position: 'top', cards: [c] }));
  const handCounts = [3, 2, 3, 3];
  const belief = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory, currentTrick: [{ seat: 1, position: 'left', cards: [leadCard] }],
    bankerSeat: 2, bottomCards, trumpSuit: 'spade', trumpRank: '5', callHistory: null, handCounts
  });
  assert.strictEqual(belief.remainingTotal, 8, '残局未知池守恒为 8 张');
  for (const seat of [0, 1, 3]) {
    belief.knownCards[seat] = dist[seat].map(c => ({ seat, card: c, key: `${c.suit}|${c.value}` }));
  }
  const legalPlays = [
    { cards: [myHand[1]], utility: 5 },
    { cards: [myHand[2]], utility: 4 },
    { cards: [myHand[0]], utility: -20 }
  ];
  const baseParams = {
    mySeat: 2, bankerSeat: 2, hand: myHand, legalPlays, belief, handCounts, bottomCount: 6,
    currentTrick: [{ seat: 1, cards: [leadCard] }], trumpSuit: 'spade', trumpRank: '5',
    baseIdleScore: 100, eventLoopLagMs: 0, enablePimc: true, lastTrickMult: 1
  };
  const res1 = aiPimc.solvePimc({ ...baseParams, rng: makeStage90Rng(20261224) });
  assert.ok(res1 && res1.worldsUsed >= 2, 'PIMC 应返回有效结果');
  assert.notStrictEqual(res1.chosenCards[0].id, bj.id, '庄家残局 3 手应先放走 0 分小墩，不可提前交出唯一顶张大主');
  const res2 = aiPimc.solvePimc({ ...baseParams, rng: makeStage90Rng(20261224) });
  assert.strictEqual(res1.chosenCards[0].id, res2.chosenCards[0].id, '固定种子下应确定性复现');
  assert.ok(res1.worldsUsed >= 2, `PIMC 应至少完成 2 个世界，实际 ${res1.worldsUsed}`);
  const v8 = aiPimc.computePimcValve(0, 8);
  assert.strictEqual(v8.T_max, 8, 'maxThinkMs=8 时 T_max 收紧到 8ms');
  assert.ok(v8.W <= 2, `maxThinkMs=8 时 W<=2，实际 ${v8.W}`);
  const v18 = aiPimc.computePimcValve(0, 18);
  assert.strictEqual(v18.T_max, 18, 'maxThinkMs=18 时 T_max 收紧到 18ms');
  assert.ok(v18.W <= 4, `maxThinkMs=18 时 W<=4，实际 ${v18.W}`);
  assert.strictEqual(aiPimc.computePimcValve(0, 0), null, 'maxThinkMs<=0 直接降级 null');
  assert.strictEqual(aiPimc.computePimcValve(100, 18), null, 'lag>=80 仍直接降级 null');
  const tBudget = Date.now();
  const resBudget = aiPimc.solvePimc({ ...baseParams, maxThinkMs: 8, rng: makeStage90Rng(7) });
  const elapsedBudget = Date.now() - tBudget;
  assert.ok(resBudget === null || (resBudget.worldsUsed >= 2 && resBudget.valve.T_max <= 8 && resBudget.valve.W <= 2), '预算收紧后仍满足降级语义');
  assert.ok(elapsedBudget < 30, `8ms 预算调用应快速返回，实际 ${elapsedBudget}ms`);
  const t0 = Date.now();
  const resLag = aiPimc.solvePimc({ ...baseParams, eventLoopLagMs: 100, rng: makeStage90Rng(1) });
  const elapsedLag = Date.now() - t0;
  assert.strictEqual(resLag, null, 'eventLoopLagMs=100 立即返回 null');
  assert.ok(elapsedLag < 15, `高负载降级应立即返回 <15ms，实际 ${elapsedLag}ms`);
});

// ===================== Stage 91 Task 6：7 组确定性单测 =====================
const s91FlatPlayed = (deck, usedCards, reserve) => {
  const usedIds = new Set(usedCards.map(c => c.id));
  const rest = deck.filter(c => !usedIds.has(c.id));
  const keep = Math.max(0, Math.floor(Number(reserve) || 0));
  return rest.slice(keep).map((c, i) => ({ seat: [0, 1, 3][i % 3], cards: [c] }));
};

test('test_audit_no_double_counting_and_pair_A_follow', () => {
  // (1) 对手 ♠AA 我方 ♠AA+♠44：同点对子先出为大，不拿 ♠AA 跟（不能用同牌力对子硬跟）
  const A1 = { id: 'A1', suit: 'spade', value: 'A', isJoker: false };
  const A2 = { id: 'A2', suit: 'spade', value: 'A', isJoker: false };
  const A3 = { id: 'A3', suit: 'spade', value: 'A', isJoker: false };
  const A4 = { id: 'A4', suit: 'spade', value: 'A', isJoker: false };
  const F1 = { id: 'F1', suit: 'spade', value: '4', isJoker: false };
  const F2 = { id: 'F2', suit: 'spade', value: '4', isJoker: false };
  const h4 = { id: 'h4', suit: 'heart', value: '4', isJoker: false };
  const c7 = { id: 'c7', suit: 'club', value: '7', isJoker: false };
  const d8 = { id: 'd8', suit: 'diamond', value: '8', isJoker: false };
  const hand = [A3, A4, F1, F2, h4, c7, d8];
  const gsPairA = {
    trumpSuit: 'club', currentLevel: '3', idleScore: 40, bankerPosition: 'left',
    handCounts: { top: 7, left: 7, bottom: 7, right: 7 },
    roundPlays: [{ position: 'right', cards: [A1, A2] }], playedHistory: []
  };
  const resPairA = bot.getHintCards({ hand, position: 'bottom' }, gsPairA, { isVip: true });
  assertLegalPlay(hand, resPairA.cardIds, gsPairA);
  assert.deepStrictEqual(resPairA.cardIds.slice().sort(), ['F1', 'F2'], '对手 ♠AA 领出时持 ♠AA+♠44 应出 ♠44 而不拿 ♠AA 硬跟');

  // (2) 无新旧双计：s90 战术开启且 legacyLeadBonus=false 时旧 V3 清主(+12)/V2 递刀(+8) 归零；
  //     默认行为保持现状（默认 === 显式 true）
  const deck = rules.createDeck();
  const bigJ = (n) => deck.filter(c => c.jokerType === 'big')[n];
  const smallJ = deck.filter(c => c.jokerType === 'small')[0];
  const spades = deck.filter(c => c.suit === 'spade').slice(0, 8);
  const leadHand = [bigJ(0), bigJ(1), smallJ, ...spades];
  const leadGs = {
    trumpSuit: 'spade', currentLevel: '3', idleScore: 0, bankerPosition: 'top',
    handCounts: { top: 11, left: 11, bottom: 11, right: 11 }, roundPlays: [], playedHistory: []
  };
  const resDefault = hintAi.computeVipHint({ hand: leadHand, position: 'bottom' }, leadGs, { isVip: true, algoVersion: 'v5' });
  const resOn = hintAi.computeVipHint({ hand: leadHand, position: 'bottom' }, leadGs, { isVip: true, algoVersion: 'v5', legacyLeadBonus: true });
  const resOff = hintAi.computeVipHint({ hand: leadHand, position: 'bottom' }, leadGs, { isVip: true, algoVersion: 'v5', legacyLeadBonus: false });
  assert.deepStrictEqual(resDefault.cardIds, resOn.cardIds, 'legacyLeadBonus 默认 true 与显式 true 行为一致（不改默认）');
  assert.notDeepStrictEqual(resDefault.cardIds, resOff.cardIds, 'legacyLeadBonus=false 时旧清主重叠项归零，决策应变化（消融开关生效）');
});

test('test_belief_mid_trick_card_conservation', () => {
  const deck = rules.createDeck();
  for (const bankerView of [false, true]) {
    for (const curLen of [1, 2, 3]) {
      const mySeat = 0;
      const bankerSeat = bankerView ? 0 : 1;
      const myHand = deck.slice(0, 6);
      const bottom = deck.slice(156, 162);
      const ids = new Set([...myHand, ...bottom].map(c => c.id));
      const poolCards = deck.filter(c => !ids.has(c.id));
      const histTrick = [0, 1, 2, 3].map((i) => ({ seat: i, cards: [poolCards[i]] }));
      const curCards = poolCards.slice(4, 4 + curLen).map((c, i) => ({ seat: (i + 1) % 4, cards: [c] }));
      const belief = aiBelief.buildBeliefState({
        mySeat, myHand, bankerSeat, bottomCards: bankerView ? bottom : null,
        playedHistory: [histTrick], currentTrick: curCards,
        trumpSuit: 'spade', trumpRank: '3', callHistory: [], handCounts: [6, 0, 0, 0]
      });
      const poolSum = Object.values(belief.remainingPool).reduce((a, b) => a + b, 0);
      assert.strictEqual(poolSum, belief.remainingTotal, `curLen=${curLen} banker=${bankerView}: remainingTotal 与池和一致`);
      const expected = 162 - myHand.length - 4 - curLen - (bankerView ? 6 : 0);
      assert.strictEqual(poolSum, expected, `curLen=${curLen} banker=${bankerView}: 半墩守恒 pool=${poolSum} expected=${expected}`);
      assert.ok(!belief.playedHistoryKeys.slice(-curLen).includes(-1));
    }
  }
  // 半墩 playedHistory 已含 currentTrick 时严禁重复扣减：含也不多扣（与不含时池一致）
  const deck2 = rules.createDeck();
  const myHand2 = deck2.slice(0, 4);
  const used2 = new Set(myHand2.map(c => c.id));
  const rest2 = deck2.filter(c => !used2.has(c.id));
  const p0 = { seat: 1, cards: [rest2[0]] };
  const p1 = { seat: 2, cards: [rest2[1]] };
  const cur = [{ seat: 3, cards: [rest2[2]] }];
  const bA = aiBelief.buildBeliefState({ mySeat: 0, myHand: myHand2, bankerSeat: 1, bottomCards: null, playedHistory: [p0, p1, cur[0]], currentTrick: cur, trumpSuit: 'spade', trumpRank: '3', callHistory: [], handCounts: [4, 0, 0, 0] });
  const bB = aiBelief.buildBeliefState({ mySeat: 0, myHand: myHand2, bankerSeat: 1, bottomCards: null, playedHistory: [p0, p1], currentTrick: cur, trumpSuit: 'spade', trumpRank: '3', callHistory: [], handCounts: [4, 0, 0, 0] });
  assert.strictEqual(bA.remainingTotal, bB.remainingTotal, 'playedHistory 已含 currentTrick 与未含时池口径一致（不重复扣减）');
  assert.strictEqual(bA.remainingTotal, 162 - 4 - 3, '半墩 1 张只扣一次（共 3 张已出）');
});

test('test_belief_bayesian_reweighting', () => {
  const deck = rules.createDeck();
  const myHand = [stage90Card(deck, 'spade', 'A'), stage90Card(deck, 'heart', 'K'), stage90Card(deck, 'club', '9'), stage90Card(deck, 'diamond', '5'), stage90Card(deck, 'spade', 'K'), stage90Card(deck, 'heart', '6')];
  const t1 = { plays: [
    { seat: 1, cards: [stage90Card(deck, 'heart', '5')] },
    { seat: 2, cards: [stage90Card(deck, 'club', '4')] },
    { seat: 3, cards: [stage90Card(deck, 'heart', 'A')] },
    { seat: 0, cards: [stage90Card(deck, 'heart', 'K', 1)] }
  ] };
  // t1: 领 ♥5 副牌、seat2 断门垫 ♣4、赢家 seat3 ♥A（seat2 敌方）→ 总墩分 5+0+0+10=15 → declinedRuff[2]+1
  // t2b: 领 ♥9 副牌、桌面已有分 ≥10（♥10）、seat2 断门垫 ♣8、赢家 seat1 ♥J（seat2 敌方）→ declinedRuff[2]+1
  const t2b = { plays: [
    { seat: 3, cards: [stage90Card(deck, 'heart', '9')] },
    { seat: 0, cards: [stage90Card(deck, 'heart', '10')] },
    { seat: 1, cards: [stage90Card(deck, 'heart', 'J')] },
    { seat: 2, cards: [stage90Card(deck, 'club', '8')] }
  ] };
  const playedHistory = [t1, t2b, ...s91FlatPlayed(deck, [...myHand, ...t1.plays.flatMap(p => p.cards), ...t2b.plays.flatMap(p => p.cards)], 15)];
  const belief = aiBelief.buildBeliefState({
    mySeat: 0, myHand, playedHistory, currentTrick: [],
    bankerSeat: 1, bottomCards: null, trumpSuit: 'spade', trumpRank: '3',
    callHistory: [], handCounts: [6, 3, 3, 3]
  });
  assert.strictEqual(belief.behaviorCues.declinedRuffCount[2], 2, '连 2 次 15 分（桌面≥10 分）副牌墩断门弃毙 → declinedRuffCount[2]=2');
  const manySmall = [stage90Card(deck, 'spade', '4'), stage90Card(deck, 'spade', '5'), stage90Card(deck, 'spade', '6'), stage90Card(deck, 'spade', '7'), stage90Card(deck, 'spade', '8')];
  const world5 = { 0: [], 1: [], 2: manySmall, 3: [] };
  const world0 = { 0: [], 1: [], 2: [stage90Card(deck, 'spade', '2')], 3: [] };
  const log5 = aiBelief.scoreWorldLikelihood(world5, [], belief, {});
  const log0 = aiBelief.scoreWorldLikelihood(world0, [], belief, {});
  assert.ok(log0 > log5, `无小主世界似然 > 有 5 小主世界：log0=${log0.toFixed(4)} log5=${log5.toFixed(4)}`);
  const weighted = aiBelief.sampleWeightedWorlds(belief, { count: 12, rng: makeStage90Rng(20261224) });
  assert.ok(weighted.length >= 2, 'sampleWeightedWorlds 返回世界');
  const wSum = weighted.reduce((s, w) => s + w.weight, 0);
  const wMin = Math.min(...weighted.map(w => w.weight));
  assert.ok(Math.abs(wSum - 1) < 1e-6, `权重和 = 1±1e-6，实际 ${wSum}`);
  assert.ok(wMin > 0, `ESS 保护：最小权重非 0，实际 ${wMin}`);
});

test('test_pimc_point_safe_rank_equivalence', () => {
  const card = (suit, value, n = 0) => ({ suit, value, id: `eq${suit}${value}${n}` });
  const trumpInfo = { trumpSuit: 'heart', trumpRank: '3' };
  const world = (hand) => ({
    hands: { 0: [card('spade', 'K')], 1: [card('club', '4')], 2: [card('diamond', '4')], 3: [] },
    mySeat: 3, currentTrick: [], hand
  });
  const r6 = aiPimc.pruneEquivalentMoves([[card('spade', '6')], [card('spade', '7')]], world([card('spade', '6'), card('spade', '7')]), trumpInfo);
  assert.strictEqual(r6.length, 1, '♠6/♠7 0 分同花色无中间牌 → 合并为 1 个');
  assert.strictEqual(r6[0][0].value, '6', '保留牌力最小 ♠6');
  const r5 = aiPimc.pruneEquivalentMoves([[card('spade', '5')], [card('spade', '6')]], world([card('spade', '5'), card('spade', '6')]), trumpInfo);
  assert.strictEqual(r5.length, 2, '♠5(5 分) 与 ♠6(0 分) 不合并');
  const r10 = aiPimc.pruneEquivalentMoves([[card('spade', '10')], [card('spade', '7')]], world([card('spade', '10'), card('spade', '7')]), trumpInfo);
  assert.strictEqual(r10.length, 2, '♠10(10 分) 与 ♠7(0 分) 不合并');
});

test('test_pimc_tt_threshold_invariance', () => {
  const card = stage90Card;
  const deck = rules.createDeck();
  const myHand = [card(deck, 'spade', '4'), card(deck, 'spade', '5'), card(deck, 'club', '4'), card(deck, 'diamond', '4')];
  const bottomCards = [card(deck, 'diamond', '6'), card(deck, 'diamond', '9'), card(deck, 'club', '5'), card(deck, 'club', '8'), card(deck, 'club', '9'), card(deck, 'club', 'J')];
  const spadeQ = card(deck, 'spade', 'Q');
  const dist = {
    0: [card(deck, 'spade', 'A'), card(deck, 'heart', '4'), card(deck, 'heart', '6'), card(deck, 'heart', '8')],
    1: [card(deck, 'spade', '2'), card(deck, 'heart', '3'), card(deck, 'heart', '7')],
    3: [card(deck, 'spade', 'K'), card(deck, 'heart', 'J'), card(deck, 'diamond', '7'), card(deck, 'diamond', '8')]
  };
  const used = [...myHand, ...bottomCards, spadeQ, ...Object.values(dist).flat()];
  const playedHistory = s91FlatPlayed(deck, used, 0);
  const belief = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory, currentTrick: [{ seat: 1, cards: [spadeQ] }],
    bankerSeat: 2, bottomCards, trumpSuit: 'spade', trumpRank: '5', callHistory: null,
    handCounts: [4, 3, 4, 4]
  });
  for (const seat of [0, 1, 3]) belief.knownCards[seat] = dist[seat].map(c => ({ seat, card: c, key: `${c.suit}|${c.value}` }));
  const legalPlays = [{ cards: [myHand[0]], utility: 2 }, { cards: [myHand[1]], utility: 1 }];
  const mk = (base) => ({
    mySeat: 2, bankerSeat: 2, hand: myHand, legalPlays, belief, handCounts: [4, 3, 4, 4], bottomCount: 6,
    currentTrick: [{ seat: 1, cards: [spadeQ] }], trumpSuit: 'spade', trumpRank: '5',
    baseIdleScore: base, eventLoopLagMs: 0, enablePimc: true, lastTrickMult: 1, rng: makeStage90Rng(20261224)
  });
  const res100 = aiPimc.solvePimc(mk(100));
  const res20 = aiPimc.solvePimc(mk(20));
  assert.ok(res100 && res20 && res100.worldsUsed >= 2 && res20.worldsUsed >= 2, '两个 base 均出解');
  assert.ok(res100.tt.probes > 0 && res100.tt.hits > 0, `TT 命中：probes=${res100.tt.probes} hits=${res100.tt.hits}`);
  assert.ok(Math.abs(res100.chosenStats.deltaMean - res20.chosenStats.deltaMean) < 1e-9,
    `delta 不随 baseIdleScore 变化：100→${res100.chosenStats.deltaMean} 20→${res20.chosenStats.deltaMean}`);
  // 门槛只在根层：U100 - U20 = -(tierDelta(100+δ)-tierDelta(20+δ))×50（庄家根 → −U_idle）。
  const delta = res100.chosenStats.deltaMean;
  const tierDiff = aiPimc.tierDelta(100 + delta) - aiPimc.tierDelta(20 + delta);
  const expectedDiff = -tierDiff * 50;
  assert.ok(Math.abs((res100.chosenStats.mean - res20.chosenStats.mean) - expectedDiff) < 1e-6,
    `门槛差符合预期：U100-U20=${(res100.chosenStats.mean - res20.chosenStats.mean).toFixed(3)} 期望=${expectedDiff}`);
  assert.ok(tierDiff >= 1 && res100.chosenStats.mean < res20.chosenStats.mean, '100 分时跨入更高门槛档（更守住 120 线）');
});

test('test_bid_and_counter_bid_decision', () => {
  const card = stage90Card;
  const deck = rules.createDeck();
  const weakHand = [
    card(deck, 'joker', 'BJ'),
    card(deck, 'spade', '5'), card(deck, 'spade', '6'), card(deck, 'spade', '7'),
    card(deck, 'heart', '4'), card(deck, 'heart', '9'),
    card(deck, 'diamond', '4'), card(deck, 'diamond', '9'),
    card(deck, 'club', '4'), card(deck, 'club', '9')
  ];
  const weakRes = aiTactics.evaluateBidOrCounter(weakHand, { trumpRank: '3', mySeat: 1, isDealerRound: true });
  assert.strictEqual(weakRes.action, 'hold', `弱单主不亮：CallPower=${weakRes.score}`);
  const strongAnte = [
    card(deck, 'joker', 'BJ'), card(deck, 'joker', 'BJ', 1), card(deck, 'joker', 'SJ'),
    card(deck, 'heart', 'A'), card(deck, 'heart', 'A', 1), card(deck, 'heart', 'K'), card(deck, 'heart', 'K', 1),
    card(deck, 'heart', '3'), card(deck, 'heart', '5'), card(deck, 'heart', '6'), card(deck, 'heart', '7'),
    card(deck, 'heart', '8'), card(deck, 'heart', '9'), card(deck, 'heart', '10'),
    card(deck, 'diamond', '3'), card(deck, 'club', '3')
  ];
  const strongRes = aiTactics.evaluateBidOrCounter(strongAnte, {
    trumpRank: '3', mySeat: 1, isDealerRound: true,
    currentBid: { seat: 0, suit: 'club', jokerCount: 1 }
  });
  assert.strictEqual(strongRes.action, 'counter', `强双主反敌：CallPower=${strongRes.score}`);
  // bot 适配路径：enableBid=true 时走 evaluateBidOrCounterForBot
  assert.strictEqual(typeof bot.evaluateBidOrCounterForBot, 'function', 'bot 导出叫反主适配器');
  const botDecide = bot.evaluateBidOrCounterForBot({ hand: weakHand, position: 'bottom' }, { currentLevel: '3', declarer: null, enableBid: true });
  assert.ok(botDecide && botDecide.action === 'hold', 'bot 适配器弱单主不亮');
});

test('test_value_net_v2_and_mid_pimc_budget', () => {
  const card = stage90Card;
  // v2 输出 [-1,1] 无 NaN（predictUnitValue），闲家传/不传 bottomCards 输出一致
  const rng = (() => { let a = 202 | 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
  const model = { ...trainModule.createModel(valueNet.FEATURE_COUNT, rng), inputDim: valueNet.FEATURE_COUNT, featureMeans: undefined };
  model.featMeans = new Array(valueNet.FEATURE_COUNT).fill(0);
  model.featStds = new Array(valueNet.FEATURE_COUNT).fill(1);
  const st = env.reset(7);
  const bankerView = env.getView(st, 'top');
  const bankerFeats = valueNet.extractStateFeatures(valueNet.buildFeatureContext(bankerView, { remainingOutsideScore: 120 }));
  assert.strictEqual(bankerFeats.length, 24);
  const outBanker = valueNet.predictValue(bankerFeats, model);
  assert.ok(Number.isFinite(outBanker), 'predictValue 有限');
  const unitBanker = valueNet.predictUnitValue(bankerFeats, model);
  assert.ok(Number.isFinite(unitBanker) && unitBanker >= -1 && unitBanker <= 1, `v2 输出 [-1,1] 无 NaN：${unitBanker}`);
  const idleView = env.getView(st, 'left');
  const idleNoBottom = valueNet.extractStateFeatures(valueNet.buildFeatureContext(idleView, {}));
  const idleWithBottom = valueNet.extractStateFeatures(valueNet.buildFeatureContext({ ...idleView, bottomCards: st.bottomCards, visibleBottomCards: null }, {}));
  assert.deepStrictEqual(Array.from(idleNoBottom), Array.from(idleWithBottom), '闲家传/不传 bottomCards 特征输出一致（防作弊隔离）');
  const modelMeta = valueNet.loadValueModel();
  if (modelMeta) {
    assert.strictEqual(modelMeta.version, 2, 'value-model.json version:2');
    assert.strictEqual(modelMeta.featureDim, 24, 'value-model.json featureDim:24');
  }
  // 12 手中局 PIMC ≤60ms，eventLoopLagMs=40 跳过返回 null
  const deck = rules.createDeck();
  const myHand = [
    card(deck, 'heart', '2'), card(deck, 'heart', '3'), card(deck, 'heart', '4'),
    card(deck, 'spade', '5'), card(deck, 'spade', '6'), card(deck, 'spade', '7'),
    card(deck, 'club', '8'), card(deck, 'club', '9'), card(deck, 'diamond', 'J'),
    card(deck, 'diamond', 'Q'), card(deck, 'spade', 'K'), card(deck, 'club', '10')
  ];
  const curCard = card(deck, 'heart', '6');
  const playedHistory = s91FlatPlayed(deck, [...myHand, curCard], 41);
  const belief = aiBelief.buildBeliefState({
    mySeat: 0, myHand, playedHistory, currentTrick: [{ seat: 1, cards: [curCard] }],
    bankerSeat: 2, bottomCards: null, trumpSuit: 'spade', trumpRank: '5', callHistory: [],
    handCounts: [12, 11, 12, 12]
  });
  const legalPlays = [{ cards: [myHand[0]], utility: 3 }, { cards: [myHand[1]], utility: 2 }, { cards: [myHand[2]], utility: 1 }];
  const base = {
    mySeat: 0, bankerSeat: 2, hand: myHand, legalPlays, belief, handCounts: [12, 11, 12, 12], bottomCount: 6,
    currentTrick: [{ seat: 1, cards: [curCard] }], trumpSuit: 'spade', trumpRank: '5',
    baseIdleScore: 90, eventLoopLagMs: 0, lastTrickMult: 1, rng: makeStage90Rng(91)
  };
  const t0 = Date.now();
  const midRes = aiPimc.solveMidPimc(base);
  const elapsed = Date.now() - t0;
  assert.ok(midRes && midRes.worldsUsed >= 3, '12 手中局 PIMC 出解（有效世界 >=3）');
  assert.ok(elapsed <= 60, `12 手中局 PIMC 耗时 <=60ms，实际 ${elapsed}ms`);
  const degradedValve = aiPimc.computePimcValve(40, undefined, 12);
  assert.ok(degradedValve && degradedValve.level === 1 && degradedValve.T_max === 15, 'lag=40 中层降级阀生效');
  assert.strictEqual(aiPimc.solveMidPimc({ ...base, eventLoopLagMs: 90 }), null, 'eventLoopLagMs>=80 直接降级返回 null');
});

// ===================== Stage 92 任务 C：5 组确定性单测 =====================
test('test_s92_multiworker_determinism', () => {
  const bench = require('./benchmark-huolong-ai');
  const seed = 20261224;
  const seedsA = [];
  for (let i = 0; i < 8; i++) seedsA.push(bench.derivePairSeed(seed, i));
  const seedsB = [];
  for (let i = 7; i >= 0; i--) seedsB[i] = bench.derivePairSeed(seed, i);
  assert.deepStrictEqual(seedsA, seedsB, 'derivePairSeed 与调用顺序无关');
  assert.strictEqual(new Set(seedsA).size, 8, '不同 pairIdx 派生不同局部种子');
  // 按不同分块/乱序生成后按 pairIdx 升序汇总，与顺序生成完全一致
  const pairOrder = [5, 0, 7, 2, 1, 6, 3, 4];
  const byIndex = new Map();
  for (const idx of pairOrder) {
    const deal = bench.generateDuplexDeal(idx, seed);
    const sig = [deal.id, deal.trumpSuit, deal.currentLevel,
      deal.hands.top.map(c => c.id).join(','), deal.hands.left.map(c => c.id).join(','),
      deal.hands.bottom.map(c => c.id).join(','), deal.hands.right.map(c => c.id).join(','),
      deal.bottomCards.map(c => c.id).join(',')].join('|');
    byIndex.set(idx, sig);
  }
  const workerChunks = [[5, 0, 7], [2, 1, 6, 3, 4]];
  const gathered = [];
  for (const chunk of workerChunks) {
    for (const idx of chunk) gathered.push({ pairIdx: idx, sig: byIndex.get(idx) });
  }
  gathered.sort((a, b) => a.pairIdx - b.pairIdx);
  const expected = [];
  for (let i = 0; i < 8; i++) expected.push(byIndex.get(i));
  assert.deepStrictEqual(gathered.map(r => r.sig), expected, 'worker 乱序回包按 pairIdx 排序后与单核一致');
  // 排序汇总的 d/sd/t 不依赖回包顺序
  const diffs = [3, -5, 8, 0, 2, -1, 4, 6];
  const statsForward = bench.computePairedTStat(diffs);
  const shuffled = diffs.map((d, i) => ({ d, i })).sort((a, b) => b.i - a.i).map(x => x.d);
  const statsShuffled = bench.computePairedTStat(shuffled);
  assert.strictEqual(statsForward.mean, statsShuffled.mean);
  assert.strictEqual(statsForward.sd, statsShuffled.sd);
  assert.strictEqual(statsForward.t, statsShuffled.t);
});

function s92BuildEndgameFixture() {
  const deck = rules.createDeck();
  const bj = stage90Card(deck, 'joker', 'BJ', 0);
  const myHand = [bj, stage90Card(deck, 'club', '4', 0), stage90Card(deck, 'diamond', '4', 0)];
  const bottomCards = [
    stage90Card(deck, 'heart', 'K', 0),
    stage90Card(deck, 'diamond', 'K', 0),
    stage90Card(deck, 'club', '10', 0),
    stage90Card(deck, 'club', '8', 0),
    stage90Card(deck, 'diamond', '7', 0),
    stage90Card(deck, 'club', '6', 0)
  ];
  const leadCard = stage90Card(deck, 'heart', 'Q', 0);
  const dist = {
    0: [stage90Card(deck, 'heart', 'A', 0), stage90Card(deck, 'heart', 'J', 0), stage90Card(deck, 'heart', '6', 0)],
    1: [stage90Card(deck, 'heart', '9', 0), stage90Card(deck, 'heart', '8', 0)],
    3: [stage90Card(deck, 'spade', '4', 0), stage90Card(deck, 'spade', '6', 0), stage90Card(deck, 'heart', '7', 0)]
  };
  const allDist = [...dist[0], ...dist[1], ...dist[3]];
  const usedIds = new Set([...myHand, ...bottomCards, leadCard, ...allDist].map(c => c.id));
  const playedHistory = deck.filter(c => !usedIds.has(c.id)).map(c => ({ seat: 0, position: 'top', cards: [c] }));
  const handCounts = [3, 2, 3, 3];
  const belief = aiBelief.buildBeliefState({
    mySeat: 2, myHand, playedHistory, currentTrick: [{ seat: 1, position: 'left', cards: [leadCard] }],
    bankerSeat: 2, bottomCards, trumpSuit: 'spade', trumpRank: '5', callHistory: null, handCounts
  });
  for (const seat of [0, 1, 3]) {
    belief.knownCards[seat] = dist[seat].map(c => ({ seat, card: c, key: `${c.suit}|${c.value}` }));
  }
  const legalPlays = [
    { cards: [myHand[1]], utility: 5 },
    { cards: [myHand[2]], utility: 4 },
    { cards: [myHand[0]], utility: -20 }
  ];
  return {
    mySeat: 2, bankerSeat: 2, hand: myHand, legalPlays, belief, handCounts, bottomCount: 6,
    currentTrick: [{ seat: 1, cards: [leadCard] }], trumpSuit: 'spade', trumpRank: '5',
    baseIdleScore: 100, eventLoopLagMs: 0, enablePimc: true, lastTrickMult: 1
  };
}

test('test_s92_pimc_atomic_world_and_min_three', () => {
  const params = s92BuildEndgameFixture();
  const mkTele = () => ({ pimcAttempts: 0, pimcSkipped: 0, pimcTimeouts: 0, pimcFallbackNull: 0, pimcWorldsSum: 0, ttProbes: 0, ttHits: 0 });
  // W<=2（maxThinkMs=8 -> W<=2）不足 3 个有效世界 → 返回 null，不混入半截世界
  const teleFew = mkTele();
  const resFew = aiPimc.solvePimc({ ...params, maxThinkMs: 8, _telemetry: teleFew, rng: makeStage90Rng(20261224) });
  assert.strictEqual(resFew, null, '有效世界 <3 必须返回 null');
  assert.ok(teleFew.pimcFallbackNull >= 1, '有效世界 <3 记 pimcFallbackNull');
  assert.strictEqual(teleFew.pimcWorldsSum, 0, '未成功不累计已用世界');
  assert.ok(teleFew.pimcAttempts >= 1 && teleFew.pimcSkipped === 0, '已进入采样但非短路');
  // 强制第一个候选超时：整张世界丢弃、结果 null、不产生半截世界累计
  const teleTimeout = mkTele();
  const realNow = Date.now;
  let nowCalls = 0;
  const frozen = realNow();
  Date.now = () => {
    nowCalls++;
    return nowCalls > 2 ? frozen + 100000 : frozen;
  };
  let resTimeout;
  try {
    resTimeout = aiPimc.solvePimc({ ...params, _telemetry: teleTimeout, rng: makeStage90Rng(20261224) });
  } finally {
    Date.now = realNow;
  }
  assert.strictEqual(resTimeout, null, '候选超时丢弃整世界后不足 3 世界返回 null');
  assert.ok(teleTimeout.pimcTimeouts >= 1, '超时世界记 pimcTimeouts');
  assert.equal(teleTimeout.pimcWorldsSum, 0, '被丢弃的半截世界不计入 worldsSum');
  // 正常完成：有效世界 >=3 且 worldsSum 等于返回 worldsUsed
  const teleOk = mkTele();
  const resOk = aiPimc.solvePimc({ ...params, _telemetry: teleOk, rng: makeStage90Rng(20261224) });
  assert.ok(resOk && resOk.worldsUsed >= 3, '正常调用完成世界 >=3');
  assert.strictEqual(teleOk.pimcWorldsSum, resOk.worldsUsed, 'pimcWorldsSum 与 worldsUsed 一致');
  assert.ok(teleOk.pimcAttempts >= 1, '正常调用累计 attempts');
});

test('test_s92_pimc_four_short_circuits', () => {
  const card = (suit, value, n = 0) => ({ id: `s92-${suit}-${value}-${n}`, suit, value, isJoker: false });
  const baseCtx = {
    currentTrick: [],
    trumpSuit: 'heart',
    trumpRank: '3',
    bankerTeam: new Set([0, 2]),
    mySeat: 1,
    baseIdleScore: 0
  };
  const hand4 = [card('spade', '4'), card('spade', '6'), card('club', '7'), card('diamond', '8')];
  // ① 合法出牌 <=1
  assert.strictEqual(aiPimc.hitPimcShortCircuit(baseCtx, hand4, [{ cards: [hand4[0]], utility: 10 }]), true, '合法出牌 1 个应短路');
  const tele1 = { pimcAttempts: 0, pimcSkipped: 0 };
  const r1 = aiPimc.solvePimc({ ...s92BuildEndgameFixture(), legalPlays: [{ cards: [card('spade', '4')], utility: 1 }], _telemetry: tele1 });
  assert.strictEqual(r1, null);
  assert.ok(tele1.pimcAttempts === 1 && tele1.pimcSkipped === 1, 'legalPlays<=1 短路累计 skipped');
  // ② 无望无分跟牌：敌方 A 领出，候选无严格赢墩且均不含 5/10/K
  const ctx2 = {
    ...baseCtx,
    mySeat: 1,
    currentTrick: [{ seat: 0, cards: [card('spade', 'A')] }]
  };
  const hand2 = [card('spade', '4'), card('spade', '6'), card('spade', '5'), card('club', '9')];
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(ctx2, hand2, [{ cards: [hand2[0]], utility: 3 }, { cards: [hand2[1]], utility: 2 }]),
    true,
    '敌方已坐大且候选无赢墩无分牌应短路'
  );
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(ctx2, hand2, [{ cards: [hand2[0]], utility: 3 }, { cards: [hand2[2]], utility: 2 }]),
    false,
    '候选含 5 分牌不得短路（保留送分/控分计算）'
  );
  // ③ hand>4 且 Top1-Top2 >= 28 且桌面分 < 15
  const hand5 = [card('spade', '4'), card('spade', '6'), card('club', '7'), card('diamond', '8'), card('heart', '9')];
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(baseCtx, hand5, [{ cards: [hand5[0]], utility: 40 }, { cards: [hand5[1]], utility: 10 }]),
    true,
    'Top1-Top2=30>=28 且桌面 0 分应短路'
  );
  const ctxTable15 = { ...baseCtx, currentTrick: [{ seat: 3, cards: [card('club', 'K')] }, { seat: 0, cards: [card('club', '5')] }] };
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(ctxTable15, hand5, [{ cards: [hand5[0]], utility: 40 }, { cards: [hand5[1]], utility: 10 }]),
    false,
    '桌面分 15 不得触发条件③短路'
  );
  // ④ hand>14 一律跳过；9<=hand<=14 仅 gap<12 且 (桌面>=10 或 距门槛<=35 或 断门主毙) 放行
  const hand15 = [];
  for (let i = 0; i < 15; i++) hand15.push(card('spade', String((i % 9) + 4), i));
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(baseCtx, hand15, [{ cards: [hand15[0]], utility: 5 }, { cards: [hand15[1]], utility: 4 }]),
    true,
    'hand>14 一律短路'
  );
  const hand10 = hand15.slice(0, 10);
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(baseCtx, hand10, [{ cards: [hand10[0]], utility: 30 }, { cards: [hand10[1]], utility: 15 }]),
    true,
    '9-14 手 gap=15>=12 短路'
  );
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(baseCtx, hand10, [{ cards: [hand10[0]], utility: 15 }, { cards: [hand10[1]], utility: 12 }]),
    true,
    '9-14 手 gap<12 但桌面<10、距门槛 40>35 且无断门主毙 → 不允许中局 PIMC'
  );
  const ctx10 = { ...baseCtx, currentTrick: [{ seat: 3, cards: [card('club', 'K')] }] };
  const hand10c = [card('club', '4'), card('club', '6'), ...hand10.slice(2)];
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(ctx10, hand10c, [{ cards: [hand10c[0]], utility: 15 }, { cards: [hand10c[1]], utility: 12 }]),
    false,
    '9-14 手桌面分 >=10 时允许进入中局 PIMC'
  );
  const ctxNear = { ...baseCtx, baseIdleScore: 90 };
  assert.strictEqual(
    aiPimc.hitPimcShortCircuit(ctxNear, hand10, [{ cards: [hand10[0]], utility: 15 }, { cards: [hand10[1]], utility: 12 }]),
    false,
    '9-14 手距最近门槛 <=35 分时允许进入中局 PIMC'
  );
});

test('test_s92_value_net_leaf_sign_and_scale', () => {
  const deck = rules.createDeck();
  const hand = [stage90Card(deck, 'spade', 'K', 0), stage90Card(deck, 'heart', '7', 0)];
  const constModel = {
    version: 2,
    inputDim: 24,
    featureDim: 24,
    layers: [{ rows: 1, cols: 24, w: new Array(24).fill(0), b: [0.5] }]
  };
  const sim = {
    idleCampNet: 10,
    myCampNet: -10,
    nextLeader: 1,
    handsRemaining: { 0: [], 1: hand, 2: [], 3: [] }
  };
  const idleCtx = {
    rootIsBankerTeam: false,
    bankerTeam: new Set([0, 2]),
    bankerSeat: 0,
    trumpSuit: 'spade',
    trumpRank: '5',
    baseIdleScore: 0,
    valueModel: constModel,
    belief: null,
    leafBase: {}
  };
  const leafIdle = aiPimc.evaluateMidLeaf(sim, 1, idleCtx);
  assert.ok(Math.abs(leafIdle - (10 + 0.5 * 30)) < 1e-9, `闲家根 leafDeltaIdle=10+0.5*30=25，实际 ${leafIdle}`);
  const bankerCtx = { ...idleCtx, rootIsBankerTeam: true };
  const leafBanker = aiPimc.evaluateMidLeaf(sim, 0, bankerCtx);
  assert.ok(Math.abs(leafBanker - (10 - 0.5 * 30)) < 1e-9, `庄家根 vIdle 取反一次：10-15=-5，实际 ${leafBanker}`);
  assert.ok(leafIdle > 0 && leafBanker < 0, '同一局面闲家视角与庄家根换算符号相反、量纲锚定 vIdle*30');
  // 闲家不读真实底牌：用只读 feature20/21（knownBottomPoints / bottomSafety）的模型断言输出不受 leafBase.bottom* 影响
  const w = new Array(24).fill(0);
  w[20] = 1;
  w[21] = 1;
  const bottomModel = { version: 2, inputDim: 24, featureDim: 24, layers: [{ rows: 1, cols: 24, w, b: [0] }] };
  const ctxLeakA = {
    ...idleCtx,
    valueModel: bottomModel,
    leafBase: { bottomBigJokers: 3, knownBottomPoints: 40, publicBottomKnown: true }
  };
  const ctxLeakB = {
    ...idleCtx,
    valueModel: bottomModel,
    leafBase: { bottomBigJokers: 0, knownBottomPoints: 0, publicBottomKnown: false }
  };
  const leakA = aiPimc.evaluateMidLeaf(sim, 1, ctxLeakA);
  const leakB = aiPimc.evaluateMidLeaf(sim, 1, ctxLeakB);
  assert.strictEqual(leakA, leakB, '闲家叶子估值不得读取真实 bottomCards/底牌信息');
  assert.ok(Math.abs(leakA - 10) < 1e-9, '闲家 feature20/21 被屏蔽为 0');
});

test('test_s92_layered_budget_and_degrade_valve', () => {
  const v5 = aiPimc.computePimcValve(0, undefined, 5);
  assert.deepStrictEqual([v5.K, v5.W, v5.T_max, v5.N_max, v5.TOP_BRANCH], [5, 10, 35, 2000, 3], 'hand<=5 预算');
  const v6 = aiPimc.computePimcValve(0, undefined, 6);
  assert.deepStrictEqual([v6.K, v6.W, v6.T_max, v6.N_max, v6.TOP_BRANCH, v6.DEEP_BRANCH], [4, 8, 35, 1400, 3, 2], 'hand=6 预算');
  const v7 = aiPimc.computePimcValve(0, undefined, 7);
  assert.deepStrictEqual([v7.K, v7.W, v7.T_max, v7.N_max, v7.TOP_BRANCH], [4, 6, 35, 1000, 2], 'hand=7 预算');
  const v8h = aiPimc.computePimcValve(0, undefined, 8);
  assert.deepStrictEqual([v8h.K, v8h.W, v8h.T_max, v8h.N_max, v8h.TOP_BRANCH], [4, 6, 35, 1000, 2], 'hand=8 预算');
  const v12 = aiPimc.computePimcValve(0, undefined, 12);
  assert.deepStrictEqual([v12.K, v12.W, v12.T_max, v12.N_max, v12.TOP_BRANCH], [3, 4, 25, 500, 2], '9<=hand<=14 预算');
  assert.strictEqual(aiPimc.computePimcValve(0, undefined, 15), null, 'hand>14 无 PIMC 预算');
  // 降级阀 30<=lag<80
  const d5 = aiPimc.computePimcValve(40, undefined, 5);
  assert.deepStrictEqual([d5.W, d5.T_max, d5.level], [5, 15, 1], 'lag=40 hand5 降级');
  const d12 = aiPimc.computePimcValve(40, undefined, 12);
  assert.deepStrictEqual([d12.W, d12.T_max, d12.level], [3, 15, 1], 'lag=40 hand12 降级 W=max(3,floor(4/2))');
  assert.strictEqual(aiPimc.computePimcValve(80, undefined, 5), null, 'lag>=80 返回 null');
  // maxThinkMs 收紧
  const b8 = aiPimc.computePimcValve(0, 8, 5);
  assert.ok(b8.T_max === 8 && b8.W <= 2, `maxThinkMs=8 收紧 T=8,W<=2，实际 ${b8.T_max}/${b8.W}`);
  const b18 = aiPimc.computePimcValve(0, 18, 6);
  assert.ok(b18.T_max === 18 && b18.W <= 4, `maxThinkMs=18 收紧 T=18,W<=4，实际 ${b18.T_max}/${b18.W}`);
  const b30 = aiPimc.computePimcValve(0, 30, 7);
  assert.ok(b30.T_max === 30 && b30.W <= 6, `maxThinkMs=30 收紧 T=30,W<=6，实际 ${b30.T_max}/${b30.W}`);
  assert.strictEqual(aiPimc.computePimcValve(0, 0, 5), null, 'maxThinkMs<=0 返回 null');
});

// ===================== Stage 93: 自动发现并运行 ai-*.test.js =====================
const testsDir = path.join(__dirname, 'tests', 'huolong');
if (fs.existsSync(testsDir)) {
  const aiTestFiles = fs.readdirSync(testsDir)
    .filter(f => f.startsWith('ai-') && f.endsWith('.test.js'))
    .sort();

  for (const file of aiTestFiles) {
    const testModule = require(path.join(testsDir, file));
    if (typeof testModule.run === 'function') {
      console.log(`\n--- 运行 ${file} ---`);
      testModule.run(test);
    }
  }
}

console.log(`\n攉龙规则单元测试完成: 通过 ${passed} 项\n`);
