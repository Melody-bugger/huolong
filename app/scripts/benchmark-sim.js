/**
 * 攉龙 AI 基准测试核心模拟引擎（发牌、单局/Lockstep 模拟、复式单腿模拟与多线程执行）
 * 由 benchmark-huolong-ai.js 与 benchmark-worker.js 共同引用。
 */
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const {
  SUITS,
  LEVEL_ORDER,
  createDeck,
  isMainCard,
  getCardScore,
  getPlayType
} = require('../games/huolong/rules');
const { getAutoBuryCards, getHintCards } = require('../games/huolong/bot');
const aiTactics = require('../games/huolong/ai-tactics');
const {
  SEAT_TURN_ORDER,
  findCurrentRoundWinner,
  evaluateTerminalPayoff,
  buildPublicMemory,
  analyzeScoreSituation,
  computeBottomVsScoreTradeoff,
  resolveWeights,
  ALGO_REGISTRY,
  DEFAULT_AI_FLAGS
} = require('../games/huolong/hint-ai');

const VALID_QUADRANT_LABELS = ['blowout', 'specialGiveUp', 'q1', 'q2', 'q3'];
const QUADRANT_LABEL_SET = new Set(VALID_QUADRANT_LABELS);
const BUCKET_LABEL_ORDER = ['q1', 'q2', 'q3', 'specialGiveUp', 'blowout', 'none'];
const BIG_LOSS_THRESHOLD = -40;
const EXTREME_LOSS_THRESHOLD = -60;
const DUPLEX_BANKER_POSITION = 'top';
const DUPLEX_BANKER_SEAT = SEAT_TURN_ORDER.indexOf(DUPLEX_BANKER_POSITION);
// 与 ai-tactics.js evaluateBidOrCounter / bot.js shouldBotDeclareJoker 真实亮主/反主动作白名单一致
const VALID_BID_ACTIONS = new Set(['bid', 'counter', 'strengthen']);
const VALID_TRUMP_SUITS = new Set(['spade', 'heart', 'diamond', 'club']);

const ALL_OFF_AI_FLAGS = Object.freeze({
  nnAdvisor: false,
  nnAdvisorV2: false,
  nnAdvisorV3: false,
  deepNnAdvisor: false,
  deepSearchEngine: false,
  deepSearchLeafValue: false,
  deepBottomMaster: false,
  deepSearchV2: false,
  smartSimV3: false,
  deepPriorS129: false,
  enableTactics: false,
  tacticsBottom: false,
  tacticsBottomOptimizer: false,
  tacticsBottomSafeGuard: false,
  tacticsMultiFollowFix: false,
  tacticsBid: false,
  tacticsLeadThrow: false,
  tacticsSmartLead: false,
  tacticsSafeLead: false,
  tacticsFollowRuff: false,
  tacticsTempoGuard: false,
  tacticsThreshold: false,
  tacticsEndgameHeur: false,
  enablePimc: false,
  fastEndgameSolver: false,
  fastRolloutEngine: false,
  fastRolloutLeafValue: false,
  fastBottomSearch: false,
  midEndgameSearch: false,
  enableBayesian: false,
  enableEquivTt: false,
  enableMidPimc: false,
  enableBid: false,
  enablePointDefense: false,
  pointDefense: false,
  // legacyLeadBonus=true 属旧基线固有语义（非遗漏关闭），用于与生产 resolveStage90Flags 基线口径保持一致
  legacyLeadBonus: true
});

function buildProductionEvalFlags(overrides = {}) {
  return {
    nnAdvisor: DEFAULT_AI_FLAGS.nnAdvisor === true,
    nnAdvisorV2: DEFAULT_AI_FLAGS.nnAdvisorV2 === true,
    nnAdvisorV3: DEFAULT_AI_FLAGS.nnAdvisorV3 === true,
    deepNnAdvisor: DEFAULT_AI_FLAGS.deepNnAdvisor === true,
    deepSearchEngine: DEFAULT_AI_FLAGS.deepSearchEngine === true,
    deepSearchLeafValue: DEFAULT_AI_FLAGS.deepSearchLeafValue === true,
    deepBottomMaster: DEFAULT_AI_FLAGS.deepBottomMaster === true,
    deepSearchV2: DEFAULT_AI_FLAGS.deepSearchV2 === true,
    smartSimV3: DEFAULT_AI_FLAGS.smartSimV3 === true,
    deepPriorS129: DEFAULT_AI_FLAGS.deepPriorS129 === true,
    fastEndgameSolver: DEFAULT_AI_FLAGS.fastEndgameSolver === true,
    fastRolloutEngine: DEFAULT_AI_FLAGS.fastRolloutEngine === true,
    fastRolloutLeafValue: DEFAULT_AI_FLAGS.fastRolloutLeafValue === true,
    fastBottomSearch: DEFAULT_AI_FLAGS.fastBottomSearch === true,
    midEndgameSearch: DEFAULT_AI_FLAGS.midEndgameSearch === true,
    enableTactics: DEFAULT_AI_FLAGS.tactics !== false,
    tacticsBottom: DEFAULT_AI_FLAGS.tacticsBottom !== false,
    tacticsBottomOptimizer: DEFAULT_AI_FLAGS.tacticsBottomOptimizer !== false,
    tacticsBottomSafeGuard: DEFAULT_AI_FLAGS.tacticsBottomSafeGuard !== false,
    tacticsMultiFollowFix: DEFAULT_AI_FLAGS.tacticsMultiFollowFix !== false,
    tacticsBid: DEFAULT_AI_FLAGS.tacticsBid !== false,
    tacticsLeadThrow: DEFAULT_AI_FLAGS.tacticsLeadThrow !== false,
    tacticsSmartLead: DEFAULT_AI_FLAGS.tacticsSmartLead !== false,
    tacticsSafeLead: DEFAULT_AI_FLAGS.tacticsSafeLead !== false,
    tacticsFollowRuff: DEFAULT_AI_FLAGS.tacticsFollowRuff !== false,
    tacticsTempoGuard: DEFAULT_AI_FLAGS.tacticsTempoGuard === true,
    tacticsThreshold: DEFAULT_AI_FLAGS.tacticsThreshold !== false,
    tacticsEndgameHeur: DEFAULT_AI_FLAGS.tacticsEndgameHeur !== false,
    enableBid: DEFAULT_AI_FLAGS.bid !== false,
    enableBayesian: DEFAULT_AI_FLAGS.bayesian !== false,
    enableEquivTt: DEFAULT_AI_FLAGS.equivTt !== false,
    enablePimc: DEFAULT_AI_FLAGS.endgamePimc !== false,
    enableMidPimc: DEFAULT_AI_FLAGS.midPimc !== false,
    enablePointDefense: DEFAULT_AI_FLAGS.pointDefense !== false,
    legacyLeadBonus: true,
    ...overrides
  };
}

function validateAndSortPairResults(results, expectedPairs) {
  if (!Array.isArray(results)) {
    throw new Error('worker 结果不是数组');
  }
  if (results.length !== expectedPairs) {
    throw new Error(`pair 结果数量不完整：期望 ${expectedPairs}，实际 ${results.length}`);
  }
  const seen = new Set();
  for (const r of results) {
    if (!r || !Number.isInteger(r.pairIdx) || r.pairIdx < 0 || r.pairIdx >= expectedPairs) {
      throw new Error(`存在非法 pairIdx: ${r ? r.pairIdx : r}（期望 0..${expectedPairs - 1}）`);
    }
    if (seen.has(r.pairIdx)) {
      throw new Error(`存在重复 pairIdx: ${r.pairIdx}`);
    }
    seen.add(r.pairIdx);
  }
  if (seen.size !== expectedPairs) {
    throw new Error(`pairIdx 覆盖不完整：唯一数 ${seen.size} !== 期望 ${expectedPairs}`);
  }
  return [...results].sort((a, b) => a.pairIdx - b.pairIdx);
}

function assertFiniteP99(value, label) {
  if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`非有限 P99 (${label}): ${String(value)}`);
  }
  return value;
}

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

