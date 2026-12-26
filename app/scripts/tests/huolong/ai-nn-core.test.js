'use strict';

const assert = require('assert');
const {
  NN_STATE_DIM, NN_ACTION_DIM, NN_TOTAL_DIM
} = require('../../../games/huolong/ai/nn-features');
const {
  H1_DIM, H2_DIM,
  precomputeStateHidden,
  scoreActionWithCache,
  forwardFull,
  quantizeModelToJson,
  deserializeModelFromJson,
  loadFrozenModel
} = require('../../../games/huolong/ai/nn-mlp');
const { createInitialModel, trainMiniBatchAdam } = require('../../train-huolong-nn');

function testCacheEquivalence() {
  const model = createInitialModel(42);
  const s = new Float32Array(NN_STATE_DIM);
  const a = new Float32Array(NN_ACTION_DIM);
  for (let i = 0; i < NN_STATE_DIM; i++) s[i] = Math.sin(i * 0.31) * 0.5;
  for (let i = 0; i < NN_ACTION_DIM; i++) a[i] = Math.cos(i * 0.47) * 0.5;

  const sHidden = new Float32Array(H1_DIM);
  const h1 = new Float32Array(H1_DIM);
  const h2 = new Float32Array(H2_DIM);
  precomputeStateHidden(model, s, sHidden);
  const cached = scoreActionWithCache(model, sHidden, a, h1, h2);
  const full = forwardFull(model, s, a);
  assert.ok(Math.abs(cached - full) < 1e-5, `cache mismatch: ${cached} vs ${full}`);
}

function testQuantizationAndFrozenLoad() {
  const model = createInitialModel(77);
  const jsonObj = quantizeModelToJson(model, { test: true });
  const rt = deserializeModelFromJson(jsonObj);
  const s = new Float32Array(NN_STATE_DIM);
  const a = new Float32Array(NN_ACTION_DIM);
  for (let i = 0; i < NN_STATE_DIM; i++) s[i] = (i % 7 - 3) * 0.1;
  for (let i = 0; i < NN_ACTION_DIM; i++) a[i] = (i % 5 - 2) * 0.1;
  const err = Math.abs(forwardFull(model, s, a) - forwardFull(rt, s, a));
  assert.ok(err < 2e-3, `quant roundtrip err too high: ${err}`);

  const frozen = loadFrozenModel();
  assert.deepStrictEqual(frozen.arch, [196, 64, 32, 1], 'frozen model arch must be [196,64,32,1]');
}

function testAdamConvergence() {
  const dim = NN_TOTAL_DIM, count = 120;
  const X = new Float32Array(count * dim);
  const Y = new Float32Array(count);
  for (let n = 0; n < count; n++) {
    const x0 = Math.sin(n * 0.21), x1 = Math.cos(n * 0.37), x2 = ((n % 9) - 4) * 0.25;
    X[n * dim] = x0; X[n * dim + 1] = x1; X[n * dim + 2] = x2;
    Y[n] = 0.8 * x0 * x1 - 0.5 * x2 + 0.3 * Math.max(0, x0);
  }
  const model = createInitialModel(123);
  const evalMse = () => {
    let sq = 0;
    const s = new Float32Array(NN_STATE_DIM), a = new Float32Array(NN_ACTION_DIM);
    for (let n = 0; n < count; n++) {
      s.set(X.subarray(n * dim, n * dim + NN_STATE_DIM));
      a.set(X.subarray(n * dim + NN_STATE_DIM, n * dim + dim));
      const e = forwardFull(model, s, a) - Y[n]; sq += e * e;
    }
    return sq / count;
  };
  const mse0 = evalMse();
  trainMiniBatchAdam(model, X, Y, count, { epochs: 30, batchSize: 32, lr: 0.005, weightDecay: 1e-4, seed: 55 });
  const mse1 = evalMse();
  assert.ok(mse1 < mse0 * 0.25, `expected MSE drop >75%: ${mse0.toFixed(4)} -> ${mse1.toFixed(4)}`);
}

function testInferenceSpeedSmoke() {
  const model = loadFrozenModel();
  const s = new Float32Array(NN_STATE_DIM);
  const actions = Array.from({ length: 15 }, (_, k) => {
    const a = new Float32Array(NN_ACTION_DIM);
    a[k % 54] = 1 / 3; a[54] = 1 / 3; a[59] = 1;
    return a;
  });
  const sH = new Float32Array(H1_DIM), h1 = new Float32Array(H1_DIM), h2 = new Float32Array(H2_DIM);
  const t0 = process.hrtime.bigint();
  for (let iter = 0; iter < 200; iter++) {
    s[iter % 54] = 1 / 3;
    precomputeStateHidden(model, s, sH);
    for (let k = 0; k < 15; k++) {
      const v = scoreActionWithCache(model, sH, actions[k], h1, h2);
      assert.ok(Number.isFinite(v), 'inference output must be finite');
    }
  }
  const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert.ok(avgMs < 2.0, `15-action avgMs ${avgMs.toFixed(4)} >= 2.0ms`);
}

function run(test) {
  test('nn first-layer state cache mathematical equivalence', testCacheEquivalence);
  test('nn int16 quantization roundtrip and frozen arch', testQuantizationAndFrozenLoad);
  test('nn pure-JS Adam offline convergence', testAdamConvergence);
  test('nn 15-candidate cached inference speed smoke', testInferenceSpeedSmoke);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-nn-core: 4/4 passed');
}

module.exports = { run };
