/**
 * 攉龙核心纯规则模块：牌组定义、座位/队伍映射、牌力计算、牌型判定、扣王与加权发牌
 */
const SUITS = ['spade', 'heart', 'diamond', 'club'];
const SUIT_NAMES = { spade: '黑桃', heart: '红心', diamond: '方块', club: '梅花' };
const VALUES = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const VALUE_RANK = { '3': 1, '4': 2, '5': 3, '6': 4, '7': 5, '8': 6, '9': 7, '10': 8, 'J': 9, 'Q': 10, 'K': 11, 'A': 12, '2': 13 };
const LEVEL_ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const LEVEL_NAMES = { '2': '2', '3': '3', '4': '4', '5': '5', '6': '6', '7': '7', '8': '8', '9': '9', '10': '10', 'J': 'J', 'Q': 'Q', 'K': 'K', 'A': 'A' };

const SEAT_POSITIONS = ['bottom', 'right', 'top', 'left'];
const OPPOSITE_POSITION = { bottom: 'top', top: 'bottom', left: 'right', right: 'left' };

const BOT_DEAL_WEIGHT = 1;
const DEAL_WEIGHT_BOOST_PER_LEVEL = 0.02;

function advanceLevel(currentLevel, steps) {
  if (steps <= 0) return currentLevel;
  const idx = LEVEL_ORDER.indexOf(currentLevel);
  if (idx === -1) return currentLevel;
  const newIdx = Math.min(idx + steps, LEVEL_ORDER.length - 1);
  return LEVEL_ORDER[newIdx];
}

function passedA(level) {
  return LEVEL_ORDER.indexOf(level) >= LEVEL_ORDER.length - 1;
}

/** 物理座位号：bottom=0, right=1, top=2, left=3；0与2一队，1与3一队 */
function seatNoFromPosition(position) {
  const i = SEAT_POSITIONS.indexOf(position);
  return i >= 0 ? i : -1;
}

function findPlayerIndexByPosition(room, position) {
  if (!room || !room.players || !position) return -1;
  return room.players.findIndex(p => p && p.position === position);
}

function getPartnerIndex(room, playerIndex) {
  if (!room || !room.players || playerIndex < 0) return (playerIndex + 2) % 4;
  const player = room.players[playerIndex];
  if (!player || !player.position) return (playerIndex + 2) % 4;
  const opp = OPPOSITE_POSITION[player.position];
  const idx = findPlayerIndexByPosition(room, opp);
  return idx >= 0 ? idx : (playerIndex + 2) % 4;
}

/** 按物理座位分队，而非 room.players 数组下标 */
function getTeamOfPlayer(room, playerIndex) {
  if (!room || !room.players) return (playerIndex % 2 === 0) ? 0 : 1;
  const player = room.players[playerIndex];
  if (!player || !player.position) return (playerIndex % 2 === 0) ? 0 : 1;
  const seat = seatNoFromPosition(player.position);
  if (seat < 0) return (playerIndex % 2 === 0) ? 0 : 1;
  return (seat % 2 === 0) ? 0 : 1;
}

function getBankerTeamSet(room, bankerIndex) {
  const partner = getPartnerIndex(room, bankerIndex);
  const set = new Set([bankerIndex]);
  if (partner >= 0) set.add(partner);
  return set;
}

function getIdleTeamIndices(room, bankerIndex) {
  const bankerTeam = getBankerTeamSet(room, bankerIndex);
  const out = [];
  for (let i = 0; i < (room.players || []).length; i++) {
    if (!bankerTeam.has(i)) out.push(i);
  }
  return out;
}