function derivePairSeed(masterSeed, pairIdx) {
  let h = ((masterSeed >>> 0) ^ Math.imul((pairIdx + 1) >>> 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function seededShuffle(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildDealFromDeck(deck, pairIdx, trumpSuit, currentLevel) {
  // 按 SEAT_TURN_ORDER ['top', 'left', 'bottom', 'right'] 依次切分 39 张手牌
  const baseHands = {
    top: deck.slice(0, 39),
    left: deck.slice(39, 78),
    bottom: deck.slice(78, 117),
    right: deck.slice(117, 156)
  };
  const rawBottom = deck.slice(156, 162);
  // 庄家（top）使用统一智能扣底，确保双方在同一手牌起点对抗
  const buryPool = [...baseHands.top, ...rawBottom];
  // 基准发牌夹具固定走旧埋底逻辑（enableTactics:false），不随 bot 埋底策略演进漂移
  const buriedIds = new Set(getAutoBuryCards({ hand: buryPool }, { trumpSuit, currentLevel, enableTactics: false }));
  const buriedCards = buryPool.filter(c => buriedIds.has(c.id));
  const bankerHand = buryPool.filter(c => !buriedIds.has(c.id));
  const bottomBigJokers = buriedCards.filter(c => c.jokerType === 'big').length;
  return {
    id: pairIdx + 1,
    trumpSuit,
    currentLevel,
    hands: {
      top: bankerHand,
      left: baseHands.left,
      bottom: baseHands.bottom,
      right: baseHands.right
    },
    bottomCards: buriedCards,
    bottomBigJokers
  };
}

function generateDeals(count, seedOffset = 0, baseSeed = 20261218) {
  const deals = [];
  for (let i = 0; i < count; i++) {
    const rng = createSeededRng(baseSeed + (i + seedOffset) * 7919);
    const deck = seededShuffle(createDeck(), rng);
    const trumpSuit = SUITS[i % SUITS.length];
    const currentLevel = LEVEL_ORDER[(i * 3) % LEVEL_ORDER.length];
    deals.push(buildDealFromDeck(deck, i + seedOffset, trumpSuit, currentLevel));
  }
  return deals;
}

// Stage 92：复式基准每副牌由 pairIdx 独立派生局部种子，单核与多核逐字节一致
function generateDuplexDeal(pairIdx, masterSeed) {
  const rng = createSeededRng(derivePairSeed(masterSeed, pairIdx));
  const deck = seededShuffle(createDeck(), rng);
  const trumpSuit = SUITS[pairIdx % SUITS.length];
  const currentLevel = LEVEL_ORDER[(pairIdx * 3) % LEVEL_ORDER.length];
  return buildDealFromDeck(deck, pairIdx, trumpSuit, currentLevel);
}

function getDealBottomBigJokers(deal) {
  return deal.bottomBigJokers ?? deal.bottomCards.filter(c => c.jokerType === 'big').length;
}

function cloneDealForLeg(deal) {
  return {
    ...deal,
    hands: {
      top: [...deal.hands.top],
      left: [...deal.hands.left],
      bottom: [...deal.hands.bottom],
      right: [...deal.hands.right]
    },
    bottomCards: [...(deal.bottomCards || [])]
  };
}

function createEmptyQuadrantCounts() {
  return { blowout: 0, specialGiveUp: 0, q1: 0, q2: 0, q3: 0 };
}

function createEmptyBlowoutStats() {
  return {
    banker: { early: 0, mid: 0, late: 0 },
    idle: { early: 0, mid: 0, late: 0 }
  };
}

function createEmptyNearMiss() {
  return { idleBankerZeroAndNoHandScore: 0, bankerIdleZeroLate: 0 };
}

function createLegTrace() {
  return {
    quadrantDecisionCounts: createEmptyQuadrantCounts(),
    blowoutStats: createEmptyBlowoutStats(),
    blowoutNearMiss: createEmptyNearMiss()
  };
}

function createDealState(deal) {
  return {
    hands: {
      top: [...deal.hands.top],
      left: [...deal.hands.left],
      bottom: [...deal.hands.bottom],
      right: [...deal.hands.right]
    },
    playedHistory: [],
    roundPlays: [],
    idleScore: 0,
    bankerScore: 0,
    leaderIdx: 0,
    lastWinnerPos: 'top',
    trick: 0,
    off: 0
  };
}

function cloneDealState(state) {
  return {
    hands: {
      top: [...state.hands.top],
      left: [...state.hands.left],
      bottom: [...state.hands.bottom],
      right: [...state.hands.right]
    },
    playedHistory: [...state.playedHistory],
    roundPlays: [...state.roundPlays],
    idleScore: state.idleScore,
    bankerScore: state.bankerScore,
    leaderIdx: state.leaderIdx,
    lastWinnerPos: state.lastWinnerPos,
    trick: state.trick,
    off: state.off
  };
}

function buildDecisionSnapshot(deal, state, pos) {
  const bottomBigJokers = getDealBottomBigJokers(deal);
  const bankerPosition = 'top';
  const canSeeBottom = pos === bankerPosition || bottomBigJokers > 0;
  const gs = {
    trumpSuit: deal.trumpSuit,
    currentLevel: deal.currentLevel,
    bankerPosition,
    roundPlays: state.roundPlays,
    playedHistory: state.playedHistory,
    idleScore: state.idleScore,
    handCounts: {
      top: state.hands.top.length,
      left: state.hands.left.length,
      bottom: state.hands.bottom.length,
      right: state.hands.right.length
    },
    visibleBottomCards: canSeeBottom ? deal.bottomCards : null,
    bottomBigJokers: canSeeBottom ? bottomBigJokers : 0,
    // legacy 默认基准隔离 Stage90（旧版本链与 HEAD 逐项一致）；Stage90 走 --pairs 复式对齐模式
    enableTactics: false,
    enablePimc: false
  };
  const player = {
    position: pos,
    hand: state.hands[pos]
  };
  return { gs, player };
}

function callAlgoHint(algo, player, gs, hintOpts) {
  const isVip = algo !== 'basic';
  const opts = {
    isVip,
    algoVersion: isVip ? algo : undefined,
    worldCount: hintOpts.worldCount ?? 8,
    maxThinkMs: hintOpts.maxThinkMs ?? 500,
    weights: algo === 'v5-custom' ? (hintOpts.weights || null) : null
  };
  if (hintOpts.enableTactics !== undefined) opts.enableTactics = hintOpts.enableTactics;
  if (hintOpts.nnAdvisor !== undefined) opts.nnAdvisor = hintOpts.nnAdvisor;
  if (hintOpts.nnAdvisorV2 !== undefined) opts.nnAdvisorV2 = hintOpts.nnAdvisorV2;
  if (hintOpts.nnAdvisorV3 !== undefined) opts.nnAdvisorV3 = hintOpts.nnAdvisorV3;
  if (hintOpts.deepNnAdvisor !== undefined) opts.deepNnAdvisor = hintOpts.deepNnAdvisor;
  if (hintOpts.deepSearchEngine !== undefined) opts.deepSearchEngine = hintOpts.deepSearchEngine;
  if (hintOpts.deepSearchLeafValue !== undefined) opts.deepSearchLeafValue = hintOpts.deepSearchLeafValue;
  if (hintOpts.deepBottomMaster !== undefined) opts.deepBottomMaster = hintOpts.deepBottomMaster;
  if (hintOpts.deepSearchV2 !== undefined) opts.deepSearchV2 = hintOpts.deepSearchV2;
  if (hintOpts.smartSimV3 !== undefined) opts.smartSimV3 = hintOpts.smartSimV3;
  if (hintOpts.deepPriorS129 !== undefined) opts.deepPriorS129 = hintOpts.deepPriorS129;
  if (hintOpts.aiFlags !== undefined) opts.aiFlags = hintOpts.aiFlags;
  if (hintOpts.enablePimc !== undefined) opts.enablePimc = hintOpts.enablePimc;
  if (hintOpts.enableBayesian !== undefined) opts.enableBayesian = hintOpts.enableBayesian;
  if (hintOpts.enableEquivTt !== undefined) opts.enableEquivTt = hintOpts.enableEquivTt;
  if (hintOpts.enableMidPimc !== undefined) opts.enableMidPimc = hintOpts.enableMidPimc;
  if (hintOpts.enableBid !== undefined) opts.enableBid = hintOpts.enableBid;
  if (hintOpts.enablePointDefense !== undefined) opts.enablePointDefense = hintOpts.enablePointDefense;
  if (hintOpts.pointDefense !== undefined) opts.pointDefense = hintOpts.pointDefense;
  if (hintOpts.legacyLeadBonus !== undefined) opts.legacyLeadBonus = hintOpts.legacyLeadBonus;
  if (hintOpts._telemetry) opts._telemetry = hintOpts._telemetry;
  return getHintCards(player, gs, opts);
}

function selectPlayedCards(hand, res) {
  const idSet = new Set(res.cardIds);
  const played = hand.filter(c => idSet.has(c.id));
  if (played.length === 0 && hand.length > 0) {
    played.push(hand[0]);
  }
  return played;
}

function applyPlayedCards(deal, state, seatIdx, pos, played) {
  const playedSet = new Set(played.map(c => c.id));
  state.hands[pos] = state.hands[pos].filter(c => !playedSet.has(c.id));

  state.roundPlays.push({ position: pos, cards: played });
  const leadCard = (state.roundPlays[0] && state.roundPlays[0].cards && state.roundPlays[0].cards[0]) || played[0];
  const leadIsMain = isMainCard(leadCard, deal.trumpSuit, deal.currentLevel);
  state.playedHistory.push({
    playerIndex: seatIdx,
    position: pos,
    leadSuit: leadIsMain ? '__main__' : leadCard.suit,
    leadIsMain,
    leadCount: state.roundPlays[0].cards.length,
    cards: played
  });
}

function advanceTrickIfComplete(deal, state) {
  if (state.off < 3) {
    state.off++;
    return;
  }
  const winner = findCurrentRoundWinner(state.roundPlays, deal.trumpSuit, deal.currentLevel);
  state.lastWinnerPos = winner.play.position;
  state.leaderIdx = SEAT_TURN_ORDER.indexOf(state.lastWinnerPos);
  const trickScore = state.roundPlays.reduce(
    (sum, rp) => sum + rp.cards.reduce((s, c) => s + getCardScore(c.value), 0),
    0
  );
  if (state.lastWinnerPos === 'left' || state.lastWinnerPos === 'right') {
    state.idleScore += trickScore;
  } else {
    state.bankerScore += trickScore;
  }
  state.roundPlays = [];
  state.off = 0;
  state.trick++;
}

function finalizeDeal(deal, state) {
  const bottomBigJokers = getDealBottomBigJokers(deal);
  const lastIsBanker = state.lastWinnerPos === 'top' || state.lastWinnerPos === 'bottom';
  const kouDi = !lastIsBanker;
  const bottomScore = deal.bottomCards.reduce((s, c) => s + getCardScore(c.value), 0);
  const finalIdleScore = kouDi ? state.idleScore + bottomScore : state.idleScore;
  return {
    finalIdleScore,
    kouDi,
    bankerPayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, true),
    idlePayoff: evaluateTerminalPayoff(finalIdleScore, kouDi, bottomBigJokers, false)
  };
}

function recordQuadrantTrace(trace, state, pos, isBankerTeam, res) {
  const hand = state.hands[pos];
  const qlabel = res && res.analysis ? res.analysis.quadrantLabel : null;
  if (qlabel && trace.quadrantDecisionCounts[qlabel] !== undefined) {
    trace.quadrantDecisionCounts[qlabel]++;
    if (qlabel === 'blowout') {
      const segment = hand.length >= 26 ? 'early' : (hand.length >= 13 ? 'mid' : 'late');
      if (isBankerTeam) {
        trace.blowoutStats.banker[segment]++;
      } else {
        trace.blowoutStats.idle[segment]++;
      }
    }
  }
  const myHandScore = hand.reduce((s, c) => s + getCardScore(c.value), 0);
  if (!isBankerTeam) {
    if (state.bankerScore === 0 && myHandScore === 0) {
      trace.blowoutNearMiss.idleBankerZeroAndNoHandScore++;
    }
  } else if (state.idleScore === 0 && hand.length <= 12) {
    trace.blowoutNearMiss.bankerIdleZeroLate++;
  }
}

function playFromState(deal, state, algoForSeat, hintOpts, onDecision) {
  while (state.trick < 39) {
    if (state.off === 0 && state.hands[SEAT_TURN_ORDER[state.leaderIdx]].length === 0) break;
    const seatIdx = (state.leaderIdx + state.off) % 4;
    const pos = SEAT_TURN_ORDER[seatIdx];
    const isBankerTeam = pos === 'top' || pos === 'bottom';
    const algo = algoForSeat(pos, isBankerTeam);
    const { gs, player } = buildDecisionSnapshot(deal, state, pos);
    const res = callAlgoHint(algo, player, gs, hintOpts);
    if (onDecision) {
      onDecision({ state, pos, seatIdx, isBankerTeam, algo, res });
    }
    const played = selectPlayedCards(state.hands[pos], res);
    applyPlayedCards(deal, state, seatIdx, pos, played);
    advanceTrickIfComplete(deal, state);
  }
}

function playSingleDeal(deal, bankerAlgo, idleAlgo, hintOpts = {}) {
  const state = createDealState(deal);
  const trace = createLegTrace();
  const onDecision = (ctx) => {
    recordQuadrantTrace(trace, ctx.state, ctx.pos, ctx.isBankerTeam, ctx.res);
  };
  playFromState(
    deal,
    state,
    (pos, isBankerTeam) => (isBankerTeam ? bankerAlgo : idleAlgo),
    hintOpts,
    onDecision
  );
  const fin = finalizeDeal(deal, state);
  return {
    finalIdleScore: fin.finalIdleScore,
    kouDi: fin.kouDi,
    bankerPayoff: fin.bankerPayoff,
    idlePayoff: fin.idlePayoff,
    quadrantDecisionCounts: trace.quadrantDecisionCounts,
    blowoutStats: trace.blowoutStats,
    blowoutNearMiss: trace.blowoutNearMiss
  };
}

function normalizeCardIds(ids) {
  return (Array.isArray(ids) ? ids : []).map(String).sort();
}

function cardIdSetsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function resolveDivergenceLabel(candidateAlgo, candRes) {
  const label = candRes && candRes.analysis ? candRes.analysis.quadrantLabel : null;
  const registryEntry = ALGO_REGISTRY[String(candidateAlgo || '').toLowerCase()];
  if (registryEntry && registryEntry.useBottomVsScore) {
    if (!QUADRANT_LABEL_SET.has(label)) {
      throw new Error(`V5-B 候选 ${candidateAlgo} 的分歧点缺少合法 quadrantLabel（实际=${String(label)}）`);
    }
    return label;
  }
  return QUADRANT_LABEL_SET.has(label) ? label : 'none';
}

function computeDivergenceTradeoff(player, gs) {
  const memory = buildPublicMemory(player, gs);
  const situation = analyzeScoreSituation(player, gs, memory);
  const tradeoff = computeBottomVsScoreTradeoff(player, gs, memory, situation, resolveWeights({}));
  return {
    idleReach120Prob: tradeoff.idleReach120Prob,
    keepBottomProb: tradeoff.keepBottomProb,
    bottomValueFactor: tradeoff.bottomValueFactor,
    dynamicScoreStakes: tradeoff.dynamicScoreStakes,
    bottomProtectWeight: tradeoff.bottomProtectWeight
  };
}

function playLockstepComparison(deal, candidateAlgo, baselineAlgo, candidateIsBanker, hintOpts = {}) {
  const lockstepOpts = {
    ...hintOpts,
    worldCount: hintOpts.worldCount ?? 8,
    maxThinkMs: Number.MAX_SAFE_INTEGER
  };
  const candidateOnBankerTeam = Boolean(candidateIsBanker);
  const isCandidateControlled = (isBankerTeam) => isBankerTeam === candidateOnBankerTeam;
  const trace = createLegTrace();
  const onDecision = (ctx) => {
    recordQuadrantTrace(trace, ctx.state, ctx.pos, ctx.isBankerTeam, ctx.res);
  };
  const state = createDealState(deal);

  while (state.trick < 39) {
    if (state.off === 0 && state.hands[SEAT_TURN_ORDER[state.leaderIdx]].length === 0) break;
    const seatIdx = (state.leaderIdx + state.off) % 4;
    const pos = SEAT_TURN_ORDER[seatIdx];
    const isBankerTeam = pos === 'top' || pos === 'bottom';
    const { gs, player } = buildDecisionSnapshot(deal, state, pos);

    if (!isCandidateControlled(isBankerTeam)) {
      const res = callAlgoHint(baselineAlgo, player, gs, lockstepOpts);
      onDecision({ state, pos, seatIdx, isBankerTeam, res });
      const played = selectPlayedCards(state.hands[pos], res);
      applyPlayedCards(deal, state, seatIdx, pos, played);
      advanceTrickIfComplete(deal, state);
      continue;
    }

    const candRes = callAlgoHint(candidateAlgo, player, gs, lockstepOpts);
    const baseRes = callAlgoHint(baselineAlgo, player, gs, lockstepOpts);
    const candIds = normalizeCardIds(candRes.cardIds);
    const baseIds = normalizeCardIds(baseRes.cardIds);

    if (cardIdSetsEqual(candIds, baseIds)) {
      onDecision({ state, pos, seatIdx, isBankerTeam, res: candRes });
      const played = selectPlayedCards(state.hands[pos], candRes);
      applyPlayedCards(deal, state, seatIdx, pos, played);
      advanceTrickIfComplete(deal, state);
      continue;
    }

    const quadrantLabel = resolveDivergenceLabel(candidateAlgo, candRes);
    const firstDivergence = {
      trick: state.trick,
      pos,
      seatIdx,
      isBankerTeam,
      quadrantLabel,
      candCardIds: [...candRes.cardIds],
      baseCardIds: [...baseRes.cardIds],
      idleScore: state.idleScore,
      handLen: state.hands[pos].length,
      bankerScore: state.bankerScore,
      candidateIsBanker: candidateOnBankerTeam,
      tradeoff: computeDivergenceTradeoff(player, gs)
    };
    onDecision({ state, pos, seatIdx, isBankerTeam, res: candRes });

    const stateCand = cloneDealState(state);
    const stateBase = cloneDealState(state);

    const playedCand = selectPlayedCards(stateCand.hands[pos], candRes);
    applyPlayedCards(deal, stateCand, seatIdx, pos, playedCand);
    advanceTrickIfComplete(deal, stateCand);
    playFromState(
      deal,
      stateCand,
      (p, ib) => (isCandidateControlled(ib) ? candidateAlgo : baselineAlgo),
      lockstepOpts,
      onDecision
    );

    const playedBase = selectPlayedCards(stateBase.hands[pos], baseRes);
    applyPlayedCards(deal, stateBase, seatIdx, pos, playedBase);
    advanceTrickIfComplete(deal, stateBase);
    playFromState(deal, stateBase, () => baselineAlgo, lockstepOpts, null);

    const finalCand = finalizeDeal(deal, stateCand);
    const finalBase = finalizeDeal(deal, stateBase);
    const candPayoff = candidateOnBankerTeam ? finalCand.bankerPayoff : finalCand.idlePayoff;
    const basePayoff = candidateOnBankerTeam ? finalBase.bankerPayoff : finalBase.idlePayoff;

    return {
      candidateIsBanker: candidateOnBankerTeam,
      firstDivergence,
      candPayoff,
      basePayoff,
      halfDiff: candPayoff - basePayoff,
      finalIdleScore: finalCand.finalIdleScore,
      kouDi: finalCand.kouDi,
      trace
    };
  }

  const finalState = finalizeDeal(deal, state);
  const candPayoff = candidateOnBankerTeam ? finalState.bankerPayoff : finalState.idlePayoff;
  return {
    candidateIsBanker: candidateOnBankerTeam,
    firstDivergence: null,
    candPayoff,
    basePayoff: candPayoff,
    halfDiff: 0,
    finalIdleScore: finalState.finalIdleScore,
    kouDi: finalState.kouDi,
    trace
  };
}

function shouldApplyBidResult(bidRes, currentTrumpSuit) {
  return Boolean(
    bidRes &&
    typeof bidRes.action === 'string' &&
    VALID_BID_ACTIONS.has(bidRes.action) &&
    typeof bidRes.suit === 'string' &&
    VALID_TRUMP_SUITS.has(bidRes.suit) &&
    bidRes.suit !== currentTrumpSuit
  );
}

function buildAlignedHandCounts(state) {
  const arr = SEAT_TURN_ORDER.map(pos => state.hands[pos].length);
  for (const pos of SEAT_TURN_ORDER) arr[pos] = state.hands[pos].length;
  return arr;
}

function buildAlignedCallHistory(deal) {
  // 攉龙叫主/反主由大王触发，并不亮出具体某张级牌；declare 记录只描述庄家位与主信息，
  // 不提供可被 knownCards 解析的 suit/rank/value 字段，避免把虚构的具体级牌注入信念采样。
  return [{
    seat: DUPLEX_BANKER_SEAT,
    position: DUPLEX_BANKER_POSITION,
    action: 'declare',
    type: 'declare',
    trumpSuit: deal.trumpSuit,
    trumpRank: deal.currentLevel,
    cards: []
  }];
}

function buildAlignedDecisionGs(deal, state, pos, seatIdx, flags) {
  const bottomBigJokers = getDealBottomBigJokers(deal);
  const isBankerSeat = seatIdx === DUPLEX_BANKER_SEAT;
  const bottomPayload = isBankerSeat ? deal.bottomCards : null;
  const handCounts = buildAlignedHandCounts(state);
  const seatHandCounts = {};
  for (const p of SEAT_TURN_ORDER) seatHandCounts[p] = state.hands[p].length;
  const currentTrick = state.roundPlays.length > 0
    ? {
        leader: state.roundPlays[0].position,
        leaderSeat: state.roundPlays[0].seat,
        plays: state.roundPlays.map(rp => ({ seat: rp.seat, position: rp.position, cards: rp.cards }))
      }
    : null;
  return {
    // Stage 90 规范新契约字段
    trumpSuit: deal.trumpSuit,
    trumpRank: deal.currentLevel,
    bankerSeat: DUPLEX_BANKER_SEAT,
    mySeat: seatIdx,
    playedHistory: state.playedHistory,
    currentTrick,
    idleScore: state.idleScore,
    handCounts,
    seatHandCounts,
    bottomCards: bottomPayload,
    callHistory: buildAlignedCallHistory(deal),
    eventLoopLagMs: 0,
    enableTactics: flags.enableTactics !== false,
    enablePimc: flags.enablePimc !== false,
    enableBayesian: flags.enableBayesian !== false,
    enableEquivTt: flags.enableEquivTt !== false,
    enableMidPimc: flags.enableMidPimc !== false,
    enableBid: flags.enableBid !== false,
    pointDefense: flags.enablePointDefense !== undefined ? !!flags.enablePointDefense : (flags.pointDefense !== undefined ? !!flags.pointDefense : false),
    legacyLeadBonus: flags.legacyLeadBonus !== false,
    aiFlags: {
      nnAdvisor: flags.nnAdvisor === true,
      nnAdvisorV2: flags.nnAdvisorV2 === true,
      nnAdvisorV3: flags.nnAdvisorV3 === true,
      deepNnAdvisor: flags.deepNnAdvisor === true,
      deepSearchEngine: flags.deepSearchEngine === true,
      deepSearchLeafValue: flags.deepSearchLeafValue === true,
      deepBottomMaster: flags.deepBottomMaster === true,
      deepSearchV2: flags.deepSearchV2 === true,
      smartSimV3: flags.smartSimV3 === true,
      deepPriorS129: flags.deepPriorS129 === true,
      fastEndgameSolver: flags.fastEndgameSolver === true,
      fastRolloutEngine: flags.fastRolloutEngine === true,
      fastRolloutLeafValue: flags.fastRolloutLeafValue === true,
      fastBottomSearch: flags.fastBottomSearch === true,
      midEndgameSearch: flags.midEndgameSearch === true,
      tactics: flags.enableTactics !== false,
      tacticsBottom: flags.tacticsBottom !== undefined ? !!flags.tacticsBottom : (flags.enableTactics !== false),
      tacticsBottomOptimizer: (flags.tacticsBottomOptimizer !== undefined || flags.tacticsBottomCombo !== undefined)
        ? !!(flags.tacticsBottomOptimizer || flags.tacticsBottomCombo)
        : false,
      tacticsBottomSafeGuard: flags.tacticsBottomSafeGuard !== undefined ? !!flags.tacticsBottomSafeGuard : false,
      tacticsMultiFollowFix: flags.tacticsMultiFollowFix !== undefined ? !!flags.tacticsMultiFollowFix : false,
      tacticsBid: flags.tacticsBid !== undefined ? !!flags.tacticsBid : (flags.enableTactics !== false),
      tacticsLeadThrow: flags.tacticsLeadThrow !== undefined ? !!flags.tacticsLeadThrow : (flags.enableTactics !== false),
      tacticsSmartLead: flags.tacticsSmartLead !== undefined ? !!flags.tacticsSmartLead : (flags.enableTactics !== false),
      tacticsSafeLead: flags.tacticsSafeLead !== undefined ? !!flags.tacticsSafeLead : false,
      tacticsFollowRuff: flags.tacticsFollowRuff !== undefined ? !!flags.tacticsFollowRuff : (flags.enableTactics !== false),
      tacticsTempoGuard: flags.tacticsTempoGuard === true,
      tacticsThreshold: flags.tacticsThreshold !== undefined ? !!flags.tacticsThreshold : (flags.enableTactics !== false),
      tacticsEndgameHeur: flags.tacticsEndgameHeur !== undefined ? !!flags.tacticsEndgameHeur : (flags.enableTactics !== false),
      bid: flags.enableBid !== false,
      bayesian: flags.enableBayesian !== false,
      equivTt: flags.enableEquivTt !== false,
      endgamePimc: flags.enablePimc !== false,
      midPimc: flags.enableMidPimc !== false,
      pointDefense: flags.enablePointDefense !== undefined ? !!flags.enablePointDefense : (flags.pointDefense !== undefined ? !!flags.pointDefense : false)
    },
    // 兼容现役 hint-ai.js / bot.js 旧字段名
    currentLevel: deal.currentLevel,
    bankerPosition: DUPLEX_BANKER_POSITION,
    roundPlays: state.roundPlays,
    visibleBottomCards: bottomPayload,
    bottomBigJokers: isBankerSeat ? bottomBigJokers : 0
  };
}

function applyDuplexPlay(deal, state, seatIdx, pos, played) {
  const playedSet = new Set(played.map(c => c.id));
  state.hands[pos] = state.hands[pos].filter(c => !playedSet.has(c.id));
  state.roundPlays.push({ position: pos, seat: seatIdx, cards: played });
  state.off++;
  if (state.off < 4) return;

  const winner = findCurrentRoundWinner(state.roundPlays, deal.trumpSuit, deal.currentLevel);
  state.lastWinnerPos = winner.play.position;
  state.leaderIdx = SEAT_TURN_ORDER.indexOf(state.lastWinnerPos);
  const trickScore = state.roundPlays.reduce(
    (sum, rp) => sum + rp.cards.reduce((s, c) => s + getCardScore(c.value), 0),
    0
  );
  if (state.lastWinnerPos === 'top' || state.lastWinnerPos === 'bottom') {
    state.bankerScore += trickScore;
  } else {
    state.idleScore += trickScore;
  }
  const firstPlay = state.roundPlays[0];
  state.playedHistory.push({
    leader: firstPlay.seat,
    leaderPosition: firstPlay.position,
    plays: state.roundPlays.map(rp => ({ seat: rp.seat, position: rp.position, cards: rp.cards })),
    // 兼容现役 hint-ai 旧 playedHistory 消费者（按 h.cards 统计已出分）
    cards: state.roundPlays.reduce((all, rp) => all.concat(rp.cards), [])
  });
  state.roundPlays = [];
  state.off = 0;
  state.trick++;
}

const SUIT_GLYPH = Object.freeze({ spade: '♠', heart: '♥', diamond: '♦', club: '♣' });

function formatCardShort(card) {
  if (!card) return '?';
  if (card.jokerType === 'big') return 'BJ';
  if (card.jokerType === 'small') return 'SJ';
  const g = SUIT_GLYPH[card.suit] || (card.suit ? card.suit[0] : '');
  return `${g}${card.value || ''}`;
}

function classifyLeadPattern(leadCards) {
  if (!Array.isArray(leadCards) || leadCards.length === 0) return 'single';
  const n = leadCards.length;
  if (n === 1) return 'single';
  const pt = getPlayType(leadCards);
  if (n === 2) return pt === 2 ? 'pair' : 'throw';
  if (n === 3) return pt === 3 ? 'triple' : 'throw';
  if (pt >= 4) return 'tractor';
  return 'throw';
}

function playDuplexLeg(deal, newAiSeatPredicate, cfg, hintOpts) {
  let legDeal = cloneDealForLeg(deal);
  const state = createDealState(legDeal);
  const timing = [];
  const ctrlTiming = [];
  const tRef = hintOpts && hintOpts._telemetry ? hintOpts._telemetry : null;
  const collectTrace = !!(hintOpts && hintOpts.collectTrace === true);
  let traceBidSummary = 'none';
  let traceBidDetail = null;
  let traceThrowFailures = 0;
  let traceTricks = null;
  if (collectTrace) traceTricks = [];
  const bankerIsNew = newAiSeatPredicate(0);
  const resolvedBaseFlags = cfg.baseFlags || ALL_OFF_AI_FLAGS;
  const bankerFlags = bankerIsNew ? cfg.newFlags : resolvedBaseFlags;
  // Stage 97/98：真实将选定底牌与合法亮主/反主花色写回本腿状态，严格隔离不污染原 deal
  // Stage 102.1：不再吞错，叫主/扣底与遥测异常直接上抛
  const fullBankerPool = state.hands.top.concat(legDeal.bottomCards || []);
  if (fullBankerPool.length === 45) {
    let appliedBidRes = null;
    if (bankerFlags.tacticsBid && bankerFlags.enableBid !== false && aiTactics && typeof aiTactics.evaluateBidOrCounter === 'function') {
      const bidRes = aiTactics.evaluateBidOrCounter(fullBankerPool, {
        trumpSuit: legDeal.trumpSuit,
        trumpRank: legDeal.currentLevel,
        enableBid: bankerFlags.enableBid !== false
      });
      if (shouldApplyBidResult(bidRes, legDeal.trumpSuit)) {
        legDeal = { ...legDeal, trumpSuit: bidRes.suit };
        appliedBidRes = bidRes;
        if (collectTrace) traceBidSummary = `seat0:${bidRes.suit}:${bidRes.action}`;
      }
      if (collectTrace) {
        const bigJokers = fullBankerPool.filter(c => c && c.jokerType === 'big').length;
        const applied = !!appliedBidRes;
        traceBidDetail = {
          bidderSeat: 0,
          bidderIsTreatment: bankerIsNew,
          bidAction: applied ? (bidRes.action === 'strengthen' ? 'counter' : bidRes.action) : 'none',
          bidCardCount: applied ? Math.min(3, Math.max(1, bigJokers)) : 0,
          bidCallPower: bidRes && Number.isFinite(bidRes.callPower) ? bidRes.callPower : (bidRes && Number.isFinite(bidRes.score) ? bidRes.score : null),
          bidTrumpCount: bidRes && Number.isFinite(bidRes.totalTrump) ? bidRes.totalTrump : (bidRes && Number.isFinite(bidRes.T) ? bidRes.T : null)
        };
      }
    } else if (collectTrace) {
      let roBid = null;
      if (aiTactics && typeof aiTactics.evaluateBidOrCounter === 'function') {
        roBid = aiTactics.evaluateBidOrCounter(fullBankerPool, {
          trumpSuit: legDeal.trumpSuit,
          trumpRank: legDeal.currentLevel,
          enableBid: true
        });
      }
      traceBidDetail = {
        bidderSeat: 0,
        bidderIsTreatment: bankerIsNew,
        bidAction: 'none',
        bidCardCount: 0,
        bidCallPower: roBid && Number.isFinite(roBid.callPower) ? roBid.callPower : (roBid && Number.isFinite(roBid.score) ? roBid.score : null),
        bidTrumpCount: roBid && Number.isFinite(roBid.totalTrump) ? roBid.totalTrump : (roBid && Number.isFinite(roBid.T) ? roBid.T : null)
      };
    }
    if (bankerFlags.tacticsBottom || bankerFlags.deepBottomMaster) {
      const buryGs = buildAlignedDecisionGs(legDeal, state, 'top', 0, bankerFlags);
      if (hintOpts && hintOpts.deepBottomMaxThinkMs !== undefined) buryGs.deepBottomMaxThinkMs = hintOpts.deepBottomMaxThinkMs;
      const buriedIds = getAutoBuryCards({ position: 'top', seat: 0, hand: fullBankerPool }, buryGs);
      const buriedSet = new Set(buriedIds);
      const newBottom = fullBankerPool.filter(c => buriedSet.has(c.id));
      const newHand = fullBankerPool.filter(c => !buriedSet.has(c.id));
      if (newBottom.length === 6 && newHand.length === 39) {
        state.bottomCards = newBottom;
        state.hands.top = newHand;
        legDeal = {
          ...legDeal,
          hands: { ...legDeal.hands, top: [...newHand] },
          bottomCards: newBottom,
          bottomBigJokers: newBottom.filter(c => c.jokerType === 'big').length
        };
      }
    }
  }
  if (tRef) {
    const handCopy = state.hands.top.slice();
    const gsTrue = buildAlignedDecisionGs(legDeal, state, 'top', 0, {
      ...cfg.newFlags,
      enableTactics: true,
      tacticsBottom: true,
      tacticsBottomOptimizer: false,
      tacticsBottomCombo: false,
      tacticsBottomSafeGuard: false,
      fastBottomSearch: false,
      enableBid: true,
      tacticsBid: true
    });
    const gsFalse = buildAlignedDecisionGs(legDeal, state, 'top', 0, {
      ...cfg.newFlags,
      enableTactics: false,
      tacticsBottom: false,
      tacticsBottomOptimizer: false,
      tacticsBottomCombo: false,
      tacticsBottomSafeGuard: false,
      fastBottomSearch: false,
      enableBid: false,
      tacticsBid: false
    });
    const buryTrue = getAutoBuryCards({ position: 'top', seat: 0, hand: handCopy }, gsTrue).slice().sort().join(',');
    const buryFalse = getAutoBuryCards({ position: 'top', seat: 0, hand: handCopy }, gsFalse).slice().sort().join(',');
    tRef.actualBottomCalls = (tRef.actualBottomCalls || 0) + 1;
    if (buryTrue !== buryFalse) tRef.actualBottomDiffs = (tRef.actualBottomDiffs || 0) + 1;
    if (aiTactics && typeof aiTactics.evaluateBidOrCounter === 'function') {
      const bidRes = aiTactics.evaluateBidOrCounter(handCopy, { trumpSuit: legDeal.trumpSuit, trumpRank: legDeal.currentLevel });
      const legacyCount = handCopy.filter(c => c && isMainCard(c, legDeal.trumpSuit, legDeal.currentLevel)).length;
      const legacyBid = legacyCount >= 8;
      const newBid = Boolean(bidRes && VALID_BID_ACTIONS.has(bidRes.action));
      tRef.actualBidCalls = (tRef.actualBidCalls || 0) + 1;
      if (newBid !== legacyBid) tRef.actualBidDiffs = (tRef.actualBidDiffs || 0) + 1;
    }
  }
  while (state.trick < 39) {
    if (state.off === 0 && state.hands[SEAT_TURN_ORDER[state.leaderIdx]].length === 0) break;
    const seatIdx = (state.leaderIdx + state.off) % 4;
    const pos = SEAT_TURN_ORDER[seatIdx];
    const isNew = newAiSeatPredicate(seatIdx);
    const algo = isNew ? cfg.newAlgo : cfg.baseAlgo;
    const flags = isNew ? cfg.newFlags : resolvedBaseFlags;
    const gs = buildAlignedDecisionGs(legDeal, state, pos, seatIdx, flags);
    const player = { position: pos, seat: seatIdx, hand: state.hands[pos] };
    const t0 = process.hrtime.bigint();
    const res = callAlgoHint(algo, player, gs, {
      ...hintOpts,
      enableTactics: flags.enableTactics,
      nnAdvisor: flags.nnAdvisor,
      nnAdvisorV2: flags.nnAdvisorV2,
      nnAdvisorV3: flags.nnAdvisorV3,
      deepNnAdvisor: flags.deepNnAdvisor,
      deepSearchEngine: flags.deepSearchEngine,
      deepSearchLeafValue: flags.deepSearchLeafValue,
      deepBottomMaster: flags.deepBottomMaster,
      deepSearchV2: flags.deepSearchV2,
      smartSimV3: flags.smartSimV3,
      deepPriorS129: flags.deepPriorS129,
      aiFlags: gs.aiFlags,
      enablePimc: flags.enablePimc,
      enableBayesian: flags.enableBayesian,
      enableEquivTt: flags.enableEquivTt,
      enableMidPimc: flags.enableMidPimc,
      enableBid: flags.enableBid,
      enablePointDefense: flags.enablePointDefense !== undefined ? flags.enablePointDefense : flags.pointDefense,
      legacyLeadBonus: flags.legacyLeadBonus,
      _telemetry: isNew ? hintOpts._telemetry : undefined
    });
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (isNew) timing.push(elapsedMs);
    else ctrlTiming.push(elapsedMs);
    if (collectTrace && isNew && res && res.throwFailed === true) traceThrowFailures++;
    const played = selectPlayedCards(state.hands[pos], res);
    if (collectTrace) {
      const prevTrick = state.trick;
      applyDuplexPlay(legDeal, state, seatIdx, pos, played);
      if (state.trick > prevTrick) {
        const lastHist = state.playedHistory[state.playedHistory.length - 1];
        const leadPlay = lastHist && lastHist.plays && lastHist.plays[0];
        const leadCards = leadPlay && Array.isArray(leadPlay.cards) ? leadPlay.cards : [];
        const leadCard = leadCards[0];
        const leadIsTrump = leadCard ? isMainCard(leadCard, legDeal.trumpSuit, legDeal.currentLevel) : false;
        const leadSuit = leadCard
          ? (leadIsTrump ? '__main__' : leadCard.suit)
          : 'unknown';
        const trickScore = lastHist && Array.isArray(lastHist.cards)
          ? lastHist.cards.reduce((sum, c) => sum + getCardScore(c.value), 0)
          : 0;
        const winnerSeat = SEAT_TURN_ORDER.indexOf(state.lastWinnerPos);
        const oppWon = !newAiSeatPredicate(winnerSeat);
        let detail = null;
        if (oppWon && trickScore >= 30 && lastHist && Array.isArray(lastHist.plays)) {
          let treatmentDumpedPoints = 0;
          const plays = [];
          for (const pl of lastHist.plays) {
            const pSeat = SEAT_TURN_ORDER.indexOf(pl.position);
            const pCards = Array.isArray(pl.cards) ? pl.cards : [];
            const pts = pCards.reduce((sum, c) => sum + getCardScore(c.value), 0);
            const isTreat = newAiSeatPredicate(pSeat);
            if (isTreat) treatmentDumpedPoints += pts;
            plays.push({
              seat: pSeat,
              isTreatment: isTreat,
              cards: pCards.map(formatCardShort),
              pts
            });
          }
          detail = {
            trickNo: state.trick,
            points: trickScore,
            leadSeat: lastHist.leader,
            leadIsTrump,
            leadPattern: classifyLeadPattern(leadCards),
            leadCardCount: leadCards.length,
            winnerSeat,
            winnerIsDeclarer: winnerSeat % 2 === 0,
            treatmentDumpedPoints,
            plays
          };
        }
        traceTricks.push({
          trickNo: state.trick,
          points: trickScore,
          leadSuit,
          treatmentRole: newAiSeatPredicate(lastHist ? lastHist.leader : -1) ? 'lead' : 'follow',
          winnerIsDeclarer: winnerSeat % 2 === 0,
          oppWon,
          detail
        });
      }
    } else {
      applyDuplexPlay(legDeal, state, seatIdx, pos, played);
    }
  }
  const fin = finalizeDeal(legDeal, state);
  const legOut = {
    finalIdleScore: fin.finalIdleScore,
    kouDi: fin.kouDi,
    bankerPayoff: fin.bankerPayoff,
    idlePayoff: fin.idlePayoff,
    trumpSuit: legDeal.trumpSuit,
    timing,
    ctrlTiming
  };
  if (collectTrace) {
    const bottomPoints = (legDeal.bottomCards || []).reduce((s, c) => s + getCardScore(c.value), 0);
    const totalTricks = state.trick;
    let endgameLast3LossPoints = 0;
    const bigPointTricksLost = [];
    const bigTricksDetail = [];
    for (let i = 0; i < traceTricks.length; i++) {
      const tr = traceTricks[i];
      if (tr.oppWon && tr.trickNo > totalTricks - 3) {
        endgameLast3LossPoints += tr.points;
      }
      if (tr.oppWon && tr.points >= 20) {
        bigPointTricksLost.push({
          trickNo: tr.trickNo,
          points: tr.points,
          leadSuit: tr.leadSuit,
          treatmentRole: tr.treatmentRole,
          winnerIsDeclarer: tr.winnerIsDeclarer
        });
      }
      if (tr.detail) {
        bigTricksDetail.push(tr.detail);
      }
    }
    bigPointTricksLost.sort((a, b) => b.points - a.points || b.trickNo - a.trickNo);
    bigTricksDetail.sort((a, b) => b.points - a.points || b.trickNo - a.trickNo);
    legOut.trace = {
      declarerSide: 0,
      treatmentSide: bankerIsNew ? 0 : 1,
      treatmentIsDeclarer: bankerIsNew,
      trumpSuit: legDeal.trumpSuit || null,
      levelRank: legDeal.currentLevel,
      bidSummary: traceBidSummary,
      bidDetail: traceBidDetail,
      bottomPoints,
      bottomCapturedByDefenders: !!fin.kouDi,
      bottomBonusPoints: fin.kouDi ? bottomPoints : 0,
      defenderTablePoints: state.idleScore,
      totalDefenderPoints: fin.finalIdleScore,
      totalTricks,
      throwFailuresTreatment: traceThrowFailures,
      endgameLast3LossPoints,
      bigPointTricksLost: bigPointTricksLost.slice(0, 3),
      bigTricksDetail: bigTricksDetail.slice(0, 2)
    };
  }
  return legOut;
}

function runDuplexPair(pairIdx, deal, cfg, hintOpts = {}) {
  const legA = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 0, cfg, hintOpts);
  const legB = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 1, cfg, hintOpts);
  return {
    pairIdx,
    pairDiff: legA.bankerPayoff + legB.idlePayoff,
    legA,
    legB
  };
}

function quantileSorted(sorted, p) {
  const n = sorted.length;
  if (n === 0) return null;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function fmtNumber(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'N/A';
  return Number(value).toFixed(digits);
}

function computePairedTStat(dPairs) {
  const n = dPairs.length;
  if (n < 2) return null;
  let mean = 0;
  for (const d of dPairs) mean += d;
  mean /= n;
  let sq = 0;
  for (const d of dPairs) sq += (d - mean) ** 2;
  const sd = Math.sqrt(sq / (n - 1));
  const se = sd / Math.sqrt(n);
  let t;
  if (se > 0) t = mean / se;
  else t = mean === 0 ? 0 : (mean > 0 ? Infinity : -Infinity);
  return { n, mean, sd, se, t };
}

function computeTimingStats(timesMs) {
  if (!timesMs || timesMs.length === 0) return { count: 0, meanMs: null, p99Ms: null };
  const sorted = [...timesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((s, v) => s + v, 0);
  return {
    count: sorted.length,
    meanMs: sum / sorted.length,
    p99Ms: quantileSorted(sorted, 0.99)
  };
}

function createTelemetry() {
  return {
    fastEndgameAttempts: 0, fastEndgameInvalid: 0, fastEndgameSolved: 0,
    fastEndgameWorlds: 0, fastEndgameNodes: 0, fastEndgameCutoffs: 0,
    fastEndgameRelaxed: 0, fastEndgameSampleFailures: 0, fastEndgameReplacements: 0,
    pimcAttempts: 0,
    pimcSkipped: 0,
    pimcTimeouts: 0,
    pimcFallbackNull: 0,
    pimcWorldsSum: 0,
    ttProbes: 0,
    ttHits: 0,
    actualBottomCalls: 0,
    actualBottomDiffs: 0,
    actualBidCalls: 0,
    actualBidDiffs: 0
  };
}

function mergeTelemetry(target, src) {
  if (!src) return target;
  for (const k of Object.keys(createTelemetry())) {
    const v = Number(src[k]);
    if (Number.isFinite(v)) target[k] += v;
  }
  return target;
}

function summarizeTelemetry(t) {
  const attempts = t.pimcAttempts || 0;
  const skipped = t.pimcSkipped || 0;
  const timeouts = t.pimcTimeouts || 0;
  const fallback = t.pimcFallbackNull || 0;
  const worldsSum = t.pimcWorldsSum || 0;
  const ttProbes = t.ttProbes || 0;
  const ttHits = t.ttHits || 0;
  return {
    skipRate: skipped / Math.max(1, attempts),
    timeoutRate: timeouts / Math.max(1, attempts - skipped),
    avgWorlds: worldsSum / Math.max(1, attempts - skipped - fallback),
    ttHitRate: ttHits / Math.max(1, ttProbes),
    raw: { ...t }
  };
}

async function runWorkerChunk(pairIndices, cfg, hintOpts) {
  const workerPath = path.join(__dirname, 'benchmark-worker.js');
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, {
      workerData: {
        pairIndices,
        masterSeed: cfg.seed,
        newAlgo: cfg.newAlgo,
        baseAlgo: cfg.baseAlgo,
        newFlags: cfg.newFlags,
        baseFlags: cfg.baseFlags || ALL_OFF_AI_FLAGS,
        hintOpts: { worldCount: hintOpts.worldCount, maxThinkMs: hintOpts.maxThinkMs }
      }
    });
    let resultMsg = null;
    let workerErr = null;
    worker.on('message', (msg) => {
      if (msg && msg.ok) resultMsg = msg;
      else workerErr = new Error((msg && msg.error) || 'Worker failed');
    });
    worker.on('error', (err) => {
      workerErr = err instanceof Error ? err : new Error(String(err));
    });
    worker.on('exit', (code) => {
      if (code !== 0) {
        reject(workerErr || new Error(`Worker exited with code ${code}`));
        return;
      }
      if (workerErr) {
        reject(workerErr);
        return;
      }
      if (!resultMsg) {
        reject(new Error(`Worker exited without reporting result (code ${code})`));
        return;
      }
      resolve({ results: resultMsg.results, telemetry: resultMsg.telemetry });
    });
  });
}

