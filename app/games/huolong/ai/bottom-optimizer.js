// 攉龙 AI 组合扣底优化器（Stage 104）：最多 24 候选（必含原贪心）、多重集合校验、造绝门/主牌安全/藏分/防裸分/护对
'use strict';
const { VALUE_RANK, isMainCard, getCardScore, getCardPower } = require('../rules');

const DEFAULT_BOTTOM_COUNT = 6;
const MAX_OPTIMIZER_CANDIDATES = 24;

const BOTTOM_OPTIMIZER_WEIGHTS = Object.freeze({
  voidBonus: 18,
  shortSuitTrimBonus: 4,
  trumpKeepWeight: 10,
  masterTrumpBonus: 8,
  buryMainPenalty: 24,
  buryMasterPenalty: 55,
  safePointHideBonus: 0.9,
  unsafePointBuryPenalty: 2.8,
  barePointPenalty: 6,
  splitPairPenalty: 14,
  splitTriplePenalty: 14,
  aceKeepBonus: 6,
  strongTrumpSafetyMin: 0.65
});

function cardKey(card) {
  if (!card) return 'unknown|unknown|';
  return `${card.suit || ''}|${card.value || ''}|${card.jokerType || ''}`;
}

function isMasterTrumpCard(card, trumpSuit, currentLevel) {
  if (!card) return false;
  if (card.jokerType === 'big' || card.jokerType === 'small') return true;
  return card.value === currentLevel && card.suit === trumpSuit;
}

function buildMultiset(cards) {
  const map = new Map();
  for (const c of cards) {
    const k = cardKey(c);
    map.set(k, (map.get(k) || 0) + 1);
  }
  return map;
}

function isMultisetSubset(subsetCards, poolMultiset) {
  const used = new Map();
  for (const c of subsetCards) {
    const k = cardKey(c);
    const next = (used.get(k) || 0) + 1;
    if (next > (poolMultiset.get(k) || 0)) return false;
    used.set(k, next);
  }
  return true;
}

function validateSelectionIndices(indices, pool, bottomCount, poolMultiset) {
  if (!Array.isArray(indices) || indices.length !== bottomCount) return false;
  const seenIdx = new Set();
  const seenIds = new Set();
  const selected = [];
  for (const idx of indices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= pool.length || seenIdx.has(idx)) return false;
    seenIdx.add(idx);
    const card = pool[idx];
    if (!card) return false;
    if (card.id) {
      if (seenIds.has(card.id)) return false;
      seenIds.add(card.id);
    }
    selected.push(card);
  }
  return isMultisetSubset(selected, poolMultiset);
}

function mapCardsToIndices(targetCards, pool) {
  if (!Array.isArray(targetCards) || targetCards.length === 0) return null;
  const used = new Set();
  const byId = new Map();
  for (let i = 0; i < pool.length; i++) {
    const id = pool[i] && pool[i].id;
    if (id && !byId.has(id)) byId.set(id, i);
  }
  const indices = [];
  for (const tc of targetCards) {
    if (!tc) return null;
    if (tc.id && byId.has(tc.id) && !used.has(byId.get(tc.id))) {
      const idx = byId.get(tc.id);
      used.add(idx);
      indices.push(idx);
      continue;
    }
    const key = cardKey(tc);
    let found = -1;
    for (let i = 0; i < pool.length; i++) {
      if (!used.has(i) && cardKey(pool[i]) === key) {
        found = i;
        break;
      }
    }
    if (found < 0) return null;
    used.add(found);
    indices.push(found);
  }
  return indices;
}

function computeGreedyIndices(entries, bottomCount, origCounts, trumpSuit, currentLevel) {
  const ranked = entries.slice().sort((a, b) => {
    const pa = discardScore(a, origCounts, trumpSuit, currentLevel, 'cleanFirst');
    const pb = discardScore(b, origCounts, trumpSuit, currentLevel, 'cleanFirst');
    if (pb !== pa) return pb - pa;
    return a.idx - b.idx;
  });
  return ranked.slice(0, bottomCount).map(e => e.idx);
}

