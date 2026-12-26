'use strict';
const fk = require('./fast-kernel');
const POS = Object.freeze(['top', 'left', 'bottom', 'right']);
const SUIT = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, __main__: 4, TRUMP: 4 });
function seat(p) { return Number.isInteger(p.seat) ? p.seat : POS.indexOf(p.position); }
function voidAt(belief, s, suit) {
  if (!belief) return false;
  for (const src of [belief.knownVoids, belief.voidSuits]) {
    if (!src) continue;
    const list = src[s] || src[POS[s]];
    if (list && list.forEach) { let found = false; list.forEach(v => { if ((typeof v === 'number' ? v : SUIT[v]) === suit) found = true; }); if (found) return true; }
  }
  return false;
}
// Read-only by contract: [0..19] high-power multipliers, [20..39] low-card multipliers.
// Views are local to each profile; no shared mutable scratch or hidden-card access.
function buildSoftBeliefProfile(gs, mySeat, belief, trumpSuit, trumpRank) {
  const suitPowerPenalty = new Float32Array(40), trumpRuffPenalty = new Float32Array(4);
  suitPowerPenalty.fill(1); trumpRuffPenalty.fill(1);
  const m = fk.createKernelMeta(trumpSuit ?? gs.trumpSuit, trumpRank ?? gs.currentLevel ?? gs.trumpRank);
  const seen = new Set(), moves = new Int32Array(4);
  function scan(plays) {
    if (!Array.isArray(plays) || !plays.length || !plays[0].cards || !plays[0].cards.length) return;
    const key = plays[0].cards[0].id ?? plays;
    if (seen.has(key)) return; seen.add(key); moves.fill(0);
    const first = plays[0], leadSeat = seat(first), lead = fk.cardsToMoveCode(first.cards);
    if (leadSeat < 0 || !lead) return;
    const suit = m.effSuit[lead & 63], rank = (lead & 63) % 13;
    if (leadSeat !== mySeat && suit !== 4 && rank !== 11 && rank !== 12) {
      const i = 20 + leadSeat * 5 + suit; suitPowerPenalty[i] = Math.min(1.4, suitPowerPenalty[i] * 1.15);
    }
    moves[0] = lead; let winner = leadSeat, points = fk.movePoints(lead);
    for (let i = 1; i < plays.length && i < 4; i++) {
      const p = plays[i], s = seat(p), code = fk.cardsToMoveCode(p.cards);
      if (s < 0 || !code) continue;
      const opponent = (winner & 1) !== (s & 1); let match = 0, trumps = 0;
      for (const card of p.cards) { const id = fk.cardToId(card); if (m.effSuit[id] === suit) match++; if (m.isTrump[id]) trumps++; }
      moves[i] = code;
      const next = fk.resolveTrickWinner(moves[0], moves[1], moves[2], moves[3], leadSeat, m) & 3;
      if (s !== mySeat && opponent) {
        if (points >= 10 && match === p.cards.length && next !== s) {
          const j = s * 5 + suit; suitPowerPenalty[j] = Math.max(0.20, suitPowerPenalty[j] * 0.62);
        }
        if (suit !== 4 && points >= 15 && !match && !trumps && (voidAt(belief, s, suit) || !match)) {
          trumpRuffPenalty[s] = Math.max(0.25, trumpRuffPenalty[s] * 0.65);
        }
      }
      winner = next; points += fk.movePoints(code);
    }
  }
  for (const t of gs.trickHistory || gs.playedHistory || []) scan(Array.isArray(t) ? t : t.plays);
  scan(Array.isArray(gs.currentTrick) ? gs.currentTrick : (gs.currentTrick && gs.currentTrick.plays) || gs.roundPlays);
  const strength = Math.max(0, Math.min(1, Number.isFinite(belief && belief.softBeliefStrength) ? belief.softBeliefStrength : 0.75));
  return Object.freeze({ suitPowerPenalty, trumpRuffPenalty, strength });
}
function computeCardSeatWeight(profile, s, cardId, effectiveSuit, power, hardVoidFlag) {
  if (hardVoidFlag === true) return 0;
  if (!profile || s < 0 || s > 3 || effectiveSuit < 0 || effectiveSuit > 4) return 1;
  const high = effectiveSuit === 4 ? power >= 7000 : power >= 10;
  let raw = profile.suitPowerPenalty[(high ? 0 : 20) + s * 5 + effectiveSuit];
  if (effectiveSuit === 4) raw *= profile.trumpRuffPenalty[s];
  const strength = Math.max(0, Math.min(1, profile.strength));
  const value = 1 + strength * (raw - 1);
  return Number.isFinite(value) ? Math.max(0.20, Math.min(1.50, value)) : 1;
}
module.exports = { buildSoftBeliefProfile, computeCardSeatWeight };
