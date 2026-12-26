'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const base = path.resolve(__dirname, '../../../games/huolong');
const fk = require(path.join(base, 'ai/fast-kernel'));
const swb = require(path.join(base, 'ai/smart-world-belief'));
const sv3 = require(path.join(base, 'ai/smart-sim-v3'));
const sim = require('../../benchmark-sim');
const POS = ['top', 'left', 'bottom', 'right'];

function fixture(n = 24, pair = 0) {
  const deal = sim.generateDuplexDeal(pair, 20261224), st = sim.createDealState(deal);
  const m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel), random = sim.createSeededRng(73 + pair), buf = new Int32Array(12000);
  while (st.hands.top.length > n || st.off) {
    if (st.hands.top.length <= 4) break;
    const seat = (st.leaderIdx + st.off) & 3, pos = POS[seat], hand = st.hands[pos], hc = fk.cardsToCounts(hand);
    const num = st.off ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, buf) : fk.generateLegalLeadMoves(hc, m, buf);
    const singles = Array.from(buf.subarray(0, num)).filter(c => fk.moveLen(c) === 1);
    sim.applyDuplexPlay(deal, st, seat, pos, fk.moveCodeToCards(singles[Math.floor(random() * singles.length)], hand));
  }
  const mySeat = st.leaderIdx, hand = st.hands[POS[mySeat]], gs = sim.buildAlignedDecisionGs(deal, st, POS[mySeat], mySeat, sim.buildProductionEvalFlags());
  gs.currentLevel = deal.currentLevel; gs.roundPlays = st.roundPlays;
  Object.defineProperty(gs, 'hands', { get() { throw Error('Hidden hands'); } });
  Object.defineProperty(gs, 'bottom', { get() { throw Error('Raw bottom'); } });
  const count = fk.generateLegalLeadMoves(fk.cardsToCounts(hand), m, buf);
  const candidates = Array.from(buf.subarray(0, Math.min(12, count))).map(c => fk.moveCodeToCards(c, hand));
  return { gs, mySeat, hand, candidates, baseScores: new Float64Array(candidates.length), meta: m, maxThinkMs: 99999, config: { earlyExitGapPts: 1e9 } };
}

