// Stage 118 Wave 1A: public-info-only deterministic tempo guard (Big Joker guard + high-risk handover lead)
'use strict';

const fk = require('./fast-kernel');
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUIT_MAP = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, TRUMP: 4, __main__: 4 });

const TEMPO_GUARD_CONFIG = Object.freeze({
  enableBigJokerGuard: true,
  enableHandoverLead: true,
  minHandCards: 7,
  bigJokerMaxGuardedPts: 10,
  lowTrumpBleedOutMaxTrumps: 4,
  bigJokerSeat2Penalty0: -26,
  bigJokerSeat2Penalty5: -22,
  bigJokerSeat2Penalty10: -18,
  bigJokerSeat3Penalty0: -18,
  bigJokerSeat3Penalty5: -15,
  bigJokerSeat3Penalty10: -12,
  bigJokerSeat4Penalty0: -15,
  bigJokerSeat4Penalty5: -12,
  bigJokerSeat4Penalty10: -9,
  bigJokerAfterBigJokerPenalty: -36,
  bigJokerOverPartnerWinPenalty: -24,
  bigJokerPairSmallPtsPenalty: -16,
  handoverPartnerUntestedBonus: 4.5,
  handoverOppPlayedBossOutBonus: 4.0,
  handoverOppWeakExtraBonus: 1.5,
  handoverPartnerVoidRuffBonus: 5.5,
  handoverIntoOppVoidPenalty: -8.0,
  handoverDeclarerTrumpBonus: 3.5,
  handoverDefenderTrumpBonus: 3.0,
  handoverMinDeclarerTrumps: 4,
  handoverMinDefenderTrumps: 5
});

function posToSeat(p) { return POS.indexOf(p); }
function getDealerSeat(gs) {
  if (gs && gs.bankerPosition) { const s = posToSeat(gs.bankerPosition); if (s >= 0) return s; }
  if (gs && gs.bankerSeat != null && Number.isInteger(Number(gs.bankerSeat))) return Number(gs.bankerSeat);
  if (gs && gs.dealerSeat != null && Number.isInteger(Number(gs.dealerSeat))) return Number(gs.dealerSeat);
  return -1;
}
function playSeatOf(p) {
  if (!p) return -1;
  if (p.position) { const s = posToSeat(p.position); if (s >= 0) return s; }
  if (p.seat != null && Number.isInteger(Number(p.seat))) return Number(p.seat);
  return -1;
}
function loadVoidsFrom(src, partnerSeat, oppVoid, partnerVoid) {
  if (!src) return;
  for (let s = 0; s < 4; s++) {
    const list = Array.isArray(src) ? src[s] : (src[s] || src[POS[s]]);
    if (!list || !list.forEach) continue;
    const isPartner = s === partnerSeat;
    list.forEach(suit => {
      const b = SUIT_MAP[suit];
      if (b === undefined) return;
      if (isPartner) partnerVoid[b] = 1;
      else oppVoid[b] = 1;
    });
  }
}

