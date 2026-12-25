// 攉龙 AI 安全领出模块（Stage 103）：空墩副牌单张/对子的绝顶兑现、避敌绝门与对家绝门助攻
'use strict';
const { isMainCard, getCardScore, getCardPower, getPlayType } = require('../rules');
const { SEAT_TURN_ORDER, getPartnerPos } = require('./card-utils');

const SAFE_LEAD_WEIGHTS = Object.freeze({
  masterCashoutBase: 10,
  masterCashoutPairBonus: 4,
  masterCashoutScoreWeight: 0.6,
  enemyVoidPenaltyBase: 8,
  enemyVoidScorePenalty: 1.0,
  enemyVoidHighCardPenalty: 6,
  enemyVoidBeliefWeight: 6,
  partnerVoidAssistBonus: 9,
  partnerVoidPairBonus: 3,
  partnerVoidNoScoreBonus: 3,
  partnerVoidHighCardPenalty: 6,
  partnerVoidLowTrumpMax: 4
});

function isVoidInSet(voidMap, key, suit) {
  if (!voidMap || key === undefined || key === null) return false;
  const entry = voidMap[key];
  if (!entry) return false;
  if (entry instanceof Set) return entry.has(suit);
  if (Array.isArray(entry)) return entry.includes(suit);
  if (typeof entry === 'object') return !!entry[suit];
  return false;
}

function getBeliefVoidProb(belief, seatIdx, pos, suit) {
  if (!belief || !belief.voidProb) return 0;
  const entry = belief.voidProb[seatIdx] !== undefined ? belief.voidProb[seatIdx] : belief.voidProb[pos];
  if (!entry) return 0;
  const raw = Number(entry[suit]);
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(1, raw));
}

function isSideSuitMaster(cards, suit, trumpSuit, currentLevel, memory, beatInfo) {
  if (beatInfo && beatInfo.isMasterCard === true) return true;
  if (beatInfo && beatInfo.isMasterCard === false) return false;
  const unknownSuit = memory && memory.unknownByBucket && Array.isArray(memory.unknownByBucket[suit])
    ? memory.unknownByBucket[suit]
    : null;
  if (!unknownSuit) return false;
  const myPower = getCardPower(cards[0], trumpSuit, currentLevel);
  if (cards.length === 1) {
    return !unknownSuit.some(u => u && getCardPower(u, trumpSuit, currentLevel) > myPower);
  }
  // 对子：仅当场外同门更大牌力不存在相同点数成对（>=2张）时视为绝顶对子
  const higherCounts = new Map();
  for (const u of unknownSuit) {
    if (!u) continue;
    const p = getCardPower(u, trumpSuit, currentLevel);
    if (p > myPower) {
      higherCounts.set(u.value, (higherCounts.get(u.value) || 0) + 1);
    }
  }
  for (const cnt of higherCounts.values()) {
    if (cnt >= 2) return false;
  }
  return true;
}

