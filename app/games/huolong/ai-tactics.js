/**
 * 攉龙四大核心战术计算模块（统一"等效桌面分"量纲：1.0 = 1 点游戏分）
 * 纯函数、无 DOM、无全局随机副作用；规则口径全部复用 rules.js / ai-belief.js。
 */
const {
  SUITS,
  VALUE_RANK,
  getCardScore,
  getCardPower,
  getPlayType,
  isMainCard,
  getSuitForNthJoker
} = require('./rules');
const settlement = require('./settlement');
const {
  getEffSuit,
  countRemainingHigherCards,
  countRemainingHigherPair,
  countRemainingInEffectiveSuit,
  normalizeCard,
  normalizeSeat,
  DEFAULT_BOTTOM_COUNT
} = require('./ai-belief');
const bottomOptimizer = require('./ai/bottom-optimizer');
const bottomGuard = require('./ai/bottom-guard');

// settlement.js 目前未导出 thresholds 常量（只内联 120/300 判定）；回退值取 docs/plan.md Task3 阶梯 [0,40,80,120,160,200]，调用方可传 thresholds 覆盖
const PLAN_THRESHOLDS = Object.freeze([0, 40, 80, 120, 160, 200]);

function resolveThresholds(input) {
  const clean = (arr) => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const nums = arr.map(Number).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    return nums.length > 0 ? nums : null;
  };
  const fromInput = clean(input);
  if (fromInput) return fromInput;
  const candidates = [
    settlement && settlement.THRESHOLDS,
    settlement && settlement.IDLE_SCORE_THRESHOLDS,
    settlement && settlement.LEVEL_THRESHOLDS,
    settlement && settlement.UPGRADE_THRESHOLDS,
    settlement && settlement.SCORE_THRESHOLDS
  ];
  for (const c of candidates) {
    const fromSettlement = clean(c);
    if (fromSettlement) return fromSettlement;
  }
  return PLAN_THRESHOLDS;
}

/**
 * Stage 95 温和临界门槛保护（1.0 = 基准）：
 * - trickPoints>=10（或最后一手保底）且 idleScore ∈ [95,115] ∪ [135,155] → 1.25
 * - idleScore>=120 且 unseenPoints+40 < nextThreshold-idleScore → 0.75
 * - 其余严格返回 1.00
 */
