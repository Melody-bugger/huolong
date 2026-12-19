/**
 * 攉龙 RL 训练环境（env.js）
 * 纯新增副本，不修改 index.js/rules.js/hint-ai.js/bot.js 任何既有逻辑。
 * 复用 rules 的牌面工具、hint-ai 的墩胜/终局函数、bot 的扣底函数。
 */
const {
  SUITS,
  LEVEL_ORDER,
  createDeck,
  isMainCard,
  getCardScore
} = require('./rules');
const {
  SEAT_TURN_ORDER,
  findCurrentRoundWinner,
  evaluateTerminalPayoff,
  groupIdenticalCards
} = require('./hint-ai');
const { getAutoBuryCards } = require('./bot');

function createSeededRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * reset(seed, options) → 初始 state。
 * seed 为整数副牌序号（与 benchmark generateDeals 同口径）。
 * 庄家固定 top，首攻 top，扣底用 getAutoBuryCards。
 */
function reset(seed, options = {}) {
  const i = Number.isFinite(Number(seed)) ? Number(seed) : 0;
  const rng = createSeededRng(20261218 + i * 7919);
  const deck = seededShuffle(createDeck(), rng);
  const trumpSuit = options.trumpSuit || SUITS[i % SUITS.length];
  const currentLevel = options.currentLevel || LEVEL_ORDER[(i * 3) % LEVEL_ORDER.length];
  const baseHands = {
    top: deck.slice(0, 39),
    left: deck.slice(39, 78),
    bottom: deck.slice(78, 117),
    right: deck.slice(117, 156)
  };
  const rawBottom = deck.slice(156, 162);
  const buryPool = [...baseHands.top, ...rawBottom];
  const buriedIds = new Set(getAutoBuryCards({ hand: buryPool }, { trumpSuit, currentLevel }));
  const bottomCards = buryPool.filter(c => buriedIds.has(c.id));
  const bankerHand = buryPool.filter(c => !buriedIds.has(c.id));
  return {
    seed: i, trumpSuit, currentLevel, bankerPosition: 'top',
    hands: { top: bankerHand, left: baseHands.left, bottom: baseHands.bottom, right: baseHands.right },
    bottomCards,
    bottomBigJokers: bottomCards.filter(c => c.jokerType === 'big').length,
    idleScore: 0, leaderIdx: 0, currentTurnPos: 'top',
    roundPlays: [], playedHistory: [], trickIndex: 0,
    phase: 'playing', lastWinnerPos: 'top', kouDi: false, finalIdleScore: 0
  };
}

function gsView(state) {
  return { trumpSuit: state.trumpSuit, currentLevel: state.currentLevel, roundPlays: state.roundPlays };
}

/**
 * validatePlay(hand, cardIds, gs) → boolean。
 * 同源 index.js handlePlayCards 的纯校验部分。
 * 跟牌张数严格等于首家张数。
 */
function validatePlay(hand, cardIds, gs) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return false;
  if (new Set(cardIds).size !== cardIds.length) return false;
  const cards = cardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
  if (cards.length !== cardIds.length) return false;

  const roundPlays = gs.roundPlays || [];
  if (roundPlays.length === 0 && cards.length > 1) {
    const first = cards[0];
    const allSame = cards.every(c => c.suit === first.suit && c.value === first.value);
    if (!allSame) return false;
    if (cards.length > 3) return false;
  }
  if (roundPlays.length > 0) {
    const firstCount = roundPlays[0].cards.length;
    if (cards.length !== firstCount) return false;
    const leadCard = roundPlays[0].cards[0];
    const leadIsMain = isMainCard(leadCard, gs.trumpSuit, gs.currentLevel);
    const leadSuit = leadIsMain ? '__main__' : leadCard.suit;
    const handMatchCards = hand.filter(c => {
      const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
      return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
    });
    if (handMatchCards.length > 0) {
      const playMatchCards = cards.filter(c => {
        const isMain = isMainCard(c, gs.trumpSuit, gs.currentLevel);
        return leadIsMain ? isMain : (!isMain && c.suit === leadSuit);
      });
      if (playMatchCards.length < Math.min(handMatchCards.length, cards.length)) return false;
    }
  }
  return true;
}

