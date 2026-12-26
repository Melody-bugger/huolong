/**
 * 攉龙 VIP 超人类智能出牌军师引擎（Stage 93 薄门面入口）
 * 编排 ai/card-utils、ai/lead-strategy、ai/follow-strategy、ai/legacy-endgame 与 ai-belief / ai-tactics / ai-pimc。
 * 严禁读取其他玩家隐藏手牌或未公开底牌，仅基于当前玩家手牌与公开牌桌信息计算。
 */
'use strict';
const aiTactics = require('./ai-tactics');
const aiPimc = require('./ai-pimc');
const aiPointDefense = require('./ai/point-defense');
const aiMultiFollowFix = require('./ai/multi-follow-fix');
const aiTempoGuard = require('./ai/tactics-tempo-guard');
const nnAdvisorMod = require('./ai/nn-advisor');
const deepPriorMod = require('./ai/deep-prior-s129');
const { evaluateDeepSearch } = require('./ai/deep-search-engine');
const { evaluateDeepSearchV2 } = require('./ai/deep-search-v2');
const { evaluateSmartSimV3 } = require('./ai/smart-sim-v3');
const leafValueMod = require('./ai/deep-leaf-value');
const { solveFastEndgame } = require('./ai/fast-endgame-solver');
const { solveMidEndgame } = require('./ai/mid-endgame-search');
const { validateLead } = require('./rules');
const { ALGO_REGISTRY, DEFAULT_AI_FLAGS, DEFAULT_V5_WEIGHTS, MAX_ROLLOUT_CANDIDATES, MAX_THINK_MS, SEAT_TURN_ORDER, buildRemainingCardTracker, buildStage90Belief, canBeatWinner, canonicalCurrentTrick, clamp, comparePlay, compareSingleCard, countGuaranteedTricks, createSeededRng, estimateBeatProbability, evaluateTerminalPayoff, findCurrentRoundWinner, getAlgoFlags, getEffectiveSuit, getRemainingActors, getStage90Seats, groupIdenticalCards, hashPublicState, inferVoidSuits, isPartnerPlay, listSameTypeCandidates, mergeBeliefIntoMemory, pickWeightedIndex, resolveStage90Flags, resolveWeights, strictlyBeats } = require('./ai/card-utils');
const { analyzeScoreSituation, buildPublicMemory, computeBottomVsScoreTradeoff, runPimcRollout, selectRolloutCandidates } = require('./ai/follow-strategy');
const { solveEndgame } = require('./ai/legacy-endgame');
const { evaluateCandidateAnalytically, generateCandidates } = require('./ai/lead-strategy');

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
  const tacticsLeadThrow = stage90Switches.tacticsLeadThrow && stage90AlgoActive;
  const tacticsSmartLead = stage90Switches.tacticsSmartLead && stage90AlgoActive;
  const tacticsSafeLead = stage90Switches.tacticsSafeLead && stage90AlgoActive;
  const tacticsFollowRuff = stage90Switches.tacticsFollowRuff && stage90AlgoActive;
  const tacticsThreshold = stage90Switches.tacticsThreshold && stage90AlgoActive;
  const tacticsEndgameHeur = stage90Switches.tacticsEndgameHeur && stage90AlgoActive;
  const anySubTactics = tacticsLeadThrow || tacticsSmartLead || tacticsSafeLead || tacticsFollowRuff || tacticsThreshold || tacticsEndgameHeur || enableStage90Tactics;
  const enableStage90Pimc = stage90Switches.enablePimc && stage90AlgoActive;
  const stage90Seats = getStage90Seats(player, gs);
  let stage90Belief = null;
  let stage90Urgency = 1;
  if (anySubTactics || enableStage90Pimc || (stage90AlgoActive && (stage90Switches.enableMidPimc || stage90Switches.deepSearchEngine))) {
    stage90Belief = buildStage90Belief(player, gs, memory);
    if (anySubTactics && stage90Belief) {
      mergeBeliefIntoMemory(memory, stage90Belief);
    }
    if (tacticsThreshold && stage90Belief) {
      const idleScore90 = Number(gs.idleScore) || 0;
      const remainingUnseenPoints = (memory.remainingOutsideScore || 0) + (memory.tableScore || 0);
      stage90Urgency = aiTactics.calcThresholdUrgency(idleScore90, remainingUnseenPoints, options.thresholds);
    }
  }
  const stage90Eval = {
    nnAdvisor: stage90Switches.nnAdvisor && stage90AlgoActive,
    nnAdvisorV2: stage90Switches.nnAdvisorV2 && stage90AlgoActive,
    nnAdvisorV3: stage90Switches.nnAdvisorV3 && stage90AlgoActive,
    deepNnAdvisor: stage90Switches.deepNnAdvisor && stage90AlgoActive,
    deepSearchEngine: stage90Switches.deepSearchEngine && stage90AlgoActive,
    deepSearchV2: stage90Switches.deepSearchV2 && stage90AlgoActive,
    smartSimV3: stage90Switches.smartSimV3 && stage90AlgoActive,
    deepPriorS129: stage90Switches.deepPriorS129 && stage90AlgoActive,
    deepSearchLeafValue: stage90Switches.deepSearchLeafValue && stage90AlgoActive,
    enableTactics: enableStage90Tactics,
    tacticsBottom: stage90Switches.tacticsBottom && stage90AlgoActive,
    tacticsBottomOptimizer: stage90Switches.tacticsBottomOptimizer && stage90AlgoActive,
    tacticsBottomSafeGuard: stage90Switches.tacticsBottomSafeGuard && stage90AlgoActive,
    fastRolloutLeafValue: stage90Switches.fastRolloutLeafValue && stage90AlgoActive,
    fastBottomSearch: stage90Switches.fastBottomSearch && stage90AlgoActive,
    tacticsMultiFollowFix: stage90Switches.tacticsMultiFollowFix && stage90AlgoActive,
    tacticsBid: stage90Switches.tacticsBid && stage90AlgoActive,
    tacticsLeadThrow,
    tacticsSmartLead,
    tacticsSafeLead,
    tacticsFollowRuff,
    tacticsTempoGuard: stage90Switches.tacticsTempoGuard && stage90AlgoActive,
    tacticsThreshold,
    tacticsEndgameHeur,
    enablePimc: enableStage90Pimc,
    legacyLeadBonus: stage90Switches.legacyLeadBonus,
    enableBayesian: stage90Switches.enableBayesian,
    enableEquivTt: stage90Switches.enableEquivTt,
    enableMidPimc: stage90Switches.enableMidPimc,
    pointDefense: stage90Switches.pointDefense && stage90AlgoActive,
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
    const noviceCards = picked.cand && Array.isArray(picked.cand.cards) ? picked.cand.cards : [hand[0]];
    const isLeadNovice = !Array.isArray(gs.roundPlays) || gs.roundPlays.length === 0;
    const finalNoviceIds = (isLeadNovice && !validateLead(noviceCards).ok) ? [hand[0].id] : noviceCards.map(c => c.id);
    return {
      cardIds: finalNoviceIds,
      strategy: 'vip',
      analysis: noviceAnalysis
    };
  }

  const tacticsMultiFollowFix = stage90Switches.tacticsMultiFollowFix && stage90AlgoActive;
  const mffRoundPlays = Array.isArray(gs.roundPlays) ? gs.roundPlays : [];
  const mffLeadCards = mffRoundPlays.length > 0 && mffRoundPlays[0] && Array.isArray(mffRoundPlays[0].cards) ? mffRoundPlays[0].cards : null;
  let activeCandidates = candidates;
  if (tacticsMultiFollowFix && enableStage90Tactics && mffLeadCards && mffLeadCards.length >= 2) {
    const mffWinPre = findCurrentRoundWinner(mffRoundPlays, gs.trumpSuit, gs.currentLevel);
    const mffPartnerPre = !!(mffWinPre && mffWinPre.play && isPartnerPlay(player, mffWinPre.play));
    activeCandidates = aiMultiFollowFix.injectMinPointMultiCandidates(candidates, hand, mffRoundPlays, {
      trumpSuit: gs.trumpSuit,
      levelRank: gs.currentLevel,
      leadCards: mffLeadCards,
      currentWinnerIsPartner: mffPartnerPre
    });
  }
  const evaluated = activeCandidates.map(cand =>
    evaluateCandidateAnalytically(cand, player, gs, memory, situation, remainingActors, algoVersion, W, null, stage90Eval)
  );
  if (tacticsMultiFollowFix && enableStage90Tactics && mffLeadCards && mffLeadCards.length >= 2) {
    const mffWin = findCurrentRoundWinner(mffRoundPlays, gs.trumpSuit, gs.currentLevel);
    const mffPartner = !!(mffWin && mffWin.play && isPartnerPlay(player, mffWin.play));
    const mffLeadIsTrump = mffLeadCards[0] ? (mffLeadCards[0].isJoker || mffLeadCards[0].jokerType === 'big' || mffLeadCards[0].jokerType === 'small' || getEffectiveSuit(mffLeadCards[0], gs.trumpSuit, gs.currentLevel) === '__main__') : false;
    const mffMaxRank = mffLeadCards.reduce((m, c) => Math.max(m, (c && (c.value === 'A' ? 14 : c.value === 'K' ? 13 : 0)) || 0), 0);
    const mffTrickPts = memory.tableScore || 0;
    for (const item of evaluated) {
      const pc = item.cand && item.cand.cards ? item.cand.cards : [];
      const delta = aiMultiFollowFix.evaluateMultiFollowFixDelta(pc, {
        trick: mffRoundPlays,
        leadCards: mffLeadCards,
        trumpSuit: gs.trumpSuit,
        levelRank: gs.currentLevel,
        leadIsTrump: mffLeadIsTrump,
        currentWinnerIsPartner: mffPartner,
        candidateBeatsCurrent: canBeatWinner(pc, mffLeadCards[0], mffWin, gs.trumpSuit, gs.currentLevel),
        currentTrickPoints: mffTrickPts,
        isHighRiskOpponentLead: mffLeadIsTrump || mffLeadCards.length >= 3 || (mffLeadCards.length === 2 && mffMaxRank >= 13)
      });
      if (delta !== 0) item.utility += delta;
    }
  }
  if (stage90Switches.enableTactics && stage90Switches.tacticsTempoGuard && stage90AlgoActive && hand.length >= 7) {
    const tempoCtx = aiTempoGuard.buildTempoContext(gs, stage90Seats.mySeat, hand, stage90Belief);
    for (const item of evaluated) {
      const pc = item.cand && item.cand.cards ? item.cand.cards : [];
      const td = aiTempoGuard.evaluateTempoGuardDelta(pc, tempoCtx);
      if (td !== 0) item.utility += td;
    }
  }
  let priorScoresByCandidate = null;
  if (stage90Switches.enableTactics && stage90Switches.deepPriorS129 && stage90AlgoActive && hand.length >= 4 && evaluated.length >= 2) {
    const { deltas: priorDeltas, rawPriorScores } = deepPriorMod.evaluateDeepPriorS129(gs, stage90Seats.mySeat, hand, evaluated, stage90Belief);
    priorScoresByCandidate = new Map(evaluated.map((item, i) => [item, rawPriorScores[i]]));
    const isLeadPrior = !Array.isArray(gs.roundPlays) || gs.roundPlays.length === 0;
    const rawBlendW = Number(deepPriorMod.DEEP_PRIOR_S129_CONFIG.blendV2FollowWeight);
    const blendW = (!isLeadPrior && Number.isFinite(rawBlendW) && rawBlendW > 0) ? Math.min(1, rawBlendW) : 0;
    const v2Deltas = blendW > 0
      ? nnAdvisorMod.computeNnAdvisorDeltas(gs, stage90Seats.mySeat, hand, evaluated, stage90Belief, null, { tactics: !!stage90Eval.enableTactics, nnAdvisor: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisor), nnAdvisorV2: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisorV2), nnAdvisorV3: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisorV3), deepNnAdvisor: !!(stage90Eval.enableTactics && stage90Eval.deepNnAdvisor) })
      : null;
    for (let i = 0; i < evaluated.length; i++) {
      const pd = priorDeltas ? priorDeltas[i] : 0;
      const vd = v2Deltas ? v2Deltas[i] : 0;
      evaluated[i].utility += v2Deltas ? ((1 - blendW) * pd + blendW * vd) : pd;
    }
  } else if (stage90Switches.enableTactics && (stage90Switches.nnAdvisor || stage90Switches.nnAdvisorV2 || stage90Switches.nnAdvisorV3 || stage90Switches.deepNnAdvisor) && stage90AlgoActive && hand.length >= 4 && evaluated.length >= 2) {
    const deltas = nnAdvisorMod.computeNnAdvisorDeltas(gs, stage90Seats.mySeat, hand, evaluated, stage90Belief, null, { tactics: !!stage90Eval.enableTactics, nnAdvisor: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisor), nnAdvisorV2: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisorV2), nnAdvisorV3: !!(stage90Eval.enableTactics && stage90Eval.nnAdvisorV3), deepNnAdvisor: !!(stage90Eval.enableTactics && stage90Eval.deepNnAdvisor) });
    if (deltas) {
      for (let i = 0; i < evaluated.length; i++) evaluated[i].utility += deltas[i];
    }
  }
  evaluated.sort((a, b) => b.utility - a.utility);
  if (stage90AlgoActive && stage90Switches.pointDefense) {
    const pointDefenseCtx = aiPointDefense.buildPointDefenseContext(player, gs, memory, situation, remainingActors);
    aiPointDefense.applyPointDefense(evaluated, pointDefenseCtx);
    evaluated.sort((a, b) => b.utility - a.utility);
  }

  // 全员满血统一思考预算（不低于 VIP 档；deepSearchV2/smartSimV3 默认 80ms，deepSearchEngine v1 默认 40ms）
  const maxThinkExplicit = options && options.maxThinkMs !== undefined && options.maxThinkMs !== null && Number.isFinite(Number(options.maxThinkMs));
  const useDeepSearch = !!(stage90AlgoActive && stage90Switches.deepSearchEngine && hand.length >= 4 && evaluated.length >= 2);
  const useDeepSearchV2 = !!(useDeepSearch && stage90Switches.deepSearchV2);
  const useSmartSimV3 = !!(useDeepSearchV2 && stage90Switches.smartSimV3);
  const maxThinkBudget = maxThinkExplicit ? Number(options.maxThinkMs) : ((useSmartSimV3 || useDeepSearchV2) ? Math.max(MAX_THINK_MS, 80) : (useDeepSearch ? Math.max(MAX_THINK_MS, 40) : MAX_THINK_MS));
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
  // P2-1 解耦：中局 PIMC 仅由 enableMidPimc（aiFlags.midPimc）控制，不依赖 endgamePimc
  if (!stage90PimcResult && stage90AlgoActive && stage90Switches.enableMidPimc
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
  let deepSearchStats = null;
  let deepSearchV2Stats = null;
  let smartSimV3Stats = null;
  let dsRes = null;
  let best = evaluated[0];
  let bestCombined = -Infinity;

  if (useDeepSearch) {
    try {
      if (useSmartSimV3) {
        dsRes = evaluateSmartSimV3({
          gs,
          mySeat: stage90Seats.mySeat,
          hand,
          candidates: evaluated.map(item => item.cand.cards),
          baseScores: Float64Array.from(evaluated.map(item => item.utility)),
          belief: stage90Belief,
          maxThinkMs: maxThinkBudget
        });
      } else if (useDeepSearchV2) {
        dsRes = evaluateDeepSearchV2({
          gs,
          mySeat: stage90Seats.mySeat,
          hand,
          candidates: evaluated.map(item => item.cand.cards),
          baseScores: Float64Array.from(evaluated.map(item => item.utility)),
          priorScores: priorScoresByCandidate ? Float64Array.from(evaluated.map(item => priorScoresByCandidate.get(item))) : null,
          priorOptions: priorScoresByCandidate ? deepPriorMod.DEEP_PRIOR_S129_CONFIG : null,
          belief: stage90Belief,
          maxThinkMs: maxThinkBudget
        });
      } else {
        const useLeaf = !!stage90Switches.deepSearchLeafValue;
        const leafEvaluator = useLeaf ? leafValueMod.createLeafEvaluator(leafValueMod.DEEP_LEAF_CONFIG) : null;
        const dsConfig = (useLeaf && leafValueMod.DEEP_LEAF_CONFIG.leafMidTricksOverride > 0)
          ? { midTricks: leafValueMod.DEEP_LEAF_CONFIG.leafMidTricksOverride }
          : undefined;
        dsRes = evaluateDeepSearch({
          gs,
          mySeat: stage90Seats.mySeat,
          hand,
          candidates: evaluated.map(item => item.cand.cards),
          baseScores: Float64Array.from(evaluated.map(item => item.utility)),
          belief: stage90Belief,
          maxThinkMs: maxThinkBudget,
          leafEvaluator,
          ...(dsConfig ? { config: dsConfig } : {})
        });
      }
    } catch (err) {
      if (!err || !/Public remaining count mismatch|Invalid public|Infeasible public|Invalid candidate/.test(err.message || '')) {
        throw err;
      }
      dsRes = null;
    }
  }

  if (dsRes) {
    topForRollout = evaluated;
    if (useSmartSimV3) smartSimV3Stats = dsRes.stats;
    else if (useDeepSearchV2) deepSearchV2Stats = dsRes.stats;
    else deepSearchStats = dsRes.stats;
    let bestDsIdx = 0;
    let bestDsScore = dsRes.scores[0];
    for (let i = 1; i < dsRes.scores.length; i++) {
      if (dsRes.scores[i] > bestDsScore) {
        bestDsScore = dsRes.scores[i];
        bestDsIdx = i;
      }
    }
    best = evaluated[bestDsIdx];
    const usedStats = smartSimV3Stats || deepSearchV2Stats || deepSearchStats;
    pimc = { worldsUsed: usedStats.worldsRun || usedStats.stage2WorldsRun || 0, scores: new Map() };
  } else if (stage90PimcResult && stage90PimcResult.chosen && stage90PimcResult.chosen.evalItem) {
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
    quadrantLabel: dynamicTradeoff ? dynamicTradeoff.quadrantLabel : null,
    ...(deepSearchStats ? { deepSearch: deepSearchStats } : {}),
    ...(deepSearchV2Stats ? { deepSearchV2: deepSearchV2Stats } : {}),
    ...(smartSimV3Stats ? { smartSimV3: smartSimV3Stats } : {})
  };

  const finalCards = best.cand && Array.isArray(best.cand.cards) ? best.cand.cards : [hand[0]];
  const isLeadPlay = !Array.isArray(gs.roundPlays) || gs.roundPlays.length === 0;
  let finalCardIds = (isLeadPlay && !validateLead(finalCards).ok) ? [hand[0].id] : finalCards.map(c => c.id);
  const useMidEndgame = enableStage90Tactics && stage90Switches.enableTactics && stage90Switches.midEndgameSearch;
  if (useMidEndgame && hand.length >= 4 && hand.length <= 7) {
    const midFlags = { ...stage90Switches, tactics: stage90Switches.enableTactics };
    const midCards = solveMidEndgame(gs, stage90Seats.mySeat, hand, finalCards, stage90Belief, midFlags, evaluated.slice(0, 4));
    if (midCards && midCards.length > 0) finalCardIds = midCards.map(c => c.id);
  } else if (enableStage90Tactics && stage90Switches.fastEndgameSolver && hand.length >= 2 && hand.length <= (useMidEndgame ? 3 : 6)) {
    const diagnostics = options.fastEndgameDiagnostics;
    const solved = solveFastEndgame(player, gs, finalCardIds, {
      enabled: true, belief: stage90Belief, _telemetry: telemetry, diagnostics
    });
    if (solved) {
      finalCardIds = solved.cardIds;
      analysis.fastEndgame = solved.diagnostics;
    }
  }

  return {
    cardIds: finalCardIds,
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
