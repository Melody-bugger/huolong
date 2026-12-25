/**
 * 攉龙 Stage 90-92 确定性 AI 单元测试（拆分自 test-huolong-rules.js）
 */
'use strict';
const assert = require('assert');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const env = require('../../../games/huolong/env');
const aiBelief = require('../../../games/huolong/ai-belief');
const aiTactics = require('../../../games/huolong/ai-tactics');
const aiPimc = require('../../../games/huolong/ai-pimc');
const hintAi = require('../../../games/huolong/hint-ai');
const trainModule = require('../../train-huolong-value');
const valueNet = require('../../../games/huolong/value-net');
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
  const bench = require('../../benchmark-huolong-ai');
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

}

module.exports = { run };
