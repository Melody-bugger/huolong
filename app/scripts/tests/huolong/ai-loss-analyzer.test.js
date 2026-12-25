/** Stage 105: loss analyzer bucket classification, summary conservation, holdout guard and collectTrace smoke test. */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const analyzer = require('../../analyze-huolong-losses');
const sim = require('../../benchmark-sim');

function mkTrace(overrides = {}) {
  return {
    declarerSide: 0,
    treatmentSide: 0,
    treatmentIsDeclarer: true,
    trumpSuit: 'spade',
    levelRank: '3',
    bidSummary: 'none',
    bottomPoints: 0,
    bottomCapturedByDefenders: false,
    bottomBonusPoints: 0,
    defenderTablePoints: 60,
    totalDefenderPoints: 60,
    totalTricks: 39,
    throwFailuresTreatment: 0,
    endgameLast3LossPoints: 0,
    bigPointTricksLost: [],
    ...overrides
  };
}

function mkPair(pairDiff, trA, trB, pairIdx = 0) {
  return {
    seed: 20261224,
    pairIdx,
    pairDiff,
    legA: { trace: mkTrace({ treatmentIsDeclarer: true, treatmentSide: 0, ...trA }) },
    legB: { trace: mkTrace({ treatmentIsDeclarer: false, treatmentSide: 1, ...trB }) }
  };
}