async function runSingleDuplexRun(cfg, hintOpts, matrixLabel) {
  if (!cfg.newFlags) {
    cfg.newFlags = {
      enableTactics: DEFAULT_AI_FLAGS.tactics !== false,
      enablePimc: DEFAULT_AI_FLAGS.endgamePimc !== false,
      enableBayesian: DEFAULT_AI_FLAGS.bayesian !== false,
      enableEquivTt: DEFAULT_AI_FLAGS.equivTt !== false,
      enableMidPimc: DEFAULT_AI_FLAGS.midPimc !== false,
      enableBid: DEFAULT_AI_FLAGS.bid !== false,
      legacyLeadBonus: true
    };
  }
  const ablationLabel = matrixLabel || (cfg.ablation.length > 0 ? cfg.ablation.join('+') : 'none');
  const workerCount = cfg.workers ?? Math.max(1, Math.min(os.cpus().length - 1, 8));
  const wallStart = Date.now();
  const telemetry = createTelemetry();

  console.log(`=== 攉龙 AI 复式镜像基准（pairs=${cfg.pairs} 局数=${cfg.pairs * 2} seed=${cfg.seed} workers=${workerCount} new=${cfg.newAlgo}[${Object.entries(cfg.newFlags).filter(([, v]) => v).map(([k]) => k.replace('enable', '').replace('Bonus', '')).join(',') || 'none'}] base=${cfg.baseAlgo}[off] ablation=${ablationLabel} ${hintOpts.worldCount}世界/${hintOpts.maxThinkMs}ms batch=${cfg.batch}） ===`);

  const allDiffs = [];
  const allTimes = [];
  let batchDiffs = [];
  let batchTimes = [];
  let batchStart = 1;
  const printBatch = (endPair) => {
    const ds = computePairedTStat(batchDiffs);
    const ts = computeTimingStats(batchTimes);
    const dStr = ds ? fmtNumber(ds.mean, 4) : 'N/A';
    const seStr = ds ? fmtNumber(ds.se, 4) : 'N/A';
    const tStr = ds ? (Number.isFinite(ds.t) ? fmtNumber(ds.t, 2) : (ds.t > 0 ? 'Inf' : '-Inf')) : 'N/A';
    console.log(`DUPLEX-BATCH pairs=${batchStart}-${endPair} n=${batchDiffs.length} d=${dStr} SE=${seStr} t=${tStr} meanMs=${fmtNumber(ts.meanMs, 3)} p99Ms=${fmtNumber(ts.p99Ms, 3)}`);
    batchDiffs = [];
    batchTimes = [];
    batchStart = endPair + 1;
  };

  if (workerCount > 1) {
    // 多核模式：将 pair 分配到 worker_threads 子线程，按 pairIdx 排序后汇总
    const chunkSize = Math.ceil(cfg.pairs / workerCount);
    const childResults = [];
    const childPromises = [];
    for (let w = 0; w < workerCount; w++) {
      const startIdx = w * chunkSize;
      const endIdx = Math.min(startIdx + chunkSize, cfg.pairs);
      if (startIdx >= cfg.pairs) break;
      const indices = [];
      for (let j = startIdx; j < endIdx; j++) indices.push(j);
      childPromises.push(
        runWorkerChunk(indices, cfg, hintOpts).then(({ results, telemetry: wt }) => {
          childResults.push(...results);
          mergeTelemetry(telemetry, wt);
        })
      );
    }
    await Promise.all(childPromises);
    const sortedResults = validateAndSortPairResults(childResults, cfg.pairs);
    for (let i = 0; i < sortedResults.length; i++) {
      const wr = sortedResults[i];
      allDiffs.push(wr.diff);
      allTimes.push(...wr.timing);
      batchDiffs.push(wr.diff);
      batchTimes.push(...wr.timing);
      if (batchDiffs.length >= cfg.batch || i === sortedResults.length - 1) {
        printBatch(i + 1);
      }
    }
    return finalizeDuplexResult(cfg, allDiffs, allTimes, ablationLabel, wallStart, telemetry);
  }

  // 单线程内联模式 (--workers 1)：与 worker 相同的 pairIdx 独立种子派生
  const localHintOpts = { ...hintOpts, _telemetry: telemetry };
  for (let i = 0; i < cfg.pairs; i++) {
    const deal = generateDuplexDeal(i, cfg.seed);
    const legA = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 0, cfg, localHintOpts);
    const legB = playDuplexLeg(deal, (seatIdx) => seatIdx % 2 === 1, cfg, localHintOpts);
    const d = legA.bankerPayoff + legB.idlePayoff;
    allDiffs.push(d);
    allTimes.push(...legA.timing, ...legB.timing);
    batchDiffs.push(d);
    batchTimes.push(...legA.timing, ...legB.timing);
    if (batchDiffs.length >= cfg.batch || i === cfg.pairs - 1) {
      printBatch(i + 1);
    }
  }

  return finalizeDuplexResult(cfg, allDiffs, allTimes, ablationLabel, wallStart, telemetry);
}

