'use strict';

const assert = require('assert');
const fk = require('../../../games/huolong/ai/fast-kernel');
const {
  NN_ADVISOR_CONFIG,
  computeNnAdvisorDeltas
} = require('../../../games/huolong/ai/nn-advisor');

function c(suit, value, id) {
  if (value === 'BJ') return { id, suit: 'joker', value: 'BJ', jokerType: 'big' };
  if (value === 'SJ') return { id, suit: 'joker', value: 'SJ', jokerType: 'small' };
  return { id, suit, value };
}

function buildMidState() {
  const hand = [
    c('joker', 'BJ', 1), c('joker', 'SJ', 2),
    c('heart', '5', 3), c('heart', 'A', 4), c('heart', 'K', 5), c('heart', '9', 6),
    c('spade', 'A', 7), c('spade', 'K', 8), c('spade', '3', 9),
    c('diamond', '10', 10), c('diamond', '4', 11), c('club', '7', 12)
  ];
  const candidates = hand.map(card => ({ cards: [card] }));
  const gs = {
    trumpSuit: 'heart',
    currentLevel: '5',
    bankerPosition: 'top',
    idleScore: 40,
    trickHistory: [],
    currentTrick: []
  };
  const meta = fk.createKernelMeta('heart', '5');
  const flags = { tactics: true, nnAdvisor: true };
  return { gs, hand, candidates, meta, flags };
}

function testGatingAndBoundaries() {
  const { gs, hand, candidates, meta, flags } = buildMidState();
  assert.strictEqual(computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, { tactics: true, nnAdvisor: false }), null);
  assert.strictEqual(computeNnAdvisorDeltas(gs, 0, hand, [candidates[0]], null, meta, flags), null);
  assert.strictEqual(computeNnAdvisorDeltas(gs, 0, hand.slice(0, 3), candidates.slice(0, 3), null, meta, flags), null);
}

function testZeroMeanAndClip() {
  const { gs, hand, candidates, meta, flags } = buildMidState();
  const d = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
  assert.ok(d && d.length === candidates.length, 'expected valid delta array');
  const clip = NN_ADVISOR_CONFIG.maxDeltaClip;
  let clipped = false, sum = 0;
  for (let i = 0; i < d.length; i++) {
    assert.ok(Number.isFinite(d[i]), 'delta must be finite');
    assert.ok(Math.abs(d[i]) <= clip + 1e-12, `delta out of clip: ${d[i]}`);
    if (Math.abs(d[i]) >= clip - 1e-12) clipped = true;
    sum += d[i];
  }
  if (!clipped) assert.ok(Math.abs(sum) < 1e-6, `unclipped sum not zero-mean: ${sum}`);
}

function testDeterminismAndImmutability() {
  const { gs, hand, candidates, meta, flags } = buildMidState();
  const hSnap = JSON.stringify(hand);
  const cSnap = JSON.stringify(candidates);
  const r1 = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
  const r2 = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
  const r3 = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
  assert.ok(r1 && r2 && r3);
  assert.deepStrictEqual(Array.from(r2), Array.from(r1));
  assert.deepStrictEqual(Array.from(r3), Array.from(r1));
  assert.strictEqual(JSON.stringify(hand), hSnap, 'hand mutated');
  assert.strictEqual(JSON.stringify(candidates), cSnap, 'candidates mutated');
}

function testFusionSpeedSmoke() {
  const { gs, hand, candidates, meta, flags } = buildMidState();
  const warm = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
  assert.ok(warm && warm.length === 12);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) {
    const out = computeNnAdvisorDeltas(gs, 0, hand, candidates, null, meta, flags);
    assert.ok(out && out.length === 12);
  }
  const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert.ok(avgMs < 1.0, `avgMs ${avgMs.toFixed(4)} >= 1.0ms`);
}

function run(test) {
  test('nn-advisor gating and boundary fallback', testGatingAndBoundaries);
  test('nn-advisor zero-mean centering and clip', testZeroMeanAndClip);
  test('nn-advisor determinism and immutability', testDeterminismAndImmutability);
  test('nn-advisor 12-candidate end-to-end speed smoke', testFusionSpeedSmoke);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-nn-advisor-core: 4/4 passed');
}

module.exports = { run };
