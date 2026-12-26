'use strict';
const fk = require('./fast-kernel');

const SMART_BELIEF_DEFAULTS = Object.freeze({
  bottomPriorStrength: 0.85,
  bidTrumpBoost: 1.22,
  voidSuitMultiplier: 1.65,
  minBottomWeight: 0.05,
  maxBottomWeight: 2.60,
  minSeatWeight: 0.20,
  maxSeatWeight: 1.60
});

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function computeBottomCardWeightById(cid, meta, declarerVoidMask, bottomPriorStrength) {
  const s = clamp(Number.isFinite(bottomPriorStrength) ? bottomPriorStrength : SMART_BELIEF_DEFAULTS.bottomPriorStrength, 0, 1);
  if (s <= 0) return 1.0;
  const pw = meta.power[cid];
  const tr = meta.isTrump[cid];
  const es = meta.effSuit[cid];
  let base;
  if (pw >= 7000) base = 0.05;
  else if (tr) base = 0.18;
  else {
    const v = cid % 13;
    if (v === 12) base = 0.32;
    else if (v === 11) base = 0.78;
    else if (v === 8 || v === 3) base = 1.15;
    else base = 1.55;
  }
  if (!tr && es < 4 && declarerVoidMask && declarerVoidMask[es]) {
    base *= SMART_BELIEF_DEFAULTS.voidSuitMultiplier;
  }
  const interp = 1.0 + s * (base - 1.0);
  return clamp(interp, SMART_BELIEF_DEFAULTS.minBottomWeight, SMART_BELIEF_DEFAULTS.maxBottomWeight);
}

function computeBottomCardWeight(card, trumpSuit, trumpRank, declarerPublicVoids, bottomPriorStrength) {
  const meta = (card && card._meta) || fk.createKernelMeta(trumpSuit, trumpRank);
  const cid = typeof card === 'number' ? card : fk.cardToId(card);
  if (cid < 0 || cid >= 54) return 1.0;
  let voidArr = null;
  if (declarerPublicVoids) {
    if (Array.isArray(declarerPublicVoids) || ArrayBuffer.isView(declarerPublicVoids)) {
      voidArr = declarerPublicVoids;
    } else {
      voidArr = [
        !!declarerPublicVoids.spade,
        !!declarerPublicVoids.heart,
        !!declarerPublicVoids.diamond,
        !!declarerPublicVoids.club
      ];
    }
  }
  return computeBottomCardWeightById(cid, meta, voidArr, bottomPriorStrength);
}

function detectPublicBidderSeat(gs) {
  if (!gs) return -1;
  if (Number.isInteger(gs.trumpBidderSeat) && gs.trumpBidderSeat >= 0 && gs.trumpBidderSeat < 4) return gs.trumpBidderSeat;
  if (Number.isInteger(gs.bidderSeat) && gs.bidderSeat >= 0 && gs.bidderSeat < 4) return gs.bidderSeat;
  return -1;
}

function applyBidTrumpAffinity(baseWeight, seat, bidderSeat, effSuit, bidTrumpBoost) {
  let w = baseWeight;
  if (seat === bidderSeat && effSuit === 4) {
    w *= Number.isFinite(bidTrumpBoost) ? bidTrumpBoost : SMART_BELIEF_DEFAULTS.bidTrumpBoost;
  }
  return clamp(w, SMART_BELIEF_DEFAULTS.minSeatWeight, SMART_BELIEF_DEFAULTS.maxSeatWeight);
}

function sampleWeightedBottom(unknownPool, bottomCount, weights, rng) {
  const total = unknownPool.length;
  const k = Math.min(Math.max(0, bottomCount | 0), total);
  const used = new Uint8Array(total);
  const bottomIndices = [];
  const bottomCards = [];
  for (let pick = 0; pick < k; pick++) {
    let sum = 0;
    for (let i = 0; i < total; i++) {
      if (!used[i]) {
        const w = weights[i] > 0 ? weights[i] : SMART_BELIEF_DEFAULTS.minBottomWeight;
        sum += w;
      }
    }
    let r = rng() * sum;
    let chosen = -1;
    for (let i = 0; i < total; i++) {
      if (!used[i]) {
        const w = weights[i] > 0 ? weights[i] : SMART_BELIEF_DEFAULTS.minBottomWeight;
        chosen = i;
        r -= w;
        if (r <= 0) break;
      }
    }
    if (chosen < 0) break;
    used[chosen] = 1;
    bottomIndices.push(chosen);
    bottomCards.push(unknownPool[chosen]);
  }
  const remainingIndices = [];
  for (let i = 0; i < total; i++) if (!used[i]) remainingIndices.push(i);
  return { bottomIndices, bottomCards, remainingIndices };
}

module.exports = {
  SMART_BELIEF_DEFAULTS,
  computeBottomCardWeight,
  computeBottomCardWeightById,
  detectPublicBidderSeat,
  applyBidTrumpAffinity,
  sampleWeightedBottom
};