function finalizeDuplexResult(cfg, allDiffs, allTimes, ablationLabel, wallStart, telemetry) {
  if (allDiffs.length !== cfg.pairs) {
    throw new Error(`复式对局未全部完成：期望 ${cfg.pairs} 副，实际 ${allDiffs.length} 副`);
  }
  if (allTimes.length === 0) {
    throw new Error('未采集到 NewAI 单步决策耗时样本，无法输出耗时统计');
  }
  if (!allDiffs.every(Number.isFinite)) {
    throw new Error('存在非有限的复式配对差值 d_i，结果无效');
  }
  const stats = computePairedTStat(allDiffs);
  if (!stats) {
    throw new Error(`样本不足：有效配对 ${allDiffs.length} 副，无法计算配对 t 检验`);
  }
  const timing = computeTimingStats(allTimes);
  const wallSec = (Date.now() - wallStart) / 1000;
  const sortedTimes = [...allTimes].sort((a, b) => a - b);
  const p95Ms = quantileSorted(sortedTimes, 0.95);
  const p99Ms = quantileSorted(sortedTimes, 0.99);
  const tStr = Number.isFinite(stats.t) ? fmtNumber(stats.t, 4) : (stats.t > 0 ? 'Inf' : '-Inf');
  const tel = summarizeTelemetry(telemetry || createTelemetry());
  console.log(`DUPLEX-SUMMARY pairs=${cfg.pairs} d=${fmtNumber(stats.mean, 4)} sd=${fmtNumber(stats.sd, 4)} SE=${fmtNumber(stats.se, 4)} t=${tStr} meanMs=${fmtNumber(timing.meanMs, 3)} p95Ms=${fmtNumber(p95Ms, 3)} p99Ms=${fmtNumber(p99Ms, 3)} wallSec=${fmtNumber(wallSec, 1)} decisions=${timing.count} skipRate=${fmtNumber(tel.skipRate, 4)} timeoutRate=${fmtNumber(tel.timeoutRate, 4)} avgWorlds=${fmtNumber(tel.avgWorlds, 3)} ttHitRate=${fmtNumber(tel.ttHitRate, 4)} actualBottomCalls=${tel.raw.actualBottomCalls || 0} actualBottomDiffs=${tel.raw.actualBottomDiffs || 0} actualBidCalls=${tel.raw.actualBidCalls || 0} actualBidDiffs=${tel.raw.actualBidDiffs || 0} ablation=${ablationLabel} seed=${cfg.seed}`);
  return {
    pairs: cfg.pairs,
    stats,
    timing: { ...timing, p95Ms, p99Ms },
    wallSec,
    telemetry: tel,
    diffs: allDiffs
  };
}

