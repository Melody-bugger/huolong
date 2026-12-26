'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { NN_STATE_DIM, NN_ACTION_DIM } = require('../../../games/huolong/ai/nn-features');
const { H1_DIM, H2_DIM, precomputeStateHidden, scoreActionWithCache, deserializeModelFromJson } = require('../../../games/huolong/ai/nn-mlp');
const { createInitialModel, computeStateRankingGradients, trainStateSharedAdam } = require('../../train-huolong-nn-v2');

const WEIGHTS_V2_PATH = path.join(__dirname, '../../../games/huolong/ai/nn-weights-v2.json');

function rankingLoss(preds, target, K, beta = 0.35, tau = 0.25, anchor = 0.02) {
  let mq = 0, mt = -Infinity, mqx = -Infinity;
  for (let k = 0; k < K; k++) { mq += preds[k]; if (target[k] > mt) mt = target[k]; if (preds[k] > mqx) mqx = preds[k]; }
  mq /= K;
  let adv = 0, anc = 0, sp = 0, sq = 0;
  for (let k = 0; k < K; k++) {
    const d = (preds[k] - mq) - target[k];
    adv += d * d; anc += preds[k] * preds[k];
    sp += Math.exp((target[k] - mt) / tau);
    sq += Math.exp((preds[k] - mqx) / tau);
  }
  let ce = 0;
  for (let k = 0; k < K; k++) {
    const pk = Math.exp((target[k] - mt) / tau) / sp;
    const qk = Math.exp((preds[k] - mqx) / tau) / sq;
    ce -= pk * Math.log(qk);
  }
  return adv / K + beta * ce + 0.5 * anchor * anc;
}

function testFiniteDiffRankingGradients() {
  const K = 5;
  const preds = new Float64Array([0.8, -0.3, 0.2, 1.1, -0.5]);
  const target = new Float64Array([0.5, -0.8, 0.1, 0.9, -0.7]);
  const g = computeStateRankingGradients(preds, target, K, { beta: 0.35, tau: 0.25, anchor: 0.02 });
  const eps = 1e-6;
  for (let k = 0; k < K; k++) {
    const orig = preds[k];
    preds[k] = orig + eps; const lp = rankingLoss(preds, target, K);
    preds[k] = orig - eps; const lm = rankingLoss(preds, target, K);
    preds[k] = orig;
    const num = (lp - lm) / (2 * eps);
    assert.ok(Math.abs(g[k] - num) < 1e-5, `grad[${k}] mismatch: ${g[k]} vs ${num}`);
  }
}