function discardScore(entry, origCounts, trumpSuit, currentLevel, mode) {
  const c = entry.card;
  const isMain = entry.isMain;
  const score = entry.score;
  const cnt = origCounts.get(entry.key) || 1;
  const rank = VALUE_RANK[c.value] || 0;
  let p = 0;
  if (isMain) {
    p -= isMasterTrumpCard(c, trumpSuit, currentLevel) ? 200 : 80;
  } else {
    p += 20;
  }
  if (cnt >= 3) p -= 24;
  else if (cnt === 2) p -= 14;
  if (c.value === 'A') p -= 22;
  else if (c.value === 'K') p -= 10;
  if (mode === 'pointFirst') {
    p += score > 0 ? (score * 2.2) : 0;
    p -= isMain ? 120 : 0;
  } else if (mode === 'bareFirst') {
    p += (!isMain && score > 0 && cnt === 1) ? (25 + score * 1.5) : 0;
  } else if (mode === 'trumpLast') {
    p -= isMain ? 160 : 0;
    p -= score * 0.8;
  } else {
    p -= score * 1.4;
  }
  p -= rank * 0.3;
  return p;
}

function generateCandidates(entries, bottomCount, origCounts, origOffSuits, trumpSuit, currentLevel, greedyIndices) {
  const candidates = [];
  const seen = new Set();
  const push = (indices) => {
    if (candidates.length >= MAX_OPTIMIZER_CANDIDATES) return;
    if (!Array.isArray(indices) || indices.length !== bottomCount) return;
    const sorted = [...indices].sort((a, b) => a - b);
    const sig = sorted.join(',');
    if (seen.has(sig)) return;
    seen.add(sig);
    candidates.push(sorted);
  };

  // 候选 0：必须包含原贪心方案
  push(greedyIndices);

  const offSuits = Array.from(origOffSuits.keys());
  const bySuitAsc = offSuits.map(s => ({
    suit: s,
    list: origOffSuits.get(s)
  })).sort((a, b) => a.list.length - b.list.length);

  const fillWithMode = (forcedIdxSet, mode) => {
    const out = Array.from(forcedIdxSet);
    const need = bottomCount - out.length;
    if (need <= 0) return out.slice(0, bottomCount);
    const rest = entries.filter(e => !forcedIdxSet.has(e.idx));
    rest.sort((a, b) => {
      const d = discardScore(b, origCounts, trumpSuit, currentLevel, mode) -
        discardScore(a, origCounts, trumpSuit, currentLevel, mode);
      if (d !== 0) return d;
      return a.idx - b.idx;
    });
    for (let i = 0; i < need && i < rest.length; i++) out.push(rest[i].idx);
    return out;
  };

  // 1) 单门造绝门 + 多模式填充
  for (const grp of bySuitAsc) {
    if (grp.list.length > 0 && grp.list.length <= bottomCount) {
      const forced = new Set(grp.list.map(e => e.idx));
      push(fillWithMode(forced, 'cleanFirst'));
      push(fillWithMode(forced, 'pointFirst'));
      push(fillWithMode(forced, 'bareFirst'));
    }
  }

  // 2) 双门联合造绝门
  for (let i = 0; i < bySuitAsc.length && candidates.length < MAX_OPTIMIZER_CANDIDATES; i++) {
    for (let j = i + 1; j < bySuitAsc.length && candidates.length < MAX_OPTIMIZER_CANDIDATES; j++) {
      if (bySuitAsc[i].list.length + bySuitAsc[j].list.length <= bottomCount) {
        const forced = new Set([
          ...bySuitAsc[i].list.map(e => e.idx),
          ...bySuitAsc[j].list.map(e => e.idx)
        ]);
        push(fillWithMode(forced, 'cleanFirst'));
      }
    }
  }

  // 3) 短门部分修剪 + 各种填充策略（藏分/防裸分/护对/保主）
  const empty = new Set();
  push(fillWithMode(empty, 'cleanFirst'));
  push(fillWithMode(empty, 'pointFirst'));
  push(fillWithMode(empty, 'bareFirst'));
  push(fillWithMode(empty, 'trumpLast'));

  for (const grp of bySuitAsc) {
    if (candidates.length >= MAX_OPTIMIZER_CANDIDATES) break;
    const sorted = grp.list.slice().sort((a, b) =>
      discardScore(b, origCounts, trumpSuit, currentLevel, 'cleanFirst') -
      discardScore(a, origCounts, trumpSuit, currentLevel, 'cleanFirst')
    );
    const k = Math.min(sorted.length, Math.max(1, bottomCount - 1));
    const forced = new Set(sorted.slice(0, k).map(e => e.idx));
    push(fillWithMode(forced, 'bareFirst'));
    push(fillWithMode(forced, 'pointFirst'));
  }

  return candidates.slice(0, MAX_OPTIMIZER_CANDIDATES);
}

