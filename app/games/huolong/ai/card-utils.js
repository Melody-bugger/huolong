// 攉龙 AI 公共牌型/牌力/记牌与基础工具（Stage 93 从 hint-ai.js 原样搬移，不改逻辑）
'use strict';
const {
  OPPOSITE_POSITION,
  VALUE_RANK,
  createDeck,
  isMainCard,
  getCardScore,
  getCardPower,
  getPlayType,
  getPlayPower: referencePlayPower
} = require('../rules');
const aiBelief = require('../ai-belief');

const GROUP_SUITS = Object.freeze({ spade: 0, heart: 1, diamond: 2, club: 3, joker: 4 });
const GROUP_VALUES = Object.freeze({ '2': 0, '3': 1, '4': 2, '5': 3, '6': 4, '7': 5, '8': 6, '9': 7, '10': 8, J: 9, Q: 10, K: 11, A: 12, SJ: 13, BJ: 14 });
function groupKey(card) {
  const suit = card.suit, value = card.value;
  if (typeof suit === 'string' && (typeof value === 'string' || typeof value === 'number')) {
    const s = GROUP_SUITS[suit], v = GROUP_VALUES[value];
    if (Number.isInteger(s) && Number.isInteger(v)) return s * 16 + v;
  }
  return `${suit}|${value}`;
}
function getPlayPower(cards, trumpSuit, currentLevel) {
  if (!Array.isArray(cards)) return referencePlayPower(cards, trumpSuit, currentLevel);
  if (cards.length === 1 && 0 in cards) return getCardPower(cards[0], trumpSuit, currentLevel);
  let power = -Infinity;
  for (let i = 0; i < cards.length; i++) {
    if (!(i in cards)) return referencePlayPower(cards, trumpSuit, currentLevel);
    power = Math.max(power, getCardPower(cards[i], trumpSuit, currentLevel));
  }
  return power;
}

const SEAT_TURN_ORDER = ['top', 'left', 'bottom', 'right'];

const MAX_ROLLOUT_CANDIDATES = 6;

const WORLD_COUNT = 18;

const MAX_THINK_MS = 18;

const LOOKAHEAD_TRICKS = 3;
// Stage90 领出战术权重：既有 v5 领出启发式已有清主/送分/断门加分，新 evaluateLeadTactics 以 0.25 保守叠加，避免重复计分与复式基准退化

const STAGE90_LEAD_TACTICS_WEIGHT = 0.25;

// Stage 98 Wave 2 锁定默认开关（6 组 400 副真消融 + 3 种子 600 副终验；保留正收益且 p99Ms<=6.5ms 子开关）

const DEFAULT_AI_FLAGS = Object.freeze({
  tactics: true,
  tacticsBottom: true,
  tacticsBottomOptimizer: false,
  tacticsBottomSafeGuard: false,
  tacticsMultiFollowFix: true,
  tacticsBid: true,
  tacticsLeadThrow: false,
  tacticsSmartLead: false,
  tacticsSafeLead: false,
  tacticsFollowRuff: true,
  tacticsTempoGuard: false,
  tacticsThreshold: false,
  tacticsEndgameHeur: false,
  bid: true,
  bayesian: true,
  equivTt: true,
  endgamePimc: false,
  fastEndgameSolver: true,
  fastRolloutEngine: true,
fastRolloutLeafValue:false,
  fastBottomSearch: false,
  midEndgameSearch: false,
  midPimc: false,
  pointDefense: false
});

/**
 * V5 核心可调权重（默认值与 V5 硬编码完全一致，零行为漂移）。
 * 通过 options.weights 传入部分覆盖即可，未传字段回退默认。
 */

const DEFAULT_V5_WEIGHTS = Object.freeze({
  scoreStakesChase: 1.55,
  scoreStakesKouDi: 0.65,
  rolloutWeightMid: 0.28,
  rolloutWeightEnd: 0.65,
  establishBonus6: 8,
  establishBonus5: 4,
  endLeadSmallBonus: 6,
  ruffSavePenalty: 18,
  // V5-B 保底与保分动态权衡新增参数
  idleReach120ProbDoomed: 0.84,
  idleReach120ProbLocked: 0.12,
  idleReach120ProbHopeless: 0.16,
  bottomHopelessThreshold: 0.22,
  bottomContestibleThreshold: 0.30,
  bottomValueFactor0: 1.0,
  bottomValueFactor1: 1.65,
  bottomValueFactor2: 2.20,
  bottomValueFactor3: 2.60,
  scoreStakesMin: 0.55,
  scoreStakesMax: 1.65,
  bottomProtectWeightMin: 0.35,
  bottomProtectWeightMax: 2.20
});


function resolveWeights(options) {
  const custom = options && options.weights;
  if (!custom) return DEFAULT_V5_WEIGHTS;
  return { ...DEFAULT_V5_WEIGHTS, ...custom };
}


function clamp(min, max, val) {
  return Math.max(min, Math.min(max, val));
}


function getBucket(card, trumpSuit, currentLevel) {
  return isMainCard(card, trumpSuit, currentLevel) ? '__main__' : card.suit;
}


function groupIdenticalCards(cards) {
  const slots = [], groups = [];
  let unusual;
  for (const c of cards) {
    if (!c) continue;
    const key = groupKey(c);
    const numeric = typeof key === 'number';
    if (!numeric && !unusual) unusual = new Map();
    const group = numeric ? slots[key] : unusual.get(key);
    if (group) group.push(c);
    else {
      const next = [c];
      if (numeric) slots[key] = next; else unusual.set(key, next);
      groups.push(next);
    }
  }
  return groups;
}


function listSameTypeCandidates(cards, count) {
  if (count <= 0 || cards.length < count) return [];
  if (count === 1) {
    let low = 0, mid = 0, high = 0, unusual;
    const out = [];
    for (const c of cards) {
      const k = groupKey(c);
      if (typeof k === 'number') {
        const bit = 1 << (k & 31);
        if (k < 32) { if (low & bit) continue; low |= bit; }
        else if (k < 64) { if (mid & bit) continue; mid |= bit; }
        else { if (high & bit) continue; high |= bit; }
      } else {
        if (!unusual) unusual = new Set();
        if (unusual.has(k)) continue;
        unusual.add(k);
      }
      out.push([c]);
    }
    return out;
  }
  if (count === 2 || count === 3) {
    const slots = [], groups = [];
    let unusual;
    for (const card of cards) {
      if (!card) continue;
      const key = groupKey(card), numeric = typeof key === 'number';
      if (!numeric && !unusual) unusual = new Map();
      let group = numeric ? slots[key] : unusual.get(key);
      if (!group) {
        group = [];
        if (numeric) slots[key] = group; else unusual.set(key, group);
        groups.push(group);
      }
      if (group.length < count) group.push(card);
    }
    return groups.filter(group => group.length === count);
  }
  const out = [];
  for (const grp of groupIdenticalCards(cards)) {
    if (grp.length >= count) {
      out.push(grp.slice(0, count));
    }
  }
  return out;
}


