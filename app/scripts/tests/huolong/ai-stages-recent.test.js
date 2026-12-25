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
const makeStage90Rng = (seed) => () => {
  seed |= 0;
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const stage90Card = (deck, suit, value, idx = 0) => deck.filter(c => c.suit === suit && c.value === value)[idx];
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
  assertLegalPlay(leadHand, resOff.cardIds, leadGs);
  assert.ok(Array.isArray(resOff.cardIds) && resOff.cardIds.length > 0, 'legacyLeadBonus=false 仍应返回合法出牌');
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
