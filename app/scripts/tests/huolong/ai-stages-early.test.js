/**
 * 攉龙 Stage 90-92 确定性 AI 单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const aiBelief = require('../../../games/huolong/ai-belief');
const aiTactics = require('../../../games/huolong/ai-tactics');
const aiPimc = require('../../../games/huolong/ai-pimc');
const hintAi = require('../../../games/huolong/hint-ai');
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


function run(test) {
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

}

module.exports = { run };