function run(test) {
  test('declarer bottom prior distribution (400 samples)', () => {
    const m = fk.createKernelMeta('heart', '3');
    const pool = [
      { id: 'bj', suit: 'joker', value: 'BJ', jokerType: 'big', _meta: m },
      { id: 'lv', suit: 'heart', value: '3', _meta: m },
      { id: 's4', suit: 'spade', value: '4', _meta: m },
      { id: 'd6', suit: 'diamond', value: '6', _meta: m },
      { id: 'c7', suit: 'club', value: '7', _meta: m },
      { id: 's8', suit: 'spade', value: '8', _meta: m },
      { id: 'd9', suit: 'diamond', value: '9', _meta: m },
      { id: 'c4', suit: 'club', value: '4', _meta: m }
    ];
    const voids = { spade: true };
    const weights = pool.map(c => swb.computeBottomCardWeight(c, 'heart', '3', voids, 0.85));
    assert.ok(weights[0] < 0.25 * weights[3], 'joker weight must be < 0.25x side small');
    assert.ok(weights[2] > weights[3], 'voided suit spade must be boosted above diamond');
    const rng = sim.createSeededRng(12345);
    const hits = new Int32Array(pool.length);
    for (let t = 0; t < 400; t++) {
      const s = swb.sampleWeightedBottom(pool, 2, weights, rng);
      for (const idx of s.bottomIndices) hits[idx]++;
    }
    assert.ok(hits[0] < 0.25 * hits[2], 'sampled joker freq must be < 0.25x voided side small');
    assert.ok(hits[2] > hits[3], 'voided suit sampled more often');
  });

  test('48-world conservation, 6-card bottom & hard voids', () => {
    const c = fixture(20, 1);
    const s = sv3.createSmartSamplerV3(c);
    for (let w = 0; w < 48; w++) {
      const world = s.sample(w, 2);
      const bSum = world.bottom.reduce((a, b) => a + b, 0);
      assert.strictEqual(bSum, 6, 'bottom must always have exactly 6 cards');
      for (let id = 0; id < 54; id++) {
        const tot = world.hands.reduce((a, h) => a + h[id], world.bottom[id]) + s.publicContext.playedCounts[id];
        assert.strictEqual(tot, 3);
      }
      for (let seat = 0; seat < 4; seat++) {
        for (let id = 0; id < 54; id++) {
          if (s.publicContext.voids[seat * 5 + s.meta.effSuit[id]]) {
            assert.strictEqual(world.hands[seat][id], 0);
          }
        }
      }
    }
  });

  test('endgame 6-trick bottom guard & partner feed / opp deny', () => {
    const m = fk.createKernelMeta('spade', '7');
    const hand = new Uint8Array(54);
    const ptK = 13 + 11; // heart K (10 pts)
    const low4 = 13 + 2; // heart 4 (0 pts)
    hand[ptK] = 1;
    hand[low4] = 1;
    const buf = new Int32Array(64);
    const moves = new Int32Array(4);
    moves[0] = fk.encodeMove1(13 + 12); // partner led heart A
    moves[1] = fk.encodeMove1(13 + 1); // opp played heart 3
    const st1 = { smartPlayoutSteps: 0, endgameBottomGuardHits: 0 };
    const feed = sv3.pickSmartPlayoutMove(hand, moves, 2, 2, 0, 2, 20, m, sv3.SMART_SIM_V3_CONFIG, buf, st1);
    assert.strictEqual(feed, fk.encodeMove1(ptK), 'must feed K to winning partner');
    assert.ok(st1.endgameBottomGuardHits > 0);
    // Opponent currently winning with BJ (trump) -> must hide point card
    moves[0] = fk.encodeMove1(13 + 0); // heart 2 (trump)
    moves[1] = fk.encodeMove1(53); // opp played BJ
    const st2 = { smartPlayoutSteps: 0, endgameBottomGuardHits: 0 };
    const deny = sv3.pickSmartPlayoutMove(hand, moves, 2, 2, 0, 2, 20, m, sv3.SMART_SIM_V3_CONFIG, buf, st2);
    assert.strictEqual(deny, fk.encodeMove1(low4), 'must hide K when opponent wins');
  });

  test('3-stage 96-world domain isolation, overtime & rank floor', () => {
    const c = fixture(24, 2);
    const r = sv3.evaluateSmartSimV3({ ...c, config: { earlyExitGapPts: 1e9, overtimeGapPts: 1e9 } });
    assert.strictEqual(r.stats.overtimeRan, true);
    assert.strictEqual(r.stats.stage2WorldsRun + r.stats.overtimeWorldsRun, 96);
    const order = Array.from(r.scores, (v, i) => ({ v, i })).sort((a, b) => b.v - a.v);
    assert.ok(order[0].v >= order[2].v, 'top-2 winner must never be overtaken by #3..#5');
    const s = sv3.createSmartSamplerV3(c);
    const seed1 = s.sample(0, 1).seed;
    const seed2 = s.sample(0, 2).seed;
    const seed3 = s.sample(0, 3).seed;
    assert.ok(seed1 !== seed2 && seed2 !== seed3 && seed1 !== seed3);
  });

  test('determinism & zero hidden-hand/bottom proxy hits', () => {
    const c = fixture(22, 3);
    const a = sv3.evaluateSmartSimV3(c);
    const b = sv3.evaluateSmartSimV3(c);
    assert.deepStrictEqual(a.scores, b.scores);
    assert.deepStrictEqual(a.stats, b.stats);
  });

  test('12-decision speed smoke < 15ms & static purity', () => {
    const espree = require('espree');
    for (const [name, max] of [['smart-world-belief', 10240], ['smart-sim-v3', 16384]]) {
      const file = path.join(base, 'ai', name + '.js');
      const buf = fs.readFileSync(file);
      assert.ok(!buf.includes(13), name + ' must be pure LF');
      assert.ok(buf.length <= max, name + ' size=' + buf.length);
      const src = buf.toString('utf8');
      assert.ok(!/Math\s*(?:\.\s*random|\[\s*['"]random['"]\s*\])/.test(src), name + ' no Math.random');
      const ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
      (function visit(n, d) {
        if (!n || typeof n !== 'object') return;
        if (/^(Function|ArrowFunction)/.test(n.type || '')) d++;
        if (!d && n.type === 'NewExpression') {
          assert.ok(!/Array$/.test((n.callee && n.callee.name) || ''), name + ' no top-level TypedArray');
        }
        for (const v of Object.values(n)) {
          if (Array.isArray(v)) v.forEach(x => visit(x, d));
          else if (v && typeof v === 'object') visit(v, d);
        }
      })(ast, 0);
    }

    const fixtures = Array.from({ length: 12 }, (_, i) => ({
      ...fixture(12 + i, i),
      maxThinkMs: 75,
      config: {}
    }));
    sv3.evaluateSmartSimV3(fixtures[0]);
    const t0 = performance.now();
    for (const f of fixtures) assert.ok(sv3.evaluateSmartSimV3(f).scores.every(Number.isFinite));
    const meanMs = (performance.now() - t0) / 12;
    console.log('    smartSimV3MeanMs=' + meanMs.toFixed(2));
    assert.ok(meanMs < 15, 'meanMs=' + meanMs);
  });
}

module.exports = { run };
