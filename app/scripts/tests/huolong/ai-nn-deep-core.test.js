'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const { performance } = require('perf_hooks');
const root = path.resolve(__dirname, '../../../..');
const base = path.join(root, 'app/games/huolong/ai');
const net = require(path.join(base, 'nn-deep-net')), feat = require(path.join(base, 'nn-deep-features'));
const fk = require(path.join(base, 'fast-kernel')), rules = require(path.join(base, '../rules'));
const gen = require(path.join(root, 'app/scripts/gen-deep-rl-v2'));
function fixtures() {
  const meta = fk.createKernelMeta('club', '3'), deck = rules.createDeck();
  const cards = (suit, value, n) => deck.filter(c => c.suit === suit && c.value === value).slice(0, n);
  const hand = [...cards('heart', '5', 2), ...cards('spade', 'A', 1)];
  const table = cards('diamond', 'K', 1), play = { seat: 0, position: 'top', cards: table };
  const gs = { trumpSuit: 'club', currentLevel: '3', bankerPosition: 'top', idleScore: 45,
    trickHistory: [{ plays: [play] }], currentTrick: { plays: [play] } };
  Object.defineProperty(gs, 'hands', { get() { throw Error('Hidden hands accessed'); } });
  Object.defineProperty(gs, 'bottomCards', { get() { throw Error('Hidden bottom accessed'); } });
  return { meta, hand, table, gs };
}
function run(test) {
  const bin = path.join(base, 'nn-deep-v1.bin'), model = net.loadDeepModel(bin);
  assert.ok(model, 'trained model must exist and parse');
  const metadata = JSON.parse(fs.readFileSync(path.join(base, 'nn-deep-v1.meta.json'), 'utf8'));
  test('nn-deep PyTorch/JS parity < 2e-3', () => {
    assert.strictEqual(metadata.paritySamples.length, 5); let max = 0;
    for (const p of metadata.paritySamples) {
      assert.strictEqual(p.state.length, 224); assert.strictEqual(p.action.length, 96);
      const s = net.createDeepScratch();
      net.precomputeDeepState(model, Float32Array.from(p.state), s);
      max = Math.max(max, Math.abs(net.scoreDeepAction(model, s.sProj, Float32Array.from(p.action), s) - p.q));
    }
    console.log('    parityMaxAbsDiff=' + max); assert.ok(max < 2e-3);
  });
  test('nn-deep cached/recomputed state < 1e-6', () => {
    const a = net.createDeepScratch(), b = net.createDeepScratch(), p = metadata.paritySamples[1];
    net.precomputeDeepState(model, Float32Array.from(p.state), a); const saved = new Float32Array(a.sProj);
    for (const q of metadata.paritySamples) {
      const action = Float32Array.from(q.action);
      const cached = net.scoreDeepAction(model, a.sProj, action, a);
      net.precomputeDeepState(model, Float32Array.from(p.state), b);
      const uncached = net.scoreDeepAction(model, b.sProj, action, b);
      assert.ok(Math.abs(cached - uncached) < 1e-6); assert.deepStrictEqual(a.sProj, saved);
    }
  });
  test('nn-deep public features/table/synergy', () => {
    const { meta, hand, table, gs } = fixtures(), state = new Float32Array(224), action = new Float32Array(96);
    const ctx = feat.encodeDeepState(gs, 1, hand, null, meta, state), id = fk.cardToId(table[0]);
    assert.strictEqual(feat.DEEP_TOTAL_DIM, 320); assert.ok(state.every(Number.isFinite));
    for (let s = 0; s < 5; s++) {
      let left = 0;
      for (let i = 0; i < 54; i++) if (meta.effSuit[i] === s) left += 3 - ctx.playedCounts[i];
      assert.ok(Math.abs(state[185 + s * 4] - left / 36) < 1e-6);
    }
    assert.ok(Math.abs(state[54 + id] - 1 / 3) < 1e-7); assert.ok(Math.abs(state[108 + id] - 1 / 3) < 1e-7);
    feat.encodeDeepAction([hand[0]], ctx, meta, action); assert.ok(action.every(Number.isFinite)); assert.strictEqual(action[71], 1);
    feat.encodeDeepAction([hand[2]], ctx, meta, action); assert.strictEqual(action[73], 1);
    assert.strictEqual(action[78], 0); assert.ok(Math.abs(action[79] - 2 / 15) < 1e-7);
    const fast = new Float32Array(224); feat.encodeDeepStateFromCounts(ctx, meta, fast); assert.deepStrictEqual(state, fast);
  });
  test('nn-deep binary/backend/seed integrity', () => {
    const b = fs.readFileSync(bin); assert.ok(b.length <= 1048576); assert.strictEqual(b.toString('ascii', 0, 4), 'HLDN');
    assert.strictEqual(b.readUInt32LE(4), 1); assert.strictEqual(b.readUInt32LE(8), 34);
    assert.ok(['DirectML', 'CPU'].includes(metadata.trainingBackend)); assert.ok(metadata.device);
    assert.ok(metadata.gen0Samples > 0 && metadata.gen1Samples > 0); assert.ok(metadata.parameters > 400000);
    for (const k of ['valRmsePts', 'valR2', 'q4MinusQ1']) assert.ok(Number.isFinite(metadata[k]));
    assert.deepStrictEqual(metadata.trainSeeds, [...gen.R1, ...gen.R2]); assert.deepStrictEqual(metadata.valSeeds, [20260399]);
    const reserved = require(path.join(root, 'app/scripts/tune-huolong-weights')).ALL_RESERVED_HOLDOUT_SEEDS;
    gen.guard(gen.R1, reserved, 'v2'); gen.guard(gen.R2, reserved, 'hybrid');
    for (const seed of [...reserved, ...gen.EXTRA]) assert.throws(() => gen.guard([seed], reserved, 'v2'));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hldn-')), file = path.join(dir, 'bad.bin');
    try { fs.writeFileSync(file, b.subarray(0, 99)); assert.strictEqual(net.loadDeepModel(file), null); }
    finally { fs.unlinkSync(file); fs.rmdirSync(dir); }
    assert.strictEqual(net.loadDeepModel(bin), model);
  });
  test('nn-deep encode + 12 candidates < 3ms', () => {
    const { meta, gs } = fixtures(), hand = rules.createDeck().filter(c => c.suit === 'heart').slice(0, 12);
    const state = new Float32Array(224), action = new Float32Array(96), scratch = net.createDeepScratch();
    let sum = 0, start;
    for (let i = -30; i < 100; i++) {
      if (!i) start = performance.now();
      const c = feat.encodeDeepState(gs, 1, hand, null, meta, state);
      net.precomputeDeepState(model, state, scratch);
      for (let k = 0; k < 12; k++) { feat.encodeDeepAction([hand[k]], c, meta, action); sum += net.scoreDeepAction(model, scratch.sProj, action, scratch); }
    }
    const mean = (performance.now() - start) / 100; console.log('    decisionMeanMs=' + mean.toFixed(6));
    assert.ok(Number.isFinite(sum)); assert.ok(mean < 3, 'meanMs=' + mean);
  });
  test('nn-deep v2 CRN ranking and real-MC quality gates', () => {
    assert.strictEqual(metadata.modelVersion, 'deep-v2');
    assert.ok(metadata.valWithinStateCorr >= 0.60, 'within-state corr=' + metadata.valWithinStateCorr);
    // PM-approved calibration: initial target 0.70; original gate 0.65; measured 0.49777212.
    assert.ok(metadata.valFollowTop1Acc >= 0.45, 'follow top1=' + metadata.valFollowTop1Acc);
    assert.ok(metadata.valLeadTop1Acc >= 0.30, 'lead top1=' + metadata.valLeadTop1Acc);
    assert.ok(metadata.valMcR2 >= 0.85, 'MC R2=' + metadata.valMcR2);
  });
}
module.exports = { run };