// 按物理座位顺序计算下一家（上家→左家→下家→右家）
function getNextPlayerBySeat(room, currentIdx) {
  if (!room || !room.players || room.players.length !== 4) return (currentIdx + 1) % 4;
  const seatOrder = ['top', 'left', 'bottom', 'right'];
  const posToIdx = {};
  room.players.forEach((p, i) => {
    if (p && p.position) posToIdx[p.position] = i;
  });
  const curPos = room.players[currentIdx] && room.players[currentIdx].position;
  const k = seatOrder.indexOf(curPos);
  if (k === -1) return (currentIdx + 1) % 4;
  const nextPos = seatOrder[(k + 1) % 4];
  const nextIdx = posToIdx[nextPos];
  return typeof nextIdx === 'number' ? nextIdx : (currentIdx + 1) % 4;
}

function getCardScore(value) {
  if (value === '5') return 5;
  if (value === '10' || value === 'K') return 10;
  return 0;
}

function createDeck() {
  const deck = [];
  for (let d = 0; d < 3; d++) {
    for (const suit of SUITS) {
      for (const value of VALUES) {
        deck.push({ id: `${d}${suit}${value}`, suit, value, score: getCardScore(value), isJoker: false, deckIdx: d });
      }
    }
    deck.push({ id: `${d}BJ`, suit: 'joker', value: 'BJ', score: 0, isJoker: true, jokerType: 'big', deckIdx: d });
    deck.push({ id: `${d}SJ`, suit: 'joker', value: 'SJ', score: 0, isJoker: true, jokerType: 'small', deckIdx: d });
  }
  return deck;
}

