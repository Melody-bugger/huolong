'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const base = path.resolve(__dirname, '../../../games/huolong');
const fk = require(path.join(base, 'ai/fast-kernel'));
const deepNet = require(path.join(base, 'ai/nn-deep-net'));
const deepFeat = require(path.join(base, 'ai/nn-deep-features'));
const prior = require(path.join(base, 'ai/deep-prior-s129'));
const sim = require('../../benchmark-sim');
const POS = ['top', 'left', 'bottom', 'right'];

function makeFixture(n = 24, pair = 0, forceFollow = false) {
  const deal = sim.generateDuplexDeal(pair, 20261224);
  const st = sim.createDealState(deal);
  const m = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
  const random = sim.createSeededRng(101 + pair);
  const buf = new Int32Array(12000);
  while (st.hands.top.length > n || (forceFollow ? st.off === 0 : st.off !== 0)) {
    if (st.hands.top.length <= 4) break;
    const seat = (st.leaderIdx + st.off) & 3;
    const pos = POS[seat];
    const hand = st.hands[pos];
    const hc = fk.cardsToCounts(hand);
    const num = st.off
      ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, buf)
      : fk.generateLegalLeadMoves(hc, m, buf);
    const singles = Array.from(buf.subarray(0, num)).filter(c => fk.moveLen(c) === 1);
    sim.applyDuplexPlay(deal, st, seat, pos, fk.moveCodeToCards(singles[Math.floor(random() * singles.length)], hand));
  }
  const mySeat = (st.leaderIdx + st.off) & 3;
  const hand = st.hands[POS[mySeat]];
  const gs = sim.buildAlignedDecisionGs(deal, st, POS[mySeat], mySeat, sim.buildProductionEvalFlags());
  gs.currentLevel = deal.currentLevel;
  gs.roundPlays = st.roundPlays;
  const hc = fk.cardsToCounts(hand);
  const count = st.off
    ? fk.generateLegalFollowMoves(hc, fk.cardsToMoveCode(st.roundPlays[0].cards), m, buf)
    : fk.generateLegalLeadMoves(hc, m, buf);
  const candidates = Array.from(buf.subarray(0, Math.min(12, count))).map(c => fk.moveCodeToCards(c, hand));
  return { gs, mySeat, hand, candidates, meta: m };
}

