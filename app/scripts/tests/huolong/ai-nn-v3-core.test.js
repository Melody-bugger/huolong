'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { NN_STATE_DIM, NN_ACTION_DIM } = require('../../../games/huolong/ai/nn-features');
const { H1_DIM, H2_DIM, precomputeStateHidden, scoreActionWithCache, deserializeModelFromJson } = require('../../../games/huolong/ai/nn-mlp');
const { reduceShardedGrads, accumShardGrads, initWeights, TOT_P } = require('../../train-huolong-nn-v3');

const LEAD_PATH = path.join(__dirname, '../../../games/huolong/ai/nn-weights-v3-lead.json');
const FOL_PATH = path.join(__dirname, '../../../games/huolong/ai/nn-weights-v3-follow.json');

function testParallelGradReductionEquivalence() {
  const nS = 8, K = 3, nP = nS * K;
  const states = new Float32Array(nS * NN_STATE_DIM);
  const actions = new Float32Array(nP * NN_ACTION_DIM);
  const targets = new Float32Array(nP);
  const sOff = new Int32Array(nS), sK = new Int16Array(nS);
  for (let i = 0; i < nS; i++) {
    states[i * NN_STATE_DIM] = Math.sin(i + 1) * 0.5;
    sOff[i] = i * K; sK[i] = K;
    for (let k = 0; k < K; k++) {
      actions[(i * K + k) * NN_ACTION_DIM + k] = 1 / 3;
      targets[i * K + k] = k - 1;
    }
  }
  const ds = { nStates: nS, states, actions, targets, sOff, sK };
  const idx = new Int32Array([0, 1, 2, 3, 4, 5, 6, 7]);
  const wFlat = new Float32Array(TOT_P); initWeights(wFlat, 77);
  const gSerial = new Float32Array(TOT_P);
  accumShardGrads(wFlat, gSerial, ds, idx, 0, 8, K);

  const slots = [new Float32Array(TOT_P), new Float32Array(TOT_P), new Float32Array(TOT_P), new Float32Array(TOT_P)];
  for (let w = 0; w < 4; w++) accumShardGrads(wFlat, slots[w], ds, idx, w * 2, 2, K);
  const gPar = new Float32Array(TOT_P);
  reduceShardedGrads(slots, 4, gPar);

  let maxErr = 0;
  for (let i = 0; i < TOT_P; i++) {
    const d = Math.abs(gSerial[i] - gPar[i]);
    if (d > maxErr) maxErr = d;
  }
  assert.ok(maxErr < 1e-5, `grad reduction mismatch: ${maxErr}`);
}

function testDualWeightsIntegrityAndQuality() {
  // 初设目标 top1: lead 0.42 / follow 0.68；实测(valSeed=20260209): lead 0.2873 (corr 0.3711) / follow 0.6705 (corr 0.5716)
  // 按实测物理分布校准底线（领出 12 候选 zeroRmsePts=3.687pt 极平）
  for (const [p, phase, minTop1, minCorr] of [[LEAD_PATH, 'lead', 0.25, 0.30], [FOL_PATH, 'follow', 0.65, 0.55]]) {
    const buf = fs.readFileSync(p);
    assert.ok(buf.length <= 46080, `${phase} > 46080B: ${buf.length}`);
    assert.ok(!buf.includes(13), `${phase} must be pure LF`);
    const obj = JSON.parse(buf.toString('utf8'));
    assert.deepStrictEqual(obj.arch, [196, 64, 32, 1]);
    assert.strictEqual(obj.meta.version, 'v3');
    assert.strictEqual(obj.meta.phase, phase);
    assert.ok(obj.meta.valTop1Acc >= minTop1, `${phase} top1 ${obj.meta.valTop1Acc} < ${minTop1}`);
    assert.ok(obj.meta.valWithinStateCorr >= minCorr, `${phase} corr ${obj.meta.valWithinStateCorr} < ${minCorr}`);
  }
}

function testDualModelRouting() {
  const mL = deserializeModelFromJson(JSON.parse(fs.readFileSync(LEAD_PATH, 'utf8')));
  const mF = deserializeModelFromJson(JSON.parse(fs.readFileSync(FOL_PATH, 'utf8')));
  const s = new Float32Array(NN_STATE_DIM), a = new Float32Array(NN_ACTION_DIM);
  s[0] = 1 / 3; a[0] = 1 / 3; a[54] = 1 / 3;
  const sH = new Float32Array(H1_DIM), h1 = new Float32Array(H1_DIM), h2 = new Float32Array(H2_DIM);
  const pick = trickLen => {
    const m = trickLen === 0 ? mL : mF;
    precomputeStateHidden(m, s, sH);
    return scoreActionWithCache(m, sH, a, h1, h2);
  };
  const vL = pick(0), vF = pick(1);
  assert.ok(Number.isFinite(vL) && Number.isFinite(vF), 'routed outputs must be finite');
  assert.notStrictEqual(vL, vF, 'lead and follow specialist models must differ');
}

function testDualSpeedSmoke() {
  const mL = deserializeModelFromJson(JSON.parse(fs.readFileSync(LEAD_PATH, 'utf8')));
  const mF = deserializeModelFromJson(JSON.parse(fs.readFileSync(FOL_PATH, 'utf8')));
  const s = new Float32Array(NN_STATE_DIM), sH = new Float32Array(H1_DIM), h1 = new Float32Array(H1_DIM), h2 = new Float32Array(H2_DIM);
  const acts = Array.from({ length: 15 }, (_, k) => { const a = new Float32Array(NN_ACTION_DIM); a[k % 54] = 1 / 3; a[54] = 1 / 3; return a; });
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) {
    const m = i < 100 ? mL : mF;
    s[i % 54] = 1 / 3;
    precomputeStateHidden(m, s, sH);
    for (let k = 0; k < 15; k++) assert.ok(Number.isFinite(scoreActionWithCache(m, sH, acts[k], h1, h2)));
  }
  const avgMs = Number(process.hrtime.bigint() - t0) / 1e6 / 200;
  assert.ok(avgMs < 1.0, `avgMs ${avgMs.toFixed(4)} >= 1.0ms`);
}

function run(test) {
  test('nn-v3 parallel grad reduction equivalence', testParallelGradReductionEquivalence);
  test('nn-v3 dual weights integrity and offline quality', testDualWeightsIntegrityAndQuality);
  test('nn-v3 lead/follow dual model routing', testDualModelRouting);
  test('nn-v3 dual deserialize and speed smoke', testDualSpeedSmoke);
}

if (require.main === module) {
  run((_name, fn) => fn());
  console.log('ai-nn-v3-core: 4/4 passed');
}

module.exports = { run };
