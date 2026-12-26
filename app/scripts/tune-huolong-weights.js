/**
 * 攉龙 AI 多核坐标寻优器（Stage 100.2；锁定 bonus12/bid48，不再调参/选型）
 * 复用 benchmark-sim.js / benchmark-worker.js，仅搜索 4 个核心战术参数各 3 档并输出推荐 JSON，
 * 严禁自动修改任何业务源码。锁定评测基线 flags 已逐项对齐生产 DEFAULT_AI_FLAGS。
 *
 * 用法：
 *   node app/scripts/tune-huolong-weights.js --workers 8 --pairs 150 --train-seeds 20261224,20261225 --rounds 1
 *   node app/scripts/tune-huolong-weights.js --evaluate-holdout --pairs 200 --workers 8
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { execFileSync } = require('child_process');
const { Worker, isMainThread, workerData } = require('worker_threads');

// Stage 100.2: the locked evaluation baseline mirrors production defaults.
// Production DEFAULT_AI_FLAGS (app/games/huolong/ai/card-utils.js) maps to
// WAVE1_FLAGS item by item:
//   tactics->enableTactics, tacticsBottom->tacticsBottom, tacticsBid->tacticsBid,
//   tacticsLeadThrow->tacticsLeadThrow, tacticsSmartLead->tacticsSmartLead,
//   tacticsFollowRuff->tacticsFollowRuff, tacticsThreshold->tacticsThreshold,
//   tacticsEndgameHeur->tacticsEndgameHeur, bid->enableBid,
//   bayesian->enableBayesian, equivTt->enableEquivTt,
//   endgamePimc->enablePimc, midPimc->enableMidPimc,
//   pointDefense->enablePointDefense.
// legacyLeadBonus=true mirrors resolveStage90Flags' production default.
// Stage 98 source defaults: ai-tactics.js `sc.callPower >= 48 && sc.T >= 6`;
// lead-strategy.js FOLLOW_RUFF_PARTNER_VOID_BONUS=12.
const STAGE98_ACTUAL_BID_CALL_POWER_MIN = 48;
// Opened in Stage 100.1. Stage 100.2: production baseline record only; never
// use these seeds for promotion, tuning, or selection.
const WAVE1_HOLDOUT_SEEDS = Object.freeze([20261228, 20261229]);
const WAVE1_TRAIN_SEEDS = Object.freeze([20261224, 20261225]);
const WAVE1_HOLDOUT_THRESHOLDS = Object.freeze({
  overallDeltaMin: 0.20,
  perSeedDeltaMin: -0.50,
  p99MsMax: 5.5
});
const STAGE101_DEV_SEEDS = Object.freeze([20261224, 20261225]);
const STAGE101_HOLDOUT_SEEDS = Object.freeze([20261230, 20261231]);
const STAGE101_THRESHOLDS = Object.freeze({
  holdoutDeltaMin: 0.15,
  p99MsMax: 5.5
});
const STAGE102_SEEDS = Object.freeze([20270101, 20270102]);
const STAGE103_HOLDOUT_SEEDS = Object.freeze([20270103, 20270104]);
const STAGE104_HOLDOUT_SEEDS = Object.freeze([20270105, 20270106]);
const STAGE106_HOLDOUT_SEEDS = Object.freeze([20270107, 20270108]);
const STAGE108_HOLDOUT_SEEDS = Object.freeze([20270109, 20270110]);
// Stage 111 opened exactly once; permanently sealed after its failed verdict.
const STAGE111_HOLDOUT_SEEDS = Object.freeze([20270111, 20270112]);
// Stage112 completed once; never reopen these evaluation seeds.
const STAGE112_HOLDOUT_SEEDS = Object.freeze([20270113, 20270114]);
// Stage114 opened once; permanently sealed after its per-seed gate miss (20270116: -0.59 < -0.50).
const STAGE114_HOLDOUT_SEEDS = Object.freeze([20270115, 20270116]);
// Stage115 opened once; promoted fastRolloutEngine=true (Condition A) and permanently sealed.
const STAGE115_HOLDOUT_SEEDS = Object.freeze([20270117, 20270118]);
// Stage116 opened once; midEndgameSearch kept false (overallDelta=+0.06 < +0.20) and permanently sealed.
const STAGE116_HOLDOUT_SEEDS = Object.freeze([20270119, 20270120]);
// Stage117 opened once; fastBottomSearch kept false (overallDelta=-0.985) and permanently sealed.
const STAGE117_HOLDOUT_SEEDS = Object.freeze([20270121, 20270122]);
// Stage118 opened once; tacticsTempoGuard kept false (overallDelta=-1.235) and permanently sealed.
const STAGE118_HOLDOUT_SEEDS = Object.freeze([20270123, 20270124]);
// Stage119 opened once; fastRolloutLeafValue kept false (overallDelta=-0.89) and permanently sealed.
const STAGE119_HOLDOUT_SEEDS = Object.freeze([20270125, 20270126]);
// Stage121 opened once; promoted nnAdvisor=true (overallDelta=+1.89, both seeds positive) and permanently sealed.
const STAGE121_HOLDOUT_SEEDS = Object.freeze([20270127, 20270128]);
// Stage122 opened once; promoted nnAdvisorV2=true (overallDelta=+0.36 vs v1) and permanently sealed.
const STAGE122_HOLDOUT_SEEDS = Object.freeze([20270129, 20270130]);
// Stage123 opened once; promoted nnAdvisorV3=true (overallDelta=+0.91 vs v2) and permanently sealed.
const STAGE123_HOLDOUT_SEEDS = Object.freeze([20270131, 20270201]);
// Stage124 opened once; permanently sealed. Never re-evaluate or tune on these seeds.
const STAGE124_HOLDOUT_SEEDS = Object.freeze([20270202, 20270203, 20270204, 20270205]);
// Stage125 opened once; permanently sealed against training and re-evaluation.
const STAGE125_HOLDOUT_SEEDS = Object.freeze([20270206, 20270207, 20270208, 20270209]);
// Stage126 opened once; permanently sealed against training and re-evaluation.
const STAGE126_HOLDOUT_SEEDS = Object.freeze([20270210, 20270211, 20270212, 20270213]);
// Stage127 opened once; permanently sealed against training and re-evaluation.
const STAGE127_HOLDOUT_SEEDS = Object.freeze([20270214, 20270215, 20270216, 20270217]);
// Stage128 opened once; permanently sealed against training and re-evaluation.
const STAGE128_HOLDOUT_SEEDS = Object.freeze([20270218, 20270219, 20270220, 20270221]);
// Stage129 opened once; permanently sealed against training and re-evaluation.
const STAGE129_HOLDOUT_SEEDS = Object.freeze([20270222, 20270223, 20270224, 20270225]);
// Stage130 opened once; permanently sealed against training and re-evaluation.
const STAGE130_HOLDOUT_SEEDS = Object.freeze([20270301, 20270302, 20270303, 20270304]);
// Stage131 opened once; permanently sealed against training and re-evaluation.
const STAGE131_HOLDOUT_SEEDS = Object.freeze([20270305, 20270306, 20270307, 20270308]);
// Stage132 opened once; permanently sealed against training and re-evaluation.
const STAGE132_HOLDOUT_SEEDS = Object.freeze([20270309, 20270310, 20270311, 20270312]);
const ALL_RESERVED_HOLDOUT_SEEDS = Object.freeze([
  ...WAVE1_HOLDOUT_SEEDS,
  ...STAGE101_HOLDOUT_SEEDS,
  ...STAGE102_SEEDS,
  ...STAGE103_HOLDOUT_SEEDS,
  ...STAGE104_HOLDOUT_SEEDS,
  ...STAGE106_HOLDOUT_SEEDS,
  ...STAGE108_HOLDOUT_SEEDS,
  ...STAGE111_HOLDOUT_SEEDS,
  ...STAGE112_HOLDOUT_SEEDS,
  ...STAGE114_HOLDOUT_SEEDS,
  ...STAGE115_HOLDOUT_SEEDS,
  ...STAGE116_HOLDOUT_SEEDS,
  ...STAGE117_HOLDOUT_SEEDS,
  ...STAGE118_HOLDOUT_SEEDS,
  ...STAGE119_HOLDOUT_SEEDS,
  ...STAGE121_HOLDOUT_SEEDS,
  ...STAGE122_HOLDOUT_SEEDS,
  ...STAGE123_HOLDOUT_SEEDS,
  ...STAGE124_HOLDOUT_SEEDS,
  ...STAGE125_HOLDOUT_SEEDS,
  ...STAGE126_HOLDOUT_SEEDS,
  ...STAGE127_HOLDOUT_SEEDS,
  ...STAGE128_HOLDOUT_SEEDS,
  ...STAGE129_HOLDOUT_SEEDS,
  ...STAGE130_HOLDOUT_SEEDS,
  ...STAGE131_HOLDOUT_SEEDS,
  ...STAGE132_HOLDOUT_SEEDS
]);
const STAGE102_THRESHOLDS = Object.freeze({
  overallDeltaMin: 0.15,
  perSeedDeltaMin: -0.50,
  p99MsMax: 5.5
});
const STAGE102_DEFAULT_OUT = 'F:/huolong-review-evidence/stage102/stage102-point-defense-result.json';
const STAGE101_LOCKED_PARAMS = Object.freeze({
  FOLLOW_RUFF_PARTNER_VOID_BONUS: 12,
  BID_CALL_POWER_MIN: 48
});
const WAVE1_FLAGS = Object.freeze({
  enableTactics: true,
  tacticsBottom: true,
  tacticsBottomOptimizer: false,
  tacticsBottomSafeGuard: false,
  tacticsMultiFollowFix: true,
  tacticsBid: true,
  tacticsLeadThrow: false,
  tacticsSmartLead: false,
  tacticsSafeLead: false,
  tacticsFollowRuff: true,
  tacticsThreshold: false,
  tacticsEndgameHeur: false,
  enableBid: true,
  enablePimc: false,
  enableBayesian: true,
  enableEquivTt: true,
  enableMidPimc: false,
  enablePointDefense: false,
  legacyLeadBonus: true
});

// Exactly two Wave 1 groups are pre-registered and locked before any holdout
// evaluation. Both use the production-aligned WAVE1_FLAGS; only the locked
// parameters differ. The baseline bonus12/bid48 matches production defaults,
// so baselineVerified=true is backed by item-by-item flag/parameter equality.
const WAVE1_CONFIG_GROUPS = Object.freeze([
  Object.freeze({
    id: 'baseline_bonus12_bid48',
    label: 'baseline bonus12/bid48',
    role: 'baseline',
    baselineVerified: true,
    stage98ActualBidCallPowerMin: STAGE98_ACTUAL_BID_CALL_POWER_MIN,
    params: Object.freeze({ FOLLOW_RUFF_PARTNER_VOID_BONUS: 12, BID_CALL_POWER_MIN: 48 }),
    flags: WAVE1_FLAGS
  }),
  Object.freeze({
    id: 'bonus16_bid48',
    label: 'bonus16/bid48',
    role: 'candidate',
    baselineVerified: false,
    stage98ActualBidCallPowerMin: STAGE98_ACTUAL_BID_CALL_POWER_MIN,
    params: Object.freeze({ FOLLOW_RUFF_PARTNER_VOID_BONUS: 16, BID_CALL_POWER_MIN: 48 }),
    flags: WAVE1_FLAGS
  })
]);

function getWave1ConfigGroup(id) {
  if (!id) return null;
  const group = WAVE1_CONFIG_GROUPS.find(entry => entry.id === id);
  if (!group) throw new Error(`未知 Wave 1 config group: ${id}`);
  return group;
}

function findReservedHoldoutSeeds(seeds) {
  const reserved = new Set(ALL_RESERVED_HOLDOUT_SEEDS);
  return (Array.isArray(seeds) ? seeds : []).filter(seed => reserved.has(seed));
}

function assertWave1TrainSeeds(seeds) {
  const blocked = findReservedHoldoutSeeds(seeds);
  if (blocked.length > 0) {
    throw new Error(`Holdout seeds are reserved for the locked holdout evaluation and cannot be used as train seeds: ${blocked.join(',')}`);
  }
  return seeds;
}

if (!isMainThread) {
  // 在加载 benchmark-worker / benchmark-sim / ai-tactics 之前，于 worker 内存内注入 2 个阈值参数
  const tuneParams = (workerData && workerData.tuneParams) || {};
  const aiTacticsPath = require.resolve('../games/huolong/ai-tactics');
  let src = fs.readFileSync(aiTacticsPath, 'utf8');

  if (tuneParams.BOTTOM_SAFE_THRESHOLD !== undefined) {
    const targetBottom = 'if (bottomSafety >= 0.65)';
    if (!src.includes(targetBottom)) {
      throw new Error(`tune-huolong-weights: 未找到 ${targetBottom} 于 ${aiTacticsPath}`);
    }
    src = src.replace(targetBottom, `if (bottomSafety >= ${Number(tuneParams.BOTTOM_SAFE_THRESHOLD)})`);
  }

  if (tuneParams.BID_CALL_POWER_MIN !== undefined) {
    const targetBid = 'if (sc.callPower >= 48 && sc.T >= 6)';
    if (!src.includes(targetBid)) {
      throw new Error(`tune-huolong-weights: 未找到 ${targetBid} 于 ${aiTacticsPath}`);
    }
    src = src.replace(targetBid, `if (sc.callPower >= ${Number(tuneParams.BID_CALL_POWER_MIN)} && sc.T >= 6)`);
  }

  const mod = new Module(aiTacticsPath, module);
  mod.filename = aiTacticsPath;
  mod.paths = Module._nodeModulePaths(path.dirname(aiTacticsPath));
  require.cache[aiTacticsPath] = mod;
  mod._compile(src, aiTacticsPath);
  mod.loaded = true;

  if (workerData.stage112Forensic) {
    // Instrument the UNCHANGED Stage111 solver in this evaluation worker only.
    const solver = require('../games/huolong/ai/fast-endgame-solver');
    const { getStage90Seats } = require('../games/huolong/ai/card-utils');
    const originalSolve = solver.solveFastEndgame;
    solver.solveFastEndgame = (player, gs, ids, options = {}) => {
      const diagnostics = {};
      const result = originalSolve(player, gs, ids, { ...options, diagnostics });
      const t = options._telemetry;
      if (t) {
        const key = `stage112_h${player.hand.length}_`;
        const add = (suffix, n = 1) => { t[key + suffix] = (t[key + suffix] || 0) + n; };
        add('calls'); add('nodes', diagnostics.nodes || 0); add('cutoffs', diagnostics.cutoffs || 0);
        add('cutoffCalls', diagnostics.cutoffs > 0 ? 1 : 0); add('changed', result ? 1 : 0);
        const { mySeat, bankerSeat } = getStage90Seats(player, gs);
        if (mySeat === bankerSeat) {
          add('bankerCalls');
          const bottom = gs.visibleBottomCards || gs.bottomCards;
          if (Array.isArray(bottom) && bottom.length === 6) add('bankerWithBottom');
        }
      }
      if (options.diagnostics) Object.assign(options.diagnostics, diagnostics);
      return result;
    };
  }

  // Stage 111 evaluation: old baseline rollouts must finish their fixed worlds.
  // Only this worker's legacy Date.now is fixed; hrtime still measures real cost.
  const originalNow = Date.now;
  if (workerData.hintOpts && workerData.hintOpts.deterministicEval) Date.now = () => 0;
  try { require('./benchmark-worker'); }
  finally { Date.now = originalNow; }
} else {
  const {
    computePairedTStat,
    computeTimingStats,
    quantileSorted,
    createTelemetry,
    mergeTelemetry,
    validateAndSortPairResults,
    assertFiniteP99
  } = require('./benchmark-sim');
  const { DEFAULT_AI_FLAGS } = require('../games/huolong/ai/card-utils');
  const { SAFE_LEAD_WEIGHTS } = require('../games/huolong/ai/safe-lead');
  const { POINT_DEFENSE_WEIGHTS } = require('../games/huolong/ai/point-defense');
  const { BOTTOM_OPTIMIZER_WEIGHTS } = require('../games/huolong/ai/bottom-optimizer');
  const { BOTTOM_GUARD_WEIGHTS } = require('../games/huolong/ai/bottom-guard');
  const { MULTI_FOLLOW_FIX_WEIGHTS } = require('../games/huolong/ai/multi-follow-fix');
  const { FAST_ENDGAME_CONFIG } = require('../games/huolong/ai/fast-endgame-solver');
  const { FAST_ROLLOUT_CONFIG } = require('../games/huolong/ai/fast-rollout');
  const { MID_ENDGAME_CONFIG } = require('../games/huolong/ai/mid-endgame-search');
  const { FAST_BOTTOM_CONFIG } = require('../games/huolong/ai/fast-bottom-search');
  const { TEMPO_GUARD_CONFIG } = require('../games/huolong/ai/tactics-tempo-guard');
  const { LEAF_VALUE_CONFIG } = require('../games/huolong/ai/rollout-leaf-value');
  const { NN_ADVISOR_CONFIG, NN_ADVISOR_V2_CONFIG, NN_ADVISOR_V3_CONFIG, DEEP_NN_ADVISOR_CONFIG } = require('../games/huolong/ai/nn-advisor');
  const { DEEP_SEARCH_CONFIG } = require('../games/huolong/ai/deep-search-engine');
  const { DEEP_LEAF_CONFIG } = require('../games/huolong/ai/deep-leaf-value');
  const { DEEP_BOTTOM_CONFIG } = require('../games/huolong/ai/deep-bottom-master');
  const { DEEP_SEARCH_V2_CONFIG } = require('../games/huolong/ai/deep-search-v2');
  const { SMART_SIM_V3_CONFIG } = require('../games/huolong/ai/smart-sim-v3');
  const { DEEP_PRIOR_S129_CONFIG } = require('../games/huolong/ai/deep-prior-s129');

  const EVAL_FLAG_MAP = Object.freeze({
    nnAdvisor: 'nnAdvisor',
    nnAdvisorV2: 'nnAdvisorV2',
    nnAdvisorV3: 'nnAdvisorV3',
    deepNnAdvisor: 'deepNnAdvisor',
    deepSearchEngine: 'deepSearchEngine',
    deepSearchLeafValue: 'deepSearchLeafValue',
    deepBottomMaster: 'deepBottomMaster',
    deepSearchV2: 'deepSearchV2',
    smartSimV3: 'smartSimV3',
    deepPriorS129: 'deepPriorS129',
    fastEndgameSolver: 'fastEndgameSolver',
    fastRolloutEngine: 'fastRolloutEngine',
    fastRolloutLeafValue: 'fastRolloutLeafValue',
    fastBottomSearch: 'fastBottomSearch',
    midEndgameSearch: 'midEndgameSearch',
    tacticsTempoGuard: 'tacticsTempoGuard',
    tacticsBottomOptimizer: 'tacticsBottomOptimizer',
    tacticsBottomCombo: 'tacticsBottomOptimizer',
    tacticsBottomSafeGuard: 'tacticsBottomSafeGuard',
    tacticsMultiFollowFix: 'tacticsMultiFollowFix',
    tacticsSafeLead: 'tacticsSafeLead',
    tacticsSmartLead: 'tacticsSmartLead',
    tacticsLeadThrow: 'tacticsLeadThrow',
    tacticsFollowRuff: 'tacticsFollowRuff',
    tacticsThreshold: 'tacticsThreshold',
    tacticsEndgameHeur: 'tacticsEndgameHeur',
    tacticsBottom: 'tacticsBottom',
    tacticsBid: 'tacticsBid',
    pointDefense: 'enablePointDefense',
    enablePointDefense: 'enablePointDefense',
    enablePimc: 'enablePimc',
    enableMidPimc: 'enableMidPimc',
    enableBayesian: 'enableBayesian',
    enableEquivTt: 'enableEquivTt',
    enableBid: 'enableBid'
  });

  const KEY_SOURCE_FILES = Object.freeze([
    'app/games/huolong/ai/nn-advisor.js',
    'app/games/huolong/ai/nn-deep-features.js',
    'app/games/huolong/ai/nn-deep-net.js',
    'app/games/huolong/ai/nn-deep-v1.bin',
    'app/games/huolong/ai/soft-belief.js',
    'app/games/huolong/ai/deep-search-engine.js',
    'app/games/huolong/ai/deep-leaf-value.js',
    'app/games/huolong/ai/nn-leaf-v1.bin',
    'app/games/huolong/ai/deep-bottom-master.js',
    'app/games/huolong/ai/deep-search-v2.js',
    'app/games/huolong/ai/smart-world-belief.js',
    'app/games/huolong/ai/smart-sim-v3.js',
    'app/games/huolong/ai/deep-prior-s129.js',
    'app/games/huolong/ai/nn-prior-s129.bin',
    'app/games/huolong/ai/nn-features.js',
    'app/games/huolong/ai/nn-mlp.js',
    'app/games/huolong/ai/nn-weights-v2.json',
    'app/games/huolong/ai/nn-weights-v3-lead.json',
    'app/games/huolong/ai/nn-weights-v3-follow.json',
    'app/games/huolong/ai/fast-endgame-solver.js',
    'app/games/huolong/ai/fast-rollout.js',
    'app/games/huolong/ai/rollout-leaf-value.js',
    'app/games/huolong/ai/fast-bottom-search.js',
    'app/games/huolong/ai/mid-endgame-search.js',
    'app/games/huolong/ai/tactics-tempo-guard.js',
    'app/games/huolong/ai/follow-strategy.js',
    'app/games/huolong/ai/fast-kernel.js',
    'app/games/huolong/ai/multi-follow-fix.js',
    'app/games/huolong/ai/bottom-guard.js',
    'app/games/huolong/ai/bottom-optimizer.js',
    'app/games/huolong/ai/safe-lead.js',
    'app/games/huolong/ai/point-defense.js',
    'app/games/huolong/ai/lead-strategy.js',
    'app/games/huolong/ai/card-utils.js',
    'app/games/huolong/ai-tactics.js',
    'app/games/huolong/hint-ai.js',
    'app/games/huolong/bot.js',
    'app/games/huolong/turn-flow.js',
    'app/scripts/benchmark-sim.js',
    'app/scripts/benchmark-worker.js',
    'app/scripts/tune-huolong-weights.js'
  ]);

  const GENERIC_FLAG_THRESHOLDS = Object.freeze({
    overallDeltaMin: 0.15,
    perSeedDeltaMin: -0.50,
    p99MsMax: 5.5
  });

  function collectKeySourceHashes() {
    const repoRoot = path.resolve(__dirname, '../..');
    const out = {};
    for (const rel of KEY_SOURCE_FILES) {
      const abs = path.join(repoRoot, rel);
      if (fs.existsSync(abs)) {
        const buf = fs.readFileSync(abs);
        out[rel] = crypto.createHash('sha256').update(buf).digest('hex');
      } else {
        out[rel] = null;
      }
    }
    return out;
  }

  const PARAM_GRID = Object.freeze({
    BOTTOM_SAFE_THRESHOLD: Object.freeze([0.60, 0.65, 0.72]),
    BID_CALL_POWER_MIN: Object.freeze([42, 46, 50]),
    FOLLOW_RUFF_PARTNER_VOID_BONUS: Object.freeze([12, 16, 20]),
    SMART_LEAD_ENEMY_VOID_PENALTY: Object.freeze([12, 16, 22])
  });

  const DEFAULT_PARAMS = Object.freeze({
    BOTTOM_SAFE_THRESHOLD: 0.65,
    BID_CALL_POWER_MIN: 48,
    FOLLOW_RUFF_PARTNER_VOID_BONUS: 12,
    SMART_LEAD_ENEMY_VOID_PENALTY: 16
  });

  function buildEvalFlags(overrides = {}) {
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
      enableBid: DEFAULT_AI_FLAGS.bid !== false,
      tacticsFollowRuff: DEFAULT_AI_FLAGS.tacticsFollowRuff !== false,
      tacticsTempoGuard: DEFAULT_AI_FLAGS.tacticsTempoGuard === true,
      tacticsSmartLead: DEFAULT_AI_FLAGS.tacticsSmartLead !== false,
      tacticsSafeLead: DEFAULT_AI_FLAGS.tacticsSafeLead !== false,
      enableBayesian: DEFAULT_AI_FLAGS.bayesian !== false,
      enableEquivTt: DEFAULT_AI_FLAGS.equivTt !== false,
      enablePimc: DEFAULT_AI_FLAGS.endgamePimc !== false,
      enableMidPimc: DEFAULT_AI_FLAGS.midPimc !== false,
      enablePointDefense: DEFAULT_AI_FLAGS.pointDefense !== false,
      tacticsLeadThrow: DEFAULT_AI_FLAGS.tacticsLeadThrow !== false,
      tacticsThreshold: DEFAULT_AI_FLAGS.tacticsThreshold !== false,
      tacticsEndgameHeur: DEFAULT_AI_FLAGS.tacticsEndgameHeur !== false,
      legacyLeadBonus: true,
      ...overrides
    };
  }

  function parseArgs(argv = process.argv.slice(2)) {
    const opts = {
      workers: Math.max(1, Math.min(os.cpus().length - 1, 8)),
      pairs: 150,
      trainSeeds: [...WAVE1_TRAIN_SEEDS],
      rounds: 1,
      worlds: 8,
      maxMs: 500,
      configGroup: null,
      evaluateHoldout: false,
      evaluatePointDefense: false,
      evaluateStage102: false,
      evaluateFlag: null,
      evalSeeds: null,
      pointDefenseSet: 'both',
      outPath: null,
      trainSeedsProvided: false
    };
    const takeVal = (key, i, inlineVal) => {
      if (inlineVal !== undefined) return inlineVal;
      if (i + 1 >= argv.length) throw new Error(`参数 --${key} 缺少取值`);
      return argv[i + 1];
    };
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (!arg.startsWith('--')) throw new Error(`无法识别的参数: ${arg}`);
      if (arg === '--evaluate-holdout') {
        opts.evaluateHoldout = true;
        continue;
      }
      if (arg === '--evaluate-point-defense') {
        opts.evaluatePointDefense = true;
        continue;
      }
      if (arg === '--evaluate-stage102') {
        opts.evaluateStage102 = true;
        continue;
      }
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      const inlineVal = eq >= 0 ? arg.slice(eq + 1) : undefined;
      const raw = takeVal(key, i, inlineVal);
      if (inlineVal === undefined) i++;
      if (key === 'evaluate-flag') {
        const flagName = String(raw).trim();
        if (!Object.prototype.hasOwnProperty.call(EVAL_FLAG_MAP, flagName)) {
          throw new Error(`未知 flag: ${flagName}（支持 ${Object.keys(EVAL_FLAG_MAP).join(', ')}）`);
        }
        opts.evaluateFlag = flagName;
        continue;
      }
      if (key === 'stage112-phase') {
        if (!['forensic', 'dev', 'consistency', 'holdout'].includes(raw)) throw new Error('Invalid Stage112 phase');
        opts.stage112Phase = raw;
        continue;
      }
      if (key === 'seeds') {
        const seeds = String(raw).split(',').map(s => s.trim()).filter(Boolean).map(Number);
        if (seeds.length === 0 || !seeds.every(Number.isInteger)) {
          throw new Error(`--seeds 必须为逗号分隔的整数，实际: ${raw}`);
        }
        opts.evalSeeds = seeds;
        continue;
      }
      if (key === 'out' || key === 'out-json') {
        const trimmed = String(raw).trim();
        if (!trimmed) throw new Error(`--${key} 不能为空`);
        opts.outPath = trimmed;
        continue;
      }
      if (key === 'set') {
        const setName = String(raw).trim().toLowerCase();
        if (!['dev', 'holdout', 'both'].includes(setName)) {
          throw new Error(`--set 仅支持 dev/holdout/both，实际: ${raw}`);
        }
        opts.pointDefenseSet = setName;
        continue;
      }
      if (key === 'workers') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1 || n > 8) throw new Error(`--workers 必须为 1..8 的整数，实际: ${raw}`);
        opts.workers = n;
        continue;
      }
      if (key === 'pairs') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 2) throw new Error(`--pairs 必须为 >=2 的整数，实际: ${raw}`);
        opts.pairs = n;
        continue;
      }
      if (key === 'train-seeds') {
        const seeds = String(raw).split(',').map(s => s.trim()).filter(Boolean).map(Number);
        if (seeds.length === 0 || !seeds.every(Number.isInteger)) {
          throw new Error(`--train-seeds 必须为逗号分隔的整数，实际: ${raw}`);
        }
        opts.trainSeeds = assertWave1TrainSeeds(seeds);
        opts.trainSeedsProvided = true;
        continue;
      }
      if (key === 'config-group') {
        const group = getWave1ConfigGroup(String(raw));
        opts.configGroup = group.id;
        continue;
      }
      if (key === 'rounds') {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) throw new Error(`--rounds 必须为正整数，实际: ${raw}`);
        opts.rounds = n;
        continue;
      }
      if (key === 'worlds' || key === 'max-ms') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`--${key} 必须为正数，实际: ${raw}`);
        if (key === 'worlds') opts.worlds = n;
        else opts.maxMs = n;
        continue;
      }
      throw new Error(`未知参数: --${key}`);
    }
    return opts;
  }

  function paramKey(params) {
    return Object.keys(PARAM_GRID).map(k => `${k}=${params[k]}`).join('|');
  }

  function assertWorkerCount(workers) {
    const n = Number(workers);
    if (!Number.isInteger(n) || n < 1 || n > 8) {
      throw new Error(`workers 必须为 1..8 的整数，实际: ${workers}`);
    }
    return n;
  }

  function readGitHead() {
    try {
      return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: path.resolve(__dirname, '../..') }).trim();
    } catch (_e) {
      return 'unknown';
    }
  }

  function readGitDirty() {
    try {
      const status = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8', cwd: path.resolve(__dirname, '../..') });
      return status.trim().length > 0;
    } catch (_e) {
      return null;
    }
  }

  function writeJsonFileSafe(filePath, payload) {
    const absPath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, JSON.stringify(payload, null, 2), 'utf8');
    return absPath;
  }

  function runTunedWorkerChunk(pairIndices, seed, params, evalFlags, opts, baseFlags = undefined) {
    return new Promise((resolve, reject) => {
      const workerEnv = { ...process.env };
      if (params.FOLLOW_RUFF_PARTNER_VOID_BONUS !== undefined) {
        workerEnv.HUOLONG_FOLLOW_RUFF_PARTNER_VOID_BONUS = String(params.FOLLOW_RUFF_PARTNER_VOID_BONUS);
      }
      if (params.SMART_LEAD_ENEMY_VOID_PENALTY !== undefined) {
        workerEnv.HUOLONG_SMART_LEAD_ENEMY_VOID_PENALTY = String(params.SMART_LEAD_ENEMY_VOID_PENALTY);
      }
      const worker = new Worker(__filename, {
        workerData: {
          pairIndices,
          masterSeed: seed,
          newAlgo: 'v5',
          baseAlgo: 'v5',
          newFlags: evalFlags,
          baseFlags,
          stage112Forensic: opts.stage112Phase === 'forensic',
          hintOpts: { worldCount: opts.worlds, maxThinkMs: opts.maxMs, deterministicEval: opts.evaluateFlag === 'fastEndgameSolver' },
          tuneParams: { ...params }
        },
        env: workerEnv
      });
      let resultMsg = null;
      let workerErr = null;
      worker.on('message', (msg) => {
        if (msg && msg.ok) resultMsg = msg;
        else workerErr = new Error((msg && msg.error) || 'Tune worker failed');
      });
      worker.on('error', (err) => {
        workerErr = err instanceof Error ? err : new Error(String(err));
      });
      worker.on('exit', (code) => {
        if (code !== 0) {
          reject(workerErr || new Error(`Tune worker exited with code ${code}`));
          return;
        }
        if (workerErr) {
          reject(workerErr);
          return;
        }
        if (!resultMsg) {
          reject(new Error(`Tune worker exited without reporting result (code ${code})`));
          return;
        }
        resolve({ results: resultMsg.results, telemetry: resultMsg.telemetry });
      });
    });
  }

  function buildEvalSummary(params, allDiffs, allTimes, wallSec, telemetry) {
    const stats = computePairedTStat(allDiffs);
    const timing = computeTimingStats(allTimes);
    const sortedTimes = [...allTimes].sort((a, b) => a - b);
    const p99Ms = assertFiniteP99(quantileSorted(sortedTimes, 0.99), 'buildEvalSummary.p99Ms');
    return {
      params: { ...params },
      pairs: allDiffs.length,
      d: Number(stats.mean.toFixed(4)),
      sd: Number(stats.sd.toFixed(4)),
      SE: Number(stats.se.toFixed(4)),
      t: Number.isFinite(stats.t) ? Number(stats.t.toFixed(4)) : stats.t,
      meanMs: Number((timing.meanMs || 0).toFixed(3)),
      p99Ms: Number(p99Ms.toFixed(3)),
      decisions: timing.count,
      wallSec: Number(wallSec.toFixed(2)),
      actualBottomCalls: telemetry.actualBottomCalls,
      actualBottomDiffs: telemetry.actualBottomDiffs,
      actualBidCalls: telemetry.actualBidCalls,
      actualBidDiffs: telemetry.actualBidDiffs,
      fastEndgameTelemetry: Object.fromEntries(Object.entries(telemetry).filter(([key]) => key.startsWith('fastEndgame'))),
      stage112Telemetry: Object.fromEntries(Object.entries(telemetry).filter(([key]) => key.startsWith('stage112_')))
    };
  }

  async function evaluateParamsMultiWorkerOnSeeds(params, opts, evalFlags, seeds, baseFlags = undefined) {
    const wallStart = Date.now();
    const allDiffs = [];
    const allTimes = [];
    const telemetry = createTelemetry();
    const workerCount = assertWorkerCount(opts.workers);
    const perSeed = [];
    const diffsBySeed = [];
    const rawBySeed = [];

    for (const seed of seeds) {
      const seedDiffs = [];
      const seedTimes = [];
      const seedTelemetry = createTelemetry();
      const chunkSize = Math.ceil(opts.pairs / workerCount);
      const childResults = [];
      const childPromises = [];
      for (let w = 0; w < workerCount; w++) {
        const startIdx = w * chunkSize;
        const endIdx = Math.min(startIdx + chunkSize, opts.pairs);
        if (startIdx >= opts.pairs) break;
        const indices = [];
        for (let j = startIdx; j < endIdx; j++) indices.push(j);
        childPromises.push(
          runTunedWorkerChunk(indices, seed, params, evalFlags, opts, baseFlags).then(({ results, telemetry: wt }) => {
            childResults.push(...results);
            mergeTelemetry(telemetry, wt);
            mergeTelemetry(seedTelemetry, wt);
            for (const [key, value] of Object.entries(wt)) if (key.startsWith('stage112_')) {
              telemetry[key] = (telemetry[key] || 0) + value;
              seedTelemetry[key] = (seedTelemetry[key] || 0) + value;
            }
          })
        );
      }
      await Promise.all(childPromises);
      const sortedResults = validateAndSortPairResults(childResults, opts.pairs);
      const seedRaw = [];
    const seedCtrlTimes = [];
      for (const wr of sortedResults) {
        seedDiffs.push(wr.diff);
        seedTimes.push(...wr.timing);
        if (Array.isArray(wr.ctrlTiming)) seedCtrlTimes.push(...wr.ctrlTiming);
        seedRaw.push({
          pairIdx: wr.pairIdx,
          diff: wr.diff,
          legABankerPayoff: wr.legABankerPayoff,
          legBIdlePayoff: wr.legBIdlePayoff,
          kouDiA: wr.kouDiA,
          kouDiB: wr.kouDiB,
          finalIdleScoreA: wr.finalIdleScoreA,
          finalIdleScoreB: wr.finalIdleScoreB,
          trumpSuitA: wr.trumpSuitA,
          trumpSuitB: wr.trumpSuitB,
          decisionCount: Array.isArray(wr.timing) ? wr.timing.length : 0,
          timingMs: Array.isArray(wr.timing) ? wr.timing.map(v => Number(v.toFixed(4))) : [],
          ctrlTimingMs: Array.isArray(wr.ctrlTiming) ? wr.ctrlTiming.map(v => Number(v.toFixed(4))) : []
        });
      }
      const seedSummary = buildEvalSummary(params, seedDiffs, seedTimes, 0, seedTelemetry);
      const sortedCtrlTimes = [...seedCtrlTimes].sort((a, b) => a - b);
      const ctrlP99Ms = sortedCtrlTimes.length ? Number(quantileSorted(sortedCtrlTimes, 0.99).toFixed(3)) : null;
      perSeed.push({
        seed,
        pairs: seedSummary.pairs,
        d: seedSummary.d,
        sd: seedSummary.sd,
        SE: seedSummary.SE,
        t: seedSummary.t,
        meanMs: seedSummary.meanMs,
        p99Ms: seedSummary.p99Ms,
        ctrlP99Ms,
        fastEndgameTelemetry: seedSummary.fastEndgameTelemetry,
        stage112Telemetry: seedSummary.stage112Telemetry,
        decisions: seedSummary.decisions
      });
      diffsBySeed.push({ seed, diffs: seedDiffs });
      rawBySeed.push({ seed, samples: seedRaw });
      allDiffs.push(...seedDiffs);
      allTimes.push(...seedTimes);
    }

    const wallSec = (Date.now() - wallStart) / 1000;
    const summary = buildEvalSummary(params, allDiffs, allTimes, wallSec, telemetry);
    return { summary, perSeed, diffsBySeed, rawBySeed };
  }

  async function evaluateParamsMultiWorker(params, opts, evalFlags = buildEvalFlags(), cache = null) {
    assertWave1TrainSeeds(opts.trainSeeds);
    const key = paramKey(params);
    if (cache && cache.has(key)) return cache.get(key);
    const { summary } = await evaluateParamsMultiWorkerOnSeeds(params, opts, evalFlags, opts.trainSeeds);
    if (cache) cache.set(key, summary);
    return summary;
  }

  function computeWave1HoldoutVerdict(baseline, candidate) {
    if (!baseline || !candidate) throw new Error('holdout 裁决缺少 baseline 或 candidate 结果');
    const perSeed = WAVE1_HOLDOUT_SEEDS.map((seed) => {
      const b = baseline.perSeed.find(s => s.seed === seed);
      const c = candidate.perSeed.find(s => s.seed === seed);
      if (!b || !c) throw new Error(`holdout 结果缺少种子 ${seed}`);
      return {
        seed,
        baselineD: b.d,
        candidateD: c.d,
        delta: Number((c.d - b.d).toFixed(4)),
        baselineP99Ms: b.p99Ms,
        candidateP99Ms: c.p99Ms
      };
    });
    const overallDelta = Number((candidate.summary.d - baseline.summary.d).toFixed(4));
    const maxCandidateP99Ms = Math.max(...perSeed.map(s => assertFiniteP99(s.candidateP99Ms, `wave1_holdout.seed_${s.seed}`)));
    // Stage 102.1：旧 evaluate-holdout 仅作历史统计记录，不生成晋级判定字段
    return {
      recordOnly: true,
      overallDelta,
      maxCandidateP99Ms,
      perSeed
    };
  }

  function validateWave1HoldoutOptions(opts) {
    if (opts.configGroup) {
      throw new Error('holdout 评估只运行已锁定的两组配置，不接受 --config-group');
    }
    if (opts.trainSeedsProvided) {
      throw new Error('holdout 评估只使用保留种子，不接受 --train-seeds');
    }
  }

  async function runWave1HoldoutEvaluation(opts) {
    validateWave1HoldoutOptions(opts);
    const results = [];
    for (const group of WAVE1_CONFIG_GROUPS) {
      const { summary, perSeed } = await evaluateParamsMultiWorkerOnSeeds(group.params, opts, group.flags, WAVE1_HOLDOUT_SEEDS);
      results.push({
        id: group.id,
        label: group.label,
        role: group.role,
        params: { ...group.params },
        flags: { ...group.flags },
        summary,
        perSeed
      });
    }
    const baseline = results.find(r => r.role === 'baseline');
    const candidate = results.find(r => r.role === 'candidate');
    const verdict = computeWave1HoldoutVerdict(baseline, candidate);
    console.log('[WAVE1_HOLDOUT][RECORD_ONLY] 旧种子 20261228/20261229 仅供历史基线记录，不参与新门槛裁决。');
    return {
      recordOnly: true,
      participatesInNewVerdict: false,
      groups: results,
      holdoutSeeds: [...WAVE1_HOLDOUT_SEEDS],
      pairsPerSeed: opts.pairs,
      worlds: opts.worlds,
      maxMs: opts.maxMs,
      verdict
    };
  }

  function validateStage101Options(opts) {
    if (opts.evaluateHoldout) {
      throw new Error('point-defense 评估不接受 --evaluate-holdout');
    }
    if (opts.configGroup) {
      throw new Error('point-defense 评估只使用锁定参数，不接受 --config-group');
    }
    if (opts.trainSeedsProvided) {
      throw new Error('point-defense 评估只使用固定 dev/holdout 种子，不接受 --train-seeds');
    }
    if (!['dev', 'holdout', 'both'].includes(opts.pointDefenseSet)) {
      throw new Error(`point-defense --set 仅支持 dev/holdout/both，实际: ${opts.pointDefenseSet}`);
    }
  }

  async function evaluateStage101PointDefenseSet(setName, seeds, opts) {
    const params = STAGE101_LOCKED_PARAMS;
    const offFlags = buildEvalFlags({ enablePointDefense: false });
    const onFlags = buildEvalFlags({ enablePointDefense: true });
    // Stage 102：point-defense 直接 on vs off 复式镜像对战（消除共同旧对手间接差值）
    const direct = await evaluateParamsMultiWorkerOnSeeds(params, opts, onFlags, seeds, offFlags);
    const perSeed = seeds.map((seed) => {
      const s = direct.perSeed.find(entry => entry.seed === seed);
      if (!s) throw new Error(`Stage 101 结果缺少种子 ${seed}`);
      const p99 = assertFiniteP99(s.p99Ms, `pointDefense.${setName}.seed_${seed}`);
      return {
        seed,
        delta: s.d,
        SE: s.SE,
        t: s.t,
        treatmentP99Ms: p99,
        decisions: s.decisions
      };
    });
    const overallDelta = direct.summary.d;
    const maxTreatmentP99Ms = Math.max(...perSeed.map(s => s.treatmentP99Ms));
    const pairedAll = [];
    const pairedPerSeed = seeds.map((seed, idx) => {
      const entry = direct.diffsBySeed[idx];
      if (!entry || entry.seed !== seed || entry.diffs.length !== opts.pairs) {
        throw new Error(`样本完整性校验失败：seed=${seed} 期望 ${opts.pairs} 副，实际 ${entry ? entry.diffs.length : 0} 副`);
      }
      pairedAll.push(...entry.diffs);
      const st = computePairedTStat(entry.diffs);
      return {
        seed,
        n: entry.diffs.length,
        meanDelta: Number(st.mean.toFixed(4)),
        SE: Number(st.se.toFixed(4)),
        t: Number.isFinite(st.t) ? Number(st.t.toFixed(4)) : st.t
      };
    });
    const pairedStats = computePairedTStat(pairedAll);
    const pairedDelta = {
      n: pairedAll.length,
      meanDelta: Number(pairedStats.mean.toFixed(4)),
      SE: Number(pairedStats.se.toFixed(4)),
      t: Number.isFinite(pairedStats.t) ? Number(pairedStats.t.toFixed(4)) : pairedStats.t,
      perSeed: pairedPerSeed
    };
    return {
      set: setName,
      mode: 'direct-on-vs-off',
      seeds: [...seeds],
      params: { ...params },
      newFlags: { ...onFlags },
      baseFlags: { ...offFlags },
      summary: direct.summary,
      perSeed,
      overallDelta,
      maxTreatmentP99Ms,
      pairedDelta,
      rawBySeed: direct.rawBySeed
    };
  }

  function computeStage101Verdict(sets) {
    const dev = sets.find(s => s.set === 'dev') || null;
    const holdout = sets.find(s => s.set === 'holdout') || null;
    const p99Values = sets.map(s => assertFiniteP99(s.maxTreatmentP99Ms, `stage101.${s.set}.maxTreatmentP99Ms`));
    const maxTreatmentP99Ms = p99Values.length ? Math.max(...p99Values) : null;
    // Stage 102.1 补充：旧 Stage 101 种子（20261230/20261231）仅作历史记录，不输出任何晋级判定字段
    return {
      recordOnly: true,
      devDelta: dev ? dev.overallDelta : null,
      holdoutDelta: holdout ? holdout.overallDelta : null,
      maxTreatmentP99Ms
    };
  }

  function computeStage102Verdict(resultSet) {
    if (!resultSet || !Array.isArray(resultSet.perSeed) || resultSet.perSeed.length === 0) {
      throw new Error('Stage 102 裁决缺少 perSeed 结果');
    }
    const overallDelta = resultSet.overallDelta;
    const p99Values = resultSet.perSeed.map(s => assertFiniteP99(s.treatmentP99Ms, `stage102.seed_${s.seed}`));
    const maxTreatmentP99Ms = Math.max(...p99Values);
    const overallPass = overallDelta >= STAGE102_THRESHOLDS.overallDeltaMin;
    const perSeedPass = resultSet.perSeed.every(s => s.delta > STAGE102_THRESHOLDS.perSeedDeltaMin);
    const p99Pass = maxTreatmentP99Ms <= STAGE102_THRESHOLDS.p99MsMax;
    return {
      thresholds: STAGE102_THRESHOLDS,
      overallDelta,
      maxTreatmentP99Ms,
      perSeedDeltas: resultSet.perSeed.map(s => ({ seed: s.seed, delta: s.delta, treatmentP99Ms: s.treatmentP99Ms })),
      overallPass,
      perSeedPass,
      p99Pass,
      passed: overallPass && perSeedPass && p99Pass
    };
  }

  async function runStage102PointDefenseEvaluation(opts) {
    assertWorkerCount(opts.workers);
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const resultSet = await evaluateStage101PointDefenseSet('stage102', STAGE102_SEEDS, opts);
    const verdict = computeStage102Verdict(resultSet);
    const finishedAt = new Date().toISOString();
    const totalWallSec = Number(((Date.now() - t0) / 1000).toFixed(2));
    const output = {
      stage: 'stage102',
      mode: 'direct-on-vs-off',
      nodeVersion: process.version,
      gitHead: readGitHead(),
      exitCode: 0,
      startedAt,
      finishedAt,
      wallSec: totalWallSec,
      seeds: [...STAGE102_SEEDS],
      pairsPerSeed: opts.pairs,
      workers: opts.workers,
      worlds: opts.worlds,
      maxMs: opts.maxMs,
      params: { ...STAGE101_LOCKED_PARAMS },
      result: resultSet,
      verdict,
      recommendedDefaultPointDefense: verdict.passed
    };
    const outFile = writeJsonFileSafe(opts.outPath || STAGE102_DEFAULT_OUT, output);
    console.log(`[STAGE102] mode=direct-on-vs-off overallDelta=${resultSet.overallDelta} pairedSE=${resultSet.pairedDelta.SE} pairedT=${resultSet.pairedDelta.t} maxTreatP99=${verdict.maxTreatmentP99Ms} wallSec=${totalWallSec}s node=${output.nodeVersion} gitHead=${output.gitHead}`);
    for (const s of resultSet.perSeed) {
      console.log(`[STAGE102] seed=${s.seed} delta=${s.delta} SE=${s.SE} t=${s.t} p99Ms=${s.treatmentP99Ms} decisions=${s.decisions}`);
    }
    console.log(`[STAGE102] verdict passed=${verdict.passed} overallPass=${verdict.overallPass} perSeedPass=${verdict.perSeedPass} p99Pass=${verdict.p99Pass} savedTo=${outFile}`);
    return { ...output, savedTo: outFile };
  }

  async function runStage101PointDefenseEvaluation(opts) {
    validateStage101Options(opts);
    const sets = [];
    if (opts.pointDefenseSet === 'dev' || opts.pointDefenseSet === 'both') {
      sets.push(await evaluateStage101PointDefenseSet('dev', STAGE101_DEV_SEEDS, opts));
    }
    if (opts.pointDefenseSet === 'holdout' || opts.pointDefenseSet === 'both') {
      sets.push(await evaluateStage101PointDefenseSet('holdout', STAGE101_HOLDOUT_SEEDS, opts));
    }
    const stats = computeStage101Verdict(sets);
    for (const s of sets) {
      console.log(`[STAGE101][RECORD_ONLY] set=${s.set} mode=${s.mode} delta=${s.overallDelta} pairedSE=${s.pairedDelta.SE} pairedT=${s.pairedDelta.t} maxTreatP99=${s.maxTreatmentP99Ms}`);
    }
    console.log('[STAGE101][RECORD_ONLY] 旧种子 20261230/20261231 仅供历史记录，不输出晋级判定。');
    return {
      recordOnly: true,
      nodeVersion: process.version,
      gitHead: readGitHead(),
      sets,
      stats,
      devSeeds: [...STAGE101_DEV_SEEDS],
      holdoutSeeds: [...STAGE101_HOLDOUT_SEEDS],
      pairsPerSeed: opts.pairs,
      workers: opts.workers,
      worlds: opts.worlds,
      maxMs: opts.maxMs
    };
  }

  function computeGenericFlagVerdict(resultSet, seeds = null, thresholds = GENERIC_FLAG_THRESHOLDS) {
    if (!resultSet || !Array.isArray(resultSet.perSeed) || resultSet.perSeed.length === 0) {
      throw new Error('通用 flag 裁决缺少 perSeed 结果');
    }
    const overallDelta = resultSet.overallDelta;
    const p99Values = resultSet.perSeed.map(s => assertFiniteP99(s.treatmentP99Ms, `evalFlag.seed_${s.seed}`));
    const maxTreatmentP99Ms = Math.max(...p99Values);
    const seedList = Array.isArray(seeds) ? seeds : resultSet.perSeed.map(s => s.seed);
    const hitReserved = findReservedHoldoutSeeds(seedList);
    if (hitReserved.length > 0) {
      return {
        recordOnly: true,
        reservedSeedsHit: hitReserved,
        overallDelta,
        maxTreatmentP99Ms,
        perSeedDeltas: resultSet.perSeed.map(s => ({ seed: s.seed, delta: s.delta, treatmentP99Ms: s.treatmentP99Ms }))
      };
    }
    const overallPass = overallDelta >= thresholds.overallDeltaMin;
    const perSeedPass = resultSet.perSeed.every(s => s.delta > thresholds.perSeedDeltaMin);
    const p99Pass = maxTreatmentP99Ms <= thresholds.p99MsMax;
    return {
      thresholds,
      overallDelta,
      maxTreatmentP99Ms,
      perSeedDeltas: resultSet.perSeed.map(s => ({ seed: s.seed, delta: s.delta, treatmentP99Ms: s.treatmentP99Ms })),
      overallPass,
      perSeedPass,
      p99Pass,
      passed: overallPass && perSeedPass && p99Pass
    };
  }

  // Persist BEFORE starting workers: a crash never silently refunds holdout.
  function reserveStage111Evaluation(opts, seeds) {
    if (opts.evaluateFlag !== 'fastEndgameSolver') return null;
    const repoKey = crypto.createHash('sha256').update(path.resolve(__dirname, '../..')).digest('hex').slice(0, 12);
    const ledgerPath = path.join(os.tmpdir(), `stage111-quota-${repoKey}.json`);
    const ledger = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) : { records: [] };
    const sameSeeds = expected => JSON.stringify(seeds) === JSON.stringify(expected);
    const isCheck = opts.pairs === 16 && sameSeeds([20261224]);
    const isDev = opts.pairs === 60 && sameSeeds([20261224, 20261225]) && opts.workers === 8;
    const isHoldout = opts.pairs === 200 && sameSeeds([20270111, 20270112]) && opts.workers === 8;
    const type = isCheck ? `consistency-workers${opts.workers}` : isDev ? 'dev' : isHoldout ? 'holdout' : null;
    if (!type || (isCheck && ![1, 8].includes(opts.workers))) throw new Error('Stage111: evaluation outside approved quota');
    if (ledger.records.some(r => r.type === 'holdout')) throw new Error('Stage111 holdout opened; all further evaluation sealed');
    if (ledger.records.filter(r => r.type === type).length >= (isDev ? 2 : 1)) throw new Error(`Stage111 ${type} quota exhausted`);
    const relativeOut = opts.outPath && path.relative(os.tmpdir(), path.resolve(opts.outPath));
    if (!relativeOut || relativeOut.startsWith('..') || path.isAbsolute(relativeOut)) throw new Error('Stage111 JSON output must be inside system temp');
    if (isHoldout) {
      if (!ledger.records.some(r => r.type === 'dev' && r.status === 'completed')) throw new Error('Stage111 dev must finish first');
      const checks = [1, 8].map(w => ledger.records.find(r => r.type === `consistency-workers${w}` && r.status === 'completed'));
      if (checks.some(r => !r)) throw new Error('Stage111 workers1/8 checks must finish first');
      const canonical = r => JSON.stringify(JSON.parse(fs.readFileSync(r.outPath, 'utf8')).rawBySeed.map(s => ({
        seed: s.seed, samples: s.samples.map(({ timingMs: _timingMs, ...sample }) => sample)
      })));
      if (canonical(checks[0]) !== canonical(checks[1])) throw new Error('Stage111 workers1/8 per-pair results differ; holdout blocked');
    }
    const record = { type, status: 'started', seeds, pairs: opts.pairs, workers: opts.workers,
      startedAt: new Date().toISOString(), outPath: path.resolve(opts.outPath),
      config: { ...FAST_ENDGAME_CONFIG, liveMaxTimeMs: 'Infinity' }, sourceHashes: collectKeySourceHashes() };
    ledger.records.push(record);
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
    console.log(`[STAGE111_QUOTA] ${type} attempt=${ledger.records.filter(r => r.type === type).length} ledger=${ledgerPath}`);
    return { ledgerPath, ledger, record };
  }

  function reserveStage112Evaluation(opts, seeds) {
    const phase = opts.stage112Phase;
    const repoKey = crypto.createHash('sha256').update(path.resolve(__dirname, '../..')).digest('hex').slice(0, 12);
    const ledgerPath = path.join(os.tmpdir(), `stage112-quota-${repoKey}.json`);
    const ledger = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) : { records: [] };
    const same = expected => JSON.stringify(seeds) === JSON.stringify(expected);
    const type = phase === 'consistency' ? `consistency-workers${opts.workers}` : phase;
    const valid = opts.evaluateFlag === 'fastEndgameSolver' && (
      (phase === 'forensic' && same([20261224]) && opts.pairs === 20 && opts.workers === 8) ||
      (phase === 'dev' && same([20261224, 20261225]) && opts.pairs === 60 && opts.workers === 8) ||
      (phase === 'consistency' && same([20261224]) && opts.pairs === 16 && [1, 8].includes(opts.workers)) ||
      (phase === 'holdout' && same([20270113, 20270114]) && opts.pairs === 200 && opts.workers === 8));
    if (!valid) throw new Error('Stage112 evaluation outside approved quota');
    if (ledger.records.some(r => r.type === 'holdout')) throw new Error('Stage112 holdout opened; evaluation sealed');
    const attempts = ledger.records.filter(r => r.type === type);
    if (attempts.length >= (phase === 'dev' ? 2 : 1)) throw new Error(`Stage112 ${type} quota exhausted`);
    const relative = opts.outPath && path.relative(os.tmpdir(), path.resolve(opts.outPath));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Stage112 JSON must be in system temp');
    const sourceHashes = collectKeySourceHashes();
    const solverKey = 'app/games/huolong/ai/fast-endgame-solver.js';
    if (phase === 'forensic') {
      const source = fs.readFileSync(path.resolve(__dirname, '../..', solverKey), 'utf8').replace(/\r\n/g, '\n');
      const normalizedHash = crypto.createHash('sha256').update(source).digest('hex');
      if (ledger.records.length || normalizedHash !== 'ad79cd902493131b7069b7b47c8c5e602daf2ee055c653f06e1ca43f1f8b4739') throw new Error('Stage112 forensic requires unmodified Stage111 solver first');
    } else if (!ledger.records.some(r => r.type === 'forensic' && r.status === 'completed')) throw new Error('Stage112 forensic must finish first');
    if (phase === 'dev') {
      if (!attempts.length && FAST_ENDGAME_CONFIG.rolloutMaxCards !== 5) throw new Error('Stage112 R1 rolloutMaxCards must be 5');
      if (attempts.length) {
        const r1 = attempts[0];
        if (r1.status !== 'completed' || !(r1.summary.d < 0 || Math.max(...r1.perSeed.map(s => s.treatmentP99Ms)) > 5)) throw new Error('Stage112 R2 condition not met');
        const config = { ...FAST_ENDGAME_CONFIG, liveMaxTimeMs: 'Infinity', rolloutMaxCards: 5 };
        if (FAST_ENDGAME_CONFIG.rolloutMaxCards !== 3 || JSON.stringify(config) !== JSON.stringify(r1.config)) throw new Error('Stage112 R2 may change ONLY rolloutMaxCards to 3');
      }
    }
    if (phase === 'consistency' || phase === 'holdout') {
      const dev = ledger.records.filter(r => r.type === 'dev').at(-1);
      if (!dev || dev.status !== 'completed' || dev.sourceHashes[solverKey] !== sourceHashes[solverKey]) throw new Error('Stage112 frozen dev config required');
      if ((dev.summary.d < 0 || Math.max(...dev.perSeed.map(s => s.treatmentP99Ms)) > 5) && ledger.records.filter(r => r.type === 'dev').length < 2) throw new Error('Stage112 required R2 missing');
    }
    if (phase === 'holdout') {
      const checks = [1, 8].map(w => ledger.records.find(r => r.type === `consistency-workers${w}` && r.status === 'completed'));
      if (checks.some(r => !r)) throw new Error('Stage112 workers1/8 checks missing');
      const canonical = r => JSON.stringify(JSON.parse(fs.readFileSync(r.outPath)).rawBySeed.map(s => ({ seed: s.seed,
        samples: s.samples.map(({ timingMs: _timingMs, ...sample }) => sample) })));
      if (canonical(checks[0]) !== canonical(checks[1])) throw new Error('Stage112 per-pair consistency failed');
    }
    const oldLedger = path.join(os.tmpdir(), `stage111-quota-${repoKey}.json`);
    const record = { type, status: 'started', seeds, pairs: opts.pairs, workers: opts.workers, outPath: path.resolve(opts.outPath),
      startedAt: new Date().toISOString(), sourceHashes, config: { ...FAST_ENDGAME_CONFIG, liveMaxTimeMs: 'Infinity' },
      stage111LedgerSHA256: fs.existsSync(oldLedger) ? crypto.createHash('sha256').update(fs.readFileSync(oldLedger)).digest('hex') : null };
    ledger.records.push(record);
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
    console.log(`[STAGE112_QUOTA] ${type} attempt=${attempts.length + 1} ledger=${ledgerPath}`);
    return { ledgerPath, ledger, record };
  }

  async function runEvaluateFlag(opts) {
    assertWorkerCount(opts.workers);
    const flagName = opts.evaluateFlag;
    const evalKey = EVAL_FLAG_MAP[flagName];
    const seeds = Array.isArray(opts.evalSeeds) && opts.evalSeeds.length > 0 ? opts.evalSeeds : [...STAGE101_DEV_SEEDS];
    if (seeds.some(seed => STAGE111_HOLDOUT_SEEDS.includes(seed))) throw new Error('Stage111 holdout sealed: no re-evaluation permitted');
    if (seeds.some(seed => STAGE112_HOLDOUT_SEEDS.includes(seed))) throw new Error('Stage112 holdout sealed: no re-evaluation permitted');
    if (seeds.some(seed => STAGE124_HOLDOUT_SEEDS.includes(seed))) throw new Error('Stage124 holdout sealed: no re-evaluation permitted');
    if (seeds.some(seed => STAGE125_HOLDOUT_SEEDS.includes(seed))) throw new Error('Stage125 holdout sealed: no re-evaluation permitted');
    if (seeds.some(seed => STAGE126_HOLDOUT_SEEDS.includes(seed))) throw new Error('Stage126 holdout sealed: no re-evaluation permitted');
    const quota = opts.stage112Phase ? reserveStage112Evaluation(opts, seeds) : reserveStage111Evaluation(opts, seeds);
    const hitReserved = findReservedHoldoutSeeds(seeds);
    const isRecordOnly = hitReserved.length > 0;
    const startedAt = new Date().toISOString();
    const t0 = Date.now();
    const gitHeadAtStart = readGitHead();
    const gitDirty = readGitDirty();
    const sourceHashesBefore = collectKeySourceHashes();
    const params = STAGE101_LOCKED_PARAMS;
    const offFlags = buildEvalFlags({ [evalKey]: false });
    const onFlags = buildEvalFlags({ [evalKey]: true });
    const direct = await evaluateParamsMultiWorkerOnSeeds(params, opts, onFlags, seeds, offFlags);
    const sourceHashesAfter = collectKeySourceHashes();
    const perSeed = seeds.map((seed) => {
      const s = direct.perSeed.find(entry => entry.seed === seed);
      if (!s) throw new Error(`评估结果缺少种子 ${seed}`);
      const p99 = assertFiniteP99(s.p99Ms, `evalFlag.${flagName}.seed_${seed}`);
      const seedRaw = direct.rawBySeed.find(entry => entry.seed === seed);
      const allSeedTimes = [];
      if (seedRaw && Array.isArray(seedRaw.samples)) {
        for (const smp of seedRaw.samples) {
          if (Array.isArray(smp.timingMs)) allSeedTimes.push(...smp.timingMs);
        }
      }
      const sortedSeed = [...allSeedTimes].sort((a, b) => a - b);
      return {
        seed,
        delta: s.d,
        SE: s.SE,
        t: s.t,
        meanMs: s.meanMs,
        p95Ms: Number(quantileSorted(sortedSeed, 0.95).toFixed(4)),
        treatmentP99Ms: p99,
        ctrlP99Ms: s.ctrlP99Ms ?? null,
        fastEndgameTelemetry: s.fastEndgameTelemetry,
        decisions: s.decisions
      };
    });
    const evalOutcome = computeGenericFlagVerdict({ overallDelta: direct.summary.d, perSeed }, seeds,
      flagName === 'fastEndgameSolver' ? { overallDeltaMin: 0.20, perSeedDeltaMin: -0.50, p99MsMax: 5.5 } : GENERIC_FLAG_THRESHOLDS);
    const ctrlP99Vals = perSeed.map(s => s.ctrlP99Ms).filter(v => Number.isFinite(v));
    const maxCtrlP99Ms = ctrlP99Vals.length ? Math.max(...ctrlP99Vals) : null;
    const finishedAt = new Date().toISOString();
    const totalWallSec = Number(((Date.now() - t0) / 1000).toFixed(3));
    const output = {
      mode: 'direct-on-vs-off',
      flag: flagName,
      stage112Phase: opts.stage112Phase || null,
      evalFlagKey: evalKey,
      maxCtrlP99Ms,
      runStatus: 'completed',
      nodeVersion: process.version,
      platformInfo: {
        platform: process.platform,
        arch: process.arch,
        release: os.release()
      },
      gitHead: gitHeadAtStart,
      gitDirty,
      sourceHashesBefore,
      sourceHashesAfter,
      sourceHashes: sourceHashesAfter,
      startedAt,
      finishedAt,
      wallSec: totalWallSec,
      seeds: [...seeds],
      pairsPerSeed: opts.pairs,
      workers: opts.workers,
      worlds: opts.worlds,
      maxMs: opts.maxMs,
      weightsSnapshot: {
        NN_ADVISOR_CONFIG: { ...NN_ADVISOR_CONFIG },
        NN_ADVISOR_V2_CONFIG: { ...NN_ADVISOR_V2_CONFIG },
        NN_ADVISOR_V3_CONFIG: { ...NN_ADVISOR_V3_CONFIG },
        DEEP_NN_ADVISOR_CONFIG: { ...DEEP_NN_ADVISOR_CONFIG },
        FAST_ENDGAME_CONFIG: { ...FAST_ENDGAME_CONFIG, liveMaxTimeMs: 'Infinity' },
        ...(flagName === 'fastRolloutEngine' ? { FAST_ROLLOUT_CONFIG: { ...FAST_ROLLOUT_CONFIG } } : {}),
        ...(flagName === 'midEndgameSearch' ? { MID_ENDGAME_CONFIG: { ...MID_ENDGAME_CONFIG } } : {}),
        ...(flagName === 'fastBottomSearch' ? { FAST_BOTTOM_CONFIG: { ...FAST_BOTTOM_CONFIG } } : {}),
        ...(flagName === 'tacticsTempoGuard' ? { TEMPO_GUARD_CONFIG: { ...TEMPO_GUARD_CONFIG } } : {}),
        ...(flagName === 'fastRolloutLeafValue' ? { LEAF_VALUE_CONFIG: { ...LEAF_VALUE_CONFIG } } : {}),
        ...(flagName === 'deepSearchEngine' ? { DEEP_SEARCH_CONFIG: { ...DEEP_SEARCH_CONFIG } } : {}),
        ...(flagName === 'deepSearchLeafValue' ? { DEEP_LEAF_CONFIG: { ...DEEP_LEAF_CONFIG } } : {}),
        ...(flagName === 'deepBottomMaster' ? { DEEP_BOTTOM_CONFIG: { ...DEEP_BOTTOM_CONFIG } } : {}),
        ...(flagName === 'deepSearchV2' ? { DEEP_SEARCH_V2_CONFIG: { ...DEEP_SEARCH_V2_CONFIG } } : {}),
        ...(flagName === 'smartSimV3' ? { SMART_SIM_V3_CONFIG: { ...SMART_SIM_V3_CONFIG } } : {}),
        ...(flagName === 'deepPriorS129' ? { DEEP_PRIOR_S129_CONFIG: { ...DEEP_PRIOR_S129_CONFIG } } : {}),
        evaluationClock: opts.evaluateFlag === 'fastEndgameSolver' ? 'fixed legacy Date.now; real hrtime timing; solver node budgets' : 'wall',
        lockedParams: { ...params },
        MULTI_FOLLOW_FIX_WEIGHTS: { ...MULTI_FOLLOW_FIX_WEIGHTS },
        BOTTOM_GUARD_WEIGHTS: { ...BOTTOM_GUARD_WEIGHTS },
        BOTTOM_OPTIMIZER_WEIGHTS: { ...BOTTOM_OPTIMIZER_WEIGHTS },
        SAFE_LEAD_WEIGHTS: { ...SAFE_LEAD_WEIGHTS },
        POINT_DEFENSE_WEIGHTS: { ...POINT_DEFENSE_WEIGHTS },
        newFlags: { ...onFlags },
        baseFlags: { ...offFlags }
      },
      summary: direct.summary,
      perSeed,
      rawBySeed: direct.rawBySeed,
      ...(isRecordOnly
        ? { recordOnly: true, reservedSeedsHit: hitReserved, stats: evalOutcome }
        : { verdict: evalOutcome, recommendedDefaultValue: evalOutcome.passed })
    };
    const savedTo = opts.outPath ? writeJsonFileSafe(opts.outPath, output) : null;
    if (quota) {
      Object.assign(quota.record, { status: 'completed', finishedAt, summary: direct.summary, perSeed, verdict: evalOutcome });
      fs.writeFileSync(quota.ledgerPath, JSON.stringify(quota.ledger, null, 2));
    }
    const tag = isRecordOnly ? '[EVAL_FLAG][RECORD_ONLY]' : '[EVAL_FLAG]';
    console.log(`${tag} flag=${flagName} overallDelta=${direct.summary.d} SE=${direct.summary.SE} t=${direct.summary.t} maxTreatP99=${evalOutcome.maxTreatmentP99Ms} maxCtrlP99=${maxCtrlP99Ms} wallSec=${totalWallSec}s node=${output.nodeVersion} gitHead=${output.gitHead}`);
    for (const s of perSeed) {
      console.log(`${tag} seed=${s.seed} delta=${s.delta} SE=${s.SE} t=${s.t} meanMs=${s.meanMs} p95Ms=${s.p95Ms} p99Ms=${s.treatmentP99Ms} ctrlP99=${s.ctrlP99Ms} decisions=${s.decisions}`);
    }
    if (isRecordOnly) {
      console.log(`${tag} 命中已开封/保留种子 ${hitReserved.join(',')}，仅作记录，不输出晋级判定${savedTo ? ` savedTo=${savedTo}` : ''}`);
    } else {
      console.log(`${tag} verdict passed=${evalOutcome.passed} overallPass=${evalOutcome.overallPass} perSeedPass=${evalOutcome.perSeedPass} p99Pass=${evalOutcome.p99Pass}${savedTo ? ` savedTo=${savedTo}` : ''}`);
    }
    return { ...output, savedTo };
  }

  async function runCoordinateSearch(opts) {
    const selectedGroup = getWave1ConfigGroup(opts.configGroup);
    const evalFlags = selectedGroup ? selectedGroup.flags : buildEvalFlags();
    const cache = new Map();
    const history = [];
    const paramNames = Object.keys(PARAM_GRID);

    console.log(`=== 攉龙 AI 多核坐标寻优（workers=${opts.workers} pairs=${opts.pairs}/seed trainSeeds=${opts.trainSeeds.join(',')} rounds=${opts.rounds} worlds=${opts.worlds}/${opts.maxMs}ms）===`);
    console.log('仅输出推荐 JSON，严禁自动修改业务源码。');

    const baselineParams = selectedGroup ? selectedGroup.params : DEFAULT_PARAMS;
    if (selectedGroup) {
      console.log(`[WAVE1] ${selectedGroup.label}; Stage 98 actual bid default=${selectedGroup.stage98ActualBidCallPowerMin}; holdout seeds reserved=${WAVE1_HOLDOUT_SEEDS.join(',')}`);
    }
    const baseline = await evaluateParamsMultiWorker(baselineParams, opts, evalFlags, cache);
    console.log(`[BASELINE] d=${baseline.d.toFixed(4)} SE=${baseline.SE.toFixed(4)} t=${baseline.t.toFixed(3)} meanMs=${baseline.meanMs.toFixed(3)} p99Ms=${baseline.p99Ms.toFixed(3)} wallSec=${baseline.wallSec.toFixed(2)} params=${JSON.stringify(baseline.params)}`);

    let current = { ...baselineParams };
    let best = baseline;

    for (let round = 1; round <= opts.rounds; round++) {
      console.log(`\n--- Round ${round}/${opts.rounds} ---`);
      for (const name of paramNames) {
        const candidates = PARAM_GRID[name];
        for (const value of candidates) {
          const candParams = { ...current, [name]: value };
          const res = await evaluateParamsMultiWorker(candParams, opts, evalFlags, cache);
          const accepted = res.d > best.d;
          history.push({ round, param: name, value, accepted, ...res });
          console.log(`  [${name}=${value}] d=${res.d.toFixed(4)} SE=${res.SE.toFixed(4)} t=${res.t.toFixed(3)} meanMs=${res.meanMs.toFixed(3)} p99Ms=${res.p99Ms.toFixed(3)} wallSec=${res.wallSec.toFixed(2)}${accepted ? ' *BEST*' : ''}`);
          if (accepted) {
            current = candParams;
            best = res;
          }
        }
      }
    }

    const output = {
      config: {
        workers: opts.workers,
        pairsPerSeed: opts.pairs,
        trainSeeds: opts.trainSeeds,
        holdoutSeedsReserved: [...WAVE1_HOLDOUT_SEEDS],
        configGroup: selectedGroup ? selectedGroup.id : null,
        rounds: opts.rounds,
        worlds: opts.worlds,
        maxMs: opts.maxMs,
        evalFlags
      },
      searchSpace: PARAM_GRID,
      baseline,
      recommended: best,
      deltaD: Number((best.d - baseline.d).toFixed(4)),
      history
    };
    console.log(`\nTUNE_RECOMMENDATION_JSON=${JSON.stringify(output, null, 2)}`);
    return output;
  }

  async function runWave1ConfigGroups(opts) {
    assertWave1TrainSeeds(opts.trainSeeds);
    const cache = new Map();
    const results = [];
    for (const group of WAVE1_CONFIG_GROUPS) {
      const summary = await evaluateParamsMultiWorker(group.params, opts, group.flags, cache);
      results.push({
        id: group.id,
        label: group.label,
        params: { ...group.params },
        summary
      });
    }
    return {
      groups: results,
      holdoutSeedsReserved: [...WAVE1_HOLDOUT_SEEDS]
    };
  }

  if (require.main === module) {
    Promise.resolve()
      .then(() => {
        const opts = parseArgs();
        if (opts.evaluateHoldout) return runWave1HoldoutEvaluation(opts);
        if (opts.evaluateFlag) return runEvaluateFlag(opts);
        if (opts.evaluateStage102) return runStage102PointDefenseEvaluation(opts);
        if (opts.evaluatePointDefense) return runStage101PointDefenseEvaluation(opts);
        return runCoordinateSearch(opts);
      })
      .then((output) => {
        if (output && output.flag && output.savedTo) {
          console.log(`\nEVAL_FLAG_RESULT_SAVED=${output.savedTo}`);
        } else if (output && output.stage === 'stage102') {
          console.log(`\nSTAGE102_RESULT_SAVED=${output.savedTo}`);
        } else if (output && output.recordOnly && Array.isArray(output.sets) && output.devSeeds) {
          console.log(`\nSTAGE101_POINT_DEFENSE_RECORD_ONLY_JSON=${JSON.stringify(output, null, 2)}`);
        } else if (output && output.holdoutSeeds) {
          console.log(`\nWAVE1_HOLDOUT_RESULT_JSON=${JSON.stringify(output, null, 2)}`);
        }
      })
      .catch((err) => {
        console.error(`TUNE-ERROR: ${err && err.message ? err.message : String(err)}`);
        process.exitCode = 1;
      });
  }

  module.exports = {
    PARAM_GRID,
    DEFAULT_PARAMS,
    STAGE98_ACTUAL_BID_CALL_POWER_MIN,
    WAVE1_TRAIN_SEEDS,
    WAVE1_HOLDOUT_SEEDS,
    WAVE1_HOLDOUT_THRESHOLDS,
    STAGE101_DEV_SEEDS,
    STAGE101_HOLDOUT_SEEDS,
    STAGE101_THRESHOLDS,
    STAGE102_SEEDS,
    STAGE103_HOLDOUT_SEEDS,
    STAGE104_HOLDOUT_SEEDS,
    STAGE111_HOLDOUT_SEEDS,
    STAGE112_HOLDOUT_SEEDS,
    ALL_RESERVED_HOLDOUT_SEEDS,
    STAGE102_THRESHOLDS,
    STAGE101_LOCKED_PARAMS,
    WAVE1_FLAGS,
    WAVE1_CONFIG_GROUPS,
    buildEvalFlags,
    getWave1ConfigGroup,
    findReservedHoldoutSeeds,
    assertWave1TrainSeeds,
    parseArgs,
    evaluateParamsMultiWorker,
    validateWave1HoldoutOptions,
    computeWave1HoldoutVerdict,
    runWave1ConfigGroups,
    runWave1HoldoutEvaluation,
    validateStage101Options,
    computeStage101Verdict,
    computeStage102Verdict,
    computeGenericFlagVerdict,
    collectKeySourceHashes,
    runEvaluateFlag,
    runStage101PointDefenseEvaluation,
    runStage102PointDefenseEvaluation,
    runCoordinateSearch
  };
}