function scoreSafeLead(ctx) {
  if (!ctx || !Array.isArray(ctx.cards)) return 0;
  const roundPlays = ctx.roundPlays || (ctx.gs && ctx.gs.roundPlays) || [];
  // 仅空墩（领出）生效
  if (Array.isArray(roundPlays) && roundPlays.length > 0) return 0;

  const cards = ctx.cards;
  // 仅单张或对子生效（排除三张及多组甩牌）
  if (cards.length !== 1 && cards.length !== 2) return 0;

  const gs = ctx.gs || {};
  const trumpSuit = ctx.trumpSuit !== undefined ? ctx.trumpSuit : gs.trumpSuit;
  const currentLevel = ctx.currentLevel !== undefined ? ctx.currentLevel : gs.currentLevel;

  // 甩牌或非标准单张/对子直接返回 0
  if (cards.length === 2) {
    const c0 = cards[0];
    const c1 = cards[1];
    if (!c0 || !c1 || c0.suit !== c1.suit || c0.value !== c1.value) return 0;
    if (getPlayType(cards) !== 2) return 0;
  }

  // 主牌直接返回 0
  const suit = cards[0] && cards[0].suit;
  if (!suit || suit === '__main__') return 0;
  if (cards.some(c => !c || isMainCard(c, trumpSuit, currentLevel) || c.suit !== suit)) return 0;

  const W = ctx.weights || SAFE_LEAD_WEIGHTS;
  const memory = ctx.memory || {};
  const belief = ctx.belief || null;
  const beatInfo = ctx.beatInfo || null;
  const isPair = cards.length === 2;
  const cardScore = cards.reduce((s, c) => s + getCardScore(c.value), 0);
  const hasHighSide = cards.some(c => c.value === 'A' || c.value === 'K');
  const hasAce = cards.some(c => c.value === 'A');

  const myPos = (ctx.player && ctx.player.position) || ctx.position || null;
  const mySeat = Number.isInteger(ctx.mySeat) && ctx.mySeat >= 0
    ? ctx.mySeat
    : (myPos ? SEAT_TURN_ORDER.indexOf(myPos) : -1);
  const partnerPos = myPos ? getPartnerPos(myPos) : (mySeat >= 0 ? SEAT_TURN_ORDER[(mySeat + 2) % 4] : null);
  const partnerSeat = mySeat >= 0 ? (mySeat + 2) % 4 : (partnerPos ? SEAT_TURN_ORDER.indexOf(partnerPos) : -1);

  const oppPositions = [];
  for (let i = 0; i < SEAT_TURN_ORDER.length; i++) {
    const pos = SEAT_TURN_ORDER[i];
    if (pos !== myPos && pos !== partnerPos) oppPositions.push({ seat: i, pos });
  }

  const unknownMain = memory.unknownByBucket && Array.isArray(memory.unknownByBucket.__main__)
    ? memory.unknownByBucket.__main__
    : null;
  const remUnknownTrumps = ctx.remUnknownTrumps !== undefined
    ? Number(ctx.remUnknownTrumps)
    : (unknownMain ? unknownMain.length : 1);

  const knownVoidHits = beatInfo && Array.isArray(beatInfo.knownVoidHits) ? beatInfo.knownVoidHits : [];
  let enemyKnownVoid = knownVoidHits.some(hit => hit !== partnerPos && hit !== partnerSeat);
  let maxEnemyVoidProb = 0;
  for (const opp of oppPositions) {
    if (
      isVoidInSet(memory.knownVoids, opp.pos, suit) ||
      isVoidInSet(memory.knownVoids, opp.seat, suit) ||
      (belief && (isVoidInSet(belief.knownVoids, opp.seat, suit) || isVoidInSet(belief.knownVoids, opp.pos, suit)))
    ) {
      enemyKnownVoid = true;
    }
    const prob = getBeliefVoidProb(belief, opp.seat, opp.pos, suit);
    if (prob > maxEnemyVoidProb) maxEnemyVoidProb = prob;
  }

  const partnerKnownVoid = Boolean(
    isVoidInSet(memory.knownVoids, partnerPos, suit) ||
    isVoidInSet(memory.knownVoids, partnerSeat, suit) ||
    (belief && (isVoidInSet(belief.knownVoids, partnerSeat, suit) || isVoidInSet(belief.knownVoids, partnerPos, suit)))
  );

  const isMaster = isSideSuitMaster(cards, suit, trumpSuit, currentLevel, memory, beatInfo);
  const trumpCountInHand = Number.isFinite(Number(ctx.trumpCountInHand)) ? Number(ctx.trumpCountInHand) : 0;

  let delta = 0;

  // 1) 绝顶兑现：对手未已知绝门（或场外已无主牌）时兑现副牌绝顶单张/对子
  if (isMaster && (!enemyKnownVoid || remUnknownTrumps <= 0)) {
    delta += W.masterCashoutBase + (isPair ? W.masterCashoutPairBonus : 0) + cardScore * W.masterCashoutScoreWeight;
  }

  // 2) 避敌绝门：场外仍有主牌时，对对手已知绝门或高概率断门进行惩罚
  if (remUnknownTrumps > 0) {
    if (enemyKnownVoid) {
      delta -= W.enemyVoidPenaltyBase + cardScore * W.enemyVoidScorePenalty + (hasHighSide ? W.enemyVoidHighCardPenalty : 0);
    } else if (maxEnemyVoidProb >= 0.5) {
      delta -= maxEnemyVoidProb * W.enemyVoidBeliefWeight + (cardScore > 0 ? maxEnemyVoidProb * cardScore * 0.4 : 0);
    }
  }

  // 3) 对家绝门助攻：对家绝门、对手无已知绝门且自身主牌较少时，送低分/无分副牌助攻对家毙牌
  if (partnerKnownVoid && !enemyKnownVoid && remUnknownTrumps > 0 && trumpCountInHand <= W.partnerVoidLowTrumpMax) {
    const lowScoreMax = isPair ? 10 : 5;
    if (!hasAce && cardScore <= lowScoreMax) {
      delta += W.partnerVoidAssistBonus + (isPair ? W.partnerVoidPairBonus : 0) + (cardScore === 0 ? W.partnerVoidNoScoreBonus : 0);
    } else if (hasAce) {
      delta -= W.partnerVoidHighCardPenalty;
    }
  }

  return delta;
}

module.exports = {
  SAFE_LEAD_WEIGHTS,
  scoreSafeLead
};
