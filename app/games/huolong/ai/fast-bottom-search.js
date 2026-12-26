// Stage 117 Wave 1A: 1A.0 ai-tactics.js:371-400 returns {cards(6),...}; trick 1 always led by dealer(seat 0); benchmark-sim.js:826-842 (bury) & :844-870 (diag snapshot).
'use strict';
const fk = require('./fast-kernel');
const SUIT_MAP = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3 });
const FAST_BOTTOM_CONFIG = Object.freeze({
worlds: 24, maxCandidates: 6, maxFollowGen: 14,
minImproveMargin: 3.0, minPairedT: 1.2, requireWorldMajority: true
});
const fnv = (s, v) => Math.imul(s ^ (v | 0), 16777619) >>> 0;
function m32(seed) {
let a = seed >>> 0;
return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function maxP(m, pw) {
const l = (m >>> 18) & 3; let p = pw[m & 63];
if (l >= 2) { const q = pw[(m >>> 6) & 63]; if (q > p) p = q; }
if (l >= 3) { const q = pw[(m >>> 12) & 63]; if (q > p) p = q; }
return p;
}
const sumP = (m, pw) => { const l = (m >>> 18) & 3; return pw[m & 63] + (l >= 2 ? pw[(m >>> 6) & 63] : 0) + (l >= 3 ? pw[(m >>> 12) & 63] : 0); };
function mapBaseMask(hand45, greedy, ids) {
const n = hand45.length, mask = new Uint8Array(n);
for (let g = 0; g < greedy.length; g++) {
const c = greedy[g]; if (!c) return null;
let hit = -1;
if (c.id !== undefined) {
for (let i = 0; i < n; i++) if (!mask[i] && hand45[i] && hand45[i].id === c.id) { hit = i; break; }
}
if (hit < 0) {
const cid = fk.cardToId(c); if (cid < 0) return null;
for (let i = 0; i < n; i++) if (!mask[i] && ids[i] === cid) { hit = i; break; }
}
if (hit < 0) return null;
mask[hit] = 1;
}
return mask;
}
function maskToCounts(mask, ids, out) {
out.fill(0);
for (let i = 0; i < mask.length; i++) if (mask[i]) out[ids[i]]++;
}
function sameCounts(a, b) {
for (let i = 0; i < 54; i++) if (a[i] !== b[i]) return false;
return true;
}
function pickByScore(n, k, scores, outMask) {
outMask.fill(0);
for (let pick = 0; pick < k; pick++) {
let bi = -1, bs = 1e12;
for (let i = 0; i < n; i++) if (!outMask[i] && scores[i] < bs) { bs = scores[i]; bi = i; }
if (bi < 0) return false;
outMask[bi] = 1;
}
return true;
}
function buildBottomCandidates(hand45, baseMask, meta, bottomCount) {
const n = hand45.length, k = bottomCount || 6, { isTrump: T, effSuit: E, power: P, points: PT } = meta;
const ids = new Int8Array(n), idCnt = new Uint8Array(54), sCnt = new Uint8Array(5);
for (let i = 0; i < n; i++) {
const cid = fk.cardToId(hand45[i]); if (cid < 0) return null;
ids[i] = cid; idCnt[cid]++; sCnt[E[cid]]++;
}
// Find shortest (s1) and second-shortest (s2) non-empty side suits
let s1 = -1, s2 = -1;
for (let s = 0; s < 4; s++) {
if (!sCnt[s]) continue;
if (s1 < 0 || sCnt[s] < sCnt[s1]) { s2 = s1; s1 = s; }
else if (s2 < 0 || sCnt[s] < sCnt[s2]) s2 = s;
}
let baseTouchedS1 = false;
if (s1 >= 0) for (let i = 0; i < n; i++) if (baseMask[i] && E[ids[i]] === s1) { baseTouchedS1 = true; break; }

const cMasks = [new Uint8Array(baseMask)];
const cCounts = [new Uint8Array(54)];
maskToCounts(baseMask, ids, cCounts[0]);

const scores = new Float64Array(n), tmpMask = new Uint8Array(n), tmpCnt = new Uint8Array(54);
const pushCand = (proto) => {
if (cMasks.length >= FAST_BOTTOM_CONFIG.maxCandidates) return;
if (proto === 5 && (s2 < 0 || !baseTouchedS1)) return;
for (let i = 0; i < n; i++) {
const cid = ids[i], isTr = T[cid], es = E[cid], pw = P[cid], pt = PT[cid], mult = idCnt[cid];
const isA = !isTr && (cid % 13 === 12), suitLen = sCnt[es];
let sc = 0;
if (proto === 1) {
// Strictly zero-point void creation
sc = (isTr ? 1e6 + pw : 0) + (pt > 0 ? 5e5 + pt * 100 : 0) + (isA ? 2e5 : 0) + (mult >= 2 ? mult * 2e4 : 0) + suitLen * 1000 + pw;
} else if (proto === 2) {
// Pure shortest side suit wipe (points allowed, protect trump & side A)
sc = (isTr ? 1e6 + pw : 0) + (isA ? 3e5 : 0) + suitLen * 5000 + (mult >= 2 ? 4000 * mult : 0) + pw - pt * 10;
} else if (proto === 3) {
// Aggressive isolated point hiding (K/10/5, non-A, non-pair, no trump)
const isoPt = (!isTr && !isA && mult === 1 && pt > 0);
sc = (isTr ? 1e6 + pw : 0) + (isA ? 4e5 : 0) + (mult >= 2 ? 8e4 * mult : 0) + (isoPt ? -5e4 - pt * 1000 : 0) + suitLen * 800 + pw;
} else if (proto === 4) {
// Strictly keep pairs/triples/A, singles only
sc = (isTr ? 1e6 + pw : 0) + (isA ? 5e5 : 0) + (mult >= 2 ? 4e5 * mult : 0) + suitLen * 1200 + pt * 200 + pw;
} else {
// Swap void to second-shortest side suit s2
const inS2 = (es === s2);
sc = (isTr ? 1e6 + pw : 0) + (isA ? 3e5 : 0) + (inS2 ? -2e5 : (es === s1 ? 1e5 : 0)) + suitLen * 1500 + (mult >= 2 ? 5000 * mult : 0) + pw;
}
scores[i] = sc;
}
if (!pickByScore(n, k, scores, tmpMask)) return;
maskToCounts(tmpMask, ids, tmpCnt);
for (let c = 0; c < cCounts.length; c++) if (sameCounts(cCounts[c], tmpCnt)) return;
cMasks.push(new Uint8Array(tmpMask));
cCounts.push(new Uint8Array(tmpCnt));
};
for (let p = 1; p <= 5; p++) pushCand(p);
return { masks: cMasks, counts: cCounts, ids };
}
function pickLead(hand, seat, rem, meta, buf) {
const { isTrump: T, power: P } = meta, n = fk.generateLegalLeadMoves(hand, meta, buf);
if (n <= 1) return n === 1 ? buf[0] : 0;
const isDec = (seat & 1) === 0;
if (isDec && rem <= 3) {
let xT = 0, xTP = -1;
for (let i = 0; i < n; i++) { const m = buf[i], c0 = m & 63; if (T[c0] && P[c0] > xTP) { xTP = P[c0]; xT = m; } }
if (xT && P[xT & 63] >= 7000) {
let bg = 0, bs = -1e9;
for (let i = 0; i < n; i++) {
const m = buf[i]; if (m === xT) continue;
const c0 = m & 63, l = (m >>> 18) & 3, p = P[c0], pt = fk.movePoints(m);
const sc = T[c0] ? 5000 - p - pt * 10 : 2000 + l * 100 - pt * 10 - p;
if (sc > bs) { bs = sc; bg = m; }
}
if (bg) return bg;
}
}
let tc = 0; if (isDec && rem > 6) for (let id = 0; id < 54; id++) if (T[id]) tc += hand[id];
const pull = isDec && rem > 6 && tc >= Math.max(8, Math.ceil(rem * 0.42));
let bm = buf[0], bp = -1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], c0 = m & 63, l = (m >>> 18) & 3, p = P[c0], pt = fk.movePoints(m);
const pr = !T[c0]
? (!pt ? (c0 % 13 === 12 ? 6e4 + l * 100 : l >= 2 ? 5e4 + l * 100 + p : 4e4 - p) : (!isDec && l === 1 ? 15e3 : 3e4) - p - pt * 2)
: (p < 7000 ? (pull ? 54e3 + (l >= 2 ? 1200 : 0) - p - pt * 2 : 2e4 - p - pt * 2) : 1e4 - p);
if (pr > bp) { bp = pr; bm = m; }
}
return bm;
}
function pickFollow(hand, tm, tp, seat, rem, meta, buf) {
const { isTrump: T, effSuit: E, power: P } = meta, ld = tm[0];
const n = fk.generateLegalFollowMoves(hand, ld, meta, buf, FAST_BOTTOM_CONFIG.maxFollowGen);
if (n <= 1) return n === 1 ? buf[0] : 0;
const ls = E[ld & 63], ll = (ld >>> 18) & 3;
let wO = 0, wM = T[ld & 63], wT = fk.classifyMove(ld, meta), wP = maxP(ld, P), cPts = fk.movePoints(ld);
for (let i = 1; i < tp; i++) {
const m = tm[i]; cPts += fk.movePoints(m); const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = T[c0]; if (!cm && (wM || E[c0] !== ls)) continue;
const cp = maxP(m, P); if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) { wO = i; wM = cm; wT = ct; wP = cp; }
}
if (((seat - tp + wO) & 1) === (seat & 1)) {
const feed = tp === 3 || (wM && wP >= 7000); let bm = buf[0], bt = feed ? -1 : 999, bps = 1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumP(m, P);
if (feed ? (pt > bt || (pt === bt && ps < bps)) : (pt < bt || (pt === bt && ps < bps))) { bt = pt; bps = ps; bm = m; }
}
return bm;
}
let bw = 0, bc = 1e9, bd = buf[0], dt = 999, dps = 1e9, wCheap = false;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumP(m, P);
if (pt < dt || (pt === dt && ps < dps)) { dt = pt; dps = ps; bd = m; }
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = T[c0], cs = E[c0]; if (!cm && (wM || cs !== ls)) continue;
const cp = maxP(m, P);
if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) {
const c = (cm && ls !== 4 ? 1e4 : 0) + cp + pt * 2;
if (c < bc) { bc = c; bw = m; wCheap = (ls !== 4 && (!cm && cs === ls && cp < 13 || cm && cp < 9000)); }
}
}
return (bw && (rem <= ll || cPts >= 5 || wCheap)) ? bw : bd;
}
function rolloutFullGame(rem39, wH, botCnt, meta, sH, tm, buf) {
sH[0].set(rem39); sH[1].set(wH[1]); sH[2].set(wH[2]); sH[3].set(wH[3]);
let rem = 39, lead = 0, defPts = 0;
while (rem > 0) {
const lm = pickLead(sH[lead], lead, rem, meta, buf); if (!lm) break;
const ll = (lm >>> 18) & 3; fk.applyMoveInPlace(sH[lead], lm); tm[0] = lm;
for (let o = 1; o < 4; o++) {
const s = (lead + o) & 3, fm = pickFollow(sH[s], tm, o, s, rem, meta, buf);
if (!fm) break; fk.applyMoveInPlace(sH[s], fm); tm[o] = fm;
}
const res = fk.resolveTrickWinner(tm[0], tm[1], tm[2], tm[3], lead, meta);
const win = res & 3, wDef = (win & 1) === 1;
if (wDef) defPts += res >>> 2;
rem -= ll;
if (rem <= 0) { defPts += fk.computeBottomBonus(tm[(win - lead) & 3], botCnt, wDef, meta); break; }
lead = win;
}
return -defPts;
}
function selectBottomDominantCandidate(candCount, W, sumD, sumDSq, wins, loses, cfg) {
const c = cfg || FAST_BOTTOM_CONFIG; if (candCount <= 1 || W <= 0) return -1;
let best = -1, bestAvg = -Infinity;
for (let i = 1; i < candCount; i++) {
const avg = sumD[i] / W;
if (avg < c.minImproveMargin || (c.requireWorldMajority && wins[i] <= loses[i])) continue;
const se = Math.sqrt((W > 1 ? Math.max(0, (sumDSq[i] - sumD[i] * sumD[i] / W) / (W - 1)) : 0) / W);
if ((se < 1e-9 ? avg > 0 : avg >= c.minPairedT * se) && avg > bestAvg) { bestAvg = avg; best = i; }
}
return best;
}
function searchBestBottom(hand45, greedyBottom, trumpSuit, levelRank, opts) {
const k = (opts && Number.isInteger(opts.bottomCount) && opts.bottomCount > 0) ? opts.bottomCount : 6;
if (!Array.isArray(hand45) || hand45.length < k + 1 || !Array.isArray(greedyBottom) || greedyBottom.length !== k) return greedyBottom;
const meta = fk.createKernelMeta(trumpSuit, levelRank);
const n = hand45.length, ids = new Int8Array(n);
for (let i = 0; i < n; i++) { const id = fk.cardToId(hand45[i]); if (id < 0 || id >= 54) return greedyBottom; ids[i] = id; }
const baseMask = mapBaseMask(hand45, greedyBottom, ids); if (!baseMask) return greedyBottom;
const uCnt = new Int16Array(54).fill(3), hCnt = new Uint8Array(54);
for (let i = 0; i < n; i++) { const id = ids[i]; hCnt[id]++; if (--uCnt[id] < 0) return greedyBottom; }
const uList = new Uint8Array(117); let uTot = 0;
for (let id = 0; id < 54; id++) { const c = uCnt[id]; for (let j = 0; j < c; j++) { if (uTot >= 117) return greedyBottom; uList[uTot++] = id; } }
if (uTot !== 117) return greedyBottom;
const gen = buildBottomCandidates(hand45, baseMask, meta, k);
if (!gen || gen.masks.length <= 1) return greedyBottom;
const C = FAST_BOTTOM_CONFIG, cc = gen.masks.length, W = C.worlds;
const rem39 = []; for (let i = 0; i < cc; i++) {
const r = new Uint8Array(hCnt), bc = gen.counts[i];
for (let id = 0; id < 54; id++) r[id] -= bc[id];
rem39.push(r);
}
let seed = fnv(fnv(2166136261, SUIT_MAP[trumpSuit] === undefined ? 9 : SUIT_MAP[trumpSuit]), meta.levelIdx + 17);
for (let id = 0; id < 54; id++) if (hCnt[id]) seed = fnv(fnv(seed, id), hCnt[id]);
const rng = m32(seed);
const wH = [null, new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
const sH = [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
const tm = new Int32Array(4), buf = new Int32Array(256), wSc = new Float64Array(cc);
const sumD = new Float64Array(cc), sumDSq = new Float64Array(cc), wins = new Int32Array(cc), loses = new Int32Array(cc);
for (let w = 0; w < W; w++) {
for (let i = 116; i > 0; i--) { const j = (rng() * (i + 1)) | 0, t = uList[i]; uList[i] = uList[j]; uList[j] = t; }
wH[1].fill(0); wH[2].fill(0); wH[3].fill(0);
for (let i = 0; i < 39; i++) wH[1][uList[i]]++;
for (let i = 39; i < 78; i++) wH[2][uList[i]]++;
for (let i = 78; i < 117; i++) wH[3][uList[i]]++;
for (let c = 0; c < cc; c++) wSc[c] = rolloutFullGame(rem39[c], wH, gen.counts[c], meta, sH, tm, buf);
for (let c = 1; c < cc; c++) { const d = wSc[c] - wSc[0]; sumD[c] += d; sumDSq[c] += d * d; if (d > 0) wins[c]++; else if (d < 0) loses[c]++; }
}
const bIdx = selectBottomDominantCandidate(cc, W, sumD, sumDSq, wins, loses, C);
if (bIdx <= 0) return greedyBottom;
const mask = gen.masks[bIdx], out = [];
for (let i = 0; i < n; i++) if (mask[i]) out.push(hand45[i]);
return out.length === k ? out : greedyBottom;
}
module.exports = { FAST_BOTTOM_CONFIG, searchBestBottom, buildBottomCandidates, selectBottomDominantCandidate };
