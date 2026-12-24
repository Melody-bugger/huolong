/**
 * 攉龙信念状态机与受约束发牌器（纯模块，无 DOM / 无全局随机副作用）
 * 规则唯一真相源：rules.js（3 副牌 162 张：每 (suit,rank) 3 张、大小王各 3 张；常主 2 亦归 TRUMP）
 * 防作弊红线：闲家视角（mySeat !== bankerSeat）严禁读取、保存或扣除真实 bottomCards。
 * 座位口径：数值 seat 0..3 统一为 SEAT_TURN_ORDER = ['top','left','bottom','right']（0=top 庄家位，next=(seat+1)%4，partner=(seat+2)%4），
 * 与 benchmark 的 bankerSeat=0/mySeat/handCounts 数组索引一致；hint-ai 调用前已把 position 转为该数值座位。
 * 接口只推荐传数值 seat + 4 元素 handCounts 数组；为兼容旧调用也接受位置字符串与 {top,left,bottom,right} 对象（按同一顺序映射）。
 */
const {
  VALUE_RANK,
  getCardScore,
  isMainCard,
  getCardPower,
  getPlayType,
  createDeck
} = require('./rules');

const SEAT_POSITION_ORDER = ['top', 'left', 'bottom', 'right'];
const DEFAULT_BOTTOM_COUNT = 6;
const MAX_SAMPLE_ATTEMPTS = 20;
const DISCOUNT_VALUES = new Set(['2', '3', '4', '6', '7', '8', '9']);

