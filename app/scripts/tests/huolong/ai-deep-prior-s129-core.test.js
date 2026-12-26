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
function makeFixture(n = 24, pair = 0, forceFollow = false, cap = 12) {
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
const candidates = Array.from(buf.subarray(0, Math.min(cap, count))).map(c => fk.moveCodeToCards(c, hand));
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
test('model cache isolation', () => {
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
assert.strictEqual(meta.modelVersion, 'prior-s129-v2');
assert.deepStrictEqual(meta.trainSeeds.slice().sort(), [...Array.from({ length: 28 }, (_, i) => 20260901 + i), ...Array.from({ length: 28 }, (_, i) => 20261001 + i)]);
assert.strictEqual(sha, meta.binSha256, 'sha256 mismatch');
assert.ok(meta.valWithinStateCorr >= 0.610);
assert.ok(meta.valRegretPts <= 1.50);
assert.ok(meta.valLeadWithinStateCorr >= 0.625);
assert.ok(meta.valFollowWithinStateCorr >= 0.595);
assert.ok(meta.valRegretPts < meta.randomRegretPts * 0.45);
});
test('100x inference < 2.5ms', () => {
const f = makeFixture(24, 0, false);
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
test('lead/follow finite, clipped, centered', () => {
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
test('static purity and size', () => {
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
test('raw scores and Top-2/Elite-5 protection', () => {
const f = makeFixture(39, 0, false, 30), n = f.candidates.length;
assert.ok(n > 12);
const q = prior.evaluateDeepPriorS129(f.gs, f.mySeat, f.hand, f.candidates, null, f.meta);
assert.deepStrictEqual(q.deltas, prior.scoreDeepPriorS129(f.gs, f.mySeat, f.hand, f.candidates, null, f.meta));
assert.ok(Math.abs(q.rawPriorScores.reduce((a, b) => a + b, 0)) < 1e-6);
const search = require(path.join(base, 'ai/deep-search-v2'));
const c = { ...f, baseScores: Float64Array.from({ length: n }, (_, i) => -1000 * i), maxThinkMs: 99999,
config: { earlyExitGapPts: 1e9, overtimeGapPts: 0 } };
const off = search.evaluateDeepSearchV2(c);
assert.deepStrictEqual(search.evaluateDeepSearchV2({ ...c, priorScores: null }), off);
const ps = new Float64Array(n); ps[n - 1] = 2; ps[n - 2] = 1;
const on = search.evaluateDeepSearchV2({ ...c, priorScores: ps });
const top = Array.from(on.scores, (v, i) => i).sort((a, b) => on.scores[b] - on.scores[a]);
assert.strictEqual(on.stats.priorProtectedInElite, true);
assert.strictEqual(on.stats.eliteCount, 5);
assert.ok(top.slice(0, 5).includes(n - 1));
assert.strictEqual(off.stats.priorProtectedInElite, false);
const screened = search.evaluateDeepSearchV2({ ...c, priorScores: ps, maxThinkMs: 5 });
assert.ok(screened.scores[n - 2] > screened.scores[12]);
assert.throws(() => search.evaluateDeepSearchV2({ ...c, priorScores: [NaN] }));
});
}
module.exports = { run };
