/** Stage 103: safe-lead module, gating, zero hidden-hand dependency, 3 strategies, flag wiring and legality. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');
const safeLead = require('../../../games/huolong/ai/safe-lead');
const benchmarkSim = require('../../benchmark-sim');
const tune = require('../../tune-huolong-weights');

function card(suit, value, id) {
  return { id: id || `${suit}-${value}`, suit, value, isJoker: false };
}

function makeBaseCtx(overrides = {}) {
  return {
    cards: [card('heart', 'A')],
    player: { position: 'bottom', hand: [card('heart', 'A'), card('club', '4')] },
    gs: { trumpSuit: 'spade', currentLevel: '3', roundPlays: [] },
    memory: {
      knownVoids: { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() },
      unknownByBucket: {
        __main__: [card('spade', '9', 'm1')],
        heart: [card('heart', '5', 'h5')],
        club: [card('club', '8', 'c8')],
        diamond: [card('diamond', '7', 'd7')]
      }
    },
    belief: null,
    beatInfo: { isMasterCard: false, knownVoidHits: [] },
    trumpSuit: 'spade',
    currentLevel: '3',
    mySeat: 2,
    trumpCountInHand: 2,
    remUnknownTrumps: 1,
    ...overrides
  };
}

function assertLegalLead(hand, cardIds) {
  assert.ok(Array.isArray(cardIds) && cardIds.length > 0, 'must return at least one card');
  assert.strictEqual(new Set(cardIds).size, cardIds.length, 'returned cards must be unique');
  const cards = cardIds.map(id => hand.find(c => c.id === id));
  assert.ok(cards.every(Boolean), 'returned cards must belong to hand');
  if (cards.length > 1) {
    assert.ok(cards.every(c => c.suit === cards[0].suit && c.value === cards[0].value), 'lead multi-card must be identical');
  }
}

function run(test) {
  test('safe-lead module and test files are <= 15KB', () => {
    const modSize = fs.statSync(path.join(__dirname, '../../../games/huolong/ai/safe-lead.js')).size;
    const testSize = fs.statSync(__filename).size;
    assert.ok(modSize <= 15 * 1024, `safe-lead.js is ${modSize} bytes (>15KB)`);
    assert.ok(testSize <= 15 * 1024, `ai-safe-lead.test.js is ${testSize} bytes (>15KB)`);
  });

  test('gates non-lead, main suit, triple and throw plays to return 0', () => {
    assert.strictEqual(safeLead.scoreSafeLead(makeBaseCtx({
      gs: { trumpSuit: 'spade', currentLevel: '3', roundPlays: [{ position: 'left', cards: [card('heart', '4')] }] },
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    })), 0, 'non-empty trick must return 0');

    assert.strictEqual(safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('spade', 'A')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    })), 0, 'trump single must return 0');

    assert.strictEqual(safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', '3')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    })), 0, 'level card (main) must return 0');

    assert.strictEqual(safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'A', 'hA1'), card('heart', 'A', 'hA2'), card('heart', 'A', 'hA3')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    })), 0, 'triple must return 0');

    assert.strictEqual(safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'A', 'hA1'), card('heart', 'K', 'hK1')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    })), 0, 'mixed throw pair must return 0');
  });

  test('master cash-out rewards safe master side-suit single and pair', () => {
    const single = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'A')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    }));
    const pair = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'A', 'hA1'), card('heart', 'A', 'hA2')],
      beatInfo: { isMasterCard: true, knownVoidHits: [] }
    }));
    assert.ok(single > 0, 'master side single should get positive cashout bonus');
    assert.ok(pair > single, 'master side pair should get larger cashout bonus than single');

    const pointMaster = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'K')],
      memory: {
        knownVoids: { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [card('spade', '9', 'm1')], heart: [card('heart', '5', 'h5')] }
      },
      beatInfo: { isMasterCard: false, knownVoidHits: [] }
    }));
    assert.strictEqual(pointMaster, 0, 'beatInfo.isMasterCard=false must not trigger cashout');

    const inferredMaster = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', 'K')],
      memory: {
        knownVoids: { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [card('spade', '9', 'm1')], heart: [card('heart', '5', 'h5')] }
      },
      beatInfo: null
    }));
    assert.ok(inferredMaster > 0, 'public memory master K without higher heart cards should cash out');
  });

  test('enemy-void avoidance penalizes known void and high belief void probability', () => {
    const knownVoidScore = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', '10')],
      memory: {
        knownVoids: { top: new Set(), left: new Set(['heart']), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [card('spade', '9', 'm1')], heart: [] }
      },
      beatInfo: { isMasterCard: false, knownVoidHits: ['left'] }
    }));
    assert.ok(knownVoidScore < 0, 'leading points into enemy known void must be penalized');

    const beliefVoidScore = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', '10')],
      belief: { voidProb: { 1: { heart: 0.85 }, 3: { heart: 0.1 } } },
      beatInfo: { isMasterCard: false, knownVoidHits: [] }
    }));
    assert.ok(beliefVoidScore < 0, 'high belief enemy void probability must be penalized');

    const noTrumpLeftScore = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('heart', '10')],
      memory: {
        knownVoids: { top: new Set(), left: new Set(['heart']), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [], heart: [] }
      },
      remUnknownTrumps: 0,
      beatInfo: { isMasterCard: true, knownVoidHits: ['left'] }
    }));
    assert.ok(noTrumpLeftScore > 0, 'when no unknown trump remains, master cashout should not be blocked by void');
  });

  test('partner-void assist rewards low-score side card and avoids wasting ace', () => {
    const assistLow = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('club', '4')],
      memory: {
        knownVoids: { top: new Set(['club']), left: new Set(), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [card('spade', '9', 'm1')], club: [card('club', 'A', 'cA')] }
      },
      trumpCountInHand: 2,
      beatInfo: { isMasterCard: false, knownVoidHits: [] }
    }));
    const assistAce = safeLead.scoreSafeLead(makeBaseCtx({
      cards: [card('club', 'A')],
      memory: {
        knownVoids: { top: new Set(['club']), left: new Set(), bottom: new Set(), right: new Set() },
        unknownByBucket: { __main__: [card('spade', '9', 'm1')], club: [] }
      },
      trumpCountInHand: 2,
      beatInfo: { isMasterCard: false, knownVoidHits: [] }
    }));
    assert.ok(assistLow > 0, 'low zero-point card into partner void should get assist bonus');
    assert.ok(assistAce < 0, 'high ace into partner void should be penalized');
  });

  test('zero hidden-hand dependency: identical score with or without hidden opponent hands', () => {
    const ctxClean = makeBaseCtx({
      cards: [card('heart', '10')],
      belief: { voidProb: { 1: { heart: 0.7 } } }
    });
    const ctxWithHidden = makeBaseCtx({
      cards: [card('heart', '10')],
      belief: { voidProb: { 1: { heart: 0.7 } } },
      gs: {
        trumpSuit: 'spade',
        currentLevel: '3',
        roundPlays: [],
        hands: { left: [card('spade', 'A', 'hidden1')], right: [card('heart', 'A', 'hidden2')] }
      }
    });
    assert.strictEqual(safeLead.scoreSafeLead(ctxWithHidden), safeLead.scoreSafeLead(ctxClean));
  });

  test('tacticsSafeLead flag defaults false, passes through resolver/benchmark and preserves legal lead', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsSafeLead, false, 'tacticsSafeLead must default false');
    assert.strictEqual(resolveStage90Flags({}, {}).tacticsSafeLead, false);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { tacticsSafeLead: true } }).tacticsSafeLead, true);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { tacticsSafeLead: false } }).tacticsSafeLead, false);

    const deal = benchmarkSim.generateDuplexDeal(0, 20261224);
    const state = benchmarkSim.createDealState(deal);
    const gsOn = benchmarkSim.buildAlignedDecisionGs(deal, state, 'bottom', 2, {
      enableTactics: true, tacticsSafeLead: true
    });
    const gsOff = benchmarkSim.buildAlignedDecisionGs(deal, state, 'bottom', 2, {
      enableTactics: true, tacticsSafeLead: false
    });
    assert.strictEqual(gsOn.aiFlags.tacticsSafeLead, true);
    assert.strictEqual(gsOff.aiFlags.tacticsSafeLead, false);

    const deck = rules.createDeck();
    const hand = deck.slice(0, 6);
    const res = bot.getHintCards({ position: 'bottom', hand }, {
      trumpSuit: 'spade',
      currentLevel: '3',
      bankerPosition: 'top',
      roundPlays: [],
      playedHistory: [],
      idleScore: 0,
      handCounts: { top: 6, left: 6, bottom: 6, right: 6 },
      visibleBottomCards: null,
      aiFlags: { ...DEFAULT_AI_FLAGS, tacticsSafeLead: true }
    }, { isVip: true, algoVersion: 'v5', maxThinkMs: 30, worldCount: 4 });
    assertLegalLead(hand, res.cardIds);
  });

  test('tune-huolong-weights parses generic --evaluate-flag and captures recomputable timing/hashes', () => {
    const parsed = tune.parseArgs(['--evaluate-flag', 'tacticsSafeLead', '--seeds', '20261224,20261225', '--pairs', '10', '--workers', '2', '--out', 'F:/tmp/s103.json']);
    assert.strictEqual(parsed.evaluateFlag, 'tacticsSafeLead');
    assert.deepStrictEqual(parsed.evalSeeds, [20261224, 20261225]);
    assert.strictEqual(parsed.pairs, 10);
    assert.strictEqual(parsed.workers, 2);
    assert.throws(() => tune.parseArgs(['--evaluate-flag', 'unknownFlag']), /未知 flag/);
    assert.throws(() => tune.computeGenericFlagVerdict({ perSeed: [{ seed: 1, delta: 0.2, treatmentP99Ms: NaN }], overallDelta: 0.2 }), /非有限 P99/);
    assert.strictEqual(tune.computeGenericFlagVerdict({
      overallDelta: 0.15,
      perSeed: [{ seed: 20270199, delta: -0.49, treatmentP99Ms: 5.5 }, { seed: 20270198, delta: 0.79, treatmentP99Ms: 4.0 }]
    }).passed, true);
    assert.deepStrictEqual(tune.STAGE103_HOLDOUT_SEEDS, [20270103, 20270104]);
    assert.throws(() => tune.assertWave1TrainSeeds([20270103]), /reserved for the locked holdout evaluation/);
    assert.throws(() => tune.assertWave1TrainSeeds([20270104]), /reserved for the locked holdout evaluation/);
    const recordOnlyOutcome = tune.computeGenericFlagVerdict({
      overallDelta: 0.5,
      perSeed: [{ seed: 20270103, delta: 0.4, treatmentP99Ms: 4.0 }, { seed: 20270104, delta: 0.6, treatmentP99Ms: 4.2 }]
    });
    assert.strictEqual(recordOnlyOutcome.recordOnly, true);
    assert.deepStrictEqual(recordOnlyOutcome.reservedSeedsHit, [20270103, 20270104]);
    for (const forbidden of ['passed', 'overallPass', 'perSeedPass', 'p99Pass', 'recommendedDefaultValue']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(recordOnlyOutcome, forbidden), false, `recordOnly must not emit ${forbidden}`);
    }
    const hashes = tune.collectKeySourceHashes();
    assert.ok(hashes['app/games/huolong/ai/safe-lead.js'], 'must include safe-lead.js sha256');
  });
}

module.exports = { run };
