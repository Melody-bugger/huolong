// 1A.0: runPimcRollout(topEvaluated,player,gs,memory,situation,remainingActors,options={})
// Return: {worldsUsed, scores:Map<item,{totalValue,trick1Wins,scoreSum,count}>}, my-team positive, mean-centered in hint-ai.
// Dedup: playedHistory vs roundPlays disjoint; card.id dedup prevents double count; never reads other seats' hands.
'use strict';
const fk = require('./fast-kernel');
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUIT_MAP = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, TRUMP: 4, __main__: 4 });
const FAST_ROLLOUT_CONFIG = Object.freeze({
worlds: 12, maxRolloutTricks: 6, maxFollowGen: 18,
outputScale: 2.11, varianceShrinkK: 0.65, shrinkRefScale: 12.0, worldScoreClip: 70,
residualMasterWeight: 3.5, residualTrumpWeight: 1.2, residualSideAceWeight: 1.0
});
function posToSeat(p) { return POS.indexOf(p); }
function getSeatPair(player, gs) {
let my = player && player.position ? posToSeat(player.position) : -1;
if (my < 0 && gs && Number.isInteger(Number(gs.mySeat))) my = Number(gs.mySeat);
let dl = gs && gs.bankerPosition ? posToSeat(gs.bankerPosition) : -1;
if (dl < 0 && gs && Number.isInteger(Number(gs.bankerSeat))) dl = Number(gs.bankerSeat);
if (dl < 0 && gs && Number.isInteger(Number(gs.dealerSeat))) dl = Number(gs.dealerSeat);
return (my >= 0 && my <= 3 && dl >= 0 && dl <= 3) ? ((my << 2) | dl) : -1;
}
function fnv(s, v) { return Math.imul(s ^ (v | 0), 16777619) >>> 0; }
function mulberry32(seed) {
let a = seed >>> 0;
return () => {
a = (a + 0x6D2B79F5) >>> 0;
let t = Math.imul(a ^ (a >>> 15), 1 | a);
t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
}
function maxPow(m, pw) {
const l = (m >>> 18) & 3;
let p = pw[m & 63];
if (l >= 2) { const q = pw[(m >>> 6) & 63]; if (q > p) p = q; }
if (l >= 3) { const q = pw[(m >>> 12) & 63]; if (q > p) p = q; }
return p;
}
function sumPow(m, pw) {
const l = (m >>> 18) & 3;
return pw[m & 63] + (l >= 2 ? pw[(m >>> 6) & 63] : 0) + (l >= 3 ? pw[(m >>> 12) & 63] : 0);
}
function computeShrunkScore(gMean, sumRel, sumRelSq, W, cfg) {
const c = cfg || FAST_ROLLOUT_CONFIG;
if (W <= 0) return 0;
const mRel = sumRel / W;
const vRel = W > 1 ? Math.max(0, (sumRelSq - sumRel * sumRel / W) / (W - 1)) : 0;
const damp = 1 / (1 + c.varianceShrinkK * (Math.sqrt(vRel / W) / c.shrinkRefScale));
return (gMean + mRel * damp) * c.outputScale;
}
function parseTrick(gs) {
const src = Array.isArray(gs.roundPlays) ? gs.roundPlays : (Array.isArray(gs.currentTrick) ? gs.currentTrick : []);
const out = [];
for (let i = 0; i < src.length; i++) {
const rp = src[i];
if (!rp || !Array.isArray(rp.cards) || !rp.cards.length) return null;
const seat = rp.position ? posToSeat(rp.position) : (rp.seat != null ? Number(rp.seat) : -1);
if (!Number.isInteger(seat) || seat < 0 || seat > 3) return null;
out.push({ seat, cards: rp.cards });
}
return out;
}
function fillVoids(belief, mask) {
if (!belief) return;
for (const src of [belief.voidSuits, belief.knownVoids]) {
if (!src) continue;
for (let s = 0; s < 4; s++) {
const list = Array.isArray(src) ? src[s] : (src[s] || src[POS[s]]);
if (list && list.forEach) list.forEach(u => { const b = SUIT_MAP[u]; if (b !== undefined) mask[s * 5 + b] = 1; });
}
}
}
function pickFastRolloutMove(hand, trickMoves, trickPos, seat, dealerSeat, remCards, meta, buf) {
const { isTrump: isT, effSuit: effS, power: pw } = meta;
const isDec = (seat & 1) === (dealerSeat & 1);
if (!trickPos) {
const n = fk.generateLegalLeadMoves(hand, meta, buf);
if (n <= 1) return n === 1 ? buf[0] : 0;
if (remCards <= 3 && isDec) {
let maxT = 0, maxTP = -1;
for (let i = 0; i < n; i++) { const m = buf[i], c0 = m & 63; if (isT[c0] && pw[c0] > maxTP) { maxTP = pw[c0]; maxT = m; } }
if (maxT) {
let bg = 0, bs = -1e9;
for (let i = 0; i < n; i++) {
const m = buf[i]; if (m === maxT) continue;
const c0 = m & 63, len = (m >>> 18) & 3, p = pw[c0], pt = fk.movePoints(m);
const sc = isT[c0] ? 5000 - p - pt * 10 : 2000 + len * 100 - pt * 10 - p;
if (sc > bs) { bs = sc; bg = m; }
}
if (bg) return bg;
}
}
let tc = 0;
if (isDec && remCards > 2) for (let id = 0; id < 54; id++) if (isT[id]) tc += hand[id];
const pull = isDec && remCards > 2 && tc >= Math.max(4, Math.ceil(remCards * 0.45));
let bm = buf[0], bp = -1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], c0 = m & 63, len = (m >>> 18) & 3, p = pw[c0], pt = fk.movePoints(m);
const pr = !isT[c0]
? (!pt ? (c0 % 13 === 12 ? 6e4 + len * 100 : len >= 2 ? 5e4 + len * 100 + p : 4e4 - p) : (!isDec && len === 1 ? 15e3 : 3e4) - p - pt * 2)
: (p < 7000 ? (pull ? 52e3 + (len >= 2 ? 1200 : 0) - p - pt * 2 : 2e4 - p - pt * 2) : 1e4 - p);
if (pr > bp) { bp = pr; bm = m; }
}
return bm;
}
const lead = trickMoves[0], n = fk.generateLegalFollowMoves(hand, lead, meta, buf, FAST_ROLLOUT_CONFIG.maxFollowGen);
if (n <= 1) return n === 1 ? buf[0] : 0;
const leadSuit = effS[lead & 63], leadLen = (lead >>> 18) & 3;
let winOff = 0, winMain = isT[lead & 63], winType = fk.classifyMove(lead, meta), winPow = maxPow(lead, pw), curPts = fk.movePoints(lead);
for (let i = 1; i < trickPos; i++) {
const m = trickMoves[i]; curPts += fk.movePoints(m);
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = isT[c0];
if (!cm && (winMain || effS[c0] !== leadSuit)) continue;
const cp = maxPow(m, pw);
if ((cm && !winMain) || ct > winType || (ct === winType && cp > winPow)) { winOff = i; winMain = cm; winType = ct; winPow = cp; }
}
if (((seat - trickPos + winOff) & 1) === (seat & 1)) {
const feed = trickPos === 3 || (winMain && winPow >= 7000);
let bm = buf[0], bt = feed ? -1 : 999, bps = 1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumPow(m, pw);
if (feed ? (pt > bt || (pt === bt && ps < bps)) : (pt < bt || (pt === bt && ps < bps))) { bt = pt; bps = ps; bm = m; }
}
return bm;
}
const isLast = remCards <= leadLen;
let bw = 0, bc = 1e9, ruff = false, bd = buf[0], dt = 999, dps = 1e9;
for (let i = 0; i < n; i++) {
const m = buf[i], pt = fk.movePoints(m), ps = sumPow(m, pw);
const zE = leadLen >= 2 ? (pt ? 1 : 0) : pt, dZ = leadLen >= 2 ? (dt ? 1 : 0) : dt;
if (zE < dZ || (zE === dZ && (pt < dt || (pt === dt && ps < dps)))) { dt = pt; dps = ps; bd = m; }
const ct = fk.classifyMove(m, meta); if (!ct) continue;
const c0 = m & 63, cm = isT[c0], cs = effS[c0];
if (!cm && (winMain || cs !== leadSuit)) continue;
const cp = maxPow(m, pw);
if ((cm && !winMain) || ct > winType || (ct === winType && cp > winPow)) {
const rr = cm && leadSuit !== 4 && leadLen >= 2 && ct >= 2 && cp < 9000 && curPts >= 10;
const cost = (rr ? -2000 : cm && leadSuit !== 4 ? 1e4 : 0) + cp + pt * 2;
if (cost < bc) { bc = cost; bw = m; ruff = rr; }
}
}
return (bw && (isLast || ruff || curPts >= 10 || (!isT[bw & 63] && effS[bw & 63] === leadSuit && maxPow(bw, pw) < 13) || (isT[bw & 63] && leadSuit === 4 && maxPow(bw, pw) < 7000))) ? bw : bd;
}
function runFastKernelRollout(topEvaluated, player, gs, belief, options) {
if (!Array.isArray(topEvaluated) || !topEvaluated.length || !player || !gs) return null;
const hand = player.hand;
if (!Array.isArray(hand) || !hand.length) return null;
const sp = getSeatPair(player, gs);
if (sp < 0) return null;
const mySeat = sp >>> 2, dealerSeat = sp & 3, decSide = dealerSeat & 1, mySide = mySeat & 1, myIsDef = mySide !== decSide;
const current = parseTrick(gs);
if (!current || current.length > 3) return null;
const curLen = current.length, curLeader = curLen ? current[0].seat : mySeat;
if (((curLeader + curLen) & 3) !== mySeat) return null;
const leadLen = curLen ? current[0].cards.length : 0;
for (let i = 0; i < curLen; i++) if (current[i].seat !== ((curLeader + i) & 3) || current[i].cards.length !== leadLen) return null;
const rank = gs.currentLevel != null ? gs.currentLevel : gs.trumpRank;
const meta = fk.createKernelMeta(gs.trumpSuit, rank);
const K = topEvaluated.length, opt = options || null;
const cfg = FAST_ROLLOUT_CONFIG;
const worlds = opt && Number.isInteger(opt.worlds) && opt.worlds > 0 ? opt.worlds : cfg.worlds;
const maxTricks = opt && Number.isInteger(opt.maxRolloutTricks) && opt.maxRolloutTricks > 0 ? opt.maxRolloutTricks : cfg.maxRolloutTricks;
const myCounts = new Uint8Array(54), unseenCounts = new Int16Array(54), unseenList = new Uint8Array(162);
const wHands = [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
const sHands = [new Uint8Array(54), new Uint8Array(54), new Uint8Array(54), new Uint8Array(54)];
const wBottom = new Uint8Array(54), trickMoves = new Int32Array(4), curCodes = new Int32Array(3);
const moveBuf = new Int32Array(256), voidMask = new Uint8Array(20);
const needLen = new Int16Array(4), remNeed = new Int16Array(4), remCards = new Int16Array(4);
const candMoves = new Int32Array(K), wCand = new Float64Array(K);
const sumRel = new Float64Array(K), sumRelSq = new Float64Array(K);
const scoreSums = new Float64Array(K), t1Wins = new Int32Array(K);
for (let i = 0; i < K; i++) {
const it = topEvaluated[i];
const code = fk.cardsToMoveCode(it && it.cand ? it.cand.cards : (it ? it.cards : null));
if (!code) return null;
candMoves[i] = code;
}
unseenCounts.fill(3);
const seenIds = new Map();
let valid = true;
const consume = (card, dedup) => {
const id = fk.cardToId(card);
if (id < 0 || id >= 54) { valid = false; return; }
if (dedup && card.id !== undefined) {
if (seenIds.has(card.id)) { if (seenIds.get(card.id) !== id) valid = false; return; }
seenIds.set(card.id, id);
}
if (--unseenCounts[id] < 0) valid = false;
};
const hist = Array.isArray(gs.playedHistory) ? gs.playedHistory : (Array.isArray(gs.trickHistory) ? gs.trickHistory : null);
if (hist) for (const e of hist) {
if (!e) continue;
if (Array.isArray(e.plays)) for (const p of e.plays) { if (p && Array.isArray(p.cards)) for (const c of p.cards) consume(c, true); }
else if (Array.isArray(e.cards)) for (const c of e.cards) consume(c, true);
} else if (Array.isArray(gs.playedCards)) for (const c of gs.playedCards) consume(c, true);
for (let i = 0; i < curLen; i++) {
for (const c of current[i].cards) consume(c, true);
if (!(curCodes[i] = fk.cardsToMoveCode(current[i].cards))) return null;
}
for (const c of hand) { const id = fk.cardToId(c); if (id < 0 || id >= 54) return null; myCounts[id]++; consume(c, false); }
let needBottom = 6;
if (mySeat === dealerSeat) {
const b = [gs.bottom, gs.visibleBottomCards, gs.bottomCards].find(a => Array.isArray(a) && a.length === 6);
if (b) { for (const c of b) { const id = fk.cardToId(c); if (id < 0 || id >= 54) return null; wBottom[id]++; consume(c, false); } needBottom = 0; }
}
if (!valid) return null;
let otherSum = 0;
for (let s = 0; s < 4; s++) {
if (s === mySeat) { needLen[s] = 0; continue; }
let cnt = -1;
if (gs.seatHandCounts && Number.isInteger(Number(gs.seatHandCounts[POS[s]]))) cnt = Number(gs.seatHandCounts[POS[s]]);
else if (gs.handCounts) {
const raw = Array.isArray(gs.handCounts) ? gs.handCounts[s] : gs.handCounts[POS[s]];
if (raw !== undefined && Number.isInteger(Number(raw))) cnt = Number(raw);
}
if (cnt < 0) { cnt = hand.length; for (let i = 0; i < curLen; i++) if (current[i].seat === s) cnt -= leadLen; }
if (cnt < 0) return null;
needLen[s] = cnt; otherSum += cnt;
}
let unseenTotal = 0;
for (let id = 0; id < 54; id++) {
const c = unseenCounts[id];
if (c < 0) return null;
for (let k = 0; k < c; k++) unseenList[unseenTotal++] = id;
}
if (unseenTotal !== otherSum + needBottom) return null;
fillVoids(belief, voidMask);
let seed = fnv(fnv(fnv(fnv(2166136261, mySeat), dealerSeat), curLen), unseenTotal);
for (let id = 0; id < 54; id++) if (myCounts[id]) seed = fnv(fnv(seed, id), myCounts[id]);
for (let i = 0; i < curLen; i++) seed = fnv(seed, curCodes[i]);
for (let i = 0; i < 20; i++) if (voidMask[i]) seed = fnv(seed, i + 1);
if (gs.trumpSuit) seed = fnv(seed, SUIT_MAP[gs.trumpSuit] === undefined ? 9 : SUIT_MAP[gs.trumpSuit]);
if (meta.levelIdx >= 0) seed = fnv(seed, meta.levelIdx + 17);
const rng = mulberry32(seed);
const { isTrump, effSuit, power } = meta;
const rMW = cfg.residualMasterWeight, rTW = cfg.residualTrumpWeight, rAW = cfg.residualSideAceWeight, clip = cfg.worldScoreClip;
let gMeanSum = 0;
for (let w = 0; w < worlds; w++) {
for (let i = unseenTotal - 1; i > 0; i--) {
const j = (rng() * (i + 1)) | 0, t = unseenList[i];
unseenList[i] = unseenList[j]; unseenList[j] = t;
}
for (let s = 0; s < 4; s++) {
if (s === mySeat) wHands[s].set(myCounts); else wHands[s].fill(0);
remNeed[s] = needLen[s];
}
let remB = needBottom;
if (needBottom === 6) wBottom.fill(0);
for (let i = 0; i < unseenTotal; i++) {
const cid = unseenList[i], es = effSuit[cid];
let slots = remB;
for (let s = 0; s < 4; s++) if (remNeed[s] > 0 && !voidMask[s * 5 + es]) slots += remNeed[s];
if (slots > 0) {
let pick = (rng() * slots) | 0, placed = false;
for (let s = 0; s < 4; s++) {
const rn = remNeed[s];
if (rn > 0 && !voidMask[s * 5 + es]) {
if (pick < rn) { wHands[s][cid]++; remNeed[s] = rn - 1; placed = true; break; }
pick -= rn;
}
}
if (!placed) { wBottom[cid]++; remB--; }
} else if (remB > 0) { wBottom[cid]++; remB--; }
else for (let s = 0; s < 4; s++) if (remNeed[s] > 0) { wHands[s][cid]++; remNeed[s]--; break; }
}
let wSum = 0;
for (let ci = 0; ci < K; ci++) {
const cm = candMoves[ci];
for (let s = 0; s < 4; s++) { sHands[s].set(wHands[s]); remCards[s] = s === mySeat ? hand.length : needLen[s]; }
for (let i = 0; i < curLen; i++) trickMoves[i] = curCodes[i];
fk.applyMoveInPlace(sHands[mySeat], cm);
trickMoves[curLen] = cm;
remCards[mySeat] -= (cm >>> 18) & 3;
for (let pos = curLen + 1; pos < 4; pos++) {
const seat = (curLeader + pos) & 3;
const fm = pickFastRolloutMove(sHands[seat], trickMoves, pos, seat, dealerSeat, remCards[seat], meta, moveBuf);
if (!fm) return null;
fk.applyMoveInPlace(sHands[seat], fm); trickMoves[pos] = fm; remCards[seat] -= (fm >>> 18) & 3;
}
let defPts = 0, res = fk.resolveTrickWinner(trickMoves[0], trickMoves[1], trickMoves[2], trickMoves[3], curLeader, meta);
let winner = res & 3, winDef = (winner & 1) !== decSide;
if (winDef) defPts += res >>> 2;
const t1Won = (winner & 1) === mySide;
let winMove = trickMoves[(winner - curLeader) & 3], reached = false, tc = 1;
if (remCards[mySeat] === 0) { defPts += fk.computeBottomBonus(winMove, wBottom, winDef, meta); reached = true; }
else while (tc < maxTricks && remCards[winner] > 0) {
const lead = winner;
const lm = pickFastRolloutMove(sHands[lead], trickMoves, 0, lead, dealerSeat, remCards[lead], meta, moveBuf);
if (!lm) break;
fk.applyMoveInPlace(sHands[lead], lm); trickMoves[0] = lm; remCards[lead] -= (lm >>> 18) & 3;
for (let off = 1; off < 4; off++) {
const seat = (lead + off) & 3;
const fm = pickFastRolloutMove(sHands[seat], trickMoves, off, seat, dealerSeat, remCards[seat], meta, moveBuf);
if (!fm) break;
fk.applyMoveInPlace(sHands[seat], fm); trickMoves[off] = fm; remCards[seat] -= (fm >>> 18) & 3;
}
res = fk.resolveTrickWinner(trickMoves[0], trickMoves[1], trickMoves[2], trickMoves[3], lead, meta);
winner = res & 3; winDef = (winner & 1) !== decSide;
if (winDef) defPts += res >>> 2;
winMove = trickMoves[(winner - lead) & 3]; tc++;
if (remCards[mySeat] === 0) { defPts += fk.computeBottomBonus(winMove, wBottom, winDef, meta); reached = true; break; }
}
const gain = myIsDef ? defPts : -defPts;
let raw = gain;
if (!reached) {
let md = 0, td = 0, ad = 0;
for (let s = 0; s < 4; s++) {
const sg = ((s & 1) === mySide) ? 1 : -1, h = sHands[s];
for (let id = 0; id < 54; id++) {
const cnt = h[id];
if (!cnt) continue;
if (isTrump[id]) { if (power[id] >= 7000) md += sg * cnt; else td += sg * cnt; }
else if ((id % 13) === 12) ad += sg * cnt;
}
}
raw += md * rMW + td * rTW + ad * rAW;
}
if (raw > clip) raw = clip; else if (raw < -clip) raw = -clip;
wCand[ci] = raw; wSum += raw; scoreSums[ci] += gain;
if (t1Won) t1Wins[ci]++;
}
const wMean = wSum / K;
gMeanSum += wMean;
for (let ci = 0; ci < K; ci++) { const rel = wCand[ci] - wMean; sumRel[ci] += rel; sumRelSq[ci] += rel * rel; }
}
const gMean = gMeanSum / worlds, scores = new Map();
for (let i = 0; i < K; i++) {
const avg = computeShrunkScore(gMean, sumRel[i], sumRelSq[i], worlds, cfg);
scores.set(topEvaluated[i], { totalValue: avg * worlds, trick1Wins: t1Wins[i], scoreSum: scoreSums[i], count: worlds });
}
return { worldsUsed: worlds, scores };
}
module.exports = { FAST_ROLLOUT_CONFIG, computeShrunkScore, pickFastRolloutMove, runFastKernelRollout };