function shuffle(array) {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function isPriorityDealCard(card, trumpSuit, currentLevel) {
  if (!card) return false;
  if (card.isJoker) return true;
  if (card.value === currentLevel) return true;
  if (card.value === '2') return true;
  if (trumpSuit && card.suit === trumpSuit) return true;
  return false;
}

function drawWeightedCardFromDeck(deck, playerWeight, trumpSuit, currentLevel, normalizeDealWeight) {
  if (!Array.isArray(deck) || deck.length === 0) return null;
  const normFn = typeof normalizeDealWeight === 'function'
    ? normalizeDealWeight
    : (w) => { const n = Number(w); return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : 1; };
  const weight = normFn(playerWeight);
  const boost = 1 + (weight - 1) * DEAL_WEIGHT_BOOST_PER_LEVEL;

  let total = 0;
  const cardWeights = new Array(deck.length);
  for (let i = 0; i < deck.length; i++) {
    const card = deck[i];
    const w = isPriorityDealCard(card, trumpSuit, currentLevel) ? boost : 1;
    cardWeights[i] = w;
    total += w;
  }

  let r = Math.random() * total;
  let idx = deck.length - 1;
  for (let i = 0; i < deck.length; i++) {
    r -= cardWeights[i];
    if (r <= 0) {
      idx = i;
      break;
    }
  }
  const [picked] = deck.splice(idx, 1);
  return picked || null;
}

function isMainCard(card, trumpSuit, currentLevel) {
  if (card.isJoker) return true;
  if (card.value === currentLevel) return true;
  if (card.value === '2') return true;  // 2是常主
  if (card.suit === trumpSuit) return true;
  return false;
}

function getCardPower(card, trumpSuit, currentLevel) {
  if (card.jokerType === 'big') return 10000;
  if (card.jokerType === 'small') return 9000;
  if (card.value === currentLevel && card.suit === trumpSuit) return 8000;
  if (card.value === currentLevel) return 7000;
  if (card.value === '2' && card.suit === trumpSuit) return 6000;
  if (card.value === '2') return 5500;
  if (card.suit === trumpSuit) return 5000 + (VALUE_RANK[card.value] || 0);
  return VALUE_RANK[card.value] || 0;
}

// 获取一手牌的牌型等级：3张=3, 对子=2, 单张=1, 不成型(混杂)=0
function getPlayType(cards) {
  if (cards.length === 1) return 1;
  if (cards.length === 2) {
    if (cards[0].suit === cards[1].suit && cards[0].value === cards[1].value) return 2;
    return 0;
  }
  if (cards.length === 3) {
    if (cards[0].suit === cards[1].suit && cards[1].suit === cards[2].suit &&
        cards[0].value === cards[1].value && cards[1].value === cards[2].value) return 3;
    return 0;
  }
  return 0;
}

function getPlayPower(cards, trumpSuit, currentLevel) {
  return Math.max(...cards.map(c => getCardPower(c, trumpSuit, currentLevel)));
}

// 根据玩家第 n 张大王后面的第一张非王牌确定花色（用于多次亮主）
function getSuitForNthJoker(player, n) {
  if (!player || !player.hand) return null;
  const hand = player.hand;
  const bigIndexes = [];
  for (let i = 0; i < hand.length; i++) {
    if (hand[i].jokerType === 'big') bigIndexes.push(i);
  }
  if (bigIndexes.length === 0) return null;
  const idx = bigIndexes[Math.min(n - 1, bigIndexes.length - 1)];
  for (let i = idx + 1; i < hand.length; i++) {
    const c = hand[i];
    if (!c.isJoker) return c.suit;
  }
  const firstNonJoker = hand.find(c => !c.isJoker);
  return firstNonJoker ? firstNonJoker.suit : SUITS[0];
}

function countBigJokersInHand(player) {
  return (player && player.hand ? player.hand : []).filter(c => c && c.jokerType === 'big').length;
}

/** 扣王：从手牌取出大王放入底牌 */
function takeBigJokersFromHand(player, count) {
  const taken = [];
  if (!player || !player.hand || count <= 0) return taken;
  for (let i = player.hand.length - 1; i >= 0 && taken.length < count; i--) {
    const c = player.hand[i];
    if (c && c.jokerType === 'big') {
      taken.push(player.hand.splice(i, 1)[0]);
    }
  }
  return taken;
}

function bottomCardsClientPayload(gs, viewerPlayerIndex) {
  const bc = (gs && gs.bottomCards) || [];
  const hasBig = bc.some(c => c && c.jokerType === 'big');
  const bankerIdx = typeof gs.bankerIndex === 'number' ? gs.bankerIndex : -1;
  const isBanker = viewerPlayerIndex === bankerIdx;
  // 无底牌大王：仅庄家可见明牌；含大王则全员可见
  const canSee = bc.length > 0 && (hasBig || isBanker);
  return {
    bottomHasBigJoker: hasBig,
    peekBottomCards: canSee ? bc : null,
    bottomVisible: canSee
  };
}

/** 从底牌按牌力从小到大取非分牌补回手牌 */
function pickCardsFromBottomForJokerClaim(bottomCards, count, trumpSuit, currentLevel) {
  if (!Array.isArray(bottomCards) || count <= 0) {
    return { taken: [], remaining: bottomCards || [] };
  }
  const candidates = bottomCards
    .filter(c => c && getCardScore(c.value) === 0)
    .sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
  const taken = candidates.slice(0, count);
  const takenIds = new Set(taken.map(c => c.id));
  const remaining = bottomCards.filter(c => !takenIds.has(c.id));
  return { taken, remaining };
}

module.exports = {
  SUITS,
  SUIT_NAMES,
  VALUES,
  VALUE_RANK,
  LEVEL_ORDER,
  LEVEL_NAMES,
  SEAT_POSITIONS,
  OPPOSITE_POSITION,
  BOT_DEAL_WEIGHT,
  DEAL_WEIGHT_BOOST_PER_LEVEL,
  advanceLevel,
  passedA,
  seatNoFromPosition,
  findPlayerIndexByPosition,
  getPartnerIndex,
  getTeamOfPlayer,
  getBankerTeamSet,
  getIdleTeamIndices,
  getNextPlayerBySeat,
  getCardScore,
  createDeck,
  shuffle,
  isPriorityDealCard,
  drawWeightedCardFromDeck,
  isMainCard,
  getCardPower,
  getPlayType,
  getPlayPower,
  getSuitForNthJoker,
  countBigJokersInHand,
  takeBigJokersFromHand,
  bottomCardsClientPayload,
  pickCardsFromBottomForJokerClaim
};