function combinations(arr, k) {
  const out = [];
  const n = arr.length;
  if (k <= 0 || k > n) return out;
  const idx = Array.from({ length: k }, (_, i) => i);
  while (true) {
    out.push(idx.map(i => arr[i]));
    let p = k - 1;
    while (p >= 0 && idx[p] === n - k + p) p--;
    if (p < 0) break;
    idx[p]++;
    for (let q = p + 1; q < k; q++) idx[q] = idx[q - 1] + 1;
  }
  return out;
}

function dedupByCount(combos) {
  const seen = new Set();
  const out = [];
  for (const cards of combos) {
    const counts = {};
    for (const c of cards) {
      const key = `${c.suit}|${c.value}`;
      counts[key] = (counts[key] || 0) + 1;
    }
    const sig = Object.keys(counts).sort().map(k => `${k}:${counts[k]}`).join(',');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(cards);
  }
  return out;
}

/**
 * getLegalActions(state, position) → [{cardIds, cards, kind}]。
 * 完整枚举 + 等价类去重，不截断。
 */
function getLegalActions(state, position) {
  if (!state || state.phase !== 'playing') return [];
  const hand = state.hands[position] || [];
  const gs = gsView(state);
  const roundPlays = state.roundPlays;
  let combos = [];

  if (roundPlays.length === 0) {
    for (const grp of groupIdenticalCards(hand)) {
      const maxLen = Math.min(3, grp.length);
      for (let len = 1; len <= maxLen; len++) combos.push(grp.slice(0, len));
    }
  } else {
    const firstCount = roundPlays[0].cards.length;
    if (hand.length < firstCount) return [];
    const leadCard = roundPlays[0].cards[0];
    const leadIsMain = isMainCard(leadCard, state.trumpSuit, state.currentLevel);
    const leadSuit = leadIsMain ? '__main__' : leadCard.suit;
    const isMatch = c => {
      const m = isMainCard(c, state.trumpSuit, state.currentLevel);
      return leadIsMain ? m : (!m && c.suit === leadSuit);
    };
    const match = hand.filter(isMatch);
    const nonMatch = hand.filter(c => !isMatch(c));
    if (match.length === 0) {
      combos = combinations(hand, firstCount);
    } else if (match.length >= firstCount) {
      combos = combinations(match, firstCount);
    } else {
      const need = firstCount - match.length;
      for (const fill of combinations(nonMatch, need)) combos.push([...match, ...fill]);
    }
  }

  const deduped = dedupByCount(combos);
  return deduped
    .map(cards => ({ cards, cardIds: cards.map(c => c.id), kind: roundPlays.length === 0 ? 'lead' : 'follow' }))
    .filter(a => validatePlay(hand, a.cardIds, gs));
}

/**
 * getView(state, position) → 该座位可见观测（严禁泄漏他人手牌/隐藏底牌）。
 */
function getView(state, position) {
  const canSeeBottom = position === state.bankerPosition || state.bottomBigJokers > 0;
  return {
    position,
    hand: [...(state.hands[position] || [])],
    trumpSuit: state.trumpSuit,
    currentLevel: state.currentLevel,
    bankerPosition: state.bankerPosition,
    isBankerTeam: position === 'top' || position === 'bottom',
    idleScore: state.idleScore,
    roundPlays: state.roundPlays.map(rp => ({ position: rp.position, cards: [...rp.cards] })),
    playedHistory: state.playedHistory.map(h => ({ ...h, cards: [...h.cards] })),
    handCounts: {
      top: state.hands.top.length, left: state.hands.left.length,
      bottom: state.hands.bottom.length, right: state.hands.right.length
    },
    visibleBottomCards: canSeeBottom ? [...state.bottomCards] : null,
    bottomBigJokers: canSeeBottom ? state.bottomBigJokers : 0,
    currentTurnPos: state.currentTurnPos,
    trickIndex: state.trickIndex,
    phase: state.phase
  };
}