function run(test) {
  test('analyzer and test files stay within size limits', () => {
    const aSize = fs.statSync(path.join(__dirname, '../../analyze-huolong-losses.js')).size;
    const tSize = fs.statSync(__filename).size;
    assert.ok(aSize <= 18 * 1024, `analyze-huolong-losses.js is ${aSize} bytes (>18KB)`);
    assert.ok(tSize <= 10 * 1024, `ai-loss-analyzer.test.js is ${tSize} bytes (>10KB)`);
    assert.deepStrictEqual(analyzer.LOSS_BUCKETS, [
      'BID_DIFF',
      'BOTTOM_CAPTURED',
      'THROW_FAILURE',
      'BIG_POINT_TRICK',
      'ENDGAME_LAST3',
      'TRICK_GRIND_OTHER'
    ]);
  });

  test('classifyLossBucket enforces strict priority 1->6 mutual exclusivity', () => {
    const pBid = mkPair(-10, { trumpSuit: 'heart' }, { trumpSuit: 'spade', bottomCapturedByDefenders: true, bottomBonusPoints: 30 });
    assert.strictEqual(analyzer.classifyLossBucket(pBid), 'BID_DIFF');

    const pBot = mkPair(-20, { bottomCapturedByDefenders: true, bottomBonusPoints: 25, throwFailuresTreatment: 1 }, {});
    assert.strictEqual(analyzer.classifyLossBucket(pBot), 'BOTTOM_CAPTURED');

    const pThrow = mkPair(-15, { throwFailuresTreatment: 1, bigPointTricksLost: [{ points: 30 }] }, {});
    assert.strictEqual(analyzer.classifyLossBucket(pThrow), 'THROW_FAILURE');

    const pBig = mkPair(-30, { bigPointTricksLost: [{ points: 25 }], endgameLast3LossPoints: 20 }, {});
    assert.strictEqual(analyzer.classifyLossBucket(pBig), 'BIG_POINT_TRICK');

    const pEnd = mkPair(-30, { endgameLast3LossPoints: 15 }, {});
    assert.strictEqual(analyzer.classifyLossBucket(pEnd), 'ENDGAME_LAST3');

    const pOther = mkPair(-5, { endgameLast3LossPoints: 0, bigPointTricksLost: [{ points: 20 }] }, {});
    assert.strictEqual(analyzer.classifyLossBucket(pOther), 'TRICK_GRIND_OTHER');
  });

  test('summarizeLossAnalysis preserves exact count, loss and percentage identities', () => {
    const pairs = [
      mkPair(12, {}, {}, 0),
      mkPair(0, {}, {}, 1),
      mkPair(-10, { trumpSuit: 'heart' }, { trumpSuit: 'spade' }, 2),
      mkPair(-20, { bottomCapturedByDefenders: true, bottomBonusPoints: 20 }, {}, 3),
      mkPair(-30, { bigPointTricksLost: [{ trickNo: 10, points: 30, leadSuit: 'club', treatmentRole: 'follow', winnerIsDeclarer: false }] }, {}, 4),
      mkPair(-20, { endgameLast3LossPoints: 15 }, {}, 5),
      mkPair(-10, {}, {}, 6)
    ];
    const r = analyzer.summarizeLossAnalysis(pairs, 5);
    assert.strictEqual(r.summary.totalPairs, 7);
    assert.strictEqual(r.summary.v5Wins, 1);
    assert.strictEqual(r.summary.v5Ties, 1);
    assert.strictEqual(r.summary.v5Losses, 5);
    assert.strictEqual(r.summary.totalLossPoints, 90);
    const sumCounts = r.buckets.reduce((s, b) => s + b.count, 0);
    const sumLoss = r.buckets.reduce((s, b) => s + b.lossPoints, 0);
    const sumPct = r.buckets.reduce((s, b) => s + b.lossPct, 0);
    assert.strictEqual(sumCounts, r.summary.v5Losses);
    assert.strictEqual(sumLoss, r.summary.totalLossPoints);
    assert.ok(Math.abs(sumPct - 100) < 0.05, `lossPct sum=${sumPct}`);
    assert.strictEqual(r.bidDiffPairs.count, 1);
    assert.strictEqual(r.topWorstPairs.length, 5);
    assert.strictEqual(r.topWorstPairs[0].pairDiff, -30);
  });

  test('holdout seed guard rejects reserved seeds including 20270105', () => {
    for (const s of [20261228, 20261230, 20270101, 20270103, 20270105, 20270106]) {
      assert.throws(() => analyzer.assertNoReservedSeeds([20261224, s]), /禁止使用已开封\/保留留出种子/);
    }
    assert.doesNotThrow(() => analyzer.assertNoReservedSeeds([20261224, 20261225]));
  });

  test('collectTrace smoke test on 2 real pairs preserves exact pairDiff and trace schema', () => {
    const cfg = {
      newAlgo: 'v5',
      baseAlgo: 'v4',
      newFlags: sim.buildProductionEvalFlags(),
      baseFlags: sim.ALL_OFF_AI_FLAGS
    };
    const reqKeys = [
      'declarerSide', 'treatmentSide', 'treatmentIsDeclarer', 'trumpSuit',
      'levelRank', 'bidSummary', 'bottomPoints', 'bottomCapturedByDefenders',
      'bottomBonusPoints', 'defenderTablePoints', 'totalDefenderPoints',
      'totalTricks', 'throwFailuresTreatment', 'endgameLast3LossPoints', 'bigPointTricksLost'
    ];
    for (let i = 0; i < 2; i++) {
      const deal = sim.generateDuplexDeal(i, 20261224);
      const off = sim.runDuplexPair(i, deal, cfg, { worldCount: 4, maxThinkMs: 20, collectTrace: false });
      const on = sim.runDuplexPair(i, deal, cfg, { worldCount: 4, maxThinkMs: 20, collectTrace: true });
      assert.strictEqual(off.legA.trace, undefined);
      assert.strictEqual(off.legB.trace, undefined);
      assert.strictEqual(on.pairDiff, off.pairDiff, `pair#${i} pairDiff must match with/without collectTrace`);
      for (const tr of [on.legA.trace, on.legB.trace]) {
        assert.ok(tr && typeof tr === 'object');
        for (const k of reqKeys) assert.ok(Object.prototype.hasOwnProperty.call(tr, k), `missing trace.${k}`);
        assert.strictEqual(typeof tr.treatmentIsDeclarer, 'boolean');
        assert.strictEqual(typeof tr.bottomCapturedByDefenders, 'boolean');
        assert.strictEqual(typeof tr.bottomPoints, 'number');
        assert.strictEqual(typeof tr.totalTricks, 'number');
        assert.ok(Array.isArray(tr.bigPointTricksLost) && tr.bigPointTricksLost.length <= 3);
      }
    }
  });
}

module.exports = { run };
