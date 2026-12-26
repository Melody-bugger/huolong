'use strict';
const DEFAULT_AI_FLAGS=Object.freeze({
  nnAdvisor:true,
  nnAdvisorV2:true,
  nnAdvisorV3:false,
  deepNnAdvisor:false,
  deepSearchEngine:true,
  deepSearchLeafValue:false,
  deepBottomMaster:false,
  deepSearchV2:true,
  smartSimV3:false,
  deepPriorS129:false,
  tactics:true,
  tacticsBottom:true,
  tacticsBottomOptimizer:false,
  tacticsBottomSafeGuard:false,
  tacticsMultiFollowFix:true,
  tacticsBid:true,
  tacticsLeadThrow:false,
  tacticsSmartLead:false,
  tacticsSafeLead:false,
  tacticsFollowRuff:true,
  tacticsTempoGuard:false,
  tacticsThreshold:false,
  tacticsEndgameHeur:false,
  bid:true,
  bayesian:true,
  equivTt:true,
  endgamePimc:false,
  fastEndgameSolver:true,
  fastRolloutEngine:true,
  fastRolloutLeafValue:false,
  fastBottomSearch:false,
  midEndgameSearch:false,
  midPimc:false,
  pointDefense:false
});
const ALL_OFF_AI_FLAGS=Object.freeze({
  nnAdvisor:false,
  nnAdvisorV2:false,
  nnAdvisorV3:false,
  deepNnAdvisor:false,
  deepSearchEngine:false,
  deepSearchLeafValue:false,
  deepBottomMaster:false,
  deepSearchV2:false,
  smartSimV3:false,
  deepPriorS129:false,
  enableTactics:false,
  tacticsBottom:false,
  tacticsBottomOptimizer:false,
  tacticsBottomSafeGuard:false,
  tacticsMultiFollowFix:false,
  tacticsBid:false,
  tacticsLeadThrow:false,
  tacticsSmartLead:false,
  tacticsSafeLead:false,
  tacticsFollowRuff:false,
  tacticsTempoGuard:false,
  tacticsThreshold:false,
  tacticsEndgameHeur:false,
  enablePimc:false,
  fastEndgameSolver:false,
  fastRolloutEngine:false,
  fastRolloutLeafValue:false,
  fastBottomSearch:false,
  midEndgameSearch:false,
  enableBayesian:false,
  enableEquivTt:false,
  enableMidPimc:false,
  enableBid:false,
  enablePointDefense:false,
  pointDefense:false,
  legacyLeadBonus:true
});
function resolveStage90Flags(gs,options){
  const aiFlags=(options&&options.aiFlags)||(gs&&gs.aiFlags)||null;
  const optL=options&&options.legacyLeadBonus!==undefined?options.legacyLeadBonus:undefined;
  const gsL=gs&&gs.legacyLeadBonus!==undefined?gs.legacyLeadBonus:undefined;
  const pick=(aiKey,legacyKey)=>{
    if(aiFlags&&aiFlags[aiKey]!==undefined)return !!aiFlags[aiKey];
    const o=options&&options[legacyKey]!==undefined?options[legacyKey]:undefined;
    const g=gs&&gs[legacyKey]!==undefined?gs[legacyKey]:undefined;
    if(o!==undefined)return !!o;
    if(g!==undefined)return !!g;
    return !!DEFAULT_AI_FLAGS[aiKey];
  };
  const enableTactics=pick('tactics','enableTactics');
  const pickSub=(k)=>aiFlags&&aiFlags[k]!==undefined?!!aiFlags[k]:!!DEFAULT_AI_FLAGS[k];
  const tacticsBottomOptimizer=(()=>{
    if(aiFlags&&(aiFlags.tacticsBottomOptimizer!==undefined||aiFlags.tacticsBottomCombo!==undefined))return !!(aiFlags.tacticsBottomOptimizer||aiFlags.tacticsBottomCombo);
    if(options&&(options.tacticsBottomOptimizer!==undefined||options.tacticsBottomCombo!==undefined))return !!(options.tacticsBottomOptimizer||options.tacticsBottomCombo);
    if(gs&&(gs.tacticsBottomOptimizer!==undefined||gs.tacticsBottomCombo!==undefined))return !!(gs.tacticsBottomOptimizer||gs.tacticsBottomCombo);
    return !!DEFAULT_AI_FLAGS.tacticsBottomOptimizer;
  })();
  const pickRaw=(k)=>{
    if(aiFlags&&aiFlags[k]!==undefined)return !!aiFlags[k];
    if(options&&options[k]!==undefined)return !!options[k];
    if(gs&&gs[k]!==undefined)return !!gs[k];
    return !!DEFAULT_AI_FLAGS[k];
  };
  const pointDefense=(()=>{
    if(aiFlags&&aiFlags.pointDefense!==undefined)return !!aiFlags.pointDefense;
    const o=options&&options.pointDefense!==undefined?options.pointDefense:(options&&options.enablePointDefense!==undefined?options.enablePointDefense:undefined);
    const g=gs&&gs.pointDefense!==undefined?gs.pointDefense:(gs&&gs.enablePointDefense!==undefined?gs.enablePointDefense:undefined);
    if(o!==undefined)return !!o;
    if(g!==undefined)return !!g;
    return !!DEFAULT_AI_FLAGS.pointDefense;
  })();
  return {
    nnAdvisor:pick('nnAdvisor','nnAdvisor'),
    nnAdvisorV2:pick('nnAdvisorV2','nnAdvisorV2'),
    nnAdvisorV3:pick('nnAdvisorV3','nnAdvisorV3'),
    deepNnAdvisor:pick('deepNnAdvisor','deepNnAdvisor'),
    deepSearchEngine:pick('deepSearchEngine','deepSearchEngine'),
    deepSearchLeafValue:pick('deepSearchLeafValue','deepSearchLeafValue'),
    deepBottomMaster:pick('deepBottomMaster','deepBottomMaster'),
    deepSearchV2:pick('deepSearchV2','deepSearchV2'),
    smartSimV3:pick('smartSimV3','smartSimV3'),
    deepPriorS129:pick('deepPriorS129','deepPriorS129'),
    enableTactics,
    tacticsBottom:pickSub('tacticsBottom'),
    tacticsBottomOptimizer,
    tacticsBottomSafeGuard:pickRaw('tacticsBottomSafeGuard'),
    tacticsMultiFollowFix:pickRaw('tacticsMultiFollowFix'),
    tacticsBid:pickSub('tacticsBid'),
    tacticsLeadThrow:pickSub('tacticsLeadThrow'),
    tacticsSmartLead:pickSub('tacticsSmartLead'),
    tacticsSafeLead:pickSub('tacticsSafeLead'),
    tacticsFollowRuff:pickSub('tacticsFollowRuff'),
    tacticsTempoGuard:pickSub('tacticsTempoGuard'),
    tacticsThreshold:pickSub('tacticsThreshold'),
    tacticsEndgameHeur:pickSub('tacticsEndgameHeur'),
    enablePimc:pick('endgamePimc','enablePimc'),
    fastEndgameSolver:pick('fastEndgameSolver','enableFastEndgameSolver'),
    fastRolloutEngine:pick('fastRolloutEngine','enableFastRolloutEngine'),
    fastRolloutLeafValue:pick('fastRolloutLeafValue'),
    fastBottomSearch:pick('fastBottomSearch'),
    midEndgameSearch:pick('midEndgameSearch'),
    legacyLeadBonus:optL!==undefined?!!optL:(gsL!==undefined?!!gsL:true),
    enableBayesian:pick('bayesian','enableBayesian'),
    enableEquivTt:pick('equivTt','enableEquivTt'),
    enableMidPimc:pick('midPimc','enableMidPimc'),
    pointDefense,
    enableBid:pick('bid','enableBid')
  };
}
module.exports={DEFAULT_AI_FLAGS,ALL_OFF_AI_FLAGS,resolveStage90Flags};