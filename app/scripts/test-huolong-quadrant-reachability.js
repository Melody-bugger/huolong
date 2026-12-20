/**
 * 攉龙象限 4（blowout）与底牌大王分支合成局可达性回归
 * 用法：npm run test:quadrant
 */
const assert = require('assert');
const { createDeck, getCardScore, isMainCard } = require('../games/huolong/rules');
const hintAi = require('../games/huolong/hint-ai');
const benchmark = require('./benchmark-huolong-ai');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

function assertZeroPeekInput(player, gs) {
  assert.ok(player && Array.isArray(player.hand), '零透视校验失败：player.hand 必须为当前玩家手牌数组');
  assert.ok(typeof player.position === 'string' && player.position.length > 0, '零透视校验失败：player.position 必须存在');
  assert.ok(gs && typeof gs === 'object', '零透视校验失败：gs 必须存在');
  for (const forbidden of ['hands', 'otherHands', 'deck']) {
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(gs, forbidden),
      false,
      `零透视校验失败：gs 不得包含隐藏手牌字段 ${forbidden}`
    );
  }
  if (player.position !== gs.bankerPosition && (gs.bottomBigJokers || 0) === 0) {
    const vb = gs.visibleBottomCards;
    const isEmpty = vb === null || (Array.isArray(vb) && vb.length === 0);
    assert.strictEqual(isEmpty, true, '零透视校验失败：非庄家且无大王底牌时 visibleBottomCards 必须为 null 或空数组');
  }
}

function createCardPicker() {
  const deck = createDeck();
  const byId = new Map(deck.map(c => [c.id, c]));
  const used = new Set();
  return {
    deck,
    byId,
    markId(id) {
      const card = byId.get(id);
      if (!card) throw new Error(`合成局构造失败：牌 ${id} 不存在`);
      if (used.has(card.id)) throw new Error(`合成局构造失败：牌 ${id} 重复使用`);
      used.add(card.id);
      return card;
    },
    take(predicate, count, label) {
      const picked = [];
      for (const card of deck) {
        if (used.has(card.id) || !predicate(card)) continue;
        used.add(card.id);
        picked.push(card);
        if (picked.length === count) break;
      }
      if (picked.length !== count) {
        throw new Error(`合成局构造失败：${label} 需要 ${count} 张牌，实际找到 ${picked.length} 张`);
      }
      return picked;
    }
  };
}

function buildScenarioA() {
  const p = createCardPicker();
  const hand = [p.markId('0heart4'), p.markId('0club7')];
  const playedHistory = [
    { position: 'left', playerIndex: 1, cards: [p.markId('0heart10')], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'top', playerIndex: 0, cards: [p.markId('0club4')], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'right', playerIndex: 3, cards: [p.markId('0diamond5')], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'bottom', playerIndex: 2, cards: [p.markId('0club6')], leadSuit: 'heart', leadIsMain: false, leadCount: 1 }
  ];
  const player = { position: 'left', hand };
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    bankerPosition: 'top',
    idleScore: 15,
    roundPlays: [],
    playedHistory,
    handCounts: { top: 38, left: 2, bottom: 38, right: 38 },
    visibleBottomCards: null,
    bottomBigJokers: 0
  };
  return { player, gs };
}

function buildScenarioB() {
  const p = createCardPicker();
  const handIds = ['0spade4', '0heart5', '0club6', '0diamond7', '0spade8', '0heart9', '0clubJ', '0diamondQ'];
  const hand = handIds.map(id => p.markId(id));
  const bottomIds = ['1club4', '1club6', '1club7', '1club8', '1club9', '1clubJ'];
  const bottomCards = bottomIds.map(id => p.markId(id));
  const player = { position: 'top', hand };
  const gs = {
    trumpSuit: 'spade',
    currentLevel: '3',
    bankerPosition: 'top',
    idleScore: 0,
    roundPlays: [],
    playedHistory: [],
    handCounts: { top: 8, left: 8, bottom: 8, right: 8 },
    visibleBottomCards: bottomCards,
    bottomBigJokers: 0
  };
  return { player, gs };
}

