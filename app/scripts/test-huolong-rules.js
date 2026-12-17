/**
 * 攉龙核心规则与机器人策略单元测试
 * 用法：node app/scripts/test-huolong-rules.js
 */
const assert = require('assert');
const rules = require('../games/huolong/rules');
const bot = require('../games/huolong/bot');
const { createSettlementHandlers } = require('../games/huolong/settlement');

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

  // 对手出红桃 9，VIP 应选最小能压过的红桃 J（而非红桃 A）
  const gsWin = {
    trumpSuit: 'spade',
    currentLevel: '3',
    roundPlays: [{ position: 'right', cards: [{ id: 'rh9', suit: 'heart', value: '9', isJoker: false }] }]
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

test('endGame：闲家0分触发庄家打通（+100/-100 且机器人不写库积分）', () => {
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
  // P_left 是机器人，不应出现在 adjustUserScore 中
  assert.ok(!env.scoreAdjustments.some(x => x.name === 'P_left'));
  assert.strictEqual(env.scoreAdjustments.find(x => x.name === 'P_bottom').delta, 100);
  assert.strictEqual(env.scoreAdjustments.find(x => x.name === 'P_right').delta, -100);
  assert.strictEqual(env.recordedMatches.length, 1);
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

console.log(`\n攉龙规则单元测试完成: 通过 ${passed} 项\n`);