function evaluateCandidate(indices, entries, origCounts, origOffSuits, trumpSuit, currentLevel, W) {
  const buriedSet = new Set(indices);
  const keptCounts = new Map();
  const keptOffSuitCards = new Map();
  let keptTrump = 0;
  let keptMasterTrump = 0;
  let buriedTrump = 0;
  let buriedMasterTrump = 0;
  let buriedPoints = 0;
  let keptAces = 0;

  for (const e of entries) {
    if (buriedSet.has(e.idx)) {
      if (e.isMain) {
        buriedTrump++;
        if (e.isMaster) buriedMasterTrump++;
      }
      buriedPoints += e.score;
    } else {
      keptCounts.set(e.key, (keptCounts.get(e.key) || 0) + 1);
      if (e.isMain) {
        keptTrump++;
        if (e.isMaster) keptMasterTrump++;
      } else {
        if (!keptOffSuitCards.has(e.suit)) keptOffSuitCards.set(e.suit, []);
        keptOffSuitCards.get(e.suit).push(e);
        if (e.card.value === 'A') keptAces++;
      }
    }
  }

  // 1) 造绝门
  let voidCount = 0;
  let voidScore = 0;
  for (const suit of origOffSuits.keys()) {
    const rem = keptOffSuitCards.get(suit) || [];
    if (rem.length === 0) {
      voidCount++;
      voidScore += W.voidBonus;
    } else if (rem.length === 1) {
      voidScore += W.shortSuitTrimBonus;
    }
  }

  // 2) 主牌安全
  const trumpSafety = Math.min(1, (keptTrump * 0.05) + (keptMasterTrump * 0.14));
  const trumpSafetyScore =
    keptTrump * W.trumpKeepWeight +
    keptMasterTrump * W.masterTrumpBonus -
    buriedTrump * W.buryMainPenalty -
    buriedMasterTrump * W.buryMasterPenalty;

  // 3) 藏分（主牌够厚时藏分加分，主牌弱时埋分扣分）
  const pointHideScore = trumpSafety >= W.strongTrumpSafetyMin
    ? buriedPoints * W.safePointHideBonus
    : -buriedPoints * W.unsafePointBuryPenalty;

  // 4) 防裸分（留在手中无保护的短门 5/10/K 分牌扣分）
  let barePointCount = 0;
  for (const list of keptOffSuitCards.values()) {
    if (list.length <= 2) {
      const hasGuard = list.some(x => x.card.value === 'A');
      if (!hasGuard) {
        for (const x of list) {
          if (x.score > 0) barePointCount++;
        }
      }
    }
  }
  const barePointScore = -barePointCount * W.barePointPenalty;

  // 5) 护对 / 护三张 / 保留副牌 A
  let splitPairs = 0;
  let splitTriples = 0;
  for (const [k, origN] of origCounts.entries()) {
    const keptN = keptCounts.get(k) || 0;
    if (origN === 2 && keptN === 1) splitPairs++;
    else if (origN >= 3 && keptN > 0 && keptN < origN) splitTriples++;
  }
  const pairScore = -splitPairs * W.splitPairPenalty - splitTriples * W.splitTriplePenalty + keptAces * W.aceKeepBonus;

  const total = voidScore + trumpSafetyScore + pointHideScore + barePointScore + pairScore;
  return {
    total,
    breakdown: {
      voidCount,
      voidScore,
      trumpSafety,
      trumpSafetyScore,
      pointHideScore,
      barePointCount,
      barePointScore,
      splitPairs,
      splitTriples,
      pairScore,
      buriedPoints,
      keptTrump,
      keptMasterTrump
    }
  };
}

