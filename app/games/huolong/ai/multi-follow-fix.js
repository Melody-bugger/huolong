// 攉龙 AI 多张跟牌修复（Stage 108）：候选池注入 0 分合法组合 + 逃分重罚 + 高分副对主毙激励
'use strict';
const { VALUE_RANK, isMainCard, getCardScore, getPlayType } = require('../rules');

const MULTI_FOLLOW_FIX_WEIGHTS = Object.freeze({
  lastSeatDumpPenaltyPerPoint: -2.0,
  midSeatSloughPenaltyPerPoint: -2.0,
  midSeatFollowPenaltyPerPoint: -1.0,
  highLeadMultiplier: 1.15,
  pairRuffMinTablePoints: 20,
  pairRuffBonusPerPoint: 0.8,
  pairRuffBonusCap: 28,
  pairRuffMasterPairPenalty: -28,
  pairRuffTrumpPointsPenaltyPerPoint: -0.6
});

const cardVal = (c) => (!c ? '' : (c.value !== undefined && c.value !== null ? c.value : (c.rank || '')));
const cardPts = (c) => (!c ? 0 : (typeof c.score === 'number' ? c.score : (getCardScore(cardVal(c)) || 0)));
const isTrump = (c, ts, lr) => !!(c && (c.isJoker || c.jokerType === 'big' || c.jokerType === 'small' || isMainCard(c, ts, lr)));
const isJoker = (c) => !!(c && (c.isJoker || c.jokerType === 'big' || c.jokerType === 'small'));
const cardKey = (c) => `${c.suit || ''}|${cardVal(c)}|${c.jokerType || ''}`;
const rankVal = (c) => VALUE_RANK[cardVal(c)] || 0;
const resolveWeights = (o) => (!o || typeof o !== 'object' ? MULTI_FOLLOW_FIX_WEIGHTS : { ...MULTI_FOLLOW_FIX_WEIGHTS, ...o });

function groupIndicesByKey(hand, idxs) {
  const map = new Map();
  for (const idx of idxs) {
    const k = cardKey(hand[idx]);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(idx);
  }
  return map;
}

function isValidFollowSelection(selectedCards, hand, leadCards, trumpSuit, levelRank) {
  if (!Array.isArray(selectedCards) || !Array.isArray(leadCards)) return false;
  const need = Math.min(leadCards.length, hand.length);
  if (selectedCards.length !== need) return false;
  // 校验为手牌多重集合子集（按 id 优先，否则按 key 认领唯一未占用下标）
  const used = new Uint8Array(hand.length);
  for (const sc of selectedCards) {
    let found = -1;
    if (sc && sc.id !== undefined && sc.id !== null && sc.id !== '') {
      for (let i = 0; i < hand.length; i++) {
        if (used[i] === 0 && hand[i] && hand[i].id === sc.id) { found = i; break; }
      }
    }
    if (found === -1 && sc) {
      const k = cardKey(sc);
      for (let i = 0; i < hand.length; i++) {
        if (used[i] === 0 && hand[i] && cardKey(hand[i]) === k) { found = i; break; }
      }
    }
    if (found === -1) return false;
    used[found] = 1;
  }
  const leadIsTrump = isTrump(leadCards[0], trumpSuit, levelRank);
  const leadSuit = leadIsTrump ? '__main__' : leadCards[0].suit;
  const bucketOf = (c) => isTrump(c, trumpSuit, levelRank) ? '__main__' : c.suit;
  const sameIdxs = [];
  for (let i = 0; i < hand.length; i++) {
    if (hand[i] && bucketOf(hand[i]) === leadSuit) sameIdxs.push(i);
  }
  const selSame = selectedCards.filter(c => bucketOf(c) === leadSuit);
  const expectedSame = Math.min(need, sameIdxs.length);
  if (selSame.length !== expectedSame) return false;
  // 强制跟对 / 跟三张
  if (sameIdxs.length >= need) {
    const leadType = getPlayType(leadCards);
    const sameGroups = groupIndicesByKey(hand, sameIdxs);
    let hasTriple = false;
    let hasPair = false;
    for (const g of sameGroups.values()) {
      if (g.length >= 3) hasTriple = true;
      if (g.length >= 2) hasPair = true;
    }
    const selGroups = new Map();
    for (const c of selSame) {
      const k = cardKey(c);
      selGroups.set(k, (selGroups.get(k) || 0) + 1);
    }
    if (leadCards.length === 2 && leadType === 2 && hasPair) {
      return [...selGroups.values()].some(v => v >= 2);
    }
    if (leadCards.length === 3 && leadType === 3) {
      if (hasTriple) return [...selGroups.values()].some(v => v >= 3);
      if (hasPair) return [...selGroups.values()].some(v => v >= 2);
    }
  }
  return true;
}

