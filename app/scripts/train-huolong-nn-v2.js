// Stage 122 Wave 1A: 24x12 deep CRN teacher ranking distillation + state-shared ListNet Adam trainer
'use strict';
const fs = require('fs'), path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const TRAIN_SEEDS = [20260201, 20260202, 20260203, 20260204, 20260205, 20260206, 20260207, 20260208];
const VAL_SEEDS = [20260209], DEV_SEEDS = [20261224, 20261225];
let FORBIDDEN = DEV_SEEDS.slice();
if (isMainThread) {
const { ALL_RESERVED_HOLDOUT_SEEDS } = require('./tune-huolong-weights');
FORBIDDEN = [...new Set([...ALL_RESERVED_HOLDOUT_SEEDS, ...DEV_SEEDS])];
const blk = new Set(FORBIDDEN);
for (const s of [...TRAIN_SEEDS, ...VAL_SEEDS]) if (!Number.isInteger(s) || blk.has(s)) { console.error(`FATAL: seed ${s}`); process.exit(1); }
}
const sim = require('./benchmark-sim'), fk = require('../games/huolong/ai/fast-kernel');
const bot = require('../games/huolong/bot'), fastRollout = require('../games/huolong/ai/fast-rollout');
const { buildPublicMemory, analyzeScoreSituation } = require('../games/huolong/ai/follow-strategy');
const { generateCandidates, evaluateCandidateAnalytically } = require('../games/huolong/ai/lead-strategy');
const { NN_STATE_DIM: SD, NN_ACTION_DIM: AD, encodeStateFeatures: encS, encodeActionFeatures: encA } = require('../games/huolong/ai/nn-features');
const { INPUT_DIM: ID, H1_DIM: H1, H2_DIM: H2, precomputeStateHidden: preH, scoreActionWithCache: scA, quantizeModelToJson, deserializeModelFromJson } = require('../games/huolong/ai/nn-mlp');
const OUT_FILE = path.join(__dirname, '../games/huolong/ai/nn-weights-v2.json');
const PAIRS = 35, MAX_K = 10, POS = ['top', 'left', 'bottom', 'right'];
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
function m32(s) { let a = s >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const randn = r => Math.sqrt(-2 * Math.log(Math.max(1e-7, r()))) * Math.cos(2 * Math.PI * r());
function assertWorkerSeedAllowed(d) {
if (!d || !Number.isInteger(d.seed)) throw new Error('Bad seed');
if (!Array.isArray(d.forbiddenSeeds) || d.forbiddenSeeds.length < 30) throw new Error('Missing forbiddenSeeds');
if (new Set([...DEV_SEEDS, ...d.forbiddenSeeds]).has(d.seed)) throw new Error(`Forbidden seed ${d.seed}`);
}
function createInitialModel(seed) {
const r = m32(seed || 20260200);
const init = (l, fi) => { const a = new Float32Array(l), sd = Math.sqrt(2 / fi); for (let i = 0; i < l; i++) a[i] = randn(r) * sd; return a; };
return { W1: init(H1 * ID, ID), b1: new Float32Array(H1), W2: init(H2 * H1, H1), b2: new Float32Array(H2), W3: init(H2, H2), b3: new Float32Array(1) };
}
function computeStateRankingGradients(preds, target, K, o) {
const beta = o && o.beta != null ? o.beta : 0.35, tau = o && o.tau != null ? o.tau : 0.25, anc = o && o.anchor != null ? o.anchor : 0.02;
const out = o && o.out ? o.out : new Float64Array(K); if (K <= 0) return out;
let mq = 0, mt = -Infinity, mx = -Infinity;
for (let k = 0; k < K; k++) { mq += preds[k]; if (target[k] > mt) mt = target[k]; if (preds[k] > mx) mx = preds[k]; }
mq /= K; let sp = 0, sq = 0; const invT = 1 / tau, p = new Float64Array(K), ph = new Float64Array(K);
for (let k = 0; k < K; k++) { p[k] = Math.exp((target[k] - mt) * invT); ph[k] = Math.exp((preds[k] - mx) * invT); sp += p[k]; sq += ph[k]; }
const iK2 = 2 / K;
for (let k = 0; k < K; k++) out[k] = iK2 * (preds[k] - mq - target[k]) + beta * (ph[k] / sq - p[k] / sp) * invT + anc * preds[k];
return out;
}
function trainStateSharedAdam(model, ds, o) {
o = o || {}; const epochs = o.epochs || 32, bs = o.batchStates || 64, wd = o.weightDecay != null ? o.weightDecay : 1e-4;
let lr = o.lr || 0.003; const rng = m32(o.seed || 20260288), { nStates: nS, states, actions, targets, sOff, sK } = ds;
const keys = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'], g = {}, m = {}, v = {};
for (const k of keys) { const l = model[k].length; g[k] = new Float32Array(l); m[k] = new Float32Array(l); v[k] = new Float32Array(l); }
const ord = new Int32Array(nS); for (let i = 0; i < nS; i++) ord[i] = i;
const sH = new Float32Array(H1), dSH = new Float32Array(H1), h1P = new Float32Array(MAX_K * H1), h1 = new Float32Array(MAX_K * H1);
const h2P = new Float32Array(MAX_K * H2), h2 = new Float32Array(MAX_K * H2), pr = new Float64Array(MAX_K), dQ = new Float64Array(MAX_K);
const dH1 = new Float32Array(H1), dH2 = new Float32Array(H2);
const { W1, b1, W2, b2, W3, b3 } = model, { W1: gW1, b1: gb1, W2: gW2, b2: gb2, W3: gW3, b3: gb3 } = g;
let stT = 0;
for (let ep = 1; ep <= epochs; ep++) {
if (ep === 20 || ep === 26) lr *= 0.5;
for (let i = nS - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0, t = ord[i]; ord[i] = ord[j]; ord[j] = t; }
for (let st = 0; st < nS; st += bs) {
const end = Math.min(nS, st + bs), bLen = end - st;
for (let bi = st; bi < end; bi++) {
const si = ord[bi], K = sK[si], off = sOff[si], sB = si * SD;
for (let j = 0; j < H1; j++) { let s = b1[j], rw = j * ID; for (let i = 0; i < SD; i++) s += W1[rw + i] * states[sB + i]; sH[j] = s; dSH[j] = 0; }
for (let k = 0; k < K; k++) {
const aB = (off + k) * AD, h1B = k * H1, h2B = k * H2;
for (let j = 0; j < H1; j++) { let s = sH[j], ab = j * ID + SD; for (let i = 0; i < AD; i++) s += W1[ab + i] * actions[aB + i]; h1P[h1B + j] = s; h1[h1B + j] = s > 0 ? s : 0.05 * s; }
for (let r = 0; r < H2; r++) { let s = b2[r], rw = r * H1; for (let j = 0; j < H1; j++) s += W2[rw + j] * h1[h1B + j]; h2P[h2B + r] = s; h2[h2B + r] = s > 0 ? s : 0.05 * s; }
let q = b3[0]; for (let r = 0; r < H2; r++) q += W3[r] * h2[h2B + r]; pr[k] = q;
}
computeStateRankingGradients(pr, targets.subarray(off, off + K), K, { out: dQ, beta: 0.25, tau: 0.3, anchor: 0.02 });
for (let k = 0; k < K; k++) {
const dq = dQ[k], aB = (off + k) * AD, h1B = k * H1, h2B = k * H2; gb3[0] += dq;
for (let r = 0; r < H2; r++) { gW3[r] += dq * h2[h2B + r]; dH2[r] = dq * W3[r] * (h2P[h2B + r] > 0 ? 1 : 0.05); }
dH1.fill(0);
for (let r = 0; r < H2; r++) { const dr = dH2[r], rw = r * H1; gb2[r] += dr; for (let j = 0; j < H1; j++) { gW2[rw + j] += dr * h1[h1B + j]; dH1[j] += dr * W2[rw + j]; } }
for (let j = 0; j < H1; j++) { const dj = dH1[j] * (h1P[h1B + j] > 0 ? 1 : 0.05), ab = j * ID + SD; dSH[j] += dj; for (let i = 0; i < AD; i++) gW1[ab + i] += dj * actions[aB + i]; }
}
for (let j = 0; j < H1; j++) { const dj = dSH[j], rw = j * ID; gb1[j] += dj; for (let i = 0; i < SD; i++) gW1[rw + i] += dj * states[sB + i]; }
}
stT++; const bc1 = 1 - Math.pow(0.9, stT), bc2 = 1 - Math.pow(0.999, stT), invB = 1 / bLen;
for (const nm of keys) {
const w = model[nm], gr = g[nm], mk = m[nm], vk = v[nm], isW = nm[0] === 'W';
for (let i = 0; i < w.length; i++) {
let gi = gr[i] * invB; if (gi > 5) gi = 5; else if (gi < -5) gi = -5; if (isW) gi += wd * w[i];
const mi = 0.9 * mk[i] + 0.1 * gi, vi = 0.999 * vk[i] + 0.001 * gi * gi; mk[i] = mi; vk[i] = vi;
w[i] -= lr * (mi / bc1) / (Math.sqrt(vi / bc2) + 1e-8); gr[i] = 0;
}
}
}
if (o.onEpoch) o.onEpoch(ep);
}
}
function collect(seed, pairs) {
const flags = { ...sim.buildProductionEvalFlags(), fastRolloutEngine: true, fastEndgameSolver: true, nnAdvisor: false };
const sBuf = new Float32Array(SD), aBuf = new Float32Array(AD), sRows = [], aRows = [], tRows = [], sK = [], sL = [];
for (let p = 0; p < pairs; p++) {
const deal = sim.generateDuplexDeal(p, seed);
for (let leg = 0; leg < 2; leg++) {
const hands = [0, 1, 2, 3].map(s => (deal.hands[POS[(s + leg) % 4]] || []).map(c => ({ ...c })));
const botC = (deal.bottomCards || []).map(c => ({ ...c })), meta = fk.createKernelMeta(deal.trumpSuit, deal.currentLevel);
const hist = []; let ld = 0, dp = 0, ti = 0;
while (hands[0].length > 0) {
const rp = []; ti++;
for (let off = 0; off < 4; off++) {
const seat = (ld + off) & 3, pos = POS[seat], hand = hands[seat];
const gs = { trumpSuit: deal.trumpSuit, currentLevel: deal.currentLevel, bankerPosition: 'top', playedHistory: hist, roundPlays: rp, idleScore: dp,
bottomCards: seat === 0 ? botC : null, visibleBottomCards: seat === 0 ? botC : null,
handCounts: { top: hands[0].length, left: hands[1].length, bottom: hands[2].length, right: hands[3].length } };
const pl = { position: pos, seat, hand };
if (((ti + off) & 1) === 0 && hand.length >= 4) {
const mem = buildPublicMemory(pl, gs), sit = analyzeScoreSituation(pl, gs, mem), rem = [];
for (let r = off + 1; r < 4; r++) rem.push(POS[(ld + r) & 3]);
const cands = generateCandidates(pl, gs, mem, 'v5');
if (Array.isArray(cands) && cands.length >= 2) {
const ev = cands.map(c => evaluateCandidateAnalytically(c, pl, gs, mem, sit, rem, 'v5')).sort((a, b) => b.utility - a.utility).slice(0, MAX_K);
const deep = fastRollout.runFastKernelRollout(ev, pl, gs, mem, { worlds: 24, maxRolloutTricks: 12 });
if (deep && deep.worldsUsed > 0) {
const K = ev.length, dq = new Float64Array(K), an = new Float64Array(K); let md = 0, ma = 0, ok = true;
for (let k = 0; k < K; k++) { const st = deep.scores.get(ev[k]); if (!st || st.count <= 0) { ok = false; break; } dq[k] = st.totalValue / st.count; an[k] = ev[k].utility; md += dq[k]; ma += an[k]; }
if (ok) {
md /= K; ma /= K; const tg = new Float32Array(K); let mt = 0;
for (let k = 0; k < K; k++) { tg[k] = clamp((0.75 * (dq[k] - md) + 0.25 * clamp((an[k] - ma) * 0.08, -12, 12)) / 20, -2.5, 2.5); mt += tg[k]; }
mt /= K; const ctx = encS(gs, seat, hand, mem, meta, sBuf);
sRows.push(new Float32Array(sBuf)); sK.push(K); sL.push(rp.length ? 0 : 1);
for (let k = 0; k < K; k++) { encA(ev[k].cand.cards, ctx, meta, aBuf); aRows.push(new Float32Array(aBuf)); tRows.push(tg[k] - mt); }
}
}
}
}
const res = bot.getHintCards(pl, gs, { isVip: true, algoVersion: 'v5', aiFlags: flags, worldCount: 6, maxThinkMs: 80 });
const pids = new Set((res && res.cardIds) || []); let played = hand.filter(c => pids.has(c.id));
if (!played.length) played = hand.slice(0, rp.length ? rp[0].cards.length : 1);
const rids = new Set(played.map(c => c.id)); hands[seat] = hand.filter(c => !rids.has(c.id)); rp.push({ position: pos, seat, cards: played });
}
const wr = fk.resolveTrickWinner(fk.cardsToMoveCode(rp[0].cards), fk.cardsToMoveCode(rp[1].cards), fk.cardsToMoveCode(rp[2].cards), fk.cardsToMoveCode(rp[3].cards), ld, meta);
if (((wr & 3) & 1) === 1) dp += wr >>> 2; hist.push({ leader: ld, plays: rp, cards: rp.flatMap(x => x.cards) }); ld = wr & 3;
}
}
}
const nS = sRows.length, nP = aRows.length, states = new Float32Array(nS * SD), actions = new Float32Array(nP * AD), targets = new Float32Array(nP);
const sOff = new Int32Array(nS), kA = new Int16Array(nS), lA = new Uint8Array(nS); let o = 0;
for (let i = 0; i < nS; i++) { states.set(sRows[i], i * SD); sOff[i] = o; kA[i] = sK[i]; lA[i] = sL[i]; o += sK[i]; }
for (let i = 0; i < nP; i++) { actions.set(aRows[i], i * AD); targets[i] = tRows[i]; }
return { nStates: nS, nPairs: nP, states, actions, targets, sOff, sK: kA, sIsLead: lA };
}
function evalDs(model, ds) {
const sH = new Float32Array(H1), h1 = new Float32Array(H1), h2 = new Float32Array(H2);
let t1 = 0, t2 = 0, lN = 0, l1 = 0, fN = 0, f1 = 0, cS = 0, cN = 0, sq = 0, zSq = 0, tot = 0;
for (let si = 0; si < ds.nStates; si++) {
const K = ds.sK[si], off = ds.sOff[si]; preH(model, ds.states.subarray(si * SD, (si + 1) * SD), sH);
const pr = new Float64Array(K), tg = ds.targets.subarray(off, off + K);
let mp = 0, bi = 0, bt = -Infinity, bp = -Infinity, bp2 = -Infinity, p1i = 0, p2i = 0;
for (let k = 0; k < K; k++) {
const q = scA(model, sH, ds.actions.subarray((off + k) * AD, (off + k + 1) * AD), h1, h2); pr[k] = q; mp += q;
if (tg[k] > bt) { bt = tg[k]; bi = k; }
if (q > bp) { bp2 = bp; p2i = p1i; bp = q; p1i = k; } else if (q > bp2) { bp2 = q; p2i = k; }
}
mp /= K; if (p1i === bi) { t1++; if (ds.sIsLead[si]) l1++; else f1++; }
if (p1i === bi || p2i === bi) t2++; if (ds.sIsLead[si]) lN++; else fN++;
let num = 0, sp = 0, st = 0;
for (let k = 0; k < K; k++) { const dp = pr[k] - mp, dt = tg[k]; sq += (dp - dt) * (dp - dt); zSq += dt * dt; tot++; num += dp * dt; sp += dp * dp; st += dt * dt; }
if (sp > 1e-12 && st > 1e-12) { cS += num / Math.sqrt(sp * st); cN++; }
}
return { top1: t1 / ds.nStates, top2: t2 / ds.nStates, leadTop1: lN ? l1 / lN : 0, followTop1: fN ? f1 / fN : 0, corr: cN ? cS / cN : 0, rmsePts: Math.sqrt(sq / tot) * 20, zeroRmsePts: Math.sqrt(zSq / tot) * 20 };
}
if (!isMainThread) {
assertWorkerSeedAllowed(workerData); const r = collect(workerData.seed, workerData.pairs);
parentPort.postMessage({ nStates: r.nStates, nPairs: r.nPairs, sBuf: r.states.buffer, aBuf: r.actions.buffer, tBuf: r.targets.buffer, oBuf: r.sOff.buffer, kBuf: r.sK.buffer, lBuf: r.sIsLead.buffer },
[r.states.buffer, r.actions.buffer, r.targets.buffer, r.sOff.buffer, r.sK.buffer, r.sIsLead.buffer]);
} else if (require.main === module) {
(async () => {
const t0 = Date.now();
const runS = s => new Promise((res, rej) => {
const w = new Worker(__filename, { workerData: { seed: s, pairs: PAIRS, forbiddenSeeds: FORBIDDEN } });
w.once('message', m => res({ nStates: m.nStates, nPairs: m.nPairs, states: new Float32Array(m.sBuf), actions: new Float32Array(m.aBuf), targets: new Float32Array(m.tBuf), sOff: new Int32Array(m.oBuf), sK: new Int16Array(m.kBuf), sIsLead: new Uint8Array(m.lBuf) }));
w.once('error', rej);
});
const parts = await Promise.all(TRAIN_SEEDS.map(runS)), valDs = await runS(VAL_SEEDS[0]);
let nS = 0, nP = 0; for (const p of parts) { nS += p.nStates; nP += p.nPairs; }
const tr = { nStates: nS, nPairs: nP, states: new Float32Array(nS * SD), actions: new Float32Array(nP * AD), targets: new Float32Array(nP), sOff: new Int32Array(nS), sK: new Int16Array(nS), sIsLead: new Uint8Array(nS) };
let so = 0, po = 0;
for (const p of parts) { tr.states.set(p.states, so * SD); tr.actions.set(p.actions, po * AD); tr.targets.set(p.targets, po); for (let i = 0; i < p.nStates; i++) { tr.sOff[so + i] = po + p.sOff[i]; tr.sK[so + i] = p.sK[i]; tr.sIsLead[so + i] = p.sIsLead[i]; } so += p.nStates; po += p.nPairs; }
console.log(`Collected trainStates=${nS} trainPairs=${nP} valStates=${valDs.nStates} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const model = createInitialModel(20260200); let best = null, bSc = -1, bEv = null;
trainStateSharedAdam(model, tr, { epochs: 32, batchStates: 64, lr: 0.003, weightDecay: 1e-4, onEpoch: ep => {
const ev = evalDs(model, valDs); console.log(`ep=${ep} top1=${ev.top1.toFixed(4)} lead=${ev.leadTop1.toFixed(4)} fol=${ev.followTop1.toFixed(4)} corr=${ev.corr.toFixed(4)} rmse=${ev.rmsePts.toFixed(2)}`);
if (ev.corr > bSc) { bSc = ev.corr; bEv = ev; best = { W1: new Float32Array(model.W1), b1: new Float32Array(model.b1), W2: new Float32Array(model.W2), b2: new Float32Array(model.b2), W3: new Float32Array(model.W3), b3: new Float32Array(model.b3) }; }
} });
const obj = quantizeModelToJson(best, { version: 'v2', targetScale: 20, trainSeeds: TRAIN_SEEDS, valSeeds: VAL_SEEDS, trainStates: nS, trainPairs: nP, valStates: valDs.nStates,
valTop1Acc: +bEv.top1.toFixed(4), valLeadTop1Acc: +bEv.leadTop1.toFixed(4), valFollowTop1Acc: +bEv.followTop1.toFixed(4), valTop2Acc: +bEv.top2.toFixed(4),
valWithinStateCorr: +bEv.corr.toFixed(4), valAdvRmsePts: +bEv.rmsePts.toFixed(4), valZeroAdvRmsePts: +bEv.zeroRmsePts.toFixed(4) });
const qM = deserializeModelFromJson(obj), sH = new Float32Array(H1), qH = new Float32Array(H1), h1 = new Float32Array(H1), h2 = new Float32Array(H2); let mxE = 0;
for (let si = 0; si < valDs.nStates; si++) {
const K = valDs.sK[si], off = valDs.sOff[si], sv = valDs.states.subarray(si * SD, (si + 1) * SD);
preH(best, sv, sH); preH(qM, sv, qH);
for (let k = 0; k < K; k++) { const av = valDs.actions.subarray((off + k) * AD, (off + k + 1) * AD); const d = Math.abs(scA(best, sH, av, h1, h2) - scA(qM, qH, av, h1, h2)); if (d > mxE) mxE = d; }
}
obj.meta.quantMaxErr = +mxE.toFixed(6); const out = JSON.stringify(obj) + '\n';
console.log(JSON.stringify({ ...obj.meta, jsonBytes: Buffer.byteLength(out) }, null, 2));
if (!(bEv.top1 >= 0.48 && bEv.corr >= 0.50 && bEv.rmsePts < bEv.zeroRmsePts && mxE < 0.005)) { console.error('FATAL: gate'); process.exit(1); }
fs.writeFileSync(OUT_FILE, out, 'utf8'); console.log('Saved v2 weights:', OUT_FILE);
})();
}
module.exports = { createInitialModel, computeStateRankingGradients, trainStateSharedAdam, assertWorkerSeedAllowed };
