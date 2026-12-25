// 攉龙 AI 扣底零分护栏（Stage 106）：后置保底，严格 45 选 6，按数组下标安全处理 3 副同牌
'use strict';
const { VALUE_RANK, isMainCard, getCardScore } = require('../rules');

const BOTTOM_GUARD_WEIGHTS = Object.freeze({
  ironMinTrumpCount: 16,      // 留手 39 张中主牌至少 16 张
  ironMinMasterCount: 4,      // 大王 + 小王 + 主级牌 至少 4 张
  ironMinTrumpPairs: 3,       // 主牌对子/三张组合数至少 3 组（三张算 1 组）
  ironMaxBottomPoints: 25,    // 即使满足铁桶保底，单副底牌埋分上限
  replaceCostNormalSingle: 2,
  replaceCostBreakShortVoid: 6,
  replaceCostSplitNormalPair: 12,
  replaceCostSingleAce: 22,
  replaceCostSplitAcePair: 40,
  replaceCostTrump: 999,
  savePointValuePerPoint: 1.0
});

function cardValue(card) {
  if (!card) return '';
  return card.value !== undefined && card.value !== null ? card.value : (card.rank || '');
}

function cardKey(card) {
  if (!card) return 'unknown|unknown|';
  return `${card.suit || ''}|${cardValue(card)}|${card.jokerType || ''}`;
}

function getCardPts(card) {
  if (!card) return 0;
  if (typeof card.score === 'number') return card.score;
  return getCardScore(cardValue(card)) || 0;
}

function isTrumpCard(card, trumpSuit, levelRank) {
  if (!card) return false;
  if (card.isJoker || card.jokerType === 'big' || card.jokerType === 'small') return true;
  return isMainCard(card, trumpSuit, levelRank);
}

function isMasterCard(card, trumpSuit, levelRank) {
  if (!card) return false;
  if (card.jokerType === 'big' || card.jokerType === 'small') return true;
  if (!trumpSuit || trumpSuit === 'noTrump' || trumpSuit === 'none') return false;
  return card.suit === trumpSuit && String(cardValue(card)) === String(levelRank);
}

function isAceCard(card) {
  return String(cardValue(card)) === 'A';
}

function getRankVal(card) {
  const v = cardValue(card);
  return VALUE_RANK[v] || 0;
}

function resolveWeights(override) {
  if (!override || typeof override !== 'object') return BOTTOM_GUARD_WEIGHTS;
  return { ...BOTTOM_GUARD_WEIGHTS, ...override };
}

function mapGreedyBottomToIndices(hand, greedyBottom) {
  const inBottom = new Uint8Array(hand.length);
  const byId = new Map();
  const byKey = new Map();
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c) continue;
    if (c.id !== undefined && c.id !== null && c.id !== '') {
      const idStr = String(c.id);
      if (!byId.has(idStr)) byId.set(idStr, []);
      byId.get(idStr).push(i);
    }
    const k = cardKey(c);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(i);
  }
  const claimed = [];
  for (const gc of greedyBottom) {
    if (!gc) return null;
    let found = -1;
    if (gc.id !== undefined && gc.id !== null && gc.id !== '') {
      const list = byId.get(String(gc.id));
      if (list) {
        for (const idx of list) {
          if (inBottom[idx] === 0) {
            found = idx;
            break;
          }
        }
      }
    }
    if (found === -1) {
      const list = byKey.get(cardKey(gc));
      if (list) {
        for (const idx of list) {
          if (inBottom[idx] === 0) {
            found = idx;
            break;
          }
        }
      }
    }
    if (found === -1) return null;
    inBottom[found] = 1;
    claimed.push(found);
  }
  return { inBottom, claimed };
}

function measureRemainTrumpStrength(hand, inBottom, trumpSuit, levelRank) {
  let trumpCount = 0;
  let masterCount = 0;
  const trumpGroups = new Map();
  for (let i = 0; i < hand.length; i++) {
    if (inBottom[i] !== 0) continue;
    const c = hand[i];
    if (!c || !isTrumpCard(c, trumpSuit, levelRank)) continue;
    trumpCount++;
    if (isMasterCard(c, trumpSuit, levelRank)) masterCount++;
    const k = cardKey(c);
    trumpGroups.set(k, (trumpGroups.get(k) || 0) + 1);
  }
  let trumpPairs = 0;
  for (const cnt of trumpGroups.values()) {
    if (cnt >= 2) trumpPairs += 1;
  }
  return { trumpCount, masterCount, trumpPairs };
}

