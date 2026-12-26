'use strict';

const assert = require('assert');
const fk = require('../../../games/huolong/ai/fast-kernel');
const {
  TEMPO_GUARD_CONFIG,
  buildTempoContext,
  evaluateTempoGuardDelta
} = require('../../../games/huolong/ai/tactics-tempo-guard');

function c(suit, value, id) {
  if (value === 'BJ') return { id, suit: 'joker', value: 'BJ', jokerType: 'big' };
  if (value === 'SJ') return { id, suit: 'joker', value: 'SJ', jokerType: 'small' };
  return { id, suit, value };
}

function fillHand(base, targetLen, startId = 100) {
  const out = [...base];
  let idx = startId;
  const fillers = [
    ['diamond', '3'], ['diamond', '4'], ['diamond', '6'], ['diamond', '7'],
    ['diamond', '8'], ['diamond', '9'], ['spade', '3'], ['spade', '4'],
    ['spade', '6'], ['spade', '7'], ['spade', '8'], ['spade', '9'],
    ['club', '3'], ['club', '4'], ['club', '6'], ['club', '7']
  ];
  let f = 0;
  while (out.length < targetLen) {
    const [s, v] = fillers[f % fillers.length];
    out.push(c(s, v, idx++));
    f++;
  }
  return out;
}

function testBigJokerSeat2Guard() {
  const meta = fk.createKernelMeta('heart', '5');
  const bj = c('joker', 'BJ', 1);
  // hand.length=20, 8 trumps (bj + 7 hearts)
  const trumps = [bj, c('heart', '6', 2), c('heart', '7', 3), c('heart', '8', 4), c('heart', '9', 5), c('heart', 'J', 6), c('heart', 'Q', 7), c('heart', 'K', 8)];
  const hand = fillHand(trumps, 20);
  // Opponent led diamond 10 (10 pts)
  const gs10 = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: [{ position: 'left', cards: [c('diamond', '10', 50)] }]
  };
  const ctx10 = buildTempoContext(gs10, 2, hand, null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([bj], ctx10), TEMPO_GUARD_CONFIG.bigJokerSeat2Penalty10);

  // 20 pts on table -> allowed (0)
  const gs20 = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: [{ position: 'left', cards: [c('diamond', '10', 50), c('diamond', '10', 51)] }]
  };
  const ctx20 = buildTempoContext(gs20, 2, hand, null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([bj], ctx20), 0);
}

function testLowTrumpExceptionAndAfterBigJoker() {
  const meta = fk.createKernelMeta('heart', '5');
  const bj = c('joker', 'BJ', 1);
  // Only 1 BJ and 4 trumps total
  const hand = fillHand([bj, c('heart', '6', 2), c('heart', '7', 3), c('heart', '8', 4)], 18);
  const gs10 = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: [{ position: 'left', cards: [c('diamond', '10', 50)] }]
  };
  const ctx10 = buildTempoContext(gs10, 2, hand, null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([bj], ctx10), 0, 'low trump single BJ exception');

  // Opponent already played BJ -> hard blunder (-36)
  const gsBj = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: [{ position: 'left', cards: [c('joker', 'BJ', 52)] }]
  };
  const ctxBj = buildTempoContext(gsBj, 2, hand, null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([bj], ctxBj), TEMPO_GUARD_CONFIG.bigJokerAfterBigJokerPenalty);
}

function testHandoverClue1Untested() {
  const meta = fk.createKernelMeta('heart', '5');
  const club4 = c('club', '4', 1);
  const club10 = c('club', '10', 2);
  const hand = fillHand([club4, club10, c('heart', '6', 3), c('heart', '7', 4)], 12);
  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: []
  };
  const ctx = buildTempoContext(gs, 0, hand, null, meta);
  assert.strictEqual(ctx.hasSafeSideBossLead, false);
  assert.strictEqual(evaluateTempoGuardDelta([club4], ctx), TEMPO_GUARD_CONFIG.handoverPartnerUntestedBonus);
  assert.strictEqual(evaluateTempoGuardDelta([club10], ctx), 0);
}

function testHandoverClue2AndOppVoidPenalty() {
  const meta = fk.createKernelMeta('heart', '5');
  const d3 = c('diamond', '3', 1);
  const s4 = c('spade', '4', 2);
  const hand = fillHand([d3, s4, c('heart', '6', 3)], 12);
  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [
      {
        leadSeat: 1,
        plays: [
          { position: 'left', cards: [c('diamond', 'J', 60)] },
          { position: 'bottom', cards: [c('diamond', '9', 61)] },
          { position: 'right', cards: [c('diamond', '8', 62)] },
          { position: 'top', cards: [c('diamond', 'Q', 63)] }
        ]
      }
    ],
    currentTrick: []
  };
  const belief = { voidSuits: [[], ['spade'], [], []] };
  const ctx = buildTempoContext(gs, 0, hand, belief, meta);
  assert.ok(evaluateTempoGuardDelta([d3], ctx) > 0, 'clue 2 handover must be positive');
  assert.strictEqual(evaluateTempoGuardDelta([s4], ctx), TEMPO_GUARD_CONFIG.handoverIntoOppVoidPenalty);
}

function testLowTrumpHandoverAndEndgameCutoff() {
  const meta = fk.createKernelMeta('heart', '5');
  const bj = c('joker', 'BJ', 1);
  const h5 = c('heart', '5', 2);
  const h6 = c('heart', '6', 3);
  const hand = fillHand([bj, h5, h6, c('heart', '7', 4), c('heart', '8', 5), c('heart', '9', 6)], 12);
  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    trickHistory: [],
    currentTrick: []
  };
  const ctx = buildTempoContext(gs, 0, hand, null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([h6], ctx), TEMPO_GUARD_CONFIG.handoverDeclarerTrumpBonus);
  assert.strictEqual(evaluateTempoGuardDelta([bj], ctx), 0, 'big joker excluded from low trump handover');
  assert.strictEqual(evaluateTempoGuardDelta([h5], ctx), 0, 'main level card excluded from low trump handover');

  // Endgame <= 6 cards always returns 0
  const endCtx = buildTempoContext(gs, 0, hand.slice(0, 6), null, meta);
  assert.strictEqual(evaluateTempoGuardDelta([h6], endCtx), 0);
}

function run(test) {
  test('tempo-guard big joker seat2 penalty and 20pt bypass', testBigJokerSeat2Guard);
  test('tempo-guard low-trump exception and after-big-joker blunder', testLowTrumpExceptionAndAfterBigJoker);
  test('tempo-guard handover clue 1 untested partner', testHandoverClue1Untested);
  test('tempo-guard handover clue 2 and opp-void penalty', testHandoverClue2AndOppVoidPenalty);
  test('tempo-guard low-trump handover and endgame cutoff', testLowTrumpHandoverAndEndgameCutoff);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-tempo-guard-core: 5/5 passed');
}

module.exports = { run };
