// Stage 116 Wave 1A: 4-7 card current-trick adversarial Minimax + Alpha-Beta + zero-GC terminal rollout
'use strict';
const fk = require('./fast-kernel');
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUIT_MAP = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, TRUMP: 4, __main__: 4 });
const MID_ENDGAME_CONFIG = Object.freeze({
minCards: 4, maxCards: 6, worlds: 12, maxRootMoves: 4,
branchWhen1Left: 3, branchWhen2Left: 2, branchWhen3Left: 2,
maxFollowGen: 20, minImproveMargin: 2.5, minPairedT: 1.5, requireWorldMajority: true
});
const p2s = p => POS.indexOf(p);
const fnv = (s, v) => Math.imul(s ^ (v | 0), 16777619) >>> 0;
function dealerOf(gs) {
if (gs.bankerPosition) { const s = p2s(gs.bankerPosition); if (s >= 0) return s; }
if (gs.bankerSeat != null && Number.isInteger(+gs.bankerSeat)) return +gs.bankerSeat;
if (gs.dealerSeat != null && Number.isInteger(+gs.dealerSeat)) return +gs.dealerSeat;
return -1;
}
function m32(s){let a=s>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
function maxP(m,pw){const l=(m>>>18)&3;let p=pw[m&63];if(l>=2){const q=pw[(m>>>6)&63];if(q>p)p=q;}if(l>=3){const q=pw[(m>>>12)&63];if(q>p)p=q;}return p;}
const sumP=(m,pw)=>{const l=(m>>>18)&3;return pw[m&63]+(l>=2?pw[(m>>>6)&63]:0)+(l>=3?pw[(m>>>12)&63]:0);};
function parseTrick(gs){const src=Array.isArray(gs.roundPlays)?gs.roundPlays:(Array.isArray(gs.currentTrick)?gs.currentTrick:[]),out=[];for(let i=0;i<src.length;i++){const rp=src[i];if(!rp||!Array.isArray(rp.cards)||!rp.cards.length)return null;const s=rp.position?p2s(rp.position):(rp.seat!=null?+rp.seat:-1);if(!Number.isInteger(s)||s<0||s>3)return null;out.push({seat:s,cards:rp.cards});}return out;}
function fillVoids(b,mk){if(!b)return;for(const src of[b.voidSuits,b.knownVoids]){if(!src)continue;for(let s=0;s<4;s++){const l=Array.isArray(src)?src[s]:(src[s]||src[POS[s]]);if(l&&l.forEach)l.forEach(u=>{const k=SUIT_MAP[u];if(k!==undefined)mk[s*5+k]=1;});}}}
function pushU(o,n,m,lim){if(!m||n>=lim)return n;for(let i=0;i<n;i++)if(o[i]===m)return n;o[n]=m;return n+1;}
function tWin(tm, tp, meta) {
const { isTrump: T, effSuit: E, power: P } = meta, ld = tm[0], ls = E[ld & 63];
let wO = 0, wM = T[ld & 63], wT = fk.classifyMove(ld, meta), wP = maxP(ld, P), pts = fk.movePoints(ld);
for (let i = 1; i < tp; i++) {
const m = tm[i]; pts += fk.movePoints(m); const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = T[c0]; if (!cm && (wM || E[c0] !== ls)) continue;
const cp = maxP(m, P); if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) { wO = i; wM = cm; wT = ct; wP = cp; }
}
return (wO << 26) | (wM << 25) | (wT << 22) | (pts << 14) | (wP & 16383);
}
function buildRoots(myC, tm, cl, baseCards, ranked, meta, tmp, out) {
const maxR = MID_ENDGAME_CONFIG.maxRootMoves, base = fk.cardsToMoveCode(baseCards); if (!base) return 0;
const isL = !cl, lC = isL ? 0 : tm[0]; let n = 0; out[n++] = base;
if (Array.isArray(ranked)) for (let i = 0; i < ranked.length && n < maxR; i++) {
const it = ranked[i], cs = Array.isArray(it) ? it : (it && it.cand ? it.cand.cards : (it ? it.cards : null));
const c = fk.cardsToMoveCode(cs);
if (c && (isL ? fk.classifyMove(c, meta) !== 0 : fk.isLegalFollowMove(myC, lC, c, meta))) n = pushU(out, n, c, maxR);
}
if (n < maxR) {
const gn = isL ? fk.generateLegalLeadMoves(myC, meta, tmp) : fk.generateLegalFollowMoves(myC, lC, meta, tmp, MID_ENDGAME_CONFIG.maxFollowGen);
const { isTrump: T, effSuit: E, power: P } = meta;
if (isL) {
let xT = 0, xTP = -1, sA = 0, pr = 0, lo = 0, loP = 1e9;
for (let i = 0; i < gn; i++) {
const m = tmp[i], c0 = m & 63, l = (m >>> 18) & 3, p = P[c0];
if (T[c0] && p > xTP) { xTP = p; xT = m; }
if (!T[c0] && c0 % 13 === 12 && !sA) sA = m;
if (l >= 2 && !pr) pr = m;
if (!T[c0] && !fk.movePoints(m) && p < loP) { loP = p; lo = m; }
}
n = pushU(out, pushU(out, pushU(out, pushU(out, n, xT, maxR), sA, maxR), pr, maxR), lo, maxR);
} else {
const ls = E[lC & 63], st = tWin(tm, cl, meta), wM = (st >>> 25) & 1, wT = (st >>> 22) & 7, wP = st & 16383;
let mW = 0, mWC = 1e9, mR = 0, mRP = 1e9, es = 0, esP = 1e9, fd = 0, fdPt = -1;
for (let i = 0; i < gn; i++) {
const m = tmp[i], pt = fk.movePoints(m), ps = sumP(m, P), c0 = m & 63;
if (!pt && ps < esP) { esP = ps; es = m; }
if (pt > fdPt) { fdPt = pt; fd = m; }
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const cm = T[c0], cs = E[c0]; if (!cm && (wM || cs !== ls)) continue;
const cp = maxP(m, P);
if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) {
if (cm && ls !== 4) { if (cp < mRP) { mRP = cp; mR = m; } } else if (cp < mWC) { mWC = cp; mW = m; }
}
}
n = pushU(out, pushU(out, pushU(out, pushU(out, n, mW, maxR), mR, maxR), es, maxR), fd, maxR);
}
for (let i = 0; i < gn && n < maxR; i++) n = pushU(out, n, tmp[i], maxR);
}
return n;
}
function rollMove(hand, tm, tp, seat, dl, rem, meta, buf) {
const { isTrump: T, effSuit: E, power: P } = meta;
if (!tp) {
const n = fk.generateLegalLeadMoves(hand, meta, buf); if (n <= 1) return n === 1 ? buf[0] : 0;
const isD = (seat & 1) === (dl & 1); let bm = buf[0], bp = -1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], c0 = m & 63, l = (m >>> 18) & 3, p = P[c0], pt = fk.movePoints(m);
const pr = !T[c0] ? (!pt ? (c0 % 13 === 12 ? 6e4 + l * 100 : l >= 2 ? 5e4 + l * 100 + p : 4e4 - p) : 3e4 - p - pt)
: (p < 7000 ? (isD && rem > 3 ? 25e3 - p : 2e4 - p - pt * 2) : (rem <= 3 && isD ? -1e4 - p : 1e4 - p));
if (pr > bp) { bp = pr; bm = m; }
}
return bm;
}
const ld = tm[0], n = fk.generateLegalFollowMoves(hand, ld, meta, buf, MID_ENDGAME_CONFIG.maxFollowGen);
if (n <= 1) return n === 1 ? buf[0] : 0;
const ls = E[ld & 63], ll = (ld >>> 18) & 3, st = tWin(tm, tp, meta);
const wO = (st >>> 26) & 3, wM = (st >>> 25) & 1, wT = (st >>> 22) & 7, cPts = (st >>> 14) & 255, wP = st & 16383;
if (((seat - tp + wO) & 1) === (seat & 1)) {
const feed = tp === 3 || (wM && wP >= 7000); let bm = buf[0], bt = feed ? -1 : 999, bps = 1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumP(m, P);
if (feed ? (pt > bt || (pt === bt && ps < bps)) : (pt < bt || (pt === bt && ps < bps))) { bt = pt; bps = ps; bm = m; }
}
return bm;
}
let bw = 0, bc = 1e9, bd = buf[0], dt = 999, dps = 1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumP(m, P);
if (pt < dt || (pt === dt && ps < dps)) { dt = pt; dps = ps; bd = m; }
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = T[c0], cs = E[c0]; if (!cm && (wM || cs !== ls)) continue;
const cp = maxP(m, P);
if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) { const c = (cm && ls !== 4 ? 1e4 : 0) + cp + pt * 2; if (c < bc) { bc = c; bw = m; } }
}
return (bw && (rem <= ll || cPts >= 10)) ? bw : bd;
}
function rollRem(sH, wBot, stL, stPts, remS, myS, decS, dl, meta, rH, rTr, rBuf) {
for (let s = 0; s < 4; s++) rH[s].set(sH[s]);
let win = stL, dp = stPts, rem = remS;
while (rem > 0) {
const ld = win, lm = rollMove(rH[ld], rTr, 0, ld, dl, rem, meta, rBuf); if (!lm) break;
const ll = (lm >>> 18) & 3; fk.applyMoveInPlace(rH[ld], lm); rTr[0] = lm;
for (let o = 1; o < 4; o++) { const s = (ld + o) & 3, fm = rollMove(rH[s], rTr, o, s, dl, rem, meta, rBuf); if (!fm) break; fk.applyMoveInPlace(rH[s], fm); rTr[o] = fm; }
const res = fk.resolveTrickWinner(rTr[0], rTr[1], rTr[2], rTr[3], ld, meta);
win = res & 3; const wD = (win & 1) !== decS; if (wD) dp += res >>> 2; rem -= ll;
if (rem <= 0) { dp += fk.computeBottomBonus(rTr[(win - ld) & 3], wBot, wD, meta); break; }
}
return myS !== decS ? dp : -dp;
}
function pickBranch(hand, tm, tp, seat, meta, raw, out, lim) {
const n = fk.generateLegalFollowMoves(hand, tm[0], meta, raw, MID_ENDGAME_CONFIG.maxFollowGen);
if (n <= 1) { if (n === 1) out[0] = raw[0]; return n; }
const { isTrump: T, effSuit: E, power: P } = meta, ls = E[tm[0] & 63], st = tWin(tm, tp, meta);
const wO = (st >>> 26) & 3, wM = (st >>> 25) & 1, wT = (st >>> 22) & 7, wP = st & 16383;
const pWin = ((seat - tp + wO) & 1) === (seat & 1);
let mW = 0, mWC = 1e9, xW = 0, xWP = -1, es = 0, esP = 1e9, esPt = 999, fd = 0, fdPt = -1, fdP = 1e9;
for (let i = 0; i < n; i++) {
const m = raw[i], pt = fk.movePoints(m), ps = sumP(m, P), c0 = m & 63;
if (pt < esPt || (pt === esPt && ps < esP)) { esPt = pt; esP = ps; es = m; }
if (pt > fdPt || (pt === fdPt && ps < fdP)) { fdPt = pt; fdP = ps; fd = m; }
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const cm = T[c0], cs = E[c0]; if (!cm && (wM || cs !== ls)) continue;
const cp = maxP(m, P);
if ((cm && !wM) || ct > wT || (ct === wT && cp > wP)) { const c = (cm && ls !== 4 ? 1e4 : 0) + cp; if (c < mWC) { mWC = c; mW = m; } if (cp > xWP) { xWP = cp; xW = m; } }
}
return pushU(out, pushU(out, pushU(out, 0, pWin ? fd : mW, lim), es, lim), pWin ? mW : xW, lim);
}
function selectMidDominantCandidate(rc, W, sumD, sumDSq, wins, loses, cfg) {
const c = cfg || MID_ENDGAME_CONFIG; if (rc <= 1 || W <= 0) return -1;
let best = -1, bestAvg = -Infinity;
for (let r = 1; r < rc; r++) {
const avg = sumD[r] / W;
if (avg < c.minImproveMargin || (c.requireWorldMajority && wins[r] <= loses[r])) continue;
const se = Math.sqrt((W > 1 ? Math.max(0, (sumDSq[r] - sumD[r] * sumD[r] / W) / (W - 1)) : 0) / W);
if ((se < 1e-9 ? avg > 0 : avg >= c.minPairedT * se) && avg > bestAvg) { bestAvg = avg; best = r; }
}
return best;
}
function solveMidEndgame(gs, mySeat, hand, baselineCards, belief, flags, rankedCandidates) {
const C = MID_ENDGAME_CONFIG;
if (!flags || !flags.tactics || !flags.midEndgameSearch || !gs || !Array.isArray(hand)) return null;
if (hand.length < C.minCards || hand.length > C.maxCards || !Number.isInteger(mySeat) || mySeat < 0 || mySeat > 3) return null;
const dl = dealerOf(gs); if (dl < 0) return null;
const cur = parseTrick(gs); if (!cur || cur.length > 3) return null;
const cl = cur.length, cLd = cl ? cur[0].seat : mySeat; if (((cLd + cl) & 3) !== mySeat) return null;
const ll = cl ? cur[0].cards.length : 0;
for (let i = 0; i < cl; i++) if (cur[i].seat !== ((cLd + i) & 3) || cur[i].cards.length !== ll) return null;
const meta = fk.createKernelMeta(gs.trumpSuit, gs.currentLevel != null ? gs.currentLevel : gs.trumpRank);
const myC=new Uint8Array(54),uC=new Int16Array(54),uL=new Uint8Array(40);
const wH=[new Uint8Array(54),new Uint8Array(54),new Uint8Array(54),new Uint8Array(54)];
const sH=[new Uint8Array(54),new Uint8Array(54),new Uint8Array(54),new Uint8Array(54)];
const rH=[new Uint8Array(54),new Uint8Array(54),new Uint8Array(54),new Uint8Array(54)];
const wBot=new Uint8Array(54),tm=new Int32Array(4),cCodes=new Int32Array(3),rTr=new Int32Array(4);
const pB=[new Int32Array(24),new Int32Array(24),new Int32Array(24)],raw=new Int32Array(32),rBuf=new Int32Array(162);
const vM=new Uint8Array(20),need=new Int16Array(4),remN=new Int16Array(4),roots=new Int32Array(C.maxRootMoves);
const wSc=new Float64Array(C.maxRootMoves),sumD=new Float64Array(C.maxRootMoves),sumDSq=new Float64Array(C.maxRootMoves);
const wins=new Int32Array(C.maxRootMoves),loses=new Int32Array(C.maxRootMoves);
uC.fill(3); const seen = new Map(); let ok = true;
const take = (card, dd) => {
const id = fk.cardToId(card); if (id < 0 || id >= 54) { ok = false; return; }
if (dd && card.id !== undefined) { if (seen.has(card.id)) { if (seen.get(card.id) !== id) ok = false; return; } seen.set(card.id, id); }
if (--uC[id] < 0) ok = false;
};
const hist = Array.isArray(gs.playedHistory) ? gs.playedHistory : (Array.isArray(gs.trickHistory) ? gs.trickHistory : null);
if (hist) for (const e of hist) {
if (!e) continue;
if (Array.isArray(e.plays)) for (const p of e.plays) { if (p && Array.isArray(p.cards)) for (const c of p.cards) take(c, true); }
else if (Array.isArray(e.cards)) for (const c of e.cards) take(c, true);
} else if (Array.isArray(gs.playedCards)) for (const c of gs.playedCards) take(c, true);
for (let i = 0; i < cl; i++) { for (const c of cur[i].cards) take(c, true); if (!(cCodes[i] = fk.cardsToMoveCode(cur[i].cards))) return null; tm[i] = cCodes[i]; }
for (const c of hand) { const id = fk.cardToId(c); if (id < 0 || id >= 54) return null; myC[id]++; take(c, false); }
let needB = 6;
if (mySeat === dl) {
const b = [gs.bottom, gs.visibleBottomCards, gs.bottomCards].find(a => Array.isArray(a) && a.length === 6);
if (b) { for (const c of b) { const id = fk.cardToId(c); if (id < 0 || id >= 54) return null; wBot[id]++; take(c, false); } needB = 0; }
}
if (!ok) return null;
let oSum = 0;
for (let s = 0; s < 4; s++) {
if (s === mySeat) { need[s] = 0; continue; }
let cnt = -1;
if (gs.seatHandCounts && Number.isInteger(+gs.seatHandCounts[POS[s]])) cnt = +gs.seatHandCounts[POS[s]];
else if (gs.handCounts) { const v = Array.isArray(gs.handCounts) ? gs.handCounts[s] : gs.handCounts[POS[s]]; if (v != null && Number.isInteger(+v)) cnt = +v; }
if (cnt < 0) { cnt = hand.length; for (let i = 0; i < cl; i++) if (cur[i].seat === s) cnt -= ll; }
if (cnt < 0) return null; need[s] = cnt; oSum += cnt;
}
let uTot = 0;
for (let id = 0; id < 54; id++) { const c = uC[id]; if (c < 0 || uTot + c > 40) return null; for (let k = 0; k < c; k++) uL[uTot++] = id; }
if (uTot !== oSum + needB) return null;
const rc = buildRoots(myC, tm, cl, baselineCards, rankedCandidates, meta, raw, roots);
if (rc <= 1) return null;
fillVoids(belief, vM);
let seed = fnv(fnv(fnv(fnv(2166136261, mySeat), dl), cl), uTot);
for (let id = 0; id < 54; id++) if (myC[id]) seed = fnv(fnv(seed, id), myC[id]);
for (let i = 0; i < cl; i++) seed = fnv(seed, cCodes[i]);
const rng = m32(seed), myS = mySeat & 1, decS = dl & 1, { effSuit: E } = meta;
function search(pos, a, b, remA) {
if (pos === 4) {
const res = fk.resolveTrickWinner(tm[0], tm[1], tm[2], tm[3], cLd, meta);
const win = res & 3, wD = (win & 1) !== decS, dp = wD ? res >>> 2 : 0;
if (remA <= 0) { const t = dp + fk.computeBottomBonus(tm[(win - cLd) & 3], wBot, wD, meta); return myS !== decS ? t : -t; }
return rollRem(sH, wBot, win, dp, remA, myS, decS, dl, meta, rH, rTr, rBuf);
}
const left = 4 - pos, lim = left === 1 ? C.branchWhen1Left : left === 2 ? C.branchWhen2Left : C.branchWhen3Left;
const seat = (cLd + pos) & 3, buf = pB[pos - 1] || pB[0], bn = pickBranch(sH[seat], tm, pos, seat, meta, raw, buf, lim);
if (!bn) return 0;
const isMax = (seat & 1) === myS; let best = isMax ? -1e9 : 1e9;
for (let i = 0; i < bn; i++) {
const m = buf[i]; fk.applyMoveInPlace(sH[seat], m); tm[pos] = m;
const sc = search(pos + 1, a, b, remA); fk.undoMoveInPlace(sH[seat], m);
if (isMax) { if (sc > best) best = sc; if (sc > a) a = sc; } else { if (sc < best) best = sc; if (sc < b) b = sc; }
if (a >= b) break;
}
return best;
}
for (let w = 0; w < C.worlds; w++) {
for (let i = uTot - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0, t = uL[i]; uL[i] = uL[j]; uL[j] = t; }
for (let s = 0; s < 4; s++) { if (s === mySeat) wH[s].set(myC); else wH[s].fill(0); remN[s] = need[s]; }
let remB = needB; if (needB === 6) wBot.fill(0);
for (let i = 0; i < uTot; i++) {
const cid = uL[i], es = E[cid]; let slots = remB;
for (let s = 0; s < 4; s++) if (remN[s] > 0 && !vM[s * 5 + es]) slots += remN[s];
if (slots > 0) {
let pk = (rng() * slots) | 0, okP = false;
for (let s = 0; s < 4; s++) { const rn = remN[s]; if (rn > 0 && !vM[s * 5 + es]) { if (pk < rn) { wH[s][cid]++; remN[s] = rn - 1; okP = true; break; } pk -= rn; } }
if (!okP) { wBot[cid]++; remB--; }
} else if (remB > 0) { wBot[cid]++; remB--; }
else for (let s = 0; s < 4; s++) if (remN[s] > 0) { wH[s][cid]++; remN[s]--; break; }
}
for (let r = 0; r < rc; r++) {
for (let s = 0; s < 4; s++) sH[s].set(wH[s]);
for (let i = 0; i < cl; i++) tm[i] = cCodes[i];
const rm = roots[r], rL = (rm >>> 18) & 3;
fk.applyMoveInPlace(sH[mySeat], rm); tm[cl] = rm;
wSc[r] = search(cl + 1, -1e9, 1e9, hand.length - rL);
fk.undoMoveInPlace(sH[mySeat], rm);
}
for (let r = 1; r < rc; r++) { const d = wSc[r] - wSc[0]; sumD[r] += d; sumDSq[r] += d * d; if (d > 0) wins[r]++; else if (d < 0) loses[r]++; }
}
const bIdx = selectMidDominantCandidate(rc, C.worlds, sumD, sumDSq, wins, loses, C);
if (bIdx <= 0) return null;
const ch = fk.moveCodeToCards(roots[bIdx], hand); return ch.length ? ch : null;
}
module.exports = { MID_ENDGAME_CONFIG, solveMidEndgame, selectMidDominantCandidate };