function computeReplaceCost(rIdx, bIdx, hand, inBottom, trumpSuit, levelRank, weights) {
  const rc = hand[rIdx];
  const bc = hand[bIdx];
  if (!rc || isTrumpCard(rc, trumpSuit, levelRank)) return weights.replaceCostTrump;
  const rKey = cardKey(rc);
  const rSuit = rc.suit;
  const bIsSide = bc && !isTrumpCard(bc, trumpSuit, levelRank);
  const bSuit = bIsSide ? bc.suit : null;

  let sameCardCount = 0;
  let bSuitRemainCount = 0;
  for (let i = 0; i < hand.length; i++) {
    if (inBottom[i] !== 0) continue;
    const c = hand[i];
    if (!c || isTrumpCard(c, trumpSuit, levelRank)) continue;
    if (cardKey(c) === rKey) sameCardCount++;
    if (bSuit && c.suit === bSuit) bSuitRemainCount++;
  }

  let cost;
  if (isAceCard(rc)) {
    cost = sameCardCount >= 2 ? weights.replaceCostSplitAcePair : weights.replaceCostSingleAce;
  } else if (sameCardCount === 2) {
    cost = weights.replaceCostSplitNormalPair;
  } else {
    cost = weights.replaceCostNormalSingle;
    if (bSuit && bSuit !== rSuit && bSuitRemainCount === 0) {
      cost += weights.replaceCostBreakShortVoid;
    }
  }
  cost += getRankVal(rc) * 0.05;
  return cost;
}

function guardBottomCards(hand, greedyBottom, trumpSuit, levelRank, opts = {}) {
  const bottomCount = opts.bottomCount || 6;
  if (!Array.isArray(hand) || !Array.isArray(greedyBottom)) return greedyBottom;
  if (greedyBottom.length !== bottomCount || hand.length <= bottomCount) return greedyBottom;

  const mapped = mapGreedyBottomToIndices(hand, greedyBottom);
  if (!mapped) return greedyBottom;
  const { inBottom, claimed } = mapped;

  const bottomPointIdxs = [];
  let currentBottomPts = 0;
  for (const idx of claimed) {
    const pts = getCardPts(hand[idx]);
    if (pts > 0) {
      currentBottomPts += pts;
      bottomPointIdxs.push(idx);
    }
  }
  if (currentBottomPts === 0) return greedyBottom;

  const weights = resolveWeights(opts.weights);
  const strength = measureRemainTrumpStrength(hand, inBottom, trumpSuit, levelRank);
  const isIronBottom = (
    strength.trumpCount >= weights.ironMinTrumpCount &&
    strength.masterCount >= weights.ironMinMasterCount &&
    strength.trumpPairs >= weights.ironMinTrumpPairs
  );
  if (isIronBottom && currentBottomPts <= weights.ironMaxBottomPoints) return greedyBottom;

  // 同分优先救副牌单张，按分值降序处理（10/K 优先于 5）
  const remainCounts = new Map();
  for (let i = 0; i < hand.length; i++) {
    if (inBottom[i] === 0 && hand[i]) {
      const k = cardKey(hand[i]);
      remainCounts.set(k, (remainCounts.get(k) || 0) + 1);
    }
  }
  bottomPointIdxs.sort((a, b) => {
    const pa = getCardPts(hand[a]);
    const pb = getCardPts(hand[b]);
    if (pb !== pa) return pb - pa;
    const ta = isTrumpCard(hand[a], trumpSuit, levelRank) ? 1 : 0;
    const tb = isTrumpCard(hand[b], trumpSuit, levelRank) ? 1 : 0;
    if (ta !== tb) return ta - tb;
    const ca = remainCounts.get(cardKey(hand[a])) || 0;
    const cb = remainCounts.get(cardKey(hand[b])) || 0;
    return ca - cb;
  });

  let changed = false;
  for (const bIdx of bottomPointIdxs) {
    if (isIronBottom && currentBottomPts <= weights.ironMaxBottomPoints) break;
    const pts = getCardPts(hand[bIdx]);
    const saveBenefit = pts * weights.savePointValuePerPoint;
    let bestSubIdx = -1;
    let bestCost = Infinity;
    for (let rIdx = 0; rIdx < hand.length; rIdx++) {
      if (inBottom[rIdx] !== 0) continue;
      const rc = hand[rIdx];
      if (!rc) continue;
      if (isTrumpCard(rc, trumpSuit, levelRank)) continue;
      if (getCardPts(rc) > 0) continue;
      const cost = computeReplaceCost(rIdx, bIdx, hand, inBottom, trumpSuit, levelRank, weights);
      if (cost < bestCost) {
        bestCost = cost;
        bestSubIdx = rIdx;
      }
    }
    if (bestSubIdx !== -1 && saveBenefit > bestCost) {
      inBottom[bIdx] = 0;
      inBottom[bestSubIdx] = 1;
      currentBottomPts -= pts;
      changed = true;
    }
  }

  if (!changed) return greedyBottom;
  const result = [];
  for (let i = 0; i < hand.length; i++) {
    if (inBottom[i] === 1) result.push(hand[i]);
  }
  return result.length === bottomCount ? result : greedyBottom;
}

module.exports = {
  BOTTOM_GUARD_WEIGHTS,
  guardBottomCards,
  measureRemainTrumpStrength,
  computeReplaceCost
};