function buildTempoContext(gs, mySeat, hand, belief, meta) {
  const m = meta || fk.createKernelMeta(gs && gs.trumpSuit, gs && gs.currentLevel != null ? gs.currentLevel : (gs && gs.trumpRank));
  const cardPoints = m.cardPoints || m.points;
  const { isTrump, effSuit, power } = m;
  const myCounts = new Uint8Array(54);
  const mySuitCounts = new Uint8Array(5);
  const myMaxPower = new Int16Array(5).fill(-1);
  const playedCounts = new Uint8Array(54);
  const oppLedSuit = new Uint8Array(4);
  const oppShowedWeakInSuit = new Uint8Array(4);
  const oppVoid = new Uint8Array(5);
  const partnerVoid = new Uint8Array(5);
  const unseenHigherCount = new Uint8Array(4);
  const unseenBossCount = new Uint8Array(4);

  const dealerSeat = getDealerSeat(gs);
  const partnerSeat = (mySeat + 2) & 3;
  const mySide = mySeat & 1;
  const declarerSide = dealerSeat >= 0 ? (dealerSeat & 1) : -1;
  const isDeclarerSide = declarerSide >= 0 ? (mySide === declarerSide) : false;

  let myTrumpCount = 0;
  let myBigJokerCount = 0;
  if (Array.isArray(hand)) {
    for (let i = 0; i < hand.length; i++) {
      const id = fk.cardToId(hand[i]);
      if (id < 0 || id >= 54) continue;
      myCounts[id]++;
      const es = effSuit[id];
      mySuitCounts[es]++;
      if (power[id] > myMaxPower[es]) myMaxPower[es] = power[id];
      if (isTrump[id]) myTrumpCount++;
      if (id === 53) myBigJokerCount++;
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

  let partnerLedCount = 0;
  const hist = (gs && Array.isArray(gs.trickHistory)) ? gs.trickHistory
    : ((gs && Array.isArray(gs.playedHistory)) ? gs.playedHistory : null);
  if (hist) {
    for (let i = 0; i < hist.length; i++) {
      const e = hist[i];
      if (!e) continue;
      const plays = Array.isArray(e.plays) ? e.plays : null;
      if (plays && plays.length) {
        let leadSeat = e.leadSeat != null ? Number(e.leadSeat) : (e.leader != null ? Number(e.leader) : playSeatOf(plays[0]));
        const firstCard = plays[0] && Array.isArray(plays[0].cards) ? plays[0].cards[0] : null;
        const leadId = firstCard ? fk.cardToId(firstCard) : -1;
        const leadSuit = leadId >= 0 ? effSuit[leadId] : -1;
        if (leadSeat === partnerSeat) partnerLedCount++;
        else if (leadSeat >= 0 && (leadSeat & 1) !== mySide && leadSuit >= 0 && leadSuit < 4) oppLedSuit[leadSuit] = 1;

        for (let j = 0; j < plays.length; j++) {
          const p = plays[j];
          if (!p || !Array.isArray(p.cards)) continue;
          const ps = playSeatOf(p);
          const isOpp = ps >= 0 && (ps & 1) !== mySide;
          const isPartner = ps === partnerSeat;
          let followedSuit = false;
          for (let k = 0; k < p.cards.length; k++) {
            const id = markPlayed(p.cards[k]);
            if (id < 0) continue;
            if (effSuit[id] === leadSuit) followedSuit = true;
            if (isOpp && j > 0 && leadSuit >= 0 && leadSuit < 4 && effSuit[id] === leadSuit && (id % 13) <= 9) {
              oppShowedWeakInSuit[leadSuit] = 1;
            }
          }
          if (j > 0 && leadSuit >= 0 && !followedSuit) {
            if (isOpp) oppVoid[leadSuit] = 1;
            else if (isPartner) partnerVoid[leadSuit] = 1;
          }
        }
      } else if (Array.isArray(e.cards)) {
        for (let k = 0; k < e.cards.length; k++) markPlayed(e.cards[k]);
      }
    }
  } else if (gs && Array.isArray(gs.playedCards)) {
    for (let i = 0; i < gs.playedCards.length; i++) markPlayed(gs.playedCards[i]);
  }

  // Merge belief voids (public inferred voids)
  if (belief) {
    loadVoidsFrom(belief.voidSuits, partnerSeat, oppVoid, partnerVoid);
    loadVoidsFrom(belief.knownVoids, partnerSeat, oppVoid, partnerVoid);
  }

  // Current trick analysis
  const cur = (gs && Array.isArray(gs.currentTrick)) ? gs.currentTrick
    : ((gs && Array.isArray(gs.roundPlays)) ? gs.roundPlays : []);
  const trickPos = cur.length;
  let currentTrickPoints = 0;
  let oppPlayedBigJoker = false;
  let currentWinnerIsPartner = false;
  if (trickPos > 0) {
    const first = cur[0] && Array.isArray(cur[0].cards) ? cur[0].cards : [];
    const leadId = first.length ? fk.cardToId(first[0]) : -1;
    const leadSuit = leadId >= 0 ? effSuit[leadId] : -1;
    let winSeat = playSeatOf(cur[0]);
    let winMain = leadId >= 0 ? isTrump[leadId] : 0;
    let winPow = leadId >= 0 ? power[leadId] : -1;
    let winType = first.length;
    for (let j = 0; j < trickPos; j++) {
      const p = cur[j];
      if (!p || !Array.isArray(p.cards)) continue;
      const ps = playSeatOf(p);
      const isOpp = ps >= 0 && (ps & 1) !== mySide;
      let maxP = -1, cMain = 0, cSuit = -1;
      for (let k = 0; k < p.cards.length; k++) {
        const id = markPlayed(p.cards[k]);
        if (id < 0) continue;
        currentTrickPoints += cardPoints[id];
        if (isOpp && id === 53) oppPlayedBigJoker = true;
        if (k === 0) { cMain = isTrump[id]; cSuit = effSuit[id]; }
        if (power[id] > maxP) maxP = power[id];
      }
      if (j > 0 && (cMain || (!winMain && cSuit === leadSuit))) {
        const cLen = p.cards.length;
        const cCode = cLen <= 3 ? fk.cardsToMoveCode(p.cards) : 0;
        const ct = cCode ? fk.classifyMove(cCode, m) : 0;
        if (ct > 0 && ((cMain && !winMain) || ct > winType || (ct === winType && maxP > winPow))) {
          winSeat = ps; winMain = cMain; winType = ct; winPow = maxP;
        }
      }
    }
    currentWinnerIsPartner = winSeat === partnerSeat;
  }

  // Unseen boss / higher card counts per side suit (strictly 3 - played - mine)
  let hasSafeSideBossLead = false;
  let hasAnySideSuit = false;
  let allMySideSuitsOppVoid = true;
  for (let s = 0; s < 4; s++) {
    let seenBoss = 0;
    for (let v = 12; v >= 0; v--) {
      const id = s * 13 + v;
      if (isTrump[id]) continue;
      const unseen = Math.max(0, 3 - playedCounts[id] - myCounts[id]);
      if (v === 12 || (v === 11 && seenBoss === 0)) {
        if (unseen > 0 && unseenBossCount[s] === 0) unseenBossCount[s] += unseen;
      }
      if (unseen > 0) unseenHigherCount[s] += unseen;
      seenBoss += playedCounts[id] + myCounts[id];
    }
    // Better exact top-rank unseen check for hasSafeSideBossLead & unseenBossCount
    let higherUnseen = 0;
    for (let v = 12; v >= 0; v--) {
      const id = s * 13 + v;
      if (isTrump[id]) continue;
      const rem = Math.max(0, 3 - playedCounts[id] - myCounts[id]);
      if (myCounts[id] > 0 && higherUnseen === 0) hasSafeSideBossLead = true;
      higherUnseen += rem;
    }
    unseenBossCount[s] = 0;
    for (let v = 12; v >= 10; v--) {
      const id = s * 13 + v;
      if (isTrump[id]) continue;
      const rem = Math.max(0, 3 - playedCounts[id] - myCounts[id]);
      if (rem > 0) { unseenBossCount[s] = rem; break; }
    }
    if (mySuitCounts[s] > 0) {
      hasAnySideSuit = true;
      if (!oppVoid[s]) allMySideSuitsOppVoid = false;
    }
  }
  if (!hasAnySideSuit) allMySideSuitsOppVoid = false;

  return {
    meta: { isTrump, effSuit, power, cardPoints },
    handLen: Array.isArray(hand) ? hand.length : 0,
    mySeat,
    partnerSeat,
    mySide,
    declarerSide,
    isDeclarerSide,
    myTrumpCount,
    myBigJokerCount,
    myMaxPower,
    partnerLedCount,
    oppLedSuit,
    oppShowedWeakInSuit,
    oppVoid,
    partnerVoid,
    unseenHigherCount,
    unseenBossCount,
    hasSafeSideBossLead,
    allMySideSuitsOppVoid,
    trickPos,
    currentTrickPoints,
    oppPlayedBigJoker,
    currentWinnerIsPartner
  };
}

function evaluateTempoGuardDelta(playCards, ctx) {
  const C = TEMPO_GUARD_CONFIG;
  if (!ctx || ctx.handLen < C.minHandCards || !Array.isArray(playCards) || !playCards.length) return 0;
  const { isTrump, effSuit, power, cardPoints } = ctx.meta;

  // Branch 1: Follow — Big Joker conservation guard
  if (ctx.trickPos > 0) {
    if (!C.enableBigJokerGuard) return 0;
    let bjInPlay = 0;
    for (let i = 0; i < playCards.length; i++) {
      if (fk.cardToId(playCards[i]) === 53) bjInPlay++;
    }
    if (!bjInPlay) return 0;
    if (ctx.oppPlayedBigJoker && playCards.length === 1 && bjInPlay === 1) return C.bigJokerAfterBigJokerPenalty;
    if (ctx.trickPos === 3 && ctx.currentWinnerIsPartner) return C.bigJokerOverPartnerWinPenalty;
    if (ctx.myBigJokerCount === 1 && ctx.myTrumpCount <= C.lowTrumpBleedOutMaxTrumps) return 0;
    const pts = ctx.currentTrickPoints;
    if (pts > C.bigJokerMaxGuardedPts) return 0;
    if (playCards.length >= 2) return C.bigJokerPairSmallPtsPenalty;
    if (ctx.trickPos === 1) return pts >= 10 ? C.bigJokerSeat2Penalty10 : (pts >= 5 ? C.bigJokerSeat2Penalty5 : C.bigJokerSeat2Penalty0);
    if (ctx.trickPos === 2) return pts >= 10 ? C.bigJokerSeat3Penalty10 : (pts >= 5 ? C.bigJokerSeat3Penalty5 : C.bigJokerSeat3Penalty0);
    return pts >= 10 ? C.bigJokerSeat4Penalty10 : (pts >= 5 ? C.bigJokerSeat4Penalty5 : C.bigJokerSeat4Penalty0);
  }

  // Branch 2: Lead — high-risk handover lead
  if (!C.enableHandoverLead || ctx.hasSafeSideBossLead || playCards.length !== 1) return 0;
  const id = fk.cardToId(playCards[0]);
  if (id < 0 || id >= 54 || cardPoints[id] > 0) return 0;
  const es = effSuit[id];
  if (es < 4) {
    if (ctx.oppVoid[es] && !ctx.partnerVoid[es]) return C.handoverIntoOppVoidPenalty;
    const lowCardFactor = power[id] <= ctx.myMaxPower[es] ? 1.0 : 0.7;
    const rankPrefer = (id % 13) <= 7 ? 1.0 : 0.85;
    if (ctx.partnerVoid[es] && !ctx.oppVoid[es]) return C.handoverPartnerVoidRuffBonus * rankPrefer;
    if (!ctx.partnerVoid[es] && ctx.unseenBossCount[es] > 0) {
      if (ctx.partnerLedCount === 0 && !ctx.oppLedSuit[es]) {
        return C.handoverPartnerUntestedBonus * lowCardFactor * rankPrefer;
      }
      if (ctx.oppLedSuit[es]) {
        return (C.handoverOppPlayedBossOutBonus + (ctx.oppShowedWeakInSuit[es] ? C.handoverOppWeakExtraBonus : 0)) * lowCardFactor * rankPrefer;
      }
    }
    return 0;
  }
  // Low trump handover (exclude jokers & main level card & partner void in trump)
  if (id >= 52 || isTrump[id] === 0 || power[id] >= 7000 || ctx.partnerVoid[4]) return 0;
  if (ctx.isDeclarerSide && ctx.myTrumpCount >= C.handoverMinDeclarerTrumps) return C.handoverDeclarerTrumpBonus;
  if (!ctx.isDeclarerSide && ctx.allMySideSuitsOppVoid && ctx.myTrumpCount >= C.handoverMinDefenderTrumps) return C.handoverDefenderTrumpBonus;
  return 0;
}

module.exports = { TEMPO_GUARD_CONFIG, buildTempoContext, evaluateTempoGuardDelta };