function calcThresholdUrgency(idleScore, remainingUnseenPoints, thresholds, extra) {
  const score = Number.isFinite(Number(idleScore)) ? Number(idleScore) : 0;
  const remaining = Number.isFinite(Number(remainingUnseenPoints)) ? Math.max(0, Number(remainingUnseenPoints)) : 0;
  const ts = resolveThresholds(thresholds);
  let nextT = null;
  for (const t of ts) {
    if (t > score) { nextT = t; break; }
  }
  if (nextT === null) nextT = ts[ts.length - 1] + 40;
  const gap = nextT - score;
  if (extra && typeof extra === 'object') {
    const trickPoints = Number.isFinite(Number(extra.trickPoints)) ? Number(extra.trickPoints) : 0;
    const isLastPlay = Boolean(extra.isLastPlay);
    const inCriticalBand = (score >= 95 && score <= 115) || (score >= 135 && score <= 155);
    if ((trickPoints >= 10 || isLastPlay) && inCriticalBand) return 1.25;
    if (score >= 120 && remaining + 40 < gap) return 0.75;
    return 1.0;
  }
  if (gap > remaining + 40) return 0.40;
  if (nextT === 120 && gap <= 40) return 1.0 + 0.9 * (1 - gap / 40);
  if (nextT !== 120 && gap <= 25) return 1.0 + 0.45 * (1 - gap / 25);
  return 1.0;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function toEntry(card, idx) {
  const nc = normalizeCard(card);
  return {
    card,
    idx,
    suit: nc ? nc.suit : card.suit,
    value: nc ? nc.value : card.value,
    score: nc ? nc.score : getCardScore(card && card.value),
    key: `${nc ? nc.suit : card.suit}|${nc ? nc.value : card.value}`
  };
}

function isMainEntry(entry, trumpSuit, trumpRank) {
  return getEffSuit(entry.card, trumpSuit, trumpRank) === 'TRUMP';
}

function entryPower(entry, trumpSuit, trumpRank) {
  return getCardPower(normalizeCard(entry.card) || entry.card, trumpSuit, trumpRank);
}

function discardPriority(entry, origCounts, trumpSuit, trumpRank) {
  const main = isMainEntry(entry, trumpSuit, trumpRank);
  if (main) {
    return -entryPower(entry, trumpSuit, trumpRank);
  }
  const rank = VALUE_RANK[entry.value] || 0;
  if (entry.value === 'A') return 5;
  const cnt = origCounts.get(entry.key) || 1;
  if (cnt >= 2) return 45 - rank;
  if (entry.score === 0) return 100 - rank;
  return 70 - rank;
}

function fillPriority(entry, mode, origCounts, trumpSuit, trumpRank) {
  const main = isMainEntry(entry, trumpSuit, trumpRank);
  if (mode === 'offFirst') {
    return discardPriority(entry, origCounts, trumpSuit, trumpRank);
  }
  const rank = VALUE_RANK[entry.value] || 0;
  if (!main) {
    if (entry.value !== 'A' && entry.score === 0) {
      const cnt = origCounts.get(entry.key) || 1;
      return cnt >= 2 ? 90 - rank : 100 - rank;
    }
    return 20 - rank;
  }
  const nc = normalizeCard(entry.card);
  const special = !!(nc && (nc.jokerType || entry.value === trumpRank));
  const power = entryPower(entry, trumpSuit, trumpRank);
  if (special) return -1000 - power;
  const scorePenalty = entry.score > 0 ? 15 : 0;
  return 65 - scorePenalty - (power - 5000) * 0.04;
}

function sortedByFill(entries, mode, origCounts, trumpSuit, trumpRank) {
  return entries
    .map((e) => ({ e, p: fillPriority(e, mode, origCounts, trumpSuit, trumpRank) }))
    .sort((a, b) => {
      if (b.p !== a.p) return b.p - a.p;
      return a.e.idx - b.e.idx;
    })
    .map(x => x.e);
}

function evaluateBottomCandidate(selected, entries, ctx) {
  const { trumpSuit, trumpRank, origCounts, origOffSuitCounts } = ctx;
  const selectedSet = new Set(selected.map(e => e.idx));
  const remaining = entries.filter(e => !selectedSet.has(e.idx));

  let trumpCount = 0;
  let masterTrumpCount = 0;
  const remainingOffCounts = new Map();
  const remKeyCounts = new Map();
  for (const e of remaining) {
    if (isMainEntry(e, trumpSuit, trumpRank)) {
      trumpCount++;
      const p = entryPower(e, trumpSuit, trumpRank);
      const nc = normalizeCard(e.card);
      const isMaster = !!(nc && (nc.jokerType || e.value === trumpRank || e.value === '2')) || p >= 6000;
      if (isMaster) masterTrumpCount++;
    } else {
      remainingOffCounts.set(e.suit, (remainingOffCounts.get(e.suit) || 0) + 1);
      remKeyCounts.set(e.key, (remKeyCounts.get(e.key) || 0) + 1);
    }
  }

  const bottomSafety = clamp01((trumpCount - 6) * 0.12 + masterTrumpCount * 0.25);

  let voidCount = 0;
  for (const [suit, count] of origOffSuitCounts.entries()) {
    if (count > 0 && (remainingOffCounts.get(suit) || 0) === 0) voidCount++;
  }
  let voidBonus = 0;
  if (voidCount === 1) voidBonus = 22;
  else if (voidCount >= 2) voidBonus = 37;
  if (trumpCount < 7) voidBonus *= 0.5;

  let structureScore = 0;
  const suitsToCheck = new Set();
  for (const e of remaining) if (!isMainEntry(e, trumpSuit, trumpRank)) suitsToCheck.add(e.suit);
  for (const suit of suitsToCheck) {
    const rankCounts = new Map();
    for (const e of remaining) {
      if (e.suit === suit && !isMainEntry(e, trumpSuit, trumpRank)) {
        rankCounts.set(e.value, (rankCounts.get(e.value) || 0) + 1);
      }
    }
    if ((rankCounts.get('A') || 0) >= 2) structureScore += 12;
    for (const [value, count] of rankCounts.entries()) {
      if (value === 'A') continue;
      if (count >= 2) structureScore += 8;
    }
    const pairRanks = [];
    for (const [value, count] of rankCounts.entries()) {
      if (count >= 2 && VALUE_RANK[value] > 0) pairRanks.push(VALUE_RANK[value]);
    }
    pairRanks.sort((a, b) => a - b);
    for (let i = 1; i < pairRanks.length; i++) {
      if (pairRanks[i] === pairRanks[i - 1] + 1) structureScore += 18;
    }
  }

  const buriedByKey = new Map();
  const buriedOffBySuit = new Map();
  let buriedPoints = 0;
  for (const e of selected) {
    buriedByKey.set(e.key, (buriedByKey.get(e.key) || 0) + 1);
    buriedPoints += e.score || 0;
    if (!isMainEntry(e, trumpSuit, trumpRank)) {
      buriedOffBySuit.set(e.suit, (buriedOffBySuit.get(e.suit) || 0) + 1);
    }
  }

  for (const [key, orig] of origCounts.entries()) {
    if (orig < 2) continue;
    const probe = entries.find(e => e.key === key);
    if (probe && isMainEntry(probe, trumpSuit, trumpRank)) continue;
    const buried = buriedByKey.get(key) || 0;
    if (buried > 0 && orig - buried > 0) structureScore -= 16;
  }

  for (const e of selected) {
    if (isMainEntry(e, trumpSuit, trumpRank)) continue;
    if (e.value !== 'A') continue;
    const suitCleared = (remainingOffCounts.get(e.suit) || 0) === 0;
    const exempt = suitCleared && masterTrumpCount >= 1;
    if (!exempt) structureScore -= 10;
  }

  let pointScore;
  if (bottomSafety >= 0.65) pointScore = buriedPoints * 0.40 * bottomSafety;
  else pointScore = -buriedPoints * (1.25 - bottomSafety);

  const total = voidBonus + structureScore + pointScore;
  return {
    total,
    breakdown: {
      voidBonus,
      structureScore,
      pointScore,
      bottomSafety,
      trumpCount,
      masterTrumpCount,
      voidCount,
      buriedPoints
    }
  };
}

function chooseOptimalBottom(hand, options = {}) {
  const handArr = Array.isArray(hand) ? hand.filter(Boolean) : [];
  const trumpSuit = options.trumpSuit;
  const trumpRank = options.trumpRank !== undefined ? options.trumpRank : options.currentLevel;
  const rawBottom = Number(options.bottomCount);
  // DEFAULT_BOTTOM_COUNT=6 对齐 index.js 底牌 deck.slice(156,162) 与抬底 6 张
  const bottomCount = Number.isFinite(rawBottom) && rawBottom > 0 ? Math.floor(rawBottom) : DEFAULT_BOTTOM_COUNT;
  if (handArr.length <= bottomCount) {
    return {
      cards: handArr.slice(),
      cardIds: handArr.map(c => c && c.id).filter(Boolean),
      score: 0,
      breakdown: {
        voidBonus: 0, structureScore: 0, pointScore: 0, bottomSafety: 0,
        trumpCount: 0, masterTrumpCount: 0, voidCount: 0, buriedPoints: 0
      },
      candidatesEvaluated: 1,
      candidatesGenerated: 1,
      bottomCount
    };
  }

  const entries = handArr.map((c, idx) => toEntry(c, idx));
  const origCounts = new Map();
  const origOffSuitCounts = new Map();
  const offGroups = new Map();
  for (const e of entries) {
    origCounts.set(e.key, (origCounts.get(e.key) || 0) + 1);
    if (!isMainEntry(e, trumpSuit, trumpRank)) {
      origOffSuitCounts.set(e.suit, (origOffSuitCounts.get(e.suit) || 0) + 1);
      if (!offGroups.has(e.suit)) offGroups.set(e.suit, []);
      offGroups.get(e.suit).push(e);
    }
  }
  const offSuits = Array.from(offGroups.keys());
  const sortedGroups = new Map();
  for (const suit of offSuits) {
    const g = offGroups.get(suit).slice().sort((a, b) => {
      const pa = discardPriority(a, origCounts, trumpSuit, trumpRank);
      const pb = discardPriority(b, origCounts, trumpSuit, trumpRank);
      if (pb !== pa) return pb - pa;
      return a.idx - b.idx;
    });
    sortedGroups.set(suit, g);
  }

  const combos = [];
  combos.push([]);
  for (const suit of offSuits) {
    const g = offGroups.get(suit);
    if (g.length <= bottomCount) combos.push(g.slice());
  }
  for (let i = 0; i < offSuits.length; i++) {
    for (let j = i + 1; j < offSuits.length; j++) {
      const g1 = offGroups.get(offSuits[i]);
      const g2 = offGroups.get(offSuits[j]);
      if (g1.length + g2.length <= bottomCount) combos.push([...g1, ...g2]);
    }
  }
  for (const suit of offSuits) {
    const g = sortedGroups.get(suit);
    const maxK = Math.min(g.length, bottomCount);
    for (let k = 1; k <= maxK; k++) combos.push(g.slice(0, k));
  }
  for (let i = 0; i < offSuits.length; i++) {
    for (let j = i + 1; j < offSuits.length; j++) {
      const g1 = sortedGroups.get(offSuits[i]);
      const g2 = sortedGroups.get(offSuits[j]);
      for (let k1 = 1; k1 <= Math.min(g1.length, bottomCount - 1); k1++) {
        for (let k2 = 1; k2 <= Math.min(g2.length, bottomCount - k1); k2++) {
          combos.push([...g1.slice(0, k1), ...g2.slice(0, k2)]);
        }
      }
    }
  }

  const MODES = ['offFirst', 'trumpBeforePoints'];
  const seen = new Set();
  const candidates = [];
  const MAX_CANDIDATES = 150;
  for (const forced of combos) {
    if (candidates.length >= MAX_CANDIDATES) break;
    const forcedSet = new Set(forced.map(e => e.idx));
    const rest = entries.filter(e => !forcedSet.has(e.idx));
    const need = bottomCount - forced.length;
    for (const mode of MODES) {
      if (candidates.length >= MAX_CANDIDATES) break;
      const sortedRest = sortedByFill(rest, mode, origCounts, trumpSuit, trumpRank);
      const selected = forced.concat(sortedRest.slice(0, need));
      const sig = selected.map(e => e.idx).sort((a, b) => a - b).join(',');
      if (seen.has(sig)) continue;
      seen.add(sig);
      candidates.push(selected);
    }
  }

  const evalCtx = { trumpSuit, trumpRank, origCounts, origOffSuitCounts };
  let best = null;
  let bestResult = null;
  for (const selected of candidates) {
    const res = evaluateBottomCandidate(selected, entries, evalCtx);
    if (!best || res.total > best.total) {
      best = { total: res.total, breakdown: res.breakdown, selected };
      bestResult = res;
    }
  }

  const greedyResult = {
    cards: best.selected.map(e => e.card),
    cardIds: best.selected.map(e => e.card && e.card.id).filter(Boolean),
    score: best.total,
    breakdown: bestResult.breakdown,
    candidatesEvaluated: candidates.length,
    candidatesGenerated: combos.length * MODES.length,
    bottomCount
  };
  if (options.tactics !== false && options.tacticsBottom !== false && options.fastBottomSearch === true && !options.disableBottomSearch) {
    const sc = require('./ai/fast-bottom-search').searchBestBottom(handArr, greedyResult.cards, trumpSuit, trumpRank, { bottomCount, dealerSeat: options.dealerSeat || 0, flags: options });
    if (Array.isArray(sc) && sc.length === bottomCount && sc !== greedyResult.cards) {
      return { ...greedyResult, cards: sc, cardIds: sc.map(c => c && c.id).filter(Boolean) };
    }
  }
  if (options.tacticsBottomOptimizer || options.tacticsBottomCombo || options.useBottomOptimizer) {
    const opt = bottomOptimizer.optimizeBottom(handArr, {
      trumpSuit,
      trumpRank,
      bottomCount,
      greedyCards: greedyResult.cards,
      weights: options.optimizerWeights
    });
    if (opt && Array.isArray(opt.cards) && opt.cards.length === bottomCount) {
      return {
        ...opt,
        candidatesGenerated: candidates.length
      };
    }
  }
  if (options.tacticsBottomSafeGuard) {
    const guardedCards = bottomGuard.guardBottomCards(handArr, greedyResult.cards, trumpSuit, trumpRank, {
      bottomCount,
      weights: options.guardWeights
    });
    if (Array.isArray(guardedCards) && guardedCards.length === bottomCount) {
      return {
        ...greedyResult,
        cards: guardedCards,
        cardIds: guardedCards.map(c => c && c.id).filter(Boolean),
        guarded: guardedCards !== greedyResult.cards
      };
    }
  }
  return greedyResult;
}

function isPairOrTractor(cards, trumpSuit, trumpRank) {
  if (!Array.isArray(cards) || cards.length < 2) return false;
  if (getPlayType(cards) >= 2) return true;
  const groups = new Map();
  let effSuit = null;
  for (const c of cards) {
    const nc = normalizeCard(c);
    if (!nc) return false;
    const eff = getEffSuit(nc, trumpSuit, trumpRank);
    if (effSuit === null) effSuit = eff;
    else if (eff !== effSuit) return false;
    const k = `${nc.suit}|${nc.value}`;
    groups.set(k, (groups.get(k) || 0) + 1);
  }
  if (groups.size < 2) return false;
  for (const n of groups.values()) {
    if (n < 2 || n % 2 !== 0) return false;
  }
  const ranks = [];
  for (const k of groups.keys()) {
    const value = k.split('|')[1];
    const r = VALUE_RANK[value];
    if (!r) return false;
    ranks.push(r);
  }
  ranks.sort((a, b) => a - b);
  if (new Set(ranks).size !== ranks.length) return false;
  for (let i = 1; i < ranks.length; i++) {
    if (ranks[i] !== ranks[i - 1] + 1) return false;
  }
  return true;
}

function hasOffSuitPair(handCards, trumpSuit, trumpRank) {
  const counts = new Map();
  for (const c of handCards) {
    const nc = normalizeCard(c);
    if (!nc) continue;
    if (getEffSuit(nc, trumpSuit, trumpRank) === 'TRUMP') continue;
    const k = `${nc.suit}|${nc.value}`;
    const n = (counts.get(k) || 0) + 1;
    if (n >= 2) return true;
    counts.set(k, n);
  }
  return false;
}

function countJokers(handCards) {
  let big = 0;
  let small = 0;
  for (const c of handCards) {
    const nc = normalizeCard(c);
    if (!nc) continue;
    if (nc.jokerType === 'big' || nc.value === 'BJ') big++;
    else if (nc.jokerType === 'small' || nc.value === 'SJ') small++;
  }
  return { big, small };
}

// 亮主/反主花色：index.js 口径 = 第 n 张大王后面的第一张非王牌（getSuitForNthJoker）
function suitAfterNthBigJoker(handCards, n) {
  try {
    return getSuitForNthJoker({ hand: handCards }, n) || null;
  } catch (_e) {
    return null;
  }
}

/**
 * Stage 91 Task 4：suitCallScore → CallPower(s) = T×4.5 + M×5.0 + P_trump×6.0 + S_short×4.5
 * T = 大王 + 小王 + 级牌（主/副级牌，value===trumpRank）+ s 门非级牌张数（含 s 门 2）
 * M = 2.0×大王 + 1.5×小王 + 1.4×主级牌 + 0.7×副级牌
 * P_trump = 主对/主拖拉机数（王牌 + 级牌 + 2 + s 门牌中同 key 对子；s 门相邻对子链额外 +1）
 * S_short = 张数<=2 的副牌花色数（级牌/常主 2 归主不计入该门张数）
 * totalTrump = 若 s 为主花色时的实际主牌总数（isMainCard 口径，供"总主<5 且无王放弃"判定）
 */
function suitCallScore(handCards, suit, trumpRank) {
  const cards = (Array.isArray(handCards) ? handCards : [])
    .map(c => normalizeCard(c))
    .filter(Boolean);
  if (!suit || trumpRank === undefined || trumpRank === null) return null;
  let bigJokers = 0;
  let smallJokers = 0;
  let rankMain = 0;
  let rankSide = 0;
  let suitNonRank = 0;
  const trumpKeyCounts = new Map();
  const sideSuitCounts = new Map();
  for (const nc of cards) {
    if (nc.jokerType === 'big' || nc.value === 'BJ') { bigJokers++; continue; }
    if (nc.jokerType === 'small' || nc.value === 'SJ') { smallJokers++; continue; }
    const k = `${nc.suit}|${nc.value}`;
    trumpKeyCounts.set(k, (trumpKeyCounts.get(k) || 0) + 1);
    if (nc.value === trumpRank) {
      if (nc.suit === suit) rankMain++;
      else rankSide++;
      continue;
    }
    if (nc.suit === suit) suitNonRank++;
    if (nc.value !== '2' && nc.suit !== suit) {
      sideSuitCounts.set(nc.suit, (sideSuitCounts.get(nc.suit) || 0) + 1);
    }
  }

  const T = bigJokers + smallJokers + rankMain + rankSide + suitNonRank;
  const M = 2.0 * bigJokers + 1.5 * smallJokers + 1.4 * rankMain + 0.7 * rankSide;

  let P = 0;
  const suitPairRanks = [];
  for (const [k, n] of trumpKeyCounts.entries()) {
    if (n < 2) continue;
    const [ks, kv] = k.split('|');
    const isTrumpIfSuit = ks === suit || kv === trumpRank || kv === '2';
    if (!isTrumpIfSuit) continue;
    P += Math.floor(n / 2);
    if (ks === suit) suitPairRanks.push(VALUE_RANK[kv] || 0);
  }
  if (bigJokers >= 2) P += Math.floor(bigJokers / 2);
  if (smallJokers >= 2) P += Math.floor(smallJokers / 2);
  const uniqRanks = Array.from(new Set(suitPairRanks.filter(r => r > 0))).sort((a, b) => a - b);
  for (let i = 1; i < uniqRanks.length; i++) {
    if (uniqRanks[i] === uniqRanks[i - 1] + 1) P += 1;
  }

  let S = 0;
  for (const st of SUITS) {
    if (st === suit) continue;
    if ((sideSuitCounts.get(st) || 0) <= 2) S++;
  }

  let totalTrump = 0;
  for (const nc of cards) {
    if (isMainCard(nc, suit, trumpRank)) totalTrump++;
  }

  const callPower = T * 4.5 + M * 5.0 + P * 6.0 + S * 4.5;
  return {
    callPower,
    T,
    M,
    P_trump: P,
    S_short: S,
    totalTrump,
    bigJokers,
    smallJokers
  };
}

/**
 * Stage 91 Task 4：叫主/反主期望决策（纯评估，不接线上入口；供 bot.js/index.js 后续接入与单测）。
 * 源码口径核对（index.js handleDeclareJoker / tryBotAutoDeclareJoker）：
 * - 亮主仅首局（isFirstGame），必须持有大王；花色 = 第 n 张大王后的第一张非王牌（非自由选花色）；
 * - 同一玩家可递增亮牌（单变双变三）；其他玩家反亮需 2 张大王，且双大王叫牌后 canCounter=false；
 * - 源码不存在"双王反无主"玩法（无无主模式），plan 中 sideMasters>=5 条款不适用，按源码省略。
 * 门槛：首叫 CallPower>=48 且 T>=6（总主<5 且无王放弃）；自加固 CallPower>=52；
 *       敌方所叫 CallPower>=54 果断反；对家所叫仅 CallPower>=68 且原花色 T_old<=3 才反
 *       （T_old 为我方对原花色的 T 计数——唯一可从己方手牌计算的口径）。
 * 座位约定：currentBid.seat 与 mySeat 必须同一索引口径（对家 = (mySeat+2)%4，两种物理座位编号均成立）。
 */
function evaluateBidOrCounter(hand, options = {}) {
  const handCards = Array.isArray(hand) ? hand.filter(Boolean) : [];
  const emptyResult = () => ({
    action: 'none',
    suit: null,
    score: 0,
    T: 0,
    M: 0,
    P_trump: 0,
    S_short: 0,
    totalTrump: 0,
    reasons: []
  });
  if (options.enableBid === false) {
    return { ...emptyResult(), reason: 'enableBid=false 已关闭叫反主评估' };
  }
  const trumpRank = options.trumpRank !== undefined && options.trumpRank !== null
    ? options.trumpRank
    : (options.currentLevel !== undefined && options.currentLevel !== null ? options.currentLevel : null);
  if (!trumpRank || handCards.length === 0) {
    return { ...emptyResult(), reason: '缺少级牌或手牌为空' };
  }
  const isDealerRound = options.isDealerRound !== undefined ? !!options.isDealerRound : true;
  if (!isDealerRound) {
    return { ...emptyResult(), reason: '非首局沿用上局主花色，不可亮主（index.js 口径）' };
  }
  const mySeat = normalizeSeat(options.mySeat);
  const jokers = countJokers(handCards);
  const currentBid = options.currentBid && typeof options.currentBid === 'object' ? options.currentBid : null;
  const bidSeat = currentBid
    ? normalizeSeat(currentBid.seat !== undefined ? currentBid.seat : currentBid.playerIdx)
    : -1;

  if (!currentBid || bidSeat < 0) {
    if (jokers.big < 1) {
      return { ...emptyResult(), reasons: ['无大王，无法亮牌（index.js handleDeclareJoker 口径）'] };
    }
    const suit = suitAfterNthBigJoker(handCards, 1);
    const sc = suit ? suitCallScore(handCards, suit, trumpRank) : null;
    if (!sc) {
      return { ...emptyResult(), reasons: ['无法确定亮主花色（大王后无非王牌）'] };
    }
    const giveUp = sc.totalTrump < 5 && jokers.big + jokers.small === 0;
    if (giveUp) {
      return { action: 'hold', suit, score: sc.callPower, ...sc, reasons: ['该门总主<5 且无王，放弃'] };
    }
    if (sc.callPower >= 48 && sc.T >= 6) {
      return {
        action: 'bid',
        suit,
        score: sc.callPower,
        ...sc,
        reasons: [`CallPower=${sc.callPower.toFixed(1)}>=48 且 T=${sc.T}>=6，首叫亮主`]
      };
    }
    return { action: 'hold', suit, score: sc.callPower, ...sc, reasons: ['CallPower<48 或 T<6，暂不亮主'] };
  }

  if (bidSeat === mySeat) {
    if (Number(currentBid.jokerCount) === 1 && jokers.big >= 2) {
      const suit2 = suitAfterNthBigJoker(handCards, 2) || currentBid.suit;
      const sc = suitCallScore(handCards, suit2, trumpRank);
      if (sc && sc.callPower >= 52) {
        return {
          action: 'strengthen',
          suit: suit2,
          score: sc.callPower,
          ...sc,
          reasons: [`自加固：CallPower=${sc.callPower.toFixed(1)}>=52，单变双锁叫`]
        };
      }
      return {
        action: 'hold',
        suit: suit2,
        score: sc ? sc.callPower : 0,
        ...(sc || {}),
        reasons: ['CallPower<52，暂不加固']
      };
    }
    return { ...emptyResult(), reason: '无加固条件（非单主叫牌或无第 2 张大王）' };
  }

  if (jokers.big < 2) {
    return { ...emptyResult(), reasons: ['反亮需 2 张大王（index.js 口径）'] };
  }
  if (Number(currentBid.jokerCount) >= 2) {
    return { ...emptyResult(), reasons: ['当前为双大王叫牌，canCounter=false 不可反'] };
  }
  const mySuit = suitAfterNthBigJoker(handCards, 2);
  const sc = mySuit ? suitCallScore(handCards, mySuit, trumpRank) : null;
  if (!sc) {
    return { ...emptyResult(), reasons: ['无法确定反主花色'] };
  }
  const partnerSeat = mySeat >= 0 ? (mySeat + 2) % 4 : -1;
  const declarerIsPartner = partnerSeat >= 0 && bidSeat === partnerSeat;
  if (declarerIsPartner) {
    const tOldSc = suitCallScore(handCards, currentBid.suit, trumpRank);
    const tOld = tOldSc ? tOldSc.T : 99;
    if (sc.callPower >= 68 && tOld <= 3) {
      return {
        action: 'counter',
        suit: mySuit,
        score: sc.callPower,
        ...sc,
        tOld,
        reasons: [`对家所叫但极强：CallPower=${sc.callPower.toFixed(1)}>=68 且原花色 T_old=${tOld}<=3，果断反`]
      };
    }
    return { action: 'hold', suit: mySuit, score: sc.callPower, ...sc, tOld, reasons: ['对家所叫仅 CallPower>=68 且 T_old<=3 才反'] };
  }
  if (sc.callPower >= 54) {
    return {
      action: 'counter',
      suit: mySuit,
      score: sc.callPower,
      ...sc,
      reasons: [`敌方所叫：CallPower=${sc.callPower.toFixed(1)}>=54，果断反主`]
    };
  }
  return { action: 'hold', suit: mySuit, score: sc.callPower, ...sc, reasons: ['敌方所叫但 CallPower<54，不反'] };
}

/**
 * 领出战术评分（等效桌面分）：
 * 长主清主 +14 / 主对或主拖拉机额外 +6；无未知主时领主 -8、副牌绝对顶张 +15；
 * 短主抢副绝对顶张 +12；已知对家断门且我方领该门牌供对家主毙且下家未暴露断门 +10。
 */
function evaluateLeadTactics(candidateCards, hand, belief, ctx = {}) {
  const cards = Array.isArray(candidateCards) ? candidateCards.filter(Boolean) : [];
  const handCards = Array.isArray(hand) ? hand.filter(Boolean) : [];
  if (cards.length === 0) return 0;
  const b = belief || {};
  const c = ctx || {};
  const trumpSuit = c.trumpSuit !== undefined ? c.trumpSuit : b.trumpSuit;
  const trumpRank = c.trumpRank !== undefined
    ? c.trumpRank
    : (c.currentLevel !== undefined
      ? c.currentLevel
      : (b.trumpRank !== undefined && b.trumpRank !== null ? b.trumpRank : b.currentLevel));

  const mySeat = normalizeSeat(c.mySeat !== undefined ? c.mySeat : b.mySeat);
  const bankerSeat = normalizeSeat(c.bankerSeat !== undefined ? c.bankerSeat : b.bankerSeat);
  let isBankerSide;
  if (c.isBankerSide !== undefined) isBankerSide = !!c.isBankerSide;
  else if (c.amBankerTeam !== undefined) isBankerSide = !!c.amBankerTeam;
  else if (mySeat >= 0 && bankerSeat >= 0) {
    isBankerSide = mySeat === bankerSeat || (mySeat + 2) % 4 === bankerSeat;
  } else {
    isBankerSide = false;
  }

  const hasBeliefPool = !!(b && b.remainingPool);
  const isMasterVsBelief = (card) => hasBeliefPool && countRemainingHigherCards(b, card, trumpSuit, trumpRank) === 0;

  const candSuit = getEffSuit(cards[0], trumpSuit, trumpRank);
  const candIsTrump = candSuit === 'TRUMP';
  const candAllSameEff = cards.every(x => getEffSuit(x, trumpSuit, trumpRank) === candSuit);
  const candIsSideMaster = !candIsTrump && candAllSameEff && cards.every(x => isMasterVsBelief(x));

  const myTrumps = handCards.filter(x => getEffSuit(x, trumpSuit, trumpRank) === 'TRUMP').length;
  const remUnknownTrumps = hasBeliefPool ? countRemainingInEffectiveSuit(b, 'TRUMP', trumpSuit, trumpRank) : 0;
  const isEndgame = c.isEndgame !== undefined ? !!c.isEndgame : handCards.length <= 6;

  let score = 0;

  if (isBankerSide && myTrumps >= 5 && remUnknownTrumps > 0) {
    const hasSideMaster = handCards.some(x => {
      const eff = getEffSuit(x, trumpSuit, trumpRank);
      return eff !== 'TRUMP' && eff !== null && isMasterVsBelief(x);
    });
    const hasSidePair = hasOffSuitPair(handCards, trumpSuit, trumpRank);
    if (hasSideMaster || hasSidePair) {
      if (candIsTrump) {
        const topTrumpsInHand = handCards.filter(x => getEffSuit(x, trumpSuit, trumpRank) === 'TRUMP' && isMasterVsBelief(x));
        const candHasMasterTrump = cards.some(x => isMasterVsBelief(x));
        const sacrificeUniqueTop = !isEndgame && candHasMasterTrump && topTrumpsInHand.length <= 1;
        if (!sacrificeUniqueTop) {
          score += 14;
          if (isPairOrTractor(cards, trumpSuit, trumpRank)) score += 6;
        }
      }
    }
  }

  if (hasBeliefPool && remUnknownTrumps === 0) {
    if (candIsTrump) score -= 8;
    else if (candIsSideMaster) score += 15;
  }

  if (myTrumps <= 3 && !candIsTrump) {
    if (candIsSideMaster && !(hasBeliefPool && remUnknownTrumps === 0)) score += 12;
  }

  // Stage 91 Task 4：队友垫牌双向协同（读 belief.behaviorCues；旧 +10 对家断门助攻并入此块避免双重计分）
  // behaviorCues 形状：{ declinedRuffCount:{seat:n}, ledTrumpCount:{seat:n}, bidStrength:{seat:n}, discardedSuits:{seat:{suit:n}} }
  const cues = b.behaviorCues;
  if (cues && mySeat >= 0 && !candIsTrump && candAllSameEff) {
    const partnerSeat = (mySeat + 2) % 4;
    const nextSeat = (mySeat + 1) % 4;
    const partnerSheds = cues.discardedSuits && cues.discardedSuits[partnerSeat]
      ? cues.discardedSuits[partnerSeat]
      : {};
    const shedCount = Number(partnerSheds[candSuit]) || 0;
    const vs = b.voidSuits;
    const partnerVoid = !!(vs && vs[partnerSeat] && vs[partnerSeat].has(candSuit));
    const partnerLikelyVoid = partnerVoid || shedCount >= 2;
    const nextVoid = !!(vs && vs[nextSeat] && vs[nextSeat].has(candSuit));
    const nextHasCards = b.handCounts ? (Number(b.handCounts[nextSeat]) || 0) > 0 : true;
    const sideLeft = hasBeliefPool ? countRemainingInEffectiveSuit(b, candSuit, trumpSuit, trumpRank) > 0 : true;
    const allSmallOrNoPoint = cards.every(x => {
      const sc = getCardScore(x && x.value);
      const r = VALUE_RANK[x && x.value] || 0;
      return sc === 5 || (sc === 0 && r > 0 && r <= VALUE_RANK['9']);
    });
    // 长主需清主时助攻让位
    const clearingTrumpFirst = myTrumps >= 5 && remUnknownTrumps > 0;
    if (partnerLikelyVoid && !nextVoid && nextHasCards && sideLeft && allSmallOrNoPoint && !clearingTrumpFirst) {
      score += 12;   // 领小分/无分小牌助攻对家主毙
    }
    if (!partnerVoid && shedCount > 0) {
      const candAllTop = cards.every(x => isMasterVsBelief(x));
      if (!candAllTop) score -= 8;   // 对家刚主动垫过该门副牌示弱 → 避免领该门非顶张
    }
  }

  return score;
}

function splitCardsIntoComponents(cards, trumpSuit, trumpRank) {
  const bySuit = new Map();
  for (const card of cards) {
    const nc = normalizeCard(card);
    if (!nc) continue;
    const eff = getEffSuit(nc, trumpSuit, trumpRank) || nc.suit;
    if (!bySuit.has(eff)) bySuit.set(eff, []);
    bySuit.get(eff).push(card);
  }
  const out = [];
  for (const suitCards of bySuit.values()) {
    const byKey = new Map();
    for (const card of suitCards) {
      const nc = normalizeCard(card);
      const k = `${nc.suit}|${nc.value}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(card);
    }
    const pairGroups = [];
    const singles = [];
    for (const arr of byKey.values()) {
      if (arr.length >= 2) pairGroups.push(arr);
      else singles.push(arr);
    }
    pairGroups.sort((a, b) => {
      const na = normalizeCard(a[0]);
      const nb = normalizeCard(b[0]);
      return getCardPower(na, trumpSuit, trumpRank) - getCardPower(nb, trumpSuit, trumpRank);
    });
    let chainGroups = [];
    let chainLastSuit = null;
    let chainLastRank = null;
    const flush = () => {
      if (chainGroups.length > 0) {
        out.push(chainGroups.reduce((acc, g) => acc.concat(g), []));
        chainGroups = [];
      }
      chainLastSuit = null;
      chainLastRank = null;
    };
    for (const grp of pairGroups) {
      const nc = normalizeCard(grp[0]);
      const rank = VALUE_RANK[nc.value] || 0;
      const canMerge = chainGroups.length > 0 && rank > 0 && chainLastRank > 0 &&
        rank === chainLastRank + 1 && nc.suit === chainLastSuit;
      if (!canMerge) flush();
      chainGroups.push(grp);
      chainLastSuit = nc.suit;
      chainLastRank = rank || null;
    }
    flush();
    for (const arr of singles) out.push(arr);
  }
  return out;
}

function normalizeComponentInput(components, trumpSuit, trumpRank) {
  if (!Array.isArray(components) || components.length === 0) return [];
  if (components.every(x => Array.isArray(x))) {
    return components.filter(a => a.length > 0).map(a => a.filter(Boolean));
  }
  if (components.every(x => x && typeof x === 'object' && Array.isArray(x.cards))) {
    return components.filter(x => x.cards.length > 0).map(x => x.cards.filter(Boolean));
  }
  if (components.every(x => x && typeof x === 'object' && x.suit !== undefined && x.value !== undefined)) {
    return splitCardsIntoComponents(components, trumpSuit, trumpRank);
  }
  return [];
}

function componentRisk(componentCards, belief, trumpSuit, trumpRank) {
  const cards = componentCards.filter(Boolean);
  if (cards.length === 1) {
    const h = countRemainingHigherCards(belief, cards[0], trumpSuit, trumpRank);
    const p = h > 0 ? 1 - Math.pow(1 / 3, h) : 0;
    return { kind: 'single', h, p };
  }
  let highest = cards[0];
  let highestPower = -Infinity;
  for (const card of cards) {
    const nc = normalizeCard(card);
    if (!nc) continue;
    const power = getCardPower(nc, trumpSuit, trumpRank);
    if (power > highestPower) {
      highestPower = power;
      highest = card;
    }
  }
  const pHigher = countRemainingHigherPair(belief, highest, trumpSuit, trumpRank);
  const p = pHigher > 0 ? 1 - Math.pow(0.65, pHigher) : 0;
  return { kind: 'multi', h: pHigher, p };
}

/**
 * 甩牌风险期望：组件全部 h_j===0 → +10*(len-1)；
 * 存在风险：单张 p=1-(1/3)^h；对子/拖拉机 p=1-0.65^p_higher；P_fail=1-∏(1-p_j)；
 * P_fail>0.25 否决级 -120；否则净期望 (1-P_fail)*10*(len-1) - P_fail*(throwRulePenalty+35)。
 */
function evaluateThrowRisk(components, belief, ctx = {}) {
  const b = belief || {};
  const c = ctx || {};
  const trumpSuit = c.trumpSuit !== undefined ? c.trumpSuit : b.trumpSuit;
  const trumpRank = c.trumpRank !== undefined
    ? c.trumpRank
    : (c.currentLevel !== undefined
      ? c.currentLevel
      : (b.trumpRank !== undefined && b.trumpRank !== null ? b.trumpRank : b.currentLevel));
  const comps = normalizeComponentInput(components, trumpSuit, trumpRank);
  if (comps.length === 0) return 0;

  const risks = comps.map(comp => componentRisk(comp, b, trumpSuit, trumpRank));
  const extraBenefit = 10 * (comps.length - 1);
  if (risks.every(r => r.h === 0)) return extraBenefit;

  let survive = 1;
  for (const r of risks) survive *= (1 - r.p);
  const pFail = 1 - survive;
  if (pFail <= 0) return extraBenefit;

  // rules.js 当前没有甩牌实现/罚分导出，throwRulePenalty 默认 0（可由 ctx 覆盖），failCost=35 来自 Task3 公式
  const rulesModule = require('./rules');
  const rawPenalty = c.throwRulePenalty !== undefined
    ? c.throwRulePenalty
    : (c.throwPenalty !== undefined ? c.throwPenalty : rulesModule.throwRulePenalty);
  const throwRulePenalty = Number.isFinite(Number(rawPenalty)) ? Math.max(0, Number(rawPenalty)) : 0;
  const failCost = throwRulePenalty + 35;
  if (pFail > 0.25) return -120;
  return (1 - pFail) * extraBenefit - pFail * failCost;
}

// 拆牌惩罚常量来源：docs/plan.md Task3 第 4 条（供 hint-ai.js 统一量纲）
const SPLIT_SIDE_SMALL_PAIR = -14;
const SPLIT_HIGH_OR_TRUMP_PAIR = -22;
const SPLIT_TRACTOR = -32;

module.exports = {
  calcThresholdUrgency,
  chooseOptimalBottom,
  evaluateLeadTactics,
  evaluateThrowRisk,
  evaluateBidOrCounter,
  suitCallScore,
  countJokers,
  SPLIT_SIDE_SMALL_PAIR,
  SPLIT_HIGH_OR_TRUMP_PAIR,
  SPLIT_TRACTOR,
  DEFAULT_THRESHOLDS: PLAN_THRESHOLDS,
  resolveThresholds,
  DEFAULT_BOTTOM_COUNT
};