const DECK_INFO = (() => {
  const deck = createDeck();
  const counts = new Map();
  const templates = new Map();
  for (const card of deck) {
    const key = `${card.suit}|${card.value}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!templates.has(key)) {
      templates.set(key, {
        suit: card.suit,
        value: card.value,
        score: card.score,
        isJoker: !!card.isJoker,
        jokerType: card.jokerType || null
      });
    }
  }
  return { counts, templates, total: deck.length };
})();

function deckCopiesPerKey() {
  let max = 0;
  for (const c of DECK_INFO.counts.values()) if (c > max) max = c;
  return max;
}

function normalizeCard(card) {
  if (!card || typeof card !== 'object') return null;
  let jokerType = card.jokerType || null;
  if (!jokerType) {
    if (card.value === 'BJ') jokerType = 'big';
    else if (card.value === 'SJ') jokerType = 'small';
  }
  const isJoker = !!card.isJoker || !!jokerType || card.suit === 'joker';
  return {
    id: card.id,
    suit: card.suit,
    value: card.value,
    score: getCardScore(card.value),
    isJoker,
    jokerType
  };
}

function cardKey(card) {
  if (!card) return null;
  return `${card.suit}|${card.value}`;
}

function normalizeSeat(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3) return value;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (/^[0-3]$/.test(s)) return Number(s);
    const idx = SEAT_POSITION_ORDER.indexOf(s);
    if (idx >= 0) return idx;
  }
  return -1;
}

function createSeatSets() {
  return { 0: new Set(), 1: new Set(), 2: new Set(), 3: new Set() };
}

function createSeatArrays() {
  return { 0: [], 1: [], 2: [], 3: [] };
}

function createSeatObjects() {
  return { 0: {}, 1: {}, 2: {}, 3: {} };
}

function isJokerCard(card) {
  if (!card) return false;
  return !!card.isJoker || !!card.jokerType || card.value === 'BJ' || card.value === 'SJ';
}

/**
 * 唯一花色归类：大小王 / 点数等于 trumpRank（主级牌与所有副级牌）/ 花色等于 trumpSuit / 常主 2 统一归 'TRUMP'。
 * 副级牌绝不归入原副牌花色。
 */
function getEffSuit(card, trumpSuit, trumpRank) {
  const c = normalizeCard(card);
  if (!c) return null;
  if (isJokerCard(c)) return 'TRUMP';
  if (isMainCard(c, trumpSuit, trumpRank)) return 'TRUMP';
  return c.suit || null;
}

function detectRulesMustFollowPair() {
  const rules = require('./rules');
  const flag = rules.MUST_FOLLOW_PAIR ?? rules.MUST_FOLLOW_PAIR_CARDS ?? rules.mustFollowPair ?? rules.FOLLOW_PAIR ?? false;
  return !!flag;
}

const MUST_FOLLOW_PAIR = detectRulesMustFollowPair();

function resolveTrumpInfo(belief, trumpSuit, trumpRank) {
  const b = belief || {};
  const ts = trumpSuit !== undefined && trumpSuit !== null ? trumpSuit : b.trumpSuit;
  const tr = trumpRank !== undefined && trumpRank !== null
    ? trumpRank
    : (b.trumpRank !== undefined && b.trumpRank !== null ? b.trumpRank : b.currentLevel);
  return { trumpSuit: ts, trumpRank: tr };
}

function normalizePlayEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const cards = Array.isArray(raw.cards) ? raw.cards.filter(Boolean) : [];
  if (cards.length === 0) return null;
  const seatRaw = raw.seat !== undefined ? raw.seat
    : (raw.playerIndex !== undefined ? raw.playerIndex
      : (raw.playerIdx !== undefined ? raw.playerIdx : raw.position));
  const seat = normalizeSeat(seatRaw);
  if (seat < 0) return null;
  return { seat, cards };
}

function flatCardKeysFromHistory(history, out) {
  if (!Array.isArray(history)) return;
  for (const item of history) {
    if (!item) continue;
    if (Array.isArray(item)) {
      flatCardKeysFromHistory(item, out);
    } else if (Array.isArray(item.cards)) {
      for (const c of item.cards) { if (c) out.push(cardKey(c)); }
    } else if (Array.isArray(item.plays)) {
      flatCardKeysFromHistory(item.plays, out);
    }
  }
}

function extractTricks(playedHistory, currentTrick) {
  const tricks = [];
  if (Array.isArray(playedHistory)) {
    for (const item of playedHistory) {
      if (!item) continue;
      if (Array.isArray(item)) {
        const plays = item.map(normalizePlayEntry).filter(Boolean);
        if (plays.length > 0) tricks.push(plays);
      } else if (Array.isArray(item.plays)) {
        const plays = item.plays.map(normalizePlayEntry).filter(Boolean);
        if (plays.length > 0) tricks.push(plays);
      } else if (Array.isArray(item.cards)) {
        const entry = normalizePlayEntry(item);
        if (!entry) continue;
        const cur = tricks.length > 0 ? tricks[tricks.length - 1] : null;
        const last = cur && cur.length > 0 ? cur[cur.length - 1] : null;
        const belongs = !!(cur && cur.length < 4 && last && entry.seat !== cur[0].seat && entry.seat === (last.seat + 1) % 4);
        if (belongs) cur.push(entry);
        else tricks.push([entry]);
      }
    }
  }

  let curPlays = [];
  if (Array.isArray(currentTrick)) {
    curPlays = currentTrick.map(normalizePlayEntry).filter(Boolean);
  } else if (currentTrick && Array.isArray(currentTrick.plays)) {
    curPlays = currentTrick.plays.map(normalizePlayEntry).filter(Boolean);
  }

  if (curPlays.length > 0) {
    const histKeys = [];
    flatCardKeysFromHistory(playedHistory, histKeys);
    const curKeys = [];
    for (const p of curPlays) for (const c of p.cards) curKeys.push(cardKey(c));
    let alreadyIncluded = false;
    if (histKeys.length >= curKeys.length && curKeys.length > 0) {
      const offset = histKeys.length - curKeys.length;
      alreadyIncluded = true;
      for (let i = 0; i < curKeys.length; i++) {
        if (histKeys[offset + i] !== curKeys[i]) { alreadyIncluded = false; break; }
      }
    }
    if (!alreadyIncluded) {
      const lastTrick = tricks.length > 0 ? tricks[tricks.length - 1] : null;
      const tail = lastTrick && lastTrick.length > 0 ? lastTrick[lastTrick.length - 1] : null;
      if (lastTrick && lastTrick.length < 4 && tail && curPlays[0].seat === (tail.seat + 1) % 4 && curPlays[0].seat !== lastTrick[0].seat) {
        for (const p of curPlays) {
          if (lastTrick.length < 4) lastTrick.push(p);
          else tricks.push([p]);
        }
      } else {
        tricks.push(curPlays);
      }
    }
  }
  return tricks;
}

function consumeCardFromPool(poolCounts, card, seenIds) {
  if (!card) return;
  if (card.id) {
    if (seenIds.has(card.id)) return;
    seenIds.add(card.id);
  }
  const key = cardKey(card);
  if (!key || !poolCounts.has(key)) return;
  poolCounts.set(key, Math.max(0, poolCounts.get(key) - 1));
}

function consumeHistoryCards(poolCounts, history, seenIds) {
  if (!Array.isArray(history)) return;
  for (const item of history) {
    if (!item) continue;
    if (Array.isArray(item)) {
      consumeHistoryCards(poolCounts, item, seenIds);
    } else if (Array.isArray(item.cards)) {
      for (const c of item.cards) consumeCardFromPool(poolCounts, c, seenIds);
    } else if (Array.isArray(item.plays)) {
      consumeHistoryCards(poolCounts, item.plays, seenIds);
    }
  }
}

function extractKnownCards(callHistory, trumpRank, mySeat, playedKeysBySeat) {
  const out = createSeatArrays();
  if (!Array.isArray(callHistory)) return out;
  for (const entry of callHistory) {
    if (!entry || typeof entry !== 'object') continue;
    const seatRaw = entry.seat !== undefined ? entry.seat
      : (entry.playerIndex !== undefined ? entry.playerIndex
        : (entry.playerIdx !== undefined ? entry.playerIdx
          : (entry.position !== undefined ? entry.position
            : (entry.declarer && typeof entry.declarer === 'object' ? entry.declarer.seat : entry.caller))));
    const seat = normalizeSeat(seatRaw);
    if (seat < 0 || seat === mySeat) continue;
    let rawCards = [];
    if (Array.isArray(entry.cards) && entry.cards.length > 0) rawCards = entry.cards;
    else if (entry.card) rawCards = [entry.card];
    else if (entry.rank !== undefined || entry.cardValue !== undefined || entry.value !== undefined) {
      // 兼容 benchmark 的 declare 记录（rank + cards:[]）与 {value, suit} 形式
      const value = entry.rank !== undefined ? entry.rank : (entry.value !== undefined ? entry.value : entry.cardValue);
      rawCards = [{ suit: entry.suit, value }];
    }
    for (const rc of rawCards) {
      const c = normalizeCard(rc);
      if (!c || !c.suit || !c.value) continue;
      const isLevelCard = trumpRank !== undefined && trumpRank !== null && c.value === trumpRank;
      if (!isLevelCard) continue;
      const played = playedKeysBySeat && playedKeysBySeat[seat];
      if (played && played.has(`${c.suit}|${c.value}`)) continue;
      out[seat].push({ seat, card: c, key: `${c.suit}|${c.value}` });
    }
  }
  return out;
}

function buildBeliefState(params = {}) {
  const {
    mySeat: rawMySeat,
    myHand,
    playedHistory,
    currentTrick,
    bankerSeat: rawBankerSeat,
    bottomCards,
    trumpSuit,
    trumpRank,
    callHistory,
    handCounts
  } = params;

  const mySeat = normalizeSeat(rawMySeat);
  const bankerSeat = normalizeSeat(rawBankerSeat);
  const followsPairRule = params.mustFollowPair !== undefined
    ? !!params.mustFollowPair
    : (params.rulesMustFollowPair !== undefined ? !!params.rulesMustFollowPair : MUST_FOLLOW_PAIR);
  const rank = trumpRank !== undefined && trumpRank !== null ? trumpRank : params.currentLevel;
  const myHandCards = Array.isArray(myHand) ? myHand.filter(Boolean) : [];
  const isBankerView = mySeat >= 0 && mySeat === bankerSeat;
  const safeBottom = isBankerView && Array.isArray(bottomCards) ? bottomCards.filter(Boolean) : null;

  const poolCounts = new Map(DECK_INFO.counts);
  const seenIds = new Set();
  for (const c of myHandCards) consumeCardFromPool(poolCounts, c, seenIds);

  const histKeys = [];
  flatCardKeysFromHistory(playedHistory, histKeys);
  consumeHistoryCards(poolCounts, playedHistory, seenIds);

  if (Array.isArray(currentTrick) || (currentTrick && Array.isArray(currentTrick.plays))) {
    const curList = Array.isArray(currentTrick) ? currentTrick : currentTrick.plays;
    const curKeys = [];
    for (const p of curList) {
      if (p && Array.isArray(p.cards)) for (const c of p.cards) if (c) curKeys.push(cardKey(c));
    }
    const alreadyTail = histKeys.length >= curKeys.length && curKeys.length > 0 &&
      histKeys.slice(histKeys.length - curKeys.length).every((k, i) => k === curKeys[i]);
    if (!alreadyTail) consumeHistoryCards(poolCounts, curList, seenIds);
  }

  if (isBankerView && safeBottom) {
    for (const c of safeBottom) consumeCardFromPool(poolCounts, c, seenIds);
  }

  const tricks = extractTricks(playedHistory, currentTrick);

  const voidSuits = createSeatSets();
  const noPairSuits = createSeatSets();
  const suitSignal = createSeatObjects();
  const playedKeysBySeat = createSeatSets();

  for (const trick of tricks) {
    for (const p of trick) {
      for (const c of p.cards) {
        const nc = normalizeCard(c);
        if (nc) playedKeysBySeat[p.seat].add(`${nc.suit}|${nc.value}`);
      }
    }
    const lead = trick[0];
    if (!lead || !lead.cards.length) continue;
    const leadSuit = getEffSuit(lead.cards[0], trumpSuit, rank);
    if (!leadSuit) continue;

    for (let i = 1; i < trick.length; i++) {
      const p = trick[i];
      if (voidSuits[p.seat] && p.cards.some(c => getEffSuit(c, trumpSuit, rank) !== leadSuit)) {
        voidSuits[p.seat].add(leadSuit);
      }
    }

    if (followsPairRule && lead.cards.length >= 2) {
      const leadType = getPlayType(lead.cards);
      if (leadType === 2 || leadType === 3) {
        for (let i = 1; i < trick.length; i++) {
          const p = trick[i];
          if (!noPairSuits[p.seat] || p.cards.length < 2) continue;
          const allSameEff = p.cards.every(c => getEffSuit(c, trumpSuit, rank) === leadSuit);
          if (!allSameEff) continue;
          const counts = new Map();
          let hasPair = false;
          for (const c of p.cards) {
            const nc = normalizeCard(c);
            if (!nc) continue;
            const k = `${nc.suit}|${nc.value}`;
            const n = (counts.get(k) || 0) + 1;
            counts.set(k, n);
            if (n >= 2) hasPair = true;
          }
          if (!hasPair) noPairSuits[p.seat].add(leadSuit);
        }
      }
    }

    for (let i = 1; i < trick.length; i++) {
      const p = trick[i];
      if (!suitSignal[p.seat]) continue;
      for (const c of p.cards) {
        const nc = normalizeCard(c);
        if (!nc) continue;
        const eff = getEffSuit(nc, trumpSuit, rank);
        if (eff === leadSuit || eff === 'TRUMP') continue;
        if (getCardScore(nc.value) !== 0) continue;
        if (!DISCOUNT_VALUES.has(nc.value)) continue;
        const prev = suitSignal[p.seat][nc.suit] || 0;
        suitSignal[p.seat][nc.suit] = Math.round((prev - 0.3) * 100) / 100;
      }
    }

    if (mySeat >= 0 && lead.cards.length === 1) {
      const partnerSeat = (mySeat + 2) % 4;
      if (lead.seat === partnerSeat) {
        const lc = normalizeCard(lead.cards[0]);
        if (lc) {
          const eff = getEffSuit(lc, trumpSuit, rank);
          const rankNum = VALUE_RANK[lc.value] || 0;
          if (eff === lc.suit && eff !== 'TRUMP' && getCardScore(lc.value) === 0 && lc.value !== '2' && rankNum > 0 && rankNum <= VALUE_RANK['9']) {
            const prev = suitSignal[partnerSeat][lc.suit] || 0;
            suitSignal[partnerSeat][lc.suit] = Math.round((prev - 0.35) * 100) / 100;
          }
        }
      }
    }
  }

  const knownCards = extractKnownCards(callHistory, rank, mySeat, playedKeysBySeat);
  for (const seat of [0, 1, 2, 3]) {
    if (!knownCards[seat].length) continue;
    const keyUse = new Map();
    const kept = [];
    const remainingForSeat = handCounts ? (Array.isArray(handCounts) ? Number(handCounts[seat]) : Number(handCounts[SEAT_POSITION_ORDER[seat]])) : NaN;
    const limit = Number.isFinite(remainingForSeat) ? Math.max(0, remainingForSeat) : Infinity;
    for (const kc of knownCards[seat]) {
      const availPool = poolCounts.get(kc.key) || 0;
      const already = keyUse.get(kc.key) || 0;
      if (availPool - already <= 0) continue;
      if (kept.length >= limit) continue;
      keyUse.set(kc.key, already + 1);
      kept.push(kc);
    }
    knownCards[seat] = kept;
  }

  const remainingPool = {};
  let remainingTotal = 0;
  for (const [key, count] of poolCounts.entries()) {
    remainingPool[key] = count;
    remainingTotal += count;
  }

  let normalizedHandCounts = null;
  if (handCounts && typeof handCounts === 'object') {
    if (Array.isArray(handCounts)) {
      normalizedHandCounts = [0, 1, 2, 3].map(i => Math.max(0, Math.floor(Number(handCounts[i]) || 0)));
    } else {
      normalizedHandCounts = [0, 0, 0, 0];
      for (const k of Object.keys(handCounts)) {
        const seat = normalizeSeat(k);
        if (seat >= 0) normalizedHandCounts[seat] = Math.max(0, Math.floor(Number(handCounts[k]) || 0));
      }
    }
  }

  return {
    mySeat,
    bankerSeat,
    trumpSuit: trumpSuit !== undefined ? trumpSuit : null,
    trumpRank: rank !== undefined ? rank : null,
    currentLevel: rank !== undefined ? rank : null,
    myHand: myHandCards.slice(),
    bottomCards: safeBottom ? safeBottom.map(c => ({ ...c })) : null,
    bottomCount: DEFAULT_BOTTOM_COUNT,
    deckCount: DECK_INFO.total,
    deckCopiesPerKey: deckCopiesPerKey(),
    remainingPool,
    remainingTotal,
    voidSuits,
    noPairSuits,
    knownCards,
    suitSignal,
    rulesMustFollowPair: followsPairRule,
    handCounts: normalizedHandCounts,
    playedHistoryKeys: histKeys,
    tricksAnalyzed: tricks.length,
    isBankerView
  };
}

function poolEntries(belief) {
  const pool = belief && belief.remainingPool;
  if (!pool) return [];
  if (pool instanceof Map) return Array.from(pool.entries());
  return Object.entries(pool);
}

function countRemainingInEffectiveSuit(belief, effectiveSuit, trumpSuit, trumpRank) {
  const info = resolveTrumpInfo(belief, trumpSuit, trumpRank);
  let sum = 0;
  for (const [key, count] of poolEntries(belief)) {
    if (!count || count <= 0) continue;
    const template = DECK_INFO.templates.get(key);
    if (!template) continue;
    if (getEffSuit(template, info.trumpSuit, info.trumpRank) === effectiveSuit) sum += count;
  }
  return sum;
}

function countRemainingHigherCards(belief, card, trumpSuit, trumpRank) {
  const target = normalizeCard(card);
  if (!belief || !target) return 0;
  const info = resolveTrumpInfo(belief, trumpSuit, trumpRank);
  const eff = getEffSuit(target, info.trumpSuit, info.trumpRank);
  const power = getCardPower(target, info.trumpSuit, info.trumpRank);
  let sum = 0;
  for (const [key, count] of poolEntries(belief)) {
    if (!count || count <= 0) continue;
    const template = DECK_INFO.templates.get(key);
    if (!template) continue;
    const tEff = getEffSuit(template, info.trumpSuit, info.trumpRank);
    if (tEff !== eff) continue;
    if (getCardPower(template, info.trumpSuit, info.trumpRank) > power) sum += count;
  }
  return sum;
}

function countRemainingHigherPair(belief, card, trumpSuit, trumpRank) {
  const target = normalizeCard(card);
  if (!belief || !target) return 0;
  const info = resolveTrumpInfo(belief, trumpSuit, trumpRank);
  const eff = getEffSuit(target, info.trumpSuit, info.trumpRank);
  const power = getCardPower(target, info.trumpSuit, info.trumpRank);
  let pairs = 0;
  for (const [key, count] of poolEntries(belief)) {
    if (!count || count < 2) continue;
    const template = DECK_INFO.templates.get(key);
    if (!template) continue;
    const tEff = getEffSuit(template, info.trumpSuit, info.trumpRank);
    if (tEff !== eff) continue;
    if (getCardPower(template, info.trumpSuit, info.trumpRank) > power) {
      pairs += Math.floor(count / 2);
    }
  }
  return pairs;
}

function normalizeRng(rng) {
  return typeof rng === 'function' ? rng : () => Math.random();
}

function pickWeightedIndex(items, weightFn, rng) {
  let total = 0;
  const weights = new Array(items.length);
  for (let i = 0; i < items.length; i++) {
    let w = Number(weightFn(items[i], i));
    if (!Number.isFinite(w) || w < 0) w = 0;
    weights[i] = w;
    total += w;
  }
  if (!(total > 0)) {
    const idx = Math.floor(rng() * items.length);
    return Math.max(0, Math.min(items.length - 1, idx));
  }
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return items.length - 1;
}

function normalizeHandCounts(handCounts) {
  const out = [0, 0, 0, 0];
  if (Array.isArray(handCounts)) {
    for (let i = 0; i < 4; i++) out[i] = Math.max(0, Math.floor(Number(handCounts[i]) || 0));
  } else if (handCounts && typeof handCounts === 'object') {
    for (const k of Object.keys(handCounts)) {
      const seat = normalizeSeat(k);
      if (seat >= 0) out[seat] = Math.max(0, Math.floor(Number(handCounts[k]) || 0));
    }
  }
  return out;
}

function buryWeightForTemplate(template, poolCount, trumpSuit, trumpRank) {
  const eff = getEffSuit(template, trumpSuit, trumpRank);
  if (eff === 'TRUMP') {
    if (template.jokerType || template.value === trumpRank) return 0.02;
    return 0.25;
  }
  if (template.value === 'A') return 0.35;
  if (poolCount >= 2) return 0.35;
  return 1.0;
}

function templateForKey(key) {
  return DECK_INFO.templates.get(key) || null;
}

function readKnownBySeat(belief) {
  const out = createSeatArrays();
  const known = belief && belief.knownCards;
  if (!known || typeof known !== 'object') return out;
  for (const seat of [0, 1, 2, 3]) {
    const list = Array.isArray(known[seat]) ? known[seat] : [];
    for (const item of list) {
      const card = item && typeof item === 'object' && item.card ? item.card : item;
      const nc = normalizeCard(card);
      if (!nc || !nc.suit || !nc.value) continue;
      const key = `${nc.suit}|${nc.value}`;
      if (!DECK_INFO.templates.has(key)) continue;
      out[seat].push(key);
    }
  }
  return out;
}

function buildWorld(belief, mySeat, bankerSeat, idleView, handsKeys, bottomKeys, fallback, attempts) {
  let uid = 0;
  const makeCard = (key) => {
    const tpl = templateForKey(key);
    if (!tpl) return null;
    uid++;
    return {
      id: `sim-${uid}-${tpl.suit}-${tpl.value}`,
      suit: tpl.suit,
      value: tpl.value,
      score: getCardScore(tpl.value),
      isJoker: !!tpl.isJoker,
      jokerType: tpl.jokerType || null
    };
  };
  const hands = { 0: [], 1: [], 2: [], 3: [] };
  for (const seat of [0, 1, 2, 3]) {
    if (seat === mySeat) {
      hands[seat] = Array.isArray(belief.myHand) ? belief.myHand.slice() : [];
      continue;
    }
    const keys = Array.isArray(handsKeys[seat]) ? handsKeys[seat] : [];
    hands[seat] = keys.map(makeCard).filter(Boolean);
  }
  let bottom = [];
  if (idleView) {
    bottom = bottomKeys.map(makeCard).filter(Boolean);
  } else if (Array.isArray(belief.bottomCards)) {
    bottom = belief.bottomCards.map(c => ({ ...c }));
  }
  return {
    hands,
    bottom,
    mySeat,
    bankerSeat,
    perspective: idleView ? 'idle' : 'banker',
    fallback: !!fallback,
    attempts
  };
}

function trySampleOnce(belief, cfg, rng) {
  const { mySeat, idleView, handCounts, bottomCount, trumpSuit, trumpRank } = cfg;
  const pool = new Map();
  for (const [key, count] of poolEntries(belief)) {
    if (count > 0) pool.set(key, count);
  }
  const knownBySeat = readKnownBySeat(belief);

  const reserved = new Map();
  const needs = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    if (s !== mySeat) needs[s] = handCounts[s];
  }
  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    let left = needs[s];
    for (const key of knownBySeat[s]) {
      if (left <= 0) break;
      const avail = pool.get(key) || 0;
      const used = reserved.get(key) || 0;
      if (avail - used <= 0) continue;
      reserved.set(key, used + 1);
      left--;
    }
  }

  const bottomKeys = [];
  const usedNonReserved = new Map();
  if (idleView) {
    for (let pick = 0; pick < bottomCount; pick++) {
      const candidates = [];
      for (const [key, count] of pool.entries()) {
        const avail = count - (usedNonReserved.get(key) || 0) - (reserved.get(key) || 0);
        if (avail > 0) candidates.push(key);
      }
      if (candidates.length === 0) return null;
      const idx = pickWeightedIndex(candidates, (key) => {
        const tpl = templateForKey(key);
        if (!tpl) return 0;
        return buryWeightForTemplate(tpl, pool.get(key) || 0, trumpSuit, trumpRank);
      }, rng);
      const chosen = candidates[idx];
      usedNonReserved.set(chosen, (usedNonReserved.get(chosen) || 0) + 1);
      bottomKeys.push(chosen);
    }
  }
  for (const [key, n] of usedNonReserved.entries()) {
    pool.set(key, (pool.get(key) || 0) - n);
  }

  const handsKeys = { 0: [], 1: [], 2: [], 3: [] };
  const seatKeyCounts = [new Map(), new Map(), new Map(), new Map()];
  const voidSuits = belief.voidSuits || createSeatSets();
  const noPairSuits = belief.noPairSuits || createSeatSets();

  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    for (const key of knownBySeat[s]) {
      if (needs[s] <= 0) break;
      if ((pool.get(key) || 0) <= 0) continue;
      const tpl = templateForKey(key);
      if (!tpl) continue;
      const eff = getEffSuit(tpl, trumpSuit, trumpRank);
      if (voidSuits[s] && voidSuits[s].has(eff)) continue;
      pool.set(key, pool.get(key) - 1);
      needs[s]--;
      handsKeys[s].push(key);
      seatKeyCounts[s].set(key, (seatKeyCounts[s].get(key) || 0) + 1);
    }
  }

  const remaining = [];
  for (const [key, count] of pool.entries()) {
    for (let i = 0; i < count; i++) remaining.push(key);
  }

  const restrictionOf = (key) => {
    const tpl = templateForKey(key);
    if (!tpl) return 0;
    const eff = getEffSuit(tpl, trumpSuit, trumpRank);
    let cnt = 0;
    for (let s = 0; s < 4; s++) {
      if (s === mySeat) continue;
      if (voidSuits[s] && voidSuits[s].has(eff)) cnt++;
    }
    return cnt;
  };
  const decorated = remaining.map((key, idx) => ({ key, idx, r: restrictionOf(key), tie: rng() }));
  decorated.sort((a, b) => {
    if (b.r !== a.r) return b.r - a.r;
    if (a.tie !== b.tie) return a.tie - b.tie;
    return a.idx - b.idx;
  });

  for (const item of decorated) {
    const key = item.key;
    const tpl = templateForKey(key);
    if (!tpl) return null;
    const eff = getEffSuit(tpl, trumpSuit, trumpRank);
    const eligible = [];
    for (let s = 0; s < 4; s++) {
      if (s === mySeat || needs[s] <= 0) continue;
      if (voidSuits[s] && voidSuits[s].has(eff)) continue;
      eligible.push(s);
    }
    if (eligible.length === 0) return null;
    const idx = pickWeightedIndex(eligible, (s) => {
      if (noPairSuits[s] && noPairSuits[s].has(eff) && (seatKeyCounts[s].get(key) || 0) >= 1) return 0.05;
      return needs[s];
    }, rng);
    const seat = eligible[idx];
    handsKeys[seat].push(key);
    needs[seat]--;
    seatKeyCounts[seat].set(key, (seatKeyCounts[seat].get(key) || 0) + 1);
  }

  for (let s = 0; s < 4; s++) {
    if (s === mySeat) continue;
    if (needs[s] !== 0) return null;
  }
  return { handsKeys, bottomKeys };
}

function fallbackSample(belief, cfg, rng) {
  const { mySeat, bankerSeat, idleView, handCounts, bottomCount } = cfg;
  const pool = new Map();
  for (const [key, count] of poolEntries(belief)) {
    if (count > 0) pool.set(key, count);
  }
  const all = [];
  for (const [key, count] of pool.entries()) {
    for (let i = 0; i < count; i++) all.push(key);
  }
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  const bottomKeys = [];
  let cursor = 0;
  if (idleView) {
    for (let i = 0; i < bottomCount && cursor < all.length; i++) {
      bottomKeys.push(all[cursor++]);
    }
  }
  const rest = all.slice(cursor);
  const needs = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) if (s !== mySeat) needs[s] = handCounts[s];
  const handsKeys = { 0: [], 1: [], 2: [], 3: [] };
  for (const key of rest) {
    const eligible = [];
    for (let s = 0; s < 4; s++) {
      if (s === mySeat || needs[s] <= 0) continue;
      eligible.push(s);
    }
    if (eligible.length === 0) continue;
    const idx = pickWeightedIndex(eligible, (s) => needs[s], rng);
    const seat = eligible[idx];
    handsKeys[seat].push(key);
    needs[seat]--;
  }
  return buildWorld(belief, mySeat, bankerSeat, idleView, handsKeys, bottomKeys, true, MAX_SAMPLE_ATTEMPTS);
}

function sampleWorldHands(belief, options = {}) {
  if (!belief || typeof belief !== 'object') return null;
  try {
    const mySeat = normalizeSeat(options.mySeat !== undefined ? options.mySeat : belief.mySeat);
    if (mySeat < 0) return null;
    const bankerRaw = options.bankerSeat !== undefined ? options.bankerSeat : belief.bankerSeat;
    const bankerSeat = normalizeSeat(bankerRaw);
    const idleView = mySeat !== bankerSeat;
    const handCountsRaw = options.handCounts !== undefined ? options.handCounts : belief.handCounts;
    if (!handCountsRaw) return null;
    const handCounts = normalizeHandCounts(handCountsRaw);
    const rng = normalizeRng(options.rng);
    let bottomCount = 0;
    if (idleView) {
      if (options.bottomCount !== undefined && options.bottomCount !== null && Number.isFinite(Number(options.bottomCount))) {
        bottomCount = Math.max(0, Math.floor(Number(options.bottomCount)));
      } else if (belief.bottomCount !== undefined && Number.isFinite(Number(belief.bottomCount))) {
        bottomCount = Math.max(0, Math.floor(Number(belief.bottomCount)));
      } else {
        bottomCount = DEFAULT_BOTTOM_COUNT;
      }
    }
    const trumpInfo = resolveTrumpInfo(belief);
    const cfg = {
      mySeat,
      bankerSeat,
      idleView,
      handCounts,
      bottomCount,
      trumpSuit: trumpInfo.trumpSuit,
      trumpRank: trumpInfo.trumpRank
    };

    let unknownTotal = 0;
    for (const [, count] of poolEntries(belief)) {
      if (count > 0) unknownTotal += count;
    }
    let expected = idleView ? bottomCount : 0;
    for (let s = 0; s < 4; s++) if (s !== mySeat) expected += handCounts[s];
    if (unknownTotal !== expected) return null;

    for (let attempt = 0; attempt < MAX_SAMPLE_ATTEMPTS; attempt++) {
      try {
        const res = trySampleOnce(belief, cfg, rng);
        if (res) {
          return buildWorld(belief, mySeat, bankerSeat, idleView, res.handsKeys, res.bottomKeys, false, attempt + 1);
        }
      } catch (_e) {
        // 单次失败继续重试
      }
    }
    return fallbackSample(belief, cfg, rng);
  } catch (_e) {
    return null;
  }
}

module.exports = {
  buildBeliefState,
  countRemainingHigherCards,
  countRemainingHigherPair,
  countRemainingInEffectiveSuit,
  sampleWorldHands,
  getEffSuit,
  normalizeSeat,
  normalizeCard,
  MUST_FOLLOW_PAIR,
  DEFAULT_BOTTOM_COUNT,
  DECK_SIZE: DECK_INFO.total,
  DECK_COPIES_PER_KEY: deckCopiesPerKey()
};
