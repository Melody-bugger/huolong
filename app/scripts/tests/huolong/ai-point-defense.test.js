/** Stage 101: point-defense strategy module, flag pass-through, legality and evaluation contract. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');
const pointDefense = require('../../../games/huolong/ai/point-defense');
const tune = require('../../tune-huolong-weights');
const benchmarkSim = require('../../benchmark-sim');

function card(suit, value, id) {
  return { id: id || `${suit}-${value}`, suit, value, isJoker: false };
}

function makeCtx(overrides = {}) {
  return {
    hand: [card('heart', '5'), card('club', '4')],
    roundPlays: [],
    isLead: false,
    prevWinner: null,
    prevTeamWinning: false,
    remainingOpps: ['left', 'right'],
    tricksLeft: 10,
    late: false,
    bottomThreat: 0,
    trumpSuit: 'spade',
    currentLevel: '3',
    amBankerTeam: false,
    idleScore: 50,
    tableScore: 0,
    partnerPos: 'top',
    ...overrides
  };
}

function score(item, ctx) {
  return pointDefense.scorePointDefenseCandidate(item, ctx);
}

function assertLegalFollow(hand, cardIds, gs) {
  assert.ok(Array.isArray(cardIds) && cardIds.length > 0, 'pointDefense must return at least one card');
  assert.strictEqual(new Set(cardIds).size, cardIds.length, 'pointDefense cards must be unique');
  const cards = cardIds.map(id => hand.find(c => c.id === id));
  assert.ok(cards.every(Boolean), 'pointDefense cards must exist in hand');
  const roundPlays = gs.roundPlays || [];
  if (roundPlays.length === 0) {
    if (cards.length > 1) {
      assert.ok(cards.every(c => c.suit === cards[0].suit && c.value === cards[0].value), 'lead multi-card must be identical');
    }
    return;
  }
  const leadCards = roundPlays[0].cards;
  assert.strictEqual(cards.length, Math.min(leadCards.length, hand.length), 'follow count must match lead count');
  const leadCard = leadCards[0];
  const leadIsMain = rules.isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;
  const matchInHand = hand.filter(c => {
    const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
    return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
  });
  if (matchInHand.length >= cards.length) {
    assert.ok(cards.every(c => {
      const isMain = rules.isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    }), 'must follow lead suit when enough cards exist');
  }
}

function run(test) {
  test('point-defense module file is <= 15KB', () => {
    const file = path.join(__dirname, '../../../games/huolong/ai/point-defense.js');
    const size = fs.statSync(file).size;
    assert.ok(size <= 15 * 1024, `point-defense.js is ${size} bytes (>15KB)`);
  });

  test('safe feed rewards point cards only when partner win is safe', () => {
    const safeCtx = makeCtx({
      roundPlays: [{ position: 'top', cards: [card('heart', 'Q')] }],
      prevTeamWinning: true,
      prevWinner: { play: { position: 'top', cards: [card('heart', 'Q')] }, isMain: false, power: 10 }
    });
    const pointItem = { cand: { cards: [card('heart', '5')] }, cardScore: 5, beatInfo: { oppBeatProb: 0.1, isMasterCard: false }, teamWinProb: 0.9 };
    const zeroItem = { cand: { cards: [card('club', '4')] }, cardScore: 0, beatInfo: { oppBeatProb: 0.1, isMasterCard: false }, teamWinProb: 0.9 };
    assert.ok(score(pointItem, safeCtx) > 0, 'safe partner win should reward feeding points');
    assert.strictEqual(score(zeroItem, safeCtx), 0, 'zero-point card has no feed bonus');

    const riskyItem = { cand: pointItem.cand, cardScore: 5, beatInfo: { oppBeatProb: 0.6, isMasterCard: false }, teamWinProb: 0.4 };
    assert.ok(score(riskyItem, safeCtx) < 0, 'risky partner win should penalize feeding points');

    const stableCtx = makeCtx({ ...safeCtx, remainingOpps: [] });
    assert.strictEqual(score(pointItem, stableCtx), 0, 'last actor partner win is already handled by stable feed branch');
  });

  test('escape/risky feed penalizes giving points to opponents and strengthens in last three tricks', () => {
    const escapeCtx = makeCtx({
      roundPlays: [{ position: 'left', cards: [card('spade', 'A')] }],
      prevWinner: { play: { position: 'left', cards: [card('spade', 'A')] }, isMain: false, power: 12 },
      prevTeamWinning: false,
      remainingOpps: ['right'],
      tricksLeft: 10,
      late: false
    });
    const pointItem = { cand: { cards: [card('heart', '10')] }, cardScore: 10, beatInfo: { oppBeatProb: 0.8, isMasterCard: false }, teamWinProb: 0.2 };
    const zeroItem = { cand: { cards: [card('club', '4')] }, cardScore: 0, beatInfo: { oppBeatProb: 0.8, isMasterCard: false }, teamWinProb: 0.2 };
    const earlyDelta = score(pointItem, escapeCtx);
    assert.ok(earlyDelta < 0, 'giving points to likely opponent winner must be penalized');
    assert.strictEqual(score(zeroItem, escapeCtx), 0, 'zero-point escape card has no point loss');
    const lateCtx = makeCtx({ ...escapeCtx, tricksLeft: 3, late: true });
    assert.ok(score(pointItem, lateCtx) < earlyDelta, 'last three tricks should penalize giving points more strongly');
  });

  test('last three tricks and final trick include bottom swing and lead-master attack/defense', () => {
    const winItem = { cand: { cards: [card('spade', 'A')] }, cardScore: 0, beatInfo: { oppBeatProb: 0.1, isMasterCard: true }, teamWinProb: 0.9 };
    const loseItem = { cand: { cards: [card('heart', '4')] }, cardScore: 0, beatInfo: { oppBeatProb: 0.9, isMasterCard: false }, teamWinProb: 0.1 };
    const finalWinCtx = makeCtx({ isLead: true, roundPlays: [], tricksLeft: 1, late: true, bottomThreat: 30 });
    const winWithBottom = score(winItem, finalWinCtx);
    const winNoBottom = score(winItem, { ...finalWinCtx, bottomThreat: 0 });
    assert.ok(winWithBottom > winNoBottom && winWithBottom > 0, 'winning final trick with bottom threat should be rewarded more');

    const finalLoseCtx = makeCtx({
      roundPlays: [{ position: 'left', cards: [card('spade', 'A')] }],
      prevWinner: { play: { position: 'left', cards: [card('spade', 'A')] }, isMain: false, power: 12 },
      prevTeamWinning: false,
      remainingOpps: ['right'],
      tricksLeft: 1,
      late: true,
      bottomThreat: 30
    });
    assert.ok(score(loseItem, finalLoseCtx) < 0, 'losing final trick with bottom threat should be penalized');

    const leadMasterCtx = makeCtx({ isLead: true, roundPlays: [], tricksLeft: 3, late: true, bottomThreat: 0 });
    assert.ok(score(winItem, leadMasterCtx) >= pointDefense.POINT_DEFENSE_WEIGHTS.leadMasterLateBonus, 'late lead master should get control bonus');
  });

  test('pointDefense flag passes through DEFAULT_AI_FLAGS, aiFlags/options/gs and benchmark context', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.pointDefense, false, 'pointDefense must start disabled in production defaults');
    assert.strictEqual(resolveStage90Flags({}, {}).pointDefense, DEFAULT_AI_FLAGS.pointDefense);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { pointDefense: true } }).pointDefense, true);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { pointDefense: false } }).pointDefense, false);
    assert.strictEqual(resolveStage90Flags({}, { pointDefense: true }).pointDefense, true);
    assert.strictEqual(resolveStage90Flags({}, { enablePointDefense: true }).pointDefense, true);
    assert.strictEqual(resolveStage90Flags({ pointDefense: true }, {}).pointDefense, true);
    assert.strictEqual(resolveStage90Flags({ enablePointDefense: true }, {}).pointDefense, true);

    const deal = benchmarkSim.generateDuplexDeal(0, 20261224);
    const state = benchmarkSim.createDealState(deal);
    const gsOn = benchmarkSim.buildAlignedDecisionGs(deal, state, 'bottom', 2, {
      enableTactics: true, tacticsBottom: true, tacticsBid: true, enableBid: true, enablePointDefense: true
    });
    const gsOff = benchmarkSim.buildAlignedDecisionGs(deal, state, 'bottom', 2, {
      enableTactics: true, tacticsBottom: true, tacticsBid: true, enableBid: true, enablePointDefense: false
    });
    assert.strictEqual(gsOn.aiFlags.pointDefense, true);
    assert.strictEqual(gsOn.pointDefense, true);
    assert.strictEqual(gsOff.aiFlags.pointDefense, false);
    assert.strictEqual(gsOff.pointDefense, false);
  });

  test('bot.getHintCards preserves legal plays with pointDefense on and off', () => {
    const deck = rules.createDeck();
    const hand = deck.slice(0, 5);
    const lead = deck[5];
    const baseGs = {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      roundPlays: [{ position: 'left', cards: [lead] }],
      playedHistory: [],
      idleScore: 0,
      handCounts: { top: 5, left: 4, bottom: 5, right: 5 },
      visibleBottomCards: null
    };
    for (const pointDefenseFlag of [false, true]) {
      const gs = { ...baseGs, aiFlags: { ...DEFAULT_AI_FLAGS, pointDefense: pointDefenseFlag } };
      const res = bot.getHintCards({ position: 'bottom', hand }, gs, {
        isVip: true, algoVersion: 'v5', maxThinkMs: 30, worldCount: 4
      });
      assertLegalFollow(hand, res.cardIds, gs);
    }
    const leadGs = { ...baseGs, roundPlays: [], aiFlags: { ...DEFAULT_AI_FLAGS, pointDefense: true } };
    const leadRes = bot.getHintCards({ position: 'bottom', hand }, leadGs, {
      isVip: true, algoVersion: 'v5', maxThinkMs: 30, worldCount: 4
    });
    assertLegalFollow(hand, leadRes.cardIds, leadGs);
  });

  test('Stage 101 fixes dev/holdout seeds, blocks holdout from train and returns recordOnly stats without promotion fields', () => {
    assert.deepStrictEqual(tune.STAGE101_DEV_SEEDS, [20261224, 20261225]);
    assert.deepStrictEqual(tune.STAGE101_HOLDOUT_SEEDS, [20261230, 20261231]);
    assert.throws(() => tune.assertWave1TrainSeeds([20261230]), /reserved for the locked holdout evaluation/);
    assert.throws(() => tune.assertWave1TrainSeeds([20261231]), /reserved for the locked holdout evaluation/);
    const parsed = tune.parseArgs(['--evaluate-point-defense', '--set', 'dev']);
    assert.strictEqual(parsed.evaluatePointDefense, true);
    assert.strictEqual(parsed.pointDefenseSet, 'dev');
    assert.throws(() => tune.parseArgs(['--evaluate-point-defense', '--set', 'bad']), /--set/);
    assert.throws(() => tune.validateStage101Options({ ...parsed, configGroup: 'bonus16_bid48' }), /不接受 --config-group/);
    assert.throws(() => tune.validateStage101Options({ ...parsed, trainSeedsProvided: true }), /不接受 --train-seeds/);
    assert.throws(() => tune.validateStage101Options({ ...parsed, evaluateHoldout: true }), /不接受 --evaluate-holdout/);

    const recordStats = tune.computeStage101Verdict([
      { set: 'dev', overallDelta: 0.1, maxTreatmentP99Ms: 4.0 },
      { set: 'holdout', overallDelta: 0.15, maxTreatmentP99Ms: 5.0 }
    ]);
    assert.strictEqual(recordStats.recordOnly, true);
    assert.strictEqual(recordStats.devDelta, 0.1);
    assert.strictEqual(recordStats.holdoutDelta, 0.15);
    assert.strictEqual(recordStats.maxTreatmentP99Ms, 5.0);
    for (const forbidden of ['devPass', 'holdoutPass', 'p99Pass', 'passed', 'promoted']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(recordStats, forbidden), false, `Stage 101 recordOnly must not emit ${forbidden}`);
    }
    assert.throws(() => tune.computeStage101Verdict([
      { set: 'dev', overallDelta: 0.1, maxTreatmentP99Ms: NaN },
      { set: 'holdout', overallDelta: 0.2, maxTreatmentP99Ms: 4.0 }
    ]), /非有限 P99/);
  });

  test('Stage 102 hardens workers 1..8, pairIdx uniqueness, non-finite P99, recordOnly old holdout and strict verdict', () => {
    assert.deepStrictEqual(tune.STAGE102_SEEDS, [20270101, 20270102]);
    assert.throws(() => tune.assertWave1TrainSeeds([20270101]), /reserved for the locked holdout evaluation/);
    assert.throws(() => tune.parseArgs(['--workers', '0']), /1\.\.8/);
    assert.throws(() => tune.parseArgs(['--workers', '9']), /1\.\.8/);
    assert.strictEqual(tune.parseArgs(['--workers', '8']).workers, 8);
    assert.strictEqual(tune.parseArgs(['--evaluate-stage102', '--out', 'F:/tmp/s102.json']).evaluateStage102, true);

    const bench = require('../../benchmark-huolong-ai');
    assert.strictEqual(bench.resolveBenchWorkerCount('1'), 1);
    assert.strictEqual(bench.resolveBenchWorkerCount('8'), 8);
    assert.throws(() => bench.resolveBenchWorkerCount('9'), /1\.\.8/);
    assert.throws(() => bench.resolveBenchWorkerCount('0'), /1\.\.8/);

    const sorted = benchmarkSim.validateAndSortPairResults([{ pairIdx: 1, diff: 2 }, { pairIdx: 0, diff: 1 }], 2);
    assert.deepStrictEqual(sorted.map(r => r.pairIdx), [0, 1]);
    assert.throws(() => benchmarkSim.validateAndSortPairResults([{ pairIdx: 0 }, { pairIdx: 0 }], 2), /重复 pairIdx/);
    assert.throws(() => benchmarkSim.validateAndSortPairResults([{ pairIdx: 0 }], 2), /数量不完整/);
    assert.throws(() => benchmarkSim.validateAndSortPairResults([{ pairIdx: 0 }, { pairIdx: 2 }], 2), /非法 pairIdx/);

    assert.throws(() => benchmarkSim.assertFiniteP99(NaN, 't'), /非有限 P99/);
    assert.throws(() => benchmarkSim.assertFiniteP99(Infinity, 't'), /非有限 P99/);
    assert.throws(() => benchmarkSim.assertFiniteP99(null, 't'), /非有限 P99/);
    assert.strictEqual(benchmarkSim.assertFiniteP99(4.5, 't'), 4.5);

    const oldStats = tune.computeWave1HoldoutVerdict(
      { summary: { d: 0 }, perSeed: [{ seed: 20261228, d: 0, p99Ms: 1 }, { seed: 20261229, d: 0, p99Ms: 1 }] },
      { summary: { d: 0.3 }, perSeed: [{ seed: 20261228, d: 0.3, p99Ms: 2 }, { seed: 20261229, d: 0.3, p99Ms: 2 }] }
    );
    assert.strictEqual(oldStats.recordOnly, true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(oldStats, 'passed'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(oldStats, 'passDelta'), false);

    assert.strictEqual(tune.computeStage102Verdict({
      overallDelta: 0.15,
      perSeed: [{ seed: 20270101, delta: -0.49, treatmentP99Ms: 5.5 }, { seed: 20270102, delta: 0.79, treatmentP99Ms: 4.0 }]
    }).passed, true);
    assert.strictEqual(tune.computeStage102Verdict({
      overallDelta: 0.15,
      perSeed: [{ seed: 20270101, delta: -0.50, treatmentP99Ms: 4.0 }, { seed: 20270102, delta: 0.80, treatmentP99Ms: 4.0 }]
    }).passed, false);
    assert.strictEqual(tune.computeStage102Verdict({
      overallDelta: 0.149,
      perSeed: [{ seed: 20270101, delta: 0.1, treatmentP99Ms: 4.0 }, { seed: 20270102, delta: 0.2, treatmentP99Ms: 4.0 }]
    }).passed, false);
    assert.strictEqual(tune.computeStage102Verdict({
      overallDelta: 0.3,
      perSeed: [{ seed: 20270101, delta: 0.3, treatmentP99Ms: 5.51 }, { seed: 20270102, delta: 0.3, treatmentP99Ms: 4.0 }]
    }).passed, false);
    assert.throws(() => tune.computeStage102Verdict({
      overallDelta: 0.3,
      perSeed: [{ seed: 20270101, delta: 0.3, treatmentP99Ms: Infinity }, { seed: 20270102, delta: 0.3, treatmentP99Ms: 4.0 }]
    }), /非有限 P99/);
  });
}

module.exports = { run };