function isPartnerPos(posA, posB) {
  if (!posA || !posB) return false;
  return OPPOSITE_POSITION[posA] === posB;
}


function isPartnerPlay(play, player) {
  return !!(play && player && isPartnerPos(player.position, play.position));
}


function findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel) {
  if (!Array.isArray(roundPlays) || roundPlays.length === 0) return null;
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
    if (cType === 0) { getPlayPower(play.cards, trumpSuit, currentLevel); continue; }

    let canCompete = false;
    if (cIsMain) canCompete = true;
    else if (!winnerIsMain && c.suit === leadCard.suit) canCompete = true;
    if (!canCompete) continue;

    const cPower = getPlayPower(play.cards, trumpSuit, currentLevel);

    let wins = false;
    if (cIsMain && !winnerIsMain) wins = true;
    else if (cType > winnerType) wins = true;
    else if (cType === winnerType && cPower > winnerPower) wins = true;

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
  if (!Array.isArray(cards) || cards.length === 0 || !winnerInfo) return false;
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


function getEffectiveSuit(card, trumpInfo) {
  if (!card) return null;
  const trumpSuit = trumpInfo && trumpInfo.trumpSuit;
  const currentLevel = trumpInfo && trumpInfo.currentLevel;
  return isMainCard(card, trumpSuit, currentLevel) ? 'TRUMP' : card.suit;
}


function compareSingleCard(a, b, trumpInfo) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const trumpSuit = trumpInfo && trumpInfo.trumpSuit;
  const currentLevel = trumpInfo && trumpInfo.currentLevel;
  const pa = getCardPower(a, trumpSuit, currentLevel);
  const pb = getCardPower(b, trumpSuit, currentLevel);
  if (pa === pb) return 0;
  return pa > pb ? 1 : -1;
}

/**
 * 复用 settlement.js/rules.js 的单墩比较口径：同牌型同牌力先出为大（返回 0，不严格大于）
 */

function comparePlay(candidateCards, bestCards, ctx = {}) {
  if (!Array.isArray(candidateCards) || candidateCards.length === 0) return -1;
  if (!Array.isArray(bestCards) || bestCards.length === 0) return 1;
  const trumpSuit = ctx.trumpSuit;
  const currentLevel = ctx.currentLevel;
  const cType = getPlayType(candidateCards);
  const bType = getPlayType(bestCards);
  if (cType === 0) return -1;
  if (bType === 0) return 1;
  const cLead = candidateCards[0];
  const bLead = bestCards[0];
  const cMain = isMainCard(cLead, trumpSuit, currentLevel);
  const bMain = isMainCard(bLead, trumpSuit, currentLevel);
  if (cMain && !bMain) return 1;
  if (!cMain && bMain) return -1;
  if (!cMain && !bMain) {
    const leadCard = (Array.isArray(ctx.leadCards) && ctx.leadCards[0]) ||
      (Array.isArray(ctx.leadCard) ? ctx.leadCard[0] : ctx.leadCard) || bLead;
    const leadSuit = getEffectiveSuit(leadCard, ctx);
    if (leadSuit === 'TRUMP') return -1;
    if (cLead.suit !== leadSuit) return -1;
  }
  if (cType > bType) return 1;
  if (cType < bType) return -1;
  const cPow = getPlayPower(candidateCards, trumpSuit, currentLevel);
  const bPow = getPlayPower(bestCards, trumpSuit, currentLevel);
  if (cPow > bPow) return 1;
  if (cPow < bPow) return -1;
  return 0;
}


function strictlyBeats(candidateCards, bestCards, ctx = {}) {
  return comparePlay(candidateCards, bestCards, ctx) > 0;
}


function inferVoidSuits(playedHistory, trumpInfo) {
  const voids = { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() };
  const info = { trumpSuit: trumpInfo && trumpInfo.trumpSuit, currentLevel: trumpInfo && trumpInfo.currentLevel };
  const analyzeTrick = (trickPlays) => {
    if (!Array.isArray(trickPlays) || trickPlays.length === 0) return;
    const lead = trickPlays[0];
    if (!lead || !Array.isArray(lead.cards) || lead.cards.length === 0) return;
    const leadSuit = getEffectiveSuit(lead.cards[0], info);
    if (!leadSuit || leadSuit === 'TRUMP') return;
    for (let i = 1; i < trickPlays.length; i++) {
      const p = trickPlays[i];
      if (!p || !p.position || !voids[p.position] || !Array.isArray(p.cards)) continue;
      if (p.cards.some(c => c && getEffectiveSuit(c, info) !== leadSuit)) {
        voids[p.position].add(leadSuit);
      }
    }
  };
  if (!Array.isArray(playedHistory)) return voids;
  if (playedHistory.length > 0 && Array.isArray(playedHistory[0])) {
    for (const trick of playedHistory) analyzeTrick(trick);
    return voids;
  }
  let bucket = [];
  for (let i = 0; i < playedHistory.length; i++) {
    const item = playedHistory[i];
    if (item && Array.isArray(item.plays)) {
      analyzeTrick(item.plays);
      continue;
    }
    if (!item || !item.position || !Array.isArray(item.cards) || item.cards.length === 0) continue;
    bucket.push(item);
    if (bucket.length === 4) {
      analyzeTrick(bucket);
      bucket = [];
    }
  }
  if (bucket.length > 0) analyzeTrick(bucket);
  return voids;
}

/**
 * 精准剩余大牌计数器：按真实牌堆初始化，扣除已出牌与己方手牌；
 * 仅庄家在上下文确实提供已知底牌时才扣除底牌，闲家严禁读取底牌。
 */

