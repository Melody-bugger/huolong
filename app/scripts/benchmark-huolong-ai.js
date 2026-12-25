/**
 * 攉龙 AI 复式发牌（Duplicate Deal）多版本对照基准测试
 * 同一副牌交换庄闲座位各打一局，彻底消除发牌运气偏差，严格检验各代策略净收益提升。
 * 运行：npm run test:ai-bench（可通过 BENCH_DEALS=32 调整副数）
 * 决策级归因：BENCH_LOCKSTEP=1 BENCH_STATS=1 BENCH_PAIRS=v5-b:v5（确定性 lockstep 首个分歧点）
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const {
  SUITS,
  LEVEL_ORDER,
  createDeck,
  isMainCard,
  getCardScore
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
  if (hintOpts.enablePimc !== undefined) opts.enablePimc = hintOpts.enablePimc;
  if (hintOpts.enableBayesian !== undefined) opts.enableBayesian = hintOpts.enableBayesian;
  if (hintOpts.enableEquivTt !== undefined) opts.enableEquivTt = hintOpts.enableEquivTt;
  if (hintOpts.enableMidPimc !== undefined) opts.enableMidPimc = hintOpts.enableMidPimc;
  if (hintOpts.enableBid !== undefined) opts.enableBid = hintOpts.enableBid;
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

function normalCDF(x) {
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741, a4 = -1.453152027, a5 = 1.061405429;
  const p = 0.3275911;
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);
  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return 0.5 * (1.0 + sign * y);
}

function computeSignTestP(winCount, nonTieCount) {
  if (nonTieCount <= 0) return 1.0;
  const mu = nonTieCount / 2;
  const sigma = Math.sqrt(nonTieCount) / 2;
  const z = sigma > 0 ? (winCount - mu) / sigma : 0;
  return 2 * (1 - normalCDF(Math.abs(z)));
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

function computeDiffsSummary(values) {
  const n = values.length;
  if (n === 0) {
    return {
      n: 0,
      avgDiff: null,
      std: null,
      se: null,
      tStat: null,
      median: null,
      trimmedMean: null,
      maxContribution: null,
      p5: null,
      p95: null,
      bigLossCount: 0,
      bigLossRate: 0,
      extremeLossCount: 0
    };
  }
  const avgDiff = values.reduce((s, d) => s + d, 0) / n;
  const variance = values.reduce((s, d) => s + (d - avgDiff) ** 2, 0) / Math.max(1, n - 1);
  const std = Math.sqrt(variance);
  const se = std / Math.sqrt(n);
  const tStat = se > 0 ? avgDiff / se : 0;
  const sorted = [...values].sort((a, b) => a - b);
  const median = n % 2 === 1 ? sorted[Math.floor(n / 2)] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const trimCount = Math.floor(n * 0.05);
  const trimmed = trimCount > 0 && n - trimCount * 2 > 0 ? sorted.slice(trimCount, n - trimCount) : sorted;
  const trimmedMean = trimmed.reduce((s, d) => s + d, 0) / trimmed.length;
  const maxContribution = Math.max(Math.abs(sorted[0]), Math.abs(sorted[n - 1]));
  const p5 = quantileSorted(sorted, 0.05);
  const p95 = quantileSorted(sorted, 0.95);
  const bigLossCount = values.filter(d => d <= BIG_LOSS_THRESHOLD).length;
  const extremeLossCount = values.filter(d => d <= EXTREME_LOSS_THRESHOLD).length;
  return {
    n,
    avgDiff,
    std,
    se,
    tStat,
    median,
    trimmedMean,
    maxContribution,
    p5,
    p95,
    bigLossCount,
    bigLossRate: bigLossCount / n,
    extremeLossCount
  };
}

function accumulateLegDiagnostics(acc, leg, dealLabels) {
  for (const qlabel of VALID_QUADRANT_LABELS) {
    const count = leg.quadrantDecisionCounts[qlabel] || 0;
    if (count > 0) {
      acc.globalQuadrantFreq[qlabel] += count;
      dealLabels.add(qlabel);
    }
  }
  for (const side of ['banker', 'idle']) {
    for (const seg of ['early', 'mid', 'late']) {
      acc.globalBlowoutStats[side][seg] += leg.blowoutStats[side][seg];
    }
  }
  acc.blowoutNearMiss.idleBankerZeroAndNoHandScore += leg.blowoutNearMiss.idleBankerZeroAndNoHandScore;
  acc.blowoutNearMiss.bankerIdleZeroLate += leg.blowoutNearMiss.bankerIdleZeroLate;
}

function buildDiagnosticsAccumulator() {
  return {
    globalQuadrantFreq: createEmptyQuadrantCounts(),
    globalBlowoutStats: createEmptyBlowoutStats(),
    dealsWithQuadrant: createEmptyQuadrantCounts(),
    blowoutNearMiss: createEmptyNearMiss()
  };
}

function finalizeCommonMatchupResult(params) {
  const { algoA, algoB, deals, diffs, winDeals, tieDeals, start, subStats, diag, lockstep } = params;
  const n = deals;
  const summary = computeDiffsSummary(diffs);
  const lossDeals = n - winDeals - tieDeals;
  return {
    algoA,
    algoB,
    deals: n,
    avgDiff: summary.avgDiff,
    winDeals,
    tieDeals,
    lossDeals,
    elapsedMs: Date.now() - start,
    std: summary.std,
    se: summary.se,
    tStat: summary.tStat,
    signPValue: computeSignTestP(winDeals, winDeals + lossDeals),
    bankerKeepBottomRate: subStats.bankerTotal > 0 ? subStats.bankerKeepBottom / subStats.bankerTotal : 0,
    idleKouDiRate: subStats.idleTotal > 0 ? subStats.idleKouDi / subStats.idleTotal : 0,
    break120Rate: subStats.break120Total > 0 ? subStats.break120 / subStats.break120Total : 0,
    bigJokerAvgDiff: subStats.bigJokerCount > 0 ? subStats.bigJokerDiffSum / subStats.bigJokerCount : null,
    bigJokerCount: subStats.bigJokerCount,
    median: summary.median,
    trimmedMean: summary.trimmedMean,
    maxContribution: summary.maxContribution,
    p5: summary.p5,
    p95: summary.p95,
    bigLossDeals: summary.bigLossCount,
    bigLossRate: summary.bigLossRate,
    extremeLossCount: summary.extremeLossCount,
    diffs,
    globalQuadrantFreq: diag.globalQuadrantFreq,
    globalBlowoutStats: diag.globalBlowoutStats,
    dealsWithQuadrant: diag.dealsWithQuadrant,
    blowoutNearMiss: diag.blowoutNearMiss,
    lockstep
  };
}

function runDuplicateMatchup(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  const subStats = {
    bankerKeepBottom: 0, bankerTotal: 0,
    idleKouDi: 0, idleTotal: 0,
    break120: 0, break120Total: 0,
    bigJokerDiffSum: 0, bigJokerCount: 0
  };
  const diag = buildDiagnosticsAccumulator();

  for (const deal of deals) {
    const m1 = playSingleDeal(deal, algoA, algoB, hintOpts);
    const m2 = playSingleDeal(deal, algoB, algoA, hintOpts);

    const aNet = (m1.bankerPayoff + m2.idlePayoff) / 2;
    const bNet = (m1.idlePayoff + m2.bankerPayoff) / 2;
    const diff = aNet - bNet;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;

    subStats.bankerTotal++;
    if (!m1.kouDi) subStats.bankerKeepBottom++;
    subStats.idleTotal++;
    if (m1.kouDi) subStats.idleKouDi++;
    subStats.break120Total++;
    if (m1.finalIdleScore >= 120) subStats.break120++;
    if (getDealBottomBigJokers(deal) > 0) {
      subStats.bigJokerDiffSum += diff;
      subStats.bigJokerCount++;
    }

    const dealLabels = new Set();
    accumulateLegDiagnostics(diag, m1, dealLabels);
    accumulateLegDiagnostics(diag, m2, dealLabels);
    for (const qlabel of dealLabels) diag.dealsWithQuadrant[qlabel]++;
  }

  return finalizeCommonMatchupResult({
    algoA,
    algoB,
    deals: deals.length,
    diffs,
    winDeals,
    tieDeals,
    start,
    subStats,
    diag,
    lockstep: null
  });
}

function runDuplicateMatchupLockstep(deals, algoA, algoB, hintOpts = {}) {
  const start = Date.now();
  const lockstepOpts = {
    ...hintOpts,
    worldCount: hintOpts.worldCount ?? 8,
    maxThinkMs: Number.MAX_SAFE_INTEGER
  };
  let winDeals = 0;
  let tieDeals = 0;
  const diffs = [];
  const subStats = {
    bankerKeepBottom: 0, bankerTotal: 0,
    idleKouDi: 0, idleTotal: 0,
    break120: 0, break120Total: 0,
    bigJokerDiffSum: 0, bigJokerCount: 0
  };
  const diag = buildDiagnosticsAccumulator();
  const bucketLegs = {};
  for (const label of BUCKET_LABEL_ORDER) bucketLegs[label] = [];
  let noDivergenceCount = 0;
  const bigLossCandidates = [];

  for (let idx = 0; idx < deals.length; idx++) {
    const deal = deals[idx];
    const legBanker = playLockstepComparison(deal, algoA, algoB, true, lockstepOpts);
    const legIdle = playLockstepComparison(deal, algoA, algoB, false, lockstepOpts);

    for (const leg of [legBanker, legIdle]) {
      if (leg.firstDivergence === null) {
        assert.strictEqual(
          Math.abs(leg.halfDiff) < 1e-9,
          true,
          `断言A失败：deal#${deal.id} 无分歧单向局 halfDiff=${leg.halfDiff} 必须为 0`
        );
      }
    }

    if (idx < 8) {
      const m1 = playSingleDeal(deal, algoA, algoB, lockstepOpts);
      const m2 = playSingleDeal(deal, algoB, algoA, lockstepOpts);
      const baseLine = playSingleDeal(deal, algoB, algoB, lockstepOpts);
      assert.strictEqual(
        legBanker.candPayoff,
        m1.bankerPayoff,
        `断言A失败：deal#${deal.id} 庄局 candPayoff 与 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legBanker.basePayoff,
        baseLine.bankerPayoff,
        `断言A失败：deal#${deal.id} 庄局 basePayoff 与全基线 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legIdle.candPayoff,
        m2.idlePayoff,
        `断言A失败：deal#${deal.id} 闲局 candPayoff 与 playSingleDeal 不一致`
      );
      assert.strictEqual(
        legIdle.basePayoff,
        baseLine.idlePayoff,
        `断言A失败：deal#${deal.id} 闲局 basePayoff 与全基线 playSingleDeal 不一致`
      );
      const legacyDiff = (m1.bankerPayoff + m2.idlePayoff) / 2 - (m1.idlePayoff + m2.bankerPayoff) / 2;
      assert.strictEqual(
        legBanker.halfDiff + legIdle.halfDiff,
        legacyDiff,
        `断言A失败：deal#${deal.id} lockstep 复式 diff 与历史基准不一致`
      );
    }

    const diff = legBanker.halfDiff + legIdle.halfDiff;
    diffs.push(diff);
    if (diff > 0.001) winDeals++;
    else if (Math.abs(diff) <= 0.001) tieDeals++;

    subStats.bankerTotal++;
    if (!legBanker.kouDi) subStats.bankerKeepBottom++;
    subStats.idleTotal++;
    if (legBanker.kouDi) subStats.idleKouDi++;
    subStats.break120Total++;
    if (legBanker.finalIdleScore >= 120) subStats.break120++;
    if (getDealBottomBigJokers(deal) > 0) {
      subStats.bigJokerDiffSum += diff;
      subStats.bigJokerCount++;
    }

    const dealLabels = new Set();
    for (const leg of [legBanker, legIdle]) {
      const fd = leg.firstDivergence;
      if (fd === null) {
        noDivergenceCount++;
      } else {
        const label = fd.quadrantLabel;
        bucketLegs[label].push({ halfDiff: leg.halfDiff });
        if (leg.halfDiff <= BIG_LOSS_THRESHOLD) {
          bigLossCandidates.push({
            dealId: deal.id,
            candidateIsBanker: leg.candidateIsBanker,
            pos: fd.pos,
            trick: fd.trick,
            quadrantLabel: label,
            idleScore: fd.idleScore,
            handLen: fd.handLen,
            tradeoff: fd.tradeoff,
            halfDiff: leg.halfDiff
          });
        }
      }
      accumulateLegDiagnostics(diag, leg.trace, dealLabels);
    }
    for (const qlabel of dealLabels) diag.dealsWithQuadrant[qlabel]++;
  }

  const lockstepBuckets = {};
  for (const label of BUCKET_LABEL_ORDER) {
    const legs = bucketLegs[label];
    if (legs.length === 0) continue;
    const allDiffs = legs.map(l => l.halfDiff);
    const nonTieDiffs = allDiffs.filter(d => Math.abs(d) > 1e-9);
    const summary = computeDiffsSummary(nonTieDiffs);
    const winLegs = nonTieDiffs.filter(d => d > 0).length;
    const lossLegs = nonTieDiffs.filter(d => d < 0).length;
    lockstepBuckets[label] = {
      label,
      n: allDiffs.length,
      nonTie: nonTieDiffs.length,
      ties: allDiffs.length - nonTieDiffs.length,
      avgDiff: summary.avgDiff,
      median: summary.median,
      trimmedMean: summary.trimmedMean,
      se: summary.se,
      tStat: summary.tStat,
      signPValue: computeSignTestP(winLegs, nonTieDiffs.length),
      winLegs,
      lossLegs,
      bigLossLegs: summary.bigLossCount,
      bigLossRate: summary.bigLossRate,
      extremeLossCount: summary.extremeLossCount,
      smallSample: nonTieDiffs.length < 30
    };
  }

  const bucketLegTotal = Object.values(lockstepBuckets).reduce((s, b) => s + b.n, 0);
  assert.strictEqual(
    noDivergenceCount + bucketLegTotal,
    deals.length * 2,
    `断言B失败：无分歧桶(${noDivergenceCount}) + 各桶(${bucketLegTotal}) !== 单向局总数(${deals.length * 2})`
  );

  if (algoA !== algoB && process.env.BENCH_ALLOW_IDENTICAL !== '1' && noDivergenceCount === deals.length * 2) {
    console.error('\x1b[31mERROR: Invalid comparison: candidate and baseline had 0 divergences across all deals\x1b[0m');
    throw new Error('Invalid comparison: candidate and baseline had 0 divergences across all deals');
  }

  bigLossCandidates.sort((a, b) => a.halfDiff - b.halfDiff);
  const bigLossTop5 = bigLossCandidates.slice(0, 5);

  return finalizeCommonMatchupResult({
    algoA,
    algoB,
    deals: deals.length,
    diffs,
    winDeals,
    tieDeals,
    start,
    subStats,
    diag,
    lockstep: {
      buckets: lockstepBuckets,
      noDivergenceCount,
      totalLegs: deals.length * 2,
      bigLossTop5
    }
  });
}

function fmtNumber(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'N/A';
  return Number(value).toFixed(digits);
}

function appendStatsLines(line, r) {
  const winRate = (r.winDeals / Math.max(1, r.winDeals + r.lossDeals)) * 100;
  line += `\n    SE=${r.se.toFixed(3)} t=${r.tStat.toFixed(2)} 符号检验p=${r.signPValue.toFixed(3)} 胜率=${winRate.toFixed(1)}%`;
  line += `\n    稳健统计: 中位数=${fmtNumber(r.median)} 截尾均值=${fmtNumber(r.trimmedMean)} 单副最大贡献=${fmtNumber(r.maxContribution)} P5=${fmtNumber(r.p5)} P95=${fmtNumber(r.p95)} 大输局(<=${BIG_LOSS_THRESHOLD})=${r.bigLossDeals ?? 0}副(${((r.bigLossRate ?? 0) * 100).toFixed(1)}%) 极输局(<=${EXTREME_LOSS_THRESHOLD})=${r.extremeLossCount ?? 0}副`;
  line += `\n    庄家保底率=${(r.bankerKeepBottomRate * 100).toFixed(1)}% 闲家抠底率=${(r.idleKouDiRate * 100).toFixed(1)}% 破120率=${(r.break120Rate * 100).toFixed(1)}%`;
  if (r.bigJokerAvgDiff !== null) {
    const bjSign = r.bigJokerAvgDiff >= 0 ? '+' : '';
    line += `\n    含大王底牌局(${r.bigJokerCount}副): ${bjSign}${r.bigJokerAvgDiff.toFixed(2)}`;
  }

  if (r.globalQuadrantFreq) {
    line += '\n    [象限可达性频次]';
    for (const qlabel of VALID_QUADRANT_LABELS) {
      const count = r.globalQuadrantFreq[qlabel] ?? 0;
      line += `\n      ${qlabel}: ${count}次决策 (${r.dealsWithQuadrant?.[qlabel] ?? 0}副)`;
    }
    const blowoutCount = r.globalQuadrantFreq.blowout ?? 0;
    if (blowoutCount > 0 && r.globalBlowoutStats) {
      line += '\n    [blowout 阵营×墩数段]';
      for (const side of ['banker', 'idle']) {
        for (const seg of ['early', 'mid', 'late']) {
          const cnt = r.globalBlowoutStats[side][seg];
          if (cnt > 0) line += `\n      ${side}.${seg}: ${cnt}次`;
        }
      }
    }
    if (blowoutCount === 0) {
      const nm = r.blowoutNearMiss || createEmptyNearMiss();
      line += '\n    [blowout 零覆盖语义拆分]';
      line += '\n      结构判定: 结构可达（非死分支；已由 npm run test:quadrant 合成局可达性回归验证）';
      line += `\n      实战证据: 闲家侧近触发(bankerScore===0 且己方手分===0) 决策数=${nm.idleBankerZeroAndNoHandScore}；庄家侧近触发(idleScore===0 且 tricksLeft<=12) 决策数=${nm.bankerIdleZeroLate}`;
      line += '\n      覆盖判定: 结构可达·实战零覆盖（非结构不可达）';
    }
  }

  if (r.lockstep) {
    const ls = r.lockstep;
    line += `\n    [决策级首个分歧点互斥归因] (粒度=单向局 庄局+闲局；桶内效应统计基于非平局单向局；覆盖断言通过 ${ls.totalLegs} 局)`;
    line += `\n      无分歧桶: n=${ls.noDivergenceCount} (halfDiff 恒 0 断言通过)`;
    for (const label of BUCKET_LABEL_ORDER) {
      if (label === 'none' && !ls.buckets[label]) continue;
      const b = ls.buckets[label];
      if (!b) {
        line += `\n      ${label}: n=0 非平局=0 avgDiff=N/A 中位数=N/A 截尾=N/A SE=N/A t=N/A 符号检验p=N/A 胜/负=0/0 大输(<=${BIG_LOSS_THRESHOLD})=0(0.0%) 极输(<=${EXTREME_LOSS_THRESHOLD})=0 [样本不足(<30), 不可归因]`;
        continue;
      }
      const bSign = (b.avgDiff ?? 0) >= 0 ? '+' : '';
      let row = `\n      ${label}: n=${b.n} 非平局=${b.nonTie} avgDiff=${b.avgDiff === null ? 'N/A' : `${bSign}${b.avgDiff.toFixed(2)}`} 中位数=${fmtNumber(b.median)} 截尾=${fmtNumber(b.trimmedMean)} SE=${fmtNumber(b.se, 3)} t=${fmtNumber(b.tStat, 2)} 符号检验p=${b.signPValue.toFixed(3)} 胜/负=${b.winLegs}/${b.lossLegs} 大输(<=${BIG_LOSS_THRESHOLD})=${b.bigLossLegs}(${((b.bigLossRate ?? 0) * 100).toFixed(1)}%) 极输(<=${EXTREME_LOSS_THRESHOLD})=${b.extremeLossCount ?? 0}`;
      if (b.smallSample) row += ' [样本不足(<30), 不可归因]';
      line += row;
    }
    line += `\n    [大输局 Top-5 首个分歧点快照 (halfDiff <= ${BIG_LOSS_THRESHOLD})]`;
    if (ls.bigLossTop5.length === 0) {
      line += '\n      无';
    } else {
      ls.bigLossTop5.forEach((s, i) => {
        const t = s.tradeoff || {};
        line += `\n      ${i + 1}. deal#${s.dealId} ${s.candidateIsBanker ? '庄局' : '闲局'} pos=${s.pos} trick=${s.trick} 象限=${s.quadrantLabel} idleScore=${s.idleScore} handLen=${s.handLen} idleReach120Prob=${fmtNumber(t.idleReach120Prob)} keepBottomProb=${fmtNumber(t.keepBottomProb)} bottomValueFactor=${fmtNumber(t.bottomValueFactor)} halfDiff=${s.halfDiff.toFixed(2)}`;
      });
    }
  }
  return line;
}

function printMatchupRow(r) {
  const sign = r.avgDiff >= 0 ? '+' : '';
  const statsMode = process.env.BENCH_STATS === '1' || Boolean(process.env.BENCH_PAIRS) || process.env.BENCH_LOCKSTEP === '1';
  let line = `  ${r.algoA.padEnd(8)} vs ${r.algoB.padEnd(8)} | 场均净胜分差: ${sign}${r.avgDiff.toFixed(2).padStart(6)} | 胜/平/负副数: ${r.winDeals}/${r.tieDeals}/${r.lossDeals} | 耗时: ${r.elapsedMs}ms`;
  if (statsMode && r.se !== undefined) {
    line = appendStatsLines(line, r);
  }
  console.log(line);
}

function printCombinedStats(pairList, budgetLabel) {
  if (!pairList || pairList.length === 0) return;
  console.log(`\n=== 合并统计（${pairList[0].diffs.length} 副，${budgetLabel}） ===`);
  for (const p of pairList) {
    const s = computeDiffsSummary(p.diffs);
    const sign = (s.avgDiff ?? 0) >= 0 ? '+' : '';
    console.log(`  ${p.algoA} vs ${p.algoB} | 合并 ${s.n} 副 | avgDiff=${sign}${fmtNumber(s.avgDiff)} SE=${fmtNumber(s.se, 3)} t=${fmtNumber(s.tStat, 2)} 大输率(diff<=${BIG_LOSS_THRESHOLD})=${((s.bigLossRate ?? 0) * 100).toFixed(1)}%(${s.bigLossCount}副) diff<=${EXTREME_LOSS_THRESHOLD} 副数=${s.extremeLossCount}`);
  }
}

// =====================================================================
// Stage 90 Task 1：实战上下文全字段对齐 + 复式镜像 + 配对 t 检验 + 消融开关
// =====================================================================
const DUPLEX_BANKER_POSITION = 'top';
const DUPLEX_BANKER_SEAT = SEAT_TURN_ORDER.indexOf(DUPLEX_BANKER_POSITION);
const DUPLEX_VALID_ABLATIONS = ['tactics', 'pimc', 'bayesian', 'equiv_tt', 'bid', 'mid_pimc', 'legacy_lead', 'all'];

function parseDuplexArgs(argv) {
  const cfg = {
    pairs: 200,
    seed: 20261224,
    ablation: [],
    newAlgo: 'v5',
    baseAlgo: 'v5',
    batch: 25,
    worlds: null,
    maxMs: null,
    workers: null,
    matrix: false
  };
  const takeVal = (key, i, inlineVal) => {
    if (inlineVal !== undefined) return inlineVal;
    if (i + 1 >= argv.length) throw new Error(`参数 --${key} 缺少取值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`无法识别的参数: ${arg}`);
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (key === 'duplex') {
      if (inlineVal !== undefined) throw new Error('参数 --duplex 不接受取值');
      continue;
    }
    if (key === 'pairs') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--pairs 必须为正整数，实际: ${raw}`);
      cfg.pairs = n;
      continue;
    }
    if (key === 'seed') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new Error(`--seed 必须为整数，实际: ${raw}`);
      cfg.seed = n;
      continue;
    }
    if (key === 'ablation') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const list = String(raw).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      if (list.length === 0) throw new Error('--ablation 不能为空（支持 tactics / pimc / bayesian / equiv_tt / bid / mid_pimc / legacy_lead / all / matrix）');
      if (list.includes('matrix')) {
        cfg.matrix = true;
        const rest = list.filter(f => f !== 'matrix');
        if (rest.length > 0) {
          for (const flag of rest) {
            if (!DUPLEX_VALID_ABLATIONS.includes(flag)) {
              throw new Error(`未知 --ablation 开关: ${flag}（仅支持 ${DUPLEX_VALID_ABLATIONS.join(' / ')} / matrix）`);
            }
          }
          cfg.ablation = rest;
        }
        continue;
      }
      for (const flag of list) {
        if (!DUPLEX_VALID_ABLATIONS.includes(flag)) {
          throw new Error(`未知 --ablation 开关: ${flag}（仅支持 ${DUPLEX_VALID_ABLATIONS.join(' / ')} / matrix）`);
        }
      }
      cfg.ablation = list;
      continue;
    }
    if (key === 'new-algo' || key === 'base-algo') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const v = String(raw).toLowerCase().trim();
      if (!Object.prototype.hasOwnProperty.call(ALGO_REGISTRY, v)) {
        throw new Error(`Unknown algoVersion: "${raw}". Valid: ${Object.keys(ALGO_REGISTRY).join(', ')}`);
      }
      if (key === 'new-algo') cfg.newAlgo = v;
      else cfg.baseAlgo = v;
      continue;
    }
    if (key === 'batch') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--batch 必须为正整数，实际: ${raw}`);
      cfg.batch = n;
      continue;
    }
    if (key === 'worlds' || key === 'max-ms') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} 必须为正数，实际: ${raw}`);
      if (key === 'worlds') cfg.worlds = n;
      else cfg.maxMs = n;
      continue;
    }
    if (key === 'workers') {
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) throw new Error(`--workers 必须为正整数，实际: ${raw}`);
      cfg.workers = n;
      continue;
    }
    throw new Error(`未知参数: --${key}`);
  }
  return cfg;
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
    legacyLeadBonus: flags.legacyLeadBonus !== false,
    aiFlags: {
      tactics: flags.enableTactics !== false,
      tacticsBottom: flags.tacticsBottom !== undefined ? !!flags.tacticsBottom : (flags.enableTactics !== false),
      tacticsBid: flags.tacticsBid !== undefined ? !!flags.tacticsBid : (flags.enableTactics !== false),
      tacticsLeadThrow: flags.tacticsLeadThrow !== undefined ? !!flags.tacticsLeadThrow : (flags.enableTactics !== false),
      tacticsSmartLead: flags.tacticsSmartLead !== undefined ? !!flags.tacticsSmartLead : (flags.enableTactics !== false),
      tacticsFollowRuff: flags.tacticsFollowRuff !== undefined ? !!flags.tacticsFollowRuff : (flags.enableTactics !== false),
      tacticsThreshold: flags.tacticsThreshold !== undefined ? !!flags.tacticsThreshold : (flags.enableTactics !== false),
      tacticsEndgameHeur: flags.tacticsEndgameHeur !== undefined ? !!flags.tacticsEndgameHeur : (flags.enableTactics !== false),
      bid: flags.enableBid !== false,
      bayesian: flags.enableBayesian !== false,
      equivTt: flags.enableEquivTt !== false,
      endgamePimc: flags.enablePimc !== false,
      midPimc: flags.enableMidPimc !== false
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

function playDuplexLeg(deal, newAiSeatPredicate, cfg, hintOpts) {
  let legDeal = deal;
  const state = createDealState(legDeal);
  const timing = [];
  const tRef = hintOpts && hintOpts._telemetry ? hintOpts._telemetry : null;
  const bankerIsNew = newAiSeatPredicate(0);
  const bankerFlags = bankerIsNew ? cfg.newFlags : {
    enableTactics: false, tacticsBottom: false, tacticsBid: false, enableBid: false
  };
  // Stage 97 根治 only_bottom / only_bid 零效接线：真实将选定底牌与亮主花色写回本局状态
  try {
    const fullBankerPool = state.hands.top.concat(legDeal.bottomCards || []);
    if (fullBankerPool.length === 45) {
      if (bankerFlags.tacticsBid && aiTactics && typeof aiTactics.evaluateBidOrCounter === 'function') {
        const bidRes = aiTactics.evaluateBidOrCounter(fullBankerPool, { trumpSuit: legDeal.trumpSuit, trumpRank: legDeal.currentLevel });
        if (bidRes && bidRes.suit && ['spade', 'heart', 'diamond', 'club'].includes(bidRes.suit) && bidRes.suit !== legDeal.trumpSuit) {
          legDeal = { ...legDeal, trumpSuit: bidRes.suit };
        }
      }
      if (bankerFlags.tacticsBottom) {
        const buryGs = buildAlignedDecisionGs(legDeal, state, 'top', 0, bankerFlags);
        const buriedIds = getAutoBuryCards({ position: 'top', seat: 0, hand: fullBankerPool }, buryGs);
        const buriedSet = new Set(buriedIds);
        const newBottom = fullBankerPool.filter(c => buriedSet.has(c.id));
        const newHand = fullBankerPool.filter(c => !buriedSet.has(c.id));
        if (newBottom.length === 6 && newHand.length === 39) {
          state.bottomCards = newBottom;
          state.hands.top = newHand;
          legDeal = { ...legDeal, bottomCards: newBottom };
        }
      }
    }
    if (tRef) {
      const handCopy = state.hands.top.slice();
      const gsTrue = buildAlignedDecisionGs(legDeal, state, 'top', 0, {
        ...cfg.newFlags, enableTactics: true, tacticsBottom: true, enableBid: true, tacticsBid: true
      });
      const gsFalse = buildAlignedDecisionGs(legDeal, state, 'top', 0, {
        ...cfg.newFlags, enableTactics: false, tacticsBottom: false, enableBid: false, tacticsBid: false
      });
      const buryTrue = getAutoBuryCards({ position: 'top', seat: 0, hand: handCopy }, gsTrue).slice().sort().join(',');
      const buryFalse = getAutoBuryCards({ position: 'top', seat: 0, hand: handCopy }, gsFalse).slice().sort().join(',');
      tRef.actualBottomCalls = (tRef.actualBottomCalls || 0) + 1;
      if (buryTrue !== buryFalse) tRef.actualBottomDiffs = (tRef.actualBottomDiffs || 0) + 1;
      if (aiTactics && typeof aiTactics.evaluateBidOrCounter === 'function') {
        const bidRes = aiTactics.evaluateBidOrCounter(handCopy, { trumpSuit: legDeal.trumpSuit, trumpRank: legDeal.currentLevel });
        const legacyCount = handCopy.filter(c => c && isMainCard(c, legDeal.trumpSuit, legDeal.currentLevel)).length;
        const legacyBid = legacyCount >= 8;
        const newBid = Boolean(bidRes && (bidRes.action === 'bid' || bidRes.action === 'counter' || bidRes.shouldBid));
        tRef.actualBidCalls = (tRef.actualBidCalls || 0) + 1;
        if (newBid !== legacyBid) tRef.actualBidDiffs = (tRef.actualBidDiffs || 0) + 1;
      }
    }
  } catch (_e) {}
  deal = legDeal;
  while (state.trick < 39) {
    if (state.off === 0 && state.hands[SEAT_TURN_ORDER[state.leaderIdx]].length === 0) break;
    const seatIdx = (state.leaderIdx + state.off) % 4;
    const pos = SEAT_TURN_ORDER[seatIdx];
    const isNew = newAiSeatPredicate(seatIdx);
    const algo = isNew ? cfg.newAlgo : cfg.baseAlgo;
    const flags = isNew ? cfg.newFlags : {
      enableTactics: false, enablePimc: false, enableBayesian: false, enableEquivTt: false,
      enableMidPimc: false, enableBid: false, legacyLeadBonus: true
    };
    const gs = buildAlignedDecisionGs(deal, state, pos, seatIdx, flags);
    const player = { position: pos, seat: seatIdx, hand: state.hands[pos] };
    const t0 = process.hrtime.bigint();
    const res = callAlgoHint(algo, player, gs, {
      ...hintOpts,
      enableTactics: flags.enableTactics,
      enablePimc: flags.enablePimc,
      enableBayesian: flags.enableBayesian,
      enableEquivTt: flags.enableEquivTt,
      enableMidPimc: flags.enableMidPimc,
      enableBid: flags.enableBid,
      legacyLeadBonus: flags.legacyLeadBonus,
      _telemetry: isNew ? hintOpts._telemetry : undefined
    });
    const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
    if (isNew) timing.push(elapsedMs);
    const played = selectPlayedCards(state.hands[pos], res);
    applyDuplexPlay(deal, state, seatIdx, pos, played);
  }
  const fin = finalizeDeal(deal, state);
  return {
    finalIdleScore: fin.finalIdleScore,
    kouDi: fin.kouDi,
    bankerPayoff: fin.bankerPayoff,
    idlePayoff: fin.idlePayoff,
    timing
  };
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

const ABLATION_MATRIX_CONFIGS = [
  { label: 'only_bottom', flags: { enableTactics: false, tacticsBottom: true, tacticsBid: false, tacticsLeadThrow: false, tacticsSmartLead: false, tacticsFollowRuff: false, tacticsThreshold: false, tacticsEndgameHeur: false, enableBid: false, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } },
  { label: 'only_bid', flags: { enableTactics: false, tacticsBottom: false, tacticsBid: true, tacticsLeadThrow: false, tacticsSmartLead: false, tacticsFollowRuff: false, tacticsThreshold: false, tacticsEndgameHeur: false, enableBid: true, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } },
  { label: 'only_endgame_heur', flags: { enableTactics: false, tacticsBottom: false, tacticsBid: false, tacticsLeadThrow: false, tacticsSmartLead: false, tacticsFollowRuff: false, tacticsThreshold: false, tacticsEndgameHeur: true, enableBid: false, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } },
  { label: 'only_smart_lead', flags: { enableTactics: false, tacticsBottom: false, tacticsBid: false, tacticsLeadThrow: false, tacticsSmartLead: true, tacticsFollowRuff: false, tacticsThreshold: false, tacticsEndgameHeur: false, enableBid: false, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } },
  { label: 'only_follow_ruff', flags: { enableTactics: false, tacticsBottom: false, tacticsBid: false, tacticsLeadThrow: false, tacticsSmartLead: false, tacticsFollowRuff: true, tacticsThreshold: false, tacticsEndgameHeur: false, enableBid: false, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } },
  { label: 'best_combo', flags: { enableTactics: false, tacticsBottom: false, tacticsBid: true, tacticsLeadThrow: false, tacticsSmartLead: true, tacticsFollowRuff: true, tacticsThreshold: false, tacticsEndgameHeur: true, enableBid: true, enablePimc: false, enableBayesian: true, enableEquivTt: true, enableMidPimc: false, legacyLeadBonus: true } }
];

function createTelemetry() {
  return {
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
  for (const k of ['pimcAttempts', 'pimcSkipped', 'pimcTimeouts', 'pimcFallbackNull', 'pimcWorldsSum', 'ttProbes', 'ttHits', 'actualBottomCalls', 'actualBottomDiffs', 'actualBidCalls', 'actualBidDiffs']) {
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
        hintOpts: { worldCount: hintOpts.worldCount, maxThinkMs: hintOpts.maxThinkMs }
      }
    });
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    worker.on('message', (msg) => {
      if (msg && msg.ok) finish(null, { results: msg.results, telemetry: msg.telemetry });
      else finish(new Error((msg && msg.error) || 'Worker failed'));
    });
    worker.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    worker.on('exit', (code) => {
      // code 0 但未 postMessage 时也必须 reject，防止 Promise 永不 settle 挂死
      if (!settled) finish(new Error(`Worker exited without reporting result (code ${code})`));
      else if (code !== 0) finish(new Error(`Worker exited with code ${code}`));
    });
  });
}

async function runDuplexMode(cfg) {
  if (cfg.pairs < 2) {
    throw new Error(`样本不足：复式配对 t 检验至少需要 2 副牌，实际 --pairs ${cfg.pairs}`);
  }
  const worlds = cfg.worlds ?? (Number(process.env.BENCH_WORLDS) || 8);
  const maxMs = cfg.maxMs ?? (Number(process.env.BENCH_MAX_MS) || 500);
  const hintOpts = { worldCount: worlds, maxThinkMs: maxMs };

  // 消融矩阵模式（顺序 await，避免多组并行互相污染计时）
  if (cfg.matrix) {
    const matrixResults = [];
    for (const entry of ABLATION_MATRIX_CONFIGS) {
      const matrixCfg = { ...cfg, ablation: [], matrix: false };
      matrixCfg.newFlags = { ...entry.flags };
      const label = entry.label;
      console.log(`\n--- 消融矩阵: ${label} ---`);
      const result = await runSingleDuplexRun(matrixCfg, hintOpts, label);
      matrixResults.push({ label, ...result });
    }
    console.log('\n=== 消融矩阵对照表 ===');
    console.log('配置'.padEnd(16) + 'pairs'.padStart(6) + 'd'.padStart(10) + 'sd'.padStart(10) + 'SE'.padStart(10) + 't'.padStart(10) + 'meanMs'.padStart(10) + 'p95Ms'.padStart(10) + 'p99Ms'.padStart(10) + 'wallSec'.padStart(10) + 'skipRate'.padStart(10) + 'timeoutRate'.padStart(12) + 'avgWorlds'.padStart(10) + 'ttHitRate'.padStart(10));
    for (const r of matrixResults) {
      const tStr = Number.isFinite(r.stats.t) ? fmtNumber(r.stats.t, 2) : (r.stats.t > 0 ? 'Inf' : '-Inf');
      const tel = r.telemetry;
      console.log(
        r.label.padEnd(16) +
        String(r.pairs).padStart(6) +
        fmtNumber(r.stats.mean, 4).padStart(10) +
        fmtNumber(r.stats.sd, 4).padStart(10) +
        fmtNumber(r.stats.se, 4).padStart(10) +
        tStr.padStart(10) +
        fmtNumber(r.timing.meanMs, 3).padStart(10) +
        fmtNumber(r.timing.p95Ms, 3).padStart(10) +
        fmtNumber(r.timing.p99Ms, 3).padStart(10) +
        fmtNumber(r.wallSec, 2).padStart(10) +
        fmtNumber(tel.skipRate, 4).padStart(10) +
        fmtNumber(tel.timeoutRate, 4).padStart(12) +
        fmtNumber(tel.avgWorlds, 3).padStart(10) +
        fmtNumber(tel.ttHitRate, 4).padStart(10)
      );
    }
    return matrixResults;
  }

  const ablationSet = new Set(cfg.ablation);
  if (ablationSet.size === 0) {
    // 未指定 --ablation：NewAI 使用 hint-ai 锁定的 DEFAULT_AI_FLAGS（与线上默认一致）
    cfg.newFlags = {
      enableTactics: DEFAULT_AI_FLAGS.tactics !== false,
      tacticsBottom: DEFAULT_AI_FLAGS.tacticsBottom !== false,
      tacticsBid: DEFAULT_AI_FLAGS.tacticsBid !== false,
      tacticsLeadThrow: DEFAULT_AI_FLAGS.tacticsLeadThrow !== false,
      tacticsSmartLead: DEFAULT_AI_FLAGS.tacticsSmartLead !== false,
      tacticsFollowRuff: DEFAULT_AI_FLAGS.tacticsFollowRuff !== false,
      tacticsThreshold: DEFAULT_AI_FLAGS.tacticsThreshold !== false,
      tacticsEndgameHeur: DEFAULT_AI_FLAGS.tacticsEndgameHeur !== false,
      enablePimc: DEFAULT_AI_FLAGS.endgamePimc !== false,
      enableBayesian: DEFAULT_AI_FLAGS.bayesian !== false,
      enableEquivTt: DEFAULT_AI_FLAGS.equivTt !== false,
      enableMidPimc: DEFAULT_AI_FLAGS.midPimc !== false,
      enableBid: DEFAULT_AI_FLAGS.bid !== false,
      legacyLeadBonus: true
    };
  } else {
    // 旧 --ablation 语义向后兼容：以全开为基准关闭指定项（支持 5 个战术子开关单独消融）
    const allOff = ablationSet.has('all');
    const tacticsOff = allOff || ablationSet.has('tactics');
    const legacyLeadOff = allOff || ablationSet.has('legacy_lead');
    cfg.newFlags = {
      enableTactics: !tacticsOff,
      tacticsBottom: !(tacticsOff || ablationSet.has('tactics_bottom')),
      tacticsBid: !(tacticsOff || ablationSet.has('tactics_bid')),
      tacticsLeadThrow: !(tacticsOff || ablationSet.has('tactics_lead_throw')),
      tacticsFollowRuff: !(tacticsOff || ablationSet.has('tactics_follow_ruff')),
      tacticsThreshold: !(tacticsOff || ablationSet.has('tactics_threshold')),
      enablePimc: !(allOff || ablationSet.has('pimc')),
      enableBayesian: !(allOff || ablationSet.has('bayesian')),
      enableEquivTt: !(allOff || ablationSet.has('equiv_tt')),
      enableMidPimc: !(allOff || ablationSet.has('mid_pimc')),
      enableBid: !(allOff || ablationSet.has('bid')),
      legacyLeadBonus: !legacyLeadOff
    };
  }

  return runSingleDuplexRun(cfg, hintOpts, null);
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
    childResults.sort((a, b) => a.pairIdx - b.pairIdx);
    for (let i = 0; i < childResults.length; i++) {
      const wr = childResults[i];
      allDiffs.push(wr.diff);
      allTimes.push(...wr.timing);
      batchDiffs.push(wr.diff);
      batchTimes.push(...wr.timing);
      if (batchDiffs.length >= cfg.batch || i === childResults.length - 1) {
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

function main() {
  const argv = process.argv.slice(2);
  if (argv.length > 0 || process.env.BENCH_DUPLEX === '1') {
    try {
      const cfg = parseDuplexArgs(argv);
      const result = runDuplexMode(cfg);
      if (result && typeof result.then === 'function') {
        result.catch((err) => {
          console.error(`DUPLEX-ERROR: ${err && err.message ? err.message : String(err)}`);
          process.exitCode = 1;
        });
      }
      return;
    } catch (err) {
      console.error(`DUPLEX-ERROR: ${err && err.message ? err.message : String(err)}`);
      process.exitCode = 1;
      return;
    }
  }
  const rawBenchSet = String(process.env.BENCH_SET || 'dev').trim().toLowerCase();
  if (!['dev', 'holdout', 'both'].includes(rawBenchSet)) {
    throw new Error(`未知的 BENCH_SET: "${process.env.BENCH_SET}"（仅支持 dev / holdout / both）`);
  }
  const benchSet = rawBenchSet;
  const dealCount = Math.max(8, Number(process.env.BENCH_DEALS) || 64);
  const detOpts = {
    worldCount: Number(process.env.BENCH_WORLDS) || 8,
    maxThinkMs: Number(process.env.BENCH_MAX_MS) || 500
  };
  const lockstepMode = process.env.BENCH_LOCKSTEP === '1';
  const budgetLabel = lockstepMode
    ? `${detOpts.worldCount} 世界/∞ms(lockstep确定性)`
    : `${detOpts.worldCount} 世界/${detOpts.maxThinkMs}ms`;
  const customPairsRaw = String(process.env.BENCH_PAIRS || '').trim();
  if (customPairsRaw) {
    const customMatchups = customPairsRaw
      .split(',')
      .map(s => s.trim().split(':').map(x => x.trim()))
      .filter(p => p.length === 2 && p[0] && p[1]);
    const setDefs = benchSet === 'both'
      ? [{ label: 'Dev', seedOffset: 0 }, { label: 'Holdout', seedOffset: 10000 }]
      : [{ label: benchSet === 'holdout' ? 'Holdout' : 'Dev', seedOffset: benchSet === 'holdout' ? 10000 : 0 }];
    const combinedByPair = new Map();
    for (const def of setDefs) {
      const deals = generateDeals(dealCount, def.seedOffset);
      console.log(`\n=== 攉龙 AI 自定义消融对比（${def.label} ${deals.length} 副牌 × 2 局交换庄闲，${budgetLabel}） ===`);
      for (const [a, b] of customMatchups) {
        const r = lockstepMode
          ? runDuplicateMatchupLockstep(deals, a, b, detOpts)
          : runDuplicateMatchup(deals, a, b, detOpts);
        printMatchupRow(r);
        const key = `${a}:${b}`;
        if (!combinedByPair.has(key)) combinedByPair.set(key, { algoA: a, algoB: b, diffs: [] });
        combinedByPair.get(key).diffs.push(...(r.diffs || []));
      }
    }
    if (setDefs.length > 1) {
      printCombinedStats([...combinedByPair.values()], budgetLabel);
    }
    return;
  }

  const matchups = [
    ['v1', 'stage58'],
    ['v2', 'v1'],
    ['v3', 'v2'],
    ['v4-p0', 'v3'],
    ['v4-p1', 'v4-p0'],
    ['v4', 'v4-p1'],
    ['v5', 'v4'],
    ['v5', 'v3'],
    ['v5', 'stage58'],
    ['v5', 'basic']
  ];
  const runner = lockstepMode ? runDuplicateMatchupLockstep : runDuplicateMatchup;

  const runSet = (label, deals) => {
    console.log(`\n=== ${label}（${deals.length} 副牌 × 2 局交换庄闲，确定性档位 ${detOpts.worldCount} 世界） ===`);
    const results = [];
    for (const [a, b] of matchups) {
      const r = runner(deals, a, b, detOpts);
      results.push(r);
      printMatchupRow(r);
    }
    const onlineDeals = deals.slice(0, Math.min(32, deals.length));
    console.log(`\n--- 线上算力对照档位（${onlineDeals.length} 副牌） ---`);
    const botOnlineRes = runDuplicateMatchup(onlineDeals, 'v5', 'stage58', { worldCount: 10, maxThinkMs: 8 });
    console.log('  [机器人 8ms/10世界]');
    printMatchupRow(botOnlineRes);
    const vipOnlineRes = runDuplicateMatchup(onlineDeals, 'v5', 'stage58', { worldCount: 18, maxThinkMs: 18 });
    console.log('  [VIP提示 18ms/18世界]');
    printMatchupRow(vipOnlineRes);
    return { results, botOnlineRes, vipOnlineRes };
  };

  const devDeals = generateDeals(dealCount, 0);
  const holdoutDeals = generateDeals(dealCount, 10000);

  let devRes, holdoutRes;
  if (benchSet === 'holdout') {
    holdoutRes = runSet('Holdout 留出集', holdoutDeals);
  } else if (benchSet === 'both') {
    devRes = runSet('Dev 调参集', devDeals);
    holdoutRes = runSet('Holdout 留出集', holdoutDeals);
  } else {
    devRes = runSet('Dev 调参集', devDeals);
  }

  if (devRes) {
    for (const r of devRes.results) {
      assert(
        r.avgDiff > 0,
        `预期 ${r.algoA} 复式场均净胜分高于 ${r.algoB}，实际为 ${r.avgDiff.toFixed(2)}`
      );
    }
    assert(devRes.botOnlineRes.avgDiff > 0, `预期线上机器人档位(8ms/10) v5 高于 stage58，实际为 ${devRes.botOnlineRes.avgDiff.toFixed(2)}`);
    assert(devRes.vipOnlineRes.avgDiff > 0, `预期线上VIP档位(18ms/18) v5 高于 stage58，实际为 ${devRes.vipOnlineRes.avgDiff.toFixed(2)}`);
    console.log('✅ 全部版本及线上算力档位复式发牌对比检验通过：V5 > V4 > V4-p1 > V4-p0 > V3 > V2 > V1 > Stage58 > Basic！\n');
  }
  if (devRes && holdoutRes) {
    const combinedPairs = devRes.results.map((r, idx) => ({
      algoA: r.algoA,
      algoB: r.algoB,
      diffs: [...(r.diffs || []), ...((holdoutRes.results[idx] && holdoutRes.results[idx].diffs) || [])]
    }));
    printCombinedStats(combinedPairs, budgetLabel);
  }
  if (holdoutRes) {
    console.log(`Holdout 集 v5 vs v4 avgDiff: ${holdoutRes.results.find(r => r.algoA === 'v5' && r.algoB === 'v4').avgDiff.toFixed(2)}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  generateDeals,
  playSingleDeal,
  playLockstepComparison,
  runDuplicateMatchup,
  runDuplicateMatchupLockstep,
  playDuplexLeg,
  computePairedTStat,
  computeTimingStats,
  createDealState,
  finalizeDeal,
  callAlgoHint,
  selectPlayedCards,
  applyDuplexPlay,
  buildAlignedDecisionGs,
  SEAT_TURN_ORDER,
  derivePairSeed,
  generateDuplexDeal,
  buildDealFromDeck,
  createTelemetry,
  mergeTelemetry,
  summarizeTelemetry,
  ABLATION_MATRIX_CONFIGS
};
