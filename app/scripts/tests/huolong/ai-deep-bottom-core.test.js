'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const base = path.resolve(__dirname, '../../../games/huolong');
const rules = require(path.join(base, 'rules'));
const fk = require(path.join(base, 'ai/fast-kernel'));
const master = require(path.join(base, 'ai/deep-bottom-master'));
const sim = require('../../benchmark-sim');

function makeHand45(pair = 0, seed = 20261224) {
  const deal = sim.generateDuplexDeal(pair, seed);
  return {
    hand45: deal.hands.top.concat(deal.bottomCards),
    trumpSuit: deal.trumpSuit,
    trumpRank: deal.currentLevel
  };
}

function run(test) {
  test('3-deck duplicate instance mapping & distinct cardIds', () => {
    const { hand45, trumpSuit, trumpRank } = makeHand45(0, 20261224);
    const res = master.chooseDeepBottom(hand45, { trumpSuit, trumpRank, maxThinkMs: 99999 });
    assert.strictEqual(res.cards.length, 6);
    assert.strictEqual(res.cardIds.length, 6);
    assert.strictEqual(new Set(res.cardIds).size, 6, 'all 6 cardIds must be distinct');
    const handSet = new Set(hand45);
    for (const c of res.cards) {
      assert.ok(handSet.has(c), 'returned card must be exact instance from hand45');
    }
  });

  test('6 prototype candidates & multiset dedup <= 24', () => {
    const { hand45, trumpSuit, trumpRank } = makeHand45(1, 20261224);
    const m = fk.createKernelMeta(trumpSuit, trumpRank);
    const baseMask = new Uint8Array(hand45.length);
    for (let i = 0; i < 6; i++) baseMask[i] = 1;
    const gen = master.generateBottomCandidates(hand45, m, baseMask, master.DEEP_BOTTOM_CONFIG, 6);
    assert.ok(gen.masks.length >= 4 && gen.masks.length <= master.DEEP_BOTTOM_CONFIG.maxCandidates);
    assert.strictEqual(gen.protos[0], 0, 'candidate #0 must be baseline anchor');
    const sigs = new Set();
    for (const cnt of gen.counts) {
      const sig = Array.from(cnt).join(',');
      assert.ok(!sigs.has(sig), 'candidates must be multiset-deduplicated');
      sigs.add(sig);
      assert.strictEqual(cnt.reduce((a, b) => a + b, 0), 6, 'every candidate must have exactly 6 cards');
    }
    const protoSet = new Set(gen.protos);
    for (const p of [0, 1, 2, 3, 4]) {
      assert.ok(protoSet.has(p), 'missing prototype ' + p);
    }
  });

  test('weak-trump safe bottom avoids risky burial and generates 0pt cand', () => {
    const deck = rules.createDeck();
    const pick = (s, v, n) => deck.filter(c => c.suit === s && c.value === v).slice(0, n);
    // Weak trump (spade, level 3): 6 trumps, heart K/10 points, diamond/club junk
    const hand = [
      ...pick('spade', '3', 2), ...pick('spade', '2', 2), ...pick('spade', '4', 2),
      ...pick('heart', 'A', 3), ...pick('heart', 'K', 3), ...pick('heart', '10', 3),
      ...pick('heart', '4', 3), ...pick('heart', '6', 3), ...pick('heart', '7', 3),
      ...pick('diamond', 'A', 3), ...pick('diamond', '4', 3), ...pick('diamond', '6', 3),
      ...pick('diamond', '7', 3), ...pick('club', '4', 3), ...pick('club', '6', 3),
      ...pick('club', '7', 3)
    ].slice(0, 45);
    assert.strictEqual(hand.length, 45);
    const m = fk.createKernelMeta('spade', '3');
    const badBaseline = hand.filter(c => c.suit === 'spade' || (c.suit === 'heart' && c.value === 'K')).slice(0, 6);
    const baseMask = new Uint8Array(45);
    for (let i = 0; i < 6; i++) baseMask[i] = 1;
    const gen = master.generateBottomCandidates(hand, m, baseMask, master.DEEP_BOTTOM_CONFIG, 6);
    assert.ok(gen.bottomPts.some(p => p === 0), 'must generate at least one 0-point safe bottom candidate');
    const res = master.chooseDeepBottom(hand, {
      trumpSuit: 'spade', trumpRank: '3', baselineCards: badBaseline, maxThinkMs: 99999
    });
    assert.strictEqual(res.cards.length, 6);
    assert.ok(res.stats.bestCost <= res.stats.baselineCost);
    assert.strictEqual(res.stats.changedFromBaseline, true, 'must reject burying all 6 trumps');
  });

  test('baseline safety margin prevents jitter on tiny gain', () => {
    const { hand45, trumpSuit, trumpRank } = makeHand45(2, 20261224);
    const base = master.chooseDeepBottom(hand45, { trumpSuit, trumpRank, maxThinkMs: 99999 });
    const res = master.chooseDeepBottom(hand45, {
      trumpSuit, trumpRank, baselineCards: base.cards, maxThinkMs: 99999,
      config: { minGainOverBaselinePts: 1e6 }
    });
    assert.strictEqual(res.stats.changedFromBaseline, false);
    assert.deepStrictEqual(res.cardIds, base.cardIds);
  });

  test('determinism & zero hidden-hand access', () => {
    const { hand45, trumpSuit, trumpRank } = makeHand45(3, 20261224);
    const gs = { trumpSuit, trumpRank, currentLevel: trumpRank };
    Object.defineProperty(gs, 'hands', { get() { throw Error('Hidden hand accessed'); } });
    Object.defineProperty(gs, 'bottom', { get() { throw Error('Hidden bottom accessed'); } });
    const a = master.chooseDeepBottom(hand45, { trumpSuit, trumpRank, gs, maxThinkMs: 99999 });
    const b = master.chooseDeepBottom(hand45, { trumpSuit, trumpRank, gs, maxThinkMs: 99999 });
    assert.deepStrictEqual(a.cardIds, b.cardIds);
    assert.deepStrictEqual(a.stats, b.stats);
  });

  test('10x speed smoke < 60ms & static purity', () => {
    const espree = require('espree');
    const file = path.join(base, 'ai/deep-bottom-master.js');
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

    const deals = Array.from({ length: 10 }, (_, i) => makeHand45(i, 20261224));
    master.chooseDeepBottom(deals[0].hand45, { trumpSuit: deals[0].trumpSuit, trumpRank: deals[0].trumpRank });
    const t0 = performance.now();
    for (const d of deals) {
      const r = master.chooseDeepBottom(d.hand45, { trumpSuit: d.trumpSuit, trumpRank: d.trumpRank });
      assert.strictEqual(r.cards.length, 6);
    }
    const meanMs = (performance.now() - t0) / 10;
    console.log('    deepBottomMeanMs=' + meanMs.toFixed(2));
    assert.ok(meanMs < 60, 'meanMs=' + meanMs);
  });
}

module.exports = { run };