function buildRemainingCardTracker(playedHistory, myHand, trumpInfo, options = {}) {
  const info = {
    trumpSuit: trumpInfo && trumpInfo.trumpSuit,
    currentLevel: trumpInfo && trumpInfo.currentLevel
  };
  const deck = createDeck();
  const counts = new Map();
  const reps = new Map();
  for (const c of deck) {
    const key = `${c.suit}|${c.value}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    if (!reps.has(key)) reps.set(key, c);
  }
  const seenIds = new Set();
  const consume = (c) => {
    if (!c) return;
    if (c.id) {
      if (seenIds.has(c.id)) return;
      seenIds.add(c.id);
    }
    const key = `${c.suit}|${c.value}`;
    const cur = counts.get(key) || 0;
    if (cur > 0) counts.set(key, cur - 1);
  };
  const consumeHistory = (history) => {
    if (!Array.isArray(history)) return;
    for (const h of history) {
      if (!h) continue;
      if (Array.isArray(h.cards)) {
        for (const c of h.cards) consume(c);
      } else if (Array.isArray(h.plays)) {
        for (const p of h.plays) {
          if (p && Array.isArray(p.cards)) for (const c of p.cards) consume(c);
        }
      }
    }
  };
  consumeHistory(playedHistory);
  if (Array.isArray(myHand)) for (const c of myHand) consume(c);
  if (options && options.isBanker === true && Array.isArray(options.bottomCards)) {
    for (const c of options.bottomCards) consume(c);
  }

  const tracker = {
    getRemainingCount(card) {
      if (!card) return 0;
      return counts.get(`${card.suit}|${card.value}`) || 0;
    },
    countRemainingInEffectiveSuit(effectiveSuit, infoOverride) {
      const useInfo = infoOverride || info;
      let sum = 0;
      for (const [key, count] of counts.entries()) {
        if (count <= 0) continue;
        const rep = reps.get(key);
        if (rep && getEffectiveSuit(rep, useInfo) === effectiveSuit) sum += count;
      }
      return sum;
    },
    countRemainingHigher(card, infoOverride) {
      if (!card) return 0;
      const useInfo = infoOverride || info;
      const eff = getEffectiveSuit(card, useInfo);
      let sum = 0;
      for (const [key, count] of counts.entries()) {
        if (count <= 0) continue;
        const rep = reps.get(key);
        if (!rep) continue;
        if (getEffectiveSuit(rep, useInfo) !== eff) continue;
        if (compareSingleCard(rep, card, useInfo) > 0) sum += count;
      }
      return sum;
    },
    isMasterCard(card, infoOverride) {
      if (!card) return false;
      return tracker.countRemainingHigher(card, infoOverride) === 0;
    },
    remainingEnemyTrumpEstimate(infoOverride) {
      return tracker.countRemainingInEffectiveSuit('TRUMP', infoOverride);
    }
  };
  return tracker;
}


function getRemainingActors(myPos, roundPlays) {
  const acted = new Set((roundPlays || []).map(rp => rp && rp.position).filter(Boolean));
  if (myPos) acted.add(myPos);
  const startIdx = SEAT_TURN_ORDER.indexOf(myPos);
  const order = startIdx >= 0
    ? [1, 2, 3].map(off => SEAT_TURN_ORDER[(startIdx + off) % 4])
    : SEAT_TURN_ORDER.filter(p => !acted.has(p));
  const remainingActors = order.filter(pos => !acted.has(pos));
  const remainingOpps = remainingActors.filter(pos => !isPartnerPos(myPos, pos));
  const remainingPartner = remainingActors.find(pos => isPartnerPos(myPos, pos)) || null;
  return { remainingActors, remainingOpps, remainingPartner };
}

/**
 * 第一层：构建公共记牌记忆与断门推断
 */

function extractHistoryTricks(playedHistory) {
  const tricks = [];
  if (!Array.isArray(playedHistory)) return tricks;
  for (const item of playedHistory) {
    if (!item) continue;
    if (Array.isArray(item)) {
      const plays = item.filter(p => p && Array.isArray(p.cards) && p.cards.length > 0)
        .map(p => ({
          position: p.position || SEAT_TURN_ORDER[Number(p.seat)] || null,
          cards: p.cards,
          leadSuit: p.leadSuit,
          leadIsMain: p.leadIsMain
        }));
      if (plays.length > 0) tricks.push(plays);
      continue;
    }
    if (Array.isArray(item.plays)) {
      const plays = item.plays.filter(p => p && Array.isArray(p.cards) && p.cards.length > 0)
        .map(p => ({
          position: p.position || SEAT_TURN_ORDER[Number(p.seat)] || null,
          cards: p.cards,
          leadSuit: p.leadSuit,
          leadIsMain: p.leadIsMain
        }));
      if (plays.length > 0) tricks.push(plays);
      continue;
    }
    if (Array.isArray(item.cards) && item.cards.length > 0) {
      const pos = item.position || SEAT_TURN_ORDER[Number(item.playerIndex)] || SEAT_TURN_ORDER[Number(item.seat)] || null;
      const entry = { position: pos, cards: item.cards, leadSuit: item.leadSuit, leadIsMain: item.leadIsMain };
      const cur = tricks.length > 0 ? tricks[tricks.length - 1] : null;
      const last = cur && cur.length > 0 ? cur[cur.length - 1] : null;
      const curIdx = last && last.position ? SEAT_TURN_ORDER.indexOf(last.position) : -1;
      const entryIdx = pos ? SEAT_TURN_ORDER.indexOf(pos) : -1;
      const firstIdx = cur && cur[0] && cur[0].position ? SEAT_TURN_ORDER.indexOf(cur[0].position) : -1;
      const belongs = !!(cur && cur.length < 4 && curIdx >= 0 && entryIdx === (curIdx + 1) % 4 && entryIdx !== firstIdx);
      if (belongs) cur.push(entry);
      else tricks.push([entry]);
    }
  }
  return tricks;
}


function resolveStage90Flags(gs, options) {
  // Stage 92 aiFlags 共享契约：{ tactics, bid, bayesian, equivTt, endgamePimc, midPimc }
  // 优先级：aiFlags > 旧 options/gs enable* 开关 > DEFAULT_AI_FLAGS
  const aiFlags = (options && options.aiFlags) || (gs && gs.aiFlags) || null;
  // 审计修复②：领出侧旧 V2 递刀(+8)/V3 清主(+12) 与新 evaluateLeadTactics 概念重叠的消融开关；
  // 默认 true 保持现状（不改默认行为）；s90 战术开启时可显式传 false 归零旧重叠项
  const optL = options && options.legacyLeadBonus !== undefined ? options.legacyLeadBonus : undefined;
  const gsL = gs && gs.legacyLeadBonus !== undefined ? gs.legacyLeadBonus : undefined;
  const pick = (aiKey, legacyKey) => {
    if (aiFlags && aiFlags[aiKey] !== undefined) return !!aiFlags[aiKey];
    const o = options && options[legacyKey] !== undefined ? options[legacyKey] : undefined;
    const g = gs && gs[legacyKey] !== undefined ? gs[legacyKey] : undefined;
    if (o !== undefined) return !!o;
    if (g !== undefined) return !!g;
    return !!DEFAULT_AI_FLAGS[aiKey];
  };
  const enableTactics = pick('tactics', 'enableTactics');
  const pickTacticsSub = (subKey) => {
    if (aiFlags && aiFlags[subKey] !== undefined) return !!aiFlags[subKey];
    return !!DEFAULT_AI_FLAGS[subKey];
  };
  const tacticsBottomOptimizer = (() => {
    const hasAi = aiFlags && (aiFlags.tacticsBottomOptimizer !== undefined || aiFlags.tacticsBottomCombo !== undefined);
    if (hasAi) return !!(aiFlags.tacticsBottomOptimizer || aiFlags.tacticsBottomCombo);
    const hasOpt = options && (options.tacticsBottomOptimizer !== undefined || options.tacticsBottomCombo !== undefined);
    if (hasOpt) return !!(options.tacticsBottomOptimizer || options.tacticsBottomCombo);
    const hasGs = gs && (gs.tacticsBottomOptimizer !== undefined || gs.tacticsBottomCombo !== undefined);
    if (hasGs) return !!(gs.tacticsBottomOptimizer || gs.tacticsBottomCombo);
    return !!DEFAULT_AI_FLAGS.tacticsBottomOptimizer;
  })();
  const enableBid = pick('bid', 'enableBid');
  const pointDefense = (() => {
    if (aiFlags && aiFlags.pointDefense !== undefined) return !!aiFlags.pointDefense;
    const o = options && options.pointDefense !== undefined
      ? options.pointDefense
      : (options && options.enablePointDefense !== undefined ? options.enablePointDefense : undefined);
    const g = gs && gs.pointDefense !== undefined
      ? gs.pointDefense
      : (gs && gs.enablePointDefense !== undefined ? gs.enablePointDefense : undefined);
    if (o !== undefined) return !!o;
    if (g !== undefined) return !!g;
    return !!DEFAULT_AI_FLAGS.pointDefense;
  })();
  return {
    enableTactics,
    tacticsBottom: pickTacticsSub('tacticsBottom'),
    tacticsBottomOptimizer,
    tacticsBottomSafeGuard: (() => {
      if (aiFlags && aiFlags.tacticsBottomSafeGuard !== undefined) return !!aiFlags.tacticsBottomSafeGuard;
      if (options && options.tacticsBottomSafeGuard !== undefined) return !!options.tacticsBottomSafeGuard;
      if (gs && gs.tacticsBottomSafeGuard !== undefined) return !!gs.tacticsBottomSafeGuard;
      return !!DEFAULT_AI_FLAGS.tacticsBottomSafeGuard;
    })(),
    tacticsMultiFollowFix: (() => {
      if (aiFlags && aiFlags.tacticsMultiFollowFix !== undefined) return !!aiFlags.tacticsMultiFollowFix;
      if (options && options.tacticsMultiFollowFix !== undefined) return !!options.tacticsMultiFollowFix;
      if (gs && gs.tacticsMultiFollowFix !== undefined) return !!gs.tacticsMultiFollowFix;
      return !!DEFAULT_AI_FLAGS.tacticsMultiFollowFix;
    })(),
    tacticsBid: pickTacticsSub('tacticsBid'),
    tacticsLeadThrow: pickTacticsSub('tacticsLeadThrow'),
    tacticsSmartLead: pickTacticsSub('tacticsSmartLead'),
    tacticsSafeLead: pickTacticsSub('tacticsSafeLead'),
    tacticsFollowRuff: pickTacticsSub('tacticsFollowRuff'),
    tacticsTempoGuard: pickTacticsSub('tacticsTempoGuard'),
    tacticsThreshold: pickTacticsSub('tacticsThreshold'),
    tacticsEndgameHeur: pickTacticsSub('tacticsEndgameHeur'),
    enablePimc: pick('endgamePimc', 'enablePimc'),
    fastEndgameSolver: pick('fastEndgameSolver', 'enableFastEndgameSolver'),
    fastRolloutEngine: pick('fastRolloutEngine', 'enableFastRolloutEngine'),
  fastRolloutLeafValue:pick('fastRolloutLeafValue'),
    fastBottomSearch: pick('fastBottomSearch'),
    midEndgameSearch: pick('midEndgameSearch'),
    legacyLeadBonus: optL !== undefined ? !!optL : (gsL !== undefined ? !!gsL : true),
    enableBayesian: pick('bayesian', 'enableBayesian'),
    enableEquivTt: pick('equivTt', 'enableEquivTt'),
    enableMidPimc: pick('midPimc', 'enableMidPimc'),
    pointDefense,
    enableBid
  };
}


function getStage90Seats(player, gs) {
  const myPos = player && player.position ? player.position : null;
  let mySeat = myPos ? SEAT_TURN_ORDER.indexOf(myPos) : -1;
  if (mySeat < 0 && gs && gs.mySeat !== undefined && gs.mySeat !== null) {
    const n = Number(gs.mySeat);
    if (Number.isInteger(n) && n >= 0 && n <= 3) mySeat = n;
  }
  let bankerSeat = -1;
  if (gs && gs.bankerPosition) bankerSeat = SEAT_TURN_ORDER.indexOf(gs.bankerPosition);
  if (bankerSeat < 0 && gs && gs.bankerSeat !== undefined && gs.bankerSeat !== null) {
    const n = Number(gs.bankerSeat);
    if (Number.isInteger(n) && n >= 0 && n <= 3) bankerSeat = n;
  }
  return { mySeat, bankerSeat };
}


function canonicalTricksFromHistory(playedHistory) {
  const tricks = extractHistoryTricks(playedHistory);
  return tricks.map(plays => ({
    plays: plays.map(p => {
      const seat = p.position ? SEAT_TURN_ORDER.indexOf(p.position) : -1;
      return { seat, position: p.position, cards: p.cards };
    }).filter(p => p.seat >= 0)
  })).filter(t => t.plays.length > 0);
}


function canonicalCurrentTrick(roundPlays) {
  if (!Array.isArray(roundPlays)) return [];
  return roundPlays.map(rp => {
    if (!rp || !Array.isArray(rp.cards) || rp.cards.length === 0) return null;
    let seat = rp.position ? SEAT_TURN_ORDER.indexOf(rp.position) : -1;
    if (seat < 0 && rp.seat !== undefined) seat = Number(rp.seat);
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) return null;
    return { seat, position: rp.position || SEAT_TURN_ORDER[seat], cards: rp.cards };
  }).filter(Boolean);
}


function buildStage90Belief(player, gs, memory) {
  if (!player || !gs) return null;
  if (memory && memory._stage90Belief) return memory._stage90Belief;
  const { mySeat, bankerSeat } = getStage90Seats(player, gs);
  if (mySeat < 0) return null;
  const rank = gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : gs.currentLevel;
  const handCountsArr = [0, 0, 0, 0];
  for (let s = 0; s < 4; s++) {
    const pos = SEAT_TURN_ORDER[s];
    let cnt = null;
    if (memory && memory.seatHandCounts && Number.isFinite(Number(memory.seatHandCounts[pos]))) {
      cnt = Number(memory.seatHandCounts[pos]);
    } else if (gs.seatHandCounts && Number.isFinite(Number(gs.seatHandCounts[pos]))) {
      cnt = Number(gs.seatHandCounts[pos]);
    } else if (gs.handCounts) {
      if (Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[s]))) cnt = Number(gs.handCounts[s]);
      else if (!Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[pos]))) cnt = Number(gs.handCounts[pos]);
    }
    if (cnt === null && pos === player.position) cnt = (player.hand || []).length;
    handCountsArr[s] = Math.max(0, Math.floor(Number(cnt) || 0));
  }
  const canonicalHistory = canonicalTricksFromHistory(Array.isArray(gs.playedHistory) ? gs.playedHistory : []);
  const currentTrick = canonicalCurrentTrick(gs.roundPlays);
  let bottomCards = null;
  let publicBottomCards = null;
  if (mySeat === bankerSeat) {
    if (Array.isArray(gs.bottomCards)) bottomCards = gs.bottomCards;
    else if (Array.isArray(gs.visibleBottomCards)) bottomCards = gs.visibleBottomCards;
  } else if (Array.isArray(gs.visibleBottomCards) && gs.visibleBottomCards.length > 0) {
    // 审计修复⑤：底牌含大王时全员可见（rules.bottomCardsClientPayload：hasBig → bottomVisible），
    // 闲家将公开明牌消费入信念未知池（信息增益；真实 bottomCards 仍严格隔离）
    publicBottomCards = gs.visibleBottomCards;
  }
  const belief = aiBelief.buildBeliefState({
    mySeat,
    myHand: player.hand || [],
    playedHistory: canonicalHistory,
    currentTrick,
    bankerSeat,
    bottomCards,
    publicBottomCards,
    trumpSuit: gs.trumpSuit,
    trumpRank: rank,
    callHistory: Array.isArray(gs.callHistory) ? gs.callHistory : null,
    handCounts: handCountsArr
  });
  if (memory) memory._stage90Belief = belief;
  return belief;
}


function evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, amBankerTeam) {
  let idleVal = 0;
  if (finalIdleScore === 0) {
    idleVal = -110;
  } else if (finalIdleScore >= 300) {
    idleVal = 110;
  } else if (kouDi && bottomBigJokers === 3 && finalIdleScore >= 120) {
    idleVal = 110;
  } else if (!kouDi && bottomBigJokers === 3 && finalIdleScore < 120) {
    idleVal = -110;
  } else if (finalIdleScore >= 120 && kouDi) {
    const lvl = bottomBigJokers > 0 ? bottomBigJokers * 3 : 1;
    idleVal = 12 + lvl * 12;
  } else if (finalIdleScore < 120 && !kouDi) {
    const lvl = bottomBigJokers > 0 ? bottomBigJokers * 3 : 1;
    idleVal = -(12 + lvl * 12);
  } else if (finalIdleScore >= 120 && !kouDi) {
    idleVal = 14;
  } else {
    idleVal = -14;
  }
  return amBankerTeam ? -idleVal : idleVal;
}

/**
 * 计算超几何无放回抽样：从总池 poolSize 中抽 drawCount 张，至少抽中 1 张目标牌（共 targetCount 张）的概率
 */

function hypergeomAtLeastOne(poolSize, targetCount, drawCount) {
  if (targetCount <= 0 || drawCount <= 0 || poolSize <= 0) return 0;
  if (drawCount > poolSize) drawCount = poolSize;
  if (targetCount > poolSize - drawCount) return 1;
  let probNone = 1;
  for (let i = 0; i < drawCount; i++) {
    probNone *= (poolSize - targetCount - i) / (poolSize - i);
    if (probNone <= 0) return 1;
  }
  return clamp(0, 1, 1 - probNone);
}


function hypergeomNone(poolSize, targetCount, drawCount) {
  return 1 - hypergeomAtLeastOne(poolSize, targetCount, drawCount);
}

/**
 * 第三层：超几何精确被压概率估计（严格遵守“同牌力先出者胜”）
 */

function estimateBeatProbability({ effType, effIsMain, effPower, effBucket, leadBucket }, remainingActors, myPos, memory, trumpSuit, currentLevel) {
  const remainingOpps = remainingActors.filter(pos => !isPartnerPos(myPos, pos));
  const remainingPartner = remainingActors.find(pos => isPartnerPos(myPos, pos)) || null;

  const knownVoidHits = [];
  if (!effIsMain && leadBucket) {
    for (const pos of remainingOpps) {
      if (memory.knownVoids[pos] && memory.knownVoids[pos].has(leadBucket)) {
        knownVoidHits.push(pos);
      }
    }
  }

  if (remainingOpps.length === 0) {
    return {
      oppBeatProb: 0,
      sameSuitBeatProb: 0,
      ruffProb: 0,
      partnerBeatProb: 0,
      higherCount: 0,
      isMasterCard: false,
      knownVoidHits
    };
  }

  const bucketCards = memory.unknownByBucket[effBucket] || [];
  let higherUnits = 0;
  if (effType === 1) {
    higherUnits = bucketCards.filter(c => getCardPower(c, trumpSuit, currentLevel) > effPower).length;
  } else if (effType >= 2) {
    for (const grp of groupIdenticalCards(bucketCards)) {
      if (grp.length >= effType && getCardPower(grp[0], trumpSuit, currentLevel) > effPower) {
        higherUnits++;
      }
    }
  }

  const totalUnknown = Math.max(1, memory.unknownCards.length);
  const totalUnvoidSeats = remainingActors.filter(pos => !(memory.knownVoids[pos] && memory.knownVoids[pos].has(effBucket)));
  const totalOppDraw = remainingOpps
    .filter(pos => !(memory.knownVoids[pos] && memory.knownVoids[pos].has(effBucket)))
    .reduce((sum, pos) => sum + (memory.seatHandCounts[pos] || 0), 0);

  let sameSuitBeatProb = 0;
  if (higherUnits > 0 && totalOppDraw > 0 && totalUnvoidSeats.length > 0) {
    if (effType === 1) {
      // 扣除确定在断门座位的空间占比，近似在未断门座位 + 底牌池中抽取
      const voidCardsEstimate = remainingActors
        .filter(pos => memory.knownVoids[pos] && memory.knownVoids[pos].has(effBucket))
        .reduce((s, pos) => s + (memory.seatHandCounts[pos] || 0), 0);
      const effectivePool = Math.max(totalOppDraw, totalUnknown - voidCardsEstimate);
      sameSuitBeatProb = hypergeomAtLeastOne(effectivePool, higherUnits, totalOppDraw);
    } else {
      // 对子/三张：需同一组内 >= effType 张落入同一未断门对手手牌
      const avgOppShare = clamp(0, 0.9, totalOppDraw / totalUnknown);
      const perGroupProb = Math.pow(avgOppShare, effType) * Math.max(1, remainingOpps.length * 0.72);
      sameSuitBeatProb = clamp(0, 0.96, 1 - Math.pow(1 - clamp(0, 0.9, perGroupProb), higherUnits));
    }
  }

  // 副牌被对手断门主牌毙牌的概率
  let ruffProb = 0;
  if (!effIsMain && leadBucket) {
    const bucketRemainCount = (memory.unknownByBucket[leadBucket] || []).length;
    const trumpCards = memory.unknownByBucket.__main__ || [];
    const trumpCount = trumpCards.length;
    const trumpComboGroups = effType >= 2
      ? groupIdenticalCards(trumpCards).filter(g => g.length >= effType).length
      : trumpCount;

    let probNoRuff = 1;
    for (const pos of remainingOpps) {
      if (memory.knownVoids[pos] && memory.knownVoids[pos].has('__main__')) continue;
      const drawN = memory.seatHandCounts[pos] || 0;
      if (drawN <= 0 || trumpComboGroups <= 0) continue;

      const isKnownVoid = !!(memory.knownVoids[pos] && memory.knownVoids[pos].has(leadBucket));
      const pVoid = isKnownVoid ? 1 : hypergeomNone(totalUnknown, bucketRemainCount, drawN);
      if (pVoid <= 0.02) continue;

      const pHasTrumpType = effType === 1
        ? hypergeomAtLeastOne(totalUnknown, trumpCount, drawN)
        : clamp(0, 0.92, 1 - Math.pow(1 - Math.pow(clamp(0, 0.8, drawN / totalUnknown), effType), trumpComboGroups));

      probNoRuff *= (1 - pVoid * pHasTrumpType);
    }
    ruffProb = clamp(0, 0.98, 1 - probNoRuff);
  }

  const oppBeatProb = clamp(0, 1, 1 - (1 - sameSuitBeatProb) * (1 - ruffProb));

  let partnerBeatProb = 0;
  if (remainingPartner && higherUnits > 0 && !(memory.knownVoids[remainingPartner] && memory.knownVoids[remainingPartner].has(effBucket))) {
    const pDraw = memory.seatHandCounts[remainingPartner] || 0;
    partnerBeatProb = effType === 1
      ? hypergeomAtLeastOne(totalUnknown, higherUnits, pDraw)
      : clamp(0, 0.9, 1 - Math.pow(1 - Math.pow(clamp(0, 0.8, pDraw / totalUnknown), effType), higherUnits));
  }

  const isMasterCard = effType >= 1 && higherUnits === 0 && (effIsMain || ruffProb < 0.08);

  return {
    oppBeatProb,
    sameSuitBeatProb,
    ruffProb,
    partnerBeatProb,
    higherCount: higherUnits,
    isMasterCard,
    knownVoidHits
  };
}


const ALGO_REGISTRY = Object.freeze({
  novice:     { useV1: false, useV2: false, useV3: false, useP0: false, useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0,  isNovice: true },
  stage58:    { useV1: false, useV2: false, useV3: false, useP0: false, useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v1:         { useV1: true,  useV2: false, useV3: false, useP0: false, useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v2:         { useV1: true,  useV2: true,  useV3: false, useP0: false, useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v3:         { useV1: true,  useV2: true,  useV3: true,  useP0: false, useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v4-p0':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: false, useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v4-p1':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: false, useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v4-p2':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v4:         { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: false, useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v5:         { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v5-c':     { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v5-custom':{ useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v5-b1':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: true,  useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v5-b2':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: true,  useTrumpProtect: true,  usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v5-b3':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: true,  useTrumpProtect: true,  usePimcDynamic: true,  lateOnlyMaxHand: 0 },
  'v5-b':     { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: true,  useTrumpProtect: true,  usePimcDynamic: true,  lateOnlyMaxHand: 0 },
  'v5-b-late':{ useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: true,  useTrumpProtect: true,  usePimcDynamic: true,  lateOnlyMaxHand: 14 },
  'v5-e5':    { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: false, valueNetAlpha: 0,    useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0, endgameMaxHand: 5, endgameUnknownCap: 15 },
  'v6-a25':   { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: true,  valueNetAlpha: 0.25, useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v6-a45':   { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: true,  valueNetAlpha: 0.45, useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v6-a65':   { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: true,  valueNetAlpha: 0.65, useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  'v6-pure':  { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: true,  valueNetAlpha: 1.0,  useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 },
  v6:         { useV1: true,  useV2: true,  useV3: true,  useP0: true,  useP1: true,  useP2: true,  useC: true,  useValueNet: true,  valueNetAlpha: 0.45, useBottomVsScore: false, useTrumpProtect: false, usePimcDynamic: false, lateOnlyMaxHand: 0 }
});


function resolveAlgoVersion(options) {
  if (!options || options.algoVersion === undefined || options.algoVersion === null || options.algoVersion === '') {
    return 'v5';
  }
  const v = String(options.algoVersion).toLowerCase().trim();
  if (!Object.prototype.hasOwnProperty.call(ALGO_REGISTRY, v)) {
    throw new Error(`Unknown algoVersion: "${options.algoVersion}". Valid: ${Object.keys(ALGO_REGISTRY).join(', ')}`);
  }
  return v;
}


function getAlgoFlags(algoVersion) {
  const v = resolveAlgoVersion({ algoVersion });
  return ALGO_REGISTRY[v];
}


function getPartnerPos(pos) {
  if (pos === 'top') return 'bottom';
  if (pos === 'bottom') return 'top';
  if (pos === 'left') return 'right';
  if (pos === 'right') return 'left';
  return null;
}


function countOppsWithTrump(player, memory) {
  let count = 0;
  for (const pos of SEAT_TURN_ORDER) {
    if (pos === player.position || isPartnerPos(player.position, pos)) continue;
    if ((memory.seatHandCounts[pos] || 0) <= 0) continue;
    if (memory.knownVoids[pos] && memory.knownVoids[pos].has('__main__')) continue;
    count++;
  }
  return count;
}


function isCardHighProtect(c, trumpSuit, currentLevel) {
  const p = getCardPower(c, trumpSuit, currentLevel);
  if (p >= 5500) return true;
  if (!isMainCard(c, trumpSuit, currentLevel) && (VALUE_RANK[c.value] || 0) >= VALUE_RANK.Q) return true;
  return false;
}


function isSoleBossTrumpPlay(cards, hand, memory, trumpSuit, currentLevel, maxHandLen = 3) {
  if (!hand || hand.length < 2 || hand.length > maxHandLen) return false;
  const mainInHand = hand.filter(c => isMainCard(c, trumpSuit, currentLevel));
  if (mainInHand.length === 0) return false;
  const unknownMain = (memory && memory.unknownByBucket && memory.unknownByBucket.__main__) || [];
  const bossTrumps = mainInHand.filter(c => {
    const p = getCardPower(c, trumpSuit, currentLevel);
    return !unknownMain.some(u => getCardPower(u, trumpSuit, currentLevel) > p);
  });
  if (bossTrumps.length !== 1) return false;
  const bossId = bossTrumps[0].id;
  return cards.some(c => c.id === bossId);
}


function countGuaranteedTricks(cards, memory, trumpSuit, currentLevel) {
  if (!Array.isArray(cards) || cards.length === 0 || !memory || !memory.unknownByBucket) return 0;
  let guaranteed = 0;
  const groups = groupIdenticalCards(cards);
  for (const grp of groups) {
    const c0 = grp[0];
    const isMain = isMainCard(c0, trumpSuit, currentLevel);
    const bucket = isMain ? '__main__' : c0.suit;
    const unknownInBucket = memory.unknownByBucket[bucket] || [];
    const pow = getCardPower(c0, trumpSuit, currentLevel);
    if (grp.length >= 2) {
      const len = grp.length;
      const hasHigherGroup = groupIdenticalCards(unknownInBucket).some(
        ug => ug.length >= len && getCardPower(ug[0], trumpSuit, currentLevel) > pow
      );
      const oppMayRuff = !isMain && (memory.unknownByBucket.__main__ || []).length >= len;
      if (!hasHigherGroup && !oppMayRuff) guaranteed += 1;
    } else {
      const hasHigher = unknownInBucket.some(u => getCardPower(u, trumpSuit, currentLevel) > pow);
      const oppMayRuff = !isMain && (memory.unknownByBucket.__main__ || []).length > 0;
      if (!hasHigher && !oppMayRuff) guaranteed += 1;
    }
  }
  return guaranteed;
}


const TOTAL_DECK_SCORE = createDeck().reduce((sum, c) => sum + getCardScore(c.value), 0);


function breaksIntactPair(cards, hand) {
  if (!Array.isArray(cards) || !Array.isArray(hand)) return false;
  const groups = groupIdenticalCards(hand);
  for (const grp of groups) {
    if (!grp || grp.length < 2) continue;
    const key = `${grp[0].suit}|${grp[0].value}`;
    const playedCount = cards.filter(c => `${c.suit}|${c.value}` === key).length;
    if (playedCount > 0 && playedCount < grp.length) return true;
  }
  return false;
}


function breaksTractorStructure(cards, hand, trumpSuit, currentLevel) {
  if (!Array.isArray(cards) || !Array.isArray(hand) || cards.length === 0) return false;
  const groups = groupIdenticalCards(hand).filter(g => g.length >= 2 && !isMainCard(g[0], trumpSuit, currentLevel));
  if (groups.length < 2) return false;
  const cardIds = new Set(cards.map(c => c.id));
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const a = groups[i][0];
      const b = groups[j][0];
      if (a.suit !== b.suit) continue;
      const ra = VALUE_RANK[a.value] || 0;
      const rb = VALUE_RANK[b.value] || 0;
      if (Math.abs(ra - rb) !== 1) continue;
      const touched = groups[i].some(c => cardIds.has(c.id)) || groups[j].some(c => cardIds.has(c.id));
      if (!touched) continue;
      const remA = groups[i].filter(c => !cardIds.has(c.id)).length;
      const remB = groups[j].filter(c => !cardIds.has(c.id)).length;
      const breaksA = remA > 0 && remA < 2 && groups[i].length >= 2;
      const breaksB = remB > 0 && remB < 2 && groups[j].length >= 2;
      if (breaksA || breaksB) return true;
    }
  }
  return false;
}


function calcFollowLoseCost(cards, hand, ctx) {
  const trumpSuit = ctx && ctx.trumpSuit;
  const currentLevel = ctx && ctx.currentLevel;
  const points = (cards || []).reduce((s, c) => s + getCardScore(c && c.value), 0);
  // 牌力项压缩到与方案一致的 1~15 量级（主牌按规则牌力分档但不以 5000+ 压倒分值×100 层级）
  const powerCost = (cards || []).reduce((s, c) => {
    const p = getCardPower(c, trumpSuit, currentLevel);
    if (p >= 10000) return s + 18;
    if (p >= 9000) return s + 17;
    if (p >= 7000) return s + 16;
    if (p >= 5000) return s + 15;
    return s + p;
  }, 0);
  const breakPairPenalty = breaksIntactPair(cards, hand) ? 18 : 0;
  return points * 100 + breakPairPenalty + powerCost;
}


function ruffCardPowerPenalty(cards, ctx) {
  const trumpSuit = ctx && ctx.trumpSuit;
  const currentLevel = ctx && ctx.currentLevel;
  let penalty = 0;
  for (const c of (cards || [])) {
    const p = getCardPower(c, trumpSuit, currentLevel);
    if (p >= 10000) penalty += 30;
    else if (p >= 9000) penalty += 24;
    else if (p >= 7000) penalty += 16;
    else if (p >= 5500) penalty += 8;
    else if (p >= 5000) penalty += 2;
  }
  return penalty;
}

// settlement.js 当前抠底按底牌分原值计入，无 2/4/8 倍率；此处严格对齐真实结算口径

const LAST_TRICK_BOTTOM_MULT = 1;


function computeEndgamePlan(player, gs, memory, situation) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  const handLen = hand.length;
  if (handLen < 2 || handLen > 6) return null;
  const trumpSuit = gs.trumpSuit;
  const currentLevel = gs.currentLevel;
  const trumpInfo = { trumpSuit, currentLevel };
  const isActualBanker = !!(player && player.position && gs.bankerPosition && player.position === gs.bankerPosition);
  const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : null;
  const tracker = (memory && memory.remainingTracker) || buildRemainingCardTracker(
    Array.isArray(gs.playedHistory) ? gs.playedHistory : [],
    hand,
    trumpInfo,
    {
      isBanker: isActualBanker,
      bottomCards: isActualBanker ? visibleBottom : null
    }
  );

  let estBottomPoints;
  if (isActualBanker && visibleBottom) {
    estBottomPoints = visibleBottom.reduce((s, c) => s + getCardScore(c && c.value), 0);
  } else {
    const myHandPoints = hand.reduce((s, c) => s + getCardScore(c && c.value), 0);
    const seen = new Set(hand.map(c => c.id));
    let playedPoints = 0;
    const allHistory = Array.isArray(gs.playedHistory) ? gs.playedHistory : [];
    for (const h of allHistory) {
      for (const c of (h && Array.isArray(h.cards) ? h.cards : [])) {
        if (c && c.id && !seen.has(c.id)) {
          seen.add(c.id);
          playedPoints += getCardScore(c.value);
        }
      }
    }
    for (const rp of (Array.isArray(gs.roundPlays) ? gs.roundPlays : [])) {
      for (const c of (rp && Array.isArray(rp.cards) ? rp.cards : [])) {
        if (c && c.id && !seen.has(c.id)) {
          seen.add(c.id);
          playedPoints += getCardScore(c.value);
        }
      }
    }
    const unseenPoints = Math.max(0, TOTAL_DECK_SCORE - playedPoints - myHandPoints);
    estBottomPoints = Math.min(40, Math.max(15, unseenPoints * 0.35));
  }

  const lastTrickMult = LAST_TRICK_BOTTOM_MULT;
  const endgameBottomWeight = estBottomPoints * lastTrickMult;
  return {
    active: true,
    isBankerSide: !!situation.amBankerTeam,
    isActualBanker,
    estBottomPoints,
    lastTrickMult,
    endgameBottomWeight,
    tracker
  };
}

/**
 * 解析战术评估：结合记牌、断门、被压概率、牌型保护与 120 分/保底/抠底局势计算候选手牌效用
 */

function createSeededRng(seedNum) {
  let a = (seedNum >>> 0) || 135792468;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


function hashPublicState(player, gs, memory) {
  let h = 2166136261;
  const feed = (str) => {
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };
  feed(`${player.position || ''}|${gs.trumpSuit || ''}|${gs.currentLevel || ''}|${gs.idleScore || 0}|${memory.unknownCards.length}`);
  for (const c of (player.hand || []).slice(0, 6)) feed(c.id || '');
  for (const rp of (gs.roundPlays || [])) feed(`${rp.position}:${rp.cards.map(x => x.id).join(',')}`);
  return h >>> 0;
}


function pickWeightedIndex(weights, rng) {
  let total = 0;
  for (let i = 0; i < weights.length; i++) total += weights[i];
  if (total <= 0) return Math.floor(rng() * weights.length);
  let r = rng() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r <= 0) return i;
  }
  return weights.length - 1;
}

/**
 * 约束发牌：按 knownVoids + 埋底倾向 + 行为信号软加权把 unknownCards 分配给其余 3 家（以及隐藏底牌）
 */

function removeCardsFromHand(hand, cards) {
  if (cards.length === 1 && Array.isArray(hand)) {
    const id = cards[0].id, out = [];
    for (let i = 0; i < hand.length; i++) if (i in hand) {
      const card = hand[i], candidate = card.id;
      if (!(candidate === id || (candidate !== candidate && id !== id))) out.push(card);
    }
    return out;
  }
  if (cards.length > 0 && cards.length <= 3) {
    const ids = cards.map(c => c.id);
    return hand.filter(c => !ids.includes(c.id));
  }
  const ids = new Set(cards.map(c => c.id));
  return hand.filter(c => !ids.has(c.id));
}


function mergeBeliefIntoMemory(memory, belief) {
  if (!belief || !belief.voidSuits || !memory || !memory.knownVoids) return;
  for (let seat = 0; seat < 4; seat++) {
    const pos = SEAT_TURN_ORDER[seat];
    const target = memory.knownVoids[pos];
    const set = belief.voidSuits[seat];
    if (!target || !set) continue;
    for (const eff of set) target.add(eff === 'TRUMP' ? '__main__' : eff);
  }
}

/**
 * 统一入口：计算 VIP 超人类智能出牌建议
 */

module.exports = {
  ALGO_REGISTRY,
  DEFAULT_AI_FLAGS,
  DEFAULT_V5_WEIGHTS,
  LAST_TRICK_BOTTOM_MULT,
  LOOKAHEAD_TRICKS,
  MAX_ROLLOUT_CANDIDATES,
  MAX_THINK_MS,
  SEAT_TURN_ORDER,
  STAGE90_LEAD_TACTICS_WEIGHT,
  TOTAL_DECK_SCORE,
  WORLD_COUNT,
  breaksIntactPair,
  breaksTractorStructure,
  buildRemainingCardTracker,
  buildStage90Belief,
  calcFollowLoseCost,
  canBeatWinner,
  canonicalCurrentTrick,
  canonicalTricksFromHistory,
  clamp,
  comparePlay,
  compareSingleCard,
  computeEndgamePlan,
  countGuaranteedTricks,
  countOppsWithTrump,
  createSeededRng,
  estimateBeatProbability,
  evaluateTerminalPayoff,
  extractHistoryTricks,
  findCurrentRoundWinner,
  getAlgoFlags,
  getBucket,
  getEffectiveSuit,
  getPartnerPos,
  getRemainingActors,
  getStage90Seats,
  groupIdenticalCards,
  hashPublicState,
  hypergeomAtLeastOne,
  hypergeomNone,
  inferVoidSuits,
  isCardHighProtect,
  isPartnerPlay,
  isPartnerPos,
  isSoleBossTrumpPlay,
  listSameTypeCandidates,
  mergeBeliefIntoMemory,
  pickWeightedIndex,
  removeCardsFromHand,
  resolveAlgoVersion,
  resolveStage90Flags,
  resolveWeights,
  ruffCardPowerPenalty,
  strictlyBeats
};