function testStateSharedConvergence() {
  const nStates = 200, K = 5, nPairs = nStates * K;
  const states = new Float32Array(nStates * NN_STATE_DIM);
  const actions = new Float32Array(nPairs * NN_ACTION_DIM);
  const targets = new Float32Array(nPairs);
  const sOff = new Int32Array(nStates), sK = new Int16Array(nStates);
  for (let si = 0; si < nStates; si++) {
    const s0 = Math.sin(si * 0.31), s1 = Math.cos(si * 0.47);
    states[si * NN_STATE_DIM] = s0; states[si * NN_STATE_DIM + 1] = s1;
    sOff[si] = si * K; sK[si] = K;
    let mt = 0;
    for (let k = 0; k < K; k++) {
      const a0 = Math.sin(si * 0.7 + k * 1.3), a1 = Math.cos(si * 0.5 - k * 1.1);
      actions[(si * K + k) * NN_ACTION_DIM] = a0;
      actions[(si * K + k) * NN_ACTION_DIM + 1] = a1;
      const t = 1.2 * s0 * a0 - 0.8 * s1 * a1 + 0.4 * a0;
      targets[si * K + k] = t; mt += t;
    }
    mt /= K;
    for (let k = 0; k < K; k++) targets[si * K + k] -= mt;
  }
  const model = createInitialModel(99);
  const sH = new Float32Array(H1_DIM), h1 = new Float32Array(H1_DIM), h2 = new Float32Array(H2_DIM);
  const evalM = () => {
    let sq = 0, t1 = 0;
    for (let si = 0; si < nStates; si++) {
      precomputeStateHidden(model, states.subarray(si * NN_STATE_DIM, (si + 1) * NN_STATE_DIM), sH);
      let mq = 0, bi = 0, bt = -Infinity, pi = 0, bp = -Infinity;
      const p = new Float64Array(K);
      for (let k = 0; k < K; k++) {
        const q = scoreActionWithCache(model, sH, actions.subarray((si * K + k) * NN_ACTION_DIM, (si * K + k + 1) * NN_ACTION_DIM), h1, h2);
        p[k] = q; mq += q;
        if (targets[si * K + k] > bt) { bt = targets[si * K + k]; bi = k; }
        if (q > bp) { bp = q; pi = k; }
      }
      mq /= K; if (pi === bi) t1++;
      for (let k = 0; k < K; k++) { const d = (p[k] - mq) - targets[si * K + k]; sq += d * d; }
    }
    return { mse: sq / nPairs, top1: t1 / nStates };
  };
  const m0 = evalM();
  trainStateSharedAdam(model, { nStates, nPairs, states, actions, targets, sOff, sK }, { epochs: 25, batchStates: 32, lr: 0.008, weightDecay: 1e-4, seed: 7 });
  const m1 = evalM();
  assert.ok(m1.top1 >= 0.85, `top1 ${m1.top1} < 0.85`);
  assert.ok(m1.mse < m0.mse * 0.20, `MSE drop <=80%: ${m0.mse.toFixed(4)} -> ${m1.mse.toFixed(4)}`);
}

function testWeightsV2IntegrityAndQuality() {
  const buf = fs.readFileSync(WEIGHTS_V2_PATH);
  assert.ok(buf.length <= 51200, `v2 json > 51200B: ${buf.length}`);
  assert.ok(!buf.includes(13), 'v2 json must be pure LF');
  const obj = JSON.parse(buf.toString('utf8'));
  assert.deepStrictEqual(obj.arch, [196, 64, 32, 1]);
  assert.strictEqual(obj.meta.version, 'v2');
  assert.ok(obj.meta.valWithinStateCorr >= 0.50, `corr ${obj.meta.valWithinStateCorr} < 0.50`);
  assert.ok(obj.meta.valTop1Acc >= 0.45, `top1 ${obj.meta.valTop1Acc} < 0.45`);
}

function testDeserializeAndSpeedSmoke() {
  const obj = JSON.parse(fs.readFileSync(WEIGHTS_V2_PATH, 'utf8'));
  const m = deserializeModelFromJson(obj);
  const s = new Float32Array(NN_STATE_DIM), sH = new Float32Array(H1_DIM), h1 = new Float32Array(H1_DIM), h2 = new Float32Array(H2_DIM);
  const acts = Array.from({ length: 15 }, (_, k) => { const a = new Float32Array(NN_ACTION_DIM); a[k % 54] = 1 / 3; a[54] = 1 / 3; return a; });
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) {
    s[i % 54] = 1 / 3;
    precomputeStateHidden(m, s, sH);
    for (let k = 0; k < 15; k++) assert.ok(Number.isFinite(scoreActionWithCache(m, sH, acts[k], h1, h2)));
  }
  const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert.ok(avgMs < 1.0, `avgMs ${avgMs.toFixed(4)} >= 1.0ms`);
}

function run(test) {
  test('nn-v2 ranking loss finite-diff gradient check', testFiniteDiffRankingGradients);
  test('nn-v2 state-shared training convergence', testStateSharedConvergence);
  test('nn-v2 weights integrity and offline quality', testWeightsV2IntegrityAndQuality);
  test('nn-v2 deserialize zero-NaN and speed smoke', testDeserializeAndSpeedSmoke);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-nn-v2-core: 4/4 passed');
}

module.exports = { run };
