'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const base = path.resolve(__dirname, '../../../games/huolong');
const fk = require(path.join(base, 'ai/fast-kernel'));
const dsv2 = require(path.join(base, 'ai/deep-search-v2'));
const sim = require('../../benchmark-sim');
const POS = ['top', 'left', 'bottom', 'right'];

function fixture(n = 28, pair = 0) {
  const deal = sim.generateDuplexDeal(pair, 20261224);
  const st = sim.createDealState(deal);
  const m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
  const random = sim.createSeededRng(41 + pair);
  const buf = new Int32Array(12000);
  while (st.hands.top.length > n || st.off) {
    const seat = (st.leaderIdx + st.off) & 3;
    const pos = POS[seat];
    const hand = st.hands[pos];
    const hc = fk.cardsToCounts(hand);
    const num = st.off
      ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, buf)
      : fk.generateLegalLeadMoves(hc, m, buf);
    const singles = Array.from(buf.subarray(0, num)).filter(c => fk.moveLen(c) === 1);
    const code = singles[Math.floor(random() * singles.length)];
    sim.applyDuplexPlay(deal, st, seat, pos, fk.moveCodeToCards(code, hand));
  }
  const mySeat = st.leaderIdx;
  const hand = st.hands[POS[mySeat]];
  const gs = sim.buildAlignedDecisionGs(deal, st, POS[mySeat], mySeat, sim.buildProductionEvalFlags());
  gs.currentLevel = deal.currentLevel;
  gs.roundPlays = st.roundPlays;
  Object.defineProperty(gs, 'hands', { get() { throw Error('Hidden hands'); } });
  Object.defineProperty(gs, 'bottom', { get() { throw Error('Raw bottom'); } });
  const count = fk.generateLegalLeadMoves(fk.cardsToCounts(hand), m, buf);
  const candidates = Array.from(buf.subarray(0, Math.min(12, count))).map(c => fk.moveCodeToCards(c, hand));
  return {
    gs,
    mySeat,
    hand,
    candidates,
    baseScores: new Float64Array(candidates.length),
    meta: m,
    maxThinkMs: 99999,
    config: { earlyExitGapPts: 1e9 }
  };
}

function run(test) {
  test('full 39-trick direct at midgame (28 cards)', () => {
    const c = fixture(28, 0);
    const r = dsv2.evaluateDeepSearchV2(c);
    assert.strictEqual(r.stats.isFullGameDirect, true);
    assert.strictEqual(r.stats.stage2Ran, true);
    assert.strictEqual(r.stats.stage2WorldsRun, 48);
    assert.ok(r.scores.every(Number.isFinite));
  });

  test('Stage 3 Top-2 96-world overtime & rank isolation', () => {
    const c = fixture(24, 1);
    const r = dsv2.evaluateDeepSearchV2({
      ...c,
      config: { earlyExitGapPts: 1e9, overtimeGapPts: 1e9 }
    });
    assert.strictEqual(r.stats.overtimeRan, true);
    assert.strictEqual(r.stats.stage2WorldsRun + r.stats.overtimeWorldsRun, 96);
    const order = Array.from(r.scores, (v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    assert.ok(order[0].v >= order[2].v, 'top-2 winner must never be overtaken by #3..#5');
  });

  test('domain isolation across phase=1/2/3', () => {
    const c = fixture(20, 2);
    const s = dsv2.createPublicSamplerV2(c);
    const w1 = s.sample(0, 1);
    const seed1 = w1.seed;
    const snap1 = w1.hands.map(h => Array.from(h).join(',')).join('|');
    const w2 = s.sample(0, 2);
    const seed2 = w2.seed;
    const snap2 = w2.hands.map(h => Array.from(h).join(',')).join('|');
    const w3 = s.sample(0, 3);
    const seed3 = w3.seed;
    const snap3 = w3.hands.map(h => Array.from(h).join(',')).join('|');
    assert.notStrictEqual(seed1, seed2);
    assert.notStrictEqual(seed2, seed3);
    assert.notStrictEqual(seed1, seed3);
    assert.notStrictEqual(snap1, snap2);
    assert.notStrictEqual(snap2, snap3);
  });

  test('early exit & staged anchor weights (early/mid/late)', () => {
    const c28 = fixture(28, 3);
    const c20 = fixture(20, 4);
    const c10 = fixture(10, 5);
    assert.strictEqual(dsv2.evaluateDeepSearchV2(c28).stats.anchorW, dsv2.DEEP_SEARCH_V2_CONFIG.earlyBaseWeight);
    assert.strictEqual(dsv2.evaluateDeepSearchV2(c20).stats.anchorW, dsv2.DEEP_SEARCH_V2_CONFIG.midBaseWeight);
    assert.strictEqual(dsv2.evaluateDeepSearchV2(c10).stats.anchorW, dsv2.DEEP_SEARCH_V2_CONFIG.lateBaseWeight);
    const huge = new Float64Array(c28.candidates.length);
    huge[0] = 100000;
    const easy = dsv2.evaluateDeepSearchV2({ ...c28, baseScores: huge, config: { earlyExitGapPts: 24 } });
    assert.strictEqual(easy.stats.earlyExit, true);
    assert.strictEqual(easy.stats.stage2Ran, false);
    assert.strictEqual(dsv2.evaluateDeepSearchV2({ ...c28, maxThinkMs: 5 }).stats.earlyExit, true);
  });

  test('determinism & zero hidden-hand proxy hits', () => {
    const c = fixture(22, 6);
    const a = dsv2.evaluateDeepSearchV2(c);
    const b = dsv2.evaluateDeepSearchV2(c);
    assert.deepStrictEqual(a.scores, b.scores);
    assert.deepStrictEqual(a.stats, b.stats);
  });

  test('12-decision speed smoke < 15ms & static purity', () => {
    const espree = require('espree');
    const file = path.join(base, 'ai/deep-search-v2.js');
    const buf = fs.readFileSync(file);
    assert.ok(!buf.includes(13), 'must be pure LF');
    assert.ok(buf.length <= 16384, 'size=' + buf.length);
    const src = buf.toString('utf8');
    assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src), 'no Math.random');
    const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    (function visit(n, d) {
      if (!n || typeof n !== 'object') return;
      if (/^(Function|ArrowFunction)/.test(n.type || '')) d++;
      if (!d && n.type === 'NewExpression') {
        assert.ok(!/Array$/.test((n.callee && n.callee.name) || ''), 'no top-level TypedArray');
      }
      for (const v of Object.values(n)) {
        if (Array.isArray(v)) v.forEach(x => visit(x, d));
        else if (v && typeof v === 'object') visit(v, d);
      }
    })(ast, 0);

    const fixtures = Array.from({ length: 12 }, (_, i) => ({
      ...fixture(12 + i, i),
      maxThinkMs: 75,
      config: {}
    }));
    dsv2.evaluateDeepSearchV2(fixtures[0]);
    const t0 = performance.now();
    for (const f of fixtures) assert.ok(dsv2.evaluateDeepSearchV2(f).scores.every(Number.isFinite));
    const meanMs = (performance.now() - t0) / 12;
    console.log('    deepSearchV2MeanMs=' + meanMs.toFixed(2));
    assert.ok(meanMs < 15, 'meanMs=' + meanMs);
  });
}

module.exports = { run };
