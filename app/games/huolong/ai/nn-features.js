// Stage 120 Wave 1B: Public-info-only 136+60=196 dim state-action feature encoder for DouZero-style MLP
'use strict';

const fk = require('./fast-kernel');
const NN_STATE_DIM = 136;
const NN_ACTION_DIM = 60;
const NN_TOTAL_DIM = 196;
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUIT_MAP = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, TRUMP: 4, __main__: 4 });

function posToSeat(p) { return POS.indexOf(p); }
function getDealerSeat(gs) {
  if (gs && gs.bankerPosition) { const s = posToSeat(gs.bankerPosition); if (s >= 0) return s; }
  if (gs && gs.bankerSeat != null && Number.isInteger(Number(gs.bankerSeat))) return Number(gs.bankerSeat);
  if (gs && gs.dealerSeat != null && Number.isInteger(Number(gs.dealerSeat))) return Number(gs.dealerSeat);
  return 0;
}
function playSeatOf(p) {
  if (!p) return -1;
  if (p.position) { const s = posToSeat(p.position); if (s >= 0) return s; }
  if (p.seat != null && Number.isInteger(Number(p.seat))) return Number(p.seat);
  return -1;
}
function maxPowOfMove(moveCode, power) {
  const l = (moveCode >>> 18) & 3;
  let p = power[moveCode & 63];
  if (l >= 2) { const q = power[(moveCode >>> 6) & 63]; if (q > p) p = q; }
  if (l >= 3) { const q = power[(moveCode >>> 12) & 63]; if (q > p) p = q; }
  return p;
}

function encodeStateFromCounts(myCounts, playedCounts, voidMask20, mySeat, dealerSeat, handLen, curDefPts, trickPos, curTrickPts, curWinIsPartner, meta, outBuf) {
  const isTrump = meta.isTrump;
  let myTrumpCount = 0;
  for (let id = 0; id < 54; id++) {
    const mc = myCounts[id];
    outBuf[id] = mc / 3;
    outBuf[54 + id] = playedCounts[id] / 3;
    if (mc && isTrump[id]) myTrumpCount += mc;
  }
  for (let rel = 0; rel < 4; rel++) {
    const seat = (mySeat + rel) & 3;
    const dst = 108 + rel * 5;
    const src = seat * 5;
    outBuf[dst] = voidMask20[src];
    outBuf[dst + 1] = voidMask20[src + 1];
    outBuf[dst + 2] = voidMask20[src + 2];
    outBuf[dst + 3] = voidMask20[src + 3];
    outBuf[dst + 4] = voidMask20[src + 4];
  }
  const isDec = ((mySeat & 1) === (dealerSeat & 1));
  outBuf[128] = isDec ? 1 : -1;
  outBuf[129] = trickPos / 3;
  outBuf[130] = handLen / 39;
  outBuf[131] = (curDefPts - 100) / 100;
  outBuf[132] = curTrickPts / 40;
  outBuf[133] = trickPos === 0 ? 0 : (curWinIsPartner ? 1 : -1);
  outBuf[134] = trickPos === 0 ? 1 : 0;
  outBuf[135] = myTrumpCount / (handLen > 0 ? handLen : 1);
  return { isDeclarerSide: isDec, myTrumpCount };
}

