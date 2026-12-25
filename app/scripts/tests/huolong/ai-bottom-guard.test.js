/** Stage 106: bottom-guard unit tests (strict 45-choose-6, duplicate IDs, iron bottom, flag pass-through). */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { getCardScore, isMainCard } = require('../../../games/huolong/rules');
const { guardBottomCards, BOTTOM_GUARD_WEIGHTS } = require('../../../games/huolong/ai/bottom-guard');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');
const aiTactics = require('../../../games/huolong/ai-tactics');

let seq = 1;
function mk(suit, value, jokerType = null) {
  const id = `c_${seq++}_${suit || jokerType}_${value}`;
  return { id, suit, value, jokerType, isJoker: !!jokerType };
}

function sumPts(cards) {
  return cards.reduce((acc, c) => acc + (getCardScore(c.value) || 0), 0);
}

function buildFillerSideCards(count, trumpSuit) {
  const sideSuits = ['spade', 'heart', 'diamond', 'club'].filter(s => s !== trumpSuit);
  const lowVals = ['2', '3', '4', '6', '7', '8', '9', 'J', 'Q'];
  const cards = [];
  let i = 0;
  while (cards.length < count) {
    const suit = sideSuits[i % sideSuits.length];
    const value = lowVals[Math.floor(i / sideSuits.length) % lowVals.length];
    cards.push(mk(suit, value));
    i++;
  }
  return cards;
}