function playSignature(cards) {
  return cards.map((c, idx) => (c && c.id) ? String(c.id) : `${cardKey(c)}#${idx}`).sort().join(',');
}

function injectMinPointMultiCandidates(candidates, hand, trick, ctx = {}) {
  if (!Array.isArray(candidates) || !Array.isArray(hand) || !Array.isArray(trick)) return candidates;
  if (trick.length === 0) return candidates;
  const leadCards = ctx.leadCards || (trick[0] && trick[0].cards);
  if (!Array.isArray(leadCards) || leadCards.length < 2) return candidates;
  if (ctx.currentWinnerIsPartner) return candidates;

  const trumpSuit = ctx.trumpSuit;
  const levelRank = ctx.levelRank;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadIsTrump = isTrump(leadCards[0], trumpSuit, levelRank);
  const leadSuit = leadIsTrump ? '__main__' : leadCards[0].suit;
  const bucketOf = (c) => isTrump(c, trumpSuit, levelRank) ? '__main__' : c.suit;

  const sameSuitIdxs = [];
  const otherSideIdxs = [];
  const otherTrumpIdxs = [];
  for (let i = 0; i < hand.length; i++) {
    const c = hand[i];
    if (!c) continue;
    const b = bucketOf(c);
    if (b === leadSuit) sameSuitIdxs.push(i);
    else if (b === '__main__') otherTrumpIdxs.push(i);
    else otherSideIdxs.push(i);
  }

  const allCounts = groupIndicesByKey(hand, hand.map((_, i) => i));
  const suitCnt = new Map();
  for (const i of otherSideIdxs) suitCnt.set(hand[i].suit, (suitCnt.get(hand[i].suit) || 0) + 1);
  const byPtRank = (a, b) => cardPts(hand[a]) - cardPts(hand[b]) || rankVal(hand[a]) - rankVal(hand[b]);
  const byGroupPtRank = (a, b) => cardPts(hand[a[0]]) - cardPts(hand[b[0]]) || rankVal(hand[a[0]]) - rankVal(hand[b[0]]);
  const isPairIdx = (i) => ((allCounts.get(cardKey(hand[i])) || []).length >= 2 ? 1 : 0);
  const isAceIdx = (i) => (cardVal(hand[i]) === 'A' ? 1 : 0);
  const proposed = [];
  if (sameSuitIdxs.length >= needCount) {
    const leadType = getPlayType(leadCards);
    const sameGroups = [...groupIndicesByKey(hand, sameSuitIdxs).values()];
    const pairs = sameGroups.filter(g => g.length >= 2).sort(byGroupPtRank);
    const triples = sameGroups.filter(g => g.length >= 3).sort(byGroupPtRank);
    if (leadCards.length === 2 && leadType === 2 && pairs.length > 0) proposed.push([pairs[0][0], pairs[0][1]]);
    else if (leadCards.length === 3 && leadType === 3 && triples.length > 0) proposed.push([triples[0][0], triples[0][1], triples[0][2]]);
    else if (leadCards.length === 3 && leadType === 3 && pairs.length > 0) {
      const pSet = new Set([pairs[0][0], pairs[0][1]]);
      const rest = sameSuitIdxs.filter(i => !pSet.has(i)).sort(byPtRank);
      if (rest.length > 0) proposed.push([pairs[0][0], pairs[0][1], rest[0]]);
    } else {
      proposed.push([...sameSuitIdxs].sort((a, b) => cardPts(hand[a]) - cardPts(hand[b]) || isAceIdx(a) - isAceIdx(b) || isPairIdx(a) - isPairIdx(b) || rankVal(hand[a]) - rankVal(hand[b])).slice(0, needCount));
    }
  } else {
    const sloughNeed = needCount - sameSuitIdxs.length;
    const pick = (cmp) => {
      const picked = [...otherSideIdxs].sort(cmp).slice(0, sloughNeed);
      if (picked.length < sloughNeed) picked.push(...[...otherTrumpIdxs].sort(byPtRank).slice(0, sloughNeed - picked.length));
      return [...sameSuitIdxs, ...picked];
    };
    proposed.push(pick((a, b) => cardPts(hand[a]) - cardPts(hand[b]) || isPairIdx(a) - isPairIdx(b) || isAceIdx(a) - isAceIdx(b) || rankVal(hand[a]) - rankVal(hand[b])));
    proposed.push(pick((a, b) => cardPts(hand[a]) - cardPts(hand[b]) || (suitCnt.get(hand[a].suit) || 99) - (suitCnt.get(hand[b].suit) || 99) || isAceIdx(a) - isAceIdx(b) || rankVal(hand[a]) - rankVal(hand[b])));
  }

  const existing = new Set(candidates.map(c => playSignature(c.cards || c)));
  const added = [];
  for (const idxs of proposed) {
    if (added.length >= 2) break;
    if (new Set(idxs).size !== idxs.length) continue;
    const cards = idxs.map(i => hand[i]).filter(Boolean);
    if (!isValidFollowSelection(cards, hand, leadCards, trumpSuit, levelRank)) continue;
    const sig = playSignature(cards);
    if (existing.has(sig)) continue;
    existing.add(sig);
    added.push({ cards, kind: 'multiFollowMinPt' });
  }
  return added.length > 0 ? candidates.concat(added) : candidates;
}

