'use strict';

const assert = require('assert');
const fk = require('../../../games/huolong/ai/fast-kernel');
const {
  LEAF_VALUE_CONFIG,
  LEAF_WEIGHTS,
  extractLeafFeatures,
  predictFutureDefPts,
  solveRidge
} = require('../../../games/huolong/ai/rollout-leaf-value');

function makeEmptyHands() {
  return [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
}

function testRidgeRecoveryAccuracy() {
  const n = 4;
  const wTrue = [2.5, -1.2, 0.8, 3.0];
  const xtx = new Float64Array(n * n);
  const xty = new Float64Array(n);
  // Deterministic well-conditioned synthetic dataset (80 samples)
  for (let s = 1; s <= 80; s++) {
    const x = [1.0, Math.sin(s * 0.37), Math.cos(s * 0.71), ((s % 7) - 3) * 0.5];
    let y = 0;
    for (let i = 0; i < n; i++) y += wTrue[i] * x[i];
    for (let i = 0; i < n; i++) {
      xty[i] += x[i] * y;
      for (let j = 0; j < n; j++) xtx[i * n + j] += x[i] * x[j];
    }
  }
  const wHat = solveRidge(xtx, xty, n, 1e-4);
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(wHat[i] - wTrue[i]) < 1e-3, `w[${i}] mismatch: ${wHat[i]} vs ${wTrue[i]}`);
  }
}

function testFeatureSignsAndMonotonicity() {
  const meta = fk.createKernelMeta('heart', '5');
  const h1 = makeEmptyHands();
  const bot = new Uint8Array(54);
  // 200+ pts remaining across hands and bottom so clamp won't saturate
  h1[0 * 13 + 11] = 2; // spade K (20)
  h1[2 * 13 + 8] = 2;  // diamond 10 (20)
  h1[3 * 13 + 11] = 2; // club K (20)
  h1[0 * 13 + 8] = 2;  // spade 10 (20)
  h1[1 * 13 + 1] = 1;  // heart 3 (trump)
  bot[3 * 13 + 8] = 2; // club 10 (20)

  const h2 = h1.map(a => new Uint8Array(a));
  // Add 1 BJ + 2 regular trumps to defender (seat 1)
  h2[1][53] += 1;
  h2[1][1 * 13 + 4] += 1;
  h2[1][1 * 13 + 6] += 1;

  const f1 = new Float64Array(LEAF_VALUE_CONFIG.featureCount);
  const f2 = new Float64Array(LEAF_VALUE_CONFIG.featureCount);
  extractLeafFeatures(h1, bot, 1, 12, 0, meta, f1);
  extractLeafFeatures(h2, bot, 1, 12, 0, meta, f2);
  assert.strictEqual(f2[4] - f1[4], 1, 'f[4] master diff must increase by 1');
  assert.strictEqual(f2[5] - f1[5], 3, 'f[5] trump diff must increase by 3 (BJ + 2 trumps)');

  if (LEAF_WEIGHTS.some(w => w !== 0)) {
    const p1 = predictFutureDefPts(h1, bot, 1, 12, 0, meta);
    const p2 = predictFutureDefPts(h2, bot, 1, 12, 0, meta);
    assert.ok(p2 > p1, `expected stronger defender hand (${p2}) > base (${p1})`);
  }
}

function testPhysicalBoundsNoOverflow() {
  const meta = fk.createKernelMeta('spade', '2');
  const h = makeEmptyHands();
  const bot = new Uint8Array(54);
  h[0][53] = 3; h[0][52] = 3; h[1][13 + 11] = 3;
  bot[26 + 8] = 3; bot[26 + 11] = 3;
  const f = new Float64Array(LEAF_VALUE_CONFIG.featureCount);
  const cap = extractLeafFeatures(h, bot, 0, 10, 0, meta, f);
  const p = predictFutureDefPts(h, bot, 0, 10, 0, meta);
  assert.ok(Number.isFinite(p) && p >= 0 && p <= cap, `prediction ${p} out of [0, ${cap}]`);
}

function testDeterminismAndImmutability() {
  const meta = fk.createKernelMeta('diamond', '7');
  const h = makeEmptyHands();
  const bot = new Uint8Array(54);
  h[0][1] = 2; h[1][53] = 1; h[2][13 + 8] = 1; h[3][26 + 11] = 1;
  bot[39 + 8] = 2;
  const hSnap = h.map(a => Array.from(a));
  const bSnap = Array.from(bot);
  const p1 = predictFutureDefPts(h, bot, 1, 8, 0, meta);
  const p2 = predictFutureDefPts(h, bot, 1, 8, 0, meta);
  const p3 = predictFutureDefPts(h, bot, 1, 8, 0, meta);
  assert.strictEqual(p2, p1);
  assert.strictEqual(p3, p1);
  assert.deepStrictEqual(h.map(a => Array.from(a)), hSnap, 'simHands must not be mutated');
  assert.deepStrictEqual(Array.from(bot), bSnap, 'worldBottom must not be mutated');
}

function run(test) {
  test('leaf-value ridge regression recovery accuracy', testRidgeRecoveryAccuracy);
  test('leaf-value 18F signs and monotonicity', testFeatureSignsAndMonotonicity);
  test('leaf-value physical bounds and no overflow', testPhysicalBoundsNoOverflow);
  test('leaf-value determinism and immutability', testDeterminismAndImmutability);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-leaf-value-core: 4/4 passed');
}

module.exports = { run };