function buildScenarioC(bigJokerCount) {
  const p = createCardPicker();
  const trumpSuit = 'spade';
  const currentLevel = '3';
  const mainHand = [p.markId('0spade4'), p.markId('1spade6')];
  const restHand = p.take(
    c => !c.isJoker && !isMainCard(c, trumpSuit, currentLevel) && c.value !== 'A' && getCardScore(c.value) === 0,
    6,
    '闲家散手牌'
  );
  const handCards = [...mainHand, ...restHand];
  const scoreCards = p.take(c => !c.isJoker && getCardScore(c.value) === 10, 8, '已出 10 分牌');
  const leadMain = p.markId('2spade4');
  const rightMain = p.markId('1spade7');
  const bottomMain = p.markId('2spade6');
  const topOffMain = p.take(
    c => !c.isJoker && !isMainCard(c, trumpSuit, currentLevel) && getCardScore(c.value) === 0 && c.value !== 'A',
    1,
    '庄家断主信号牌'
  )[0];
  const zeroCards = p.take(
    c => !c.isJoker && !isMainCard(c, trumpSuit, currentLevel) && getCardScore(c.value) === 0 && c.value !== 'A',
    8,
    '已出零分牌'
  );

  const playedHistory = [
    { position: 'left', playerIndex: 1, cards: [scoreCards[0]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'top', playerIndex: 0, cards: [scoreCards[7]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'right', playerIndex: 3, cards: [zeroCards[0]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
    { position: 'bottom', playerIndex: 2, cards: [zeroCards[1]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 }
  ];
  for (let t = 1; t < 4; t++) {
    playedHistory.push(
      { position: 'left', playerIndex: 1, cards: [scoreCards[t]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
      { position: 'top', playerIndex: 0, cards: [zeroCards[t + 1]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
      { position: 'right', playerIndex: 3, cards: [scoreCards[t + 3]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 },
      { position: 'bottom', playerIndex: 2, cards: [zeroCards[t + 4]], leadSuit: 'heart', leadIsMain: false, leadCount: 1 }
    );
  }
  playedHistory.push(
    { position: 'left', playerIndex: 1, cards: [leadMain], leadSuit: '__main__', leadIsMain: true, leadCount: 1 },
    { position: 'top', playerIndex: 0, cards: [topOffMain], leadSuit: '__main__', leadIsMain: true, leadCount: 1 },
    { position: 'right', playerIndex: 3, cards: [rightMain], leadSuit: '__main__', leadIsMain: true, leadCount: 1 },
    { position: 'bottom', playerIndex: 2, cards: [bottomMain], leadSuit: '__main__', leadIsMain: true, leadCount: 1 }
  );

  const bigJokers = p.take(c => c.jokerType === 'big', bigJokerCount, '底牌大王');
  const otherBottom = p.take(
    c => !c.isJoker && getCardScore(c.value) === 0 && c.value !== 'A',
    6 - bigJokerCount,
    '底牌零分牌'
  );
  const bottomCards = [...bigJokers, ...otherBottom];
  const player = { position: 'left', hand: handCards };
  const gs = {
    trumpSuit,
    currentLevel,
    bankerPosition: 'top',
    idleScore: 70,
    roundPlays: [],
    playedHistory,
    handCounts: { top: 34, left: 8, bottom: 34, right: 34 },
    visibleBottomCards: bottomCards,
    bottomBigJokers: bigJokerCount
  };
  return { player, gs };
}

function forceBigJokersIntoBottom(baseDeal, k) {
  const hands = {
    top: [...baseDeal.hands.top],
    left: [...baseDeal.hands.left],
    bottom: [...baseDeal.hands.bottom],
    right: [...baseDeal.hands.right]
  };
  const bottomCards = [...baseDeal.bottomCards];
  const countBigInBottom = () => bottomCards.filter(c => c.jokerType === 'big').length;
  const seats = ['top', 'bottom', 'left', 'right'];
  let guard = 0;
  while (countBigInBottom() < k) {
    if (guard++ > 20) throw new Error('强制大王底牌交换失败：循环次数超限');
    let swapped = false;
    for (const seat of seats) {
      const bjIdx = hands[seat].findIndex(c => c.jokerType === 'big');
      if (bjIdx === -1) continue;
      let outIdx = bottomCards.findIndex(c => c.jokerType !== 'big' && !c.isJoker && getCardScore(c.value) === 0);
      if (outIdx === -1) outIdx = bottomCards.findIndex(c => c.jokerType !== 'big');
      if (outIdx === -1) throw new Error('强制大王底牌交换失败：底牌无可用交换牌');
      const inCard = hands[seat][bjIdx];
      const outCard = bottomCards[outIdx];
      bottomCards[outIdx] = inCard;
      hands[seat][bjIdx] = outCard;
      swapped = true;
      break;
    }
    if (!swapped) throw new Error('强制大王底牌交换失败：手牌中无大王可交换');
  }
  while (countBigInBottom() > k) {
    const bjIdx = bottomCards.findIndex(c => c.jokerType === 'big');
    const bjCard = bottomCards[bjIdx];
    bottomCards[bjIdx] = hands.top[0];
    hands.top[0] = bjCard;
  }
  return {
    ...baseDeal,
    hands,
    bottomCards,
    bottomBigJokers: countBigInBottom(),
    synthetic: true
  };
}

console.log('\n=== 攉龙象限 4 与底牌大王分支合成局可达性回归 ===');

test('场景A：象限 4·闲家零封终局（bankerScore===0 且己方手分===0）命中 blowout', () => {
  const { player, gs } = buildScenarioA();
  assertZeroPeekInput(player, gs);
  const memory = hintAi.buildPublicMemory(player, gs);
  assert.strictEqual(memory.remainingOutsideScore, 285, '场外剩余分应补齐至 300（285 + idleScore 15）');
  assert.strictEqual(gs.idleScore + memory.remainingOutsideScore + memory.tableScore >= 300, true);
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  assert.strictEqual(situation.amBankerTeam, false);
  assertZeroPeekInput(player, gs);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.strictEqual(tradeoff.blowoutPossible, true);
  assert.strictEqual(tradeoff.quadrantLabel, 'blowout');
  assert.strictEqual(tradeoff.dynamicScoreStakes, 1.55);
  assert.ok(tradeoff.bottomProtectWeight >= 1.35, `bottomProtectWeight 应 >=1.35，实际 ${tradeoff.bottomProtectWeight}`);
  assertZeroPeekInput(player, gs);
  const vipRes = hintAi.computeVipHint(player, gs, {
    algoVersion: 'v5-b',
    worldCount: 8,
    maxThinkMs: Number.MAX_SAFE_INTEGER
  });
  assert.ok(vipRes.analysis, 'computeVipHint 应返回 analysis');
  assert.strictEqual(vipRes.analysis.quadrantLabel, 'blowout');
  assert.ok(Array.isArray(vipRes.cardIds) && vipRes.cardIds.length > 0, 'computeVipHint 应返回合法牌');
});

test('场景B：象限 4·庄家零封末盘（idleScore===0 且 tricksLeft<=12）命中 blowout', () => {
  const { player, gs } = buildScenarioB();
  assertZeroPeekInput(player, gs);
  const memory = hintAi.buildPublicMemory(player, gs);
  const situation = hintAi.analyzeScoreSituation(player, gs, memory);
  assert.strictEqual(situation.amBankerTeam, true);
  assert.strictEqual(situation.idleScore, 0);
  assert.ok(situation.tricksLeft <= 12, `tricksLeft 应 <=12，实际 ${situation.tricksLeft}`);
  assert.strictEqual(situation.mode, 'banker_blowout_hunt');
  assertZeroPeekInput(player, gs);
  const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
  assert.strictEqual(tradeoff.blowoutPossible, true);
  assert.strictEqual(tradeoff.quadrantLabel, 'blowout');
  assert.strictEqual(tradeoff.dynamicScoreStakes, 1.55);
  assert.ok(tradeoff.bottomProtectWeight >= 1.35, `bottomProtectWeight 应 >=1.35，实际 ${tradeoff.bottomProtectWeight}`);
  assertZeroPeekInput(player, gs);
  const vipRes = hintAi.computeVipHint(player, gs, {
    algoVersion: 'v5-b',
    worldCount: 8,
    maxThinkMs: Number.MAX_SAFE_INTEGER
  });
  assert.ok(vipRes.analysis, 'computeVipHint 应返回 analysis');
  assert.strictEqual(vipRes.analysis.quadrantLabel, 'blowout');
});

test('场景C：底牌含 1/2/3 张大王（公开可见）实际走到 bottomValueFactor1/2/3 分支', () => {
  const expectedFactor = { 1: 1.65, 2: 2.20, 3: 2.60 };
  const tradeoffs = {};
  for (const k of [1, 2, 3]) {
    const { player, gs } = buildScenarioC(k);
    assert.strictEqual(gs.bottomBigJokers, k);
    assertZeroPeekInput(player, gs);
    const memory = hintAi.buildPublicMemory(player, gs);
    assert.strictEqual(memory.bottomBigJokers, k, `memory.bottomBigJokers 应等于 ${k}`);
    const situation = hintAi.analyzeScoreSituation(player, gs, memory);
    assertZeroPeekInput(player, gs);
    const tradeoff = hintAi.computeBottomVsScoreTradeoff(player, gs, memory, situation, hintAi.DEFAULT_V5_WEIGHTS);
    assert.strictEqual(tradeoff.bottomValueFactor, expectedFactor[k], `大王底牌 ${k} 张应命中 bottomValueFactor${k}`);
    assert.strictEqual(tradeoff.quadrantLabel, 'q1');
    tradeoffs[k] = tradeoff;
    assertZeroPeekInput(player, gs);
    const vipRes = hintAi.computeVipHint(player, gs, {
      algoVersion: 'v5-b',
      worldCount: 8,
      maxThinkMs: Number.MAX_SAFE_INTEGER
    });
    assert.ok(vipRes.analysis, 'computeVipHint 应返回 analysis');
    assert.strictEqual(vipRes.analysis.quadrantLabel, 'q1');
  }
  assert.ok(tradeoffs[1].bottomProtectWeight <= tradeoffs[2].bottomProtectWeight);
  assert.ok(tradeoffs[2].bottomProtectWeight <= tradeoffs[3].bottomProtectWeight);
  assert.ok(tradeoffs[1].bottomProtectWeight < tradeoffs[2].bottomProtectWeight, '1→2 张大王 bottomProtectWeight 应上升（2→3 受 clamp 上限饱和）');
});

test('场景C-2：[SYNTHETIC] 16 副强制大王底牌局（1/2/3 张循环）v5-b vs v5 诊断对比', () => {
  const baseDeals = benchmark.generateDeals(16, 50000);
  const deals = baseDeals.map((d, i) => forceBigJokersIntoBottom(d, (i % 3) + 1));
  deals.forEach((d, i) => {
    const totalCards = [
      ...d.hands.top, ...d.hands.left, ...d.hands.bottom, ...d.hands.right, ...d.bottomCards
    ];
    assert.strictEqual(d.hands.top.length, 39);
    assert.strictEqual(d.hands.left.length, 39);
    assert.strictEqual(d.hands.bottom.length, 39);
    assert.strictEqual(d.hands.right.length, 39);
    assert.strictEqual(d.bottomCards.length, 6);
    assert.strictEqual(totalCards.length, 162);
    assert.strictEqual(new Set(totalCards.map(c => c.id)).size, 162);
    assert.strictEqual(d.bottomBigJokers, (i % 3) + 1);
    assert.strictEqual(d.bottomCards.filter(c => c.jokerType === 'big').length, (i % 3) + 1);
    assert.strictEqual(d.synthetic, true);
  });
  const r = benchmark.runDuplicateMatchup(deals, 'v5-b', 'v5', { worldCount: 8, maxThinkMs: 500 });
  assert.strictEqual(r.bigJokerCount, 16);
  assert.notStrictEqual(r.bigJokerAvgDiff, null);
  assert.strictEqual(Number.isFinite(r.bigJokerAvgDiff), true);
  console.log(`  [SYNTHETIC] 强制大王底牌 16 副（1/2/3 张循环）v5-b vs v5: avgDiff=${r.avgDiff.toFixed(2)} 胜/平/负=${r.winDeals}/${r.tieDeals}/${r.lossDeals} bigJokerCount=${r.bigJokerCount} bigJokerAvgDiff=${r.bigJokerAvgDiff.toFixed(2)}（仅供诊断，不计入晋级）`);
});

console.log(`\n象限 4 与底牌大王分支合成局可达性回归完成: 通过 ${passed} 项\n`);
