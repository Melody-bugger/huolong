/**
 * 攉龙 VIP 超人类智能出牌军师引擎
 * 三层融合：公共记牌与断门推断 + 超几何概率解析 + 约束蒙特卡洛前瞻推演 (PIMC)
 * 严禁读取其他玩家隐藏手牌或未公开底牌，仅基于当前玩家手牌与公开牌桌信息计算。
 */
const {
  SUITS,
  OPPOSITE_POSITION,
  VALUE_RANK,
  createDeck,
  isMainCard,
  getCardScore,
  getCardPower,
  getPlayType,
  getPlayPower
} = require('./rules');
const { extractStateFeatures, predictValue, loadValueModel } = require('./value-net');
const aiBelief = require('./ai-belief');
const aiTactics = require('./ai-tactics');
const aiPimc = require('./ai-pimc');

const SEAT_TURN_ORDER = ['top', 'left', 'bottom', 'right'];
const MAX_ROLLOUT_CANDIDATES = 6;
const WORLD_COUNT = 18;
const MAX_THINK_MS = 18;
const LOOKAHEAD_TRICKS = 3;
// Stage90 领出战术权重：既有 v5 领出启发式已有清主/送分/断门加分，新 evaluateLeadTactics 以 0.25 保守叠加，避免重复计分与复式基准退化
const STAGE90_LEAD_TACTICS_WEIGHT = 0.25;

