'use strict';
const DEFAULT_AI_FLAGS=Object.freeze({
  nnAdvisor: true,
  nnAdvisorV2: true,
  nnAdvisorV3: false,
deepNnAdvisor:false,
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
const ALL_OFF_AI_FLAGS=Object.freeze({
  nnAdvisor: false,
  nnAdvisorV2: false,
  nnAdvisorV3: false,
deepNnAdvisor:false,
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
  legacyLeadBonus: true
});
function resolveStage90Flags(gs, options) {
  const aiFlags = (options && options.aiFlags) || (gs && gs.aiFlags) || null;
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
    nnAdvisor: pick('nnAdvisor', 'nnAdvisor'),
    nnAdvisorV2: pick('nnAdvisorV2', 'nnAdvisorV2'),
    nnAdvisorV3: pick('nnAdvisorV3', 'nnAdvisorV3'),
deepNnAdvisor:pick('deepNnAdvisor','deepNnAdvisor'),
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
module.exports = { DEFAULT_AI_FLAGS, ALL_OFF_AI_FLAGS, resolveStage90Flags };