function optimizeBottom(hand, options = {}) {
  const pool = Array.isArray(hand) ? hand.filter(Boolean) : [];
  const rawBottom = Number(options.bottomCount);
  const bottomCount = Number.isFinite(rawBottom) && rawBottom > 0
    ? Math.floor(rawBottom)
    : DEFAULT_BOTTOM_COUNT;
  if (pool.length <= bottomCount) {
    return {
      cards: pool.slice(),
      cardIds: pool.map(c => c && c.id).filter(Boolean),
      indices: pool.map((_, i) => i),
      score: 0,
      breakdown: { voidCount: 0, voidScore: 0, trumpSafety: 0, trumpSafetyScore: 0, pointHideScore: 0, barePointCount: 0, barePointScore: 0, splitPairs: 0, splitTriples: 0, pairScore: 0, buriedPoints: 0, keptTrump: 0, keptMasterTrump: 0 },
      candidatesEvaluated: 1,
      usedFallback: false,
      bottomCount
    };
  }

  const trumpSuit = options.trumpSuit;
  const currentLevel = options.trumpRank !== undefined && options.trumpRank !== null
    ? options.trumpRank
    : options.currentLevel;
  const W = options.weights || BOTTOM_OPTIMIZER_WEIGHTS;
  const poolMultiset = buildMultiset(pool);

  const entries = pool.map((card, idx) => ({
    idx,
    card,
    suit: card.suit,
    key: cardKey(card),
    isMain: isMainCard(card, trumpSuit, currentLevel),
    isMaster: isMasterTrumpCard(card, trumpSuit, currentLevel),
    score: getCardScore(card.value),
    power: getCardPower(card, trumpSuit, currentLevel)
  }));
  const origCounts = new Map();
  const origOffSuits = new Map();
  for (const e of entries) {
    origCounts.set(e.key, (origCounts.get(e.key) || 0) + 1);
    if (!e.isMain && e.suit) {
      if (!origOffSuits.has(e.suit)) origOffSuits.set(e.suit, []);
      origOffSuits.get(e.suit).push(e);
    }
  }

  // 解析原贪心基线（必含在候选内且作为异常回退）
  let greedyIndices = null;
  if (Array.isArray(options.greedyCards)) {
    greedyIndices = mapCardsToIndices(options.greedyCards, pool);
  }
  if (!validateSelectionIndices(greedyIndices, pool, bottomCount, poolMultiset)) {
    greedyIndices = computeGreedyIndices(entries, bottomCount, origCounts, trumpSuit, currentLevel);
  }

  try {
    if (options.forceThrow === true) {
      throw new Error('forced bottom optimizer error');
    }
    const candidates = generateCandidates(entries, bottomCount, origCounts, origOffSuits, trumpSuit, currentLevel, greedyIndices);
    let bestIndices = greedyIndices;
    let bestEval = evaluateCandidate(greedyIndices, entries, origCounts, origOffSuits, trumpSuit, currentLevel, W);

    for (const cand of candidates) {
      if (!validateSelectionIndices(cand, pool, bottomCount, poolMultiset)) continue;
      const ev = evaluateCandidate(cand, entries, origCounts, origOffSuits, trumpSuit, currentLevel, W);
      if (Number.isFinite(ev.total) && ev.total > bestEval.total) {
        bestEval = ev;
        bestIndices = cand;
      }
    }

    if (!validateSelectionIndices(bestIndices, pool, bottomCount, poolMultiset)) {
      throw new Error('selected bottom failed multiset validation');
    }

    return {
      cards: bestIndices.map(i => pool[i]),
      cardIds: bestIndices.map(i => pool[i] && pool[i].id).filter(Boolean),
      indices: bestIndices,
      score: bestEval.total,
      breakdown: bestEval.breakdown,
      candidatesEvaluated: candidates.length,
      usedFallback: false,
      bottomCount
    };
  } catch (_err) {
    const fbEval = evaluateCandidate(greedyIndices, entries, origCounts, origOffSuits, trumpSuit, currentLevel, W);
    return {
      cards: greedyIndices.map(i => pool[i]),
      cardIds: greedyIndices.map(i => pool[i] && pool[i].id).filter(Boolean),
      indices: greedyIndices,
      score: fbEval.total,
      breakdown: fbEval.breakdown,
      candidatesEvaluated: 1,
      usedFallback: true,
      bottomCount
    };
  }
}

module.exports = {
  DEFAULT_BOTTOM_COUNT,
  MAX_OPTIMIZER_CANDIDATES,
  BOTTOM_OPTIMIZER_WEIGHTS,
  optimizeBottom,
  evaluateCandidate,
  isMultisetSubset,
  validateSelectionIndices
};