function run(test) {
  const v1Path = path.join(base, 'ai/nn-deep-v1.bin');
  const pPath = prior.PRIOR_S129_BIN_PATH;
  const metaPath = path.join(base, 'ai/nn-prior-s129.meta.json');

  test('PyTorch vs JS 5-sample parity < 2e-3', () => {
    const model = deepNet.loadDeepModel(pPath);
    assert.ok(model, 'prior model should load');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.strictEqual(meta.paritySamples.length, 5);
    const scratch = deepNet.createDeepScratch();
    let maxDiff = 0;
    for (const s of meta.paritySamples) {
      const sProj = deepNet.precomputeDeepState(model, Float32Array.from(s.state), scratch);
      const jsQ = deepNet.scoreDeepAction(model, sProj, Float32Array.from(s.action), scratch);
      const diff = Math.abs(jsQ - s.q);
      if (diff > maxDiff) maxDiff = diff;
    }
    console.log('    parityMaxAbsDiff=' + maxDiff.toExponential(3));
    assert.ok(maxDiff < 2e-3, 'parityMaxAbsDiff=' + maxDiff);
  });

  test('multi-path loadDeepModel cache isolation (v1 vs prior-s129)', () => {
    const m1 = deepNet.loadDeepModel(v1Path);
    const m2 = deepNet.loadDeepModel(pPath);
    assert.ok(m1 && m2);
    assert.notStrictEqual(m1, m2);
    assert.strictEqual(deepNet.loadDeepModel(v1Path), m1);
    assert.strictEqual(deepNet.loadDeepModel(pPath), m2);
    const scratch = deepNet.createDeepScratch();
    const state = new Float32Array(224);
    const action = new Float32Array(96);
    state[0] = 0.5; action[0] = 0.25;
    const q1 = deepNet.scoreDeepAction(m1, deepNet.precomputeDeepState(m1, state, scratch), action, scratch);
    const q2 = deepNet.scoreDeepAction(m2, deepNet.precomputeDeepState(m2, state, scratch), action, scratch);
    assert.notStrictEqual(q1, q2);
  });

  test('HLDN integrity, SHA256 & offline quality targets', () => {
    const buf = fs.readFileSync(pPath);
    assert.strictEqual(buf.toString('ascii', 0, 4), 'HLDN');
    assert.ok(buf.length <= 1048576, 'binBytes=' + buf.length);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    assert.strictEqual(meta.modelVersion, 'prior-s129-v1');
    assert.strictEqual(sha, meta.binSha256, 'sha256 mismatch');
    console.log('    corr=' + meta.valWithinStateCorr.toFixed(4) +
      ' leadCorr=' + meta.valLeadWithinStateCorr.toFixed(4) +
      ' regret=' + meta.valRegretPts.toFixed(2) +
      ' randRegret=' + meta.randomRegretPts.toFixed(2) +
      ' R2=' + meta.valMcR2.toFixed(4));
    assert.ok(meta.valWithinStateCorr >= 0.60, 'valWithinStateCorr=' + meta.valWithinStateCorr);
    assert.ok(meta.valLeadWithinStateCorr >= 0.50, 'valLeadWithinStateCorr=' + meta.valLeadWithinStateCorr);
    assert.ok(meta.valRegretPts < meta.randomRegretPts * 0.45, 'regret=' + meta.valRegretPts + ' vs ' + meta.randomRegretPts);
  });

  test('100x 12-candidate inference mean < 2.5ms', () => {
    const f = makeFixture(24, 0, false);
    const model = deepNet.loadDeepModel(pPath);
    assert.ok(model);
    prior.scoreDeepPriorS129(f.gs, f.mySeat, f.hand, f.candidates, null, f.meta);
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      const out = prior.scoreDeepPriorS129(f.gs, f.mySeat, f.hand, f.candidates, null, f.meta);
      if (!Number.isFinite(out[0])) throw Error('non-finite');
    }
    const meanMs = (performance.now() - t0) / 100;
    console.log('    priorMeanMs=' + meanMs.toFixed(4));
    assert.ok(meanMs < 2.5, 'meanMs=' + meanMs);
  });

  test('leadScale / followScale / maxDeltaClip finite & zero-mean', () => {
    const fl = makeFixture(24, 1, false);
    const ff = makeFixture(24, 1, true);
    const dl = prior.scoreDeepPriorS129(fl.gs, fl.mySeat, fl.hand, fl.candidates, null, fl.meta, { maxDeltaClip: 5.0 });
    const df = prior.scoreDeepPriorS129(ff.gs, ff.mySeat, ff.hand, ff.candidates, null, ff.meta, { maxDeltaClip: 5.0 });
    const meanL = dl.reduce((a, b) => a + b, 0) / dl.length;
    const meanF = df.reduce((a, b) => a + b, 0) / df.length;
    assert.ok(Math.abs(meanL) < 1e-6 && Math.abs(meanF) < 1e-6);
    assert.ok(dl.every(v => Number.isFinite(v) && Math.abs(v) <= 5.01));
    assert.ok(df.every(v => Number.isFinite(v) && Math.abs(v) <= 5.01));
    assert.ok(deepFeat && prior.DEEP_PRIOR_S129_CONFIG.leadScale > prior.DEEP_PRIOR_S129_CONFIG.followScale);
  });

  test('static purity: LF, <= 8192B, no Math.random, no top-level TypedArray', () => {
    const espree = require('espree');
    const file = path.join(base, 'ai/deep-prior-s129.js');
    const buf = fs.readFileSync(file);
    assert.ok(!buf.includes(13), 'must be pure LF');
    assert.ok(buf.length <= 8192, 'size=' + buf.length);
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
  });
}

module.exports = { run };