module.exports = {
  VALID_QUADRANT_LABELS,
  QUADRANT_LABEL_SET,
  BUCKET_LABEL_ORDER,
  BIG_LOSS_THRESHOLD,
  EXTREME_LOSS_THRESHOLD,
  DUPLEX_BANKER_POSITION,
  DUPLEX_BANKER_SEAT,
  VALID_BID_ACTIONS,
  VALID_TRUMP_SUITS,
  ALL_OFF_AI_FLAGS,
  buildProductionEvalFlags,
  validateAndSortPairResults,
  assertFiniteP99,
  SEAT_TURN_ORDER,
  createSeededRng,
  derivePairSeed,
  seededShuffle,
  buildDealFromDeck,
  generateDeals,
  generateDuplexDeal,
  getDealBottomBigJokers,
  cloneDealForLeg,
  createEmptyQuadrantCounts,
  createEmptyBlowoutStats,
  createEmptyNearMiss,
  createLegTrace,
  createDealState,
  cloneDealState,
  buildDecisionSnapshot,
  callAlgoHint,
  selectPlayedCards,
  applyPlayedCards,
  advanceTrickIfComplete,
  finalizeDeal,
  recordQuadrantTrace,
  playFromState,
  playSingleDeal,
  normalizeCardIds,
  cardIdSetsEqual,
  resolveDivergenceLabel,
  computeDivergenceTradeoff,
  playLockstepComparison,
  shouldApplyBidResult,
  buildAlignedHandCounts,
  buildAlignedCallHistory,
  buildAlignedDecisionGs,
  applyDuplexPlay,
  playDuplexLeg,
  runDuplexPair,
  quantileSorted,
  fmtNumber,
  computePairedTStat,
  computeTimingStats,
  createTelemetry,
  mergeTelemetry,
  summarizeTelemetry,
  runWorkerChunk,
  runSingleDuplexRun,
  finalizeDuplexResult
};