// Stage 92 最终锁定默认开关（由 5 组消融矩阵 + 双种子 400 副裁决，benchmark new/base 与本表一致）
const DEFAULT_AI_FLAGS = Object.freeze({
  tactics: true,
  bid: true,
  bayesian: true,
  equivTt: true,
  endgamePimc: false,
  midPimc: false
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
  if (count === 1) {
    const seen = new Set();
    const out = [];
    for (const c of cards) {
      const k = `${c.suit}|${c.value}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push([c]);
    }
    return out;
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
    const cPower = getPlayPower(play.cards, trumpSuit, currentLevel);
    if (cType === 0) continue;

    let canCompete = false;
    if (cIsMain) canCompete = true;
    else if (!winnerIsMain && c.suit === leadCard.suit) canCompete = true;
    if (!canCompete) continue;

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
  return {
    enableTactics: pick('tactics', 'enableTactics'),
    enablePimc: pick('endgamePimc', 'enablePimc'),
    legacyLeadBonus: optL !== undefined ? !!optL : (gsL !== undefined ? !!gsL : true),
    enableBayesian: pick('bayesian', 'enableBayesian'),
    enableEquivTt: pick('equivTt', 'enableEquivTt'),
    enableMidPimc: pick('midPimc', 'enableMidPimc'),
    enableBid: pick('bid', 'enableBid')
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

function buildPublicMemory(player, gs) {
  const { trumpSuit, currentLevel } = gs;
  const hand = Array.isArray(player.hand) ? player.hand : [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const playedHistory = Array.isArray(gs.playedHistory) ? gs.playedHistory : [];
  const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : null;
  const historyTricks = extractHistoryTricks(playedHistory);

  const seenIds = new Set();
  const myHandScore = hand.reduce((sum, c) => {
    if (c && c.id) seenIds.add(c.id);
    return sum + getCardScore(c && c.value);
  }, 0);

  let playedScore = 0;
  for (const trick of historyTricks) {
    for (const p of trick) {
      for (const c of (p && Array.isArray(p.cards) ? p.cards : [])) {
        if (c && c.id) {
          if (!seenIds.has(c.id)) {
            seenIds.add(c.id);
            playedScore += getCardScore(c.value);
          }
        } else if (c) {
          playedScore += getCardScore(c.value);
        }
      }
    }
  }

  let tableScore = 0;
  for (const rp of roundPlays) {
    for (const c of (rp && Array.isArray(rp.cards) ? rp.cards : [])) {
      tableScore += getCardScore(c && c.value);
      if (c && c.id) seenIds.add(c.id);
    }
  }

  let visibleBottomScore = 0;
  let bottomBigJokers = Number.isFinite(Number(gs.bottomBigJokers)) ? Number(gs.bottomBigJokers) : 0;
  if (visibleBottom) {
    bottomBigJokers = 0;
    for (const c of visibleBottom) {
      if (c && c.id) seenIds.add(c.id);
      visibleBottomScore += getCardScore(c && c.value);
      if (c && c.jokerType === 'big') bottomBigJokers++;
    }
  }

  const fullDeck = createDeck();
  const unknownCards = [];
  const unknownByBucket = { __main__: [], spade: [], heart: [], diamond: [], club: [] };
  const unknownScoreByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
  const unknownScoreCountByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
  let remainingOutsideScore = 0;

  for (const card of fullDeck) {
    if (seenIds.has(card.id)) continue;
    unknownCards.push(card);
    const sc = getCardScore(card.value);
    remainingOutsideScore += sc;
    const b = getBucket(card, trumpSuit, currentLevel);
    if (!unknownByBucket[b]) unknownByBucket[b] = [];
    unknownByBucket[b].push(card);
    unknownScoreByBucket[b] = (unknownScoreByBucket[b] || 0) + sc;
    if (sc > 0) unknownScoreCountByBucket[b] = (unknownScoreCountByBucket[b] || 0) + 1;
  }

  // 断门推断 + 对家上一次同门出分信号推断
  const knownVoids = { top: new Set(), left: new Set(), bottom: new Set(), right: new Set() };
  const partnerNoScoreBuckets = new Set();
  const partnerPos = OPPOSITE_POSITION[player.position];

  const analyzeTrickSignals = (trickPlays) => {
    if (!Array.isArray(trickPlays) || trickPlays.length === 0) return;
    const lead = trickPlays[0];
    if (!lead || !Array.isArray(lead.cards) || lead.cards.length === 0) return;
    const leadBucket = (lead.leadIsMain !== undefined || lead.leadSuit)
      ? (lead.leadIsMain ? '__main__' : lead.leadSuit)
      : getBucket(lead.cards[0], trumpSuit, currentLevel);

    for (let i = 1; i < trickPlays.length; i++) {
      const p = trickPlays[i];
      if (!p || !p.position || !Array.isArray(p.cards) || !knownVoids[p.position]) continue;
      if (p.cards.some(c => getBucket(c, trumpSuit, currentLevel) !== leadBucket)) {
        knownVoids[p.position].add(leadBucket);
      }
    }

    // 检查对家在“我方已出牌并领先”或“我方首出”的轮次中是否出了分牌
    if (partnerPos && trickPlays.length >= 2) {
      const partnerIdxInTrick = trickPlays.findIndex(p => p && p.position === partnerPos);
      if (partnerIdxInTrick > 0) {
        const prefixWinner = findCurrentRoundWinner(trickPlays.slice(0, partnerIdxInTrick), trumpSuit, currentLevel);
        const myIdxInTrick = trickPlays.findIndex(p => p && p.position === player.position);
        const partnerPlay = trickPlays[partnerIdxInTrick];
        const partnerScore = (partnerPlay.cards || []).reduce((s, c) => s + getCardScore(c && c.value), 0);
        const myTeamLeadingBeforePartner = prefixWinner && prefixWinner.play &&
          (prefixWinner.play.position === player.position || (myIdxInTrick >= 0 && myIdxInTrick < partnerIdxInTrick && isPartnerPos(player.position, prefixWinner.play.position)));
        if (myTeamLeadingBeforePartner) {
          if (partnerScore === 0) partnerNoScoreBuckets.add(leadBucket);
          else partnerNoScoreBuckets.delete(leadBucket);
        }
      }
    }
  };

  // 兼容旧扁平 playedHistory 与 Stage90 墩级 playedHistory（含 plays）
  for (const trick of historyTricks) {
    for (const item of trick) {
      if (!item || !item.position || !Array.isArray(item.cards) || item.cards.length === 0) continue;
      if (item.leadSuit || item.leadIsMain !== undefined) {
        const itemBucket = item.leadIsMain ? '__main__' : item.leadSuit;
        if (itemBucket && item.cards.some(c => getBucket(c, trumpSuit, currentLevel) !== itemBucket)) {
          if (knownVoids[item.position]) knownVoids[item.position].add(itemBucket);
        }
      }
    }
    analyzeTrickSignals(trick);
  }
  analyzeTrickSignals(roundPlays);

  const inferredVoids = inferVoidSuits(playedHistory, { trumpSuit, currentLevel });
  for (const pos of SEAT_TURN_ORDER) {
    if (!knownVoids[pos] || !inferredVoids[pos]) continue;
    for (const suit of inferredVoids[pos]) knownVoids[pos].add(suit);
  }

  // 公开各座位剩余张数（兼容 handCounts 对象/数组、seatHandCounts 对象）
  const seatHandCounts = {};
  const actedThisRound = new Set(roundPlays.map(rp => rp && rp.position).filter(Boolean));
  for (const pos of SEAT_TURN_ORDER) {
    const posIdx = SEAT_TURN_ORDER.indexOf(pos);
    let resolved = null;
    if (gs.seatHandCounts && Number.isFinite(Number(gs.seatHandCounts[pos]))) {
      resolved = Number(gs.seatHandCounts[pos]);
    } else if (gs.handCounts) {
      if (Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[posIdx]))) {
        resolved = Number(gs.handCounts[posIdx]);
      } else if (!Array.isArray(gs.handCounts) && Number.isFinite(Number(gs.handCounts[pos]))) {
        resolved = Number(gs.handCounts[pos]);
      }
    }
    if (resolved !== null) {
      seatHandCounts[pos] = Math.max(0, resolved);
    } else if (pos === player.position) {
      seatHandCounts[pos] = hand.length;
    } else {
      // 审计修复④：兜底估算按本墩首出张数扣减——对子/三张按扣 1 张会产生 1-2 张误差，
      // 导致假想调用方 PIMC 的 remainingPool 守恒校验失败被静默关闭
      const leadPlayLen = roundPlays.length > 0 && roundPlays[0] && Array.isArray(roundPlays[0].cards)
        ? Math.max(1, roundPlays[0].cards.length)
        : 1;
      seatHandCounts[pos] = Math.max(0, hand.length - (actedThisRound.has(pos) ? leadPlayLen : 0));
    }
  }

  const stage90Seats = getStage90Seats(player, gs);
  const isActualBanker = !!(player && player.position && gs.bankerPosition && player.position === gs.bankerPosition) ||
    (stage90Seats.mySeat >= 0 && stage90Seats.mySeat === stage90Seats.bankerSeat);
  const remainingTracker = hand.length <= 6
    ? buildRemainingCardTracker(playedHistory, hand, { trumpSuit, currentLevel }, {
        isBanker: isActualBanker,
        bottomCards: isActualBanker ? visibleBottom : null
      })
    : null;

  return {
    unknownCards,
    unknownByBucket,
    unknownScoreByBucket,
    unknownScoreCountByBucket,
    knownVoids,
    partnerNoScoreBuckets,
    seatHandCounts,
    hiddenBottomCount: visibleBottom ? 0 : 6,
    playedScore,
    myHandScore,
    visibleBottomScore,
    tableScore,
    remainingOutsideScore,
    remainingTotalScore: myHandScore + remainingOutsideScore,
    bottomBigJokers,
    remainingTracker
  };
}

/**
 * 第二层：120 分坐庄、保底、抠底与打通局势评估
 */
function analyzeScoreSituation(player, gs, memory) {
  const idleScore = Number(gs.idleScore) || 0;
  const bankerPos = gs.bankerPosition || null;
  const amBankerTeam = !!(bankerPos && (player.position === bankerPos || isPartnerPos(player.position, bankerPos)));
  const tricksLeft = Array.isArray(player.hand) ? player.hand.length : 0;
  const maxPossibleIdleScore = idleScore + memory.tableScore + memory.remainingTotalScore;
  const needForBanker = Math.max(0, 120 - idleScore);
  const canReachBanker = idleScore >= 120 || maxPossibleIdleScore >= 120;
  const hasEnoughScore = amBankerTeam ? (maxPossibleIdleScore < 120) : (idleScore >= 120);

  let mode;
  let situationText;
  if (amBankerTeam) {
    if (idleScore === 0 && tricksLeft <= 12) {
      mode = 'banker_blowout_hunt';
      situationText = '庄家冲零封打通，严防放分';
    } else if (maxPossibleIdleScore < 120) {
      mode = 'banker_locked';
      situationText = '已锁定保庄，重心留主保底升级';
    } else if (idleScore < 120) {
      mode = 'banker_defend_120';
      situationText = `死守 120 分红线（闲家差 ${needForBanker} 分）`;
    } else {
      mode = 'banker_protect_bottom';
      situationText = '闲家已过 120 分，重心留大主守底防抠底';
    }
  } else {
    if (idleScore >= 120) {
      mode = 'idle_locked_seek_koudi';
      situationText = memory.bottomBigJokers > 0
        ? `已够 120 分坐庄！底有 ${memory.bottomBigJokers} 大王，留大主冲抠底`
        : '已够 120 分坐庄，留大主冲末墩抠底升级';
    } else if (canReachBanker) {
      mode = 'idle_chase_120';
      situationText = `距 120 分坐庄差 ${needForBanker} 分（场外余 ${memory.remainingOutsideScore + memory.tableScore} 分）`;
    } else {
      mode = 'idle_desperate_koudi';
      situationText = '分已不够坐庄，全力留主抢末墩抠底阻庄升级';
    }
  }

  return {
    amBankerTeam,
    idleScore,
    needForBanker,
    maxPossibleIdleScore,
    canReachBanker,
    hasEnoughScore,
    tricksLeft,
    mode,
    situationText
  };
}

/**
 * V5-B 核心：保底与保分动态权衡量化建模（零透视，仅用己方手牌 + memory 公开信息）
 * @returns {{idleReach120Prob, keepBottomProb, bottomValueFactor, dynamicScoreStakes, bottomProtectWeight, scoreLineDecided, bottomHopeless, bottomContestible}}
 */
function computeBottomVsScoreTradeoff(player, gs, memory, situation, W) {
  const idleScore = situation.idleScore;
  const amBankerTeam = situation.amBankerTeam;
  const canReachBanker = situation.canReachBanker;
  const needForBanker = situation.needForBanker;
  const tricksLeft = situation.tricksLeft;

  // 1. 闲家达标 120 分概率 idleReach120Prob
  let idleReach120Prob;
  if (idleScore >= 120) {
    idleReach120Prob = 1.0;
  } else if (!canReachBanker) {
    idleReach120Prob = 0.0;
  } else {
    const availScore = Math.max(1, memory.remainingOutsideScore + memory.tableScore);
    const needRatio = needForBanker / availScore;
    idleReach120Prob = clamp(0, 1, 1 - (needRatio - 0.14) / 0.52);
    // 残局轮次温和修正
    if (tricksLeft <= 6 && needForBanker > tricksLeft * 10) {
      idleReach120Prob *= clamp(0.3, 1.0, tricksLeft / 6);
    }
  }

  // 2. 我方保底/抠底概率 keepBottomProb（零透视）
  const hand = player.hand || [];
  const trumpSuit = gs.trumpSuit;
  const currentLevel = gs.currentLevel;
  const myMainCards = hand.filter(c => isMainCard(c, trumpSuit, currentLevel));
  const myMainCount = myMainCards.length;
  const unknownMain = memory.unknownByBucket.__main__ || [];
  const unknownMainCount = unknownMain.length;

  // 计算绝顶主牌数（在 unknownMain 中无更大牌的己方主牌）
  let myBossTrumps = 0;
  for (const c of myMainCards) {
    const myPow = getCardPower(c, trumpSuit, currentLevel);
    let isBoss = true;
    for (const u of unknownMain) {
      if (getCardPower(u, trumpSuit, currentLevel) > myPow) {
        isBoss = false;
        break;
      }
    }
    if (isBoss) myBossTrumps++;
  }

  const myTopTrumps = myMainCards.filter(c => getCardPower(c, trumpSuit, currentLevel) >= 7000).length;
  // 主牌对子/三张组数
  const mainGroups = groupIdenticalCards(myMainCards);
  const myTrumpPairs = mainGroups.filter(g => g.length >= 2).length;

  // 已知断主的对手人数
  const knownVoids = memory.knownVoids || {};
  let oppsWithTrump = 0;
  for (const pos of SEAT_TURN_ORDER) {
    if (pos === player.position || pos === getPartnerPos(player.position)) continue;
    if (!knownVoids[pos] || !knownVoids[pos].has('__main__')) oppsWithTrump++;
  }
  const oppsVoidMain = 2 - oppsWithTrump;

  const myMainRatio = myMainCount / Math.max(1, myMainCount + unknownMainCount / 3);

  let keepBottomProb;
  if (myMainCount === 0) {
    keepBottomProb = 0.08 + oppsVoidMain * 0.06;
  } else {
    keepBottomProb = clamp(0.05, 0.95,
      0.32
      + Math.min(3, myBossTrumps) * 0.20
      + Math.min(3, Math.max(0, myTopTrumps - myBossTrumps)) * 0.07
      + Math.min(2, myTrumpPairs) * 0.08
      + oppsVoidMain * 0.13
      + clamp(-0.16, 0.16, (myMainRatio - 1) * 0.22)
    );
  }

  // 修正 keepBottomProb 末期失真：场外已无主牌且己方有主时，保底概率极高
  if (unknownMainCount === 0 && myMainCount >= 1) {
    keepBottomProb = Math.max(keepBottomProb, 0.90);
  }

  // 3. 底牌价值因子 bottomValueFactor
  const knownBJ = memory.bottomBigJokers || 0;
  let bottomDelta, bottomValueFactor;
  if (knownBJ >= 3) {
    bottomDelta = 96;
    bottomValueFactor = W.bottomValueFactor3 || 2.60;
  } else if (knownBJ === 2) {
    bottomDelta = 70;
    bottomValueFactor = W.bottomValueFactor2 || 2.20;
  } else if (knownBJ === 1) {
    bottomDelta = 34;
    bottomValueFactor = W.bottomValueFactor1 || 1.65;
  } else {
    bottomDelta = 10;
    bottomValueFactor = W.bottomValueFactor0 || 1.0;
  }

  // 4. 四象限「胜/平/止损」权衡（替代原三情形）
  
  // 新增关键状态信号
  const blowoutPossible = amBankerTeam
    ? (idleScore === 0 && tricksLeft <= 12)  // 庄家视角：闲家零分且剩余墩数不多
    : ((idleScore + memory.remainingOutsideScore + memory.tableScore) >= 300);  // 闲家视角：理论总分可达300
  
  const scoreDefenseDoomed = idleReach120Prob >= (W.idleReach120ProbDoomed || 0.84);
  const scoreLocked = amBankerTeam
    ? (idleReach120Prob <= (W.idleReach120ProbLocked || 0.12))
    : (idleScore >= 120);
  const scoreChaseHopeless = idleReach120Prob <= (W.idleReach120ProbHopeless || 0.16);
  const scoreLineDecided = amBankerTeam
    ? (scoreDefenseDoomed || scoreLocked)
    : (scoreChaseHopeless || scoreLocked);

  const bottomHopelessThreshold = W.bottomHopelessThreshold || 0.22;
  const bottomHopeless = keepBottomProb <= bottomHopelessThreshold;

  let dynamicScoreStakes, bottomProtectWeight;
  let quadrantLabel = 'q1'; // 只读诊断字段，不参与任何决策计算

  // 特殊例外：庄家120已失守+底牌也基本保不住，不再死护底牌
  const specialGiveUp = amBankerTeam && idleScore >= 120 && bottomHopeless;

  if (blowoutPossible) {
    // 象限 4：零封/300 打通冲刺局
    quadrantLabel = 'blowout';
    dynamicScoreStakes = 1.55;
    bottomProtectWeight = clamp(1.35, 2.20, bottomValueFactor * (1 + keepBottomProb * 0.5));
  } else if (specialGiveUp) {
    // 特殊例外：庄家120已失守+保底无望，及时止损
    quadrantLabel = 'specialGiveUp';
    dynamicScoreStakes = 0.45;
    bottomProtectWeight = 0.45;
  } else if (scoreLineDecided && !blowoutPossible) {
    // 象限 2：120 分已定局 · 冲抠底/死守底
    quadrantLabel = 'q2';
    dynamicScoreStakes = clamp(0.40, 0.65, 0.45 + 0.20 * keepBottomProb);
    bottomProtectWeight = clamp(1.00, 2.00, (1.10 + 0.55 * keepBottomProb) * bottomValueFactor);
  } else if (!scoreLineDecided && bottomHopeless) {
    // 象限 3：保底无望但 120 分未定 · 保交叉止损局
    quadrantLabel = 'q3';
    const scoreTension = 1 - Math.abs(idleReach120Prob - 0.5);
    dynamicScoreStakes = clamp(1.40, 1.70, 1.40 + 0.30 * scoreTension);
    bottomProtectWeight = 0.35;  // 释放主牌保 120 分
  } else {
    // 象限 1：双未定 · 焦灼局（按期望收益动态平衡）
    quadrantLabel = 'q1';
    const scoreTension = 4 * idleReach120Prob * (1 - idleReach120Prob);
    const bottomTension = 4 * keepBottomProb * (1 - keepBottomProb);
    const scoreValue = 28;  // 边际分数价值
    const bottomValue = bottomDelta;  // 边际保底价值
    dynamicScoreStakes = clamp(0.65, 1.65, 0.70 + 0.90 * scoreTension * (scoreValue / Math.max(20, bottomValue * 0.45 + 18)));
    bottomProtectWeight = clamp(0.35, 1.85, (0.55 + 0.75 * keepBottomProb + 0.35 * bottomTension) * bottomValueFactor);
  }

  // Clamp bottomProtectWeight to [min, max] before return
  bottomProtectWeight = clamp(W.bottomProtectWeightMin || 0.35, W.bottomProtectWeightMax || 2.20, bottomProtectWeight);

  return {
    idleReach120Prob,
    keepBottomProb,
    bottomValueFactor,
    bottomDelta,
    dynamicScoreStakes,
    bottomProtectWeight,
    scoreLineDecided,
    bottomHopeless,
    scoreDefenseDoomed,
    scoreLocked,
    scoreChaseHopeless,
    blowoutPossible,
    quadrantLabel  // 只读诊断字段，不参与任何决策
  };
}

/**
 * 镜像 settlement.js 的终局积分价值函数（正值代表我方有利）
 */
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

function enumerateVoidConstrainedWorlds(unknownCards, player, memory, trumpSuit, currentLevel, maxWorlds = 90) {
  const otherSeats = SEAT_TURN_ORDER.filter(p => p !== player.position);
  const targets = otherSeats.map(pos => memory.seatHandCounts[pos] || 0);
  const totalNeed = targets.reduce((a, b) => a + b, 0);
  if (memory.hiddenBottomCount > 0 || totalNeed !== unknownCards.length) return null;

  // 若无断门约束，快速估算组合数，避免大空间盲目递归
  let est = 1;
  let rem = unknownCards.length;
  for (let i = 0; i < targets.length; i++) {
    const k = targets[i];
    let comb = 1;
    for (let j = 1; j <= k; j++) {
      comb = (comb * (rem - j + 1)) / j;
    }
    est *= comb;
    if (est > maxWorlds + 0.5) return null;
    rem -= k;
  }

  const results = [];
  const assign = otherSeats.map(() => []);
  const buckets = unknownCards.map(c => getBucket(c, trumpSuit, currentLevel));

  const dfs = (idx) => {
    if (results.length > maxWorlds) return;
    if (idx === unknownCards.length) {
      const hands = { top: [], left: [], bottom: [], right: [] };
      hands[player.position] = [...(player.hand || [])];
      for (let s = 0; s < otherSeats.length; s++) {
        hands[otherSeats[s]] = [...assign[s]];
      }
      results.push({ hands, simBottom: [] });
      return;
    }
    const card = unknownCards[idx];
    const b = buckets[idx];
    for (let s = 0; s < otherSeats.length; s++) {
      if (assign[s].length >= targets[s]) continue;
      const pos = otherSeats[s];
      if (memory.knownVoids[pos] && memory.knownVoids[pos].has(b)) continue;
      assign[s].push(card);
      dfs(idx + 1);
      assign[s].pop();
      if (results.length > maxWorlds) return;
    }
  };

  dfs(0);
  if (results.length === 0 || results.length > maxWorlds) return null;
  return results;
}

/**
 * v5-e5 Alpha-Beta 残局求解辅助：生成合法走法 / 排序（分牌、大主牌、跟牌赢墩优先）
 */
function cardCombinations(pool, k) {
  const out = [];
  if (k <= 0) return [[]];
  if (k > pool.length) return out;
  const cur = [];
  const pick = (start) => {
    if (cur.length === k) {
      out.push([...cur]);
      return;
    }
    for (let i = start; i <= pool.length - (k - cur.length); i++) {
      cur.push(pool[i]);
      pick(i + 1);
      cur.pop();
    }
  };
  pick(0);
  return out;
}

function generateMinimaxMoves(hand, roundPlays, trumpSuit, currentLevel) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  if (!roundPlays || roundPlays.length === 0) {
    const groups = groupIdenticalCards(hand);
    const moves = [];
    for (const grp of groups) {
      moves.push([grp[0]]);
      if (grp.length >= 2) moves.push(grp.slice(0, 2));
      if (grp.length >= 3) moves.push(grp.slice(0, 3));
    }
    return moves;
  }
  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  if (needCount >= hand.length) return [[...hand]];
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const matchCards = hand.filter(c => leadIsMain
    ? isMainCard(c, trumpSuit, currentLevel)
    : (!isMainCard(c, trumpSuit, currentLevel) && c.suit === leadCard.suit));
  if (matchCards.length >= needCount) {
    return cardCombinations(matchCards, needCount);
  }
  const matchSet = new Set(matchCards);
  const others = hand.filter(c => !matchSet.has(c));
  const fills = cardCombinations(others, needCount - matchCards.length);
  const moves = [];
  for (const fill of fills) moves.push([...matchCards, ...fill]);
  return moves;
}

function orderMinimaxMoves(moves, roundPlays, trumpSuit, currentLevel) {
  if (!Array.isArray(moves) || moves.length <= 1) return moves || [];
  const hasLead = Array.isArray(roundPlays) && roundPlays.length > 0;
  const leadCard = hasLead ? roundPlays[0].cards[0] : null;
  const winnerInfo = hasLead ? findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel) : null;
  const ranked = moves.map((cards) => {
    let score = 0;
    for (const c of cards) {
      score += getCardScore(c.value) * 3; // 分牌优先展开
      if (isMainCard(c, trumpSuit, currentLevel)) score += 6; // 大主牌优先展开
      if (getCardPower(c, trumpSuit, currentLevel) >= 8000) score += 4;
    }
    if (winnerInfo && leadCard && canBeatWinner(cards, leadCard, winnerInfo, trumpSuit, currentLevel)) {
      score += 80; // 跟牌赢墩优先展开
    }
    return { cards, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  return ranked.map(x => x.cards);
}

/**
 * v5-e5：Alpha-Beta 剪枝的残局双明手极小极大搜索（我方两席取极大，对手两席取极小）
 * 硬超时回退（Date.now()-startMs >= min(8, maxThinkMs*0.45)）或节点预算耗尽时丢弃未完成世界；
 * 若没有任何完整世界则返回 null，由调用方回退到常规 PIMC 路径。
 */
function solveEndgameAlphaBeta(params) {
  const { candidates, player, gs, situation, remainingActors, worlds, exact, startMs, hardTimeoutMs, nodeBudget } = params;
  const { trumpSuit, currentLevel } = gs;
  const playerPos = player.position;
  const partnerPos = getPartnerPos(playerPos);
  const bankerPos = gs.bankerPosition || null;
  const amBankerTeam = !!situation.amBankerTeam;
  const isMyTeam = (pos) => pos === playerPos || pos === partnerPos;
  const deadline = startMs + hardTimeoutMs;
  const scores = new Map();
  for (const item of candidates) {
    scores.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }
  let worldsUsed = 0;

  function nextSeat(pos) {
    const idx = SEAT_TURN_ORDER.indexOf(pos);
    return SEAT_TURN_ORDER[(idx + 1) % 4];
  }

  function resolveTrick(ctx, hands, trick, idleScore, myGain, isRootTrick, alpha, beta) {
    if (ctx.aborted) return null;
    ctx.nodes++;
    if (ctx.nodes > ctx.nodeBudget || ((ctx.nodes & 63) === 0 && Date.now() >= ctx.deadline)) {
      ctx.aborted = true;
      return null;
    }
    const winnerInfo = findCurrentRoundWinner(trick, trumpSuit, currentLevel);
    const winPos = winnerInfo.play.position;
    let trickScore = 0;
    for (const rp of trick) {
      for (const c of rp.cards) trickScore += getCardScore(c.value);
    }
    const myWon = isMyTeam(winPos);
    const newGain = myGain + (myWon ? trickScore : -trickScore);
    const winIsBanker = bankerPos ? (winPos === bankerPos || isPartnerPos(bankerPos, winPos)) : !myWon;
    const newIdle = idleScore + (winIsBanker ? 0 : trickScore);
    const fw = isRootTrick ? myWon : null;
    if ((hands[playerPos] || []).length === 0) {
      const lastIsBanker = bankerPos ? (winPos === bankerPos || isPartnerPos(bankerPos, winPos)) : false;
      const kouDi = !lastIsBanker;
      const bottomSwing = ctx.bottomScore * (ctx.lastTrickMult || 1);
      const finalIdle = kouDi ? newIdle + bottomSwing : newIdle;
      // 最后一手（remainingCards===0）显式计入底牌分×抠底倍率，按阵营视角统一符号
      const idleBottomLinear = (kouDi ? bottomSwing : -bottomSwing) * 0.25;
      const bottomLinear = amBankerTeam ? -idleBottomLinear : idleBottomLinear;
      const value = evaluateTerminalPayoff(finalIdle, kouDi, ctx.bottomBigJokers, amBankerTeam) + newGain * 0.15 + bottomLinear;
      return { v: value, fw };
    }
    const child = alphaBeta(ctx, hands, [], winPos, newIdle, newGain, false, alpha, beta);
    if (!child) return null;
    return fw === null ? child : { v: child.v, fw };
  }

  function alphaBeta(ctx, hands, trick, turnPos, idleScore, myGain, isRootTrick, alpha, beta) {
    if (ctx.aborted) return null;
    ctx.nodes++;
    if (ctx.nodes > ctx.nodeBudget || ((ctx.nodes & 63) === 0 && Date.now() >= ctx.deadline)) {
      ctx.aborted = true;
      return null;
    }
    const handArr = hands[turnPos] || [];
    if (handArr.length === 0) return null;
    const rawMoves = generateMinimaxMoves(handArr, trick, trumpSuit, currentLevel);
    const moves = orderMinimaxMoves(rawMoves, trick, trumpSuit, currentLevel);
    if (moves.length === 0) return null;
    const isMax = isMyTeam(turnPos);
    let best = isMax ? -Infinity : Infinity;
    let bestFw = null;
    for (const cards of moves) {
      for (const c of cards) {
        const i = handArr.indexOf(c);
        if (i >= 0) handArr.splice(i, 1);
      }
      trick.push({ position: turnPos, cards });
      let child;
      if (trick.length === 4) {
        child = resolveTrick(ctx, hands, trick, idleScore, myGain, isRootTrick, alpha, beta);
      } else {
        child = alphaBeta(ctx, hands, trick, nextSeat(turnPos), idleScore, myGain, isRootTrick, alpha, beta);
      }
      trick.pop();
      for (const c of cards) handArr.push(c);
      if (!child) return null;
      if (isMax) {
        if (child.v > best) { best = child.v; bestFw = child.fw; }
        if (best > alpha) alpha = best;
        if (alpha >= beta) break;
      } else {
        if (child.v < best) { best = child.v; bestFw = child.fw; }
        if (best < beta) beta = best;
        if (alpha >= beta) break;
      }
    }
    return { v: best, fw: bestFw };
  }

  const ctx = { bottomScore: 0, bottomBigJokers: 0, lastTrickMult: LAST_TRICK_BOTTOM_MULT, deadline, nodeBudget, nodes: 0, aborted: false };
  for (let w = 0; w < worlds.length; w++) {
    if (ctx.nodes >= nodeBudget) break;
    if (Date.now() >= deadline) {
      ctx.aborted = true;
      break;
    }
    const world = worlds[w];
    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    ctx.bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    ctx.bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;
    const worldResults = new Map();
    let worldOk = true;
    for (const item of candidates) {
      if (ctx.aborted || ctx.nodes >= nodeBudget || Date.now() >= deadline) {
        ctx.aborted = true;
        worldOk = false;
        break;
      }
      const hands = {
        top: [...(world.hands.top || [])],
        left: [...(world.hands.left || [])],
        bottom: [...(world.hands.bottom || [])],
        right: [...(world.hands.right || [])]
      };
      const chosenCards = item.cand.cards;
      hands[playerPos] = removeCardsFromHand(hands[playerPos], chosenCards);
      const trick = (gs.roundPlays || []).map(rp => ({ position: rp.position, cards: rp.cards }));
      trick.push({ position: playerPos, cards: chosenCards });
      let res;
      if (trick.length === 4) {
        res = resolveTrick(ctx, hands, trick, situation.idleScore, 0, true, -Infinity, Infinity);
      } else {
        res = alphaBeta(ctx, hands, trick, remainingActors[0], situation.idleScore, 0, true, -Infinity, Infinity);
      }
      if (!res || ctx.aborted) {
        worldOk = false;
        break;
      }
      worldResults.set(item, res);
    }
    if (!worldOk) break;
    worldsUsed++;
    for (const item of candidates) {
      const res = worldResults.get(item);
      const st = scores.get(item);
      st.totalValue += res.v;
      if (res.fw) st.trick1Wins++;
      st.count++;
    }
  }

  if (worldsUsed === 0) return null;
  let best = candidates[0];
  let bestAvg = -Infinity;
  for (const item of candidates) {
    const st = scores.get(item);
    const avg = st && st.count > 0 ? st.totalValue / st.count : -Infinity;
    if (avg > bestAvg + 1e-6 || (Math.abs(avg - bestAvg) <= 1e-6 && item.utility > best.utility)) {
      bestAvg = avg;
      best = item;
    }
  }
  return {
    best,
    bestAvg,
    worldsUsed,
    exact,
    elapsedMs: Date.now() - startMs,
    scores
  };
}

/**
 * P1：残局确定性求解器（默认 hand <= 3 / useC 时 hand <= 4；v5-e5 经 endgameMaxHand/endgameUnknownCap 扩至 hand <= 5 / unknown <= 15）
 * 常规路径：空间 <= 90 且底牌公开时完全穷举；否则在 5ms 硬预算内进行高密度约束世界求解。
 * v5-e5 路径：对每个世界用 Alpha-Beta 剪枝极小极大精确求解，硬超时 min(8, maxThinkMs*0.45)。
 */
function solveEndgame(candidates, player, gs, memory, situation, remainingActors, options = {}) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0) return null;
  if (!candidates || candidates.length === 0) return null;

  const flags = getAlgoFlags(resolveAlgoVersion(options));
  const { useV1, useP0, useC } = flags;
  const useAlphaBeta = Number(flags.endgameMaxHand) > 0 || Number(flags.endgameUnknownCap) > 0;
  const maxHand = Number(flags.endgameMaxHand) > 0 ? Number(flags.endgameMaxHand) : (useC ? 4 : 3);
  if (hand.length > maxHand) return null;
  const unknownCap = Number(flags.endgameUnknownCap) > 0
    ? Number(flags.endgameUnknownCap)
    : ((useC && hand.length === 4) ? 12 : hand.length * 3 + 6);
  if (memory.unknownCards.length > unknownCap) return null;
  const { trumpSuit, currentLevel } = gs;
  const thinkMs = Number.isFinite(Number(options.maxThinkMs)) ? Number(options.maxThinkMs) : MAX_THINK_MS;
  const maxBudgetMs = useAlphaBeta
    ? Math.max(0.5, Math.min(8, thinkMs * 0.45))
    : (Number.isFinite(Number(options.maxThinkMs)) ? Math.min(5, Math.max(1, Number(options.maxThinkMs))) : 5);
  const startMs = Date.now();

  let worlds = enumerateVoidConstrainedWorlds(memory.unknownCards, player, memory, trumpSuit, currentLevel, 90);
  const exact = Array.isArray(worlds);
  if (!worlds) {
    const rng = createSeededRng(hashPublicState(player, gs, memory));
    const sampleCap = maxBudgetMs >= 4 ? 48 : 24;
    worlds = [];
    for (let w = 0; w < sampleCap; w++) {
      worlds.push(sampleWorldHands(memory.unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng));
    }
  }

  if (useAlphaBeta) {
    // 固定节点预算（≤1200）+ 硬超时双保险：节点预算先于墙钟触发，保证锁步复现且单次求解不超预算
    const nodeBudget = Math.max(200, Math.min(1200, Math.floor(maxBudgetMs * 150)));
    return solveEndgameAlphaBeta({
      candidates, player, gs, memory, situation, remainingActors, worlds, exact, startMs,
      hardTimeoutMs: maxBudgetMs,
      nodeBudget
    });
  }

  const scores = new Map();
  for (const item of candidates) {
    scores.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }

  let worldsUsed = 0;
  for (let w = 0; w < worlds.length; w++) {
    if (w > 0 && (Date.now() - startMs) >= maxBudgetMs) break;
    const world = worlds[w];
    worldsUsed++;

    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    const bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    const bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;

    for (const item of candidates) {
      const simHands = {
        top: [...world.hands.top],
        left: [...world.hands.left],
        bottom: [...world.hands.bottom],
        right: [...world.hands.right]
      };
      let simIdleScore = situation.idleScore;
      let myTeamScoreGain = 0;
      let firstTrickWon = false;
      let lastWinnerPos = player.position;

      const rolloutCtx = {
        knownVoids: memory.knownVoids,
        bankerPosition: gs.bankerPosition || null,
        amBankerTeam: situation.amBankerTeam,
        simIdleScore,
        needForBanker: Math.max(0, 120 - simIdleScore),
        tricksLeft: (simHands[player.position] || []).length,
        bottomBigJokers,
        enhanced: useP0
      };

      const simRound1 = [...(gs.roundPlays || [])];
      const chosenCards = item.cand.cards;
      simHands[player.position] = removeCardsFromHand(simHands[player.position], chosenCards);
      simRound1.push({ position: player.position, cards: chosenCards });
      for (const pos of remainingActors) {
        const play = fastFollowPlay(simHands[pos], simRound1, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
        simHands[pos] = removeCardsFromHand(simHands[pos], play);
        simRound1.push({ position: pos, cards: play });
      }

      const w1 = findCurrentRoundWinner(simRound1, trumpSuit, currentLevel);
      const r1Score = simRound1.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
      lastWinnerPos = w1.play.position;
      const w1IsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
      if (w1IsMyTeam) {
        firstTrickWon = true;
        myTeamScoreGain += r1Score;
      } else {
        myTeamScoreGain -= r1Score;
      }
      const w1IsBankerTeam = gs.bankerPosition
        ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
        : !w1IsMyTeam;
      if (!w1IsBankerTeam) simIdleScore += r1Score;

      let curLeader = lastWinnerPos;
      while ((simHands[player.position] || []).length > 0) {
        rolloutCtx.simIdleScore = simIdleScore;
        rolloutCtx.needForBanker = Math.max(0, 120 - simIdleScore);
        rolloutCtx.tricksLeft = (simHands[player.position] || []).length;
        const leadPlay = fastLeadPlay(simHands[curLeader], trumpSuit, currentLevel, curLeader, rolloutCtx);
        if (leadPlay.length === 0) break;
        simHands[curLeader] = removeCardsFromHand(simHands[curLeader], leadPlay);
        const trick = [{ position: curLeader, cards: leadPlay }];
        const leadIdx = SEAT_TURN_ORDER.indexOf(curLeader);
        for (let off = 1; off <= 3; off++) {
          const pos = SEAT_TURN_ORDER[(leadIdx + off) % 4];
          const fPlay = fastFollowPlay(simHands[pos], trick, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
          simHands[pos] = removeCardsFromHand(simHands[pos], fPlay);
          trick.push({ position: pos, cards: fPlay });
        }
        const wt = findCurrentRoundWinner(trick, trumpSuit, currentLevel);
        const tScore = trick.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
        lastWinnerPos = wt.play.position;
        const wtIsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
        if (wtIsMyTeam) myTeamScoreGain += tScore;
        else myTeamScoreGain -= tScore;
        const wtIsBankerTeam = gs.bankerPosition
          ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
          : !wtIsMyTeam;
        if (!wtIsBankerTeam) simIdleScore += tScore;
        curLeader = lastWinnerPos;
      }

      const lastIsBanker = gs.bankerPosition
        ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
        : false;
      const kouDi = !lastIsBanker;
      const finalIdle = kouDi ? simIdleScore + bottomScore : simIdleScore;
      const payoff = evaluateTerminalPayoff(finalIdle, kouDi, bottomBigJokers, situation.amBankerTeam) + myTeamScoreGain * 0.15;

      const stat = scores.get(item);
      stat.totalValue += payoff;
      if (firstTrickWon) stat.trick1Wins++;
      stat.scoreSum += myTeamScoreGain;
      stat.count++;
    }
  }

  let best = candidates[0];
  let bestAvg = -Infinity;
  for (const item of candidates) {
    const st = scores.get(item);
    const avg = st && st.count > 0 ? st.totalValue / st.count : -Infinity;
    if (avg > bestAvg + 1e-6 || (Math.abs(avg - bestAvg) <= 1e-6 && item.utility > best.utility)) {
      bestAvg = avg;
      best = item;
    }
  }

  return {
    best,
    bestAvg,
    worldsUsed,
    exact,
    elapsedMs: Date.now() - startMs,
    scores
  };
}

/**
 * 第四层：生成合法且具战术代表性的候选出牌列表
 */
function generateCandidates(player, gs, memory, algoVersion = 'v5') {
  const { useV1, useV2, useP2 } = getAlgoFlags(algoVersion);
  const { trumpSuit, currentLevel } = gs;
  const hand = player.hand || [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const suitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  let trumpCountInHand = 0;
  for (const c of hand) {
    if (isMainCard(c, trumpSuit, currentLevel)) {
      trumpCountInHand++;
    } else if (suitCounts[c.suit] !== undefined) {
      suitCounts[c.suit]++;
    }
  }
  const isMasterK = (c) => {
    if (!useV2 || c.value !== 'K' || isMainCard(c, trumpSuit, currentLevel)) return false;
    const remainSuit = (memory && memory.unknownByBucket && memory.unknownByBucket[c.suit]) || [];
    return !remainSuit.some(u => u.value === 'A');
  };

  if (roundPlays.length === 0) {
    const candidates = [];
    const seenKeys = new Map();
    const groups = groupIdenticalCards(hand);
    for (const grp of groups) {
      for (let len = 1; len <= Math.min(3, grp.length); len++) {
        const cards = grp.slice(0, len);
        const key = cards.map(c => c.id).sort().join(',');
        if (!seenKeys.has(key)) {
          const item = { cards, kind: len > 1 ? 'lead_multi' : 'lead_single' };
          seenKeys.set(key, item);
          candidates.push(item);
        }
      }
    }
    if (useP2 && trumpCountInHand >= 8) {
      // P2（消融正收益）：首出「建门」候选（副牌门 >= 5 张且含 A/K，主牌 >= 8 张）
      for (const s of SUITS) {
        if (s === trumpSuit || suitCounts[s] < 5) continue;
        const suitCards = hand.filter(c => !isMainCard(c, trumpSuit, currentLevel) && c.suit === s);
        if (suitCards.some(c => c.value === 'A' || c.value === 'K')) {
          const minCard = [...suitCards].sort((a, b) =>
            getCardScore(a.value) - getCardScore(b.value) ||
            getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel)
          )[0];
          if (minCard) {
            const existing = seenKeys.get(minCard.id);
            if (existing) {
              if (existing.kind === 'lead_single') existing.kind = 'establish';
              existing.establishLen = suitCounts[s];
            } else {
              candidates.push({ cards: [minCard], kind: 'establish', establishLen: suitCounts[s] });
            }
          }
        }
      }
    }
    return candidates;
  }

  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadBucket = leadIsMain ? '__main__' : leadCard.suit;

  const matchCards = hand.filter(c => getBucket(c, trumpSuit, currentLevel) === leadBucket);
  const winnerInfo = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const partnerWinning = isPartnerPlay(winnerInfo.play, player);

  const candidates = [];
  const seenKeys = new Set();
  const pushCand = (cards, kind) => {
    if (!cards || cards.length !== needCount) return;
    const key = cards.map(c => c.id).sort().join(',');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ cards, kind });
  };

  if (matchCards.length >= needCount) {
    // 1. 合法压牌候选（最小、中段、最大防反压）
    const beating = listSameTypeCandidates(matchCards, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (beating.length > 0) {
      pushCand(beating[0], 'beat_min');
      if (useV1) {
        const cleanBeating = beating.filter(play => play.every(c => getCardScore(c.value) === 0));
        if (cleanBeating.length > 0 && cleanBeating[0] !== beating[0]) {
          pushCand(cleanBeating[0], 'beat_clean_min');
        }
      }
      if (beating.length > 2) pushCand(beating[Math.floor(beating.length / 2)], 'beat_mid');
      if (beating.length > 1) pushCand(beating[beating.length - 1], 'beat_top');
    }

    // 2. 顺分组合（队友领先或想送分验证；V2 优先保留绝顶 K 先顺 10）
    const feedSorted = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(b.value) - getCardScore(a.value);
      if (sDiff !== 0) return sDiff;
      if (useV2) {
        const mkDiff = (isMasterK(a) ? 1 : 0) - (isMasterK(b) ? 1 : 0);
        if (mkDiff !== 0) return mkDiff;
      }
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(feedSorted.slice(0, needCount), 'feed_score');

    // 3. 稳健垫小非分牌（V1 优先保大牌、清短门、再不拆小对）
    const grpSizes = new Map();
    for (const grp of groupIdenticalCards(matchCards)) {
      for (const c of grp) grpSizes.set(c.id, grp.length);
    }
    const dumpClean = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      if (useV1) {
        const hDiff = (isCardHighProtect(a, trumpSuit, currentLevel) ? 1 : 0) - (isCardHighProtect(b, trumpSuit, currentLevel) ? 1 : 0);
        if (hDiff !== 0) return hDiff;
        const lenA = isMainCard(a, trumpSuit, currentLevel) ? 99 : (suitCounts[a.suit] || 99);
        const lenB = isMainCard(b, trumpSuit, currentLevel) ? 99 : (suitCounts[b.suit] || 99);
        if (lenA !== lenB) return lenA - lenB;
      }
      const gDiff = (grpSizes.get(a.id) || 1) - (grpSizes.get(b.id) || 1);
      if (gDiff !== 0) return gDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(dumpClean.slice(0, needCount), 'dump_small');

    // 4. 按原牌力顺序垫小（保留兼容）
    const dumpPlain = [...matchCards].sort((a, b) => {
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    pushCand(dumpPlain.slice(0, needCount), 'dump_small');

    // 若非单张且队友未领先时也尝试出大牌保驾（仅防对手低分领先情况）
    if (partnerWinning && needCount === 1) {
      const nonScoreSmall = matchCards
        .filter(c => getCardScore(c.value) === 0)
        .sort((a, b) => getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
      if (nonScoreSmall.length > 0) pushCand([nonScoreSmall[0]], 'safe_nonscore');
    }
    return candidates;
  }

  // 同门不足：先出完 matchCards，其余从 otherCards 补充
  const matchIdSet = new Set(matchCards.map(c => c.id));
  const otherCards = hand.filter(c => !matchIdSet.has(c.id));
  const needMore = needCount - matchCards.length;

  // 完全缺门副牌：可出主牌成牌型毙牌
  if (matchCards.length === 0 && !leadIsMain) {
    const mainOthers = otherCards.filter(c => isMainCard(c, trumpSuit, currentLevel));
    const trumpBeating = listSameTypeCandidates(mainOthers, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (trumpBeating.length > 0) {
      pushCand(trumpBeating[0], 'ruff_min');
      if (trumpBeating.length > 1) pushCand(trumpBeating[trumpBeating.length - 1], 'ruff_top');
    }
  }

  // 垫分组合
  const padFeed = [...otherCards].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = getCardScore(b.value) - getCardScore(a.value);
    if (sDiff !== 0) return sDiff;
    if (useV2) {
      const mkDiff = (isMasterK(a) ? 1 : 0) - (isMasterK(b) ? 1 : 0);
      if (mkDiff !== 0) return mkDiff;
    }
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  pushCand([...matchCards, ...padFeed.slice(0, needMore)], 'pad_score');

  // 垫非主非分小牌（V1 优先保大牌、清短门造断门、再不拆小对）
  const grpSizes = new Map();
  for (const grp of groupIdenticalCards(otherCards)) {
    for (const c of grp) grpSizes.set(c.id, grp.length);
  }
  const padDump = [...otherCards].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = getCardScore(a.value) - getCardScore(b.value);
    if (sDiff !== 0) return sDiff;
    if (useV1) {
      const hDiff = (isCardHighProtect(a, trumpSuit, currentLevel) ? 1 : 0) - (isCardHighProtect(b, trumpSuit, currentLevel) ? 1 : 0);
      if (hDiff !== 0) return hDiff;
      const lenA = aMain ? 99 : (suitCounts[a.suit] || 99);
      const lenB = bMain ? 99 : (suitCounts[b.suit] || 99);
      if (lenA !== lenB) return lenA - lenB;
    }
    const gDiff = (grpSizes.get(a.id) || 1) - (grpSizes.get(b.id) || 1);
    if (gDiff !== 0) return gDiff;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  pushCand([...matchCards, ...padDump.slice(0, needMore)], 'pad_small');

  return candidates;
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
function evaluateCandidateAnalytically(cand, player, gs, memory, situation, remainingActors, algoVersion = 'v5', weights = null, tradeoff = null, stage90 = null) {
  const W = weights || DEFAULT_V5_WEIGHTS;
  const { useV1, useV2, useV3, useP1, useP2, useC, useBottomVsScore, useTrumpProtect, lateOnlyMaxHand } = getAlgoFlags(algoVersion);
  const lateActive = !lateOnlyMaxHand || (player.hand && player.hand.length <= lateOnlyMaxHand);
  const useStage89Tactics = !!(useC && useP2);
  const effUseBottomVsScore = useBottomVsScore && lateActive;
  const effUseTrumpProtect = useTrumpProtect && lateActive;
  const { trumpSuit, currentLevel } = gs;
  const hand = player.hand || [];
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const isLead = roundPlays.length === 0;
  const cards = cand.cards;
  const cardScore = cards.reduce((s, c) => s + getCardScore(c.value), 0);

  // 统计手牌花色与牌型结构（用于造断门、保护三张/大对子）
  const handGroups = groupIdenticalCards(hand);
  const cardGrpLen = Math.max(...cards.map(c => {
    const g = handGroups.find(grp => grp.some(x => x.id === c.id));
    return g ? g.length : 1;
  }));
  const isMain0 = isMainCard(cards[0], trumpSuit, currentLevel);
  const rank0 = VALUE_RANK[cards[0].value] || 0;
  const cPow0 = getCardPower(cards[0], trumpSuit, currentLevel);
  let splitPenalty = 0;
  if (cards.length === 1 && cardGrpLen >= 2) {
    if (isMain0) {
      if (cardGrpLen >= 3) {
        splitPenalty = cPow0 >= 7000 ? 26 : (cPow0 >= 5500 ? 18 : 12);
      } else {
        splitPenalty = cPow0 >= 7000 ? 14 : (cPow0 >= 5500 ? 9 : (cPow0 >= 5010 ? 7 : 4));
      }
    } else {
      if (cardGrpLen >= 3) {
        splitPenalty = rank0 >= VALUE_RANK.Q ? 22 : (rank0 >= VALUE_RANK.J ? 12 : 8);
      } else {
        splitPenalty = rank0 >= VALUE_RANK.Q ? 11 : (rank0 >= VALUE_RANK.J ? 5 : 2);
      }
    }
  }
  const legacySplitPenalty = splitPenalty;
  const s90Tactics = !!(stage90 && stage90.enableTactics);
  // 审计修复②：legacyLeadBonus 消融开关——仅 s90 战术开启时允许归零旧领出侧重叠项（V2 递刀 +8 / V3 清主 +12），
  // 保护 v1~v4 纯旧启发式路径不受开关影响；默认（未传或 true）保持现状，不改默认行为
  const legacyLeadActive = !s90Tactics
    ? true
    : (stage90 && stage90.legacyLeadBonus !== undefined ? !!stage90.legacyLeadBonus : true);
  let stage90SplitAdjust = 0;
  if (s90Tactics) {
    splitPenalty = 0;
    if (cards.length === 1 && cardGrpLen >= 2) {
      const isHighOrTrumpPair = isMain0
        ? (cPow0 >= 5500 || rank0 >= VALUE_RANK.Q)
        : (rank0 >= VALUE_RANK.Q);
      stage90SplitAdjust = isHighOrTrumpPair
        ? aiTactics.SPLIT_HIGH_OR_TRUMP_PAIR
        : aiTactics.SPLIT_SIDE_SMALL_PAIR;
      // SPLIT_* 常量粒度较粗（低主对与副A对同档时会打平），用旧 splitPenalty 的 1% 作同档微调，保留 Stage89 “优先拆小主对而非副A对”的排序
      stage90SplitAdjust -= legacySplitPenalty * 0.01;
    } else if (cards.length >= 2 && breaksTractorStructure(cards, hand, trumpSuit, currentLevel)) {
      stage90SplitAdjust = aiTactics.SPLIT_TRACTOR - legacySplitPenalty * 0.01;
    }
  }

  const trumpCountInHand = hand.filter(c => isMainCard(c, trumpSuit, currentLevel)).length;
  const suitCounts = { spade: 0, heart: 0, diamond: 0, club: 0 };
  for (const c of hand) {
    if (!isMainCard(c, trumpSuit, currentLevel) && suitCounts[c.suit] !== undefined) {
      suitCounts[c.suit]++;
    }
  }

  let effWinnerIsTeam;
  let effType;
  let effIsMain;
  let effPower;
  let effBucket;
  let leadBucket;
  let actionLabel;
  let reason;
  let strictBeat = false;
  let prevTeamWinning = false;
  let partnerStable = false;
  let prevWinnerShared = null;
  let leadIsMainCurrent = false;
  const playCtx = { trumpSuit, currentLevel, leadCards: roundPlays.length > 0 ? roundPlays[0].cards : null };

  if (isLead) {
    effWinnerIsTeam = true;
    effType = getPlayType(cards);
    effIsMain = isMainCard(cards[0], trumpSuit, currentLevel);
    effPower = getPlayPower(cards, trumpSuit, currentLevel);
    effBucket = effIsMain ? '__main__' : cards[0].suit;
    leadBucket = effBucket;
  } else {
    const leadCard = roundPlays[0].cards[0];
    leadIsMainCurrent = isMainCard(leadCard, trumpSuit, currentLevel);
    leadBucket = leadIsMainCurrent ? '__main__' : leadCard.suit;
    const prevWinner = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
    prevWinnerShared = prevWinner;
    prevTeamWinning = isPartnerPlay(prevWinner.play, player);
    strictBeat = strictlyBeats(cards, prevWinner.play.cards, playCtx);

    if (prevTeamWinning) {
      const oppsAfter = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
      const prevIsBig = (!prevWinner.isMain && prevWinner.power >= VALUE_RANK.A) ||
        (prevWinner.isMain && prevWinner.power >= 8000);
      partnerStable = oppsAfter.length === 0 || prevIsBig;
    }

    if (strictBeat) {
      effWinnerIsTeam = true;
      effType = getPlayType(cards);
      effIsMain = isMainCard(cards[0], trumpSuit, currentLevel);
      effPower = getPlayPower(cards, trumpSuit, currentLevel);
      effBucket = effIsMain ? '__main__' : cards[0].suit;
    } else {
      effWinnerIsTeam = prevTeamWinning;
      effType = prevWinner.type;
      effIsMain = prevWinner.isMain;
      effPower = prevWinner.power;
      effBucket = effIsMain ? '__main__' : leadCard.suit;
    }
  }

  const beatInfo = estimateBeatProbability(
    { effType, effIsMain, effPower, effBucket, leadBucket },
    remainingActors,
    player.position,
    memory,
    trumpSuit,
    currentLevel
  );

  // 若目前对手领先且我未压过，但我方被压视角看是 0 赢率（或由后位队友补救）
  const myTeamLeadsNow = effWinnerIsTeam;
  const teamWinProb = myTeamLeadsNow
    ? clamp(0, 1, 1 - beatInfo.oppBeatProb)
    : clamp(0, 1, beatInfo.partnerBeatProb * (1 - beatInfo.oppBeatProb * 0.5));

  const totalTrickScore = memory.tableScore + cardScore;
  const isEndgame = hand.length <= 6;
  let endgamePlan = null;
  // 残局 3~6 手多步规划仅接入 v5 及后续版本；历史版本保持既有基线口径以免破坏版本链对照
  if (useC && useP2 && hand.length >= 2 && hand.length <= 6) {
    if (!memory._endgamePlan) {
      memory._endgamePlan = computeEndgamePlan(player, gs, memory, situation);
    }
    endgamePlan = memory._endgamePlan;
  }

  // V5-B: 动态权衡保底与保分（复用第1247行已解构的 flags）
  let dynamicTradeoff = tradeoff;
  if (effUseBottomVsScore && !dynamicTradeoff) {
    dynamicTradeoff = computeBottomVsScoreTradeoff(player, gs, memory, situation, W);
  }
  // v5-b-late 后盘闸门：q1 且无大王底牌时跳过动态覆盖，直接走基线 v5 逻辑
  if (lateOnlyMaxHand > 0 && dynamicTradeoff && dynamicTradeoff.quadrantLabel === 'q1' && (memory.bottomBigJokers || 0) === 0) {
    dynamicTradeoff = null;
  }

  const needKouDiProtect = situation.mode === 'idle_locked_seek_koudi' ||
    situation.mode === 'idle_desperate_koudi' ||
    situation.mode === 'banker_protect_bottom' ||
    situation.mode === 'banker_locked';

  // 分值战略权重：V5-B 使用动态权衡，否则沿用硬阶跃
  let scoreStakes;
  if (effUseBottomVsScore && dynamicTradeoff) {
    scoreStakes = dynamicTradeoff.dynamicScoreStakes;
  } else {
    scoreStakes = situation.mode === 'idle_chase_120' || situation.mode === 'banker_defend_120'
      ? W.scoreStakesChase
      : (situation.mode === 'banker_blowout_hunt' ? 1.45 : (needKouDiProtect ? W.scoreStakesKouDi : 1.0));
  }

  // 主牌/大牌消耗成本（V5-B 动态调节）
  let bottomProtectWeight = needKouDiProtect ? 1.0 : 0;
  if (effUseBottomVsScore && dynamicTradeoff) {
    bottomProtectWeight = clamp(W.bottomProtectWeightMin || 0.35, W.bottomProtectWeightMax || 2.20, dynamicTradeoff.bottomProtectWeight);
  }
  const stage90Urgency = s90Tactics && stage90 && Number.isFinite(Number(stage90.urgency))
    ? Number(stage90.urgency)
    : 1;
  const stage90BottomFactor = clamp(0.5, 1.5, 2 - stage90Urgency);
  if (s90Tactics && stage90Urgency !== 1) {
    scoreStakes *= stage90Urgency;
    bottomProtectWeight *= stage90BottomFactor;
  }
  const baseSpendCost = cards.reduce((cost, c) => {
    const p = getCardPower(c, trumpSuit, currentLevel);
    let highCost, lowCost;
    if (p >= 10000) { highCost = 42; lowCost = 28; }
    else if (p >= 9000) { highCost = 32; lowCost = 22; }
    else if (p >= 8000) { highCost = 24; lowCost = 16; }
    else if (p >= 7000) { highCost = 17; lowCost = 12; }
    else if (p >= 5500) { highCost = 12; lowCost = 8; }
    else if (p >= 5000) { highCost = 7; lowCost = 4.5; }
    else if (c.value === 'A') return cost + 7.5;
    else if (c.value === 'K') return cost + 4.5;
    else if (c.value === 'Q') return cost + 2.5;
    else return cost + 0.4;

    // V5-B: 情形B动态调节，确保护主权重越高大王成本越高（t 强制 clamp 到 [0,1] 防外推）
    if (effUseBottomVsScore && dynamicTradeoff) {
      const t = clamp(0, 1, (bottomProtectWeight - (W.bottomProtectWeightMin || 0.35)) / ((W.bottomProtectWeightMax || 2.20) - (W.bottomProtectWeightMin || 0.35)));
      return cost + Math.round(lowCost + (highCost - lowCost) * t);
    }
    return cost + (needKouDiProtect ? highCost : lowCost);
  }, 0);
  const cardSpendCost = (cards.length >= 2 && effIsMain) ? baseSpendCost * 1.65 : baseSpendCost;

  let utility = 0;
  let expectedScoreGain = 0;
  let partnerNoScoreSignal = false;
  let lastOppHasScoreProb = 0;
  let partnerHasScoreProb = 0;

  if (isLead) {
    // 期望得分/控场：低被压率高价值牌领出
    const winProb = 1 - beatInfo.oppBeatProb;
    const expectedKeep = winProb * (cardScore * scoreStakes + 8) - (1 - winProb) * (cardScore * 1.6 * scoreStakes);
    expectedScoreGain = expectedKeep;
    utility += expectedKeep - splitPenalty;

    if (cards.length >= 2 && !effIsMain) {
      // 副牌大对子/大三张（或绝顶对子）才抢节奏；小/中非绝顶副牌对子严禁首出送双倍分
      const leadRank = VALUE_RANK[cards[0].value] || 0;
      if (leadRank >= VALUE_RANK.Q || beatInfo.isMasterCard) {
        utility += 16 + cards.length * 4 + (beatInfo.isMasterCard ? 12 : 0);
      } else {
        utility -= 12 + beatInfo.oppBeatProb * 18;
      }
    } else if (cards.length === 1 && !effIsMain) {
      if (beatInfo.isMasterCard) {
        utility += 18 + (cardScore > 0 ? 4 : 6);
      } else if (cards[0].value === 'A') {
        utility += 15 * (1 - beatInfo.oppBeatProb);
      } else if (cardScore === 0) {
        // 清理短门小副牌造断门
        const suitLen = suitCounts[cards[0].suit] || 0;
        if (trumpCountInHand >= 8 && suitLen <= 2) utility += W.endLeadSmallBonus;
        else utility += 3;
      } else {
        // 裸出副牌分牌（如 5/10/K）风险极大
        utility -= 10 + beatInfo.oppBeatProb * 18;
      }
    } else {
      // 主动领出主牌：V2 角色感知清主（对手全断主停止拉主；庄家强主稳健清主；闲家慎拉主）
      const oppsWithTrump = useV2 ? countOppsWithTrump(player, memory) : 2;
      if (useV2 && oppsWithTrump === 0) {
        utility -= 22 + cardSpendCost * 0.5;
      } else if (useV2 && situation.amBankerTeam) {
        if (trumpCountInHand >= 11 && beatInfo.isMasterCard && !needKouDiProtect) utility += 6;
        else utility -= cardSpendCost * 0.55;
      } else if (useV2 && !situation.amBankerTeam) {
        if (trumpCountInHand >= 12 && beatInfo.isMasterCard && !needKouDiProtect) utility += 8;
        else utility -= 14 + cardSpendCost * 0.65;
      } else {
        if (trumpCountInHand >= 10 && beatInfo.isMasterCard && !needKouDiProtect) utility += 11;
        else utility -= cardSpendCost * 0.65;
      }
      // V3：绝顶主牌对子/三张高效率清主（一轮抽干对手多张主牌）
      // 审计修复②：与 ai-tactics.evaluateLeadTactics 长主清主概念重叠，s90 开启且 legacyLeadBonus=false 时归零（消融）
      if (legacyLeadActive && useV3 && oppsWithTrump > 0 && cards.length >= 2 && beatInfo.isMasterCard && trumpCountInHand >= 8 && !needKouDiProtect) {
        utility += 12;
      }
      // V3：闲家中前盘（手牌 > 10 张）保留大小王控场与止损，避免单张大/小王当普通清主牌消耗
      if (useV3 && hand.length > 10 && cards.length === 1 && effPower >= 9000 && !situation.amBankerTeam) {
        utility -= 22;
      }
    }

    // V2 递刀喂对家毙：对家已断该副牌且仍有主牌时，领出 0 分副牌喂对家毙
    // 审计修复②：与 ai-tactics.evaluateLeadTactics 对家断门助攻概念重叠，s90 开启且 legacyLeadBonus=false 时归零（消融）
    if (legacyLeadActive && useV2 && !effIsMain && cardScore === 0) {
      const partnerPos = getPartnerPos(player.position);
      const partnerVoidSuit = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(effBucket));
      const partnerVoidMain = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has('__main__'));
      if (partnerVoidSuit && !partnerVoidMain) {
        utility += 8;
      }
    }

    // V3：记牌确认副牌已成绝顶且对手绝无可能毙牌（ruffProb === 0）时，趁早兑现得分/控场
    if (useV3 && isLead && !effIsMain && beatInfo.isMasterCard && beatInfo.ruffProb === 0) {
      utility += cardScore > 0 ? 8 : 4;
    }

    // V3 残局末墩绝顶主牌锁定：仅剩 2 张牌且含 1 张绝顶大主时，先出另一张把大主留到最后一墩保底/抠底
    if (useV3 && isSoleBossTrumpPlay(cards, hand, memory, trumpSuit, currentLevel, 2)) {
      utility -= 24;
    }

    // 残门（该花色场外剩余 <= 10 张）慎领 10 分副牌，防对手断门毙掉送分
    if (!effIsMain && cardScore >= 10) {
      const suitRemain = (memory.unknownByBucket[effBucket] || []).length;
      if (suitRemain <= 10 && beatInfo.ruffProb >= 0.25) {
        utility -= cardScore * (1.2 + beatInfo.ruffProb * 1.8);
      }
    }

    // 避开已知断门的对手花色（除非自己本手已经绝对压制或主牌清主）
    if (beatInfo.knownVoidHits.length > 0 && !effIsMain) {
      utility -= 14 + cardScore * 1.4;
    }
    // P2（消融正收益）：首出「建门」战略加分
    if (useP2 && !effIsMain && cand.kind === 'establish') {
      const eLen = cand.establishLen || suitCounts[cards[0].suit] || 0;
      if (eLen >= 6) utility += W.establishBonus6;
      else if (eLen >= 5) utility += W.establishBonus5;
    }
    utility -= cardSpendCost * 0.25;
    if (s90Tactics && stage90 && stage90.belief) {
      const s90TrumpRank = gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : currentLevel;
      const s90LeadRaw = aiTactics.evaluateLeadTactics(cards, hand, stage90.belief, {
        trumpSuit,
        trumpRank: s90TrumpRank,
        mySeat: stage90.mySeat,
        bankerSeat: stage90.bankerSeat
      });
      utility += s90LeadRaw * STAGE90_LEAD_TACTICS_WEIGHT;
      const throwGroups = groupIdenticalCards(cards);
      if (throwGroups.length >= 2) {
        utility += aiTactics.evaluateThrowRisk(throwGroups, stage90.belief, {
          trumpSuit,
          trumpRank: s90TrumpRank
        });
      }
    }

    if (beatInfo.isMasterCard) {
      actionLabel = '记牌绝顶抢攻';
      reason = cards.length > 1 ? '场外已无更大同牌型，大牌型稳抢先手' : '记牌确认场外无更大单牌，稳拿本轮控场';
    } else if (cards.length >= 2 && !effIsMain && (VALUE_RANK[cards[0].value] || 0) >= VALUE_RANK.Q) {
      actionLabel = '大牌型控节奏';
      reason = `副牌大${cards.length === 3 ? '三张' : '对子'}先手施压，对手压制概率约 ${Math.round(beatInfo.oppBeatProb * 100)}%`;
    } else {
      actionLabel = '稳健试探领出';
      reason = beatInfo.knownVoidHits.length > 0
        ? '避开对手已知断门，安全消耗小牌'
        : '保留大主与牌型，出安全小牌探路';
    }
  } else {
    // 跟牌场景
    const prevWinner = prevWinnerShared;
    const iBeat = strictBeat;
    const hasWinningPlay = generateMinimaxMoves(hand, roundPlays, trumpSuit, currentLevel)
      .some(play => strictlyBeats(play, prevWinner.play.cards, playCtx));
    let enemyBigRuffActive = false;
    let enemyBigRuffNet = 0;
    if (useStage89Tactics && !leadIsMainCurrent && !prevTeamWinning) {
      const leadEffective = getEffectiveSuit(roundPlays[0].cards[0], playCtx);
      const iAmVoidLead = !hand.some(c => getEffectiveSuit(c, playCtx) === leadEffective);
      const partnerPos = getPartnerPos(player.position);
      const partnerPlayed = roundPlays.some(rp => rp && rp.position === partnerPos);
      const partnerVoid = !!(partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(leadEffective));
      if (iAmVoidLead && !partnerPlayed && partnerVoid && leadEffective !== 'TRUMP') {
        const myTrumpCount = hand.filter(c => isMainCard(c, trumpSuit, currentLevel)).length;
        const handLen = hand.length;
        const trickPoints = memory.tableScore;
        const myTurnIdx = SEAT_TURN_ORDER.indexOf(player.position);
        const nextSeatPos = SEAT_TURN_ORDER[(myTurnIdx + 1) % 4];
        const nextVoid = !!(nextSeatPos && memory.knownVoids[nextSeatPos] && memory.knownVoids[nextSeatPos].has(leadEffective));
        const overruffRisk = nextVoid ? 0.65 : 0.10;
        let trumpSaveCost;
        if (myTrumpCount <= 3 && handLen <= 10) {
          trumpSaveCost = trickPoints >= 15 ? 18 : 45;
        } else if (myTrumpCount >= 5 || (myTrumpCount / Math.max(1, handLen)) >= 0.45) {
          trumpSaveCost = 6;
        } else {
          trumpSaveCost = 18;
        }
        const leadCount = roundPlays[0].cards.length;
        const expectedPartnerPoints = (leadCount >= 2 ? 20 : 12) * (1 - overruffRisk);
        enemyBigRuffActive = true;
        enemyBigRuffNet = trickPoints + expectedPartnerPoints - trumpSaveCost;
      }
    }

    if (iBeat) {
      const winProb = 1 - beatInfo.oppBeatProb;
      // 赢下这墩：拿到桌上分 + 自身分（若我方原本落后，还夺回了桌上分）
      const swingBase = prevTeamWinning ? cardScore : (memory.tableScore * 2 + cardScore);
      expectedScoreGain = winProb * (swingBase * scoreStakes) - (1 - winProb) * (totalTrickScore * 1.3 * scoreStakes);
      const tempoBonus = (prevTeamWinning ? 2 : (isEndgame && needKouDiProtect ? 14 : 9)) +
        (isEndgame && needKouDiProtect && memory.bottomBigJokers > 0 && !prevTeamWinning ? 6 : 0);
      let conserveBonus = ((cand.kind === 'beat_min' || cand.kind === 'beat_clean_min') && memory.tableScore < 10) ? 4.5 : 0;
      let wasteTopPenalty = (cand.kind === 'beat_top' && memory.tableScore === 0) ? 6 : 0;

      // 分支 B：对家已坐大且稳赢时，绝不越位抢压浪费顶张/打乱送分
      if (useStage89Tactics && prevTeamWinning && partnerStable) {
        utility -= 120 + cardSpendCost * 2;
      }
      // 分支 A/主毙：对家断门跑分配合，仅对净收益为正的最小代价主毙加分；否则强抑制
      if (useStage89Tactics && enemyBigRuffActive && !prevTeamWinning && (cand.kind === 'ruff_min' || cand.kind === 'ruff_top')) {
        const powPenalty = ruffCardPowerPenalty(cards, playCtx);
        const net = enemyBigRuffNet - powPenalty;
        if (net > 0) {
          utility += net * 6 - powPenalty * 3;
        } else {
          utility -= 160;
        }
      }

      // V1：干净牌压过奖励，避免用 10/5 压 9/4 后被后位抓分；避免无意义压过已领先的队友
      if (useV1) {
        if (cand.kind === 'beat_clean_min') conserveBonus += 3.5;
        if (cardScore > 0 && !beatInfo.isMasterCard && remainingActors.some(p => !isPartnerPos(player.position, p))) {
          utility -= cardScore * (0.9 + beatInfo.oppBeatProb * 1.4);
        }
        if (prevTeamWinning) {
          const oppsAfter = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
          if (oppsAfter.length === 0) {
            utility -= 45 + cardSpendCost;
          } else {
            const prevBeat = estimateBeatProbability(
              {
                effType: prevWinner.type,
                effIsMain: prevWinner.isMain,
                effPower: prevWinner.power,
                effBucket: prevWinner.isMain ? '__main__' : roundPlays[0].cards[0].suit,
                leadBucket
              },
              remainingActors,
              player.position,
              memory,
              trumpSuit,
              currentLevel
            );
            const prevIsBig = (!prevWinner.isMain && prevWinner.power >= VALUE_RANK.A) ||
              (prevWinner.isMain && prevWinner.power >= 8000);
            if (prevBeat.oppBeatProb <= 0.28 || prevIsBig) {
              utility -= 18;
            }
          }
        }
        if (effIsMain && memory.tableScore <= 5 && hand.length > 8 && effPower >= 5500) {
          utility -= 14;
        }
      }
      if (useV3 && cand.kind === 'beat_top' && effIsMain && memory.tableScore < 10 && effPower >= 9000 && hand.length > 6) {
        utility -= 12;
      }

      // V5-B useTrumpProtect: 跟牌压过分支护唯一绝顶保底主
      // v5-b-late 象限锁：仅 scoreLineDecided / blowoutPossible / 有公开大王底牌 时才触发重度护主惩罚
      const protectQuadrantAllowed = !(lateOnlyMaxHand > 0) || !dynamicTradeoff ||
        dynamicTradeoff.scoreLineDecided || dynamicTradeoff.blowoutPossible || (memory.bottomBigJokers || 0) > 0;
      if (effUseTrumpProtect && dynamicTradeoff && protectQuadrantAllowed && dynamicTradeoff.bottomProtectWeight >= 1.1 && hand.length <= 10) {
        const isSoleBoss = isSoleBossTrumpPlay(cards, player.hand, memory, trumpSuit, currentLevel, 10);
        if (isSoleBoss) {
          const swingValue = swingBase * scoreStakes;
          const bottomProtectPenalty = dynamicTradeoff.bottomProtectWeight * 16;
          if (swingValue < bottomProtectPenalty) {
            utility -= bottomProtectPenalty;
          }
        }
      }

      // 交叉止损局（象限3）：保底无望但 120 分未定 + 残局，仅对出主牌候选激励释放主牌保 120 分
      if (effUseBottomVsScore && dynamicTradeoff && dynamicTradeoff.bottomHopeless && !dynamicTradeoff.scoreLineDecided && isEndgame && effIsMain) {
        utility += 6;
      }

      // 防跑分 + 第二家为对家架桥出大 + 上次同门对家未出分则不大
      const remainingOppsHere = remainingActors.filter(pos => !isPartnerPos(player.position, pos));
      const remainingPartnerHere = remainingActors.find(pos => isPartnerPos(player.position, pos)) || null;
      const lastSeat = remainingActors.length > 0 ? remainingActors[remainingActors.length - 1] : null;
      const lastSeatIsOpp = !!(lastSeat && !isPartnerPos(player.position, lastSeat));
      const isSecondSeat = roundPlays.length === 1;
      const suitScoreTotal = (memory.unknownScoreByBucket && memory.unknownScoreByBucket[leadBucket]) || 0;
      const suitScoreCards = (memory.unknownScoreCountByBucket && memory.unknownScoreCountByBucket[leadBucket]) || 0;
      const offScoreCards = Math.max(0, memory.unknownCards.filter(c => getCardScore(c.value) > 0 && !isMainCard(c, trumpSuit, currentLevel)).length);
      const totalUnknown = Math.max(1, memory.unknownCards.length);
      partnerNoScoreSignal = !!(memory.partnerNoScoreBuckets && memory.partnerNoScoreBuckets.has(leadBucket));

      if (remainingOppsHere.length > 0 && suitScoreCards > 0) {
        if (lastSeatIsOpp) {
          const lastVoidLead = !!(memory.knownVoids[lastSeat] && memory.knownVoids[lastSeat].has(leadBucket));
          const targetCnt = lastVoidLead ? offScoreCards : suitScoreCards;
          lastOppHasScoreProb = hypergeomAtLeastOne(totalUnknown, targetCnt, memory.seatHandCounts[lastSeat] || 0);
        }
        if (isSecondSeat && remainingPartnerHere && !partnerNoScoreSignal) {
          const pVoidLead = !!(memory.knownVoids[remainingPartnerHere] && memory.knownVoids[remainingPartnerHere].has(leadBucket));
          const targetCnt = pVoidLead ? offScoreCards : suitScoreCards;
          partnerHasScoreProb = hypergeomAtLeastOne(totalUnknown, targetCnt, memory.seatHandCounts[remainingPartnerHere] || 0);
        }
      }

      const isRuff = cand.kind === 'ruff_min' || cand.kind === 'ruff_top';
      const antiRunFactor = (effIsMain || isRuff) ? 0 : 1.0;
      const unshieldedScoreRisk = cardScore > 0 && !beatInfo.isMasterCard && remainingOppsHere.length > 0 && beatInfo.oppBeatProb > 0.25;
      let antiRunTriggered = false;
      if (unshieldedScoreRisk) {
        // 无保护高分牌（如 K/10 且场外仍有 A）后位还有对手时，严禁强行出分撞大牌
        utility -= cardScore * (1.4 + beatInfo.oppBeatProb * 2.0);
        conserveBonus = 0;
      } else if (partnerNoScoreSignal && memory.tableScore < 10 && !effIsMain) {
        // 上一次同门对家没出分，不大：强力偏向最小压制省牌
        if (cand.kind === 'beat_min') conserveBonus += 8;
        if (cand.kind === 'beat_top') wasteTopPenalty += 8;
      } else if (!partnerNoScoreSignal && antiRunFactor > 0 && remainingOppsHere.length > 0 && suitScoreTotal > 0 && winProb > 0.35) {
        const antiRunBonus = lastSeatIsOpp
          ? lastOppHasScoreProb * (memory.tableScore > 0 ? 24 : 20) * (winProb - 0.35) * antiRunFactor * scoreStakes
          : 0;
        const partnerBridgeBonus = (isSecondSeat && remainingPartnerHere)
          ? partnerHasScoreProb * 24 * (winProb - 0.35) * antiRunFactor * scoreStakes
          : 0;
        const bonusSum = antiRunBonus + partnerBridgeBonus;
        if ((lastOppHasScoreProb > 0.25 || partnerHasScoreProb > 0.25) && !effIsMain) {
          conserveBonus = 0;
          wasteTopPenalty = 0;
        }
        if (bonusSum > 2.5 && !effIsMain) {
          antiRunTriggered = true;
        }
        utility += bonusSum;
      }

      utility += expectedScoreGain + winProb * tempoBonus + conserveBonus - wasteTopPenalty - cardSpendCost - splitPenalty * 0.7;

      if (cand.kind === 'ruff_min' || cand.kind === 'ruff_top') {
        if (memory.tableScore === 0 && !isEndgame && (cards.length >= 2 || effPower >= 5500)) {
          utility -= W.ruffSavePenalty; // 0 分墩绝不浪费常主 2 / 级牌 / 主牌对子去超毙
        } else if (needKouDiProtect && memory.tableScore === 0 && !isEndgame) {
          utility -= 10; // 保底/抠底关键期不为 0 分小墩浪费主牌
        } else {
          utility += 8;
        }
        actionLabel = '缺门主牌毙牌';
        reason = memory.tableScore > 0
          ? `缺门用最小主牌抢夺桌面 ${memory.tableScore} 分`
          : '副牌缺门以主牌毙牌夺取先手';
      } else if (partnerNoScoreSignal && memory.tableScore < 10 && !effIsMain) {
        actionLabel = '省牌控节奏';
        reason = '上一次同门对家未出分，以最小可赢牌压制节省大牌';
      } else if (antiRunTriggered) {
        actionLabel = '出大防跑分';
        if (isSecondSeat && partnerHasScoreProb > 0.2 && lastOppHasScoreProb > 0.2) {
          reason = '第2家抢大控牌，既接对家送分又防末家跑分';
        } else if (isSecondSeat && partnerHasScoreProb > 0.2) {
          reason = '第2家出大牌架桥，接应后位对家送分';
        } else {
          reason = '后位末家仍可能藏分，出大牌稳控防跑分';
        }
      } else if (prevTeamWinning) {
        actionLabel = '压牌保驾稳赢';
        reason = `队友牌力偏危（后位被压 ${Math.round(beatInfo.oppBeatProb * 100)}%），补压稳住本墩`;
      } else {
        actionLabel = '精准最小压制';
        reason = memory.tableScore > 0
          ? `以最小代价压过对手，抢下本墩 ${totalTrickScore} 分`
          : '以最小可赢牌抢夺先手并保留高牌';
      }
    } else if (prevTeamWinning) {
      // 队友当前领先且我选择不压（顺分 or 垫安全牌）
      const winProb = 1 - beatInfo.oppBeatProb;
      expectedScoreGain = winProb * (cardScore * scoreStakes) - (1 - winProb) * (totalTrickScore * 1.55 * scoreStakes);
      utility += expectedScoreGain - splitPenalty - cardSpendCost * 0.35;

      // 分支 B：对家坐大稳赢，优先送分（不拆对子），无分则按牌力严格升序最小（A 最后绝不送 A）
      if (useStage89Tactics && partnerStable) {
        utility += cardScore * 40;
        if (breaksIntactPair(cards, hand)) utility -= 25;
        if (cardScore === 0) {
          utility -= getPlayPower(cards, trumpSuit, currentLevel) * 3;
          if (cards.some(c => !isMainCard(c, trumpSuit, currentLevel) && c.value === 'A')) {
            utility -= 24;
          }
        }
      }

      // 高风险拒顺分：后位对手压过概率较高时，严格禁止顺出高分牌给对手送分
      if (cardScore > 0 && beatInfo.oppBeatProb > 0.42) {
        utility -= cardScore * (1.2 + beatInfo.oppBeatProb * 2.2);
      } else if (cardScore > 0 && beatInfo.oppBeatProb <= 0.30) {
        utility += cardScore * 0.9 * scoreStakes;
      }

      if (cardScore > 0) {
        const isLastActor = remainingActors.length === 0;
        actionLabel = isLastActor ? '尾家稳健顺分' : (beatInfo.oppBeatProb === 0 ? '稳健顺分' : '低风险顺分');
        reason = isLastActor
          ? `后位无对手，安全顺出 ${cardScore} 分`
          : (beatInfo.oppBeatProb === 0
            ? `场外已无更大牌，安全顺出 ${cardScore} 分`
            : `队友大概率稳赢（被压仅 ${Math.round(beatInfo.oppBeatProb * 100)}%），顺出 ${cardScore} 分`);
      } else {
        actionLabel = '保驾垫安全牌';
        reason = beatInfo.oppBeatProb > 0.42
          ? `后位对手有 ${Math.round(beatInfo.oppBeatProb * 100)}% 概率反压，避免送分`
          : '无分可顺，出安全小牌保留大主与牌型';
      }
    } else {
      // 对手领先且压不过：绝不送分、保护牌型与主牌（V1 兼顾清短门造断门）
      expectedScoreGain = -(cardScore * 1.8 * scoreStakes);
      utility += expectedScoreGain - splitPenalty - cardSpendCost * 0.8;
      // 分支 C：敌方坐大且我方无法严格压制时按代价严格排序（分值×100 >> 拆对18 >> 牌力），杜绝以 A 跟 A
      if (useStage89Tactics && !hasWinningPlay) {
        const hasLooseAce = cards.some(c => c.value === 'A' && !isMainCard(c, trumpSuit, currentLevel));
        if (hasLooseAce) utility -= calcFollowLoseCost(cards, hand, playCtx) * 2;
      }
      if (useV1 && cardScore === 0 && trumpCountInHand >= 6 && (cand.kind === 'pad_small' || cand.kind === 'dump_small')) {
        const dumpedNonMain = cards.filter(c => !isMainCard(c, trumpSuit, currentLevel));
        for (const dc of dumpedNonMain) {
          const sLen = suitCounts[dc.suit] || 99;
          if (sLen === 1) utility += 8;
          else if (sLen <= 2) utility += 4.5;
        }
      }
      if (useV3 && isSoleBossTrumpPlay(cards, hand, memory, trumpSuit, currentLevel, 6) && cards.length < hand.length) {
        utility -= 22;
      }
      actionLabel = '压不过避分止损';
      reason = '本墩暂不占优，出最小非分杂牌止损并保护牌型';
    }
  }

  // P1：残局绝顶控场张数保留奖励
  if (useP1 && isEndgame && cards.length < hand.length) {
    const remHand = removeCardsFromHand(hand, cards);
    const remGuaranteed = countGuaranteedTricks(remHand, memory, trumpSuit, currentLevel);
    if (remGuaranteed > 0) {
      utility += remGuaranteed * 4;
    }
  }

  // Task 3：残局 3~6 手保底/抠底多步规划（只在 hand.length<=6 启用，复用现有预算）
  if (endgamePlan && endgamePlan.active) {
    const tracker = endgamePlan.tracker;
    const bottomWeight = endgamePlan.endgameBottomWeight * (s90Tactics ? stage90BottomFactor : 1);
    const isLastPlay = cards.length >= hand.length;
    const isMainCardFn = (c) => isMainCard(c, trumpSuit, currentLevel);
    const containsMasterTrump = cards.some(c => isMainCardFn(c) && tracker.isMasterCard(c, playCtx));
    const containsMasterAny = cards.some(c => tracker.isMasterCard(c, playCtx));
    const mastersInHand = hand.filter(c => isMainCardFn(c) && tracker.isMasterCard(c, playCtx));
    if (endgamePlan.isBankerSide) {
      // 规则1：锁死唯一顶张主（或唯一顶张主对），非最后一手且桌面分<15 时提前交出重罚
      if (mastersInHand.length >= 1 && mastersInHand.length <= 2) {
        const masterGroups = groupIdenticalCards(mastersInHand);
        if (masterGroups.length === 1 && containsMasterTrump && !isLastPlay && memory.tableScore < 15) {
          utility -= bottomWeight * 0.8;
        }
      }
      // 规则2：我方领出 3~5 手，优先次大主清主逼大
      if (isLead && hand.length >= 3 && hand.length <= 5) {
        const myTrumps = hand.filter(isMainCardFn);
        if (myTrumps.length >= 2 && tracker.remainingEnemyTrumpEstimate(playCtx) > 0) {
          const nonMasterTrumps = myTrumps.filter(c => !tracker.isMasterCard(c, playCtx));
          if (nonMasterTrumps.length > 0 && cards.every(isMainCardFn)) {
            const maxNonMasterPow = Math.max(...nonMasterTrumps.map(c => getCardPower(c, trumpSuit, currentLevel)));
            if (!containsMasterTrump) {
              utility += 10 + (getPlayPower(cards, trumpSuit, currentLevel) === maxNonMasterPow ? 6 : 0);
            } else {
              utility -= 6;
            }
          }
        }
      }
      // 规则3：跟牌/垫牌无法赢墩时，优先垫非绝顶小副牌，保留顶张主/顶张副
      if (!isLead && !strictBeat && !isLastPlay && hand.length >= 2 && hand.length <= 5) {
        if (containsMasterAny) utility -= bottomWeight * 0.5;
        if (cards.every(c => !isMainCardFn(c) && !tracker.isMasterCard(c, playCtx))) utility += 6;
      }
    } else {
      const hasTrump = hand.some(isMainCardFn);
      const hasMasterCard = hand.some(c => tracker.isMasterCard(c, playCtx));
      const canKoudi = hasTrump || hasMasterCard;
      if (!canKoudi) {
        // 规则2：无力抠底时将底牌权重衰减为 0，全力抢桌面分
        if (strictBeat && memory.tableScore > 0) utility += memory.tableScore * 2;
      } else {
        // 规则1：保留主对/拖拉机或绝顶大主至最后一手抠底
        if (!isLastPlay && containsMasterTrump) utility -= bottomWeight * 0.5;
        const mainGroups = groupIdenticalCards(hand.filter(isMainCardFn));
        for (const grp of mainGroups) {
          if (!grp || grp.length < 2) continue;
          const key = `${grp[0].suit}|${grp[0].value}`;
          const playedCount = cards.filter(c => `${c.suit}|${c.value}` === key).length;
          if (playedCount > 0 && playedCount < grp.length) {
            utility -= bottomWeight * 0.35;
          }
        }
      }
    }
  }

  if (s90Tactics) utility += stage90SplitAdjust;

  return {
    cand,
    utility,
    beatInfo,
    teamWinProb,
    cardScore,
    totalTrickScore,
    expectedScoreGain,
    actionLabel,
    reason,
    partnerNoScoreSignal,
    lastOppHasScoreProb,
    partnerHasScoreProb
  };
}

/**
 * 确定性种子 PRNG（保证相同公开状态可复现）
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
function sampleWorldHands(unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng) {
  const otherSeats = SEAT_TURN_ORDER.filter(p => p !== player.position);
  const partnerPos = getPartnerPos(player.position);
  const targets = {};
  for (const pos of otherSeats) {
    targets[pos] = memory.seatHandCounts[pos] || 0;
  }

  // 扣出隐藏底牌：按庄家真实埋底倾向加权抽取（0 分非主低牌优先，A/分牌/主牌权重低；严禁偷看真实底牌）
  const pool = [...unknownCards];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  let simBottom = [];
  if (memory.hiddenBottomCount > 0 && pool.length >= memory.hiddenBottomCount) {
    const needB = Math.min(memory.hiddenBottomCount, pool.length);
    const bWeights = new Array(pool.length);
    for (let idx = 0; idx < pool.length; idx++) {
      const c = pool[idx];
      if (isMainCard(c, trumpSuit, currentLevel)) bWeights[idx] = 0.2;
      else if (getCardScore(c.value) > 0) bWeights[idx] = 0.35;
      else if (c.value === 'A') bWeights[idx] = 0.25;
      else bWeights[idx] = 1.0;
    }
    for (let k = 0; k < needB; k++) {
      const idx = pickWeightedIndex(bWeights, rng);
      simBottom.push(pool.splice(idx, 1)[0]);
      bWeights.splice(idx, 1);
    }
  }

  // 最受限优先：仅当存在已知断门时按桶断门数分桶重排，O(N) 避免在 sort 内重复计算
  const hasAnyVoid = otherSeats.some(pos => memory.knownVoids[pos] && memory.knownVoids[pos].size > 0);
  if (hasAnyVoid) {
    const voidCountByBucket = { __main__: 0, spade: 0, heart: 0, diamond: 0, club: 0 };
    for (const b of ['__main__', 'spade', 'heart', 'diamond', 'club']) {
      let vc = 0;
      for (const pos of otherSeats) {
        if (memory.knownVoids[pos] && memory.knownVoids[pos].has(b)) vc++;
      }
      voidCountByBucket[b] = vc;
    }
    pool.sort((a, b) => (voidCountByBucket[getBucket(b, trumpSuit, currentLevel)] || 0) - (voidCountByBucket[getBucket(a, trumpSuit, currentLevel)] || 0));
  }

  const hands = { top: [], left: [], bottom: [], right: [] };
  hands[player.position] = [...(player.hand || [])];

  const leftover = [];
  for (const card of pool) {
    const bucket = getBucket(card, trumpSuit, currentLevel);
    const eligible = otherSeats.filter(pos =>
      hands[pos].length < targets[pos] &&
      !(memory.knownVoids[pos] && memory.knownVoids[pos].has(bucket))
    );
    if (eligible.length > 0) {
      const cScore = getCardScore(card.value);
      const seatWeights = eligible.map(pos => {
        const remCap = Math.max(1, targets[pos] - hands[pos].length);
        let sig = 1.0;
        if (pos === partnerPos && cScore > 0 && memory.partnerNoScoreBuckets && memory.partnerNoScoreBuckets.has(bucket)) {
          sig = 0.35;
        }
        return remCap * sig;
      });
      const pick = eligible[pickWeightedIndex(seatWeights, rng)];
      hands[pick].push(card);
    } else {
      leftover.push(card);
    }
  }

  for (const card of leftover) {
    const need = otherSeats.filter(pos => hands[pos].length < targets[pos]);
    if (need.length === 0) break;
    const pick = need[Math.floor(rng() * need.length)];
    hands[pick].push(card);
  }

  return { hands, simBottom };
}

function fastFollowPlay(hand, roundPlays, pos, trumpSuit, currentLevel, useCleanBeat = true, rolloutCtx = null) {
  if (!hand || hand.length === 0) return [];
  const leadCards = roundPlays[0].cards;
  const needCount = Math.min(leadCards.length, hand.length);
  const leadCard = leadCards[0];
  const leadIsMain = isMainCard(leadCard, trumpSuit, currentLevel);
  const leadBucket = leadIsMain ? '__main__' : leadCard.suit;
  const enhanced = Boolean(rolloutCtx && rolloutCtx.enhanced);
  const trickScore = roundPlays.reduce((s, rp) => s + (rp.cards || []).reduce((a, c) => a + getCardScore(c.value), 0), 0);
  const needKouDiProtect = Boolean(
    rolloutCtx && hand.length <= 4 &&
    (rolloutCtx.simIdleScore >= 120 || rolloutCtx.bottomBigJokers > 0)
  );
  const oppMayRuffAfter = () => {
    if (!rolloutCtx || !rolloutCtx.knownVoids || leadIsMain) return false;
    const { remainingOpps } = getRemainingActors(pos, roundPlays);
    return remainingOpps.some(opp =>
      rolloutCtx.knownVoids[opp] &&
      rolloutCtx.knownVoids[opp].has(leadBucket) &&
      !rolloutCtx.knownVoids[opp].has('__main__')
    );
  };

  const matchCards = hand.filter(c => getBucket(c, trumpSuit, currentLevel) === leadBucket);
  const winnerInfo = findCurrentRoundWinner(roundPlays, trumpSuit, currentLevel);
  const partnerWin = winnerInfo && isPartnerPos(pos, winnerInfo.play.position);

  if (matchCards.length >= needCount) {
    if (partnerWin) {
      const winnerIsBig = winnerInfo.isMain
        ? winnerInfo.power >= 7000
        : winnerInfo.power >= VALUE_RANK.Q;
      let safeToFeed = roundPlays.length === 3 || winnerIsBig;
      if (safeToFeed && oppMayRuffAfter()) safeToFeed = false;
      const feed = [...matchCards].sort((a, b) => (
        safeToFeed
          ? (getCardScore(b.value) - getCardScore(a.value) || getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel))
          : (getCardScore(a.value) - getCardScore(b.value) || getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel))
      ));
      return feed.slice(0, needCount);
    }
    const beating = listSameTypeCandidates(matchCards, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (beating.length > 0) {
      if (useCleanBeat) {
        const minPow = getPlayPower(beating[0], trumpSuit, currentLevel);
        const cleanBeat = beating.find(play =>
          play.every(c => getCardScore(c.value) === 0 && !isCardHighProtect(c, trumpSuit, currentLevel)) &&
          getPlayPower(play, trumpSuit, currentLevel) - minPow <= 2
        );
        if (cleanBeat) return cleanBeat;
      }
      return beating[0];
    }

    const dump = [...matchCards].sort((a, b) => getCardScore(a.value) - getCardScore(b.value) || getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel));
    return dump.slice(0, needCount);
  }

  const matchIdSet = new Set(matchCards.map(c => c.id));
  const others = hand.filter(c => !matchIdSet.has(c.id));
  if (matchCards.length === 0 && !leadIsMain && !partnerWin) {
    const mainOthers = others.filter(c => isMainCard(c, trumpSuit, currentLevel));
    const trumpBeat = listSameTypeCandidates(mainOthers, needCount)
      .filter(c => canBeatWinner(c, leadCard, winnerInfo, trumpSuit, currentLevel))
      .sort((a, b) => getPlayPower(a, trumpSuit, currentLevel) - getPlayPower(b, trumpSuit, currentLevel));
    if (trumpBeat.length > 0) {
      let chosenRuff = trumpBeat;
      if (enhanced) {
        // P0（消融正收益）：0 分墩中前盘避免拿 >= 5500 高主超毙，保底/抠底关键期保留大小王
        if (trickScore === 0 && hand.length > 6) {
          const lowRuff = chosenRuff.filter(play => play.every(c => getCardPower(c, trumpSuit, currentLevel) < 5500));
          if (lowRuff.length > 0) chosenRuff = lowRuff;
          else chosenRuff = [];
        }
        if (chosenRuff.length > 0 && needKouDiProtect && hand.length > 1) {
          const nonJoker = chosenRuff.filter(play => play.every(c => getCardPower(c, trumpSuit, currentLevel) < 9000));
          if (nonJoker.length > 0) chosenRuff = nonJoker;
          else if (trickScore === 0) chosenRuff = [];
        }
      } else if (needKouDiProtect && trickScore === 0) {
        const nonJoker = chosenRuff.find(play => play.every(c => getCardPower(c, trumpSuit, currentLevel) < 9000));
        if (nonJoker) return nonJoker;
      }
      if (chosenRuff.length > 0) return chosenRuff[0];
    }
  }

  const safeToDumpScore = partnerWin && (!enhanced || !oppMayRuffAfter());
  const pool = [...others].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel);
    const bMain = isMainCard(b, trumpSuit, currentLevel);
    if (aMain !== bMain) return aMain ? 1 : -1;
    const sDiff = safeToDumpScore
      ? getCardScore(b.value) - getCardScore(a.value)
      : getCardScore(a.value) - getCardScore(b.value);
    if (sDiff !== 0) return sDiff;
    return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  return [...matchCards, ...pool.slice(0, needCount - matchCards.length)];
}

function fastLeadPlay(hand, trumpSuit, currentLevel, pos = null, rolloutCtx = null) {
  if (!hand || hand.length === 0) return [];
  // 残局仅剩 2 张且含唯一 >= 9000 大王时，先出另一张保末墩抠底/保底
  if (hand.length === 2) {
    const jokers = hand.filter(c => getCardPower(c, trumpSuit, currentLevel) >= 9000);
    const nonJokers = hand.filter(c => getCardPower(c, trumpSuit, currentLevel) < 9000);
    if (jokers.length === 1 && nonJokers.length === 1) {
      return [nonJokers[0]];
    }
  }

  const enhanced = Boolean(rolloutCtx && rolloutCtx.enhanced);
  const knownVoids = rolloutCtx && rolloutCtx.knownVoids;
  const partnerPos = pos ? getPartnerPos(pos) : null;
  const oppSeats = pos ? SEAT_TURN_ORDER.filter(s => s !== pos && s !== partnerPos) : [];
  const isOppVoidSuit = (suit) => Boolean(
    knownVoids && oppSeats.some(s => knownVoids[s] && knownVoids[s].has(suit) && !(knownVoids[s].has('__main__')))
  );
  const amBanker = Boolean(
    rolloutCtx && pos && rolloutCtx.bankerPosition &&
    (pos === rolloutCtx.bankerPosition || isPartnerPos(pos, rolloutCtx.bankerPosition))
  );
  const simIdleScore = rolloutCtx ? (rolloutCtx.simIdleScore || 0) : 0;
  const needForBanker = Math.max(0, 120 - simIdleScore);

  // P0（消融正收益）：残局（hand <= 4）按「先出小保大」原则排序，避免贪心提前出 A/大对
  if (enhanced && hand.length <= 4) {
    const endSorted = [...hand].sort((a, b) => {
      const aMain = isMainCard(a, trumpSuit, currentLevel) ? 1 : 0;
      const bMain = isMainCard(b, trumpSuit, currentLevel) ? 1 : 0;
      if (aMain !== bMain) return aMain - bMain;
      const aVoidRisk = (!aMain && isOppVoidSuit(a.suit)) ? 1 : 0;
      const bVoidRisk = (!bMain && isOppVoidSuit(b.suit)) ? 1 : 0;
      if (aVoidRisk !== bVoidRisk) return aVoidRisk - bVoidRisk;
      const sDiff = getCardScore(a.value) - getCardScore(b.value);
      if (sDiff !== 0) return sDiff;
      return getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
    });
    return [endSorted[0]];
  }

  // 庄家队主牌较厚且对手未全断主、未过 120 分保底线时，优先用级牌清主
  if (rolloutCtx && pos && rolloutCtx.bankerPosition) {
    const oppsHaveTrump = !knownVoids || oppSeats.some(s => !(knownVoids[s] && knownVoids[s].has('__main__')));
    const trumps = hand.filter(c => isMainCard(c, trumpSuit, currentLevel));
    if (amBanker && oppsHaveTrump && trumps.length >= 10 && simIdleScore < 120 && hand.length > 4) {
      const strongTrump = trumps.find(c => {
        const p = getCardPower(c, trumpSuit, currentLevel);
        return p >= 7000 && p < 9000;
      });
      if (strongTrump) return [strongTrump];
    }
  }

  const nonMain = hand.filter(c => !isMainCard(c, trumpSuit, currentLevel));
  // 喂对家已知断门（且仍有主牌）的 0 分副牌
  if (knownVoids && partnerPos && knownVoids[partnerPos] && !(knownVoids[partnerPos].has('__main__'))) {
    const feedVoidCard = nonMain.find(c => getCardScore(c.value) === 0 && knownVoids[partnerPos].has(c.suit));
    if (feedVoidCard) return [feedVoidCard];
  }

  const safeNonMain = nonMain.filter(c => !isOppVoidSuit(c.suit));
  const leadPool = safeNonMain.length > 0 ? safeNonMain : nonMain;

  // P0（消融正收益）：闲家且距 120 差 <= 20 分时，优先领出安全有分副牌抢分（避开对手断门）
  if (enhanced && rolloutCtx && rolloutCtx.bankerPosition && !amBanker && needForBanker > 0 && needForBanker <= 20 && safeNonMain.length > 0) {
    const scoreNonMain = safeNonMain
      .filter(c => getCardScore(c.value) > 0)
      .sort((a, b) => getCardPower(b, trumpSuit, currentLevel) - getCardPower(a, trumpSuit, currentLevel));
    if (scoreNonMain.length > 0) return [scoreNonMain[0]];
  }

  const groups = groupIdenticalCards(leadPool);
  const strongMulti = groups
    .filter(g => g.length >= 2 && (VALUE_RANK[g[0].value] || 0) >= VALUE_RANK.Q)
    .sort((a, b) => b.length - a.length || getCardPower(b[0], trumpSuit, currentLevel) - getCardPower(a[0], trumpSuit, currentLevel));
  if (strongMulti.length > 0) return strongMulti[0].slice(0, Math.min(3, strongMulti[0].length));

  const ace = leadPool.find(c => c.value === 'A');
  if (ace) return [ace];

  const sorted = [...hand].sort((a, b) => {
    const aMain = isMainCard(a, trumpSuit, currentLevel) ? 1 : 0;
    const bMain = isMainCard(b, trumpSuit, currentLevel) ? 1 : 0;
    if (aMain !== bMain) return aMain - bMain;
    const aVoidRisk = (!aMain && isOppVoidSuit(a.suit)) ? 1 : 0;
    const bVoidRisk = (!bMain && isOppVoidSuit(b.suit)) ? 1 : 0;
    if (aVoidRisk !== bVoidRisk) return aVoidRisk - bVoidRisk;
    return getCardScore(a.value) - getCardScore(b.value) || getCardPower(a, trumpSuit, currentLevel) - getCardPower(b, trumpSuit, currentLevel);
  });
  return [sorted[0]];
}

function removeCardsFromHand(hand, cards) {
  const ids = new Set(cards.map(c => c.id));
  return hand.filter(c => !ids.has(c.id));
}

function selectRolloutCandidates(evaluated, player, memory, gs, maxCount) {
  const roundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  if (roundPlays.length > 0 || evaluated.length <= maxCount) {
    return evaluated.slice(0, maxCount);
  }

  const picked = [];
  const pickedSet = new Set();
  const addItem = (item) => {
    if (!item || pickedSet.has(item) || picked.length >= maxCount) return;
    pickedSet.add(item);
    picked.push(item);
  };

  // 先保留启发式前 3 名
  for (let i = 0; i < Math.min(3, evaluated.length); i++) addItem(evaluated[i]);

  const { trumpSuit, currentLevel } = gs;
  const partnerPos = getPartnerPos(player.position);
  const selectors = [
    item => isMainCard(item.cand.cards[0], trumpSuit, currentLevel),
    item => item.cand.cards.length >= 2,
    item => {
      const c0 = item.cand.cards[0];
      return !isMainCard(c0, trumpSuit, currentLevel) && item.cardScore === 0 &&
        partnerPos && memory.knownVoids[partnerPos] && memory.knownVoids[partnerPos].has(c0.suit) &&
        !memory.knownVoids[partnerPos].has('__main__');
    },
    item => !isMainCard(item.cand.cards[0], trumpSuit, currentLevel) && item.cand.cards.length === 1 && item.cardScore === 0,
    item => !!(item.beatInfo && item.beatInfo.isMasterCard)
  ];

  for (const pred of selectors) {
    if (picked.length >= maxCount) break;
    const found = evaluated.find(item => !pickedSet.has(item) && pred(item));
    if (found) addItem(found);
  }

  for (const item of evaluated) {
    if (picked.length >= maxCount) break;
    addItem(item);
  }
  return picked;
}

/**
 * 第五层：约束蒙特卡洛前瞻推演（PIMC Rollout）
 */
function runPimcRollout(topEvaluated, player, gs, memory, situation, remainingActors, options = {}) {
  if (topEvaluated.length <= 1 || memory.unknownCards.length === 0) {
    return { worldsUsed: 0, scores: new Map() };
  }

  const algoVersion = resolveAlgoVersion(options);
  const { useV1, useV3, useP0, useP1, useValueNet, valueNetAlpha, useBottomVsScore, usePimcDynamic, lateOnlyMaxHand } = getAlgoFlags(algoVersion);
  // V5-B: 从 options 中解析 weights（默认 DEFAULT_V5_WEIGHTS）
  const W = options.weights || DEFAULT_V5_WEIGHTS;
  const valueModel = useValueNet ? loadValueModel() : null;
  const handLen = (player.hand || []).length;
  const lateActive = !lateOnlyMaxHand || handLen <= lateOnlyMaxHand;
  const effUseBottomVsScore = useBottomVsScore && lateActive;
  const effUsePimcDynamic = usePimcDynamic && lateActive;
  // V5-B: 计算动态权衡（只算一次，供内层循环复用）
  let dynamicTradeoff = null;
  if (effUsePimcDynamic && effUseBottomVsScore) {
    dynamicTradeoff = computeBottomVsScoreTradeoff(player, gs, memory, situation, W);
    // v5-b-late 后盘闸门：q1 且无大王底牌时跳过动态覆盖，直接走基线 v5 逻辑
    if (lateOnlyMaxHand > 0 && dynamicTradeoff.quadrantLabel === 'q1' && (memory.bottomBigJokers || 0) === 0) {
      dynamicTradeoff = null;
    }
  }
  const baseWorlds = Number.isFinite(Number(options.worldCount)) ? Math.max(1, Number(options.worldCount)) : WORLD_COUNT;
  const maxThinkMs = Number.isFinite(Number(options.maxThinkMs)) ? Math.max(1, Number(options.maxThinkMs)) : MAX_THINK_MS;
  const { trumpSuit, currentLevel } = gs;
  const rng = createSeededRng(hashPublicState(player, gs, memory));
  const isEndgame = handLen <= 6;
  const isConsistentEndgame = isEndgame && memory.unknownCards.length <= (handLen * 3 + 14);
  const allowDouble = useV3 && isEndgame && maxThinkMs > 12;
  const maxWorlds = allowDouble
    ? ((useP1 && handLen <= 5 && memory.unknownCards.length <= 20)
      ? 48
      : (isConsistentEndgame ? (memory.bottomBigJokers > 0 ? Math.min(36, baseWorlds * 2) : Math.min(28, baseWorlds * 2)) : Math.min(24, baseWorlds * 2)))
    : baseWorlds;
  const maxTricks = isEndgame ? (player.hand || []).length : LOOKAHEAD_TRICKS;

  const accum = new Map();
  for (const item of topEvaluated) {
    accum.set(item, { totalValue: 0, trick1Wins: 0, scoreSum: 0, count: 0 });
  }

  const startMs = Date.now();
  let worldsUsed = 0;

  for (let w = 0; w < maxWorlds; w++) {
    if (w > 0 && (Date.now() - startMs) >= maxThinkMs) break;
    const world = sampleWorldHands(memory.unknownCards, player, remainingActors, memory, trumpSuit, currentLevel, rng);
    worldsUsed++;

    const visibleBottom = Array.isArray(gs.visibleBottomCards) ? gs.visibleBottomCards : world.simBottom;
    const bottomScore = visibleBottom.reduce((s, c) => s + getCardScore(c.value), 0);
    const bottomBigJokers = visibleBottom.filter(c => c.jokerType === 'big').length;

    for (const item of topEvaluated) {
      // 复制各家手牌
      const simHands = {
        top: [...world.hands.top],
        left: [...world.hands.left],
        bottom: [...world.hands.bottom],
        right: [...world.hands.right]
      };
      let simIdleScore = situation.idleScore;
      let myTeamScoreGain = 0;
      let firstTrickWon = false;
      let lastWinnerPos = player.position;

      // 第一墩：从当前轮次接着模拟
      const rolloutCtx = {
        knownVoids: memory.knownVoids,
        bankerPosition: gs.bankerPosition || null,
        amBankerTeam: situation.amBankerTeam,
        simIdleScore,
        needForBanker: Math.max(0, 120 - simIdleScore),
        tricksLeft: (simHands[player.position] || []).length,
        bottomBigJokers,
        enhanced: useP0
      };
      const simRound1 = [...(gs.roundPlays || [])];
      const chosenCards = item.cand.cards;
      simHands[player.position] = removeCardsFromHand(simHands[player.position], chosenCards);
      simRound1.push({ position: player.position, cards: chosenCards });

      for (const pos of remainingActors) {
        const play = fastFollowPlay(simHands[pos], simRound1, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
        simHands[pos] = removeCardsFromHand(simHands[pos], play);
        simRound1.push({ position: pos, cards: play });
      }

      const w1 = findCurrentRoundWinner(simRound1, trumpSuit, currentLevel);
      const r1Score = simRound1.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
      lastWinnerPos = w1.play.position;
      const w1IsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
      if (w1IsMyTeam) {
        firstTrickWon = true;
        myTeamScoreGain += r1Score;
      } else {
        myTeamScoreGain -= r1Score;
      }
      const w1IsBankerTeam = gs.bankerPosition
        ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
        : !w1IsMyTeam;
      if (!w1IsBankerTeam) simIdleScore += r1Score;

      // 后续前瞻墩次
      let curLeader = lastWinnerPos;
      for (let t = 1; t < maxTricks; t++) {
        if ((simHands[player.position] || []).length === 0) break;
        rolloutCtx.simIdleScore = simIdleScore;
        rolloutCtx.needForBanker = Math.max(0, 120 - simIdleScore);
        rolloutCtx.tricksLeft = (simHands[player.position] || []).length;
        const leadPlay = fastLeadPlay(simHands[curLeader], trumpSuit, currentLevel, curLeader, rolloutCtx);
        if (leadPlay.length === 0) break;
        simHands[curLeader] = removeCardsFromHand(simHands[curLeader], leadPlay);

        const trick = [{ position: curLeader, cards: leadPlay }];
        const leadIdx = SEAT_TURN_ORDER.indexOf(curLeader);
        for (let off = 1; off <= 3; off++) {
          const pos = SEAT_TURN_ORDER[(leadIdx + off) % 4];
          const fPlay = fastFollowPlay(simHands[pos], trick, pos, trumpSuit, currentLevel, useV1, rolloutCtx);
          simHands[pos] = removeCardsFromHand(simHands[pos], fPlay);
          trick.push({ position: pos, cards: fPlay });
        }

        const wt = findCurrentRoundWinner(trick, trumpSuit, currentLevel);
        const tScore = trick.reduce((s, rp) => s + rp.cards.reduce((a, c) => a + getCardScore(c.value), 0), 0);
        lastWinnerPos = wt.play.position;
        const wtIsMyTeam = lastWinnerPos === player.position || isPartnerPos(player.position, lastWinnerPos);
        if (wtIsMyTeam) myTeamScoreGain += tScore;
        else myTeamScoreGain -= tScore;

        const wtIsBankerTeam = gs.bankerPosition
          ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
          : !wtIsMyTeam;
        if (!wtIsBankerTeam) simIdleScore += tScore;
        curLeader = lastWinnerPos;
      }

      let worldValue;
      const finishedAll = (simHands[player.position] || []).length === 0;
      if (finishedAll) {
        const lastIsBanker = gs.bankerPosition
          ? (lastWinnerPos === gs.bankerPosition || isPartnerPos(gs.bankerPosition, lastWinnerPos))
          : false;
        const kouDi = !lastIsBanker;
        const finalIdle = kouDi ? simIdleScore + bottomScore : simIdleScore;
        worldValue = evaluateTerminalPayoff(finalIdle, kouDi, bottomBigJokers, situation.amBankerTeam) + myTeamScoreGain * 0.35;
      } else {
        const remainMasterBonus = (simHands[player.position] || []).reduce((s, c) => {
          const p = getCardPower(c, trumpSuit, currentLevel);
          if (p >= 9000) return s + 6;
          if (p >= 7000) return s + 3.5;
          if (p >= 5000) return s + 1.5;
          return s;
        }, 0);

        // V5-B: 动态 PIMC 叶节点估值（复用外层已计算的 flags/tradeoff，避免重复计算）
        let heurVal;
        if (effUsePimcDynamic && dynamicTradeoff) {
          const scoreCoeff = 0.75 + 0.45 * clamp(0.4, 1.6, dynamicTradeoff.dynamicScoreStakes);
          const masterCoeff = lateOnlyMaxHand > 0
            ? clamp(0.65, 1.35, dynamicTradeoff.bottomProtectWeight)
            : clamp(0.5, 2.2, dynamicTradeoff.bottomProtectWeight);
          heurVal = myTeamScoreGain * scoreCoeff + remainMasterBonus * masterCoeff + (firstTrickWon ? 4 : -2);
        } else {
          heurVal = myTeamScoreGain * 1.15 + remainMasterBonus + (firstTrickWon ? 4 : -2);
        }

        if (valueModel) {
          const myPos = player.position;
          const partnerPos = getPartnerPos(myPos);
          let knownVoidOppCount = 0;
          for (const p of SEAT_TURN_ORDER) {
            if (p === myPos || p === partnerPos) continue;
            if (memory.knownVoids[p]) knownVoidOppCount += memory.knownVoids[p].size;
          }
          const isNextLeaderMyTeam = (curLeader === myPos || curLeader === partnerPos) ? 1 : 0;
          const feats = extractStateFeatures({
            hand: simHands[myPos] || [],
            trumpSuit,
            currentLevel,
            isBankerTeam: situation.amBankerTeam ? 1 : 0,
            idleScore: simIdleScore,
            remainingOutsideScore: memory.remainingOutsideScore,
            bottomBigJokers,
            knownVoidOppCount,
            isNextLeaderMyTeam
          });
          const nnVal = predictValue(feats, valueModel);
          if (valueNetAlpha >= 1.0) {
            worldValue = nnVal * 0.5 + myTeamScoreGain * 0.5;
          } else {
            worldValue = heurVal * (1 - valueNetAlpha) + (nnVal * 0.45 + myTeamScoreGain * 0.65) * valueNetAlpha;
          }
        } else {
          worldValue = heurVal;
        }
      }

      const stat = accum.get(item);
      stat.totalValue += worldValue;
      if (firstTrickWon) stat.trick1Wins++;
      stat.scoreSum += myTeamScoreGain;
      stat.count++;
    }
  }

  return { worldsUsed, scores: accum };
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
function computeVipHint(player, gs, options = {}) {
  const hand = (player && Array.isArray(player.hand)) ? player.hand : [];
  if (hand.length === 0 || !gs) {
    return { cardIds: [], strategy: 'vip', analysis: null };
  }

  const algoVersion = resolveAlgoVersion(options);
  const flags = getAlgoFlags(algoVersion);
  const { useP1, useC, useBottomVsScore, lateOnlyMaxHand } = flags;
  const W = resolveWeights(options);
  const memory = buildPublicMemory(player, gs);
  const situation = analyzeScoreSituation(player, gs, memory);
  // V5-B: 计算动态权衡（供 analysis.quadrantLabel 只读诊断使用）
  const lateActive = !lateOnlyMaxHand || hand.length <= lateOnlyMaxHand;
  const effUseBottomVsScore = useBottomVsScore && lateActive;
  const dynamicTradeoff = effUseBottomVsScore ? computeBottomVsScoreTradeoff(player, gs, memory, situation, W) : null;
  const { remainingActors } = getRemainingActors(player.position, gs.roundPlays);
  const candidates = generateCandidates(player, gs, memory, algoVersion);

  const stage90Switches = resolveStage90Flags(gs, options);
  const stage90AlgoActive = !!flags.useC; // v5 及后续版本启用；v1~v4 历史版本保持不变
  const enableStage90Tactics = stage90Switches.enableTactics && stage90AlgoActive;
  const enableStage90Pimc = stage90Switches.enablePimc && stage90AlgoActive;
  const stage90Seats = getStage90Seats(player, gs);
  let stage90Belief = null;
  let stage90Urgency = 1;
  if (enableStage90Tactics || enableStage90Pimc) {
    stage90Belief = buildStage90Belief(player, gs, memory);
    if (enableStage90Tactics && stage90Belief) {
      mergeBeliefIntoMemory(memory, stage90Belief);
      const idleScore90 = Number(gs.idleScore) || 0;
      const remainingUnseenPoints = (memory.remainingOutsideScore || 0) + (memory.tableScore || 0);
      stage90Urgency = aiTactics.calcThresholdUrgency(idleScore90, remainingUnseenPoints, options.thresholds);
    }
  }
  const stage90Eval = {
    enableTactics: enableStage90Tactics,
    enablePimc: enableStage90Pimc,
    legacyLeadBonus: stage90Switches.legacyLeadBonus,
    enableBayesian: stage90Switches.enableBayesian,
    enableEquivTt: stage90Switches.enableEquivTt,
    enableMidPimc: stage90Switches.enableMidPimc,
    enableBid: stage90Switches.enableBid,
    belief: stage90Belief,
    urgency: stage90Urgency,
    mySeat: stage90Seats.mySeat,
    bankerSeat: stage90Seats.bankerSeat
  };

  if (candidates.length === 0) {
    return { cardIds: [hand[0].id], strategy: 'vip', analysis: null };
  }

  if (flags.isNovice) {
    // novice 弱档：跳过 PIMC 与残局求解，仅按基础 stage58 启发式打分取 Top-3，按 [0.55, 0.30, 0.15] 权重伪随机选一手合法牌
    const noviceEvaluated = candidates.map(cand =>
      evaluateCandidateAnalytically(cand, player, gs, memory, situation, remainingActors, 'stage58', W)
    );
    noviceEvaluated.sort((a, b) => b.utility - a.utility);
    const topN = noviceEvaluated.slice(0, 3);
    const rng = createSeededRng(hashPublicState(player, gs, memory));
    const picked = topN[pickWeightedIndex([0.55, 0.30, 0.15].slice(0, topN.length), rng)];
    const noviceAnalysis = {
      actionLabel: picked.actionLabel,
      reason: picked.reason,
      oppBeatProb: Math.round(clamp(0, 100, picked.beatInfo.oppBeatProb * 100)),
      teamWinProb: Math.round(clamp(0, 100, picked.teamWinProb * 100)),
      trickScore: picked.totalTrickScore,
      expectedScoreGain: Math.round(picked.expectedScoreGain),
      situationMode: situation.mode,
      situationText: situation.situationText,
      canReachBanker: situation.canReachBanker,
      hasEnoughScore: situation.hasEnoughScore,
      remainingOutsideScore: memory.remainingOutsideScore,
      knownVoidHits: picked.beatInfo.knownVoidHits,
      rolloutWorlds: 0,
      isMasterCard: picked.beatInfo.isMasterCard,
      partnerNoScoreSignal: !!picked.partnerNoScoreSignal,
      lastOppHasScoreProb: Math.round(clamp(0, 100, (picked.lastOppHasScoreProb || 0) * 100)),
      partnerHasScoreProb: Math.round(clamp(0, 100, (picked.partnerHasScoreProb || 0) * 100)),
      quadrantLabel: null,
      novice: true
    };
    return {
      cardIds: picked.cand.cards.map(c => c.id),
      strategy: 'vip',
      analysis: noviceAnalysis
    };
  }

  const evaluated = candidates.map(cand =>
    evaluateCandidateAnalytically(cand, player, gs, memory, situation, remainingActors, algoVersion, W, null, stage90Eval)
  );
  evaluated.sort((a, b) => b.utility - a.utility);

  // 线上/调用方思考预算（VIP 18ms、机器人 8ms、基准可传更大值），供 PIMC 与旧残局逻辑共用
  const maxThinkBudget = Number.isFinite(Number(options && options.maxThinkMs)) ? Number(options.maxThinkMs) : MAX_THINK_MS;
  const telemetry = (options && options._telemetry) || (gs && gs._telemetry) || null;

  // Stage 90/91 残局 PIMC：hand<=8（7~8 手扩深）且 enablePimc 时先尝试新求解器；null 时回退既有残局逻辑
  let stage90PimcResult = null;
  let stage90PimcMode = null;
  const lagRaw = gs.eventLoopLagMs !== undefined
    ? gs.eventLoopLagMs
    : (options.eventLoopLagMs !== undefined ? options.eventLoopLagMs : 0);
  if (enableStage90Pimc && hand.length <= aiPimc.PIMC_MAX_HAND && evaluated.length >= 2 && stage90Belief) {
    const topWrappers = evaluated.slice(0, aiPimc.PIMC_MAX_CANDIDATES).map(item => ({
      cards: item.cand.cards,
      utility: item.utility,
      evalItem: item
    }));
    if (topWrappers.length >= 2) {
      const pimcRes = aiPimc.solvePimc({
        mySeat: stage90Seats.mySeat,
        bankerSeat: stage90Seats.bankerSeat,
        hand,
        legalPlays: topWrappers,
        belief: stage90Belief,
        handCounts: stage90Belief.handCounts,
        // 审计修复⑤：底牌公开（含大王）时 belief.bottomCount=0，不能再用 || 6 兜底（会把已知底牌当成未知池）
        bottomCount: Number.isFinite(Number(stage90Belief.bottomCount))
          ? Math.max(0, Math.floor(Number(stage90Belief.bottomCount)))
          : 6,
        knownBottomPoints: stage90Belief.publicBottom ? stage90Belief.publicBottomPoints : undefined,
        currentTrick: canonicalCurrentTrick(gs.roundPlays).map(p => ({ seat: p.seat, cards: p.cards })),
        trumpSuit: gs.trumpSuit,
        trumpRank: gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : gs.currentLevel,
        baseIdleScore: Number(gs.idleScore) || 0,
        eventLoopLagMs: lagRaw,
        maxThinkMs: maxThinkBudget,
        enablePimc: enableStage90Pimc,
        enableBayesian: stage90Switches.enableBayesian,
        enableEquivTt: stage90Switches.enableEquivTt,
        _telemetry: telemetry,
        lastTrickMult: aiPimc.LAST_TRICK_BOTTOM_MULT
      });
      if (pimcRes && pimcRes.chosen && pimcRes.chosen.evalItem && pimcRes.worldsUsed >= 2) {
        stage90PimcResult = pimcRes;
        stage90PimcMode = 'endgame';
      }
    }
  }
  // Stage 91 中局 2-Trick 截断加权 PIMC：9<=hand<=16 && legalPlays>=2 && enableMidPimc!==false && lag<30ms
  // 融合方式（有界校正）：以启发式效用为主，mid PIMC RobustScore 均值中心化归一后按幅度 MID_PIMC_BLEND_AMP 回调效用，再由主流程排序选择
  const MID_PIMC_BLEND_AMP = 2;
  if (!stage90PimcResult && enableStage90Pimc && stage90Switches.enableMidPimc
    && hand.length >= aiPimc.MID_PIMC.HAND_MIN && hand.length <= aiPimc.MID_PIMC.HAND_MAX
    && evaluated.length >= 2 && stage90Belief) {
    const midWrappers = evaluated.slice(0, aiPimc.MID_PIMC.TOP_K).map(item => ({
      cards: item.cand.cards,
      utility: item.utility,
      evalItem: item
    }));
    if (midWrappers.length >= 2) {
      const midRes = aiPimc.solveMidPimc({
        mySeat: stage90Seats.mySeat,
        bankerSeat: stage90Seats.bankerSeat,
        hand,
        legalPlays: midWrappers,
        belief: stage90Belief,
        handCounts: stage90Belief.handCounts,
        bottomCount: Number.isFinite(Number(stage90Belief.bottomCount))
          ? Math.max(0, Math.floor(Number(stage90Belief.bottomCount)))
          : 6,
        currentTrick: canonicalCurrentTrick(gs.roundPlays).map(p => ({ seat: p.seat, cards: p.cards })),
        trumpSuit: gs.trumpSuit,
        trumpRank: gs.trumpRank !== undefined && gs.trumpRank !== null ? gs.trumpRank : gs.currentLevel,
        baseIdleScore: Number(gs.idleScore) || 0,
        eventLoopLagMs: lagRaw,
        maxThinkMs: maxThinkBudget,
        enableMidPimc: stage90Switches.enableMidPimc,
        enableBayesian: stage90Switches.enableBayesian,
        _telemetry: telemetry,
        lastTrickMult: aiPimc.LAST_TRICK_BOTTOM_MULT
      });
      if (midRes && midRes.chosen && Array.isArray(midRes.candidates) && midRes.worldsUsed >= 2) {
        const midCands = midRes.candidates.filter(c => c && c.item && c.item.evalItem && Number.isFinite(c.score));
        if (midCands.length >= 2) {
          let sum = 0;
          for (const c of midCands) sum += c.score;
          const meanScore = sum / midCands.length;
          let maxAbs = 0;
          for (const c of midCands) maxAbs = Math.max(maxAbs, Math.abs(c.score - meanScore));
          if (maxAbs > 1e-6) {
            const optBlend = Number(options && options.midPimcBlend);
            const blendAmp = Number.isFinite(optBlend) ? optBlend : MID_PIMC_BLEND_AMP;
            for (const c of midCands) {
              const centered = (c.score - meanScore) / maxAbs;
              c.item.evalItem.utility += centered * blendAmp;
            }
            evaluated.sort((a, b) => b.utility - a.utility);
            stage90PimcMode = 'mid';
          }
        }
      }
    }
  }

  // P1：残局确定性求解器（hand<=3 常规触发；useC 时 hand=4 且 unknown<=12 也触发；v5-e5 按 endgameMaxHand/endgameUnknownCap 扩容）
  const endgameMaxHand = Number(flags.endgameMaxHand) > 0 ? Number(flags.endgameMaxHand) : 0;
  const endgameUnknownCap = Number(flags.endgameUnknownCap) > 0 ? Number(flags.endgameUnknownCap) : 0;
  const endgameTrigger = useP1 && evaluated.length > 1 && (
    endgameMaxHand > 0
      ? (hand.length <= endgameMaxHand && memory.unknownCards.length <= (endgameUnknownCap || hand.length * 3 + 6))
      : ((hand.length <= 3 && memory.unknownCards.length <= hand.length * 3 + 6) ||
         (useC && hand.length === 4 && memory.unknownCards.length <= 12))
  );
  const endgameSol = (!stage90PimcResult && endgameTrigger)
    ? solveEndgame(evaluated, player, gs, memory, situation, remainingActors, options)
    : null;

  let topForRollout;
  let pimc;
  let best = evaluated[0];
  let bestCombined = -Infinity;

  if (stage90PimcResult && stage90PimcResult.chosen && stage90PimcResult.chosen.evalItem) {
    topForRollout = evaluated;
    best = stage90PimcResult.chosen.evalItem;
    // PIMC 分支不单独统计首墩胜率；用启发式候选的 teamWinProb 估计填充，避免 analysis.teamWinProb 恒为 0%
    const winProbEstimate = clamp(0, 1, Number(best.teamWinProb) || 0);
    let estimatedWinCount = Math.round(winProbEstimate * stage90PimcResult.worldsUsed);
    if (winProbEstimate > 0 && estimatedWinCount === 0) estimatedWinCount = 1;
    pimc = {
      worldsUsed: stage90PimcResult.worldsUsed,
      scores: new Map([[best, {
        totalValue: best.utility * stage90PimcResult.worldsUsed,
        trick1Wins: estimatedWinCount,
        scoreSum: 0,
        count: stage90PimcResult.worldsUsed
      }]])
    };
  } else if (endgameSol && endgameSol.worldsUsed > 0) {
    topForRollout = evaluated;
    pimc = { worldsUsed: endgameSol.worldsUsed, scores: endgameSol.scores };
    best = endgameSol.best;
  } else {
    // 触发约束蒙特卡洛前瞻推演（PIMC）：首出按战术类别多样性保留代表性候选
    const candLimit = (hand.length <= 6 && maxThinkBudget > 12) ? 8 : MAX_ROLLOUT_CANDIDATES;
    topForRollout = selectRolloutCandidates(evaluated, player, memory, gs, candLimit);
    pimc = runPimcRollout(topForRollout, player, gs, memory, situation, remainingActors, options);

    const isEndgame = hand.length <= 6;
    const isConsistentEndgame = isEndgame && memory.unknownCards.length <= (hand.length * 3 + 14);
    const rawRolloutWeight = pimc.worldsUsed > 0 ? (isConsistentEndgame ? W.rolloutWeightEnd : (isEndgame ? 0 : W.rolloutWeightMid)) : 0;
    const rolloutWeight = pimc.worldsUsed < 3 ? rawRolloutWeight * 0.35 : rawRolloutWeight;

    if (pimc.worldsUsed > 0 && rolloutWeight > 0) {
      // 均值中心化 + 尺度对齐增量，避免不同量纲线性混合或未推演候选越级
      let sumUtil = 0;
      let sumRollout = 0;
      let rolledCount = 0;
      for (const item of topForRollout) {
        const st = pimc.scores.get(item);
        if (st && st.count > 0) {
          sumUtil += item.utility;
          sumRollout += st.totalValue / st.count;
          rolledCount++;
        }
      }
      const meanUtil = rolledCount > 0 ? sumUtil / rolledCount : 0;
      const meanRollout = rolledCount > 0 ? sumRollout / rolledCount : 0;
      const rolloutScale = isConsistentEndgame ? 0.55 : 0.75;

      for (const item of topForRollout) {
        let combined = item.utility;
        const st = pimc.scores.get(item);
        if (st && st.count > 0) {
          const avgRollout = st.totalValue / st.count;
          const alignedRollout = meanUtil + clamp(-45, 45, (avgRollout - meanRollout) * rolloutScale);
          combined = item.utility * (1 - rolloutWeight) + alignedRollout * rolloutWeight;
        }
        if (combined > bestCombined) {
          bestCombined = combined;
          best = item;
        }
      }
    }
  }

  const stBest = pimc.scores.get(best);
  const oppBeatPct = Math.round(clamp(0, 100, best.beatInfo.oppBeatProb * 100));
  const simWinPct = (stBest && stBest.count > 0)
    ? Math.round(clamp(0, 100, (stBest.trick1Wins / stBest.count) * 100))
    : Math.round(clamp(0, 100, best.teamWinProb * 100));

  const analysis = {
    actionLabel: best.actionLabel,
    reason: best.reason,
    oppBeatProb: oppBeatPct,
    teamWinProb: simWinPct,
    trickScore: best.totalTrickScore,
    expectedScoreGain: Math.round(best.expectedScoreGain),
    situationMode: situation.mode,
    situationText: situation.situationText,
    canReachBanker: situation.canReachBanker,
    hasEnoughScore: situation.hasEnoughScore,
    remainingOutsideScore: memory.remainingOutsideScore,
    knownVoidHits: best.beatInfo.knownVoidHits,
    rolloutWorlds: pimc.worldsUsed,
    pimcMode: stage90PimcMode,
    isMasterCard: best.beatInfo.isMasterCard,
    partnerNoScoreSignal: !!best.partnerNoScoreSignal,
    lastOppHasScoreProb: Math.round(clamp(0, 100, (best.lastOppHasScoreProb || 0) * 100)),
    partnerHasScoreProb: Math.round(clamp(0, 100, (best.partnerHasScoreProb || 0) * 100)),
    // V5-B 只读诊断字段：象限标签（不参与任何决策）
    quadrantLabel: dynamicTradeoff ? dynamicTradeoff.quadrantLabel : null
  };

  return {
    cardIds: best.cand.cards.map(c => c.id),
    strategy: 'vip',
    analysis
  };
}

module.exports = {
  ALGO_REGISTRY,
  SEAT_TURN_ORDER,
  isPartnerPlay,
  findCurrentRoundWinner,
  canBeatWinner,
  getEffectiveSuit,
  compareSingleCard,
  comparePlay,
  strictlyBeats,
  inferVoidSuits,
  buildRemainingCardTracker,
  groupIdenticalCards,
  listSameTypeCandidates,
  buildPublicMemory,
  analyzeScoreSituation,
  computeBottomVsScoreTradeoff,
  evaluateTerminalPayoff,
  estimateBeatProbability,
  countGuaranteedTricks,
  solveEndgame,
  computeVipHint,
  resolveStage90Flags,
  DEFAULT_AI_FLAGS,
  DEFAULT_V5_WEIGHTS,
  resolveWeights
};
