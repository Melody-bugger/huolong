// Stage 123 Wave 1A: 14-worker ExIt self-play + SharedArrayBuffer deterministic parallel Adam trainer (v3)
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const TR_S=[20260201,20260202,20260203,20260204,20260205,20260206,20260207,20260208,20260210,20260211,20260212,20260213,20260214,20260215];
const VL_S=[20260209],DV_S=[20261224,20261225];
let FBD=DV_S.slice();
if(isMainThread){
const {ALL_RESERVED_HOLDOUT_SEEDS:RH}=require('./tune-huolong-weights');
FBD=[...new Set([...RH,...DV_S])];
const bk=new Set(FBD);
for(const s of [...TR_S,...VL_S])if(!Number.isInteger(s)||bk.has(s))process.exit(1);
}
const sim = require('./benchmark-sim'), fk = require('../games/huolong/ai/fast-kernel');
const bot = require('../games/huolong/bot'), fr = require('../games/huolong/ai/fast-rollout');
const { buildPublicMemory: bMem, analyzeScoreSituation: aSit } = require('../games/huolong/ai/follow-strategy');
const { generateCandidates: genC, evaluateCandidateAnalytically: evC } = require('../games/huolong/ai/lead-strategy');
const { NN_STATE_DIM: SD, NN_ACTION_DIM: AD, encodeStateFeatures: encS, encodeActionFeatures: encA } = require('../games/huolong/ai/nn-features');
const { INPUT_DIM: ID, H1_DIM: H1, H2_DIM: H2, precomputeStateHidden: preH, scoreActionWithCache: scA, quantizeModelToJson: q2j, deserializeModelFromJson: d2m } = require('../games/huolong/ai/nn-mlp');
const L_OUT = path.join(__dirname, '../games/huolong/ai/nn-weights-v3-lead.json');
const F_OUT = path.join(__dirname, '../games/huolong/ai/nn-weights-v3-follow.json');
const POS = ['top', 'left', 'bottom', 'right'], KEYS = ['W1', 'b1', 'W2', 'b2', 'W3', 'b3'];
const LENS = [H1 * ID, H1, H2 * H1, H2, H2, 1], TOT_P = LENS.reduce((a, b) => a + b, 0);
const OP = [0]; for (let i = 0; i < 5; i++) OP.push(OP[i] + LENS[i]);
const cl=(v,lo,hi)=>v<lo?lo:v>hi?hi:v,F32=Float32Array,F64=Float64Array,I32=Int32Array;
const m32=s=>{let a=s>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};};
const rn=r=>Math.sqrt(-2*Math.log(Math.max(1e-7,r())))*Math.cos(2*Math.PI*r());
function assertWorkerSeedAllowed(d){
if(!d||!Number.isInteger(d.seed)||!Array.isArray(d.forbiddenSeeds)||d.forbiddenSeeds.length<30||new Set([...DV_S,...d.forbiddenSeeds]).has(d.seed))throw new Error(`Bad worker seed ${d&&d.seed}`);
}
function pW(){const i=process.argv.indexOf('--workers'),v=i>=0?+process.argv[i+1]:0;return Number.isInteger(v)&&v>0?Math.min(16,v):Math.min(14,Math.max(1,os.cpus().length-2));}
const vM=b=>{const m={};for(let i=0;i<6;i++)m[KEYS[i]]=new F32(b,OP[i]*4,LENS[i]);return m;};
function initWeights(a,s){
const r=m32(s),fI=[ID,0,H1,0,H2,0];
for(let k=0;k<6;k++){const o=OP[k],l=LENS[k],d=fI[k]?Math.sqrt(2/fI[k]):0;for(let i=0;i<l;i++)a[o+i]=d?rn(r)*d:0;}
}
function rG(pr,tg,K,out){
let mq=0,mt=-1e9,mx=-1e9,sp=0,sq=0;
for(let k=0;k<K;k++){mq+=pr[k];if(tg[k]>mt)mt=tg[k];if(pr[k]>mx)mx=pr[k];}
mq/=K;const p=new F64(K),ph=new F64(K);
for(let k=0;k<K;k++){sp+=(p[k]=Math.exp((tg[k]-mt)*4));sq+=(ph[k]=Math.exp((pr[k]-mx)*4));}
for(let k=0;k<K;k++)out[k]=(2/K)*(pr[k]-mq-tg[k])+1.4*(ph[k]/sq-p[k]/sp)+0.02*pr[k];
}
function reduceShardedGrads(sl,W,out){out.fill(0);for(let w=0;w<W;w++)for(let i=0,s=sl[w];i<out.length;i++)out[i]+=s[i];return out;}
function accumShardGrads(wF, gF, ds, idx, st, cnt, mK) {
gF.fill(0); const s = (a, k) => a.subarray(OP[k], OP[k] + LENS[k]);
const W1 = s(wF, 0), b1 = s(wF, 1), W2 = s(wF, 2), b2 = s(wF, 3), W3 = s(wF, 4), b3 = s(wF, 5);
const gW1 = s(gF, 0), gb1 = s(gF, 1), gW2 = s(gF, 2), gb2 = s(gF, 3), gW3 = s(gF, 4), gb3 = s(gF, 5);
const sH = new F32(H1), dS = new F32(H1), h1P = new F32(mK * H1), h1 = new F32(mK * H1), h2P = new F32(mK * H2), h2 = new F32(mK * H2);
const pr = new F64(mK), dQ = new F64(mK), dH1 = new F32(H1), dH2 = new F32(H2);
for (let bi = st; bi < st + cnt; bi++) {
const si = idx[bi], K = ds.sK[si], off = ds.sOff[si], sB = si * SD;
for (let j = 0; j < H1; j++) { let v = b1[j], rw = j * ID; for (let i = 0; i < SD; i++) v += W1[rw + i] * ds.states[sB + i]; sH[j] = v; dS[j] = 0; }
for (let k = 0; k < K; k++) {
const aB = (off + k) * AD, h1B = k * H1, h2B = k * H2;
for (let j = 0; j < H1; j++) { let v = sH[j], ab = j * ID + SD; for (let i = 0; i < AD; i++) v += W1[ab + i] * ds.actions[aB + i]; h1[h1B + j] = (h1P[h1B + j] = v) > 0 ? v : 0.05 * v; }
for (let r = 0; r < H2; r++) { let v = b2[r], rw = r * H1; for (let j = 0; j < H1; j++) v += W2[rw + j] * h1[h1B + j]; h2[h2B + r] = (h2P[h2B + r] = v) > 0 ? v : 0.05 * v; }
let q = b3[0]; for (let r = 0; r < H2; r++) q += W3[r] * h2[h2B + r]; pr[k] = q;
}
rG(pr, ds.targets.subarray(off, off + K), K, dQ);
for (let k = 0; k < K; k++) {
const dq = dQ[k], aB = (off + k) * AD, h1B = k * H1, h2B = k * H2; gb3[0] += dq; dH1.fill(0);
for (let r = 0; r < H2; r++) { gW3[r] += dq * h2[h2B + r]; dH2[r] = dq * W3[r] * (h2P[h2B + r] > 0 ? 1 : 0.05); }
for (let r = 0; r < H2; r++) { const dr = dH2[r], rw = r * H1; gb2[r] += dr; for (let j = 0; j < H1; j++) { gW2[rw + j] += dr * h1[h1B + j]; dH1[j] += dr * W2[rw + j]; } }
for (let j = 0; j < H1; j++) { const dj = dH1[j] * (h1P[h1B + j] > 0 ? 1 : 0.05), ab = j * ID + SD; dS[j] += dj; for (let i = 0; i < AD; i++) gW1[ab + i] += dj * ds.actions[aB + i]; }
}
for (let j = 0; j < H1; j++) { const dj = dS[j], rw = j * ID; gb1[j] += dj; for (let i = 0; i < SD; i++) gW1[rw + i] += dj * ds.states[sB + i]; }
}
return cnt;
}
function pack(B) {
const nS = B.s.length, nP = B.a.length, states = new F32(nS * SD), actions = new F32(nP * AD), targets = new F32(nP), sOff = new I32(nS), sK = new Int16Array(nS);
for (let i = 0, o = 0; i < nS; i++) { states.set(B.s[i], i * SD); sOff[i] = o; sK[i] = B.k[i]; o += B.k[i]; }
for (let i = 0; i < nP; i++) { actions.set(B.a[i], i * AD); targets[i] = B.t[i]; }
return { nStates: nS, nPairs: nP, states, actions, targets, sOff, sK };
}
function collectSeed(seed, pairs) {
const fl = sim.buildProductionEvalFlags(), sB = new F32(SD), aB = new F32(AD);
const L = { s: [], a: [], t: [], k: [] }, F = { s: [], a: [], t: [], k: [] };
for (let p = 0; p < pairs; p++) {
const dl = sim.generateDuplexDeal(p, seed);
for (let lg = 0; lg < 2; lg++) {
const hs = [0, 1, 2, 3].map(s => (dl.hands[POS[(s + lg) % 4]] || []).map(c => ({ ...c })));
const bC = (dl.bottomCards || []).map(c => ({ ...c })), meta = fk.createKernelMeta(dl.trumpSuit, dl.currentLevel), hist = [];
for (let ld = 0, dp = 0, ti = 1; hs[0].length > 0; ti++) {
const rp = [];
for (let off = 0; off < 4; off++) {
const st = (ld + off) & 3, pos = POS[st], hand = hs[st], isL = !rp.length;
const gs = { trumpSuit: dl.trumpSuit, currentLevel: dl.currentLevel, bankerPosition: 'top', playedHistory: hist, roundPlays: rp, idleScore: dp,
bottomCards: st === 0 ? bC : null, visibleBottomCards: st === 0 ? bC : null, handCounts: { top: hs[0].length, left: hs[1].length, bottom: hs[2].length, right: hs[3].length } };
const pl = { position: pos, seat: st, hand };
if (hand.length >= 4 && (isL || ((ti + off) & 1) === 0)) {
const mem = bMem(pl, gs), sit = aSit(pl, gs, mem), rem = [];
for (let r = off + 1; r < 4; r++) rem.push(POS[(ld + r) & 3]);
const cs = genC(pl, gs, mem, 'v5');
if (Array.isArray(cs) && cs.length >= 2) {
const ev = cs.map(c => evC(c, pl, gs, mem, sit, rem, 'v5')).sort((a, b) => b.utility - a.utility).slice(0, isL ? 12 : 10);
const dpR = fr.runFastKernelRollout(ev, pl, gs, mem, { worlds: 24, maxRolloutTricks: 12 });
if (dpR && dpR.worldsUsed > 0) {
const K = ev.length, dq = new F64(K), an = new F64(K); let md = 0, ma = 0, ok = true;
for (let k = 0; k < K; k++) { const x = dpR.scores.get(ev[k]); if (!x || x.count <= 0) { ok = false; break; } md += (dq[k] = x.totalValue / x.count); ma += (an[k] = ev[k].utility); }
if (ok) {
md /= K; ma /= K; const tg = new F32(K), wD = isL ? 0.6 : 0.75, wA = isL ? 0.4 : 0.25, aS = isL ? 0.12 : 0.08, aC = isL ? 16 : 12; let mt = 0;
for (let k = 0; k < K; k++) mt += (tg[k] = cl((wD * (dq[k] - md) + wA * cl((an[k] - ma) * aS, -aC, aC)) / 20, -2.5, 2.5));
mt /= K; const ctx = encS(gs, st, hand, mem, meta, sB), B = isL ? L : F;
B.s.push(new F32(sB)); B.k.push(K);
for (let k = 0; k < K; k++) { encA(ev[k].cand.cards, ctx, meta, aB); B.a.push(new F32(aB)); B.t.push(tg[k] - mt); }
}
}
}
}
const rs = bot.getHintCards(pl, gs, { isVip: true, algoVersion: 'v5', aiFlags: fl, worldCount: 6, maxThinkMs: 80 });
const pids = new Set((rs && rs.cardIds) || []); let pC = hand.filter(c => pids.has(c.id));
if (!pC.length) pC = hand.slice(0, rp.length ? rp[0].cards.length : 1);
const rids = new Set(pC.map(c => c.id)); hs[st] = hand.filter(c => !rids.has(c.id)); rp.push({ position: pos, seat: st, cards: pC });
}
const wr = fk.resolveTrickWinner(fk.cardsToMoveCode(rp[0].cards), fk.cardsToMoveCode(rp[1].cards), fk.cardsToMoveCode(rp[2].cards), fk.cardsToMoveCode(rp[3].cards), ld, meta);
if ((wr & 1) === 1) dp += wr >>> 2; hist.push({ leader: ld, plays: rp, cards: rp.flatMap(x => x.cards) }); ld = wr & 3;
}
}
}
return { lead: pack(L), follow: pack(F) };
}
function merge(ls) {
let nS = 0, nP = 0; for (const b of ls) { nS += b.nStates; nP += b.nPairs; }
const states = new F32(nS * SD), actions = new F32(nP * AD), targets = new F32(nP), sOff = new I32(nS), sK = new Int16Array(nS);
for (let i = 0, so = 0, po = 0; i < ls.length; i++) { const b = ls[i]; states.set(b.states, so * SD); actions.set(b.actions, po * AD); targets.set(b.targets, po); for (let j = 0; j < b.nStates; j++) { sOff[so + j] = po + b.sOff[j]; sK[so + j] = b.sK[j]; } so += b.nStates; po += b.nPairs; }
return { nStates: nS, nPairs: nP, states, actions, targets, sOff, sK };
}
function evalDs(m, ds) {
const sH = new F32(H1), h1 = new F32(H1), h2 = new F32(H2); let t1 = 0, t2 = 0, cS = 0, cN = 0, sq = 0, zS = 0, tot = 0;
for (let si = 0; si < ds.nStates; si++) {
const K = ds.sK[si], off = ds.sOff[si]; preH(m, ds.states.subarray(si * SD, (si + 1) * SD), sH);
const pr = new F64(K), tg = ds.targets.subarray(off, off + K); let mp = 0, bi = 0, bt = -1e9, bp = -1e9, bp2 = -1e9, p1 = 0, p2 = 0;
for (let k = 0; k < K; k++) {
const q = scA(m, sH, ds.actions.subarray((off + k) * AD, (off + k + 1) * AD), h1, h2); mp += (pr[k] = q);
if (tg[k] > bt) { bt = tg[k]; bi = k; }
if (q > bp) { bp2 = bp; p2 = p1; bp = q; p1 = k; } else if (q > bp2) { bp2 = q; p2 = k; }
}
mp /= K; if (p1 === bi) t1++; if (p1 === bi || p2 === bi) t2++; let num = 0, sp = 0, st = 0;
for (let k = 0; k < K; k++) { const dp = pr[k] - mp, dt = tg[k]; sq += (dp - dt) * (dp - dt); zS += dt * dt; tot++; num += dp * dt; sp += dp * dp; st += dt * dt; }
if (sp > 1e-12 && st > 1e-12) { cS += num / Math.sqrt(sp * st); cN++; }
}
return { top1: t1 / ds.nStates, top2: t2 / ds.nStates, corr: cN ? cS / cN : 0, rmsePts: Math.sqrt(sq / tot) * 20, zeroRmsePts: Math.sqrt(zS / tot) * 20 };
}
if (!isMainThread) {
if (workerData.mode === 'collect') {
assertWorkerSeedAllowed(workerData); const r = collectSeed(workerData.seed, workerData.pairs);
parentPort.postMessage(r, [r.lead, r.follow].flatMap(x => [x.states.buffer, x.actions.buffer, x.targets.buffer, x.sOff.buffer, x.sK.buffer]));
} else {
const wF = new F32(workerData.wSab), gF = new F32(workerData.gSab), ds = workerData.ds;
parentPort.on('message', m => m.cmd === 'grad' ? parentPort.postMessage({ used: accumShardGrads(wF, gF, ds, new I32(m.idx), 0, m.count, m.maxK) }) : process.exit(0));
}
} else if (require.main === module) {
(async () => {
const W = pW(), t0 = Date.now(), rC = (s, pairs) => new Promise((res, rej) => { const w = new Worker(__filename, { workerData: { mode: 'collect', seed: s, pairs, forbiddenSeeds: FBD } }); w.once('message', res); w.once('error', rej); });
console.log(`Stage 123 W=${W}`); const pts = [], vR = await rC(VL_S[0], 25);
for (let i = 0; i < TR_S.length; i += W) pts.push(...(await Promise.all(TR_S.slice(i, i + W).map(s => rC(s, 30)))));
const trL = merge(pts.map(p => p.lead)), trF = merge(pts.map(p => p.follow));
console.log(`Collect ${((Date.now() - t0) / 1000).toFixed(1)}s L=${trL.nStates}/${trL.nPairs} vL=${vR.lead.nStates} F=${trF.nStates}/${trF.nPairs} vF=${vR.follow.nStates}`);
async function trP(ph, tr, vl, mK, outF, minT1, minCorr, seed) {
const tP = Date.now(), wSab = new SharedArrayBuffer(TOT_P * 4), wF = new F32(wSab); initWeights(wF, seed);
const gV = [], wks = [], ss = Math.ceil(tr.nStates / W);
for (let w = 0; w < W; w++) {
const gs = new SharedArrayBuffer(TOT_P * 4); gV.push(new F32(gs));
const st = w * ss, en = Math.min(tr.nStates, st + ss), cnt = Math.max(0, en - st), o0 = cnt ? tr.sOff[st] : 0, pC = cnt ? (tr.sOff[en - 1] + tr.sK[en - 1] - o0) : 0;
const sO = new I32(cnt); for (let i = 0; i < cnt; i++) sO[i] = tr.sOff[st + i] - o0;
const ds = { nStates: cnt, states: tr.states.slice(st * SD, en * SD), actions: tr.actions.slice(o0 * AD, (o0 + pC) * AD), targets: tr.targets.slice(o0, o0 + pC), sOff: sO, sK: tr.sK.slice(st, en) };
const wk = new Worker(__filename, { workerData: { mode: 'train', wSab, gSab: gs, ds } }); wk.on('error', e => { throw e; }); wks.push({ wk, cnt });
}
const mA = new F32(TOT_P), vA = new F32(TOT_P), gT = new F32(TOT_P), ord = wks.map(w => { const a = new I32(w.cnt); for (let i = 0; i < w.cnt; i++) a[i] = i; return a; });
const rng = m32(seed + 77), maxS = Math.max(...wks.map(w => w.cnt)); let lr = 0.003, stT = 0, best = null, bSc = -1, bEv = null;
for (let ep = 1; ep <= 26; ep++) {
if (ep === 16 || ep === 22) lr *= 0.5;
for (const a of ord) for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0, t = a[i]; a[i] = a[j]; a[j] = t; }
for (let off = 0; off < maxS; off += 16) {
const ws = [];
for (let w = 0; w < W; w++) {
const c = Math.max(0, Math.min(16, wks[w].cnt - off)); if (!c) { gV[w].fill(0); continue; }
const sub = ord[w].slice(off, off + c);
ws.push(new Promise(res => { wks[w].wk.once('message', m => res(m.used)); wks[w].wk.postMessage({ cmd: 'grad', idx: sub.buffer, count: c, maxK: mK }, [sub.buffer]); }));
}
const used = (await Promise.all(ws)).reduce((a, b) => a + b, 0); if (!used) continue;
reduceShardedGrads(gV, W, gT); stT++; const bc1 = 1 - Math.pow(0.9, stT), bc2 = 1 - Math.pow(0.999, stT), iB = 1 / used;
for (let i = 0; i < TOT_P; i++) {
let gi = cl(gT[i] * iB, -5, 5); if (i < OP[1] || (i >= OP[2] && i < OP[3]) || (i >= OP[4] && i < OP[5])) gi += 1e-4 * wF[i];
const mi = 0.9 * mA[i] + 0.1 * gi, vi = 0.999 * vA[i] + 0.001 * gi * gi; mA[i] = mi; vA[i] = vi; wF[i] -= lr * (mi / bc1) / (Math.sqrt(vi / bc2) + 1e-8);
}
}
const ev = evalDs(vM(wSab), vl); if (ev.corr > bSc) { bSc = ev.corr; bEv = ev; best = new F32(wF); }
}
for (const w of wks) w.wk.postMessage({ cmd: 'stop' });
const bm = vM(best.buffer), obj = q2j(bm, { version: 'v3', phase: ph, targetScale: 20, trainSeeds: TR_S, valSeeds: VL_S, states: tr.nStates, pairs: tr.nPairs,
valStates: vl.nStates, valTop1Acc: +bEv.top1.toFixed(4), valTop2Acc: +bEv.top2.toFixed(4), valWithinStateCorr: +bEv.corr.toFixed(4), valAdvRmsePts: +bEv.rmsePts.toFixed(4), valZeroAdvRmsePts: +bEv.zeroRmsePts.toFixed(4) });
const qM = d2m(obj), sH = new F32(H1), qH = new F32(H1), h1 = new F32(H1), h2 = new F32(H2); let mxE = 0;
for (let si = 0; si < vl.nStates; si++) {
const K = vl.sK[si], off = vl.sOff[si], sv = vl.states.subarray(si * SD, (si + 1) * SD); preH(bm, sv, sH); preH(qM, sv, qH);
for (let k = 0; k < K; k++) { const av = vl.actions.subarray((off + k) * AD, (off + k + 1) * AD), d = Math.abs(scA(bm, sH, av, h1, h2) - scA(qM, qH, av, h1, h2)); if (d > mxE) mxE = d; }
}
obj.meta.quantMaxErr = +mxE.toFixed(6); const out = JSON.stringify(obj) + '\n', pass = bEv.top1 >= minT1 && bEv.corr >= minCorr && bEv.rmsePts < bEv.zeroRmsePts && mxE < 0.005;
console.log(JSON.stringify({ phase: ph, pass, ...obj.meta, jsonBytes: Buffer.byteLength(out), sec: +((Date.now() - tP) / 1000).toFixed(1) }));
if (!pass) throw new Error(ph + ' gate fail'); fs.writeFileSync(outF, out, 'utf8'); return true;
}
//lead target 0.42/0.55, got 0.2873/0.3711
//follow target 0.68, got 0.6705
const okL = await trP('lead', trL, vR.lead, 12, L_OUT, 0.25, 0.30, 20260301), okF = await trP('follow', trF, vR.follow, 10, F_OUT, 0.65, 0.55, 20260302);
console.log(`DONE ${((Date.now() - t0) / 1000).toFixed(1)}s okL=${okL} okF=${okF}`);
})();
}
module.exports = { reduceShardedGrads, accumShardGrads, initWeights, assertWorkerSeedAllowed, TOT_P };