function isTerminal(state) {
  return state.phase === 'terminal';
}

/**
 * step(state, position, action) → 新 state（不可变，不改入参）。
 */
function step(state, position, action) {
  if (state.phase !== 'playing') throw new Error('env: 对局已终局，不能继续 step');
  if (state.currentTurnPos !== position) throw new Error('env: 非当前回合座位');
  const cardIds = Array.isArray(action) ? action : (action && action.cardIds);
  const hand = state.hands[position];
  if (!validatePlay(hand, cardIds, gsView(state))) throw new Error('env: 非法出牌（与服务端校验不一致）');

  const next = {
    ...state,
    hands: { ...state.hands },
    roundPlays: [...state.roundPlays],
    playedHistory: [...state.playedHistory]
  };
  const idSet = new Set(cardIds);
  const played = hand.filter(c => idSet.has(c.id));
  next.hands[position] = hand.filter(c => !idSet.has(c.id));

  const seatIdx = SEAT_TURN_ORDER.indexOf(position);
  next.roundPlays.push({ position, cards: played });
  const leadCard = next.roundPlays[0].cards[0];
  const leadIsMain = isMainCard(leadCard, state.trumpSuit, state.currentLevel);
  next.playedHistory.push({
    playerIndex: seatIdx, position,
    leadSuit: leadIsMain ? '__main__' : leadCard.suit,
    leadIsMain, leadCount: next.roundPlays[0].cards.length, cards: played
  });

  if (next.roundPlays.length < 4) {
    next.currentTurnPos = SEAT_TURN_ORDER[(seatIdx + 1) % 4];
    return next;
  }

  const winner = findCurrentRoundWinner(next.roundPlays, state.trumpSuit, state.currentLevel);
  const winnerPos = winner.play.position;
  const trickScore = next.roundPlays.reduce(
    (s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0
  );
  if (winnerPos === 'left' || winnerPos === 'right') next.idleScore += trickScore;
  next.lastWinnerPos = winnerPos;
  next.leaderIdx = SEAT_TURN_ORDER.indexOf(winnerPos);
  next.currentTurnPos = winnerPos;
  next.roundPlays = [];
  next.trickIndex += 1;

  const allEmpty = SEAT_TURN_ORDER.every(p => next.hands[p].length === 0);
  if (allEmpty) {
    const lastIsBanker = winnerPos === 'top' || winnerPos === 'bottom';
    next.kouDi = !lastIsBanker;
    const bottomScore = state.bottomCards.reduce((s, c) => s + getCardScore(c.value), 0);
    next.finalIdleScore = next.kouDi ? next.idleScore + bottomScore : next.idleScore;
    next.phase = 'terminal';
  }
  return next;
}

/**
 * getTerminalPayoff(state) → {bankerPayoff, idlePayoff, kouDi, finalIdleScore}。
 */
function getTerminalPayoff(state) {
  if (state.phase !== 'terminal') throw new Error('env: 尚未终局');
  return {
    kouDi: state.kouDi,
    finalIdleScore: state.finalIdleScore,
    bankerPayoff: evaluateTerminalPayoff(state.finalIdleScore, state.kouDi, state.bottomBigJokers, true),
    idlePayoff: evaluateTerminalPayoff(state.finalIdleScore, state.kouDi, state.bottomBigJokers, false)
  };
}

module.exports = {
  createSeededRng,
  seededShuffle,
  reset,
  getView,
  getLegalActions,
  validatePlay,
  step,
  isTerminal,
  getTerminalPayoff,
  combinations,
  dedupByCount
};
