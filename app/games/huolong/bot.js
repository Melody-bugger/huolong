/**
 * 攉龙机器人/托管自动出牌、扣底策略与智能出牌提示
 */
const {
  OPPOSITE_POSITION,
  VALUE_RANK,
  isMainCard,
  getCardScore,
  getCardPower,
  getPlayType,
  getPlayPower
} = require('./rules');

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

function findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel) {
  const leadCards = roundPlays[0].cards;
  const leadCard = leadCards[0];
  let winnerPlay = roundPlays[0];
  let winnerType = getPlayType(leadCards);
  let winnerIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  let winnerPower = getPlayPower(leadCards, trumpSuit, currentLevel);

  for (let i = 1; i < roundPlays.length; i++) {
    const play = roundPlays[i];
    if (!play || !Array.isArray(play.cards) || play.cards.length === 0) continue;
    const c = play.cards[0];
    const cIsMain = isMainCard(c, trumpSuit, currentLevel);
    const cType = getPlayType(play.cards);
    const cPower = getPlayPower(play.cards, trumpSuit, currentLevel);
    if (cType === 0) continue;

    let canCompete = false;
    if (cIsMain && winnerIsMain) {
      canCompete = true;
    } else if (cIsMain && !winnerIsMain) {
      canCompete = true;
    } else if (!cIsMain && !winnerIsMain && c.suit === leadCard.suit) {
      canCompete = true;
    }
    if (!canCompete) continue;

    let wins = false;
    if (cIsMain && !winnerIsMain) {
      wins = true;
    } else if (cType > winnerType) {
      wins = true;
    } else if (cType === winnerType && cPower > winnerPower) {
      wins = true;
    }
    if (wins) {
      winnerPlay = play;
      winnerType = cType;
      winnerIsMain = cIsMain;
      winnerPower = cPower;
    }
  }

  return {
    play: winnerPlay,
    type: winnerType,
    isMain: winnerIsMain,
    power: winnerPower
  };
}

function canBeatWinner(cards, leadCard, winnerInfo, trumpSuit, currentLevel) {
  if (!Array.isArray(cards) || cards.length === 0) return false;
  const cType = getPlayType(cards);
  if (cType === 0) return false;

  const cIsMain = isMainCard(cards[0], trumpSuit, currentLevel);
  const cPower = getPlayPower(cards, trumpSuit, currentLevel);

  if (cIsMain && !winnerInfo.isMain) return true;
  const sameArena = (cIsMain && winnerInfo.isMain) ||
    (!cIsMain && !winnerInfo.isMain && cards[0].suit === leadCard.suit);
  if (!sameArena) return false;

  if (cType > winnerInfo.type) return true;
  if (cType === winnerInfo.type && cPower > winnerInfo.power) return true;
  return false;
}

