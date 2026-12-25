/** Stage 104: combinatorial bottom-optimizer (45-choose-6 real Huolong rule), multiset safety, fallback, scoring and full flag wiring. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const rules = require('../../../games/huolong/rules');
const bot = require('../../../games/huolong/bot');
const aiTactics = require('../../../games/huolong/ai-tactics');
const { DEFAULT_AI_FLAGS, resolveStage90Flags } = require('../../../games/huolong/ai/card-utils');
const bottomOpt = require('../../../games/huolong/ai/bottom-optimizer');
const benchmarkSim = require('../../benchmark-sim');
const tune = require('../../tune-huolong-weights');

function card(suit, value, id, jokerType = null) {
  return { id, suit, value, isJoker: !!jokerType, jokerType };
}

function build45Pool(seed = 1) {
  const deck = rules.createDeck();
  const offset = (seed * 7) % 10;
  return deck.slice(offset, offset + 45);
}

function multisetCounts(cards) {
  const m = new Map();
  for (const c of cards) {
    const k = `${c.suit || ''}|${c.value || ''}|${c.jokerType || ''}`;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

function assertSubsetOfPool(selected, pool, expectedCount) {
  assert.strictEqual(selected.length, expectedCount, `must return exactly ${expectedCount} cards`);
  const poolM = multisetCounts(pool);
  const selM = multisetCounts(selected);
  for (const [k, cnt] of selM.entries()) {
    assert.ok(cnt <= (poolM.get(k) || 0), `selected card ${k} exceeds pool multiplicity`);
  }
  const ids = selected.map(c => c && c.id).filter(Boolean);
  assert.strictEqual(new Set(ids).size, ids.length, 'selected card IDs must be unique');
}

function run(test) {
  test('bottom-optimizer module and test files are <= 15KB and default bottomCount=6', () => {
    const modSize = fs.statSync(path.join(__dirname, '../../../games/huolong/ai/bottom-optimizer.js')).size;
    const testSize = fs.statSync(__filename).size;
    assert.ok(modSize <= 15 * 1024, `bottom-optimizer.js is ${modSize} bytes (>15KB)`);
    assert.ok(testSize <= 15 * 1024, `ai-bottom-optimizer.test.js is ${testSize} bytes (>15KB)`);
    assert.strictEqual(bottomOpt.DEFAULT_BOTTOM_COUNT, 6);
    assert.strictEqual(bottomOpt.MAX_OPTIMIZER_CANDIDATES, 24);
  });

  test('candidates <= 24, always includes greedy baseline, validates 45-choose-6 multiset', () => {
    const pool = build45Pool(2);
    const greedy = aiTactics.chooseOptimalBottom(pool, { trumpSuit: 'spade', trumpRank: '3', bottomCount: 6 });
    const res = bottomOpt.optimizeBottom(pool, {
      trumpSuit: 'spade',
      trumpRank: '3',
      bottomCount: 6,
      greedyCards: greedy.cards
    });
    assert.ok(res.candidatesEvaluated >= 1 && res.candidatesEvaluated <= 24, `candidatesEvaluated=${res.candidatesEvaluated}`);
    assertSubsetOfPool(res.cards, pool, 6);
    assert.strictEqual(res.usedFallback, false);
    assert.ok(res.score >= bottomOpt.evaluateCandidate(
      res.indices.slice(),
      pool.map((c, idx) => ({ idx, card: c, suit: c.suit, key: `${c.suit || ''}|${c.value || ''}|${c.jokerType || ''}`, isMain: rules.isMainCard(c, 'spade', '3'), isMaster: !!(c.jokerType || (c.value === '3' && c.suit === 'spade')), score: rules.getCardScore(c.value) })),
      new Map(), new Map(), 'spade', '3', bottomOpt.BOTTOM_OPTIMIZER_WEIGHTS
    ).total - 1e9, 'score finite');
  });

  test('handles identical duplicate cards across decks via unique IDs/indices without losing or duplicating', () => {
    const pool = [
      card('heart', '4', 'h4-a'),
      card('heart', '4', 'h4-b'),
      card('club', '6', 'c6-a'),
      card('club', '6', 'c6-b'),
      card('diamond', '7', 'd7-a'),
      card('diamond', '7', 'd7-b'),
      card('spade', 'A', 'sA-1'),
      card('spade', 'K', 'sK-1'),
      card('spade', 'Q', 'sQ-1'),
      card('joker', 'big', 'jb-1', 'big'),
      card('heart', '5', 'h5-1'),
      card('club', '10', 'c10-1')
    ];
    const res = bottomOpt.optimizeBottom(pool, { trumpSuit: 'spade', trumpRank: '3', bottomCount: 6 });
    assertSubsetOfPool(res.cards, pool, 6);
    assert.strictEqual(new Set(res.indices).size, 6, 'indices must be unique');
  });

  test('fallback triggers cleanly on forced error or invalid greedy input', () => {
    const pool = build45Pool(3);
    const greedy = aiTactics.chooseOptimalBottom(pool, { trumpSuit: 'heart', trumpRank: '5', bottomCount: 6 });
    const fb = bottomOpt.optimizeBottom(pool, {
      trumpSuit: 'heart',
      trumpRank: '5',
      bottomCount: 6,
      greedyCards: greedy.cards,
      forceThrow: true
    });
    assert.strictEqual(fb.usedFallback, true);
    assert.deepStrictEqual(fb.cardIds, greedy.cardIds, 'must fall back to exact greedy selection');

    const badGreedy = [card('spade', 'A', 'fake-1'), card('spade', 'A', 'fake-2')];
    const safe = bottomOpt.optimizeBottom(pool, {
      trumpSuit: 'heart',
      trumpRank: '5',
      bottomCount: 6,
      greedyCards: badGreedy
    });
    assertSubsetOfPool(safe.cards, pool, 6);
  });

  test('scoring covers void creation, trump safety, point hiding, anti-bare-point and pair protection', () => {
    const pool = [
      card('diamond', '4', 'd4'),
      card('diamond', '6', 'd6'),
      card('heart', '5', 'h5'),
      card('club', '8', 'c8-1'),
      card('club', '8', 'c8-2'),
      card('club', '9', 'c9'),
      card('spade', 'A', 'sA'),
      card('spade', 'K', 'sK'),
      card('spade', 'Q', 'sQ'),
      card('spade', 'J', 'sJ'),
      card('spade', '3', 's3'),
      card('joker', 'big', 'jb', 'big'),
      card('joker', 'small', 'js', 'small'),
      card('heart', '4', 'h4'),
      card('club', '7', 'c7')
    ];
    const evalIdx = (idxs) => {
      const entries = pool.map((c, idx) => ({
        idx,
        card: c,
        suit: c.suit,
        key: `${c.suit || ''}|${c.value || ''}|${c.jokerType || ''}`,
        isMain: rules.isMainCard(c, 'spade', '3'),
        isMaster: !!(c.jokerType || (c.value === '3' && c.suit === 'spade')),
        score: rules.getCardScore(c.value)
      }));
      const origCounts = new Map();
      const origOff = new Map();
      for (const e of entries) {
        origCounts.set(e.key, (origCounts.get(e.key) || 0) + 1);
        if (!e.isMain && e.suit) {
          if (!origOff.has(e.suit)) origOff.set(e.suit, []);
          origOff.get(e.suit).push(e);
        }
      }
      return bottomOpt.evaluateCandidate(idxs, entries, origCounts, origOff, 'spade', '3', bottomOpt.BOTTOM_OPTIMIZER_WEIGHTS);
    };
    const voidClean = evalIdx([0, 1, 2, 5, 13, 14]);
    const splitPair = evalIdx([0, 1, 2, 3, 5, 13]);
    const buryMaster = evalIdx([0, 1, 2, 5, 10, 11]);
    assert.ok(voidClean.breakdown.voidCount >= 1, 'must detect void creation');
    assert.ok(splitPair.breakdown.splitPairs === 1, 'must detect split pair');
    assert.ok(voidClean.total > splitPair.total, 'preserving pair should beat splitting pair');
    assert.ok(voidClean.total > buryMaster.total, 'keeping master trump should beat burying master trump');
  });

  test('zero hidden-hand dependency and single call latency < 1ms', () => {
    const pool = build45Pool(4);
    const a = bottomOpt.optimizeBottom(pool, { trumpSuit: 'club', trumpRank: '4', bottomCount: 6 });
    const b = bottomOpt.optimizeBottom(pool, { trumpSuit: 'club', trumpRank: '4', bottomCount: 6, hiddenHands: { left: [card('joker', 'big', 'x', 'big')] } });
    assert.deepStrictEqual(a.cardIds, b.cardIds);
    const t0 = process.hrtime.bigint();
    const runs = 50;
    for (let i = 0; i < runs; i++) {
      bottomOpt.optimizeBottom(pool, { trumpSuit: 'club', trumpRank: '4', bottomCount: 6 });
    }
    const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / runs;
    assert.ok(avgMs < 1.0, `avg single call latency ${avgMs.toFixed(4)}ms >= 1ms`);
  });

  test('tacticsBottomOptimizer defaults false and passes through card-utils, bot, ai-tactics and benchmark-sim', () => {
    assert.strictEqual(DEFAULT_AI_FLAGS.tacticsBottomOptimizer, false);
    assert.strictEqual(resolveStage90Flags({}, {}).tacticsBottomOptimizer, false);
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { tacticsBottomOptimizer: true } }).tacticsBottomOptimizer, true);

    const pool = build45Pool(5);
    const idsOff = bot.getAutoBuryCards({ hand: pool }, { trumpSuit: 'spade', currentLevel: '3', aiFlags: { ...DEFAULT_AI_FLAGS, tacticsBottom: true, tacticsBottomOptimizer: false } });
    const idsOn = bot.getAutoBuryCards({ hand: pool }, { trumpSuit: 'spade', currentLevel: '3', aiFlags: { ...DEFAULT_AI_FLAGS, tacticsBottom: true, tacticsBottomOptimizer: true } });
    assert.strictEqual(idsOff.length, 6);
    assert.strictEqual(idsOn.length, 6);
    assert.strictEqual(new Set(idsOn).size, 6);

    const deal = benchmarkSim.generateDuplexDeal(0, 20261224);
    const state = benchmarkSim.createDealState(deal);
    const gsOn = benchmarkSim.buildAlignedDecisionGs(deal, state, 'top', 0, { enableTactics: true, tacticsBottom: true, tacticsBottomOptimizer: true });
    assert.strictEqual(gsOn.aiFlags.tacticsBottomOptimizer, true);
    assert.strictEqual(tune.parseArgs(['--evaluate-flag', 'tacticsBottomOptimizer']).evaluateFlag, 'tacticsBottomOptimizer');
    assert.strictEqual(tune.parseArgs(['--evaluate-flag', 'tacticsBottomCombo']).evaluateFlag, 'tacticsBottomCombo');

    // tacticsBottomCombo 别名全链路兼容校验
    assert.strictEqual(resolveStage90Flags({}, { aiFlags: { tacticsBottomCombo: true } }).tacticsBottomOptimizer, true);
    assert.strictEqual(resolveStage90Flags({}, { tacticsBottomCombo: true }).tacticsBottomOptimizer, true);
    assert.strictEqual(resolveStage90Flags({ tacticsBottomCombo: true }, {}).tacticsBottomOptimizer, true);
    assert.strictEqual(benchmarkSim.buildAlignedDecisionGs(deal, state, 'top', 0, { enableTactics: true, tacticsBottom: true, tacticsBottomCombo: true }).aiFlags.tacticsBottomOptimizer, true);
    const idsCombo = bot.getAutoBuryCards({ hand: pool }, { trumpSuit: 'spade', currentLevel: '3', aiFlags: { ...DEFAULT_AI_FLAGS, tacticsBottom: true, tacticsBottomCombo: true } });
    assert.deepStrictEqual(idsCombo, idsOn, 'tacticsBottomCombo alias must match tacticsBottomOptimizer');

    // benchmark 单腿真实扣底无重复调用优化器校验（诊断快照不得重复触发 optimizeBottom）
    const origOpt = bottomOpt.optimizeBottom;
    let optCalls = 0;
    bottomOpt.optimizeBottom = function wrappedOpt(...args) {
      optCalls++;
      return origOpt.apply(this, args);
    };
    try {
      const tel = benchmarkSim.createTelemetry();
      benchmarkSim.playDuplexLeg(
        deal,
        (seatIdx) => seatIdx === 0,
        { newAlgo: 'v5', baseAlgo: 'v5', newFlags: { enableTactics: true, tacticsBottom: true, tacticsBottomOptimizer: true, enableBid: true, tacticsBid: true } },
        { worldCount: 4, maxThinkMs: 20, _telemetry: tel }
      );
      assert.strictEqual(optCalls, 1, `expected exactly 1 optimizeBottom call per banker-new leg, got ${optCalls}`);
      assert.strictEqual(tel.actualBottomCalls, 1);
    } finally {
      bottomOpt.optimizeBottom = origOpt;
    }

    // Stage 104 留出封存守卫：20270105/20270106 已开封，禁止再用于训练或晋级判定
    assert.deepStrictEqual(tune.STAGE104_HOLDOUT_SEEDS, [20270105, 20270106]);
    assert.throws(() => tune.assertWave1TrainSeeds([20270105]), /reserved for the locked holdout evaluation/);
    assert.throws(() => tune.assertWave1TrainSeeds([20270106]), /reserved for the locked holdout evaluation/);
    const sealed = tune.computeGenericFlagVerdict({
      overallDelta: 0.5,
      perSeed: [{ seed: 20270105, delta: 0.4, treatmentP99Ms: 4.0 }, { seed: 20270106, delta: 0.6, treatmentP99Ms: 4.1 }]
    });
    assert.strictEqual(sealed.recordOnly, true);
    assert.deepStrictEqual(sealed.reservedSeedsHit, [20270105, 20270106]);
    for (const forbidden of ['passed', 'overallPass', 'perSeedPass', 'p99Pass', 'recommendedDefaultValue']) {
      assert.strictEqual(Object.prototype.hasOwnProperty.call(sealed, forbidden), false, `sealed seed must not emit ${forbidden}`);
    }
  });
}

module.exports = { run };
