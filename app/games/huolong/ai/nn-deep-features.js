// Stage 124: public information only; the integer overload shares this exact layout.
'use strict';
const fk = require('./fast-kernel');
const DEEP_STATE_DIM = 224, DEEP_ACTION_DIM = 96, DEEP_TOTAL_DIM = 320;
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUITS = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, TRUMP: 4, __main__: 4 });
function createDeepFeatureScratch() {
  return { myCounts: new Uint8Array(54), playedCounts: new Uint8Array(54), curCounts: new Uint8Array(54),
    voids: new Uint8Array(20), bottomCounts: new Uint8Array(54), suitCounts: new Uint8Array(5),
    actionCounts: new Uint8Array(54), afterCounts: new Uint8Array(5), afterPairs: new Uint8Array(5),
    afterSingles: new Uint8Array(5), mySeat: 0, dealerSeat: 0, handLen: 0, curDefPts: 0,
    trickPos: 0, leadSuit: -1, leadLen: 0, winSeat: -1, winMain: 0, winType: 0, winPow: 0 };
}
function playSeat(p) {
  if (p && Number.isInteger(p.seat)) return p.seat;
  return p ? POS.indexOf(p.position) : -1;
}
function movePower(code, meta) {
  let v = meta.power[code & 63];
  for (let i = 1; i < fk.moveLen(code); i++) v = Math.max(v, meta.power[(code >>> (6 * i)) & 63]);
  return v;
}
function beats(code, c, meta) {
  const type = fk.classifyMove(code, meta), id = code & 63;
  return type > 0 && (meta.isTrump[id] || (!c.winMain && meta.effSuit[id] === c.leadSuit)) &&
    ((meta.isTrump[id] && !c.winMain) || type > c.winType || (type === c.winType && movePower(code, meta) > c.winPow));
}
function encodeDeepStateFromCounts(c, meta, out) {
  out.fill(0); c.suitCounts.fill(0);
  let myPts = 0, unseenPts = 0, curPts = 0, unseenTrump = 0;
  for (let id = 0; id < 54; id++) {
    const n = c.myCounts[id], s = meta.effSuit[id];
    const u = Math.max(0, 3 - n - c.playedCounts[id] - c.bottomCounts[id]);
    out[id] = n / 3; out[54 + id] = c.playedCounts[id] / 3; out[108 + id] = c.curCounts[id] / 3;
    c.suitCounts[s] += n;
    const b = 182 + s * 4;
    out[b] += n / 15; out[b + 1] += Math.floor(n / 2) / 5; out[b + 2] += (n === 3 ? 1 : 0) / 3;
    out[b + 3] += Math.max(0, 3 - c.playedCounts[id]) / 36;
    myPts += n * meta.points[id]; unseenPts += u * meta.points[id];
    curPts += c.curCounts[id] * meta.points[id]; if (s === 4) unseenTrump += u;
  }
  for (let rel = 0; rel < 4; rel++) for (let s = 0; s < 5; s++) out[162 + rel * 5 + s] = c.voids[((c.mySeat + rel) & 3) * 5 + s] ? 1 : 0;
  out[202] = (c.mySeat & 1) === (c.dealerSeat & 1) ? 1 : -1;
  out[203] = ((c.dealerSeat - c.mySeat + 4) & 3) / 3;
  out[204 + c.trickPos] = 1; if (c.leadSuit >= 0) out[208 + c.leadSuit] = 1;
  out[213] = c.leadLen / 3; out[214] = c.handLen / 39; out[215] = (c.curDefPts - 100) / 100;
  out[216] = unseenPts / 300; out[217] = myPts / 100; out[218] = curPts / 45;
  c.winnerIsPartner = c.winSeat === ((c.mySeat + 2) & 3);
  out[219] = c.trickPos ? (c.winnerIsPartner ? 1 : -1) : 0;
  out[220] = c.trickPos ? c.winPow / 100 : 0;
  out[221] = c.suitCounts[4] / Math.max(1, c.handLen); out[222] = unseenTrump / 48;
  out[223] = Math.min(c.curDefPts, 300) / 300; c.myPts = myPts;
  return c;
}
function encodeDeepState(gs, mySeat, hand, belief, meta, out) {
  const m = meta || fk.createKernelMeta(gs.trumpSuit, gs.currentLevel ?? gs.trumpRank);
  const c = createDeepFeatureScratch(); c.mySeat = mySeat; c.handLen = hand.length;
  const ds = POS.indexOf(gs.bankerPosition);
  c.dealerSeat = ds >= 0 ? ds : (gs.bankerSeat ?? gs.dealerSeat ?? 0);
  fk.cardsToCounts(hand, c.myCounts); c.curDefPts = Number(gs.idleScore) || 0;
  // Never inspect hands or a non-dealer's bottom, including getters/proxies.
  if (mySeat === c.dealerSeat) fk.cardsToCounts(gs.bottomCards || gs.visibleBottomCards || [], c.bottomCounts);
  const cur = Array.isArray(gs.currentTrick) ? gs.currentTrick : (gs.currentTrick && gs.currentTrick.plays) || gs.roundPlays || [];
  const seen = new Set(), seenObjects = new Set();
  function mark(card) {
    const id = fk.cardToId(card); if (id < 0) return;
    if (card.id != null) { if (seen.has(card.id)) return; seen.add(card.id); }
    else { if (seenObjects.has(card)) return; seenObjects.add(card); }
    c.playedCounts[id]++;
  }
  function publicPlays(plays, current) {
    if (!plays.length) return;
    const lead = fk.cardsToMoveCode(plays[0].cards), ls = m.effSuit[lead & 63];
    if (current) { c.leadSuit = ls; c.leadLen = fk.moveLen(lead); }
    let winner = -1;
    for (let i = 0; i < plays.length; i++) {
      const p = plays[i], code = fk.cardsToMoveCode(p.cards); let match = 0;
      for (const card of p.cards) {
        mark(card); const id = fk.cardToId(card);
        if (id >= 0) { if (current) c.curCounts[id]++; if (m.effSuit[id] === ls) match++; }
      }
      const s = playSeat(p);
      if (i && s >= 0 && match < p.cards.length) c.voids[s * 5 + ls] = 1;
      if (current && (!i || beats(code, c, m))) {
        winner = s; c.winMain = m.isTrump[code & 63]; c.winType = fk.classifyMove(code, m); c.winPow = movePower(code, m);
      }
    }
    if (current) c.winSeat = winner;
  }
  for (const entry of gs.trickHistory || gs.playedHistory || []) {
    if (entry.plays) publicPlays(entry.plays, false);
    else for (const card of entry.cards || []) mark(card);
  }
  if (!gs.trickHistory && !gs.playedHistory) for (const card of gs.playedCards || []) mark(card);
  publicPlays(cur, true); c.trickPos = cur.length;
  for (const src of belief ? [belief.knownVoids, belief.voidSuits] : []) {
    if (!src) continue;
    for (let s = 0; s < 4; s++) {
      const list = src[s] || src[POS[s]];
      if (list && list.forEach) list.forEach(u => { const b = typeof u === 'number' ? u : SUITS[u]; if (b >= 0 && b < 5) c.voids[s * 5 + b] = 1; });
    }
  }
  return encodeDeepStateFromCounts(c, m, out);
}
function encodeDeepActionCode(code, c, m, out) {
  out.fill(0); const a = c.actionCounts; a.fill(0);
  c.afterCounts.fill(0); c.afterPairs.fill(0); c.afterSingles.fill(0);
  const n = fk.moveLen(code), type = fk.classifyMove(code, m), s0 = m.effSuit[code & 63];
  let pts = 0, maxP = -Infinity, minP = Infinity, mixed = false;
  for (let i = 0; i < n; i++) {
    const id = (code >>> (6 * i)) & 63; a[id]++; out[id] += 1 / 3;
    pts += m.points[id]; maxP = Math.max(maxP, m.power[id]); minP = Math.min(minP, m.power[id]);
    if (m.effSuit[id] !== s0) mixed = true;
  }
  if (!mixed) out[54 + s0] = 1;
  if (type) out[58 + type] = 1;
  out[62] = pts / 30; out[63] = pts === 0 ? 1 : 0; out[64] = !mixed && s0 === 4 ? 1 : 0;
  out[65] = mixed ? 1 : 0; out[66] = maxP / 100; out[67] = minP / 100;
  const win = c.trickPos > 0 && beats(code, c, m);
  out[68] = win ? 1 : 0; out[69] = win && s0 === 4 && c.leadSuit !== 4 ? 1 : 0;
  let boss = type > 0 && !mixed, pair = false, triple = false, afterPts = 0;
  for (let id = 0; id < 54; id++) {
    const old = c.myCounts[id], rest = old - a[id], s = m.effSuit[id];
    if (a[id] && old >= 2 && rest === 1) pair = true;
    if (a[id] && old === 3 && rest > 0) triple = true;
    c.afterCounts[s] += rest; c.afterPairs[s] += Math.floor(rest / 2); c.afterSingles[s] += rest === 1 ? 1 : 0;
    afterPts += rest * m.points[id];
    if (s === s0 && m.power[id] > maxP && 3 - c.playedCounts[id] - old - c.bottomCounts[id] >= n) boss = false;
  }
  out[70] = boss ? 1 : 0; out[71] = pair ? 1 : 0; out[72] = triple ? 1 : 0;
  for (let s = 0; s < 5; s++) if (c.suitCounts[s] && !c.afterCounts[s]) out[73] = 1;
  out[74] = c.trickPos && c.winnerIsPartner && !win ? pts / 30 : 0;
  out[75] = c.trickPos && !c.winnerIsPartner && !win ? pts / 30 : 0;
  if (!c.trickPos && !mixed) {
    out[76] = c.voids[((c.mySeat + 1) & 3) * 5 + s0] || c.voids[((c.mySeat + 3) & 3) * 5 + s0] ? 1 : 0;
    out[77] = c.voids[((c.mySeat + 2) & 3) * 5 + s0] ? 1 : 0;
  }
  for (let s = 0; s < 5; s++) { out[78 + s] = c.afterCounts[s] / 15; out[83 + s] = c.afterPairs[s] / 5; out[88 + s] = c.afterSingles[s] / 10; }
  out[93] = c.afterCounts[4] / Math.max(1, c.handLen - n); out[94] = afterPts / Math.max(1, c.myPts);
  out[95] = c.trickPos === 0 ? 1 : 0;
  return out;
}
function encodeDeepAction(cards, ctx, meta, out) { return encodeDeepActionCode(fk.cardsToMoveCode(cards), ctx, meta, out); }
module.exports = { DEEP_STATE_DIM, DEEP_ACTION_DIM, DEEP_TOTAL_DIM, encodeDeepState, encodeDeepAction,
  createDeepFeatureScratch, encodeDeepStateFromCounts, encodeDeepActionCode, movePower, beats };