function groupIdenticalCards(cards) {
  const groups = new Map();
  for (const c of cards) {
    if (!c) continue;
    const key = `${c.suit}|${c.value}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return Array.from(groups.values());
}

function listSameTypeCandidates(cards, count) {
  if (count <= 0 || cards.length < count) return [];
  if (count === 1) return cards.map(c => [c]);
  const out = [];
  for (const grp of groupIdenticalCards(cards)) {
    if (grp.length >= count) {
      out.push(grp.slice(0, count));
    }
  }
  return out;
}

function isPartnerPlay(play, player) {
  if (!play || !play.position || !player || !player.position) return false;
  return OPPOSITE_POSITION[player.position] === play.position;
}

function getVipLeadCards(hand, trumpSuit, currentLevel) {
  const nonMain = hand.filter(c => !isMainCard(c, trumpSuit, currentLevel));
  const groups = groupIdenticalCards(nonMain);

  // 1. 有副牌大三张或大对子（Q/K/A）优先出，抢控节奏
  const strongMulti = groups
    .filter(g => g.length >= 2 && (VALUE_RANK[g[0].value] || 0) >= VALUE_RANK.Q)
    .sort((a, b) => {
      if (b.length !== a.length) return b.length - a.length;
      return getCardPower(b[0], trumpSuit, currentLevel) - getCardPower(a[0], trumpSuit, currentLevel);
    });
  if (strongMulti.length > 0) {
    return strongMulti[0].slice(0, Math.min(3, strongMulti[0].length));
  }

  // 2. 有副牌 A 单张（非主非分最大副牌），优先抢轮次
  const offAce = nonMain.find(c => c.value === 'A');
  if (offAce) return [offAce];

  // 3. 有非主非分小对子/三张，优先清理小组合
  const smallMulti = groups
    .filter(g => g.length >= 2 && getCardScore(g[0].value) === 0)
    .sort((a, b) => getCardPower(a[0], trumpSuit, currentLevel) - getCardPower(b[0], trumpSuit, currentLevel));
  if (smallMulti.length > 0) {
    return smallMulti[0].slice(0, Math.min(3, smallMulti[0].length));
  }

  // 4. 出最小的非主非分单张；否则出最小非分单张；否则出最小牌
  const sortedNonMain = [...nonMain].sort((a, b) => {
    const sDiff = getCardScore(a.value) - getCardScore(b.value);
    if (sDiff !== 0) return sDiff;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  if (sortedNonMain.length > 0 && getCardScore(sortedNonMain[0].value) === 0) {
    return [sortedNonMain[0]];
  }

  const sortedAll = [...hand].sort((a, b) => {
    const sDiff = getCardScore(a.value) - getCardScore(b.value);
    if (sDiff !== 0) return sDiff;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  return [sortedAll[0]];
}

function getVipFollowCards(player, hand, gs) {
  const { trumpSuit, currentLevel, roundPlays } = gs;
  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadSuit = leadIsMain ? '__main__' : leadCard.suit;

  const matchCards = hand.filter(c => {
    const cIsMain = isMainCard(c, trumpSuit, currentLevel);
    return leadIsMain ? cIsMain : (!cIsMain && c.suit === leadSuit);
  });

  const winnerInfo = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const partnerWinning = isPartnerPlay(winnerInfo.play, player);

  // 情况 1：同花色（或同为主牌）数量足够
  if (matchCards.length >= needCount) {
    if (partnerWinning) {
      // 队友当前最大：优先顺分牌（分值高优先，同分按牌力小优先）
      const feedSorted = [...matchCards].sort((a, b) => {
        const sDiff = getCardScore(b.value) - getCardScore(a.value);
        if (sDiff !== 0) return sDiff;
        return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
      });
      return feedSorted.slice(0, needCount);
    }

    // 对手当前最大：尽量以最小能压过的合法牌型赢得该轮
    const beating = listSameTypeCandidates(matchCards, needCount)
      .filter(cand => canBeatWinner(cand, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (beating.length > 0) {
      return beating[0];
    }

    // 压不过：垫最小非分牌
    const dumpSorted = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    return dumpSorted.slice(0, needCount);
  }

  // 情况 2：同花色不够，必须先出完所有 matchCards，再从其余手牌补足
  const matchIdSet = new Set(matchCards.map(c => c.id));
  const otherCards = hand.filter(c => !matchIdSet.has(c.id));
  const needMore = needCount - matchCards.length;

  // 若完全缺门副牌且对手当前最大，尝试用最小主牌成牌型毙牌
  if (matchCards.length === 0 && !leadIsMain && !partnerWinning) {
    const mainOthers = otherCards.filter(c => isMainCard(c, trumpSuit, currentLevel));
    const trumpBeating = listSameTypeCandidates(mainOthers, needCount)
      .filter(cand => canBeatWinner(cand, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (trumpBeating.length > 0) {
      return trumpBeating[0];
    }
  }

  let padPool;
  if (partnerWinning) {
    // 队友已最大：优先垫副牌分牌送分，其次副牌小牌，最后才垫主牌
    padPool = [...otherCards].sort((a, b) => {
      const aMain = isMainCard(a, trumpSuit, currentLevel);
      const bMain = isMainCard(b, trumpSuit, currentLevel);
      if (aMain !== bMain) return aMain ? 1 : -1;
      const sDiff = getCardScore(b.value) - getCardScore(a.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
  } else {
    // 压不过：优先垫非主非分小牌
    padPool = [...otherCards].sort((a, b) => {
      const aMain = isMainCard(a, trumpSuit, currentLevel);
      const bMain = isMainCard(b, trumpSuit, currentLevel);
      if (aMain !== bMain) return aMain ? 1 : -1;
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
  }

  return [...matchCards, ...padPool.slice(0, needMore)];
}

/**
 * 智能出牌提示：仅基于当前玩家手牌与本轮公开牌面计算，严禁读取其他玩家手牌。
 * @param {object} player 当前玩家对象（使用 player.hand、player.position）
 * @param {object} gs 当前对局状态（使用 gs.roundPlays、gs.trumpSuit、gs.currentLevel）
 * @param {object} [options] { isVip?: boolean }
 * @returns {{ cardIds: string[], strategy: 'vip' | 'basic' }}
 */
function getHintCards(player, gs, options = {}) {
  const isVip = !!(options && options.isVip);
  const strategy = isVip ? 'vip' : 'basic';
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) {
    return { cardIds: [], strategy };
  }

  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  let rawIds;
  if (!isVip) {
    rawIds = getAutoPlayCards(player, {
      trumpSuit: gs.trumpSuit,
      currentLevel: gs.currentLevel,
      roundPlays
    });
  } else {
    const selected = roundPlays.length === 0
      ? getVipLeadCards(hand, gs.trumpSuit, gs.currentLevel)
      : getVipFollowCards(player, hand, {
        trumpSuit: gs.trumpSuit,
        currentLevel: gs.currentLevel,
        roundPlays
      });
    rawIds = selected.map(c => c.id);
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

  return { cardIds, strategy };
}

module.exports = {
  getAutoBuryCards,
  getAutoPlayCards,
  getHintCards
};