function run(test) {
  test('bottom-guard module and test files stay <= 10KB', () => {
    const modPath = path.join(__dirname, '..', '..', '..', 'games', 'huolong', 'ai', 'bottom-guard.js');
    const testPath = __filename;
    assert.ok(fs.statSync(modPath).size <= 10240, 'bottom-guard.js must be <= 10KB');
    assert.ok(fs.statSync(testPath).size <= 10240, 'ai-bottom-guard.test.js must be <= 10KB');
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsBottomSafeGuard, false, 'default must start false');
    assert.strictEqual(Object.isFrozen(BOTTOM_GUARD_WEIGHTS), true);
  });

  test('weak trump rescues 10/K from bottom to 0 points (45-choose-6)', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const trumps = [
      mk(null, 'BJ', 'big'), mk(null, 'SJ', 'small'),
      mk('spade', '3'), mk('heart', '3'),
      mk('spade', 'A'), mk('spade', 'Q'), mk('spade', 'J'),
      mk('spade', '9'), mk('spade', '8'), mk('spade', '7'), mk('spade', '6')
    ];
    assert.strictEqual(trumps.length, 11);
    const greedyBottom = [
      mk('diamond', 'K'), mk('heart', '10'),
      mk('club', '6'), mk('club', '4'), mk('diamond', '4'), mk('heart', '6')
    ];
    const remainSide = buildFillerSideCards(45 - trumps.length - greedyBottom.length, trumpSuit);
    const hand = [...trumps, ...remainSide, ...greedyBottom];
    assert.strictEqual(hand.length, 45);
    const guarded = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, { bottomCount: 6 });
    assert.strictEqual(guarded.length, 6);
    assert.strictEqual(sumPts(guarded), 0, 'weak trump must rescue all point cards from bottom');
  });

  test('iron bottom passes through greedy bottom when points <= 25', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const trumps = [
      mk(null, 'BJ', 'big'), mk(null, 'BJ', 'big'),
      mk(null, 'SJ', 'small'), mk('spade', '3'), mk('spade', '3'),
      mk('spade', 'A'), mk('spade', 'A'),
      mk('spade', 'Q'), mk('spade', 'Q'),
      mk('spade', 'J'), mk('spade', 'J'),
      mk('spade', '9'), mk('spade', '8'), mk('spade', '7'), mk('spade', '6'),
      mk('spade', '4'), mk('spade', '2'), mk('heart', '3')
    ];
    assert.strictEqual(trumps.length, 18);
    const greedyBottom = [
      mk('diamond', 'K'), mk('heart', '5'),
      mk('club', '6'), mk('club', '4'), mk('diamond', '4'), mk('heart', '6')
    ];
    assert.strictEqual(sumPts(greedyBottom), 15);
    const remainSide = buildFillerSideCards(45 - trumps.length - greedyBottom.length, trumpSuit);
    const hand = [...trumps, ...remainSide, ...greedyBottom];
    const guarded = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, { bottomCount: 6 });
    assert.strictEqual(guarded, greedyBottom, 'iron bottom with <=25 pts must return original greedyBottom');
  });

  test('iron bottom caps buried points at <= 25 when greedy exceeds 25', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const trumps = [
      mk(null, 'BJ', 'big'), mk(null, 'BJ', 'big'),
      mk(null, 'SJ', 'small'), mk('spade', '3'), mk('spade', '3'),
      mk('spade', 'A'), mk('spade', 'A'),
      mk('spade', 'Q'), mk('spade', 'Q'),
      mk('spade', 'J'), mk('spade', 'J'),
      mk('spade', '9'), mk('spade', '8'), mk('spade', '7'), mk('spade', '6'),
      mk('spade', '4'), mk('spade', '2'), mk('heart', '3')
    ];
    const greedyBottom = [
      mk('diamond', 'K'), mk('heart', 'K'), mk('club', '10'), mk('diamond', '10'),
      mk('club', '6'), mk('diamond', '6')
    ];
    assert.strictEqual(sumPts(greedyBottom), 40);
    const remainSide = buildFillerSideCards(45 - trumps.length - greedyBottom.length, trumpSuit);
    const hand = [...trumps, ...remainSide, ...greedyBottom];
    const guarded = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, { bottomCount: 6 });
    assert.strictEqual(guarded.length, 6);
    assert.ok(sumPts(guarded) <= 25, `expected <= 25 pts, got ${sumPts(guarded)}`);
    assert.ok(sumPts(guarded) > 0, 'iron bottom should only rescue excess points above cap');
  });

  test('never buries trump or splits side Ace pair to rescue points', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const greedyBottom = [
      mk('diamond', 'K'), mk('heart', '10'),
      mk('club', '6'), mk('club', '4'), mk('diamond', '4'), mk('heart', '6')
    ];
    const sideAces = [mk('heart', 'A'), mk('heart', 'A'), mk('diamond', 'A'), mk('diamond', 'A')];
    const trumps = [];
    const trumpVals = ['A', 'Q', 'J', '9', '8', '7', '6', '4', '2'];
    for (let i = 0; i < 35; i++) {
      trumps.push(mk('spade', trumpVals[i % trumpVals.length]));
    }
    const hand = [...trumps, ...sideAces, ...greedyBottom];
    assert.strictEqual(hand.length, 45);
    const guarded = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, { bottomCount: 6 });
    assert.strictEqual(guarded.length, 6);
    for (const c of guarded) {
      assert.strictEqual(isMainCard(c, trumpSuit, levelRank), false, 'must never bury trump');
    }
    const aceInBottom = guarded.filter(c => c.value === 'A' && !isMainCard(c, trumpSuit, levelRank));
    assert.strictEqual(aceInBottom.length, 0, 'must never split side Ace pair');
  });

  test('3-deck duplicate cards are claimed safely by unique index/id', () => {
    const trumpSuit = 'spade';
    const levelRank = '3';
    const c1 = mk('club', '7');
    const c2 = mk('club', '7');
    const c3 = mk('club', '7');
    const greedyBottom = [
      c1, mk('diamond', 'K'), mk('heart', '4'), mk('diamond', '4'), mk('heart', '6'), mk('diamond', '6')
    ];
    const trumps = [
      mk(null, 'BJ', 'big'), mk('spade', '3'), mk('spade', 'A'), mk('spade', 'Q'),
      mk('spade', 'J'), mk('spade', '9'), mk('spade', '8'), mk('spade', '7')
    ];
    const remainSide = [];
    const fillers = [
      mk('club', 'A'), mk('club', 'A'), mk('heart', 'A'), mk('heart', 'A'),
      mk('diamond', 'A'), mk('diamond', 'A')
    ];
    for (let i = 0; i < 23; i++) {
      remainSide.push(mk('club', i % 2 === 0 ? 'K' : '10'));
    }
    const hand = [...trumps, c2, c3, ...fillers, ...remainSide, ...greedyBottom];
    assert.strictEqual(hand.length, 45);
    const guardedDefault = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, { bottomCount: 6 });
    assert.strictEqual(guardedDefault.length, 6);
    assert.strictEqual(new Set(guardedDefault.map(c => c.id)).size, 6, 'default returned 6 cards must have unique ids');
    const guarded = guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, {
      bottomCount: 6,
      weights: { savePointValuePerPoint: 1.6 }
    });
    assert.strictEqual(guarded.length, 6);
    const ids = guarded.map(c => c.id);
    assert.strictEqual(new Set(ids).size, 6, 'returned 6 cards must have unique ids');
    assert.ok(ids.includes(c1.id), 'original c1 should stay in bottom');
    assert.ok(ids.includes(c2.id) || ids.includes(c3.id), 'should swap in another distinct club 7 when benefit exceeds pair cost');
  });

  test('flag off matches original greedy bottom 100% and resolves through chain', () => {
    const resolvedOff = resolveStage90Flags({}, { tacticsBottomSafeGuard: false });
    const resolvedOn = resolveStage90Flags({}, { tacticsBottomSafeGuard: true });
    assert.strictEqual(resolvedOff.tacticsBottomSafeGuard, false);
    assert.strictEqual(resolvedOn.tacticsBottomSafeGuard, true);

    const trumpSuit = 'spade';
    const levelRank = '3';
    const hand = [
      mk(null, 'BJ', 'big'), mk('spade', '3'), mk('spade', 'A'), mk('spade', 'Q'),
      mk('diamond', 'K'), mk('heart', '10'), mk('club', '10'), mk('diamond', '5'),
      ...buildFillerSideCards(37, trumpSuit)
    ];
    const rOff = aiTactics.chooseOptimalBottom(hand, {
      trumpSuit,
      trumpRank: levelRank,
      bottomCount: 6,
      tacticsBottomSafeGuard: false
    });
    const rDefault = aiTactics.chooseOptimalBottom(hand, {
      trumpSuit,
      trumpRank: levelRank,
      bottomCount: 6
    });
    assert.deepStrictEqual(rOff.cards.map(c => c.id), rDefault.cards.map(c => c.id));
  });
}

module.exports = { run };