function evaluateMultiFollowFixDelta(playCards, ctx = {}) {
  const trick = ctx.trick;
  if (!Array.isArray(trick) || trick.length === 0) return 0;
  const leadCards = ctx.leadCards || (trick[0] && trick[0].cards);
  if (!Array.isArray(leadCards) || leadCards.length < 2) return 0;
  if (!Array.isArray(playCards) || playCards.length !== leadCards.length) return 0;
  if (ctx.currentWinnerIsPartner) return 0;

  const W = resolveWeights(ctx.weights);
  const trumpSuit = ctx.trumpSuit;
  const levelRank = ctx.levelRank;
  const leadIsTrump = ctx.leadIsTrump !== undefined ? !!ctx.leadIsTrump : isTrump(leadCards[0], trumpSuit, levelRank);
  const leadSuit = leadIsTrump ? '__main__' : leadCards[0].suit;

  // 分支 A: 对手赢墩且当前候选压不过 -> 严防多张逃分失血
  if (!ctx.candidateBeatsCurrent) {
    let followedPts = 0;
    let sloughedPts = 0;
    for (const c of playCards) {
      const pts = cardPts(c);
      if (pts <= 0) continue;
      const cIsTrump = isTrump(c, trumpSuit, levelRank);
      const isFollow = leadIsTrump ? cIsTrump : (!cIsTrump && c.suit === leadSuit);
      if (isFollow) followedPts += pts;
      else sloughedPts += pts;
    }
    const totalDumped = followedPts + sloughedPts;
    if (totalDumped === 0) return 0;
    if (trick.length === 3) {
      return totalDumped * W.lastSeatDumpPenaltyPerPoint;
    }
    const mult = ctx.isHighRiskOpponentLead ? W.highLeadMultiplier : 1.0;
    return (sloughedPts * W.midSeatSloughPenaltyPerPoint + followedPts * W.midSeatFollowPenaltyPerPoint) * mult;
  }

  // 分支 B: 对手赢墩且候选合法主毙反超
  const candidateIsAllTrump = ctx.candidateIsAllTrump !== undefined
    ? !!ctx.candidateIsAllTrump
    : playCards.every(c => isTrump(c, trumpSuit, levelRank));
  if (!leadIsTrump && candidateIsAllTrump) {
    const tablePts = Number(ctx.currentTrickPoints) || 0;
    if (tablePts < W.pairRuffMinTablePoints) return 0;
    let bonus = Math.min(W.pairRuffBonusCap, tablePts * W.pairRuffBonusPerPoint);
    const usesMasterPair = ctx.candidateUsesMasterPair !== undefined
      ? !!ctx.candidateUsesMasterPair
      : playCards.some(isJoker);
    if (usesMasterPair) bonus += W.pairRuffMasterPairPenalty;
    const selfPts = playCards.reduce((s, c) => s + cardPts(c), 0);
    bonus += selfPts * W.pairRuffTrumpPointsPenaltyPerPoint;
    return bonus > 0 ? bonus : 0;
  }
  return 0;
}

module.exports = {
  MULTI_FOLLOW_FIX_WEIGHTS,
  injectMinPointMultiCandidates,
  evaluateMultiFollowFixDelta,
  isValidFollowSelection
};