function encodeStateFeatures(gs, mySeat, hand, belief, meta, outStateBuf) {
  const m = meta || fk.createKernelMeta(gs && gs.trumpSuit, gs && gs.currentLevel != null ? gs.currentLevel : (gs && gs.trumpRank));
  const { isTrump, effSuit, power } = m;
  const pts = m.points || m.cardPoints;
  const myCounts = new Uint8Array(54);
  const playedCounts = new Uint8Array(54);
  const voidMask20 = new Uint8Array(20);
  const dealerSeat = getDealerSeat(gs);
  const partnerSeat = (mySeat + 2) & 3;
  const handLen = Array.isArray(hand) ? hand.length : 0;

  if (Array.isArray(hand)) {
    for (let i = 0; i < handLen; i++) {
      const id = fk.cardToId(hand[i]);
      if (id >= 0 && id < 54 && myCounts[id] < 3) myCounts[id]++;
    }
  }

  const seenIds = new Map();
  const markPlayed = (card) => {
    const id = fk.cardToId(card);
    if (id < 0 || id >= 54) return id;
    if (card && card.id !== undefined) {
      if (seenIds.has(card.id)) return id;
      seenIds.set(card.id, 1);
    }
    if (playedCounts[id] < 3) playedCounts[id]++;
    return id;
  };

  const hist = (gs && Array.isArray(gs.trickHistory)) ? gs.trickHistory
    : ((gs && Array.isArray(gs.playedHistory)) ? gs.playedHistory : null);
  if (hist) {
    for (let i = 0; i < hist.length; i++) {
      const e = hist[i];
      if (!e) continue;
      if (Array.isArray(e.plays)) {
        const plays = e.plays;
        const f0 = plays[0] && Array.isArray(plays[0].cards) ? plays[0].cards[0] : null;
        const lId = f0 ? fk.cardToId(f0) : -1;
        const lSuit = lId >= 0 ? effSuit[lId] : -1;
        for (let j = 0; j < plays.length; j++) {
          const p = plays[j];
          if (!p || !Array.isArray(p.cards)) continue;
          const ps = playSeatOf(p);
          let hasLeadSuit = false;
          for (let k = 0; k < p.cards.length; k++) {
            const id = markPlayed(p.cards[k]);
            if (id >= 0 && effSuit[id] === lSuit) hasLeadSuit = true;
          }
          if (j > 0 && ps >= 0 && ps < 4 && lSuit >= 0 && !hasLeadSuit) voidMask20[ps * 5 + lSuit] = 1;
        }
      } else if (Array.isArray(e.cards)) {
        for (let k = 0; k < e.cards.length; k++) markPlayed(e.cards[k]);
      }
    }
  } else if (gs && Array.isArray(gs.playedCards)) {
    for (let i = 0; i < gs.playedCards.length; i++) markPlayed(gs.playedCards[i]);
  }

  if (belief) {
    for (const src of [belief.voidSuits, belief.knownVoids]) {
      if (!src) continue;
      for (let s = 0; s < 4; s++) {
        const list = Array.isArray(src) ? src[s] : (src[s] || src[POS[s]]);
        if (list && list.forEach) {
          list.forEach(u => { const b = SUIT_MAP[u]; if (b !== undefined) voidMask20[s * 5 + b] = 1; });
        }
      }
    }
  }

  const cur = (gs && Array.isArray(gs.currentTrick)) ? gs.currentTrick
    : ((gs && Array.isArray(gs.roundPlays)) ? gs.roundPlays : []);
  const trickPos = cur.length;
  let curTrickPts = 0, curWinIsPartner = false;
  let winMain = 0, winType = 0, winPow = -1, leadSuit = -1;
  if (trickPos > 0) {
    const first = cur[0] && Array.isArray(cur[0].cards) ? cur[0].cards : [];
    const lId = first.length ? fk.cardToId(first[0]) : -1;
    leadSuit = lId >= 0 ? effSuit[lId] : -1;
    let winSeat = playSeatOf(cur[0]);
    winMain = lId >= 0 ? isTrump[lId] : 0;
    const fCode = first.length <= 3 ? fk.cardsToMoveCode(first) : 0;
    winType = fCode ? fk.classifyMove(fCode, m) : first.length;
    winPow = fCode ? maxPowOfMove(fCode, power) : -1;
    for (let j = 0; j < trickPos; j++) {
      const p = cur[j];
      if (!p || !Array.isArray(p.cards)) continue;
      const ps = playSeatOf(p);
      let hasLead = false;
      for (let k = 0; k < p.cards.length; k++) {
        const id = markPlayed(p.cards[k]);
        if (id >= 0) {
          curTrickPts += pts[id];
          if (effSuit[id] === leadSuit) hasLead = true;
        }
      }
      if (j > 0 && ps >= 0 && ps < 4 && leadSuit >= 0 && !hasLead) voidMask20[ps * 5 + leadSuit] = 1;
      if (j > 0 && p.cards.length <= 3) {
        const cCode = fk.cardsToMoveCode(p.cards);
        const ct = cCode ? fk.classifyMove(cCode, m) : 0;
        const c0 = cCode & 63;
        const cMain = isTrump[c0];
        if (ct > 0 && (cMain || (!winMain && effSuit[c0] === leadSuit))) {
          const cp = maxPowOfMove(cCode, power);
          if ((cMain && !winMain) || ct > winType || (ct === winType && cp > winPow)) {
            winSeat = ps; winMain = cMain; winType = ct; winPow = cp;
          }
        }
      }
    }
    curWinIsPartner = winSeat === partnerSeat;
  }

  const curDefPts = (gs && Number.isFinite(Number(gs.idleScore))) ? Number(gs.idleScore) : 0;
  const info = encodeStateFromCounts(
    myCounts, playedCounts, voidMask20, mySeat, dealerSeat,
    handLen, curDefPts, trickPos, curTrickPts, curWinIsPartner, m, outStateBuf
  );
  return {
    trickPos,
    isDeclarerSide: info.isDeclarerSide,
    myTrumpCount: info.myTrumpCount,
    curTrickPts,
    currentWinnerIsPartner: curWinIsPartner,
    winMain,
    winType,
    winPow,
    leadSuit
  };
}

