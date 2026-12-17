/**
 * 攉龙机器人/托管自动出牌、扣底策略与智能出牌提示
 */
const {
  isMainCard,
  getCardScore,
  getCardPower
} = require('./rules');
const { computeVipHint } = require('./hint-ai');

function getAutoBuryCards(player, gs) {
  const { trumpSuit, currentLevel } = gs;
  const hand = [...(player.hand || [])];
  // 优先扣非主牌中点数小的非分牌
  hand.sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    // 有分的排后面（尽量不扣分牌）
    const aScore = getCardScore(a.value), bScore = getCardScore(b.value);
    if (aScore !== bScore) return aScore - bScore;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  const seen = new Set();
  const unique = [];
  for (const card of hand) {
    if (!card || !card.id || seen.has(card.id)) continue;
    seen.add(card.id);
    unique.push(card);
  }
  return unique.slice(0, 6).map(c => c.id);
}

function getAutoPlayCards(player, gs) {
  const { trumpSuit, currentLevel, roundPlays } = gs;
  const hand = player.hand;
  if (hand.length === 0) return [];

  if (roundPlays.length === 0) {
    // 首家出牌：出最小的非分牌单张
    const sorted = [...hand].sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    const nonScore = sorted.find(c => getCardScore(c.value) === 0);
    return [nonScore ? nonScore.id : sorted[0].id];
  }

  // 跟牌
  const leadCards = roundPlays[0].cards;
  const needCount = leadCards.length;
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

  // 找同花色/同类型的牌
  const matchCards = hand.filter(c => {
    const cIsMain = isMainCard(c, trumpSuit, currentLevel);
    return leadIsMain ? cIsMain : (!cIsMain && c.suit === leadSuit);
  });

  let selected = [];
  if (matchCards.length >= needCount) {
    // 有足够同花色牌：出最小的
    const sorted = [...matchCards].sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    // 优先出非分牌
    const nonScore = sorted.filter(c => getCardScore(c.value) === 0);
    const pool = nonScore.length >= needCount ? nonScore : sorted;
    selected = pool.slice(0, needCount);
  } else {
    // 同花色不够，先出完同花色，剩下出最小的其他牌
    selected = [...matchCards];
    const remaining = hand.filter(c => !matchCards.includes(c))
      .sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    // 优先出非分牌
    const nonScoreRemaining = remaining.filter(c => getCardScore(c.value) === 0);
    const pool = nonScoreRemaining.length >= (needCount - selected.length) ? nonScoreRemaining : remaining;
    while (selected.length < needCount && pool.length > 0) {
      selected.push(pool.shift());
    }
    while (selected.length < needCount && remaining.length > 0) {
      selected.push(remaining.shift());
    }
  }

  return selected.map(c => c.id);
}

/**
 * 智能出牌提示：仅基于当前玩家手牌与公开牌面计算，严禁读取其他玩家手牌。
 * @param {object} player 当前玩家对象（使用 player.hand、player.position）
 * @param {object} gs 当前对局状态（含 roundPlays、playedHistory、trumpSuit、currentLevel 等公开信息）
 * @param {object} [options] { isVip?: boolean }
 * @returns {{ cardIds: string[], strategy: 'vip' | 'basic', analysis: object | null }}
 */
function getHintCards(player, gs, options = {}) {
  const isVip = !!(options && options.isVip);
  const strategy = isVip ? 'vip' : 'basic';
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) {
    return { cardIds: [], strategy, analysis: null };
  }

  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  let rawIds;
  let analysis = null;
  if (!isVip) {
    rawIds = getAutoPlayCards(player, {
      trumpSuit: gs.trumpSuit,
      currentLevel: gs.currentLevel,
      roundPlays
    });
  } else {
    const vipRes = computeVipHint(player, gs);
    rawIds = vipRes.cardIds;
    analysis = vipRes.analysis || null;
  }

  // 防御性校验：去重并确保所有 cardId 均在当前手牌中
  const handIdSet = new Set(hand.map(c => c.id));
  const seen = new Set();
  const cardIds = [];
  for (const id of rawIds) {
    if (handIdSet.has(id) && !seen.has(id)) {
      seen.add(id);
      cardIds.push(id);
    }
  }

  return { cardIds, strategy, analysis };
}

module.exports = {
  getAutoBuryCards,
  getAutoPlayCards,
  getHintCards
};