function encodeActionFromMoveCode(moveCode, ctx, meta, outBuf) {
  for (let i = 0; i < 60; i++) outBuf[i] = 0;
  if (!moveCode) return;
  const { isTrump, effSuit, power } = meta;
  const pts = meta.points || meta.cardPoints;
  const len = (moveCode >>> 18) & 3;
  const c0 = moveCode & 63;
  outBuf[c0] += 1 / 3;
  let actionPts = pts[c0], maxP = power[c0];
  if (len >= 2) {
    const c1 = (moveCode >>> 6) & 63;
    outBuf[c1] += 1 / 3;
    actionPts += pts[c1];
    if (power[c1] > maxP) maxP = power[c1];
  }
  if (len >= 3) {
    const c2 = (moveCode >>> 12) & 63;
    outBuf[c2] += 1 / 3;
    actionPts += pts[c2];
    if (power[c2] > maxP) maxP = power[c2];
  }
  const cMain = isTrump[c0];
  let beats = 0;
  if (ctx && ctx.trickPos > 0) {
    const ct = fk.classifyMove(moveCode, meta);
    const canComp = ct > 0 && (cMain || (!ctx.winMain && effSuit[c0] === ctx.leadSuit));
    const win = canComp && ((cMain && !ctx.winMain) || ct > ctx.winType || (ct === ctx.winType && maxP > ctx.winPow));
    beats = win ? 1 : -1;
  }
  outBuf[54] = len / 3;
  outBuf[55] = actionPts / 30;
  outBuf[56] = cMain ? 1 : 0;
  outBuf[57] = maxP / 100;
  outBuf[58] = beats;
  outBuf[59] = actionPts === 0 ? 1 : 0;
}

function encodeActionFeatures(playCards, ctx, meta, outActionBuf) {
  const code = Array.isArray(playCards) && playCards.length <= 3 ? fk.cardsToMoveCode(playCards) : 0;
  encodeActionFromMoveCode(code, ctx, meta, outActionBuf);
}

module.exports = {
  NN_STATE_DIM,
  NN_ACTION_DIM,
  NN_TOTAL_DIM,
  encodeStateFeatures,
  encodeActionFeatures,
  encodeStateFromCounts,
  encodeActionFromMoveCode
};
